import { PARTNER_SOURCES, PARTNER_TYPES, type Partner, type PartnerAddress } from '../partners-api';
import type { Field, FieldValues } from './PartnerForm';

const addressFields = (prefix: string, title: string): Field[] => ([
  { name: `${prefix}.line1`, label: `${title}: street`, maxLength: 200 },
  { name: `${prefix}.line2`, label: `${title}: unit`, maxLength: 200 },
  { name: `${prefix}.city`, label: `${title}: city`, maxLength: 100 },
  { name: `${prefix}.region`, label: `${title}: state`, maxLength: 100, hint: 'Two letters in the US' },
  { name: `${prefix}.postalCode`, label: `${title}: ZIP`, maxLength: 20 },
  { name: `${prefix}.country`, label: `${title}: country code`, maxLength: 2, hint: 'Blank means US' },
] as Field[]).map((field) => ({ ...field, group: `${title} address` }));
const ADDRESSES = ['mailingAddress', 'gardenLocation'] as const;

export const RECORD_FIELDS: Field[] = [
  { name: 'orgName', label: 'Organization', required: true, maxLength: 200 },
  { name: 'primaryType', label: 'Type', kind: 'select', options: PARTNER_TYPES, required: true },
  { name: 'source', label: 'Inbound or outbound', kind: 'select', options: PARTNER_SOURCES, required: true, hint: 'Inbound: they contacted us first' },
    { name: 'contactName', label: 'Contact name', maxLength: 200 },
  { name: 'contactEmail', label: 'Contact email', kind: 'email', maxLength: 254 },
  { name: 'contactPhone', label: 'Contact phone', kind: 'tel', maxLength: 40 },
  { name: 'websiteUrl', label: 'Website', kind: 'url', maxLength: 500 },
  { name: 'notes', label: 'Private notes', kind: 'area', maxLength: 10000 },
  ...addressFields('mailingAddress', 'Mailing'),
  ...addressFields('gardenLocation', 'Garden'),
  { name: 'replySummary', label: 'What they said', kind: 'area', maxLength: 4000, group: 'Conversation and commitments' },
  { name: 'ourCommitments', label: 'What we said we would do', kind: 'area', maxLength: 4000, group: 'Conversation and commitments' },
  { name: 'theirCommitments', label: 'What they said they would do', kind: 'area', maxLength: 4000, group: 'Conversation and commitments' },
  { name: 'tags', label: 'They are also a', kind: 'checks', options: PARTNER_TYPES, group: 'More details' },
  { name: 'sourceDetail', label: 'How we connected', maxLength: 500, group: 'More details' },
  { name: 'socialUrls', label: 'Social links, one per line', kind: 'lines', group: 'More details' },
];

/** A partner as the form's flat values. */
export function recordValues(partner: Partner): FieldValues {
  const values: FieldValues = {};
  for (const { name } of RECORD_FIELDS) {
    const [key, part] = name.split('.') as [keyof Partner, keyof PartnerAddress | undefined];
    const value = part ? (partner[key] as PartnerAddress | null)?.[part] : partner[key];
    values[name] = (value ?? null) as FieldValues[string];
  }
  return values;
}

/** The changed form values as an API body. An address is always sent whole. */
export function recordBody(all: FieldValues, changed: FieldValues): Record<string, unknown> {
  const body: Record<string, unknown> = Object.fromEntries(Object.entries(changed).filter(([name]) => !name.includes('.')));
  for (const key of ADDRESSES) {
    if (!Object.keys(changed).some((name) => name.startsWith(`${key}.`))) continue;
    body[key] = Object.fromEntries(Object.entries(all).filter(([name]) => name.startsWith(`${key}.`))
      .map(([name, value]) => [name.slice(key.length + 1), value]));
  }
  return body;
}

/** A stored `YYYY-MM-DD` date, as people read it. */
export function showDate(date: string): string {
  return new Date(`${date}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}
