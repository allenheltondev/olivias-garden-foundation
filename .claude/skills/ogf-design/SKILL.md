---
name: ogf-design
description: Use when creating, revising or reviewing Olivia’s Garden Foundation (OGF) one-pagers, checklists, flyers, printable PDFs, social graphics, illustrations, icons, website layouts or brand guidance.
---

# Olivia’s Garden Foundation design

Read [the design guide](../../../docs/design/pages/llms.txt) before starting.
Use [the visual examples](../../../docs/design/pages/index.html) to check
composition. Paths below start at the repository root.

## Start with the brief

Identify the reader, the action they should take, the delivery format and any
copy or approval constraints. Read the linked issue if provided. Keep example
copy and review requirements specific to their brief. For an okra SEO page,
also follow the existing `okra-seo-guide` skill.

## Build the piece

- Use the guide’s exact palette, type scale and spacing. Set headings in Georgia
  and body copy in Trebuchet MS with the documented fallbacks. For the web,
  reuse the shared theme and components in `packages/ui`.
- Place the original `apps/web/public/images/icons/logo.svg` on every standalone
  one-pager, flyer or social graphic. Generate artwork separately, then add the
  real mark and editable text. Icons, UI elements and decorative art need no logo.
- For a one-pager, use `docs/design/pages/example.html` as a layout reference.
  Default to portrait US Letter with 0.6-inch margins, one clear title, three
  short sections and one next step. Keep the source editable.
- For each new one-pager, randomly choose one of the eight background motifs
  listed in `docs/design/pages/motifs.js` unless the brief specifies one.
  Use the matching SVG from that directory. Save the choice in the source
  or preview URL (for example, `example.html?motif=dahlias`). Preserve it on
  revisions and exports. Leave text and logo clear. A monarch replaces the
  swallowtail. Keep decorative images out of the accessibility tree.

## Verify the result

Inspect the rendered output at delivery size. Check copy, links, logo proportions,
contrast and clipping. For print, confirm one page, selectable text, font rendering
and grayscale readability. For mobile, check at 320 px. Report any unverified
checks. Respect the brief’s review and distribution limits.

When changing design rules, update both `docs/design/pages/llms.txt` and
`docs/design/pages/index.html`. Keep the website’s generated public llms.txt separate.
