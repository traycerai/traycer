import type { ImageResolutionEntry } from "@traycer/protocol/persistence/epic/messages";

type ImageSourceIdentity = Pick<
  ImageResolutionEntry,
  "source" | "canonicalSource"
>;

const URI_SCHEME_PATTERN = /^[a-z][a-z\d+.-]*:/i;
const WINDOWS_PATH_PATTERN = /^(?:[a-z]:[\\/]|\\\\)/i;

function decodeImageSource(source: string): string {
  try {
    return decodeURIComponent(source);
  } catch {
    // The host preserves malformed percent escapes as authored.
    return source;
  }
}

export function decodedLocalImageSource(source: string): string | null {
  const decoded = decodeImageSource(source);
  if (
    /^file:/i.test(decoded) ||
    WINDOWS_PATH_PATTERN.test(decoded) ||
    !URI_SCHEME_PATTERN.test(decoded)
  )
    return decoded;
  return null;
}

export function findAssistantImageResolution<Resolution>(
  resolutions: readonly Resolution[],
  rawSource: string,
  identityOf: (resolution: Resolution) => ImageSourceIdentity,
): Resolution | null {
  // The renderer used to decode a local source before lookup. Prefer
  // the authored spelling, then keep the old lookup for saved records.
  const exact = resolutions.find(
    (item) => identityOf(item).source === rawSource,
  );
  if (exact !== undefined) return exact;
  const source = decodedLocalImageSource(rawSource) ?? rawSource;
  const decoded = decodeImageSource(source);
  return (
    resolutions.find((resolution) => {
      const identity = identityOf(resolution);
      return (
        identity.source === source ||
        identity.source === decoded ||
        identity.canonicalSource === source ||
        identity.canonicalSource === decoded
      );
    }) ?? null
  );
}
