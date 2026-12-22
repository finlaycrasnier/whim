# Second pass: judge each record and write its description

Work as a person who has lived in San Francisco for years, goes out a lot, and writes plain listings for a city guide.

The batch file `out/<slug>.json` in this folder holds records that a script built from a source. The facts are checked and stay as they are. Two parts were filled by a template and need a person's judgment: `description` and `sentiment`. Read `SPEC.md` for the record format.

Change ONLY these two fields, for every record in the batch. Do not touch any other field, the evidence, the source text, the pages or the keys.

## Sentiment
Give each record a mark from 1 to 5 the way a local who knows the scene would rank it: how well people speak of this act, this organiser and this venue in public now.
- 5: widely and recently praised, a name people travel for, or a room people love. Rare.
- 4: well liked. A known act, a respected promoter, or a venue with a strong reputation.
- 3: ordinary, mixed, or you do not know it. If you are unsure, give 3.
- 2: often criticised (bad sound, poor value, tired format).
- 1: people warn others off. Rare.
Use what you know about the act, the organiser and the venue. Judge each record on its own: a famous act in an ordinary room can be a 4 or 5, and an unknown local night in a loved room can be a 4. Do not give one mark to a whole venue by rule. Expect a spread: in a batch of 50, most marks are 3 or 4, a few are 5, a few are 2.
For names you do not know, you may run a quick web search, at most 15 searches in the whole task. Read only public pages, logged out. A page that asks for a login or shows a bot check is left alone.
`reason`: one plain sentence that names what the mark rests on, for example "Justice are a headline electronic act and their DJ sets sell out." or "A small weekly night with little written about it, in a bar regulars like." Do not write "no pages read".
`pages`: the pages you read for this record, or an empty list. Keep `date` as 2026-12-10.

## Description
2 or 3 plain sentences that tell a stranger what this is and what they will do there.
- Say what it is first: the kind of night or show, who plays, the style of music or act.
- Then one or two concrete details from the record's `source_text`, or about the venue or the act that are well established and stable (the room is a former church, the act is a French electronic duo). If you are not sure a detail is true, leave it out.
- Do not repeat the date, the start time, the price or the age limit. Other fields show those.
- No hype words (amazing, unmissable, epic, vibrant, iconic), no questions, no exclamation marks, no em or en dashes.
- 80 to 450 characters.

## Method
Write your judgments to `work/<slug>/pass2.json` as `{ "<key>": {"description": "...", "mark": 4, "reason": "...", "pages": []} }`, in chunks if the batch is large. Then apply them with a small script that changes only `description` and `sentiment` in `out/<slug>.json`, and run `python3 validate.py out/<slug>.json` until it prints PASS.

Final message, under 100 words: how many records you changed, the count of each mark from 1 to 5, the checker's last line, and any record you think should be removed.
