# Plan: a picture on every pick's card

Status: approved by Finlay on 13 December 2026. Scenes drawn (step 1).

When this plan was written, only Musée Mécanique (`sf24`) had a designed card. That card has since been removed with its photo. Every other pick gets the plain blue placeholder. This plan gives every pick the chosen card: picture, title, one line, then where, when, cost and time.

Finlay's direction: events bring a photo when collecting pulls them (a previous year's photo is fine). Activities get a preset island-style picture from a collection. Use image generation with care.

**Recommendation.** Events use the photo collecting already stores. Activities, and events with no usable photo, use a scene from a collection of about 28 island-style scenes drawn as SVG code, with no image generation. Build every card on Finlay's Mac and serve the cards as Worker static assets, free and with no Worker time.

## 1. Two tracks

3,422 of 3,484 are **events** (dated sessions). 62 are **activities**: places and always-on things with opening hours or no fixed start, such as museums, farmers markets, climbing gyms, bathhouses and trails.

**Track 1: events get a photo from their own page.** The collecting run read each event's public page, logged out, under the robots.txt rules in `collecting/scripts/fetch.py`.
- Of the 3,454 collected records, 2,774 store a photo address. About 95 of those are logos, icons or shared images, and 145 sit on two hosts whose robots.txt refuses us.
- In a random sample of 30, 26 gave an image (15 photos, 11 flyers with text on them) and 4 gave nothing.
- The 680 with no stored photo gain little from a second look. 379 are SeatGeek or foopee, and only 1 of 10 others gave a photo.
- Estimate (rough, from 30): about 1,450 cards with a photo, 1,050 with a flyer and 950 with no usable image.

Collector rules: take `og:image` or the main image when it pulls the event. For a recurring event with no image, try last year's page on the same site. Public pages only, robots.txt obeyed, no login walls, no bypasses. Never open a Veezi `/purchase` or `/ticketing/selecttickets` page.

Example: `sf2048` (a pottery class on Eventbrite) stores a 940 by 716 photo of hands at a wheel, and it becomes the card photo as it is.

**Track 2: activities get a scene from the collection.** No scraping. Each activity takes a scene by its category. Today's 62 activities need about 18 scenes (museum, farmers market, climbing gym, bathhouse, trail and so on, plus the existing arcade). Ten more cover event kinds for track 1's gaps, such as live music, comedy and film. About 28 in all.

Example: Mission Cliffs climbing gym (`sf26`) takes the climbing scene: a wall of coloured holds in the island palette.

## 2. Making the collection, cheapest first

| Option | Generation cost | Fit with the island style | Verdict |
|---|---|---|---|
| (a) SVG code in the sketch style | None | Exact: same shapes and palette as the site | **Use this** |
| (b) Workers AI, `flux-1-schnell` | About 48 neurons per card-sized image (4.8 per 512 by 512 tile, 9.6 per step, 4 steps). The free 10,000 neurons a day allow about 200 images | Weak: soft, photo-like images that drift from the flat style and from each other | Backup only |
| (c) Any paid generator | Money | Varies | Ruled out |

`planning/design/onboarding/flow-1-playful.html` already holds 2 scenes, `arcade` and `cellar`, in its `SCENE` object: flat SVGs of about 15 shapes each. An agent drafts the other 26, and Finlay picks or rejects them on one review page. The scenes are made once, kept in the repo and never generated per request.

If a scene will not come right in SVG, (b) can make 3 drafts inside one day's free neurons. On the free plan, Workers AI stops at the allowance and sends no bill.

## 3. Where the card is made and stored

Composing a card at request time takes hundreds of ms and breaks the 10 ms limit. D1 would need about 640 MB for the cards, over its 500 MB cap, and R2 needs a payment card on the account. **Worker static assets** are free, with no request limit and 20,000 files per version, so the plan uses them.

The When line depends on the session, so the build makes one card per session (about 5,300 today). Activities with opening hours get one card per weekday, such as "Sat · open till 6pm". A script caches each event photo once through `fetch.py`. A Node renderer (Satori, resvg, sharp) writes 1080 by 1080 JPEGs of about 120 KB as `cards/a/<id>-<date>-<hash>.jpg`. `worker/scripts/build-load-sql.mjs` adds a `cards` table to D1, and `wrangler deploy` uploads only new or changed files.

## 4. Layout and legibility

The card follows `planning/design/card-template.html`. The picture fills the top 470 pixels, with the label top left and the photo credit bottom right. The text sits on white below, so it stays legible on any picture.

- A flyer, portrait or small image shows whole, centred on a blurred, darkened copy of itself. macOS text recognition (free, local) finds flyers.
- Long text shrinks, then cuts: the title from 92 px to 64 px over two lines at most, the line to two lines, each fact to one line.

## 5. Build steps, risks and checks

Steps:
1. Draw the scenes and a review page for Finlay.
2. Write the photo cache script with the filters above and flyer detection.
3. Build the card renderer and the `cards` table.
4. Change the Worker to send a card for every pick, with the placeholder only when a row is missing.
5. Update the README card sections and `03-architecture.md`, including the "Missing information" rule: events now show their own photo (Finlay, 12 December 2026), and only a record with no photo shows a scene.

Risks:
- A deploy from a folder without the cards deletes them all. The deploy script must refuse when the card count does not match the `cards` table.
- Base64 for the inline image costs CPU. Keep cards under 150 KB and measure.
- Satori supports less CSS than a browser. If it cannot match the template, screenshot the HTML with `chrome-devtools-axi` instead (slower, still free).

Checks:
- Render 20 sample cards (photos, flyers, scenes, no-photo events, long titles) and view them at 390 px wide beside the `sf24` card.
- Unit tests: a pick links to its card file, a missing row falls back to the placeholder, and the deploy check fails on a missing file.
- Measure pick CPU with `worker/scripts/measure-pick-time.mjs` before and after.
- Send three picks through Muse to Finlay's own WhatsApp.
