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

To also build the GotPrint files for ordering through GotPrint's Amazon listing (see [Ordering via GotPrint on Amazon](#ordering-via-gotprint-on-amazon)):

```bash
npm run print:seed-cards -- --gotprint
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

### GotPrint outputs (`--gotprint`)

With `--gotprint`, the generator writes everything above unchanged, with the same checks, and adds `out/gotprint/`. Its checks go into the same `report.json`, which also gains a `gotprint` block that lists the files and the CMYK builds.

| File | What it is |
| --- | --- |
| `seed-card-front-gotprint.pdf` | **Upload as the front.** One page, 3.7 x 2.2 in (0.1 in bleed) with a 3.5 x 2 in TrimBox. DeviceCMYK only: vector text with embedded fonts, a vector logo and QR code, and the okra artwork as a 422 ppi CMYK image flattened onto the cream. No RGB, no transparency, no crop marks. |
| `seed-card-back-gotprint.pdf` | **Upload as the back.** Same format. |
| `seed-card-{front,back}-gotprint-350dpi.png` | Fallback if the uploader rejects the PDFs: 1295 x 770 px (3.7 x 2.2 in with bleed at 350 DPI), tagged 350 DPI and sRGB. They are rasterized by poppler from the print PDF before its CMYK conversion, so the type sets exactly as in the PDF. Without poppler they come from a browser screenshot, and `report.json` says so. PNG can't hold CMYK, so the printer converts these itself. Use the PDFs when they're accepted. |
| `gotprint-preview.png` | Both sides at trim, side by side, as a CMYK soft proof: the PDFs rendered through the CMYK profile, so the color is what the separations should print, not the screen originals. Without poppler it shows the sRGB PNGs instead and is labeled "sRGB PNG preview · PDF unverified". |
| `gotprint-proof.png` | Both sides with bleed, with the trim line (red) and GotPrint's safe line (blue, 0.1 in inside the trim) drawn on. |
| `pdf-render-{front,back}.png` | Each PDF rasterized at 350 DPI by poppler through the CMYK profile, as it was checked. |

The GotPrint artwork is the same template with the bleed cropped from 0.125 in to 0.1 in, so layout, copy and QR code are identical to the main print PDF. Chromium can only produce pages in whole device pixels, and 3.7 x 2.2 in isn't one, so the PDF is drawn at the template's 3.75 x 2.25 in and the content is shifted onto a 3.7 x 2.2 in page. The extra 0.025 in on each side falls outside the page.

### CMYK builds

The GotPrint PDFs use these builds, from `CMYK` in `card.config.mjs`. Each is the sRGB brand color converted with the coated CMYK profile built into sharp/libvips ("Chemical proof" by Graeme Gill, public domain, relative colorimetric) and rounded to whole percent. The okra artwork goes through the same profile, so it blends into the flat cream without a seam. The profile uses heavy black generation, so the dark greens and the soil brown carry most of their depth on the K plate. That keeps small type crisp if the plates drift. The one exception is the QR code: it is 100% K, not the profile's four-color black, so its modules can't pick up colored fringes from misregistration. Total ink peaks at 214% (forest), well under GotPrint's 300% limit.

"Soft proof" is the CMYK build rendered back to sRGB through the same profile. It approximates how the build prints on coated stock. The high-gloss UV coat will deepen and saturate it a little.

| Color | sRGB original | CMYK (C/M/Y/K %) | Soft proof | Used for |
| --- | --- | --- | --- | --- |
| cream | `#f7f2e7` | 0 / 2 / 5 / 5 | `#f2ece4` | front background, back text |
| moss | `#426b3f` | 59 / 0 / 79 / 53 | `#3a6434` | back background, front sign-off |
| sage | `#6f8f5f` | 44 / 0 / 67 / 32 | `#688c55` | brand token (not currently printed) |
| sunflower | `#d8a741` | 0 / 20 / 84 / 16 | `#d7a731` | button, accent rules, arrow |
| soil | `#4f3825` | 3 / 24 / 73 / 80 | `#49381f` | front message, FOUNDATION |
| forest (`--color-primary-700`) | `#264a25` | 63 / 0 / 80 / 71 | `#204525` | front wordmark and headline |
| pine (`--color-primary-800`) | `#1a3119` | 55 / 1 / 64 / 81 | `#1c3427` | button text |
| leaf (`--color-primary-200`) | `#b3d5b1` | 22 / 0 / 26 / 6 | `#b0ceb2` | back divider |
| logo green | `#4d7a13` | 56 / 0 / 91 / 41 | `#4b762a` | logo mark |
| QR black | `#000000` | 0 / 0 / 0 / 100 | `#0c0013` | QR modules (deliberately K only) |
| QR white | `#ffffff` | 0 / 0 / 0 / 0 | `#ffffff` | QR quiet zone (unprinted stock) |

The cream carries a 5% K tint, so it prints slightly greyer than the screen cream (`#f2ece4` against `#f7f2e7`). If the hard proof looks dull, the place to adjust is the cream's K in `card.config.mjs`. The unit tests allow each build to differ from the profile by at most 1 point, so a larger change also needs that test updated.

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

With `--gotprint`, the following checks also run, on each side's GotPrint files:

- PNGs are 1295 x 770 and tagged 350 DPI. The PDFs are one page, 3.7 x 2.2 in, with the TrimBox 0.1 in inside the edge. Rasterized at 350 DPI, they are also 1295 x 770.
- Background and artwork reach the edge of the artwork on all four sides, in the PNG and in the rendered PDF.
- The existing layout checks, run on the GotPrint render: every essential element sits inside GotPrint's safe area (0.1 in inside the trim, 0.2 in from the artwork edge; the layout also keeps the stricter 0.125 in), nothing overlaps, text stays clear of the plant, and the plant bleeds off the top, right and bottom. Every piece of approved copy is verbatim and the fonts loaded.
- PDF: every color has a CMYK build; no RGB color operators, RGB ICC profiles, soft masks or opacity remain; all fonts are embedded; the okra artwork is at least 350 ppi as placed; and `pdftotext` finds every piece of approved copy verbatim.
- CMYK: every build is at or under 300% total ink, and the QR code is 100% K.
- Every PDF and PNG is under Amazon's 15 MB per-file upload limit.
- QR: decodes to the donation URL from the back PNG and from the rasterized back PDF.
- The PDF soft proof matches the PNG soft-proofed through the same profile.

## Before ordering: proof and scan test

The owner approves the final proof before anything is ordered.

1. Open `seed-cards-preview.png` and `seed-cards-proof.png` from the workflow artifact or `out/`. Check them against the reference mockup.
2. Print `seed-cards-print.pdf` at **100% / actual size** (not "fit to page"). Trim one card to 3.5 x 2 in and check the text sizes, the margins and the trim against the proof.
3. **Physical scan test:** scan the QR code on that printed card from about 6 to 12 in away, with at least one iPhone camera and one Android camera, in ordinary indoor light. Confirm that:
   - it opens `https://oliviasgarden.org/donate` with the three `utm_` parameters intact in the address bar, and the address stays there;
   - the donation form works;
   - the visit appears in GA4 Realtime with source `seed_card`, medium `print` and campaign `free_seeds`. Use the analytics consent banner if you need to check it in DebugView.

   Record who tested, the devices and the date in the PR or issue.
4. Ask the printer for their requirements (for GotPrint, see below). This file is sRGB with 0.125 in bleed. The printer may want a different bleed, a CMYK profile, or a minimum line weight (the thinnest lines here are 0.6 pt). Ask for a hard proof if they offer one: moss green and sunflower gold can shift when converted to CMYK.
5. Only then place the bulk order. That order is outside this project.

## Ordering via GotPrint on Amazon

GotPrint's Amazon listing: business cards, 14 pt gloss, high-gloss UV, double-sided, 2 x 3.5 in. GotPrint's file spec is 0.1 in bleed (3.7 x 2.2 in artwork), 350 DPI and CMYK, with the front and back uploaded as separate files. Amazon's Customize step accepts PDF, PNG or JPG files of up to 15 MB each. The PDFs are about 1.1 MB (front) and 30 KB (back), and the generator fails if any upload file goes over 15 MB. The proof and scan test above still come first.

1. Run `npm run print:seed-cards -- --gotprint` (or download the workflow artifact). Confirm the run ends with every check passed. Then open `out/gotprint/gotprint-preview.png` and `gotprint-proof.png`.
2. In the listing's **Customize** step, upload `out/gotprint/seed-card-front-gotprint.pdf` as the **front**.
3. Upload `out/gotprint/seed-card-back-gotprint.pdf` as the **back**. If the uploader won't take a PDF, use `seed-card-{front,back}-gotprint-350dpi.png` instead. Those are sRGB, so the printer's own conversion decides the color, and the QR code may come out as four-color black.
4. Check the **instant proof** before adding to cart:
   - no trim or safe-area warnings. Text, the button, the QR code and the social line all sit inside the safe line, and only the background and the okra plant cross the trim;
   - the front and back are the right way round, and both are upright (not flipped head to tail);
   - the okra plant runs off the top, right and bottom edges of the front with no white edge;
   - the uploader didn't scale, fit or stretch the artwork. The file is exactly 3.7 x 2.2 in.
5. If GotPrint offers a hard proof, order one and check the moss and sunflower against the CMYK builds above. Scan the QR code on it as in the physical scan test.

