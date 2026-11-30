import { useCallback, useSyncExternalStore } from "react";

import { bytesToBase64 } from "@/lib/composer/image-base64";

/**
 * The bytes of sent images, by hash, for their clipboard twins
 * (`SentImageClipboardTwin`). A sent image is held by hash, which a prompt box
 * cannot always resolve, so a copy of it has to carry its bytes; and a copy is
 * written at once, so they are fetched ahead of it, when a press or a
 * selection reaches the message (`useSentMessageSelection`). They are kept
 * while a twin of that image is drawn.
 */
const base64ByHash = new Map<string, string>();
const watchersByHash = new Map<string, Set<() => void>>();
const fetchingHashes = new Set<string>();

export function fetchSentImageBytes(
  hash: string,
  resolveImageBytes: (hash: string) => Promise<Uint8Array | null>,
): void {
  if (!watchersByHash.has(hash) || base64ByHash.has(hash)) return;
  if (fetchingHashes.has(hash)) return;
  fetchingHashes.add(hash);
  void resolveImageBytes(hash).then((bytes) => {
    fetchingHashes.delete(hash);
    const watchers = watchersByHash.get(hash);
    if (bytes === null || watchers === undefined) return;
    base64ByHash.set(hash, bytesToBase64(bytes));
    for (const notify of watchers) notify();
  });
}

/** The image's bytes as base64 once fetched; `null` before, or with no hash. */
export function useSentImageBytes(hash: string | null): string | null {
  const subscribe = useCallback(
    (notify: () => void) => {
      if (hash === null) return () => undefined;
      const watchers = watchersByHash.get(hash) ?? new Set<() => void>();
      watchersByHash.set(hash, watchers);
      watchers.add(notify);
      return () => {
        watchers.delete(notify);
        if (watchers.size > 0) return;
        // Nothing of the image is drawn any more: a twin drawn later fetches
        // afresh rather than wait on a fetch begun for this one.
        watchersByHash.delete(hash);
        base64ByHash.delete(hash);
        fetchingHashes.delete(hash);
      };
    },
    [hash],
  );
  return useSyncExternalStore(subscribe, () =>
    hash === null ? null : (base64ByHash.get(hash) ?? null),
  );
}
