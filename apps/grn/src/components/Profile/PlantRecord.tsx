import { useEffect, useState } from 'react';
import { Button } from '@olivias/ui';
import type { HarvestItem, JournalEntry } from '../../services/api';
import type { GrowerCropItem } from '../../types/listing';
import { usePlantRecord } from '../../hooks/usePlantRecord';
import { formatDate } from '../../utils/cropTiming';
import './PlantRecord.css';

const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

interface Milestone {
  id: string;
  date: string;
  title: string;
  harvest: HarvestItem | null;
  entry: JournalEntry | null;
}

interface PlantRecordProps {
  crop: GrowerCropItem;
  onOpenHarvests: () => void;
  onShareHarvest: (harvest: HarvestItem) => void;
  writesBlocked?: boolean;
}

export function PlantRecord({ crop, onOpenHarvests, onShareHarvest, writesBlocked = false }: PlantRecordProps) {
  const { harvests, history, notes, observation, startNewObservation } = usePlantRecord(crop);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [saved, setSaved] = useState(false);
  const [observing, setObserving] = useState(false);
  const [observedOn, setObservedOn] = useState(todayIsoDate);
  const [observationTitle, setObservationTitle] = useState('');
  const [observationBody, setObservationBody] = useState('');
  const [photo, setPhoto] = useState<File | null>(null);
  const [observationError, setObservationError] = useState<string | null>(null);
  const [observationSaved, setObservationSaved] = useState(false);
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const connect = () => setOnline(true);
    const disconnect = () => setOnline(false);
    window.addEventListener('online', connect);
    window.addEventListener('offline', disconnect);
    return () => { window.removeEventListener('online', connect); window.removeEventListener('offline', disconnect); };
  }, []);
  const records = (harvests.data?.harvests ?? []).filter((harvest) => harvest.growerCropId === crop.id);
  // Only care completions and observations explicitly linked to this crop; harvests
  // and planting dates already come from the crop's own records above.
  const linked = (history.data?.entries ?? []).filter((entry) => entry.growerCropId === crop.id && (entry.kind === 'reminder' || entry.kind === 'note'));
  const milestones: Milestone[] = [
    { id: 'added', date: crop.createdAt.slice(0, 10), title: 'Added to your garden', harvest: null, entry: null },
    ...(crop.plantingDate ? [{ id: 'planted', date: crop.plantingDate, title: 'Planted', harvest: null, entry: null }] : []),
    ...records.map((harvest) => ({ id: harvest.id, date: harvest.harvestedOn, title: `Harvested ${harvest.amount}${harvest.unit ? ` ${harvest.unit}` : ''}`, harvest, entry: null })),
    ...linked.map((entry) => ({ id: entry.id, date: entry.occurredAt.slice(0, 10), title: entry.title, harvest: null, entry })),
  ].sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));

  const resetObservation = () => {
    setObservedOn(todayIsoDate());
    setObservationTitle('');
    setObservationBody('');
    setPhoto(null);
    setObservationError(null);
    observation.reset();
  };

  const saveObservation = async () => {
    if (!online || observation.isPending || writesBlocked) return;
    if (!observationTitle.trim()) { setObservationError('Give this observation a short title.'); return; }
    if (photo && (!PHOTO_TYPES.includes(photo.type) || photo.size > MAX_PHOTO_BYTES)) { setObservationError('Choose a JPEG, PNG, or WebP photo no larger than 5 MB.'); return; }
    setObservationError(null);
    try {
      await observation.mutateAsync({ occurredOn: observedOn, title: observationTitle.trim(), body: observationBody.trim() || undefined, photo });
      resetObservation();
      setObserving(false);
      setObservationSaved(true);
    } catch {
      setObservationError('Your observation could not be saved. Your draft is still here; try again.');
    }
  };

  return (
    <div className="grn-plant-record">
      {!online ? <p role="status">You are offline. Saved plant information is available; reconnect to save changes.</p> : null}
      <section aria-labelledby={`plant-notes-${crop.id}`}>
        <div className="grn-plant-record__heading">
          <h3 id={`plant-notes-${crop.id}`}>Growing notes</h3>
          {!editing ? <Button variant="ghost" size="sm" disabled={!online || writesBlocked} onClick={() => { setDraft(crop.notes ?? ''); setEditing(true); setSaved(false); notes.reset(); }}>Edit notes</Button> : null}
        </div>
        {editing ? (
          <form onSubmit={async (event) => {
            event.preventDefault();
            if (!online || notes.isPending || writesBlocked) return;
            try { await notes.mutateAsync(draft); setEditing(false); setSaved(true); } catch { /* Keep the draft so saving can be retried. */ }
          }}>
            <label htmlFor={`plant-notes-input-${crop.id}`}>What would you like to remember?</label>
            <textarea id={`plant-notes-input-${crop.id}`} value={draft} onChange={(event) => setDraft(event.target.value)} rows={4} disabled={notes.isPending} autoFocus />
            <p>Keep observations here, such as how it is growing or what worked well.</p>
            {notes.isError ? <p role="alert">Your notes could not be saved. Your draft is still here; try again.</p> : null}
            <div className="grn-plant-record__actions">
              <Button type="submit" disabled={!online || notes.isPending || writesBlocked}>{notes.isPending ? 'Saving…' : 'Save notes'}</Button>
              <Button variant="ghost" disabled={notes.isPending} onClick={() => { setEditing(false); notes.reset(); }}>Cancel</Button>
            </div>
          </form>
        ) : <p className="grn-plant-record__notes">{crop.notes || 'No growing notes yet. Save a few observations to remember for next season.'}</p>}
        {saved ? <p role="status">Notes saved.</p> : null}
      </section>

      <section aria-labelledby={`plant-observe-${crop.id}`}>
        <div className="grn-plant-record__heading">
          <h3 id={`plant-observe-${crop.id}`}>Dated observations</h3>
          {!observing ? <Button variant="ghost" size="sm" disabled={!online || writesBlocked} onClick={() => { resetObservation(); startNewObservation(true); setObserving(true); setObservationSaved(false); }}>Add observation</Button> : null}
        </div>
        {observing ? (
          <form onSubmit={(event) => { event.preventDefault(); void saveObservation(); }}>
            <label htmlFor={`plant-observe-date-${crop.id}`}>Date</label>
            <input id={`plant-observe-date-${crop.id}`} type="date" value={observedOn} required disabled={observation.isPending} onChange={(event) => { setObservedOn(event.target.value); startNewObservation(); }} />
            <label htmlFor={`plant-observe-title-${crop.id}`}>What did you notice?</label>
            <input id={`plant-observe-title-${crop.id}`} type="text" value={observationTitle} maxLength={120} disabled={observation.isPending} onChange={(event) => { setObservationTitle(event.target.value); startNewObservation(); }} />
            <label htmlFor={`plant-observe-body-${crop.id}`}>Details (optional)</label>
            <textarea id={`plant-observe-body-${crop.id}`} value={observationBody} maxLength={2000} rows={3} disabled={observation.isPending} onChange={(event) => { setObservationBody(event.target.value); startNewObservation(); }} />
            <label htmlFor={`plant-observe-photo-${crop.id}`}>Photo (optional, private)</label>
            <input id={`plant-observe-photo-${crop.id}`} type="file" accept={PHOTO_TYPES.join(',')} disabled={observation.isPending} onChange={(event) => { setPhoto(event.target.files?.[0] ?? null); startNewObservation(true); }} />
            {observationError ? <p role="alert">{observationError}</p> : null}
            <div className="grn-plant-record__actions">
              <Button type="submit" disabled={!online || observation.isPending || writesBlocked}>{observation.isPending ? 'Saving…' : 'Save observation'}</Button>
              <Button variant="ghost" disabled={observation.isPending} onClick={() => { resetObservation(); setObserving(false); }}>Cancel</Button>
            </div>
          </form>
        ) : <p>Record what you see on this plant, with an optional photo. Observations stay private and appear in the history below and in your garden journal.</p>}
        {observationSaved ? <p role="status">Observation saved.</p> : null}
      </section>

      <section aria-labelledby={`plant-story-${crop.id}`}>
        <div className="grn-plant-record__heading">
          <h3 id={`plant-story-${crop.id}`}>Plant history</h3>
          <Button variant="secondary" size="sm" onClick={onOpenHarvests}>Manage harvests</Button>
        </div>
        <p>Planting milestones, care, observations, and recorded harvests for this plant, newest first. Harvest amounts keep their original units.</p>
        {harvests.isPending ? <p role="status">Loading harvest history…</p> : null}
        {harvests.isError ? <div role="alert"><p>Harvest history could not refresh. Available records are still shown.</p><Button variant="ghost" size="sm" disabled={!online} onClick={() => { void harvests.refetch(); }}>Retry harvest history</Button></div> : null}
        {history.isError ? <div role="alert"><p>Care and observation history could not refresh. Available records are still shown.</p><Button variant="ghost" size="sm" disabled={!online} onClick={() => { void history.refetch(); }}>Retry care and observations</Button></div> : null}
        {harvests.isSuccess && records.length === 0 ? <p>No harvests recorded yet. Log the first when this plant is ready.</p> : null}
        <ol className="grn-plant-record__timeline" aria-label="Plant history">
          {milestones.map((entry) => (
            <li key={entry.id}>
              <time dateTime={entry.date}>{formatDate(entry.date)}</time>
              <h4>{entry.title}</h4>
              {entry.entry?.kind === 'reminder' ? <p>Care completed for this plant.</p> : null}
              {entry.entry?.kind === 'note' && entry.entry.detail ? <p className="grn-plant-record__notes">{entry.entry.detail}</p> : null}
              {entry.entry?.photoUrl ? <img className="grn-plant-record__photo" src={entry.entry.photoUrl} alt={`Observation: ${entry.title}`} loading="lazy" /> : null}
              {entry.harvest?.notes ? <p className="grn-plant-record__notes">{entry.harvest.notes}</p> : null}
              {entry.harvest ? <Button variant="ghost" size="sm" onClick={() => onShareHarvest(entry.harvest!)}>Share from this harvest</Button> : null}
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
