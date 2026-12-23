export type NotificationTemporalGroup = "today" | "yesterday" | "earlier";

export function startOfLocalDay(timestamp: number): number {
  const date = new Date(timestamp);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/**
 * Calendar-day bucket classifier for Recent's temporal separators, based on
 * local midnight boundaries. Precomputes today's and yesterday's local midnight
 * once per `now` sample so classifying a large feed allocates no per-row Dates.
 */
export function createTemporalGroupClassifier(
  now: number,
): (timestamp: number) => NotificationTemporalGroup {
  const todayStart = startOfLocalDay(now);
  const yesterday = new Date(todayStart);
  yesterday.setDate(yesterday.getDate() - 1);
  yesterday.setHours(0, 0, 0, 0);
  const yesterdayStart = yesterday.getTime();
  return (timestamp: number): NotificationTemporalGroup => {
    if (timestamp >= todayStart) return "today";
    if (timestamp >= yesterdayStart) return "yesterday";
    return "earlier";
  };
}
