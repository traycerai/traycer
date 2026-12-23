/**
 * Deep equality over parsed-JSON values: structural identity is the whole
 * question, and an absent key is distinct from a present one.
 */
export function jsonValuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object") return false;
  if (a === null || b === null) return false;
  if (isUnknownArray(a) || isUnknownArray(b)) {
    if (!isUnknownArray(a) || !isUnknownArray(b)) return false;
    if (a.length !== b.length) return false;
    return a.every((item, index) => jsonValuesEqual(item, b[index]));
  }
  if (!isUnknownRecord(a) || !isUnknownRecord(b)) return false;
  const aKeys = Object.keys(a);
  if (aKeys.length !== Object.keys(b).length) return false;
  return aKeys.every(
    (key) => Object.hasOwn(b, key) && jsonValuesEqual(a[key], b[key]),
  );
}

function isUnknownArray(value: object): value is readonly unknown[] {
  return Array.isArray(value);
}

function isUnknownRecord(value: object): value is Record<string, unknown> {
  return !Array.isArray(value);
}

/**
 * Whether `raw`, a record as main stores it, holds `live` in its stored form:
 * a member `live` holds as `undefined` is not on disk, and member order is no
 * part of the record. Text that is not a record's JSON never matches.
 */
export function storedJsonEquals(raw: string | null, live: unknown): boolean {
  if (raw === null) return false;
  try {
    const stored: unknown = JSON.parse(raw);
    const asStored: unknown = JSON.parse(JSON.stringify(live));
    return jsonValuesEqual(stored, asStored);
  } catch {
    return false;
  }
}
