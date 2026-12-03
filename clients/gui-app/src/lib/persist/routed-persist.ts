import { persist, type PersistOptions } from "zustand/middleware";
import type { StateCreator, StoreMutatorIdentifier } from "zustand/vanilla";
import {
  registerRoutedBaseline,
  withPreferenceBaseline,
} from "./preference-storage";

const projecting = new Set<string>();

/** Change a window's local projection while the durable source remains in main. */
export function projectRoutedStore(name: string, project: () => void): void {
  const nested = projecting.has(name);
  projecting.add(name);
  try {
    project();
  } finally {
    if (!nested) projecting.delete(name);
  }
}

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
 * A record a clear or another window removed puts the store back on its
 * initial state, so its next write is a fresh store's first write.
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
  const project = (state: T): void => {
    const persisted =
      options.partialize === undefined ? state : options.partialize(state);
    previous = JSON.stringify(persisted);
  };
  const source: typeof initialize = (set, get, api) => {
    const state = initialize(set, get, api);
    project(state);
    registerRoutedBaseline(options.name, {
      reset: () => {
        api.setState(api.getInitialState(), true);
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
        previous = JSON.stringify(value.state);
        if (projecting.has(name)) return;
        return withPreferenceBaseline(name, before, () =>
          storage.setItem(name, value),
        );
      },
    },
  });
}
