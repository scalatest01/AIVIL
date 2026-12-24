# Running `supabase-check.js`

## One disposable project per run

Every run needs a new Supabase project that exists only for this test.

- Nothing else may use it: no app, no other data, no team workflow. Never use
  the project that holds AIVIL's real data.
- A run leaves test users, agents, policies and audit records behind. The audit
  log is append-only and the script deletes none of it.
- A project that has been written to is refused the next time, because it is no
  longer empty.
- The script can show a project is empty. It cannot show that it is new or
  unimportant. `CONFIRM_NOT_PRODUCTION` is your statement that it is.

The script refuses a project with anything in the `public` schema, any user in
`auth.users` or any row in `storage.objects`, and lists what it found.

## Before the first run

- Run `npm install` in `test/local`.
- `psql` and `git` must be installed. `psql` is expected in
  `C:/Program Files/PostgreSQL/19/bin`; otherwise set `PGBIN`.
- Node 24.16.0 or newer on Windows. Earlier 24.x versions can crash without a
  message in the middle of a run
  ([nodejs/node#63620](https://github.com/nodejs/node/issues/63620)), and the
  script refuses to start on them.

## The seven settings

Keep them in `.aivil-supabase-test.env` in your user folder, outside the
repository, one `NAME=value` per line.

| Name | Value | Where to find it |
|---|---|---|
| `TEST_PROJECT_REF` | the 20-character project reference | the dashboard address, `/dashboard/project/<ref>` |
| `CONFIRM_NOT_PRODUCTION` | the same reference again | type it after checking the project is disposable |
| `TEST_SUPABASE_URL` | `https://<ref>.supabase.co` | built from the reference; no path or port |
| `TEST_SERVICE_KEY` | secret key (`sb_secret_...`) or legacy `service_role` key | Connect dialog, or Settings, API Keys |
| `TEST_ANON_KEY` | publishable key (`sb_publishable_...`) or legacy `anon` key | Connect dialog, or Settings, API Keys |
| `TEST_DB_URL` | session pooler or direct connection string | the **Connect** button at the top of the dashboard |
| `TEST_DB_CA_CERT` | full path of the CA certificate file | Database Settings, SSL Configuration (see below) |

In `TEST_DB_URL`, replace `[YOUR-PASSWORD]`, brackets included, with the
database password. Percent-encode characters such as `@ : / ? # %`. Add no
`?sslmode=` or other parameters; the script refuses them.

`PGBIN` is an optional eighth line. `SELF_TEST` is only for the local tests.
Shell variables are not read for any setting.

## Certificate checks

**Database.** The connection uses `sslmode=verify-full`: the certificate must
chain to a CA in `TEST_DB_CA_CERT` and match the host name. There is no weaker
fallback, and the system certificate store is not used.

- Download the certificate from the dashboard: Database Settings, SSL
  Configuration.
- Save it outside the repository. A CA file from anywhere else would be trusted
  just the same, so take it only from the dashboard.
- If the connection fails with `certificate verify failed` or
  `does not match host name`, stop. Do not switch to another TLS mode.

**API.** HTTPS certificates and host names are verified against the root
certificates shipped with Node. Certificates that `NODE_USE_SYSTEM_CA` would add
from Windows are not trusted. The script refuses to run if
`NODE_TLS_REJECT_UNAUTHORIZED`, `NODE_USE_ENV_PROXY`, `NODE_EXTRA_CA_CERTS` or
`--use-env-proxy` is set. If your network inspects HTTPS traffic, the run will
fail; use another network rather than weakening the check.

## Run

From the repository folder:

    node test/local/supabase-check.js --init

`--init` is required. Add a file path before it to use a different settings file.

### The two modes

| Command | What it proves | What it creates |
|---|---|---|
| `--init` | an existing database upgrades | the tables from before `record_audit`, then migrations 001, 002 and 003, each twice |
| `--init --fresh` | a new installation works | only the current `schema.sql`, then checks grants and row level security |

Each mode needs its own new project. Never reuse the project of the other mode.

The script, in order: checks the settings (including that each key is the right
kind, for the right project), connects to the database, checks its permissions
and that the project is empty, asks the API to accept both keys, starts a test
server and checks it listens on 127.0.0.1 only, and only then writes. It stops at the first failed check, removes its test
triggers, and prints the final row counts.

| Run state | Exit code | Meaning | The project |
|---|---|---|---|
| `NOT_STARTED` | 2 | settings refused; nothing connected | unchanged |
| `PREFLIGHT_FAILED` | 2 | connected, nothing written | unchanged; fix the cause and run again |
| `PARTIALLY_APPLIED` | 1 | writing began and the run did not finish | used up; delete it |
| `COMPLETED` | 0 | everything passed | used up; delete it |
| `COMPLETED` | 3 | something could not be verified | used up; delete it |

The state and each stage are printed at the end, and saved as they happen to
`.aivil-run-<ref>.json` next to the settings file. A project recorded as
anything but `PREFLIGHT_FAILED` is refused. A run is never retried or resumed.
If the script is killed or crashes, read that file: it shows the last stage that
started.

## Abandoning a project after a failed or interrupted run

Do not repair it or run again against it.

1. Keep the script's output. It is redacted, but look through it before sharing.
2. If you need to look at the failure, read the project's tables and logs first.
3. In the dashboard, check the project reference matches `TEST_PROJECT_REF`.
   Then open Settings, General, **Delete project**, type the project name and
   confirm. This cannot be undone. It removes the data, audit records, leftover
   triggers and keys together.
4. Delete the settings file, the CA file and the `.aivil-run-<ref>.json` record.
5. Create a new project and fill in all seven settings again. The reference,
   keys, password and possibly the certificate are new.

## What an interrupted run can leave

- **Triggers and functions** named `aivil_check*`. While they exist, audits for
  one test agent fail or are slowed. Deleting the project removes them. To see
  them in the SQL Editor:

      select tgname, tgrelid::regclass from pg_trigger where tgname = 'aivil_check';
      select proname from pg_proc where proname like 'aivil_check%';

- **A test server process** on this computer, if the script was killed outright.
  It listens on 127.0.0.1 only and holds the test service key until it exits. In
  Task Manager, show the command line column and end the `node.exe` running
  `server-final.js`, after checking it is not one you started yourself.
- **An empty folder** named `aivil-check-*` in your temporary folder.
