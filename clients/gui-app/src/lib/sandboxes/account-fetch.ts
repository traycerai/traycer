import {
  accountRequestLink,
  type AccountLink,
} from "@traycer/protocol/host-transport/remote/delivery-marks";
import type { QueryKey } from "@tanstack/react-query";

export type { AccountLink };
type Dispatch = (link: AccountLink) => void;

// The cache supplies the same key object on every attempt. A computer press
// can join a read already out, so retain its wire link only for the life of
// the key, without logging anything or holding a reference to the query.
const links = new WeakMap<QueryKey, AccountLink>();
const listeners = new WeakMap<QueryKey, Set<Dispatch>>();

export function observeAccountFetch(key: QueryKey, listener: Dispatch) {
  const entry = listeners.get(key) ?? new Set<Dispatch>();
  listeners.set(key, entry);
  entry.add(listener);
  return {
    link: links.get(key),
    stop() {
      entry.delete(listener);
      if (!entry.size) listeners.delete(key);
    },
  };
}

export function accountFetch(key: QueryKey, signal: AbortSignal): void {
  const link = accountRequestLink(signal);
  links.set(key, link);
  listeners.get(key)?.forEach((listener) => listener(link));
}
