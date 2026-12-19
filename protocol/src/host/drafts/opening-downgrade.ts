/** Shown when a peer below `drafts.upsert@2.1` is asked to store an opening. */
export const OPENING_REQUIRES_NEWER_CLIENT =
  "This draft requires a newer Traycer client.";

function hasOwnField<Key extends string>(
  value: unknown,
  key: Key,
): value is Record<Key, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.hasOwn(value, key)
  );
}

/**
 * Same-major request strip would drop `opening` before the older schema's
 * parse can fail. Call this first, and only on the branch where the client
 * is newer than the host inside one major. A write that names no opening,
 * or names null, is left for that strip. A major other than 2 is not this
 * rule: the unregistered cloud major stays untouched.
 */
export function openingUpsertDowngradeMessage(
  method: string,
  hostCanonical: { readonly major: number; readonly minor: number },
  params: unknown,
): string | null {
  if (method !== "drafts.upsert") return null;
  if (hostCanonical.major !== 2 || hostCanonical.minor >= 1) return null;
  if (!hasOwnField(params, "draft")) return null;
  const draft = params.draft;
  if (!hasOwnField(draft, "opening") || draft.opening == null) return null;
  if (!("kind" in draft) || draft.kind !== "chat-composer") return null;
  return OPENING_REQUIRES_NEWER_CLIENT;
}
