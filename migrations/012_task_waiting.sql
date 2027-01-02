-- A task can wait for other tasks. Safe to run more than once; changes no
-- existing rows. Needs migration 009.
BEGIN;

-- BEGIN task_waiting
ALTER TABLE public.agent_tasks ADD COLUMN IF NOT EXISTS waits_for UUID[] NOT NULL DEFAULT '{}';
ALTER TABLE public.agent_tasks DROP CONSTRAINT IF EXISTS agent_tasks_status_check;
ALTER TABLE public.agent_tasks ADD CONSTRAINT agent_tasks_status_check CHECK (status IN ('waiting', 'running', 'done', 'failed', 'skipped'));
-- A waiting task holds its name too, so the same work is not queued twice.
DROP INDEX IF EXISTS public.agent_tasks_one_running;
CREATE UNIQUE INDEX agent_tasks_one_running ON public.agent_tasks (developer_id, lower(name)) WHERE status IN ('waiting', 'running');
-- END task_waiting

COMMIT;
