// Types for where-okra-is-growing.mjs. Keep in sync with that file.

/** GET /okra/stats shape, plus the optional by_region aggregate (#425). */
export interface OkraStatsInput {
  total_pins?: unknown;
  country_count?: unknown;
  contributor_count?: unknown;
  seed_packets_sent?: unknown;
  /** Optional aggregate rows: {region, country, count}. */
  by_region?: unknown;
}

/** Public-pin shape accepted by the model. */
export interface OkraSubmissionInput {
  id?: unknown;
  contributor_name?: unknown;
  story_text?: unknown;
  privacy_mode?: unknown;
  display_lat?: unknown;
  display_lng?: unknown;
  country?: unknown;
  photo_urls?: unknown;
  status?: unknown;
}

export interface WhereOkraIsGrowingHeadline {
  gardens: number;
  countries: number;
  regions: number;
  seedPacketsMailed: number;
  photosShared: number;
}

export interface WhereOkraIsGrowingRegionRow {
  region: string;
  country: string | null;
  count: number;
}

export interface WhereOkraIsGrowingStory {
  name: string;
  story: string;
  photoUrl: string;
  /** Country, or null. Never finer than country. */
  regionLabel: string | null;
}

export interface WhereOkraIsGrowingLinks {
  map: string;
  seedRequest: string;
}

export interface WhereOkraIsGrowingModel {
  path: string;
  title: string;
  asOf: string;
  headline: WhereOkraIsGrowingHeadline;
  byRegion: WhereOkraIsGrowingRegionRow[];
  stories: WhereOkraIsGrowingStory[];
  links: WhereOkraIsGrowingLinks;
  jsonLd: Array<Record<string, unknown>>;
  fallbackHtml: string;
}

export interface BuildWhereOkraIsGrowingInput {
  stats?: OkraStatsInput | null;
  submissions?: OkraSubmissionInput[] | null;
  asOf?: string;
  siteUrl?: string;
}

export const WHERE_OKRA_IS_GROWING_PATH: string;
export const WHERE_OKRA_IS_GROWING_TITLE: string;

export function whereOkraIsGrowingJsonLdId(block: Record<string, unknown>, index: number): string;
export function buildWhereOkraIsGrowing(input?: BuildWhereOkraIsGrowingInput): WhereOkraIsGrowingModel;
