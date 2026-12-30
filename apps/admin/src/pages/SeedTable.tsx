import { useId, type ReactNode } from 'react';
import './seeds.css';

export interface SeedTableColumn {
  key: string;
  label: string;
  /** Repeat the label beside the value when rows are stacked and the header row is hidden. */
  labelWhenStacked?: boolean;
}

/*
 * Dense table whose rows open in place. Where space is short the rows stack with CSS,
 * which makes some browsers drop table semantics, so the roles are explicit.
 */
export function SeedTable({ label, columns, layout, busy, children }: {
  label: string;
  columns: SeedTableColumn[];
  /** Picks the stacked arrangement in seeds.css. */
  layout: 'requests' | 'batches';
  busy?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="seed-table-frame">
      <table role="table" className={`seed-table seed-table--${layout}`} aria-label={label} aria-busy={busy || undefined}>
        <thead role="rowgroup">
          <tr role="row">
            {columns.map((column) => <th key={column.key} role="columnheader" scope="col">{column.label}</th>)}
          </tr>
        </thead>
        <tbody role="rowgroup">{children}</tbody>
      </table>
    </div>
  );
}

export function SeedTableRow({ columns, cells, open, onToggle, children }: {
  columns: SeedTableColumn[];
  /** Cell content by column key. The first column holds the button that opens the row. */
  cells: Record<string, ReactNode>;
  open: boolean;
  onToggle: () => void;
  /** Called only while the row is open, so nothing inside loads before then. */
  children: () => ReactNode;
}) {
  const detailId = useId();
  const [first, ...rest] = columns;
  return (
    <>
      {/* The button is the control; clicks anywhere on the row reach this handler too. */}
      <tr role="row" className={`seed-row${open ? ' is-open' : ''}`} onClick={onToggle}>
        <th role="rowheader" scope="row" className={`seed-cell seed-cell--${first.key}`}>
          <button type="button" className="seed-row__toggle" aria-expanded={open} aria-controls={open ? detailId : undefined}>
            {cells[first.key]}
          </button>
        </th>
        {rest.map((column) => (
          <td key={column.key} role="cell" className={`seed-cell seed-cell--${column.key}`}>
            {column.labelWhenStacked ? <span className="seed-cell__label" aria-hidden="true">{column.label} </span> : null}
            {cells[column.key]}
          </td>
        ))}
      </tr>
      {open ? (
        <tr role="row" className="seed-detail-row">
          <td role="cell" colSpan={columns.length} id={detailId}>
            <div className="seed-detail">{children()}</div>
          </td>
        </tr>
      ) : null}
    </>
  );
}
