import { Button, Card, FormFeedback, Input, Select, Textarea } from '@olivias/ui';
import { useEffect, useState, type FormEvent } from 'react';
import { trackEvent } from '../../observability/analytics';
import { PageHero, Section } from '../chrome';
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

const PARTNER_AUDIENCES = [
  {
    title: 'Extension and Master Gardener programs',
    body: 'Groups like Texas A&M AgriLife Extension and county Master Gardener associations already help Texans grow food with research-based guidance. We would love to point our growers to that expertise and help put it in more hands.',
  },
  {
    title: 'Colleges and universities',
    body: 'Agriculture, horticulture, and nutrition programs at Texas A&M and other schools could work with us on student service projects, growing guides, and helping new gardeners get started.',
  },
  {
    title: 'Nonprofits and food access groups',
    body: 'Food pantries, community gardens, and faith communities can become local sharing spots for free okra seeds, and can use the Good Roots garden planner to organize shared gardens.',
  },
  {
    title: 'Local businesses',
    body: 'Garden centers, feed stores, and other local businesses can grow okra for seed, give seed packets a home on their counter, or donate supplies that keep the garden going.',
  },
];

const SPONSOR_WAYS = [
  {
    title: 'Bulk growing',
    body: "Grow a plot of Clemson Spineless okra from Olivia's line and save the seed. Every plant you let go to seed becomes packets we can send out for free, so more people can grow her okra without the foundation having to grow it all.",
  },
  {
    title: 'Satellite sharing',
    body: 'Become a local sharing spot. We send you okra seed packets, and you hand them out to people in your community, at your pantry, plant sale, classroom, or front counter. It gets seeds into hands faster than the mail and saves postage.',
  },
];

const OTHER_WAYS = [
  'Share growing expertise for our guides and FAQ',
  'Donate seeds, tools, or supplies',
  'Plan future hands-on programs with us once we open the gate',
];

function PartnerInquiryForm() {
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
    && message.trim().length > 0;

  const clearFeedback = () => {
    if (feedback) setFeedback(null);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit || submitting) {
      setFeedback({
        type: 'error',
        message: 'Add your organization, your name, a valid email, and a short note before sending.',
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
          message: `Partnership inquiry\nOrganization: ${orgName.trim()}\nType: ${typeLabel}\n\n${message.trim()}`,
          referral: 'Partners page',
        }),
      });

      if (!response.ok) {
        throw new Error(`Submission failed (${response.status})`);
      }

      trackEvent('partner_inquiry_submitted', { partner_type: partnerType });
      setFeedback({
        type: 'success',
        message: "Thank you. We'll read this closely and get back to you by email.",
      });
      setOrgName('');
      setContactName('');
      setEmail('');
      setMessage('');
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
        <Select
          label="Type of organization"
          value={partnerType}
          onChange={(value) => { clearFeedback(); setPartnerType(value); }}
          options={PARTNER_TYPE_OPTIONS}
          required
        />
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
      <Button type="submit" disabled={!canSubmit} loading={submitting}>
        {submitting ? 'Sending...' : 'Start the conversation'}
      </Button>
      {feedback ? <FormFeedback tone={feedback.type}>{feedback.message}</FormFeedback> : null}
    </form>
  );
}

function PartnerGroup({ type, partners }: { type: PublicPartnerType; partners: PublicPartner[] }) {
  const { label, plural } = PARTNER_TYPES[type];
  const headingId = `partners-${type}`;
  return (
    <section className="partners-group" aria-labelledby={headingId}>
      <h3 id={headingId}>{plural}</h3>
      <ul className="partners-list">
        {partners.map((partner) => {
          const place = partnerPlace(partner);
          const link = partnerLink(partner.websiteUrl);
          return (
            <li key={partner.id} className="partners-audience partners-list__item">
              <h4>{partner.name}</h4>
              <p className="partners-list__meta">
                <span className="partners-list__type">{label}</span>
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
    </section>
  );
}

/** Seed donors are thanked on their own: giving seed is not the same as partnering. */
function CurrentPartners({ partners }: { partners: PublicPartner[] }) {
  const types = (Object.keys(PARTNER_TYPES) as PublicPartnerType[]).filter((type) => type !== 'seed_donor');
  const groups = types
    .map((type) => ({ type, members: partners.filter((partner) => partner.type === type) }))
    .filter(({ members }) => members.length > 0);
  const donors = partners.filter((partner) => partner.type === 'seed_donor');
  return (
    <>
      {groups.length > 0 ? (
        <Section title="Our partners" intro="Organizations growing alongside us.">
          {groups.map(({ type, members }) => <PartnerGroup key={type} type={type} partners={members} />)}
        </Section>
      ) : null}
      {donors.length > 0 ? (
        <Section title="With thanks for donated seed" intro="These organizations gave seed for us to share.">
          <PartnerGroup type="seed_donor" partners={donors} />
        </Section>
      ) : null}
    </>
  );
}

export function PartnersPage({ onNavigate }: { onNavigate?: (path: string) => void } = {}) {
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
      <PageHero
        title="Partner with us"
        titleClassName="partners-hero__title"
        body={"We're a young, family-run foundation, and we'd like to grow alongside organizations that share the work of helping people grow their own food."
          + (partners?.length === 0 ? " We don't have any partners yet. You could be the first." : '')}
        aside={(
          <div className="page-photo partners-hero__photo">
            <ResponsiveImage
              src="/images/partners/okra-seed-pile.jpg"
              alt="A pile of hundreds of saved okra seeds on cream linen."
              sizes="(max-width: 900px) 100vw, 28rem"
              loading="eager"
              fetchPriority="high"
            />
          </div>
        )}
      />

      {partners?.length ? <CurrentPartners partners={partners} /> : null}

      <Section
        title="Who we'd love to work with"
        intro="If your organization helps people grow, cook, or share food, there's probably a way to work together."
      >
        <div className="partners-audiences">
          {PARTNER_AUDIENCES.map((audience) => (
            <article key={audience.title} className="partners-audience">
              <h3>{audience.title}</h3>
              <p>{audience.body}</p>
            </article>
          ))}
        </div>
      </Section>

      <Section
        title="Ways to sponsor"
        intro="The best way to help right now is to help Olivia's okra spread. There's no formal program or tier list yet, and we're open to ideas we haven't thought of."
      >
        <div className="partners-sponsor-ways">
          {SPONSOR_WAYS.map((way) => (
            <article key={way.title} className="partners-audience partners-sponsor-way">
              <h3>{way.title}</h3>
              <p>{way.body}</p>
            </article>
          ))}
        </div>
        <p className="page-text partners-sponsor-link">
          Want to fund free seed packets directly? Individuals and businesses can{' '}
          <a
            href="/sponsor-seeds"
            onClick={(event) => {
              if (!onNavigate) return;
              event.preventDefault();
              onNavigate('/sponsor-seeds');
            }}
          >
            sponsor free seeds
          </a>
          .
        </p>
        <h3 className="partners-other-ways__title">Other ways to help</h3>
        <ul className="site-list partners-ways">
          {OTHER_WAYS.map((way) => <li key={way}>{way}</li>)}
        </ul>
      </Section>

      <Section title="Start a conversation" className="partners-contact-section">
        <div className="partners-contact">
          <Card title="Tell us about your organization" className="partners-contact__form">
            <PartnerInquiryForm />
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
  );
}
