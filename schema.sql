-- AIVIL database schema, matching server-final.js.
-- For a NEW, EMPTY Supabase project: paste into the SQL Editor and run once.
-- It is not a migration. On a database that already has these tables it stops
-- with an error and changes nothing.

BEGIN;

CREATE TABLE developers (
  id                     UUID PRIMARY KEY,          -- same id as the Supabase Auth user
  email                  TEXT NOT NULL UNIQUE,
  name                   TEXT,
  company                TEXT,
  plan                   TEXT NOT NULL DEFAULT 'free',
  stripe_customer_id     TEXT,
  stripe_subscription_id TEXT,
  webhook_url            TEXT,
  webhook_events         TEXT[],
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE api_keys (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  developer_id UUID NOT NULL REFERENCES developers(id) ON DELETE CASCADE,
  key_hash     TEXT NOT NULL UNIQUE,
  key_prefix   TEXT NOT NULL,
  name         TEXT NOT NULL DEFAULT 'Default',
  is_active    BOOLEAN NOT NULL DEFAULT TRUE,
  last_used_at TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE agents (
  id                TEXT PRIMARY KEY,
  did               TEXT NOT NULL UNIQUE,
  developer_id      UUID NOT NULL REFERENCES developers(id),
  name              TEXT NOT NULL,
  role              TEXT NOT NULL,
  owner             TEXT NOT NULL,
  purpose           TEXT,
  jurisdiction      TEXT NOT NULL DEFAULT 'Delaware_USA',
  status            TEXT NOT NULL DEFAULT 'active'
                    CHECK (status IN ('active', 'suspended', 'retired')),
  public_key        TEXT NOT NULL,
  public_key_jwk    JSONB,
  birth_hash        TEXT NOT NULL,
  policy            JSONB NOT NULL DEFAULT '{}',
  policy_updated_at TIMESTAMPTZ,
  spent_today       NUMERIC(14,2) NOT NULL DEFAULT 0,
  spent_lifetime    NUMERIC(14,2) NOT NULL DEFAULT 0,
  transactions      INTEGER NOT NULL DEFAULT 0,
  trust_score       INTEGER NOT NULL DEFAULT 70,
  approved_count    INTEGER NOT NULL DEFAULT 0,
  escalated_count   INTEGER NOT NULL DEFAULT 0,
  blocked_count     INTEGER NOT NULL DEFAULT 0,
  last_audit_date   TIMESTAMPTZ,
  born_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  retired_at        TIMESTAMPTZ
);

-- Append-only: no cascading deletes, and the trigger below rejects changes.
CREATE TABLE audit_log (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id           TEXT NOT NULL REFERENCES agents(id),
  developer_id       UUID NOT NULL REFERENCES developers(id),
  action_type        TEXT NOT NULL,
  action_domain      TEXT,
  action_amount      NUMERIC(14,2) DEFAULT 0,
  action_description TEXT,
  verdict            TEXT NOT NULL CHECK (verdict IN ('APPROVED', 'ESCALATE', 'BLOCKED')),
  reason             TEXT,
  flags              TEXT[],
  trust_score        INTEGER,
  signature          TEXT,
  jurisdiction       TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE policy_history (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id      TEXT NOT NULL REFERENCES agents(id),
  version       TEXT NOT NULL,
  policy        JSONB NOT NULL,
  changed_by    UUID REFERENCES developers(id),
  change_reason TEXT,
  active_from   TIMESTAMPTZ NOT NULL DEFAULT now(),
  active_to     TIMESTAMPTZ
);

CREATE INDEX idx_api_keys_developer   ON api_keys (developer_id);
CREATE INDEX idx_agents_developer     ON agents (developer_id);
CREATE INDEX idx_audit_agent          ON audit_log (agent_id, created_at DESC);
CREATE INDEX idx_audit_developer      ON audit_log (developer_id, created_at DESC);
CREATE INDEX idx_policy_history_agent ON policy_history (agent_id);

CREATE FUNCTION reject_audit_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only';
END;
$$;

CREATE TRIGGER audit_log_append_only
  BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION reject_audit_change();

CREATE TRIGGER audit_log_no_truncate
  BEFORE TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION reject_audit_change();

-- Row level security with no policies: only the server's service key can read
-- or write. A logged-in user must not be able to edit their own plan, trust
-- scores or logs by calling Supabase directly.
ALTER TABLE developers     ENABLE ROW LEVEL SECURITY;
ALTER TABLE api_keys       ENABLE ROW LEVEL SECURITY;
ALTER TABLE agents         ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log      ENABLE ROW LEVEL SECURITY;
ALTER TABLE policy_history ENABLE ROW LEVEL SECURITY;

-- Some Supabase projects do not grant new tables to the API roles. The server
-- needs them for the service role only.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT USAGE ON SCHEMA public TO service_role;
    GRANT SELECT, INSERT, UPDATE, DELETE ON developers, api_keys, agents, audit_log, policy_history TO service_role;
  END IF;
END;
$$;

-- Same text as migrations/002_agent_keys.sql (a test keeps them identical).
-- BEGIN agent_keys
ALTER TABLE public.api_keys ADD COLUMN IF NOT EXISTS scope      TEXT NOT NULL DEFAULT 'admin';
ALTER TABLE public.api_keys ADD COLUMN IF NOT EXISTS agent_id   TEXT;
ALTER TABLE public.api_keys ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ;

-- An agent key names exactly one agent, an admin key none, and the agent must
-- belong to the same developer as the key.
ALTER TABLE public.api_keys DROP CONSTRAINT IF EXISTS api_keys_agent_fkey;
ALTER TABLE public.api_keys DROP CONSTRAINT IF EXISTS api_keys_scope_check;
ALTER TABLE public.agents   DROP CONSTRAINT IF EXISTS agents_id_developer_key;
ALTER TABLE public.agents   ADD CONSTRAINT agents_id_developer_key UNIQUE (id, developer_id);
ALTER TABLE public.api_keys ADD CONSTRAINT api_keys_agent_fkey
  FOREIGN KEY (agent_id, developer_id) REFERENCES public.agents (id, developer_id);
ALTER TABLE public.api_keys ADD CONSTRAINT api_keys_scope_check CHECK (
  (scope = 'admin' AND agent_id IS NULL) OR (scope = 'agent' AND agent_id IS NOT NULL));

-- What a key may do never changes after it is created, and a revoked key stays
-- revoked. This holds even for code that uses the service role.
CREATE OR REPLACE FUNCTION public.api_keys_guard() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = public, pg_temp
AS $$
BEGIN
  IF (NEW.scope, NEW.agent_id, NEW.developer_id, NEW.key_hash)
     IS DISTINCT FROM (OLD.scope, OLD.agent_id, OLD.developer_id, OLD.key_hash) THEN
    RAISE EXCEPTION 'a key''s permissions cannot be changed';
  END IF;
  IF OLD.revoked_at IS NOT NULL AND (NEW.is_active OR NEW.revoked_at IS DISTINCT FROM OLD.revoked_at) THEN
    RAISE EXCEPTION 'a revoked key cannot be restored';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS api_keys_guard ON public.api_keys;
CREATE TRIGGER api_keys_guard BEFORE UPDATE ON public.api_keys
  FOR EACH ROW EXECUTE FUNCTION public.api_keys_guard();

-- Revokes one agent key and creates its replacement in a single transaction.
CREATE OR REPLACE FUNCTION public.rotate_agent_key(
  p_developer_id UUID,
  p_agent_id     TEXT,
  p_key_id       UUID,
  p_key_hash     TEXT,
  p_key_prefix   TEXT
) RETURNS JSONB
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp
AS $$
DECLARE
  old    public.api_keys%ROWTYPE;
  new_id UUID;
BEGIN
  -- The lock makes a second rotation of the same key wait, then find it revoked.
  SELECT * INTO old FROM public.api_keys
    WHERE id = p_key_id AND developer_id = p_developer_id AND agent_id = p_agent_id
      AND scope = 'agent' AND is_active
    FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('result', 'not_found'); END IF;

  UPDATE public.api_keys SET is_active = FALSE, revoked_at = now() WHERE id = old.id;
  INSERT INTO public.api_keys (developer_id, key_hash, key_prefix, name, scope, agent_id)
    VALUES (old.developer_id, p_key_hash, p_key_prefix, old.name, 'agent', old.agent_id)
    RETURNING id INTO new_id;
  RETURN jsonb_build_object('result', 'rotated', 'id', new_id, 'name', old.name);
END;
$$;

-- Only the server's service role may call it.
REVOKE ALL ON FUNCTION public.rotate_agent_key(UUID, TEXT, UUID, TEXT, TEXT) FROM PUBLIC;
DO $$
DECLARE r TEXT;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION public.rotate_agent_key(UUID, TEXT, UUID, TEXT, TEXT) FROM %I', r);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION public.rotate_agent_key(UUID, TEXT, UUID, TEXT, TEXT) TO service_role;
  END IF;
END;
$$;
-- END agent_keys

-- Same text as migrations/003_admin_key_rotation.sql (a test keeps them identical).
-- BEGIN admin_keys
-- Revokes one admin key and creates its replacement in a single transaction.
-- The server calls it only after the account owner has given their password.
CREATE OR REPLACE FUNCTION public.rotate_admin_key(
  p_developer_id UUID,
  p_key_id       UUID,
  p_key_hash     TEXT,
  p_key_prefix   TEXT
) RETURNS JSONB
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp
AS $$
DECLARE
  old    public.api_keys%ROWTYPE;
  new_id UUID;
BEGIN
  -- The lock makes a second rotation of the same key wait, then find it revoked.
  SELECT * INTO old FROM public.api_keys
    WHERE id = p_key_id AND developer_id = p_developer_id AND scope = 'admin' AND is_active
    FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('result', 'not_found'); END IF;

  UPDATE public.api_keys SET is_active = FALSE, revoked_at = now() WHERE id = old.id;
  INSERT INTO public.api_keys (developer_id, key_hash, key_prefix, name, scope)
    VALUES (old.developer_id, p_key_hash, p_key_prefix, old.name, 'admin')
    RETURNING id INTO new_id;
  RETURN jsonb_build_object('result', 'rotated', 'id', new_id, 'name', old.name);
END;
$$;

-- Only the server's service role may call it.
REVOKE ALL ON FUNCTION public.rotate_admin_key(UUID, UUID, TEXT, TEXT) FROM PUBLIC;
DO $$
DECLARE r TEXT;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION public.rotate_admin_key(UUID, UUID, TEXT, TEXT) FROM %I', r);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION public.rotate_admin_key(UUID, UUID, TEXT, TEXT) TO service_role;
  END IF;
END;
$$;
-- END admin_keys

-- Same text as migrations/006_approvals.sql (a test keeps them identical).
-- BEGIN approvals
-- What a person is asked to approve. The action is fixed when the row is made: a
-- trigger refuses any later change to it, and any step the lifecycle does not have.
-- "claimed" means the agent took the approval to act on it. AIVIL never knows
-- whether the action happened; "reported_..." is only what the agent said.
CREATE TABLE IF NOT EXISTS public.approval_requests (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  developer_id        UUID NOT NULL REFERENCES public.developers(id),
  agent_id            TEXT NOT NULL REFERENCES public.agents(id),
  audit_id            UUID NOT NULL UNIQUE REFERENCES public.audit_log(id),
  -- No foreign key: it would lock the key row while the agent row is held, and a
  -- key rotation takes the two the other way round.
  requested_by_key_id UUID NOT NULL,
  action_type         TEXT NOT NULL,
  action_domain       TEXT NOT NULL,
  action_amount       NUMERIC(14,2) NOT NULL CHECK (action_amount > 0),
  action_description  TEXT NOT NULL,
  policy              JSONB NOT NULL,
  policy_reason       TEXT NOT NULL,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  expires_at          TIMESTAMPTZ NOT NULL,
  state               TEXT NOT NULL DEFAULT 'pending' CHECK (state IN
    ('pending', 'approved', 'rejected', 'expired', 'cancelled', 'claimed', 'reported_executed', 'reported_failed')),
  decided_by          UUID,
  decided_at          TIMESTAMPTZ,
  execute_by          TIMESTAMPTZ,
  claimed_at          TIMESTAMPTZ,
  reported_at         TIMESTAMPTZ,
  external_ref        TEXT,
  cancel_reason       TEXT
);
CREATE INDEX IF NOT EXISTS idx_approvals_agent     ON public.approval_requests (agent_id, state);
CREATE INDEX IF NOT EXISTS idx_approvals_developer ON public.approval_requests (developer_id, created_at DESC);

-- Every step and every attempt, append-only. Kept apart from audit_log, whose
-- rows are counted against the plan's monthly quota.
CREATE TABLE IF NOT EXISTS public.approval_events (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  request_id   UUID NOT NULL REFERENCES public.approval_requests(id),
  agent_id     TEXT NOT NULL,
  developer_id UUID NOT NULL,
  event        TEXT NOT NULL,
  actor_type   TEXT NOT NULL CHECK (actor_type IN ('owner', 'key', 'system')),
  actor_id     TEXT,
  detail       JSONB NOT NULL DEFAULT '{}',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS idx_approval_events_request ON public.approval_events (request_id, id);

ALTER TABLE public.approval_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.approval_events   ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.approval_requests_guard() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = public, pg_temp
AS $$
DECLARE
  lifecycle TEXT[] := ARRAY['state', 'decided_by', 'decided_at', 'execute_by', 'claimed_at',
                            'reported_at', 'external_ref', 'cancel_reason'];
  name TEXT;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'pending' OR NEW.decided_at IS NOT NULL OR NEW.execute_by IS NOT NULL
       OR NEW.claimed_at IS NOT NULL OR NEW.reported_at IS NOT NULL THEN
      RAISE EXCEPTION 'an approval request starts as pending';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP <> 'UPDATE' THEN RAISE EXCEPTION 'approval requests are never deleted'; END IF;

  IF (to_jsonb(NEW) - lifecycle) IS DISTINCT FROM (to_jsonb(OLD) - lifecycle) THEN
    RAISE EXCEPTION 'the action of an approval request cannot be changed';
  END IF;
  IF NOT ((OLD.state = 'pending'  AND NEW.state IN ('approved', 'rejected', 'expired', 'cancelled'))
       OR (OLD.state = 'approved' AND NEW.state IN ('claimed', 'rejected', 'expired', 'cancelled'))
       OR (OLD.state = 'claimed'  AND NEW.state IN ('reported_executed', 'reported_failed'))) THEN
    RAISE EXCEPTION 'an approval request cannot go from % to %', OLD.state, NEW.state;
  END IF;
  FOREACH name IN ARRAY lifecycle LOOP
    IF name <> 'state' AND to_jsonb(OLD)->>name IS NOT NULL AND to_jsonb(NEW)->>name IS DISTINCT FROM to_jsonb(OLD)->>name THEN
      RAISE EXCEPTION '% is already set', name;
    END IF;
  END LOOP;
  IF NEW.state = 'approved' AND (NEW.decided_by IS NULL OR NEW.decided_at IS NULL OR NEW.execute_by IS NULL) THEN
    RAISE EXCEPTION 'an approval needs who, when and until when';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS approval_requests_guard ON public.approval_requests;
CREATE TRIGGER approval_requests_guard BEFORE INSERT OR UPDATE OR DELETE ON public.approval_requests
  FOR EACH ROW EXECUTE FUNCTION public.approval_requests_guard();

CREATE OR REPLACE FUNCTION public.approval_history_guard() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'the approval history is append-only';
END;
$$;
DROP TRIGGER IF EXISTS approval_events_append_only ON public.approval_events;
CREATE TRIGGER approval_events_append_only BEFORE UPDATE OR DELETE ON public.approval_events
  FOR EACH ROW EXECUTE FUNCTION public.approval_history_guard();
DROP TRIGGER IF EXISTS approval_events_no_truncate ON public.approval_events;
CREATE TRIGGER approval_events_no_truncate BEFORE TRUNCATE ON public.approval_events
  FOR EACH STATEMENT EXECUTE FUNCTION public.approval_history_guard();
DROP TRIGGER IF EXISTS approval_requests_no_truncate ON public.approval_requests;
CREATE TRIGGER approval_requests_no_truncate BEFORE TRUNCATE ON public.approval_requests
  FOR EACH STATEMENT EXECUTE FUNCTION public.approval_history_guard();

CREATE OR REPLACE FUNCTION public.approval_event(
  p_request_id UUID, p_event TEXT, p_actor_type TEXT, p_actor_id TEXT, p_detail JSONB DEFAULT '{}'
) RETURNS VOID
LANGUAGE sql SET search_path = public, pg_temp
AS $$
  INSERT INTO public.approval_events (request_id, agent_id, developer_id, event, actor_type, actor_id, detail)
  SELECT id, agent_id, developer_id, p_event, p_actor_type, p_actor_id, COALESCE(p_detail, '{}')
    FROM public.approval_requests WHERE id = p_request_id;
$$;

-- Money an owner has approved that is not yet claimed. It counts against the daily limit.
CREATE OR REPLACE FUNCTION public.approval_held(p_agent_id TEXT, p_except UUID DEFAULT NULL) RETURNS NUMERIC
LANGUAGE sql VOLATILE SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(SUM(action_amount), 0) FROM public.approval_requests
   WHERE agent_id = p_agent_id AND state = 'approved' AND execute_by > clock_timestamp()
     AND id IS DISTINCT FROM p_except;
$$;

-- A change of policy or status ends every open approval of the agent: what was
-- asked was judged under the old one, and reactivating must not revive it.
CREATE OR REPLACE FUNCTION public.approvals_cancel_for_agent() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = public, pg_temp
AS $$
DECLARE r RECORD; why TEXT;
BEGIN
  why := CASE WHEN OLD.status IS DISTINCT FROM NEW.status THEN 'agent ' || NEW.status ELSE 'policy changed' END;
  FOR r IN SELECT id FROM public.approval_requests
            WHERE agent_id = NEW.id AND state IN ('pending', 'approved') ORDER BY id FOR UPDATE LOOP
    UPDATE public.approval_requests SET state = 'cancelled', cancel_reason = why WHERE id = r.id;
    PERFORM public.approval_event(r.id, 'cancelled', 'system', NULL, jsonb_build_object('reason', why));
  END LOOP;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS approvals_cancel_for_agent ON public.agents;
CREATE TRIGGER approvals_cancel_for_agent AFTER UPDATE ON public.agents
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status OR OLD.policy IS DISTINCT FROM NEW.policy)
  EXECUTE FUNCTION public.approvals_cancel_for_agent();

-- A revoked or rotated key loses its open approvals.
CREATE OR REPLACE FUNCTION public.approvals_cancel_for_key() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = public, pg_temp
AS $$
DECLARE r RECORD;
BEGIN
  -- Agent rows first, then requests: the same order as everywhere else.
  PERFORM 1 FROM public.agents WHERE id IN (
    SELECT agent_id FROM public.approval_requests WHERE requested_by_key_id = NEW.id AND state IN ('pending', 'approved')
  ) ORDER BY id FOR NO KEY UPDATE;
  FOR r IN SELECT id FROM public.approval_requests
            WHERE requested_by_key_id = NEW.id AND state IN ('pending', 'approved') ORDER BY id FOR UPDATE LOOP
    UPDATE public.approval_requests SET state = 'cancelled', cancel_reason = 'key revoked' WHERE id = r.id;
    PERFORM public.approval_event(r.id, 'cancelled', 'system', NULL, jsonb_build_object('reason', 'key revoked'));
  END LOOP;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS approvals_cancel_for_key ON public.api_keys;
CREATE TRIGGER approvals_cancel_for_key AFTER UPDATE ON public.api_keys
  FOR EACH ROW WHEN (OLD.is_active AND NOT NEW.is_active)
  EXECUTE FUNCTION public.approvals_cancel_for_key();

-- Marks what has run out. Nothing depends on it: every decision reads the clock.
CREATE OR REPLACE FUNCTION public.expire_approvals(p_developer_id UUID) RETURNS JSONB
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp
AS $$
DECLARE r RECORD; n INTEGER := 0;
BEGIN
  FOR r IN SELECT id FROM public.approval_requests
            WHERE developer_id = p_developer_id
              AND ((state = 'pending' AND expires_at <= clock_timestamp())
                OR (state = 'approved' AND execute_by <= clock_timestamp()))
            FOR UPDATE SKIP LOCKED LOOP
    UPDATE public.approval_requests SET state = 'expired' WHERE id = r.id;
    PERFORM public.approval_event(r.id, 'expired', 'system', NULL);
    n := n + 1;
  END LOOP;
  RETURN jsonb_build_object('expired', n);
END;
$$;

-- The owner's answer. The server calls it only for a signed-in owner, and for an
-- approval only after checking the password. Refusals are returned, not raised,
-- so that the attempt stays on record.
CREATE OR REPLACE FUNCTION public.decide_approval(
  p_developer_id UUID, p_request_id UUID, p_approve BOOLEAN
) RETURNS JSONB
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp
AS $$
DECLARE
  r       public.approval_requests%ROWTYPE;
  a       public.agents%ROWTYPE;
  t       TIMESTAMPTZ;
  spent   NUMERIC;
  problem TEXT;
  verb    TEXT := CASE WHEN p_approve THEN 'approve' ELSE 'reject' END;
BEGIN
  IF p_approve IS NULL THEN RAISE EXCEPTION 'no decision'; END IF;
  SELECT * INTO r FROM public.approval_requests WHERE id = p_request_id AND developer_id = p_developer_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('result', 'not_found'); END IF;
  SELECT * INTO a FROM public.agents WHERE id = r.agent_id FOR UPDATE;
  SELECT * INTO r FROM public.approval_requests WHERE id = p_request_id FOR UPDATE;
  t := clock_timestamp();

  IF (r.state = 'pending' AND r.expires_at <= t) OR (r.state = 'approved' AND r.execute_by <= t) THEN
    UPDATE public.approval_requests SET state = 'expired' WHERE id = r.id;
    PERFORM public.approval_event(r.id, 'expired', 'system', NULL);
    PERFORM public.approval_event(r.id, verb || '_refused', 'owner', p_developer_id::TEXT, '{"code":"expired"}');
    RETURN jsonb_build_object('result', 'expired', 'state', 'expired');
  END IF;
  IF r.state = 'expired' THEN
    PERFORM public.approval_event(r.id, verb || '_refused', 'owner', p_developer_id::TEXT, '{"code":"expired"}');
    RETURN jsonb_build_object('result', 'expired', 'state', 'expired');
  END IF;
  -- The same answer twice changes nothing.
  IF (p_approve AND r.state = 'approved') OR (NOT p_approve AND r.state = 'rejected') THEN
    RETURN jsonb_build_object('result', 'unchanged', 'state', r.state);
  END IF;

  IF NOT p_approve THEN
    IF r.state NOT IN ('pending', 'approved') THEN
      problem := 'wrong_state';
    END IF;
  ELSIF r.state <> 'pending' THEN
    problem := 'wrong_state';
  ELSIF a.status <> 'active' THEN
    problem := 'agent_inactive';
  ELSIF a.policy IS DISTINCT FROM r.policy THEN
    problem := 'policy_changed';
  ELSIF NOT EXISTS (SELECT 1 FROM public.api_keys WHERE id = r.requested_by_key_id AND is_active) THEN
    problem := 'key_revoked';
  ELSE
    spent := CASE WHEN a.last_audit_date IS NOT NULL AND (a.last_audit_date AT TIME ZONE 'UTC')::DATE >= (t AT TIME ZONE 'UTC')::DATE
                  THEN a.spent_today ELSE 0 END;
    IF spent + public.approval_held(a.id, r.id) + r.action_amount > COALESCE((a.policy->>'spending_limit')::NUMERIC, 100) THEN
      problem := 'over_limit';
    END IF;
  END IF;

  IF problem IS NOT NULL THEN
    PERFORM public.approval_event(r.id, verb || '_refused', 'owner', p_developer_id::TEXT, jsonb_build_object('code', problem));
    RETURN jsonb_build_object('result', problem, 'state', r.state);
  END IF;

  IF p_approve THEN
    UPDATE public.approval_requests
       SET state = 'approved', decided_by = p_developer_id, decided_at = t, execute_by = t + INTERVAL '1 hour'
     WHERE id = r.id;
  ELSE
    UPDATE public.approval_requests
       SET state = 'rejected', decided_by = COALESCE(decided_by, p_developer_id), decided_at = COALESCE(decided_at, t)
     WHERE id = r.id;
  END IF;
  PERFORM public.approval_event(r.id, CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END, 'owner', p_developer_id::TEXT);
  RETURN jsonb_build_object('result', 'ok', 'state', CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END);
END;
$$;

-- The agent takes an approval, once, to do exactly what was approved. From here the
-- amount counts as spent, as an APPROVED audit does.
CREATE OR REPLACE FUNCTION public.claim_approval(
  p_developer_id UUID, p_agent_id TEXT, p_key_id UUID, p_request_id UUID,
  p_type TEXT, p_domain TEXT, p_amount NUMERIC, p_description TEXT
) RETURNS JSONB
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp
AS $$
DECLARE
  r       public.approval_requests%ROWTYPE;
  a       public.agents%ROWTYPE;
  t       TIMESTAMPTZ;
  today   DATE;
  spent   NUMERIC;
  live    BOOLEAN;
  problem TEXT;
BEGIN
  SELECT * INTO r FROM public.approval_requests
   WHERE id = p_request_id AND developer_id = p_developer_id AND agent_id = p_agent_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('result', 'not_found'); END IF;
  -- Key, then agent, then request. A revocation that committed first is seen here;
  -- one that starts now waits until this is over.
  SELECT is_active INTO live FROM public.api_keys WHERE id = p_key_id AND developer_id = p_developer_id FOR SHARE;
  SELECT * INTO a FROM public.agents WHERE id = r.agent_id FOR UPDATE;
  SELECT * INTO r FROM public.approval_requests WHERE id = p_request_id FOR UPDATE;
  t := clock_timestamp();
  today := (t AT TIME ZONE 'UTC')::DATE;
  spent := CASE WHEN a.last_audit_date IS NOT NULL AND (a.last_audit_date AT TIME ZONE 'UTC')::DATE >= today
                THEN a.spent_today ELSE 0 END;

  IF live IS NOT TRUE THEN problem := 'key_revoked';
  ELSIF p_key_id IS DISTINCT FROM r.requested_by_key_id THEN problem := 'wrong_key';
  ELSIF r.state IN ('claimed', 'reported_executed', 'reported_failed') THEN problem := 'already_claimed';
  ELSIF r.state = 'pending' AND r.expires_at > t THEN problem := 'not_approved';
  ELSIF r.state IN ('rejected', 'cancelled', 'expired') THEN problem := r.state;
  ELSIF r.state = 'pending' OR r.execute_by <= t THEN
    UPDATE public.approval_requests SET state = 'expired' WHERE id = r.id;
    PERFORM public.approval_event(r.id, 'expired', 'system', NULL);
    problem := 'expired';
  ELSIF p_type IS DISTINCT FROM r.action_type OR p_domain IS DISTINCT FROM r.action_domain
     OR p_amount IS DISTINCT FROM r.action_amount OR p_description IS DISTINCT FROM r.action_description THEN
    problem := 'mismatch';
  ELSIF a.status <> 'active' THEN problem := 'agent_inactive';
  ELSIF a.policy IS DISTINCT FROM r.policy THEN problem := 'policy_changed';
  ELSIF spent + public.approval_held(a.id, r.id) + r.action_amount > COALESCE((a.policy->>'spending_limit')::NUMERIC, 100) THEN
    problem := 'over_limit';
  END IF;

  IF problem IS NOT NULL THEN
    PERFORM public.approval_event(r.id, 'claim_refused', 'key', p_key_id::TEXT, jsonb_build_object(
      'code', problem, 'sent', jsonb_build_object('type', p_type, 'domain', p_domain, 'amount', p_amount, 'description', p_description)));
    RETURN jsonb_build_object('result', problem);
  END IF;

  UPDATE public.approval_requests SET state = 'claimed', claimed_at = t WHERE id = r.id;
  UPDATE public.agents SET
    spent_today     = spent + r.action_amount,
    spent_lifetime  = spent_lifetime + r.action_amount,
    transactions    = transactions + 1,
    last_audit_date = GREATEST(COALESCE(last_audit_date, t), t)
  WHERE id = a.id;
  IF NOT FOUND THEN RAISE EXCEPTION 'agent update failed'; END IF;
  PERFORM public.approval_event(r.id, 'claimed', 'key', p_key_id::TEXT);
  RETURN jsonb_build_object('result', 'ok', 'claimed_at', t);
END;
$$;

-- What the agent says happened. It moves no money: a claimed amount stays counted,
-- so that reporting a failure cannot free budget.
CREATE OR REPLACE FUNCTION public.report_execution(
  p_developer_id UUID, p_agent_id TEXT, p_key_id UUID, p_request_id UUID, p_outcome TEXT, p_reference TEXT
) RETURNS JSONB
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp
AS $$
DECLARE
  r      public.approval_requests%ROWTYPE;
  target TEXT;
  problem TEXT;
BEGIN
  IF p_outcome IS NULL OR p_outcome NOT IN ('executed', 'failed') THEN RAISE EXCEPTION 'invalid outcome'; END IF;
  target := 'reported_' || p_outcome;
  SELECT * INTO r FROM public.approval_requests
   WHERE id = p_request_id AND developer_id = p_developer_id AND agent_id = p_agent_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('result', 'not_found'); END IF;

  IF p_key_id IS DISTINCT FROM r.requested_by_key_id THEN problem := 'wrong_key';
  ELSIF r.state = target THEN RETURN jsonb_build_object('result', 'unchanged', 'state', r.state);
  ELSIF r.state IN ('reported_executed', 'reported_failed') THEN problem := 'conflict';
  ELSIF r.state <> 'claimed' THEN problem := 'not_claimed';
  END IF;

  IF problem IS NOT NULL THEN
    PERFORM public.approval_event(r.id, 'report_refused', 'key', p_key_id::TEXT, jsonb_build_object('code', problem, 'outcome', p_outcome));
    RETURN jsonb_build_object('result', problem);
  END IF;
  UPDATE public.approval_requests SET state = target, reported_at = clock_timestamp(), external_ref = p_reference WHERE id = r.id;
  PERFORM public.approval_event(r.id, target, 'key', p_key_id::TEXT, jsonb_build_object('reference', p_reference));
  RETURN jsonb_build_object('result', 'ok', 'state', target);
END;
$$;

-- Only the server's service role may read or write any of this.
DO $$
DECLARE r TEXT; f TEXT;
BEGIN
  REVOKE ALL ON public.approval_requests, public.approval_events FROM PUBLIC;
  FOREACH f IN ARRAY ARRAY[
    'public.approval_event(UUID, TEXT, TEXT, TEXT, JSONB)', 'public.approval_held(TEXT, UUID)',
    'public.expire_approvals(UUID)', 'public.decide_approval(UUID, UUID, BOOLEAN)',
    'public.claim_approval(UUID, TEXT, UUID, UUID, TEXT, TEXT, NUMERIC, TEXT)',
    'public.report_execution(UUID, TEXT, UUID, UUID, TEXT, TEXT)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON public.approval_requests, public.approval_events FROM %I', r);
      FOREACH f IN ARRAY ARRAY[
        'public.approval_event(UUID, TEXT, TEXT, TEXT, JSONB)', 'public.approval_held(TEXT, UUID)',
        'public.expire_approvals(UUID)', 'public.decide_approval(UUID, UUID, BOOLEAN)',
        'public.claim_approval(UUID, TEXT, UUID, UUID, TEXT, TEXT, NUMERIC, TEXT)',
        'public.report_execution(UUID, TEXT, UUID, UUID, TEXT, TEXT)'] LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r);
      END LOOP;
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    -- Supabase grants new tables widely by default, so take that back first.
    REVOKE ALL ON public.approval_requests, public.approval_events FROM service_role;
    GRANT SELECT, INSERT, UPDATE ON public.approval_requests TO service_role;
    GRANT SELECT, INSERT ON public.approval_events TO service_role;
    FOREACH f IN ARRAY ARRAY[
      'public.approval_event(UUID, TEXT, TEXT, TEXT, JSONB)', 'public.approval_held(TEXT, UUID)',
      'public.expire_approvals(UUID)', 'public.decide_approval(UUID, UUID, BOOLEAN)',
      'public.claim_approval(UUID, TEXT, UUID, UUID, TEXT, TEXT, NUMERIC, TEXT)',
      'public.report_execution(UUID, TEXT, UUID, UUID, TEXT, TEXT)'] LOOP
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
    END LOOP;
  END IF;
END;
$$;
-- END approvals

-- Same text as migrations/007_risk_review.sql (a test keeps them identical).
-- A warned request can cost nothing and still need a person.
ALTER TABLE public.approval_requests DROP CONSTRAINT IF EXISTS approval_requests_action_amount_check;
ALTER TABLE public.approval_requests ADD CONSTRAINT approval_requests_action_amount_check CHECK (action_amount >= 0);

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
  -- An agent is suspended at its 30th blocked request since it was last reactivated.
  suspend := o->>'verdict' = 'BLOCKED' AND COALESCE(a.policy->>'rogue_detection', 'automatic') <> 'manual'
    AND (SELECT count(*) FROM public.audit_log l WHERE l.agent_id = a.id AND l.verdict = 'BLOCKED'
           AND NOT COALESCE('MANUALLY_SUSPENDED' = ANY(l.flags), false)
           AND l.created_at > COALESCE((SELECT max(r.created_at) FROM public.audit_log r
                 WHERE r.agent_id = a.id AND 'MANUALLY_REACTIVATED' = ANY(r.flags)), '-infinity')) >= 29;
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
    verdict, reason, flags, signature, jurisdiction, created_at
  ) VALUES (
    a.id, a.developer_id, COALESCE(NULLIF(p_action->>'type', ''), 'unknown'),
    COALESCE(p_action->>'domain', ''), p_amount, COALESCE(p_action->>'description', ''),
    verdict, reason, flags, o->>'signature', a.jurisdiction, p_now
  ) RETURNING id INTO log_id;

  UPDATE public.agents SET
    status          = CASE WHEN suspend THEN 'suspended' ELSE status END,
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
    'flags', to_jsonb(flags), 'auto_suspended', suspend,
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

-- Same text as migrations/004_webhook_secret.sql (a test keeps them identical).
-- BEGIN webhook_secret
-- The secret itself is not stored: the server derives it from its own signing
-- secret, the developer's id and this number. Rotating raises the number.
ALTER TABLE public.developers ADD COLUMN IF NOT EXISTS webhook_secret_version INTEGER NOT NULL DEFAULT 1;
-- END webhook_secret

COMMIT;

-- BEGIN agent_tasks
ALTER TABLE public.agents ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS public.agent_tasks (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  developer_id UUID NOT NULL REFERENCES public.developers(id) ON DELETE CASCADE,
  agent_id     TEXT NOT NULL REFERENCES public.agents(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'done', 'failed')),
  cost_usd     NUMERIC(12,4) NOT NULL DEFAULT 0 CHECK (cost_usd >= 0 AND cost_usd <= 1000000),
  note         TEXT,
  started_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at  TIMESTAMPTZ
);
-- One running task of a name per account, so two agents do not do the same work.
CREATE UNIQUE INDEX IF NOT EXISTS agent_tasks_one_running ON public.agent_tasks (developer_id, lower(name)) WHERE status = 'running';
CREATE INDEX IF NOT EXISTS agent_tasks_recent ON public.agent_tasks (developer_id, started_at DESC);

ALTER TABLE public.agent_tasks ENABLE ROW LEVEL SECURITY;

-- Only the server's service role may touch it.
REVOKE ALL ON public.agent_tasks FROM PUBLIC;
DO $$
DECLARE r TEXT;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON public.agent_tasks FROM %I', r);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT SELECT, INSERT, UPDATE ON public.agent_tasks TO service_role;
  END IF;
END;
$$;
-- END agent_tasks

-- BEGIN delegation
ALTER TABLE public.agents ADD COLUMN IF NOT EXISTS parent_id TEXT REFERENCES public.agents(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS agents_parent ON public.agents (parent_id) WHERE parent_id IS NOT NULL;

-- Creates the helper and moves its budget in one step, so that two delegations at
-- once cannot both spend the same money.
CREATE OR REPLACE FUNCTION public.delegate_agent(
  p_developer_id  UUID,
  p_parent_id     TEXT,
  p_parent_policy JSONB,   -- the policy the helper's rules were built from
  p_child         JSONB,
  p_limit         NUMERIC
) RETURNS JSONB
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp
AS $$
DECLARE
  a     public.agents%ROWTYPE;
  spent NUMERIC;
  total NUMERIC;
  depth INTEGER;
BEGIN
  IF p_limit IS NULL OR NOT (p_limit >= 0 AND p_limit <= 1000000000) OR p_limit <> round(p_limit, 2) THEN
    RAISE EXCEPTION 'invalid amount';
  END IF;
  SELECT * INTO a FROM public.agents WHERE id = p_parent_id AND developer_id = p_developer_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('result', 'not_found'); END IF;
  IF a.status <> 'active' THEN RETURN jsonb_build_object('result', 'inactive'); END IF;
  IF a.policy IS DISTINCT FROM p_parent_policy THEN RETURN jsonb_build_object('result', 'policy_changed'); END IF;

  WITH RECURSIVE up AS (
    SELECT a.parent_id AS id
    UNION ALL SELECT x.parent_id FROM public.agents x JOIN up ON x.id = up.id
  ) SELECT count(id) INTO depth FROM up;
  IF depth >= 3 THEN RETURN jsonb_build_object('result', 'too_deep'); END IF;

  spent := CASE WHEN a.last_audit_date IS NOT NULL AND (a.last_audit_date AT TIME ZONE 'UTC')::DATE >= (now() AT TIME ZONE 'UTC')::DATE
                THEN a.spent_today ELSE 0 END;
  total := COALESCE((a.policy->>'spending_limit')::NUMERIC, 100);
  IF p_limit > total - spent - public.approval_held(a.id) THEN
    RETURN jsonb_build_object('result', 'no_budget', 'available', GREATEST(0, total - spent - public.approval_held(a.id)));
  END IF;

  INSERT INTO public.agents (id, did, developer_id, parent_id, name, role, owner, purpose, jurisdiction, public_key, birth_hash, policy)
  VALUES (p_child->>'id', p_child->>'did', a.developer_id, a.id, p_child->>'name', p_child->>'role', a.owner,
    p_child->>'purpose', a.jurisdiction, p_child->>'public_key', p_child->>'birth_hash', p_child->'policy');
  UPDATE public.agents SET policy = jsonb_set(a.policy, '{spending_limit}', to_jsonb(total - p_limit)) WHERE id = a.id;
  RETURN jsonb_build_object('result', 'ok', 'remaining', total - p_limit);
END;
$$;

-- Stopping a parent, by any route, stops its helpers, and theirs.
CREATE OR REPLACE FUNCTION public.agents_stop_helpers() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp
AS $$
DECLARE h RECORD;
BEGIN
  FOR h IN UPDATE public.agents SET status = 'suspended' WHERE parent_id = NEW.id AND status = 'active' RETURNING id, developer_id LOOP
    INSERT INTO public.audit_log (agent_id, developer_id, action_type, action_description, verdict, reason, flags)
    VALUES (h.id, h.developer_id, 'SUSPEND', 'The agent it works for was stopped', 'BLOCKED',
      'The agent it works for was stopped', ARRAY['MANUALLY_SUSPENDED', 'PARENT_STOPPED']);
  END LOOP;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS agents_stop_helpers ON public.agents;
CREATE TRIGGER agents_stop_helpers AFTER UPDATE OF status ON public.agents
  FOR EACH ROW WHEN (NEW.status <> 'active' AND OLD.status = 'active')
  EXECUTE FUNCTION public.agents_stop_helpers();

-- A helper cannot run while the agent it works for is stopped.
CREATE OR REPLACE FUNCTION public.agents_helper_guard() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.agents p WHERE p.id = NEW.parent_id AND p.status <> 'active') THEN
    RAISE EXCEPTION 'the parent agent is not active';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS agents_helper_guard ON public.agents;
CREATE TRIGGER agents_helper_guard BEFORE UPDATE OF status ON public.agents
  FOR EACH ROW WHEN (NEW.status = 'active' AND OLD.status <> 'active' AND NEW.parent_id IS NOT NULL)
  EXECUTE FUNCTION public.agents_helper_guard();

REVOKE ALL ON FUNCTION public.delegate_agent(UUID, TEXT, JSONB, JSONB, NUMERIC) FROM PUBLIC;
DO $$
DECLARE r TEXT;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION public.delegate_agent(UUID, TEXT, JSONB, JSONB, NUMERIC) FROM %I', r);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION public.delegate_agent(UUID, TEXT, JSONB, JSONB, NUMERIC) TO service_role;
  END IF;
END;
$$;
-- END delegation

-- BEGIN return_budget
-- AFTER, not BEFORE: "stop all" updates parent and helper in one statement.
CREATE OR REPLACE FUNCTION public.agents_return_budget() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp
AS $$
DECLARE
  me     public.agents%ROWTYPE;
  boss   public.agents%ROWTYPE;
  amount NUMERIC;
  used   NUMERIC;
  today  DATE := (now() AT TIME ZONE 'UTC')::DATE;
BEGIN
  SELECT * INTO me FROM public.agents WHERE id = NEW.id FOR UPDATE;
  amount := COALESCE((me.policy->>'spending_limit')::NUMERIC, 0);
  IF amount <= 0 THEN RETURN NULL; END IF;

  -- The nearest one above that is still running, or else the top one.
  SELECT * INTO boss FROM public.agents WHERE id = me.parent_id FOR UPDATE;
  WHILE boss.status <> 'active' AND boss.parent_id IS NOT NULL LOOP
    SELECT * INTO boss FROM public.agents WHERE id = boss.parent_id FOR UPDATE;
  END LOOP;
  IF boss.id IS NULL THEN RETURN NULL; END IF;

  -- What the helper already spent today stays spent.
  used := CASE WHEN (me.last_audit_date AT TIME ZONE 'UTC')::DATE >= today THEN me.spent_today ELSE 0 END;
  UPDATE public.agents SET
    policy = jsonb_set(policy, '{spending_limit}', to_jsonb(COALESCE((policy->>'spending_limit')::NUMERIC, 100) + amount)),
    spent_today = CASE WHEN used > 0 THEN used + CASE WHEN (last_audit_date AT TIME ZONE 'UTC')::DATE >= today THEN spent_today ELSE 0 END ELSE spent_today END,
    last_audit_date = CASE WHEN used > 0 THEN GREATEST(COALESCE(last_audit_date, now()), now()) ELSE last_audit_date END
  WHERE id = boss.id;
  UPDATE public.agents SET policy = jsonb_set(policy, '{spending_limit}', '0') WHERE id = me.id;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS agents_return_budget ON public.agents;
CREATE TRIGGER agents_return_budget AFTER UPDATE OF status ON public.agents
  FOR EACH ROW WHEN (OLD.status = 'active' AND NEW.status <> 'active' AND NEW.parent_id IS NOT NULL)
  EXECUTE FUNCTION public.agents_return_budget();

-- A stopped helper's budget can never go back up, or the money would exist twice.
CREATE OR REPLACE FUNCTION public.agents_stopped_budget() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp
AS $$
BEGIN
  IF (NEW.policy->>'spending_limit')::NUMERIC > (OLD.policy->>'spending_limit')::NUMERIC THEN
    NEW.policy := jsonb_set(NEW.policy, '{spending_limit}', OLD.policy->'spending_limit');
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS agents_stopped_budget ON public.agents;
CREATE TRIGGER agents_stopped_budget BEFORE UPDATE OF policy ON public.agents
  FOR EACH ROW WHEN (OLD.status <> 'active' AND NEW.parent_id IS NOT NULL)
  EXECUTE FUNCTION public.agents_stopped_budget();
-- END return_budget

-- BEGIN task_waiting
ALTER TABLE public.agent_tasks ADD COLUMN IF NOT EXISTS waits_for UUID[] NOT NULL DEFAULT '{}';
ALTER TABLE public.agent_tasks DROP CONSTRAINT IF EXISTS agent_tasks_status_check;
ALTER TABLE public.agent_tasks ADD CONSTRAINT agent_tasks_status_check CHECK (status IN ('waiting', 'running', 'done', 'failed', 'skipped'));
-- A waiting task holds its name too, so the same work is not queued twice.
DROP INDEX IF EXISTS public.agent_tasks_one_running;
CREATE UNIQUE INDEX agent_tasks_one_running ON public.agent_tasks (developer_id, lower(name)) WHERE status IN ('waiting', 'running');
-- END task_waiting

-- BEGIN company_rules
CREATE TABLE IF NOT EXISTS public.account_rules (
  developer_id                UUID PRIMARY KEY REFERENCES public.developers(id) ON DELETE CASCADE,
  blocked_topics              TEXT[] NOT NULL DEFAULT '{}',
  restricted_domains          TEXT[] NOT NULL DEFAULT '{}',
  requires_human_signoff_over NUMERIC(14,2) CHECK (requires_human_signoff_over >= 0),
  daily_spending_limit        NUMERIC(14,2) CHECK (daily_spending_limit >= 0),
  updated_at                  TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- What all agents of an account spent on a day.
CREATE TABLE IF NOT EXISTS public.account_spend (
  developer_id UUID NOT NULL REFERENCES public.developers(id) ON DELETE CASCADE,
  day          DATE NOT NULL,
  spent        NUMERIC(14,2) NOT NULL DEFAULT 0,
  PRIMARY KEY (developer_id, day)
);

-- Counted where an agent's lifetime total grows, which is only ever real spending.
-- The day's row is locked, so two agents cannot both take the last of the total.
CREATE OR REPLACE FUNCTION public.account_spend_count() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp
AS $$
DECLARE
  total NUMERIC;
  cap   NUMERIC;
BEGIN
  INSERT INTO public.account_spend AS s (developer_id, day, spent)
  VALUES (NEW.developer_id, (clock_timestamp() AT TIME ZONE 'UTC')::DATE, NEW.spent_lifetime - OLD.spent_lifetime)
  ON CONFLICT (developer_id, day) DO UPDATE SET spent = s.spent + EXCLUDED.spent
  RETURNING spent INTO total;
  SELECT daily_spending_limit INTO cap FROM public.account_rules WHERE developer_id = NEW.developer_id;
  IF total > cap THEN RAISE EXCEPTION 'company daily spending limit reached'; END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS account_spend_count ON public.agents;
CREATE TRIGGER account_spend_count AFTER UPDATE OF spent_lifetime ON public.agents
  FOR EACH ROW WHEN (NEW.spent_lifetime > OLD.spent_lifetime)
  EXECUTE FUNCTION public.account_spend_count();

ALTER TABLE public.account_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_spend ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.account_rules, public.account_spend FROM PUBLIC;
DO $$
DECLARE r TEXT;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON public.account_rules, public.account_spend FROM %I', r);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT SELECT, INSERT, UPDATE ON public.account_rules, public.account_spend TO service_role;
  END IF;
END;
$$;
-- END company_rules

-- BEGIN budget_sharing
CREATE TABLE IF NOT EXISTS public.budget_loans (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  lender_id   TEXT NOT NULL REFERENCES public.agents(id) ON DELETE CASCADE,
  borrower_id TEXT NOT NULL REFERENCES public.agents(id) ON DELETE CASCADE,
  day         DATE NOT NULL,
  amount      NUMERIC(14,2) NOT NULL CHECK (amount > 0)
);
CREATE INDEX IF NOT EXISTS budget_loans_lender ON public.budget_loans (lender_id, day);
CREATE INDEX IF NOT EXISTS budget_loans_borrower ON public.budget_loans (borrower_id, day);

-- What of today's budget is already spoken for. Every limit check uses this, so
-- lending counts against the lender and for the borrower, with no policy change.
-- A stopped borrower's loans no longer count: what it spent went back to the
-- lender as spent (migration 011).
CREATE OR REPLACE FUNCTION public.approval_held(p_agent_id TEXT, p_except UUID DEFAULT NULL) RETURNS NUMERIC
LANGUAGE sql VOLATILE SET search_path = public, pg_temp
AS $$
  SELECT COALESCE((SELECT SUM(action_amount) FROM public.approval_requests
       WHERE agent_id = p_agent_id AND state = 'approved' AND execute_by > clock_timestamp()
         AND id IS DISTINCT FROM p_except), 0)
    + COALESCE((SELECT SUM(l.amount) FROM public.budget_loans l JOIN public.agents b ON b.id = l.borrower_id
       WHERE l.lender_id = p_agent_id AND b.status = 'active' AND l.day = (clock_timestamp() AT TIME ZONE 'UTC')::DATE), 0)
    - COALESCE((SELECT SUM(amount) FROM public.budget_loans
       WHERE borrower_id = p_agent_id AND day = (clock_timestamp() AT TIME ZONE 'UTC')::DATE), 0);
$$;

-- Borrows only what p_amount is short of, and all of it or nothing.
CREATE OR REPLACE FUNCTION public.borrow_budget(p_developer_id UUID, p_agent_id TEXT, p_amount NUMERIC) RETURNS NUMERIC
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp
AS $$
DECLARE
  me    public.agents%ROWTYPE;
  boss  public.agents%ROWTYPE;
  today DATE;
  short NUMERIC;
  free  NUMERIC;
BEGIN
  IF p_amount IS NULL OR NOT (p_amount > 0 AND p_amount <= 1000000000) THEN RETURN 0; END IF;
  -- Child before parent, the same order as returning a stopped helper's budget.
  SELECT * INTO me FROM public.agents WHERE id = p_agent_id AND developer_id = p_developer_id FOR UPDATE;
  IF NOT FOUND OR me.status <> 'active' OR me.parent_id IS NULL THEN RETURN 0; END IF;
  SELECT * INTO boss FROM public.agents WHERE id = me.parent_id FOR UPDATE;
  IF boss.status <> 'active' OR boss.policy->>'share_budget' IS DISTINCT FROM 'true' THEN RETURN 0; END IF;

  today := (clock_timestamp() AT TIME ZONE 'UTC')::DATE;
  short := CASE WHEN (me.last_audit_date AT TIME ZONE 'UTC')::DATE >= today THEN me.spent_today ELSE 0 END
    + public.approval_held(me.id) + p_amount - COALESCE((me.policy->>'spending_limit')::NUMERIC, 100);
  IF short <= 0 THEN RETURN 0; END IF;
  free := COALESCE((boss.policy->>'spending_limit')::NUMERIC, 100) - public.approval_held(boss.id)
    - CASE WHEN (boss.last_audit_date AT TIME ZONE 'UTC')::DATE >= today THEN boss.spent_today ELSE 0 END;
  IF short > free THEN RETURN 0; END IF;

  INSERT INTO public.budget_loans (lender_id, borrower_id, day, amount) VALUES (boss.id, me.id, today, short);
  RETURN short;
END;
$$;

ALTER TABLE public.budget_loans ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.budget_loans FROM PUBLIC;
REVOKE ALL ON FUNCTION public.borrow_budget(UUID, TEXT, NUMERIC) FROM PUBLIC;
DO $$
DECLARE r TEXT;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON public.budget_loans FROM %I', r);
      EXECUTE format('REVOKE ALL ON FUNCTION public.borrow_budget(UUID, TEXT, NUMERIC) FROM %I', r);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT SELECT, INSERT ON public.budget_loans TO service_role;
    GRANT EXECUTE ON FUNCTION public.borrow_budget(UUID, TEXT, NUMERIC) TO service_role;
  END IF;
END;
$$;
-- END budget_sharing
