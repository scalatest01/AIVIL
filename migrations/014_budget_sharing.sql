-- An agent that runs out of today's budget may borrow what the agent it works for
-- has not used, if the owner turned sharing on. The loan ends at midnight UTC.
-- Safe to run more than once; changes no existing rows. Needs migrations 006 and
-- 010. Running 006 again undoes part of this, so run this again after it.
BEGIN;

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

COMMIT;
