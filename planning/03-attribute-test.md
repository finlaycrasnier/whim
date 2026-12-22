# Attribute test: 30 San Francisco entries

Last updated: 2026-11-27

This tests the attribute list in [03-attributes.md](03-attributes.md) on real entries. The entries are in `data/sf-entries.json` and the scores in `data/sf-scores.json`. An AI model collected the entries from official pages, and a second AI model scored them using only the written guide and the entry descriptions.

## Results so far

**Spread.** Five attributes scored the same on most entries:

| Attribute | Entries at the most common score | Proposal |
|---|---|---|
| Giving back | 27 of 30 at 0 | Keep for now. It scores 4 on exactly the three volunteering entries, so it repeats the Volunteering kind. Decide after your marks. |
| Making | 25 of 30 at 0 | Keep. Only the clay workshop scores high, but it decides whether you go when it applies. The sample has few craft entries. |
| Thrill | 25 of 30 at 0 | Drop for v1. No entry scores above 2, and few activities in our scope have real risk. We can add it later from the stored descriptions. |
| Competition | 24 of 30 at 0 | Keep. Chess, bowling and races score high, and people tend to feel strongly about winning and losing. |
| Novelty | 18 of 30 at 2 | Drop. The labeller defaulted to the middle because novelty depends on the person. Whim already tracks what is new to each person from their history. |

A rare attribute is not automatically a useless one. An attribute that is 0 on most entries can still decide a choice when it applies. The real test is the marks described below.

**Twins.** One pair moves together:

| Pair | Correlation | Proposal |
|---|---|---|
| Nature and Scenery | 0.81 | Merge into Nature. Almost everyone wants a beautiful setting, so Scenery says more about quality than about taste, and it does not separate one person from another. |

Three more pairs are close but mean different things, so keep them apart: Social and New people (0.76), Crowds and Stimulation (0.73), Social and Restorative (−0.71).

If you accept the proposals, the list goes from 20 attributes to 17.

## Your marks

Finlay and a second tester each mark every entry from 0 to 4: how much would you want to do this?

- 0: I would never do this.
- 2: I might, on the right day.
- 4: I would go this week.

## After the marks
1. Check whether the attributes explain the difference between your two sets of marks.
2. Where they do not, ask each person why, to find a missing attribute.
3. Update [03-attributes.md](03-attributes.md) with the final list.
