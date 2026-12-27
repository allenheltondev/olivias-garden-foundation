import type { PublicPartnerType } from '../../site/partners';
import { partnerBadgeSvg } from './partnerIcons';

/** Decorative: always shown next to words that say the same. */
export function PartnerBadge({ type, className }: { type?: PublicPartnerType; className?: string }) {
  // Static markup from partnerIcons.ts, shared with the Leaflet pins, which need a string.
  return <span className={className} aria-hidden="true" dangerouslySetInnerHTML={{ __html: partnerBadgeSvg(type) }} />;
}
