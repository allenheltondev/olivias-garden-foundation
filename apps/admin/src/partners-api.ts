import { getAdminApiBaseUrl, requestJson } from './api';

export const PARTNER_TYPES = {
  satellite_grower: 'Satellite grower',
  community_garden: 'Community garden',
  school: 'School',
  food_pantry: 'Food pantry or food access',
  animal_sanctuary: 'Animal sanctuary',
  seed_donor: 'Seed donor',
  nonprofit: 'Nonprofit',
  for_profit_resource_sharer: 'For-profit resource sharer',
} as const;
export const PARTNER_STATUSES = {
  prospect: 'Prospect',
  contacted: 'Contacted',
  replied: 'Replied',
  pack_sent: 'Pack sent',
  listed: 'Listed',
  active_satellite: 'Active satellite',
  declined: 'Declined',
  paused: 'Paused',
  inactive: 'Inactive',
} as const;
export const PARTNER_SOURCES = { inbound: 'Inbound', outbound: 'Outbound', referral: 'Referral' } as const;
export const FOLLOW_UPS = {
  overdue: 'Overdue',
  due: 'Due today or overdue',
  this_week: 'Due this week',
  week: 'Overdue or due this week',
  scheduled: 'Has a date',
  none: 'No date',
} as const;

export type PartnerType = keyof typeof PARTNER_TYPES;
export type PartnerStatus = keyof typeof PARTNER_STATUSES;

export interface PartnerAddress {
  line1: string | null;
  line2: string | null;
  city: string | null;
  region: string | null;
  postalCode: string | null;
  country: string;
}

export interface PartnerSummary {
  id: string;
  orgName: string;
  contactName: string | null;
  contactEmail: string | null;
  primaryType: PartnerType;
  tags: PartnerType[];
  status: PartnerStatus;
  source: keyof typeof PARTNER_SOURCES;
  websiteUrl: string | null;
  city: string | null;
  region: string | null;
  followUpOn: string | null;
  followUpOwner: string | null;
  followUpOverdue?: boolean;
  lastContactedOn: string | null;
  onPartnersPage: boolean;
  onMap: boolean;
}

export interface PartnerOutreach {
  id: string;
  occurredOn: string;
  channel: 'email' | 'call' | 'in_person';
  direction: 'inbound' | 'outbound';
  summary: string;
  nextStep: string | null;
}

export interface PackItem {
  crop: string;
  variety: string | null;
  quantity: number;
  source: 'harvested' | 'donated';
}

export interface PartnerPack {
  id: string;
  sentOn: string;
  carrier: string | null;
  tracking: string | null;
  contents: PackItem[];
  extraPackets: number | null;
  cards: string[];
}

export interface SatelliteCommitment {
  season: number;
  status: 'asked' | 'agreed' | 'declined' | 'active' | 'completed';
  plantsCommitted: number | null;
  variety: string | null;
  expectedReturn: string | null;
  returnMethod: string | null;
  returnedOn: string | null;
  quantityReceived: string | null;
  qualityNotes: string | null;
  isolationNotes: string | null;
}

export interface PublicProfile {
  partnersPage: boolean;
  map: boolean;
  showBeforeListed: boolean;
  name: string | null;
  city: string | null;
  region: string | null;
  country: string | null;
  blurb: string | null;
  websiteUrl: string | null;
  mapPrecision: 'city' | 'exact' | null;
  lat: number | null;
  lng: number | null;
  grantedOn: string | null;
  grantedBy: string | null;
}

export interface Partner extends PartnerSummary {
  contactPhone: string | null;
  mailingAddress: PartnerAddress | null;
  gardenLocation: PartnerAddress | null;
  socialUrls: string[];
  sourceDetail: string | null;
  notes: string | null;
  replySummary: string | null;
  ourCommitments: string | null;
  theirCommitments: string | null;
  sign: Record<string, string | boolean | null>;
  listing: Record<string, string | boolean | null>;
  publicProfile: PublicProfile;
  outreach: PartnerOutreach[];
  statusHistory: Array<{ from: PartnerStatus | null; to: PartnerStatus; note: string | null; channel: 'admin' | 'mcp'; changedAt: string }>;
  packs: PartnerPack[];
  commitments: SatelliteCommitment[];
}

export interface PartnerReport {
  total: number;
  packsSent: number;
  signsPosted: number;
  listingsVerifiedBothWays: number;
  activeSatelliteGrowers: number;
  followUpsOverdue: number;
  followUpsDueThisWeek: number;
  byStatus: Record<PartnerStatus, number>;
  byType: Record<PartnerType, number>;
}

export interface PartnerResult {
  partner: Partner;
  duplicates?: Array<{ id: string; orgName: string; matchedOn: 'name' | 'email' | 'domain' }>;
}

const url = (path = '') => `${getAdminApiBaseUrl()}/admin/partners${path}`;

export const listPartners = (token: string, query: URLSearchParams) =>
  requestJson<{ partners: PartnerSummary[]; total: number }>(`${url()}?${query}`, token);
export const getPartnerReport = (token: string) => requestJson<PartnerReport>(url('/report'), token);
export const exportPartners = (token: string, query: URLSearchParams) =>
  requestJson<{ filename: string; csv: string; count: number }>(`${url('/export')}?${query}`, token);
export const getPartner = (token: string, id: string) => requestJson<PartnerResult>(url(`/${id}`), token);
export const createPartner = (token: string, body: object) =>
  requestJson<PartnerResult>(url(), token, { method: 'POST', body: JSON.stringify(body) });
export const updatePartner = (token: string, id: string, body: object) =>
  requestJson<PartnerResult>(url(`/${id}`), token, { method: 'PUT', body: JSON.stringify(body) });
export const setPartnerStatus = (token: string, id: string, body: object) =>
  requestJson<PartnerResult>(url(`/${id}/status`), token, { method: 'POST', body: JSON.stringify(body) });

/** A part of the record with its own route, e.g. `sign` or `packs/<uuid>`. */
export const savePartnerPart = (token: string, id: string, part: string, body: object) =>
  requestJson<PartnerResult>(url(`/${id}/${part}`), token, { method: 'PUT', body: JSON.stringify(body) });
