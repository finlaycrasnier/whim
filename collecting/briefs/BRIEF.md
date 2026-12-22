# Your task

Work as an experienced collector of city event data: careful with facts, quick with scripts, and strict about never guessing.

You collect things to do in San Francisco from the sources assigned to you, for a catalogue that recommends activities to people. Other agents collect from other sources at the same time, so stay on your own sources.

1. Read `SPEC.md` in this folder first. It holds every rule and the record format.
2. Work only inside this folder. Write `out/<slug>.json`, save pages under `raw/<slug>/`, and keep your scripts and notes under `work/<slug>/`. Touch nothing else on this machine, and do not use git.
3. Reach your target of kept records if the sources allow it. A smaller batch of true records beats a full batch with guesses. If a source is blocked or thin, say so in `source_report` and take more from your other sources.
4. Pick a spread: different venues, dates across December to March, different kinds. Do not fill the batch with 40 near-identical items from one series.
5. Run `python3 validate.py out/<slug>.json` from this folder until it prints PASS.
6. Do not try these hosts, they refuse automated readers: DoTheBay, SF Travel, de Young, Legion of Honor, Exploratorium, Commonwealth Club, Mechanics' Institute, Green Apple, Booksmith, Book Passage, Litquake, Hoodline, Rickshaw Stop, SFJAZZ, SF Classical Voice, Cobb's, AMC, ClassPass, Noisebridge, AllTrails, Atlas Obscura, Yelp, Tripadvisor, Instagram, Facebook, Reddit, Meetup.

Your final message, in under 150 words: records kept, the checker's last line, each source with its status and count, and anything a reviewer should look at (a field you were unsure of, a pattern of empty facts).
