import {
  createContext,
  use,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";

interface Batch {
  readonly pending: boolean;
  readonly checked: ReadonlySet<string>;
  readonly failures: ReadonlyMap<string, string>;
}

export type Batches = ReadonlyMap<string, Batch>;
export const RemovalResults = createContext<
  readonly [Batches, Dispatch<SetStateAction<Batches>>] | null
>(null);

export function useRemovalBatch(scope: string) {
  const local = useState<Batches>(new Map());
  const [batches, setBatches] = use(RemovalResults) ?? local;
  const [picked, setPicked] = useState<ReadonlySet<string> | null>(null);
  const batch = batches.get(scope);

  function save(value: Batch | null) {
    setBatches((previous) => {
      if (!value && !previous.has(scope)) return previous;
      const next = new Map(previous);
      if (value) next.set(scope, value);
      else next.delete(scope);
      return next;
    });
  }
  const removing = batch?.pending === true;
  const failures = batch?.failures ?? new Map<string, string>();
  function finish(failed: ReadonlyMap<string, string>) {
    save(
      failed.size
        ? { pending: false, checked: new Set(failed.keys()), failures: failed }
        : null,
    );
  }
  function pick(next: ReadonlySet<string>) {
    if (removing) return;
    setPicked(next);
    if (batch) finish(new Map([...failures].filter(([key]) => next.has(key))));
  }

  return {
    removing,
    checked: picked ?? batch?.checked ?? new Set<string>(),
    failures,
    pick,
    start: (keys: readonly string[]) => {
      setPicked(null);
      save({ pending: true, checked: new Set(keys), failures: new Map() });
    },
    finish,
  };
}
