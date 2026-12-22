# Working on the code

These steps are for developers. To use Whim, [connect it to an agent](README.md#try-it).

## Folders

| Folder | What it holds |
|---|---|
| `worker/` | The connector: a Cloudflare Worker with the MCP tools, sign-in, matching, learning and the card build. See [worker/README.md](worker/README.md) |
| `collector/` | The automatic collector: a second Worker with two daily timers and a queue. See [collector/README.md](collector/README.md) |
| `admin/` | The private admin site. See [admin/README.md](admin/README.md) |
| `collecting/` | The scripts and briefs from the hand-run collection. See [collecting/README.md](collecting/README.md) |
| `planning/` | Scope, design, plans, evaluations and the 44 hand-made records. Start at [planning/README.md](planning/README.md) |
| `architecture/` | The interactive map, built from ARCHITECTURE.md with `node architecture/build.mjs` |
| `SKILL.md` | The first version of Whim, a file of instructions for an agent. The connector replaced it |

## Run the tests

You need Node 22.15 or later and Python 3. Run each command from the repository root.

```sh
(cd worker && npm install && npm test && npm run test:runtime)
(cd collector && npm install && npm test)
(cd admin && npm install && npm test)
python3 -m unittest discover collecting/tests
```

`npm test` runs the Worker tests in Node, with an in-memory stand-in for D1 built on `node:sqlite`. `npm run test:runtime` runs a smaller suite in workerd, Cloudflare's runtime, with a local D1 database.

## See the stored activities

This opens a local page that lists the activity records. It needs no Cloudflare account:

```sh
python3 admin/build.py
python3 -m http.server 4179 --bind 127.0.0.1 --directory admin/dist
```

Then open http://localhost:4179. The activity log does not work there.

## Run the Workers locally

The collector runs locally in `wrangler dev`, with Workers AI on your Cloudflare account (see "Local dry run" in [collector/README.md](collector/README.md)). The connector runs locally too, with `npx wrangler dev --local --local-protocol https` from `worker/` (see "Test with the MCP Inspector" in [worker/README.md](worker/README.md)).

## Start with the hand-made records

A clone holds 44 records made by hand: 30 for San Francisco and 14 for Watford. The tests add made-up ones. Load them into a local database from `worker/`:

```sh
npx wrangler d1 migrations apply whim --local
node scripts/build-load-sql.mjs
npx wrangler d1 execute whim --local --file .load/activities.sql
```

Their dated events run from November 2026 to January 2027. The rest are places with opening hours. The collector adds new events once you deploy it.

## Deploy your own copy

1. Make a Cloudflare account and put your own domain on it.
2. Change the domain. `git grep finlaycrasnier.com` lists every place: the three `wrangler.jsonc` files, the host constants in `worker/src` (`host.js`, `oauth.js`, `brand.js`, `mcp.js`), the user agent in `collector/src/fetch-rules.js` and the release script. Change the contact address in `worker/src/site.js` too.
3. Create a D1 database, three KV namespaces and a queue, and put your own ids in the three `wrangler.jsonc` files. The D1 id also goes in `collector/wrangler.dry.jsonc`. The ids in this repo belong to the live Whim and work only on the owner's account.
4. Create a Google sign-in client and set the secrets (see "Google Cloud setup" and "Secrets" in [worker/README.md](worker/README.md)).
5. Apply the migrations, load the records, build the cards and deploy the connector (see "Database" and "Deploy" in [worker/README.md](worker/README.md)). Then deploy the collector (see "Deploy" in [collector/README.md](collector/README.md)).
6. The admin site is optional. It needs a Cloudflare Access application of your own (see [admin/README.md](admin/README.md)).

The code comes as it is, with no promise of support or fixes.
