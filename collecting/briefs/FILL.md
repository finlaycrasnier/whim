# Second run: every event, every fact the sources publish

Work as an experienced collector of city event data: careful with facts, quick with scripts, strict about never guessing.

The first run left two gaps. It kept 1,028 of 4,348 items seen, because each batch had a target and a "spread" rule. And it left many facts empty, because it read listing pages and did not open each event's own page or its ticket page. This run closes both gaps for your batch.

Read `SPEC.md` first. Every rule there still holds except the ones this file replaces.

## What changes from the first run

1. **No target, no cap, no spread.** Keep every item from your sources that passes the keep and skip rules in `SPEC.md`. A venue with 99 shows gives 99 records. A series that repeats (weekly class, nightly run) is still ONE record with its sessions, now up to 30 sessions.
2. **Open each event.** For every record, old or new, that lacks a price, an age rule, an end time, an address or a photo, read the event's own page. If a fact is still missing and the page links to a ticket page, read that ticket page too (one hop). Read embedded data first: a `application/ld+json` block of type `Event` often holds `offers` (price), `endDate`, `location.address`, `geo` and `typicalAgeRange`. Eventbrite event pages hold all of these.
3. **Venue facts.** When your source is a venue, read its visit, FAQ, tickets or accessibility page once. Use it for the address, the step-free access fact, a standing age rule ("this is a 21+ venue") and a standing price (a cinema's general admission, a museum's adult ticket). A venue fact fills an event's empty field only when the venue page states it for all events. The evidence quote comes from that venue page.
4. **Read pages only through `fetch.py`.** Never call curl, wget, a Python HTTP library or WebFetch yourself.

       python3 fetch.py "<url>" --out raw/<your-slug>/<file>

   It holds the pace for each host across all agents, obeys robots.txt and keeps the blocked list. Its first word tells you what happened:
   - `OK`: saved.
   - `ROBOTS`: the site forbids that path. Leave it.
   - `BLOCKED`: the host refuses automated readers. Leave the whole host. Never try another way in.
   - `RATE`: the host asked us to slow down. This is not a block. Work on other hosts and come back after the time it prints. Keep coming back until the host's items are done or your other work is finished and it has refused three rests in a row.
   - `FAIL`: try once more later, then record "read failed".
   Do not run more than 2 `fetch.py` calls at once.
5. **Firecrawl** (`firecrawl_scrape`): only for a page that `fetch.py` saved with `OK` and that holds no event data because a script loads it. At most 25 calls. Never on a `BLOCKED` or `ROBOTS` host. Save the reply under `raw/<your-slug>/` and list it in `pages` with read method `browser`.
6. **The List (foopee) time format.** `7pm/8pm` means doors at 7pm and show at 8pm. The session start is the show time. Put the doors time in `booking.text` or `time.text`. This was checked against The Independent's and Great American Music Hall's own pages.
7. **Price with fees.** `price.amount` is the lowest standard adult price as the page shows it. When the page shows a price with fees included, use it and say so in `price.text` ("$34.01 with fees").

Rules that do not change: facts only from a saved page, a quote for each fact, `null` when no page states it, no guessed end time, no guessed "free". The skip rules stay (outside San Francisco, online only, children only, members or staff only, already over, after 31 March 2027, meetings, conferences).

## Your files

- Start from `out2/<your-slug>.json`. It is a copy of the first run's batch after review. Write your result to the same file, in the same format.
- **Existing records:** fill empty facts and add their evidence. Do not change a value that is already set, the title, the description, the kind or the sentiment, unless a page proves it wrong. If you correct one, list the key and the reason in your final message. Keep the record's `key`.
- **New records:** full records as in `SPEC.md`, with description, estimates and sentiment. Use the same key scheme as the records already in the file.
- Do not bring back the keys listed in `work/review/removed-keys.json`. A reviewer removed them.
- New pages go under `raw/<your-slug>/`, scripts and notes under `work/<your-slug>/`. The pages saved by the first run are still there; reuse them when the fact is in them, and re-read a listing page only when you need more than the first run saved.
- Update `source_report`: for each source, `items_seen`, `items_kept` and `skip_reasons` with real reasons. "Not chosen" is no longer a valid reason.
- Work only inside this folder. Do not use git. Do not read or write anything else on this machine.

Work method: scripts fill copied fields and quotes from the saved pages. Your judgments (keep or skip, kind, description, estimates, sentiment) go in a small separate file keyed by item, and a script joins the two. Do not type records by hand. Save your progress to the output file as you go, so a stop loses little.

Run the checker until it prints `PASS`:

    python3 validate.py out2/<your-slug>.json

## Final message, under 200 words

- Records before and after.
- For price, age rule, end time, address and photo: how many records had the fact before, and how many have it now.
- The checker's last line.
- Each source: status, items seen, items kept, and the top skip reasons.
- Each fact that is still empty on many records, with the cause in plain words: "the source does not publish it", "ticket seller blocked", "rate limit not cleared", "page loads by script".
- Any value you corrected on an existing record.
