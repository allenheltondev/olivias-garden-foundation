// Types for where-okra-is-growing.mjs.

export const WHERE_OKRA_IS_GROWING_PATH: string;

export interface RegionCount {
  region: string;
  country: string | null;
  count: number;
}

export interface WhereOkraStats {
  total_pins?: number;
  country_count?: number;
  contributor_count?: number;
  seed_packets_sent?: number;
  by_region?: { region: string; country?: string | null; count: number }[] | null;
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
  headline: {
    gardens: number;
    countries: number;
    regions: number;
    seedPacketsMailed: number;
    photosShared: number;
  };
  byRegion: RegionCount[];
  stories: WhereOkraStory[];
  links: { map: string; seedRequest: string };
  jsonLd: Record<string, unknown>[];
  fallbackHtml: string;
}

export function buildWhereOkraIsGrowing(input: {
  stats?: WhereOkraStats | null;
  submissions?: WhereOkraSubmission[] | null;
  asOf: string;
  siteUrl: string;
}): WhereOkraModel;
