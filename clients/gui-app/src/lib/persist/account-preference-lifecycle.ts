import {
  accountPreferenceStorage,
  accountPreferencesAdoptInMainProcess,
} from "@/lib/persist/preference-storage";
import {
  adoptLegacyPersistedKey,
  type PersistLifecycleStore,
} from "@/lib/persist/zustand-persist-lifecycle";

/**
 * `retargetPersistedStore` for a per-account store, which reads through
 * `accountPreferenceStorage`. On the desktop the main process adopts the old
 * email-named bucket when it loads the account's records, and the store reads
 * nothing until they are installed; the readiness gate rehydrates it then.
 */
export function retargetAccountPreferenceStore<State>(input: {
  readonly store: PersistLifecycleStore<State>;
  readonly name: string;
  /** As `retargetPersistedStore`'s: the email-named key, or `null` for none. */
  readonly legacyName: string | null;
}): void {
  if (!accountPreferencesAdoptInMainProcess()) {
    adoptLegacyPersistedKey(input.name, input.legacyName);
  }
  input.store.persist.setOptions({ name: input.name });
  if (accountPreferenceStorage.getItem(input.name) === null) {
    input.store.setState(input.store.getInitialState());
    return;
  }
  void input.store.persist.rehydrate();
}
