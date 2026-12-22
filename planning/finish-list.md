# Finish list

Whim is finished when every "Must" row below passes its live check. Each check is a query or request against the live system, so a row is either passing or not. Update the Status column in the same change that moves a row. Written 18 December 2026 from an audit of `ARCHITECTURE.md`, `planning/03-architecture.md` and the code.

Finished means: a person in San Francisco, Watford or London opens the connect page, connects Whim to their agent, answers the short interview, gets a good first pick, then gets at most one good unasked pick a day, can reply, pause and give feedback, and the catalogue stays fresh with no manual step and no spend.

Run the database checks with `npx wrangler d1 execute whim --remote --command "<sql>"` from `worker/`.

## Must

| Id | What must be true | Live check | Status (18 Dec) |
|---|---|---|---|
| F1 | Daily picks start by themselves. An agent that has no daily check learns it from Whim's answer and sets one up. | `SELECT person_id, count(*) FROM requests WHERE reason = 'daily' AND received_at > datetime('now', '-3 day') GROUP BY 1` returns a row for each connected person who is not paused. | Passing. On 19 December at 17:30 UTC Muse made its own daily call, got a pick and reported it served 24 seconds later (`people.last_daily_check_at`, a `requests` row with reason `daily`, `recommendations.served_at`). |
| F2 | A person can pause and resume daily picks, and Whim stores the pause. | After the agent sends a pause, `SELECT paused, pause_ends_on FROM people` shows it, and a daily call gets nothing with reason `paused`. | Passing. On 22 December (UTC) Muse paused Whim until Monday 28 December and resumed it a minute later. The database showed both changes. |
| F3 | Each request records which agent sent it. | `SELECT agent, count(*) FROM requests WHERE received_at > datetime('now', '-3 day') GROUP BY 1` shows names, not NULL, for sign-ins made after the deploy. | Deployed 18 December. Sign-ins made before the deploy store NULL, so Muse shows a name only after it signs in again. |
| F4 | One agent stuck in a loop cannot use up the shared daily allowance. | The 301st tool call by one person in a UTC day returns the cap error, and the log holds one `call_cap` entry. | Deployed 18 December. Passes in tests. Not forced on the live system. |
| F5 | London and Watford sources are read. | `SELECT substr(public_id, 1, 4) p, count(*) FROM activities WHERE public_id LIKE 'ldnc%' OR public_id LIKE 'wfc%' GROUP BY 1` returns rows for both `ldnc` (London) and `wfc` (Watford), and `SELECT source_id, count(*) FROM collector_runs WHERE result = 'passed' GROUP BY 1` lists London and Watford source ids. | London passes: 37 London records are live on 21 December. Watford does not pass yet. The send-cost fix held (the run of 20 December used 3,534 of 6,000 queue operations), but a source's records go live only when its whole run closes, and a few page jobs of each big source ended every day waiting. So runs from 17 and 19 December stayed open and 466 collected records, 159 of them Watford, stayed unpublished. The fix is deployed since 21 December 06:44 UTC: a page job waits a few seconds inside itself for a busy site, both timers send waiting page jobs again, and a run older than 23 hours closes on what it read. The model run of 22 December 00:30 UTC gave Watford no jobs, because one insert for each source used up the query budget. The fix went live at 01:36 UTC. The next check is the model run of 22 December 10:00 UTC. The British Library source reads again at the run of 21 December. |
| F6 | No San Francisco source fails run after run. | `SELECT id, status, reason FROM collector_sources WHERE status IN ('held', 'blocked')` returns no row that is more than one run old, ignoring ids that are no longer in the register (`SOURCES` in `collector/src/sources.js`). The nightly status line ignores them too. | Fix deployed 18 December. `sfzc` is a weekly source and runs next on 23 December, with the fix. Luma, Chase Center and Kilowatt are out of the register: none can be read from the Worker. |
| F7 | A collected event is not lost because the model wrote a short text. | `SELECT count(*) FROM collector_jobs WHERE step = 'model' AND state = 'failed'` is 0 after the stuck jobs are queued again. | Fix deployed 18 December. The collector sent the 25 stopped jobs again on 19 December: 23 passed, and 2 failed on another rule (a negation word in the text). Those 2 events are not live. |
| F8 | The owner hears when Whim breaks, and hears once a week that it is fine. | A forced fault in a test run sends one email. A Monday with no fault sends the weekly summary. | Deployed 18 December (migration 0012 applied). Passing. The alert address is set, and the first real email arrived on 19 December at 00:30 UTC (the read cap of 18 December). The Monday summary has not been due yet. |
| F9 | The connect message asks the agent for a daily pick in the person's own words. | The message on the connect page contains the daily request for every agent card. | Dropped by the owner on 18 December 2026. Muse set up its daily check from Whim's own line, and the owner wants no extra words for the person. The connect page stays as it is. |
| F10 | A sign-in does not end while the person uses Whim. | After a call from the agent, its grant in the `OAUTH_KV` store expires 90 days later. | Passing since 18 December. |
| F11 | The flow works in a real agent from connect to daily pick. | The owner test script below passes in Muse. | Passing in Muse since 22 December, except a reply by voice, which nobody has tried. |

## Test script for F11

Run in Muse. After each step, the check on the right must hold. Steps 1, 3 and 4 passed on 22 December, and so did step 5 with a loose typed reply ("not really feeling the zen one").

| Step | Say to Muse | Check in the database or log |
|---|---|---|
| 1 | "Ask Whim what I should do this weekend" | A new `requests` row with reason `asked`. Muse says nothing about daily picks: it sets up its daily check without telling the person. |
| 2 | Wait one day. Passed on 19 December. | `people.last_daily_check_at` holds a time from the last day, and a `requests` row has reason `daily` when the person was in a served city. If a pick cleared the bar, Muse sent it unasked, and a `report` log entry says served or dropped. |
| 3 | "Pause Whim until Monday" | `people.paused` is 1 with the date. The next daily call gets nothing. |
| 4 | "Resume Whim" | `people.paused` is 0. |
| 5 | Reply to a pick by voice, and with loose words such as "the second one". | A `reply` log entry with the right choice. |

## Should (after the Must rows pass)

One line each. The full table, with file references and a check for each, is in the audit of 18 December.

- Live since 18 December 2026: free-text context is stored, "cheaper" and "closer" follow-ups and a stated distance limit are hard filters. Nothing reads the context yet, and the distance limit lasts one request.
- Decided 18 December 2026: the recommendation tool stays marked read-only, so agents do not ask the person to confirm each call. Repeats are safe. The reply tool is now marked safe to repeat (live since 18 December 2026).
- Checked 18 December 2026: each agent rule is one constant, and the instructions and descriptions are built from them. Nothing to change.
- Rest rules (14 days, 60 days, wait after a yes): live since 18 December 2026. The 30-day rule covers the 14 days.
- Live since 18 December 2026: a check-in outcome takes "unknown" and a source (the person, or agent inference). Neither counts as a visit.
- Dropped 18 December 2026: the agent no longer offers a calendar entry after a yes, or asks "what should be different?" after a no.
- Ten San Francisco venue sources are deployed since 19 December 2026. Chase Center and Kilowatt read nothing in the Worker (their events load by script or from a ticket widget) and were removed on 21 December.
- The 44 hand-made records still stored by hand hold a sentiment mark in their files and in the live database (applied 18 December 2026).
- The model check that can only lower a score: live since 18 December 2026 (migration 0014 applied).
- The pick record holds the next ten activities and the check's answer: live since 18 December 2026.
- One deploy routine (`npm run release`: export, migrate, deploy, test call, rollback) has run against the live Workers (first real run 18 December 2026, including one run with a database export and a migration). It also deploys the collector when collector files changed since the last release tag.
- Tests run in the Workers runtime (`npm run test:runtime`, 17 tests): the real migrations, the D1 rules, a pick and the query budget. The node suite stays for the rest.

## Later

Reading a public profile, learned reach, exploration in the score, the stored copy of the agent's message, and deletion after 12 months of no use.

## Parked by the owner

ID vectors for venue, organiser and act (10 December 2026). The wearables skill in `planning/parked/`.

## Checked and already done

- New events get their vector in the collector's go-live step (`collector/src/golive.js`). No hand script is needed.
- The lookup indexes of migration 0010 are applied and live (18 December).
- An expired or unknown sign-in gets HTTP 401 with the standard `WWW-Authenticate` header, which tells the agent to sign in again.
