# Collector

The automatic collector: a second Cloudflare Worker, `whim-collector`, that reads event sources for San Francisco, the Watford area and London each day, turns new events into activity records and adds them to the database the connector (`../worker/`) picks from. The plan is `../planning/collector-plan.md`, approved by Finlay on 13 December 2026.

State: live since 14 December 2026.

It runs on Cloudflare's free Workers plan only. Nothing in it can bill: the code counts what it uses and stops at its own daily caps, below each free limit. When a limit bites, the collector does less that day, and the records it already added stay live until their dates pass. No step needs Finlay's Mac.

## How it works

1. **The 10:00 UTC timer** (2 am in San Francisco, 10 am in the UK in winter) starts a run for each source that is due, writes one job row per start page in D1 and sends one queue message per job. Starting the sources costs 7 D1 queries however many are due, because the sources, runs and pages go in as set statements (`json_each`); the free plan allows 50 queries an invocation. The due sources start in turns: the cities take turns, and in each turn a source never started goes first, then the one that has waited longest. When the queue cap leaves room for only some jobs, each city sends some of its pages. Before that it closes every run that is a day old (see Runs). After it, it sends again the page jobs a cap or a second wait stopped or whose message expired, and runs the clean-up. Last, when the night left neurons and the run has D1 queries left, it prepares the queue and sends model jobs as the 00:30 timer does (see The queue of ready records).
2. **The queue consumer** runs one job per message, so each run stays inside the free plan's 10 ms of CPU. A page job reads one page under the fetch rules, parses it with plain code, checks each fact's quote against the page, and stages new or changed items. A big page is read in parts of 25 items, with the page kept in `collector_pages` for the later parts. When a run's last job ends, the run check compares the run with the source's last good one. A run that passes makes its staged records ready. A run that fails holds the source. A run whose last jobs cannot finish closes when it is a day old (see Runs).
3. **The 00:30 UTC timer**, just after the free allowances reset, closes every run that is a day old, sends again the page jobs left waiting, merges copies of repeating events, prepares the queue and applies changes to records already live, then sends model jobs for ready records within the neuron and queue caps, shared fairly between the cities (see The queue of ready records), and card jobs within the browser and KV write caps. It writes the status line about the day that ended, and sends the alert email when something new is seriously broken (see Alerts).
4. **A model job** takes one ready record: future sessions and a place, the keep-or-skip rules, the merge check against stored activities, the map location and the area it falls in, then the texts (written by GLM-4.7-Flash and checked by Gemma 4, or the source's own sentence when the record has only a title), the vector (Qwen3-Embedding 0.6B, the active version), the sentiment mark, and one batch that makes the record live with its sessions, vector and scene card.
5. **A card job** reads one photo under the fetch rules, lays out its credit, the title, one line, the place, when, cost, time and age limit with it, and has Browser Rendering take a 1080 by 1080 JPEG. The card goes to the `CARDS` key-value store and the connector shows it (see Card photos).

Every write is keyed, so a message that arrives twice changes nothing. Each job costs one queue message, and a job that has to wait costs at most one more (see Sending). A job that fails three times is listed in `collector_failed_jobs`. A job that starts 12 times without finishing (for example, stopped by the platform for its CPU time) also ends as failed.

## The texts and their length

The write model gives the rewrite as five parts and the profile as four, one sentence each, and the collector joins them. The rules are those of `../collecting/briefs/REWRITE.md`: a rewrite of 40 to 80 words, a profile of 30 to 60 words, positive wording, and none of the banned words (negations, dates, times, prices, booking words, age rules, dashes). No text, the description included, may hold a web address, an email address or a phone number.

- **Only a title.** A model asked to describe a title invents the rest. When a record has no text but its title, and its source has a sentence of its own (`about` in the register), that sentence is the description, word for word. The rewrite and the profile come from the hand-written texts in `src/source-line.js`, one pair for each kind of listing. The title still leads the text that is embedded. No model writes or checks anything, so the record costs only its vector and reserves 1 neuron. Its mark is `collector:source-line`. This also covers records that were waiting before their source had a sentence. A title-only record of any other source (Presidio) goes to the models. A source can also say that its own text never describes the event (`aboutAlways` in the register). Alamo Drafthouse does: its feed gives a film's tagline and rating, and a model reads the tagline as what happens. Its sentence is used whatever the record says, including for records that were waiting with the tagline as their description.
- **An open listing with only a title.** A record from an open listing site (Eventbrite, rank 0) whose description is empty or repeats the title is held as "the source does not say what it is" before any model call. Given only a title, the write model invents the event and the check passes it.
- **It says what it is.** The description must open with the kind of thing the event is, and the models may not guess it. When a source has a sentence, the models see it as `listing`. The check model also answers `clear`: would a stranger who reads only the title and the description know what the event is and what they would do there? When the answer whose texts are used says no, the record is held with the reason "the source does not say what it is". Written texts take the verdict of the latest check. An answer without `clear` counts as yes.
- **First answer passes.** No fix pass runs. The record goes to the check.
- **First answer breaks a rule.** One fix pass runs, at most one a record. The model gets the source, its own last answer and a note for each broken rule. For a short text the note gives the word count of each short part and asks it to lengthen only those. The model sends back only the parts it changes, so the call stays cheap, and the collector puts them into the last answer. Parts that were long enough stay word for word.
- **The check.** The check model reads every record that the write model wrote. Its texts go live, marked `collector:checked`, when they keep every rule. When they break one, the check runs once more, on the checked texts, with each broken rule named. This second call costs about 15 neurons. A second call that fails leaves the first answer in place.
- **A little short.** When neither check answer keeps every rule, a checked rewrite of 30 to 39 words or profile of 24 to 29 words goes live, marked `collector:checked-short`. The second answer comes first. The floor keeps every part (five parts of 6 words, four parts of 6 words), so each aspect is still covered.
- **No checked text passes.** A venue's or a curated listing's texts then go live as written, marked `collector:written` (or `collector:written-short` at the floor). This also applies when the check model gives no usable answer. An open listing's texts (Eventbrite, rank 0) never go live unchecked: the try fails and runs again. When Workers AI itself fails on the second call, the job waits and uses up no try. The mark is in `activity_vectors.read_by`, so these records can be found and written again later.
- **Far too short.** When the written texts and each check answer are below the floor, with nothing else wrong, the record is held: the staging row gets the state `held` and a note such as `texts too short after the fix pass: rewrite has 25 words, needs 40 to 80 (the floor is 30)`. The job ends without a retry, because another try writes the same short text. The night's status line counts it among the held records.
- **Any other broken rule** (a banned word, a text over its maximum, a missing text) that leaves no text to use is tried again after a wait, up to three tries, and then listed as failed. The floor never relaxes these rules.

## Cities

One design serves every city. Each source in `src/sources.js` names its `city`; the city's zone, centre, cover and currency come from the connector's city list (`../worker/src/cities.js`), and `src/areas.js` adds what only the collector needs: the area in words for the prompts, the address patterns of its towns and postcodes, and the place search's bounds. A new city is one entry in each; a new source is one register entry.

- **Time and money.** Dates and times follow the source city's zone, by plain arithmetic (the US and UK summer-time rules; a test checks both against Intl over two years). A time with no offset is the city's local time. Prices read `$`, `USD`, `£` and `GBP`; a JSON-LD offer counts only in the city's currency.
- **Area.** A listing drops items whose map point, or else address, is outside the source city's area (San Francisco keeps its city box). A record goes live in the area its map point falls in (`cityNear`): a London listing's event in Harrow goes live under Watford, and one outside every area is skipped and counted as "outside every area". The merge check looks in the source's area and the areas whose cover meets it.
- **Place search.** OpenStreetMap's search is bounded to the city's box (or the square around its cover) and country, and a hit outside the cover counts as none. The query adds the area's town only when the text names no town and no postcode of an area in that country, so a St Albans address is never searched with "Watford". The first query is the place's name and address. The search finds nothing when a name it does not know is joined to a good address, so when the first query finds no place the collector asks one more. If the address has a house number, the second query is the address alone. Otherwise it is the name without a leading "The", and it takes a hit only when the hit's own name matches the place's name: in lower case, with no accents, punctuation or leading "the", every word of the place's name (less the area's town) is in the hit's name, or every word of a hit's name of two words or more is in the place's name. So "The Independent" refuses a car wash. Either second query refuses a city, town, suburb, postcode, road or boundary. A refused hit counts as no place, because a held record is better than a wrong point. Both add the area's town by the rule above. There is no second query when it would repeat the first, or when the name is a placeholder such as TBA, TBC, "Multiple venues", "Various" or "All over ...". When neither query finds a UK place, the collector searches the full postcode in its address and takes only a hit for that same postcode. A UK postcode covers about 15 homes, so its middle is close enough for travel times. Each later request waits for the search's pause, so the job comes back for it and does not ask the earlier ones again. The collector caches each query's answer for its area. A record whose first miss is already cached goes straight to the second query. The collector holds a record as "not on the map" when each query it has for the place has answered with no place. A search that fails (a timeout, a 500, a broken answer) uses up no try (see A busy site for longer under Sending). When the search site is blocked, the job waits in D1 at no queue cost.
- **Model share.** The neuron cap (about 265 new records a day) is shared: each city gets an equal part of the night's model jobs, and what one city cannot use goes to the others the same night. The jobs go out in turns, one city after another. See The queue of ready records for the order within a city.
- **Normal reach and price.** `BASELINES` in `src/facts.js` holds each city's medians per kind, from its collected records, which are not in this repo.

## The queue of ready records

The steps are in `src/repeats.js`, `applyUpdates` (`src/golive.js`) and `modelSlice` (`src/timer.js`). Each is one set statement or one batch, so the number of D1 queries does not grow with the records, sources or cities.

1. **Merge the copies already live** (night only). Activities that items of one `recurring` source own, with the same title, place and city, become one. The kept one is a hand-made activity when there is one, else a copy already recommended to someone, else the oldest. The copies stay in the table with `merged_into_id` set to the kept one, always in one step. Their sessions, items and staged records move to the kept one, and their card rows go.
2. **Join repeat dates.** A `recurring` source gives each date of a repeating event its own item. A ready record of such a source joins the stored activity with its title, place name and city: the source's own first, else a hand-made one. It adds its sessions as a non-owner and costs no model job.
3. **Retire.** A ready record with no usable coming session (over, cancelled, sold out or postponed) is skipped with the reason "no usable coming session".
4. **Apply the updates** to stored activities (see Which item may change a record).
5. **The slice.** Each city gets its share of model jobs. Within a city the soonest usable start goes first. Events that start within 24 hours go after the others, and events under way go last. Of the records with one source, title and place, one goes; the others join its activity on the next pass. A record whose job is on its way is left out, and its neurons count as used, so the 10:00 slice never sends a record twice.

A fault in steps 1 to 4 is logged, shows as `failed: ...` in the timer's output, and does not stop the later steps. A model job that fails for good sets its staged record to `failed`.

A skipped record comes back when its source changes it and the skip was for "no future session", "no usable coming session" or "outside every area". Other skips stay.

**D1 rows.** Steps 1 to 3 have a budget of rows written for each run (`CATCH_UP` in `src/timer.js`), so a long queue clears over several nights. On a day that reads sources they add at most 1,900 rows, and on another day at most 13,300. Measured on 21 December 2026 on a local D1 with about 6,100 activities and 8,000 staged records: a night wrote 3,600 rows on a day that reads sources and 11,800 on the other (the first night), and a run read 60,000 to 145,000 rows.

## Sources

| Source | Read how | Every |
|---|---|---|
| 19hz.info Bay Area listing | HTML table, in parts | day |
| The List (foopee.com) | HTML week pages | day |
| Presidio, JCCSF, Fort Mason, Gardens of Golden Gate Park, SF City Guides | The Events Calendar JSON feeds | week |
| SF Zen Center | The Events Calendar JSON feed; the feed has no venues, so the place comes from the title or description (see below) | week |
| SF Giants home games | MLB schedule JSON | week |
| Alamo Drafthouse New Mission | schedule JSON | day |
| SF Sketchfest | iCal feed | week |
| Eventbrite, San Francisco | listing pages, then event pages (JSON-LD) | day |
| sf.funcheap.com | day pages, then post pages | day |
| SF Public Library | event pages | week |
| DNA Lounge | iCal feed | day |
| Cafe du Nord, 1015 Folsom | listing, then show pages (JSON-LD) | week |
| The Independent, August Hall, Brick and Mortar, Neck of the Woods, Bimbo's 365 Club | the venue's list pages, then event pages (ticketing plugin HTML, see below) | week |
| The Castro Theatre, Bill Graham Civic Auditorium | the home page, one card for each show | week |
| Roxie Theater | the calendar page, one page for every screening | week |
| Great American Music Hall | the calendar page (ticket seller's widget, next two weeks) | week |
| Biscuits and Blues | listing, then show pages (JSON-LD), shows that have not passed | week |
| London: Eventbrite (20 pages) | listing pages, then event pages (JSON-LD) | day |
| London: Thames21 | The Events Calendar JSON feed | day |
| London: Vortex Jazz Club | iCal feed | day |
| London: Conway Hall | listing JSON-LD | day |
| London: Arcola Theatre, British Library (3 listing pages) | listing links, then event pages (JSON-LD) | day |
| London: OVO Arena Wembley | listing JSON-LD | week |
| Watford area: Eventbrite (Watford, St Albans, Harrow, Hemel Hempstead, Borehamwood, Rickmansworth, 3 pages each) | listing pages, then event pages | day |
| Watford area: The Horn, The Radlett Centre | listing links, then event pages (JSON-LD) | day |
| Watford area: Harrow Arts Centre, Headstone Manor | listing links, then event pages (lenient JSON-LD) | week |

Every parser's items pass one shared step (`tidyItems` in `src/parse/common.js`): a title that ends in a season ticket, gift card, gift voucher or membership (a year may follow), or starts with a donation, is left out, a closing notice or a private hire ("Closed for a Private Event", "Christmas closure") is left out, an event that is off ("No Dharma Talk 12/27", "not meeting 12/24") is left out, and a title loses a trailing " - <place>" or " | <place>" that is its own place's name. This applies to San Francisco's sources too, a deliberate change: the place shows separately. The same step does two more things:

- **Marks.** A title marked cancelled, postponed or sold out ("Canceled: X", "X (SOLD OUT)", "X - Postponed", "*CANCELLED* X") loses the mark, and the item's sessions take that status. The same word inside a normal title ("The Cancelled Debate") is no mark. A mark never changes an item's key, so the stored record is the one that changes. In small letters an exclamation mark after the word is part of a name ("Cancelled! The Musical"). On The List each band's mark is read on its own: a support act marked cancelled is left out, and the show takes a mark only from its first band or from after the last one.
- **The source's own sentence.** A register entry may carry `about`, a sentence that says what its events are. It becomes the description of an item whose page gives none (see The texts and their length). `about` can be a function of the item: the Castro's sentence depends on the card's category, and a category that names no kind has none. The sentence is Whim's text, so an item's fingerprint counts it as no description, and adding or changing one does not stage the source's items again. A source may also carry `price`, what all its events cost, used when the page gives none. San Francisco City Guides has one: its tours are free and take donations. The evidence then names the register and holds no quote.

An event open on several days (an exhibition) gives one day session for each day from today to its last day, at most 60 (`daySessions`). In JSON-LD this holds for an all-day span and for a timed `ExhibitionEvent` or `Festival`; any other timed span over several days (a weekly course from its first date to its last) keeps its first date. Its fingerprint takes the first and last day in place of the sessions, so it is written again only when it changes, or every 30 days while more than 60 days are left. A timed event that ends within 24 hours of its start is one session, and so is every timed event on Eventbrite, where a series can span months with few dates. Harrow Arts Centre lists an exhibition as one event with no end for every calendar day, weekends and midnight starts included, although the gallery is shut then. Its register entry sets `falseDailyRuns`, so an item with that shape is left out (`falseDailyRun` in `src/extract.js`). The item keeps a skipped staging row, so the last few days of the run do not go live once too few dates are left to tell. The Events Calendar parser reads a feed whose local and UTC times are equal as local time, unless the city is on UTC at that moment (Fort Mason labels its local times as UTC). A San Francisco library programme whose page names an audience is skipped when none of it is adults, seniors, families, everyone or all ages (`keepOrSkip` in `src/kind.js`). The same rules skip a title with an age range that ends under 18 ("7-9yrs", "ages 5-11"). They need an age word next to the range, so a time or a date does not count. They also skip a recovery meeting ("in recovery", "11th Step") as a support group. Extraction drops a price below zero or above 10,000, a date the calendar does not have, and a link that is not http or https.

On an event page, Events with the same name become one item with many sessions, and on a listing page rows with the same link and name (each night of a run) become one item, and an Event's `subEvent` list gives its sessions. A collected record's public id starts with its area's prefix: `sfc` for San Francisco (the ids already live), `wfc` for the Watford area and `ldnc` for London.

`src/sources.js` holds the register. `test/parse.test.js`, `test/cities.test.js` and `test/sf-venues.test.js` check every parser on the made-up pages in `test/fixtures/` (see Run the tests). The UK sources were read once through `fetch.py` on 15 December 2026, and their made-up pages follow that read. They have run in the Worker since 15 December 2026.

SF Zen Center's feed leaves every event's venue empty, so the parser reads the place from the event itself (`placeRules` in the register). A title with "CC" or "City Center" is at City Center, 300 Page St. A description that names 300 or 310 Page Street counts too, unless the title says the event is online. Online events, events at Green Gulch Farm (outside the city) and events with no sign of a place are left out. The site's robots.txt sets a crawl delay of 10 seconds, which the fetch rules follow. A run on 16 December ended at 0% of items filled because of the empty venues. On 18 December the same feed gave 18 City Center events out of the first 50.

The British Library source read its RSS feed until 19 December 2026. That day the feed gave 49 items, each with an empty `<link>` and `<guid>`, so the run found no event links and the source was held. Its robots.txt allows the listing and the event pages. A plain request from a Mac read the sitemap, the listing and two event pages once each, all with HTTP 200 and no bot check. The listing of upcoming events (`https://events.bl.uk/`, then `?page=2` and `?page=3`, 9 events a page) links each event page, and each event page carries a JSON-LD `Event` with its start and place. The source now reads those three listing pages and the event pages, with the parsers it had. The collector's date checks drop past sessions. The sitemap lists about 221 event pages, past ones among them, with no date to tell them apart, so the source does not read it. The next good run sets the source back to collected.

Luma was removed on 18 December 2026. Its public listing (`api.lu.ma/discover/get-paginated-events`) answered the Worker with HTTP 403, so the collector's fetch rules block the site. A plain request with the collector's user agent from an ordinary network got HTTP 200, and robots.txt on `lu.ma`, `luma.com` and `api.lu.ma` does not disallow the path. So the refusal most likely depends on where the Worker's requests come from, not on the request. Whim does not change its user agent, headers or route to get past a block, and no other Luma route could be tested from the Worker. The source, its parser and its test page are gone. The collector's D1 database may still hold a `luma` row in `collector_sources`, and older records and items from `luma`. The live database held no `luma` records, items or activities on 18 December, only one failed run, so nothing depends on them; the nightly status line leaves out sources that are no longer in the register. A source that owns live records must not be removed from the register until its records are handed over or removed, because rank and clean-up read the register. To try Luma again, restore the `luma` parser and register entry from the git history before 18 December 2026 and check that the Worker gets a 200.

Chase Center and Kilowatt were removed on 21 December 2026. Both went live on 19 December as browser sources, with parsers proven only on pages fetched from a Mac. In the Worker, the browser step on the Chase Center events page failed three times with a navigation timeout of 30 seconds, and Kilowatt's page loaded in four runs but gave no items. Both runs failed with "the run found no items", and both sources were held. On 21 December each site's robots.txt and events page were read once with a plain request from a Mac:

- **Chase Center.** robots.txt answers 404, so no rule forbids the page. The events page answers 200 with no events in it: no JSON-LD, no feed, no iCal link. The page loads its events by script.
- **Kilowatt.** robots.txt allows `/events` and forbids `?format=json` and `?format=ical`, Squarespace's own feeds. The events page answers 200 and holds no events either: the list comes from a ticket seller's widget that loads by script, from the seller's own interface with a key, which no parser here reads.

So neither site gives events that an existing parser can read without a browser, and a source that fails every run is worse than none. The register entries are gone; no parser or test page was theirs. The collector's D1 database still holds their `collector_sources` rows and failed runs, and no records, as neither run found an item. Nothing reads or changes those rows. To try again, restore the entries from the git history before 21 December 2026, and first check that a plain request or the browser gives the events in the Worker.

### San Francisco venue sources (18 December 2026)

Ten venue sources were added from public pages, each read once with a plain request from a Mac on 18 December 2026 and its robots.txt read first. These sources are deployed since 19 December 2026. Their parsers were proven on pages fetched from a Mac, and a site can still refuse the Worker (Luma did). A site that answers 401 or 403 is blocked by the fetch rules, and nothing tries to get round it. The event counts are what each page showed on 18 December.

| Source | Parser | Events seen | Notes |
|---|---|---|---|
| The Independent | `tmlist`, `tmevent` | 95 on one list page | one event page each |
| August Hall | `tmlist`, `tmevent` | 21 on page 1, 3 list pages | |
| Brick and Mortar | `tmlist`, `tmevent` | 24 on page 1, 3 list pages | |
| Neck of the Woods | `tmlist`, `tmevent` | 18 on page 1, 7 list pages | |
| Bimbo's 365 Club | `tmlist`, `tmevent` | 10 on page 1, 2 list pages | |
| The Castro Theatre | `ape` | 59 cards on the home page | no event page read |
| Bill Graham Civic Auditorium | `ape` | 13 cards on the home page | no event page read |
| Roxie Theater | `roxie` | 47 films, 160 screenings, December to April | one page, no film page read |
| Great American Music Hall | `seetickets` | 11 shows (next two weeks) | the rest loads by script |
| Biscuits and Blues | `links`, `jsonld` | about 50 shows that have not passed | existing parsers, new flag `urlDate` |

**The ticketing plugin** (`src/parse/tmevent.js`). The Independent, August Hall, Brick and Mortar, Neck of the Woods and Bimbo's run the same WordPress plugin, whose event pages sit at `/tm-event/<name>/`. It writes no JSON-LD. `tmlist` reads a list page: each `/tm-event/` link on the site's own host is an event page to read, and the "next" link gives the next list page, up to `maxPages` (8). `tmevent` reads an event page. Four of the five pages carry an "Add to Google Calendar" link that holds the start in local time (`dates=20270211T200000`) and the street address; Bimbo's has none, so its day and clock come from the page's own spans (a day with no year takes the year that matches the weekday). The page's buy button sets the status: sold out, cancelled or postponed. A show the venue has moved to another room ("SHOW MOVED TO ...") is left out. Only the plugin's detail block is read, because on some sites a list of other events sits before it. The tickets and the ticket seller's pages are linked and never read. There is no price on most pages. Each site's robots.txt writes `Crawl-delay: 10` above its `User-agent` line, which `src/robots.js` does not read, so `SITE_PAUSE_MS` in `src/fetch-rules.js` sets the 10 second pause for these five hosts. A run reads about 350 event pages for the five, so a weekly run costs about 1,100 queue operations, spread over about 25 minutes for each site.

**Another Planet venues** (`src/parse/ape.js`). The Castro's and Bill Graham Civic's home pages list every coming show as a card (title, support line, start in local time, a sold-out button), so one page gives the whole programme. A card's category words become kind words ("music" becomes "live music"). The Castro's kind comes from the rules, because it shows films, comedy and music. Another Planet's own site (`apeconcerts.com`) lists 17 pages for the whole Bay Area and Tahoe, so it is not read; the Independent is covered by its own site, and Rickshaw Stop is blocked.

**The Roxie** (`src/parse/roxie.js`). The calendar page holds every month the cinema has scheduled. One film is one item with a session for each screening. Later months link a film by post id (`?p=34744`), which the site's robots.txt forbids reading (`Disallow: /*?`), so the collector links it and never reads it. The same film can appear with both link forms, so a film's key comes from its title. "Theater Closed" notices and days that have passed are left out.

**Great American Music Hall** (`src/parse/seetickets.js`). The calendar page shows the next two weeks or so of shows from the ticket seller's widget and loads more by script, so a weekly run finds the shows that are 8 to 15 days away and a few earlier ones. A day such as "Sat Dec 26" has no year, so the year is the first one in which that day falls on that weekday. The three-show passes are left out.

**What each source adds** (estimates from the counts above; to measure in week one). First run: about 540 events from the ten venues. A new record costs about 30 neurons and about 10 D1 rows written, so the first load is about 16,000 neurons and 5,400 rows. San Francisco's share of the 8,000 neuron cap is a third when the other cities have work, so the load fills in over about 6 days. After that, a venue adds about 5 to 25 new events a week. Pages read a week: about 16 list pages and 350 event pages for the five ticketing venues, 2 pages for the Castro and Bill Graham Civic, 1 for the Roxie, 1 for Great American Music Hall, and 1 list and about 50 show pages for Biscuits and Blues (the show pages are large, about 370 KB each).

**Tried and not built.**

| Venue | Why not |
|---|---|
| Bottom of the Hill | the RSS feed is 641 KB, has not been rebuilt since 10 December and repeats a night each time the bill changes; the calendar page is table markup with no stable class for each show; a parser would be fragile |
| SF Performances | the home page lists show titles and days but not the hall, and the show pages were not checked; a parser would need one page for each show |
| YBCA | one event page was read: it holds no event data in JSON-LD, and no date text was found in it; not tried further |
| Rickshaw Stop, The Chapel, The Fillmore, The Midway, The Regency, SF Jazz, Cobb's, Punch Line, Improv | already in the blocked list (`../collecting/state/blocked.json`) |
| The Warfield | answers 406 |
| Mr. Tipple's | the host reset the connection on the first request (HTTP/2 error), so robots.txt could not be read |
| Endgames, Slim's | no site found at the guessed address (Endgames); `slimssf.com` returned an empty page (Slim's) |
| Another Planet's own site | covered by the venue sites above |

## Which item may change a record

Each collected item links to at most one activity. The item that created the activity owns it (`collector_items.owner = 1`). Only the owning item sets the activity's status, price and session statuses when the source changes, and only it can hold the activity back. An item merged into another record, such as a hand-made record or one from another source, may add new sessions (see below) and fill an empty price, and nothing more. One exception is a source marked `recurring` in the register: another date's item from the owner's own source may also set its sessions' statuses. So a copy of an event that someone posts on a listing site cannot mark the real record sold out, cancelled or free, and cannot hide it by deleting the copy.

Sources have a fixed rank (`SOURCE_RANK` in `src/sources.js`): the venue's or organiser's own site 2, a curated listing (19hz, The List, Funcheap) 1, an open listing where anyone can post (Eventbrite) 0. When a better-ranked source reads an event that a lower-ranked one created, it takes the activity over: its link, status, price, minimum age, photo and session statuses replace the copy's, its item becomes the owner, and the card is drawn again from its photo. The written texts stay. A hand-made record has no owning item, so the collector never takes it over.

A hand-made record has no owning item, so there the rule is wider: an item from a source of rank 1 or more also sets the status of the sessions its own record lists, so a date the venue cancels shows as cancelled. It never owns the record, changes its other facts, holds it back, or cancels a date it does not list. An Eventbrite item still changes nothing.

The activity's status follows all its coming sessions: live while any date can be attended, else sold out, else postponed, else cancelled. A record with opening hours keeps its status.

When an owning item is the only item linked to its activity, its record is the whole programme. A coming session the record no longer lists is then cancelled (the event moved), and the link, place and address follow the record. The title follows too, except from an Eventbrite item or when it holds a web address, an email address or a phone number. A drawn card whose facts change is drawn again (see Drawing a card again). A new place with no map point of its own takes the point of a stored venue with that name, else none, and matching leaves the activity out until it has one. Items that join the activity in the same night are linked first, so their dates are never cancelled. A record with 60 sessions, the most a record holds, cancels nothing, because its list may be cut.

An item that does not own an activity adds new sessions only when it is not from Eventbrite. When it may not set statuses either, it adds no start within 15 minutes of a stored one: another site's 19:45 for the venue's 20:00 would keep the activity live after the venue cancels.

A title with a web address, an email address or a phone number never goes live (the check that written descriptions use).

## Card photos

A card shows the first of these that the collector can read:

1. The event's own photo (`activities.photo`), credited to its site. A small WordPress thumbnail (`name-80x80.jpg`, either side under 400 pixels) is read as its original, the address without the size.
2. A photo of the venue, credited with its author and licence.
3. A stock photo for the kind of activity (its scene), credited as stock. The activity's public id picks one from the list, so events of one kind differ and each event keeps its photo.
4. The scene card: the connector's own stock photo for the kind, or a drawing where no photo exists. A new event shows it until its card is drawn.

`src/place-photos.json` lists the venue and stock photos with their credits, and `src/place-photos.js` looks them up. A venue's key is its city and its name as `placeKey` writes it. The lookup tries the whole name, then the part before the first comma, dash or bracket. A stock list belongs to a scene, or to a scene in one city (`london|tour`), and the city's list comes first. The file is generated and ships inside the Worker, so a new list needs a deploy.

`collector_cards.photo` names the photo the card uses, and `activities.photo` holds only the event's own. When a job cannot use the event's own photo (refused, missing, over 1.5 MB or not an image), it writes the fallback to the card row and goes back to the queue, so one run reads one photo. A host that gives no answer gets four runs before the fallback takes over. When the fallback fails too, the job ends and the scene stays. An own photo that a merged record brings later replaces a fallback.

## The facts on a card

A collected card looks like the cards the Mac draws (`worker/scripts/cards/render.mjs`). `src/card-page.js` holds the page and `worker/scripts/cards/card-facts.mjs` the words, which both kinds of card share. A fact the record does not hold is left out.

- **Where:** the place name, or the first part of the address.
- **When:** the date and start in the city's time. An activity has one card, so one with more than one coming date shows "Several dates", and the message gives the date of the pick. Dates that are past, cancelled, sold out or postponed do not count.
- **Cost:** the price, with "From" for a range, or "Free".
- **Time:** the stored duration, or the length from start to end when every coming date has an end and lasts as long. A length over 12 hours is left out. An event with no fixed start shows its opening window in the When and takes no time from its dates.
- **Age limit:** a badge at the top right.

## Drawing a card again

A card is cleared when what it shows changes: the title, place, when, cost, time or age limit. `src/redraw.js` holds these facts as one SQL text and compares it before and after each change. A price that reads the same, or a third date on a card that says "Several dates", clears nothing. Three things clear a card:

- an update, a merge or a takeover that changes a stored activity, in the same batch;
- a shown date that has passed, checked by both timers;
- a first photo of its own, or a new owner.

The 00:30 timer then sends a new card job, because it ignores jobs that ended before the row last changed. The scene card shows until the new card is drawn. When a fact changes while a job draws the card, the job stores nothing and waits for the next night. Rows with no photo get a job too, so older events also receive a venue or stock photo.

## Fetch rules

- An honest user agent that names the collector and links to Whim's site.
- robots.txt is read and obeyed for every host. OpenStreetMap's place search is read under its own usage policy instead (one request a second, results cached in `collector_places`).
- One request at a time per site, with the site's pause (1.2 s, 4 s for Eventbrite on either domain, longer when robots.txt sets a crawl delay). A site is a host's last two labels, or three under an ending such as `co.uk`, so one UK site never shares another's pause or block. Jobs for one site are spaced by the pause plus a second, across every batch (see Sending).
- 429 and 503 wait, at least a minute. A list page that answers 401 or 403, or with a bot check, blocks the site for every job, until an admin changes it. An item page that does so is skipped, and the site is blocked at the third such answer in a row (counted in a `refused:<site>` row of `collector_sites`; a page that reads clears it). A card's photo never blocks a site. A robots.txt that answers 401, 403 or another 4xx (not 429) means no rules.
- Redirects are followed by hand, at most five. An address on the same site is asked for after its robots.txt check, in the same claim. An address on another site is read as that site's page, under its own block, robots.txt and pause, and a refusal there counts against that site only. A robots.txt file may itself sit behind redirects.
- Never: a bot-check bypass, proxies, Veezi's `/purchase` and `/ticketing/selecttickets` paths, SeatGeek or Firecrawl. The sites that refused readers in the hand run (`../collecting/state/blocked.json`) start blocked.

## Sending

Every queue message costs 3 of the day's 6,000 queue operations, so the collector sends each job once, with a delay that lands in a free slot of its lane. A page job's lane is its site; browser and card jobs share the browser (one new browser every 25 seconds); model jobs share one local lane, 3 seconds apart.

- **Slots.** A site's slots are its pause plus a second apart, in whole seconds: 3 seconds for most sites, 5 for Eventbrite, 11 for the ticketing-plugin venues. A longer crawl delay in robots.txt sets a longer gap from the first time robots.txt is read, and a request that takes longer than a second widens the gap to its own time plus the pause until robots.txt is next read. Each lane keeps the end of its booked time and its gap in a `book:<lane>` row of `collector_sites`, which the fetch rules never read, so no migration was needed. `sendJobs` in `src/jobs.js` books the next free slots of every lane in one statement, starting at the latest of now, the lane's booked end, and the site's own next request time and rest. So the item jobs of 20 list pages, the morning resend and discovery all queue behind each other on one site and never meet. Two sites never delay each other.
- **The longest delay.** A queue message waits at most 12 hours (`MAX_DELAY_S`). A job whose slot falls later stays `waiting` in D1, at no queue cost, and the next morning's resend sends it.
- **A busy site for a few seconds.** Queue messages come due a little early or late, and four consumers run at once, so two jobs booked a gap apart can still arrive together. The second job then waits for the site inside the consumer (`waitForSite` in `src/fetch-routine.js`): it sleeps until the site's next request time, or looks again every 2 seconds while the other job's request is out, for at most 20 seconds and 6 claims in one page read (robots.txt included), and then claims the site with the same keyed write as any job. A job that waited while another job read robots.txt uses the copy that job saved. So two jobs never read one site at once, and the pause still counts from the end of each request. Only one job a site waits at a time: the turn is a `wait:<site>` row in `collector_sites`, which the claims and the bookings never read. So jobs of one slow site never hold all four consumers, and a job of another site never waits behind them. A site that rests, or whose pause is longer than 20 seconds, is not waited for. The Worker uses no CPU time while it sleeps (Cloudflare counts only the time the Worker runs code), and a queue consumer may run for 15 minutes. The waits of one page read cost at most 18 D1 queries, and the tests check that a whole page job stays inside the 50 an invocation allows. Before this, on 20 December 2026, such jobs saw the other job's 45 second lease, went to the end of the site's booked slots, met again there and parked: 254 item jobs were left waiting.
- **A busy site for longer.** A job that finds its site busy for longer, or gets a 429 or 503 wait, goes back to the queue once, to its site's next free slot no sooner than the wait (`sendLater`). That message carries an `again` mark. If the job cannot run a second time in a row, it stays `waiting` in D1 for the next timer run. A model job whose OpenStreetMap place search waits goes back once to the search's next free slot, then waits for the next night. A place search or a Workers AI call that fails (a timeout, a 500, an answer that is no list) uses up no try: the job waits in D1 for the next timer, and its record stays ready.
- **A failed try** goes back after 5 minutes times its tries, also in a free slot of its site, and fails for good after three tries.
- **What waits where.** Both timers send again the page jobs left waiting, up to 400 a run each, oldest first, so a job of an older run always goes before a job of a newer one and no job waits behind the limit for days. A parked page job so gets two chances before its run closes. The model slice picks waiting model jobs again with the new ones, and the 00:30 timer sends again the card jobs left waiting. Pages, model jobs and cards use different lanes, so they never delay each other.

`test/site-wait.test.js` runs jobs in a simulated queue with four consumers and a clock, so messages can come late and unevenly. Ten jobs of one site delivered unevenly late all finish, each request at least the site's pause after the one before; without the wait, the same deliveries park jobs.

Measured in `test/sending.test.js` on invented pages: 20 list pages of one site with 10 item pages each (220 jobs) cost 221 messages, where the collector of 19 December 2026 sent 439. The extra message is the first job of the day, which reads robots.txt and then waits the site's pause. Six model jobs whose place search was busy for 5 minutes cost 12 messages, where they cost 17.

## Runs

A run starts with its source's first pages and ends when none of its jobs is open. The run check then compares it with the source's last good run (`judge` in `src/runs.js`). A run that passes makes every staged record of its source ready, and only ready records get model jobs. A run that fails holds the source.

A run never stays open for good. Both timers close every run that started at least 23 hours before (`closeStaleRuns`, `RUN_MAX_AGE_MS`). The run's open page jobs become `skipped` with the note "given up: the run closed", and the run is checked on what it read:

- A run that read at least half its pages (the jobs that ended, against those given up) takes the usual check. The item drop compares with the last good run's count scaled by the share read, so a run that read 122 of 130 pages passes and its records go live. The run's reason says how many pages were unread.
- A run that read under half its pages ends `failed` with the reason "N of M pages unread when the run closed; the source keeps its status". The source keeps its status and its staged records, which become ready at the source's next run that passes. So the queue starving a run never holds a healthy source.
- A run that read most of its pages and found nothing, or items without their required facts, fails and holds the source, as before.

A source that drops for good under half its old count is held, but not forever. When three runs in a row find about the same count (the smallest at least three quarters of the largest) with a good share of facts filled, the third passes and its count is the new level.

A run that starts with the 10:00 discovery closes at the next 10:00 timer, before its source's next run starts, after the 00:30 resend has given its parked jobs one more chance. A run started at another time closes at the first timer run after it is 23 hours old, so at most 37.5 hours after its start (the timers are 9.5 and 14.5 hours apart). A queue message of a skipped job finds no job to run. The close costs 7 D1 queries however many runs close (one read and one batch of set statements), at most 100 runs a timer run. No migration was needed: a run that tells nothing is stored as `failed` with its reason, and only the source's status shows whether it was held.

The runs left open before this rule (from 17 and 19 December 2026) close at the first timer run after the deploy, with no manual step: those that read most of their pages pass and their staged records become ready; those that read under half end neutral.

## Daily caps

The free plan's limits are in the plan's appendix. The collector's own caps (`src/usage.js`) leave room under each:

| Counter | Collector cap | Free limit | Note |
|---|---|---|---|
| Workers AI neurons | 8,000 | 10,000 | about 30 per new record, so about 265 records a day, shared between the cities; 1 for a record that uses its source's sentence |
| Browser Rendering time | 8 minutes | 10 minutes | cards leave 2 minutes for site reads |
| D1 rows written | 45,000 | 100,000 | |
| D1 rows read | 1,000,000 | 5,000,000 | |
| Queue operations | 6,000 | 10,000 | about 3 per message; one message per job, at most two when its site is busy (see Sending) |
| KV writes | 100 | 1,000 | the connector shares the 1,000 and stops working for everyone when they run out, so the collector keeps to 100 (about 45 card writes a day are planned; cards past the cap wait for the next day) |
| KV deletes | 900 | 1,000 | |
| Worker requests | 20,000 | 100,000 | |

Expected use with the UK sources (estimates, 15 December 2026, to measure in week one): the UK sources add about 50 list pages a day, about 700 event pages on the first day (mostly Eventbrite) and about 300 a day after, since an event page read in the last 6 days is skipped unless its event is near. That is about 760 then 350 Worker requests and 2,300 then 1,100 queue operations a day, with no Browser Rendering (no UK source needs the browser). With San Francisco's planned 2,100, queue operations reach about 3,200 to 4,400 of the 6,000 cap: above half, so two such days move the collector to every second day by the cadence rule below.

D1 rows read is the counter that stopped the collector on 17 and 18 December 2026: five lookups in `src/facts.js` (the merge check for a record's start, the venue's map point, and the sentiment mark by venue, by act and by organiser) each scanned a whole table for every record. Migration 0010 adds the indexes they use (`sessions (starts_at)`, `sessions (start_on)`, `activities (lower(place_name), city)`, and partial `activities (act_id, sentiment_on)` and `(organiser_id, sentiment_on)`), and `test/read-indexes.test.js` checks the plans. A record with no act or organiser id skips that lookup. The indexes cost one more row written for each new session and activity, so a load from an empty database writes about 103,000 rows and needs two days; a reload costs none.

The counters are per UTC day in `collector_usage`. When a counter stays above half its cap for two days in a row, the collector reads every second day; when every counter is under half for two days, it reads daily again.

The 100,000 rows written a day are for the whole account, so the connector and the admin's loads can use them up before the collector reaches its 45,000. Then every D1 write fails until 00:00 UTC (`src/limits.js` knows the error). A timer run stops at its first refused write and sends no queue messages, because each step books its jobs' slots and marks them sent in D1 before it sends them. It writes one `collector_run` entry whose line says the run stopped early and why, with `stopped: "d1_write_limit"`. A queued job stops before any work: it is not counted as a failure, its row stays `sent`, and a later timer sends it again once the message would have expired. The usage of a stopped run cannot be written, so the day's counters miss it.

## Hold-back

When a source stops reading well, its records may go stale. The daily clean-up sets `activities.held_on` on a collected activity whose owning item has gone unseen for longer than twice its source's cadence plus 2 days (for a source with item pages, at least the 6 days an item page goes unread plus its cadence plus 2 days), but only while at least one other source of the same city still reads well. A merged item never holds a record, so a hand-made record is never held. Matching then leaves the activity out. When no source of a city reads well (the collector has stopped reading it), every hold on that city's sources' records is cleared, and they stay live until their dates pass. Each night of a recurring event (The Horn gives each its own page) joins the first night's record as a session, and any listed night keeps it live. A held record seen again is released.

## Status line

Each night the collector writes one entry to the connector's `LOG` store, which the admin site lists: kind `collector_run`, with one line: the sources that read well, the items seen, the records that went live, merged, were skipped (and how many of those were outside every area) or held (and how many of those do not say what they are), the same counts for each city by its sources, the neurons, browser seconds and KV writes used, failed jobs, held and blocked sources and any cap reached. The counts behind it are in the same entry.

## Alerts

The 00:30 UTC run sends the owner a plain-text email only when something is seriously broken. It uses Cloudflare's free `send_email` Worker binding (`ALERT` in `wrangler.jsonc`) with Email Routing, which is on for `finlaycrasnier.com`. The code is `src/alerts.js`.

**What triggers an email:**

- A city (taken from `AREA_LIST`) had no source that passed in its last 3 runs (the last 3 days it read a source), or has had none pass more than 2 days after it was first seen. A city that never ran at all counts the same way. The day a city is first seen is the earlier of its first run in the last 21 days and the day the alerts first saw it (stored in `collector_state.alert_memory`).
- No discovery has started for 3 days or more (`DISCOVERY_GAP_DAYS`). A quiet day of the every-second-day cadence does not count.
- The sample of yesterday's connector log holds 3 or more `db_error` entries (`DB_ERROR_MIN`). The log keys carry no kind, so the check lists the day by key prefix (one KV list call) and reads at most 20 entries, spread over the day. On a busy day it can miss errors.

Each fault is emailed once. `alert_memory` keeps the codes already sent, and a fault that stays sends nothing more. When a fault clears, the collector forgets its code, so it emails again if it comes back. A new fault during an old one sends an email that lists the new one only. At most one email goes out in a UTC day, with the first new fault in the subject, then the status line. There is no weekly "all fine" email.

Caps reached, one day with no source that passed, failed jobs, held or failed records and held or blocked sources send no email. The status line and its log entry show them (see Status line).

**Cost of one status run** with the sender set: 1 D1 query, no D1 write of its own (the two alert columns go in the update the status run already makes), 1 KV list and at most 20 KV reads, and 1 KV write only when a send fails. With the secret unset, none of it runs.

**Set up** (each step needs the owner):

1. Apply migration 0012 from `../worker/`: `npx wrangler d1 migrations apply whim --remote`. Without it the alerts stay off and the collector runs as before.
2. In Email Routing, check that the destination address is verified for the zone.
3. Set the secret from this folder: `npx wrangler secret put ALERT_TO` (the recipient address, typed at the prompt).
4. Deploy: `npx wrangler deploy`. The sender is the var `ALERT_FROM` in `wrangler.jsonc`.

**A failed send** never fails a run. It writes one `collector_alert` entry to the log (the recipient's address is cut out of the message), and marks no fault as sent, so the next night tries again.

**Test it.** `npm test` covers the faults, the message and the send path with a stand-in binding. To see a message from the dry run, put `ALERT_TO=owner@example.com` in `.dev.vars` and run the steps in "Local dry run" with `wrangler.dry.jsonc`, then `curl "http://localhost:8811/__scheduled?cron=30+0+*+*+*"`. Locally the binding does not deliver mail. Wrangler saves the message to a file and prints its path. The run sends an email only if it finds a fault it has not sent before. A real delivery check needs `--remote`, which runs the whole 00:30 job against the live database.

## Run the tests

```sh
cd collector
npm install
npm test
```

The tests run in Node with the connector's in-memory D1 (`../worker/test/support/fake-d1.js`, every migration in order), a stand-in queue that delivers messages by their due time, a stand-in Workers AI, key-value store and fetch. They cover the parsers, the fetch rules, the run check, merge, kind and the text rules, the caps stopping work, the hold-back rule, the clean-up, the card jobs, which item may change a record, and the whole path from a page to a live record.

The parser tests read small made-up pages in `test/fixtures/`, one per source page type. Each keeps the structure of the real page and the awkward cases the parser handles (weekly rows, folded calendar lines, a listing's online and out-of-town events, a repeated link), with invented events, venues, hosts and `example.com` links. A link a parser must follow stays on the source's own host, with an invented path. The saved real pages are not kept in the repo. The CPU figures in this README (the parser times and the Alamo run below) were measured on full real pages saved on 13 December 2026, so the test on the made-up pages only guards against a parser that turns slow on any input.

## Local dry run

This runs the collector in `wrangler dev` against local D1, a local queue and local key-value stores, with Workers AI remote (it counts toward the day's free neurons). `wrangler.dry.jsonc` is the config without the browser binding, so wrangler starts no local Chrome.

```sh
cd collector
npx wrangler d1 migrations apply whim --local --config wrangler.dry.jsonc --persist-to .wrangler/dry
npx wrangler dev --config wrangler.dry.jsonc --persist-to .wrangler/dry --test-scheduled --port 8811
curl "http://localhost:8811/__scheduled?cron=0+10+*+*+*"    # discovery
curl "http://localhost:8811/__scheduled?cron=30+0+*+*+*"    # the model slice
```

To read only some sources, first give the others a run that started now (`INSERT INTO collector_sources (id, last_started_at) ...`). To cap the neurons a dry run spends, preset the day's `neurons` counter in `collector_usage`.

## Deploy

From `../worker/`, `npm run release` runs the export, the migrations, the connector deploy, a test call and this deploy as one routine (see "Release routine" in `../worker/README.md`). The manual steps follow.

Each step needs Finlay's yes. In this order:

1. Export the live database: `npx wrangler d1 export whim --remote --output ~/whim-before-0006.sql` (from `../worker/`).
2. Apply migration 0006: `npx wrangler d1 migrations apply whim --remote` (from `../worker/`). The connector reads the new tables only through reads that tolerate their absence, so this can go first.
3. Create the queue: `npx wrangler queues create whim-collector-jobs`.
4. Create the cards store: `npx wrangler kv namespace create whim-cards`, and put its id in this folder's `wrangler.jsonc` and in `../worker/wrangler.jsonc` in place of `REPLACE_WITH_CARDS_KV_ID`.
5. Build the scene cards and deploy the connector (`node scripts/build-cards.mjs`, then `npm run deploy` in `../worker/`).
6. Deploy the collector: `npx wrangler deploy` in this folder.

## First-day checks

- Read the status line in the admin log the next morning.
- `SELECT * FROM collector_failed_jobs`: a source whose pages say "started 12 times without finishing" ran over its CPU time. In two local measures on a busy laptop, a run on Alamo's schedule (1.2 MB of JSON) took 12 ms and 25 ms of CPU, and a run on the Eventbrite listing page 7 ms and 11 ms. The listing parse alone, on 20 real San Francisco listing pages (about 690 KB each) and on the same pages moved to London, took 0.5 ms each, and 3 ms on the first call (15 December 2026).
- `SELECT source_id, started_at, result, reason FROM collector_runs WHERE result = 'running'`: no run should be older than 37.5 hours (see Runs).
- `SELECT id, status, reason FROM collector_sources WHERE status IN ('held', 'blocked')`: a site that refuses Cloudflare's servers shows here as blocked. Cloudflare's addresses differ from the Mac's, so a site that read well in the local test can still refuse. Each such source stays blocked; nothing tries to get around it.
