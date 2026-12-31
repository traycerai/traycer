import { withSentPictures } from "./sent-chat-pictures";
import {
  use,
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";

import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { FetchArtifactAttachmentFound } from "@traycer/protocol/host/epic/artifact-attachment";

import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import {
  buildScopedImageCacheKey,
  type ImageBytesFetcher,
  type ImageBytesResult,
  type ScopedImageBytesFetcher,
} from "@/lib/attachments/image-blob-cache";
import { ARTIFACT_OBJECT_DOWNLOADING_POLL_LANE } from "@/lib/host-rpc-policy/host-method-policy-table";
import { waitUnlessAborted } from "@/lib/wait-unless-aborted";
import { persistTranscriptImageBytes } from "@/lib/attachments/transcript-image-bytes-store";
import { ImageSourceNotReadyError } from "@/lib/attachments/can-image-still-come";
import {
  type ImageBlobUrlState,
  useImageBlobUrlState,
  useMountedArtifactImageBlobUrlState,
} from "@/lib/attachments/use-image-blob-url";
import {
  chatImageWaitsFor,
  useChatImageFetcher,
} from "@/lib/attachments/use-chat-image-fetcher";
import { useChatAttachmentScope } from "@/components/chat/chat-attachment-scope-context";
import { ArtifactImageRetryContext } from "@/lib/attachments/artifact-image-retry-context";
import {
  useArtifactAttachmentScope,
  type ArtifactAttachmentScopeValue,
} from "@/lib/attachments/artifact-attachment-scope-context";
import { base64ToBytes } from "@/lib/composer/image-base64";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

/** How long an artifact image its host doesn't have still reads as loading. */
export const IMAGE_UNAVAILABLE_GRACE_MS = 12_000;

export type AttachmentBlobSrcState =
  | { readonly status: "loading"; readonly src: null }
  | {
      /** Nobody has it but a computer that is offline; `message` says so. */
      readonly status: "computer-offline";
      readonly src: null;
      readonly message: string;
    }
  | { readonly status: "unavailable"; readonly src: null }
  | {
      readonly status: "ready";
      readonly src: string;
      /**
       * What `src` actually IS, as opposed to what the message model claimed.
       * For a resolved hash this is the blob's real type - the serving host
       * sniffs chat-attachment bytes and its verdict is authoritative - and
       * for an inline `dataUrl` it is the declared type, which is also the
       * type encoded in the URL itself. Render sites that gate on format
       * (SVG sanitization) must branch on this, never on the stored claim.
       */
      readonly mediaType: string;
    };

/**
 * Host BUILDS that have answered `E_HOST_UNSUPPORTED` for
 * `epic.fetchArtifactAttachment`, keyed on the `(hostId, version)` pair.
 *
 * The method is optional rather than floor, so a lane-capable host can still
 * predate it. Per build and not per image, for the reason the chat set spells
 * out: the answer is a property of the host binary's negotiated method set, and
 * re-deriving it per thumbnail would rebuild the same rejection to re-learn a
 * constant. The VERSION is in the key because a host can be upgraded in place
 * under the same id with no renderer reload; keyed on the id alone that upgrade
 * would stay degraded for the session.
 */
const hostBuildsWithoutArtifactAttachmentFetch = new Set<string>();
let artifactHostSupportGeneration = 0;

/**
 * Forgets every remembered `E_HOST_UNSUPPORTED` verdict. Host ids belong to
 * an account; identity teardown must not leave account A's probe pinning
 * account B's session.
 */
export function resetArtifactAttachmentHostSupport(): void {
  artifactHostSupportGeneration += 1;
  hostBuildsWithoutArtifactAttachmentFetch.clear();
}

/**
 * The key a verdict is remembered under, or `null` when it must not be
 * remembered at all - an unresolved version would collapse every unknown into
 * one bucket and let a single probe pin a permanent negative no upgrade clears.
 */
function artifactHostBuildKey(
  scope: ArtifactAttachmentScopeValue,
): string | null {
  if (scope.hostVersion === null) return null;
  // JSON-encoded, not newline-joined. The previous comment here asserted that
  // "a host id never contains one" - an assumption about a value that crosses
  // the wire as an unconstrained string, and it says nothing about
  // `hostVersion` at all. A newline in either aliases distinct pairs, so an
  // `E_HOST_UNSUPPORTED` verdict learned for one build would suppress
  // attachment fetches for a different one for the rest of the session.
  return JSON.stringify([scope.hostId, scope.hostVersion]);
}

/**
 * Download state for one scoped cache identity, kept only while a fetch marks
 * it or a rendered image observes it, so closed tasks and outgoing accounts
 * leave nothing behind.
 */
interface DownloadWatch {
  /**
   * Fetches currently marking it as downloading. A count, not a flag: a
   * discarded entry's fetch can still be unwinding when its replacement marks
   * the same identity, and its clear must not unmark the live one.
   */
  marks: number;
  /** Downloads that have ended while it was kept: each starts a fresh window. */
  ended: number;
  readonly listeners: Set<() => void>;
}

const downloadWatches = new Map<string, DownloadWatch>();

function downloadWatchOf(identity: string): DownloadWatch {
  const existing = downloadWatches.get(identity);
  if (existing !== undefined) return existing;
  const created: DownloadWatch = { marks: 0, ended: 0, listeners: new Set() };
  downloadWatches.set(identity, created);
  return created;
}

function dropIdleDownloadWatch(identity: string, watch: DownloadWatch): void {
  if (watch.marks > 0 || watch.listeners.size > 0) return;
  if (downloadWatches.get(identity) === watch) downloadWatches.delete(identity);
}

function notifyDownloadWatch(watch: DownloadWatch): void {
  for (const listener of [...watch.listeners]) listener();
}

function subscribeDownloadWatch(
  identity: string,
  onChange: () => void,
): () => void {
  const watch = downloadWatchOf(identity);
  watch.listeners.add(onChange);
  return () => {
    watch.listeners.delete(onChange);
    dropIdleDownloadWatch(identity, watch);
  };
}

/** Returns the clear; calling it more than once is a no-op. */
function markIdentityDownloading(identity: string): () => void {
  const watch = downloadWatchOf(identity);
  watch.marks += 1;
  if (watch.marks === 1) notifyDownloadWatch(watch);
  let cleared = false;
  return () => {
    if (cleared) return;
    cleared = true;
    watch.marks -= 1;
    if (watch.marks > 0) return;
    watch.ended += 1;
    notifyDownloadWatch(watch);
    dropIdleDownloadWatch(identity, watch);
  };
}

/**
 * Which grace window an image is in: `null` while its host is downloading the
 * bytes, else how many of its downloads have ended. A new value is a new
 * window.
 */
function graceWindowOf(identity: string): number | null {
  const watch = downloadWatches.get(identity);
  if (watch === undefined) return 0;
  return watch.marks > 0 ? null : watch.ended;
}

/**
 * Whether the current grace window for `identity` has run out. Kept apart from
 * the blob acquisition, so pausing and restarting the window never restarts
 * the fetch or its retry ladder.
 *
 * An expiry belongs to the window that recorded it and is dropped when that
 * window ends. A watch that was dropped and recreated starts counting again,
 * so a view that returns to an image would otherwise find its earlier expiry
 * matching the new window. The key check covers the render between a change
 * and the cleanup.
 */
function useGraceWindowExpired(
  identity: string | null,
  graceWindow: number | null,
): boolean {
  const [expired, setExpired] = useState<{
    readonly identity: string;
    readonly graceWindow: number;
  } | null>(null);
  useEffect(() => {
    if (identity === null || graceWindow === null) return;
    const timer = window.setTimeout(() => {
      setExpired({ identity, graceWindow });
    }, IMAGE_UNAVAILABLE_GRACE_MS);
    return () => {
      window.clearTimeout(timer);
      setExpired(null);
    };
  }, [identity, graceWindow]);
  return (
    expired !== null &&
    expired.identity === identity &&
    expired.graceWindow === graceWindow
  );
}

function bytesFromFoundAttachment(
  hash: string,
  found: FetchArtifactAttachmentFound,
): ImageBytesResult {
  const bytes = base64ToBytes(found.bytesBase64);
  if (bytes === null) {
    // A malformed base64 body is a wire bug, not an absent image: throwing
    // keeps it retryable rather than caching a permanent unavailable.
    throw new Error(`Artifact attachment ${hash} had an undecodable body`);
  }
  return { bytes, mediaType: found.mediaType };
}

/**
 * The lane-arm leg: ask this artifact's host for one attachment's bytes.
 *
 * `null` for every "not obtainable here" answer - the host said `missing`, the
 * host predates the method, or there is no artifact scope - so the caller can
 * report it unavailable. It THROWS while no host can be asked and for transient
 * failures, which keeps the image loading.
 *
 * While the host answers `downloading`, it asks again on the downloading lane's
 * backoff inside this one call, so the wait spends none of the ladder's
 * attempts, and `identity` reads as downloading until the call settles.
 *
 * The response's `mediaType` rides along because it is host-authoritative,
 * derived from the delivered bytes' magic bytes rather than echoed from the
 * document-authored claim - and the SVG sanitization gate downstream keys on
 * whichever one reaches it.
 */
async function readArtifactAttachmentFromHost(
  scope: ArtifactAttachmentScopeValue | null,
  hash: string,
  identity: string,
  signal: AbortSignal,
): Promise<ImageBytesResult | null> {
  if (scope === null) return null;
  if (scope.client === null) throw new ImageSourceNotReadyError();
  const buildKey = artifactHostBuildKey(scope);
  if (
    buildKey !== null &&
    hostBuildsWithoutArtifactAttachmentFetch.has(buildKey)
  ) {
    return null;
  }
  const probeGeneration = artifactHostSupportGeneration;
  let clearDownloading: (() => void) | null = null;
  let delayMs = ARTIFACT_OBJECT_DOWNLOADING_POLL_LANE.initialDelayMs;
  try {
    for (;;) {
      signal.throwIfAborted();
      const response = await scope.client.requestWithSignal(
        "epic.fetchArtifactAttachment",
        { epicId: scope.epicId, artifactId: scope.artifactId, hash },
        signal,
      );
      signal.throwIfAborted();
      if (response.ok) return bytesFromFoundAttachment(hash, response);
      if (response.reason === "missing") return null;
      clearDownloading ??= markIdentityDownloading(identity);
      await waitUnlessAborted(delayMs, signal, "Image fetch was cancelled.");
      delayMs = Math.min(
        delayMs * 2,
        ARTIFACT_OBJECT_DOWNLOADING_POLL_LANE.maxDelayMs,
      );
    }
  } catch (error: unknown) {
    if (error instanceof HostRpcError && error.code === "E_HOST_UNSUPPORTED") {
      if (
        buildKey !== null &&
        !signal.aborted &&
        probeGeneration === artifactHostSupportGeneration
      ) {
        hostBuildsWithoutArtifactAttachmentFetch.add(buildKey);
      }
      return null;
    }
    throw error;
  } finally {
    clearDownloading?.();
  }
}

let artifactImageReadIdentity = new AbortController();

/** Cancel reads that still hold the outgoing account's attachment scope. */
export function resetEpicImageFetcherIdentity(): void {
  artifactImageReadIdentity.abort();
  artifactImageReadIdentity = new AbortController();
}

/** Loads an artifact image from the host that serves its task. */
export function useEpicImageFetcher(): ScopedImageBytesFetcher {
  const handle = useMaybeOpenEpicHandle();
  const scope = useArtifactAttachmentScope();
  const viewerUserId = useAuthStore(
    (state) => state.contextMetadata?.userId ?? null,
  );
  const identitySignal = artifactImageReadIdentity.signal;
  return useMemo(
    () => epicImageFetcher(handle, scope, viewerUserId, { identitySignal }),
    [handle, scope, viewerUserId, identitySignal],
  );
}

export function epicImageFetcher(
  handle: OpenEpicStoreHandle | null,
  scope: ArtifactAttachmentScopeValue | null,
  viewerUserId: string | null,
  {
    identitySignal,
    limitHostRead,
  }: {
    identitySignal: AbortSignal;
    limitHostRead?: (read: ImageBytesFetcher) => ImageBytesFetcher;
  },
): ScopedImageBytesFetcher {
  const persistenceScopeKey = epicAttachmentScopeKey(handle, scope);
  // Persistence already partitions by account. The in-memory blob cache and
  // download progress must share a key that includes the viewer.
  const viewerScopeKey = JSON.stringify([persistenceScopeKey, viewerUserId]);
  const fetch: ImageBytesFetcher = async (h, signal) => {
    const fromHost = await readArtifactAttachmentFromHost(
      scope,
      h,
      buildScopedImageCacheKey(viewerScopeKey, h),
      signal,
    );
    if (fromHost === null) {
      throw new Error(`Image attachment ${h} unavailable`);
    }
    return fromHost;
  };
  const persisted = persistTranscriptImageBytes({
    scopeKey: persistenceScopeKey,
    fetch: limitHostRead?.(fetch) ?? fetch,
  });
  return {
    scopeKey: viewerScopeKey,
    fetch: async (hash, callerSignal) => {
      if (handle === null) {
        throw new ImageSourceNotReadyError(
          "Open the task to load this attachment.",
        );
      }
      const composed = signalUntilIdentityChanges(callerSignal, identitySignal);
      try {
        return await persisted.fetch(hash, composed.signal);
      } finally {
        composed.clear();
      }
    },
  };
}

/**
 * The artifact and its serving host define the cache scope. An unscoped
 * reader uses a separate empty artifact segment.
 */
function epicAttachmentScopeKey(
  handle: OpenEpicStoreHandle | null,
  scope: ArtifactAttachmentScopeValue | null,
): string {
  return JSON.stringify([
    "epic-attachment",
    scope?.hostId ?? "",
    scope?.epicId ?? handle?.epicId ?? "",
    scope?.artifactId ?? "",
  ]);
}

/**
 * Forward both aborts and release both listeners when the fetch settles.
 * The mobile deployment floor does not support AbortSignal.any.
 */
function signalUntilIdentityChanges(
  callerSignal: AbortSignal,
  identitySignal: AbortSignal,
): { readonly signal: AbortSignal; readonly clear: () => void } {
  const noop = (): void => {};
  if (identitySignal.aborted) return { signal: identitySignal, clear: noop };
  if (callerSignal.aborted) return { signal: callerSignal, clear: noop };
  const controller = new AbortController();
  const detach = (): void => {
    callerSignal.removeEventListener("abort", forward);
    identitySignal.removeEventListener("abort", forward);
  };
  const forward = (): void => {
    detach();
    controller.abort();
  };
  callerSignal.addEventListener("abort", forward);
  identitySignal.addEventListener("abort", forward);
  return { signal: controller.signal, clear: detach };
}

/**
 * Resolves an ARTIFACT image attachment's `src`: persisted images (`hash`)
 * resolve through {@link useEpicImageFetcher} into a shared blob URL via the
 * content-addressed cache; draft/optimistic images use their inline `dataUrl`.
 * A persisted image its host doesn't have becomes unavailable after the grace
 * window, but the underlying acquisition remains recoverable when bytes arrive
 * later. Without an answer it reads as loading.
 *
 * While the host says it is downloading the bytes the image reads as loading,
 * however long that takes: even if the window had already run out before the
 * host first said so. No window runs meanwhile, and a fresh one
 * starts when the download ends. The window runs here rather than in the blob
 * hook, so neither restarts the acquisition or its retry ladder.
 */
export function useAttachmentBlobSrc(
  hash: string | null,
  mediaType: string,
  dataUrl: string | null,
): AttachmentBlobSrcState {
  const fetcher = useEpicImageFetcher();
  const imageWaitsFor = useArtifactAttachmentScope()?.imageWaitsFor ?? null;
  const subscribeRetry = use(ArtifactImageRetryContext);
  const identity =
    hash === null ? null : buildScopedImageCacheKey(fetcher.scopeKey, hash);
  const graceWindow = useSyncExternalStore(
    useCallback(
      (onChange: () => void) =>
        identity === null
          ? () => {}
          : subscribeDownloadWatch(identity, onChange),
      [identity],
    ),
    () => (identity === null ? 0 : graceWindowOf(identity)),
  );
  const blob = useMountedArtifactImageBlobUrlState(
    hash,
    mediaType,
    fetcher,
    subscribeRetry,
  );
  const graceExpired = useGraceWindowExpired(identity, graceWindow);
  const state = attachmentBlobSrcState(hash, mediaType, dataUrl, blob);
  if (state.status === "ready" || hash === null) return state;
  if (state.status === "unavailable" && graceWindow !== null && graceExpired)
    return state;
  return imageWaitsFor === null
    ? { status: "loading", src: null }
    : { status: "computer-offline", src: null, message: imageWaitsFor };
}

/**
 * The same resolution, for an image rendered inside a CHAT: bytes come off the
 * chat plane (`epic.readChatAttachment` on the tile's host) with the epic doc
 * as the legacy fallback. The chat scope comes from
 * `ChatAttachmentScopeContext`; see `use-chat-image-fetcher.ts` for the chain
 * and why the chat id is part of it. Outside a chat tile there is no scope, and
 * this degrades to the doc-replica read those surfaces already used.
 */
export function useChatAttachmentBlobSrc(
  hash: string | null,
  mediaType: string,
  dataUrl: string | null,
): AttachmentBlobSrcState {
  const source = useChatImageFetcher(true);
  const fetcher = useMemo(() => withSentPictures(source), [source]);
  const scope = useChatAttachmentScope();
  const blob = useImageBlobUrlState(hash, mediaType, fetcher);
  const message = hash === null ? null : chatImageWaitsFor(scope, blob.status);
  if (message !== null)
    return { status: "computer-offline", src: null, message };
  // A message can be on screen before the computer has its picture.
  if (hash !== null && blob.status === "unavailable" && blob.mayStillCome)
    return { status: "loading", src: null };
  return attachmentBlobSrcState(hash, mediaType, dataUrl, blob);
}

function attachmentBlobSrcState(
  hash: string | null,
  mediaType: string,
  dataUrl: string | null,
  blob: ImageBlobUrlState,
): AttachmentBlobSrcState {
  if (hash !== null) {
    return blob.status === "ready"
      ? { status: "ready", src: blob.url, mediaType: blob.mediaType }
      : { status: blob.status, src: null };
  }
  return dataUrl === null
    ? { status: "unavailable", src: null }
    : { status: "ready", src: dataUrl, mediaType };
}
