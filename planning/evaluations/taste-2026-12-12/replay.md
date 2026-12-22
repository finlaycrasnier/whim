# 14-day replay: ranking from before against the taste score

Made by `node worker/scripts/sample-picks.mjs --replay` against the local D1 database, embedding version `qwen3-embedding-0.6b-d512/texts-v1`.
A sample person names the coast walk (sf22) and the Japanese baths (sf0991) in picture 1 on 2026-12-12.
Each day at 10:00 in San Francisco a daily check runs over that day and the six after it (weekday evenings 18:00 to
22:00, weekend days 10:00 to 22:00). Each pick is stored, so the 30-day rule removes it from later days. The two
interview tiles rest for 7 days. "held back" means the best activity did not clear the daily bar and nothing went out.

| Day | Ranking from before (rank mark × price factor, bar 4) | Taste score (bar 0.5) |
|---|---|---|
| 2026-12-12 | Wednesday Evening Dharma Talk at San Francisco Zen Center (sf1428), mark 4, score 5.00 | Land’s End: Sutro Heights (sf0170), mark 4, score 0.81, match 0.722 |
| 2026-12-13 | Chinatown (sf0271), mark 4, score 5.00 | Japanese Tea Garden (sf0033), mark 4, score 0.79, match 0.706 |
| 2026-12-14 | Arion Press Public Tours (sf0439), mark 5, score 5.00 | Young Urban Zen at San Francisco Zen Center (sf0313), mark 4, score 0.73, match 0.628 |
| 2026-12-15 | Young Urban Zen at San Francisco Zen Center (sf0313), mark 4, score 5.00 | The Sea Is But Another Sky (Leah Rosenberg murals) (sf1001), mark 4, score 0.72, match 0.627 |
| 2026-12-16 | The Outsiders (sf1069), mark 5, score 4.38 | Marin Headlands and Point Bonita trail (sf23), mark none, score 0.71, match 0.651 |
| 2026-12-17 | Ali Wong (sf3306), mark 5, score 4.20 | Muir Woods National Monument (sf21), mark none, score 0.70, match 0.675 |
| 2026-12-18 | San Francisco Ballet - The Nutcracker (sf3290), mark 5, score 5.00 | Breath is Life: Breathwork and Soundbath (sf1659), mark 3, score 0.72, match 0.657 |
| 2026-12-19 | Stagecoach Greens mini golf (sf1000), mark 4, score 4.00 | Lands End Coastal Trail (sf22), mark none, score 0.90, match 0.842 |
| 2026-12-20 | Wednesday Dharma talk at SF Zen Center (sf15), mark none, score 4.00 | Stagecoach Greens mini golf (sf1000), mark 4, score 0.69, match 0.605 |
| 2026-12-21 | Female Trouble in 35mm (sf0518), mark 4, score 4.00 | “Sundays at the Beach” Free Yoga Day (sf0784), mark 4, score 0.69, match 0.635 |
| 2026-12-22 | The Apartment (sf0554), mark 5, score 5.00 | Dogpatch Boulders day pass (sf0988), mark 4, score 0.67, match 0.648 |
| 2026-12-23 | Denver Nuggets at Golden State Warriors (sf0532), mark 5, score 5.00 | Kabuki Springs communal baths, all-gender days (sf0991), mark 4, score 0.94, match 0.842 |
| 2026-12-24 | Marin Headlands and Point Bonita trail (sf23), mark none, score 4.00 | Blue Muse & The Celestial Voice: Sound Bath Experience (sf0548), mark 4, score 0.78, match 0.694 |
| 2026-12-25 | Attentive Earth at the Guardhouse (sf0987), mark 4, score 4.00 | Rest, Reconnect, Remember: A Story and Sound Bath Circle (sf1756), mark 3, score 0.67, match 0.625 |

Picks sent: 14 of 14 before, 14 of 14 with the taste score.
Different activities in the taste score column: 14.
