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

COMMIT;
