import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Button } from '@olivias/ui';

export type FieldValue = string | number | boolean | string[] | null;
export type FieldValues = Record<string, FieldValue>;

export interface Field {
  name: string;
  label: string;
  /** `lines` is one entry per line; `checks` is any number of the options. */
  kind?: 'text' | 'email' | 'url' | 'tel' | 'date' | 'number' | 'area' | 'select' | 'checkbox' | 'checks' | 'lines';
  options?: Record<string, string>;
  required?: boolean;
  max?: string | number;
  min?: string | number;
  step?: string | number;
  maxLength?: number;
  hint?: string;
  /** Optional fields kept folded under this heading until opened. Never put a required field here. */
  group?: string;
  /** Shown only while these other fields have these values. */
  when?: Record<string, FieldValue>;
}

function readField(field: Field, data: FormData): FieldValue {
  if (field.kind === 'checkbox') return data.has(field.name);
  if (field.kind === 'checks') return data.getAll(field.name).map(String);
  const text = String(data.get(field.name) ?? '').trim();
  if (field.kind === 'lines') return text.split('\n').map((line) => line.trim()).filter(Boolean);
  if (!text) return null;
  return field.kind === 'number' ? Number(text) : text;
}

function Control({ field, value }: { field: Field; value: FieldValue | undefined }) {
  const { name, label, kind = 'text', options = {}, required, hint } = field;
  if (kind === 'checkbox') {
    return <label className="admin-checkbox admin-partner-form__wide">
      <input type="checkbox" name={name} defaultChecked={Boolean(value)} />{label}
    </label>;
  }
  if (kind === 'checks') {
    return <fieldset className="admin-partner-form__wide">
      <legend>{label}</legend>
      {Object.entries(options).map(([id, text]) => <label key={id} className="admin-checkbox">
        <input type="checkbox" name={name} value={id} defaultChecked={Array.isArray(value) && value.includes(id)} />{text}
      </label>)}
    </fieldset>;
  }
  const shared = { name, required, defaultValue: Array.isArray(value) ? value.join('\n') : String(value ?? '') };
  const wide = kind === 'area' || kind === 'lines';
  return <label className={wide ? 'admin-partner-form__wide' : undefined}>
    <span>{label}{required ? ' *' : ''}</span>
    {kind === 'select'
      ? <select {...shared}>
        {!required && <option value="">None</option>}
        {required && !shared.defaultValue && <option value="" disabled>Choose…</option>}
        {Object.entries(options).map(([id, text]) => <option key={id} value={id}>{text}</option>)}
      </select>
      : wide ? <textarea {...shared} rows={3} maxLength={field.maxLength} />
      : <input {...shared} type={kind} max={field.max} min={field.min} step={field.step} maxLength={field.maxLength} autoComplete="off" />}
    {hint && <small>{hint}</small>}
  </label>;
}

const same = (a: FieldValue | undefined, b: FieldValue) => JSON.stringify(a ?? null) === JSON.stringify(b)
  || ((a ?? null) === null && (b === false || (Array.isArray(b) && b.length === 0)));

/**
 * A form for one part of a partner. `onSave` gets every value, and just the
 * changed ones, so a partial update never overwrites what someone else
 * changed meanwhile. Give it a key that changes when its saved values do.
 */
export function PartnerForm({ label, fields, values = {}, submit = 'Save', focus = false, onSave, onCancel, children }: {
  label: string;
  fields: Field[];
  values?: FieldValues;
  submit?: string;
  /** Move to the first field when the form opens. */
  focus?: boolean;
  onSave: (all: FieldValues, changed: FieldValues) => Promise<void>;
  onCancel?: () => void;
  children?: ReactNode;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [current, setCurrent] = useState(values);
  const form = useRef<HTMLFormElement>(null);
  const watched = new Set(fields.flatMap((field) => Object.keys(field.when ?? {})));
  const shown = fields.filter((field) => Object.entries(field.when ?? {}).every(([name, value]) => current[name] === value));
  const groups = [...new Set(shown.flatMap((field) => field.group ?? []))];
  const render = (field: Field) => <Control key={field.name} field={field} value={values[field.name]} />;

  useEffect(() => {
    if (focus) form.current?.querySelector<HTMLElement>('input, select, textarea')?.focus();
  }, [focus]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const data = new FormData(event.currentTarget);
    const all = Object.fromEntries(fields.map((field) => [field.name, readField(field, data)]));
    const changed = Object.fromEntries(Object.entries(all).filter(([name, value]) => !same(values[name], value)));
    setSaving(true);
    setError('');
    try {
      if (!navigator.onLine) throw new Error('You are offline. Reconnect and save again.');
      await onSave(all, changed);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Could not save. Try again.');
    } finally {
      setSaving(false);
    }
  }

  return <form ref={form} className="admin-partner-form" aria-label={label} onSubmit={handleSubmit}
    onChange={(event) => {
      const input = event.target as unknown as HTMLInputElement;
      if (watched.has(input.name)) setCurrent((now) => ({ ...now, [input.name]: input.type === 'checkbox' ? input.checked : input.value }));
    }}>
    {shown.filter((field) => !field.group).map(render)}
    {groups.map((group) => {
      const members = shown.filter((field) => field.group === group);
      const filled = members.filter(({ name }) => (Array.isArray(values[name]) ? (values[name] as string[]).length : values[name])).length;
      return <details key={group} className="admin-partner-form__group">
        <summary>{group}{filled ? <span className="admin-partners__note"> {filled} filled in</span> : null}</summary>
        <div className="admin-partner-form">{members.map(render)}</div>
      </details>;
    })}
    {children}
    {error && <p role="alert" className="admin-partner-form__wide admin-partners__error">{error}</p>}
    <div className="admin-partner-form__actions">
      <Button type="submit" size="sm" loading={saving}>{submit}</Button>
      {onCancel && <Button size="sm" variant="ghost" disabled={saving} onClick={onCancel}>Cancel</Button>}
    </div>
  </form>;
}
