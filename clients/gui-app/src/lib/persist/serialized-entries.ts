// A leaf: it imports nothing, so the desktop entry's fold can use it before
// any store module loads.

/**
 * A keyed draft collection as the desktop's routed records keep it: each
 * entry serialized on its own. The main process checks how deeply a record
 * nests, and a draft's document can nest as deeply as the person made it; a
 * string per entry keeps the record shallow whatever the draft holds, and
 * still lets a write name one entry. An entry already serialized stays as it
 * is, so serializing twice changes nothing.
 */
export function serializedEntries(value: unknown): Record<string, string> {
  if (!isPlainRecord(value)) return {};
  const entries: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (entry === undefined) continue;
    entries[key] = typeof entry === "string" ? entry : JSON.stringify(entry);
  }
  return entries;
}

/**
 * The entries of a collection `serializedEntries` wrote, read back as
 * values. An entry that is not a string or does not parse reads as nothing.
 */
export function deserializedEntries(value: unknown): Record<string, unknown> {
  if (!isPlainRecord(value)) return {};
  const entries: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== "string") continue;
    try {
      entries[key] = JSON.parse(entry);
    } catch {
      // Unreadable: nothing for this key.
    }
  }
  return entries;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
