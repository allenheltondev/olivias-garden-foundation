// Types for where-okra-is-growing.mjs. Keep in sync with that file.

export interface OkraStatsShape {
  total_pins?: number;
  country_count?: number;
  contributor_count?: number;
  seed_packets_sent?: number;
  by_region?: Array<{ region?: string; country?: string; count?: number }> | null;
}

export interface OkraSubmissionShape {
  id?: string;
  contributor_name?: string | null;
  story_text?: string | null;
  privacy_mode?: string;
  display_lat?: number | string | null;
  display_lng?: number | string | null;
  country?: string | null;
  photo_urls?: string[];
  status?: string;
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
  regionLabel: string | null;
}

export interface WhereOkraIsGrowingModel {
  path: string;
  title: string;
  asOf: string;
  headline: WhereOkraIsGrowingHeadline;
  byRegion: WhereOkraIsGrowingRegionRow[];
  stories: WhereOkraIsGrowingStory[];
  links: { map: string; seedRequest: string };
  jsonLd: Array<Record<string, unknown>>;
  fallbackHtml: string;
}

export const WHERE_OKRA_IS_GROWING_PATH: string;

export function buildWhereOkraIsGrowing(input: {
  stats: OkraStatsShape;
  submissions: OkraSubmissionShape[];
  asOf: string;
  siteUrl: string;
}): WhereOkraIsGrowingModel;
