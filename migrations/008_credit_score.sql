-- The credit score rises and falls, and decides when an agent is suspended. Run
-- after 007. Safe to run more than once. It replaces record_audit and adds one
-- trigger; no existing row is changed.

BEGIN;

-- BEGIN record_audit
-- One call is one transaction: the agent row is locked, the daily limit is checked
-- against the locked values, and the audit record and the agent update commit
-- together or not at all. An amount at or above the sign-off threshold is never
-- approved here: it is escalated (or blocked, if it is also over the limit).
-- The server signs each possible outcome in advance, and
-- this function picks the one that is true under the lock. Approved amounts that
-- are not yet claimed count against the limit, and an escalation made with an API
-- key (p_action.key_id) creates the request a person can approve.
CREATE OR REPLACE FUNCTION public.record_audit(
  p_developer_id UUID,
  p_agent_id     TEXT,
  p_policy       JSONB,        -- the policy the server evaluated
  p_amount       NUMERIC,
  p_action       JSONB,        -- type, domain, description
  p_now          TIMESTAMPTZ,  -- the signed timestamp
  p_outcomes     JSONB
) RETURNS JSONB
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp
AS $$
DECLARE
  a          public.agents%ROWTYPE;
  decided    TIMESTAMPTZ;
  today      DATE;
  spent      NUMERIC;
  chosen     TEXT;
  o          JSONB;
  verdict    TEXT;
  reason     TEXT;
  flags      TEXT[];
  trust      INTEGER;
  suspend    BOOLEAN;
  counted    NUMERIC;
  log_id     UUID;
  held       NUMERIC;
  request_id UUID;
  until      TIMESTAMPTZ;
  key_id     UUID;
BEGIN
  -- Written as a range test because NUMERIC 'NaN' equals itself and is not < 0.
  IF p_amount IS NULL OR NOT (p_amount >= 0 AND p_amount <= 1000000000) OR p_amount <> round(p_amount, 2) THEN
    RAISE EXCEPTION 'invalid amount';
  END IF;

  -- Concurrent calls for the same agent wait here, then see the committed totals.
  SELECT * INTO a FROM public.agents
   WHERE id = p_agent_id AND developer_id = p_developer_id
     FOR UPDATE;

  IF NOT FOUND THEN RETURN jsonb_build_object('result', 'not_found'); END IF;
  IF a.status <> 'active' THEN RETURN jsonb_build_object('result', 'inactive', 'status', a.status); END IF;
  IF a.policy IS DISTINCT FROM p_policy THEN RETURN jsonb_build_object('result', 'policy_changed'); END IF;

  -- The day is the one on which the decision is made, read after the lock: a call
  -- stamped before midnight must not be judged against a fresh day's total.
  decided := GREATEST(p_now, clock_timestamp());
  today := (decided AT TIME ZONE 'UTC')::DATE;

  spent := CASE WHEN a.last_audit_date IS NOT NULL AND (a.last_audit_date AT TIME ZONE 'UTC')::DATE >= today
                THEN a.spent_today ELSE 0 END;

  held := public.approval_held(a.id);

  IF p_outcomes ? 'blocked' THEN
    chosen := 'blocked';
  ELSIF p_amount > 0 AND spent + held + p_amount > COALESCE((a.policy->>'spending_limit')::NUMERIC, 100) THEN
    chosen := 'over_limit';
  ELSIF p_amount > 0 AND p_amount >= COALESCE((a.policy->>'requires_human_signoff_over')::NUMERIC, 50) THEN
    chosen := 'escalate';
  ELSIF COALESCE(p_action->>'needs_review', '') = 'true' THEN
    chosen := 'escalate';
  ELSE
    chosen := 'approved';
  END IF;

  o := p_outcomes->chosen;
  -- The credit score: a block costs 5. An approved payment earns 1, three times a
  -- day at most, so many tiny requests cannot buy a good name.
  trust := CASE
    WHEN o->>'verdict' = 'BLOCKED' THEN GREATEST(0, a.trust_score - 5)
    WHEN chosen = 'approved' AND p_amount > 0 AND (SELECT count(*) FROM public.audit_log l
           WHERE l.agent_id = a.id AND l.verdict = 'APPROVED' AND l.action_amount > 0
             AND l.created_at >= today::TIMESTAMP AT TIME ZONE 'UTC') < 3
      THEN LEAST(100, a.trust_score + 1)
    ELSE a.trust_score END;
  -- Below 20, or an extreme act, suspends at once. A person decides what follows.
  suspend := o->>'verdict' = 'BLOCKED'
    AND (trust < 20 OR COALESCE(p_action->>'extreme', '') = 'true')
    AND COALESCE(a.policy->>'rogue_detection', 'automatic') <> 'manual';
  IF suspend THEN o := p_outcomes->(chosen || '_suspend'); END IF;

  verdict := o->>'verdict';
  IF verdict IS NULL THEN RAISE EXCEPTION 'missing outcome %', chosen; END IF;
  -- The server words and signs each outcome, but cannot turn one into another.
  IF verdict <> (CASE chosen WHEN 'approved' THEN 'APPROVED' WHEN 'escalate' THEN 'ESCALATE' ELSE 'BLOCKED' END) THEN
    RAISE EXCEPTION 'outcome % cannot be %', chosen, verdict;
  END IF;
  reason := o->>'reason';
  IF chosen = 'over_limit' THEN
    reason := replace(reason, '{projected}', to_char(spent + held + p_amount, 'FM999999999999990.00'));
  END IF;
  flags := ARRAY(SELECT jsonb_array_elements_text(o->'flags'));
  counted := CASE WHEN verdict = 'APPROVED' THEN p_amount ELSE 0 END;

  INSERT INTO public.audit_log (
    agent_id, developer_id, action_type, action_domain, action_amount, action_description,
    verdict, reason, flags, trust_score, signature, jurisdiction, created_at
  ) VALUES (
    a.id, a.developer_id, COALESCE(NULLIF(p_action->>'type', ''), 'unknown'),
    COALESCE(p_action->>'domain', ''), p_amount, COALESCE(p_action->>'description', ''),
    verdict, reason, flags, trust, o->>'signature', a.jurisdiction, p_now
  ) RETURNING id INTO log_id;

  UPDATE public.agents SET
    status          = CASE WHEN suspend THEN 'suspended' ELSE status END,
    trust_score     = trust,
    spent_today     = spent + counted,
    spent_lifetime  = spent_lifetime + counted,
    transactions    = transactions + (counted > 0)::INT,
    approved_count  = approved_count  + (verdict = 'APPROVED')::INT,
    escalated_count = escalated_count + (verdict = 'ESCALATE')::INT,
    blocked_count   = blocked_count   + (verdict = 'BLOCKED')::INT,
    last_audit_date = GREATEST(COALESCE(last_audit_date, decided), decided)
  WHERE id = a.id;
  IF NOT FOUND THEN RAISE EXCEPTION 'agent update failed'; END IF;

  key_id := (p_action->>'key_id')::UUID;
  IF chosen = 'escalate' AND key_id IS NOT NULL AND NOT suspend THEN
    -- Asking again for the same thing returns the same request: one approval, one action.
    SELECT q.id, q.expires_at INTO request_id, until FROM public.approval_requests q
     WHERE q.agent_id = a.id AND q.state = 'pending' AND q.expires_at > clock_timestamp()
       AND q.requested_by_key_id = key_id AND q.policy = a.policy AND q.action_amount = p_amount
       AND q.action_type = COALESCE(NULLIF(p_action->>'type', ''), 'unknown')
       AND q.action_domain = COALESCE(p_action->>'domain', '')
       AND q.action_description = COALESCE(p_action->>'description', '')
     LIMIT 1;
    -- At most 20 wait for an answer per agent; past that there is nothing to approve.
    IF request_id IS NULL AND (SELECT count(*) FROM public.approval_requests q
          WHERE q.agent_id = a.id AND q.state = 'pending' AND q.expires_at > clock_timestamp()) < 20 THEN
      until := clock_timestamp() + INTERVAL '24 hours';
      INSERT INTO public.approval_requests (developer_id, agent_id, audit_id, requested_by_key_id,
        action_type, action_domain, action_amount, action_description, policy, policy_reason, expires_at)
      VALUES (a.developer_id, a.id, log_id, key_id, COALESCE(NULLIF(p_action->>'type', ''), 'unknown'),
        COALESCE(p_action->>'domain', ''), p_amount, COALESCE(p_action->>'description', ''), a.policy, reason, until)
      RETURNING id INTO request_id;
      PERFORM public.approval_event(request_id, 'requested', 'key', key_id::TEXT);
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'approval_id', request_id, 'approval_expires_at', until,
    'result', 'recorded', 'audit_id', log_id, 'verdict', verdict, 'reason', reason,
    'flags', to_jsonb(flags), 'trust_score', trust, 'auto_suspended', suspend,
    'signature', o->>'signature');
END;
$$;

-- Only the server's service role may call it.
REVOKE ALL ON FUNCTION public.record_audit(UUID, TEXT, JSONB, NUMERIC, JSONB, TIMESTAMPTZ, JSONB) FROM PUBLIC;
DO $$
DECLARE r TEXT;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION public.record_audit(UUID, TEXT, JSONB, NUMERIC, JSONB, TIMESTAMPTZ, JSONB) FROM %I', r);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION public.record_audit(UUID, TEXT, JSONB, NUMERIC, JSONB, TIMESTAMPTZ, JSONB) TO service_role;
  END IF;
END;
$$;
-- END record_audit

-- BEGIN score
-- What a person decides about a request counts too: approving earns 1, rejecting costs 3.
CREATE OR REPLACE FUNCTION public.approval_score() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD.state = 'pending' AND NEW.state IN ('approved', 'rejected') THEN
    UPDATE public.agents
       SET trust_score = LEAST(100, GREATEST(0, trust_score + CASE NEW.state WHEN 'approved' THEN 1 ELSE -3 END))
     WHERE id = NEW.agent_id;
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.approval_score() FROM PUBLIC;
DROP TRIGGER IF EXISTS approval_score ON public.approval_requests;
CREATE TRIGGER approval_score AFTER UPDATE ON public.approval_requests
  FOR EACH ROW EXECUTE FUNCTION public.approval_score();
-- END score

COMMIT;
