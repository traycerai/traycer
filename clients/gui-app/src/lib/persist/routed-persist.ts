import {
  persist,
  type PersistOptions,
  type PersistStorage,
  type StorageValue,
} from "zustand/middleware";
import type { StateCreator, StoreMutatorIdentifier } from "zustand/vanilla";
import {
  preferenceStorage,
  registerRoutedBaseline,
  withPreferenceBaseline,
  type PreferenceJson,
  type PreferenceRecordValue,
  type RoutedProjection,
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

/** Whether what `name`'s store holds now is only shown, not written to main. */
export function isProjectingRoutedStore(name: string): boolean {
  return projecting.has(name);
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

const recordStorages = new WeakSet<object>();

/**
 * Whether a persisted value is a record. Its members are JSON by the store's
 * contract (`routedRecordStorage`); only the outer shape is checked.
 */
function isRecordValue(value: unknown): value is PreferenceRecordValue {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStorageValue<S>(
  value: PreferenceJson | null,
): value is PreferenceRecordValue & StorageValue<S> {
  return isRecordValue(value) && Object.hasOwn(value, "state");
}

/**
 * The storage of a routed store that keeps its record as a JSON value: a
 * write hands the window's copy the value the store projected, and a read
 * hands the store the copy's value, so neither serializes nor parses the
 * whole record. The store's `partialize` must return what `JSON.parse` of
 * its text would give back: no `undefined` member, no non-finite number, no
 * `toJSON`. Neither side changes a value after handing it over; a read is
 * shared with the window's copy.
 */
export function routedRecordStorage<S>(
  gate: {
    readonly isEnabled: () => boolean;
  } | null,
): PersistStorage<S> {
  const storage: PersistStorage<S> = {
    getItem: (name) => {
      if (gate !== null && !gate.isEnabled()) return null;
      const record = preferenceStorage.getRecord(name);
      return isStorageValue<S>(record) ? record : null;
    },
    setItem: (name, { state, version }) => {
      if (gate !== null && !gate.isEnabled()) return;
      if (!isRecordValue(state)) {
        throw new Error(`a routed record's state is not an object: ${name}`);
      }
      preferenceStorage.setRecord(
        name,
        version === undefined ? { state } : { state, version },
      );
    },
    removeItem: (name) => {
      if (gate !== null && !gate.isEnabled()) return;
      preferenceStorage.removeItem(name);
    },
  };
  recordStorages.add(storage);
  return storage;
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
  // Through a record storage the projection is its own baseline: the diff
  // compares values, and a row the store did not change is the same value.
  const asValue = recordStorages.has(storage);
  const baseline = (persisted: unknown): RoutedProjection | undefined => {
    if (!asValue) return JSON.stringify(persisted);
    return isRecordValue(persisted) ? persisted : undefined;
  };
  let previous: RoutedProjection | undefined;
  const project = (state: T): void => {
    previous = baseline(
      options.partialize === undefined ? state : options.partialize(state),
    );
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
        previous = baseline(value.state);
        if (projecting.has(name)) return;
        return withPreferenceBaseline(name, before, () =>
          storage.setItem(name, value),
        );
      },
    },
  });
}
