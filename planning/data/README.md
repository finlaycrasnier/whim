# Activity data

The 44 hand-made activity records and the files that go with them.

The collected records are not in the public repo. They hold facts and listing text from sites such as Eventbrite. The owner keeps them, with the evidence and the copied page text, outside this repo. `.gitignore` lists them, so a checkout can hold them untracked. The scripts and tests run without them.

## Files in this repo
| File | What it holds |
|---|---|
| `sf-records.json`, `watford-records.json` | 44 hand-made records from 1 December 2026: 30 for San Francisco and 14 for Watford. The Watford run took over the other 16 Watford records, which keep their ids in the collected Watford file. The texts are Whim's own words, and the records hold no photo addresses. `venue_id` is the OpenStreetMap id of the place |
| `handmade-sentiment-signals.json`, `handmade-sentiment-marks.sql` | The three hand-made records whose own page says they sell out, with the page, and the SQL that sets the 44 marks in the live database (built by `worker/scripts/set-handmade-marks.mjs`) |
| `watford-sources.json`, `sf-sources.md` | The sources tried for each city: how each is read, and what was skipped |
| `id-register.json` | The organiser and act ids in the hand-made records |
| `sf-entries.json`, `sf-scores.json`, `sf-baselines.json` | The earlier test entries and attribute scores (history) |

## Files the owner keeps outside the repo
| File | What it holds |
|---|---|
| `sf-collected-records.json` | 3,454 San Francisco records, collected on 10 December 2026 in two runs and one added batch |
| `watford-collected-records.json`, `london-collected-records.json` | 406 Watford and 1,782 London records, collected on 15 December 2026 with the same steps |
| `*-evidence.json` | For each record: the page and the quote behind each fact, the sources read, and notes. In the collected set, `empty` gives the cause of each empty fact |
| `*-source-text.json` | The text of the page each record came from |
| `activity-texts.json` | The rewrite and the profile of each record, which embedding reads. Written by `collecting/scripts/rewrite.py` |
| `*-collected-merged.json` | The records that lost a merge (442 in San Francisco), each with the record that stays |
| `*-collected-sources.json` | Every source of a collection: read, held or blocked, with the reason |
| `*-collected-id-register.json` | The organiser and act ids in the collected records |
| `*-photos.json` | The event photos saved by `collecting/scripts/photos.py`: for each usable image, its file in `collecting/cache/`, its size, `photo` or `flyer`, and the host it came from. `_summary` counts each outcome |

The connector's database is loaded from every `*-records.json` file in this folder. A load leaves out what its files leave out: with no evidence file, no source text or no photo address, the database keeps the values it holds. See "Database" in `worker/README.md`.

## The 10 December 2026 collection
This section describes the San Francisco records that are kept outside the repo.

Research agents ran the nine collecting steps in `planning/03-architecture.md` by hand, in two runs on the same day. These runs came before the automatic collector. The collector in `collector/` is live since 14 December 2026, and it adds its records to the database, not to these files. The scripts the agents and a person ran by hand, with their briefs, are in `collecting/`. See [collecting/README.md](../../collecting/README.md).

- **Scope.** Activities for adults inside San Francisco that start between 11 December 2026 and 31 March 2027.
- **First run.** 978 records. Half had no price. Each batch had a target count, and the agents read list pages only.
- **Second run.** It applied the rules under "Closing gaps" in the design: take every item, read each item's own page and its ticket page, read each venue's standing facts once, and give every empty fact a cause. The 978 records kept their ids.
- **Added batch.** 195 shows with 434 dates from SeatGeek's event search, read through a data service. They play at venues whose own sites refuse readers, among them Cobb's Comedy Club (45), Davies Symphony Hall (26), SFJAZZ (25) and the Punch Line (22). The search listed 1,186 dates. 603 were already stored. The rest were left out: repeat listings, later dates of shows already stored, children's shows, and 30 listings with a wrong or unsure venue.
- **Result.** 3,454 records with 5,472 dated sessions. 30 records are standing visits with opening hours. 442 duplicates across sources were merged, and 32 pairs with the same venue and time and different names were left apart. One record, an online-only session listed under San Francisco, has the status "ended".
- **Sources.** 140 sources were tried. 100 were read. 25 were held: no dated events, no readable list, or outside the scope. 15 refused the reads and stay blocked.

### What is filled
| Fact | First run (978) | All records (3,454) | Empty: no page states it | Empty: site refuses readers | Empty: read failed |
|---|---|---|---|---|---|
| Price | 492 (50%) | 2,777 (80%) | 506 | 122 | 49 |
| Age rule | 329 (33%) | 1,688 (49%) | 1,639 | 124 | 3 |
| End time or length | 620 (63%) | 2,441 (71%) | 971 | 41 | 1 |
| Address | 701 (71%) | 3,363 (97%) | 42 | 41 | 8 |
| Map location | 866 (88%) | 3,327 (96%) | | | |
| Photo | 558 (57%) | 2,774 (80%) | 614 | 66 | |
| Booking needed | 460 (47%) | 2,052 (59%) | 1,333 | 68 | 1 |
| Step-free access | 56 (5%) | 1,188 (34%) | 1,906 | 305 | 55 |

- **No page states it.** The item's page, its ticket page and the venue's site were read, and none gives the fact.
- **Site refuses readers.** The fact sits behind a seller or a venue site that answers with a bot check or forbids the page in `robots.txt`: Ticketmaster, Tixr, AXS, Resident Advisor and several cinema booking pages. Whim does not go around a refusal.
- **Read failed.** The page loads the fact by script, or the page answered with an error. 43 of the 49 prices are Alamo Drafthouse screenings.
- **Standard ticket.** 36 Roxie Theater screenings take the cinema's standard ticket from its own price page: $14, or $11 when every showing starts before 3 pm. The Balboa, 4 Star and Vogue state no ticket price on a page a reader may open, so their 72 prices stay empty.
- **Marketplace records.** The 195 SeatGeek records hold no price, no end time and no photo. SeatGeek sells resale tickets, so its prices are not the box office price, and its end times are placeholders. Before this batch 85% of the records had a price. The batch brings the share to 80%.
- **Map location.** The 127 records without one have no street address, or the search gave no sure match.

### How the reads were done
Public pages, read while logged out, with `robots.txt` obeyed and a pause per site that every agent shared. A site that answered "too many requests" was slowed and read again later. A site that answered with a login wall, a bot check or a refusal was marked blocked and left alone. A browser-rendering service was used only for pages that return nothing without a browser.

Map locations and wheelchair tags come from OpenStreetMap's place search, read under its usage policy: one request a second, named, with each reply saved.

### Checks
- A script confirmed that every quoted fact appears in the saved page, on every batch.
- A second script compared each record's date with the text around its name on the list page. It found eight basketball games with the right opponent and a neighbour's date. They were rebuilt under their old ids.
- Each load was rehearsed on a copy of the database as the load before left it. The first cancelled nine dates: the eight wrong game dates, and one party whose own page gives another time. The second, which added the remaining Eventbrite listings, cancelled none and changed the wording of no stored record. The load that added the SeatGeek batch cancelled none. Six stored records gained an address from a new record at the same venue, and two of the six gained a map location the same way.
- A check moved six records to the map location the other records at their address hold, and cleared nine that sat on a ticket seller's default point for the city.

### Known gaps
- **Step-free access.** 1,005 values are the venue's own statement. 183 are the OpenStreetMap wheelchair tag of the matched place, reported by map contributors. A tag of "limited" stays empty.
- **Venue id.** 1,391 records have an OpenStreetMap id, set only where the name matched and the place lies within 150 metres.
- **Sentiment mark.** Every record has a mark from 1 to 5 with a reason: 125 at 2, 2,086 at 3, 1,137 at 4 and 106 at 5. The marks are a judgment from general knowledge of the act, the organiser and the venue. The second run judged again, one by one, the records that shared a default reason. The 44 hand-made records in `sf-records.json` and `watford-records.json` hold a mark too, from `worker/scripts/set-handmade-marks.mjs`. See `handmade-sentiment-signals.json` for the sell-out signals it reads, and `handmade-sentiment-marks.sql` for the update that sets the marks in the live database.
- **Kind.** 241 film screenings have the kind Film. Both runs first filed them under Arts and culture, because the brief left Film out.
- **Dates.** 1,814 records start in December, 971 in January, 389 in February and 250 in March. Most sites list only a few weeks ahead.
- **Long runs.** A record lists at most 30 sessions per run. A date from the first run stays when the second run did not read its page again.
- **Marketplace listings.** SeatGeek files some shows under the wrong venue. One San Francisco theatre carried a Minnesota theatre's programme, and one Petaluma venue carried a San Francisco address. 30 such listings were left out. A SeatGeek record gives the title, venue, date and time, and the venue's own page should replace it when a reader may open it.
- **Names.** The id register for these records lists ids and records, with no names.
