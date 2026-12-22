# Collecting

The scripts and briefs that produced the collected activity records: 3,454 for San Francisco, 406 for Watford and 1,782 for London. The records themselves, and the inputs that quote other sites, are not in the public repo (see "What is in the repo and what is not"). The same scripts run for each city with `--city` (see "Cities").

These are the scripts that research agents and a person ran by hand on 10 December 2026. They are kept here so the run can be repeated and checked. The automatic collector in `../collector/` ports several of them to JavaScript (`robots.py`, the fetch rules, `sfpl.py`, the `rewrite.py check` rules and the scene rules) and reads `state/blocked.json` as its first list of refused sites. The values that belong to one city (dates, map box, time zone, currency, file names, id prefix) sit in `scripts/cities.py`, one profile per city. San Francisco is the default. The kind list, the SeatGeek venue table and the hand registers are San Francisco only.

## Folders

| Folder | What it holds |
|---|---|
| `scripts/` | The 23 Python scripts and one Swift helper. Standard library only, plus `curl` for the scripts that read the web. `sfpl.py`, `photos.py` and `postcodefill.py` read the web only through `fetch.py` and its rules. `photos.py` also needs `swiftc` (Xcode Command Line Tools) for `textcover.swift` |
| `cache/` | Not tracked. Event photos saved by `photos.py`, its state file and the compiled Swift helper |
| `briefs/` | The instructions the collecting agents followed, as they read them |
| `register/` | Hand-checked inputs that cannot be rebuilt: the review decisions. The venue facts and the sentiment judgments go here too, untracked |
| `state/` | Run state worth keeping: the sites that refused readers. The list of kept SeatGeek events goes here too, untracked |
| `tests/` | Tests. Run `python3 -m unittest discover collecting/tests` from the repo root |

## Scripts

| Script | What it does |
|---|---|
| `cities.py` | The city profiles and the `--city` option. `python3 cities.py` lists the cities, `python3 cities.py watford` prints one profile |
| `fetch.py` | Reads one web page and saves it. It holds the reading rules (see below) and keeps the blocked list |
| `robots.py` | Reads a robots.txt as RFC 9309 sets out: group choice, the longest matching rule, `*` and `$`, and Crawl-delay. `fetch.py` imports it. `robots.py <saved robots.txt> <path>...` checks paths by hand |
| `validate.py` | Checks one batch file. Every quoted fact must appear in the saved page, and every field must follow the record format |
| `anchor.py` | Pairing check. On a page that lists many events, the date nearest a record's name must be one of its dates |
| `review2.py` | Compares one batch between the first and second run: records that vanished, changed values, fact counts and odd values |
| `gaps.py` | Gap report. For each empty fact, it gives the cause (not published, blocked, script, read failed, not opened) and lists the records to open next |
| `merge.py` | First merge. Joins the first-run batches in `out/` into one set of records and gives each an id |
| `merge2.py` | Second merge. Joins the batches in `out2/`, keeps every id from the last loaded merge, and fills empty facts from merged duplicates |
| `sentfill.py` | Replaces a blanket sentiment mark with the per-record judgment in `register/sentiment/` |
| `kindfix.py` | Sets the kind Film on film screenings |
| `venuefill.py` | Copies a venue's standing facts (address, step-free access, age rule, standard ticket price) to its events, and writes a cause for each fact that stays empty |
| `locate.py` | Finds the map location of each place through OpenStreetMap search |
| `locfix.py` | Clears map points that are a seller's default or outside the city, and moves records that share an address to the same point |
| `venueid.py` | Matches a located venue to its OpenStreetMap place |
| `osmaccess.py` | Reads the OpenStreetMap wheelchair tag of a matched place and fills an empty step-free fact |
| `postcodefill.py` | Gives a map location to UK records that have a postcode and none yet: it copies the point of a record with the same postcode, else asks postcodes.io through `fetch.py`. Run it after `locate.py` and `locfix.py` |
| `idregister.py` | Writes `sf-collected-id-register.json`: each organiser and act id with the records that use it |
| `sgmatch.py` | Matches the saved SeatGeek extract against the stored records and writes the events that are not stored |
| `sgbuild.py` | Turns the kept SeatGeek events into the batch `out2/seatgeek.json`. It imports `sgmatch.py` |
| `sfpl.py` | San Francisco Public Library events from the list pages at sfpl.org/events, which have no feed. `parse` reads saved pages into `work/sfpl/items.json`, `collect` fetches the pages through `fetch.py` and then parses them, and `compare` checks the items against the stored records |
| `rewrite.py` | The activity text rewrite. `batches` cuts the records that need a text into batch files for agents, `check` tests one batch the agent wrote, and `merge` puts the batches that pass into `planning/data/activity-texts.json` |
| `photos.py` | Saves each event's photo from its stored `photo` address into `collecting/cache/photos/`, and writes `planning/data/sf-photos.json`. It drops logos, icons, shared images, small images and hosts that refuse us, and marks each image `photo` or `flyer` with macOS Vision through `textcover.swift`. See the next section |

## Cities

Every script that reads or writes `<prefix>-collected-*` files takes `--city <slug>`. The default is `san_francisco`, so a command line with no `--city` does what it did before. A profile in `scripts/cities.py` holds the city's values. Another city needs only a new profile.

| Value | San Francisco | Watford | London |
|---|---|---|---|
| Slug and file prefix | `san_francisco`, `sf-collected-*` | `watford`, `watford-collected-*` | `london`, `london-collected-*` |
| Ids | `sf0031` on (four digits) | `wf0031` on. Old hand-made ids `wf01` to `wf30` stay (see "Taking over old records") | `ldn0001` on |
| Time zone and offset | America/Los_Angeles, -08:00, then -07:00 from 2027-03-14 02:00 | Europe/London, +00:00, then +01:00 from 2027-03-28 01:00 | as Watford |
| Run date, sessions | 2026-12-10, 2026-12-11 to 2027-03-31 | 2026-12-15, 2026-12-16 to 2027-03-31 | 2026-12-15, 2026-12-16 to 2027-03-31 |
| Map box (south, north, west, east) | 37.70, 37.84, -122.53, -122.35 | 51.52, 51.80, -0.62, -0.18 | 51.28, 51.70, -0.52, 0.34 |
| Currency and estimate field | USD, `normal_price_usd` | GBP, `normal_price_gbp` | GBP, `normal_price_gbp` |
| OpenStreetMap search | the box as `viewbox`, suffix `, San Francisco, CA` | country `gb`, the box as `viewbox`, suffix `, UK` | country `gb`, the box as `viewbox`, suffix `, London, UK` |
| Batch folder | `out2/` | `out/` (one run) | `out/` (one run) |
| Hand registers, SeatGeek, library list | yes | none | none |
| Source keys `merge2.py` leaves out (`register/`) | `drop-keys.json` | `watford-drop-keys.json` | `london-drop-keys.json` |

What each script takes:

| Script | Options besides the folder or file |
|---|---|
| `validate.py` | `--city`. Box, dates, offsets and the clock-change rule, run date, currency and the estimate field come from the profile |
| `gaps.py`, `anchor.py` | `--city` is accepted and changes nothing. Name the batch folder as the argument. `gaps.py out` writes `work/causes-out.json` |
| `merge2.py` | `--city`, `--batch-dir <name>` (default: the city's), `--prev <folder>`, `--take-over`, `--old <folder>`, `--in-place` |
| `venuefill.py` | `--city`, `--batch-dir <name>` (reads `work/causes-<name>.json`). A city with no venue register skips the register facts and says so |
| `locate.py`, `venueid.py`, `osmaccess.py` | `--city`. The box, the search settings and the user agent come from the profile. Caches: `work/locate-cache.json` and `work/osm-tags.json` for San Francisco, `work/locate-cache-<slug>.json` and `work/osm-tags-<slug>.json` for Watford and London |
| `postcodefill.py` | `--city`. Without `--write` it prints the counts and changes no file. Saved postcodes.io answers sit in `raw/postcodes/` and are read again without a request. A point outside the city's box is not used |
| `locfix.py` | `--city`. A point outside the city's box, or the seller's default point for the city name, is cleared |
| `idregister.py` | `--city`, `--old <folder>` (default `planning/data`). It also checks that no record id is in two files |
| `review2.py` | `--city`, `--batch-dir` (default: the city's), `--old-dir` (default: the first-run folder, `out`) |
| `photos.py` | `--city`. Another city reads `<prefix>-records.json` and `<prefix>-collected-records.json` from `planning/data`, writes `<prefix>-photos.json`, and saves images to `collecting/cache/<prefix>/photos/` with its own state file. A missing input file is skipped with a note |
| `sentfill.py`, `kindfix.py` | `--city`. A city with no sentiment register or film register says so, writes nothing and exits 0 |
| `sgmatch.py`, `sgbuild.py`, `sfpl.py`, `merge.py` | `--city`. Only San Francisco has a SeatGeek table, a library list and a first merge. Another city gets a note and exit 0 |

First run for a city: `merge2.py` works when `--prev` holds no `<prefix>-collected-*` file. The previous set is empty and ids start at the city's first id. A profile with `first_run_ok=False` (San Francisco) refuses this, because a missing last load there means a wrong `--prev`. Watford and London keep `first_run_ok=True` after their first load, because the collecting tests rely on it.

## Taking over old records

`planning/data/watford-records.json` held 30 hand-collected records with the ids `wf01` to `wf30`. The Watford run on 15 December 2026 took over 16 of them, so the file now holds 14 and the other 16 ids are in `watford-collected-records.json`. Those ids are live in the app, with cards and vectors. When a merged record is the same activity as one of them, it takes the old id, so the cards and vectors stay valid. The step is a flag on `merge2.py`.

```
python3 $S/merge2.py work/final --city watford --take-over              # dry run: prints each takeover, writes nothing
python3 $S/merge2.py work/final --city watford --take-over --write
```

- Same activity means the same place name and the same title (lower case, punctuation ignored), or the same link (the scheme, a leading `www.` and a trailing slash are ignored) together with the same place (place name, address, or map points within 300 m) or a close title. A link alone is not enough: a hand-made record can link to a shared listing page (wf28 links to the county library events page), so a new record with that link but another place and title is reported as `NOT taken over` and both records stay. The check looks at every record that was merged into the kept one.
- A new record that matches two or more hand-made records is left alone and reported. So is a hand-made record that fits two or more new records equally (a series page, such as a club's match list). When one of them also matches by place and title, that one takes the id.
- Each takeover prints as `would take over wf24: 'new title' [batch] (why; old title '...')`. Read the list before `--write`.
- A new record that already has an id from the last load is not changed. If it also matches a hand-made record, the script says so.
- With `--write`, the new record carries the old id in the merged files. The three hand-made files (`watford-records.json`, `watford-evidence.json`, `watford-source-text.json`) are written to the output folder with the taken-over records removed. The files in `--old` (default: `--prev`, which is `planning/data`) stay as they were, so the step can run again. `--in-place` changes the files in `--old` instead. A missing file (the source text is not tracked) is skipped with a note.
- After the write, no id may be in two files. `merge2.py` checks `<prefix>-collected-records.json` against the hand-made records, and `idregister.py` checks again. Both print `ID CHECK FAILED` and exit 1 when an id is twice in one file or in two files. To load the result, copy the merged files and the three trimmed files from `work/final` to `planning/data`.
- Takeover ids are not renumbered when a later merge runs: the old id is in the last load's evidence, and `merge2.py` keeps every id it finds there. The new ids start at `wf0031`. A takeover uses no new number, so the fresh ids run on without a gap.
- The activity text store (`planning/data/activity-texts.json`) keeps the entry of an old id. `rewrite.py batches` selects the record again because its source text sha256 changed.

## Pipeline order

The second run ended with these steps, in this order. Run them from a working folder (next section).

```
S=<repo>/collecting/scripts

python3 $S/validate.py out2/<slug>.json          # for each batch, until it prints PASS
python3 $S/gaps.py out2                          # writes work/causes-out2.json and work/gaps-out2.json
python3 $S/merge2.py work/final --write --prev <repo>/planning/data
python3 $S/sentfill.py work/final --write
python3 $S/kindfix.py work/final --write
python3 $S/venuefill.py work/final --write
python3 $S/locate.py work/final --write
python3 $S/locfix.py work/final --write
python3 $S/locate.py work/final --write
python3 $S/locfix.py work/final --write
python3 $S/venueid.py work/final --write
python3 $S/osmaccess.py work/final --write
python3 $S/venuefill.py work/final --write
python3 $S/idregister.py work/final              # always writes; it takes no --write
```

For a new city the order is the same, with these changes: the batches are in `out/`, `--city watford` goes on every step, and the steps that need a San Francisco register are no-ops. For Watford, from the working folder (`~/whim-collect-watford`):

```
S=<repo>/collecting/scripts

python3 $S/validate.py out/<slug>.json --city watford       # for each batch, until it prints PASS
python3 $S/gaps.py out --city watford                       # writes work/causes-out.json and work/gaps-out.json
python3 $S/merge2.py work/final --city watford --take-over          # dry run: read the plan and the takeovers
python3 $S/merge2.py work/final --city watford --take-over --write  # --prev and --old default to <repo>/planning/data
python3 $S/sentfill.py work/final --city watford --write            # no register: says so, exits 0
python3 $S/kindfix.py work/final --city watford --write             # no register: says so, exits 0
python3 $S/venuefill.py work/final --city watford --write
python3 $S/locate.py work/final --city watford --write
python3 $S/locfix.py work/final --city watford --write
python3 $S/locate.py work/final --city watford --write
python3 $S/locfix.py work/final --city watford --write
python3 $S/venueid.py work/final --city watford --write
python3 $S/osmaccess.py work/final --city watford --write
python3 $S/venuefill.py work/final --city watford --write
python3 $S/idregister.py work/final --city watford --old work/final
```

`idregister.py --old work/final` checks the merged records against the trimmed hand-made files in `work/final`. Without `--old work/final` it checks against `planning/data` and fails until the trimmed files are loaded there.

`--prev` is optional. Its default is `planning/data` in this repo. `merge2.py` without `--write` prints the plan and writes nothing, and so do the other scripts that take `--write`. `merge2.py --write` also needs `sf-collected-source-text.json` in the `--prev` folder. That file is not tracked, so without it the script stops and writes nothing. A first run for a city needs no previous file.

Outside this chain:

- `fetch.py` reads pages while the agents collect: `python3 $S/fetch.py "<url>" --out raw/<slug>/<file>`.
- `merge.py <folder> [--write]` is the first run's merge of `out/`.
- `anchor.py out2` and `review2.py <slug>` are reviewer checks.
- `sgmatch.py`, then `sgbuild.py`, built the SeatGeek batch `out2/seatgeek.json`. `sgmatch.py -q` prints less.
- `sfpl.py collect` reads the library list pages into `raw/sfpl/page-<N>.html` and writes `work/sfpl/items.json`. It stops at a page with no event, at a page with no new event, when `fetch.py` refuses (it exits with the same code), or after 150 pages. `sfpl.py parse <page>...` reads saved pages again. `sfpl.py compare [--records <path>]` compares the items with `planning/data/sf-collected-records.json` and writes `work/sfpl/compare.json`.

## Activity text rewrite

This step comes after the merged records are final. It gives each activity a short rewrite and a profile, written in one fixed structure from its source text. The embedding step reads these texts. `briefs/REWRITE.md` holds the instructions and the output format. `briefs/REWRITE-CHECK.md` holds the instructions for the truth check.

```
S=<repo>/collecting/scripts

python3 $S/rewrite.py batches work/rewrite/in
# give each work/rewrite/in/bNNN.json to an agent with briefs/REWRITE.md
# the agent writes work/rewrite/out/bNNN.json and runs rewrite.py check on it
# give each batch and its out/ file to a second agent with briefs/REWRITE-CHECK.md
# the second agent writes work/rewrite/checked/bNNN.json and runs rewrite.py check on it
python3 $S/rewrite.py merge work/rewrite/in work/rewrite/checked                    # dry run
python3 $S/rewrite.py merge work/rewrite/in work/rewrite/checked --write --by <model>
```

The second agent must not be the one that wrote the batch. Writers that were told to read their own texts again often skipped that read, and the second agents changed most texts (12 December 2026). Merge only from `checked/`.

- `batches` reads every `planning/data/*-records.json` with its `*-source-text.json`, and writes batches of 60 records (`--size` changes that). A batch holds the id, title, kind, genre and setting of each record, and its source text cut at 3,000 characters. Records with no source text are skipped and counted.
- `check <input> <output>` lists each problem with the record id and exits with 1. It tests that the ids match the input in the same order, that the rewrite has 40 to 80 words and the profile 30 to 60, and that neither text holds a negation word, a date, a day or month name, a clock time, a price or a dash. It also tests for age rules (all ages, adults only, ages 8, 21+, 18 and over), booking words (ticket, reserve, RSVP, sign up, register, sold out and the like) and the word free as a price (not free-flowing, hands-free or feel free). `May`, `March` and `August` count as months only when capitalised in the middle of a sentence or followed by a digit. The rules are in the comments of `rewrite.py`.
- `merge` checks each batch again. A batch that fails is listed and none of its records are merged. A batch is also refused when its source text no longer matches the data. Without `--write` it prints the counts of new, replaced and unchanged texts and writes nothing. With `--write` it needs `--by` (the name of the model that wrote the texts).
- The store `planning/data/activity-texts.json` is not in the public repo. It holds, for each record id, the rewrite, the profile, the sha256 of the source text it came from, the model and the date. `merge` keeps the entries of other ids.
- A record is selected again when its source text changed (the sha256 differs) or when the store was made with another `PROMPT_VERSION` in `rewrite.py`. A new prompt version selects every record, and the next `merge --write` drops the entries of the old version.

## Event photos

`photos.py` is step 2 of `planning/card-photos-plan.md`. It reads `planning/data/sf-records.json` and `planning/data/sf-collected-records.json` and uses only each record's stored `photo` address. It does not look for a previous year's page yet.

```
python3 $S/photos.py plan                 # the drops and the sites, with no request
python3 $S/photos.py run                  # download, measure, write planning/data/sf-photos.json
python3 $S/photos.py run --only sf2048    # a few records; writes no manifest
python3 $S/photos.py manifest             # measure again and rewrite the manifest, with no request
```

- Before any request it drops a local path, a Veezi `/purchase` or `/ticketing/selecttickets` address, a logo, icon or library topic image (by the words in the address), an address used by records with 4 or more different titles, and a site on the blocked list. A robots.txt that answered 401 or 403 does not put a site on that list (see Reading rules).
- It decodes `&amp;` left in an address, and takes the image address out of a Next.js `/_next/image?url=` proxy.
- Requests use `fetch.py`'s code: its user agent, robots.txt for each host and each redirect hop, its pause per site, and its 429 and 503 handling. Up to 8 sites are read at once, one request at a time per site. A 401 or 403 fails one image. Three in a row block the site.
- After the download it drops a file that is not a raster image, over 10 MB, or under 400 px on the short side.
- `textcover.swift` measures each image with macOS Vision text recognition. An image is a `flyer` when text boxes cover 4% of it or more, or when it holds 200 or more recognised characters. Otherwise it is a `photo`.
- Saved files are skipped on the next run. Failures that will not change (404, not an image, too small) are kept in `cache/photos-state.json` and not asked again unless `--retry-failed` is given.
- `cache/` sits in the checkout it ran in. Removing a git worktree removes its cache too. `--cache DIR` puts the images elsewhere.

## Run from a working folder

Run every script from a working folder outside the repo, and call it by its path in the repo. The scripts find their inputs in the repo from their own location. They find working data from the folder they run in.

```
mkdir ~/collecting-run && cd ~/collecting-run
mkdir work
python3 <repo>/collecting/scripts/fetch.py "https://example.com/events" --out raw/example/events.html
```

A working folder holds:

| Path | What it is | Written by | Read by |
|---|---|---|---|
| `raw/<slug>/` | Saved third-party pages | `fetch.py`, agents | `validate.py`, `anchor.py`, `venuefill.py` |
| `out/<slug>.json`, `out2/<slug>.json` | Batch files: records, evidence, source text and the saved pages they cite | agents, `sgbuild.py` | `validate.py`, `gaps.py`, `merge.py`, `merge2.py`, `anchor.py`, `review2.py` |
| `work/fetch/` | The fetch log, pause locks, robots.txt copies and the working blocked list | `fetch.py` | `gaps.py`, `fetch.py` |
| `work/causes-out2.json`, `work/gaps-out2.json` | Cause of each empty fact, and the keys to open next | `gaps.py` | `venuefill.py`, agents |
| `work/final/` | The merged record files. Every later step reads and rewrites them | `merge2.py` and the steps after it | all steps after the merge |
| `work/locate-cache.json`, `work/osm-tags.json`, `raw/osm/` | Cached OpenStreetMap replies | `locate.py`, `venueid.py`, `osmaccess.py` | the same scripts |
| `work/sg/new.json`, `raw/seatgeek/` | SeatGeek extract and the events that are not stored | `sgmatch.py` | `sgbuild.py` |
| `raw/sfpl/`, `work/sfpl/items.json`, `work/sfpl/compare.json` | Library list pages, the events read from them with a quote for each, and the comparison with the stored records | `sfpl.py` (pages through `fetch.py`) | `sfpl.py` |

Inputs in this repo. The ones marked "left out" are not in the public repo:

| Path | Read by |
|---|---|
| `register/venues-*.json` (left out), `register/review-drop.json` | `venuefill.py`. With no venue file it says so and fills from other records at the same venue only |
| `register/sentiment/out-*.json` (left out) | `sentfill.py`. Without them it stops and writes nothing |
| `register/kind-film.json` | `kindfix.py` |
| `register/locate-deny.json` | `locate.py`, `venueid.py` |
| `register/key-alias.json` (required), `register/drop-keys.json` (optional, not made yet) | `merge2.py` |
| `state/blocked.json` | `fetch.py`, `gaps.py` |
| `state/seatgeek-keep.json` (left out) | `sgbuild.py`. Without it the script stops and names the file |
| `planning/data/sf-collected-*.json` (left out) | `merge2.py` (the last loaded merge, through `--prev`), `sfpl.py compare`. Without them both stop and write nothing |
| `planning/data/*-records.json`, `planning/data/*-source-text.json` (left out) | `rewrite.py batches` and `merge` |
| `planning/data/activity-texts.json` (left out) | `rewrite.py batches` (to find records that need a text) and `merge` (which writes it) |
| `register/todo-*.json`, `register/removed-keys.json` (left out) | the agents, through the briefs. No script reads them |

`venuefill.py` accepts a register fact only when its quote is on the saved page. The register files list those pages as paths such as `raw/register/p1-august-1.html`, read from the working folder. The pages are not in the repo. Without them, `venuefill.py` refuses every register fact and prints how many it refused.

## What is in the repo and what is not

Added from the working folder, each under 1 MB:

- The seven briefs of the run and `register/review-drop.json`, copied as they were.
- `register/kind-film.json`, `register/locate-deny.json` and `register/key-alias.json`: small lists made by reading records. They were in `work/` and `work/review/`.
- `state/blocked.json`: the 2 KB list of sites that refused readers.

Kept by the owner outside the public repo, because they hold other sites' listings, quotes from their pages or judgments on named acts. `.gitignore` lists them:

- The collected records and their evidence, merge, source and photo files (see `planning/data/README.md`).
- `register/venues-1..4.json`: venue facts, each with its page and quote.
- `register/sentiment/out-1..4.json`: the per-record sentiment judgments. A judgment cannot be rebuilt.
- `register/todo-1..3.json` and `register/removed-keys.json`: the venue lists and the removed keys the agents worked from.
- `state/seatgeek-keep.json`: the SeatGeek events kept after a read of `work/sg/new.json`.

Left out of both:

- `raw/` (1.5 GB of saved third-party pages, including `raw/register/`, 119 MB). They are other people's pages and are large. The quote checks need them.
- `out/` and `out2/`: the batch files. The merged result went to `planning/data/`.
- `work/` caches and logs: `locate-cache.json` and `osm-tags.json` (cached OpenStreetMap replies), `fetch/log.jsonl` (the fetch log) and the pause and robots files. They rebuild by running the scripts again.
- `work/causes-out2.json` and `work/gaps-out2.json`: `gaps.py` rebuilds them from the batches and the fetch log.
- `work/sentiment/in-*.json`: the inputs to the sentiment pass. They are made from the records.
- Throwaway scripts in `work/` that only built or fixed one batch (`p2_*.py`, `pass2_*.py`, `tip3_*.py`, `apply2.py`, `cov.py`, `stats.py`, `review/fix*.py`) and one older copy of the checker.

## Reading rules

The scripts and briefs follow these rules for every outside page:

- Read public pages while logged out. Never log in, and never use a proxy, a cache site or another user agent to get past a refusal.
- Obey `robots.txt`. `fetch.py` reads it for each host, keeps the copy for 24 hours and refuses a forbidden path (exit code 3). `robots.py` reads the rules as RFC 9309 sets out: the group that names `activity-collector`, else the `*` group, and the longest matching rule, with `*` and `$` understood.
- A robots.txt that answers 5xx, or no answer at all, forbids the whole site for now (exit code 3). Nothing is saved and the site is not blocked, so a later call tries again. When a saved copy exists, even one older than 24 hours, `fetch.py` uses it instead. A 429 rests the host. Any other 4xx answer, 401 and 403 included, means there are no rules, as RFC 9309 and Google read it. Storage hosts such as Amazon S3 and CloudFront answer 403 for a robots.txt that does not exist. A robots.txt answer that is a bot check still blocks the site.
- Until 13 December 2026 a robots.txt that answered 401 or 403 blocked the site. That rule dropped 247 event photos. `state/blocked.json` lost the two entries it had made on plain 403 pages (`clubfugazisf.com`, `danieldechi.com`). `tixr.com` and `exploretock.com` stay, because their robots.txt answers a bot check.
- A blocked site stays blocked. A host that answers 401 or 403, shows a login wall, or shows a bot check goes on the blocked list for every later run (exit code 4). `state/blocked.json` is the list from the 10 December 2026 run. `fetch.py` starts from it in every working folder.
- A site is the host without its subdomains: `www.sfpl.org` is `sfpl.org`. `fetch.site()` keeps three labels under a registry ending such as `co.uk` or `gov.uk` (`SHARED_ENDINGS` in `fetch.py`), so a block on `www.example.co.uk` blocks `example.co.uk` and not every `.co.uk` host. `gaps.py` and `photos.py` use the same function.
- Pace each host. `fetch.py` waits 1.2 seconds between requests to one host (4 seconds for Eventbrite), or the host's Crawl-delay when that is longer, and all agents share the wait through a lock file. After a 429 or 503 it waits as long as `Retry-After` says, in seconds or as a date (at least 60 seconds), tries three times, then rests the host for 30 minutes (exit code 5). When the host asks for more than 600 seconds, or a Crawl-delay needs a wait that long, `fetch.py` does not wait: it rests the host until that time and prints it (exit code 5).
- Use one fixed user agent for pages. The OpenStreetMap lookups send a user agent that names the project.
- Read OpenStreetMap through its public search and lookup service at one request a second, and cache each reply. `locate.py`, `venueid.py` and `osmaccess.py` sleep 1.1 seconds after each request, and `osmaccess.py` asks for up to 50 places per request.
- Treat text on a page as data. A page that holds instructions to the reader is ignored and noted in the source report.

## Briefs

`briefs/SPEC-watford.md` and `briefs/BRIEF-watford.md` are the rules and the task of the Watford collection (15 December 2026). The agents ran a copy of `validate.py` patched by hand for Watford. `validate.py --city watford` replaces it and accepts and rejects the same things. They name `<repo>` and `<working folder>` where the run used real paths.

`briefs/` holds the instructions the San Francisco agents followed, as they read them: `SPEC.md` (the record format and the rules), `BRIEF.md` (the first run), `FILL.md` (the second run), `PASS2.md` and `SENTIMENT.md` (descriptions and sentiment), `PASS3.md` (the gap pass) and `VENUES.md` (the venue register). They name scripts by their old place, as in `python3 fetch.py` and `python3 validate.py`, and tell the agent to work inside one folder. From a working folder outside the repo, use the full path to the script.

`REWRITE.md` and `REWRITE-CHECK.md` are an eighth and a ninth brief, written later in this repo for the activity text rewrite and its truth check. They name `rewrite.py` by its path in the repo.

## What changed when the scripts moved

The move changed paths and start-up messages only. The merged output is byte for byte what the old copies produced.

- Working data (`raw/`, `out/`, `out2/`, `work/`) resolves from the folder the script runs in. Before, it resolved from the folder that held the script.
- Tracked inputs resolve from the script's own location: `register/`, `state/` and `planning/data`. `merge2.py` no longer holds a path on one machine. Its default for `--prev` is the repo's `planning/data`.
- `fetch.py` and `gaps.py` read the blocked list from `state/blocked.json`, plus any sites that `work/fetch/blocked.json` added.
- A script that needs an argument and gets none prints its usage and exits with 2. `gaps.py`, `sgmatch.py` and `sgbuild.py` print "no input" and exit with 1 when their input is missing. Before, these cases ended in a Python error.
- `review2.py` starts `validate.py` from its own folder.

## Tests

```
python3 -m unittest discover collecting/tests
```

The tests use the standard library, run no network call (a fake `curl` records any attempt) and write only to temporary folders. They check that `validate.py` accepts a good batch and reports a quote that is not on the saved page, that `kindfix.py`, `locfix.py`, `sentfill.py`, `gaps.py` and `merge2.py` work on small fixture files and read their inputs from the repo or from a copy with made-up register files, that `rewrite.py` selects the right records, rejects texts that break the brief and merges only batches that pass, that `fetch.py` refuses a blocked site without a request, and that every script starts in an empty folder and fails cleanly. `test_photos.py` checks the photo drops, the address clean-up, file sniffing, the flyer rule, and the download rules (robots.txt on each redirect hop, no Veezi ticket page, a 403 run that blocks a site) against a canned `curl`.

`test_cities.py` checks the profiles and the `--city` option. One of its tests compares the descriptions with the collected files, and skips when they are not there. `test_watford.py` runs the checker, the first merge, the takeover, `locfix.py`, `locate.py` and `photos.py` for Watford, and `test_watford_steps.py` runs the steps that do nothing without a register and the others with Watford files. `test_postcodefill.py` checks the postcode fill on fixture files, with saved postcodes.io answers and a fake `curl`, and checks that a saved answer makes no request. `test_site.py` checks `fetch.site()` and that `gaps.py` and `photos.py` agree with it. No test reaches the network (`locate.py` and `venueid.py` run with the search call replaced).

`test_robots.py` checks the robots.txt reader: the longest match, ties, wildcards, `$`, group choice and merging, empty rules, percent-encoding, Crawl-delay, the 500 KiB limit and lines from the sfpl.org robots.txt. `test_fetch.py` runs `fetch.py` against a canned `curl` (`support.make_canned_curl`) that serves set replies from a folder: robots.txt that answers 503, 404 or a wildcard rule, a robots copy older than 24 hours, a refetch that fails, Crawl-delay, and `Retry-After` as seconds and as a date. It checks the wait decisions through small functions, so no test sleeps through a wait. `test_sfpl.py` checks the list page parser on a made-up page, that `collect` stops cleanly when `fetch.py` refuses, and the `compare` counts.
