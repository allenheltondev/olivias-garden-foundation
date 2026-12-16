// Single source of truth for the seed-mailing thank-you card (#490): trim and
// bleed geometry, brand colours, the donation QR destination and the approved
// copy. Templates in templates/ hold the layout; the generator and the checks
// read everything else from here.

/** SVG and PDF user units are PostScript points: 72 per inch. */
export const POINTS_PER_INCH = 72;

/** 3.5 x 2 in trim, 0.125 in bleed on every side: 3.75 x 2.25 in media. */
export const TRIM = { width: 252, height: 144 };
export const BLEED = 9;
export const MEDIA = { width: TRIM.width + 2 * BLEED, height: TRIM.height + 2 * BLEED };
/** Essential elements stay at least 0.125 in inside the trim. */
export const SAFE_INSET = 9;
/** The trim box and safe box in media (template) coordinates. */
export const TRIM_BOX = { x: BLEED, y: BLEED, width: TRIM.width, height: TRIM.height };
export const SAFE_BOX = {
  x: BLEED + SAFE_INSET,
  y: BLEED + SAFE_INSET,
  width: TRIM.width - 2 * SAFE_INSET,
  height: TRIM.height - 2 * SAFE_INSET,
};
/** The back keeps a visibly generous footer margin: at least 0.2 in from trim. */
export const BACK_MIN_BOTTOM_MARGIN = 14.4;

/** Raster exports: 300 DPI at trim is 1050 x 600. */
export const DPI = 300;

/** Brand tokens from packages/ui/src/theme.css. */
export const COLORS = {
  cream: '#f7f2e7', // --og-color-cream
  moss: '#426b3f', // --og-color-moss
  sage: '#6f8f5f', // --og-color-sage
  sunflower: '#d8a741', // --og-color-sunflower (--color-accent-500)
  soil: '#4f3825', // --og-color-soil
  forest: '#264a25', // --color-primary-700: deep green for display type on cream
  pine: '#1a3119', // --color-primary-800: text on the sunflower call to action
  leaf: '#b3d5b1', // --color-primary-200: the back's divider
};

/** Text and background pairs that must meet WCAG AA contrast at print size. */
export const CONTRAST_PAIRS = [
  { name: 'front headline', fg: COLORS.forest, bg: COLORS.cream, min: 4.5 },
  { name: 'front message', fg: COLORS.soil, bg: COLORS.cream, min: 4.5 },
  { name: 'front sign-off', fg: COLORS.moss, bg: COLORS.cream, min: 4.5 },
  { name: 'back text', fg: COLORS.cream, bg: COLORS.moss, min: 4.5 },
  { name: 'back call to action', fg: COLORS.pine, bg: COLORS.sunflower, min: 4.5 },
];

/**
 * The QR destination. utm_source/medium/campaign are the values proposed in
 * #490; the site keeps them as first-touch tags for the visit
 * (apps/web/src/observability/visit-source.ts), reports them on page views and
 * attaches them to donation events. See README "QR destination and tracking".
 */
export const DONATION_URL =
  'https://oliviasgarden.org/donate?utm_source=seed_card&utm_medium=print&utm_campaign=free_seeds';
/** Error correction M (15%): the print default. Black modules on white. */
export const QR_ERROR_CORRECTION = 'M';
export const QR_QUIET_ZONE_MODULES = 4;
/** Smallest module that scans reliably from a phone at arm's length: 0.4 mm. */
export const QR_MIN_MODULE_MM = 0.4;

/**
 * Approved copy, verbatim from #490 (typographic apostrophes throughout, as in
 * the approved mockup). The checks compare every data-copy element of the
 * rendered cards with these strings.
 */
export const COPY = {
  'front.brand': 'Olivia’s Garden Foundation',
  'front.headline': 'Thank you for growing with us.',
  // Owner's edit after review: "joy, beauty, and a little more kindness to your
  // world" became the line below, keeping "kindness" to echo the back headline.
  'front.message':
    'We’re so glad to share a piece of Olivia’s legacy with you. We hope these seeds bring joy, kindness, and plenty of tasty dishes to your table.',
  'front.signoff': 'With love, Olivia’s family',
  'back.headline': 'Help us keep kindness growing.',
  'back.message':
    'These seeds are a gift from our family to yours. Your donation helps us share that same gift with another family.',
  'back.cta': 'Scan to pay it forward.',
  // Added at the owner's request after review (#490 originally had no printed URL):
  // the bare domain, as a fallback for the QR code.
  'back.website': 'oliviasgarden.org',
  'back.social': 'Show us what you grow!',
  'back.instagram': '@oliviasgardentx',
  'back.facebook': 'Olivia’s Garden Foundation',
};
