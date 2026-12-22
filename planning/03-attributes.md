# Whim catalogue attributes (first draft)

Last updated: 2026-11-26

Status: Finlay accepts this list for v1. A second tester has not reviewed it yet. The first test entries come from San Francisco.

Each catalogue entry carries three kinds of data. Only the second kind is learned.

| Kind | What it is | Used for |
|---|---|---|
| Facts | True or false for everyone: when, where, cost | The pass/fail checks |
| Taste attributes | Scores that people feel differently about | Matching and learning |
| Kind | One category label | The variety guardrail |

## 1. Facts
Not scored and not learned. They decide whether an entry is possible for a given person and free slot.

- When: one date, recurring, or opening hours
- Duration
- Place, and travel time from the user
- Cost
- Indoors or outdoors
- Booking needed, and how far ahead
- Works alone, or needs company
- Kit or clothing needed
- Centred on alcohol
- Age limits and accessibility

## 2. Taste attributes
Twenty attributes. An AI labeller scores each entry from 0 to 4 on every attribute, using the two ends below as anchors.

| Group | # | Attribute | 0 means | 4 means |
|---|---|---|---|---|
| Body | 1 | Physical effort | Sitting still | Hard exertion |
| | 2 | Nature | Fully urban or indoors | Deep in nature |
| Mind | 3 | Mental effort | Switch off | Concentrate and learn |
| | 4 | Making | You make nothing | You make something yourself |
| People | 5 | Social | Alone and quiet | Talking with people throughout |
| | 6 | New people | Only people you know | Meeting strangers is the point |
| | 7 | Crowds | Almost empty | Packed |
| Energy | 8 | Stimulation | Calm and quiet | Loud and intense |
| | 9 | Competition | Nothing to win | Winning and losing matter |
| | 10 | Thrill | No risk at all | Adrenaline |
| Format | 11 | Taking part | You watch | You do |
| | 12 | Structure | Wander freely | Hosted, guided or timed |
| | 13 | Effort to start | Just turn up | Planning, booking and kit |
| Content | 14 | Live performance | None | It is a show: music, theatre, comedy |
| | 15 | Exhibits and heritage | None | Museums, galleries, historic places |
| | 16 | Food and drink | None | Eating or drinking is the point |
| | 17 | Scenery | Plain setting | Beautiful setting |
| | 18 | Novelty | Everyday | Rare or unusual |
| | 19 | Giving back | None | Volunteering or helping others |
| | 20 | Restorative | Not restful | Built for rest: sauna, yoga, meditation |

### How four entries score

| Attribute | National park walk | Late gallery opening | Chess club | Bouldering session |
|---|---|---|---|---|
| Physical effort | 2 | 1 | 0 | 4 |
| Nature | 4 | 0 | 0 | 0 |
| Mental effort | 0 | 2 | 4 | 2 |
| Social | 1 | 1 | 3 | 2 |
| New people | 0 | 0 | 3 | 1 |
| Stimulation | 0 | 1 | 1 | 3 |
| Competition | 0 | 0 | 4 | 1 |
| Taking part | 4 | 0 | 4 | 4 |
| Exhibits and heritage | 0 | 4 | 0 | 0 |
| Scenery | 4 | 3 | 0 | 0 |

The four entries get clearly different scores. That is the test an attribute list has to pass.

## 3. Kind
One label per entry. Used to measure variety.

Exercise and sport, Outdoors, Arts and culture, Live shows, Food and drink, Social and games, Learning and making, Wellbeing, Volunteering.

## What each person's profile holds
For each taste attribute, two numbers:

- **Preferred level** (0 to 4): where on the scale this person likes to be.
- **Importance** (0 to 4): how much a mismatch bothers them.

A single "likes it more or less" weight is not enough. Most people do not want the maximum or the minimum of social contact or stimulation. They want a level in between, and a preferred level captures that.

Stated energy shifts the preferred level for that moment. When someone says they are tired, their preferred physical effort, mental effort and stimulation drop.

The opening question ("three things you've enjoyed lately, and one you'd never do") sets the first profile. Whim scores those four things on the attributes and starts from there.

## How to test this list before building on it
1. Collect 30 real entries from the first area we plan to scrape.
2. Have the AI labeller score all 30.
3. Check the spread. An attribute that scores the same on nearly every entry tells us nothing, so drop it.
4. Check for twins. Two attributes that always move together are one attribute, so merge them.
5. Finlay and a second tester each mark how much they would want to do each of the 30. Check whether the attributes can explain the difference between the two sets of marks. If they cannot, an attribute is missing.

## Questions for Finlay and a second tester
1. Is anything missing that would change whether you go?
2. Is anything here that you would never care about?
3. Is 20 the right size to start with?
