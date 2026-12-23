import { createContext, use, useCallback, useSyncExternalStore } from "react";

import { bytesToBase64 } from "@/lib/composer/image-base64";

/**
 * The bytes of one sent message's images, by hash, for their clipboard twins
 * (`SentImageClipboardTwin`). A sent image is held by hash, which a prompt box
 * cannot always resolve, so a copy of it has to carry its bytes; and a copy is
 * written at once, so they are fetched ahead of it, when a press or a
 * selection reaches the message (`useSentMessageSelection`). Each message
 * keeps its own, read through its own chat's reader, since that read is
 * authorized per chat; an image's bytes are kept while a twin of it is drawn.
 */
export interface SentImageBytes {
  readonly fetch: (
    hash: string,
    resolveImageBytes: (hash: string) => Promise<Uint8Array | null>,
  ) => void;
  readonly subscribe: (hash: string, notify: () => void) => () => void;
  readonly read: (hash: string) => string | null;
}

interface ImageBytesEntry {
  readonly watchers: Set<() => void>;
  base64: string | null;
  fetching: boolean;
}

export function createSentImageBytes(): SentImageBytes {
  const entries = new Map<string, ImageBytesEntry>();
  return {
    fetch: (hash, resolveImageBytes) => {
      const entry = entries.get(hash);
      if (entry === undefined || entry.base64 !== null || entry.fetching) {
        return;
      }
      entry.fetching = true;
      void resolveImageBytes(hash).then((bytes) => {
        // The twins it was fetched for are gone; a twin drawn since has an
        // entry of its own and fetches for it.
        if (entries.get(hash) !== entry) return;
        entry.fetching = false;
        if (bytes === null) return;
        entry.base64 = bytesToBase64(bytes);
        for (const notify of entry.watchers) notify();
      });
    },
    subscribe: (hash, notify) => {
      const entry = entries.get(hash) ?? {
        watchers: new Set<() => void>(),
        base64: null,
        fetching: false,
      };
      entries.set(hash, entry);
      entry.watchers.add(notify);
      return () => {
        entry.watchers.delete(notify);
        if (entry.watchers.size === 0) entries.delete(hash);
      };
    },
    read: (hash) => entries.get(hash)?.base64 ?? null,
  };
}

/** The message's store; absent outside a sent message, where twins keep their hash. */
export const SentImageBytesContext = createContext<SentImageBytes | null>(null);

/** The image's bytes as base64 once fetched; `null` before, or with no hash. */
export function useSentImageBytes(hash: string | null): string | null {
  const store = use(SentImageBytesContext);
  const subscribe = useCallback(
    (notify: () => void) =>
      store === null || hash === null
        ? () => undefined
        : store.subscribe(hash, notify),
    [store, hash],
  );
  return useSyncExternalStore(subscribe, () =>
    store === null || hash === null ? null : store.read(hash),
  );
}
