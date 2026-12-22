# Whim admin

A private site for Whim's admins. It shows every stored activity record, where each one came from, and the page behind each fact. It also shows the activity log: every tool call, pick and reply from each user. See "Activity log".

This is its own section. The dashboard reads the stored records in `planning/data/`. A public clone holds the 44 hand-made records and no evidence files, so the dashboard there shows no quotes. The log page reads the `LOG` store that the connector in `worker/` writes. The site shares no code with the connector.

## Files
| File | Purpose |
|---|---|
| `page.html` | The dashboard: title, styles, markup and script |
| `build.py` | Builds the site into `dist/` from the page and the stored records |
| `dist/` | The built site. Generated, not committed |
| `src/index.js` | The Worker entry. It exports only the request handler |
| `src/auth.js` | The sign-in checks the Worker runs on every request before it serves `dist/` or the log |
| `src/log.js` | The activity log page at `/log`: reads the `LOG` store and builds the table |
| `wrangler.jsonc` | Worker settings: name, custom domain, assets, the `LOG` binding and placeholders |
| `test/` | Tests for the Worker |

## How access works
The site is a Cloudflare Worker with static assets, on the custom domain `admin.whim.finlaycrasnier.com`. It has no `workers.dev` address and no preview URLs.

Two checks guard it:
1. Cloudflare Access sits in front of the domain. Only the admin email addresses on its policy can sign in.
2. The Worker runs before every file (`run_worker_first`) and checks Access's sign-in token itself. If Access is ever misconfigured or removed, the Worker refuses everyone.

The Worker checks each request in this order. Any failure stops the request, and nothing is served.
1. The method must be GET or HEAD. Otherwise it answers 405.
2. The three settings below must be set and well formed. Otherwise it answers 503 with "Admin sign-in is not configured."
3. The request must carry the `Cf-Access-Jwt-Assertion` header. The Worker ignores the `CF_Authorization` cookie.
4. The token must verify with `jose`: an RS256 signature from the team's Access keys, the team domain as issuer, the AUD tag as audience, and a valid expiry.
5. The token's email must be on `ADMIN_EMAILS`. Letter case and spaces do not matter.

Steps 3 to 5 answer 403 with no reason. The Worker logs the reason as a warning. It never logs the token or the allow list.

Every check runs for `/log` too, in the same order, before the Worker reads the log.

Every page carries `Cache-Control: no-store`, `X-Robots-Tag: noindex, nofollow`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer` and a strict content security policy.

## Settings
The site serves nothing until all three are set.

| Setting | Where | Value |
|---|---|---|
| `TEAM_DOMAIN` | `vars` in `wrangler.jsonc` | `https://<team-name>.cloudflareaccess.com`, with no trailing slash |
| `POLICY_AUD` | `vars` in `wrangler.jsonc` | The Access application's AUD tag |
| `ADMIN_EMAILS` | Worker secret | Admin email addresses, separated by commas |

Find the AUD tag in Zero Trust under Access controls, then Applications. It stays the same unless the application is deleted and made again.

Set the secret from `admin/`:
```bash
npx wrangler secret put ADMIN_EMAILS
```
If any entry in `ADMIN_EMAILS` is not an email address, the site answers 503. Keep this list the same as the Access policy.

## Activity log
`/log` (or `/log/`) shows the activity log after every sign-in check has passed. Every other path serves `dist/` as before. The dashboard header links to it.

- An HTML table, newest first, with at most 200 entries. Columns: time, kind, method, route, data and user agent.
- Add `?format=json` for JSON: `{ "entries": [...] }`, in the same order.
- HEAD answers with the same status and headers and no body.
- Every value from an entry is escaped before it goes into the page. The page loads no script, image or font, so it works under the site's content security policy.
- The view reads at most 20,000 keys. Past that count it stops showing the newest entries, so the history must move to a database before then.
- An entry that is not valid JSON is skipped.
- If the `LOG` binding is missing, `/log` answers 500 with "Log storage is not configured." A failing read answers 500 with "Server error." The Worker logs the error name only.

The `LOG` binding in `wrangler.jsonc` points at the same KV namespace as `LOG` in `worker/wrangler.jsonc`. The connector writes it. This Worker only reads it: it calls `list` and `get` through a wrapper that has nothing else. Cloudflare has no read-only KV binding, so the binding itself could write. The wrapper and the tests keep the code from doing so.

## Build
```bash
python3 admin/build.py
```

## Test
```bash
cd admin && npm install && npm test
```
The tests run the real Worker code. They make an RSA key pair, sign tokens with it, and check each refusal, the served page and the log page. The log tests use a fake KV store that counts every call, so they show the Worker never writes or deletes.

## See it on this machine
The launch file `.claude/launch.json` serves `admin/dist` on http://localhost:4179. This skips the Worker and its checks, so `/log` does not work there.

## Deploy
Do this only after the Access application exists and all three settings are set.
```bash
python3 admin/build.py
cd admin && npx wrangler deploy
```
After the deploy, open the site in a private window. Access must ask you to sign in, and only an address on both lists may see the page.

## Add an admin
1. In Cloudflare Zero Trust, add the email address to the "Whim admins" policy on the "Whim admin" application.
2. From `admin/`, run `npx wrangler secret put ADMIN_EMAILS` with the full list, separated by commas.

The only sign-in method is "Cloudflare", so the new admin needs a Cloudflare account under that address. Add the emailed one-time code or Google as a sign-in method first for an admin who has none.

## Sign-in problems
- **A page that says "invalid state".** Cloudflare's sign-in page is valid for 10 minutes after it loads. A click on an older page ends on that message. Open the admin address again and sign in straight away. Do not leave the sign-in page open for someone to use later; send them the address.
- **"That account does not have access".** The sign-in worked, and the address is not on the "Whim admins" policy.
- **"Forbidden." from the site itself.** Access let the request through and the Worker refused it. The Worker's log gives the reason. Check that `ADMIN_EMAILS` matches the policy.
