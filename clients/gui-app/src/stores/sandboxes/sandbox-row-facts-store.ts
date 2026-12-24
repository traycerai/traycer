import { useLayoutEffect } from "react";
import { createStore, type StoreApi } from "zustand";

/** What only a mounted Sandboxes row knows, for the page around it. */
export interface SandboxRowFacts {
  /** `sandboxRowAwake`. */
  readonly awake: boolean;
  /** Its host's live report counts no session. */
  readonly nothingRunning: boolean;
}

/** By sandbox id. One list owns it: its rows write, the page around them reads. */
export type SandboxRowFactsStore = StoreApi<
  ReadonlyMap<string, SandboxRowFacts>
>;

export function createSandboxRowFactsStore(): SandboxRowFactsStore {
  return createStore<ReadonlyMap<string, SandboxRowFacts>>(() => new Map());
}

/** Publishes a row's facts while it is mounted. */
export function usePublishSandboxRowFacts(
  store: SandboxRowFactsStore,
  sandboxId: string,
  { awake, nothingRunning }: SandboxRowFacts,
): void {
  useLayoutEffect(() => {
    store.setState(
      (rows) => new Map(rows).set(sandboxId, { awake, nothingRunning }),
      true,
    );
    return () =>
      store.setState((rows) => {
        const rest = new Map(rows);
        rest.delete(sandboxId);
        return rest;
      }, true);
  }, [store, sandboxId, awake, nothingRunning]);
}
