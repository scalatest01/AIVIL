-- What agents are doing: tasks with their result and reported cost, and when an
-- agent was last heard from. Safe to run more than once; changes no existing rows.
BEGIN;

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

COMMIT;
