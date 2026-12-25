-- Atomic spending check, spending update and audit record.
-- Run this in the Supabase SQL Editor BEFORE deploying the server that calls it.
-- Without it every audit is refused with 503. Safe to run more than once.
-- It only adds a function and its permissions; no table or row is changed.

BEGIN;

-- Stop on a database built from an older AIVIL schema: its access rules would
-- let signed-in users change their plan or create keys behind the server's back.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public'
             AND tablename IN ('developers', 'api_keys', 'agents', 'audit_log', 'policy_history'))
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
             AND table_name = 'agents' AND column_name = 'last_audit_date') THEN
    RAISE EXCEPTION 'This database was built from an older schema. Use a new project and schema.sql.';
  END IF;
END;
$$;

DO $$
BEGIN
  IF to_regclass('public.approval_requests') IS NOT NULL THEN
    RAISE EXCEPTION 'migration 006 is applied: running this file again would undo part of it';
  END IF;
END;
$$;

-- BEGIN record_audit
-- One call is one transaction: the agent row is locked, the daily limit is checked
-- against the locked values, and the audit record and the agent update commit
-- together or not at all. The server signs each possible outcome in advance, and
-- this function picks the one that is true under the lock.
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
  today      DATE := (p_now AT TIME ZONE 'UTC')::DATE;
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

  spent := CASE WHEN a.last_audit_date IS NOT NULL AND (a.last_audit_date AT TIME ZONE 'UTC')::DATE >= today
                THEN a.spent_today ELSE 0 END;

  IF p_outcomes ? 'blocked' THEN
    chosen := 'blocked';
  ELSIF p_amount > 0 AND spent + p_amount > COALESCE((a.policy->>'spending_limit')::NUMERIC, 100) THEN
    chosen := 'over_limit';
  ELSIF p_amount > 0 AND p_amount > COALESCE((a.policy->>'requires_human_signoff_over')::NUMERIC, 50) THEN
    chosen := 'escalate';
  ELSE
    chosen := 'approved';
  END IF;

  o := p_outcomes->chosen;
  trust := CASE WHEN o->>'verdict' = 'BLOCKED' THEN GREATEST(0, a.trust_score - 2) ELSE a.trust_score END;
  suspend := 100 - trust >= 91 AND COALESCE(a.policy->>'rogue_detection', 'automatic') <> 'manual';
  IF suspend THEN o := p_outcomes->(chosen || '_suspend'); END IF;

  verdict := o->>'verdict';
  IF verdict IS NULL THEN RAISE EXCEPTION 'missing outcome %', chosen; END IF;
  reason := o->>'reason';
  IF chosen = 'over_limit' THEN
    reason := replace(reason, '{projected}', to_char(spent + p_amount, 'FM999999999999990.00'));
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
    last_audit_date = GREATEST(COALESCE(last_audit_date, p_now), p_now)
  WHERE id = a.id;
  IF NOT FOUND THEN RAISE EXCEPTION 'agent update failed'; END IF;

  RETURN jsonb_build_object(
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

-- Make the API notice the new function straight away.
NOTIFY pgrst, 'reload schema';

COMMIT;
