import { useImageWaitsForComputer } from "@/hooks/agent/use-image-waits-for-computer";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import type { ArtifactReadSpanResult } from "@/lib/sandbox/artifact-serving";
import { waitUnlessAborted } from "@/lib/wait-unless-aborted";
import {
  HostRpcError,
  isTransientHostRpcFailure,
} from "@traycer-clients/shared/host-transport/host-messenger";

export const IMAGE_LOADING = "Loading image…";
export const IMAGE_UNAVAILABLE = "Image unavailable";
const FIRST_RETRY_MS = 250;
const MAX_RETRY_MS = 15_000;
/** A picture that was only just added can be missing for a moment. */
const REFUSALS_BEFORE_UNAVAILABLE = 4;
/**
 * The answer can still change for a file that the saved canvas lists: access
 * is given back, or a fault on the computer passes.
 */
export const UNAVAILABLE_RETRY_MS = 60_000;

/**
 * `refused` is an answer: the picture is not there. `unanswered` is not: the
 * computer could not be reached, or it does not hold the bytes yet.
 */
export type ImageMiss = "refused" | "unanswered";

function isUnanswered(error: unknown): boolean {
  if (error instanceof HostRpcError) return isTransientHostRpcFailure(error);
  return error instanceof DOMException && error.name === "AbortError";
}

export async function readImageSpan(
  read: () => Promise<ArtifactReadSpanResult>,
  signal: AbortSignal,
): Promise<Uint8Array | ImageMiss> {
  try {
    const span = await read();
    if ("unavailable" in span)
      return span.unavailable === "missing" ? "refused" : "unanswered";
    return span.bytes.length === 0 ? "refused" : span.bytes;
  } catch (error) {
    signal.throwIfAborted();
    return isUnanswered(error) ? "unanswered" : "refused";
  }
}

/** The shift keeps a canvas full of pictures from asking for all of them at
 * the same moment once the computer is back. */
export function waitForImageRetry(
  delayMs: number,
  signal: AbortSignal,
): Promise<void> {
  return waitUnlessAborted(
    delayMs * (1 - Math.random() / 4),
    signal,
    "Image read aborted",
  );
}

/**
 * Reads until there is a picture. `onUnavailable` hears that the answer stays
 * that there is none. A file that the saved canvas lists is asked for on; for
 * another one the answer is null.
 */
export async function readImageUntilThere<Image extends object>(
  read: () => Promise<Image | ImageMiss>,
  isListed: boolean,
  signal: AbortSignal,
  onUnavailable: () => void,
): Promise<Image | null> {
  let last: ImageMiss | null = null;
  let times = 0;
  for (;;) {
    const outcome = await read();
    signal.throwIfAborted();
    if (typeof outcome === "object") return outcome;
    times = outcome === last ? times + 1 : 1;
    last = outcome;
    let delay = Math.min(FIRST_RETRY_MS * 2 ** (times - 1), MAX_RETRY_MS);
    if (outcome === "refused" && times >= REFUSALS_BEFORE_UNAVAILABLE) {
      onUnavailable();
      if (!isListed) return null;
      delay = UNAVAILABLE_RETRY_MS;
    }
    await waitForImageRetry(delay, signal);
  }
}

/** What a canvas image says until there is an answer. */
export function useImageWaitingText(): string {
  const hostId = useEpicSessionHostId();
  return (
    useImageWaitsForComputer(hostId ?? UNKNOWN_HOST_PLACEHOLDER) ??
    IMAGE_LOADING
  );
}
