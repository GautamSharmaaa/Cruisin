const startOfDay = (value: Date): number => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
const finished = new Set(['delivered', 'cancelled', 'returned', 'rto_delivered', 'lost', 'damaged']);

/** " · 2 days left" or " · 7 days late" beside an expected delivery date; empty once the parcel is finished. */
export const etaNote = (expected: string | undefined, status: string, now: Date = new Date()): string => {
  const target = expected ? new Date(expected) : undefined;
  if (!target || Number.isNaN(target.getTime()) || finished.has(status)) return '';
  const days = Math.round((startOfDay(target) - startOfDay(now)) / 86_400_000);
  if (days === 0) return ' · due today';
  const count = `${Math.abs(days)} ${Math.abs(days) === 1 ? 'day' : 'days'}`;
  return days > 0 ? ` · ${count} left` : ` · ${count} late`;
};
