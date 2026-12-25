# Working on Whim

## Start here

Active work stopped on 22 December 2026. The service still runs on its own on Cloudflare's free plan. Read these first:

- [ARCHITECTURE.md](ARCHITECTURE.md): how Whim works today, and why.
- [DEVELOPING.md](DEVELOPING.md): the folders and the tests.
- [worker/README.md](worker/README.md) and [collector/README.md](collector/README.md): each Worker in detail, with its deploy steps.
- [planning/finish-list.md](planning/finish-list.md): what "finished" means, with a live check for each row.

Some files in `planning/` are history. When one disagrees with ARCHITECTURE.md or the code, trust the code.

### Check the live service before you change anything

Run the queries from `worker/` with `npx wrangler d1 execute whim --remote --command "<sql>"`.

1. `SELECT source_id, result, max(started_at) FROM collector_runs GROUP BY 1, 2`: when each source last read well. Event sites change, so expect some to have stopped after a few months.
2. `SELECT * FROM collector_failed_jobs ORDER BY id DESC LIMIT 20`: the latest failures.
3. `SELECT read_by, count(*) FROM activity_vectors GROUP BY 1`: events added after 22 December 2026 should mostly say `collector:checked`, `collector:checked-short` or `collector:source-line` (a title-only event that uses its source's own sentence). If new ones all say `collector:written`, the text check is returning nothing.
4. Ask for a pick in Muse. An agent can keep an old copy of Whim's tools, so refresh the connection after you change a tool.

### State on 22 December 2026

- Live activities: about 3,500 in San Francisco, 1,800 in London and 420 in Watford. The collector found about 200 of them. The rest were loaded by hand and nothing replaces them when their dates pass.
- About 3,500 collected events wait for the model steps. The free AI allowance sets the pace.
- Proven live on 22 and 23 December: the San Francisco Zen Center feed (`sfzc`) and the text check. In the run after the last fix, all 60 new events had checked texts.
- Only Muse has been tested.

### Rules that are easy to break

- **Spend nothing.** Stay on the free plan. A full reload of the live database can use the day's 100,000 row writes, and then picks and collecting stop until 00:00 UTC. Estimate a load first with `worker/scripts/estimate-writes.mjs`.
- **Keep messages to a minimum.** The person hears about picks, and about little else. Daily picks are on from the start, and ignored picks never turn them off. Only the person can pause them.
- **Test as someone else.** Walk a change through a person in another city, with another agent. Whim once worked only for its first user in San Francisco.
- **Never serve an activity from a city the person is not in.**
- **Read the output, not only the test results.** The tests passed while the text check returned nothing, one sculpture was live 87 times and a closing notice was listed as a show. After a collector change, read 20 new live records.
- **Obey each site.** Read public pages only, follow robots.txt and stop when a site refuses.
- **This repo is public.** Commit no personal data, secrets or text copied from other sites. `.gitignore` lists the data files that stay out.

### Run the 10:00 collection early

Any timer other than `30 0 * * *` runs the 10:00 routine. Copy `collector/wrangler.jsonc` to a temporary file, set a cron a few minutes ahead, and run `npx wrangler triggers deploy -c <file>`. Then run `npx wrangler triggers deploy` with the normal file to restore both timers, and delete the copy. An early run counts as the day's reading, even when no source is due yet. If `collector_runs` shows no new run after it, set `last_discovery_on` in `collector_state` back to its old date, or the 10:00 timer reads nothing that day.

## Writing

Run the `humanizer` skill on every piece of prose before you commit it: READMEs, ARCHITECTURE.md, planning documents, pull request descriptions, website copy and the text people see in the product. This includes one-line edits and text written by a subagent. Reason: the first documentation read as AI writing (Finlay, 21 December 2026).

If the skill is not installed, follow its main rules: use active voice and plain words, cut filler and adverbs, state things directly without "not X but Y", vary sentence length, and use no em dashes.

- **README.md** describes the product to someone who has never seen it. Lead with the daily pick, which is the main use. Asking for a pick comes second. Keep places, supported agents and gaps under "Limits today".
- **ARCHITECTURE.md** explains each decision to a technical reader: the reason, a real alternative if there was one, and the cost. Leave out change history, migration numbers and who approved what. Those go in the pull request or the design notes in `planning/03-architecture.md`.
- Keep the decision numbers in ARCHITECTURE.md. Code comments refer to them.

## The architecture map

`architecture/index.html` is the page "How I designed Whim". Do not edit it by hand. Its main part comes from `architecture/story.mjs` (words) and `architecture/figures.mjs` (drawings), and the full list of decisions comes from ARCHITECTURE.md. The build stops when a number in the story is no longer in ARCHITECTURE.md.

1. After a change to any of these files, run `node architecture/build.mjs`.
2. Commit the result with the change.
3. Copy it to `whim-architecture.html` in the `personal-website` repo and push. That is the page the README links to: https://finlaycrasnier.com/whim-architecture
