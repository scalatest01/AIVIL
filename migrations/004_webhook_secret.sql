-- Lets each developer rotate the secret that signs their webhooks.
-- Run this in the Supabase SQL Editor BEFORE deploying the server that uses it.
-- Without it audits keep working, but webhooks are not sent and cannot be
-- registered or rotated.
-- Safe to run more than once. It only adds one column.

BEGIN;

-- BEGIN webhook_secret
-- The secret itself is not stored: the server derives it from its own signing
-- secret, the developer's id and this number. Rotating raises the number.
ALTER TABLE public.developers ADD COLUMN IF NOT EXISTS webhook_secret_version INTEGER NOT NULL DEFAULT 1;
-- END webhook_secret

COMMIT;
