# Product playbook

Last updated: 2026-11-28

This file records how Whim was planned, in high-level terms, so a similar product can follow the same path. It covers the method, the rules we worked by, what we decided for Whim, and the mistakes to avoid. The detail lives in the numbered files next to this one.

## 1. The method: nine steps
Work on one step at a time. Move on only when the "done when" line is true.

| # | Step | What you do | Done when |
|---|---|---|---|
| 1 | Define scope | One page: thesis, users, the one outcome, what is in and out, how you will judge it | Anyone can say what v1 does and does not do |
| 2 | Design the flow | Sketch the core journey, then test a prototype with real users | Users complete the core task without help |
| 3 | Choose architecture | Decide the things that are hard to reverse. Buy what is not your product. | Those decisions are written down |
| 4 | Spike the technical risk | Build a throwaway test of the hardest unknown | It works, or the plan changes |
| 5 | Walking skeleton | One thin path through the whole system, live | A real user does the core action end to end |
| 6 | Vertical slices | Add one complete feature at a time. Ship weekly. | Each slice is live, measured and used |
| 7 | Measure and iterate | Fix the biggest drop-off before adding features | Users complete the core flow and return |
| 8 | Harden | Security, load, backups, onboarding, edge cases | You would be calm if usage jumped tenfold |
| 9 | Launch and operate | Monitoring, alerts, incident process | Problems reach you before users report them |

Habits for every step: keep it live from week one, do the hardest part first, cut scope to keep the date, and put each release in front of real users.

## 2. Rules we worked by

**Planning**
- The scope says what the product does. How it works belongs to architecture. Keep the two apart.
- Keep every document short. Add a document only when a step needs one.
- Do not keep a decision log for a small project. Record choices in the document they belong to.
- Planning documents live in one `planning/` folder, numbered by step, committed with the code.
- Start small and build up. Choose the option that works with the users and data you have now.

**Judging the product (evals)**
- Set no numeric targets without a baseline. The first round sets the baseline.
- Ask three questions, each with its own measure:
  1. Is this output acceptable? Pass/fail checks on every output.
  2. Is the product working? One north star number.
  3. Is it working for the right reasons? Guardrails.
- Derive each guardrail from one way the product could raise the north star without getting better.
- Pair a rate with a count. A rate alone rises when the product does less.
- Record raw, timestamped events from day one, even if nobody analyses them yet. Any measure can be calculated later, and the log becomes training data.
- Keep training data and test data apart. A test the model trained on stops telling the truth.
- Simulated people suit pass/fail checks. They accept suggestions too readily to measure real behaviour.
- The check list is a guess. Revise it from the first real failures.

**Working with an AI agent as the channel**
- Give the product and the agent separate jobs. The product produces a plain, structured result. The agent talks to the user and takes actions such as booking.
- Before designing around the agent, test what it can do on a real account. Third-party reports about agents are unreliable.
- Prove every test result in your own log. An agent may report an action it did not take.
- Write each tool description so the agent picks the product unprompted. Test with a plain request that does not name the product.
- Check what the agent platform accepts before you commit to a route. We tested a web address on Instinct, then found Instinct takes no custom connectors, and moved to a connector on Muse.

**Working with the AI assistant on the project**
- It reasons from first principles and says plainly when it disagrees, then follows the decision.
- It proposes a list (apps to study, options to weigh) before it does deep work on them.
- It asks one question at a time and carries on with everything that does not depend on the answer.
- It changes a document only when asked, during review of that document.

## 3. What we decided for Whim

**Thesis.** In a post-economic world, wellbeing rests on health, relationships and purpose. Nourishing activities support them. Passive consumption fills the same free time because it asks for no decision. Whim does the choosing and delivers a recommendation in a message that takes seconds to read.

| Area | Decision |
|---|---|
| Distribution | Through Meta's Muse agent (WhatsApp) as a custom connector. Instinct works through the web address route. No app. |
| Users | Finlay and a second tester first. Anyone with a Google account can sign up. |
| Output | One plain card: image, time, idea, cost. The agent then asks "What do you think?" |
| Division of work | Whim recommends. The agent delivers, talks and books. |
| Proactive limit | At most one unprompted recommendation a day |
| North star | Follow-through rate: the share of recommendation moments in which the user does the activity |
| Guardrails | Rating, felt better afterwards, added value, activities per week, variety, unwelcome recommendations |
| Catalogue | We scrape it ourselves. One format for events and repeatable activities, with a "when" field. |
| Storage | Our own database |
| Connection | An MCP server (connector) at `whim.finlaycrasnier.com/mcp`. OAuth 2.1 with Google sign-in. Each user gets a random Whim id. Tested and working on Muse. |
| Learning, v1 | Each entry has facts, 20 named taste attributes scored 0 to 4, and a kind. Each person has a preferred level and an importance per attribute. |
| Learning, later | Our own embeddings: an existing text model for entries, pre-training on simulated personas, then fine-tuning on real feedback |

## 4. How other products informed the design

| Product | Lesson taken |
|---|---|
| TikTok | A short feedback loop, and a fixed share of exploration. Its learning from the crowd needs huge scale. |
| Pandora | Scored attributes plus simple feedback can learn one person's taste with no crowd |
| Netflix | Labelling needs a written guide to stay consistent |
| Hinge | Ask about the real-world outcome afterwards |
| Eventbrite, Meetup | Events have no history, so match them on their content |
| Google Maps | Let people state preferences at the start |
| YouTube | Weight behaviour by what people say they valued |

## 5. Mistakes to avoid
- **Designing the "how" during scope.** We drifted into storage and learning methods in step 1 and had to pull them out.
- **Changing the product before the plan is agreed.** An early rewrite of the skill file was parked.
- **Inventing targets.** The first success numbers were guesses and were removed.
- **Accepting the first north star without attacking it.** Follow-through alone can be raised by suggesting easy things, or by suggesting less often.
- **Splitting data into types too early.** Events and repeatable activities turned out to be one format.
- **Hand-picking attributes without a test.** Score 30 real entries first. Drop attributes with no spread, and merge ones that always move together.
- **Trusting a page load.** Chat apps fetch a link to build a preview, so a page load does not mean the user saw anything.
- **Reusing a connector name.** Meta refused to register a second custom connector under a name already used (`custom.whim`). It gave "HTTP 400 for custom_connectors.register" and sent nothing to the server. Renaming to `custom.whim_oauth` fixed it.
- **Starting a second connect run before the first ends.** It can replace a saved sign-in with an empty one.
- **Guessing at a connect error.** Read the browser console on the connect page to find the real error. Cloudflare's security log ruled out blocking.
- **Putting secrets where they travel.** A key in a web address shows up in logs and previews. Use a throwaway key for tests.

## 6. Where Whim stands

| Step | Status |
|---|---|
| 1. Scope | Done |
| 2. Flow | Drafted. The role-play test has not been run. |
| 3. Architecture | Open on how Whim learns and what it recommends. Connection and sign-in are decided. |
| 4. Spike | Done. All five Instinct tests passed. |
| 5. Walking skeleton | Working end to end (connect, get a recommendation, reply), except the daily recommendation |
| 6 to 9 | Not started |

Next: set up the daily recommendation, decide how Whim learns and what it recommends, then prepare a directory submission (real recommendations, a support email, account deletion).

## 7. File map

| File | Contents |
|---|---|
| `README.md` | The roadmap and status |
| `01-scope.md` | Thesis, users, outcome, what is in and out, evals, data recorded |
| `02-flow.md` | The message flow, the card, the branches |
| `03-architecture.md` | The system shape, the five sections, the activity record, the matching score |
| `03-attributes.md` | Facts, the 20 taste attributes, kinds, how to test the list |
| `03-attribute-test.md` | The attribute test on 30 San Francisco entries |
| `04-spike.md` | The Instinct connection test, its results and what came after |
| `playbook.md` | This file |
| `../worker/` | The Whim service: pages, sign-in and MCP |
