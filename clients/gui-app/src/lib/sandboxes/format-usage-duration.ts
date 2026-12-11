/** Format whole minutes without dropping the remainder of a day or hour. */
export function formatSandboxUsageMinutes(minutes: number): string {
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const remainder = minutes % 60;
  const parts: string[] = [];
  if (days > 0) parts.push(`${String(days)}d`);
  if (hours > 0) parts.push(`${String(hours)}h`);
  if (remainder > 0 || parts.length === 0) parts.push(`${String(remainder)}m`);
  return parts.join(" ");
}
