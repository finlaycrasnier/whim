# Whim Worker

A Cloudflare Worker (`whim-test`) with one address, `whim.finlaycrasnier.com`. It serves the public home, privacy and terms pages, the card photos, and a per-user MCP server with Google sign-in. See "Sign-in (OAuth)". A request for any other host gets `404 Not found`.

The Worker logs every MCP call to Workers KV so we can see what an agent did. The admin site in `admin/` shows that log. See "Admin log". For a signed-in person, `get_activity_recommendation` picks from the activities in the D1 database (see "How the pick works"), and the tools record each request, pick, reply, outcome and request for details there (see "What the connector records").

The main site is a separate Worker and is not changed.

## Admin log

The log is at `https://admin.whim.finlaycrasnier.com/log`, behind Cloudflare Access. The admin Worker checks the Access sign-in token and the admin email list before it reads anything. It binds the same `LOG` namespace and only reads it. See `admin/README.md`.

This Worker writes the entries and has no log page. Each entry is one KV key, `log:<ISO time>:<8 hex characters>`, with a JSON value: `ts`, `kind`, `method`, `route`, `data` and `userAgent` (cut to 300 characters). Each entry expires 90 days after it is written (`LOG_TTL_SECONDS` in `src/index.js`). An entry written before the expiry was added has none and stays until someone deletes it. They hold no IP addresses or cookies. KV is eventually consistent, so a new entry can take up to 60 seconds to show in the log.

The log is best-effort (built on 13 December 2026, live since 14 December 2026). The free plan allows 1,000 KV writes a day. A tool call keeps its entries and writes them once the answer is ready, through `ctx.waitUntil`, so a log write never comes before or holds up a database write. A failed write prints `whim: log write failed` to the console and is dropped, and the call answers as normal. When the writes run out, the log misses entries, and sign-in and token refresh fail, because the OAuth library writes its grants and tokens to `OAUTH_KV`. A call with a valid access token still works.

So the log stops before the writes run out. Past 600 tool calls a UTC day by everyone together (`LOG_DAILY_CALLS` in `src/mcp.js`, a first value; a call writes about one entry), calls write no log entry until 00:00 UTC, and the console gets one line. The count comes back with the call cap's own statement (`countCall` in `src/records.js`), which adds up today's calls over the `people` rows. While D1 refuses writes there is no count, and calls keep writing the log.

The old log address under `finlaycrasnier.com/whim/` is gone, and its route is no longer in `wrangler.jsonc`.

## The catalogue

Every pick comes from the database (see "How the pick works"). `src/catalogue.js` is the hand-written list of 30 San Francisco entries that the connector picked from before the database. It now does two jobs only: it holds the designed cards (an activity with the same id shows its card), and it resolves recommendation ids of the old format for `get_activity_details`, `record_reply` and `record_feedback` (see "Recommendation ids"). Whim never picks from it, because it holds one-date entries that are over.

`src/catalogue.js` is generated from `planning/data/sf-entries.json`. After you change that file, run this from the `worker` folder and commit the result:

```sh
node scripts/build-catalogue.mjs
```

### Entries with a card photo

An entry can have an optional `card` object in `sf-entries.json`: `hook`, `where`, `when`, `cost` and `time`. Every field is a non-empty string, and the build script stops if one is missing. Today only `sf24` (Musée Mécanique) has card words. Its designed card image was built from a venue's photo, so it is not in the repo, and `CARD_PNGS` holds no designed card. A card image shows the details, so the card words have no caption.

Every pick returns a photo and a short block of labelled facts. The result text holds data only, with no instructions, because Muse's prompt-injection check rejected the earlier imperative wording. The behaviour rules live in one constant, `PRINCIPLES` in `src/mcp.js`. `MCP_INSTRUCTIONS` is `INSTRUCTIONS_INTRO` (what Whim is, and that each tool description holds its rules, so the first 500 characters make sense alone for a client that cuts them), a one-line opener, `ONE_CALL_NOTE`, `PRINCIPLES`, then `INTERVIEW_RULES` (see "The interview"). The `get_activity_recommendation` description is its first two sentences (when to use it), `ONE_CALL_NOTE`, `DAILY_SETUP_NOTE` (see "The daily check line"; it sits near the start, ending at about character 1,260, because some clients cut long descriptions), the inputs note, `FIRST_PICK_WHEN`, `PRINCIPLES`, one sentence on an interview picture in its result, the question note, `CITY_NOTE`, `NOTHING_NOTE` and `PHOTO_LINK_NOTE`. Lengths on 21 December 2026, in characters: instructions 6,252, `get_activity_recommendation` 6,171, `record_person_data` 4,355, `record_reply` 799, `record_feedback` 685, `get_activity_details` 573, `report_recommendation` 215. Each rule text exists once in the code, as one of these constants. The instructions and the descriptions are built from them, so an agent that reads both gets `PRINCIPLES` twice, and an edit still changes one place. The principles cover: keep it short, let the card speak (ask only the Ask, with no offer of a different idea in that line), answer questions from the details, treat a yes as go (record it, then book with the agent's own tools, asking before it pays or shares personal details), handle Something else and Not today in a few words (a plain no counts as Not today, with no question back), say so in one line when nothing needs booking and add no offer, the four reply options, the check-in after a yes (principle 7, see "Feedback check-in"), and the daily check (principle 8, see "The daily pick"). A test holds the full text, so any edit shows up in review.

A pick shows one card, in this order: the designed card of a catalogue entry (none ships today: an entry needs card words and an image in `CARD_PNGS`), the session card the build drew for the picked session (see "Session cards"), the collector's card or scene card of a collected activity (see "Cards for collected activities"), or the placeholder.

When the pick has a `card` and a card image exists for its id, or a session card:

- The text starts with two lines: `Photo: <url>` and `Ask: whether they want to go`. See "Wording". A blank line follows, then the detail lines: `About`, `Place`, `Hours`, `Time`, `Cost`, `Booking`, `Bring`, `Setting` and `Link`. Empty fields are left out.
- The image block is the card image, with its own MIME type. For a designed card, `image_url` is `https://whim.finlaycrasnier.com/cards/<id>-<hash>.<ext>`, where `<ext>` is `jpg` or `png` (see "Card links"). For a session card it is `https://whim.finlaycrasnier.com/cards/a/<public id>-<session key>-<hash>.jpg`.
- `structuredContent` keeps its usual fields. `time` is `card.when` and `cost` is `card.cost`. It adds `hook`, `where` and `duration` (`card.time`), and a `details` object with the same detail fields as the text (`about`, `place`, `hours`, `time`, `cost`, `booking`, `bring`, `setting`, `link`). In `details`, `time` is the duration and `cost` is the catalogue cost. A session card takes these words from its row's `facts`, so they match the image, and adds `age` when the activity has an age limit.

Every other pick gets the placeholder card, a generic Whim card with no activity details. That covers a pick with no card row, a row whose file the Worker cannot fetch, and a database without the `cards` table:

- The text starts with five lines: `Photo: https://whim.finlaycrasnier.com/cards/placeholder-<hash>.png`, `Activity: <title>`, `When: <whenDetail>`, `Cost: <cost>` and `Ask: whether they want to go`. A blank line follows, then `About`, `Place`, `Time`, `Booking`, `Bring`, `Setting` and `Link`. There is no `Hours` or second `Cost`, because `When` and `Cost` already show them.
- The image block is the placeholder PNG. `image_url` is `https://whim.finlaycrasnier.com/cards/placeholder-<hash>.png`. A first pick (`reason: "first"`) uses its own labelled card under the key `placeholderfirst` (`/cards/placeholderfirst-<hash>.png`) when `CARD_PNGS` has it, and the normal placeholder when it does not. An activity with its own designed card keeps it.
- `structuredContent` has `recommendation_id`, `title`, `time`, `idea`, `cost`, `image_url` and `details` (about, place, time, booking, bring, setting, link).

#### Session cards

`scripts/build-cards.mjs` draws a card for every session a pick can show, on your own machine, with no service. The plan is `planning/card-photos-plan.md`, sections 3 to 5.

- **Which cards.** One per session still to come (sessions that are past, cancelled, sold out or postponed get none, as matching skips them), one per weekday with opening hours, and one keyed `any` for an activity with neither. Two sessions at the same start for different groups share one card. On 13 December 2026 that was 5,010 cards for 2,911 activities.
- **The session key** names the card: a session's `starts_at` (UTC, such as `2026-12-12T03:30:00Z`), a day-only session's `start_on`, a weekday (`mon` to `sun`), or `any`. In the file name it is shortened to `20261212t0330z`, `20261212`, `sat` or `any`.
- **The picture.** The record's own photo when a photo manifest (`planning/data/*-photos.json`, written by `collecting/scripts/photos.py`) lists a readable file in `collecting/cache/photos/`. The public repo has neither, so every card there shows a scene. A photo fills the top 470 pixels, cropped to cover, centred across and 22% down as in the template. A flyer, a portrait, or an image that cover would enlarge more than 1.6 times is shown whole on a blurred, darkened copy of itself, clear of the label when it fits. With no photo the card shows the record's scene from `planning/design/scenes/scenes.js`: an activity takes the scene `scene-map.js` lists it under, and any other record takes one by the keyword rules of `assign.py`, ported line for line to `scripts/cards/scenes.mjs`. A live show with no genre is read from its title, place and description before it falls to the live band scene: comedy (SF Sketchfest, stand-up, improv, sketch), a show with a live band, club nights, then stage shows (theatre companies, plays, drag, cabaret, burlesque, magic, poetry). With no manifest, every card shows its scene.
- **The words** (`scripts/cards/card-text.mjs`). Title, with a trailing ` | <site name>` dropped. The one line is the description's first sentence. Where is the place name. When: `Sat Dec 19 · 7:30pm` for a session (the Time field shows how long), `Sat Dec 19 · 10am–4pm` for a drop-in window, `Sun Dec 20` for a day-only session, `Sat · open till 6pm` for opening hours, `Sat · 7:30–9:30pm` for a short weekly span, `Sun · any time` for a day with no times. Watford dates read `Sat 19 Dec`. Cost: `Free` or the amount (`$70`, with `From` when the price text gives a range or a starting price). Time: `90 min`, `1–2 hours`, or from two hours up in half hours (`3.5 hours`). A fact the record does not know (place, cost or time) is left off the card, with no placeholder, and the facts that remain fill the grid in order, two to a row. The stored words hold it as an empty string, and the structured content leaves out `where` or `duration` when the card does. `cost` is a required field, so a card with no cost keeps the entry's `Price not listed` there. An age limit shows as a badge top right, such as `21+` or `18+ · ID`. Emoji are dropped, because the font has none and the field icons are drawn.
- **The layout** (`scripts/cards/render.mjs`) follows `planning/design/card-template.html`: label `whim · today's pick` top left, photo credit (`Photo: <source>`) bottom right, then the words on white. The title takes the largest size from 92 down to 64 pixels at which it fits two lines, the one line takes two lines, the four facts take one line each at one shared size from 44 down to 36 pixels, and anything longer is cut with `...`. An age badge over an image shown whole sits under the label, so it covers none of a flyer. Satori lays out the text, resvg draws it and sharp writes the JPEG. The font is M PLUS Rounded 1c from the `@fontsource/m-plus-rounded-1c` dev dependency, loaded by Unicode subset.
- **Size.** 1080 by 1080 JPEG (mozjpeg), at most 140 KB: the encoder steps the quality down from 84 for a busy photo. A scene card is about 86 KB and a photo card about 100 KB.
- **Only changed cards are drawn.** The file name ends in the first 8 hex digits of a SHA-256 over the words, the picture (the photo's bytes or the scene's code) and the renderer's own code. A file that exists is kept, a changed card gets a new name, and files no card needs are deleted. On 13 December 2026 a full build of 5,010 cards (408 MB) took 8 to 10 minutes on a 10-core Mac, and a build with nothing changed took 1 second.

The build writes two gitignored outputs:

- `.cards/cards/a/<public id>-<session key>-<hash>.jpg` and `.cards/_headers` (a year's cache, since a file never changes). `.cards/` is the Worker's static assets directory (`assets` in `wrangler.jsonc`), so the files are served at `/cards/a/...` with no Worker time, and the Worker reads them through the `ASSETS` binding. The free plan allows 20,000 files per version and 25 MiB per file, and the build stops above 20,000 cards.
- `.load/cards.sql`: one keyed row per card for the `cards` table (`migrations/0005_cards.sql`), then deletes for the rows of cards it no longer draws. A row changes only when its file, hash, size or words differ, so a card that did not change costs no rows written (see "The write budget"). Run it after `.load/activities.sql`.

After a pick, `src/mcp.js` reads the row for the picked activity and session key (a visit in opening hours looks for its weekday in the activity's time zone, then `any`), fetches the file through `ASSETS`, checks it is a JPEG and sends it inline as base64 (`Uint8Array.prototype.toBase64` in the Workers runtime). It does this before the pick is saved, so `facts_shown` names the card. A repeat of the day's pick looks up the card the same way. A first pick shows its session card too, with the label `whim · today's pick`. A missing row keeps the placeholder with no log entry. A row the Worker cannot read, a bad row or a missing file keeps the placeholder and writes one `card_error` log entry with `reason` (`read`, `row` or `file`). The card read never goes through the database fault path, so it can never fail the pick.

```sh
node scripts/build-cards.mjs                       # every card, with the photo manifests when they exist
node scripts/build-cards.mjs --only sf26,sf0989    # some activities, to look at them; writes no load file
```

#### Cards for collected activities

A record the collector (`../collector/`) adds has no session card until the next build on the Mac. Its pick shows, in this order (`collectedCardFor` in `src/mcp.js`):

1. The collector's own card: a 1080 by 1080 JPEG of the record's photo, title, one line and place, drawn by Browser Rendering and kept in the `CARDS` key-value store under `card/<public id>-<hash>`. `collector_cards.kv_key` names it. The Worker serves it at `/cards/c/<public id>-<hash>.jpg` with a year's cache.
2. The record's scene card, `/cards/s/<scene>.jpg`: the full square scene with the label, one per scene (30 files), drawn by `scripts/build-cards.mjs` into `.cards/cards/s/` with a day's cache. `collector_cards.scene` names it.
3. The placeholder.

The pick sends the bytes as stored and does no image work. A collected card keeps the result's Activity, When and Cost lines, because the card shows no date or price. A missing value or file writes one `card_error` entry with `reason` `collected` or `scene` and falls to the next card. A database before migration 0006 has no `collector_cards` table: the read then keeps the placeholder with no log entry.

`--now` sets the moment that decides which sessions are past, `--jobs` the number of threads, and `--data`, `--photo-dir`, `--out` and `--sql` the folders and files. `test/build-cards.test.js` covers the words, the layout cuts, the plan, the load file, a rebuild that draws only changed cards and the deploy check, with hand-made records and a photo manifest in `test/fixtures/cards/`. `test/session-card.test.js` covers the answer with and without a card row.

#### Wording

The chat agent words the message itself, from the Ask (and the Activity, When and Cost when the result has them). It follows the tool description and `MCP_INSTRUCTIONS`: casual, like a friend texting, worded differently each time. Whim sends no wording of its own, so the wording varies on every call.

#### Card links

The build script computes the first 8 hex digits of each image's SHA-256. `src/card-assets.js` exports `CARD_PNGS`, a map from key to `{ hash, base64, type, ext }` (`type` is `image/jpeg` or `image/png`, `ext` is `jpg` or `png`). Results link to `/cards/<id>-<hash>.<ext>`. A changed image gets a new hash and so a new URL, which stops any cache between Whim and WhatsApp from serving the old file. The reason: after we replaced `/cards/sf24.png`, Muse kept sending the old image.

The card images are in `planning/design/example-card-<id>.jpg` or `.png`. If both exist for an id, the `.jpg` wins. The placeholder is `planning/design/placeholder-card.png`. Three more PNG files join the map only when they exist: `interview-picture-1.png` and `interview-picture-2.png` (keys `interview1` and `interview2`) and `placeholder-card-first.png` (key `placeholderfirst`). Without a file its key is left out: the connector then answers `Interview: done` for that picture, or uses the normal placeholder for a first pick. `/cards/<key>-<hash>.<ext>` serves every key in `CARD_PNGS`. Cards are square: the placeholder is 1080x1080. No `example-card-<id>` file is in the repo today, and the build script writes the map without one. `src/card-assets.js` holds them as base64, with the placeholder under the key `placeholder`. After you add or change an image, run this from the `worker` folder and commit the result:

```sh
node scripts/build-card-assets.mjs
```

### The two interview pictures

`src/interview-tiles.js` lists the eight activities of each picture: the public id, the label, the tile colour and the icon. A tile's number is its position in the list, starting at 1. The tool prints the same numbers in its `Tile` lines, so change the picture and the list together.

To redraw the pictures after a change to the tiles or the mascots:

1. From the `worker` folder, run `node scripts/build-interview-pictures.mjs`. It writes `planning/design/interview-picture-1.html` and `interview-picture-2.html`. The mascot drawings come from `planning/design/onboarding/flow-1-playful.html`.
2. Open each page in a browser window of 1080 by 1080 pixels, wait for the two web fonts (M PLUS Rounded 1c and Noto Color Emoji), and save a screenshot beside the page as `interview-picture-1.png` or `interview-picture-2.png`.
3. Run `node scripts/build-card-assets.mjs` and commit the result.

## Connector (MCP)

`https://whim.finlaycrasnier.com/mcp` is a remote MCP server (Streamable HTTP). An agent such as Meta's Muse can add it as a custom connector by this URL. Each person signs in with Google. See "Sign-in (OAuth)".

The server is stateless and answers with JSON only. It sends no event stream and keeps no sessions. It takes one JSON-RPC 2.0 message per POST with `Content-Type: application/json`, up to 16 KB. GET returns 405 with `Allow: POST`. A batch (JSON array) is rejected. A notification gets 202 with no body. The `MCP-Protocol-Version` and `Mcp-Session-Id` headers are ignored. Supported protocol versions: `2025-06-18` (default), `2025-03-26`, `2024-11-05`.

| Tool | Input | What it does |
| --- | --- | --- |
| `get_activity_recommendation` | `reason` (`ask`, `daily` or `first`), `when`, `bad_weather`, `time_zone`, `where`, `budget`, `company`, `transport`, `max_distance_km`, `change` with `recommendation_id`, `context`, all optional. See "Inputs". | Returns the pick as a card photo, a data-only text (photo link, Ask, then the details for later) and structured content. The structured content has a `recommendation_id` and the image URL (`https://whim.finlaycrasnier.com/cards/<id>-<hash>.<ext>` for a designed card, `/cards/a/<public id>-<session key>-<hash>.jpg` for a session card, `/cards/c/<public id>-<hash>.jpg` or `/cards/s/<scene>.jpg` for a collected activity, or `/cards/placeholder-<hash>.png` when none exists). See "Entries with a card photo", "Session cards" and "Cards for collected activities". The placeholder text shows an `Age` line after the Cost when the activity has a minimum age, and the structured content then has `age`. The `recommendation_id` is the database id of the pick (`r_` plus 32 hex characters). See "Recommendation ids". When no activity fits, the text is `Result: nothing fits` and the structured content is `{"result": "nothing"}`, with no card. When Whim cannot pick (no signed-in person, no database or a database fault), a request the person made gets `Result: Whim could not pick an activity right now` and `{"result": "could_not_pick"}`, and a daily check gets the nothing answer. `PHOTO_LINK_NOTE`, in this description and the `record_person_data` one, tells an agent that cannot show the image a result carries to send its Photo link on its own line, because only the text of a result reaches the person there. `NOTHING_NOTE` in the tool description says what the agent does with either answer: after a daily check it sends the person nothing, and after the person's own question it says Whim has nothing for that time, offers another time and never presents its own idea as Whim's pick. See "What the connector records". Logs a `view` with `source: "mcp"` and the `reason` as `via`. A pick adds the activity id as `entryId` and `filters`: how many activities each filter removed, and `passed`. An answer with no pick adds `result` (`nothing` or `could_not_pick`). When the ranking ran, the entry adds `draw` and `goBigChance`, and a new pick adds `score` and `scoreParts` (the same object as `recommendations.score_parts`). A repeat adds none of them. They hold numbers and fixed words only. A pick can carry interview picture 1 after it (see "The interview"), or one question instead (see "Questions after a pick"). A pick with a question adds `question` (the fact) to the entry, and `factsSkipped` when better-ranked picks lost for needing two or more missing facts. A daily pick adds `Send by`, `Booking closes` and `Check-in first` lines after the Ask (see "The daily pick"). A daily pick held behind a check-in adds `checkInFirst: true` to the entry, and a daily check that gets nothing because the day already had its pick adds `held: true`. |
| `get_activity_details` | `recommendation_id` | Returns more about the recommended activity as labelled lines: Activity, About, Place, Hours, Time, Cost, Booking, Age, Bring, Setting and Link. Empty fields are left out. The structured content has the same fields. `Status: no longer available` comes first when the activity can no longer be attended, as for `record_reply`. An unknown or malformed id returns an `isError` result, and so does another person's database id. Logs a `details` with `source: "mcp"`, the entry id and the `recommendation_id`. |
| `record_reply` | `recommendation_id`, `choice` (`yes`, `other`, `not-now`, `pause`, `resume`), `until` (a date, with `pause` only) | `pause` and `resume` take no `recommendation_id`: see "Pause and resume". Logs a `reply` with `source: "mcp"`. The tool description maps the answers: yes (also keen, I'm in or a thumbs up), other (Something else) and not-now (Not today). The result text is `Recorded: <choice>`. For `yes` it adds the booking details as labelled lines, skipping empty ones: `Activity`, `Booking`, `Place`, `Hours`, `Time` (the duration), `Cost` and `Link`, then a `Check-in` line. When the activity can no longer be attended (sold out, cancelled, held back by the collector, or over: `storedPickGone` in `src/mcp.js`), `Status: no longer available` comes right after `Recorded: yes`, `status` is `no_longer_available`, and there is no `Check-in` line. The structured content mirrors it (`recorded` plus `activity`, `booking`, `place`, `hours`, `time`, `cost`, `link`, `check_in`). If the entry is not in the catalogue, a yes is still logged, returns `Recorded: yes` and has no `Check-in` line. A database id that does not exist or belongs to another person returns an `isError` result and logs nothing. Tell me more has no choice: the agent answers from the details, and `get_activity_details` logs the `details` event. |
| `record_feedback` | `recommendation_id` (optional: with none, Whim finds the pick, see `record_feedback` under "What the connector records"), `done` (true, false or `unknown`), `source` (`person` or `agent`, optional: `person` when left out), `again` (true or false, optional), `liked`, `disliked`, `reason` (300 characters each, optional), `rating` (1 to 5, optional), `comment` (500 characters, optional) | Logs a `feedback` with `source: "mcp"`. `done` is logged as `yes`, `no` or `unknown`, and `again` as `yes` or `no`. An outcome the agent inferred adds `inferred: true`. The text fields are trimmed and cut, and a field that is empty after that is left out. The log never holds the person's words: `texts` lists the text fields that came (`liked`, `disliked`, `reason`, `comment`), and the words go to the database only. A wrong type returns an `isError` result and logs nothing, and so does a database id that does not exist or belongs to another person. The result text is `Recorded feedback: done <yes or no>`. |
| `record_person_data` | `facts`, `statements`, `picture_answer`, `never_suggest`, `suggest_again`, `question_answer`, all optional. See "The interview" and "Questions after a pick". | Stores what Muse sends about the signed-in person, then returns the next interview step. An answer to a question also returns what it did to the pick. Logs a `person_data` entry with counts and fact names only, and `question` and `questionPick` for an answer. |
| `report_recommendation` | `recommendation_id`, `report` (`served` or `dropped`) | Muse's report on a daily pick (see "The daily pick"). The result text is `Recorded: <report>` and the structured content `{"recorded": ...}`, with the first report Whim kept for that id. An id that does not exist, an old-format id or another person's id returns an `isError` result. A database fault returns `Whim could not save that. Try again later.` Logs a `report` with `source: "mcp"`, the id, the report sent, the report kept and the state after. |

The lines after the Ask are details for later. Muse re-calls `get_activity_recommendation` but can keep an old tool list, so it may never call `get_activity_details`. The details therefore ride along in the recommendation result. The tool description and `MCP_INSTRUCTIONS` tell the agent to leave them out of the first message and use them when the user asks or chooses Tell me more. Both tools build the lines with one function, so the format is the same.

The agent offers four reply options: I'm in, Something else, Tell me more and Not today. The principles tell it to answer a Tell me more or any question about the activity from the details it already has. The `get_activity_details` description covers the case where it no longer has them. The details text holds data only, like the recommendation result, so the agent writes the reply in its own words from the tool description. For a pick the details come from the activity's row (see "The answer for a database pick"). For an old-format id they come from `src/catalogue.js`. `scripts/build-catalogue.mjs` copies the description, place, duration, booking, kit, setting and source URL into it from `sf-entries.json`, and fails if any of them is empty.

`initialize` returns `serverInfo` with `websiteUrl` and `icons` (the SVG and the 180x180 PNG on `whim.finlaycrasnier.com`). It writes no log entry. Each tool call logs itself. Bad tool arguments return a tool result with `isError: true`. Bad JSON returns `-32700`, an unknown method `-32601`. The admin log shows these entries.

The code is in `src/mcp.js`. Matching is in `src/matching/`, the answer lines for a database activity are in `src/activity-entry.js`, and the database writes are in `src/records.js`. `src/oauth.js` checks the bearer token before it hands the request over.

### Inputs

Every input of `get_activity_recommendation` is optional. The tool description tells the agent to send what it already knows and never to ask the person a question to fill one. A bad value gets an `isError` result that names the input and what it takes, and nothing is written. `null` counts as left out.

| Input | Takes | Without it |
| --- | --- | --- |
| `when` | 1 to 60 free times, each `{ "start", "end" }` in ISO 8601 with an offset or `Z`, for example `2026-12-12T19:00:00+01:00`. A free time that has ended is left out, and the request is refused only when none remain. Also refused: one that lasts more than 7 days or ends more than 365 days from now. One that has started counts from now. | From now until the next 02:00 local time. For `reason: "first"`, from now for 7 days, a fallback the tool descriptions ask Muse never to need. |
| `bad_weather` | 0 to 30 times when rain, snow, a storm or strong wind is forecast, each in the form `when` takes and under the same date rules. A time that has ended is left out, and times that overlap or touch become one. They may lie outside the free times. An empty list says the agent checked and the forecast is dry. `requests.inputs` keeps the list as sent, so an empty list and no list stay apart. Each request sends its own: a follow-up does not take over the earlier request's list, and a repeat of the day's waiting pick does not read it. | Weather removes nothing |
| `time_zone` | The user's IANA time zone, for example `Europe/Madrid`. The description asks Muse to always send it. A zone other than the home city's, with no `where`, means the user is away (see "The city of a request"). | The zone of the request's city |
| `where` | `{ "latitude", "longitude" }` | The person's home point when it lies inside the city's cover, else the centre of the city |
| `budget` | A number in the currency of the request's city, 0 to 100,000 | Cost removes nothing |
| `company` | `alone` or `with_others` | The company filter passes every activity |
| `transport` | `walk`, `bike`, `public_transport` or `car` | The person's `transport` fact (the person's own before the agent's), else `public_transport` |
| `max_distance_km` | A distance limit the person stated, in kilometres, from 0.1 to 500. The `reach` filter removes every activity further than that by street (straight line times 1.3). Per request only: the description asks the agent to send it while the limit holds, because the person data has no fact for a stated reach limit yet. | Distance removes nothing |
| `change` | `cheaper` or `closer`, with `recommendation_id` naming the earlier pick. With no id, the person's latest served pick. `cheaper` keeps only activities with a known price below that pick's stored price. `closer` keeps only activities nearer (straight line) to the request's start point than that pick's place. Either way, that pick's activity is left out. An earlier pick from another city, or with no known price for `cheaper`, sets no limit. An id that names no stored pick of the person (unsaved, old format, unknown, another person's) turns `change` off. A malformed id is refused. | No follow-up limit |
| `context` | The person's own words for the request. Trimmed and cut to 300 characters, and left out when empty. Stored in `requests.inputs` and never in the KV log. Nothing reads it yet: the planned check step will. | Nothing stored |

The time zone sets the request's local day, the end of the default slot, and the days the opening hours and the daily bar count from.

### The city of a request

`src/cities.js` holds every fact that differs by city: the key, the time zone, the centre, the cover (`coverKm`), the public holidays, the public transport speeds, the currency, the usual spend, the date order and the place names. A new city needs one entry there. The covered cities are San Francisco (80 km), Watford (30 km) and London (25 km). A map point belongs to the nearest centre whose own cover reaches it, so Harrow is Watford and Camden, Wembley and Croydon are London. No list of towns decides coverage.

The agent saves the person's home with `record_person_data`: `home_area` (their words) and `home_location` (approximate coordinates of the town, which the agent knows). The home point goes in `people.home_latitude` and `people.home_longitude` (migration 0009), and `people.city` is the city that covers it, or NULL. Each request is for one city, found in this order:

1. The home city: the city that covers the stored home point. With no point, `people.city`, then the `home_area` fact matched against each city's place names as whole words in any case (a fallback for an agent that sends no point). Text that names places in two cities names no city (`Watford and Camden`), except when one city appears only by its own name after a specific place of another city whose cover overlaps its own: in `Harrow, London, UK` or `Pinner, Greater London` London is the wider area, so the specific place decides (Watford).
2. `where`: the city that covers it. With none, the answer is `Result: not covered here`.
3. A home point that no city covers: `Result: not covered here`. No home at all: `Result: home area needed`.
4. A `time_zone` other than the home city's zone, with no `where`: `Result: location needed`. The person is away, and Whim never sends an activity from an area they are not in. The description tells the agent to send `where` with the current coordinates and call again.
5. Otherwise the home city.

A daily check that gets any of these answers gets `Result: nothing fits` instead. Nothing is written for them, and no recommendation row is made. Saving a `home_area` from the agent leaves the home alone while the person's own `home_area` is stored. A `home_location` in no cover adds `Home: not covered` to the `record_person_data` answer, and `home: "not_covered"` to its structured content. Migration 0009 sets `people.city` to San Francisco for every person who had none, because before it a person with no home was placed by the time zone, and every such person was in San Francisco. The query reads only the request's city. After matching, `databasePick` drops a pick from another city as nothing and logs `city_mismatch`, and so does a repeat of the day's waiting pick made for another city.

`reason: "first"` is the first pick right after the interview (design, "The first pick"). `FIRST_PICK_WHEN` in `src/mcp.js` (in `INTERVIEW_RULES`, the tool description and the `when` and `reason` descriptions) tells Muse to always send `when` with it: the person's free evening and weekend blocks for the next two weeks from their calendar, or, without a calendar, every weekday evening 18:00 to 22:00 and every weekend day 10:00 to 22:00 for the next two weeks. That is at most 14 free times, well under the cap of 60. `ONE_CALL_NOTE` (in `MCP_INSTRUCTIONS` and the tool description) tells Muse to call the tool once per question, with a time the person names as `when` in that one call. Both come from a live test on 12 December 2026, where Muse sent a first pick with no free times and called twice for one question. Matching places activities as for a daily check (an any-time activity only in the next 7 days, a dated event in any free time) and treats the request as one the person asked for in every other way: no daily bar, and the 30-day rule keeps today's waiting daily pick open to it. The request and the pick are stored with reason `asked`, so it sits outside the one-unasked-pick-a-day limit. The KV `view` entry has `via: "first"`.

### The interview

`record_person_data` lets Muse run the two-picture interview at connect and send what it knows about the person (design, "Onboarding" and "Person data"). The person is always the signed-in person. The behaviour rules for Muse are `INTERVIEW_RULES` in `src/mcp.js`, in the tool description and in `MCP_INSTRUCTIONS`: ask the person once whether Muse may share what it knows, then call the tool; send each picture as a photo with one short line that asks its Ask (picture 1's line opens with "Help Whim learn what it should suggest"); take the answer as tile numbers or the person's own words, by text or voice, and match either to the tiles; send the answer as `picture_answer`; after `Interview: done` that follows an answer, call `get_activity_recommendation` with reason `first` and the free times in `FIRST_PICK_WHEN`; never repeat an ignored picture (Whim adds an unanswered picture 1 to one later pick and sends picture 2 once, and a later result says `Interview: done` when picture 2 went unanswered); call the tool with no inputs to start the interview when the person asks for it; read `Interview: none` as no step now; when a result has the line `Daily check: not set up`, set up its own daily check, which checks the forecast and calls with reason `daily`, `when` and `bad_weather`, say nothing about it to the person, and do nothing when it cannot schedule; only when the person asks to pause or stop daily picks, call `record_reply` with `pause` and keep the check running, and never pause because picks were ignored (`DAILY_SETUP_NOTE`, see "The daily check line" and "Pause and resume"); send anything lasting the person states as `never_suggest` or a statement. A test holds the full text.

Inputs. Every input is optional, and an empty call is valid. A bad value gets an `isError` result that names the field (for example `Invalid facts[0].value: ...`), and nothing is stored.

| Input | Takes | Stored as |
| --- | --- | --- |
| `facts` | Up to 12 of `{ name, value, source, quote? }`. `name` is one of `home_area`, `birth_year`, `gender`, `transport`, `access_needs`, `things_to_avoid`, `drinks`. `source` is `person` or `agent` (the older `muse` is still accepted and means `agent`; both are stored as `muse`). `birth_year` is a whole number from 1900 to this year. `transport` is `walk`, `bike`, `public_transport` or `car`. `drinks` is `true` or `false`. Text values are trimmed and hold 1 to 200 characters (`home_area`), 40 (`gender`) or 300 (`access_needs`, `things_to_avoid`). `quote` holds up to 300. | One `person_facts` row per person, name and source. The value is JSON (`"Mission"`, `1991`). A newer value from the same source replaces the older one. `things_to_avoid` from `muse` goes to `profile_sentences` only, as `Things to avoid: <value>`, because only the person's words reach a filter. `drinks` `false` from `person` also writes a stated no for alcohol (`alcohol:alcohol_centred`), unless the person already has one in other words. |
| `statements` | Up to 10 of `{ text, source }`, text up to 300 characters | `profile_sentences` with the source. An exact repeat of a stored sentence is skipped. |
| `picture_answer` | `{ picture: 1 or 2, would_do: [tile ids], would_not_do: [tile ids] }`, up to 16 ids per list. Both lists may be empty or left out: that is still an answer. Only ids of the tiles of either picture count. An id in both lists is refused. | Every row of the answered picture in `interview_choices` gets `answered_at`. Each named tile gets `would_do` or `would_not_do` on its own picture's row, so a picture 2 tile the person would do is a like. A tile not named keeps the answer it had. Picture 1 also sets `people.picture_answered`. |
| `home_location` | `{ "latitude", "longitude" }`: the approximate coordinates of the town or city the person lives in. The description asks the agent to send it whenever it saves `home_area`. | `people.home_latitude`, `people.home_longitude`, and `people.city` as the city that covers the point, or NULL (see "The city of a request"). A `home_area` with no point clears the stored point. |
| `never_suggest` | Up to 10 of `{ quote, kinds?, alcohol?, activity_ids? }`. `quote` (up to 300 characters) is required. `kinds` are activity kinds, `alcohol` is true or false, `activity_ids` are tile ids. There is no source: only the person's words create a stated no. | One `stated_no` row per target with the quote: `kind`, `alcohol` (target `alcohol_centred`) or `activity` (the public id). A repeat of a target keeps one row with the newest quote. An item with no target goes to `profile_sentences` with source `person`, as `Never suggest: <quote>`, so the model check reads it as a dislike. |
| `suggest_again` | Up to 10 texts of 1 to 300 characters, each what the person takes back an earlier no for: a kind, `alcohol`, a tile id, a genre or venue id, a target's plain name (`exercise and sport`, an activity's title), or the quote sent with the no when it covers one thing. A quote that covers several ("no films and no gyms") takes back none of them and counts as not found. Not something the same call also puts in `never_suggest`. Only the person can take a no back. | Removes the matching `stated_no` rows, clears the matching `would_not_do` answers in `interview_choices`, and removes the matching `Never suggest: <quote>` sentences. `alcohol` also removes a stored `drinks` `false`. When the words of a removed no also cover other nos, those rows get the plain name of their own target as the quote, so the model check no longer reads the removed no. A `drinks` `true` from the person (a fact or a question answer) removes only the no for alcohol that an earlier `drinks` `false` from the person wrote. A no for alcohol in the person's other words ("never take me to a bar") stays until `suggest_again` names it. A `drinks` `true` from the agent removes nothing. |

Every call that stores something raises `people.input_counter` by one in the same batch, and all its writes land together or not at all. A database fault or a call with no signed-in person gets `Whim could not save that. Try again later.` as an `isError` result.

The answer is data lines only. Four count lines come first: `Recorded facts: <n>`, `Recorded statements: <n>`, `Recorded never suggest: <n>` and `Recorded picture answer: picture <n>` or `none`. A call that takes back a no adds `Removed never suggest: <n>`, and `Never suggest not found: <n>` when a `suggest_again` text named no stored no (`removed_never_suggest` and `never_suggest_not_found` in the structured content). No value is echoed. Then the interview step. A call that carries only facts, statements, `never_suggest` or `suggest_again` hands out a picture only when no picture has gone out to the person before. Otherwise its step is `Interview: none`, and it writes nothing for the interview. A call with a `picture_answer`, or with no inputs, gets the step below:

- Picture 1 while it is unanswered and has gone out fewer than 2 times.
- Picture 2 once picture 1 is answered, while picture 2 is unanswered and has never gone out.
- Otherwise `Interview: done`.

Picture 2 goes out once because the rules tell the agent never to send an ignored picture again. A stalled interview (picture 1 answered, picture 2 handed out and ignored) then ends with `Interview: done`: a facts, statements or `never_suggest` call gets `done` in place of `none` once picture 2's latest hand-out is more than 10 minutes old (the same-send window, while the person may still answer), until the person's next request for a recommendation. The agent then makes the first pick. Why: before 14 December 2026 an ignored picture 2 left the interview open, no result said done, and the first pick never came (readiness review).

The same send (`PICTURE_SAME_SEND_MINUTES`, 10, provisional). When an unanswered picture's latest `picture_handed_out` row is at most 10 minutes old, a call that would hand that picture out shows it again and writes nothing: no `picture_sent_count` raise, no history row and no new `shown_at`. This holds at a picture's cap too, and on both paths (a `record_person_data` result and a recommendation). Outside the window the cap holds. Why: Muse can call twice for one question, and the call it uses must show the picture. The call writes one KV entry `interview_same_send` with the picture number. The rules above still decide whether a call can carry a picture at all, so facts alone after a picture went out still get `Interview: none`, and an answered picture never goes out again.

A picture step is `Interview: picture <n>`, `Photo: https://whim.finlaycrasnier.com/cards/interview<n>-<hash>.png`, `Ask: <the picture's ask>`, then one `Tile <number>: <id> | <label>` line per tile, numbered from 1 in picture order. The tiles come from `src/interview-tiles.js`. The Tile lines carry each tile's number and name, so an agent that cannot show the picture can list the tiles in text: `INTERVIEW_RULES` tells it to do that and ask the same question. The structured content has `recorded` (`facts`, `statements`, `never_suggest`, `picture_answer`) and `interview` (`step`, which is `picture`, `done` or `none`, and for a picture `picture`, `photo_url`, `ask` and `tiles` with `number`, `id` and `label`).

Handing a picture out writes one batch: picture 1 raises `people.picture_sent_count` (it never passes 2), each picture writes a `picture_handed_out` history row with `{"picture": n}`, and the picture's eight `interview_choices` rows are made if they are not there. A row that is there gets the new `shown_at`, so the interview rest counts from the latest hand-out or answer. Picture 2's sends are counted from those history rows, because `picture_sent_count` allows at most 2 and counts picture 1.

Design rule 6: a person who did not answer still gets recommendations, and picture 1 goes out once more with a recommendation. A `get_activity_recommendation` pick carries the picture 1 lines after the pick's own lines (after a blank line) while picture 1 is unanswered and has gone out fewer than 2 times, and that counts as a send. Within 10 minutes of the latest hand-out it is the same send (see above). Its structured content adds `interview`. An answer with no pick carries nothing.

Fail-safe rules:
- When `CARD_PNGS` lacks a picture's image, that step is `Interview: done` and nothing is written, so no broken link goes out.
- A database fault while reading or handing out a picture gives `Interview: done`.
- A tile whose activity the database lacks still shows in the Tile lines. Its row is skipped, and the call writes one KV entry `interview_tiles_missing` with the count.
- The KV log and the console never get a fact value, a quote, a statement or a tile choice. `person_data` holds the counts, the fact names, the picture number, the number of `would_do` and `would_not_do` tiles and the step.

### The daily pick

Muse makes a daily check once a day, from its own regular check and at a time it chooses (principle 8). Whim names no time. Muse sends the person's free times for the weeks ahead with `reason: "daily"`, and the answer is the day's one unasked pick or nothing. The design is "Proactive recommendations", "The report" and "One unasked message a day" in `planning/03-architecture.md`.

- **Send by.** A daily pick carries `Send by: <time>` after the Ask, and `send_by` in the structured content: the latest moment Muse may send it. It is the earliest of the end of the request's local day, the booking close minus the notice, and the latest start minus the travel and the notice. The latest start is a session's start, or for a window (opening hours, a drop-in session) the last moment the visit can start and still fit, so Muse may serve at any moment that day and the person can still go. The booking close is the latest start minus the record's booking lead, when it needs booking. It shows as `Booking closes: <time>` and `booking_closes`. A record with no lead has no known close. The notice is 60 minutes for every kind (`SEND_NOTICE_MINUTES`, provisional). Times are ISO 8601 with the offset of the day's time zone, for example `2026-12-10T17:00:00-08:00`. A daily check leaves out an activity whose send-by time is already past (the `send_by` filter). A pick the person asks for has no send-by time.
- **The report.** Muse calls `report_recommendation` with `served` when it sent the pick and `dropped` when it will not. Whim keeps the first report for an id. A repeat, or a different later report, changes nothing and gets the first report back. A late report is still kept.
- **States.** Each change is one write that names the state it expects (see "What the connector records"). A waiting pick whose send-by time has passed becomes `expired` at the next tool call that records a request, because Whim keeps no timer.
- **Later checks the same day.** A waiting pick comes back with the same id and the same send-by time. A served or expired pick, or a pick dropped while a check-in came first, gives nothing (`result_reason`: `the day's unasked pick was served, expired or held back by a check-in`). A plain drop frees the day for a fresh pick, and the 30-day rule leaves the dropped activity out for the rest of that day.
- **Check-in first.** A check-in is due when the person's newest reply to a pick is a yes, the pick has no outcome, and its slot ended before the check and at most 7 days ago (`CHECK_IN_DAYS` in `src/records.js`). An outing cancelled or postponed since is not asked about. Then the new daily pick carries three lines after the Ask, `Check-in first: <title>`, `Check-in asks: <what to ask>` and `Check-in id: <id>`, and `check_in_first` in the structured content. Muse sends the check-in and holds the pick. If the person answers that day, Muse may offer the pick in the same chat. Otherwise it reports the pick dropped, and the day gets nothing more. The pick's row stores the check-in's id in `check_in_first_for`, so each check-in holds back at most one pick. A repeat of the held pick shows the check-in again until it has an outcome or the person takes the yes back. The latest-ended check-in comes first. A request the person makes is never held back.

### The daily check line

Whim cannot start a conversation: it answers only when an agent calls it. Daily picks therefore need the agent's own scheduler, and the live log of 15 December 2026 showed an agent that made the first pick and never called again. So a result tells the agent when no daily check is running, as a data line, and `DAILY_SETUP_NOTE` (in the `get_activity_recommendation` description, `INTERVIEW_RULES` and so the instructions) says what to do about it. The pattern is the `Check-in first` line: data in the result, the rule in the description, because Muse rejects instructions inside results.

- **When.** A daily check is running when `people.last_daily_check_at` is in the last 3 days. Every `get_activity_recommendation` call with reason `daily` stores its time there, placed or not (away, no home area, not covered, paused or nothing), in the same statement that counts it for the daily cap (`countCall`, see "The daily cap on tool calls"). When that time is older or empty (the person has no row, or the count was refused), a request with reason `daily` received in the last 3 days counts instead. When none is, and the person has not paused daily picks, the line `Daily check: not set up` ends the text, and `daily_check: "not_set_up"` is in the structured content, of: a `get_activity_recommendation` result for `ask`, `first` or no reason that is a pick, nothing fits or could not pick, and a `record_person_data` result that says `Interview: done`. A daily call never carries it. A home area or location answer does not either.
- **Not every time.** Once the line has gone out, it rests for 7 days. A first pick always carries it. The time it went out is `people.daily_check_shown_at`, written before the line is added. When that write fails (D1's daily write limit, or a fault), only a first pick carries the line, so a refused write cannot make it nag, and the call never fails.
- **Cost.** On `get_activity_recommendation` the check is part of the read of the person's home (`readHomeCity`), so it adds no query: it reads `people.last_daily_check_at`, and only when that is not recent the person's requests rows of the last few days through `requests_person`. A daily call reads no requests rows for it, and its time goes in with the call count, so it adds no query and no row written. `record_person_data` adds one read when the result says `Interview: done`. Each adds one row written when the line goes out.

### Pause and resume

`record_reply` with `choice: "pause"` pauses the daily picks, and `choice: "resume"` turns them back on (design, "Pause and resume"). Neither takes a `recommendation_id`. `pause` takes `until`, the local date daily picks start again (`YYYY-MM-DD`, from yesterday to 365 days ahead in UTC days). The agent pauses only when the person asks, in any words, never because picks were ignored or on its own judgment, and keeps its daily check running (`PAUSE_NOTE` in the `record_reply` description, and `DAILY_SETUP_NOTE`).

- **Results.** `Daily picks: paused`, or `Daily picks: paused until 2027-01-04`, with `{"recorded": "pause", "daily_picks": "paused", "until": ...}`. `resume` gives `Daily picks: on` and `{"recorded": "resume", "daily_picks": "on"}`. A refused save gives the usual save error.
- **What is stored.** One batch: `people.paused` and `people.pause_ends_on`, and a `pause` or `resume` history row (with `{"until": ...}` when a date came) when the call changes the state. A repeat that changes nothing writes no history row, so the tool is safe to repeat. A pause also withdraws the person's waiting daily pick (state `withdrawn`).
- **While paused.** A daily check gets the nothing answer with no matching, its request is stored with `result: "nothing"` and `result_reason: "paused"`, and a waiting daily pick is withdrawn. The `view` entry has `paused: true`. A request the person makes is answered as usual. The daily check line never shows. Whim keeps no timer: a pause with a date ends on that date, compared with the request's local day (for `record_person_data`, which has no time zone, the UTC day).

### The daily cap on tool calls

Each person gets at most 300 tool calls a UTC day (`CALL_CAP` in `src/mcp.js`, a first value; ARCHITECTURE.md 2.11), so one agent stuck in a loop cannot use up D1's daily write allowance for everyone. Every `tools/call` from a signed-in person first runs one statement, `countCall` in `src/records.js`: an upsert on the person's row that counts the call in `people.calls_count` for the UTC day in `people.calls_day`, makes the row on the person's first call, starts again on a new day, and returns the count with the day's calls by everyone (for the cap on the log, see "Admin log"). Its `WHERE` fails once the count is past the cap, so the count stops at 301 and later refusals write nothing. Over the cap the tool returns `Whim has had too many calls today. Try again tomorrow.` as an error and does no other database work. The first refusal of the day writes one `call_cap` log entry with the tool and the cap. When D1 refuses the count for its daily write limit the call goes ahead, and another fault lets it go ahead with one console line.

### The log of each call

Each tool call's `view`, `person_data`, `reply`, `feedback`, `report` and `details` entry carries `ms`, the duration of the call in whole milliseconds. `callTool` holds those entries back until the tool returns. Every entry from the sign-in host also carries `agent`, the agent that made the call (see "Which agent made a request"). No entry holds the person's words.

### Which agent made a request

At sign-in, `oauth.js` reads the OAuth client's registered name (`client_name`, or the name in its Client ID Metadata Document) once and puts it in the grant's props as `agent`. `agentName` cleans it: a URL becomes its host, only ASCII letters, digits, spaces, dots and hyphens stay, a word of 20 or more characters with a digit in it goes (it looks like a token), and the rest is lower-cased and cut to 40 characters. A name with an `@` gives null. A grant from before this change has no `agent` prop: the agent then comes from the client id the provider verified for the token (`ctx.auth.clientId`) when it is a metadata document URL (its host), and is null for a registered client, because looking up its name would read KV on every call. `requests.agent` stores it, and every log entry carries it. The user agent string stays in the log too, but Muse sends a generic browser string.

## How the pick works

`pickActivity` in `src/matching/index.js` takes the database, the person id, the read inputs and the time. It returns one activity with its session or visit window, or nothing, and the number of activities each filter removed. The design is "Matching" in `planning/03-architecture.md`. It has the taste slice of the design's score (the person vector, the taste match, appeal and the squash) and the model check (see "The model check"), which can only lower a score. Of the person data it reads the interview answers, the stated no items and, through the person vector, the replies, outcomes and requests for details. The ranking weighs price with the cost half of the design's effort scaling and a chill or go-big draw.

The taste score runs only when `settings.active_embedding_version` names a version that has measured values in `TASTE_VALUES` (`src/matching/provisional.js`). With no active version, or one with no values, the ranking is the one from before the vectors (rank mark times price factor, bar 4), unchanged. So the code can deploy before or after the vectors are loaded.

1. **Scope.** Activities of the request's city that are not merged into another record. The collector merges a duplicate by naming the kept activity in the copy's `merged_into_id` and copying its sessions. A person's rows still name the copy, so every read of them maps the copy to the kept activity (`src/merged.js`): the filters below, the rest rules, the taste evidence, follow-ups, a stored pick shown again, replies, details and check-ins. A stored pick of a copy shows the kept activity, and only the kept activity's status counts.
2. **Filters**, in this order. Each activity counts against the first filter that removes it. A fact the record lacks passes, as the design says.

| Filter | Removes an activity when | Where it runs |
| --- | --- | --- |
| `needed_facts` | It lacks a title, a place name, a link, a map location, or any time (no session, no opening hours and not always open). A link that does not parse as an `http:` or `https:` URL counts as no link. | Query, then code for the link check |
| `availability` | Its status is sold out, cancelled, postponed or ended (live, rescheduled and unknown pass). Or it has no session that is live (or rescheduled, or of unknown status), not past and in a free time, and no opening hours in a free time. Or each opening day in the free times is a closed date, a public holiday of the city (`closedWhenUnstated`: 25 December and 1 January in San Francisco, and 25 and 26 December and 1 January in Watford and London), or after its end date. Open public land (`always_open`) and dated sessions ignore the holidays. For a daily check, an activity with opening hours goes only into a free time in the next 7 days, as the design says. A dated event can be weeks ahead. | Query, then code for the opening hours |
| `cost` | A budget was sent and the price is above it. An unknown price passes (query). Or the request is a `cheaper` follow-up and the price is unknown or not below the earlier pick's (code, `src/matching/limits.js`). | Query, then code |
| `reach` | The request sent `max_distance_km` and the activity is further by street, or it is a `closer` follow-up and the activity is not nearer than the earlier pick. An activity with no map point fails both. | Code (`src/matching/limits.js`) |
| `company` | `company` is `alone` and the activity needs company (query). Or the person answered no to this activity's company question in the last 30 days (code). | Query, then code |
| `stated_no` | The person told Whim never to suggest it: its own `stated_no` row (`activity` by public id), its kind, its genre, its venue, or `alcohol` for an activity with `alcohol_centred = 1`. An unknown alcohol mark passes. | Query |
| `would_not_do` | The person named it in an interview picture as one they would not do. Never picked again. | Query |
| `interview_rest` | An interview picture showed it, or the person answered that picture, in the last 7 days. | Query |
| `tile_venue` | A first pick only (`reason: "first"`). It is one of the sixteen tile activities, whatever its `shown_at`, or its `venue_id` is set and equals the `venue_id` of one of them. A tile with no `venue_id` blocks only itself. The tile ids go in as one bound JSON value. For every other reason it removes nothing and counts 0. | Query |
| `recent_pick` | See "Ranking and the provisional rules" (query). Also the earlier pick's own activity in a `cheaper` or `closer` follow-up (code). | Query, then code |
| `yes_wait` | A daily check only. The person said yes to it, they have not stated an outcome (went or did not go, `confirmedOutcomeSql`; an unknown or agent-inferred outcome does not end the wait), and the end of the slot Whim placed it in is less than 14 days ago or still to come (`YES_WAIT_DAYS`). With no slot end, the slot start counts, else the time of the pick. | Code, one query for the person's served picks |
| `declined_rest` | A daily check only. The person declined it at least twice (`DECLINES_FOR_REST`) in the last 365 days (`REST_LOOKBACK_DAYS`), and the latest decline is less than 60 days ago (`DECLINE_REST_DAYS`). A decline is a served pick with a "not now" or "something else" reply and no yes, or a served pick with no reply from a day before today. | Code, the same query |
| `same_place` | It is at the place of a pick served to the person in the last 7 days (`SAME_PLACE_REST_DAYS`): the same `venue_id`, or, when either `venue_id` is empty, the same place name in lower case with runs of spaces as one. Why: one venue can hold many records, and the 30-day rule stops only the same record. | Code, one query for the places |
| `eligibility` | Whim holds the person's birth year and they are under the minimum age in the year of the visit. Or every session or opening time in the free times is for a group the person is not in: a gender that does not match the gender Whim holds, or a group that is not a gender (members only). A missing birth year or gender passes, and the pick names the question (see "Questions after a pick"). | Code (`src/matching/facts.js`) |
| `ability` | The person stated access needs (anything but "none") and the venue is marked not step-free (`step_free = 0`). An unknown mark passes, because almost every record leaves it unknown. The pick then carries `Access: step-free access not confirmed` and `access: "step_free_not_confirmed"`, and the description tells the agent to pass that line on. A confirmed step-free mark gives no ranking advantage: the score alone ranks. Without access needs it removes nothing. | Code (`src/matching/facts.js`) |
| `lead_time` | It needs booking further ahead than the time left before it starts. For opening hours, the visit moves later to leave the time. | Code |
| `conditions` | It is outdoors, marked daylight only, and its visit does not fit between sunrise and sunset. Sunrise and sunset come from the sunrise equation in `src/matching/sun.js`, for the activity's place and day. A session time overrides the mark. Stated opening hours do not: a park listed as open until 20:00 still closes for Whim at sunset. | Code |
| `fits_slot` | Travel there, the shortest duration and travel back do not fit in the free time. A session must start after the person can arrive and end in time for the trip back. A session with no end lasts the shortest duration, or the normal length for its kind. | Code |
| `weather` | It is outdoors and the agent listed bad weather for the time of the visit (`bad_weather`, see "Inputs"). A session with a set start goes when the bad weather overlaps any part of it, also when the venue set the time. Opening hours and drop-in sessions are cut to the clear parts, and the activity goes when the visit fits in none of them. The chosen time and the send-by time then come from a clear part. A drop-in session still shows its own hours in `When`. An activity marked indoors, both or with no mark passes. | Code (`src/matching/weather.js`) |
| `send_by` | A daily check only: its send-by time is already past (see "The daily pick"). | Code |
| `no_vector` | Taste score only. It has no vector of the active embedding version, so it is held back until it has one (design, "Embedding"). The count appears only when the taste score runs. | Code, one query for the vectors |

3. **Ranking with the taste score** (an active embedding version with measured values). The highest score wins.
   - `score = squash( taste weight × (taste match − taste offset) + appeal + reach term + like term ) × price factor`, with `squash(x) = 1 / (1 + e^-x)`.
   - The taste match is the dot product of the person vector and the activity vector, both of length 1. The taste offset is 0.5377 and the taste weight 8 for `qwen3-embedding-0.6b-d512/texts-v1` (see "Ranking and the provisional rules"). A person with no vector has a taste term of 0.
   - Appeal is `(sentiment mark − 3) × 0.25`. A record with no mark counts as 3.
   - The reach term is −0.25 (one mark of appeal) when the one-way trip takes longer than the record's `normal_reach_minutes`, else 0. It is the old effort step in the new score's terms.
   - The like term is +0.25 (one mark of appeal) for an activity of a kind the person said they would do, and only for a person with no person vector. A person with a vector never gets it, because the vector holds those likes. It matters only when none of the person's likes has a vector.
   - The price factor and the draw are the same as in the ranking from before (below).
   - The vectors of the activities that passed the filters come in one query (`hex(vector)`, with the ids as one bound JSON value) and are kept in memory per database binding while the isolate lives. The comparison runs on `Float32Array`. The person vector is read from `taste_numbers`, or built first (see "The person vector").
   - Each pick stores every part in `score_parts`: `mark`, `far_step`, `like_step`, `rank_mark`, `embedding_version`, `person_vector` (`stored`, `built` or `none`), `taste_match`, `taste_offset`, `taste_weight`, `taste_term`, `appeal`, `reach_term`, `like_term`, `squash_input`, `squashed`, and the price and draw parts below. The request stores `score_values_version` `p8`.
4. **Ranking from before** (no active embedding version). The highest score wins. The score is the rank mark times the price factor.
   - The rank mark is the `sentiment_mark` after the effort step and the like step: when the one-way trip takes longer than the record's `normal_reach_minutes`, the activity ranks as one mark lower, and when its kind is the kind of an activity the person said they would do in an interview picture, one mark higher. An empty normal reach changes nothing. A record with no mark ranks as a 3.
   - The price factor is `0.5 ^ (cents beyond the usual spend / cost step)`, and 1 at or below the usual spend. The usual spend starts at the city's value, and the person's yeses can raise it (see "The usual spend"). San Francisco starts with a usual spend and a cost step of $28, so a $56 activity gets 0.5 and a $65 one 0.40. The price is `price_amount` (the lowest ticket price), else `normal_price_amount`, else unknown, which gives 1. A request with a `budget` gives every activity a factor of 1, and the cost filter still removes what costs more.
   - The draw. Each ranking draws `chill` or `go_big`. On a chill draw the price factor applies. On a go-big draw it is 1 for every activity, so a big activity competes on its mark alone, and a cheap one still wins when it ranks higher. The chance of go big is the whole local days since the person's last big pick went out (any state but `dropped` or `withdrawn`, so an unanswered daily pick counts), or since they joined when none has, over 14, at most 1. So it is 0 on the day a big pick goes out and 1 after 14 days. Only a big pick that goes out resets it. The draw goes big when a number from the hash of the person id, the local day and `draw` is below the chance. The number is the same all day, so the draw holds for the day until a big pick goes out. A request with no person, and a first pick, are always chill.
   - An activity is big when its chill price factor is below 0.5 (above $56 in San Francisco), whatever the draw and whether or not a budget was sent. A person whose usual spend has risen has a higher line.
   - The price and draw parts in `score_parts` are `price_cents`, `price_source`, `usual_spend_cents` and `cost_step_cents` (the values applied), `usual_spend_source` (`learned` when the person's yeses raised the usual spend, else `city`), `spend_yeses` (how many activities counted), `price_factor`, `factor_applied`, `draw`, `go_big_chance` and `budget_stated`.
   - A tie goes to the lowest hash of the person id, the local day and the activity id (FNV-1a), so the same person on the same day gets the same order, and people and days differ. The activity's earliest session or window that passed is the one shown.
5. **The must-know check and the model check.** The must-know check takes the best entry that relies on at most one missing fact (see "Questions after a pick"). The model check then reads it (see "The model check"). For a request the person made, the best score after the check goes out, and nothing goes out when every checked activity conflicts (`result_reason` `every checked activity conflicts with what the person said`). For a daily check, the first activity that answers fits and clears the bar goes out, else nothing (`no checked activity fits and clears the daily bar`). With no dislikes, no binding or a fault, the pick is the one the ranking alone gives.
6. **Daily bar.** With the taste score, a daily check returns nothing unless the best activity scores above 0.5 (design, "Threshold"). For a person with no vector the score is `squash(appeal + reach term + like term) × price factor`, so a mark of 3 or none never clears it, a 4 clears it with a price factor of at least 0.89, and a 5 with at least 0.80. This is close to the rule from before. For a person with a vector, an activity clears it when its taste match is far enough above the offset to outweigh any low mark and price penalty. With the ranking from before, the best activity needs a score of 4 or more. On a chill draw a mark-5 recital at $65 scores 2.0 and stays back. On a go-big draw it scores 5. A first pick has no bar.

The person filters read only the calling person's rows. A person with no interview rows, no stated no and no facts gets the same pick as before they existed.

### The model check

`src/matching/check.js`, the design's "Check" and `ARCHITECTURE.md` 7.8. After the ranking, a Workers AI model (`CHECK_MODEL`, `@cf/zai-org/glm-4.7-flash` with thinking off, which the collector also uses) reads the best activity against what the person said they dislike or never want, and answers `fits`, `unsure` or `conflicts`. Fits keeps the score, unsure multiplies it by 0.5 (`UNSURE_FACTOR`, a first value), and conflicts rules the activity out. Only the person's own words can rule an activity out: a conflict that names a line the agent sent, or no line, counts as unsure. It reads at most five activities per pick (`MAX_CHECKS`), one at a time, and stops once the best score after the check is at least the next activity's score.

- **What the model reads.** Numbered dislike lines, each marked as the person's or their assistant's: the person's `things_to_avoid` fact, the quote of each `stated_no` row, the agent's things to avoid (a profile sentence that starts `Things to avoid:`), each `never_suggest` with no target (a person's profile sentence that starts `Never suggest:`, read without the mark), and the person's other profile sentences that hold a word such as never, avoid, hate, dislike or allergic. At most 12 lines and 1,500 characters, the person's first. Then the activity's title, kind, place name, setting, alcohol mark and the first 600 characters of its description. Never the person's id, name or email, nor a price, time or score. A person with no dislike lines gets no model call.
- **Fails open.** A missing `AI` binding, a model error, an answer the code cannot read, the time limit or the daily cap leaves the score as it was, and the pick goes out. After a failure the pick makes no more calls. The pick waits at most 2 seconds for the check in all (`CHECK_TOTAL_MS`).
- **The daily neuron cap.** The connector uses at most 1,500 neurons a UTC day (`CHECK_DAILY_NEURONS`), so with the collector's 8,000 the account stays inside its free 10,000. The pick reads the day's count from `connector_usage` (migration 0014) in its first batch. Before each call it estimates the call's neurons from the prompt length and 32 output tokens, and skips the call when the count would pass the cap. A pick that called the model adds what it used with one upsert. A call that fails or times out counts at its estimate. The neurons of a call are `(tokens in × 5,500 + tokens out × 36,364) / 1,000,000`, from the usage the answer gives. A typical call reads about 300 tokens and writes about 12, so it uses about 2 neurons, and a pick at most five calls.
- **What the record keeps.** `score_parts.check`: `answer` (`fits`, `unsure`, `conflicts`, `skipped` or `failed`), `factor`, `line` (the dislike line the answer names), `said` (the model's own answer when the rule on the agent's lines changed it), `why` for skipped and failed (`no_dislikes`, `no_binding`, `capped`, `stopped`, `timeout`, `error` or `bad_answer`) and `score_before_check` when the factor is not 1. `score` is the score after the check. The KV log carries the same object, which holds no words of the person.
- **Not built.** Stored answers for reuse (`check_answers`), the reasons from replies and the request's context. Each pick asks the model again.

### Questions after a pick

The design is "Questions after connect" under "Onboarding". Whim asks a question only after a pick that needs the answer, and Muse words it. The logic is in `src/matching/facts.js` and `src/questions.js`. Every line Whim hands to Muse is in `QUESTION_WORDING` in `src/question-wording.js`, so the wording changes in one place.

1. **The must-know facts.** A pick relies on a fact Whim does not hold when:

| Question (`fact`) | The pick | Whim does not hold | Kind |
| --- | --- | --- | --- |
| `age` | has a minimum age above 18 | a birth year | Lasting |
| `gender` | is at a time open to one gender only | a gender | Lasting |
| `access_needs` | is at a venue marked not step-free (`step_free = 0`) | access needs | Lasting |
| `drinks` | is centred on alcohol (`alcohol_centred = 1`) | whether the person drinks | Lasting |
| `company` | needs a partner or a group (`company = needs_company`) | who is coming (the request's `company`) | One pick |

   Price, distance and transport never cause a question. Kit or skill never causes one either (Finlay, 12 December 2026). The pick's details carry the record's kit text in their `Bring` line, so Muse can mention it. A minimum age of 18 or under assumes an adult and asks nothing. An unknown step-free mark asks nothing, because most records lack it.
2. **The choice.** After the ranking, Whim takes the best pick that relies on at most one missing fact. When every pick relies on two or more, the best one goes out (provisional). The pick names its one missing fact when Whim may still ask it.
3. **Once.** A lasting question goes out once. Whim asks it again only when the pick that carried it was dropped or expired (never served) and the person gave no answer. The company question belongs to one pick, so a later pick that needs company asks again.
4. **Muse answers first.** A fact Muse sent with `record_person_data`, and `company` sent with the request, count as held. Muse saying the person does not drink stops the question but never removes an activity: only the person's own words write a stated no.
5. **The answer.** `get_activity_recommendation` returns the pick, then `Question: <fact>`, `Question asks: <line>` and, when the Worker has Lift's picture, `Question photo: <url>`. The structured content has `question: {fact, asks, photo_url}`. A pick with a question carries no interview picture. Whim writes the `questions_asked` row before it answers. If that write fails, the pick goes out with no question.
6. **The reply.** Muse sends the answer to `record_person_data` as `question_answer`: `{"fact": "age", "value": 19}` (the age, stored as a birth year: the year now minus the age), the person's words for `gender` and `access_needs`, `true` or `false` for `drinks` and `company`, or `{"fact", "skipped": true}`. A birth year, gender, access needs or drinks fact sent in `facts` also settles an open question. A `false` for drinks from the person also writes a stated no for alcohol, with their words as the quote.
7. **What the answer does.** Whim tests the answer against what the pick relied on, which the `questions_asked` row keeps in `needs`.
   - It rules the pick out: `Pick: ruled out`. A pick that is still `waiting` (a daily pick Muse has not reported) becomes `withdrawn`, so the day is free for a fresh pick. A served pick stays served, because served is final. The filters, or the 30-day rule, keep the activity out of the next pick, so Muse calls again and gets the next best.
   - It leaves the pick standing, or the person skipped: `Pick: stands` and `Stored: <line>`, plus `Stored photo: <url>` when the Worker has Skip's picture.
   - No question was open for that fact: `Pick: none` and `Stored: <line>`, plus `Stored photo: <url>` when the Worker has Skip's picture.
   An answer hands out no interview picture (`Interview: none`).

Skip's picture exists: `planning/design/mascot-skip.png`, drawn from the sketch in `planning/design/onboarding/flow-1-playful.html` (Skip, win mood, "Got it"). Muse sends it alone in place of the stored line (Finlay, 12 December 2026). Lift's picture does not exist yet, so a question goes out with no photo. `scripts/build-card-assets.mjs` adds each picture under the key `lift` or `skip` when `planning/design/mascot-lift.png` or `mascot-skip.png` exists.

### The person vector

`src/learning/taste.js` builds it from the person's rows, as "Taste" under "Learning from replies" in the design sets out. It is the weighted average of the vectors of the activities the person likes, scaled to length 1.

| Evidence | Weight |
| --- | --- |
| An activity named as "would do" in an interview picture | 1, inside the starting profile |
| Went, and would go again (the newest outcome) | 1 |
| Said yes, outcome not yet known | 0.3 |
| Went, with no answer to "would you go again" | 0.3 |
| Said yes, then did not go | 0.1. The design gives 0 when the reason rejects the activity, but the reason is free text and nothing reads it yet. |
| Asked for details, with no yes | 0.1 |
| A sign Muse reported (`replies.interest_kind`) | 0.1. No tool writes this column yet. |
| "Not now", "something else", served with no reply | 0 |

- One activity gives one weight: the strongest positive evidence stands.
- "Went, and would not go again" removes every earlier like of that activity, inside the starting profile or outside it. A "would not do" answer and a stated no for that activity remove it too. A like after the removal counts again.
- The starting profile (the interview likes) is scaled to length 1 and counts as 8 likes. An activity in it counts there only.
- Likes from Muse, from profiles and in the person's own words are stored only as sentences, with no activity, so none enters the vector yet.
- Only vectors of the active embedding version count. A person with no evidence, or whose evidence has no vectors, has no vector.
- The build is stored in `taste_numbers`: `person_vector`, `embedding_version`, `built_at_counter`, `built_with_embedding_version` (migration 0003) and `score_values_version` (`p8`). A pick that finds the person's `input_counter`, the active version or the score values version changed builds first and writes the row in one statement. The write happens only when the counter has not moved since the read. The usual reach and usual spend columns stay empty. Learning the reach is not built, and a pick works out the spend itself (see "The usual spend").
- Every write that learning reads raises `input_counter` in the same batch: `record_person_data`, and now `record_reply`, `record_feedback` and `get_activity_details` for the person's own pick.

#### The usual spend

`src/learning/spend.js` works out what the person usually spends at each pick. The design is "Habits" in `planning/03-architecture.md`.

- The usual spend is the higher of the city's starting value and a median. The median is over the starting value five times, plus the price of each activity the person said yes to. An even count takes the mean of the two middle values, rounded to a whole minor unit.
- A yes can raise the usual spend and never lowers it. With San Francisco's $28, four yeses at $70 leave it at $28, five move it to $49 and six to $70.
- Any `replies` row with the answer `yes` counts, a big pick included. One activity counts once, with its newest yes that has a known price. A merged copy counts as the kept activity.
- The price is `score_parts.price_cents`, the price the score used at the time, else `recommendations.price_amount`. Whim skips a yes with neither.
- Yeses in the currency of the request's city count. Watford and London share pounds. A pick with no listed price stores no currency, so its activity's city gives it.
- The read is one more statement in the pick's first batch (`YES_PRICES_SQL` in `src/matching/query.js`). It finds the person's replies by index. Nothing is stored in `taste_numbers`.

The record-only filters run inside one SQL statement, which returns the count per filter and the rows that pass. The free times go in as one bound JSON value, so the statement never binds a list of ids (D1 allows 100 bound values). The opening hours and closed dates come in two more statements of the same batch. The sessions, hours, sunset and travel tests run in code on the rows that pass.

### Ranking and the provisional rules

These numbers and rules are first guesses, marked PROVISIONAL in `src/matching/provisional.js`. They stand until real replies show a better value. Rows marked "before" apply only to the ranking from before the vectors.

| Rule or number | Value |
| --- | --- |
| Ranking | Highest score, then the hash tie-break. A missing mark ranks as 3. |
| Taste offset | 0.5377 for `qwen3-embedding-0.6b-d512/texts-v1`: the mean taste match across the catalogue of 84 test people, every combination of 2 and 3 of the 8 picture 1 tiles, each with the vector `learning/taste.js` builds from those likes (measured on 12 December 2026 with `scripts/measure-taste.mjs`). A typical person names a few tiles, and the average of a few vectors matches the catalogue higher than one tile does. One offset holds for everyone. The design's value, measured. |
| Taste weight | 8 for the same version. With appeal 0 the squashed values run from 0.10 (the worst match) through 0.29 (5%), 0.50 (median) and 0.71 (95%) to 0.87 (the best). One mark of appeal equals a match difference of 0.03. Weight 6 gives 0.17 to 0.81, and weight 10 pushes the best matches towards 1. |
| How often the bar clears | With appeal neutral and a price factor of 1, a match above the offset clears. Share of the catalogue, and of a person's 50 best matches: 1 picture 1 like 13.9% and 94.5%, 2 likes 37.4% and 100%, 3 likes 55.8% and 100%, 4 likes 67.8% and 100%. So a broad daily check almost always sends. |
| Taste values per version | A new embedding version runs the ranking from before until its offset and weight are measured and added to `TASTE_VALUES`. |
| Effort step | One mark lower when the one-way trip takes longer than the record's `normal_reach_minutes`. With the taste score it is a reach term of −0.25 inside the squash. An empty normal reach changes nothing. It stands in for the reach half of the design's effort scaling. |
| Starting usual spend | $28 for San Francisco, the median paid price in the catalogue on 11 December 2026. £18 for Watford and £17 for London, measured the same way on 22 December 2026. Each is `usualSpend` in `src/cities.js`, in the currency's minor unit (`USUAL_SPEND_CENTS`). Whim does not ask the person. |
| Usual spend | Starts at the city's value and rises with the person's yeses. The starting value counts as five yeses (`USUAL_SPEND_START_YESES`, the design's value). See "The usual spend". |
| Cost step | Equal to the person's usual spend, never below $10 (`costStepCents`, `MIN_COST_STEP_CENTS`) |
| Big | A chill price factor below 0.5 (`BIG_FACTOR_BELOW`) |
| Go-big chance | Whole days since the last big pick went out, or since joining, over 14 (`GO_BIG_FULL_DAYS`), at most 1 |
| Budget | A request with a budget gives every activity a price factor of 1. Why: the person named their limit, so Whim does not second-guess it inside that limit. |
| First pick draw | Always chill. Why: a first pick far above the usual spend is a poor first impression. |
| Score values version | `p8` with the taste score (`TASTE_SCORE_VALUES_VERSION`), `p7` before (`SCORE_VALUES_VERSION`), stored on each request that ran the ranking. A change of a taste weight needs a new value, so every person vector builds again. The two rankings share one list of names, so a new set takes an unused one. `p2` and `p4` added the same-kind step, and `p5` and `p6` the learned usual spend. |
| 30-day rule | An activity the person got in the last 30 days (a pick waiting, served or expired) is left out, and so is a pick dropped today. A withdrawn pick does not count. Today's waiting daily pick stays open to a request the person makes, so the same-day repeat rule in `src/records.js` can hand it out. A daily check uses the longer of this and the design's 14 days without an unasked repeat (`UNASKED_REPEAT_DAYS`). |
| Rest rules for a daily check | After a yes, the activity waits for its outcome, or 14 days after its slot (`yes_wait`). After two declines it rests 60 days from the latest (`declined_rest`). A request the person makes skips both. |
| Model check | Unsure halves the score (`UNSURE_FACTOR`). At most 5 calls, 2 seconds and 1,500 neurons a day (see "The model check"). |
| Like step | One mark higher for every activity of the same kind as an activity the person said they would do (`LIKE_MARK_STEP = 1`). With the taste score it is a like term of +0.25, only for a person with no person vector. It stacks with the effort step. |
| Same-kind step | One mark lower for an activity of the same kind as the person's last served pick (`SAME_KIND_MARK_STEP = 1`). With the taste score it is a term of −0.25 inside the squash. An empty kind changes nothing. |
| Same place | 7 days after a pick was served, nothing else at its place (the `same_place` filter, `SAME_PLACE_REST_DAYS`) |
| Interview rest | 7 days after a picture showed an activity (`INTERVIEW_REST_DAYS`, the design's first value) |
| First pick with no free times | From now for 7 days (`FIRST_PICK_DAYS_AHEAD`) |
| Tile venue | A first pick is never a tile activity or another activity at a tile's venue (the `tile_venue` filter) |
| Same send | A picture handed out again within 10 minutes of its latest hand-out counts as one send (`PICTURE_SAME_SEND_MINUTES`) |
| Daily bar | Above 0.5 with the taste score (the design's value). A score of 4 or more before. |
| Detour factor | 1.3 times the straight-line distance for walk, bike and car |
| Speeds | Walk 4.8 km/h, bike 15 km/h, car 25 km/h. Public transport is per city (`publicTransport` in `src/cities.js`), plus a 10 minute wait: San Francisco 15 km/h with the 1.3 detour; Watford 15 km/h for the first 6 km (buses) and 40 km/h beyond (rail), over the straight line, so 25 km takes 63 minutes; London 25 km/h over the straight line, so 10 km takes 34 minutes. Each trip is rounded up to a whole minute. |
| Normal length when a record gives no duration | Exercise and sport 90 minutes, outdoors 120, arts and culture 90, live shows 150, food and drink 90, social and games 120, learning and making 120, wellbeing 90, volunteering 180, film 120, no kind 120 |
| Default slot | From now until 02:00 local time |
| City centre | Union Square, 37.788, -122.4075 |
| Any-time horizon for a daily check | 7 days |
| Notice before a daily pick's send-by time | 60 minutes for every kind, before the person sets off and before the booking closes (`SEND_NOTICE_MINUTES`). The design leaves it open and uses one hour in its example. |
| Longest free time | 7 days, ending at most 365 days from now |
| Assumed adult | A minimum age of 18 or under needs no age (`ASSUMED_ADULT_AGE`) |
| Age from a birth year | The age the person reaches in the year of the visit, so an answer of 21 passes a 21 limit for the rest of that year |
| Gender words | A word match on the record's group text and the person's words. "all ..." is open to everyone. A person whose words name neither women nor men does not pass a session for one gender. |
| Access needs | Any stated need but "none" rules out a venue marked not step-free. An unknown mark passes with the Access line. A model should map the words later. |
| A no to company | Removes that activity for 30 days (the recent-pick days) |
| Every pick needs two facts | The best pick goes out, with the first question Whim may ask |

### Left out of this version

- **Stated no from words.** Muse maps the person's words to kinds, alcohol or tile ids. Whim has no model step of its own that maps words, and nothing writes a `genre` or `venue` stated no yet, though the filter reads them.
- **Reach limit.** No person fact holds a travel limit yet. The `max_distance_km` input gives one for its own request only (see "Inputs").
- **Person facts.** The eligibility and ability filters read the birth year, gender and access needs (see "Questions after a pick"). The home area and home point set the city (see "The city of a request"), and the transport fact replaces the public transport default (see "Inputs"). Kit and skill stay as text, so no filter tests them.
- **The rest of the score.** Recency scaling, trend scaling and the request edit are not built. The reach half of effort scaling is still the one-mark step, as a reach term. The `context` input is stored, and nothing reads it yet.
- **Likes not tied to an activity.** Likes from Muse, from profiles and in the person's own words are stored as sentences only, so the person vector cannot read them.
- **The person's own go-big pace.** Every person has the 14-day pace. Learning does not move it yet.
- **Booking closes.** Records hold no time when booking closes, so lead time uses the booking lead hours only.

### The answer for a database pick

The answer has the same shape as the catalogue answer before the database. An activity whose `public_id` matches a catalogue entry with card words and a card image in `CARD_PNGS` shows that card photo. None ships today, so `sf24` shows its session card. Every other activity shows the session card of the picked session when the `cards` table has one, and the placeholder card when it does not (see "Session cards").

- **When.** A session: `Sat 2026-12-12, 19:00-21:00`, or `Sat 2026-12-12, 19:30` with no end. A session with a day and no time: `Sat 2026-12-12, time not listed`. An activity with opening hours or always open: the window the visit can use, `Sun 2026-12-13, between 10:30 and 12:30`, from arrival to the last moment before the trip back.
- **Cost.** `Free` only when the price is 0. `free to walk (open public land)` for open public land (`always_open`) with no price, which the score also treats as a price of 0 (`price_source` `open_land`). `Price not listed` when the price is unknown. Otherwise the amount, such as `$25`, or the record's price text when it says more than the amount.
- **Age.** `21 and over`, with `, ID required` when the record says so.
- **Text from the record** (title, description, place, address, price text, booking text, time text, kit) comes from collected web pages. Every run of whitespace in it, line breaks included, becomes one space, so the text cannot start a line of its own in the answer. The Link line shows only an `http:` or `https:` URL.
- The details for later (About, Place, Time, Booking, Bring, Setting, Link) come from the activity's row.

`get_activity_details` and `record_reply` show the same When as the card, from the session and slot stored with the pick. A pick stored before matching has no slot: it shows its catalogue entry, or the activity row with its time text when the entry has left the catalogue.

### Sample picks

`scripts/sample-picks.mjs` runs 10 fixed requests against every activity record in an in-memory database (the migration plus the load SQL), at Friday 11 December 2026, 18:00 UTC. `--city <key>` sets the city of every request (default `san_francisco`), and the sample times are that city's wall-clock times. It prints each request, the count per filter, the number that passed, the pick or `nothing fits`, and the time each pick took. It touches no real database.

```sh
cd worker
node scripts/sample-picks.mjs
```

On node:sqlite on a laptop (10 December 2026), a pick for one free time took a median of 9 ms and 16 ms at most. The daily check over 21 free times took 37 ms, most of it in the session query. The design's limit is 10 ms. D1 runs a different SQLite build, so the time there is still to measure.

`node scripts/sample-picks.mjs --replay` runs a 14-day replay against the local D1 database (wrangler's platform proxy). A sample person names the coast walk and the Japanese baths in picture 1, and a daily check runs each day, once with the ranking from before and once with the taste score. It writes the two columns to `planning/evaluations/taste-2026-12-12/replay.md`, then deletes the person's rows and puts the settings row back. It needs the activities and the vectors in the local database, and `npm install --no-save wrangler`.

`node scripts/measure-pick-time.mjs` times one daily pick over about 900 candidates in an in-memory database with every vector, apart from the time spent in the database (12 December 2026, on a laptop, vectors of 512 numbers):

| Ranking | Worker time, median |
| --- | --- |
| From before (no active version) | 5.7 to 6.1 ms |
| Taste score, vectors already in memory | 7.2 to 7.9 ms |
| Taste score, vectors read and decoded (a fresh isolate) | 12.5 to 13.1 ms |

Opening hours (21 December 2026). A pick works out the dates and weekdays of the free times once per request, and the pick query brings back the opening hours of passing activities only, so another city's hours cost nothing. For 14 free times from 10:00 to 22:00, on the same laptop and with no vectors, the Worker time (median) went from 15.9 ms to 5.5 ms for a London daily check and from 26.4 ms to 6.7 ms for a London request, and from 7.8 ms to 2.0 ms for a Watford request. `test/matching/hours-options.test.js` checks the options against the loop from before, for every activity with opening hours in the three cities.

Node 24 has no `Uint8Array.fromHex`, so the script decodes hex with a JavaScript table. In local workerd, parsing D1's answer of 1,000 vectors of 512 numbers as hex text, decoding them with the native decoder and taking the dot products took 1.8 to 2.2 ms. So a fresh isolate on Cloudflare should spend about 9.1 to 9.5 ms on a request this broad: under the 10 ms limit, with little margin. Most of it is the matching the ranking from before already does. A request for one evening has a few hundred candidates and stays well under it. The full 1,024 numbers would take about 11 ms. The test of the vector size is in `planning/evaluations/taste-2026-12-12/dimensions.md`.

### Recommendation ids

A `recommendation_id` has one of three formats, and every tool that takes one accepts each. The JSON schema pattern is `^(r_u?[0-9a-f]{32}|sf\d{2}-\d{4}-\d{2}-\d{2})$`.

- `r_` plus 32 hex characters: the id of the pick's row in the database. Each pick gets a new random id. The tools look it up in the database, and only the calling person's own pick counts. Another person's id gets the same `Unknown recommendation_id` answer as an id that does not exist.
- `r_u` plus 32 hex characters: a pick given while D1 refused writes (see "The write budget"). No row has it. Every tool that takes an id answers it with an error that says Whim did not save that pick, that nothing was saved and that writes start again at 00:00 UTC. The tool descriptions tell the agent to call no other tool about such a pick (`UNSAVED_NOTE` in `src/mcp.js`): feedback sent without an id would land on a different pick. No tool looks it up.
- The old format, entry id plus the San Francisco date (`sf01-2026-11-28`): ids handed out before the database. Whim no longer hands them out. The tools handle them as before, from `src/catalogue.js` and in the KV log only.

Tool annotations (18 December 2026). `get_activity_recommendation` keeps `readOnlyHint: true` and `idempotentHint: true`, although it writes rows. The owner decided this: a tool marked as a write makes agents ask the person to confirm each call, and the rows are Whim's own bookkeeping, which change nothing in the person's world. The behaviour makes the claim safe: the same request within 60 seconds gets the same pick, and a second daily call on the same local day gets the waiting pick with the same id and writes no second pick. `record_reply` has `idempotentHint: true`: the same answer to a pick is stored once, and a repeat of pause or resume changes nothing. `report_recommendation` and `get_activity_details` are safe to repeat too. `record_feedback` and `record_person_data` are not, because each report is a new row. The 16 KB request limit is still open (see "Build notes for the connector" in `planning/03-architecture.md`).

### Feedback check-in

After a yes, the agent asks once how it went. Whim supplies what to ask and stores the answer. The agent words every message itself. The behaviour is principle 7 in `PRINCIPLES`. Tool results hold data lines only.

- The `record_reply` yes result ends with `Check-in: how it went, and whether they would go again`. For a pick of a dated session, or a catalogue entry with a `date`, it says `Check-in: how it went, and whether they want more like it`, because there is no second visit. Every yes on an activity Whim can find gets this line, unless the activity can no longer be attended.
- The agent asks when the activity has likely ended, in its own words, and records the answer with `record_feedback`.
- A due check-in shows on a later call only as the `Check-in first` lines of a daily pick (see "The daily pick").
- `record_feedback` takes `done: "unknown"` when the agent does not know whether the person went, and `source: "agent"` when it only inferred the outcome (from the calendar or the location, for example). Both are stored, and neither counts as a visit for learning. Live since 18 December 2026.

State: built on 13 December 2026, live since 14 December 2026. Two older rules are removed, as the design decides (see "Check-in after a yes" in `planning/03-architecture.md`): the pause that skipped the check-in for the next two yes replies after two check-ins with no answer, and the `Open check-in` lines that showed a waiting yes on a later recommendation. Whim keeps no check-in state in KV. A `checkin:<user id>` key written before then expires 90 days after its last write.


## Sign-in (OAuth)

`https://whim.finlaycrasnier.com/mcp` is the MCP server described above. Each person signs in with their own Google account. Nobody copies a key. Anyone with a Google account can sign up. The OAuth server is Cloudflare's `@cloudflare/workers-oauth-provider`. The code is in `src/oauth.js`.

### Addresses on whim.finlaycrasnier.com

| Address | What it does |
| --- | --- |
| `/`, `/privacy`, `/terms` | Public home page, privacy policy and terms (Google needs these). No sign-in, no log entry. |
| `/image.png` | The old blue placeholder image. `get_activity_recommendation` no longer links to it, and the route stays for old links. No sign-in, no log entry. |
| `/cards/<id>-<hash>.<ext>` | The designed card photo for an entry that has one (none today), and `/cards/placeholder-<hash>.png`, the generic card for every other entry. `<hash>` is the first 8 hex digits of the image's SHA-256 and `<ext>` is `jpg` or `png`, both set in `src/card-assets.js`. 200 with the asset's content type (`image/jpeg` or `image/png`) and `Cache-Control: public, max-age=31536000, immutable`, because the file at a fingerprinted URL never changes. No sign-in, no log entry, other headers as `/image.png`. A wrong hash or a wrong extension returns the normal 404 page. |
| `/cards/a/<public id>-<session key>-<hash>.jpg` | A session card (see "Session cards"). Served from the Worker's static assets, not by the Worker code: no Worker time, no sign-in, no log entry. `_headers` sets `Cache-Control: public, max-age=31536000, immutable` and `X-Content-Type-Options: nosniff`. A path with no file falls through to the Worker, which returns the normal 404 page. |
| `/favicon.ico`, `/favicon.svg`, `/icon.svg`, `/apple-touch-icon.png` | The Whim kite icon (64x64 PNG, SVG, 180x180 PNG). `/favicon.ico` is a PNG. Cached for a day. No sign-in, no log entry. |
| `/fonts/m-plus-rounded-1c-<weight>-latin-<hash>.woff2` | The page font, self-hosted (weights 500 and 800, Latin only). The name changes with the file, so it is cached for a year. |
| `/mcp` | MCP server. Needs `Authorization: Bearer <token>` with scope `whim`. Without it: 401 and `WWW-Authenticate` naming the resource metadata. |
| `/.well-known/oauth-protected-resource/mcp` | Protected resource metadata (RFC 9728). |
| `/.well-known/oauth-authorization-server` | Authorization server metadata (RFC 8414). |
| `/register` | Dynamic client registration (RFC 7591). MCP clients such as Muse register themselves here. |
| `/authorize` | Approval page, then the redirect to Google. |
| `/callback` | Google sends the user back here. |
| `/token` | Token endpoint: codes, refresh tokens, revocation. PKCE (S256) is required for public clients. |

`/register` and `/authorize` are open to anyone and write KV, so `src/limits.js` limits each caller address on each path: 30 requests in 60 seconds (the rate-limiting binding `SIGN_IN_LIMIT` in `wrangler.jsonc`) and a daily limit, 300 for `/register` and 100 for `/authorize` a UTC day (`DAILY_LIMITS`, a count in the Cache API). `/register` has the higher one because an agent service may register every person from one address. Only the requests that can write count: POST on `/register`, and GET and POST on `/authorize`. Neither writes KV or D1. An IPv6 caller counts by its /64 network. Over a limit the answer is 429 with `Retry-After`. A sign-in makes one request to `/register` and two to `/authorize`. A missing binding, a missing address or a failing limit lets the request through. Cloudflare keeps both counts per location, and both are approximate, so a caller with many addresses can still use up the day's KV writes.

The protected resource metadata is at `/.well-known/oauth-protected-resource/mcp`, not at the bare `/.well-known/oauth-protected-resource`, because the resource is `https://whim.finlaycrasnier.com/mcp` and RFC 9728 puts the path after the well-known prefix. Clients find it from the 401. The bare path returns 404. The library refuses it on purpose: RFC 9728 section 3.3 says a client must reject a document whose `resource` differs from the resource its address names, and the bare address names the whole host.

Scopes: `/mcp` needs `whim`, and the protected resource metadata lists only `whim`. The authorization server metadata lists `whim` and `offline_access`, because Claude and ChatGPT ask for a refresh token only when `offline_access` is listed. `grantedScopes` in `src/oauth.js` grants `whim` to every request, plus `offline_access` when the client asked for it, and drops any other scope. A client that asks for `whim` alone (Muse) gets `whim` alone, as before. Every grant gets a refresh token either way. A token narrowed to `offline_access` at a refresh gets 403 `insufficient_scope` at `/mcp`.

Every HTML page on this host (home, privacy, terms, the approval page, sign-in problems and the 404 page) uses one shell in `src/brand.js`: the sky gradient, a white card, the kite logo and the `whim` wordmark. Pages load nothing from another site: the font, icons and styles all come from this host, and the CSP allows only that. The binary files are base64 in `src/assets.js`. The font is M PLUS Rounded 1c (SIL Open Font License 1.1).

An `http:` request to this host gets a 308 redirect to the same `https:` address before anything else runs. Any other path on this host returns a 404 page. The admin log is on the admin site.

### The flow

1. The MCP client calls `/mcp`, gets 401, reads the metadata and registers at `/register`.
2. It opens `/authorize` in the browser. Whim checks the client and its exact redirect URI, then shows "Let (client name) use whim?" with Allow and Cancel. The page says what the client can do and where access will be sent. Cancel sends `error=access_denied` back to the client.
3. Allow sends the user to Google with scopes `openid email profile`, a single-use `state`, a `nonce` and PKCE.
4. Google sends the user to `/callback`. Whim checks the `state`, exchanges the code with Google server-side and checks the ID token (`iss`, `aud`, `azp`, `exp`, `iat`, `nonce`, `email_verified`). It saves a user record and sends an authorization code to the client.
5. The client exchanges the code at `/token` and calls `/mcp` with the bearer token.

The approval comes before Google, as the MCP security best practices require for a server that signs in through another provider. The approval page's CSRF token and the Google `state` are both 256-bit random values, single use, valid for 10 minutes and bound to the browser by a `__Host-` cookie. The approval page cannot be framed.

An approval is remembered for 30 days in a cookie signed with `COOKIE_ENCRYPTION_KEY`, so the next sign-in from the same browser goes straight to Google. It is bound to the client, its redirect URI and the resource. It is not bound to the Google account, because Whim learns the account only after Google.

### What is stored

- Whim's own user id for each person: `u_` plus 128 random bits in hex, made on first sign-in. `whim-sub:<Google sub>` maps the Google account to it, so a returning user gets the same id. The Google `sub` appears nowhere else: not in tokens, grants, logs or the user record.
- User record in `OAUTH_KV` under `whim-user:<user id>`: `id`, `email`, `name`, `created`. No Google tokens: Whim discards them after the exchange.
- OAuth clients, grants and tokens in `OAUTH_KV`, managed by the provider. Tokens and codes are stored only as hashes. The token props (`userId`, `email`) are encrypted.
- Sign-in lifetimes (constants in `src/oauth.js`): an access token lasts 1 hour (the library default). A grant ends 90 days after its last refresh (`refreshTokenTTL` and `refreshTokenIdleTTL`), so a person who uses Whim stays connected, and a person idle for more than 90 days signs in again. Before 14 December 2026 the grant ended 30 days after sign-in however often it was used. A grant made before that day is extended at its next refresh. A dynamically registered client stays registered for 180 days (`clientRegistrationTTL`), and the library renews it on a token request once half that time has passed. The 180 days is twice the idle lifetime so that a client never expires before a live grant. Clients that register through a metadata document (CIMD) are never stored.
- Log entries from `/mcp` carry `userId` (Whim's user id), never the email, the Google `sub` or a token. They show on the admin log with route `/mcp`.
- The person's requests, picks, replies, outcomes and requests for details in the D1 database, under the same user id. See "What the connector records".

To delete a person's data, look up their user id in `whim-sub:<Google sub>`, then delete that key, their `whim-user:<user id>` key, their grants and tokens (`grant:<user id>:*` and `token:<user id>:*` keys), any `checkin:<user id>` key left from before 13 December 2026, and their log entries (an entry also expires 90 days after it is written). Then delete their row in the database: `DELETE FROM people WHERE id = '<user id>'`. Every table that points at it loses that person's rows.

### Google Cloud setup

Create an OAuth client of type "Web application" in Google Cloud Console (APIs and Services, Credentials):

- Authorized redirect URI: `https://whim.finlaycrasnier.com/callback`
- Scopes on the consent screen: `openid`, `email`, `profile` (all non-sensitive)
- Home page `https://whim.finlaycrasnier.com/`, privacy policy `https://whim.finlaycrasnier.com/privacy`, terms `https://whim.finlaycrasnier.com/terms`
- Publish the app so people outside the test user list can sign in

### Secrets

Set these from the `worker` folder. Until all three are set (and `COOKIE_ENCRYPTION_KEY` has at least 32 characters), every OAuth address and `/mcp` return 503. The public pages keep working.

```sh
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
npx wrangler secret put COOKIE_ENCRYPTION_KEY   # for example the output of: openssl rand -base64 48
```

### Test with the MCP Inspector

```sh
npx @modelcontextprotocol/inspector
```

In the window that opens, pick transport "Streamable HTTP", enter `https://whim.finlaycrasnier.com/mcp` and connect. The Inspector registers itself, opens the approval page and Google sign-in, and then lists the tools. Its "Auth" tab steps through the flow one request at a time. Check the admin log (`https://admin.whim.finlaycrasnier.com/log`) for entries with route `/mcp` and your `userId`.

`npx wrangler dev --local --local-protocol https` runs the Worker on `https://localhost:8787` as the whim host, with local copies of the database and the stores and no Workers AI. It needs the `.cards` folder (`node scripts/build-cards.mjs`, or an empty folder). Without `--local-protocol https`, every path answers with the 308 redirect to `https:`. Without the three secrets, the public pages work and the OAuth addresses and `/mcp` return 503, so test sign-in on the deployed Worker. The entry module `src/index.js` may export only functions and the default handler: workerd refuses anything else and the local server does not start, so shared constants live in `src/host.js`.

## Database

Whim's data lives in one Cloudflare D1 database, `whim`, bound to the Worker as `DB`. D1 is SQLite run by Cloudflare. The design is "Storage" in `planning/03-architecture.md`. The connector records what happens in it (see "What the connector records"). The KV log stays as it was and is still written.

- `migrations/0001_initial.sql` creates every table: the activities with their sessions, opening hours, closed dates and vectors; each person's rows; what happened (requests, recommendations, replies, outcomes, history, check answers); and settings. Each table states its rules, so the database refuses bad values.
- `migrations/0002_interview_answers.sql` rebuilds two tables and keeps every row. `interview_choices` replaces `picked` with `answer` (`would_do`, `would_not_do`, or empty for not named or not yet answered). A row with `picked = 1` becomes `would_do`. `stated_no` also allows the target type `alcohol`, whose target id is always `alcohol_centred`. Each table is built new, its rows are copied with their ids, the old one is dropped and the new one takes its name. No other table points at either, so the drop removes nothing elsewhere.
- `migrations/0003_taste_build_version.sql` adds `taste_numbers.built_with_embedding_version`: the active embedding version a person vector build ran under, set also when the build gives no vector. The rebuild rule reads it (see "The person vector"). Matching reads the column only when a version is active, so the Worker works without this migration while no vectors are active.
- `migrations/0004_pick_questions.sql` adds `questions_asked` (one row per question that rides with a pick, with what the pick relied on and the answer's outcome) and rebuilds `person_facts` so its `name` also allows `drinks`, keeping every row.
- `migrations/0005_cards.sql` adds `cards`: one row per session card file, with the activity, the session key, the file's path, hash and size, and the words the card shows (`facts`). `scripts/build-cards.mjs` writes its load file (see "Session cards").
- `migrations/0006_collector.sql` adds the collector's tables (`collector_sources`, `collector_sites`, `collector_robots`, `collector_runs`, `collector_jobs`, `collector_pages`, `collector_failed_jobs`, `collector_items`, `collector_staging`, `collector_usage`, `collector_cards`, `collector_places`, `collector_state`) and `activities.held_on`. Matching removes an activity with `held_on` set as not available. The collector sets it when a source has stopped reading well while others still read well (see `../collector/README.md`). The collector's own config points at this folder for migrations, so both Workers share one history.
- `migrations/0007_daily_pick.sql` adds three columns to `recommendations`: `report` (Muse's first report, `served` or `dropped`), `reported_at`, and `check_in_first_for` (the id of the pick whose check-in a daily pick was held behind), with an index on the last. See "The daily pick". The Worker needs this migration before it deploys.
- `migrations/0008_pick_read_indexes.sql` adds two indexes for the pick: `interview_choices (person_id, activity_id, answer, shown_at)` and `recommendations (person_id, activity_id)`. No row changes. With them and the query in `src/matching/query.js`, a pick on the full catalogue reads about 23,000 to 36,000 rows instead of up to 165,000 (D1 counts every row a query visits, and the free plan allows 5 million a day). `test/matching/pick-query.test.js` shows the picks match the query from before. Built on 13 December 2026 and applied to the live database on 14 December 2026.
- `migrations/0009_home_location.sql` adds `people.home_latitude` and `people.home_longitude`, the approximate centre of the town the person lives in, and sets `people.city` to San Francisco for every person who had none (see "The city of a request"). The Worker needs this migration before it deploys.
- `migrations/0010_collector_read_indexes.sql` adds five indexes for the collector's lookups in `collector/src/facts.js`: `sessions (starts_at)` and `sessions (start_on)`, each partial so a session writes an entry to one of them only, `activities (lower(place_name), city)`, and `activities (act_id, sentiment_on)` and `(organiser_id, sentiment_on)`, partial on the id and `sentiment_mark` being set. No row changes. They replace a full scan of `sessions` or `activities` for each new record (9,186, 5,689, 5,695 and about 5,700 twice, rows read). Each new session and each new activity writes one to three more index rows (a load from an empty database: about 103,500 rows, up from about 76,500, so it needs two days). The pick query's plan does not change, which `test/matching/pick-query.test.js` checks. Apply it before the collector runs again.
- `migrations/0011_daily_check_agent_cap.sql` adds `people.daily_check_shown_at` (see "The daily check line"), `people.calls_day` and `people.calls_count` (see "The daily cap on tool calls") and `requests.agent` (see "Which agent made a request"). Columns only, no index. The Worker needs this migration before it deploys.
- `migrations/0012_collector_alerts.sql` adds three nullable columns to `collector_state` for the collector's alert email: `alert_fault_on`, `alert_summary_on` and `alert_memory` (JSON). No row changes. The collector runs without it, with the alerts off. See "Alerts" in `../collector/README.md`.
- `migrations/0014_picking_quality.sql` adds `connector_usage` (`day`, `counter`, `used`): the connector's own use of a free allowance per UTC day. Today it counts the model check's neurons (see "The model check"). The Worker needs this migration before it deploys: without the table every pick fails on its first batch.
- `scripts/build-load-sql.mjs` reads the record files in `planning/data` (each `*-records.json` with its `-evidence.json` and `-source-text.json`) and writes `.load/activities.sql`. That file loads activities, sessions, opening hours and closed dates. Every write is keyed and changes a row only when a value differs, so running it twice changes nothing, and the second run writes no rows (see "The write budget"). A session that started before the run time is marked past. A session that its record no longer lists is marked past if it started before the run time, and cancelled if not. It is never deleted. If the record lists it again, the next load restores its listed status. A record whose hours run 00:00 to 23:59 on all seven days, for everyone, is open public land: the script marks it `hours_kind = 'always_open'` and still writes its hours (1 record on 14 December 2026, Cassiobury Park nature reserve in Watford). The script prints a count per table, and it stops with an error that names the record and the field when it cannot convert a value. `.load/` is gitignored. The `-evidence.json` and `-source-text.json` files are not in the public repo, and its records hold no photo addresses. The load then leaves those columns out, and the database keeps the evidence, source text and photos it holds.

- `scripts/embed-activities.mjs` makes the activity vectors ("Embedding" in the design, steps 5 to 8). It reads `planning/data/activity-texts.json` (not in the public repo; the script stops without it) and the record files, and leaves out a record with no stored text, no read mark (`written_by`) or a source text whose sha256 differs from the stored fingerprint. It builds each activity text as the blind test of 12 December 2026 did (`planning/evaluations/rewrite-2026-12-12/embed.mjs`): `<title>. <rewrite> <profile>`, then ` Genre: <genre>.` when the record has one. It embeds 25 texts a call with `@cf/qwen/qwen3-embedding-0.6b` on Workers AI through wrangler's platform proxy (the `AI` binding in `wrangler.jsonc`), sends the texts as `text` with `instruction: ''`, and tries a failed call again up to 4 times. Before the run it checks on one text that the model applies no instruction to `text`: the `text` vector equals the `documents` vector and differs from the `queries` vector, which gets the model's default search instruction. It keeps the first 512 of the model's 1,024 numbers (Matryoshka truncation, which the model supports), scales the result to length 1 and writes `.load/activity-vectors.sql` (17.6 MB for the catalogue): one keyed insert per vector into `activity_vectors` (the activity text, a BLOB of 512 little-endian 32-bit floats, the source fingerprint and `read_by` from `written_by`), which changes a row only when one of those differs, then one statement that sets `settings.active_embedding_version` only when every vector of the version is in the table and the version is not already active. The version is `qwen3-embedding-0.6b-d512/texts-v1`: the model, the vector size and the prompt version of the texts. Vectors of two sizes cannot be compared, so the size is part of the version. Each full vector is also kept in `.load/embed-cache-*.jsonl`, so a second run calls Workers AI only for new or changed texts, and a new size needs no call. `--dims <n>` writes another size, and `--cache-only` stops instead of calling Workers AI. `--sample <n>` embeds the first n records and writes a file that does not set the active version. The script imports `wrangler`, which is not a dependency: install it once with `npm install --no-save wrangler`. On 12 December 2026 the full catalogue (3,512 texts) read 441,694 tokens.
- `scripts/estimate-writes.mjs` prints the rows a load file would write on D1, per table: rows inserted, updated and deleted, plus one row per index entry an insert or a changed indexed column adds. It runs the files, in order, on a copy of the local database, so the local database itself does not change. `--file` can repeat, and `--db <file>` picks another SQLite file. The estimate is the remote cost only while the local database holds what the remote one holds, so run it before the local load of the same file. It counts index entries on deletes too, so it can be a little high (see "The write budget").
- `scripts/set-handmade-marks.mjs` gives each hand-made record (the `*-records.json` files with no "collected" in the name) a sentiment mark. The first step that applies gives the mark: the record's own sell-out signal in `planning/data/handmade-sentiment-signals.json`, else the median of the stored collected marks of its act, organiser or venue, else 3. It fills only records with no mark, so a second run changes nothing. It writes the marks into the record files and writes `planning/data/handmade-sentiment-marks.sql`, one `UPDATE ... WHERE public_id = ... AND sentiment_mark IS NULL` per record. Apply it once, locally first: `npx wrangler d1 execute whim --local --file ../planning/data/handmade-sentiment-marks.sql`, then with `--remote`. It writes about 98 rows (44 updates and 54 index entries), and a second run writes none. `test/handmade-marks.test.js` checks the marks, the rule and the SQL. One of its tests works out every mark again. It needs the evidence and collected files, so it skips in a public clone.
- `scripts/measure-taste.mjs` reads the vector load file, measures the taste offset and the band of matches on the 16 interview tiles, and with `--neighbours <file>` writes each tile's 5 nearest activities (`planning/evaluations/taste-2026-12-12/neighbours.md`).

Run these from the `worker` folder. Try the local database first. It lives in `.wrangler/` and holds no live data.

```sh
# Local. Each estimate runs before the local load, while the local database still holds what the remote one holds.
npx wrangler d1 migrations apply whim --local
node scripts/build-load-sql.mjs
node scripts/estimate-writes.mjs --file .load/activities.sql        # rows written on D1
npx wrangler d1 execute whim --local --file .load/activities.sql
npm install --no-save wrangler
node scripts/embed-activities.mjs --sample 5      # test first: a few vectors, no active version
node scripts/embed-activities.mjs                 # the full catalogue
node scripts/estimate-writes.mjs --file .load/activity-vectors.sql
npx wrangler d1 execute whim --local --file .load/activity-vectors.sql
node scripts/build-cards.mjs
node scripts/estimate-writes.mjs --file .load/cards.sql
npx wrangler d1 execute whim --local --file .load/cards.sql

# Remote: export first, so the state before the change is kept in a file (npm run release does this for you)
npx wrangler d1 export whim --remote --output ~/whim-before-migration.sql
npx wrangler d1 migrations apply whim --remote
node scripts/build-load-sql.mjs
npx wrangler d1 execute whim --remote --file .load/activities.sql
npx wrangler d1 execute whim --remote --command "SELECT count(*) FROM activities"
node scripts/build-cards.mjs
npm run deploy                                    # uploads the card files first (see "Deploy")
npx wrangler d1 execute whim --remote --file .load/cards.sql
```

Load the cards' rows right after the deploy that uploads their files. Between the two steps a pick whose card changed shows the placeholder, because its row still names the old file.

### The write budget

D1's free plan allows 100,000 rows written a day for the whole Cloudflare account. The connector, the collector and every load share it. Once it is used, every write fails until 00:00 UTC with `D1_ERROR: Your account has exceeded D1's free tier daily row write limit`. Reads still work. Whim never pays, so a load must fit what is left of the day.

D1 counts a row written for each row an insert, update or delete changes, and one more for each index entry it writes. An update counts the row even when the values stay the same. An insert into a table with two indexes on its columns counts 3. The collector keeps its own share under 30,000 a day (`../collector/src/usage.js`).

On 15 December 2026 two full remote reloads used the day's 100,000, and the connector could not save anything until 00:00 UTC. Each load wrote every row again, changed or not. The loads now change a row only when a value differs. Measured on a copy of the local database (5,686 activities, 13,593 sessions, 3,155 opening hours, 5,684 vectors), with the rows written that local D1 (workerd) reports for a reload of the same data:

| Load file | Before | After |
| --- | --- | --- |
| `.load/activities.sql` | 22,434 | 0 |
| `.load/activity-vectors.sql` | 11,369 | 0 |
| `.load/cards.sql` (15,587 cards) | 31,174 | 0 |
| All three | 64,977 | 0 |

A changed record costs only its own rows: a test that edits a few records writes 19 rows, where writing every row of the same test records writes 228 (`test/database.test.js`). A first load of rows the database does not hold still costs every row and its index entries. The first load of the 15,587 card rows costs 46,761, so run it on a day with nothing else to load.

Before a remote load, estimate its rows written with `node scripts/estimate-writes.mjs --file <load file>`, before the local load of the same file (see the steps above). Do not run the remote load when the total, with what the day has used, comes near 100,000. Its numbers match what workerd reports for inserts and updates. For deletes it also counts index entries, which workerd does not, so it can be a little high. `test/load-writes.test.js` checks the estimate against the numbers measured on workerd.

`test/database.test.js` runs the migrations and the load file in Node's built-in SQLite (`node:sqlite`) with foreign keys on, as D1 has them. It also runs 0001 alone, adds rows to both rebuilt tables, runs 0002 and checks that every row came across.

### What the connector records

The code is in `src/records.js`. The tools write to the database only for a signed-in person whose user id has the `u_` format. With no user id, the database is not used, and `get_activity_recommendation` answers that Whim could not pick (see below).

| Tool | What it writes |
| --- | --- |
| Every tool call | The call count on the person's `people` row, which also makes the row on the person's first call (see "The daily cap on tool calls"). One row written per call, none once the cap is past. |
| Any tool that writes | The person's `people` row on first use. The insert ignores a row that exists. |
| `get_activity_recommendation` | One `requests` row for every call that passes the argument check, in one batch with the pick. `agent` is the agent that made it, or empty (see "Which agent made a request"). A daily check while the person is paused stores its request with `result_reason` `paused` and runs no matching (see "Pause and resume"). When the result carries the daily check line, `people.daily_check_shown_at` (see "The daily check line"). `reason` is `asked` for `ask`, `first` or no reason, and `daily` for `daily`. `inputs` is the arguments as they arrived, as JSON, with `context` trimmed and cut to 300 characters. A `change` adds one read of the earlier pick (`readEarlierPick`) and writes nothing more. `local_day` and `time_zone` are the local date and the time zone of the request (see "Inputs"). `filter_counts` is a JSON object: `considered`, the count each filter removed, and `passed`. `result` is `pick`, `repeat` or `nothing`. For `nothing`, `result_reason` is `no activity passed the filters`, `the best activity is below the daily bar`, `every checked activity conflicts with what the person said`, `no checked activity fits and clears the daily bar`, or for a daily check `the day's unasked pick was served, expired or held back by a check-in`. The same batch first marks the person's waiting picks whose send-by time has passed `expired`. On a pick, one `recommendations` row: the activity, its session (for a dated event), the slot (the session times, or the visit window), the price and currency, the travel minutes, the facts shown (the structured content without the id) in `facts_shown`, and a state (see below). A daily pick also stores `send_by_at`, `booking_closes_at` (empty when no close is known) and `check_in_first_for` (see "The daily pick"). The answer's `recommendation_id` is that row's id. When the ranking ran (at least one activity passed the filters) and the request is not a repeat, the request also stores `draw` (`chill` or `go_big`) and `score_values_version` (`p2`). The pick stores `score`, `bar` (for a daily check 0.5 with the taste score and 4 before, empty otherwise), `is_big` and `score_parts`, a JSON object: `mark`, `far_step`, `like_step`, `same_kind_step`, `rank_mark`, `price_cents`, `price_source` (`price`, `normal`, `open_land` or `none`), `usual_spend_cents`, `cost_step_cents`, `price_factor` (the chill value), `factor_applied` (the value in the score), `draw`, `go_big_chance`, `budget_stated` and `check` (see "The model check"). `next_ten` holds the next ten activities by score after the pick, in the ranking's order, as compact JSON: `[[activity id, score], ...]`, with the check's answer as a third item for an activity the check read or failed on (about 200 bytes). With the taste score `score_parts` also holds `embedding_version`, `person_vector`, `taste_match`, `taste_offset`, `taste_weight`, `taste_term`, `appeal`, `reach_term`, `like_term`, `same_kind_term`, `squash_input` and `squashed`, and the request's `score_values_version` is `p4`. A repeat stores no draw and changes none of these on the held pick. A new pick that names a question writes one `questions_asked` row after the pick: the fact, the recommendation, what the pick relied on (`needs`) and `asked_at`. |
| `get_activity_details` | For a database id, one `history` row of kind `details_request`, with `{"recommendation_id": ...}` in `details`, and the person's `input_counter` raise, in one batch. |
| `record_reply` | For `pause` and `resume`, the person's `paused` and `pause_ends_on`, a `pause` or `resume` history row, and for a pause the withdrawal of a waiting daily pick, in one batch (see "Pause and resume"). A repeat that changes nothing (the same pause with the same end, or a resume while not paused) writes no history row. For a database id, one `replies` row. `yes` is `yes`, `other` is `something_else` and `not-now` is `not_now`. A repeat of the same answer to the same pick is stored once. An answer the person comes back to (yes, not now, then yes again) replaces its older row, so the newest row is what they last said. The reply also marks the pick served (see below) and raises the person's `input_counter`, in the same batch. |
| `record_person_data` | `person_facts`, `profile_sentences`, `stated_no` and `interview_choices` rows and the `input_counter` raise, in one batch (see "The interview"). Handing out a picture writes `picture_sent_count` (picture 1), a `picture_handed_out` history row and the picture's `interview_choices` rows, in a second batch. A `get_activity_recommendation` pick that carries picture 1 writes the same. An answer to a question writes the outcome and `answered_at` on its `questions_asked` row, and withdraws a waiting pick it rules out, in a third batch. |
| `report_recommendation` | For the person's own database id, one update of the pick that sets `report`, `reported_at` and the state change below, only while `report` is empty. |
| `record_feedback` | For a database id, one `outcomes` row: `done` gives `went`, `did_not_go` or `unknown`, `again` gives `would_go_again` (1 or 0, empty when left out), and `reason`, `rating`, `liked`, `disliked` and `comment` are stored as `validateFeedback` reads them (trimmed and cut). `source` is `person`, or `muse` when the agent sent `source: "agent"` (it inferred the outcome). Learning reads only an outcome the person stated as `went` or `did_not_go` (`confirmedOutcomeSql` in `src/records.js`), so an unknown or inferred outcome never counts as a visit. Any outcome row ends a due check-in, so the agent never asks twice. Every report is a new row. The same batch raises the person's `input_counter`. With no id, the outcome goes to the pick the person most likely means (`findFeedbackPick` in `src/records.js`). First comes a pick whose outcome the person reported in the last 30 minutes, because a second call with a rating belongs to it. Next comes a served pick with a standing yes, a slot that ended in the last 21 days and no outcome the person stated, the latest to end. With neither, it goes to their most recent pick in state `served`. The KV entry adds `fallback: true`. The lookup names the person, so it never finds another person's pick. A person with no served pick gets an error and nothing is stored. Why: a check-in can come two weeks after the pick, when the agent no longer holds the id. Risk: with two such outings open, the outcome lands on the later one. |

States of a pick, as "States of a recommendation" in the design allows:

- A daily pick starts as `waiting`, for Muse to serve.
- A pick the person asked for starts as `served`, with `served_at` set, because Whim's answer goes straight to the person.
- A request the person makes while the day's daily pick waits, for the same activity, gets that pick's id and marks it `served`. The same statement writes the new pick's activity (the kept one, when the waiting pick's copy was merged since), session, slot, price, currency, travel minutes and facts shown on that row, so later answers show the time the card showed. The request is recorded as `repeat`.
- A reply marks a `waiting` or `expired` pick `served`. Each change names the states it expects, so a `served`, `dropped` or `withdrawn` pick stays as it is.
- A waiting pick whose send-by time has passed becomes `expired`, with `expired_at` set to the send-by time, when the next request is recorded.
- A `served` report marks a `waiting` or `expired` pick `served`, with `served_at` set. A late report counts and never reopens the day.
- A `dropped` report marks a `waiting` pick `dropped`, with `dropped_at` set, while its send-by time is ahead. After the send-by time it marks it `expired`, so the day stays held.
- A report on a `served`, `dropped` or `withdrawn` pick is kept, and the state stays. The report write names `report IS NULL`, so of two reports at the same moment only the first changes anything.
- An answer to a question that rules out a `waiting` pick marks it `withdrawn`, with `withdrawn_at` set (see "Questions after a pick").

One unasked pick a day: a second daily check on the same local day gets the same id while the day's pick is waiting, and its request is recorded as `repeat`. A served or expired pick, or a dropped pick that carried a check-in, gives nothing. The unique index `recommendations_one_unasked_a_day` refuses a second waiting, served or expired pick in any case. A plain drop, or a withdrawn pick, frees the day.

The same question twice: a request the person makes with the same inputs (the stored `inputs` JSON) as one of theirs that got a pick at most 60 seconds before (`SAME_ASK_SECONDS` in `src/records.js`) gets that pick again. No new `recommendations` row is written, the request is recorded as `repeat` with `result_reason` `the same request came again within 60 seconds`, and it stores no draw. A request that served the day's waiting pick counts as one that got a pick. The check runs in the pick's batch, so of two identical calls at the same moment only the first picks. The 60 seconds count from the first pick, not from a repeat. Why: Muse sometimes calls twice for one question, and the person sees only one answer. Without the check the unseen second pick was shut out for 30 days by the 30-day rule. A daily check is never such a repeat.

A stored pick is checked before it is shown again. This covers the day's waiting daily pick and the pick of the same question. The pick is gone when its activity has a status that is not live or is held back by the collector, when its session is marked past or has a status that is not live, or when its slot or session ended at or before the request (`storedPickGone` in `src/mcp.js`, the same rule as the pick query). A daily check that finds its pick gone gets the nothing answer, and the pick keeps waiting until its send-by time. A request the person made still gets the stored pick, because a fresh pick there would need a second ranking after the request is recorded as a repeat. Both cases write a `stored_pick_gone` log entry with the ids (`recommendationId`, `activityId`), `gone` (`activity_unavailable`, `session_unavailable` or `ended`), the request's `reason` and `shown`.

When nothing fits, the request is recorded with its counts and reason, and no `recommendations` row is written. A daily check that finds the day's pick still waiting is a `repeat`, even when matching found nothing new, because the 30-day rule leaves the waiting activity out.

A database fault never fails a tool call, and Whim never presents a pick it could not make, nor says it saved what it could not. A missing `DB` binding, a refused write or a timeout is caught. The tool then writes one KV log entry of kind `db_error`, holding the tool name and the error message cut to 200 characters (and the `userId`, as every entry from `/mcp` does), and answers as follows. The rule is "When something fails" under "Delivery" in `planning/03-architecture.md`.

- `get_activity_recommendation`: a request the person made gets `Result: Whim could not pick an activity right now` (`{"result": "could_not_pick"}`), so the agent can say so and answer from its own tools. A daily check gets the nothing answer, and the day stays open for a later check, because nothing was stored. A fault inside matching counts the same way. The `db_error` entry comes before the `view` entry, which has `result: "could_not_pick"`. A call with no person the database can use gets the same answers, with no `db_error`.
- `get_activity_details` with a database id: an `isError` result that says Whim could not look up the recommendation.
- `record_reply` with a database id: the KV log records the call, and the answer is an `isError` result `Whim could not save that. Try again later.`, never `Recorded`. After a yes it adds `Call get_activity_details for the booking details.`, because `get_activity_details` still answers when its own history write fails.
- `record_feedback` with a database id: the KV log records the call, and the answer is an `isError` result `Whim could not save that. Try again later.`, never `Recorded feedback`.
- `record_person_data` and `report_recommendation`: an `isError` result that says Whim could not save it.

The database is not used again in the same call after a fault, so one call logs at most one `db_error`.

D1's daily write limit (see "The write budget") is not a fault, because reads still work. `src/d1-limits.js` knows its error. The call prints one console line, `history not saved, D1's daily row write limit is reached`, and writes no `db_error` entry, since KV writes have a daily limit too and sign-in needs them. Then:

- `get_activity_recommendation`: matching runs on reads, and a person vector that needs a build is built and used without being stored. A request the person made still gets its pick, with a new unsaved id (`r_u` plus 32 hex characters), no question and no interview picture, because Whim cannot record that it asked them. The answer holds every detail `get_activity_details` gives (place, hours, time, cost, booking, link), and ends with the line `Saved: no`. The rule for it is in the tool descriptions (`UNSAVED_NOTE`). Its structured content has `saved: false`. The `view` entry has `saved: false`. The same question within 60 seconds gets the same pick: first one this Worker instance gave unsaved in the last 60 seconds, then one stored before the limit (`findRepeatPick` in `src/records.js`, a read). Another instance does not see the first kind, so two calls on two instances can get two picks. The 30-day rule works from the picks stored before the limit, so a pick given unsaved can come again on another day. A daily check gets the nothing answer, as for a fault, because Whim cannot hold the one unasked pick a day without its row.
- `record_person_data`, `record_reply`, `record_feedback` and `report_recommendation`: an `isError` result that says Whim could not save it, that the database takes writes again at 00:00 UTC, and that nothing was saved. `get_activity_details` still answers, without its `history` row.
- Any other fault in the same call still follows the rules above.

`test/history.test.js` covers these records through the tool handlers, with a small set of test activities. `test/write-limit.test.js` covers the daily write limit: `FakeD1.refuseWrites()` makes every write throw D1's error. `test/daily-pick.test.js` covers the send-by time, `report_recommendation`, the states it moves, two calls at the same moment and a pick held behind a check-in. `test/daily-check.test.js` covers the daily check line, pause and resume, the agent on each request, the daily cap on tool calls and `ms` in the log. `test/interview.test.js` covers `record_person_data`, the interview steps, picture 1 with a recommendation and reason `first`. `test/matching/` covers each filter, the inputs and the ranking, `test/matching/weather.test.js` the weather filter, `test/matching/person.test.js` the rules that read the interview answers and stated no, and `test/matching/taste-score.test.js` the taste score, the held-back activities and the bar. `test/matching/facts.test.js` covers the person filters and the must-know check, and `test/questions.test.js` the questions after a pick through the tool handlers. `test/matching/rest-rules.test.js` covers the rest rules of a daily check, `test/matching/check.test.js` the model check with a stubbed AI binding (its error, time-limit and cap paths too), and `test/picking-quality.test.js` both through the tool handlers with the stored `next_ten`, `score_parts.check` and `connector_usage`. `test/learning/taste.test.js` covers the person vector: its weights, the removal, the starting profile, the input counter, the rebuild rule, and that an unknown or inferred outcome never counts. `test/request-inputs.test.js` covers `context`, `max_distance_km`, `bad_weather`, `change`, the safe repeats and the feedback outcome `unknown` with its source. They run on `test/support/fake-d1.js`, an in-memory stand-in for D1 built on `node:sqlite` that runs every migration in order and offers `prepare`, `bind`, `first`, `all`, `run` and `batch`.

## Run the tests

Node 22.15 or later (the OAuth tests use `module.registerHooks`). Install the dependencies once.

```sh
cd worker
npm install
npm test                # the node --test suite, on test doubles
npm run test:runtime    # the Workers runtime suite, on a real local D1 and KV
```

The OAuth tests mock Google's token endpoint and run the provider in Node. The provider imports `cloudflare:workers`, which exists only in the Workers runtime, so `test/oauth.test.js` replaces it with a stub before it loads the Worker.

### Tests in the Workers runtime

`npm run test:runtime` runs the suite in `runtime/` with Vitest and `@cloudflare/vitest-plugin` (version 1.13). That package replaces `@cloudflare/vitest-pool-workers`, which Cloudflare deprecated and which pins an old wrangler and miniflare. The tests run inside workerd, the runtime Cloudflare runs, against a local D1 database and local KV stores that Miniflare provides. Each test file starts from the real migrations in `migrations/`, applied by `runtime/apply-migrations.js`. `vitest.config.js` sets the bindings itself. It does not read `wrangler.jsonc`, so a run never uses the live ids, the remote `AI` binding or `.dev.vars`. The secrets it sets are made-up values that only make the sign-in layer count as set up.

The suite stays small and checks what the stand-in `test/support/fake-d1.js` can only imitate:

- `runtime/worker.spec.js` sends requests to the Worker. The home page returns 200, the OAuth server metadata is valid JSON, an unsigned POST to `/mcp` returns 401 with a `WWW-Authenticate` header, and another host gets 404. These are the three checks of the release routine's test call. It also checks that one address is refused after 300 registrations a day while another is not, with workerd's Cache API.
- `runtime/data.spec.js` checks that every migration applies, and that D1 refuses what the schema forbids (an unknown activity, a second unasked pick for a day, an undefined bound value, a batch with one bad statement). It then calls the tool handlers with the sign-in skipped (`runtime/support.js` builds the same `mcpDeps` that the sign-in layer builds): a daily check and a request for tonight write the person, the request with its filter counts and the pick, a repeat within 60 seconds gets the same pick, a yes writes the reply, another person cannot reply to the pick, and the log entries reach the real KV store.
- The same file checks the budget of queries a call makes. The free plan allows 50 subrequests for each request, and every D1 call counts as one. A wrapper counts the calls. A daily check or a request for tonight makes 9 D1 calls (30 or 31 statements, counting each statement of a batch), and a pick on a catalogue with 300 more activities makes the same number of calls. A reply and a request for details stay under the budget too.

Vitest runs the tests of a file in order against one database, so a test starts with `resetData()`. A trigger forbids deleting an activity or a session, so `resetData()` empties the other tables and marks the activities of earlier tests as ended, which matching skips. The files end in `.spec.js`, so `node --test` does not pick them up. `npm test` stays as it was.

## Deploy

1. Log in: `npx wrangler login`
2. Build the cards (`node scripts/build-cards.mjs`), then deploy from this folder: `npm run deploy`. Wrangler creates the `LOG` KV namespace on the first deploy. If it cannot, follow the comment in `wrangler.jsonc`.
3. Set the OAuth secrets (see "Sign-in (OAuth)"). Wrangler creates the `OAUTH_KV` namespace and the `whim.finlaycrasnier.com` custom domain on deploy.
4. The `CARDS` binding needs a key-value namespace that the collector shares: create it once with `npx wrangler kv namespace create whim-cards` and put its id in `wrangler.jsonc` and in `../collector/wrangler.jsonc`. The deploy script refuses while the placeholder id is there, and while `.cards/cards/s/` holds fewer than 30 scene cards. Apply migration 0006 before this deploy.

Until step 3 is done, the OAuth addresses on `whim.finlaycrasnier.com` return 503.

For a release, use `npm run release` (see "Release routine"). Otherwise always deploy with `npm run deploy` (`scripts/deploy.mjs`), never with a bare `npx wrangler deploy`. A deploy uploads `.cards/` as it is, so a deploy from a folder without the cards would delete every card from the Worker. The script refuses to deploy unless `.cards/cards/a/` holds exactly the cards that `.load/cards.sql` names: as many files as rows, and a file for every row. It also refuses with no cards at all, over 20,000 files or a file over 25 MiB. Further arguments go to `wrangler deploy`. `node scripts/deploy.mjs --check` runs the check alone. Without `.cards/` wrangler stops by itself, because the assets directory is missing.

`.dev.vars` is gitignored. Never commit it.

To remove the endpoint: `npx wrangler delete`.

### Release routine

Release with `npm run release` from this folder. It is one routine, run by hand, for what Finlay chose to do without an automated pipeline: export, migrate, deploy, test call and rollback. Use it in place of the commands in "Deploy" and in "Database" for a release. It has run against the live Workers: the first real run was on 18 December 2026, and one run included a database export and a migration. A release also deploys the collector when a collector file changed since the last release tag (step 3).

```sh
npm run release -- --dry-run     # print every command, change nothing
npm run release                  # a real release
npm run release -- --collector   # deploy the collector too
```

In order:

1. **Checks.** The routine refuses when `git status` shows an uncommitted change under `worker/` or `collector/` or in `collecting/state/blocked.json` (an untracked file counts), or when a test fails: `npm test`, `npm run test:runtime` and the collector's `npm test`. It then runs the card check of `scripts/deploy.mjs --check`. All of this happens before anything changes.
2. **Export and migrate.** It reads the pending migrations (`wrangler d1 migrations list whim --remote`). When there are some, it exports the live database to `worker/.releases/exports/whim-<date and time>.sql` (`wrangler d1 export`), stops if the file is missing or empty, then applies the migrations. With none pending it exports nothing. It also reads the version the connector serves now (`wrangler deployments list --json`). When it cannot read either list, it refuses before anything changes.
3. **Deploy.** It deploys the connector through `scripts/deploy.mjs`, which checks the card files again. It deploys the collector (`npx wrangler deploy` in `collector/`) when `--collector` is given, or when a file changed since the last release tag in `collector/`, `worker/src/cities.js`, `worker/src/geo.js`, `worker/src/d1-limits.js`, `worker/scripts/cards` or `collecting/state/blocked.json` (the collector imports those). With no release tag yet it cannot tell, so it does not deploy the collector: pass `--collector`. The collector goes out after step 4 passes, so a failed test call leaves it alone.
4. **Test call.** Three requests to `https://whim.finlaycrasnier.com`, none needing a sign-in: the home page returns 200, `/.well-known/oauth-authorization-server` returns valid JSON with an `issuer`, and an unsigned POST to `/mcp` returns 401 with a `WWW-Authenticate` header. A failed round is tried again twice, 3 seconds apart, so a dropped connection does not cause a rollback.
5. **Rollback.** When the test call fails, the routine runs `wrangler rollback <version>` to the version the connector served before the deploy (read before the deploy from `wrangler deployments list --json`). A rollback does not undo migrations. The message says so, and names the export file. Write each migration so the version before it still works, because a rollback goes back to that version with the new tables in place.
6. **Result.** It prints the version ids, the migrations, the export file and the tag. It appends a line to `worker/.releases/releases.jsonl` and creates the local git tag `release-<date and time>` on the commit. The tag is not pushed. The next release reads it to decide on the collector.

`--dry-run` prints every command and runs only the ones that change nothing: the git reads, the three test suites, the card check and the two lists from wrangler. The export, the migration, both deploys, the test call, the rollback and the tag are printed and not run. A dry run needs `wrangler login`, because it reads the pending migrations and the current version.

The exit code is 0 for a finished release, 1 for a refusal (nothing changed) and 2 for a failure after something changed (a failed migration, a failed deploy or a rolled-back release).

The routine prints only the lines it needs, never wrangler's own output, so no token, email or account detail reaches the screen. When a command fails, it prints the last lines of its output with any line that looks like a secret removed.

An export reads the whole database and blocks it while it runs. On the free plan it counts as rows read, so do not run it more than once a day. A release with no pending migration makes none. `worker/.releases/` is gitignored because an export holds live data: keep the files private and delete old ones.

`test/release.test.js` covers the routine's decisions with every command and the live call replaced by a stub: the dry run, the refusal on a dirty tree or a failing test, the order of the steps, the rollback after a failed test call, and the collector rule.
