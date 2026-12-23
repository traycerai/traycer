import { recordMapStoragePrefix } from "@/lib/persist/keys";
import { undeliveredSendStoreOf } from "@traycer-clients/shared/undelivered-sends-operations";
import {
  desktopUndeliveredSends,
  onUndeliveredSendsChange,
  onUndeliveredSendsReload,
} from "@/lib/persist/undelivered-sends-port";
import {
  isRoutedPreferenceKey,
  preferenceStorage,
} from "@/lib/persist/preference-storage";

/**
 * Make a persisted store pick up ANOTHER window's writes to it.
 *
 * `localStorage` fires `storage` in every other window of the origin, never in
 * the one that wrote - so a second window holds whatever it hydrated at start
 * until something re-reads the key. The settings store has done this since it
 * shipped; the layout and left-panel stores had not, which is fine while every
 * writer is a Settings page the user has open in one window and wrong the
 * moment an editor writes chrome preferences live in another.
 *
 * Idempotent per key, because module-load call sites cannot coordinate: two
 * imports of the same store must not leave two listeners rehydrating it twice
 * per event.
 */
const installedKeys = new Set<string>();

interface RehydratableStore<S> {
  readonly persist: { rehydrate: () => Promise<void> | void };
  readonly getInitialState: () => S;
  readonly setState: (state: S) => void;
}

export function installCrossWindowRehydrate<S>(
  store: RehydratableStore<S>,
  key: string,
): void {
  if (installedKeys.has(key)) return;
  if (typeof window === "undefined") return;
  installedKeys.add(key);
  if (desktopUndeliveredSends() && undeliveredSendStoreOf(key) === key) {
    followUndeliveredSends(store, key);
    return;
  }
  // A routed preference hears other windows through its storage, which on
  // the desktop is the main process rather than Local Storage. A record that
  // is gone puts the store back on its defaults: a rehydrate would keep
  // whatever this window holds, and its next write would bring the record
  // back. The storage drops that reset's own write.
  if (isRoutedPreferenceKey(key)) {
    preferenceStorage.subscribe(key, (notice) => {
      if (notice === "reset") {
        store.setState(store.getInitialState());
      } else {
        void store.persist.rehydrate();
      }
    });
    return;
  }
  window.addEventListener("storage", (event) => {
    // A `null` key is `localStorage.clear()`, which is every key at once,
    // this one included. A removed key (another window's Clear or sign-out)
    // puts the store back on its defaults: a rehydrate would keep what this
    // window holds, and its next write would bring the key back.
    if (event.key === null || (event.key === key && event.newValue === null)) {
      store.setState(store.getInitialState());
      return;
    }
    if (
      event.key === key ||
      event.key.startsWith(recordMapStoragePrefix(key))
    ) {
      void store.persist.rehydrate();
    }
  });
}

/**
 * For an undelivered-send store that follows no other window on the web and
 * the phone: on the desktop it follows main like the other two, because
 * main holds one copy for every window and a clear empties it.
 */
export function installDesktopUndeliveredSendsFollow<S>(
  store: RehydratableStore<S>,
  key: string,
): void {
  if (installedKeys.has(key) || !desktopUndeliveredSends()) return;
  installedKeys.add(key);
  followUndeliveredSends(store, key);
}

/**
 * Main names the keys another window, a clear or a recovered hold changed;
 * a write main refused or did not save asks for a reload of its own.
 */
function followUndeliveredSends<S>(
  store: RehydratableStore<S>,
  key: string,
): void {
  onUndeliveredSendsChange((keys) => {
    if (keys.some((changed) => undeliveredSendStoreOf(changed) === key)) {
      void store.persist.rehydrate();
    }
  });
  onUndeliveredSendsReload((stale) => {
    if (stale === key) void store.persist.rehydrate();
  });
}
