import { webApiBase } from './routes';

/** For-profit resource sharers have no public type: the API never returns them. */
export type PublicPartnerType =
  | 'satellite_grower'
  | 'community_garden'
  | 'school'
  | 'food_pantry'
  | 'animal_sanctuary'
  | 'seed_donor'
  | 'nonprofit';

export interface PublicPartner {
  id: string;
  type: PublicPartnerType;
  name: string;
  city: string | null;
  region: string | null;
  country: string | null;
  blurb: string | null;
  websiteUrl: string | null;
}

export interface PublicPartnerPin extends PublicPartner {
  lat: number;
  lng: number;
}

export const PARTNER_TYPES: Record<PublicPartnerType, { label: string; plural: string }> = {
  satellite_grower: { label: 'Satellite grower', plural: 'Satellite growers' },
  community_garden: { label: 'Community garden', plural: 'Community gardens' },
  school: { label: 'School', plural: 'Schools' },
  food_pantry: { label: 'Food pantry', plural: 'Food pantries' },
  animal_sanctuary: { label: 'Animal sanctuary', plural: 'Animal sanctuaries' },
  nonprofit: { label: 'Nonprofit', plural: 'Nonprofits' },
  seed_donor: { label: 'Seed donor', plural: 'Seed donors' },
};

export function partnerPlace({ city, region, country }: PublicPartner): string {
  const place = [city, region].filter(Boolean).join(', ');
  return country && country !== 'US' ? [place, country].filter(Boolean).join(', ') : place;
}

/** Only ever link to a web page, whatever the API sent. */
export function partnerLink(url: string | null): string | null {
  return url && /^https?:\/\//i.test(url) ? url : null;
}

async function readItems<T extends PublicPartner>(path: string): Promise<T[]> {
  const response = await fetch(`${webApiBase}${path}`);
  if (!response.ok) throw new Error(`Failed to load partners: ${response.status}`);
  const body = (await response.json()) as { items?: T[] };
  // A type added to the API before this site knows it has no icon or label yet.
  return (body.items ?? []).filter((partner) => Object.hasOwn(PARTNER_TYPES, partner.type));
}

export const fetchPartners = () => readItems<PublicPartner>('/partners');
export const fetchPartnerPins = () => readItems<PublicPartnerPin>('/partners/map');
