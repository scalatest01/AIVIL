# Browser test report

2026-12-24, branch `finish-product`.

## How it was tested
The production build (`npm run build`, also with `CI=true`) was driven in headless Microsoft Edge by Playwright, against the real `server-final.js` and a local stand-in for Supabase. The page saw its real addresses, but every request was answered on this computer: no live service, account or email was used.

Run it again:

    npm ci
    npm run build
    cd test/local
    npm ci
    npm run test:browser

`AIVIL_SHOTS=<folder>` chooses where screenshots go.

## Result
62 browser tests pass. The first round found the problems below; each now has a test that failed before the fix.

| Area | Found | Fixed |
|---|---|---|
| Trust and alerts | Score 0 shown as 70 and "normal"; ring colours inverted; the rogue-agent banner never appeared; "blocked today" counted older days | yes |
| False success or false empty | Pricing waitlist sent nothing but said you were on it; a failed load looked like an empty account; audit errors were silent; a server error on a public profile said "not found" | yes |
| Wrong data | Live Feed could show another agent's decisions; a typed but un-added topic was dropped while the policy said saved | yes |
| Sessions | Saving a policy with a revoked key stayed signed in; the old key stayed in the sign-in box | yes |
| Dead ends | Demo mode hid a new user's real dashboard; "request a new link" and "create account" opened the sign-in form; a refused link offered no way on | yes |
| Forms | Enter or double click sent twice; a pasted space refused a key; bad email and over-long password accepted or unexplained; typing 0 cleared the limit box; Live Feed with no agents loaded forever | yes |

Also changed: the dashboard key field now hides what is typed.

The pricing waitlist form was removed, because there is nothing behind it. Say if you want a real one.

## Secrets
- The build contains no private keys, tokens, Supabase keys or server settings (tested on every run).
- Passwords, session tokens and full keys were not found in the URL, `localStorage` or cookies in the flows checked.
- By design, the admin key is kept in `sessionStorage` until sign-out.
- Source maps are published. They hold the frontend source, which is public anyway.

## Screenshots
`test/local/browser/screenshots/` (on this computer only, not in git).

## Could not be tested without real Supabase
- Email delivery, the email template, and whether the redirect address is allowed.
- The real link format and session claims, one-time use and expiry of a link.
- Supabase's own checks of email and password, and its rate limits.
- Whether changing a password ends other sessions.
- Token signatures (the stand-in does not check them), row security and database functions in the browser flows.

## Also not tested
- Browsers other than Edge, and phone-sized screens.
- Real CORS preflight in the browser (the harness answers it; the server's origin rule is tested directly), hosting rewrites and CDN.
- Clipboard buttons other than the agent key, the landing page scanner, hosted MCP addresses named in the docs.
- Installing on Linux, as Vercel does.

## Noticed, not changed
- Reloading the password page says the link has expired, although only the page forgot it.
- Audit Log and Overview do not refresh by themselves.
- Dim grey text is hard to read.
