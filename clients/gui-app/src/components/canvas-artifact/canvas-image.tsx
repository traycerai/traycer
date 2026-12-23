import { useEffect, useState, type ReactNode } from "react";
import { EPIC_READ_ARTIFACT_OBJECT_RANGE_MAX_BYTES } from "@traycer/protocol/host/epic/artifact-objects";
import {
  HostRpcError,
  isTransientHostRpcFailure,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import { useImageWaitsForComputer } from "@/hooks/agent/use-image-waits-for-computer";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import type { ArtifactReadSpan } from "@/lib/sandbox/artifact-serving";
import {
  resolveManifestPath,
  type ArtifactManifestEntry,
} from "@/lib/sandbox/artifact-serving/artifact-manifest";
import { waitUnlessAborted } from "@/lib/wait-unless-aborted";

const MAX_IMAGE_BYTES = 32 * 1024 * 1024;
const FIRST_RETRY_MS = 250;
const MAX_RETRY_MS = 15_000;
/** A picture that was only just added can be missing for a moment. */
const REFUSALS_BEFORE_UNAVAILABLE = 4;
/**
 * The answer can still change for a file that the saved canvas lists: access
 * is given back, or a fault on the computer passes.
 */
const UNAVAILABLE_RETRY_MS = 60_000;

/**
 * `refused` is an answer: the picture is not there. `unanswered` is not: the
 * computer could not be reached, or it does not hold the bytes yet.
 */
type ReadOutcome = Blob | "refused" | "unanswered";

function isUnanswered(error: unknown): boolean {
  if (error instanceof HostRpcError) return isTransientHostRpcFailure(error);
  return error instanceof DOMException && error.name === "AbortError";
}

async function readImage(
  picture: ArtifactManifestEntry | null,
  readSpan: ArtifactReadSpan,
  signal: AbortSignal,
): Promise<ReadOutcome> {
  if (picture === null) return "refused";
  const { sha256, byteLength, mediaType } = picture;
  const parts: ArrayBuffer[] = [];
  try {
    for (let offset = 0; offset < byteLength;) {
      const span = await readSpan(
        sha256,
        offset,
        Math.min(
          EPIC_READ_ARTIFACT_OBJECT_RANGE_MAX_BYTES,
          byteLength - offset,
        ),
        signal,
      );
      if ("unavailable" in span)
        return span.unavailable === "missing" ? "refused" : "unanswered";
      if (span.bytes.length === 0) return "refused";
      parts.push(Uint8Array.from(span.bytes).buffer);
      offset += span.bytes.length;
    }
  } catch (error) {
    signal.throwIfAborted();
    return isUnanswered(error) ? "unanswered" : "refused";
  }
  return new Blob(parts, { type: mediaType });
}

/**
 * Reads until there is a picture. `onUnavailable` hears that the answer stays
 * that there is none. A file that the saved canvas lists is asked for on.
 */
async function loadImage(
  picture: ArtifactManifestEntry | null,
  readSpan: ArtifactReadSpan,
  signal: AbortSignal,
  onUnavailable: () => void,
): Promise<Blob | null> {
  let last: ReadOutcome | null = null;
  let times = 0;
  for (;;) {
    const outcome = await readImage(picture, readSpan, signal);
    signal.throwIfAborted();
    if (outcome instanceof Blob) return outcome;
    times = outcome === last ? times + 1 : 1;
    last = outcome;
    let delay = Math.min(FIRST_RETRY_MS * 2 ** (times - 1), MAX_RETRY_MS);
    if (outcome === "refused" && times >= REFUSALS_BEFORE_UNAVAILABLE) {
      onUnavailable();
      if (picture === null) return null;
      delay = UNAVAILABLE_RETRY_MS;
    }
    // The shift keeps a canvas full of pictures from asking for all of them at
    // the same moment once the computer is back.
    await waitUnlessAborted(
      delay * (1 - Math.random() / 4),
      signal,
      "Image read aborted",
    );
  }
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
  // The reader that gave the last word: another computer is asked afresh.
  const [refusedBy, setRefusedBy] = useState<ArtifactReadSpan | null>(null);
  const [isBroken, setIsBroken] = useState(false);
  const isLoaded = url !== null;

  useEffect(() => {
    if (isLoaded) return;
    const abort = new AbortController();
    void loadImage(picture, readSpan, abort.signal, () =>
      setRefusedBy(() => readSpan),
    ).then(
      (blob) => {
        if (blob === null || abort.signal.aborted) return;
        setUrl(URL.createObjectURL(blob));
      },
      // Only an abort ends the reads without a word.
      () => undefined,
    );
    return () => abort.abort();
    // The text changes when the computer comes back, which is then asked at
    // once, without the rest of a wait.
  }, [picture, readSpan, isLoaded, waitingText]);
  useEffect(
    () => () => {
      if (url !== null) URL.revokeObjectURL(url);
    },
    [url],
  );

  if (isBroken || (!isLoaded && refusedBy === readSpan))
    return <ImageMessage>Image unavailable</ImageMessage>;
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
  const hostId = useEpicSessionHostId();
  const waitingText =
    useImageWaitsForComputer(hostId ?? UNKNOWN_HOST_PLACEHOLDER) ??
    "Loading image…";
  if (!hasPicture || source?.kind === "html")
    return <ImageMessage>Image unavailable</ImageMessage>;
  if (source === null) return <ImageMessage>{waitingText}</ImageMessage>;
  const entry = resolveManifestPath(source.manifest, source.entryPath);
  if (
    entry !== null &&
    (!entry.mediaType.startsWith("image/") ||
      entry.byteLength > MAX_IMAGE_BYTES)
  )
    return <ImageMessage>Image unavailable</ImageMessage>;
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
