export const WHERE_OKRA_IS_GROWING_PATH: '/okra/where-okra-is-growing';

export interface OkraRegionCount {
  region: string;
  country: string | null;
  count: number;
}

export interface WhereOkraStats {
  total_pins?: number;
  country_count?: number;
  contributor_count?: number;
  seed_packets_sent?: number;
  by_region?: OkraRegionCount[] | null;
}

export interface WhereOkraSubmission {
  id?: string;
  contributor_name?: string | null;
  story_text?: string | null;
  privacy_mode?: string | null;
  display_lat?: number | string | null;
  display_lng?: number | string | null;
  country?: string | null;
  photo_urls?: string[] | null;
  status?: string;
}

export interface WhereOkraIsGrowingModel {
  path: string;
  title: string;
  asOf: string;
  headline: {
    gardens: number;
    countries: number;
    regions: number;
    seedPacketsDistributed: number;
    photosShared: number;
  };
  byRegion: OkraRegionCount[];
  stories: { name: string; story: string; photoUrl: string; regionLabel: string | null }[];
  links: { map: string; seedRequest: string };
  jsonLd: Record<string, unknown>[];
  fallbackHtml: string;
}

export function escapeHtml(value: unknown): string;
export function buildWhereOkraIsGrowing(input: {
  stats?: WhereOkraStats | null;
  submissions?: WhereOkraSubmission[] | null;
  asOf: string;
  siteUrl: string;
}): WhereOkraIsGrowingModel;
