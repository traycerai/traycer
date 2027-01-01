import { formatSettingsDate } from "@/lib/settings/settings-date";

/** The day the account got the host. An unparsable timestamp is shown as it came. */
export function hostAddedDay(createdAt: string): string {
  const at = Date.parse(createdAt);
  return Number.isNaN(at) ? createdAt : formatSettingsDate(at, false);
}

/** Display only. Keep the full identifier for copying and tooltips. */
export function abbreviateIdentifier(value: string): string {
  if (value.length <= 16) return value;
  return `${value.slice(0, 8)}…${value.slice(-4)}`;
}
