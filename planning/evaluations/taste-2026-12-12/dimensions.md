# Shorter activity vectors

Test of 12 December 2026. Qwen3-Embedding supports Matryoshka truncation: the first N numbers of a vector, scaled to length 1, are a usable vector of size N. This test made vectors of 256 and 512 numbers from the full 1,024-number vectors of `qwen3-embedding-0.6b/texts-v1`, with no new Workers AI call (`node worker/scripts/embed-activities.mjs --cache-only --dims <n>` reads the cached full vectors). Whim now stores 512 numbers, as `qwen3-embedding-0.6b-d512/texts-v1`. The version names the size, because vectors of two sizes cannot be compared.

## Nearest activities

For each of the 16 interview tiles, the test compared its 5 nearest activities with the 5 nearest at 1,024 numbers (`node worker/scripts/measure-taste.mjs --vectors <file> --compare <1,024 file>`).

| Tile | 512: same of 5 | 256: same of 5 |
|---|---|---|
| Clifftop coast walk | 3 | 4 |
| Roller disco | 3 | 4 |
| Modern art museum | 5 | 4 |
| Farmers market | 5 | 4 |
| Live jazz night | 4 | 3 |
| Food bank shift | 4 | 2 |
| Mini golf | 5 | 2 |
| Japanese baths | 3 | 3 |
| Karaoke | 5 | 5 |
| 8am run club | 4 | 5 |
| Goth club night | 5 | 5 |
| Street open mic | 4 | 4 |
| Climbing wall | 5 | 5 |
| Silent meditation | 4 | 4 |
| Swing dancing | 4 | 4 |
| Life drawing | 5 | 5 |
| **Mean** | **4.25** | **3.94** |

At 512 every changed neighbour is the same sort of activity: the coast walk swaps two hikes for two other walks, the roller disco swaps one roller disco and an ice rink for another roller disco and an ice rink, the Japanese baths swap two sound baths for other sound baths and meditations.

At 256 two tiles lose more. The mini golf tile loses bowling, bocce and a tennis social, and gains a game night, an arcade night and "Conversation + Connection", a talk night. The food bank tile keeps volunteering but swaps food and farm volunteering for street cleanups.

## Computing time

Two measures, as on the first test.

The cost of reading the vectors fresh, in local workerd (the Workers runtime, `wrangler dev --local`): parse D1's JSON answer of 1,000 vectors as hex text, decode each with the native `Uint8Array.fromHex` and take the dot product with a person vector. Each size ran in a fresh workerd process, the median of 7 requests, minus an empty request. "Steady" is 20 repetitions in one request, divided by 20. "One" is one repetition per request.

| Size | Steady, per 1,000 | One, per 1,000 | Load file |
|---|---|---|---|
| 1,024 | 3.5 ms | 4.3 ms | 32.0 MB |
| 512 | 1.8 ms | 2.2 ms | 17.6 MB |
| 256 | 1.3 ms | 2.2 ms | 10.4 MB |

The whole pick in Node (`node worker/scripts/measure-pick-time.mjs --vectors <file>`, two runs each), 907 candidates. Worker time is the pick's time minus the time in the database.

| Size | Vectors cached | Vectors read fresh (Node decode) | Ranking from before |
|---|---|---|---|
| 1,024 | 7.5 to 7.6 ms | 18.7 to 19.0 ms | 5.8 to 6.2 ms |
| 512 | 7.2 to 7.9 ms | 12.5 to 13.1 ms | 5.7 to 6.1 ms |
| 256 | 7.1 to 7.3 ms | 8.9 to 9.0 ms | 5.0 to 5.8 ms |

Node has no native `fromHex`, so its fresh column overstates the Workers cost. The estimate of a fresh pick on Workers is the cached pick plus the workerd cost of reading 907 vectors fresh:

| Size | Fresh pick on Workers, estimate |
|---|---|
| 1,024 | 10.7 to 11.5 ms |
| 512 | 9.1 to 9.5 ms |
| 256 | 8.3 to 9.2 ms |

## Choice

512. It is the smallest size tested that keeps the nearest activities (4.25 of 5 on average, and no tile loses its obviously right neighbours). It halves the cost of the vectors against 1,024. 256 saves about 0.4 ms more, but the mini golf and food bank tiles lose right neighbours.

A fresh broad pick at 512 is under 10 ms by the estimate, but without much margin. Most of the time is the matching the ranking from before already does (about 6 ms in Node, before the Worker parses D1's answers for the candidates). The vectors are now about 2 ms of it. Cutting more time needs work on that matching, not shorter vectors.
