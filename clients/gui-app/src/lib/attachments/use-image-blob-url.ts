import { useEffect, useState } from "react";

import type { SubscribeImageRetry } from "@/lib/attachments/artifact-image-retry-context";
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

export const IMAGE_UNAVAILABLE_GRACE_MS = 12_000;
export const IMAGE_FETCH_RETRY_BASE_MS = 250;
export const IMAGE_FETCH_RETRY_MAX_MS = 2_000;
export const IMAGE_FETCH_MAX_ATTEMPTS = 4;
const ARTIFACT_IMAGE_RETRY_MAX_MS = 60_000;

interface ImageBlobAcquisitionOptions {
  readonly unavailableAfterMs: number | null;
  readonly subscribeRetry: SubscribeImageRetry | null;
}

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
  return useImageBlobUrlState(hash, mediaType, fetcher, null).url;
}

/**
 * Resolves the same shared blob URL while preserving the difference between a
 * hash that is still within its sync grace window and one that has remained
 * absent long enough to be called unavailable.
 *
 * A pending fetch stays alive after the unavailable transition, so a late Yjs
 * attachment-map update can still resolve it. Rejected acquisitions (for
 * example, an open-epic store being disposed during mount) receive a finite
 * retry budget, then rest in unavailable until a dependency change or remount
 * starts a fresh acquisition.
 */
export function useImageBlobUrlState(
  hash: string | null,
  mediaType: string,
  fetcher: ScopedImageBytesFetcher,
  unavailableAfterMs: number | null,
): ImageBlobUrlState {
  return useImageBlobAcquisition(hash, mediaType, fetcher, {
    unavailableAfterMs,
    subscribeRetry: null,
  });
}

export function useMountedArtifactImageBlobUrlState(
  hash: string | null,
  mediaType: string,
  fetcher: ScopedImageBytesFetcher,
  subscribeRetry: SubscribeImageRetry,
): ImageBlobUrlState {
  return useImageBlobAcquisition(hash, mediaType, fetcher, {
    unavailableAfterMs: null,
    subscribeRetry,
  });
}

function useImageBlobAcquisition(
  hash: string | null,
  mediaType: string,
  fetcher: ScopedImageBytesFetcher,
  { unavailableAfterMs, subscribeRetry }: ImageBlobAcquisitionOptions,
): ImageBlobUrlState {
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
    let attemptCount = 0;
    let retryDelay = IMAGE_FETCH_RETRY_BASE_MS;
    let retryTimer: number | null = null;
    let unsubscribeRetry: (() => void) | undefined;
    let cancelUnavailable: (() => void) | null = null;
    let currentLease: ImageBlobLease | null = null;

    if (unavailableAfterMs !== null) {
      const unavailableTimer = window.setTimeout(() => {
        if (active) {
          setResolved({
            identity,
            state: { status: "unavailable", url: null },
          });
        }
      }, unavailableAfterMs);
      cancelUnavailable = () => window.clearTimeout(unavailableTimer);
    }

    const acquire = (): void => {
      if (subscribeRetry === null) attemptCount += 1;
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
      lease.promise
        .then((resolution) => {
          if (!active || currentLease !== lease) return;
          unsubscribeRetry?.();
          unsubscribeRetry = undefined;
          cancelUnavailable?.();
          cancelUnavailable = null;
          setResolved({
            identity,
            state: {
              status: "ready",
              url: resolution.url,
              mediaType: resolution.mediaType,
            },
          });
        })
        .catch(() => {
          if (!active || currentLease !== lease) return;
          if (
            subscribeRetry === null &&
            attemptCount >= IMAGE_FETCH_MAX_ATTEMPTS
          ) {
            cancelUnavailable?.();
            cancelUnavailable = null;
            setResolved({
              identity,
              state: { status: "unavailable", url: null },
            });
            return;
          }
          retryTimer = window.setTimeout(() => {
            retryTimer = null;
            acquire();
          }, retryDelay);
          retryDelay = Math.min(
            retryDelay * 2,
            subscribeRetry === null
              ? IMAGE_FETCH_RETRY_MAX_MS
              : ARTIFACT_IMAGE_RETRY_MAX_MS,
          );
        });
    };

    acquire();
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
      unsubscribeRetry?.();
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      cancelUnavailable?.();
      currentLease?.release();
    };
  }, [hash, identity, mediaType, fetcher, unavailableAfterMs, subscribeRetry]);

  // Only surface state that belongs to the current hash AND subject, so either
  // changing shows loading (not the previous image) until the new blob
  // resolves.
  return resolved !== null && resolved.identity === identity
    ? resolved.state
    : { status: "loading", url: null };
}
