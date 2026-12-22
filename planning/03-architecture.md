# Whim v1 design notes

Last updated: 2026-12-13

These are the design notes from building Whim, with every rule, value and dated decision. Parts are out of date. [ARCHITECTURE.md](../ARCHITECTURE.md) describes what runs today.

## Shape
Whim is its own service with its own data: the activity records, the vectors, person data and the log of recommendations and replies. Meta's Muse agent (WhatsApp, muse.ai) is the channel to the user. Why its own service: Whim keeps what it learns from each reply, and it can serve a second agent later with the same data. Why Muse is the channel: Muse already holds the conversation, the calendar and the person's attention, so Whim needs no app of its own.

```
Sources ──collect──> Records ──embed──> Vectors ──match──> Card ──deliver──> Muse ──> User
                        │                            ▲                                  │
                        └────────── filters ─────────┤                                  │
                                                     └────── replies and feedback ──────┘
```

Related files: scope and evals in [01-scope.md](01-scope.md), the conversation and the card in [02-flow.md](02-flow.md) and [card-writing-guide.md](card-writing-guide.md), the first connection test in [04-spike.md](04-spike.md).

## Sections
Whim is built in sections that stay apart, in the design and in the code.

| Section | Its job | Takes in | Hands over | State in this repository |
|---|---|---|---|---|
| Collecting | Find activities and turn them into records | Sources | Stored records | Designed. 60 records made by hand (16 Watford ones now sit in the Watford collected file with their ids), and records collected by agents that ran the steps by hand: 3,454 for San Francisco, 406 for Watford and 1,782 for London (counts per file in `planning/data/README.md`). The collected files are not in the public repository. The hand-run scripts are in `collecting/`. The automatic collector in `collector/` is live since 14 December 2026: a second Worker that reads a [register of sources](../collector/src/sources.js), some daily and some weekly, on Cloudflare's free plan only. See `planning/collector-plan.md` |
| Embedding | Turn each activity into a vector (a list of numbers) | Stored records | Vectors and the activity text, in a table of their own | Live since 12 December 2026 as a script an admin runs by hand. 3,512 records have a vector in the live database. The collector embeds each new record it adds with the active version (live since 14 December 2026) |
| Storage | Hold the records, the vectors, the person data and what happened | Writes from every section | Reads for every section | Live. The database holds the activity records, their vectors and what the connector records (12 December 2026). Migration 0006 adds the collector's tables and `activities.held_on`; it was applied to the live database on 14 December 2026 |
| Person data | Hold what Whim knows about a person | The person's words, what Muse sends, the profiles the person names | Facts for the filters, the text profile and the likes that learning reads | Partly built and live since 12 December 2026: facts, statements, "never suggest" items, the interview and the questions after a pick. Profile reading and the text profile check are not built |
| Matching | Remove what the person cannot do, then score what is left | Stored records, vectors, the activity text, person data, the reply log | One recommendation, or none | Live since 12 December 2026: the filters, the taste score, the cost half of effort scaling and the draw. A stated distance limit, the cheaper and closer follow-ups and the check are live since 18 December 2026. The weather filter is live since 21 December 2026. A lasting reach limit is not built |
| Delivery | The connector that Muse calls | A recommendation | The card, and the replies that come back | Live. Since 12 December 2026 the pick comes from the database and the tool takes the typed inputs. A drawn card for every session is built (13 December 2026) and live since 14 December 2026. For a collected activity with no session card, the pick shows the collector's own card, then its scene card, then the placeholder (live since 14 December 2026). The report tool, the send-by time and the hold behind a check-in are built (13 December 2026) and live since 14 December 2026 |
| Learning | Work out again what Whim believes about a person after each reply | The stored replies, outcomes and likes | The person vector, the usual reach and the usual spend | Partly built. The person vector is live since 12 December 2026. The usual spend is live, worked out at each pick. The usual reach, words and the parts across people are not built |
| Admin | Let the admins see what is stored and where it came from | Stored records | A private site | Live |

Rules:
- A section does one job and can be changed, tested or replaced without touching another.
- Sections share only what they hand over. The stored record is the hand-over from collecting. No section reaches into another's workings.
- In code, each section has its own folder and its own tests.

Steps that sit between sections, and who owns each (review, 9 December 2026). Why this list: a step with no owner is built by nobody.

| Step | Owner | Why there |
|---|---|---|
| Creating a person's row at the first tool call after sign-in | Delivery | The connector sees the first call. |
| Loading the 60 hand-made records into the database | Storage, as a one-off script | The collector did not exist when these records were loaded. |
| Re-checking the 60 records until the collector runs | An admin, by hand | Sessions pass their dates, and no run renews them. |
| Estimating the sentiment mark of the 60 hand-made records | A script, in one pass at build (`worker/scripts/set-handmade-marks.mjs`) | No collector step will reach records that were made by hand. |
| The two interview pictures and their eight activities each | Person data chooses them. Delivery hands the picture to Muse | The choice needs the catalogue and the person's home area. |
| Reading a profile the person names | Person data, with the fetch routine from Collecting | One routine holds the rules for every page Whim reads. |
| Mapping "never suggest" words to ids | Person data, when the statement arrives | The filter then compares ids with no model call. |
| Running the encoder | Embedding, for activity texts and for a like the person states | Two encoders, or one encoder with two settings, would give vectors that cannot be compared. |
| The weather lookup | Muse, before it calls | Muse has a forecast and knows where the person will be. Whim needs no weather service. |
| The 12-month deletion check and its warning | An admin, by hand | Whim sends no email to people, and no outside user is near the limit. |
| Setting the values of the score | An admin | Too few replies exist for a method (see "Learning from replies"). |

Open: whether filtering becomes a section of its own, apart from scoring.

## The activity record
The record is what collecting hands to every other section. It holds only what Whim needs to show an activity, to rule it out or to embed it. Vectors and scores live elsewhere. Every activity uses the same format.

Files: [data/sf-records.json](data/sf-records.json) and [data/watford-records.json](data/watford-records.json) hold the hand-made records. The collected files and their counts are listed in [data/README.md](data/README.md).

### Fields
Each field has a reader: the card, a filter or embedding. Why: a field that nothing reads has no place in the record.

| Field | Shown on the card | Filter that reads it | Embedding reads it |
|---|---|---|---|
| Id | | Recency | |
| Title | Yes | | |
| Description | Yes | | |
| Photo | Yes | | |
| Link | Yes | | |
| Place name | Yes | | |
| Start and end, or opening hours | Yes | Availability | |
| Price | Yes | Cost | |
| Kind | | Stated no | |
| Duration | | Fits the slot | |
| Map location | | Reach, fits the slot | |
| Indoors or outdoors | | Conditions | |
| After dark | | Conditions | |
| Status: live, sold out, cancelled, postponed or rescheduled | | Availability | |
| Book ahead by | | Lead time | |
| Company | | Company | |
| Restrictions: age, members only, women's night | | Eligibility | |
| Kit or skill needed | | Eligibility | |
| Alcohol centred | | Ability | |
| Access notes | | Ability | |
| Normal reach | | | |
| Normal price | | | |
| Last checked | | | |
| Sentiment mark | | | |
| Venue id | | | Yes |
| Organiser id | | | Yes |
| Act id | | | Yes |
| Genre | | | Yes |
| Source text | | | Yes |

The five fields that embedding reads:
- **Venue id.** A stable id for the place, the same across sources and runs. It comes from a places dataset (OpenStreetMap or Overture), matched by map location.
- **Organiser id.** A stable id for who runs the activity. Matched by name, with the decision model for unsure cases, as in the merge step of collecting.
- **Act id.** The performer, team or series, where there is one. Matched the same way as the organiser.
- **Genre.** The subtype within the kind, such as garage rock or ballet. It is a fact, so it needs a quote like any other fact.
- **Source text.** The part of the source page about this activity only. It leaves out the rest of the page and other events on it. It is stored as found and never rewritten. It lives in a file of its own beside the records, keyed by record id, so the admin site does not publish it.

Learning and effort scaling read normal price when a record has no price (see "Habits" under "Learning from replies"). Nothing reads normal reach. The score compares travel time and price with the person's usual values (see "Effort scaling and the draw"). Normal reach stays on the record until the log shows whether the card or learning needs it.

**Last checked** (review, 9 December 2026). Each record holds the date Whim last read its source and confirmed or updated the record's facts. No filter reads it. Collecting holds a record back when the date is too old (see "Keeping records fresh" under "Collecting"). Why: without the date, a record from a source that broke a month ago looks as current as one read this morning. A date on each record, beside the one on each source, because one source holds records read on different days: Whim reads the events of the next 14 days every morning and the rest at the source's own rate.

**Sentiment mark** (Finlay, 9 December 2026). A number from 1 to 5, with a one-sentence reason and the date of the estimate. Every activity has one (Finlay, 10 December 2026). It says how well people speak of the activity in public now. The card never shows it and no filter reads it. The score reads it as the starting appeal (see "Score: current"). An agent sets it in step 8 of collecting, by judgment, and its reason goes in the evidence log. Why on the record: appeal learned from replies is empty until five people have answered about an activity, so on the first day every activity would rank the same for a new person. Why no "unknown" value: every activity has to rank against the others, and an agent that is unsure gives 3, the neutral mark.

### Typed values
Each filter field holds a value a program can compare. A `text` part beside it keeps the wording for the card.

| Field | Typed value |
|---|---|
| Time | `fixed_start` (must the person be there at the start), a list of sessions, a list of weekly opening hours, a repeat rule, an end date, closed dates |
| Session | Start and end as a date and time, a status, and who it is for when the page restricts it |
| Opening hours | Days of the week, opening and closing time, and who it is for when the page restricts it |
| Duration | Shortest and longest, in minutes |
| Price | The standard adult price as an amount and a currency. The lowest when several standard options exist |
| Booking | Required (yes, no or unknown) and the lead time in hours |
| Restrictions | Minimum age (0 when the page says all ages) and whether ID is required |
| Access | Step-free (yes, no or unknown) |
| Company | One of three values: fine alone, better with company, needs company |
| After dark | One of three values: daylight only, any time, better after dark. Set when the activity is collected |
| Map location | Latitude and longitude |
| Normal reach, normal price | Minutes, and an amount in the place's currency |

Kit or skill stays as text. A filter cannot use it until Whim knows what kit and skills a person has.

Status values (review, 9 December 2026). "Postponed" means the date is withdrawn and no new one is set, so the availability filter removes the session. "Rescheduled" means the session holds its new start and keeps the old one, so a person who said yes to the old date can be told. Why: with only live, sold out and cancelled, a postponed concert stayed live. Google's event format carries both values.

### Sessions and opening hours
An activity is described once. Its dates live in the sessions under it. Why: a repeating activity keeps one description and one history, however many dates it has.
- A session is a dated occurrence: one gig, one race wave, one volunteer morning. Each session has its own status.
- Opening hours cover a place a person can visit at any time it is open: a museum, a trail, a market.
- For a repeating activity, the morning run writes out the next sessions from the dates the official page states.
- An activity with no session and no opening hours is held back.

### Two kinds of activity
Whim has no separate place level. Why: Whim recommends a thing to do, and a place alone is no recommendation.
- A standing activity has opening hours and no end date: a restaurant, a park, a museum, a climbing gym.
- An event has dates: sessions, or a run with an end date. A gig, a festival and a seasonal lights show are events.
- A film at a cinema is an event: "see this film at this cinema", with one session per screening. Whim does not store "go to the cinema" on its own.
- The kind is worked out from the time fields, so the record needs no extra label.
- Cost of this choice: two activities at one venue each repeat the venue's facts. Collecting must keep those copies the same. The venue id shows which records share a venue.

### Missing information
Whim never fills a field by guessing. A field with no source stays empty, and empty means "unknown". "Unknown" and "none" are different values: an activity with no age limit says "none". Why no guessing: a guessed fact sends a person to a closed door or a wrong price, and nobody can see the error.

| Field type | When it is empty |
|---|---|
| Needed to recommend at all: title, time, place name, map location, link | Whim stores the record and holds it back. The morning run tries again. |
| Shown on the card: price, description | The card leaves the fact out, with no placeholder, and the other facts close up (review, 13 December 2026). The detail line still says "Price not listed", so the agent can answer a question about it. Whim never shows "Free" for an unknown price. |
| Protects a person: restrictions, access notes, alcohol centred | The activity passes for most people. It fails for a person with a matching need, such as a venue marked not step-free for a person with access needs, or a stated wish to avoid alcohol. An unknown step-free mark passes with the note "step-free access not confirmed". |
| After dark | The activity passes (review, 9 December 2026). Collecting must set the mark for every outdoor record. Why: the rule "a missing fact passes" applies, and counting every unmarked outdoor record as daylight only removed lit streets, markets and viewpoints from every winter evening. Cost: until a record has its mark, a dark trail can pass. |
| Other filter facts: duration, indoors or outdoors, company, kit, book ahead by | The activity passes. For duration, the filter uses the normal length for that kind of activity, and the card does not show it. |
| Whim's own estimates: normal reach, normal price | Never empty. Whim researches them per kind of activity. They are estimates and are not shown as facts. |
| Photo | An event shows its own photo, taken from its own public page, and a previous year's photo of the same event is fine (Finlay, 12 December 2026). Only a record with no usable photo shows a scene: a flat drawing in the island style from a fixed collection, chosen by the activity or by the kind of event. Scenes are drawn once and kept in the repository, never generated per card, and none looks like a photograph of the real place. |

Each fact has a page and a quote, kept in an evidence log beside the records (`*-evidence.json`, not in the public repository). The quote is stored word for word. A paraphrase is not evidence.

An empty fact says why it is empty (review, 9 December 2026). It holds one of three codes and the date of the last try, in the evidence log under `empty`:
- **Read failed.** The page did not load, or the model call failed. The next run tries again.
- **Not published.** Whim read the source, and the source does not state the fact. A run tries again only when the fingerprint of the page changes.
- **Blocked.** The page that holds the fact refuses automated readers, or its robots.txt forbids the path (second run, 10 December 2026). Whim does not try again until an admin changes the source's status. Why a third code: most empty prices in the second San Francisco run sat on a ticket seller that refuses readers. "Not published" would be false for them, and "read failed" would spend a request on them every morning.

Why: all three cases leave the same empty field, and only the first is worth a new try tomorrow. A gap that a source always has goes in the register with its reason and its date. The register entry stops the collector from trying again for a fact that the source never states, and it tells an admin why the field is empty.

Muse shows the card as Whim gives it and adds no facts.

### Open points for the record
Time and place:
- "Always open" and "hours unknown" need different values. A park or a viewpoint has no opening hours.
- Natural windows: a sunset, a low tide, a wildflower season. Whim can work these out from free data.
- No single place: a meeting point that changes each time, a route with a different start and end, an event across many venues.
- No place at all: "a run" or "dinner with friends" has no venue and no date. The record has no home for them.
- Standing activities with slots: timed entry, restaurant bookings, a ferry. Availability changes by the hour, and the record holds one status.
- A short notice field for temporary changes, such as a venue shut for one day.

Sessions:
- A session needs an optional title and price. Price can differ per performance, and a museum can have a free day.
- Sessions that form a set: a six-week course, a festival pass. Sessions today mean "pick one".
- More statuses: not yet on sale, waiting list, approval needed, closed today, date to be announced.
- Archimedes Banya holds its women's and men's nights only as restriction text, so the eligibility filter cannot read them. Collecting must write them as opening hours with the group named.

Price:
- A restaurant has no ticket price. It needs a price band.
- Public places rarely state "free", so a public trail has an unknown price.
- Normal reach is an estimate that nothing reads now. Whim keeps it or drops it once the log shows whether the card or learning needs it.

People:
- Who it is for: a toddler story time admits adults and is not for them. Also: needs a child, needs a dog, a minimum group size, the language of the event.
- Whether an activity bears repeating. The recency rule needs it.

Identity and lifecycle:
- One thing in several records: a film at two cinemas, a touring show. A person who declined one should not get the other the next day.
- A yearly event should keep one record across years, so its history carries over.
- A standing activity can close without notice, for a season or for a day.
- An event can be cancelled or moved after a person said yes. Whim should tell them.

Other:
- Photos belong to the venue, and some links expire. Whim must decide whether it may use them.

Sample records out of step with this design (review, 6 December 2026):
- No record holds the after-dark field. Under the rule for an empty value all 22 outdoor records pass the daylight filter, so each needs its mark set by hand before matching runs.
- The 30 Watford records have no normal price, and the field is named in US dollars while Watford prices are in pounds.
- Three Watford records say "both" for indoors or outdoors. The design has no such value, and the conditions filter has no rule for it.
- Watford sessions and opening hours have no "who it is for" field. The San Francisco records have it.

## Collecting
Whim keeps a list of sources. Every morning it reads each source and gets that source's list of items. For each item it asks whether the item is new. A new item is fetched, turned into a record, merged with the same thing from other sources, checked for relevance, filled in, given a sentiment mark and stored.

| # | Step | How it works |
|---|---|---|
| 1 | Find sources | A register lists every source: how to read it, how often to read it, its status with a reason, and its last good read. It grows from venue websites in the places data, from links on listing sites and from a periodic web search. An agent visits each new site once, finds its calendar and records which reading method works. |
| 2 | Discover | Take every item on the source's list. A run never samples. Give each item an identity (the source's own id, or the page address) and look it up in a table of items seen before. Exact match, no model. Then assign its venue, organiser and act ids. For a known item, compare a fingerprint of its content with the stored one. Unchanged items stop here, except an event that starts in the next 14 days (see "Keeping records fresh"). Retire sessions whose date has passed, by a plain date comparison. |
| 3 | Fetch | Four methods, cheapest first: a data request, a plain page with markup read by a parser, a plain page read by an AI model, and a virtual browser for pages that load by script. The register says which one each source needs. An official data feed counts as a data request and comes first where the source offers one. A list page is an index: Whim reads each item's own page, and then its ticket page when a fact is still empty. A site that refuses or shows a bot challenge is marked blocked, and Whim does not route around it. Every read goes through one fetch routine (see "The fetch routine"). The raw reply goes in the evidence log. |
| 4 | Extract or generate | Where the source gives fields, copy them. Otherwise an AI model reads the page and must return a quote for each fact. A check confirms each quote is on the page and each value has the right type. On a page that lists many items, a second check confirms that the date written nearest the item's name is one of the item's dates. A fact with no quote is dropped. Genre is extracted the same way, with a quote. The step also cuts out this activity's own source text. The AI model writes the card description to a guide. For a place row, Whim generates the activity from its type. |
| 5 | Check and merge | Find candidates at the same place with the same start time. Ask the decision model "are these the same thing?". A confident yes merges, a confident no keeps them apart, and an unsure answer does not merge. Per field, the official page beats the ticket seller, which beats a listing site. A fact that the staying record lacks is taken from the losing record, with its page and quote. The losing record is kept, marked as merged, with a pointer to the record that stays. |
| 6 | Keep or skip | Left entirely to a decision model such as Jev. Whim asks it typed questions about the extracted record, and it answers each with a probability. A confident answer is final. An unsure one goes to an AI model that writes its reason, or to a person. Where a source has categories, each category is judged once and the ruling is stored. |
| 7 | Fill gaps | Inherit: a facility takes its park's hours, and an event takes its venue's standing facts (see "Closing gaps"). Then an agent looks up each empty fact on official pages and records the page and quote. For a photo, search open-licence libraries, then generate a graphic. A fact the agent cannot find stays empty and says why. The step repeats until every empty fact holds a cause. |
| 8 | Estimate sentiment | An agent reads what people say in public about the activity now and returns the sentiment mark, 1 to 5, with one sentence of reason. It judges as a person who knows the city would, and gives 3 when it is unsure. It reads ratings and review counts on public listing and review pages, recent posts and comments on social media, press and "best of" lists, and signs of demand such as sold out, a waiting list or an "interested" count. See "The sentiment mark". |
| 9 | Store | One row per activity, sessions in their own table, and an evidence log with the page, quote and date for each fact. A run that fails its check stores nothing (see "The run check"). |

After step 9, collecting writes each activity's rewrite and profile, the texts that embedding reads. It does this once the merged records are final (see the rules under "Embedding").

Why, for the steps that state no reason above:
- **Find sources.** A daily run reads only the sources it knows, so the register must grow by itself.
- **Discover.** Most items are the same as yesterday. An exact lookup and a fingerprint stop them before any step that costs money. A past date is a plain date comparison, so it needs no model.
- **Fetch.** The cheapest method that works keeps the daily cost low.
- **Check and merge.** The same activity appears on several sources, and Whim wants one record for it. A wrong merge removes a real activity. A missed merge leaves a duplicate, which costs less.
- **Store.** The admin site can then show the page behind each fact.

Rules:
- **AI models.** A model may read facts from a page and may write Whim's own content: descriptions, graphics, and estimates marked as estimates. It may not write facts. Genre is a fact, so a model may not infer it.
- **No guessing.** Agents fill gaps unless stopped. The hand runs returned "free" for volunteering, an estimated duration, a council's generic image as a photo, a price that held on one weekday only, and hours copied from another day. The quote check in step 4 exists to catch these.
- **Relevance runs once**, after the record is complete. Sources list things that are events and are not Whim activities: government meetings, support groups, religious services, conferences, children-only programmes and season-long league sign-ups. The keep-or-skip questions must name these.
- **Categories get rulings, not a hand-written list.** Category names vary and mislead. One city's park data has "Landscaped Area" to skip and "Croquet Lawn" to keep, and a rule on the word "lawn" would remove the croquet lawn. That data has 69 categories across 2,687 rows, so 69 rulings cover it.
- **Time zone.** A browser shows times in its own time zone. The collecting browser must be set to the place's time zone.
- **Stale pages look current.** A page with an old year in its address can list current events, and a current-looking listing can be two years old. Check that the weekday matches the date.
- **The browser step matters outside big cities.** A small town has far less open data and no feeds. Some venues refuse plain requests and open normally in a browser. Times that sit in a script-loaded booking calendar leave the record held back until the browser step reads them. Why: Watford showed this in the hand run. Without the browser step, many of its records stay held back.

The decision model in steps 5 and 6:
- Jev is a decision model from TypeSafe. It answers yes or no, multiple-choice and score questions with a probability, and writes no text. Published tests put it close to a large AI model where the answer can be read off the text, at a small fraction of the cost. It falls behind where the answer must be worked out, such as arithmetic.
- "Is this event already over?" is date arithmetic, so it does not go to the model.
- The model sees only the fields Whim extracted, never the raw page. Tests found that a note planted in the judged text reverses many verdicts on some decision models.
- The thresholds for "confident" come from a sample labelled by hand.

Where it runs: all on Cloudflare, with no virtual machines. Why: the connector and the admin site already run on Cloudflare, so collecting adds no second host. A timer starts the run each morning. A queue hands out one source or page per job. The managed browser handles script pages. The database holds the records and the register, and file storage holds the raw replies. Sites block requests from cloud servers more often than from a home connection.

### Keeping records fresh
The nine steps find new items. These rules keep the stored ones true (review, 9 December 2026). They settle the three open points of 6 December.

- **A refresh rate per source.** The register says how often each source is read: daily for a club's listings, yearly for a park's hours. Why: a run that reads every source every morning spends most of its time on pages that have not changed. A club's listings change daily and a park's hours change yearly, so one rate for every source would be wrong for most of them.
- **A last good read per source.** The register stores the time of the last run that passed its check. Why: it is the one value that shows a source has gone quiet.
- **A record is held back when its last check is too old.** The register sets the allowed age beside the refresh rate. First values: 7 days for a source read daily, and twice the interval for a slower one. A held record keeps its row and returns after the next good read. Why: a source that stops working would otherwise leave its records live, and a stale event sends a person to a closed door. Why hold the record back and not show it with its date: the person gets one card through Muse and acts on it the same day, so a date beside an old fact does not protect them.
- **Each morning Whim reads the detail page of every event that starts in the next 14 days**, whatever the source's list shows. It compares a fingerprint of the page's facts with the stored one, and updates the record when they differ. Why: a cancelled or sold-out notice often sits on the detail page or on the ticket seller's page, and the source's list does not change. The list fingerprint still stops unchanged items that are far off. The 14 days is a first value.
- **The losing record of a merge is kept**, with a pointer to the record that stays. Why: the next run would otherwise meet the loser's source id, find no match and create the duplicate again.

### The run check
Before Whim stores the results of a run, it compares them with the last good run of that source (review, 9 December 2026).
- A source that had items and now returns none fails.
- A source fails when its item count, or its share of filled required fields, falls far below the last good run. Each source has a list of the fields it must fill. The limits are set per source at build.
- A source fails when it has empty facts with no cause (see "Closing gaps").
- A failed run stores nothing, keeps the last good data and raises a flag for an admin.
- **One row per source per run** holds the start and the end, the result, the item count, the share of filled fields and the errors. Why: the run check compares against this row, and an admin reads it to tell a new fault from an old one. The admin page that shows the rows can wait.
- **Each source has a status with a reason**: found, collected, held or blocked. Why: "held since 2 December, the calendar moved behind a script" tells an admin what to do. Why four values: each one calls for a different action. A found source waits to be collected, a collected one needs nothing, a held one needs a fix and a blocked one is left alone.

Why a check before the load: a site redesign returns an empty or half-read list, and without the check that looks like a week with no events.

### Closing gaps
The first San Francisco run (10 December 2026) saw 4,348 items and kept 1,028, and half of its records had no price. A second run the same day found the causes. Each rule below removes one of them. With the rules in force the second run stored 3,259 records, 85% of them with a price, and every empty fact holds a cause. A later batch from a ticket marketplace added 195 shows at venues that refuse readers. A marketplace gives no box office price, so 80% of the 3,454 stored records now have a price. The counts are in `planning/data/README.md`.

- **A run takes every item.** No target, no cap per venue and no "pick a spread". Why: the first run's brief set a target per batch, and about 940 items were left out for that reason alone. Variety is the score's job at request time. Collecting only decides what is true.
- **The list page is an index.** Whim reads each item's own page, and then its ticket page when a fact is still empty. Why: a list page gives a title and a date. The price, the age rule, the end time and the address sit one or two pages further in. Cost: several requests per item in place of one per source, which the pause per site spreads out.
- **Embedded event data is read first.** Many event pages carry a structured block with the price, the start and end, the address and the map location. Why: it is the page's own statement in a fixed form, so no model reads it and the quote is exact.
- **A venue's standing facts are read once and inherited.** The venue register holds each venue's address, map location, step-free access, standing age rule and standing price, each with its page and quote. An event with an empty field takes the venue's value. An event's own page wins when it states the fact. Why: a cinema states its ticket price once, and a club states "21 and over" once. The first run looked for these on each event and found them on few.
- **Each source's notation is recorded once.** The register holds how a source writes times, prices and age rules, and the proof. Why: one listing writes "7pm/8pm" for doors and show. The first run dropped 385 shows as unclear. The reading was then checked against the venues' own pages on 42 shows, and the show time agreed on 41.
- **Every empty fact holds a cause, and the fill step repeats until it does.** After a run, a gap report lists, per source and per field, how many records are filled and how many are empty under each cause. A source with empty facts and no cause is not finished. Why: a count of empty fields alone cannot tell a fact nobody publishes from a page nobody opened.
- **A corrected record keeps its id.** Why: eight basketball games in the first run had the right opponent and a neighbour's date. The database never deletes an activity, so a correction under a new id would leave the wrong record live beside the right one. A record that turns out to be outside the scope keeps its row for the same reason and takes the status "ended".
- **Step-free access has a second source.** The venue's own statement comes first. When the venue states nothing, Whim reads the wheelchair tag of the matched place on OpenStreetMap, and the evidence says that map contributors reported it. A place is matched only when its name is close to the venue's name and it lies within 150 metres of the record's map location. Why: step-free access was the emptiest fact after the second run, and most venue sites state nothing on it. A wrong "yes" sends a wheelchair user to a door they cannot use, so "limited" stays empty with the note in the text.
- **A stored record stays the kept copy.** When a later run finds a second copy of a stored activity, the stored one keeps its title, kind, description and sentiment mark, and the new copy only fills its empty facts. Why: a load in the second run would have changed the title or the kind of 17 stored records, because a ticket seller's copy outranked the stored one. A person who was offered "Fringe" as a live show should not find it filed as a social night the next day.
- **A date leaves a record only on evidence.** A later run that does not list a date keeps it. The date goes only when its own page is read again and gives another date or states a cancellation. An event with one date then and one date now is that case, and the new date replaces the old. Why: the database marks a date the record no longer lists as cancelled. A listing shows a different slice of a long run on each visit, and the session limit cuts a list short. In the second run both would have cancelled real performances.
- **Records at one address share one map location.** After the lookups, a check clears a location that is a ticket seller's default point for the city, and it moves a record that sits more than 300 metres from the other records at its address. Why: one seller placed a bar at the centre point of San Francisco, and a name search placed a North Beach venue at its former Mission address.
- **The kind list is kept in one place.** The collecting brief and the checker read the list of kinds from the record definition. Why: the brief for both runs held its own copy with nine kinds and no Film, so 241 film screenings were filed under Arts and culture.
- **The checker and the database loader apply the same tests.** Why: the loader refused an end time at 02:00 on 14 March 2027, an hour the clock skips, and the checker had passed it. A record that passes the checker and fails the loader stops the whole load.
- **The block test is reviewed after each run.** An admin reads the list of sites the fetch routine marked blocked. Why: in the second run the routine marked two sites blocked because their "page not found" reply carried an ordinary CAPTCHA form. A false block costs a source as surely as a real one.
- **Collecting jobs cannot change the checker.** Why: in the second run an agent raised a limit in the checker to match its brief. That change was right, and the next one may not be. The checker is tested with records that are wrong on purpose before its results count.

What stays empty after these rules:
- A fact no page states. Most events publish no end time. The filter uses the normal length for that kind of activity (see "Missing information").
- A fact behind a refusal. Whim does not go around a bot check. An official data feed is the lawful route, and each one needs an account that an admin opens.

### Jobs that fail or run twice
- **Every write is keyed, so a job that runs twice changes nothing** (review, 9 December 2026). A record is written under its item identity, a session under its activity, start and group, and a run row under its source and start time. Why: Cloudflare's queue delivers each job at least once, so some jobs arrive twice.
- **A job confirms each message when it is done. A message that fails three times goes to a failed-jobs table**, with its source, its step and the error. Why: the queue drops a message after its retries, and a dropped job would otherwise leave no trace.
- A model call or a page read that fails leaves the record as it was. The empty fact gets the code "read failed" (see "Missing information").

### The fetch routine
Every read of an outside page goes through one routine (review, 9 December 2026). The collector's four methods use it, and so does the profile reader.
- It reads the site's robots.txt and obeys it.
- It names itself with a fixed user agent and a contact address.
- It keeps a pause per site, and every job shares it. The register holds the pause for a site that needs a longer one. Why shared: two jobs that each keep the pause still send twice the traffic to one site.
- It slows down when a site answers "too many requests" or a server error. It waits as long as the site asks, rests that site after three such answers, and returns to it later in the same run. Why: "too many requests" means slow down. It is not a refusal. The first San Francisco run left Eventbrite after one retry, and 108 of its 113 records had no price.
- It marks a site blocked when the site answers with a refusal or a bot check, for every job at once, and it never tries another way in.
- A public data service with a published usage policy is read under that policy: it is named, kept to the pace the policy states, and its replies are cached. Why: such a service forbids crawlers in robots.txt so that search engines do not index it, and it invites programs through its policy. Whim uses one today, OpenStreetMap's place search, for map locations and wheelchair tags.
- A collecting job has no other way to read a page. Why: the first San Francisco run gave each agent the rules as text, and nothing stopped two agents from reading one site at once.

Why one routine: a rule kept in four places gets broken in one of them. Why these rules: a collector that ignores them gets blocked, and the rule "blocked stays blocked" then costs Whim that source for good. The managed browser fetches whatever it is told to, so the routine sits in front of it too.

### The sentiment mark
An agent estimates how well people speak of each activity, and the score uses the estimate until Whim has replies of its own (Finlay, 9 December 2026). Finlay chose an estimate by an agent over a mark that an admin sets by hand. The mark is an estimate and is marked as one, which the rule on AI models above allows.

- **The mark is 1 to 5, and every activity gets one** (Finlay, 10 December 2026). 5 means people praise it widely and recently. 3 means mixed or ordinary. 1 means people warn others off. Why five levels: the evidence is rough, and a finer scale would claim a precision it lacks.
- **The agent judges as a person who knows the city would** (Finlay, 10 December 2026). It reads what it can find, follows the trends it sees and gives the mark by its own judgment. It needs no formula, no minimum number of sources and no quote. It writes one sentence of reason and lists the pages it read. Why judgment: Finlay wants each activity ranked the way a person would rank it, and strict rules of evidence would leave many small activities with no mark. Why the sentence of reason stays: an admin who doubts a mark can see where it came from. Cost: a mark can be wrong with nothing to check it against. The mark's small range in the score limits the harm, and replies take over from five people.
- **Few reviews pull the mark towards 3.** A 4.9 from 8 reviews counts for less than a 4.6 from 2,000. Why: a handful of reviews says more about those reviewers than about the activity.
- **An unsure agent gives 3.** There is no "unknown" value. Why: 3 is the neutral mark and adds nothing to the score, so an activity nobody has written about is not punished for that.
- **A one-off event is judged by its act, its organiser and its venue.** Why: the event has not happened, so nobody has reviewed it.
- **The fetch limits apply.** The agent reads public pages while logged out, a blocked source stays blocked, and it uses an official API where one exists. Why: one rule covers every page Whim reads. Cost: much of social media sits behind a login, so the mark rests on what is public.
- **Refresh.** A place gets a new estimate every 30 days. An event gets one at collection and one more in its last 14 days, when Whim reads its detail page again. Both are first values. Why: the mark means "now", and talk about an event grows as its date nears.
- **The mark and trend scaling are two values.** The mark says how well people speak of the activity. Trend scaling says whether interest is rising this week, and it stays at 1 (see "Score: current").

Costs: one more agent pass per record. The mark also pulls picks towards what is already popular. The taste match offsets that once Whim knows the person, and the mark's range in the score is kept small for that reason.

State: live since 12 December 2026 for the 3,454 collected records. Their marks are a judgment from general knowledge of the act, the organiser and the venue, not from pages read by an agent. The 44 hand-made records that are not in the collected files hold a mark in their files since 18 December 2026 (the other 16 of the 60 were collected and already had one). The marks are set by a small rule, not by an agent: the record's own sell-out line first, else the collector's lookup in the stored collected records, else 3. The agent step is not built. See "Build notes for collecting".

Open:
- How many of the 60 records get a 3 because the agent was unsure. The first pass will show it.
- The 30 days and the 14 days.

### Build notes for collecting
- The collector runs since 14 December 2026 and renews the records it collected. Nothing renews the 44 hand-made records. An admin re-checks them by hand, and each request logs how many records were eligible. Why: sessions pass their dates, and a shrinking catalogue would otherwise show only as worse picks.
- Raw pages are stored compressed, under a key made from their content. Why: the same page fetched twice is stored once.
- The collector's reads and writes count against the same daily database allowances as the connector (see "Limits of the free plan").
- The hand-made records get their sentiment mark in one pass at build, with the reason stored beside each mark (Finlay, 9 December 2026). Why one pass: the records were made by hand, so no collector step will reach them. The pass is `worker/scripts/set-handmade-marks.mjs`, run on 18 December 2026 for the 44 hand-made records that are still stored by hand. It reads only the files in `planning/data`, invents no rating and fetches no page. The first step that applies gives the mark: (1) the record's own evidence in `planning/data/handmade-sentiment-signals.json`, which is a line on the record's own page that it sells out (mark 4); (2) the median of the stored collected marks of its act, else its organiser, else its venue, as the collector looks them up; (3) 3. Each mark is dated the day the record's pages were read (2026-11-29 or 2026-12-01), so the collector's "latest mark" lookups still read the later collected marks. Result: 3 marks of 4 from the records' own sell-out lines, 22 from the collected lookup (13 at 4 and 9 at 3) and 19 neutral 3s. An agent that reads reviews can replace these marks later. `planning/data/handmade-sentiment-marks.sql` sets the same marks in the live database, only where the mark is empty. It was applied on 18 December 2026.

### Later, and not adding

| Element | Verdict | Why |
|---|---|---|
| Temporary closures and special hours | Later | The status field covers the worst case, a cancelled event. |
| A price band for places with no ticket | Later | The card leaves the price off until then. |
| A "date to be announced" status | Later | Such an event has no session, so Whim holds it back already. |
| A daily budget for browser minutes | Later | The browser step reads few pages while the catalogue is small. |
| A request that asks a site only for what changed | Later | It saves traffic and changes no result. |
| Versioned release files of the catalogue | Not adding | They serve a company that sells its data. |
| Live calls to a source at request time | Not adding | A pick must not wait on another site. |
| A public list of sources, and licence tracking per source | Not adding | Whim publishes no data. |
| An importance rank per event | Not adding | Appeal and the taste match already rank. |
| Scrapers that repair themselves | Not adding | With a few dozen sources, an admin fixes a broken one faster than a repair agent earns trust. |

Source registers: [data/sf-sources.md](data/sf-sources.md) and [data/watford-sources.json](data/watford-sources.json). Reach and price baselines: [data/sf-baselines.json](data/sf-baselines.json).

Open:
- The limits of the run check for each source, and the allowed age of a record. The first values are above.
- The design of each job, step by step. The rules above say what every job must hold to.

## Embedding
A separate section. It reads each stored record and writes a vector and the activity text, with the name of the model that made them, into a table of its own. Collecting writes the texts that the encoder reads (see the rules below), and the record holds no embedding field.

A vector captures what the activity is like. Facts such as time and price belong to the filters and stay out. Popularity, trend and recency stay in matching as separate numbers.

State: steps 5 to 8 are built as a script an admin runs by hand (12 December 2026). `worker/scripts/embed-activities.mjs` embeds the checked texts with Qwen3-Embedding 0.6B on Workers AI, scales each vector to length 1 and writes a load file for `activity_vectors`. The activity text is the one the blind test used: the title, the rewrite, the profile and the genre. Each run checks that Workers AI applies no instruction to activity text. Whim keeps the first 512 of the encoder's 1,024 numbers and scales them to length 1 (see "Later: shorter vectors"). The version is `qwen3-embedding-0.6b-d512/texts-v1`. 3,512 records have a vector in the local database. Two records have no text and are held back. The 3,512 vectors are in the live database, and the version is active (12 December 2026). The collector embeds the records it adds in its model job, with the active version, so a new record needs no admin run (live since 14 December 2026; `collector/src/golive.js`). The admin script stays for a full re-embed.

How a vector is made. Each step states why it exists.

1. **Input: the source text.** The record's source text for this one activity. The card description is for people only and keeps its own guide. The encoder never reads it.
   - Why the source text: it is the fullest description Whim holds.
   - Why the card stays out: the card is written to persuade, and its tone would pull every vector toward the same marketing voice.
2. **Rewrite.** An AI model rewrites the source text to a fixed structure, in this order: what you do, effort, social feel, setting, mood. It uses plain words. It states what is there and never what is absent: "quiet", never "no loud music". It leaves out dates, prices and addresses.
   - Why a rewrite: sources write in different styles, and an encoder groups text by style as well as by meaning. One structure removes the style. DoorDash measured this on its own items: text written by an AI model raised its item-likeness score by 31%, and a better encoder on the raw text raised it by 6%.
   - Why positive wording: a text encoder places "no loud music" close to "loud music". On the standard negation test (NevIR), most encoders of this kind do the same as or worse than a random ranking.
   - Why no dates, prices or addresses: they are facts for the filters. In the vector they would group activities by city or by price.
   - **Tested on Whim's own records (12 December 2026).** 400 records (the 16 interview tiles and 384 at random) were embedded three ways: the record's description, the raw source text, and the rewrite with its profile. For 40 seeds (the 16 tiles and 24 at random), the 5 nearest records under each way went to four judges (Claude Opus) in one shuffled list per seed, with no sign of which way found which record. Each judge read only the source texts and scored each record 0 to 3 for how likely a person who picked the seed would enjoy it. Results, as the mean score of the 5 nearest: description 1.36, source text 1.32, rewrite 1.76. The rewrite was better for 28 seeds, worse for 6 and tied for 6 (95% interval of the gain over the description: +0.26 to +0.54). On the 16 tiles it rose from 1.06 to 1.41. Nearest records from the same website fell from 32% to 21%. The rewrite found more records of the same kind (57% to 73%) and its records of another kind scored twice as high (1.02 against 0.51), so the gain is more than grouping by kind. Records with a short source gained the most.
   - The judging rules and scripts are in `planning/evaluations/rewrite-2026-12-12/`. The ids, nearest records and scores (`results.json`) are not in the public repository.
   - Limits of the test: one encoder, 40 seeds, and the rewriters (Claude Sonnet) and the judges are one model family. The judges scored on the same five parts the rewrite writes down, because those parts are what taste means here.
3. **Added context.** An experience profile (what it feels like, who tends to go, pace, noise, mood), written by an AI model as Whim's own content, plus the genre from the record.
   - Why: a source page states what happens and rarely states how it feels. Taste depends mostly on how it feels.
4. **Truth check.** Each rewrite and profile is read once against its source text (Finlay, 10 December 2026). The read removes any statement in the rewrite that the source does not support, and any statement in the profile that the source contradicts. The checked rewrite and profile together are the activity text.
   - Who reads (12 December 2026): a second agent, separate from the writer, reads each batch beside its sources and corrects it, by `collecting/briefs/REWRITE-CHECK.md`. Only the checked batches are merged. The plan was a person's read of 60 texts. The catalogue now holds 3,514, too many for a person.
   - Why a second agent: the writers were told to read their own texts again, and several reported that they skipped or skimmed that read. The second agents then changed 1,919 of the 3,512 texts. They removed genres, venue types, group sizes and claims about who goes that the source does not state. A script check added afterwards found 230 more texts with age rules, booking words or "free" as a price, and these were fixed before the merge.
   - Why: an AI model adds details that the source does not state. One false detail moves the vector toward the wrong people, and no later step can see the error.
   - Cost: 113 of 400 test records had under 250 characters of source text, and their profiles held plausible guesses ("many return each year"). Both briefs keep such profiles general.
5. **Text encoder.** Qwen3-Embedding as published, with no fine-tuning. Start with the 0.6B size, which runs on Cloudflare Workers AI. Activities are embedded with no instruction, as the model card sets out.
   - Why this model: in the one published test with no usage data (Kusano et al., 2025), it gave the best ranking of the open models tested. Its licence allows commercial use.
   - Why no fine-tuning: fine-tuning needs replies, and Whim has none yet.
   - Why the small size: the larger sizes score about 2 points higher on the model's own likeness tests, and no size closes the gap on negation. Whim can change size later, because every vector stores its model.
   - Why no instruction: the model card applies instructions to the query side only. One fixed rule for every activity keeps the vectors comparable.
6. **Text vector.** The encoder's output for the activity text, scaled to length 1. Whim does not subtract the catalogue mean and does not whiten.
   - Why length 1: the taste match is a dot product. Without this step a longer vector would score higher for every person.
   - Why no mean subtraction: no published test supports it for this encoder or for a catalogue this small, and the mean would move with every added record.
7. **ID vectors: later** (Finlay, 10 December 2026). One per venue, organiser and act, learned from replies. The first build does not hold them. Each record keeps its venue, organiser and act id, so the replies can be grouped by them when the vectors are built.
   - Why later: they need thousands of replies. Until then they would be blank rows and code to test, and the picks would be the same.
   - Why they are planned: an event happens once, so it never collects enough replies of its own. Its venue, organiser and act recur, so replies can build up there and carry to the next event.
8. **Activity vector.** In the first build it is the text vector. The table stores, per vector: the model name and revision, the vector size, the versions of the rewrite and profile prompts, and a fingerprint of the source text.
   - Why the labels: vectors from two models or two prompt versions cannot be compared. The fingerprint shows when a source changed.

Rules:
- **Collecting writes the rewrite and the profile** (Finlay, 12 December 2026). It is a step of the collecting process (`collecting/scripts/rewrite.py` and `collecting/briefs/REWRITE.md`), and the texts are stored in `planning/data/activity-texts.json` (not in the public repository) with the prompt version, a fingerprint of the source text and the model that wrote them. Embedding reads them and makes only the vector. Why: no collector and no embedding job runs yet, and the agents that collect can write the texts at no cost. The earlier rule kept prompts out of collecting so that a prompt change would not touch it. The stored prompt version keeps that safe: a new version selects every record again, and no other collecting step changes.
- A vector is made again when the source text, a prompt version or the model changes. When the model or a prompt changes, every vector is made again, so that no two versions mix.
- Embedding hands the activity text to matching beside the vector. The check step reads it.
- A record with no vector is held back from matching until it has one (review, 6 December 2026). Why: without a vector the taste match has no value, and a guess would rank the record by its other parts alone.
- **Where it runs** (review, 9 December 2026). When a record is stored or its source text changes, the record's id goes on a queue. An embedding job makes the vector from the stored activity text, and Cloudflare Workers AI runs the encoder. Until the collector exists, an admin starts the job by hand. Why a queue: a record that fails is tried again alone, and collecting never waits for a model.
- **The read is a stored mark** (review, 9 December 2026). Each activity text holds who wrote and checked it and when. A record whose text has no mark is held back from matching, like a record with no vector. Why: step 4 says every rewrite is read, and without a stored mark nothing can check that.
- **One embedding version is active, and one settings row names it** (review, 9 December 2026). Matching reads only vectors of that version. A new version is made in full beside the old one, and the row changes once every record has its new vector. Why: a change that is half done would mix vectors that cannot be compared.

Later: adapt the encoder on synthetic requests. An AI model writes requests that each activity answers, such as "somewhere warm and quiet after a long week", and the encoder is tuned so each request lands near its activity. Check the result against human judgments, never against the synthetic pairs. Why: it improves the encoder before replies exist, and the model would pass a test it wrote.

Later: shorter vectors. The encoder can return a shorter vector. Whim uses one if the 10 ms limit forces it (see "To measure at build" under "Storage"). A shorter vector loses some quality, so Whim uses one only for that reason.
State: done (12 December 2026), because the limit binds. With 1,024 numbers a fresh pick over about 900 candidates came to about 11 ms. Whim stores the first 512 numbers. They keep the nearest activities of the interview tiles (4.25 of 5 the same on average) and halve the time to read the vectors, so the same pick comes to about 9.5 ms. 256 numbers lost right neighbours for two tiles and saved about 0.4 ms more. The test is in `planning/evaluations/taste-2026-12-12/dimensions.md`.

Later: ID vectors (Finlay, 10 December 2026). One learned vector per venue, organiser and act, joined to the text vector, with a table for each of the three. Why later: they need thousands of replies. The three ids are on every record from the first build, so no reply is lost by waiting. To decide then: how they join the text vector, so that a blank one leaves the score unchanged.

Build note (review, 9 December 2026): pass the encoder's instruction setting explicitly on every call, and confirm that Workers AI applies no default instruction to activity text. Why: a default applied silently would break the rule "no instruction", and nobody would see it.

Open:
- Whether the rewrite still helps once replies exist. The test on 12 December judged likeness, and real replies may weigh the parts differently. The published evidence is mixed: DoorDash found a large gain, and one 2026 study found none with this encoder on long documents.
- What embedding does for a record with no source text.

## Storage
Where Whim keeps the records, the vectors, the person data and what happened.

State: designed on Cloudflare's own database (Finlay, 7 December 2026), and approved as a whole (Finlay, 10 December 2026). The database exists with its tables and holds the activity records (10 December 2026). The connector records requests, picks, replies, outcomes and requests for details in it (built on 10 December 2026, live since 12 December 2026). See "What the connector records" in `worker/README.md`. The activity vectors and the taste numbers are live since 12 December 2026. Migration 0003 adds the embedding version each taste build ran under, and it is applied to the live database. Migration 0008 adds two indexes so a pick reads fewer rows. It was applied on 14 December 2026. Migration 0006 (applied on 14 December 2026) adds the collector's tables (sources, sites, jobs, runs, items, staging, usage, cards, places) and `activities.held_on`, which matching reads as not available.

Every element was put to one question: does a part of Whim read it or depend on it today?

Principles used. Each reason below names the one that decides it.
- **Economy of mechanism** and **least privilege** (Saltzer and Schroeder, 1975). Keep the design small. Give each part only the access it needs.
- **System of record and derived data** (Kleppmann, 2017). Write down what happened once. Rebuild everything worked out from it.
- **One fact, one place** (Codd, 1970).
- **Rules in the database.** The database refuses bad data, so no code path can skip a rule.
- **Idempotence** (Helland, 2012). A repeated message changes nothing.
- **Build it when something uses it** (Fowler, "Yagni", 2015). The test: can Whim add it later at the same price, and lose nothing by waiting? Data that exists only once fails this test, so Whim captures it from the first day.
- **Changes as files** (Fowler and Sadalage, evolutionary database design).

### Where the data lives
- **One database: Cloudflare D1, on the free plan.** D1 is SQLite run by Cloudflare. Why: Whim already runs on Cloudflare, so the database adds no second company, no password and no service between the Worker and its data (economy of mechanism). Thirteen elements of the Supabase design existed only because that database sat outside Cloudflare.
- **What this choice costs.** D1 cannot compare vectors, so Whim's code compares them after the filters run. D1's types are looser than Postgres's, so each table states its rules in writing (see "How values are stored"). D1 has no separate logins.
- **One database, and not one for the catalogue and one for people.** Why: a recommendation points at an activity, and the database can keep that link only inside one database. Two databases would isolate the collector better, and the collector is not built. Splitting later is a copy of the catalogue tables.
- **A Worker reaches the database only when its settings name it.** The connector reads and writes. The admin site reads, and its code holds that rule, because D1 has no read-only access. The collector gets access when it is built. Why: no password exists to leak, and a Worker that does not name the database cannot reach it (least privilege, as far as D1 allows).
- **A read always sees the latest write.** Whim uses one copy of the database and no read replicas. Why: a stale read could say that today has no recommendation when it has one.
- **Every rule is kept by a write, never by a read followed by a write.** The database refuses the second of two writes that break a rule. Why: two requests can arrive at once, and a check made before a write can be out of date (rules in the database).
- **Writes that belong together go in one batch.** A batch succeeds as a whole or fails as a whole. Why: D1 has no open transaction that spans several calls, and a request with no recommendation row would be a broken record.
- **Restore is built in.** D1 can return the database to any minute of the last 7 days. Whim builds no copy job. A restore rewinds the whole database, so everything written after that minute is lost. Why this matters: the likeliest loss is Whim's own wrong change to the tables, and a restore undoes it. After a restore Whim sends no unasked pick until each person's next local day (see "When something fails" under "Delivery").
- **An export before every change to the tables** (review, 9 December 2026). Before a migration runs, the deploy routine exports the database to a file. Why: a restore overwrites the live database in place, so nobody can compare the two. A file can be read beside the live database.
- **Outside the database.** Sign-in data (name, email, tokens) stays in Cloudflare's key-value store. Why: it is live and works, and the database then holds ids and no names.

### How values are stored
SQLite has few types, so each table declares its rules.
- **A fixed list of values** is a written check on the column. Any other value is refused.
- **An exact moment** is text in one format, in UTC. Why: text in this format sorts in time order, and SQLite's date functions read it.
- **Opening hours** are clock times with the venue's time zone name.
- **Money** is a whole number of the smallest unit (pence, cents) with a currency code. Why: SQLite's decimal numbers are inexact.
- **A vector** is one binary field of 32-bit numbers.
- **A structured value** (the facts as shown, the parts of a score, the free times) is JSON text, with a check that it is valid JSON. Why: these are read whole and never searched.
- **Yes or no** is 0 or 1, with a check.

### Tables
Three groups now. A fourth waits for the collector (see "Not included, and why").

| Group | Table | What it holds | Why it exists | Rules |
|---|---|---|---|---|
| What Whim can recommend | Activities | One row per activity. One typed column per fact, and an empty column means unknown. The card wording sits beside each value. A status: live, sold out, cancelled, postponed, rescheduled or ended. The date of the last check. The sentiment mark, with its reason and its date. The kind of hours: listed, always open or unknown. One field holds the evidence: the page, quote and date behind each fact. | It is the thing Whim recommends. | A column with a fixed list refuses any other value. An activity is never deleted. A late merge points the retired record at the one that stays. |
| | Sessions | One row per dated occurrence: start and end as exact moments, a status, and who it is for. | Events happen on dates, and a recommendation points at one exact session. | The end is not before the start. One row per activity, start and group. A session is never deleted. A passed session is marked past. |
| | Opening hours | One row per weekday span: clock times, the venue's time zone name, and who it is for. A sibling table holds closed dates. | The filter "can the person go in this slot" reads it. | A closing time earlier than the opening time means the next day. |
| | Activity vectors | One row per activity per embedding version: the activity text, the vector, a fingerprint of the source text, and the mark of who wrote and checked the text. | Apart from the record, so a new model never touches a record (derived data). | One version is active, a settings row names it, and matching reads only that one. No search index: Whim's code compares against the activities that passed the filters. |
| | Cards | One row per drawn card: the activity, the session key (a session's start, a day, a weekday of opening hours, or any), the card file's path, hash and size, and the words the card shows. | After a pick the Worker finds the picked session's card in one read. The image files are the Worker's static assets, because the cards are about 640 MB, over D1's 500 MB cap, and R2 needs a payment card. | The build writes every row again and deletes the rows of cards it no longer draws (derived data). A deploy checks the files against the rows first. |
| Each person | People | The live Whim id, the join date, the city whose catalogue the person reads, a counter of the inputs that learning reads, whether unasked recommendations are on or paused, the date a pause ends, the time of the last daily check, how many times the interview picture went out, and whether the person answered it. A column for done optional rounds has had no use since 11 December. No name and no email. | Every other person table hangs from it. | The connector creates the row at the person's first tool call. Deleting this row deletes every row that points at it. |
| | Person facts | One row per fact: a name from a fixed list, a typed value, its source, its date and its quote. The list holds the six onboarding facts and drinks. The schema also allows the three rhythm answers and the usual company, but nothing asks for them or writes them. The home area gives the person's time zone. | The filters read the six onboarding facts on every request. | The person's own words win over what Muse sent. |
| | Stated no | One row per thing the person said never to send: its kind, its id and the quote. | The filter compares ids, which is exact. | Only the person's own words create a row. |
| | Interview choices | The eight activities shown in each picture and the ones the person named: a like in picture 1, a dislike in picture 2. | Raw input. Whim can rebuild the taste numbers from it (system of record). | |
| | Questions asked | One row per question that went out with a pick: the fact it asks for, the recommendation, what the pick relied on, the time, and the outcome of the answer (ruled out, stands or skipped). | Whim asks each lasting fact once, and tests the answer against the pick. | A pick carries at most one question. |
| | Profile sentences | One sentence per row, with its source. | The check step reads them. | |
| | Taste numbers | The person vector with its embedding version, the usual reach (not built), the value of the input counter they were built at, and the version of the score values they were built with. | Stored to save the work on each request (derived data). | Whim can build them again from the rows above. |
| What happened | Requests | One row per call for a recommendation: asked or unasked, the words and context as they arrived, the free times Muse sent, the local day and its time zone, how many activities each filter removed, the draw, the version of the score's values, and the outcome. | The inputs to each pick. A pick cannot be explained without them, and they exist only once. | A call that ends with nothing still gets a row. |
| | Recommendations | One row per pick: its own random id, the request, the person, the activity and session, the slot Whim placed it in, when booking closes, the score and the bar, the price and the travel minutes Whim used, whether the activity counted as big, the send-by time, the local day, a state (waiting, served, dropped, expired, withdrawn) with the time of each change, the facts as shown, how the score was built, the next 10 activities with their scores, the reason line Whim returned, and the message Muse wrote. | The pick itself, and the home of the one-a-day rule. | One unasked recommendation per person per local day in the states waiting, served or expired. A state changes by one write that names the state it expects. "States of a recommendation" under "Delivery" lists the allowed changes. A repeat of the same report succeeds and changes nothing (idempotence). |
| | Replies and outcome | Each reply: the answer, the person's words, any sign of interest that Muse reports with its kind, and the time. Each outcome: went, did not go or unknown, where that came from (the person said so, or Muse saw it), whether they would go again, the reason, the rating, what they liked and disliked, and their comment. | The only evidence of whether a pick was good. | A repeat of the same reply is stored once: the key is the recommendation and the answer. A new outcome is a new row, and the newest one counts. No row is changed. |
| | History | A log of the events with no other home: a connection, a request for details, a check-in with no answer, an interview picture handed out, a pause or a resume. Fixed columns for the person, the time and the kind, and one details field. | The admin log view reads at most 20,000 entries from the key-value store, and a table has no such limit. | Rows are added and never changed. |
| | Check answers | One row per person and activity text: a fingerprint of what the check read, the answer and its reason. | Stored to save a model call (derived data). | A changed fingerprint makes the row stale. |
| | Settings | Single values: the active embedding version, the current version of the score values, and the time of the last restore. | Each has one reader and no other home. | |

Keys:
- Rows that never leave Whim use plain counting numbers. Why: they are small and fast.
- The person id keeps the live format (`u_` plus 32 hex characters). Why: the sign-in grants already use it.
- The recommendation id is random and new for each pick. Why: two picks of one activity are two events, and Muse's report must name one of them.

Rules for every table that holds a person's rows:
- It points at People, and its rows go when the person goes. Why: one declared rule, so no table is forgotten.
- The pointing column has an index. Why: every request reads one person's rows.

### What Whim keeps
Rule: Whim writes down what happened, because it cannot be created again (system of record). Numbers worked out from other rows can be thrown away and built again (derived data).

Decided (Finlay, 5 December 2026):
- **The free times of each check.** Times only, with no event titles. Why: they are an input to the pick.
- **The words and the context of each request.** Why: they show why a pick fitted or missed.
- **A full record for looking back.** The inputs to each pick, the parts of its score, the facts as shown and the next 10 activities. Why: tuning the picks is the product, and this is the evidence for it.

The record explains a pick. It cannot run the same pick again, because Whim does not keep the person vector and the activity vectors of that day. The request keeps the bad weather Muse sent.

Decided (Finlay, 7 December 2026):
- **A time limit of 12 months.** Whim deletes a person's data 12 months after their last request or reply, with one warning by email first. Why: taste data older than a year describes a person who may have changed, and a year covers habits that follow the seasons. An admin does the check and sends the warning by hand (see the build notes under "Admin"). The limit runs from a person's last request or reply, so nobody can reach it before late 2027.
- **Admins read people's words.** The admin site shows requests, replies and comments. Why: the words explain why a pick went wrong.
- **The free plan until a limit forces a move.** Whim moves to Cloudflare's paid plan when the database nears 500 MB or a request needs more than the free computing time. Why: the free plan costs nothing until then.
- **No copy job.** Why: D1's built-in restore covers the last 7 days at no cost.

### Deleting a person
An admin does it by hand, in this order:
1. Revoke the person's sign-in grant and remove their entries from the key-value store. Why first: otherwise Muse's next call arrives under the same id and Whim creates the person again.
2. Delete the person's row. Every table that points at it loses that person's rows.

A restore to a minute before a deletion brings the person back, and the admin deletes them again.

### Not included, and why
Each item passed the test "add it later at the same price, and lose nothing by waiting".

| Element | Verdict | Why |
|---|---|---|
| Sources, items seen, category rulings | Later, with the collector | Only the collector reads them. Collecting still has open questions that will change their columns. |
| File storage for raw pages | Later, with the collector | Only the collector writes there. |
| Run rows, failed jobs and the source status | Later, with the collector | Only the collector writes them. Their design is under "Collecting". |
| Tables for venues, organisers and acts | Later, with the ID vectors | Each activity row holds the three ids (Finlay, 10 December 2026). The tables exist to hold the learned vectors, and those wait for thousands of replies. |
| Evidence as its own table | Simplified to one field on the activity | Nothing searches by fact. People read the evidence whole when they check a record (economy of mechanism). |
| A list of deleted ids | Cut | It re-applied deletions after a restore. With two founders, nobody is being deleted. |
| An automatic check for person columns with no link | Cut | It guards a mistake across six tables that a normal review catches. |
| Moving the old history into the database | Cut | Those picks came from placeholder logic over 60 hand-made records, and nothing learns from them. The old log stays readable where it is. |
| An alarm for the database size | Cut | Two users never reach the limit. The Cloudflare dashboard shows the size. |
| A rule that deletes numbers learned from fewer than five people | Moved to "Learning from replies" | It is now the rule for appeal: no appeal until five different people have replied to an activity. |
| That day's vectors, to run a pick again | Not kept | Explaining a pick is enough. |
| A second copy of the database for faster reads | Not used | It would allow stale reads. |
| Everything that served Supabase | Gone | The connection service, its address and settings, the public door, the private area, the three logins, the row rules, the passwords, the security check, the test project and the copy job. |

### Limits of the free plan
Read from Cloudflare's documentation on 7 December 2026.

| Limit | Allowance | Whim's use |
|---|---|---|
| Size of the database | 500 MB | A catalogue of 10,000 activities is about 190 MB by estimate, not measured. The live database was 31.4 MB on 12 December 2026, with 3,514 activities and their vectors. |
| Rows read | 5 million a day | D1 counts every row a query visits, also in an index. A pick on the full catalogue read up to 165,000 rows. With migration 0008 it reads about 23,000 to 36,000 (measured on a local copy, 13 December 2026), so the allowance holds about 140 picks a day. |
| Rows written | 100,000 a day | A pick writes a few rows. A first load of 10,000 activities must be spread over several days. A load changes a row only when a value differs, so a reload of the same data writes none; before 15 December 2026 a full reload wrote about 65,000. `worker/scripts/estimate-writes.mjs` prints what a load file will write. |
| Queries in one request | 50 | A pick needs fewer. |
| Computing time in one request | 10 milliseconds | The tight one. See "To measure at build". |
| Restore | Any minute of the last 7 days | |
| Key-value writes | 1,000 a day | Each tool call writes one log entry. Sign-in and token refresh write too. |

When a daily limit is reached, queries fail until midnight UTC. Cloudflare sends no bill. "When something fails" under "Delivery" says what Whim answers then. The collector's morning run will share the daily row allowances, and its reads and writes are counted when it is designed.

### To measure at build
- **The time to compare vectors inside one request.** Whim's code reads the vectors of the activities that passed the filters and compares each with the person vector. D1 hands a vector to the code as a list of bytes, and turning that into numbers costs computing time. With 60 activities this is small. With thousands it may pass 10 milliseconds. Two free ways to cut it: shorter vectors from the same encoder, and stricter filters before the comparison. The paid plan lifts the limit. Measure it on a run of 3,000 vectors, with the vectors kept in memory between requests (review, 9 December 2026). Reading 60 vectors from the database may already use much of the limit.
- **Three behaviours, proved in the first migration** (review, 9 December 2026). Deleting a person removes their rows in every table. A batch succeeds as a whole or fails as a whole. A strict table refuses a value of the wrong type. Cloudflare's pages state the first two. No page states the third directly. Why a test: the design leans on all three, and a test costs a few lines.
- **The load of the 60 records** (review, 9 December 2026). A one-off script loads the hand-made records, their sessions and their evidence into the database. The admin site then reads the database. Until then it reads the files. Why: matching cannot read files, and two copies of the catalogue would drift apart. State (12 December 2026): the load is done. The live database holds 3,514 activities: the 3,454 collected records and the 60 hand-made ones. The admin site still reads the files.

### Open
Nothing is open.

## Person data
What Whim holds about a person. Delivery receives it, and matching reads it.

### Three sources

| Source | How it arrives | What it may change |
|---|---|---|
| The person says it | The interview in the chat (see "Onboarding"). The person can also say more to Muse at any time, and Muse sends their exact words to Whim. | Everything: likes, dislikes, limits and "never suggest" |
| Muse knows it | Muse sends what it already holds, such as the home area, habits and tastes, marked as from Muse. Muse asks the person before it shares. | Likes and context |
| Their online presence | The person names their profiles. Whim reads the public pages, and an AI model pulls out likes with a quote for each. | Likes only |

Why three sources: the person's own words are the most reliable and the fewest. Muse and the profiles fill the gap before replies exist.

Rules:
- **Whim never holds a recommendation back.** The interview is two pictures and one extra line, the person can ignore them, and a request for a recommendation gets one whatever the person answered. Why: the picture improves the first recommendation, and a recommendation that waits for answers loses the people who do not give them.
- **Muse pushes, and Whim cannot pull.** A connector speaks only when called, so Muse sends what it knows through a tool. Why Muse first: it already holds the person's calendar, habits and accounts, and it is Meta's own agent, so it is the route to what Instagram and Facebook show about the person.
- **Whim reads only profiles the person names.** Why: a search by name can find another person, and a wrong profile would bend every recommendation with no sign of the error.
- **Profile reading follows the collecting rules.** Public pages, read while logged out. A site that refuses or shows a bot challenge stays blocked. Instagram, Facebook, LinkedIn and TikTok show little without a login, so this source gives most from open sites such as Strava, Letterboxd, Goodreads and public playlists. Why: Whim holds one rule for every page it reads.
- **Scraped data gives likes only.** Why: an interest missing from a profile is not a dislike.
- **Only the person can set a limit or a "never".** A taste conflict with something Muse sent makes the check answer "unsure", which lowers the score. A conflict with the person's own words makes it answer "conflicts". Why: Muse's reading of a person is a guess, and a guess should not remove an activity.
- **Each item keeps its source, its date and its quote or wording.** Why: Whim can weigh the sources differently, drop one that proves wrong, and delete on request.
- **The connector creates the person's row at the first tool call after sign-in** (review, 9 December 2026). The row holds the city whose catalogue the person reads, taken from the home point the agent sends with the home area (the nearest city centre whose cover reaches it), and the point itself. Why: every other person table hangs from that row, and no step created it.

### Onboarding
Onboarding gives Whim the facts the filters need and a first taste profile, before any reply exists.

The order (Finlay, 9 December 2026):
1. The person connects: Allow, then Google sign-in.
2. Muse sends the facts it knows. Whim asks for them in the instructions it returns at the handshake, and again on the first request if none arrived.
3. Muse runs the interview straight away, and does not ask first whether the person wants it: a picture of eight activities (which would you do?), then a second picture of eight other activities (which would you not do?) with one extra line (is there anything Whim should never suggest?).
4. Whim answers with the first pick, in the same conversation (see "The first pick").
5. Muse asks nothing more at connect. A later question comes only after a pick that needs the answer (see "Questions after connect").
6. A person who does not answer the pictures still gets recommendations. The first picture goes out once more, with their first recommendation, and never again unasked. The person can start it later by asking.

Rules:
- Muse's facts and the interview are separate. A person who ignores the interview keeps the facts. Why: the filters need the facts for every person.
- Whim never holds a recommendation back for the interview.
- The first picture goes out at most twice. Why: a third try after two silences is nagging.
- The second picture goes out once (readiness review, 14 December 2026). When the person answered picture 1 and ignores picture 2, a later `record_person_data` result says the interview is done, and Muse makes the first pick. It waits 10 minutes after picture 2 went out, in case the person is still answering, and stops once the person has had any pick. Why: an ignored picture 2 left the interview open, so no result said done and the first pick never came.

Why no question first (Finlay, 9 December 2026): "do you want an interview?" asks about a chore, and a no ended it for good. Two pictures and one extra line are short enough to start at once.

Why at connect:
- The first recommendation has no taste data behind it, and it is the one a new person judges Whim by.
- Interest is highest at connect, because the person has just chosen to add Whim.

The first pick (Finlay, 9 December 2026):
- As soon as the person answers the pictures, Muse calls the recommendation tool with a third reason, "first pick", and the person's free times.
- Whim treats it as a recommendation the person asked for. It has no bar and sits outside the daily limit.
- **The first pick is a fresh pick** (Finlay, 11 December 2026). Whim makes it the way it makes a daily pick, from the whole catalogue and across the free times Muse sends, with the person's interview answers applied. It is never a fixed or default activity, and it can be an event with a fixed start.
- Its card carries its own label, "whim · your first pick", with Note. Every later card says "whim · today's pick".
- The pick is never one of the sixteen activities and never another activity at one of their venues (live test, 12 December 2026: the first pick was a second listing at the venue of a tile the person liked). It carries no reason line (Finlay, 11 December 2026; see "The reason line" under "Delivery").
- Why: the interview used to end with nothing, and the first unasked pick could be days away. A person who has just made their choices expects to see what they led to. Why no bar: by answering, the person has asked.

Why the facts come before the interview (Finlay, 2 December 2026):
- The interview asks no question twice.
- The interview shows real activities near the person, so it needs the home area, and Muse supplies it.

Why in the chat: the person is already there, so no link has to be passed on and tapped, and the person can answer by text or voice. Research on 3 December 2026 found no measured completion gain for a chat or a page. On 11 December 2026 Finlay compared 13 flows, in the chat and on a page reached by a link (`planning/design/onboarding/index.html`), and kept the chat. The backups, if the chat flow tests badly, are the grab game and the swipe deck in that file.

Cost:
- Whim cannot make Muse send the facts or show the picture. Whim can only ask, in its handshake instructions and its tool descriptions. If Muse shows no picture at connect, the picture travels with the first recommendation. An agent that cannot show images gets only the text of a result. The descriptions tell it to send the Photo link on its own line, and for an interview picture to list the numbered tiles in text and ask the same question (readiness review, 14 December 2026).
- Whim works without the interview, because every input is optional.

The six facts:

| Fact | What reads it | When missing |
|---|---|---|
| Home area | Reach, fits the slot, effort scaling | The city centre |
| Birth year | Eligibility (age limits) | Whim assumes an adult, and the card shows the limit |
| Gender | Eligibility (sessions for one group) | Those sessions pass, and a pick at one asks the gender (see "Questions after connect") |
| How they get around | The travel estimate | Public transport |
| Access needs | Ability | None assumed |
| Things to avoid | Stated no, and the text profile | Nothing |

- Whim stores the birth year and not the age. Why: an age goes out of date.
- **Drinks** (Finlay, 12 December 2026) is a seventh lasting fact: whether the person drinks. It comes from the drinks question after a pick (see "Questions after connect"), or from Muse. A no from the person also becomes a "Stated no" for activities centred on alcohol.
- Muse supplies each fact it knows, and Whim never asks the person for a fact that Muse sent. The extra line on the second picture covers things to avoid. Whim asks for a missing fact only after a pick that needs it (see "Questions after connect"). The person can skip any of them.
- An avoid item that Muse supplies goes to the text profile only. Only the person's own words reach the "Stated no" filter (review, 6 December 2026). Why: the rule under "Three sources" says only the person can set a "never".

The interview (Finlay, 11 December 2026: two pictures at connect and no optional rounds. This replaces the design of 9 December).

At connect:
- **Picture 1: eight real activities from the person's city**, chosen to differ from each other as much as possible. The question is "Which of these would you do?". The person answers with numbers or in their own words ("the skating one"), and Muse matches either to the eight. Each activity the person names is a like. An activity they do not name stays neutral. Why: people describe their taste badly in the abstract and react to a concrete example quickly. Each choice has the same shape as a reply to a recommendation, so learning reads both the same way, and the first choices give the person vector its first likes.
- **Each tile carries a number and an icon** (Finlay, 11 December 2026, later the same day; he first removed the numbers and then put them back). The person answers with numbers or in their own words, and Muse matches either to the tiles. Muse does not tell the person to reply with numbers.
- **Picture 2: eight other activities.** The question is "Which of these would you not do?". Each activity the person names is a dislike. An activity they do not name stays neutral. When the person says they would do one of these, Whim stores a like. Why eight new ones (Finlay): Whim adds what the person would do and removes what they would not, and the rest stays neutral. In the design of 9 December an activity the person left out of the one picture counted as a weak "not for me", which read silence as an answer.
- Picture 2 holds activities that split people, such as karaoke or a cold sea swim. Why: a no to an activity that most people accept says little. This is Claude's suggestion, and Finlay has not ruled on it.
- **One extra line with picture 2: is there anything Whim should never suggest?** The person answers in their own words. Why: a dislike of one activity is not a limit, and sixteen activities cannot show every limit, such as bars for a person who does not drink.
- Muse's message with picture 1 opens with "Help Whim learn what it should suggest" (Finlay).
- Why these and no more: the pictures give the first taste data, and the extra line prevents the worst first pick. Every other question can wait, because a filter or the score has a default for it.

Questions after connect (Finlay, 11 December 2026). Whim decides when a question is asked, and Muse words it.
- **No question without a pick that needs it.** The filters run with every fact Whim holds, and a missing fact passes. Whim ranks what is left and takes the best pick. When that pick relies on a must-know fact that Whim does not hold, Whim's answer names the fact, and Muse asks for it. Why the best pick and not the filters: some activity in the catalogue always has an age limit, so a rule that asked whenever a filter met a missing fact would ask every question on the first request.
- **The must-know facts** are those where a wrong guess means the person cannot go: the age for a pick with an age limit, the gender for a session open to one group, the access needs for a venue with limited access, whether the person drinks for an activity centred on alcohol (Finlay, 12 December 2026), and the company for a pick that needs a partner or a group.
- **Kit or skill never causes a question** (Finlay, 12 December 2026). The pick shows what it needs, so nobody says yes to a swim they cannot do. Whim returns the record's kit text with the pick, and Muse can mention it ("bring skates"). Whim stores no skill fact from a reply: a yes already counts for taste, and a no is never read as "cannot".
- **Price, distance and transport never cause a question.** Whim uses the default and learns from replies such as "too far".
- **The pick comes first, then the question** (Finlay). This holds for a pick the person asked for and for an unasked one. Why: the person sees something useful before a question, and one rule is simpler for Muse than two.
- **At most one question per pick.** When the best pick relies on two missing facts, Whim takes the next best pick that relies on one or none.
- **Each question once.** Whim stores the answer as a fact from the person. Whim records each question it hands to Muse, with the pick it rode on, and does not ask a lasting fact again once it went out on a pick that was served, or once the person answered or skipped it. The company question belongs to one pick, so a later pick that needs company asks again.
- **The age question asks the age, and not "are you over 21?"** (Finlay, 11 December 2026). Example: "This activity is for people aged 21 or over. How old are you?". Why: one answer gives the birth year, which covers every later age limit. A yes or a no covers only the limit in the question.
- **When the answer rules the pick out, Whim sends the next best pick.**
- **Muse answers first.** When Muse knows the fact, it sends it with the request, and the person sees no question.
- Why Whim decides: Whim knows which fact a pick needs. Finlay rejected "Muse asks at a good moment", because Whim cannot control how often Muse would ask.
- Why no optional rounds (Finlay): a question asked when it matters has a reason the person can see. The rounds of 9 December are gone: a second picture of likes, rhythm, usual company and profiles to read. How often the person goes big, the usual spend and the usual reach start from a value for the city. The person can still state a fact or name a profile at any time.

Rules:
- **Each answer ends with something the person sees**: a pick, or one line on what Whim stored ("Noted. I will not ask again"). Why: an answer that changes nothing visible feels like a form.
- **Answers by text or voice.** Muse never asks for a voice note. Why: in the research of 3 December 2026, surveys that required voice answers lost 20% to 51% of people. Muse has had a call button since November 2026. No test has shown that it exists in WhatsApp or that the connector works during a call.
- **Tone.** Playful, in the style of the islands page at `finlaycrasnier.com/whim`. Muse writes its own messages. Whim controls the pictures and the questions it hands to Muse.

The mascots (Finlay, 11 December 2026). Five characters from the island on the website appear in the pictures Whim hands to Muse. Each has one job, so the mix stays consistent.

| Mascot | Job |
|---|---|
| Beam, the lighthouse | Asks what the person would do |
| Kite | Asks what the person would not do |
| Note, the message in a bottle | Brings every pick |
| Lift, the hot-air balloon | Asks the one question a pick needs |
| Skip, the dolphin | Confirms what Whim stored |

- Each mascot shows three moods with its own effect: happy, no and win. Beam's light goes out for a no, Lift's flame turns to steam, and Note's cork pops for a win.
- **A pick keeps the existing card** (Finlay, 11 December 2026): the photo, the title, one line, then where, when, cost and time. The card takes the island style, and Note sits in its label ("whim · today's pick"). Note has no separate picture.
- **Lift's picture carries a warning sign**, so the question reads as a check on the pick.
- **Skip's picture goes out with no text.** The picture is the confirmation.
- Finlay rejected one mascot for every message, and a host drawn as one of the island's people.
- The drawings and the whole flow are in `planning/design/onboarding/flow-1-playful.html`. They are sketches, and the final artwork is not made.

The privacy page must list these facts before the interview goes live. It must also say that Whim receives facts from the person's agent, including for people who ignore the interview.

State: the questions after connect are live since 12 December 2026. The filters read the birth year, gender and access needs. After the ranking, Whim takes the best pick that relies on at most one missing must-know fact, returns the pick, and names that fact with one question line. The lines are in `worker/src/question-wording.js`. `record_person_data` takes the answer: the age is stored as a birth year, and a no to the drinks question also stores a "Stated no". An answer that rules out a waiting pick withdraws it, and the next call gives the next best pick. Any other answer ends with one stored line. Migration 0004 adds the table of questions asked and the drinks fact. Skip's picture exists (drawn from the sketch, 12 December 2026), so an answer that leaves the pick standing ends with that picture alone. Lift's picture does not exist, so a question goes out with no picture. No question has gone out on Muse yet. The details are under "Questions after a pick" in `worker/README.md`.

State of the interview: live since 12 December 2026 (UTC). The three fixes from that day's live test (the same send, the tile venue rule and the free-times wording) are live since 12 December 2026. `record_person_data` takes the six facts, statements, the picture answers and "never suggest" items, and returns picture 1, then picture 2, then done, each picture at most twice. A call that carries only facts, statements or "never suggest" items hands out a picture only when none has gone out yet, and otherwise answers "none". An empty call starts the interview when the person asks for it. A recommendation carries picture 1 while it is unanswered and has gone out fewer than twice. A picture handed out again within 10 minutes of its latest hand-out counts as the same send, so two calls for one question use one of the two tries (live test, 12 December 2026). `get_activity_recommendation` takes the reason `first`, and the descriptions ask Muse to send two weeks of free evenings and weekend days with it, and to call once per question. A first pick never returns a tile activity or another activity at a tile's venue. Migration 0002 stores each tile as "would do", "would not do" or not named. Both picture images are in the Worker. If one is missing, the tool answers "done". One live test has run on Muse (12 December 2026). Both pictures read well on a phone in that test, so eight numbered tiles stay legible. The `rounds_done` column on the person's row has no use in this design.

Open:
- Whether Muse acts on handshake instructions and speaks straight after connecting. No test has run.
- Whether Muse asks the person before it shares facts (see "Three sources"). If it does, that question and the picture arrive together at connect.
- Whether Muse passes a voice reply on as words. No test has run.
- Whether Muse shows the picture without asking first, and keeps to two tries. Whim counts the times it hands the picture out and stops after two.
- Eight activities is a first value.
- What Whim does when Muse sends a fact after the interview that conflicts with the person's answer. The rule under "Three sources" applies: the person's own words win.
- The final artwork for the pictures and the mascots. The sketches are in the design file.
- Whether Muse matches loose words, such as "the skating one", to the right activity. No test has run.
- Whether Muse asks for a must-know fact after the pick, and sends a fact it already knows without asking the person. No test has run.
- How Whim chooses the eight activities that split people for picture 2.
- What Whim answers before it holds a home area or a place for the request. Decided 14 December 2026: "home area needed" asks the agent for the home area and its coordinates; a home point in no city's cover gets "not covered here"; a request from another time zone with no place gets "location needed". The map point decides the city, so no list of towns decides coverage. Covered: San Francisco, Watford and London.

### What Whim builds from them
- **Person vector.** The weighted average of the vectors of things the person likes, scaled to length 1. The weights are under "Learning from replies": the person's own likes and outings count per activity, and the likes from Muse and from profiles count once per source.
  - Why an average: it needs no training, and it uses the same positions as the activity vectors because the same encoder makes both.
  - Why length 1: an average of vectors that point in different directions is shorter than 1. Without this step a person with mixed tastes would get a lower taste match for every activity and would fall under the bar more often.
  - Why weights: a like the person stated is surer than one inferred from a profile.
  - Limit: an average blurs mixed tastes. "Several vectors per person" under "Score: future" covers that.
- **Text profile.** Sentences, each marked with its source: the person's interview answers, anything they state later, any reply that gives a reason ("nothing loud", "I get bored sitting still"), and what Muse sent.
  - Why: a vector cannot hold a dislike or a condition. A text encoder places "nothing loud" close to loud activities, so a dislike in the vector would attract what the person wants to avoid. A sentence keeps the meaning, and the check step reads it.
- **Facts for the filters.** Stated limits on reach and cost, "never suggest" items, and the six onboarding facts. Why: a filter needs a typed fact.
- **Rhythm values for the score.** The usual spend and the usual reach. Effort scaling reads them. Each starts from a value for the city, as does the speed at which the chance of "go big" rises.

A stated dislike goes to one of two places:
- A named activity or kind ("never suggest karaoke") goes to the "Stated no" filter. Why: the filter is exact and needs no model call.
- A quality ("nothing loud") goes to the text profile, and the check reads it. Why: no record field holds a quality, so a model must read the activity text to judge it.

State: partly built and live since 12 December 2026. The person data tool stores facts, statements and "never suggest" items, each with its source, and the interview answers. Matching reads the stated no items and the answers: an activity a picture showed rests 7 days, and a "would not do" is never picked. The person vector is built (`worker/src/learning/taste.js`) from the interview likes, the replies, the outcomes and the requests for details, with the weights under "Learning from replies". Likes from Muse and from profiles are stored as sentences with no activity, so they do not enter the vector yet. A like raises its kind by one mark only for a person with no vector. The text profile check and profile reading are not built.

Open:
- How a named like that is not a stored activity ("I like climbing") becomes a vector. Candidate (review, 7 December 2026): rewrite the like into the same form as an activity text, then embed it like an activity. The bare words would sit apart from every activity text, because the encoder groups text by its form.
- The weights of the three sources in the person vector. First values are under "Learning from replies". They are set again from the log.
- How often Whim reads a profile again.
- Which sites a profile reader can read in practice. No test has run.

## Matching
For each recommendation the order is: filter, score, check, apply the threshold, send. For a proactive recommendation the rules under "Proactive recommendations" come first: the cap, the pause and the rest rules. Muse decides when to call and when to serve.

### Filters
A filter removes an activity the person cannot do, or one they told Whim not to send. Filters test facts. Taste belongs in the score, and so does willingness to travel and pay. When Whim lacks a fact about the activity, the activity passes, except where the fact protects a person (see "Missing information"). Why a missing fact passes: most records lack some facts, so a strict rule would empty the catalogue. Why the exception: a person who needs step-free access must never be sent to a venue marked not step-free. An unknown mark passes with the note "step-free access not confirmed", because most records leave it unknown. Why filters run first: a filter is exact and cheap, so it runs before any score or model call.

| Filter | Removes an activity when |
|---|---|
| Availability | It is closed, sold out, cancelled or over during the slot |
| Fits the slot | Travel there, its shortest duration and travel back exceed the free time |
| Reach | Travel time exceeds a limit the person stated |
| Cost | The price exceeds a limit the person stated, or the budget for this outing |
| Eligibility | The person does not qualify: age limit, members only, a session for one group, a required skill or kit |
| Ability | Health or access rules it out |
| Company | It needs a partner or group and the person is alone |
| Lead time | It needs booking further ahead than the slot allows |
| Conditions | It is outdoors, marked daylight only, and the slot is dark. Or it is outdoors and Muse says rain, snow, a storm or strong wind is forecast for the visit |
| Stated no | The person told Whim never to suggest it |

The slot:
- The filters test one slot. Choosing the slot is not a filter's job.
- For a proactive recommendation, Muse sends the person's free times for the weeks ahead. A dated event must fall inside one. An any-time activity goes into the earliest one in the next 7 days that passes the filters. See "Proactive recommendations".
- When the person asks, their words set the slot. "Tonight" means tonight, even with a meeting in the calendar.
- With no slot, the slot runs from now until 02:00 the next morning.
- Availability applies in every case.
- Why Muse sends the times: Whim never sees what is in the calendar, so Muse tells it when the person is free. With free times for the weeks ahead, a proactive recommendation can reach a concert next month.

Reach and cost:
- **A stated limit removes.** "Nothing over 30 minutes away" and "under $40" apply to every kind of activity until the person changes them. The budget sent with a request applies to that request. Why: the person said it, and a recommendation that breaks a stated limit costs trust.
- **Without a stated limit, nothing is removed.** Travel time and price above what the person usually accepts lower the score (see "Effort scaling and the draw" under "Score: current"). Why: a fixed limit cannot allow for how much the person wants this activity. A lower score lets a strong match win, and the reply then shows what this person accepts.
- **A reply that names a reason sets no limit.** "Too far" about one activity on one evening is evidence about that evening. "Nothing over 30 minutes" is a rule. The reason goes to the text profile, and learning from replies will move the person's usual reach and usual spend.
- **Travel time is an estimate.** The straight-line distance from where the person will be to the map location, times a detour factor, at a speed for the transport mode. Without a mode in the request, Whim uses how the person said they travel, then public transport. Public transport speed is set per city, in bands of distance (14 December 2026). Why: it needs no outside service, so the person's location stays inside Whim and the filter can test every activity. Cost: it is wrong where water or a hill blocks the direct line. From San Francisco, a straight line to the Marin Headlands or to Oakland ignores the Bay, and "fits the slot" counts that error twice.

Facts about the person. The filters read the six facts from onboarding (see "Onboarding" under "Person data"). When a fact is missing, Whim assumes the common case: an adult, with no membership, who belongs to no restricted group.
- An age limit of 18 or 21 passes, and the card shows the limit. Why: most users are adults, and 6 of the 60 records carry such a limit. Cost: a user aged 18 to 20 can get a venue they cannot enter. When the best pick has a limit above 18, Whim asks the age after the pick (see "Questions after connect").
- A session for one gender (a women's night, a men's day) passes until Whim holds the gender, and a pick at one asks it (changed 12 December 2026 to follow "Questions after connect": a missing fact passes, and the gender is a must-know fact). A session for a group that is not a gender (members only) fails.
- Once Whim holds the fact, the filter tests it. Whim holds a birth year and not a birth date, so it reads the age the person reaches in the year of the visit.
- A person who states any access need never gets a venue marked not step-free. A venue with no step-free mark passes, and the pick carries "Access: step-free access not confirmed". A confirmed step-free mark gives no ranking advantage: the score alone ranks (readiness review, 14 December 2026: 28 of the 30 Watford records leave the mark unknown, so failing it left such a person almost nothing).

Conditions:
- **Daylight.** An outdoor activity marked "daylight only" must end before sunset. Whim works out sunset from the map location and the date. A session time overrides the mark, because the venue chose it. An outdoor cinema with a 20:00 session passes, and so does ZooLights, which opens at 17:30 by design. Stated opening hours do not override it (readiness review, 14 December 2026): a park's gate hours do not make it safe after dark. Why the mark: Lands End Coastal Trail is "open daily" and would pass at 21:00 in December, and a city viewpoint is good after dark. No sample record holds the mark yet. An outdoor record with no mark passes (see "Missing information"), so the 22 outdoor sample records need their marks before matching runs.
- **Public holidays and open land** (readiness review, 14 December 2026). A place offered through its opening hours counts as closed on its city's main public holidays (25 December and 1 January, and 26 December in England) unless the record says otherwise. A record open 00:00 to 23:59 every day is open public land: holidays do not close it, and with no price it shows "free to walk (open public land)" and scores as free.
- **Weather.** Muse checks the forecast and sends the times of bad weather with the request (see "What Muse sends with a request"). Whim removes an outdoor event that overlaps one of them, also when the venue set the time, because the venue did not choose the rain. An outdoor place with opening hours moves to a clear part of the free time, or goes when the visit fits in none. An activity marked indoors, both or with no mark passes, and so does a time Muse did not list. Why Muse: it has a forecast already and knows where the person will be. When asked on WhatsApp, Muse gave the hours of rain from a real forecast and noticed that a pick on the wet day was outdoors (21 December 2026). Alternative: Whim fetches a forecast for each city and checks every pick. It would add an outside service, limits for what counts as bad and a daily job. Cost: a pick ignores the weather when Muse sends no list. Milder weather is taste, and "Fit to the moment" under "Score: future" covers it.

Stated no. When the person names something to avoid, an AI model maps their words once to kinds, genres, venues or single activities, and Whim stores the result with the quote. The filter then compares ids on each request, with no model call. Words that map to nothing exact go to the text profile, and the check reads them.

Order and log:
- Filters that read only the record run first. Travel time and then the weather run last, on what is left.
- Each request logs how many activities each filter removed. Why: when Whim returns nothing, the log shows which filter caused it.

State: live since 12 December 2026. Eligibility tests the birth year against the minimum age and the gender against a session for one gender. A new ability filter tests access needs against the step-free mark. Company also removes an activity the person said they have no one to bring to. Each request counts what every filter removed, `ability` included. Gender and access needs are read by a word match, which a model should replace. Kit or skill stays as text and no filter tests it. A `reach` filter is live since 18 December 2026: it removes an activity past a distance limit the request states, or one not nearer than the earlier pick in a "closer" follow-up (see "Inputs"). The weather filter is built (21 December 2026) and has its own count, `weather`. A lasting reach limit and the home area are not built.

Not set yet:
- The speed for each transport mode and the detour factor. The build uses provisional values: a detour factor of 1.3, walking 4.8 km/h, bike 15 and car 25. Public transport is per city, plus a 10 minute wait: San Francisco 15 with the 1.3 detour, Watford 15 for the first 6 km and 40 beyond, London 25.
- How much rain or wind is bad. Muse judges it from the words in the `bad_weather` description. The stored requests show how often Muse sends the list, and whether an empty one is common.

Open:
- Company unknown. Three of the 60 records need a partner or group. When a request names nobody, the filter passes. When the best pick needs a partner or a group, Muse asks who is coming after it presents the pick (see "Questions after connect" under "Onboarding"). The interview no longer asks for the usual company (Finlay, 11 December 2026). Built: a no removes that activity for 30 days.
- Undoing a "stated no". A wrong mapping removes a whole genre, and the person cannot see it. One candidate: Muse lists and removes them through a tool.
- A record with unknown status passes. 12 of the 60 records have one.
- Missing facts weaken several filters. Of the 60 records, duration is unknown on 23, booking on 36 and step-free access on 48.
- Kit or skill stays as text, so the eligibility filter cannot test it.
- A companion's age. A parent with a child of 8 passes for an activity with a minimum age of 10.

### Score: current
The score ranks the activities that passed the filters. Whim recommends the one with the highest score.

```
final score  =  squash( taste weight × ( taste match − taste offset ) + request term + appeal )
                ×  recency scaling  ×  trend scaling  ×  effort scaling  ×  check scaling
```

The parts. Each answers one question, so Whim can log each part and set its value from what people did.

- **Taste match.** Whim holds a vector (a list of numbers) for each person and one for each activity. Both lists use the same positions. A position has no name. Taken together, an activity's numbers describe what it is like, so two activities that are alike have similar lists. A person's numbers describe what they like, in the same terms. The taste match multiplies the two lists position by position and adds the results (a dot product). An activity scores high when its list is close to the person's list. Two activities that are alike get similar scores for the same person, so a reply about one tells Whim about the other. Both vectors have length 1, so the taste match lies between −1 and 1. With encoders of this kind, the values for one person sit in a narrow band. On Whim's records, the taste offset and weight spread that band: the squashed value runs from 0.10 for the worst match to 0.87 for the best (see the State line of this section). When a request asks for a quality, Whim first edits the person vector for that request. See "The request edit" below.
- **Taste offset.** One number for everyone: the mean taste match of a fixed set of test people across the whole catalogue, measured once for each embedding version. Subtracting it puts an average match at 0.
  - Why one value for everyone: the bar is one fixed number, and it must mean the same for every person. With an offset per person, the score would say how an activity compares with that person's own average, so a person whom nothing suits would still see their best activity clear the bar.
  - Cost: each person's matches sit in their own narrow band. A person with broad taste clears the bar on most days and a person with narrow taste on fewer. The first-week log shows it.
- **Taste weight.** A number above 1 that stretches the difference from the offset.
  - Why both: with vectors of length 1, a person's best and worst matches differ by little. Without the weight, the squash returns almost the same value for every activity, and recency and trend decide every ranking.
  - Why one weight for everyone: the stretch then means the same for every person.
  - How the weight starts: it is chosen so that the best and the worst match give clearly different values after the squash. It is set again from the log.
- **Appeal.** One number per activity. It says how much people like the activity in general, whatever their taste. It starts from the record's sentiment mark (Finlay, 9 December 2026):
```
starting appeal  =  ( sentiment mark − 3 ) × 0.25
```
  - A mark of 5 gives +0.5, a mark of 3 gives 0, and a mark of 1 gives −0.5. Replies take over once five different people have replied about the activity (see "Across people" under "Learning from replies").
  - Why start from the mark: on the first day no activity has replies, so appeal would be 0 for all of them and a new person's picks would be close to random.
  - Why a small range: the mark is an estimate of what people in general say. It breaks ties and lifts well-liked activities, and a clear taste match still outweighs it. The 0.25 is a first value.
- **Squash.** It turns the sum into a number between 0 and 1: `1 / (1 + e^-x)`. The scalings below then act on a positive number, so a penalty always lowers the score.
- **Request term.** 0 unless the request asks for a quality such as "something calm". Then it lifts the activities that fit the quality. See "The request edit" below.
- **Recency scaling.** A number from 0 to 1. It lowers the score of an activity that Whim recommended lately, and of activities like it. It fades with time. An earlier reply never removes an activity. When the penalties add up to more than 1, the scaling is 0 and never below it.
- **Trend scaling.** A number around 1. It is above 1 when interest in the activity is up this week. It is fixed at 1 in the first build, and nothing is built for it (Finlay, 10 December 2026). Why: Whim has no source that measures a rise in interest this week, and the sentiment mark already reads what people say now. A real source is listed under "Score: future".
- **Effort scaling.** A number from 0 to 1. It lowers the score of an activity that is further away or costs more than this person usually accepts. A draw decides whether it applies. Both are set out below.
- **Check scaling.** 1, 0 or a value between. It comes from the check step below. It is 1 for every activity the check has not read. A check call that fails or times out counts as "unsure" when the person asked, and stops a proactive send (review, 6 December 2026). Why: a failed call must not pass as "fits".

The request edit (Finlay, 3 December 2026, changed on 10 December 2026):

A request can ask for a quality: "something calm", "somewhere lively". Whim uses the quality in two ways for that one request. A direct match between the quality and each activity carries most of the effect. A small change to the person vector, along the direction of that quality only, carries the rest. Finlay chose both on 10 December 2026, with the weight heavily on the direct match.

1. Muse sends two short phrases with the request: what the person wants ("calm, quiet") and its opposite ("loud, busy"). Each can hold several wordings.
2. Whim embeds both with the encoder that made the activity vectors, subtracts the opposite from the wanted, and scales the result to length 1. This is the direction.
3. **The direct match.** Whim adds a request term to the score, inside the squash:
```
request term  =  request weight × ( activity vector · direction )
```
   An activity that fits the quality gets a positive term, and one that fits the opposite gets a negative term. An unrelated activity gets a term near 0, because the subtraction in step 2 cancels what the two phrases share.
4. **The small edit.** Whim removes the person vector's own value along the direction and sets the requested value:
```
edited vector  =  scale to length 1 (  person vector
                                       −  ( person vector · direction ) × direction
                                       +  request strength × direction  )
```
5. The taste match for this request mixes the two vectors, and the edited one has a small share:
```
taste match  =  ( 1 − edit share ) × ( person vector · activity vector )
                +  edit share × ( edited vector · activity vector )
```
   The edit share is 0.1 as a first value. The stored person vector does not change.

- With no quality in the request, there is no direction. The request term is 0 and the taste match uses the person vector as it is.
- A new person has no vector yet. The request term and the appeal rank the activities.
- Dislikes and conditions ("nothing with stairs") still go to the check. Hard facts such as company still go to the filters.

Why each choice:
- **Most of the weight on the direct match** (Finlay, 10 December 2026). The direct match is one multiplication, and a test can read its effect on its own. No published test covers the edit of a person vector, so the edit gets a small share until Whim's own test shows what it adds.
- **Why the edit stays.** The direct match adds to the score and leaves the person's own lean on that quality in place. A person whose profile leans loud keeps that lean under a request for calm. The edit removes the lean for that one request.
- **A direction, and not a position.** A position in this encoder has no name. A quality such as loudness is spread across many positions, so no single number can be overwritten.
- **An edit of one direction, and not a blend.** A blend adds the vector of the whole request sentence to the person vector, so every preference the request never named loses weight. The edit changes the person's value on one direction and keeps the rest.
- **Vectors, and not labels.** A fixed list of labels (noise, energy, crowd) covers only the qualities on the list, and each new label means reading every activity again. A direction works for any word and needs no change to the stored activities.
- **Two phrases and a subtraction.** The subtraction cancels what the two phrases share, so the direction holds only the contrast. The encoder also never reads a negation. Encoders of this kind place "nothing loud" close to "loud": on the NevIR test they scored 6.8% to 11.1% where a guess scores 25%. Muse supplies the sign by choosing which phrase is the wanted one.
- **The stored vector stays.** A request describes one moment. What the person likes in general changes only through learning.

Evidence and limits, from research on 3 December 2026 (the report was not kept):
- The closest published method moves a user vector along the direction of a named attribute (Göpfert et al. 2022). It learned its directions from labelled data.
- In one test, averaging a user vector with a request vector lost to methods that target the named attribute on hotel data, and was close on Yelp data (Antognini and Faltings 2022).
- No published test edits the output of a text encoder this way. No study measures whether unnamed preferences survive a request under any method.
- Qualities that go together move together. If loud and crowded overlap in the encoder, a request for calm also shifts crowd size. The size of this effect is not known.
- A direction from one pair of phrases is noisy. Several wordings per side, averaged, should steady it.

State: designed and not tested.

The first test, once the activity vectors exist: build a calm direction and check on the 60 records that calm activities rise, that preferences the request did not name hold, and that the ranking stays steady when the phrases are reworded. Run it with the direct match alone, then with the edit on top. If the edit adds nothing, its share goes to 0 and the direct match carries the whole request.

Open:
- Whether Muse's own guesses (a mood or an occasion the person did not state) may set a direction. Start with the person's own words only.
- Whether the two phrases are embedded with the encoder's instruction for search text. Both phrases get the same treatment, so the subtraction may cancel its effect.
- How a request that names two qualities is handled: two edits in turn, or one direction from both.

Recency and trend scaling in full:
```
recency scaling  =  1  −  sum over the person's past recommendations and interview items of:
                          reply strength  ×  likeness to this activity  ×  0.5 ^ (days since / half-life)

trend scaling    =  1  +  trend weight  ×  trend of the activity
```
- Likeness is how alike the past activity and this activity are, from their vectors. It is 1 for the same activity.
- Half-life is the number of days for a penalty to fade to half.
- Reply strength depends on the reply:

| Reply | Strength | Fades |
|---|---|---|
| "Not now" | Small | Fast |
| Served, no reply | Small, the same as "Not now" | Fast |
| Dropped by Muse | None | |
| An interview activity the person did not name | None | |
| An activity the person named in the second interview picture ("would not do") | Large | Slowly |
| "Something else" | Larger | |
| Went, and would not go again | Large | Slowly |
| Went, and would go again | A short pause | Then it can return, if the activity bears repeating |
| Went, with no answer to "would you go again" | None | |
| Said yes, outcome not yet known | None. A rest rule holds it back | |
| An activity the person picked in the interview | None. A rest rule holds it back for 7 days | |

- **A served recommendation with no reply counts like "not now"** (Finlay, 4 December 2026). It counts from the next day's first check, when Whim holds no reply to it. Why: without a penalty, an ignored concert weeks ahead would score the same the next day and come back daily. Why small and fast: silence is weak evidence, since the person may have been busy.
- **A dropped recommendation gets no penalty.** Why: the person never saw it.

Rest rules for unasked picks (Finlay, 9 December 2026). The penalties above fade by degrees. These rules are fixed, and they apply only to picks nobody asked for. An activity at rest stays available when the person asks.
- **No repeat within 14 days.** An activity Whim served is not sent unasked again for 14 days, whatever the reply. Why: the fading penalty alone lets a strong match return within days, and the same activity twice in two weeks reads as Whim having nothing else.
- **60 days of rest after two declines.** A decline is "not now", "something else" or a served pick with no reply. After the second decline of one activity, it rests for 60 days. Why: two declines mean no for now, and two months later the line-up, the weather or the person may have changed. Why the activity returns: a stop for good would be a "never" learned from behaviour, which "Learning from replies" forbids.
- **After a yes, the activity waits for its outcome.** Once the outcome arrives, the reply table above applies. With no outcome, the activity returns 14 days after the slot Whim placed it in. Why: a second recommendation of something the person already agreed to do reads as not listening.
- **An activity the person picked in the interview rests for 7 days.** After that it can be an unasked pick. Finlay rejected a rule that kept it out for good. Why 7 days: the person has just seen it, so the first week should show them something new. Why it returns: the person chose it themselves, so it is a good pick once the week has passed.
- The 14, 60 and 7 days are first values.

State (live since 18 December 2026): the 30-day rule in the pick query covers the 14 days, and the 7-day interview rest is live. The 60-day rest and the wait after a yes are filters of a daily check (`declined_rest` and `yes_wait` in `worker/src/matching/index.js`). They read the person's served picks of the last year. A decline is a served pick with a "not now" or "something else" reply and no yes, or a served pick with no reply from an earlier day. A request the person makes skips both.

Effort scaling and the draw:
```
effort scaling  =  0.5 ^ ( minutes beyond the usual reach / reach step
                         + price beyond the usual spend / cost step )
```
- **Usual reach and usual spend belong to the person.** Whim starts from a value for the city. The interview no longer asks for them (Finlay, 11 December 2026). Learning raises the usual spend from what the person says yes to, and only the person's words lower it (see "Habits"). The usual reach is to work the same way and is not built.
- **The scaling is 1 at or below both usual values.** Each step is the amount beyond the usual value that halves the score.
- **Why the person's usual values, and not the normal value for that kind of activity.** Measured against its kind, a $72 bath house (normal $80) takes no penalty, so expensive kinds would win as often as cheap ones. The rule (Finlay, 2 December 2026): most recommendations are cheap or medium, and big ones are rare.
- **Why one scaling with two parts.** The person makes one judgment: is it worth the effort. Time and money stay separate inside it because people differ. A student has time and little money, and a busy professional has the reverse. Learning can move each step on its own.
- **Why distance earns no credit.** Appeal and the taste match already measure how exciting an activity is. Credit for distance would reward a dull activity for being far away.

Worked values with a usual spend of $25 and a cost step of $25: a free activity gets 1, a $30 show 0.87, the $72 bath house 0.27 and a $100 gig 0.13.

The draw decides whether effort scaling applies. It is in the first build (Finlay, 10 December 2026):
- For each recommendation Whim draws "chill" or "go big".
- **Chill.** Effort scaling applies as above.
- **Go big.** Effort scaling is 1 for every activity. A big activity then competes on taste and appeal alone. The best activity still wins, so when no big activity is good, a chill one goes out.
- **The chance of "go big" has memory.** It is 0 straight after a big recommendation goes out. It rises with the days since, up to 1. It rises at one speed for everyone in a city, because the interview no longer asks how often the person goes big (Finlay, 11 December 2026). The build reaches 1 after 14 days (provisional).
- **The chance resets only when a big recommendation goes out.** A "go big" draw that ends in a chill recommendation leaves the chance high, so the next good big activity can win.
- A big activity is one whose effort scaling would be below a set value in a chill draw. Whim works this out before the draw lifts the penalty (fix, 10 December 2026). Why: in a "go big" draw every activity has an effort scaling of 1, so a test made after the draw finds no big activity and the chance never resets.

Why each choice:
- **Why in the first build.** The bar is 0.5. In a chill draw a $100 gig has an effort scaling of 0.13 for a person who usually spends $25, so its final score is at most 0.13. Without the draw, no costly activity would ever go out unasked.
- **Why a draw.** Without it nothing knows what Whim sent last, so three strong expensive events in one week would all win, and a tight step would mean an expensive event never wins.
- **Why memory.** A plain draw at 1 in 8 has the same two faults by chance. Two big recommendations can land in a row, and 7 people in 100 would see none across 20 recommendations.
- **Why "go big" lifts the penalty and forces nothing.** A forced big pick sends a mediocre activity when nothing big is good.
- Cost: in a chill draw, a one-night event that matches the person very strongly can still win. The steps control how often.

State: the taste slice of the score is live since 12 December 2026: taste match, taste offset, taste weight, appeal and the squash, times the price factor. It runs when the settings row names an active embedding version with measured values. The taste offset is 0.5377 and the taste weight 8 for `qwen3-embedding-0.6b-d512/texts-v1`. The offset is the mean taste match across the catalogue of test people who named 2 or 3 of the picture 1 tiles (every combination, 84 people), because a typical person names a few. One offset holds for everyone. On those test people the squashed value runs from 0.10 for the worst match to 0.87 for the best. With appeal neutral and a price factor of 1, the share of the catalogue that clears the bar is 14% for a person with one like, 37% with two, 56% with three and 68% with four. Almost all of a person's 50 best matches clear it (95% with one like, all with two or more), so a broad daily check almost always sends. An activity with no vector of the active version is held back. The reach half of effort scaling stays the one-mark step, as −0.25 inside the squash. Recency scaling, trend scaling and the request edit are not built. The check is live since 18 December 2026 (see "Check"). With no active version, matching ranks as it did on 11 December. Measurements are in `planning/evaluations/taste-2026-12-12/`. The cost half and the draw are built on the provisional sentiment mark and live since 12 December 2026. Without the taste score, the score is the mark times the price factor. The usual spend for San Francisco starts at $28 (the catalogue's median paid price), with a cost step of $28. The person's yeses can raise both (see "Habits"). Big means a chill factor below 0.5. The chance of "go big" rises from 0 to 1 over 14 days. A first pick is always chill. A budget sets the price factor to 1. The reach half is still the one-mark step for a trip past the record's normal reach. The values are in `worker/src/matching/provisional.js`, and each pick stores every part of its score.

An example with invented numbers. The taste offset is 0.50 and the taste weight is 5. A bath house evening has a taste match of 0.62 for one person, and its sentiment mark is 3, so its appeal is 0. The weighted value is 5 × (0.62 − 0.50) = 0.60, and squash gives 0.65. Two days ago the person replied "something else" to a forest walk, which is a little like the bath house, so recency scaling is 0.88. Interest in the bath house is 20% up this week, so trend scaling is 1.2. It costs no more than the person usually spends and lies within their usual reach, so effort scaling is 1. The check has not read it, so check scaling is 1.
```
final score  =  0.65  ×  0.88  ×  1.2  ×  1  ×  1  =  0.68
```
The forest walk has a better taste match (0.75, so the weighted value is 1.25 and squash gives 0.78), but its own recency scaling is 0.59, so it scores 0.46 and loses. Its penalty halves every 7 days, and then it can return.

The bar is 0.5 (see "Threshold"). The bath house at 0.68 can go out unasked, and the forest walk at 0.46 cannot. With no trend and no penalty the bath house scores 0.65 and goes out. With an effort scaling of 0.7 it scores 0.65 × 0.7 = 0.455 and stays back.

The person vector and the text profile are set out under "Person data".

Not set yet:
- The 0.25 that turns the sentiment mark into the starting appeal. It is a first value.
- The values of reply strength, half-life and trend weight, and whether each reply has its own half-life.
- The value of check scaling for "unsure".
- The request weight, the request strength and the number of wordings on each side. The edit share starts at 0.1.
- The reach step and the cost step. Each starts equal to the usual value, so twice the usual spend halves the score. Each needs a lowest value, for a person whose usual spend is 0.
- The starting usual reach for a city, and a measured starting spend for Watford and London. The build holds a measured spend for San Francisco and first guesses for the other two.
- The value of effort scaling below which an activity counts as big.
- How fast the chance of "go big" rises for a city. The build uses 14 days for every city (provisional).

Open:
- Likeness has the same narrow band as the taste match. Two unrelated activities would get a likeness well above 0, so every past recommendation would lower every score a little. Likeness may need the same offset.

Every recommendation must log each part of its score, the draw with its chance, and the check's answer with its reason. Whim sets the values later from that log.

### Check
The score puts the activities in order. The check then reads the best ones, one at a time, and can only lower a score.

How it works:
1. Take the activity with the highest score.
2. An AI model reads four things: the person's text profile (their own statements, and Muse's sentences marked as Muse's), the newest 20 reasons from their replies with the date and the activity of each, the context Muse sent with this request, and the activity text. It answers one question: does this activity conflict with anything the person said? It never sees the score or any other activity.
3. The answer sets the check scaling: "fits" gives 1, "conflicts" gives 0, and "unsure" gives a value between. The model gives its reason in one sentence.
4. Move to the next activity. Stop when the best checked score is higher than the next unchecked score, or after five activities. No activity below can win, because the check never raises a score.

An example. The person's text profile says "nothing loud".

| Rank | Activity | Score | Check | Final |
|---|---|---|---|---|
| 1 | Punk gig | 0.74 | Conflicts: "nothing loud" | 0 |
| 2 | Bath house | 0.68 | Fits | 0.68 |
| 3 | Forest walk | 0.46 | Not read | 0.46 |

The bath house wins on its own score. The model was asked twice.

The limit of five (review, 9 December 2026):
- For a request the person made, the best of the checked activities goes out. When all five conflict, Whim returns nothing.
- For an unasked pick, Whim goes down the list until an activity answers "fits" and clears the bar. It stops when the next score does not clear the bar or five are checked, and then sends nothing. This settles the open point of 6 December on an "unsure" at the top of the list.
- Why five: each check is a model call inside one request, and a loop with no end has no known cost and no known time.

Stored answers (review, 9 December 2026): Whim stores each answer with a fingerprint of what the model read. A later request with the same person text and the same activity text reuses it. A request that carries context gets a fresh call, because the context is part of what the model reads. Why: the same question gives the same answer, so a second call buys nothing.

Why each choice:
- **Why a check at all.** The vectors cannot hold a dislike, and the person's liked music can pull a loud gig to the top. Whim sends one recommendation a day, so one wrong pick costs more than one missed pick.
- **Why the model does not choose the winner.** In the one published comparison (Kusano et al., 2025), vector scores ranked items better than AI models did. A model that reads a list also favours items by their position in it.
- **Why one activity at a time.** Deciding whether two short texts conflict is a task AI models do well, and each answer gives a value Whim can log. A pick from a list gives none.
- **Why it only lowers a score.** Whim can stop early, so a recommendation costs a few model calls. The score still decides the order.
- **Why "unsure" lowers the score and does not remove the activity.** A strict check would block surprises the person might enjoy, and exploration needs them.

State (live since 18 December 2026): `worker/src/matching/check.js`. The build differs from the steps above in what the model reads: only the dislike lines (the person's things to avoid, the words of each "never", the agent's things to avoid, and the person's sentences that state a dislike) and the activity's public facts. It does not read the reasons from replies or the request's context yet, and it never reads the person's id. A person with no dislike lines gets no model call. The model is GLM-4.7-Flash with thinking off. "Unsure" halves the score (a first value). A pick waits at most 2 seconds for the check, the connector uses at most 1,500 neurons a day (counted in the table `connector_usage`), and a missing binding, a model error, an unreadable answer, the time limit or the cap lets the pick go out unchecked. Stored answers are not built: each pick asks again. The pick record keeps the answer, the factor and the score before the check in `score_parts`, and the next ten activities in `next_ten`.

Open:
- The check may add nothing. The log holds the score with and without it. If replies do not improve, remove the check scaling and the formula is as it was.
- An AI model writes the activity text and an AI model judges it. Real replies are the only outside test.

### Test cases
A fixed list of cases that must hold (review, 9 December 2026). Each case is a person, a moment and the activities that must not win: a loud gig for "nothing loud", a bar for a person who does not drink, a venue that is closed, a trail after dark. The list runs after every change to a filter, a score value or a prompt, and a failed case stops the change. Why: Whim has no traffic to test against, and a changed value can break a case that worked.

### Build notes for matching
- Measure the time to score one request against the 10 ms limit, with the vectors kept in memory between requests (see "To measure at build" under "Storage").
- Run the filters inside the database query. Why: a query takes at most 100 bound values, so a list of activity ids passed back to the database fails once a few hundred activities pass.

### Score: future
1. **Fit to the moment.** A term beside the taste match for the time of day, the weather and the free time. What the person asked for is in the current score as the request edit.
2. **Exploration.** Whim sometimes picks one of the next few activities in place of the top one. A fixed formula that always takes the top score cannot learn that the person would enjoy something it ranked lower. Decided (Finlay, 7 December 2026): later, and the card says the pick is a bit different.
3. **Several vectors per person.** One vector blurs mixed tastes. A person who likes forest walks and stadium gigs gets a vector close to neither.
4. **A trained model.** With thousands of replies, one trained model takes the same inputs (taste match, moment, appeal, recency, trend) and learns from what people did how to combine them. The parts of the current equation become its inputs.
5. **Trend scaling from a real source.** A measure of whether interest in an activity is rising this week. Until Whim has one, trend scaling is fixed at 1 (Finlay, 10 December 2026).
6. **ID vectors.** A learned vector per venue, organiser and act. See "Later" under "Embedding" (Finlay, 10 December 2026).

### Threshold
- **When the person asks, there is no bar.** Whim serves the activity with the best final score, unless the check answered "conflicts" for it. Why: they asked, so a fair suggestion beats none.
- **When nothing fits, Whim returns nothing.** No card, no message and no reason in the result. For a proactive recommendation the person sees nothing. After a direct question Muse says Whim has nothing for that time and offers another time, and never presents its own idea as Whim's pick. One sentence in the tool description holds this rule, because results stay data only (readiness review, 14 December 2026). Why: a forced pick costs trust, and an agent with no rule could pass off its own idea as Whim's.
- **A proactive recommendation must clear the bar from the first day** (Finlay, 3 December 2026). The bar is the score that a recommendation nobody asked for must beat. Whim sends its best activity, at most once a day, when the activity passed the filters, the check answered "fits" and the score clears the bar. On a day when no activity clears it, Whim sends nothing. Why: a weak pick nobody asked for costs trust, and a quiet day costs nothing.
- **The bar is 0.5, the same for every person** (Finlay, 9 December 2026). An unasked pick goes out when its final score is above 0.5. Meaning: after every penalty, the activity is still better for this person than a neutral one. Finlay rejected a bar set as a rank or a share of each person's own scores, and left the number to Claude. Why fixed: the bar exists to hold back a bad pick, and "bad" must mean the same for every person. A rank holds back a good seventh favourite and sends a poor sixth. Finlay's standard: not every pick has to be perfect, and a bad one must not go out.
- **Why 0.5.** Squash gives 0.5 for a neutral activity, which has a taste match equal to the offset and an appeal of 0. Every scaling then lowers the score, and only a rising trend lifts it. So 0.5 is fixed by how the score is built, and it has a value before any record is measured.
- **No test set checks the number at build** (Finlay, 10 December 2026). The bar starts at 0.5. Finlay evaluates it separately once Whim runs, and an admin changes it by hand, as a new version of the score values. Why no test set: Finlay chose to evaluate the bar apart from the build. Why by hand: see "The values of the score" under "Learning from replies".
- **Whim tests the bar on the recommendations people ask for.** They have no bar, so their replies show whether a low score gets a worse reply. Why: a bar hides every result below it, so the proactive log alone can never show that the bar is too high. Cost: a person who asked replies more readily than one who did not, so the comparison is rough.
- **A new person gets the same bar.** With no taste data the taste term is 0, so the score is squash(starting appeal) times the scalings. A sentiment mark of 3 gives 0.5 at most and a lower mark gives less, so neither clears the bar. So only an activity with a mark of 4 or 5 can go out unasked to a person Whim knows nothing about. The first pick after the interview has no bar (see "The first pick" under "Person data"). Why: with no taste data, wide public praise is the only evidence that a pick is good.
- **Whim logs how often a new person's best activity clears the bar in their first seven days** (review, 9 December 2026). Why: a bar that new people rarely clear leaves them with silence in the week they judge Whim, and the main log shows that only slowly.

Cost: some weeks pass with few proactive recommendations. A bar that sits too high leaves Whim silent, and the first-week log is the earliest sign.

State: live with the taste score since 12 December 2026. A daily check sends nothing unless its best score is above 0.5. A person with no vector meets the rule above: a mark of 3 or none never clears the bar, and a 4 or 5 clears it unless the price or a far trip pulls it down. Without an active embedding version, the bar is still a score of 4 on the old ranking. The first-week log is not built.

Open: nothing.

## Delivery
Whim is an MCP server (a connector) at `https://whim.finlaycrasnier.com/mcp`. Muse chooses Whim on its own from the tool descriptions. "What should I do tonight?" makes Muse call Whim, with no mention of Whim. Why: the person never has to learn a command or name Whim.

Tools. Each does one thing, so Muse can tell from its description when to call it.
- `get_activity_recommendation`: one recommendation. Muse states the reason: the user asked, Muse's own daily check (see "Proactive recommendations"), or the first pick after the interview (see "Onboarding"). The connector sends Muse nine numbered rules, in its instructions and in this tool's description. Since 14 December 2026 rule 8 names no time: Muse calls once a day from its own check, at a time it picks.
- `get_activity_details`: more about one activity.
- `record_reply`: the user's reply to a recommendation, and "pause" and "resume" for the daily picks (see "Pause and resume").
- `record_feedback`: how the activity went. The recommendation id is optional: with none, Whim uses a pick of the same person only, never another person's (readiness review, 14 December 2026). Since 22 December 2026 it picks the one the person most likely means (see `record_feedback` in `worker/README.md`). Why: a check-in can come two weeks later, when Muse no longer holds the id.
- `record_person_data`, live since 12 December 2026: it takes person data. Muse sends facts, a statement in the person's words or something Muse knows, each marked with its source, the picture answers and "never suggest" items. Its answer carries the interview pictures and their questions until the person has answered, picture 1 has gone out twice or picture 2 has gone out once. It takes no profile to read yet. See "Person data" and "Onboarding".
- `report_recommendation`, built on 13 December 2026 and live since 14 December 2026: Muse reports a proactive recommendation as served or dropped, with its id (see "The report").

### The card
Every pick carries a card: a 1080 by 1080 picture with the photo or scene on top, then the title, one line, where, when, cost and time (Finlay, 11 December 2026). The plan is `planning/card-photos-plan.md`.

- A script on an admin's Mac draws one card per session still to come, one per weekday of opening hours ("Sat · open till 6pm"), and one for an activity with neither. Why one per session: the When line belongs to the session. About 5,000 cards on 13 December 2026.
- The picture is the event's own photo, cropped to fill. A flyer, a portrait or a small image shows whole on a blurred copy of itself. A record with no photo shows its scene (see "Missing information").
- The cards are the Worker's static assets, which are free and cost no Worker time. After a pick the Worker reads the session's card row, fetches the file and sends it inline. A pick with no card gets the plain placeholder card.
- The designed card of a catalogue entry still comes first. None ships today: the one for Musée Mécanique was removed with its photo before the repository went public, and that activity shows its session card.
- Open point: a first pick shows its session card with the label "whim · today's pick", because a second set of cards labelled "your first pick" would double the files. Finlay decides whether the first pick needs its own label back (see "Onboarding").

State: built on 13 December 2026 and live since 14 December 2026. The details are under "Session cards" in `worker/README.md`.

### What Muse sends with a request
Every input on the recommendation tool is optional. Muse sends what it already knows and never asks the person a question to fill one. Whim works with none of them. Why: Muse holds the calendar, the location and the conversation, and a question before a recommendation is friction.

Six inputs are typed, because a filter reads each one:

| Input | Filter that reads it | Without it |
|---|---|---|
| When: the free slot, or the free times for a proactive check, with the time zone | Availability, fits the slot, lead time | Today, from now, in the person's home time zone |
| Bad weather: the times in the next 7 days when rain, snow, a storm or strong wind is forecast | Conditions | Weather removes nothing |
| Where: where the person will be | Reach, fits the slot, effort scaling | The home area, then the city centre |
| Company: alone, or who is coming | Company | The filter passes. When the best pick needs company, Muse asks after the pick |
| Budget for this outing | Cost | A limit the person stated. With none, cost removes nothing |
| Transport: on foot, car, public transport or bike | Reach, fits the slot, effort scaling | How they get around, from onboarding, then public transport |

One more input, the context, is free text. Muse writes whatever else it knows: the person's words, their energy or mood, sleep and activity data, plans before and after the slot, the occasion. The check reads it beside the person's text profile. Why one open field: nobody can list in advance all that Muse knows, and a filter cannot use loose text. The log shows what Muse sends most often, and those items can become typed inputs.

Two more inputs feed the request edit in the score: the quality the person wants, and its opposite, each as a short phrase ("calm, quiet" and "loud, busy"). Muse fills them only when the person's words ask for a quality. Why two phrases: see "The request edit" under "Score: current".

- Muse takes "when" from the person's words, or from their calendar when they name no time. For a proactive recommendation Muse sends the person's free times for the weeks ahead. Whim sees those times and nothing else from the calendar. Why: Whim needs to know when the person is free, and the rest of the calendar is the person's own.
- Muse checks the forecast before it calls and sends the times of bad weather as a list. Why a list of times: a free time can last 12 hours and be wet for 3 of them. An empty list means Muse checked and it looks dry, so the log can tell a dry forecast from no forecast.
- Lasting facts go through the person data tool and not through each request: the six onboarding facts, and whether the person has a car, children or a dog.

State: five typed inputs are live since 12 December 2026, as `when` (with `time_zone`), `where`, `budget`, `company` and `transport`. The sixth, `bad_weather`, is live since 21 December 2026. Company takes alone or with others, and not who is coming. Matching reads them as the table says, except a lasting reach limit, which is not built. Effort scaling is half built: price lowers the score above the person's usual spend, which starts at $28 for San Francisco, and a budget sets that penalty to 1. Travel time still lowers the mark by one step. Without an input, Whim uses the time zone and centre of the request's city and public transport. The city comes from `where`, the stored city, the home area or the time zone, in that order (`worker/README.md`, "The city of a request"). The transport fact is read since 14 December 2026. Live since 18 December 2026:
- `context`: the person's own words, at most 300 characters. Whim stores it in the request's inputs and never in the log. Nothing reads it yet.
- `change` (`cheaper` or `closer`) with the earlier pick's `recommendation_id`: hard limits from that pick, never score changes. Cheaper keeps a known price below its price. Closer keeps a place nearer than its place to where the person is. The earlier activity never comes back. With no id, the latest served pick counts. With no usable earlier pick (an unknown id, or another city), Whim answers as normal.
- `max_distance_km`: a distance the person stated, as a hard filter by street distance (straight line times the detour factor). It lasts one request, and the description asks Muse to send it again while the limit holds. Why: the person data has no fact name for a stated reach limit, and adding one rebuilds a table. Cost: Muse must remember the limit.
- None of them adds a question to the person. A change adds one read and no row written.

No test has shown Muse filling an input from the calendar.

### Check-in after a yes
When a user says yes, Whim tells Muse what to ask afterwards: how it went, and whether they would go again. Muse asks once, at a time it chooses after the activity has ended, and records the answer with `record_feedback`. An activity the user skipped is recorded as not done, with the reason they gave.

The check-in takes the day's one unasked message (see "One unasked message a day").

State: tested once on Muse. Muse sent the question on its own 5 hours 43 minutes after the activity ended, with no call to Whim, and Whim stored the reply as not done, with the reason. Built on 13 December 2026 and live since 14 December 2026: every yes gets its check-in, and the "Check-in first" field of a daily pick is the only place a due check-in shows again.

The live connector holds two rules that the design does not keep (Finlay, 10 December 2026): after two check-ins with no answer it skips the check-in for the next two yes replies, and a yes that still waits shows as an "Open check-in" on a later recommendation. Both are removed from the code, with their key-value state, on 13 December 2026 (live since 14 December 2026). Why: Muse asks once. The first rule stops the check-in in silence, like the stop rules removed on 9 December, and the second asks a second time.

Whether the person went (Finlay, 5 December 2026): Whim stores one answer for each recommendation: went, did not go, or unknown. Why: an outing is the result Whim exists to produce, and a yes that led nowhere must not count the same as a yes that led to an evening out.
- The check-in after a yes gives the answer. `record_feedback` carries it as a typed value, beside the person's words, whether they would go again, and the reason when they did not go.
- A check-in with no answer leaves the value unknown. Muse asks once.
- Muse never asks about a recommendation the person did not say yes to. When Muse learns the answer another way (the person mentions the outing, or the calendar or the location shows it), Muse reports it with `record_feedback` and marks the source: the person said so, or Muse saw it. Why: a question about an activity the person declined is a nag, and Muse already sends what it knows without asking.
- Rule: Whim uses what Muse reports on its own and never depends on it.

State: live since 18 December 2026. `record_feedback` takes `done` as true, false or `unknown`, and `source` as `person` (the default) or `agent` (Muse inferred it). Learning counts only an outcome the person gave as went or did not go, so an unknown or inferred outcome never counts as a visit. Any outcome ends a due check-in, so Muse never asks twice. No test has shown Muse reporting an outing that the person did not confirm.

### What Muse wrote
Muse sends Whim the message it used to present a recommendation, word for word, and Whim stores it with the recommendation (Finlay, 5 December 2026).
- For a proactive recommendation the message goes with the served report. For a recommendation the person asked for, it goes with `record_reply`.
- Why: Whim writes the card and Muse writes the message, and the two differ. On 29 November Muse was told to send "Up for it, or want something else?" exactly as written. It has since sent "Up for it? Or should I find another?" and "go, or different idea?". Without the message Whim cannot tell a pick that failed from a pick that Muse presented in other words, and cannot learn which wording gets a yes.
- The closing question (Finlay, 11 December 2026): Muse asks only whether the person wants to go, such as "Want to go?". After a plain no, Muse records Not today and asks nothing (Finlay, 18 December 2026: fewer messages; before that date Muse asked whether the person wanted a different idea). Why: the connector asked Muse for "whether they want to go, or want a different idea", and Muse shortened it to "go, or different idea?", which does not read as speech. State: the Ask changed on 11 December 2026 and is live. In the live test of 12 December 2026 Muse still closed with "go, or different idea?", so principle 2 now also tells Muse to ask only that and not to offer a different idea in that line. That principle change is live since 12 December 2026.
- After a yes (Finlay, 18 December 2026: fewer messages): Muse starts booking with its own tools, and asks before it pays or shares personal details. When nothing needs booking, Muse says so in one line and adds no offer, such as a calendar entry or a reminder.
- Rule: the field is optional. Whim uses it and never depends on it.

Cost: Whim keeps one more piece of text about the person. The privacy page must say so before this goes live.

State: designed, not built and not tested. No test has shown that Muse will send its own message.

### The reason line
Whim's answer to a recommendation carries one short field: why this pick, for this person (Finlay, 9 December 2026).
- It holds at most 60 characters. Whim builds it only from the person's own words, an activity they picked in the interview, or an outing they said they would repeat: "You said you wanted more live music", "You picked the forest walk".
- Whim names the past choice that is most like the pick. When no choice is close enough, the field is empty.
- The first pick after the interview carries no reason line (Finlay, 11 December 2026). The earlier design named a choice from the picture, such as "You picked the night market".
- **Muse works the reason into the one message it already writes.** The card stays plain, with its fixed fields (see [02-flow.md](02-flow.md)). Why (Finlay): the reason should read as part of what Muse says. A separate line on the card would read as a label from a system.
- Why a reason at all: a pick with a reason the person recognises reads as chosen for them. Why only their own words and choices: an invented reason is a guess presented as knowledge.
- Rule: the field is data, and Muse may leave it out.

Not set: how alike a past choice must be before Whim names it.

State: designed, not built and not tested. No test has shown Muse using a field from Whim's answer in its own sentence.

### Signs of interest before a reply
A person shows interest before they answer. Whim reads these signs as weak likes (Finlay, 3 December 2026).
- **A request for details.** Muse calls `get_activity_details` when the person asks about an activity. Whim logs the call already. Why: a person who checks the times or the way there is closer to going than one who reads the card and moves on.
- **What Muse collects.** If Muse holds signs of its own, it sends them with the reply or in the context: the person forwarded the recommendation, opened the map or a link, or looked at it for a long time. Why: these show intent, and the tools take them at no extra cost.
- **Rule: Whim uses these signs and never depends on them.** Why: nobody has shown that Muse collects any of them, so the design must work with none.

Each sign counts 0.1 in the person vector, beside 0.3 for a yes and 1 for an outing the person would repeat (see "Learning from replies"). The values are first values.

Open:
- Which signs Muse collects and will send. No test has run.
- Whether the links on a card can pass through Whim's address, so that Whim counts the taps itself. This needs Muse to pass a link on, which is also untested.

### Current pick logic
The live connector picks from the stored records (12 December 2026). Before that date it read a hand-written list of 30 San Francisco activities and picked by a date rotation, with no filter.

Live since 12 December 2026: for a signed-in person, the connector picks from the stored records. The details are in "How the pick works" in `worker/README.md`.
- **Filters.** Scope (the request's city, not merged), the facts a card needs, availability (with the city's public holidays closing places offered through opening hours), cost, company, stated no, the interview answers (would not do, the 7-day rest and the tile venues on a first pick), a recent pick, the same place as a pick served in the last 7 days, eligibility, ability, lead time, daylight, fits the slot and weather, in that order. A missing fact passes. The filters that read only the record run inside the database query.
- **Left out.** A lasting reach limit. A distance limit stated for one request is read since 18 December 2026. The transport fact is read when a request sends no transport (14 December 2026). The home point sets the request's city and the start of the trip. The birth year, gender and access needs are read since 12 December 2026 (see "Filters"). A session for one gender passes while Whim lacks the gender, and the pick asks it.
- **Ranking, provisional.** The highest score wins, then a fixed tie-break by person and day. With an active embedding version, the score is the taste score (see "Score: current"). Without one, the score is the sentiment mark times the price factor, with the chill or go-big draw (see "Effort scaling and the draw" under "Score: current"). That second score stands in for the full score.
- **Repeat rule, provisional.** An activity the person got in the last 30 days is left out, except where the one-a-day rule hands out the day's pick again. Nothing else at the place of a pick served in the last 7 days goes out, and an activity of the same kind as the last served pick ranks one mark lower (14 December 2026).
- **Daily bar.** With an active embedding version, the bar is 0.5 (see "Threshold"). Without one, a daily check returns nothing unless the best activity has a score of 4 or more.
- **Travel, provisional.** Straight-line distance times 1.3, at walking 4.8 km/h, bike 15 and car 25. Public transport per city, as under "Not set yet" in "Filters".
- **Nothing fits.** The answer is data only, `Result: nothing fits`, as "Threshold" says. The request is stored with the count each filter removed.
- **Effort step, provisional.** When the one-way trip takes longer than the record's normal reach, the activity ranks as one mark lower. It stands in for the reach half of effort scaling. The score, and so the daily bar, reads the mark after it.
- **A fault.** A database fault, no database, or no person the database can use follows "When something fails" below: a request gets an answer that Whim could not pick, and a daily check gets nothing. A fault writes one fault log entry. The hand-written list now only resolves ids of the old format.

### Proactive recommendations
Whim starts from the activities and filters them on the person's free time. Muse chooses when to call and when to serve (Finlay, 4 December 2026).

Two kinds of activity:
- **A dated event** happens at set times: a concert, a class session, a festival day.
- **An any-time activity** is open for long hours on many days: a walk, a museum, a viewpoint.

The daily check:
1. **Muse calls Whim once a day.** The call comes from Muse's own regular check, at a time Muse picks. A person who wants a set time tells Muse. Whim names no time. Why: a connector speaks only when called, and only Muse sees the calendar and the chat. Why every day: a dated event can sit weeks ahead, so a busy evening today is no reason to skip the call.
2. **Muse sends the person's free times.** These are the times Muse judges free, for the weeks ahead. Muse decides what counts as free from the calendar, the person's working hours and the plans they have mentioned. Why Muse decides: plans the person only mentioned are in no calendar.
3. **Whim filters and scores every activity.** A dated event must fall inside a free time. A fixed-length event must fit whole, and a drop-in event needs enough of its window for the visit and the travel. An any-time activity goes into the earliest free time in the next 7 days that passes the filters. The filters, the score and the bar are the same for both kinds. With no free times, Whim tests today only, from now until 02:00.
4. **Whim answers the best activity or nothing.** The answer carries the activity's time, a send-by time and a recommendation id, as fields that Muse reads. When nothing clears the bar, Whim answers nothing and the person sees nothing. Why fields: agent makers train their models to distrust instructions inside a tool's answer, so a time in a field is more dependable than a sentence.
5. **Whim sets the send-by time.** It is the earliest of three times: the end of the same day, the time a booking closes minus the notice the person needs to book, and the activity's start minus the travel and the notice. The answer also carries the time the booking closes, so Muse can tell the person. Whim picks only an activity whose send-by time is still ahead of the call, so Muse can serve every answer in time. Why the notice comes off the booking time too (Finlay, 4 December 2026): a recommendation served at the minute a booking closes is useless. Muse may serve earlier still. Why Whim and not Muse: only Whim knows when a booking closes and how much notice an activity needs. Muse chooses the moment inside that limit.
6. **Muse serves it at the time it judges best that day.** The tool's description gives Muse the standing rule: send a recommendation at the moment that day which suits this person and this activity, no later than its send-by time, and drop it after that. When the send-by time is close, Muse serves at once. Muse does not send when the person has since made plans for that time. Why Muse chooses: Muse knows the person's day and habits, and the answer tells it what the activity is and when it happens. The person steers the time by telling Muse.
7. **Muse tells Whim what happened.** Muse reports each recommendation as served or dropped, with its id. A served report also carries the message Muse sent (see "What Muse wrote"). Why: without the report Whim cannot tell a recommendation the person ignored from one Muse never sent.
8. **One served recommendation a day.** A later check on the same day gets an answer that depends on the first one:
   - Not yet served, and the send-by time is ahead: the same recommendation with the same id. Why: an answer Muse lost is not lost for the day, and the id shows Muse it is a repeat.
   - Served: nothing.
   - Dropped: a fresh pick, made on the free times of the later check (Finlay, 4 December 2026). Why: a missed send-by time should not cost the person the day's recommendation. The dropped activity stays eligible on later days while it still passes the filters.
   - Send-by time passed and no report: nothing. Whim counts it as served for the cap. Why: a second message on one day is worse than none.
   - Dropped behind a check-in: nothing more that day (see "One unasked message a day").

The day (review, 6 December 2026): every daily rule uses one day. It is the calendar day in the time zone Whim used to read the free times of that check: the zone of the person's home area, or the zone Muse sent when the person is away. With no home area, it is the zone of the city centre that stands in for it. Whim stores the day and its zone with each request and each recommendation and never works them out again. Why: "the end of the same day", "one a day" and "the next day's first check" need one meaning, and a stored day does not move when the person travels. The live connector uses the zone Muse sends, or else the zone of the request's city (`worker/src/cities.js`).

The report (review, 6 December 2026):
- Each pick gets its own id. The same activity picked twice gets two ids. Why: a recommendation the person asked for and a daily one for the same activity are two events, and the live id (activity plus date) cannot tell them apart.
- Whim accepts the first report for an id. A repeat of the same report changes nothing and gets the same answer. Why: Muse sends a report again when it loses the answer.
- A report for an id Whim does not know gets an error.
- A report that arrives after the send-by time is still recorded. A late "served" counts for the rest rules and for learning. It never reopens the day's cap. Why: Muse can serve at 16:59 and report at 17:01.

Before Whim repeats a waiting recommendation, it tests the activity's status again. When the activity or its session is no longer live, Whim withdraws that recommendation and makes a fresh pick (review, 6 December 2026). Why: an event can be cancelled between the morning check and the send-by time.

A fresh pick after a drop leaves out the activity dropped that day (review, 6 December 2026). Why: the reason for the drop usually still holds an hour later.

States of a recommendation (review, 9 December 2026). Each change is one write that names the state it expects, so two calls at the same moment cannot both win.

| From | To | What causes it |
|---|---|---|
| New | Waiting | A daily check returns a pick |
| Waiting | Served | Muse's report, or a request from the person whose answer is the waiting pick |
| Waiting | Dropped | Muse's report |
| Waiting | Expired | The send-by time passes with no report |
| Waiting | Withdrawn | Whim ends it: the activity is no longer live, or a pause arrives |
| Expired | Served | A late report. It never reopens the day's cap |

- Served, dropped and withdrawn are final. Whim refuses any other change. A late "dropped" is recorded as a report and leaves the state at expired.
- Waiting, served and expired count for the one-a-day rule. Dropped and withdrawn free the day for a fresh pick.
- Why "withdrawn": the four earlier states could not say that Whim itself ended a pick, so a cancelled event left a row that still held the day.
- **Two checks at the same moment.** The database refuses the second pick of the day. Whim then reads the first one and returns it, with the same id. Why: Muse calls again when an answer is slow, and an error on the second call would look like an outage.

When the person asks while a recommendation waits (Finlay, 4 December 2026): if the waiting recommendation fits what they asked, Muse serves it then and reports it as served. If Muse calls Whim and Whim's answer is the waiting recommendation, Whim marks it served. A request for another time or another kind of activity gets its own answer, and the recommendation keeps waiting. Why: Muse already holds it, and a request is the best moment to serve it.

The same question twice (readiness review, 14 December 2026): when Muse sends the same request again within 60 seconds of one that got a pick, Whim answers with that pick again and stores no new pick. Why: Muse sometimes calls twice for one question. The person sees one answer, and a second pick would block an activity they never saw for 30 days.

Free times Whim cannot read (Finlay, 4 December 2026): Whim reads free times that carry no time zone in the time zone of the person's home area, a fact from onboarding. Muse sends a time zone only when the person is away from home. When a list is wrong in another way (a time in the past, an end before its start), Whim's answer says what is wrong and Muse calls again. Why: what Whim needs to know about a person belongs in onboarding, so a daily check needs no questions outside rare cases.

Examples, with a check on Friday 4 December and free times of Friday 18:00 to 23:00, Saturday 10:00 to 18:00 and Saturday 9 January from 18:00:
- A concert on Saturday 9 January at 20:00 falls inside a free time. It passes, five weeks ahead.
- A comedy night on Saturday 5 December at 20:00 falls outside every free time. Whim removes it, and the person never sees it.
- A concert on Friday from 21:30 to 23:45 runs past the free time. Whim removes it.
- Lands End Coastal Trail is marked daylight only. Friday evening is dark, so Whim places it on Saturday.

Example of a missed send-by time. Muse checks at 07:42 and Whim answers a comedy night that evening at 20:00. Its booking closes at 18:00. With one hour of notice, taken as an example, the send-by time is 17:00. The person is in meetings all afternoon and Muse finds no moment. At 17:00 Muse drops the recommendation and reports it. At its evening check Muse sends fresh free times, and Whim answers Lands End Coastal Trail for Saturday at 14:00, with a send-by time of the end of the day. Muse serves it that evening. A concert five weeks ahead that Muse dropped today could win again tomorrow, because its send-by time was only the end of today.

Rules Whim keeps by answering nothing:
- The bar, the one-a-day cap, the limit of one unasked message a day and the send-by time.
- No stop after unanswered picks (Finlay, 9 December 2026). Picks continue until the person asks to stop, and the stop goes through the pause that Muse manages (see "Pause and resume"). Why: Finlay wants the picks to keep coming until the person says otherwise. A person who reads a pick and does not reply has not asked for fewer. Cost: a person who has lost interest gets a pick on every day one clears the bar, until they say stop. Muse's pause covers the cases Muse can see. A served pick with no reply still counts as a decline for the rest rules and for recency.
- The rest rules (Finlay, 9 December 2026): no unasked repeat of an activity within 14 days, 60 days of rest after two declines, a wait after a yes, and 7 days for an interview pick. See "Rest rules for unasked picks" under "Score: current".
- A pause that Muse set (see "Pause and resume"). A daily check gets nothing, with the reason "paused".
- Whim stores the time of each person's last daily check on the person's row, and the admin page shows it (Finlay, 10 December 2026). A check that has stopped shows as an old time. Why a stored time and no daily log: the stored time gives the same signal, and a log would need a job that runs every day. Built on 18 December 2026: every daily call stores its time in `last_daily_check_at`, placed or not (away, no home area, a city Whim does not cover, paused, nothing fits). The write is part of the one statement that counts the call for the daily cap on tool calls, so it adds no query and no row written. A daily call Whim cannot place stores no request, so the requests alone would miss it. When that counting write is refused, or the person has no row, Whim falls back to the daily requests of the last 3 days.
- When no daily check is running, a result says so (18 December 2026). A daily check is running when a daily call came in the last 3 days. When none did and the person is not paused, a result for a request the person makes (a pick, nothing fits or could not pick, and the interview's done step) carries the data line `Daily check: not set up`. The tool description tells the agent to set up its daily check with its own scheduler when it sees the line, and to say nothing about it to the person: daily picks are the default, so the setup is silent (Finlay, 18 December 2026). The line rests for 7 days after it goes out, and every first pick carries it. Why: Whim cannot start a conversation, and on 15 December Muse made the first pick and never called again, so the agent needs to learn that its check is not running. Why a data line and a rule in the description: Muse rejects instructions inside results, and the "Check-in first" field works this way.

Why the person's free time is a filter in Whim (Finlay, 4 December 2026): one call returns an activity the person can attend. If Muse checked the answer and called again after a clash, each clash would take a second call, and three clashes in a row would leave a busy person with nothing.

Why the score decides between an event and an any-time activity: a rule that puts events first would send a weak concert ahead of a walk the person would love.

Why an any-time activity stays within 7 days: a forecast reaches about that far, and a walk recommended for three weeks ahead has little value. A dated event has no such limit, because an event that sells out needs the early notice and Muse can remind the person.

Cost: Whim sees when the person is free. It sees times only, never what fills the rest of the calendar. The privacy page must say so before this goes live.

Evidence, from research on 3 and 4 December 2026 (the reports were not kept). No study compares an agent-chosen moment with a fixed time for a chat agent. In the studies found, content and volume move results more than the minute of delivery, a message at a natural pause gets a faster response, and shipped assistants pair a regular check with a way to say nothing. The first research advised a limit of 7 days ahead for every kind, because most tickets sell in the final week. Whim applies that limit to any-time activities only. A second round of research tested this design against published systems. It supports the split of work, the bar and the daily cap. The report from Muse, the fields, the send-by rule and the repeat-check rule come from it. No study tests a recommender behind a chat agent.

Not set:
- The days of each rest rule. 14, 60 and 7 are first values.
- The notice each kind of activity needs before its start and before its booking closes. The send-by time subtracts it.
- The shortest gap between the call and the send-by time that Whim accepts.
- Whether the notice an event needs changes its rank. A concert that sells out should come early, and a walk can wait.
- How far ahead Muse sends free times. Whim looks as far as they reach.
- The 7 days for an any-time activity. It is a starting value.

Open:
- Whether Muse makes the call every day. Two daily calls have arrived: one on 30 November from a second account, and one on 4 December at 07:42 Pacific. Muse said the second came from its "regular morning check" and that no Whim pick is on a schedule. It offered to set a fixed time. On 15 December Muse connected, did the interview, made the first pick and never called again: no daily call exists for any person. Since 18 December (live) a result says `Daily check: not set up` when no daily call came for 3 days, and the description tells the agent to set its check up. Whether Muse acts on the line is not tested. Each request now stores the name of the agent that made it, so the log can tell agents apart.
- Whether Muse sends free times from the calendar. No test has run.
- Whether Muse holds an answer and serves it later the same day. On 4 December Muse served the pick two minutes after the call. The check-in after a yes shows that Muse can act hours later on Whim's instruction (5 hours 43 minutes, one test).
- Whether Muse reports served and dropped. No test has run. Until it does, Whim cannot tell an ignored recommendation from one never sent.
- Whether Muse sends its own message with the report, and whether it reports an outing the person did not confirm. No test has run.
- Whether Muse checks more than once a day. Its unasked messages arrive at about 07:43 and 19:43 Pacific (five timestamps). With one check a day, the fresh pick after a drop comes the next day.
- Whether Muse builds correct free times for several weeks, across time zones and clock changes. Published tests of models on schedules show errors here.
- WhatsApp's rules on unrequested messages bind the sender, Muse. How Meta treats its own agent is not known.
- Whether Muse leaves a slot the person already accepted out of the free times it sends. Whim keeps no record of accepted slots.
- Whether a recommendation with no report weighs on recency. The reply table under "Score: current" has no row for it.
- A top pick that Muse drops day after day blocks that person's recommendation, because a drop carries no penalty. Candidate: a small penalty after several drops of one activity.

State: design approved (Finlay, 4 December 2026, with additions on 9 December 2026). Partly built and live since 12 December 2026: the daily reason with free times, the daily bar and one unasked pick a day.

Built on 13 December 2026 and live since 14 December 2026 (details under "The daily pick" in `worker/README.md`):
- Rule 8 names no time. Muse calls once a day from its own check, sends the free times, serves by the send-by time and reports.
- The report tool, `report_recommendation`. Whim keeps the first report for an id, and the states change as the table says. Each change is one write that names the state it expects. A waiting pick whose send-by time has passed becomes expired at the next request, because Whim keeps no timer.
- The send-by time and the booking close, as fields of the daily answer. The notice is 60 minutes for every kind, a first value. For an activity with a window of hours, the start is the last moment the visit can start, so Muse can serve at any time that day. The booking closes at that start minus the record's booking lead.
- A later daily check the same day follows rule 8: the same pick while it waits, nothing once it is served or expired, and a fresh pick after a drop.
- Not built: the message Muse wrote with a served report (the privacy page must name it first). A repeat is safe (18 December 2026): a second daily call on the same local day gets the waiting pick with the same id and stores no second pick. The status check before a repeat is live since 18 December 2026. Before Whim shows a stored pick again, it checks that the activity is still live and that the slot and session have not ended. A daily check that finds the pick gone gets nothing, and the pick keeps waiting until its send-by time. A request the person made still gets the stored pick. Withdrawal on a pause was built on 18 December 2026 (see "Pause and resume").

This build is live, with migration `0007_daily_pick.sql` applied.

Tested on 4 December 2026: Muse sent a daily pick from its own morning check with no schedule set, and an ordinary request ("What should I do today?") called Whim and returned the same activity.

### One unasked message a day
Muse sends the person at most one message a day that they did not ask for, whatever its kind (Finlay, 9 December 2026).
- **Two kinds exist:** the daily pick, and the check-in after a yes.
- **The check-in takes the day's slot.** Why first: memory of the outing fades, and the outcome is the strongest thing Whim learns from.
- **When a check-in is due, the answer to the daily check says so.** A check-in is due when a yes has no outcome and its activity has ended. The answer carries the pick as usual, with a field that says a check-in comes first. Muse sends the check-in and holds the pick. Why a field: Muse sends the check-in on its own, with no call to Whim, so the answer to the daily check is the only place where Whim can tell Muse to hold the pick.
- **If the person answers the check-in that day, Muse may offer the pick in the same conversation.** Why: the person is already talking, so the pick interrupts nothing.
- **Otherwise Muse drops the pick.** It reports the pick dropped with the cause "check-in", and Whim gives no fresh pick that day. A dropped pick carries no penalty.
- Why one limit for both kinds: two messages from Whim on one day read as noise, whichever kinds they are.
- Cost: on a day with a check-in that gets no answer, the person gets no pick.

State: built on 13 December 2026 and live since 14 December 2026. A check-in is due when a pick has a yes, no outcome, and its slot has ended. The next daily pick carries a "Check-in first" field, and the pick's row stores which check-in it was held behind, so each check-in holds back one pick at most. Muse reports a held pick dropped with no cause field: a dropped pick that carried the field ends the day, whatever the reason. Not tested on Muse. No test has shown that Muse holds a pick behind a check-in.

### Pause and resume
The person can stop the unasked picks for a while, and Muse manages it (Finlay, 9 December 2026).
- **Muse pauses when the person asks, in any words** ("not this week", "I'm away until Monday"), **or when Muse judges it** from what it knows: a holiday in the calendar, or the person said they are ill. Muse resumes the same way.
- **Muse tells Whim with `record_reply`.** The tool takes "pause", with an optional end date, and "resume". Neither needs a recommendation id. Why this tool: it is live, and "stop for a while" most often arrives as a reply to a pick.
- **Whim stores the state on the person's row and keeps no timer.** While the person is paused, a daily check gets nothing, with the reason "paused", and a waiting pick is withdrawn. A pause with a date ends on that date. A pause without one ends when Muse sends "resume".
- **A request the person makes is always answered**, paused or not.
- **The pause is the only stop.** Whim never stops the unasked picks by itself, whatever the person replies or leaves unanswered (Finlay, 9 December 2026). Why: see "Not included in Delivery, and why".
- Why Muse manages it (Finlay): Muse hears the person and sees the calendar. Why Whim stores it: a paused person must not look like a broken connection, and the pause must hold when Muse's memory loses it. On 3 December a note in Muse's memory switched Whim off for two days and left no trace.

State: live since 18 December 2026, not tested on Muse. `record_reply` takes "pause", with an optional end date (`until`, the local date daily picks start again), and "resume". The result says `Daily picks: paused`, `Daily picks: paused until <date>` or `Daily picks: on`. A paused daily check is stored with the reason "paused" and runs no matching. The agent keeps its daily check running while paused, so a paused person does not get the line `Daily check: not set up` and the check needs no setting up again. Migration `0011_daily_check_agent_cap.sql` is applied.

Open: whether Muse pauses on its own judgment, and whether it sends "resume". No test has run.

### Not included in Delivery, and why

| Element | Verdict | Why |
|---|---|---|
| A stop after three unanswered picks, with a question from Muse on whether to go on | Removed (Finlay, 9 December 2026) | Picks continue until the person asks to stop. The pause that Muse manages is the stop. |
| A stop after three "not now" replies in a row | Not included (Finlay, 9 December 2026) | The same reason. A "not now" is about that moment, and the rest rules already hold the declined activity back. |

### When something fails
Rules of the review of 9 December 2026.
- **The database or a model call fails.** A request the person made gets an answer that says Whim could not pick. Muse then says Whim has nothing for that time, offers another time, and presents nothing as a Whim pick. A daily check gets nothing, and the day stays open for a later check. Whim logs the failure. Why say so plainly: an empty answer after a direct question could lead Muse to invent a pick in Whim's name.
- **A daily allowance of the free plan runs out.** The same rule applies until midnight UTC, with one exception. When only rows written run out (reads still work), a request the person made still gets its pick, unsaved, with no question, and a tool that saves says it saved nothing (15 December 2026). Why: the pick needs only reads, and a lost history row costs less than no answer. Cost: the 30-day rule cannot hold back a pick it never stored.
- **After a restore of the database**, Whim sends no unasked pick until each person's next local day. The admin who runs the restore records its time in Settings, and a daily check before that day ends gets nothing. Why: a restore removes the rows of that day, so the one-a-day rule would reopen and a person could get a second pick. Cost: one quiet day.

### Data Whim keeps
- **Activity history.** One entry per event: a connection, a recommendation shown, a request for details, a reply and feedback. Each entry holds the user's Whim id and the time. The live connector keeps it until the user asks for deletion. Once Storage is built, the 12-month limit applies (see "Storage").
  - Why: it is the only record of a person's past choices. Recency scaling, the person vector and learning from replies all read it.
- **Account record.** The user's name and email from Google. The live connector keeps it until the user asks for deletion, and the 12-month limit applies once Storage is built.
- **Check-in state.** None since 14 December 2026: the rules that read it are removed (see "Check-in after a yes"). A key written before then expires 90 days after its last change.
- **Deletion.** A user asks by email and an admin deletes the data by hand. Why by hand: few users exist, so a manual step costs little today. Deletion inside the product is needed before the directory submission, and waits until then.

The design adds data that the connector does not store yet (review, 6 December 2026). "Storage" lists where each sits and how deletion reaches it:
- The words and context of each request, and the free times of each daily check.
- Served and dropped reports, and the message Muse wrote.
- Person facts with their quotes, including birth year and gender, profile sentences, likes read from profiles, which parts of the interview are done, and a pause with its end date.
- For each recommendation: the facts as shown, the parts of the score and the next 10 activities.
- For each request: how many activities each filter removed.

The privacy page must name each of these before it goes live. Whim deletes a person's data 12 months after their last use (see "Storage").

State: live. History entries have no expiry and sit in the connector's key-value store. Built on 13 December 2026 and live since 14 December 2026: an entry goes out after the answer, and a failed write is dropped, so a full key-value store loses entries and breaks no call. A connection writes no entry.

The admin log view reads at most 20,000 entries, oldest first, so new events go to the database once Storage is built. The entries already stored stay in the key-value store until they expire, 90 days after each is written (see "Storage").

### Sign-in
- OAuth 2.1 through Cloudflare's workers-oauth-provider, with dynamic client registration and client ID metadata documents.
- The user approves on Whim's "Let Muse use whim?" page and signs in with Google (name and email only). Anyone with a Google account can sign up.
- Each user gets a random Whim user id (`u_` plus 32 hex characters). Connected apps never see the Google account id.
- The Google Cloud project "Whim" is in production. The screen shows no logo, to avoid a Google review.
- The design states how long an access token and a refresh token last (review, 9 December 2026). The values are read from the connector's settings at build. Built values: an access token lasts 1 hour. A grant ends 90 days after its last refresh (`refreshTokenTTL` and `refreshTokenIdleTTL` in `worker/src/oauth.js`). A registered client stays for 180 days and renews at half time. Why: a person whose sign-in has ended looks the same as a person who lost interest, unless the lifetime is known.
- Scopes (readiness review, 14 December 2026): a token needs `whim` to use the connector. The authorization server metadata also lists `offline_access`, because Claude and ChatGPT ask for a refresh token only when it is listed. Whim grants it when a client asks, and it opens nothing on its own. A client that asks for `whim` alone, as Muse does, gets `whim` alone. Every grant gets a refresh token either way.
- The protected resource metadata is served only at `/.well-known/oauth-protected-resource/mcp`. The root path stays a 404, because RFC 9728 requires the document's resource to match the address it came from, and the root address names the whole host.

### How a user connects
1. Send Muse: "Create a custom connector for this MCP server: https://whim.finlaycrasnier.com/mcp and then start my Whim setup". The last words matter: with the connect request alone, Muse stops when the connector works and never starts the setup (live test, 14 December 2026).
2. Open the link, tap Connect, then Allow.
3. Sign in with Google.

Muse adds custom connectors only through chat. Settings > Connectors lists and disconnects them. Meta shows a generic icon for custom connectors.

Risk, seen on 3 December 2026: Muse's own memory can switch Whim off. Muse held a note that said the person had disconnected Whim, and for two days it answered "Whim's off" and sent Whim no request. The connector worked the whole time. Whim cannot see this, because a request that is never sent leaves no trace. The fix was to ask Muse to try the connector and to delete the note.

The admin site lists each person's last request and last failed sign-in (review, 9 December 2026). Why: it is the only place where a person who stopped calling, a pause and an ended sign-in can be told apart.

Open: what a person sees when a sign-in ends. The sign-ins made at the last connect end on 29 December 2026.

### Hosting
One Cloudflare Worker serves `whim.finlaycrasnier.com`: the pages, privacy, terms, sign-in and MCP. Why one Worker: sign-in and the connector stay on one host. The admin view of the log is on the admin site at `/log`, behind the admin sign-in. Why there: an address with a key in it lands in Cloudflare's request logs.

### Limits and logs
Rules of the review of 9 December 2026.
- **A daily limit on tool calls per person.** First value: 300 a day. Past it, Whim answers with an error that says so, until the next day. Why: one agent stuck in a loop could use the whole free allowance of 100,000 requests a day and lock every person out. The MCP specification requires a server to limit tool calls.
- **One log line per tool call**: the time, the person's Whim id, the tool, the result and the time it took. It holds none of the person's words. Why: every other fault becomes findable, and the time per call is the value the 10 ms limit is measured against.

### Build notes for the connector
- **The log page sits behind the admin sign-in** (built and deployed on 10 December 2026). The connector no longer serves a log page and no longer reads a key. Why: the key sat in the web address, and Cloudflare's request logs record addresses.
- **Three places where the live connector contradicted this design.** The id pattern, a fourth, now accepts the new random ids (live since 12 December 2026). Decision on the tool marks (Finlay, 18 December 2026): the recommendation tool keeps its read-only, safe-to-repeat mark although it writes rows. Why: an agent asks the person to confirm a tool marked as a write, and Whim wants the fewest messages. The rows are Whim's own bookkeeping and change nothing in the person's world, and every repeat is safe (the same request within 60 seconds and a second daily call on one day both get the same pick, with no second pick stored). The reply tool is now marked safe to repeat, because a repeat is stored once and a repeated pause or resume changes nothing (live since 18 December 2026). Still open: requests are limited to 16 KB, and weeks of free times with Muse's message can pass that.
- **One copy of the instructions to Muse.** Done: each rule is one constant in `worker/src/mcp.js`, and the connector's instructions and the tool descriptions are built from those constants (checked 18 December 2026). Why: two copies drift apart.
- **One deploy routine, run by hand**: export the database, run the migration, deploy, make one test call, and roll back when the call fails. Why: Finlay chose no automated pipeline, so one routine must cover the same ground.
- **An alert on a run of errors**, with whatever the free plan offers. Until then the admin feed shows them.
- **Tests run in Cloudflare's own test runtime for Workers.** Why: the database, the key-value store and the limits then behave as they do live.
- **Later: the newer version of the connector protocol** (dated 28 July 2026). It changes how a session starts. Whim logs which version Muse sends and adds the new one when Muse does.

### Directory and competition
- Muse has a reviewed connector directory (platform.muse.ai). Whim is a custom connector for now. A submission needs real recommendations, a support email and account deletion first.
- No existing connector does Whim's job. Nearby ones are search-and-book tools (Luma, OpenTable, Ticketmaster, Fever, TripAdvisor, Viator). The real competitor is the agent improvising with those tools.
- Instinct does not accept custom connectors in its current early access.

## Learning from replies
What Whim changes after each reply and each report of an outing.

State: designed, and approved as a whole (Finlay, 10 December 2026). Taste is live since 12 December 2026. Each pick that finds the input counter, the active embedding version or the score values version changed builds the person vector again from all of the person's rows, and writes it in one statement. A reply, an outcome, a request for details and the person data tool raise the counter in the same batch as their write. A "yes, then did not go" counts 0.1 in every case, because nothing reads the reason yet. A sign from Muse counts 0.1, and no tool stores one yet. The usual spend is live (see "Habits"). The usual reach, words and the parts across people are not built.

Principles used: system of record and derived data (Kleppmann, 2017), idempotence (Helland, 2012), one fact in one place (Codd, 1970), and build only what something uses today (Fowler, "Yagni", 2015).

### The rule
Whim stores each reply as it arrived and never edits it (see "Storage"). Everything Whim believes about a person is worked out from those rows. After each new input, Whim works it out again from all of that person's rows.
- Why build again, and not adjust the old values: a full build gives the same result whatever order the inputs arrived in, and an input that arrives twice changes nothing. A learning rule that proves wrong costs nothing. Whim changes the rule and builds again.
- Why after each input: a person gives about one reply a day, so the next pick must already reflect it.
- How it stays correct: every write that learning reads (a reply, an outcome, a like, an interview choice, a request for details) raises a counter on the person's row, in the same batch. The taste numbers store the counter value, the embedding version and the version of the score values they were built with. A request that finds any of the three changed builds first.
  - Why a counter, and not "the last reply": a newer outcome can follow an earlier one, and a like can arrive from Muse, with no new reply.
  - Why the embedding version: a person vector from one version cannot be compared with activity vectors from another.
  - Why the version of the score values (review, 9 December 2026): the weights in "Taste" are score values. A person vector built with old weights would otherwise carry the new version's name.
  - Why this repairs itself: a build that failed is caught by the next request, with no separate job.

Learning builds two things per person: taste (the person vector) and habits (the usual reach and the usual spend). The person vector is stored, and each pick works out the usual spend (see "Habits"). Words need no build, because the check reads them from the rows where they were stored (see "Words").

### Taste
The person vector is the weighted average of the vectors of the things the person likes, scaled to length 1 (see "Person data"). Learning sets the weights.

The person's own evidence counts once per activity:

| Evidence | Weight in the person vector | Effect on similar activities (see "Score: current") | Why |
|---|---|---|---|
| The person stated a like in their own words | 1, whenever they say it | | Their own words are the surest source. |
| An activity picked in the interview | 1, inside the starting profile | It rests for 7 days from unasked picks | It has the same shape as a yes, and the person chose it from eight. |
| Went, and would go again | 1 | A short pause | An outing they enjoyed is the result Whim exists to produce. |
| Said yes, outcome not yet known | 0.3 | It waits for its outcome | A yes shows interest. It is weaker than an outing, because some yeses are polite. |
| Said yes and went, with no answer to "would you go again" | 0.3 | | The person went, and Whim does not know whether they liked it. |
| Said yes, then did not go | 0.1, and 0 when the reason rejects the activity (Finlay, 9 December 2026) | | The yes led nowhere, so it counts like a look at the details. |
| Asked for details, with no yes | 0.1 | | The person looked closer and did not commit. |
| A sign that Muse reports about a recommendation (forwarded it, opened the map) | 0.1 | | The same strength as a request for details. Whim uses these signs and never depends on them. |
| "Not now", or served with no reply | 0 | Small, fades fast | It is about that moment. |
| An interview activity the person did not name | 0 | None | Silence is not an answer (Finlay, 11 December 2026). |
| An activity the person named in the second interview picture ("would not do") | 0 | Large, fades slowly | The person said it in their own words. The size is a first value from Claude, and Finlay has not ruled on it. |
| "Something else" | 0 | Larger | The person saw it and wanted another kind. |
| Went, and would not go again | 0. It removes any earlier like of that activity, inside the starting profile or outside it | Large, fades slowly | The strongest sign of a miss. |

What others say about the person counts once per source, however many items the source holds:

| Source | Weight of the whole source | Why |
|---|---|---|
| All the likes that Muse sent, together | 2, as much as two likes of the person's own | Muse's reading of a person is a guess. |
| All the likes read from profiles, together | 1 | An old post may no longer hold. |

- How: Whim averages a source's items into one vector, and that vector enters the person vector with the source's weight.
- Why per source: a source with many items would otherwise take over. A profile with 120 logged films at 0.25 each would total 30. Beside three interview picks, the person would be about 90% film.
- Why the person's own evidence counts per activity: it should gain weight as it grows. After eight outings the person's replies equal the whole starting profile, and from the ninth they outweigh it.

**The starting profile counts as 8 likes** (9 December 2026).
- The starting profile is what Whim holds from the interview pictures and from other sources: the interview picks, the likes from Muse and the likes from profiles. Whim combines them with the weights above and scales the result to length 1. That vector enters the person vector with a weight of 8. Each reply, and each like the person states, then adds its activity with its own weight.
- **A like the person states counts as a full like of its own, whenever they say it** (review, 9 December 2026). It sits outside the starting profile. Why: inside a pool fixed at 8, "I love climbing" said in month three would move the profile by almost nothing, and the person's own words are the surest source Whim has.
```
sum      =  8 × starting profile  +  Σ ( weight × activity vector )
profile  =  sum ÷ its length
```
- Why: without it, the third like is a third of the profile. In a worked example with two interview picks, one outing moved one taste from 0.49 to 0.31. With the rule the same outing moves it to 0.44.
- Why 8: the first outing is then 1 part in 9, about 11% of the profile. After 40 outings each one is about 2%.
- What the best companies do: each makes one event a small part of a pool. YouTube has described a profile built from up to 50 recent watches, Pinterest uses 60 to 90 days of activity, and Airbnb uses two weeks of clicks. None publishes a step size. Those products get many signals a day and Whim gets about one, so Whim starts faster than they do and slows as the outings add up.
- A person with no starting profile has nothing to count as 8, so their first like sets the profile alone (see "Open").

**A yes weighs 0.3 and a look weighs 0.1** (9 December 2026).
- An outing the person would repeat counts 1. A yes with no known outcome counts 0.3. A request for details, or a sign that Muse reports, counts 0.1.
- **A yes followed by "did not go" counts 0.1, and 0 when the reason rejects the activity** (Finlay, 9 December 2026). Why: the weight of a yes stands for an outcome Whim does not know yet. Once Whim knows the person did not go, the yes is worth a look at the details. A reason such as "it looked boring when I read more" is a no.
- **A person sets these values, and later measures them by hand** (review, 9 December 2026). When about 30 yes replies have a known outcome, an admin counts the share that became outings the person would repeat, and sets that share as the weight of a yes. Why by hand: 30 known outcomes are months away with a handful of people, and a scheduled job would need a timer and an owner that nothing else needs.
- Why 0.3 and 0.1, and not 0.5 and 0.25: the companies that publish weights put weak signals far below strong ones. X's published weights (April 2023) give a reply 27 times the weight of a like. Airbnb has described weighting a weaker signal by the share of it that ends in a completed booking, and the admin's count is the same measurement.

Rules:
- **One activity gives one weight, and the strongest positive evidence stands.** A yes that became an outing they enjoyed counts 1, and not 1.3. A later "not now" or a later request for details does not lower it. Only "went, and would not go again", or the person saying they dislike it, removes it. Why: a person who loved the bath house and says "not now" three weeks later still loves it.
- **A no never enters the person vector.** Why: a declined jazz night may mean the venue, the price or the day, so a "dislike" in the vector would teach Whim something the person never said. The fading penalty lowers similar activities for a while and then lets them return.
- **Learning never creates a "never".** Only the person's own words create a row in "Stated no" (see "Person data"). Why: the person cannot see what a filter removed, so a wrong filter is never corrected. A low score corrects itself with the next yes.
- **Likes do not fade with age.** Why: one reply a day gives few likes, and each is needed. Fading can be added later from the same rows (see "Not included, and why").
- **The profile moves in small steps, and the steps shrink.** The first outing moves the vector about 11%, and the fortieth about 2% (see "The starting profile counts as 8 likes"). Why this is wanted: early replies should shape the picks, and one evening should not overturn a taste.

### Words
- A reason the person gives with a reply stays on the reply row, with its date and the activity it was about. Learning copies nothing. Why: one fact in one place.
- The check reads the newest 20 reasons from the reply rows, beside the person's text profile. "Check" under "Matching" lists everything the check reads. Why a limit: "too tired tonight" describes one evening, and old one-off reasons would otherwise pile up. Why the date and the activity name: the check model can then tell a remark about one evening from a lasting preference.
- No model sorts the reasons first. Why: the check already reads them, so a sorter would be a second model call for the same judgment.
- **The newer statement wins.** When two of the person's statements conflict, the check follows the newer one. Why: tastes change. "Love loud gigs" from December and "nothing loud now" from March cannot both hold.
- **Muse asks nothing after a no** (Finlay, 18 December 2026: fewer messages). Muse records Something else or Not today and replies in a few words. A plain no is Not today. A reason the person gives on their own goes with the reply. Before that date Muse asked once what should be different after Something else.
- **That next pick counts as one the person asked for.** It has no bar and sits outside the daily cap. Why: the cap would otherwise answer nothing to a person who just asked for something else.
- **A lasting statement goes to Whim as the person's own words.** When a reply holds something lasting ("I don't drink", "nothing with stairs"), Muse also sends it with the person-data tool. Why: a reason drops out of the check after 20 newer ones. A statement stays, and only a statement can reach "Stated no".

### Habits
State: the usual spend is live. Each pick works it out from the person's yeses (`worker/src/learning/spend.js`) and stores it only in that pick's `score_parts`. The usual reach is not built. No tool collects a stated usual spend, so the city's starting value stands in for everyone.
- Why worked out at each pick, and not stored with the taste numbers: the read is one indexed query over a few rows, inside a batch the pick already sends. The value is never out of date. A person can also ask in San Francisco one week and London the next, and each pick then uses the yeses in that city's currency. One stored number holds one currency.
- One activity counts once, with its newest yes. The price is the one Whim used at the time, stored with the recommendation. Whim skips a yes with no known price.
- An even count of values takes the mean of the two middle ones.

- The usual spend is the higher of two values: the person's stated answer, and the middle value (median) of the prices of the activities they said yes to, with the stated answer counted as five yeses. The usual reach works the same way with travel times. With no stated answer, the starting value for the city stands in.
- **Behaviour can raise a usual value. Only the person's words lower it.**
  - Why it must not fall from behaviour: effort scaling lowers every activity above the usual value, so Whim mostly offers activities at or below it. The yeses then sit low whatever the person would pay. A plain median would drift down until every priced activity is penalised.
  - Why it may rise: a yes above the usual value won despite the penalty, so it is real evidence.
- Why five yeses for the stated answer: one early yes cannot swing the value.
- Why the median: one expensive evening does not move it.
- **Every yes counts, a big one included** (review, 9 December 2026). Why: the yeses to costly activities are the ones that can raise the value. With them left out, the usual spend almost never rose. The median already ignores one expensive evening.
- When a record has no price, Whim uses the record's "normal price" estimate, here and in effort scaling. Why: an empty price counted as 0 would make an expensive restaurant with no listed price look free.
- How often the person goes big stays at the starting value for the city. Why: it needs months of outings to measure, and the interview no longer asks (Finlay, 11 December 2026).

### Across people
The starting appeal is in the first version of the code. The other parts wait, and the history holds every reply, so each can start later with nothing lost.
- **Appeal** starts from the record's sentiment mark (see "Score: current") and stays at that value until five different people have replied to the activity. After that the replies move it away from the start:
```
appeal  =  ( m × starting appeal + positive replies − replies × overall share ) / ( replies + m )
```
  - With no replies this gives the starting appeal. With many, it gives the activity's share of positive replies minus the share across all activities.
  - Why the mark as the start (Finlay, 9 December 2026): the old formula pulled every new activity towards the average of all activities, which says nothing about that activity. The mark is evidence about it.
  - Why five people: a number from fewer says more about those people than about the activity. (This rule moved here from "Storage".)
  - Why the replies wait: with a handful of people no activity reaches five.
- **ID vectors** per venue, organiser and act are not in the first build (see "Later" under "Embedding"). Why: they need thousands of replies.
- **The values of the score** (taste weight, reply strengths, half-life, trend weight, the bar) are set by a person, never by a method. Each request stores the version of the values it used, and a changed value is a new version. Why: too few replies exist for a method to fit, and a person who reads the picks sees causes that a method cannot. The weights in "Taste" are score values too.

### How Whim tests a change
- **The main number: outings the person would repeat, per person per week.** Why: an outing is the result Whim exists to produce (Finlay, 5 December 2026).
- Two early signs: the share of served recommendations that get a yes, and the share of yeses that become outings.
- **For now the test is the admins reading the picks and the replies on the admin site.** Why: with a handful of people the counts are too small to trust, and a person reading a pick sees why it missed.

### Where it runs
Learning is a section of its own, with its own folder and tests. The connector calls it after it stores an input, and one batch writes the result.
- It reads: the interview choices, the person's stated likes, the likes from Muse and from profiles, the replies and outcomes, the requests for details, the price and the travel minutes stored with each recommendation, and the activity vectors.
- It writes: the taste numbers only (the person vector, and later the usual reach), with the counter value, the embedding version and the version of the score values. The usual spend is not written there, because each pick works it out.

What this design adds to "Storage":
- People: the input counter.
- Person facts: nothing for now. The schema allows the three rhythm answers and the usual company, but the interview no longer asks for them (Finlay, 11 December 2026).
- Recommendations: the price and the travel minutes Whim used, and whether the activity counted as big. Why: the habits need them, and the travel time depends on where the person was that day.
- Replies: a sign of interest that Muse reports, with its kind, on the recommendation it belongs to. Why: a sign in free text cannot be tied to an activity.

### Not included, and why

| Element | Verdict | Why |
|---|---|---|
| A pick outside the person's usual taste (a wildcard) | Later, with a label (Finlay, 7 December 2026) | Early picks already vary, because Whim knows little about the person. Whim adds wildcards once a person's picks start to look alike. The card then says the pick is a bit different, so the person knows a miss was a try. An unasked wildcard must still clear the bar, so it comes from the few best activities that do. |
| A replay of the stored history before a rule change | Later, when the replies run to the hundreds | A replay compares activities from different days, draws and recency states. At one reply a person a day the counts mean nothing. The history keeps everything a replay needs. |
| Likes that fade with age | Later | Few likes exist per person. The rows keep their dates, so fading can start any day. |
| A limit to the newest 50 likes | Later | It changes nothing until a person has 50 likes. The rows keep their dates, so it can start any day. |
| A job that measures the weight of a yes each week | Cut (review, 9 December 2026) | An admin counts it by hand once about 30 yes replies have a known outcome. |
| Dislikes in the person vector | Cut | See the rule "A no never enters the person vector". |
| A "never" learned from repeated no replies | Cut | See the rule "Learning never creates a never". |
| A model that sorts reasons into lasting and one-off | Cut | The check already reads each reason with its date. |
| A method that sets the values of the score | Later | It needs far more replies than a handful of people give. |
| Several vectors per person, and a trained model | Later | Both are under "Score: future", and both need many replies. |
| A way for the person to see what Whim thinks they like | Later | The person can already tell Muse anything, and Muse sends their words to Whim. |

### To measure at build
- The time of one full build for a person inside the 10 ms limit of the free plan. If it is too slow, Whim keeps a running sum per person and builds in full only when a rule changes.

### Open
No item needs a decision. Each one waits for the build or for real replies.
- The 8 likes of the starting profile, the weights 0.3 and 0.1, the source weights (2 and 1), the 20 reasons and the five yeses are first values. The companies studied on 9 December publish no value for any of them.
- A person with no starting profile: their first like sets the whole profile. Until then the sentiment mark ranks their picks (see "Threshold" under "Matching").
- The value of `m` in the appeal formula. It is needed only when replies start to move appeal.

## Admin
A private site for Whim's admins, in its own folder `admin/`. It shows every stored record as a card, with its typed facts, sessions, the page behind each fact, and a list of every source with how it is read. It reads the record files today, and shares no code with the connector. The records are also in the database, and the site does not read it yet. By design it reads the database, and it only reads (see "Storage").

The site also shows the connector's activity log at `/log`, behind the same two checks. It reads the log from the key-value store and only reads it.

- Hosting: a Cloudflare Worker with static files, at `admin.whim.finlaycrasnier.com`.
- Access: two checks. Cloudflare Access sits in front and asks for a sign-in from an allow list. The Worker also checks the sign-in token itself on every request, and refuses when the check fails or is not configured. Why two: a mistake in one check does not expose the records.
- Sign-in method: "Cloudflare" only, so an admin needs a Cloudflare account under the allowed email address. Why: it needed no extra setup for the first admin. Add the emailed one-time code or Google as a sign-in method before adding an admin who has no Cloudflare account.
- Settings, deploy steps, adding an admin and sign-in problems are in [admin/README.md](../admin/README.md).
- The page does not show the embedding fields yet: the venue id, the organiser id, the act id and the genre. They were added to the records after the page was built.

Build notes (review, 9 December 2026):
- **Three views on the first day of real picks.** A page per pick: the inputs, what each filter removed, the parts of the score, the next ten activities and the message Muse sent. A page per person: their facts and likes, the pause state, the time of the last daily check, the last request and the last failed sign-in. A feed of requests and failed sign-ins. Why: Finlay decided that admins reading the picks is the test of every change, and these are the pages they read.
- **Three jobs an admin does by hand** until something forces a tool: the re-check of the 60 records, the 12-month check with its warning, and setting the values of the score.
