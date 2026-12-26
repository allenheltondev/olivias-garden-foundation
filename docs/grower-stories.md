# Publishing grower stories

Keep correspondence, original drafts, contact details and consent records in the private foundation tracker. Track replied_yes → draft_rewritten → sent_for_approval → approved → published. Record declined or withdrawn separately. Silence never counts as approval.

Ask the grower to approve the exact headline, paragraphs, public name, optional state or province and any photo and attribution. Request approval again for material edits. Only approved public material belongs in apps/web/src/site/stories.json, including content marked approved, since the repository and browser bundle are public. Use a unique lowercase slug, verbatim excerpt and descriptive photo alt text.

The original eight stories use `initial-release`. The production workflow derives their UTC release date from the first mainline commit adding stories.json. Previews omit that date. For later stories set publishedDate to the release date and status to published to include the story in pages and discovery files. Check the deployed page and email the grower its live link. On withdrawal promptly remove the record, any associated images and featured references, redeploy, invalidate cached copies and verify removal.

Maintain the dated snapshot in `apps/web/src/site/impact-snapshot.json` using the verified figures in issue #587. Use the admin impact metrics table for additional updates only. Include the reporting date in each caption. Keep mailed packets separate from prepared packets and requests.

## Approved photographs

Confirm publication permission for each image, including card crops and social previews. Remove embedded location and personal metadata before adding optimized files under `apps/web/public/images/stories/`. Never commit original attachments or upload links.

Set `photo` to the primary image object and optionally list additional images in `gallery` in display order. Each object needs a site-relative `src`, descriptive `alt` and its own `approvedDate` (YYYY-MM-DD). Include approved `caption` and `credit` when available. Check the primary image in the cropped card and featured quote as well as the full story. Remove withdrawn images from both the data and public assets.
