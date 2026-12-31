/**
 * What copy calls a host by. Pure and import-free, so `@/lib/host` itself and
 * the runtime provider it re-exports can name a host without a cycle through
 * the hooks; `use-host-reachability` re-exports these for everyone else.
 */

// Use a generic label while the directory has no usable name.
// Reserve host ids for keys and diagnostics. They offer users no guidance.
export const UNNAMED_HOST_LABEL = "the host";

/** hostListItemToDirectoryEntry uses the raw id when displayName is null. */
export function hostNameFromLabel(
  label: string | null,
  hostId: string,
): string {
  if (label === null || label.trim().length === 0 || label === hostId) {
    return UNNAMED_HOST_LABEL;
  }
  return label;
}

/** Preserve the capitalization of real names, even at sentence start. */
export function hostLabelAtSentenceStart(hostLabel: string): string {
  return hostLabel === UNNAMED_HOST_LABEL ? "The host" : hostLabel;
}

/**
 * A host where copy quotes its name: `host "Ada's Mac"`, or "the host" when it
 * has none - never `host "the host"`. `atSentenceStart` capitalizes the
 * leading word, which is never part of the name.
 */
export function quotedHostReference(
  hostLabel: string,
  atSentenceStart: boolean,
): string {
  if (hostLabel === UNNAMED_HOST_LABEL) {
    return atSentenceStart ? "The host" : UNNAMED_HOST_LABEL;
  }
  return `${atSentenceStart ? "Host" : "host"} "${hostLabel}"`;
}

export function computerNameFromLabel(
  label: string | null,
  hostId: string,
): string {
  const name = hostNameFromLabel(label, hostId);
  return name === UNNAMED_HOST_LABEL ? "Unnamed computer" : name;
}
