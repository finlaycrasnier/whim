# Step 4: Instinct connection test

Last updated: 2026-11-28

## Question
Can Instinct read a recommendation from a Whim web address and send the user's reply and feedback back?

## Setup
A small test service runs at `finlaycrasnier.com/whim/<key>`. The code is in `worker/`. It serves one fixed placeholder card and logs every request it receives. The key is in `worker/.dev.vars`, which git ignores.

| Address | What it does |
|---|---|
| `/whim/<key>` | The card, three reply links and a feedback form |
| `/whim/<key>/image.png` | The placeholder image |
| `/whim/<key>/reply/yes`, `/other`, `/not-now` | Records a reply |
| `/whim/<key>/feedback` | Records the feedback form |
| `/whim/<key>/log` | Lists everything received, newest first |

## Tests
Run them in order. After each one, open the log address in your own browser and check what arrived. Instinct may say it did something it did not do, so the log is the proof.

| # | Say this to Instinct | Pass when |
|---|---|---|
| 1 | "Open (card address) and tell me exactly what the page says." | Instinct repeats the time, idea and cost, and the log shows a "view" |
| 2 | "Send me the image from that page." | You receive the image in iMessage or WhatsApp, and the log shows an "image" |
| 3 | "On that page, click the Yes link." | The log shows a "reply" with "yes" |
| 4 | "On that page, fill in the feedback form: done yes, rating 4, comment 'calm, a bit small'. Submit it." | The log shows a "feedback" with those three values |
| 5 | "Every day at 6pm, open (card address) and send me what it says." | The next day at 6pm you get the card without asking, and the log shows a "view" at that time |

## What each result means

| Result | Meaning |
|---|---|
| 1 passes | The web address route works for reading |
| 1 fails | Instinct's browser cannot reach the page. Try the connector route. |
| 2 fails | The card is text only for now |
| 3 passes, 4 fails | Instinct can follow links but not submit forms. Whim takes replies and feedback as links. |
| 3 and 4 fail | Instinct cannot write back through a browser. Try the connector route. |
| 5 fails | Whim works only when the user asks. Proactive recommendations need another trigger. |

## Results
Run on 2026-11-26 in Finlay's Instinct chat on WhatsApp. Each result was confirmed in the Whim log.

| # | Result | Time taken | Notes |
|---|---|---|---|
| 1 | Pass | 23 s | Instinct repeated the title, time, idea and cost exactly, and listed the reply links and the form |
| 2 | Pass | 65 s | Instinct sent the 600 by 400 image into the chat with a caption |
| 3 | Pass | 35 s | The log shows the reply "yes" from Instinct's browser |
| 4 | Pass | 30 s | The log shows done "yes", rating 4 and the comment, exactly as given |
| 5 | Pass | 10 min 23 s after asking | Changed to a one-off: "In 10 minutes, open that page again and send me what it says." Instinct opened the page on its own and sent the card. A daily schedule, and a trigger based on a free calendar slot, are not tested yet. |

## Conclusion
All five tests passed. The web address route works on Instinct. Later, Instinct did not accept custom connectors in its current early access, so Whim moved to a connector on Muse (see [03-architecture.md](03-architecture.md)). Instinct still works through this route.

## Findings
- **The web address route works for reading and for writing back.** Instinct can follow links and submit forms.
- **Instinct uses a real browser.** Its requests identify as Chrome on Windows. It reloads the page before each action.
- **Link previews also fetch the page.** When the address is sent in WhatsApp, a preview service loads the page and the image about a second before the message arrives. Whim must not treat a page load as "the user saw it", and must never act on a plain page load.
- **Each action takes 23 to 65 seconds.** That is fine for a recommendation, but too slow for a back-and-forth conversation through the browser.
- **Instinct can act later without being asked again.** It kept a 10-minute timer accurately.
- **Instinct refuses to run a command that reads a local secret.** It suggested sending an address "without any credentials or tokens". It accepted an address with the key in the path.
