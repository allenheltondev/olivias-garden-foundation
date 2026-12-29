/** The day a plan or trial ends, for reading. Null when there is no usable date. */
export function formatPlanDate(value?: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? null
    : date.toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' });
}
