const startOfDay = (value: Date): number => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();

/** Shopper wording for how far off a courier's expected delivery date is, in whole calendar days. */
export const deliveryCountdown = (expected: string | undefined, now: Date = new Date()): string | undefined => {
  const target = expected ? new Date(expected) : undefined;
  if (!target || Number.isNaN(target.getTime())) return undefined;
  const days = Math.round((startOfDay(target) - startOfDay(now)) / 86_400_000);
  if (days > 1) return `${days} days to go`;
  if (days === 1) return 'Arriving tomorrow';
  return days === 0 ? 'Arriving today' : 'Running late';
};
