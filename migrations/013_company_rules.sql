-- One set of rules for all of an account's agents, and a daily total they share.
-- Safe to run more than once; changes no existing rows. Needs schema 006.
BEGIN;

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

COMMIT;
