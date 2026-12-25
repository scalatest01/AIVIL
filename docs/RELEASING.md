# Releasing AIVIL

Nothing is released by pushing. A push or merge to `main` runs no deployment: the
API workflow starts only by hand, and `vercel.json` turns off Vercel's automatic
build of `main`. Other branches still get Vercel preview builds.

## One-time setup, before the first launch

GitHub (repository settings):

1. Actions, "Deploy to Server": choose "Disable workflow" now. Do this today, not
   at launch: the copy of the workflow on `main` still deploys on push until this
   change is merged. GitHub keeps it disabled after the merge (same file), so
   enable it again when the new server is ready.
2. Secrets: delete `SERVER_HOST`, `SERVER_USER` and `SERVER_SSH_KEY`. They belong
   to the old server, which no longer exists.
3. Environments: create `production`, limit it to the `main` branch and add
   yourself as a required reviewer. Put these secrets in that environment:
   `PROD_HOST`, `PROD_USER`, `PROD_SSH_KEY` (a new key used only for deploying)
   and `PROD_KNOWN_HOSTS` (the output of `ssh-keyscan <host>`, checked against
   the fingerprint shown on the server's own console).
4. Check that there are no deploy keys or webhooks you do not recognise.

Vercel (project settings):

5. Environments, Production, Branch Tracking: turn off "Auto-assign Custom
   Production Domains". This is a second guard: nothing reaches `aivildev.com`
   until you promote it.
6. Git: delete any Deploy Hooks you do not use.

The new server:

7. Node 24, git and pm2. Clone the repository to `/var/www/aivil-api`, create its
   environment file, run `npm ci --omit=dev`, then
   `pm2 start server-final.js --name aivil-api` and `pm2 save`.
8. Apply `schema.sql` to a new Supabase project. For a database that already
   exists, apply the new files in `migrations/` in order, after a backup.

## Each release

1. Merge to `main` through a pull request. Nothing deploys.
2. If the release has a database migration, back up, then apply it.
3. API: Actions, "Deploy API (manual)", "Run workflow" on `main`, type `deploy`.
   It runs the tests, then `scripts/deploy-server.sh` on the server, which goes
   back to the previous version if the new one cannot reach its database.
4. Website: in Vercel, Deployments, "Create Deployment", choose the same commit,
   then promote it to production. Check the site signs in against the new API.
The MCP server and the daily summary job are not restarted by the workflow.

## Without GitHub

On the server, from a copy of the repository:

    bash scripts/deploy-server.sh <full commit id>

## Going back

API: run the script above with the previous commit id. It does not undo database
migrations. Website: in Vercel, promote the earlier deployment.
