import { useEffect, useReducer } from "react";
import { onAccountLeft } from "../../../auth/account-scope";

interface Stored<Value> {
  readonly value: Value;
  readonly at: number;
  readonly weight: number;
}

/**
 * Host reads behind opened rows, kept so that closing and opening a row, or
 * scrolling it away, does not read again. The oldest go first once the cache
 * weighs more than `limit` characters, and all of it when the account leaves.
 */
export class ReadCache<Value> {
  private readonly stored = new Map<string, Stored<Value>>();
  private readonly pending = new Map<string, Promise<Value>>();
  private weight = 0;

  constructor(
    private readonly options: {
      readonly limit: number;
      readonly weigh: (value: Value) => number;
      /** How long a value stands in milliseconds, or `null` for good. */
      readonly fresh: (value: Value) => number | null;
    },
  ) {
    onAccountLeft(() => {
      this.stored.clear();
      this.pending.clear();
      this.weight = 0;
    });
  }

  peek(key: string): Value | null {
    const found = this.stored.get(key);
    if (found === undefined) return null;
    const fresh = this.options.fresh(found.value);
    return fresh === null || Date.now() - found.at < fresh ? found.value : null;
  }

  read(key: string, load: () => Promise<Value>): Promise<Value> {
    const found = this.stored.get(key);
    if (found !== undefined && this.peek(key) !== null) {
      this.stored.delete(key);
      this.stored.set(key, found);
      return Promise.resolve(found.value);
    }
    const running = this.pending.get(key);
    if (running !== undefined) return running;
    // A read that outlives its account is answered but not kept.
    const settle = () =>
      this.pending.get(key) === started && this.pending.delete(key);
    const started: Promise<Value> = load().then(
      (value) => {
        if (settle()) this.keep(key, value);
        return value;
      },
      (error: unknown) => {
        settle();
        throw error;
      },
    );
    this.pending.set(key, started);
    return started;
  }

  private keep(key: string, value: Value) {
    this.drop(key);
    const weight = this.options.weigh(value);
    this.stored.set(key, { value, at: Date.now(), weight });
    this.weight += weight;
    for (const old of this.stored.keys()) {
      if (this.weight <= this.options.limit || old === key) break;
      this.drop(old);
    }
  }

  private drop(key: string) {
    this.weight -= this.stored.get(key)?.weight ?? 0;
    this.stored.delete(key);
  }
}

export type ReadState<Value> =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly value: Value }
  | { readonly status: "failed"; readonly message: string };

interface Settled<Value> {
  readonly key: string;
  readonly state: ReadState<Value>;
}

/** Reads while the calling row is mounted; mount it only when it is open. */
export function useRead<Value>(
  cache: ReadCache<Value>,
  key: string,
  load: () => Promise<Value>,
): readonly [ReadState<Value>, () => void] {
  const [attempt, retry] = useReducer((count: number) => count + 1, 0);
  const [settled, settle] = useReducer(
    (_: Settled<Value> | null, next: Settled<Value> | null) => next,
    null,
  );
  useEffect(() => {
    let live = true;
    settle(null);
    cache.read(key, load).then(
      (value) => {
        if (live) settle({ key, state: { status: "ready", value } });
      },
      (error: unknown) => {
        if (!live) return;
        const message = error instanceof Error ? error.message : String(error);
        settle({ key, state: { status: "failed", message } });
      },
    );
    return () => {
      live = false;
    };
    // `load` is a fresh closure each render; `key` names what it reads.
  }, [cache, key, attempt]);
  if (settled !== null && settled.key === key) return [settled.state, retry];
  const value = cache.peek(key);
  return [
    value === null ? { status: "loading" } : { status: "ready", value },
    retry,
  ];
}
