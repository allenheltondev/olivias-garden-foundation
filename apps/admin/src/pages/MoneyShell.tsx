import { Button, FormFeedback, PageHeading } from '@olivias/ui';
import { useLocation } from 'react-router-dom';
import { SectionLayout } from '../shell/SectionTabs';
import { MONEY } from '../shell/sections';
import { RANGE_OPTIONS } from './accounting-range';
import { formatDate, useMoneyRange } from './money';
import './money.css';

/** The Money tabs, with the chosen date range carried from one tab to the next. */
export function MoneyLayout() {
  const range = new URLSearchParams(useLocation().search).get('range');
  const search = range ? `?${new URLSearchParams({ range })}` : '';
  return <SectionLayout label={MONEY.label} tabs={MONEY.tabs.map((tab) => ({ ...tab, to: tab.to + search }))} />;
}

export function MoneyHeader({ title }: { title: string }) {
  const { rangeId, setRangeId, first, last } = useMoneyRange();
  return (
    <>
      <PageHeading title={title} />
      <div className="money-range">
        <label>
          Date range
          <select value={rangeId} onChange={(event) => setRangeId(event.target.value)}>
            {RANGE_OPTIONS.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
          </select>
        </label>
        <p>{formatDate(first)} through {formatDate(last)}, Central time</p>
      </div>
    </>
  );
}

/** One part of a page that could not load. */
export function Unavailable({ what, error, onRetry }: { what: string; error?: string; onRetry: () => void }) {
  return (
    <div className="money-unavailable">
      <FormFeedback tone="error">{what} unavailable.{error ? ` ${error}` : ''}</FormFeedback>
      <Button variant="secondary" size="sm" onClick={onRetry}>Try again</Button>
    </div>
  );
}
