# Whim architecture

Whim picks one real-world activity for one person each day and hands it to their AI agent. This page covers how it does that: the decisions behind it, the alternatives, and what each choice cost.

The nine main decisions are also [explained with drawings](https://finlaycrasnier.com/whim-architecture).

Whim runs all of this today, except the decisions with a mark (22 December 2026):

- **Partly built**: running, with a gap that the entry names.
- **Planned**: designed and not built.

## Start here

These ten decisions shaped most of the others:

- [Whim chooses, and the agent talks and books](#13-whim-chooses-and-the-agent-talks-and-books)
- [Tool results carry data and no instructions](#22-tool-results-carry-data-and-no-instructions)
- [The agent picks the moment, and Whim sets a deadline](#26-the-agent-picks-the-moment-and-whim-sets-a-deadline)
- [One Cloudflare D1 database](#41-one-cloudflare-d1-database)
- [A fact needs a source](#52-a-fact-needs-a-source)
- [The collector runs on Cloudflare](#511-the-collector-runs-on-cloudflare)
- [Vectors are compared in code, after the filters](#67-vectors-are-compared-in-code-after-the-filters)
- [An unasked pick must clear a fixed bar](#77-an-unasked-pick-must-clear-a-fixed-bar)
- [Taste is rebuilt from the full history](#101-taste-is-rebuilt-from-the-full-history)
- [The 10 ms CPU limit shapes the code](#112-the-10-ms-cpu-limit-shapes-the-code)

## The main parts

```mermaid
flowchart LR
  pages[Public event pages] -->|pages and feeds| collector[Collector Worker]
  collector <-->|texts and vectors| ai[Workers AI]
  collector -->|records and vectors| db[(D1 database)]
  collector -->|cards| kv[(Workers KV)]
  db -->|activities and history| connector[Connector Worker]
  kv -->|cards and sign-in| connector
  connector -->|requests, picks and replies| db
  agent[AI agent] -->|free time and replies| connector
  connector -->|one pick or nothing| agent
  agent <-->|chat| person[Person]
```

The connector and the collector are two Cloudflare Workers that share one database. A third Worker serves a private admin site. All of it runs on Cloudflare's free plan.

## Where the numbers come from

Each number has one of four origins, and its entry says which:

- **Measured:** counted or timed on Whim's own records and code.
- **Published:** taken from a paper or a company's own write-up, with a link.
- **Platform limit:** set by Cloudflare's free plan for [Workers](https://developers.cloudflare.com/workers/platform/limits/), [D1](https://developers.cloudflare.com/d1/platform/limits/), [KV](https://developers.cloudflare.com/kv/platform/limits/), [Workers AI](https://developers.cloudflare.com/workers-ai/platform/pricing/) or [Queues](https://developers.cloudflare.com/queues/platform/pricing/).
- **First guess:** chosen by judgement so that Whim could run. Whim has two users, so no first guess has been tested against enough replies.

Claude did the research. Its report on turning events into vectors cites 28 arXiv papers, and it read some of them only as abstracts or summaries. The five published sources behind the comparison figures were checked against the originals on 22 December 2026.

The formula that ranks activities is in [7.1](#71-filter-score-check-then-apply-the-bar).

## Contents

1. [Product shape](#1-product-shape)
2. [The connector](#2-the-connector)
3. [Sign-in](#3-sign-in)
4. [Storage](#4-storage)
5. [Collecting](#5-collecting)
6. [Embedding and taste](#6-embedding-and-taste)
7. [Matching](#7-matching)
8. [Person data and setup](#8-person-data-and-setup)
9. [Cards and pictures](#9-cards-and-pictures)
10. [Learning](#10-learning)
11. [Cost and limits](#11-cost-and-limits)
12. [Privacy](#12-privacy)
13. [Admin and operations](#13-admin-and-operations)

## 1. Product shape

What Whim is responsible for, and what it leaves to the AI agent.

### 1.1 Whim is its own service with its own data

An AI agent can already answer "what should I do tonight?" with a web search. It finds what is ticketed and well promoted, its answers change from run to run, and it keeps no record of how each suggestion went. Whim holds a catalogue, a history for each person and a log of outcomes, so its picks can improve and you can measure whether they do. A second agent can use the same data later.

- **Alternative:** a file of instructions for an agent to follow, with no code. This was the first version of Whim ([SKILL.md](SKILL.md)).
- **Cost:** Whim has to build and maintain a catalogue, which is most of the work.

### 1.2 Whim lives inside an AI agent and has no app

The agent already has the conversation, the calendar and the person's attention. Whim is built first for Muse, Meta's agent in WhatsApp. An earlier test with another agent, Instinct, passed all five connection checks, but Instinct did not accept custom connectors ([the test](planning/04-spike.md)).

- **Alternative:** a Whim app.
- **Cost:** Whim depends on how the agent behaves. It can ask through tool descriptions, and it cannot force anything.

### 1.3 Whim chooses, and the agent talks and books

Whim knows the catalogue and what the person liked before. The agent knows the person's day and has booking tools. Whim returns a structured pick, and the agent writes the message. After a yes, the agent books and asks before it pays or shares personal details.

- **Alternative:** Whim writes the messages and handles bookings itself.
- **Cost:** the wording varies, and Whim cannot yet learn which wording earns a yes (2.6).

### 1.4 Each section can change on its own

Whim has eight sections: collecting, embedding, storage, person data, matching, delivery, learning and admin. They share only what they hand over. Collecting hands over a stored record, for example, so the collector can be rewritten without a change to matching.

- **Cost:** some steps sit between two sections. The design names an owner for each, because a step with no owner does not get built.

## 2. The connector

The connector is an MCP server, the standard way to give an AI agent new tools.

### 2.1 The agent finds Whim from its tool descriptions

Six tools do one job each: get a pick, get its details, record a reply, record feedback, record facts about the person, and report whether a pick was sent. The agent reads the descriptions and decides when to call. You can ask "what should I do tonight?" without naming Whim.

- **Cost:** the descriptions carry the behaviour rules, so they are long. Any change needs a live test with an agent.

### 2.2 Tool results carry data and no instructions

Early versions returned lines such as "send this card, then ask...". Muse's prompt-injection check rejected them. Model makers train agents to distrust instructions that arrive inside a tool result, so Whim returns labelled fields and keeps its rules in the tool descriptions.

- **Alternative:** instructions in each result, which would let Whim steer one answer at a time.
- **Cost:** Whim can change only the standing rules.

### 2.3 Every input is optional

A question before a recommendation puts people off, and the agent often knows the answer. The time, bad weather, place, budget, company and transport are typed fields, because a filter needs an exact value. The agent can also pass a distance limit, or ask for something "cheaper" or "closer" than the last pick. One free-text field carries anything else.

- **Alternative:** ask the person a set of questions first, or accept one free-text field.
- **Cost:** with no inputs, Whim falls back on defaults: now until 02:00, the city centre, public transport. It stores the free text and does not read it yet.

### 2.4 Each pick has its own random id

The first ids combined the activity and the date. A pick you asked for and a daily pick of the same activity then looked identical, although they are two events with two replies.

- **Cost:** the tools still accept the old ids, for picks made before the change.

### 2.5 Details travel with the pick

An agent can hold on to an old tool list and never call the details tool, so the pick includes the details. Each image address ends in a hash of the file. Muse once kept sending an old card after Whim replaced it, and a new address prevents that.

- **Cost:** each answer is longer than the card needs.

### 2.6 The agent picks the moment, and Whim sets a deadline
**Partly built.** Whim does not yet store the message the agent wrote.

A connector can speak only when an agent calls it, and only the agent can see the calendar and the chat. The agent therefore makes one check a day at a time it chooses. Whim answers with a pick and a send-by time, because Whim knows when the event starts, how long the trip takes and when booking closes. The agent then reports whether it sent the pick. Without the report, Whim could not tell an ignored pick from one that never arrived.

```
send by = the earliest of:
          start of the activity − travel time − 60 minutes
          close of booking − 60 minutes
          end of the day
```

- **Where the numbers come from:** the 60 minutes of notice and the 3 days are first guesses.
- **Alternative:** a fixed time each day.
- **Cost:** daily picks depend on the agent's own scheduler. Muse has made a daily check on its own and reported the pick as sent. In an earlier case it made one pick and never called again, so Whim now tells the agent when no daily check has arrived for 3 days.

### 2.7 Whim filters on free time

The agent sends the person's free times for the weeks ahead, and Whim picks something that fits. One call is enough. If the agent checked each suggestion against the calendar instead, a busy person could get three clashes in a row and then nothing. Free times that reach weeks ahead also let Whim suggest a concert next month.

- **Cost:** Whim learns when the person is free. It never sees what fills the calendar.

### 2.8 One unasked message a day

A unique index in the database enforces the limit. When Whim owes the person a "how was it?" after an outing, that question takes the day's slot and the pick waits. The question goes first because people forget how an outing felt, and their answer is the strongest signal Whim gets.

- **Cost:** a check-in can hold back one pick.

### 2.9 Daily picks stop only when the person asks

Whim stores a pause, with an end date if the person gives one. Ignored picks do not pause anything, because silence is not a request for fewer. Whim keeps the state itself after a note in Muse's memory once switched Whim off for two days and left no trace.

- **Alternative:** stop after three ignored picks or three refusals.
- **Cost:** someone who has lost interest keeps getting picks until they say stop.

### 2.10 Whim says when it fails

If Whim returned an empty answer to a direct question, the agent might invent a pick in Whim's name. Whim says that it could not pick. A failed daily check returns nothing and leaves the day open for another try.

- **Cost:** on those occasions the agent answers from its own tools.

### 2.11 Each person has a daily cap on calls

An agent stuck in a loop could use the free allowance of 100,000 requests a day and lock everyone out. Each person gets 300 tool calls a day. One database statement counts the call and decides. Each call also writes a log line with its duration and the agent's name, and none of the person's words.

- **Where the numbers come from:** 100,000 requests is a platform limit. The 300 is a first guess. It stops one looping agent at 0.3% of the day's requests.
- **Cost:** one row written per call.

### 2.12 A map point decides the city

The agent sends approximate coordinates for the person's home town. Whim matches them to the nearest city whose area reaches that far: 80 km for San Francisco, 30 km for Watford, 25 km for London. Outside those areas, Whim says it does not cover the place.

- **Where the numbers come from:** the distances are first guesses, chosen by the towns they should reach. Watford's 30 km takes in Harrow and Luton and stops short of Reading. London's 25 km takes in Croydon.
- **Alternative:** a list of town names, which missed places such as Hatch End, or the time zone, which cannot tell Watford from Manchester.
- **Cost:** an agent that sends no coordinates falls back on a short list of names.

### 2.13 Repeating a call is safe

Agents retry. The same request within 60 seconds returns the same pick, and a second daily check returns the pick that is already waiting. Whim first confirms that you can still attend it. The recommendation tool is marked read-only although it stores the pick, because agents ask the person to approve any tool marked as a write.

- **Where the numbers come from:** the 60 seconds is a first guess.
- **Cost:** the read-only mark departs from the MCP specification.

### 2.14 Each rule for the agent exists once

Every rule is one constant in the code, and the tool descriptions are built from those constants. Two copies of a rule would drift apart.

- **Cost:** an agent that reads both the server instructions and the descriptions sees the main rules twice.

### 2.15 The server keeps no session

Each tool answers in one response, and Whim has nothing to push to the agent. With no session, any Worker instance can answer any call. Requests over 16 KB are refused before any work starts, which protects the CPU limit (11.2).

- **Cost:** a long list of free times could pass 16 KB.

## 3. Sign-in

How a person connects their agent to Whim, and how Whim knows who is asking.

### 3.1 People sign in with Google

Every tool call belongs to one signed-in person. Whim uses OAuth 2.1 through Cloudflare's own library, which covers client registration, tokens and token storage, so Whim holds no token code. Google means no passwords to store. A sign-in lasts 90 days from its last use, and each access token lasts 1 hour. Both are first guesses.

- **Alternative:** a shared key in the connector address, as in the first test. Keys in addresses end up in logs and link previews.
- **Cost:** you need a Google account, and anyone with one can sign up.

### 3.2 Whim asks for approval before Google does

The person approves the agent on Whim's page and then signs in with Google. The MCP security guidance requires this for a server that signs people in through another provider. The tokens for both steps work once and are tied to the browser.

- **Cost:** one more tap. The browser remembers the approval for 30 days.

### 3.3 Each person gets a random id

The Google account id stays in one lookup entry. It appears in no token, log or database row, and connected agents never see it.

- **Cost:** to delete a person, you have to find their id through that entry first.

### 3.4 Names and emails stay out of the database

Sign-in data lives in Workers KV, apart from the activity and taste data in D1.

- **Cost:** deleting a person touches two stores, and the order counts. The sign-in goes first, or the agent's next call would create the person again.

### 3.5 The Google screen shows no logo

A logo triggers a Google review.

- **Cost:** the consent screen looks plain.

## 4. Storage

Where Whim keeps activities, people and the history of every pick.

### 4.1 One Cloudflare D1 database

D1 is SQLite run by Cloudflare. The Workers already run there, so D1 adds no second company, no password and no network service in between. Thirteen parts of the earlier Supabase design existed only to connect a database outside Cloudflare.

- **Alternative:** Supabase, a hosted Postgres.
- **Cost:** D1 cannot compare vectors, so Whim does it in code (6.7). It also has looser types and no read-only logins.

### 4.2 Activities and people share a database

A pick points at an activity and a person. A database can enforce that link only when it holds both.

- **Alternative:** a separate database for each, which would isolate the collector better.
- **Cost:** a later split means copying the catalogue tables across.

### 4.3 The database enforces the rules

Two requests can arrive together, so a check in code can be out of date by the time the write lands. Whim puts its rules in the tables as keys, checks and unique indexes, and sends writes that belong together as one batch.

- **Cost:** changing a rule takes a migration.

### 4.4 Store what happened, and rebuild the rest

Requests, picks, replies and outcomes are stored as they arrived and never edited. Taste scores are worked out from them and can be thrown away. If a learning rule turns out to be wrong, you change the rule and rebuild.

- **Cost:** a request that finds new history has to rebuild before it can pick (10.1).

### 4.5 Values have one format

Money is a whole number of cents or pence with a currency, because SQLite's decimals are inexact. Times are UTC text, which sorts in order. A vector is one binary field.

### 4.6 Restore comes with the database

D1 can go back to any minute of the last 7 days, which covers the most likely loss: a bad migration. The release script also exports the database before each migration.

- **Alternative:** a scheduled copy job.
- **Cost:** a restore undoes everything after that minute. Whim then sends no unasked pick until each person's next day, so it cannot send two.

### 4.7 One copy of the database

A read from a stale replica could say that nobody has had a pick today when someone has.

### 4.8 Activities keep their id

In the first collection run, eight basketball games had the right opponent and the wrong date. A correction under a new id would have left the wrong game live beside the right one. Whim updates the record in place, and an activity that no longer belongs is marked as ended.

- **Cost:** the table only grows.

### 4.9 Evidence sits on the activity

One field on each activity holds the page, quote and date behind its facts. People read it whole when they check a record.

- **Alternative:** a table with one row per fact.
- **Cost:** no query can ask which records quote a given page.

### 4.10 Each pick keeps its full reasoning

Whim stores the inputs, the number of activities each filter removed, every part of the score, the model check's answer and the ten runners-up. When a pick misses, you can see why.

- **Cost:** the record explains a pick and cannot replay it, because that day's vectors are gone.

### 4.11 Personal data goes after 12 months without use
**Planned**

A year covers seasonal habits, and older taste data describes someone who may have changed. Nobody can reach the limit before late 2027.

- **Cost:** an admin will run the check by hand (13.4).

### 4.12 A table waits until something reads it

Tables for venues and performers wait for the feature that needs them (6.8). Data that exists only once, such as a reply, is stored from the first day.

- **Cost:** the collector's 13 tables arrived in one large migration.

## 5. Collecting

How Whim turns public event pages into records it can trust.

### 5.1 Whim builds its catalogue ahead of time

Search and ticket sites miss a walk in a park, a free museum evening or a volunteer session. Whim collects from public pages in advance, so a pick never waits on another website.

- **Alternative:** search at the moment someone asks.
- **Cost:** the catalogue has to be kept fresh. Research agents gathered the first records by hand, and the collector now reads a smaller [list of sources](collector/src/sources.js).

### 5.2 A fact needs a source

Every fact keeps its page and a word-for-word quote. A field with no source stays empty and records why: the read failed, the page does not say, or the site refused. In the hand runs, agents filled gaps when left alone. They wrote "free" for volunteering and copied opening hours from another day. A wrong price or a closed door costs more trust than a missing fact.

- **Cost:** many records have gaps. On 22 December 2026, 4,537 of the 5,785 live activities had a price (78%). Most events publish no end time.

### 5.3 Models write descriptions and never facts

A model may read a fact from a page if it returns the quote, and a script confirms that the quote is there. Descriptions and estimates are Whim's own and are marked that way.

- **Cost:** genre counts as a fact, so it stays empty when the page does not state it.

### 5.4 One routine fetches every page

It obeys robots.txt, uses a fixed user agent, and pauses between reads of the same site. When a site refuses, Whim marks it as blocked and does not look for another way in. The rules live in one place because a rule kept in several places gets broken in one of them.

- **Cost:** sources behind a bot check are lost, including one ticket seller that held most of the missing prices.

### 5.5 A run takes every item

The first run had a target per batch and dropped about 940 items to meet it. Collecting now takes everything on a source's list, and matching handles variety.

- **Cost:** more to read and store.

### 5.6 The cheapest reading method comes first

Whim prefers a data feed, then event data embedded in the page, then a parser written for the page. Feeds and embedded data are exact and tend to survive a redesign.

- **Alternative:** have a model read every page.
- **Cost:** the collector skips a source that offers none of the three.

### 5.7 Venue facts are read once
**Partly built.** The hand run does this, and the collector does not.

A cinema states its ticket price once and a club states "21 and over" once, so events inherit them from the venue. The event's own page wins when it says something different.

- **Cost:** each copy of a venue's facts has to stay in step.

### 5.8 A run is checked before it counts

A redesigned site can return an empty list, which looks like a week with no events. A run fails when any of these is true, and the source then keeps its last good data:

```
items found = 0
items found < 50% of the last good run     (when that run had 10 or more)
items with a title, time and place < 60%   (some sources set their own share)
```

A smaller count passes as the new normal after three runs in a row that agree within 25%.

- **Where the numbers come from:** all four values are first guesses. [Spidermon](https://spidermon.readthedocs.io/en/latest/monitors.html), a monitoring tool for scrapers, runs the same kinds of check and leaves the minimum count for each user to set.
- **Cost:** a real drop of more than half also fails the check, until the third run.

### 5.9 Stale records are held back

Whim hides a record when its source has not shown it for too long. The hold applies only while at least one source in the same city still reads well. If every source goes quiet, the collector itself has stopped, and an ageing catalogue is better than an empty one.

```
days allowed = 2 × days between reads + 2, and at least 4
```

A source read every day gets 4 days and a weekly one gets 16. A source with a page for each event gets at least 8 days plus its reading interval, because Whim reads an unchanged page again only after 6 days.

- **Where the numbers come from:** first guesses. Twice the interval lets a source miss one read. The 2 days cover the gap between updates of the "last seen" date.
- **Cost:** if the collector stops, some live records will be wrong until their dates pass.

### 5.10 A repeated job changes nothing

Cloudflare's queue can deliver a job twice, so every write has a key that makes the second one harmless. A job that fails three times goes to a table of failed jobs. So does one that starts 12 times without finishing, which catches a page too big for the CPU limit.

- **Where the numbers come from:** 3 failures and 12 starts are first guesses. A start also counts when a job only waits for its turn at a site, so 12 is higher than 3.

### 5.11 The collector runs on Cloudflare

A daily timer writes one job per page, and a queue hands them out one at a time, so each job stays inside 10 ms of CPU. A second timer runs the model work once the free allowances reset. There is no server to look after and nothing to pay.

- **Alternative:** a virtual machine, or a script on a Mac.
- **Cost:** sites block cloud addresses more often than home connections. Nobody repairs a parser when a site changes, so the catalogue will thin over time.

### 5.12 Scripts extract, and small models write

Plain code handles facts, locations and merging. One small open model writes each activity's texts and a second, from a different family, checks them. A third turns the text into a vector. Cloudflare counts model work in units called neurons.

Some sources give a title and nothing else, and a model asked to describe a title invents the rest. For those sources Whim holds one true sentence that says what they list, such as "A free guided walking tour in San Francisco", and uses it word for word with hand-written matching texts. No model writes them. For every other event the second model also says whether a stranger would know what it is, and an event that fails is held back.

```
neurons per event = 14.5 to write + 15.0 to check + 0.2 for the vector = 29.7, planned as 30
events per day    = 8,000 ÷ 30 = about 265
```

- **Where the numbers come from:** 10,000 free neurons a day is a platform limit, and the collector stops at 8,000. The cost per event was worked out from Cloudflare's price list and typical text lengths in December 2026. An event known only by its title needs just the vector. The plan expected about 45 new events a day. About 3,500 were waiting on 22 December, which is 13 days of work.
- **Cost:** a larger model wrote the first texts, and nobody has tested whether the smaller ones match as well. Events known only by their titles share one set of matching texts per kind, so only the title tells them apart.

### 5.13 The best source owns the record

A venue's own site outranks a curated listing, which outranks an open listing where anyone can post. Only the owner can change a price or mark an event as sold out. A security review found that, without this rule, a fake copy of an event could hide the real one.

Two listings count as the same event when all three hold: they start within 15 minutes of each other, they share a venue name or lie within 150 metres, and they share at least 60% of their title words (or one title contains the other).

- **Where the numbers come from:** the 15 minutes, 150 metres and 60% are first guesses.
- **Cost:** Whim ignores a correct update that appears only on a lower-ranked site.

### 5.14 Whim emails the owner when collecting breaks

The collector once stopped at its own read cap for two days, and nobody noticed. It now emails the owner only for serious faults: no source of a city reads well, no discovery starts for 3 days, or the connector logs 3 or more database errors in the sample of a day. Each fault is emailed once, and again only if it clears and comes back. The owner no longer works on Whim day to day and wants no routine email, so there is no weekly "all fine".

- **Cost:** smaller faults, such as a cap reached, a failed job or a blocked source, show only in the log. Silence does not prove that the alerts still work. The check reads a sample of the log and can miss database errors on a busy day.

## 6. Embedding and taste

An embedding turns text into a list of numbers, called a vector. Activities that feel alike end up close together, so Whim can compare a person's taste with an activity.

### 6.1 Every vector names its version

Vectors from two models, or two versions of a prompt, cannot be compared. Each one stores what made it, and a single setting names the version in use.

- **Cost:** a new version has to be built in full before the switch.

### 6.2 Embed the source text

The card is written to persuade, and its tone would pull every activity towards the same marketing voice. The source text says more about the activity.

- **Cost:** it is still open what to do for a record with no source text.

### 6.3 Rewrite every source in one structure first

Embedding models group text by style as well as meaning. A model first rewrites each source in a fixed order: what you do, effort, social feel, setting, mood. The rewrite leaves out dates and prices, which belong to the filters. It also avoids negatives, because "no loud music" lands close to "loud music". Whim tested this on 400 records. For 40 of them, four AI judges scored the 5 nearest matches from 0 (unrelated) to 3 (the same kind of experience), without knowing which method found which match.

| Text that was embedded | Mean score, 0 to 3 | Matches from the same website |
|---|---|---|
| The card's description | 1.36 | 32% |
| The rewrite | 1.76 | 21% |

- **Where the numbers come from:** measured on 12 December 2026 ([method](planning/evaluations/rewrite-2026-12-12/)). The rewrite won for 28 of the 40, lost for 6 and tied for 6. The gain has a 95% interval of 0.26 to 0.54. DoorDash [published the same direction](https://careersatdoordash.com/blog/doordash-llms-to-build-content-embeddings-for-search-and-recommendations/): text written by a model raised its item matches by 31%, and a better encoder alone by 6%. On negatives, [NevIR](https://arxiv.org/abs/2305.07614) found that encoders of this kind scored 6.8% to 11.1% where a random guess scores 25%.
- **Cost:** the test was small, and one model family wrote and judged the texts.

### 6.4 Describe how it feels, then check the text

Pages say what happens and rarely how it feels, and taste depends on the feel. A model adds a short profile covering pace, noise, mood and who goes. A second model compares it with the source and removes what the source does not support. That second pass changed 1,919 of the first 3,512 texts (55%).

- **Cost:** a short source gives a vague profile.

### 6.5 Qwen3-Embedding 0.6B makes the vectors

Its family ranked best in the one published test that matches Whim's case, recommending with no usage data and no training. The small size came third of the seven encoders tested. Its licence allows commercial use, and it runs on Workers AI.

| Method in the test | Ranking score (nDCG@10, higher is better) |
|---|---|
| Qwen3-Embedding 8B | 0.430 |
| gte-Qwen2 7B | 0.412 |
| **Qwen3-Embedding 0.6B (Whim's)** | 0.401 |
| BM25, a keyword search | 0.362 |
| GPT-4.1 choosing from a list | 0.283 |

- **Where the numbers come from:** published by [Kusano et al., 2025](https://arxiv.org/abs/2512.13001), as the average over films, jobs and shopping. None of its data is about events. On the model's [own likeness test](https://arxiv.org/abs/2506.05176) the small size scores 86.6 and the 8B size 88.6.
- **Alternative:** a larger size, which ranks a little better, or fine-tuning, which needs replies that Whim does not have yet.
- **Cost:** a change of model means rebuilding every vector.

### 6.6 Vectors keep 512 of their 1,024 numbers

A pick has to fit in 10 ms of CPU time (11.2). Shorter vectors take less time to read.

| Numbers kept | Time for a pick over 907 candidates | Of the 5 nearest, how many stay the same |
|---|---|---|
| 1,024 | 10.7 to 11.5 ms | 5 |
| 512 | 9.1 to 9.5 ms | 4.25 |
| 256 | 8.3 to 9.2 ms | 3.94 |

- **Where the numbers come from:** measured on 12 December 2026 with 16 activities ([results](planning/evaluations/taste-2026-12-12/dimensions.md)). Each time adds a timing in Node to one in a local copy of Cloudflare's runtime, so it is an estimate. DoorDash keeps 256 numbers.
- **Cost:** a small loss of quality. At 256 numbers the loss was visible, so Whim stopped at 512.

### 6.7 Vectors are compared in code, after the filters

The filters cut thousands of activities to hundreds. Whim loads the vectors of those that are left, keeps them in memory while the Worker instance lives, and compares each one with the person's vector.

```
match = p1 × a1 + p2 × a2 + … + p512 × a512
```

Here `p` is the person's vector and `a` is the activity's. Both are scaled to length 1, so a match lies between −1 and 1.

- **Alternative:** a vector database, which D1 is not.
- **Cost:** the time grows with the catalogue and already sits close to 10 ms.

### 6.8 Venues and performers will get vectors later
**Planned**

An event happens once, so it cannot build up replies. Its venue, organiser and performer come back. Every record already holds those three ids, so today's replies will count when this is built. It needs thousands of them to be useful.

- **Cost:** it is undecided how these vectors would combine with the text.

### 6.9 Collecting writes the text, and embedding makes the vector

The collector has the source page open, so it writes the texts in the same job.

- **Cost:** prompts live in the collecting code.

### 6.10 Text vectors replaced a list of taste labels

The first plan scored each activity on about 20 named qualities. A fixed list covers only what is on it, and each new label means reading every activity again.

- **Cost:** a position in a vector has no name, so Whim cannot say which quality drove a pick.

### 6.11 Everyone's taste is scored on one scale

Matches sit in a narrow band: for a typical person the worst is 0.27 and the best is 0.78. The score subtracts the average match and multiplies by a fixed weight, using the same two numbers for everyone. With an average per person, someone who suits nothing in the catalogue would still see their best option clear the bar.

```
taste points = 8 × (match − 0.5377)
```

- **Where the numbers come from:** 0.5377 is measured. It is the mean of 294,784 matches between the catalogue and 84 test people, made from every choice of 2 or 3 of the first 8 setup activities (12 December 2026). The 8 is a judgement on the same data. On its own it turns the worst match into a score of 0.10 and the best into 0.87. A weight of 6 gave 0.17 to 0.81. A weight of 10 gave 0.06 to 0.92 and pushed the best matches too close together.
- **Cost:** someone with broad tastes gets a pick on most days, and someone with narrow tastes on fewer.

### 6.12 New activities start with an estimate of their appeal
**Partly built.** The estimates come from general knowledge. A version that reads current reviews is planned.

With no replies, every activity would rank the same for a new person. A model marks each one from 1 to 5 as someone who knows the city would, and gives 3 when unsure. The mark moves the score a little:

```
appeal = 0.25 × (mark − 3)
```

One mark is worth the same as a difference of 0.03 in the taste match, so taste decides and the mark settles close calls.

- **Where the numbers come from:** the 0.25 is a first guess. On 22 December 2026, 53% of live activities had a 3, 41% a 4, 4% a 5 and 2% a lower mark.
- **Alternative:** start everything equal, or have an admin mark each activity.
- **Cost:** marks favour what is already popular, and nothing checks them.

## 7. Matching

How Whim gets from thousands of activities to one, or to none.

### 7.1 Filter, score, check, then apply the bar

A filter is exact and cheap, so it runs first and removes what the person cannot do. Taste and willingness to pay are matters of degree and belong in the score. A model checks the top few, and the bar decides whether the winner is good enough to send.

```
sum   = 8 × (match − 0.5377)         taste (6.11)
      + 0.25 × (mark − 3)            appeal (6.12)
      − 0.25 if the trip is longer than people usually make for it
      − 0.25 if it is the same kind of activity as the last pick

score = 1 ÷ (1 + e^−sum)  ×  price factor (7.6)  ×  check factor (7.8)
```

The middle step turns any sum into a number between 0 and 1. An average activity has a sum of 0 and scores 0.5. For someone with no taste data the first line is 0, and a kind of activity they chose at setup adds 0.25.

An example: a $40 show in San Francisco with a match of 0.65 and a mark of 4. Taste gives 0.90 and appeal gives 0.25, so the sum is 1.15 and the middle step gives 0.76. The price factor is 0.74, and the final score is 0.56. That clears the bar of 0.5. The same show at $84 scores 0.19 and stays back.

- **Where the numbers come from:** 0.5377 is measured, the 8 was chosen from that measurement, and each 0.25 is a first guess. The shape is Whim's own design and does not come from a paper.
- **Cost:** a wrong filter hides an activity completely. Whim logs how many each filter removed, so an empty result can be traced.

### 7.2 A missing fact passes

Most records lack something, and a strict rule would empty the catalogue. A venue marked as having steps is removed for someone with access needs. A venue with no mark passes, with the line "step-free access not confirmed".

- **Cost:** the person has to check an unconfirmed venue. An unlit trail with no daylight mark can pass after sunset.

### 7.3 A stated limit removes, and a habit lowers the score

"Under $40" is a rule, and breaking it costs trust. If the person has set no limit, a higher price lowers the score, so a strong match can still win.

- **Cost:** a distance limit lasts for one request, because Whim does not store it yet.

### 7.4 Whim estimates travel time itself

It starts from the straight-line distance and applies a speed for each transport mode and city. The person's location never goes to a routing service, and Whim can test every activity.

```
minutes = km × 1.3 ÷ speed × 60 + wait
```

| Mode | Speed | Wait |
|---|---|---|
| Walking | 4.8 km/h | none |
| Cycling | 15 km/h | none |
| Car | 25 km/h | none |
| Public transport, San Francisco | 15 km/h | 10 minutes |
| Public transport, London | 25 km/h | 10 minutes |
| Public transport, Watford | 15 km/h for the first 6 km, then 40 km/h | 10 minutes |

The 1.3 allows for streets that bend. The London and Watford speeds already include it, so those two leave it out.

- **Where the numbers come from:** all are first guesses. The Watford speeds were set so that Watford to central London (25 km) takes 63 minutes, door to door. Nobody has compared the results with a journey planner.
- **Cost:** the estimate is wrong across water. A straight line from San Francisco to Oakland ignores the Bay.

### 7.5 Simple filters run inside the database

A D1 query accepts at most 100 values, so passing hundreds of activity ids back and forth fails. Filters that need only the record run in the first query.

- **Cost:** the filter logic is split between SQL and JavaScript.

### 7.6 Expensive picks are occasional

Whim compares a price with what the person usually spends. Comparing it with similar activities would let costly kinds win as often as cheap ones. Each day is either "chill", where high prices lower the score, or "go big", where they do not.

```
price factor     = 0.5 ^ ((price − usual spend) ÷ usual spend)     and 1 at or below the usual spend
chance of go big = days since the last big pick ÷ 14               and never above 1
```

With a usual spend of $28, a $28 ticket keeps its full score, $40 keeps 74%, $56 keeps half and $100 keeps 17%. A pick counts as big above twice the usual spend. A person who states a budget gets a price factor of 1 for everything inside it.

- **Where the numbers come from:** the usual spend starts at the middle paid price in each city's catalogue: $28 in San Francisco (measured on 11 December 2026), £17 in London and £18 in Watford (both on 22 December). The halving and the 14 days are first guesses. With one draw a day, the 14 gives a go-big day 4.4 days after the last big pick on average. A go-big day can still end in a cheap pick, because it only removes the price penalty.
- **Cost:** everyone starts from the city's typical spend, and the person's own takes several yeses to show (10.5).

### 7.7 An unasked pick must clear a fixed bar

A daily pick needs a score above 0.5, which is what an average activity gets (7.1). If nothing clears it, Whim stays quiet. A forced pick costs trust. When you ask, there is no bar, because a fair suggestion is better than none.

- **Where the numbers come from:** the 0.5 follows from the formula. For someone with no taste data, a mark of 3 scores exactly 0.50 and fails, a mark of 4 scores 0.56 and a mark of 5 scores 0.62. Measured on test people with an average mark and price, 14% of the catalogue clears the bar after one like, 37% after two and 56% after three. At least 94% of a person's 50 best matches clear it, so the bar seldom stops a pick when there is a wide choice.
- **Alternative:** a bar based on rank, which would send a poor favourite and hold back a good seventh choice.
- **Cost:** when the filters leave few activities, days can pass with no pick.

### 7.8 A model check can lower a score and never raise it

A vector cannot hold a dislike: a love of music can pull a loud gig to the top for someone who hates noise. A small model reads the person's stated dislikes beside each of the top activities, five at most, and answers "fits" (a factor of 1), "unsure" (0.5) or "conflicts" (0). Conflicts rules the activity out only when the dislike is in the person's own words. A daily pick goes out only on "fits".

The model does not choose the winner. In the published comparison (6.5), Whim's encoder ranked items better than GPT-4.1 did, at 0.401 against 0.283. Models also favour items by their position in a list. The model never sees the person's id, name or email.

- **Where the numbers come from:** five activities, 2 seconds and the 0.5 for "unsure" are first guesses. The check stops at 1,500 neurons a day, which fits in the 2,000 that the collector leaves free.
- **Cost:** a pick can take up to 2 seconds longer. If the model fails or is slow, the pick goes out unchecked.

### 7.9 A declined pick rests before it returns

Whim repeats no unasked pick within 30 days. After two refusals, an activity rests for 60 days. After a yes, it waits until Whim hears how it went. Whim also avoids the same venue for 7 days and marks down the last kind of activity, because one theatre can have dozens of shows.

- **Where the numbers come from:** all are first guesses. Two refusals mean no for now, and 60 days gives the line-up, the weather or the person time to change.
- **Cost:** a good match can wait longer than it needs to.

### 7.10 Trends and exploration come later
**Planned**

The score has a place for rising interest, fixed at 1 until Whim has a source that measures it. Deliberately different picks will start once a person's picks begin to look alike.

- **Cost:** early variety comes only from knowing little about the person.

### 7.11 "Something calmer" will bend one request
**Planned**

The agent will send a phrase and its opposite, such as "calm, quiet" and "loud, busy". Subtracting one vector from the other gives a direction, and Whim will favour activities that lie along it for that request only. The method works for any word and leaves the person's stored taste alone.

- **Cost:** qualities that go together move together, by an amount nobody has measured.

### 7.12 Questions come after the pick

Whim asks for a missing fact only when the best pick depends on it, such as an age limit. The person sees the pick first and then at most one question, so they can see why it was asked.

- **Alternative:** ask everything at setup.
- **Cost:** a pick that needs two missing facts gives way to the next best.

### 7.13 Setup ends with a pick

After the setup choices, people expect to see where those choices led. Whim picks from the whole catalogue with no bar, and leaves out the activities it showed during setup and their venues.

- **Cost:** the first pick is always on a "chill" day, so it is rarely an expensive one.

### 7.14 A person sets the score's values

There are too few replies to fit the values with a method. They sit in [one file](worker/src/matching/provisional.js), and each request records the version it used.

- **Cost:** they change only when an admin changes them.

### 7.15 Opening hours respect holidays and daylight

Few pages list holiday closures, so Whim treats a venue as closed on the city's main holidays unless its page says otherwise. An outdoor place marked for daylight closes at sunset. Public land that is always open is exempt from holidays and shows as free.

- **Cost:** Whim misses a venue that does open on a holiday.

### 7.16 The agent checks the weather

The agent already has a forecast and knows where the person will be. It sends the times when rain, snow, a storm or strong wind is forecast, and Whim keeps outdoor activities out of them. An event in the rain is removed. An open park moves to the dry hours. Whim needs no weather service and sends no location out.

- **Alternative:** Whim fetches a forecast for each city, which it could check on each pick.
- **Cost:** a pick ignores the weather when the agent leaves the input out.

## 8. Person data and setup

What Whim knows about a person, and how it asks.

### 8.1 Only the person can set a limit
**Partly built.** Reading public profiles is planned.

Whim learns from what the person says, what the agent already knows and, later, public profiles the person names. The agent's view of someone is a guess, and a guess should not remove an activity for good. Whim will read only profiles the person names, because a search by name can find someone else.

- **Cost:** some networks show little without a login.

### 8.2 Setup is two pictures and one line

The person sees eight real activities and says which they would do, then eight more and says which they would not. Then one line asks if there is anything Whim should never suggest. People find it hard to describe their taste and easy to react to an example. An activity they do not mention stays neutral.

- **Where the numbers come from:** eight per picture is a first guess.
- **Alternative:** a form, or rounds of questions. Whim's setup was chosen from 13 designs.
- **Cost:** Whim cannot make the agent show the pictures.

### 8.3 A pick never waits for answers

If a pick depended on finishing setup, people who skip it would leave. Every input has a default.

- **Cost:** for someone who skips setup, picks rank by general appeal until they reply.

### 8.4 Whim stores a birth year

An age goes out of date.

- **Cost:** Whim counts someone as 21 for the whole year in which they turn 21.

## 9. Cards and pictures

How each pick gets the picture that arrives in the chat.

### 9.1 Every pick has a picture card

A square picture carries the title, one line, the place, time, cost and length. Whim leaves out a fact it does not know, and never shows "Free" for an unknown price.

- **Cost:** the date is on the card, so each session needs its own: 4,852 cards for 2,802 activities on 14 December 2026.

### 9.2 Every card shows a photo when one can be read

An event shows the photo from its public page. When that page has none, the card shows the venue. A hand-loaded activity can also show its artist, from photo lists made on the Mac that stay out of git. The collector skips the artist, because a search by name can put the wrong person on a card. A venue photo comes from Wikimedia Commons, with its author and licence, or from the venue's own site, with its address. After that comes a stock photo that fits the activity, credited as stock. A drawing appears only when there is no photo to show, because it says little about the event.

- **Alternative:** generated images, which drift in style and cost money.
- **Cost:** a stock photo does not show the real place, so its credit says it is stock. A flyer is cropped to fill the space, so some of its small print is cut.

### 9.3 Cards are drawn in advance

Drawing a card takes hundreds of milliseconds, and a request gets 10 ms of CPU. The cards are static files, which are free to serve and use no Worker time.

- **Alternative:** Cloudflare's file storage (R2), which needs a payment card, or the database, which is too small.
- **Cost:** static files change only on a deploy. The deploy script stops if the files and the database disagree.

### 9.4 A card's file name changes with its content

The name ends in a hash of the words, the picture and the drawing code. A rebuild draws only what changed, and no cache can show an old card.

- **Cost:** a change to the drawing code renames every card.

### 9.5 New events start with a stock photo

The collector cannot add static files, so a new event goes live with a ready-made card for its kind: a stock photo, or a drawing where no photo exists. A later job lays out the photo, its credit and the facts in a headless browser and stores a screenshot in Workers KV. The job tries the event's own photo first. When it cannot read that one, it takes a photo of the venue or a stock photo from a list that ships with the collector. The card shows the same facts in the same layout as a hand-loaded one. When a fact on it changes or its date passes, the collector draws it again.

- **Alternative:** one card for each date, as hand-loaded events have, which needs more browser time than the free plan gives. A photo search for each event adds requests and could put the wrong place on a card.
- **Cost:** on a day with no browser time left, new events keep the ready-made card. The list of photos changes only on a deploy. An event has one card for all its dates, so a card can say "Several dates" and the message gives the date. A changed card shows the ready-made one until the next night.

## 10. Learning

How a reply today changes the pick tomorrow.

### 10.1 Taste is rebuilt from the full history

After each reply, the next pick rebuilds the person's taste from every stored row. The result is the same whatever order the replies arrived in, a duplicate changes nothing, and a new rule applies to old replies at once. A counter on the person's row tells the pick that a rebuild is due.

- **Alternative:** adjust the stored taste after each reply.
- **Cost:** the rebuild has to fit in the 10 ms limit. If it stops fitting, Whim will keep a running total.

### 10.2 Taste is a weighted average

A person's vector is the average of what they liked, so it needs no training.

```
person = 8 × setup answers + (weight × activity), added up over every reply
```

The result is scaled to length 1. The weights are in 10.3. The setup answers count as 8 likes, so one outing cannot swing the profile: the first is 1 part in 9 (11%) and the fortieth is 1 in 48 (2%).

- **Where the numbers come from:** the 8 is a first guess.
- **Cost:** an average blurs mixed tastes. Several vectors per person can follow when there are more replies.

### 10.3 Going counts most

Some yeses are polite, so a yes counts for less than an outing.

| What happened | Weight |
|---|---|
| Went, and would go again | 1 |
| Went, and did not say if they would go again | 0.3 |
| Said yes, and Whim does not know the outcome | 0.3 |
| Said yes, then did not go | 0.1 |
| Asked for details | 0.1 |
| Said no, or did not reply | 0 |
| Went, and would not go again | 0, and it cancels earlier likes of that activity |

- **Where the numbers come from:** first guesses. The order has published support: [X's ranking weights](https://github.com/twitter/the-algorithm-ml/blob/main/projects/home/recap/README.md) of April 2023 gave a reply 13.5 and a like 0.5. Those weights also correct for how rare each action is, so they say nothing about 0.3 or 0.1.
- **Cost:** Whim does not read why someone did not go. The weights need a review after about 30 yeses with a known outcome.

### 10.4 A no is never permanent

Someone who turns down a jazz night may dislike the venue, the price or the day. A refusal lowers similar activities for a while and then fades. Whim adds a "never" only when the person says so, because a filter it inferred would hide activities and nobody would see the mistake.

- **Cost:** a kind of activity the person dislikes can come back.

### 10.5 Whim learns what a person usually spends

High prices lower the score, so most yeses are cheap whatever the person would pay. A plain average would drift down until everything looks expensive. Yeses can raise the usual spend above the city's figure, and they never lower it. One expensive evening does not move it.

Each pick works the figure out from the stored replies. It is never out of date, and it uses the yeses in the currency of the city the person asks about.

```
usual spend = the middle value of (city's figure × 5, and the price of each yes)
              and never below the city's figure
```

For example, someone in San Francisco starts at $28. After yeses at $40, $45, $50, $60 and $60, their usual spend becomes $34.

- **Where the numbers come from:** the five is a first guess. The city figures are in 7.6.
- **Alternative:** store the figure with the person's taste. A stored figure needs a rebuild after each reply, and one per currency.
- **Cost:** a person needs five yeses above the city's figure before it moves. Someone who spends less than the city's figure keeps it, because Whim does not ask what they usually spend.

### 10.6 Appeal will come from replies
**Planned**

Once five people have answered about an activity, their replies will start to replace its estimated mark (6.12). Fewer than five say more about those people than about the activity.

```
appeal = (m × starting appeal + positive replies − replies × average share of positive replies) ÷ (replies + m)
```

With no replies this gives the starting appeal. As replies build up, it moves to how far the activity sits above or below the average.

- **Where the numbers come from:** five people is a first guess, and `m` (how many replies the starting mark is worth) is not set.
- **Cost:** no activity has five replies yet.

### 10.7 The measure is outings people would repeat

The main number is outings a person would repeat, per person per week. A yes that led nowhere does not count, and neither does an outing the agent only assumed.

- **Cost:** with a handful of people the number is too small to trust, so an admin reads the picks and replies by hand.

## 11. Cost and limits

How Whim runs for nothing, and what that rules out.

### 11.1 Whim runs on the free plan

There is no payment card on the account. Past a free limit, Cloudflare refuses the request and sends no bill. Whim will move to the paid plan when the database nears 500 MB or a request needs more CPU time.

- **Cost:** the limits shape the design, as the entries below show.

### 11.2 The 10 ms CPU limit shapes the code

Each request gets 10 ms of CPU. Several decisions follow from that: shorter vectors (6.6), filters in SQL (7.5), vectors kept in memory (6.7), cards drawn in advance (9.3) and one page per collector job (5.11).

- **Cost:** each one gives up a little quality or simplicity for time.

### 11.3 Whim uses no service that needs a payment card

That rules out R2, Cloudflare's file storage, so cards are static files or KV values.

- **Cost:** Whim keeps no archive of the pages it read.

### 11.4 The collector leaves room for the connector

Both share one account's daily allowances. The collector counts what it uses and stops at its own caps, all below Cloudflare's. The tightest is KV writes, because sign-in needs the rest.

| Each day | Collector stops at | Free limit |
|---|---|---|
| Model units (neurons) | 8,000 | 10,000 |
| Database rows read | 1,000,000 | 5,000,000 |
| Database rows written | 45,000 | 100,000 |
| Queue operations | 6,000 | 10,000 |
| Browser time | 8 minutes | 10 minutes |
| KV writes | 100 | 1,000 |

- **Where the numbers come from:** the right column is Cloudflare's. The caps are judgements about how much the connector needs.
- **Cost:** a large backlog takes several days to clear.

### 11.5 Database reads run out first

D1 counts every row a query looks at and allows 5 million a day. An audit showed that Whim would stop at about 14 daily users. Two indexes and a rewritten query cut the rows, which allows about 70 users.

```
before: 5,000,000 ÷ 165,000 rows a pick = 30 picks a day
after:  5,000,000 ÷ 29,000 rows a pick  = 172 picks a day
```

- **Where the numbers come from:** 5 million is a platform limit. The rows were measured on a copy of the catalogue on 13 December 2026: up to 165,000 before, and 23,000 to 36,000 after. The user counts are estimates that allow each person a little over two picks a day.
- **Cost:** KV writes come next, at about 80 daily users. Sign-in fails when they run out.

### 11.5a Collecting costs the same however many sources are due

Starting a run used to take 4 queries per source, and D1 allows 50 per run. About 9 sources started each day, San Francisco came first, and no London or Watford source ever ran. All due sources now start in 7 queries, and the cities take turns. New indexes stop the collector from scanning whole tables.

- **Cost:** each index adds a row written per record, so a full load from empty takes two days.

### 11.6 A log line can be lost, and a pick cannot

The log is written after the answer is ready, and a failed write is dropped. Logging stops for the day after 600 tool calls by everyone together, which leaves enough KV writes for sign-in.

- **Where the numbers come from:** 1,000 KV writes a day is a platform limit. The log can use 600 and the collector 100, which leaves 300 for sign-in. The 600 is a first guess.
- **Cost:** on a busy day the log ends after the 600th call.

### 11.7 Picks survive the write limit

Two full reloads once used the day's 100,000 row writes, and every write failed until midnight UTC. A load now writes only the rows that changed. If writes do run out, a person who asks still gets a pick, and Whim does not save it.

- **Cost:** an unsaved pick can come up again. Daily picks stop for the day, because Whim cannot record that one was sent.

## 12. Privacy

What Whim keeps out of its own reach.

### 12.1 Whim sees free times and no calendar

Whim needs to know when the person is free. The agent keeps the rest.

- **Cost:** the agent decides what counts as free, and Whim cannot check it.

### 12.2 The database holds no names

It uses random ids (3.3). Names and emails stay in the sign-in store, and Whim discards Google's tokens after sign-in.

- **Cost:** deleting a person touches two stores (3.4).

### 12.3 Location stays inside Whim

Whim stores the coordinates of the person's home town and works out travel time itself (7.4).

- **Cost:** travel times are rough.

### 12.4 Deleting a person removes every row

Every table with personal data points at the person's row and is deleted with it, so no table can be forgotten.

- **Cost:** an admin does this by hand today. It has to move into the product before Whim can join Muse's connector directory.

### 12.5 Collected records stay out of the repository

This repository holds 44 records made by hand. The collected ones contain facts and listing text from sites such as Eventbrite, which are not Whim's to publish. The evidence, source text, activity texts and photo lists are left out too. The admin site shows a short quote for each fact with its page, and never the source text.

- **Cost:** a clone cannot rebuild the activity texts or check a fact against its quote. The tests use made-up records.

## 13. Admin and operations

How the owner sees what Whim is doing and releases changes.

### 13.1 The admin site is separate

It reads the stored records and the connector's log, writes nothing, and shares no code with the connector.

- **Cost:** it reads the record files today. It should read the database.

### 13.2 The admin site checks sign-in twice

Cloudflare Access sits in front with a list of allowed people. The Worker then verifies the Access token itself and refuses if anything is missing, so one mistake does not expose the records.

- **Cost:** an admin needs a Cloudflare account.

### 13.3 The log is behind the same sign-in

The first log page took a key in its address, and request logs record addresses.

### 13.4 Three jobs stay manual

An admin re-checks the 44 hand-made records, runs the 12-month deletion check (4.11) and sets the score's values. With two users, tools for these would cost more than they save.

- **Cost:** someone has to remember them.

### 13.5 One release routine

A script exports the database, applies the migration, deploys, makes a test call and rolls back if the call fails. A person starts it.

- **Alternative:** an automated pipeline.
- **Cost:** nothing runs the tests on each change unless someone does.

### 13.6 Most tests run without Cloudflare

They run in Node against an in-memory stand-in for D1. A smaller suite runs in workerd, Cloudflare's own runtime, with the real migrations, the database rules and a full pick.

- **Cost:** the stand-in can behave differently from D1.
