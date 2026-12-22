# Working on Whim

## Writing

Run the `stop-slop` skill on every piece of prose before you commit it: READMEs, ARCHITECTURE.md, planning documents, pull request descriptions, website copy and the text people see in the product. This includes one-line edits and text written by a subagent. Reason: the first documentation read as AI writing (Finlay, 21 December 2026).

If the skill is not installed, follow its main rules: use active voice and plain words, cut filler and adverbs, state things directly without "not X but Y", vary sentence length, and use no em dashes.

- **README.md** describes the product to someone who has never seen it. Lead with the daily pick, which is the main use. Asking for a pick comes second. Keep places, supported agents and gaps under "Limits today".
- **ARCHITECTURE.md** explains each decision to a technical reader: the reason, a real alternative if there was one, and the cost. Leave out change history, migration numbers and who approved what. Those go in the pull request or the design notes in `planning/03-architecture.md`.
- Keep the decision numbers in ARCHITECTURE.md. Code comments refer to them.

## The architecture map

`architecture/index.html` is built from ARCHITECTURE.md. Do not edit it by hand.

1. After a change to ARCHITECTURE.md, run `node architecture/build.mjs`.
2. Commit the result with the change.
3. Copy it to `whim-architecture.html` in the `personal-website` repo and push. That is the page the README links to: https://finlaycrasnier.com/whim-architecture
