-- Restricted agent keys, separate from admin keys.
-- Run this in the Supabase SQL Editor AFTER 001 and BEFORE deploying the server
-- that uses it. Without it that server refuses every API key with 503.
-- Safe to run more than once. Existing keys become admin keys and keep working;
-- no row is deleted.

BEGIN;

-- Give up rather than queue all traffic behind a long transaction.
SET LOCAL lock_timeout = '5s';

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

COMMIT;
