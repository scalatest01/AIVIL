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

-- Same text as migrations/005_signoff_at_threshold.sql (a test keeps them identical).
-- BEGIN record_audit
-- One call is one transaction: the agent row is locked, the daily limit is checked
-- against the locked values, and the audit record and the agent update commit
-- together or not at all. An amount at or above the sign-off threshold is never
-- approved here: it is escalated (or blocked, if it is also over the limit).
-- The server signs each possible outcome in advance, and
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

  IF p_outcomes ? 'blocked' THEN
    chosen := 'blocked';
  ELSIF p_amount > 0 AND spent + p_amount > COALESCE((a.policy->>'spending_limit')::NUMERIC, 100) THEN
    chosen := 'over_limit';
  ELSIF p_amount > 0 AND p_amount >= COALESCE((a.policy->>'requires_human_signoff_over')::NUMERIC, 50) THEN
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
  -- The server words and signs each outcome, but cannot turn one into another.
  IF verdict <> (CASE chosen WHEN 'approved' THEN 'APPROVED' WHEN 'escalate' THEN 'ESCALATE' ELSE 'BLOCKED' END) THEN
    RAISE EXCEPTION 'outcome % cannot be %', chosen, verdict;
  END IF;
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
    last_audit_date = GREATEST(COALESCE(last_audit_date, decided), decided)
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

-- Same text as migrations/004_webhook_secret.sql (a test keeps them identical).
-- BEGIN webhook_secret
-- The secret itself is not stored: the server derives it from its own signing
-- secret, the developer's id and this number. Rotating raises the number.
ALTER TABLE public.developers ADD COLUMN IF NOT EXISTS webhook_secret_version INTEGER NOT NULL DEFAULT 1;
-- END webhook_secret

COMMIT;
