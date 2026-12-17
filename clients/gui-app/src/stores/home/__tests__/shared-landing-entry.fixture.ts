import { landingDraftKey } from "@/lib/persist";
import { isRecord } from "@/lib/editor/prosemirror-json";

/**
 * Turns what `owner` saved into the one shared entry the build before
 * per-account drafts wrote: the owner's two keys are moved, byte for byte, to
 * `sharedKey` and `${sharedKey}:device-only`. Rows are made by the real store
 * under `owner`, so the shared entry holds exactly what a store writes.
 */
export function moveOwnerEntryToSharedEntry(
  owner: string,
  sharedKey: string,
): void {
  const ownerKey = landingDraftKey(owner);
  for (const suffix of ["", ":device-only"]) {
    const value = window.localStorage.getItem(`${ownerKey}${suffix}`);
    if (value !== null)
      window.localStorage.setItem(`${sharedKey}${suffix}`, value);
    window.localStorage.removeItem(`${ownerKey}${suffix}`);
  }
}

function rowIds(rows: unknown): string[] {
  if (!Array.isArray(rows)) return [];
  const ids: string[] = [];
  for (const row of rows) {
    if (isRecord(row) && typeof row.id === "string") ids.push(row.id);
  }
  return ids;
}

/**
 * Every draft id saved under `key`: the rows in its payload and the rows in
 * its `:device-only` key, in that order. A duplicate shows twice.
 */
export function savedLandingDraftIds(key: string): string[] {
  const payload = window.localStorage.getItem(key);
  const parsed: unknown = payload === null ? null : JSON.parse(payload);
  const shared =
    isRecord(parsed) && isRecord(parsed.state)
      ? rowIds(parsed.state.drafts)
      : [];
  const deviceOnly = window.localStorage.getItem(`${key}:device-only`);
  return [
    ...shared,
    ...(deviceOnly === null ? [] : rowIds(JSON.parse(deviceOnly))),
  ];
}

/** The `state` of the payload saved under `key`; `{}` when there is none. */
export function savedLandingState(key: string): Record<string, unknown> {
  const payload = window.localStorage.getItem(key);
  const parsed: unknown = payload === null ? null : JSON.parse(payload);
  return isRecord(parsed) && isRecord(parsed.state) ? parsed.state : {};
}

/** Adds `edit` to the `state` of the saved payload under `key`. */
export function editSavedLandingState(
  key: string,
  edit: Record<string, unknown>,
): void {
  const payload = window.localStorage.getItem(key);
  const parsed: unknown = payload === null ? null : JSON.parse(payload);
  if (!isRecord(parsed)) throw new Error("expected a saved landing entry");
  window.localStorage.setItem(
    key,
    JSON.stringify({
      ...parsed,
      state: { ...savedLandingState(key), ...edit },
    }),
  );
}
