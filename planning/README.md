# Whim planning

These are the working notes from building Whim: the roadmap, the scope, and the plans and tests along the way. For how Whim works today, read [ARCHITECTURE.md](../ARCHITECTURE.md). The collected records and the text copied from other sites are not in the public repo. `data/README.md` lists what is left out.

## Build roadmap

Whim follows these nine steps. Work on one step at a time. Move on only when its "done when" line is true.

| # | Step | Done when | Status | Document |
|---|---|---|---|---|
| 1 | Define scope | Anyone can say what v1 does and does not do | Done | [01-scope.md](01-scope.md) |
| 2 | Design the flow | Users complete the core task in a prototype without help | Drafted. Role-play test still to run. | [02-flow.md](02-flow.md) |
| 3 | Choose architecture | How Whim learns, stores data and is judged (evals) is decided and written down | Done. Every section is designed and agreed (10 December 2026). | [03-architecture.md](03-architecture.md) |
| 4 | Spike the technical risk | The hardest unknown part works, or the plan changes | Done. Instinct can read from Whim and write back. Whim later moved to a connector on Muse. | [04-spike.md](04-spike.md) |
| 5 | Build a walking skeleton | A real user does the core action end to end on the live system | Working. A user connects Whim in Muse, gets a recommendation and replies, and the daily recommendation is live. | [03-architecture.md](03-architecture.md) |
| 6 | Build in vertical slices | Each slice is live, measured and used | Started. Since 12 December 2026 the live pick comes from the stored records, with the filters, the taste score, the interview and the questions after a pick. | |
| 7 | Measure and iterate | Users complete the core flow reliably and come back | Not started | |
| 8 | Harden for launch | You would be calm if usage jumped tenfold overnight | Not started | |
| 9 | Launch and operate | Problems reach you before users report them | Not started | |

Working habits for every step:

- Keep the system live from the first week.
- Do the hardest part first.
- Fix the date and cut scope to meet it. Keep the core flow at full quality.
- Put each release in front of real users every week.

## Folder layout

| Path | Contents |
|---|---|
| `README.md` | This index and the roadmap |
| `playbook.md` | The method, rules, decisions and lessons, written so a similar product can follow the same path |
| `01-scope.md` | One-page scope for v1 |
| `02-flow.md` | The v1 flow, written when Instinct was the agent. Muse does that job now, and the Delivery section of the architecture file is current |
| `03-architecture.md` | The design notes: the long version, with every rule, value and dated decision. Written during the build, so parts are out of date. `../ARCHITECTURE.md` is current |
| `card-writing-guide.md` | How to write the text on a recommendation card |
| `card-photos-plan.md` | Plan for a picture on every pick's card: event photos from collecting, and island-style SVG scenes for activities. Finlay approved it on 13 December 2026, and it is built |
| `collector-plan.md` | Plan for the automatic collector. Built and live. `../collector/README.md` describes it as built |
| `finish-list.md` | The checks that say when Whim is finished, each with its status |
| `evaluations/` | The tests of 12 December 2026 on the rewrite step and the taste score |
| `design/` | Mock-ups and screenshots of the card, the messages and the public pages |
| `03-attributes.md` | History. The first draft of the catalogue attributes. The activity record in the architecture file replaced it |
| `03-attribute-test.md` | History. The attribute list tested on 30 San Francisco entries, and how to mark them |
| `04-spike.md` | History. The step 4 test of the Instinct connection, its results, and what came after |
| `data/` | The 44 hand-made records for San Francisco and Watford, the register of organiser and act ids, two source lists, and the earlier test entries and attribute scores. `data/README.md` lists the files, names the ones that are left out and describes the 10 December 2026 collection |
| `parked/` | Work done early, kept for a later step |

Add a file for each later step when you reach it, numbered by step (`02-flow.md`, `04-spike.md`).
