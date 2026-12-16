# Seed mailing thank-you cards

This folder holds the print files for the double-sided business card that goes in every free seed mailing (#490). The card thanks the recipient, introduces Olivia’s legacy, and offers an optional donation through a QR code.

![Front and back of the card at true proportions](preview.jpg)

*`preview.jpg` is a reduced copy of the generated review preview. Regenerate the print files rather than working from it.*

The project stands alone. It isn't part of the website build, deployment, infrastructure or runtime, and **nothing here orders or deploys anything**.

## Generate

From the repo root:

```bash
npm ci
```

```bash
npx playwright install chromium
```

```bash
npm run print:seed-cards
```

The command writes everything to `print/seed-cards/out/` (git-ignored) and exits non-zero if any check fails. The second command is needed only once per machine. You can instead set `SEED_CARDS_CHROMIUM` to an existing Chromium binary.

Install `poppler-utils` (for `pdftoppm`) to have the PDF rasterized and checked as well. Without it that step is skipped and the skip is reported.

Unit tests (no browser needed):

```bash
npm test --workspace @olivias/print-seed-cards
```

On pull requests that touch this folder, the **Seed Card Print Files** workflow runs both and uploads `out/` as the `seed-card-print-files` artifact. Download it from the workflow run's summary page. It can also be run by hand (`workflow_dispatch`).

### Outputs

| File | What it is |
| --- | --- |
| `seed-cards-print.pdf` | **The file for the printer.** Two pages, front then back. Each page is 3.75 x 2.25 in media with a 3.5 x 2 in TrimBox and a 0.125 in BleedBox on every side. Vector text with subset-embedded fonts, a vector logo and QR code, and the okra artwork as an image. No crop marks. |
| `seed-card-{front,back}.svg` | Self-contained bleed-size SVGs: fonts, logo and artwork are embedded. |
| `seed-card-{front,back}-300dpi.png` | Trim size, 1050 x 600 px. |
| `seed-card-{front,back}-bleed-300dpi.png` | With bleed, 1125 x 675 px. |
| `seed-cards-preview.png` | Front and back side by side at true card proportions, for review. |
| `seed-cards-proof.png` | Both sides with bleed, with the trim line (red) and the safe area (blue) drawn on. |
| `seed-card-qr.{svg,png}` | The QR code on its own. |
| `pdf-render-{1,2}.png` | The PDF rasterized at 300 DPI by poppler, as it was checked. |
| `report.json` | The result of every check. |

The PDF is byte-for-byte reproducible: dates are fixed, and `SOURCE_DATE_EPOCH` overrides them.

## Layout

- **Editable source:** `templates/front.svg` and `templates/back.svg`, in points (1/72 in). The canvas is the bleed media (270 x 162 pt). Trim runs from (9, 9) to (261, 153) and the safe area from (18, 18) to (252, 144). Assets and fonts are referenced by relative path, so a template opens directly in a browser or SVG editor. The generator inlines them for the exports.
- **Settings:** `card.config.mjs` holds geometry, colors, the QR URL and the approved copy.
- **Copy:** the text is exactly the approved copy from #490, with typographic apostrophes throughout as in the approved mockup, with two owner edits after review: the bare domain `oliviasgarden.org` under the QR code, and the front message now ends "bring joy, kindness, and plenty of tasty dishes to your table." Lines are broken by hand to fit the true 3.5 x 2 in shape. The mockup is wider, so the front headline breaks after "for" and the message wraps around the plant.
- **Colors:** brand tokens from `packages/ui/src/theme.css`: cream, moss, sage, sunflower and soil. Two deeper greens from the same theme carry small type: `--color-primary-700` for the front display type and `--color-primary-800` for the text on the gold button. The pale divider is `--color-primary-200`. Every text and background pair passes WCAG AA (4.5:1).
- **To change something:** edit the template or config, run `npm run print:seed-cards`, and read the check output. Change one component at a time. Never regenerate the whole card as an image.

## Fonts

The design system names Georgia (display) and Trebuchet MS (body). Both are Microsoft fonts that can't be redistributed or embedded freely, and they aren't installed everywhere, so output would differ from machine to machine. The card uses open-licensed stand-ins from npm, embedded in every export:

- **Gelasio** (`@fontsource/gelasio`, SIL OFL 1.1) replaces Georgia. It is designed to be metric-compatible with Georgia. The card uses Bold, and Italic for the sign-off.
- **Fira Sans** (`@fontsource/fira-sans`, SIL OFL 1.1) replaces Trebuchet MS. It is a humanist sans with similar proportions. The card uses Regular and SemiBold.

The template `font-family` stacks still name Georgia and Trebuchet MS as fallbacks, for anyone editing without the bundled fonts.

## Asset provenance

- **Logo:** `apps/web/public/images/icons/logo.svg`, imported unchanged and inlined as vector paths. It is not redrawn or copied. The wordmark beside it is live text in Gelasio.
- **Okra illustration** (`assets/okra-plant.png`): extracted from the approved reference mockup `assets/reference/olivias-garden-corrected-mockup.png`, attached to #490 by the owner, by `scripts/extract-okra.mjs`. The script crops the plant, upscales it 2x with Lanczos, keys out the cream background, blanks the mockup lettering inside the crop and fills see-through petal areas so the blossom stays solid. A unit test confirms the committed PNG is exactly what the script produces. **Resolution:** the plant is about 460 px wide in the mockup, so on the card it carries about 210 ppi of real detail, or 422 ppi nominal after upscaling. That is fine for a painterly illustration at this size, but a higher-resolution original of the same artwork would print sharper. If one exists, put it in `assets/reference/`, point `extract-okra.mjs` at it and rerun.
- **Social icons:** the Instagram and Facebook glyphs from the site footer (`packages/ui/src/components/SiteFooter.tsx`). A test keeps them in step.

## QR destination and tracking

The QR code encodes:

```
https://oliviasgarden.org/donate?utm_source=seed_card&utm_medium=print&utm_campaign=free_seeds
```

It is a standard QR code: version 6, error correction M, black on white, four-module quiet zone, no logo. It is 60 pt (0.83 in) square including the quiet zone, with 0.43 mm modules. The checks decode it from the standalone file, from the rendered back PNG and from the rasterized PDF.

How the tags survive the donation funnel:

- The site already records the first-touch UTM tags for each browser tab session (`apps/web/src/observability/visit-source.ts`).
- Page views used to report the canonical URL with no query string, so GA4 never saw campaign tags. They now append the UTM tags, and only those (`campaignQuery`), so a scan registers as a `seed_card` / `print` / `free_seeds` landing.
- Analytics run in consent mode with storage denied, so GA4 can't reliably tie a later event to the landing. `donation_checkout_started` and `donation_completed` therefore also carry `first_touch_source`, `first_touch_medium` and `first_touch_campaign`. Register these three as event-scoped custom dimensions in GA4 to report on them.
- `/donate` is an existing page. No new landing page is needed.
- Classification: GA4's default channel grouping files `utm_medium=print` under *Unassigned*. The okra API's acquisition classifier would call it *referral*. Report this campaign by its source and campaign values.

## Checks (`npm run print:seed-cards`)

- PNG sizes: 1050 x 600 at trim and 1125 x 675 with bleed, at 300 DPI.
- Every essential element (wordmark and logo, text, button, QR code, social line) sits inside the 0.125 in safe area.
- No essential elements overlap.
- Every line of text and part of the wordmark keeps 1.5 pt clear of the okra plant's visible pixels.
- The plant sits on the right only and bleeds off the top, right and bottom.
- The back footer is at least 0.2 in above the trim.
- Every piece of approved copy is present and verbatim.
- The only web address printed is the bare domain `oliviasgarden.org` under the QR code, added at the owner's request as a fallback for people who don't scan and a way to check the foundation. Visits typed in by hand arrive without the `seed_card` tags.
- The embedded fonts loaded; the PDF has all fonts embedded.
- Text contrast is at least 4.5:1.
- QR: decodes to the URL (standalone, rendered card, rasterized PDF); module at least 0.4 mm; quiet zone clear white on the rendered card.
- PDF: two pages with the right MediaBox, BleedBox and TrimBox. Each page is rasterized and compared with the PNG of the same side.

## Before ordering: proof and scan test

The owner approves the final proof before anything is ordered.

1. Open `seed-cards-preview.png` and `seed-cards-proof.png` from the workflow artifact or `out/`. Check them against the reference mockup.
2. Print `seed-cards-print.pdf` at **100% / actual size** (not "fit to page"). Trim one card to 3.5 x 2 in and check the text sizes, the margins and the trim against the proof.
3. **Physical scan test:** scan the QR code on that printed card from about 6 to 12 in away, with at least one iPhone camera and one Android camera, in ordinary indoor light. Confirm that:
   - it opens `https://oliviasgarden.org/donate` with the three `utm_` parameters intact in the address bar, and the address stays there;
   - the donation form works;
   - the visit appears in GA4 Realtime with source `seed_card`, medium `print` and campaign `free_seeds`. Use the analytics consent banner if you need to check it in DebugView.

   Record who tested, the devices and the date in the PR or issue.
4. Ask the printer for their requirements. This file is sRGB with 0.125 in bleed. The printer may want a different bleed, a CMYK profile, or a minimum line weight (the thinnest lines here are 0.6 pt). Ask for a hard proof if they offer one: moss green and sunflower gold can shift when converted to CMYK.
5. Only then place the bulk order. That order is outside this project.
