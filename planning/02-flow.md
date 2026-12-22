# Whim v1 flow

Last updated: 2026-11-29

Whim and Instinct have separate jobs. Whim produces a recommendation card. Instinct delivers it by text (iMessage or WhatsApp), does all the talking, and books or buys when the user says yes.

## Core loop

| # | Moment | Who | What happens |
|---|---|---|---|
| 1 | Trigger | Instinct | You ask what to do, or Instinct sees a free slot outside your downtime |
| 2 | Recommendation | Whim | One card: image, time, idea and cost |
| 3 | Prompt | Instinct | A separate message: "What do you think?" |
| 4 | Reply | You | Yes, something else, or not now |
| 5 | Hand-off | Instinct | On a yes, Whim's part ends. Instinct takes over and can book or buy. |
| 6 | Feedback | Instinct | After the slot ends, one message asks how it went |
| 7 | Learn | Whim | Records the events and adjusts later recommendations |

## The recommendation card
The card is plain. It has fixed fields and no conversational text, reasons or persuasion.

| Part | Content |
|---|---|
| Image | The event's own photo, or a drawn scene for the kind of activity when the record has none. See "The card" in [03-architecture.md](03-architecture.md). |
| Title | "Activity Recommendation". Add "New" when you have not tried it before. |
| Time | When it happens |
| Idea | What and where, in one line |
| Cost | The price, or "Free" |

> [ image ]
> **Activity Recommendation**
> Time: Tonight, 18:30 to 19:15
> Idea: Late opening at the photography gallery
> Cost: Free

### Card images: now and later
Every pick's card is now drawn by code (13 December 2026). "The card" in [03-architecture.md](03-architecture.md) owns the design, and "Session cards" in `worker/README.md` owns the build. Muse sends the card photo into WhatsApp, followed by one text. Muse writes that text in its own words each time. Whim gives it only the facts and what to ask ("whether they want to go", since 11 December 2026), and Muse phrases the question. After a plain no, Muse records Not today and asks nothing back (18 December 2026).

Still open:
1. Write each card's short fields (hook, where, when, cost, time, photo and photo credit) when the activity is scraped. An AI model drafts them from [card-writing-guide.md](card-writing-guide.md), a second pass reviews them against the same guide, and a person checks five from each batch.
2. Check the card for blur on a phone. On 29 November the 1080 px PNG card looked slightly soft in WhatsApp, although the full file arrived. Either WhatsApp showed its low-resolution preview, or the text was too small for the chat bubble. If a card stays soft, enlarge the text.
3. Keep the drawing in Whim, not Muse. In a test on 29 November, Muse took minutes and asked the user to approve sharing information before it would draw the card.

### Feedback check-in
Agreed and built 29 November 2026. Tested live through Muse in WhatsApp: the check-in line, a positive answer, and a dislike with its one follow-up. Not yet tested live: Muse sending the check-in later by itself, the next-day reminder, and the pause after silence (covered by automated tests only). Muse can react to a message with an emoji, and it used one to close a positive answer.

There is no form. After a yes, the chat agent checks in once, after the activity has probably ended. Whim says what to ask. The agent chooses the words in its own voice, so the line fits each platform, and adds one or two emojis that fit the activity.

What the agent asks: how it went, and whether they would go again. For a one-off event it asks whether they want more like it.

| They say | The agent does | Whim records |
|---|---|---|
| Yes | Closes with a reaction or a few words. Asks nothing more. | Went, would go again |
| More detail | Thanks them. Asks nothing more. | Went, plus what they liked and disliked |
| They did not like it | Asks once what put them off, then stops | Went, would not go again, the reason if given |
| They did not go | Replies in a few words | Did not go, the reason if they gave one |
| Nothing | Sends nothing more | No answer |

- The agent always closes a reply, and keeps the close light. Research supports this: chatbots that acknowledge an answer get more engagement and better answers (Xiao et al., CHI 2020), and people answer the next survey more often when the last one got a response (CustomerGauge reports 21% more often). The close never contains a question.
- If the user says how it went before the check-in, the agent records it and skips the check-in.
- If the agent cannot send a message later, it asks at the start of its next chat with the user.
- Whim stores whether they went and whether they would go again, plus anything they offered. It keeps a 1 to 5 rating only when the user gives a number.

## Rules
- One card per moment.
- At most one proactive recommendation a day.
- No chasing. If you do not reply, nothing more is sent, and Whim records "no reply".
- Feedback is one check-in line. Whim reads whether you went, whether you would go again, and what you liked or disliked from your reply. It leaves blank whatever you did not say. See "Feedback check-in".

## Branches

| You | What happens |
|---|---|
| Say yes | Instinct takes over, and can book or buy |
| Ask for something else | Whim sends one more card, once |
| Say "not now" | Nothing more is sent. Whim records it. |
| State a like or dislike | Whim records it |
| Do not reply | Nothing more is sent |
| Said yes but did not go | Whim records it. No follow-up question. |

## First use
No setup questionnaire. Instinct asks one opening question: "Name three things you've enjoyed doing lately, and one you'd never do." After that, Whim starts from what Instinct knows.

## Example
Thursday, 18:05. You are free until 21:00.

> [ image ]
> **Activity Recommendation**
> Time: Tonight, 18:30 to 19:15
> Idea: Late opening at the photography gallery
> Cost: Free
>
> **Instinct:** What do you think?
> **You:** yes
> **Instinct:** (takes over from here)
>
> *19:45*
> **Instinct:** How was the gallery?
> **You:** 4, really calm, bit small though. felt reset

## Prototype test
Role-play in chat before anything is built. Claude plays Whim and Instinct. Finlay and a second tester each play themselves with a real free slot, across three scenarios: you ask, Whim recommends proactively, and Whim recommends at a bad time.

Done when both complete the loop without needing anything explained.
