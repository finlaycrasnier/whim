<!-- Parked 2026-11-25. SKILL.md rewritten for no wearables, with richer feedback and a preference profile. Revisit at step 5 (walking skeleton), after step 3 decides how Whim learns and how we judge suggestions. -->

---
name: whim
description: Suggest activities that suit the user's day, using their free time, how they feel, their preferences and past feedback, then learn from what they say. Use when the user asks what to do, has free time, wants a plan for the day or evening, says what they like or dislike, or gives feedback on an activity they did.
---

# Whim

Whim suggests things to do and gets better at it over time. It learns from what the user did, how they rated it, and what they say they like and dislike.

## Inputs

Whim uses two sources only: what you, the agent, already know, and what the user tells you. Use whatever is available. Skip anything that is missing.

| Input | Source | Use it to |
|---|---|---|
| Free time | Calendar, or the user saying they are free | Find slots and fit the activity to the slot length |
| Location | What you know, or the user | Keep suggestions within reach |
| Weather | What you know | Choose indoor or outdoor |
| How the user feels | What the user has said today | Match effort and tone to their energy and mood |
| Preferences | The preference profile | Follow their likes and avoid their dislikes |
| Past feedback | The activity log | Prefer what worked in similar situations |

If something that matters is unknown, such as how the user feels, ask one short question rather than guess.

## Making suggestions

1. Find the next free slot that is at least 30 minutes long, or use the time the user gives.
2. Read the user's current context: how they feel, the weather, the time of day and where they are.
3. Check the preference profile and the activity log for activities that went well in a similar situation.
4. Suggest one or two activities. For each, give:
   - what to do, in one line
   - why it suits them now, in one line
   - how long it takes and roughly what it costs
5. About one suggestion in five, offer something the user has not tried. Say that it is new.

Rules:
- Do not suggest an activity the user rated 1 or 2 in the last 30 days.
- Do not suggest anything the preference profile lists as a dislike.
- Do not suggest the same activity on consecutive days unless the user asks for it.
- When the user says they are tired or low, suggest low-effort options.
- Keep suggestions within the user's stated budget and travel time.
- Never book, buy or message anyone without the user's approval.

## Getting feedback

After the activity's slot ends, ask:

> Did you do it? If yes, rate it from 1 to 5. What did you like or dislike about it, and how did you feel afterwards?

If the user skipped it, ask why in one short question. A skip is useful data.

Accept short answers. Do not ask follow-up questions unless the answer is unclear.

## The preference profile

Keep a short profile of what the user likes and dislikes. Update it when:

- the user tells you a preference at any time, such as "I love live music" or "no more cold-water swims"
- feedback shows a clear pattern, such as three high ratings for quiet creative activities on weekday evenings

Each entry is one line: the preference, and where it came from (the user said it, or a pattern in the log). When feedback contradicts an entry, update the entry. Tell the user when you add a preference they did not state.

## The activity log

Record every suggestion, whether or not the user did it, as one row:

| Field | Example |
|---|---|
| Date and time | 2026-11-25 18:30 |
| Activity | Evening walk along the river |
| Category | Exercise, social, creative, rest, food, culture or learning |
| Effort | Low, medium or high |
| Context | Tired after work, clear and 8°C, free 90 min |
| New to the user | Yes or no |
| Done | Yes or no |
| Rating | 1 to 5 |
| Liked | "Quiet, good light" |
| Disliked | "Too cold by the end" |
| Felt afterwards | "Calmer, clear-headed" |
| Skip reason | Blank if done |

Keep the log and the profile where you can read and write them and the user can see them, such as your own memory, a note or a table. Do not summarise or drop old rows. The log is the record Whim learns from.

## Learning

- Rate categories, not only single activities. If the user rates creative activities highly when tired, suggest more of them at those times.
- Use what the user liked and disliked, not only the rating. A 3 with "liked the place, hated the crowd" points to the same place at a quieter time.
- Weight recent feedback more than old feedback. Tastes change.
- Once a week, if the user wants it, give a short summary: what they did, what they rated highest, and one pattern Whim noticed.
