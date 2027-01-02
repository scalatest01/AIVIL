-- Agents delegating to helper agents. A helper's daily budget is taken out of its
-- parent's, and stopping a parent stops its helpers. Safe to run more than once;
-- changes no existing rows. Needs migration 006.
BEGIN;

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

COMMIT;
