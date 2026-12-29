# First garden worksheet: build brief

This is round 2 of PR #613. Round 1 was rejected.

Build one worksheet in two forms: a two-page printable PDF and an interactive web page. Same art, same words, same data.

**Reader:** a Texas family that has never grown food, with a small space and a small budget.
**They leave with:** their planting dates, their spot, 3 or 4 crops and a shopping list, all filled in.
**The test:** someone who has never gardened looks at it for one minute and can say what to do first, and when.

**Why round 1 was rejected:** it was an article with photos beside it. Too many words, photos that decorated instead of instructing, checkboxes on paragraphs, a hand-drawn map, and nothing for the reader to fill in. Do not revise it. Replace it.

Read with this file: [ART.md](ART.md) (every drawing, in detail), [layout-page-1.svg](layout-page-1.svg) and [layout-page-2.svg](layout-page-2.svg) (where everything goes, in points).

## 1. Rules that settle every question

1. Each section is one picture, one action and one line to fill in.
2. No paragraphs. Use the copy in section 5 exactly. Do not add words.
3. If something does not fit, make the picture simpler. Do not shrink type.
4. Never change a date, number or crop rule. They come from the data files.
5. Never redraw Texas. Use the supplied map SVGs.
6. No text inside illustrations. All words are live text in the layout.
7. If this brief is unclear or conflicts with the repo, stop and ask Allen.

## 2. Work in three steps. Stop after each one for Allen's approval

| Step | Deliver | Stop and show |
| --- | --- | --- |
| 1. Art | Every SVG in ART.md | One contact sheet PNG, each asset at final size on `#fffdf8`, plus a grayscale copy |
| 2. PDF | The PDF, two pages | Both pages as PNG, color and grayscale |
| 3. Web page | The rebuilt guide page | Screenshots at 320, 390 and 1280 px wide, on PR #613 |

Do not start a step until the one before it is approved. Do not merge, deploy, or send anything to anyone.

## 3. Repo context

Work on the existing branch `issue-609-texas-guide`. Pull first. Keep the page's URL.

Read first:
- `AGENTS.md`
- `.claude/skills/ogf-design/SKILL.md` and `docs/design/pages/llms.txt` (palette, type, logo rules)
- `docs/design-botanical-art.md` (illustration style)
- `print/seed-cards/README.md` (how this repo checks a PDF and embeds fonts)

| What | Where | Status |
| --- | --- | --- |
| Data | `apps/web/src/site/first-garden/*.json` | Added. Do not edit |
| Maps | `apps/web/public/images/first-garden/texas-*.svg` | Added. Do not redraw |
| New art | `apps/web/public/images/first-garden/` | You draw it |
| Page | `/guides/texas-kitchen-garden-checklist`, `GardenGuide.tsx` and `GardenGuide.css` | Rebuild |
| PDF | `apps/web/public/guides/texas-kitchen-garden-checklist.pdf`, from `apps/web/scripts/print-texas-guide.mjs` | Rebuild |
| Round 1 map | `scripts/texas-map.mjs`, `public/guides/texas-spring-planting.svg` | Delete in step 3 |
| Round 1 copy | `src/site/texas-garden.json` | Replace its contents with the copy in section 5. Update everything that reads it: `seo-data.mjs`, `routes.ts`, `garden-schema.mjs`, tests |
| Workflow notes | `apps/web/GUIDES.md` | Update to match |

Keep the `/guides` index page and its route. The PDF and web page must both read the same data files. Do not copy dates into templates.

**Approved exceptions to the design guide, for this piece only:** two pages instead of one, and picture panels instead of a single text column. Everything else in the guide applies. This piece replaces the draft in `docs/design/pages/example.html`; leave that file alone.

### Style

- Colors: Moss `#426b3f`, Sage `#6f8f5f`, Sunflower `#d8a741`, Soil `#4f3825`, Ink `#231b16`, Cream `#f7f2e7`, Paper `#fffdf8`. Terracotta `#b56b28` and tomato red `#cb5941` are for art and map zone 6 only.
- Type: Georgia for headings, Trebuchet MS for everything else. In the PDF, embed Gelasio and Fira Sans, as the seed cards do.
- Logo: the original `apps/web/public/images/icons/logo.svg`, once, top left of page 1, with "Olivia's Garden Foundation" as live text. Never redraw or recolor it.

## 4. Art

Follow [ART.md](ART.md) exactly. It covers style, what to reuse, and each new drawing: composition, colors, what must be recognizable and what to avoid.

## 5. Exact copy

Sentence case. Plain apostrophes become typographic ones. `____` is a line to write on.

### Page 1: Plan it

**Title:** My first Texas garden (use this as the page `h1` too)
**Under it:** Fill in the lines. That's your plan.

**1. When can I plant?**
- Picture: map
- Prompt: Find your zone.
- Line: My zone: ____
- Next to the map: the table from `print-planting-table.json`. Columns: Zone, Potatoes, Lettuce and radishes, Tomatoes and zucchini, Okra, basil and melons. One line per cell: `Mar 9–23` within a month, `Mar 9–May 4` across months. Each zone number sits in a circle of its map color.
- Note under the table: Frost in the forecast? Wait.

**2. Where will it grow?**
- Picture: the three `sun-*` images in a row, labeled Morning, Noon, Afternoon. Each has an empty checkbox.
- Prompt: Check when it's sunny. You want all three.
- Line: My spot: ____

**3. What will I grow?**
- Picture: the pyramid, widest layer at the bottom. Crop icons sit inside each layer with a checkbox.
- Prompt: Pick 3 or 4. Start with Workhorse.
- Caption under the pyramid: A garden to grow into. Add a layer each season.
- Layers, top to bottom:

| Layer | Fill | Crops, each with its small label |
| --- | --- | --- |
| Joy | `#a3527e` at 25% | Small melons: seed, 5 gal |
| Flavor | `#d8a741` at 35% | Basil: plant, 1 gal |
| Fresh | `#6f8f5f` at 30% | Lettuce: seed, 1 gal. Radishes: seed, 1 gal |
| Workhorse | `#426b3f` at 40%, thicker outline, tag "Start here" | Tomatoes: plant, 5 gal. Zucchini: seed, 5 gal. Okra: seed, 5 gal |
| Foundation | `#7a533c` at 30% | Potatoes: seed potato, 5 gal |

- Lines, four rows: Crop ____ Plant on ____
- Shopping list, six checkboxes in one row: Seeds or plants, Buckets, Potting mix, Watering can, Straw, Tomato cage

### Page 2: Grow it

**4. Plant it**
- Picture: `bucket-cutaway` and `bed-cutaway` side by side, labeled Bucket and Bed.
- Leader-line labels, bucket: Seed, Potting mix, Drain holes
- Leader-line labels, bed: Seed, Compost mixed in, Your soil
- Seed depth chart: one soil line, three seeds below it at ½, 1 and 4 units deep, so the difference is obvious. Heading: How deep?
  - ½ in: Zucchini, lettuce, radishes
  - 1 in: Okra, melons
  - 4 in: Potatoes
  - Below it: Tomatoes and basil: same depth as their pot
- Line: I planted on: ____

**5. Keep it alive**
- Picture: the four `grow-*` images in a row, joined by a thin line.
- Labels: Sprout: keep soil damp. Crowded: snip extras. Growing: add straw. Flowers: food is coming.
- `finger-test` with label: Dry? Water. Damp? Wait.
- Eight rows of seven water drops to color in, labeled Week 1 to Week 8. Prompt: Color a drop each day you check.
- Heading: Uh-oh
- `uhoh-yellow`: Yellow at the bottom? Water less. Then feed.
- `uhoh-wilt`: Droopy but wet? Add drain holes.
- `uhoh-holes`: Holes? Look under leaves. Pick bugs off.

**6. Pick it**
- Picture: all eight crop icons in a row with these labels:

| Crop | Label |
| --- | --- |
| Radishes | Size of a big marble |
| Lettuce | Outer leaves first |
| Zucchini | 6 to 8 in |
| Okra | 2 to 4 in |
| Tomatoes | Full color |
| Basil | Pinch the tops |
| Potatoes | When the tops die back |
| Melons | Slips off the vine |

- Line: My first harvest: ____

**Footer:** Get your exact dates: oliviasgarden.org/guides, with a QR code.
QR target: `https://oliviasgarden.org/guides/texas-kitchen-garden-checklist?utm_source=first_garden_worksheet&utm_medium=print&utm_campaign=first_garden`

## 6. PDF

- US Letter, portrait, two pages, 0.6 in margins. White or `#fffdf8` page. No full-page ink.
- Instructions 12 pt or larger. Labels, table and captions 10 pt or larger. Nothing smaller.
- Checkboxes 12 pt square. Write-on lines at least 0.35 in tall and 1.5 in long.
- Vector art, selectable text, embedded fonts, working link on the URL. QR at least 0.9 in, black on white, with a four-module quiet zone.
- Follow the two layout SVGs. Sizes may move by up to 10 pt to fit. Order and grouping may not change.
- No swallowtail, background motif or photos. The panels are the art.
- Reuse the check approach in `print/seed-cards/scripts`: fail the build if text clips, a font is missing, the QR does not decode, or the page count is not two.
- If a page is too full, cut `bed-cutaway` first, then the seed depth chart. Tell Allen what you cut.

## 7. Web page

Same six sections, same order, one column on a phone.

**What each section does**

| Section | Interaction |
| --- | --- |
| 1. When | Tap a county, or choose it from a labeled select (required, for keyboard and screen readers). Shows "Average last frost: March 17". That date is an editable date field labeled "Know your yard runs colder? Change it." |
| 2. Where | Three toggle buttons. Three on: "Great spot." Two on: "Good for lettuce and radishes. Try for more sun for the rest." One or none: "Look for a sunnier spot." Text field: My spot |
| 3. What | Tap crops in the pyramid. A fifth pick is refused with "4 is plenty for your first season." Each picked crop shows its planting dates and joins the shopping list with bucket count |
| 4. Plant | Bucket or Bed toggle. Seed depth for the picked crops only |
| 5. Keep | The strip, the finger test and the three uh-oh cards. Tapping an uh-oh card shows its one-line fix |
| 6. Pick | Picked crops only, with an estimated first harvest where `daysToHarvest` is set |

At the end: **My garden plan**, a summary card with county, last frost, spot, each crop with its dates, and the shopping list. Buttons: "Print my plan" (print stylesheet, one page) and "Download the worksheet" (the PDF). Link: "Plan the whole garden in Good Roots" to `/good-roots`.

**Date math**

- `start = lastFrost + 7 × startWeeksFromLastFrost`, `end = lastFrost + 7 × endWeeksFromLastFrost`, from `crops.json`. Negative weeks are before last frost.
- Use calendar dates only, never local-midnight timestamps. Compute in UTC, format as "March 24 to April 14".
- For each crop, start with this year's last frost and advance until the window ends on or after today. A winter crop can require two advances. Use the earliest applicable season in the frost field and apply month/day edits across seasons.
- Status per crop: before the window "Plant starting March 24"; inside it "Plant now, through April 14"; after it, next year's dates.
- First harvest: planting start plus `daysToHarvest[0]`, shown as "around June 2" (tomatoes, Collin County, 2027).
- An edited last-frost date overrides the county date everywhere.
- Tests must reproduce every date in `date-test-cases.json`.

**Behavior**

- Works with no choices made: the map, pyramid, art and printed planting table all show.
- Prerender the page. Static content must be in the HTML without JavaScript.
- Remember choices in `localStorage` inside try/catch. Add a "Start over" button. Send nothing to a server. No sign-up.
- Do not load map tiles or a map library. The county SVG is the map.
- Tap targets 44 px or larger, body text 16 px, visible focus, contrast 4.5:1. Zone is never shown by color alone: always show the number too. Respect reduced motion.
- Small counties are hard to tap at 320 px. The select is the reliable path, so put it above the map.
- Under the map: "Dates are averages. Mountains and low spots run colder. Check your forecast." Then source text: "Frost dates estimated from NOAA 1991-2020 climate normals. Crop timing from Texas A&M AgriLife Extension."
- Update the prerender fallback, structured data, metadata and existing tests to match the new content. Run the quality gates in `AGENTS.md`.

## 8. Do not

- Offer or mention free seeds.
- Name or imply a partner, sponsor or endorsement. Olivia's Garden is the only credit.
- Ask for donations, email or personal information.
- Add crops, tips, jokes, emoji or extra headings.
- Use USDA hardiness zones. These zones are last-frost zones, and the two are different.
- Generate a page as a single image.

## 9. Done means

- [ ] Allen approved each step
- [ ] PDF is exactly two pages, and every word matches section 5
- [ ] PDF is readable in grayscale at actual size
- [ ] All dates match `date-test-cases.json` and `print-planting-table.json`
- [ ] Web page works by keyboard, at 320 px, and shows useful content without JavaScript
- [ ] QR code decodes to the exact URL, and the page is live before anything is printed
- [ ] A first-time gardener passed the one-minute test

## 10. Where the data comes from

- **Frost dates:** NOAA 1991-2020 normals for 141 Texas stations, read from [plainclimate.com](https://plainclimate.com/state/TX/frost-dates), interpolated to 254 counties and smoothed. County values are within 3 days of the station inside them at the median and within 10 days for 9 in 10. They are estimates. Far West Texas mountains are the weakest spot.
- **Print dates:** each zone uses the latest county date in it, so warm crops never go in too early.
- **Crop timing, seed depth, days to harvest:** [Texas A&M AgriLife](https://agrilifeextension.tamu.edu/?p=4979). Tomatoes are capped at 4 weeks after frost (AgriLife allows 8) because heat stops them setting fruit. Melons start at 2 weeks (AgriLife allows 1) for warmer soil.
- **Bucket sizes:** [AgriLife container guide](https://aggie-horticulture.tamu.edu/vegetable/files/2013/09/EHT-062.pdf), and the foundation's okra guide.
- **Needs Allen's review as a grower:** anything with `needsGrowerReview: true` in `crops.json` (potato, basil and melon bucket sizes, and basil timing), and the "Pick it" labels other than okra.
