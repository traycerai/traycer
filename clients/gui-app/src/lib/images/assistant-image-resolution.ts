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
  source: string,
  identityOf: (resolution: Resolution) => ImageSourceIdentity,
): Resolution | null {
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
