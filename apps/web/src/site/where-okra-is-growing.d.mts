// Types for where-okra-is-growing.mjs. Keep in sync with that file.

export interface OkraStatsInput {
  total_pins: number;
  country_count: number;
  contributor_count: number;
  seed_packets_sent: number;
  by_region?: Array<{ region: string; country: string | null; count: number }> | null;
}

export interface PublicPinInput {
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

export interface WhereOkraInputs {
  stats: OkraStatsInput;
  submissions: PublicPinInput[];
  asOf: string;
}

export interface WhereOkraHeadline {
  gardens: number;
  countries: number;
  regions: number;
  seedPacketsMailed: number;
  photosShared: number;
}

export interface WhereOkraModel {
  path: string;
  title: string;
  asOf: string;
  headline: WhereOkraHeadline;
  byRegion: Array<{ region: string; country: string | null; count: number }>;
  stories: Array<{ name: string; story: string; photoUrl: string; regionLabel: string | null }>;
  links: { map: string; seedRequest: string };
  jsonLd: Array<Record<string, unknown> & { '@type': string }>;
  fallbackHtml: string;
}

export const WHERE_OKRA_IS_GROWING_PATH: string;
export const WHERE_OKRA_IS_GROWING_TITLE: string;
export const WHERE_OKRA_IS_GROWING_DESCRIPTION: string;
export const HEADLINE_LABELS: Array<[keyof WhereOkraHeadline, string]>;

export function buildWhereOkraIsGrowing(input: WhereOkraInputs & { siteUrl: string }): WhereOkraModel;
export function whereOkraJsonLdBlocks(jsonLd: WhereOkraModel['jsonLd']): Array<{ id: string; data: Record<string, unknown> }>;
export function readLivePayload(statsBody: unknown, pinsBody: unknown): Pick<WhereOkraInputs, 'stats' | 'submissions'> | null;
export function toSnapshot(input: WhereOkraInputs): WhereOkraInputs;
