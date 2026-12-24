// Types for where-okra-is-growing.mjs.

export const WHERE_OKRA_IS_GROWING_PATH: '/okra/where-okra-is-growing';

export interface OkraRegionCount {
  region: string;
  country: string | null;
  count: number;
}

export interface OkraStatsInput {
  total_pins?: number;
  country_count?: number;
  contributor_count?: number;
  seed_packets_sent?: number;
  by_region?: OkraRegionCount[] | null;
}

export interface OkraSubmissionInput {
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

export interface WhereOkraIsGrowing {
  path: string;
  title: string;
  description: string;
  asOf: string;
  headline: {
    gardens: number;
    countries: number;
    regions: number;
    seedPacketsMailed: number;
    photosShared: number;
  };
  byRegion: { region: string; country: string; count: number }[];
  stories: { name: string; story: string; photoUrl: string; regionLabel: string | null }[];
  links: { map: string; seedRequest: string };
  jsonLd: Record<string, unknown>[];
  fallbackHtml: string;
}

export function escapeHtml(value: unknown): string;
export function buildWhereOkraIsGrowing(input: {
  stats?: OkraStatsInput | null;
  submissions?: OkraSubmissionInput[] | null;
  asOf: string;
  siteUrl: string;
}): WhereOkraIsGrowing;
