import { useEffect, useState, type FormEvent } from 'react';
import { Button, Card, Checkbox, FormFeedback, Input, SectionHeading, Textarea } from '@olivias/ui';
import { getSiteAnnouncement, saveSiteAnnouncement, type SiteAnnouncement } from '../api';
import type { AdminSession } from '../auth/session';

export const MAX_MESSAGE_LENGTH = 280;

type FormState = {
  enabled: boolean;
  message: string;
  linkUrl: string;
  linkLabel: string;
};

function toForm(announcement: SiteAnnouncement): FormState {
  return {
    enabled: announcement.enabled,
    message: announcement.message,
    linkUrl: announcement.link_url ?? '',
    linkLabel: announcement.link_label ?? '',
  };
}

function savedText(announcement: SiteAnnouncement): string {
  const when = announcement.updated_at ? new Date(announcement.updated_at).toLocaleString() : 'just now';
  return announcement.enabled
    ? `Saved ${when}. The announcement is showing across the public site; visitors see it within a few minutes.`
    : `Saved ${when}. The announcement is off; visitors stop seeing it within a few minutes.`;
}

/**
 * One announcement shown at the top of every page of the public foundation
 * site, until it is switched off. It is separate from the seed waitlist: either
 * can be on without the other.
 */
export function SiteAnnouncementEditor({ session }: { session: AdminSession }) {
  const [form, setForm] = useState<FormState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    getSiteAnnouncement(session.accessToken)
      .then((announcement) => {
        if (active) setForm(toForm(announcement));
      })
      .catch((err: Error) => {
        if (active) setLoadError(err.message || 'Unable to load the site announcement.');
      });
    return () => {
      active = false;
    };
  }, [session.accessToken]);

  const update = (patch: Partial<FormState>) => {
    setForm((current) => (current ? { ...current, ...patch } : current));
    setSaved(null);
    setSaveError(null);
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!form) return;

    const message = form.message.trim();
    const linkUrl = form.linkUrl.trim();
    const linkLabel = form.linkLabel.trim();
    if (form.enabled && !message) {
      setSaveError('Write a message before showing the announcement.');
      return;
    }
    if (Boolean(linkUrl) !== Boolean(linkLabel)) {
      setSaveError('A link needs both an address and the text to show for it.');
      return;
    }

    setSaving(true);
    setSaveError(null);
    try {
      const result = await saveSiteAnnouncement(session.accessToken, {
        enabled: form.enabled,
        message,
        link_url: linkUrl || null,
        link_label: linkLabel || null,
      });
      setForm(toForm(result));
      setSaved(savedText(result));
    } catch (err) {
      setSaveError(err instanceof Error && err.message ? err.message : 'Unable to save the site announcement.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="admin-section" aria-label="Site announcement">
      <div className="admin-section__header">
        <SectionHeading
          title="Site announcement"
          body="A short message shown at the top of every page of the public site, such as a note that seed requests are taking longer than usual. It is separate from the seed waitlist."
        />
      </div>

      {loadError ? <FormFeedback tone="error">{loadError}</FormFeedback> : null}

      {!form && !loadError ? <p className="admin-muted">Loading the site announcement…</p> : null}

      {form ? (
        <Card>
          <form className="admin-site-announcement" onSubmit={(event) => void handleSubmit(event)}>
            <Checkbox
              label="Show this announcement on the public site"
              description="Visitors can close it; it comes back for them if you change the message."
              checked={form.enabled}
              onChange={(event) => update({ enabled: event.target.checked })}
            />
            <Textarea
              label="Message"
              rows={3}
              maxLength={MAX_MESSAGE_LENGTH}
              placeholder="We've been overwhelmed with seed requests. We'll get to every one, just a little slower than usual. Thank you for your patience."
              value={form.message}
              onChange={(event) => update({ message: event.target.value })}
            />
            <p className="admin-muted">{form.message.length} of {MAX_MESSAGE_LENGTH} characters</p>
            <div className="admin-impact-row__fields admin-impact-row__fields--two">
              <Input
                label="Link (optional)"
                placeholder="/okra or https://…"
                value={form.linkUrl}
                onChange={(event) => update({ linkUrl: event.target.value })}
              />
              <Input
                label="Link text (optional)"
                placeholder="Learn more"
                maxLength={40}
                value={form.linkLabel}
                onChange={(event) => update({ linkLabel: event.target.value })}
              />
            </div>
            {saveError ? <FormFeedback tone="error">{saveError}</FormFeedback> : null}
            {saved ? <FormFeedback tone="success">{saved}</FormFeedback> : null}
            <div className="admin-impact-save">
              <Button type="submit" disabled={saving}>
                {saving ? 'Saving…' : 'Save announcement'}
              </Button>
            </div>
          </form>
        </Card>
      ) : null}
    </section>
  );
}
