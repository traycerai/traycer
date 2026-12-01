import { persist, type PersistOptions } from "zustand/middleware";
import type { StateCreator, StoreMutatorIdentifier } from "zustand/vanilla";
import { withPreferenceBaseline } from "./preference-storage";

type Mutators = [StoreMutatorIdentifier, unknown][];

/** Carry the previous projected state along the synchronous persistence call. */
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
        return withPreferenceBaseline(name, before, () =>
          storage.setItem(name, value),
        );
      },
    },
  });
}
