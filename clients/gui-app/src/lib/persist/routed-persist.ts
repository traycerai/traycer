import { persist, type PersistOptions } from "zustand/middleware";
import type { StateCreator, StoreMutatorIdentifier } from "zustand/vanilla";
import {
  registerRoutedBaseline,
  withPreferenceBaseline,
} from "./preference-storage";

type Mutators = [StoreMutatorIdentifier, unknown][];

/** Re-read a persisted store's record through zustand's own rehydrate. */
function rehydrateStore(api: object): void {
  const persistApi: unknown = Reflect.get(api, "persist");
  if (typeof persistApi !== "object" || persistApi === null) return;
  const rehydrate: unknown = Reflect.get(persistApi, "rehydrate");
  if (typeof rehydrate !== "function") return;
  const pending: unknown = Reflect.apply(rehydrate, persistApi, []);
  if (pending instanceof Promise) pending.catch(() => undefined);
}

/**
 * Carry the previous projected state along the synchronous persistence call.
 * After a heard clear, a store that kept its state puts all of it back on its
 * next write, as the state the removed record starts as.
 */
export function persistRouted<
  T,
  Before extends Mutators = [],
  After extends Mutators = [],
  Projection = T,
>(
  initialize: StateCreator<T, [...Before, ["zustand/persist", unknown]], After>,
  options: PersistOptions<T, Projection>,
): StateCreator<T, Before, [["zustand/persist", Projection], ...After]> {
  const storage = options.storage;
  if (storage === undefined) return persist(initialize, options);
  let previous: string | undefined;
  let forgotten = false;
  const project = (state: T): void => {
    const persisted =
      options.partialize === undefined ? state : options.partialize(state);
    previous = JSON.stringify(persisted);
  };
  const source: typeof initialize = (set, get, api) => {
    const state = initialize(set, get, api);
    project(state);
    registerRoutedBaseline(options.name, {
      forget: () => {
        forgotten = true;
      },
      rehydrate: () => {
        rehydrateStore(api);
      },
    });
    return state;
  };
  return persist(source, {
    ...options,
    merge: (persisted, current) => {
      const state =
        options.merge === undefined
          ? { ...current, ...(persisted as object) }
          : options.merge(persisted, current);
      project(state);
      return state;
    },
    storage: {
      ...storage,
      setItem: (name, value) => {
        const before = previous;
        const reput = forgotten;
        previous = JSON.stringify(value.state);
        forgotten = false;
        return withPreferenceBaseline(name, before, reput, () =>
          storage.setItem(name, value),
        );
      },
    },
  });
}
