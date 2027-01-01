/**
 * A draft-aware byte source for surfaces that render an image a composer is
 * still holding.
 *
 * A fresh paste may exist only in this window. The chat fetcher can read
 * local images, but the artifact host may have no copy and the epic
 * fetcher has no composer-store fallback.
 *
 * `resolveDraftImageBytes` is the missing source. It is composed with an
 * existing fetcher rather than replacing one, because a composer's document can
 * legitimately hold both kinds of hash at once - a fresh paste beside an image
 * carried in from a sent message - and which one a given node is, is not
 * something the node itself says.
 */
import { useMemo } from "react";

import type {
  ImageBytesResult,
  ScopedImageBytesFetcher,
} from "@/lib/attachments/image-blob-cache";
import { draftImageByteTargetForHost } from "@/lib/drafts/draft-image-byte-target";
import { resolveDraftImageBytes } from "@/lib/drafts/resolve-draft-image-bytes";

/**
 * A fetcher that asks draft custody FIRST and falls back to `base`.
 *
 * The epic fetcher polls while the host reports `downloading`. Checking
 * draft custody first avoids delaying a local hit behind those retries.
 *
 * The composed source gets its OWN cache namespace. Its bytes can come from
 * this window's image partition, which is not the subject `base.scopeKey`
 * names; sharing a key would let a hash authorized against one subject be
 * served from the other's bytes, which is the exact aliasing every scoped
 * fetcher in this directory is keyed to prevent.
 */
export function useDraftFirstImageFetcher(
  base: ScopedImageBytesFetcher,
  hostId: string | null,
): ScopedImageBytesFetcher {
  return useMemo<ScopedImageBytesFetcher>(
    () => ({
      scopeKey: JSON.stringify(["draft-image", hostId ?? "", base.scopeKey]),
      abortUnobservedFetch: true,
      fetch: async (hash, signal): Promise<ImageBytesResult> => {
        // The target is resolved per FETCH: a draft mirror is acquired and
        // released as tiles mount, so one captured at render time can name a
        // session that is already gone.
        const bytes = await resolveDraftImageBytes(hash, {
          ...draftImageByteTargetForHost(hostId),
          waitSignal: signal,
        });
        signal.throwIfAborted();
        if (bytes !== null) {
          // The draft stores keep raw bytes with no sniffed header, so this
          // leg has no media-type verdict of its own and the chip's declared
          // type stands - the same answer the landing fetcher gives.
          return { bytes, mediaType: null };
        }
        return base.fetch(hash, signal);
      },
    }),
    [base, hostId],
  );
}
