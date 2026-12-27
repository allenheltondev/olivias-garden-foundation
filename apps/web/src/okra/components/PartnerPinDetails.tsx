import { PARTNER_TYPES, partnerLink, partnerPlace, type PublicPartner } from '../../site/partners';
import { PartnerBadge } from './PartnerBadge';
import './PartnerPinDetails.css';

/** What a partner pin opens: only what the partner approved for the map. */
export function PartnerPinDetails({ partner, classPrefix }: {
  partner: PublicPartner;
  classPrefix: 'pin-popup' | 'bottom-sheet';
}) {
  const place = partnerPlace(partner);
  const link = partnerLink(partner.websiteUrl);
  return (
    <div className={`${classPrefix}-body partner-pin`}>
      <PartnerBadge type={partner.type} className="partner-pin__badge" />
      <div className="partner-pin__copy">
        <p className={`${classPrefix}-contributor`}>{partner.name}</p>
        <p className={`${classPrefix}-locality`}>
          {[PARTNER_TYPES[partner.type].label, place].filter(Boolean).join(' · ')}
        </p>
        {partner.blurb ? <p className={`${classPrefix}-story`}>{partner.blurb}</p> : null}
        {link ? (
          <a className="partner-pin__link" href={link} target="_blank" rel="noopener noreferrer">
            Visit their website
          </a>
        ) : null}
      </div>
    </div>
  );
}
