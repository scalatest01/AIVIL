-- A stopped helper's daily budget goes back up to the agent it works for. Safe to
-- run more than once; changes no existing rows. Needs migration 010.
BEGIN;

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

COMMIT;
