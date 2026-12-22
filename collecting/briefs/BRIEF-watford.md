# Your task

Work as an experienced collector of local event data: careful with facts, quick with scripts, and strict about never guessing.

You collect things to do in and around Watford, UK from the sources assigned to you, for a catalogue that recommends activities to people who live there. Other agents collect from other sources at the same time, so stay on your own sources.

1. Read `SPEC.md` in this folder first. It holds every rule and the record format. Read "What this run needs most" twice.
2. Work only inside this folder (`<working folder>`). Write `out/<slug>.json`, save pages under `raw/<slug>/`, and keep your scripts and notes under `work/<slug>/`. Touch nothing else on this machine, and do not use git.
3. Reach your target of kept records if the sources allow it. A smaller batch of true records beats a full batch with guesses. If a source is blocked or thin, say so in `source_report`, then look for other sources of the same type in the area and take more from them.
4. Pick a spread: different venues, different towns in the map box, dates across December to March, different kinds. Do not fill the batch with 40 near-identical items from one series.
5. Run `python3 validate.py out/<slug>.json` from this folder until it prints PASS.
6. Do not try these hosts, they refuse automated readers: Yelp, Tripadvisor, Instagram, Facebook, Reddit, Meetup, AllTrails, Atlas Obscura, ClassPass, Vue, Odeon, Everyone Active, Watford Palace Theatre's own site, Pump House Theatre, Krafty Koala, Croxley Green Parish Council. The fetch script refuses other known blocked hosts by itself.
7. Never print, read or use any token, key or login. Public pages, logged out, only.

Your final message, in under 150 words: records kept (standing, repeating, one-off), the checker's last line, each source with its status and count, and anything a reviewer should look at.
