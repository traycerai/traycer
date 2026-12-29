import { formatSettingsDate } from "@/lib/settings/settings-date";

/** The day the account got the host. An unparsable timestamp is shown as it came. */
export function hostAddedDay(createdAt: string): string {
  const at = Date.parse(createdAt);
  return Number.isNaN(at) ? createdAt : formatSettingsDate(at, false);
}

/**
 * An identifier shortened to its head and tail ("8f14e45f…c9a2"), so a fact
 * can hold a 64-character digest without four lines of hex. The caller keeps
 * the whole value on a copy button and in the tooltip. Short values are
 * returned whole.
 */
export function abbreviateIdentifier(value: string): string {
  if (value.length <= 16) return value;
  return `${value.slice(0, 8)}…${value.slice(-4)}`;
}
