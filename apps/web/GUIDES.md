# Downloadable gardening guides

Give each resource a permanent /guides/<slug> page linked from /guides. Share that page so readers can use the whole guide on a phone, open Good Roots Network and download the matching printable without signing in.

Use the Texas checklist as the example. Keep the instructions in one content file for the HTML, crawler fallback and PDF. Lead with a concrete benefit and a primary action to /good-roots. Put the PDF link near the top. Link to related growing advice where it helps.

Register both runtime and build metadata. Verify the title, description, canonical URL, structured data, sitemap entry and full instructions without JavaScript. Test checkboxes and the download at 320 px.

After editing src/site/texas-garden.json, run these commands from apps/web with Playwright Chromium installed.

    node scripts/print-texas-guide.mjs
    npm run build
    npm test

Review each printed page and commit the regenerated PDF alongside its source.

The Texas map uses approximate spring regions from the Texas A&M guide linked in texas-garden.json. Keep the dates specific to the crop. Running the print script regenerates both the SVG and PDF. Review both alongside the mobile table.
