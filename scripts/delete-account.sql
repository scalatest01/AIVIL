-- Delete one account and all its records, when its owner asks by email.
--
-- 1. Check the request comes from the account's own address.
-- 2. Take a backup first: this cannot be undone.
-- 3. Supabase > SQL Editor: paste, put the address below, run.
-- 4. Supabase > Authentication > Users: delete the user with that address.
--
-- The decision log and approval history reject deletion on purpose. This lifts that
-- protection for this one transaction: if anything fails, nothing is deleted and
-- the protection stays on.
DO $$
DECLARE
  target TEXT := 'person@example.com';
  dev UUID;
BEGIN
  SELECT id INTO dev FROM public.developers WHERE lower(email) = lower(target);
  IF dev IS NULL THEN
    RAISE EXCEPTION 'no account with that email: nothing was deleted';
  END IF;

  ALTER TABLE public.approval_events   DISABLE TRIGGER approval_events_append_only;
  ALTER TABLE public.approval_requests DISABLE TRIGGER approval_requests_guard;
  ALTER TABLE public.audit_log         DISABLE TRIGGER audit_log_append_only;

  DELETE FROM public.approval_events
   WHERE request_id IN (SELECT id FROM public.approval_requests WHERE developer_id = dev);
  DELETE FROM public.approval_requests WHERE developer_id = dev;
  DELETE FROM public.audit_log WHERE developer_id = dev;
  DELETE FROM public.policy_history
   WHERE agent_id IN (SELECT id FROM public.agents WHERE developer_id = dev);
  DELETE FROM public.api_keys WHERE developer_id = dev;
  DELETE FROM public.agent_tasks WHERE developer_id = dev;
  DELETE FROM public.agents WHERE developer_id = dev;
  DELETE FROM public.developers WHERE id = dev;

  ALTER TABLE public.approval_events   ENABLE TRIGGER approval_events_append_only;
  ALTER TABLE public.approval_requests ENABLE TRIGGER approval_requests_guard;
  ALTER TABLE public.audit_log         ENABLE TRIGGER audit_log_append_only;
END;
$$;
