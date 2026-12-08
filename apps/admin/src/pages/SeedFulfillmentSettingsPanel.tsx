import { useEffect, useState, type FormEvent } from 'react';
import { Button, Card, FormFeedback } from '@olivias/ui';
import {
  getSeedFulfillmentSettings,
  updateSeedFulfillmentSettings,
  type SeedFulfillmentSettings,
  type SeedFulfillmentSettingsResponse,
} from '../api';

export interface SeedFulfillmentSettingsPanelProps {
  accessToken: string;
  /** Called after a save that changed something, so the report can reload. */
  onSaved?: () => void;
}

interface FormState {
  postage: string;
  packaging: string;
  budget: string;
  timeZone: string;
  thresholds: string;
  waitlistEnabled: boolean;
  note: string;
}

function dollars(cents: number | null): string {
  return cents === null ? '' : (cents / 100).toFixed(2);
}

/** "0.82" → 82. Null for anything that isn't a nonnegative amount with at most two decimals. */
export function parseDollarsToCents(value: string): number | null {
  const trimmed = value.trim().replace(/^\$/, '');
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return null;
  const [whole, fraction = ''] = trimmed.split('.');
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}

function toForm(settings: SeedFulfillmentSettings): FormState {
  return {
    postage: dollars(settings.postageCents),
    packaging: dollars(settings.packagingCents),
    budget: dollars(settings.monthlyBudgetCents),
    timeZone: settings.budgetTimeZone,
    thresholds: settings.alertThresholdsPercent.join(', '),
    waitlistEnabled: settings.waitlistEnabled,
    note: '',
  };
}

const FIELD_LABELS: Record<string, string> = {
  postageCents: 'postage',
  packagingCents: 'packaging',
  monthlyBudgetCents: 'budget',
  budgetTimeZone: 'time zone',
  alertThresholdsPercent: 'alert thresholds',
  waitlistEnabled: 'waitlist',
};

function describeChange(version: SeedFulfillmentSettings): string {
  if (version.version === 0) return 'Built-in defaults';
  const fields = version.changedFields.map((field) => FIELD_LABELS[field] ?? field).join(', ');
  const who = version.changedByEmail ?? 'an admin';
  const when = version.changedAt ? new Date(version.changedAt).toLocaleString() : '';
  return `${when} · ${who} changed ${fields || 'settings'}${version.note ? ` — ${version.note}` : ''}`;
}

/**
 * Packet cost, monthly budget, alert thresholds and the waitlist switch
 * (#455). Every save is a new version; earlier estimates keep the version
 * they were made under.
 */
export function SeedFulfillmentSettingsPanel({ accessToken, onSaved }: SeedFulfillmentSettingsPanelProps) {
  const [data, setData] = useState<SeedFulfillmentSettingsResponse | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setLoadError(null);
    void getSeedFulfillmentSettings(accessToken)
      .then((response) => {
        if (!active) return;
        setData(response);
        setForm(toForm(response.settings));
      })
      .catch((err: unknown) => {
        if (active) setLoadError(err instanceof Error ? err.message : 'Unable to load fulfillment settings.');
      });
    return () => { active = false; };
  }, [accessToken, attempt]);

  const update = <K extends keyof FormState>(key: K, value: FormState[K]) => {
    setForm((prev) => (prev ? { ...prev, [key]: value } : prev));
    setSaved(null);
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!form || !data) return;
    setSaveError(null);
    setSaved(null);
    const postage = parseDollarsToCents(form.postage);
    const packaging = parseDollarsToCents(form.packaging);
    const budget = form.budget.trim() === '' ? null : parseDollarsToCents(form.budget);
    const thresholds = form.thresholds.split(',').map((part) => part.trim()).filter(Boolean).map(Number);
    if (postage === null || packaging === null) {
      setSaveError('Postage and packaging must be amounts like 0.82 (zero or more).');
      return;
    }
    if (form.budget.trim() !== '' && budget === null) {
      setSaveError('The monthly budget must be an amount like 150.00, or empty for no budget.');
      return;
    }
    if (thresholds.length === 0 || thresholds.some((value) => !Number.isInteger(value) || value < 1)) {
      setSaveError('Alert thresholds must be whole percentages, like 75, 90, 100.');
      return;
    }
    setSaving(true);
    try {
      const result = await updateSeedFulfillmentSettings(accessToken, {
        expected_version: data.settings.version,
        postage_cents: postage,
        packaging_cents: packaging,
        monthly_budget_cents: budget,
        budget_time_zone: form.timeZone.trim(),
        alert_thresholds_percent: thresholds,
        waitlist_enabled: form.waitlistEnabled,
        ...(form.note.trim() ? { note: form.note.trim() } : {}),
      });
      setSaved(result.changed ? `Saved as version ${result.settings.version}.` : 'Nothing changed.');
      setAttempt((value) => value + 1);
      if (result.changed) onSaved?.();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Unable to save fulfillment settings.');
    } finally {
      setSaving(false);
    }
  };

  if (loadError) {
    return (
      <Card className="admin-finance__chart-card">
        <FormFeedback tone="error">{loadError}</FormFeedback>
        <Button variant="secondary" size="sm" onClick={() => setAttempt((value) => value + 1)}>Try again</Button>
      </Card>
    );
  }
  if (!form || !data) {
    return <Card className="admin-finance__chart-card"><p role="status">Loading fulfillment settings…</p></Card>;
  }

  const waitlistChanged = form.waitlistEnabled !== data.settings.waitlistEnabled;

  return (
    <Card className="admin-finance__chart-card">
      <form className="admin-fulfillment-settings" onSubmit={(event) => void handleSubmit(event)} aria-labelledby="admin-fulfillment-settings-title">
        <h3 className="admin-pif__table-title" id="admin-fulfillment-settings-title">Costs, budget and waitlist</h3>
        <p className="admin-pif__note">
          The packet cost is an estimate (postage plus envelope), not an accounting figure: check real postage and
          machinability separately. Changes apply from now on; packets already sent keep the estimate they were sent under.
        </p>
        <div className="admin-fulfillment-settings__grid">
          <label>
            Postage per packet ($)
            <input inputMode="decimal" value={form.postage} onChange={(e) => update('postage', e.target.value)} required />
          </label>
          <label>
            Envelope and packaging ($)
            <input inputMode="decimal" value={form.packaging} onChange={(e) => update('packaging', e.target.value)} required />
          </label>
          <label>
            Monthly mailing budget ($)
            <input inputMode="decimal" value={form.budget} placeholder="No budget" onChange={(e) => update('budget', e.target.value)} />
          </label>
          <label>
            Budget time zone
            <input value={form.timeZone} onChange={(e) => update('timeZone', e.target.value)} required />
          </label>
          <label>
            Alert at (% of budget)
            <input value={form.thresholds} onChange={(e) => update('thresholds', e.target.value)} required />
          </label>
          <label>
            Note for the change log
            <input value={form.note} maxLength={500} onChange={(e) => update('note', e.target.value)} />
          </label>
        </div>
        <label className="admin-fulfillment-settings__toggle">
          <input
            type="checkbox"
            checked={form.waitlistEnabled}
            onChange={(e) => update('waitlistEnabled', e.target.checked)}
          />
          Put new mailed requests on a waitlist
        </label>
        <p className="admin-pif__note">
          {waitlistChanged && form.waitlistEnabled
            ? 'When saved, new mailed requests join the waitlist and requesters are told it may take longer. Open requests are not affected.'
            : waitlistChanged
              ? 'When saved, new requests go straight to the open queue again. Everyone already on the waitlist stays in line until you release them.'
              : 'Off by default. Budget alerts never turn it on or block requests; only this switch does. There is no daily cap.'}
        </p>
        {saveError ? <FormFeedback tone="error">{saveError}</FormFeedback> : null}
        {saved ? <FormFeedback tone="success">{saved}</FormFeedback> : null}
        <Button type="submit" loading={saving} disabled={saving}>Save settings</Button>
      </form>
      <details className="admin-fulfillment-settings__history">
        <summary>Change history ({data.history.length - 1})</summary>
        <ol>
          {data.history.map((version) => (
            <li key={version.version}>
              v{version.version}: {describeChange(version)} · ${(version.costPerPacketCents / 100).toFixed(2)} a packet,{' '}
              {version.monthlyBudgetCents === null ? 'no budget' : `$${(version.monthlyBudgetCents / 100).toFixed(2)} budget`}
              {version.waitlistEnabled ? ', waitlist on' : ''}
            </li>
          ))}
        </ol>
      </details>
    </Card>
  );
}
