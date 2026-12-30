# Downloadable gardening guides

Give each resource a permanent /guides/<slug> page linked from /guides. Share that page so readers can use the whole guide on a phone, open Good Roots Network and download the matching printable without signing in.

Use the Texas checklist as the example. Check the web page, crawler fallback and PDF together whenever instructions change. Lead with a concrete benefit and a primary action to /good-roots. Put the PDF link near the top. Link to related growing advice where it helps.

Register both runtime and build metadata. Verify the title, description, canonical URL, structured data, sitemap entry and full instructions without JavaScript. Test every wizard step, the shopping list checkboxes and the download at 320 px.

## Publishing the Texas checklist

Paths below are relative to `apps/web` unless marked otherwise.

- The web guide is a five-step wizard: Dates, Sun, Crops, Planting and My plan. Each step has a `#dates`-style hash so the browser's back button works. No step is required. The plan names what is missing and links back to it. Keep each step to one question, one short explainer and its controls. Care and harvest tips sit under the finished plan. The Crops step uses the Good Roots garden pyramid: tap a layer to see its crops. Keep its layer names, descriptors and colors in step with `apps/grn/src/components/CropPlanner/gardenPyramid.ts`.
- `/guides` lists this guide first, then every published okra guide. New guides need a card there.
- Edit the interactive guide in `src/site/pages/GardenGuide.tsx` and `src/site/texas-garden.json`. Check the no-JavaScript fallback in `scripts/seo-data.mjs`. The PDF has separate wording and layout in `scripts/print-texas-guide.mjs`. A web copy edit does not update the PDF.
- Both formats read `crops.json`, `zones.json` and `print-planting-table.json` in `src/site/first-garden/`. The web planner also uses `texas-last-frost-by-county.json`, `zip-counties.json` and `calendar.ts`. If timing changes, check both the regional table and county date tests.
- The print script reads the existing `public/images/first-garden/texas-frost-zones-print.svg`. It does not generate maps. Check changes against `texas-counties-interactive.svg` and the region numbers in the table. The PDF also reads original PNG illustrations from `artwork/first-garden/`, crop SVGs here and in `../grn/public/images/botanical/crops/`, and `public/images/icons/logo.svg`. After PNG edits, run `node scripts/garden-images.mjs` to refresh web illustrations.

### Prerequisites and proofing

Use Node 24 and run `npm ci` from the repository root with dev dependencies. The web workspace supplies Sharp. The root workspace `print/seed-cards` supplies Playwright, Gelasio, Fira Sans, qrcode, jsQR and pdf-lib. Install Chromium with `npx playwright install chromium` or set `CHROMIUM_PATH` to a local Chromium executable. Install Poppler (`poppler-utils` on Debian or Ubuntu) so `pdffonts`, `pdftotext`, `pdfinfo` and `pdftoppm` are on PATH.

From `apps/web`, run the following commands.

    node scripts/print-texas-guide.mjs /tmp/texas-guide-proofs
    npm run build
    npm test

The print script verifies the two pages, text layout, fonts, planting windows, link and QR code before replacing `public/guides/texas-kitchen-garden-checklist.pdf`. The optional proof directory keeps color and grayscale renders. Compare both pages with the mobile guide and the no-JavaScript content, including planting dates, instructions and artwork. Check the PDF download and commit the regenerated PDF with its source when the worksheet changes.
