import { useSyncExternalStore } from "react";
import type { Readable } from "./plane";

/** Draws again only when the value changes. Pass the same `readable` object. */
export function useReadable<T>(readable: Readable<T>): T {
  return useSyncExternalStore(readable.subscribe, readable.get, readable.get);
}
