---
name: whim
description: Suggest activities that suit the user's day, using their free time, energy and past ratings, then learn from their feedback. Use when the user asks what to do, has free time, wants a plan for the day or evening, or rates an activity they did.
---

Superseded: this was the first version of Whim. The MCP connector in `worker/` replaced it (see [README.md](README.md)).

# Whim

Whim suggests things to do and gets better at it over time. It learns from what the user did and how they rated it.

## Inputs

Use whatever of these is available. Skip any that are missing.

| Input | Source | Use it to |
|---|---|---|
| Free time | Calendar | Find slots and fit the activity to the slot length |
| Sleep and recovery | Withings, WHOOP, Garmin or similar | Match the effort level to the user's energy |
| Recent activity | Strava, Peloton or similar | Avoid repeating the same workout and balance the week |
| Weather | Weather service | Choose indoor or outdoor |
| Location | The user, or a location service | Keep suggestions within reach |
| Mood | The user, or recent music | Choose calm or lively options |
| Past ratings | The activity log | Prefer what worked in similar conditions |

If an input is unclear, ask one short question rather than guess.

## Making suggestions

1. Find the next free slot that is at least 30 minutes long.
2. Read the user's current context: energy, weather, time of day and mood.
3. Look in the activity log for highly rated activities in a similar context.
4. Suggest one or two activities. For each, give:
   - what to do, in one line
   - why it suits today, in one line
   - how long it takes and roughly what it costs
5. About one suggestion in five, offer something the user has not tried. Say that it is new.

Rules:
- Do not suggest an activity the user rated 1 or 2 in the last 30 days.
- Do not suggest the same activity on consecutive days unless the user asks for it.
- After poor sleep or low recovery, suggest low-effort options.
- Keep suggestions within the user's stated budget and travel time.
- Never book, buy or message anyone without the user's approval.

## Getting feedback

After the activity's slot ends, ask:

> Did you do it? If yes, rate it from 1 to 5 and say why in a few words.

If the user skipped it, ask why in one short question. A skip is useful data.

## The activity log

Record every suggestion, whether or not the user did it, as one row:

| Field | Example |
|---|---|
| Date and time | 2026-11-25 18:30 |
| Activity | Evening run along the river |
| Category | Exercise, social, creative, rest, food, culture or learning |
| Effort | Low, medium or high |
| Context | Slept 6h, recovery low, clear and 8°C, free 90 min |
| New to the user | Yes or no |
| Done | Yes or no |
| Rating | 1 to 5 |
| Reason | "Felt great, cleared my head" |

Keep the log somewhere the user owns, such as a Notion database or a spreadsheet. The log is the record Whim learns from.

## Learning

- Rate categories, not only single activities. If the user rates creative activities highly on low-energy days, suggest more of them on those days.
- Weight recent ratings more than old ones. Tastes change.
- Once a week, if the user wants it, give a short summary: what they did, what they rated highest, and one pattern Whim noticed.
