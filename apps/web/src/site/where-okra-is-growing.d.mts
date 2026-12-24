// Types for where-okra-is-growing.mjs. Keep in sync with that file.

export interface OkraStatsByRegionRow {
  region: string;
  country: string | null;
  count: number;
}

/** GET /okra/stats response shape, plus the optional by_region aggregate. */
export interface OkraStatsInput {
  total_pins?: number;
  country_count?: number;
  contributor_count?: number;
  seed_packets_sent?: number;
  by_region?: Array<{
    region?: string | null;
    country?: string | null;
    count?: number | string | null;
  }> | null;
}

/** Public-pin shape returned by GET /okra (data[] rows). */
export interface OkraSubmissionInput {
  id?: string;
  contributor_name?: string | null;
  story_text?: string | null;
  privacy_mode?: string;
  display_lat?: number | string | null;
  display_lng?: number | string | null;
  country?: string | null;
  photo_urls?: Array<string | null> | null;
  status?: string;
}

export interface WhereOkraHeadline {
  gardens: number;
  countries: number;
  regions: number;
  seedPacketsMailed: number;
  photosShared: number;
}

export interface WhereOkraRegionRow {
  region: string;
  country: string | null;
  count: number;
}

export interface WhereOkraStory {
  name: string;
  story: string;
  photoUrl: string;
  regionLabel: string | null;
}

export interface WhereOkraLinks {
  map: string;
  seedRequest: string;
}

export interface WhereOkraModel {
  path: string;
  title: string;
  asOf: string;
  headline: WhereOkraHeadline;
  byRegion: WhereOkraRegionRow[];
  stories: WhereOkraStory[];
  links: WhereOkraLinks;
  jsonLd: Array<Record<string, unknown>>;
  fallbackHtml: string;
}

export interface WhereOkraJsonLdBlock {
  id: string;
  data: Record<string, unknown>;
}

export const WHERE_OKRA_IS_GROWING_PATH: string;

export function buildWhereOkraIsGrowing(input?: {
  stats?: OkraStatsInput | null;
  submissions?: OkraSubmissionInput[] | null;
  asOf?: string;
  siteUrl?: string;
}): WhereOkraModel;

export function whereOkraJsonLdId(block: Record<string, unknown> | null | undefined, index: number): string;
export function whereOkraJsonLdBlocks(model: WhereOkraModel | null | undefined): WhereOkraJsonLdBlock[];
