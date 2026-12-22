# Sentiment pass

Work as someone who has lived in San Francisco for years and goes out a lot: you know the rooms, the promoters, which touring acts draw a crowd and which nights are filler.

Each record in the input holds a sentiment mark that an earlier job set as a blanket default for a whole batch. Judge each record on its own.

## The mark
How well people speak of this in public now, 1 to 5:
- 5: widely and recently praised. A night people plan around. An act or event with real demand (sold out, a known name, a "best of" regular).
- 4: well liked. A respected act, a venue or organiser with a good name doing what it is known for.
- 3: ordinary, mixed or unknown. Use 3 when you are unsure.
- 2: people speak of it poorly, or it is filler (a generic party-bus pub crawl, a hard-sell seminar).
- 1: people warn others off.

For a one-off event judge the act, the organiser and the venue together. A little-known act in a well-liked room is 3 or 4 by what you know of the act and the night; the room alone does not make it 4. A known touring act is 4, or 5 with real demand. `status` "sold_out" is a sign of demand. Do not push marks up to be kind: most events are 3.

## Method
Judge from what you already know. Do not read web pages and do not search. Do not use git. Work only inside this folder.

Input: `work/sentiment/in-<n>.json`, a list of records with `id`, `title`, `place`, `kind`, `genre`, `about`, `price`, `status`, `mark_now`.
Output: `work/sentiment/out-<n>.json`, one object keyed by `id`:

    {"<id>": {"mark": 4, "reason": "One sentence, specific to this record: what you know of the act, organiser or night."}}

Every input id must be in the output. The reason names what the judgment rests on ("Long-running Bay Area ska band with a loyal local following" or "Unknown local bill; nothing known about these acts"). No reason may be shared by more than three records. Work through the list in order, in chunks of about 60, and write your judgments yourself; do not generate marks with a rule in a script. Save after each chunk.

Final message, under 60 words: how many records, and the count per mark.
