// Types for where-okra-is-growing.mjs. Keep in sync with that file.

/** A row of the optional `by_region` field on GET /okra/stats. */
export interface RegionCount {
  region: string;
  country: string | null;
  count: number;
}

/** The GET /okra/stats response. */
export interface WhereOkraStats {
  total_pins: number;
  country_count: number;
  contributor_count: number;
  seed_packets_sent: number;
  by_region?: RegionCount[] | null;
}

/** A public pin from GET /okra. Only these fields are read. */
export interface WhereOkraSubmission {
  id: string;
  contributor_name?: string | null;
  story_text?: string | null;
  privacy_mode?: string;
  display_lat?: number | null;
  display_lng?: number | null;
  country?: string | null;
  photo_urls?: string[];
  status?: string;
}

export interface WhereOkraHeadline {
  gardens: number;
  countries: number;
  regions: number;
  seedPacketsMailed: number;
  photosShared: number;
}

export interface WhereOkraStory {
  name: string;
  story: string;
  photoUrl: string;
  regionLabel: string | null;
}

export interface WhereOkraModel {
  path: string;
  title: string;
  asOf: string;
  headline: WhereOkraHeadline;
  byRegion: RegionCount[];
  stories: WhereOkraStory[];
  links: { map: string; seedRequest: string };
  jsonLd: Array<Record<string, unknown> & { '@type': string }>;
  fallbackHtml: string;
}

export const WHERE_OKRA_IS_GROWING_PATH: string;
export const WHERE_OKRA_IS_GROWING_TITLE: string;
export const WHERE_OKRA_IS_GROWING_DESCRIPTION: string;
export const WHERE_OKRA_IS_GROWING_INTRO: string;
export const SEED_REQUEST_HREF: string;
export const REGION_NOTE: string;

export function redactEmails(text: string): string;
export function isCountedSubmission(submission: WhereOkraSubmission | null | undefined): boolean;
export function headlineItems(headline: WhereOkraHeadline): Array<{ label: string; value: number }>;
export function formatCount(value: number): string;
export function whereOkraJsonLdBlocks(model: WhereOkraModel): Array<{ id: string; data: Record<string, unknown> }>;
export function buildWhereOkraIsGrowing(input: {
  stats: WhereOkraStats | null | undefined;
  submissions: WhereOkraSubmission[] | null | undefined;
  asOf: string;
  siteUrl: string;
}): WhereOkraModel;
