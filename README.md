# Whim

Whim finds people one thing worth going out for each day and sends it to them in a message.

It knows when they are free, what they have enjoyed before and what they would rather avoid. It works through personal agents, so there is no app to open and no list to scroll. If nothing that day is good enough, it stays quiet.

**[Connect Whim](https://finlaycrasnier.com/whim)**

## A day with Whim

<img src="docs/images/example-pick.svg" width="360" align="right" alt="An example pick. Learn to throw a pot: a two-hour beginners' class on the wheel. They fire what you make. Clay studio, Peckham. Thursday, 7:00 pm. £32. 2 hours.">

Most people have free time and would like to do more with it. When it comes, they have to work out what's on, what suits them, what it costs and who has space. They're tired, so they pick up their phone. Social media is engineered to capture attention and deliver easy dopamine, at the expense of the foundation of a fulfilling life: real connection.

There is almost no limit to what people could do with their free time. A city has gigs, classes, talks, exhibitions, supper clubs and thousands of places to eat, and more are listed every day. With that many options, choosing becomes a job, and many people put it off until their free time is over. Going out is still the better use of it. People meet others, build real friendships and do things they remember a year later.

The companies that are best at predicting what people like mostly use it to keep them on a screen. Whim uses the same kind of prediction to get them out of the house.

Whim recommends activities and events, either unprompted or when someone asks. It runs through a personal agent, which can know when they are free, message them first and book the place. After each outing, the agent asks how it went. Whim learns from the answer, so its recommendations fit the person better over time.

<br clear="right">

## How it works

Whim picks the activity. The person's agent handles the chat and the booking.

<img src="docs/images/how-it-works.svg" width="100%" alt="Flow chart in two rows. Whim: collect, filter, rank, check. It reads public event pages every day, removes what is sold out, too far away or at a busy time, scores the rest by the person's taste, and drops what they dislike. If nothing is good, it stays quiet. The person's agent: it tells Whim when the person is free, messages the pick, books it on a yes, asks how it went and tells Whim, which uses the answer to rank the next pick.">

Whim connects to the agent through MCP, the standard way to give an AI agent new tools.

## Why not just ask your agent?

Whim learns from what you do. It keeps track of what you said yes to, whether you went and if you'd go again, then uses that to choose the next pick. An outing you'd repeat counts the most, so the more you go out, the more it has to work with.

If you ask an agent on its own, it searches the web each time and mostly finds events that are well advertised. Whim reads event and venue pages every day, so it already has thousands of activities to choose from. Your agent still knows when you're free, messages you and books.

## Try it

Whim was designed for and tested on Muse, Meta's agent in WhatsApp. It should work with any personal agent that accepts custom connectors.

**[Connect here](https://finlaycrasnier.com/whim)**, or send your agent this message:

> Create a custom connector for this MCP server: https://whim.finlaycrasnier.com/mcp and then start my Whim setup

Then approve Whim and sign in with Google. The agent runs a short setup and sends the first pick.

## Architecture

**[See how I designed Whim](https://finlaycrasnier.com/whim-architecture)** for the nine main decisions, with drawings, or **[read the full breakdown](ARCHITECTURE.md)** for every decision, its alternatives and its cost.

The hardest problems:

- **Cold start.** Whim knows nothing about a new person, and a long form would put them off. Setup is two pictures of real activities. They say what they would do in the first and what they wouldn't in the second. Early picks are rough and improve with replies. ([Setup](ARCHITECTURE.md#82-setup-is-two-pictures-and-one-line), [learning](ARCHITECTURE.md#10-learning))
- **Wrong and outdated listings.** Events sell out, move or get cancelled, and old pages stay online. Whim keeps re-reading its sources, trusts a venue's own site over other listings, and hides an event its source no longer shows. Some mistakes still get through. ([Collecting](ARCHITECTURE.md#5-collecting))
- **The effort of going out.** People can like an idea and still stay home, because planning and booking feel like work. Whim sends one pick with the details, and the agent can book it when they say yes. ([Who does what](ARCHITECTURE.md#13-whim-chooses-and-the-agent-talks-and-books))
- **Timing.** The agent tells Whim when a person is free, so a pick fits their schedule. Free time on a calendar doesn't show whether they are tired or in the mood. Whim can't read minds, so it relies on that calendar and their feedback. ([Free time](ARCHITECTURE.md#27-whim-filters-on-free-time))

## Limits today

- **Catalogue.** Whim only covers San Francisco, London and Watford.
- **Agents.** Whim has only been tested on Muse. Daily picks need an agent that can run a check on its own each day.
- **Taste.** The first picks rest on the setup answers and a general mark for each activity. They need replies to improve.

## What's next

I've moved on to other projects. These are ideas for anyone who wants to take Whim further.

- **Collect more data.** A reply says little about how much someone enjoyed an activity. With permission, Whim could draw on other sources. For example, heart rate and sleep from a wearable could help estimate enjoyment and energy, and public social media profiles could show someone's taste before the first pick.
- **Bring people together.** Find friends who are free at the same time and like the same things, then suggest one plan to all of them.
- **Get better at timing.** For now, Whim leaves it to the personal agent to choose the right moment. Whim could learn which days and times lead to a yes, and guide the agent.
- **Cover any city.** Have an agent find a new city's event sites, write the code that reads them and repair it when a site changes.

## For developers

[DEVELOPING.md](DEVELOPING.md) explains the folders, how to run the tests and how to work on the code.

## Licence

The code is under the [MIT licence](LICENSE).

The collected event records are not in this repo and the licence does not cover them. They hold facts and listing text from other sites. The third-party items under Credits keep their own licences.

## Credits

- **Place data**: place ids, wheelchair tags and the map locations found by place search come from [OpenStreetMap](https://www.openstreetmap.org/copyright). © OpenStreetMap contributors, under the Open Database License (ODbL).
- **Fonts**: M PLUS Rounded 1c, © 2016 The Rounded M+ Project Authors, under the SIL Open Font License 1.1 ([text](collector/src/fonts/LICENSE)). It is in `worker/src/assets.js` and `collector/src/fonts/`. The emoji in the two interview pictures are [Noto Color Emoji](https://github.com/googlefonts/noto-emoji) by Google, under the same licence.
- **Libraries that run in the Workers**: [`@cloudflare/workers-oauth-provider`](https://github.com/cloudflare/workers-oauth-provider) (MIT), [`@cloudflare/puppeteer`](https://github.com/cloudflare/puppeteer) (Apache 2.0) and [`jose`](https://github.com/panva/jose) (MIT).
- **Libraries that draw the cards and run the tests**: `satori` and `@resvg/resvg-js` (MPL 2.0), `sharp` (Apache 2.0), `opentype.js`, `vitest` and `@cloudflare/vitest-plugin` (MIT).

npm installs the libraries. This repo holds no copy of them. The mascots, scenes and icons are Whim's own drawings. The stock photos in `worker/scripts/cards/stock/` are CC0 or public domain, and `credits.json` there names their authors.
