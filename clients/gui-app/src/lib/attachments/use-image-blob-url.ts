import { mayHaveSentPicture } from "./sent-chat-pictures";
import { transcriptImageIndexed } from "./transcript-image-bytes-store";
import { hasLandingImageBytes } from "@/lib/composer/landing-image-store";
import { queueChatThumbnail } from "./chat-thumbnail-queue";
import { useEffect, useState, type RefObject } from "react";

import type { SubscribeImageRetry } from "@/lib/attachments/artifact-image-retry-context";
import {
  canImageStillCome,
  ChatImageMissingError,
} from "@/lib/attachments/can-image-still-come";
import {
  buildScopedImageCacheKey,
  imageBlobCache,
  type ImageBlobLease,
  type ScopedImageBytesFetcher,
} from "@/lib/attachments/image-blob-cache";

export type ImageBlobUrlState =
  | { readonly status: "loading"; readonly url: null }
  | { readonly status: "unavailable"; readonly url: null }
  | {
      readonly status: "ready";
      readonly url: string;
      /**
       * The type the Blob behind `url` was actually created with - the byte
       * source's sniffed verdict when it had one, else the `mediaType` passed
       * in. Anything that branches on format (SVG sanitization) must read this
       * rather than the caller's own argument; see `ImageBlobResolution`.
       */
      readonly mediaType: string;
    };

export const IMAGE_FETCH_RETRY_BASE_MS = 250;
export const IMAGE_FETCH_RETRY_MAX_MS = 2_000;
export const IMAGE_FETCH_MAX_ATTEMPTS = 4;
const CHAT_IMAGE_RECOVERY_DELAYS_MS = [2_000, 4_000, 8_000, 16_000];
const LASTING_IMAGE_RETRY_MAX_MS = 60_000;

/**
 * Resolve a chat image's content hash to a shared `blob:` URL, fetching its
 * bytes once via `fetcher` (the tab-scoped host's `attachments.read`). Every
 * component that renders the same hash UNDER THE SAME SUBJECT shares one blob
 * and one cache reference; the URL is released on unmount and revoked once
 * nothing holds it.
 *
 * `fetcher` must be referentially stable (wrap in `useMemo`) so the effect does
 * not re-acquire on every render.
 */
export function useImageBlobUrl(
  hash: string | null,
  mediaType: string,
  fetcher: ScopedImageBytesFetcher,
): string | null {
  return useImageBlobUrlState(hash, mediaType, fetcher).url;
}

/**
 * Resolves the same shared blob URL while preserving the difference between an
 * image that can still come and one that is unavailable.
 *
 * Only an answer makes an image unavailable. A pending fetch reads as loading
 * however long it takes, and so does one that found nobody to ask: it is
 * repeated without end. Every other failure spends a finite retry budget, then
 * rests in unavailable. A missing chat picture gets a few more background
 * attempts and can also recover when another reader finds it.
 */
export function useImageBlobUrlState(
  hash: string | null,
  mediaType: string,
  fetcher: ScopedImageBytesFetcher,
): ImageBlobUrlState {
  return useImageBlobAcquisition(hash, mediaType, fetcher, {});
}

export function useMountedArtifactImageBlobUrlState(
  hash: string | null,
  mediaType: string,
  fetcher: ScopedImageBytesFetcher,
  subscribeRetry: SubscribeImageRetry,
): ImageBlobUrlState {
  return useImageBlobAcquisition(hash, mediaType, fetcher, { subscribeRetry });
}

export function useImageBlobAcquisition(
  hash: string | null,
  mediaType: string,
  fetcher: ScopedImageBytesFetcher,
  options: {
    readonly subscribeRetry?: SubscribeImageRetry;
    readonly thumbnail?: RefObject<HTMLElement | null> | null;
  },
): ImageBlobUrlState {
  const subscribeRetry = options.subscribeRetry ?? null;
  const thumbnail = options.thumbnail;
  // Keyed by the full cache identity, not the hash. The SUBJECT can change
  // while the hash stays put - the same image referenced from a second
  // artifact, or a tile rebound to another host - and a hash-keyed gate would
  // keep painting the previous subject's resolved blob throughout the new
  // one's fetch, which is the exact byte-for-byte disclosure the scoped key
  // above exists to prevent, merely arriving through React state instead of
  // the cache.
  const [resolved, setResolved] = useState<{
    identity: string;
    state: ImageBlobUrlState;
  } | null>(null);
  const identity =
    hash === null ? null : buildScopedImageCacheKey(fetcher.scopeKey, hash);

  useEffect(() => {
    if (hash === null || identity === null) return;
    let active = true;
    // A local lookup can settle after clear() has cancelled every registered
    // retry but before this reader unmounts. Never register a new one then.
    const generation = imageBlobCache.generation;
    const current = () => active && imageBlobCache.generation === generation;
    let refusals = 0;
    let retryDelay = IMAGE_FETCH_RETRY_BASE_MS;
    let retryTimer: number | null = null;
    let unsubscribeRetry: (() => void) | undefined;
    let finishThumbnail: (() => void) | undefined;
    let currentLease: ImageBlobLease | null = null;

    const acquire = (): void => {
      if (!current()) return finishThumbnail?.();
      const lease = imageBlobCache.acquire(
        // The HASH, which is what the RPC is asked for. The subject still
        // scopes the cache entry - `acquire` serves a resolved or in-flight
        // entry without running this fetcher, so a bare-hash key would let the
        // first acquirer's authorization stand in for every later one's - but
        // it does that by deriving the key from `fetcher.scopeKey` itself.
        // Passing the scoped identity HERE asked the artifact/chat RPCs for
        // `["scope","sha256..."]` and no image ever resolved.
        hash,
        mediaType,
        fetcher,
        subscribeRetry !== null || fetcher.abortUnobservedFetch === true
          ? "while-mounted"
          : "grace",
      );
      currentLease = lease;
      if (finishThumbnail) {
        // A failed first attempt must release the queue even when the
        // thumbnail itself will keep retrying through a disconnection.
        void lease.promise.then(finishThumbnail, finishThumbnail);
      }
      lease.promise
        .then((resolution) => {
          if (!current() || currentLease !== lease) return;
          unsubscribeRetry?.();
          unsubscribeRetry = undefined;
          setResolved({
            identity,
            state: {
              status: "ready",
              url: resolution.url,
              mediaType: resolution.mediaType,
            },
          });
        })
        .catch((error: unknown) => {
          if (!current() || currentLease !== lease) return;
          const refused = !canImageStillCome(error);
          if (refused) refusals += 1;
          const budgetSpent = refusals >= IMAGE_FETCH_MAX_ATTEMPTS;
          if (refused && (subscribeRetry !== null || budgetSpent)) {
            setResolved({
              identity,
              state: { status: "unavailable", url: null },
            });
            if (subscribeRetry === null) {
              if (!(error instanceof ChatImageMissingError)) return;
              // The message can arrive before the image. Race a finite number
              // of later checks with a successful read in this exact scope.
              // Acquire our own lease so closing the viewer cannot revoke it.
              unsubscribeRetry = imageBlobCache.retryWhenResolved(
                identity,
                CHAT_IMAGE_RECOVERY_DELAYS_MS.at(
                  refusals - IMAGE_FETCH_MAX_ATTEMPTS,
                ),
                acquire,
              );
              return;
            }
          }
          retryTimer = window.setTimeout(() => {
            retryTimer = null;
            acquire();
          }, retryDelay);
          retryDelay = Math.min(
            retryDelay * 2,
            refused && subscribeRetry === null
              ? IMAGE_FETCH_RETRY_MAX_MS
              : LASTING_IMAGE_RETRY_MAX_MS,
          );
        });
    };

    const button = thumbnail?.current;
    if (
      button &&
      !imageBlobCache.hasEntry(identity) &&
      !mayHaveSentPicture(fetcher.scopeKey, hash) &&
      !hasLandingImageBytes(hash)
    ) {
      finishThumbnail = queueChatThumbnail(button, acquire);
      // A cold window may still be opening its disk cache. Promote a queued
      // hit without holding up visible reads or fetching the bytes twice.
      if (finishThumbnail) {
        void transcriptImageIndexed(identity).then((indexed) => {
          if (!indexed || !current() || currentLease !== null) return;
          finishThumbnail?.();
          finishThumbnail = undefined;
          acquire();
        });
      }
    } else acquire();
    unsubscribeRetry = subscribeRetry?.(() => {
      retryDelay = IMAGE_FETCH_RETRY_BASE_MS;
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer);
        retryTimer = null;
      }
      const previous = currentLease;
      currentLease = null;
      if (previous !== null) {
        // Another reader can already have replaced this shared acquisition
        // on the same wake. Retire only the attempt we were waiting for.
        imageBlobCache.supersedePending(
          fetcher.scopeKey,
          hash,
          previous.promise,
        );
        previous.release();
      }
      acquire();
    });
    return () => {
      active = false;
      finishThumbnail?.();
      unsubscribeRetry?.();
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      currentLease?.release();
      // What one source refused, the next one may have.
      setResolved((current) =>
        current?.state.status === "unavailable" ? null : current,
      );
    };
  }, [hash, identity, mediaType, fetcher, subscribeRetry, thumbnail]);

  // Only surface state that belongs to the current hash AND subject, so either
  // changing shows loading (not the previous image) until the new blob
  // resolves.
  return resolved !== null && resolved.identity === identity
    ? resolved.state
    : { status: "loading", url: null };
}
