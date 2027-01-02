import { Button, Card, FormFeedback, Input, Select, Textarea } from '@olivias/ui';
import { useEffect, useState, type ReactNode, type FormEvent } from 'react';
import { trackEvent } from '../../observability/analytics';
import { Section } from '../chrome';
import { PARTNER_TYPES, fetchPartners, partnerLink, partnerPlace, type PublicPartner, type PublicPartnerType } from '../partners';
import { foundationOrganization } from '../organization';
import { ResponsiveImage } from '../responsive-images';
import { webApiBase } from '../routes';

const CONTACT_EMAIL = foundationOrganization.contactEmail;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// The contact API caps `message` at 4,000 characters, and the organization and
// type are folded into it as a short header (at most ~280 characters with
// these limits). Keeping the note itself to 3,500 leaves headroom. Name and
// email match the API's own field limits.
const ORG_NAME_MAX = 200;
const CONTACT_NAME_MAX = 200;
const EMAIL_MAX = 320;
const MESSAGE_MAX = 3500;

const PARTNER_TYPE_OPTIONS = [
  { value: 'extension', label: 'Extension or Master Gardener program' },
  { value: 'college', label: 'College or university' },
  { value: 'nonprofit', label: 'Nonprofit or food access group' },
  { value: 'school', label: 'School or youth program' },
  { value: 'business', label: 'Local business' },
  { value: 'other', label: 'Something else' },
];

function PartnerInquiryForm({ grower = false, interest = '' }) {
  const [location, setLocation] = useState('');
  const [plants, setPlants] = useState('');
  const validCount = Number.isInteger(Number(plants)) && Number(plants) >= 5 && Number(plants) <= 20;
  const [orgName, setOrgName] = useState('');
  const [partnerType, setPartnerType] = useState('extension');
  const [contactName, setContactName] = useState('');
  const [email, setEmail] = useState('');
  const [message, setMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const canSubmit =
    orgName.trim().length > 0
    && contactName.trim().length > 0
    && EMAIL_PATTERN.test(email.trim())
    && (grower ? location.trim().length > 0 && validCount : message.trim().length > 0);

  const clearFeedback = () => {
    if (feedback) setFeedback(null);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit || submitting) {
      setFeedback({
        type: 'error',
        message: grower ? 'Complete the contact fields and enter 5 to 20 extra plants.' : 'Add your organization, your name, a valid email, and a short note before sending.',
      });
      return;
    }

    setSubmitting(true);
    setFeedback(null);

    const typeLabel = PARTNER_TYPE_OPTIONS.find((option) => option.value === partnerType)?.label ?? partnerType;

    try {
      // Partnership notes go through the existing general inquiry flow, so
      // they land in the same inbox and admin activity as contact messages.
      const response = await fetch(`${webApiBase}/contact`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          kind: 'general_inquiry',
          contactName: contactName.trim(),
          email: email.trim(),
          message: grower
            ? `Satellite grower inquiry\nOrganization: ${orgName.trim()}\nLocation: ${location.trim()}\nExtra plants: ${plants}`
            : `Partnership inquiry${interest ? ' — ' + interest : ''}\nOrganization: ${orgName.trim()}\nType: ${typeLabel}\n\n${message.trim()}`,
          referral: grower ? 'Satellite growers' : 'Partners page',
        }),
      });

      if (!response.ok) {
        throw new Error(`Submission failed (${response.status})`);
      }

      trackEvent('partner_inquiry_submitted', { partner_type: grower ? 'satellite_grower' : partnerType });
      setFeedback({
        type: 'success',
        message: "Thank you. We'll read this closely and get back to you by email.",
      });
      setOrgName('');
      setContactName('');
      setEmail('');
      setMessage('');
      setLocation('');
      setPlants('');
    } catch {
      setFeedback({
        type: 'error',
        message: `We couldn't send your note. Please try again or email ${CONTACT_EMAIL} directly.`,
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form className="contact-form partners-form" onSubmit={handleSubmit} noValidate>
      <div className="partners-form__row">
        <Input
          label="Organization"
          value={orgName}
          onChange={(event) => { clearFeedback(); setOrgName(event.target.value); }}
          required
          maxLength={ORG_NAME_MAX}
          autoComplete="organization"
        />
        {grower ? (
          <Input label="City and state" required maxLength={150} value={location}
            onChange={(event) => { clearFeedback(); setLocation(event.target.value); }} />
        ) : <Select
          label="Type of organization"
          value={partnerType}
          onChange={(value) => { clearFeedback(); setPartnerType(value); }}
          options={PARTNER_TYPE_OPTIONS}
          required
        />}
      </div>
      <div className="partners-form__row">
        <Input
          label="Your name"
          value={contactName}
          onChange={(event) => { clearFeedback(); setContactName(event.target.value); }}
          required
          maxLength={CONTACT_NAME_MAX}
          autoComplete="name"
        />
        <Input
          type="email"
          label="Email"
          value={email}
          onChange={(event) => { clearFeedback(); setEmail(event.target.value); }}
          required
          maxLength={EMAIL_MAX}
          autoComplete="email"
        />
      </div>
      {grower ? (
        <Input label="Extra plants for seed saving (5–20)" type="number" min={5} max={20}
          required value={plants} onChange={(event) => { clearFeedback(); setPlants(event.target.value); }} />
      ) : <>
      <Textarea
        label="What do you have in mind?"
        rows={5}
        value={message}
        onChange={(event) => { clearFeedback(); setMessage(event.target.value.slice(0, MESSAGE_MAX)); }}
        required
        maxLength={MESSAGE_MAX}
        aria-describedby="partners-message-count"
      />
      <p id="partners-message-count" className="partners-form__count" aria-live="polite">
        {message.length.toLocaleString('en-US')} / {MESSAGE_MAX.toLocaleString('en-US')} characters
      </p>
      </>}
      <Button type="submit" disabled={!canSubmit} loading={submitting}>
        {submitting ? 'Sending...' : grower ? 'Send grower inquiry' : 'Start the conversation'}
      </Button>
      {feedback ? <FormFeedback tone={feedback.type}>{feedback.message}</FormFeedback> : null}
    </form>
  );
}

function PartnerList({ partners }: { partners: PublicPartner[] }) {
  return (
    <ul className="partners-list">
      {partners.map((partner) => {
        const place = partnerPlace(partner);
        const link = partnerLink(partner.websiteUrl);
        return (
          <li key={partner.id} className="partners-audience partners-list__item">
            <h3>{partner.name}</h3>
            <p className="partners-list__meta">
              <span className="partners-list__type">{PARTNER_TYPES[partner.type].label}</span>
              {place ? <span>{place}</span> : null}
            </p>
            {partner.blurb ? <p>{partner.blurb}</p> : null}
            {link ? (
              <p>
                <a href={link} target="_blank" rel="noopener noreferrer">
                  Visit {partner.name}&rsquo;s website
                </a>
              </p>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

function CurrentPartners({ partners }: { partners: PublicPartner[] }) {
  // One grid with each type together. The card says the type, so a type with
  // one partner does not leave a heading over a half-empty row.
  const members = (Object.keys(PARTNER_TYPES) as PublicPartnerType[]).filter((type) => type !== 'seed_donor')
    .flatMap((type) => partners.filter((partner) => partner.type === type));
  const donors = partners.filter((partner) => partner.type === 'seed_donor');
  return (
    <>
      {members.length > 0 ? (
        <Section title="Our partners" intro="Organizations growing alongside us.">
          <PartnerList partners={members} />
        </Section>
      ) : null}
      {donors.length > 0 ? (
        <Section title="With thanks for donated seed" intro="These organizations gave seed for us to share.">
          <PartnerList partners={donors} />
        </Section>
      ) : null}
    </>
  );
}

export function PartnersPage({ grower = false }) {
  return grower ? <Growers /> : <PartnerOverview />;
}

function PartnerHero({ title, photo, alt, children, grower }: {
  title: string;
  photo: string;
  alt: string;
  children: ReactNode;
  grower?: boolean;
}) {
  return (
    <div className="grower-intro">
      <div>
        <div className="partner-kicker">
          {grower ? <a href="/partners">← All partnerships</a> : 'Community partnerships'}
        </div>
        <h1>{title}</h1>
        {children}
      </div>
      <ResponsiveImage src={photo} alt={alt} sizes="(max-width: 799px) 100vw, 21rem" loading="eager" fetchPriority="high" />
    </div>
  );
}

function PartnerArt({ name }: { name: string }) {
  return <img className="partner-art" src={`/images/partners/${name}.webp`} alt="" width="100" height="100" />;
}

function PartnerOverview() {
  const [interest, setInterest] = useState('');
  // Undefined until we know, so the page never claims there are no partners by mistake.
  const [partners, setPartners] = useState<PublicPartner[]>();

  useEffect(() => {
    let active = true;
    fetchPartners()
      .then((items) => { if (active) setPartners(items); })
      .catch(() => {
        // The rest of the page still works without the list.
      });
    return () => { active = false; };
  }, []);

  return (
    <div className="partners-page">
      <PartnerHero title="Partner with us" photo="/images/partners/okra-seed-pile.jpg"
        alt="A pile of saved okra seeds on cream linen">
        <p>Help more people grow their own food. Your organization can grow Olivia’s okra, share free seed packets, or bring a garden project to your community.</p>
        <div className="grower-actions">
          <a href="#opportunities">Find your role</a>
          <a href="#inquiry" onClick={() => setInterest('')}>Start a conversation</a>
        </div>
      </PartnerHero>
      <div className="partner-paths" id="opportunities">
        <article>
          <PartnerArt name="okra" />
          <h2>Satellite grower</h2>
          <p>Grow extra okra and save seeds for next year’s free packets.</p>
          <a href="/partners/satellite-growers">Explore the grower program →</a>
        </article>
        <article>
          <PartnerArt name="packet" />
          <h2>Seed sharing partner</h2>
          <p>Hand out free packets at your pantry, school, or shop. We supply the seeds.</p>
          <a href="#inquiry" onClick={() => setInterest('Seed sharing')}>Request packets →</a>
        </article>
        <article>
          <PartnerArt name="basket" />
          <h2>Community partner</h2>
          <p>Teach a workshop, donate supplies, or <a href="/sponsor-seeds">sponsor free seeds</a>.</p>
          <a href="#inquiry" onClick={() => setInterest('Community partnership')}>Propose a project →</a>
        </article>
      </div>
      {partners?.length ? <CurrentPartners partners={partners} /> : null}
      <div id="inquiry" tabIndex={-1}>
      <Section title="Start a conversation" className="partners-contact-section">
        <div className="partners-contact">
          <Card title={interest || "Tell us about your organization"} className="partners-contact__form">
            <PartnerInquiryForm interest={interest} />
          </Card>
          <div className="partners-contact__aside">
            <p className="page-text">
              {foundationOrganization.legalName} is an IRS-recognized 501(c)(3) public charity
              (EIN {foundationOrganization.ein}) based in McKinney, Texas.
            </p>
            <p className="page-text">
              Prefer email? Write to{' '}
              <a href={`mailto:${CONTACT_EMAIL}?subject=Partnership`}>{CONTACT_EMAIL}</a>.
            </p>
          </div>
        </div>
      </Section>
      </div>
    </div>
  );
}

function Growers() {
  return (
    <div className="partners-page">
      <PartnerHero title="Become a satellite grower"
        photo="/images/okra/guides/saving-okra-seeds/dried-okra-pods-with-seeds.jpg"
        alt="Three dried okra pods ready for seed saving" grower>
          <p>Okra was Olivia’s favorite thing to grow. Her family saved the seeds, and now we share them for free. Your garden can help us fill more requests next season.</p>
          <p>We welcome community gardens, schools, farms, nonprofits, and other organizations across the U.S.</p>
          <div className="grower-actions">
            <a href="#grower-form">Tell us about your garden</a>
            <a href="/satellite-growers.pdf" download>Download the one-page PDF</a>
          </div>
      </PartnerHero>
      <dl className="grower-impact">
        <div><dt>First-year requests</dt><dd>5,500</dd></div>
        <div><dt>Requests filled</dt><dd>3,500</dd></div>
        <div><dt>Requests unfilled</dt><dd>2,000</dd></div>
      </dl>
      <p>We reached all 50 states, D.C., Puerto Rico, and seven countries worldwide before we ran out of seeds. <strong>Every 100 seeds you return can fill 10 more packets.</strong></p>
      <h2>A season in your garden</h2>
      <p>No participation fees. No minimum seed return. No obligation to renew.</p>
      <ol className="partner-paths">
        <li>
          <PartnerArt name="plant" />
          <h3>1. Plant 5–10 extra okra plants</h3>
          <p>We’ll mail 30–50 Clemson Spineless seeds based on your garden’s size. Grow some for yourselves and set aside at least five extra plants for seed saving, up to 20 if you have the space and time.</p>
        </li>
        <li>
          <PartnerArt name="seeds" />
          <h3>2. Enjoy the harvest</h3>
          <p>Pick tender pods as usual. Near season’s end, leave pods on the extra plants until they turn brown and dry. Then <a href="/okra/saving-okra-seeds">collect and dry the seeds</a>. We estimate 2,000–3,000 seeds per plant, but yields vary.</p>
        </li>
        <li>
          <PartnerArt name="mail" />
          <h3>3. Keep some and mail us the surplus</h3>
          <p>Save seeds for next year and for any local sharing. We’ll reimburse return postage. If your crop fails, you’re welcome back next year.</p>
        </li>
      </ol>
      <div className="partners-contact" id="grower-form" tabIndex={-1}>
        <Card title="Tell us about your garden">
          <PartnerInquiryForm grower />
          <p>Questions? <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a></p>
        </Card>
        <div>
          <h2>How we’ll thank you</h2>
          <p>Your garden gets a special pin on our <a href="/okra">okra map</a>, a partner listing, and a dedicated thank-you post on social media. You can also request a free garden sign.</p>
          <h2>Renewal and local sharing</h2>
          <p>At year’s end, we’ll email to ask if you’d like to grow again. When you renew, you can request branded packets for local sharing. Tell us how many packets you share and where they go so we can credit your garden online.</p>
        </div>
      </div>
    </div>
  );
}
