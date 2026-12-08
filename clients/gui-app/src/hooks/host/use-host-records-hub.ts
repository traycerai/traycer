/**
 * Returns whether the host identified by `hostId` advertises the records + push
 * hub capability (`host.status` v1.12 `recordsHub`), or `false` while unknown.
 *
 * Temporary stub matching R9's contract until R9 lands the real hook and
 * `host.status` v1.12 field.
 */
export function useHostRecordsHub(_hostId: string | null): boolean {
  return false;
}
