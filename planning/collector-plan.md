# Plan: the automatic collector on Cloudflare's free plan

Status: plan, 13 December 2026. Built and live for San Francisco on 14 December 2026.

Update, 15 December 2026: the collector now serves San Francisco, the Watford area and London with the same design. Each source names its city, and the city list (`worker/src/cities.js`) gives its zone, cover and currency; a record goes live in the area its map point falls in. The neuron cap is shared fairly between the cities, the hold-back rule compares sources of the same city, and the status line counts each city. The sections below describe San Francisco, as planned; `collector/README.md` (Cities) has the details. It implements "Collecting", "Embedding" and "Storage" in [03-architecture.md](03-architecture.md) and does not redesign them.

Finlay's rules: zero spend, and no Mac after launch. The running system uses Cloudflare's free plan only. Freshness is what Whim gives up first.

Why now: future activities in the live database are December 1,349, January 1,229, February 497, March 324 and April 10. Without a collector, Whim runs dry by spring.

**Recommendation.** A second Worker, `whim-collector`, with the D1 database `whim`, a KV namespace for cards and Workers AI. Each morning a timer reads every source that is due, one page per queue job, so each job stays inside 10 ms of CPU. A daily slice of free Workers AI writes texts and vectors for new items. They go live with a scene card, and Browser Rendering upgrades it to a photo card while free minutes remain. Cloudflare jobs do all the cleaning. The limits, with sources, are in the appendix.

## 1. Sources

Ranked by records per request and how cleanly they parse (records from the hand run):

| Rank | Source | How it is read | Records |
|---|---|---|---|
| 1 | 19hz.info | One HTML table | 155 |
| 2 | The List (foopee.com) | 21 plain pages | 404 |
| 3 | Luma | JSON feed | 92 |
| 4 | Events Calendar feeds (Presidio, JCCSF, Fort Mason, park gardens, Zen Center) | JSON | 75 |
| 5 | ESPN, MLB, Alamo Drafthouse | JSON | 75 |
| 6 | SF Sketchfest | sched.com, iCal if robots.txt allows | 212 (winter) |
| 7 | Eventbrite | Listing pages, then each event's JSON-LD, 4 s pause | 1,240 |
| 8 | Funcheap, the library, the 15 largest venue calendars | HTML list, then each item's page | About 1,200 |

Example: 19hz gives 155 records in one request. Eventbrite needs a request per record, but its JSON-LD gives price, end time and map location with no model.

Feeds and JSON-LD come first, because they survive redesigns and nobody repairs a parser after launch. Dropped: SeatGeek (195 shows), Firecrawl, the 56 blocked hosts, and venues with under 5 records. The `fetch.py` rules stay: public pages only, logged out, robots.txt obeyed, the 429 wait, no bot-check bypass, no proxies, never Veezi `/purchase` or `/ticketing/selecttickets`.

**Sites that need a browser** (13 sites, about 140 records, 4%): kept, through Browser Rendering's free 10 minutes a day. Two sites a day, each read weekly, about 30 s a day. They come before card upgrades.

## 2. Script or model

Scripts do: fact extraction (JSON copied, HTML read with HTMLRewriter, the `validate.py` quote check), genre (a source field only, as a fact), location (JSON-LD, then the venue register from stored records, then one cached OpenStreetMap search), merge (same venue, start within 15 minutes, close titles; unsure pairs stay apart, as the design says; only the item that created a record, or a better-ranked source that took it over, changes its status and price or holds it back, so a merged copy only adds sessions and fills empty facts), kind and keep-or-skip by rule, and the sentiment mark. The mark is the act's, else the organiser's, else the venue's median, else 3. Example: a new show at The Independent takes 4, "median of 71 records at The Independent".

Models do: the description, rewrite and profile in one call (`@cf/zai-org/glm-4.7-flash`, thinking off, then the `rewrite.py check` rules; the plan first named `@cf/qwen/qwen3-30b-a3b-fp8`, which Cloudflare retired on 20 November 2026); the truth check (`@cf/google/gemma-4-26b-a4b-it`, a second family); kind or keep-or-skip when no rule applies; and the vector (Qwen3-Embedding 0.6B, as today).

Neurons per new event: write 14.0 (GLM-4.7-Flash), check 14.1, vector 0.2; the keep-or-skip answer rides in the write call. About 28; plan with 30. The collector stops at 8,000 a day, about 265 events. A day brings about 45 new events (to measure), so about 1,350 neurons. A catch-up of 1,500 events takes 6 days; waiting events stay in D1.

## 3. Run shape and cadence

No free allowance is monthly. Limits are per invocation (10 ms CPU, 50 subrequests, 50 D1 queries) or daily. D1, KV, Workers AI and Worker requests reset at 00:00 UTC. So a slice each day uses the free plan best.

- Two crons: discovery and cleaning at 10:00 UTC (2 am in San Francisco), the model slice at 00:30 UTC.
- The timer writes one job row per page due in D1 and sends the ids to a queue, spaced by each site's pause. Queue messages expire in 24 hours, so waiting work lives in D1.
- A consumer run claims the host with one keyed write, checks robots.txt, fetches one page, parses it (for JSON-LD, keeps that block and cancels the rest) and writes to staging.
- A record goes live (activity, sessions, vector, card row in one D1 batch) once it has a checked text and a vector, and only if its source passed the run check.

**Cadence: daily.** Listings daily, the library and calendar feeds weekly, standing activities monthly, and each event in the next 7 days re-read daily. Estimated daily use: 2,100 of 10,000 queue operations, 3,000 of 100,000 D1 rows written, 2,500 of 100,000 requests, 1,350 of 10,000 neurons, 3 of 10 browser minutes. If a counter stays above half its cap, the timer moves itself to every second day.

## 4. Cards for new events

Today's cards are static assets drawn on the Mac. Assets change only on a deploy, so the collector cannot add any.

| Option | Daily cost | Verdict |
|---|---|---|
| (a) 30 scene pictures with no event text, deployed once at launch; facts in the message | Nothing | Fallback, generic |
| (b) Card HTML sent to Browser Rendering's screenshot action; JPEG stored in KV | About 45 cards: 2.5 browser minutes, 45 of 1,000 KV writes | **Use, on top of (a)** |
| (b) with a second D1 database for the JPEGs | Same | No: blob reads cost more CPU, writes share D1's allowance |
| Workers AI image generation | About 48 neurons a card | No: off-style |
| Drawing the JPEG in the Worker | Hundreds of ms of CPU | No: breaks 10 ms |

How it works: a record goes live with the scene card its kind and title select (a port of `eventScene()`). A screenshot job then fetches the event's photo through the fetch routine, inlines it in the card HTML, gets a 1080 by 1080 JPEG of about 100 KB, stores it in KV and switches the card row. The `X-Browser-Ms-Used` header counts minutes, and jobs stop at 8 a day. One card per activity: the picture shows title, line and place; the session's date and price go in the message, so a card never shows a passed date. The photo is kept only inside the card. A pick reads one KV value and sends its bytes, with no image work. About 2,500 live cards use 250 MB of KV's 1 GB. Example: a new Kilowatt DJ night shows the `dj` scene, then its flyer an hour later.

## 5. Pruning and caps, all on Cloudflare

- Daily: mark passed sessions `is_past = 1` through an index (nothing is deleted, as the schema requires); delete the KV card and card row of an activity with no future session; delete done jobs after 7 days and staged rows that went live.
- The Mac-built static cards stay until their sessions pass, then sit unused. No asset is added, so the 20,000-file cap never binds.
- The collector's own daily caps: 8,000 neurons, 8 browser minutes, 30,000 D1 rows written, 1 million read, 6,000 queue operations, 100 KV writes. The connector shares D1 and the account's 1,000 free KV writes a day, and it stops working for everyone when either runs out, so the collector must never use up its day. About 45 card writes a day fit under 100; card screenshots past the cap wait for the next day.
- D1 grows about 135 MB a year. Near 500 MB, the daily job clears the source text of activities ended over a year ago.

## 6. Failure and a thin catalogue

- Nothing bills: the account stays on the free plan, with no R2. Over a free limit, services fail with an error, and the collector's caps stop it first.
- A source that fails its run check keeps its last good data and shows as held on the admin site. A hit cap stops the day's work; jobs wait in D1.
- **Hold-back rule (for Finlay to decide).** Hide stale records only while other sources still read well. When none does, keep records live until their dates pass, so a stopped collector does not empty Whim in a week.
- When the catalogue thins, Whim says nothing rather than widen dates. Standing activities (parks, museums, gyms) never pass, so the launch register includes their hours pages, read monthly.

## 7. Build, risks and checks

Build before launch: the migration (sources, items seen, jobs, hosts, runs, failed jobs, staging, counters, KV card rows); the fetch routine in JavaScript with `robots.py`'s tests; adapters in rank order, tested on made-up pages with each source's page structure; extract and stage; merge, location and sentiment; the model slice; going live and cleaning; scene and screenshot cards with the Worker's KV read; browser-site reads. Finlay deploys once. Browser Rendering is a Worker binding, so it needs no token.

Risks: sites may refuse Cloudflare's addresses, Eventbrite most of all; a probe on day one shows it, and a refusing source is dropped. A large page may pass 10 ms; Workers Logs show CPU per run. Small models may write worse texts than Claude Sonnet; judge 40 records against the stored texts before launch. Browser time per screenshot is unmeasured; the counter limits the harm to fewer photo cards.

Checks: a dry run of foopee and Luma into the local D1 (`wrangler dev --local --test-scheduled`). It passes when counts match a parse of the same pages, every quote passes, nothing duplicates a stored record, and each new record has a text, a vector and a card. A second run writes nothing. An empty list page fails the run check. In week one, every counter stays under a third of its cap.

## 8. What the free, Mac-free version gives up

Texts come from small open models, not Claude Sonnet, with an untested effect on taste matching. New venues start at sentiment 3. Gap filling follows fixed hops, unsure duplicates stay apart, and raw pages are not archived. Sources that refuse Cloudflare are lost; if Eventbrite refuses, that is a third of the catalogue. SeatGeek's 195 shows go. On a short day of browser minutes, new events show a scene. Nobody adds sources or repairs parsers after launch, so the catalogue shrinks as sites change. If the collector stops, Whim thins to standing activities over about six weeks.

## Diagram to draw

- Timer (2 crons) → Collector: "start discovery", "start model slice".
- Collector → D1 jobs: "page jobs"; Collector → Queue: "job ids, spaced by site pause".
- Queue → Consumer: "one job"; Consumer ↔ Sources: "GET one page" / "page or feed".
- Consumer → D1 staging: "record with quotes".
- D1 staging → Workers AI → D1 live: "source text" in, "texts and vector" out.
- Consumer → Browser Rendering: "card HTML", "script-only page"; Browser Rendering → KV: "card JPEG".
- D1 live and KV → whim-test: "candidates", "card bytes"; whim-test → Muse: "card and facts".

## Appendix: free plan limits

Read on 13 December 2026. READ: the page states it. ASSUMED: it does not.

| Limit | Value | Resets | Status, source |
|---|---|---|---|
| Worker CPU per HTTP request and cron run | 10 ms | Per invocation | READ, [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) |
| Worker CPU per queue consumer run | 10 ms | Per invocation | ASSUMED: Workers page lists none for Free; [Queues limits](https://developers.cloudflare.com/queues/platform/limits/) gives 30 s, no plan named |
| Subrequests; connections at once | 50; 6 | Per invocation | READ, Workers limits |
| Cron wall time | 15 min | Per invocation | READ, Workers limits (no plan named) |
| Cron triggers | 5 | Per account | READ, Workers limits |
| Worker requests | 100,000; over it error 1027 | Daily, 00:00 UTC | READ, Workers limits |
| Queues | 10,000 operations; retention 24 h | Daily, time not stated | READ, [Queues pricing](https://developers.cloudflare.com/queues/platform/pricing/). 3 operations a message and an error over it: ASSUMED |
| Workflows | 10 ms CPU a step, 50 subrequests, 100,000 runs | Daily | READ, [Workflows limits](https://developers.cloudflare.com/workflows/reference/limits/) |
| Durable Objects | SQLite only; 100,000 requests, 5 M rows read, 100,000 written | Daily | READ, [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) |
| D1 | 5 M rows read, 100,000 written; queries fail over it | Daily, 00:00 UTC | READ, [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) |
| D1 size | 500 MB a database, 5 GB, 10 databases | Total | READ, [D1 limits](https://developers.cloudflare.com/d1/platform/limits/) |
| D1 per call | 50 queries an invocation, 100 KB a statement, 2 MB a row | Per invocation | READ, D1 limits |
| D1 index updates count as rows written | | | ASSUMED |
| KV | 100,000 reads, 1,000 writes, 1,000 deletes, 1 GB, 25 MiB a value; errors over it | Daily, 00:00 UTC | READ, [KV limits](https://developers.cloudflare.com/kv/platform/limits/), [KV pricing](https://developers.cloudflare.com/kv/platform/pricing/) |
| Workers AI | 10,000 neurons; errors over it | Daily, 00:00 UTC | READ, [Workers AI pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/) |
| Model prices (neurons per M tokens in, out) | GLM-4.7-Flash 5,500, 36,364; Gemma 4 26B A4B 9,091, 27,273; Qwen3-Embedding 0.6B 1,075 (Qwen3 30B A3B was retired on 20 November 2026) | | READ, `wrangler ai models list`, 14 December 2026 |
| Browser Rendering | 10 min a day; 3 browsers; 1 new every 20 s; quick actions 1 every 10 s, time reported in `X-Browser-Ms-Used` | Daily, time not stated | READ, [limits](https://developers.cloudflare.com/browser-rendering/platform/limits/), [pricing](https://developers.cloudflare.com/browser-rendering/pricing/) |
| Browser Rendering over 10 minutes fails, does not bill | | | ASSUMED: the pricing page does not say |
| Browser time per screenshot | About 3 s | | ASSUMED, to measure |
| Static assets | 20,000 files a version, 25 MiB a file; requests free | Per deploy | READ, Workers limits, [assets billing](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/) (no plan named) |
| The free plan never bills | | | ASSUMED: D1, KV and Workers AI pages say operations fail |
