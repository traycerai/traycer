import { useEffect, useState, type ReactNode } from "react";
import { EPIC_READ_ARTIFACT_OBJECT_RANGE_MAX_BYTES } from "@traycer/protocol/host/epic/artifact-objects";
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import type { ArtifactReadSpan } from "@/lib/sandbox/artifact-serving";
import {
  resolveManifestPath,
  type ArtifactManifestEntry,
} from "@/lib/sandbox/artifact-serving/artifact-manifest";
import {
  IMAGE_UNAVAILABLE,
  REFUSALS_AFTER_A_BREAK,
  REFUSALS_BEFORE_UNAVAILABLE,
  readImageSpan,
  readImageUntilThere,
  useConnectionReturns,
  useImageWaitingText,
  type ImageMiss,
} from "./canvas-image-reads";

const MAX_IMAGE_BYTES = 32 * 1024 * 1024;

async function readImage(
  picture: ArtifactManifestEntry | null,
  readSpan: ArtifactReadSpan,
  signal: AbortSignal,
): Promise<Blob | ImageMiss> {
  if (picture === null) return "refused";
  const { sha256, byteLength, mediaType } = picture;
  const parts: ArrayBuffer[] = [];
  for (let offset = 0; offset < byteLength;) {
    const bytes = await readImageSpan(
      () =>
        readSpan(
          sha256,
          offset,
          Math.min(
            EPIC_READ_ARTIFACT_OBJECT_RANGE_MAX_BYTES,
            byteLength - offset,
          ),
          signal,
        ),
      signal,
    );
    if (typeof bytes === "string") return bytes;
    parts.push(Uint8Array.from(bytes).buffer);
    offset += bytes.length;
  }
  return new Blob(parts, { type: mediaType });
}

function ImageMessage({ children }: { readonly children: ReactNode }) {
  return (
    <div
      role="status"
      className="flex h-full items-center justify-center overflow-hidden px-2 text-center text-ui-sm text-muted-foreground"
    >
      {children}
    </div>
  );
}

/** One picture: mounted again when the note's picture is a different one. */
function LoadedCanvasImage({
  entry,
  readSpan,
  waitingText,
  label,
}: {
  /** Null when the saved canvas has no such file. */
  readonly entry: ArtifactManifestEntry | null;
  readonly readSpan: ArtifactReadSpan;
  readonly waitingText: string;
  readonly label: string;
}) {
  // Every save brings a new entry for the same picture. One is enough.
  const [picture] = useState(entry);
  const [url, setUrl] = useState<string | null>(null);
  // The last word, and who gave it when: another computer is asked afresh, and
  // so is the same one after a break in the connection.
  const [refusal, setRefusal] = useState<{
    readonly by: ArtifactReadSpan;
    readonly returns: number;
  } | null>(null);
  const [isBroken, setIsBroken] = useState(false);
  const isLoaded = url !== null;
  const connectionReturns = useConnectionReturns();

  useEffect(() => {
    if (isLoaded) return;
    const abort = new AbortController();
    void readImageUntilThere(
      () => readImage(picture, readSpan, abort.signal),
      picture !== null,
      abort.signal,
      {
        after:
          picture !== null && connectionReturns > 0
            ? REFUSALS_AFTER_A_BREAK
            : REFUSALS_BEFORE_UNAVAILABLE,
        say: () => setRefusal({ by: readSpan, returns: connectionReturns }),
      },
    ).then(
      (blob) => {
        if (blob === null || abort.signal.aborted) return;
        setUrl(URL.createObjectURL(blob));
      },
      // Only an abort ends the reads without a word.
      () => undefined,
    );
    return () => abort.abort();
    // The text changes when the computer comes back, and the count when the
    // connection does. It is then asked at once, without the rest of a wait.
  }, [picture, readSpan, isLoaded, waitingText, connectionReturns]);
  useEffect(
    () => () => {
      if (url !== null) URL.revokeObjectURL(url);
    },
    [url],
  );

  // A file that the saved canvas does not list stays refused across a break.
  const isRefused =
    refusal !== null &&
    refusal.by === readSpan &&
    (picture === null || refusal.returns === connectionReturns);
  if (isBroken || (!isLoaded && isRefused))
    return <ImageMessage>{IMAGE_UNAVAILABLE}</ImageMessage>;
  if (!isLoaded) return <ImageMessage>{waitingText}</ImageMessage>;
  return (
    <img
      src={url}
      alt={label}
      draggable={false}
      className="h-full w-full object-contain"
      onError={() => setIsBroken(true)}
    />
  );
}

/**
 * Image notes use the same authorised object byte port as boards.
 *
 * "Image unavailable" is an answer, never a wait: it shows when the computer
 * has said that the picture is not there. Until then the note says that it is
 * loading, or that the computer is offline.
 */
export function CanvasImage({
  hasPicture,
  source,
  label,
}: {
  /** Whether the note names a picture at all. */
  readonly hasPicture: boolean;
  /** Null while the saved canvas is not known here yet. */
  readonly source: SandboxSource | null;
  readonly label: string;
}) {
  const waitingText = useImageWaitingText();
  if (!hasPicture || source?.kind === "html")
    return <ImageMessage>{IMAGE_UNAVAILABLE}</ImageMessage>;
  if (source === null) return <ImageMessage>{waitingText}</ImageMessage>;
  const entry = resolveManifestPath(source.manifest, source.entryPath);
  if (
    entry !== null &&
    (!entry.mediaType.startsWith("image/") ||
      entry.byteLength > MAX_IMAGE_BYTES)
  )
    return <ImageMessage>{IMAGE_UNAVAILABLE}</ImageMessage>;
  return (
    <LoadedCanvasImage
      key={
        entry === null
          ? "none"
          : `${entry.sha256}:${entry.byteLength}:${entry.mediaType}`
      }
      entry={entry}
      readSpan={source.readSpan}
      waitingText={waitingText}
      label={label}
    />
  );
}
