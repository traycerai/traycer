import {
  accountPreferenceStorage,
  accountPreferencesServedByMainProcess,
  resetAccountPreferenceStores,
} from "@/lib/persist/preference-storage";
import {
  adoptLegacyPersistedKey,
  type PersistLifecycleStore,
} from "@/lib/persist/zustand-persist-lifecycle";

/**
 * `retargetPersistedStore` for a per-account store, which reads through
 * `accountPreferenceStorage`. On the desktop the account's load reports the
 * old email-named bucket beside the account's own, and the store reads
 * nothing until the account's records install; the edge rehydrates it then.
 */
export function retargetAccountPreferenceStore<State>(input: {
  readonly store: PersistLifecycleStore<State>;
  readonly name: string;
  /** As `retargetPersistedStore`'s: the email-named key, or `null` for none. */
  readonly legacyName: string | null;
}): void {
  const servedByMainProcess = accountPreferencesServedByMainProcess();
  if (!servedByMainProcess) {
    adoptLegacyPersistedKey(input.name, input.legacyName);
  }
  input.store.persist.setOptions({ name: input.name });
  if (accountPreferenceStorage.getItem(input.name) === null) {
    const reset = (): void => {
      input.store.setState(input.store.getInitialState());
    };
    // On the desktop an empty copy may be a record still on its way: the
    // reset is no edit, so it must not wait as one and replace that record.
    if (servedByMainProcess) {
      resetAccountPreferenceStores(reset);
    } else {
      reset();
    }
    return;
  }
  void input.store.persist.rehydrate();
}
