-- Atomic rotation of admin keys.
-- Run this in the Supabase SQL Editor AFTER 002 and BEFORE deploying the server
-- that uses it. Without it, rotating an admin key fails; nothing else does.
-- Safe to run more than once. It only adds a function and its permissions.

BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
                 AND table_name = 'api_keys' AND column_name = 'scope') THEN
    RAISE EXCEPTION 'Run 002_agent_keys.sql first.';
  END IF;
END;
$$;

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

COMMIT;
