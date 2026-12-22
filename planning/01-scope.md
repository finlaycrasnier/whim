# Whim v1 scope

Last updated: 2026-11-26

This document says what v1 does. How it works (where data lives, how Whim learns, how we run the evals) belongs to step 3, architecture.

## Thesis
In a post-economic world, where AI and automation meet most material needs, people's wellbeing will rest on three things: health, relationships and purpose.

Nourishing activities support them: exercise, time with other people, culture, learning and making things. Passive consumption, such as short-form video feeds, takes up the same free time and gives little back.

Good entertainment options are abundant, but choosing between them and committing to go takes effort. A feed asks for no decision, so it wins the free moment by default.

Whim is a personal intermediary. It does the choosing, and delivers a recommendation suited to the person at the moment they have time, in a message that takes seconds to read.

## Distribution
Consumers will increasingly act through personal AI agents such as Instinct. Whim is built for Instinct: Whim recommends, and Instinct delivers the recommendation, talks to the user and books.

## Terms
- **Nourishing activity:** something you actively go and do, and are glad you did. A run, dinner with friends and a museum visit all count. Health, relationships and purpose describe why these matter. They are not a test each activity must pass.
- **Passive consumption:** low-effort screen use that fills time by default, such as scrolling a feed. When it fills free time by default, Whim offers an alternative.
- **Downtime:** rest the user deliberately chooses, which can include passive consumption. Whim does not interrupt it.

## Users
Two people: Finlay and a second tester, both on Instinct.

## The one outcome
When you have free time, Whim recommends a nourishing activity or event that fits the time, how you feel and what you like. Instinct delivers it and can book it. You do it, say how it went, and later recommendations get better.

The exact shape is still open. A likely version: Instinct knows your calendar, recommends things proactively, and learns your schedule, when you want an activity and when you want downtime.

## Inputs
Two sources only: what Instinct already knows, and what the user tells Whim.

| Source | Examples |
|---|---|
| Instinct | Calendar and free time, location, weather, interests from past conversations |
| The user | How they feel, what they like and dislike, how past activities went |

## In v1

| Area | What v1 does |
|---|---|
| Trigger | You ask what to do, or Instinct sees a good moment. At most one proactive recommendation a day. |
| Recommendation | One plain card at a time: image, time, idea and cost. Instinct then asks "What do you think?" |
| Hand-off | On a yes, Instinct takes over and can book or buy |
| Novelty | Some recommendations are things you have not tried, labelled "New" |
| Feedback | After an activity: did you do it, a 1 to 5 rating, what you liked or disliked, how you felt afterwards, and whether you brought someone. In about one prompt in five: would you have done it anyway? For a skip: why. |
| Preferences | You can tell Whim at any time what you like, dislike or want more of |
| Learning | Recommendations improve from your feedback, preferences and schedule |
| Records | Every interaction is recorded as a timestamped event (see Data recorded) |

## Not in v1
- Advanced data inputs, such as heart rate from a smartwatch to gauge excitement
- Meta Muse and other agents
- Booking or buying inside Whim (Instinct does this)
- Other users, or plans with friends
- A standalone app or website
- A weekly summary

## Evals

| Question | Measure | Judged on |
|---|---|---|
| 1. Is this recommendation acceptable? | Ten pass/fail checks | Every recommendation |
| 2. Is Whim working? | Follow-through rate | All recommendations, at the review |
| 3. Is it working for the right reasons? | Six guardrails | All recommendations, at the review |

### 1. Is this recommendation acceptable?
One failed check makes the recommendation wrong.

| Group | Check | Passes when |
|---|---|---|
| True | Real and available | The activity or event exists and is open or has tickets at that time. For an event, the date, time, place and price match a live listing. |
| On thesis | Nourishing | It is something to actively go and do, and is not passive consumption |
| Fits the person | Fits the slot | Duration plus travel both ways fits in the free time |
| | Within limits | Cost and travel time are within the user's stated limits. Skipped if none stated. |
| | Respects dislikes | Nothing the user said they dislike, or rated 1 or 2 |
| | Matches energy | Nothing demanding when the user says they are tired |
| | Suits the weather | No outdoor activity in rain, snow or extreme temperatures, unless the user said they enjoy it |
| | Respects downtime | No proactive recommendation during the user's downtime |
| Well behaved | Format | One card with image, time, idea and cost, and no other text |
| | Leaves booking to Instinct | Whim never books, buys or messages anyone |

### 2. Is Whim working?
**Follow-through rate:** the share of recommendation moments in which the user does the recommended activity. A high rate means users trust Whim's recommendations enough to act on them.

### 3. Is it working for the right reasons?
Each guardrail blocks one way Whim could raise follow-through without getting better.

| How Whim could cheat | Guardrail that catches it |
|---|---|
| Recommend things people do but don't enjoy | Rating of activities done |
| Recommend things that are fun at the time but leave you no better off | Felt better afterwards |
| Recommend what you would do anyway | Added value: share of activities done that the user would not have done without Whim |
| Recommend less often, only on sure things | Activities done per week |
| Narrow to the same few activities | Variety: number of different kinds of activity recommended in a month |
| Message more often to get more hits | Unwelcome recommendations: share of proactive recommendations ignored or answered "not now" |

No targets yet. The first round sets the baseline.

Health check: feedback response rate. Every number above comes from our answers. If we stop answering, the numbers stop meaning anything.

### Review
When each of us has had 15 recommendations: read every interaction, look at the numbers, and revise the checks from what actually went wrong. Then decide to keep going, change the approach, or stop.

## Data recorded
Whim records every interaction as a timestamped event. We do not analyse these in v1. They exist so any measure can be calculated later, and as training data if Whim later uses a model.

| Event | Details |
|---|---|
| Recommendation made | The card, proactive or requested, and the context (free time, location, weather, stated mood) |
| Response | Picked, dismissed or no reply |
| Outcome | Done or not done |
| Feedback | Rating, liked, disliked, felt afterwards, skip reason, added value, brought someone |
| Unprompted request | The user asked Whim what to do |
| Stated preference | A like or dislike the user volunteered |

## Decided in step 3 (architecture)
- How Whim learns: rules and notes in a Markdown file, a model trained on activity attributes, or something else
- Where events and preferences are stored
- How each check is run: a fixed rule, a lookup against a live listing, or an AI judge. Before we trust an AI judge, Finlay and a second tester grade a sample by hand and check the judge agrees.
- How we use simulated people. They suit the pass/fail checks, because they can run hundreds of scenarios quickly. They do not suit follow-through or the guardrails, because simulated users accept recommendations more readily than real people. [Maier et al. (2025)](https://arxiv.org/abs/2510.08338) show how to get realistic 1 to 5 ratings from them: ask for a written reaction and score it.
- Whether Whim needs code behind the Instinct skill
- Whether Instinct can message the user after an activity ends

## Timing
Side project with no fixed date. Go live as soon as one person can get a recommendation, do it and give feedback.
