import { useLayoutEffect } from "react";
import { createStore, type StoreApi } from "zustand";

/** What only a mounted Sandboxes row knows, for the page around it. */
export interface SandboxRowFacts {
  /** `sandboxRowAwake`. */
  readonly awake: boolean;
  /** Its host's live report counts no session. */
  readonly nothingRunning: boolean;
  /** One of its dialogs is open. */
  readonly dialogOpen: boolean;
  /** Its menu is open. */
  readonly menuOpen: boolean;
  /** Something the person sent from it has not settled. */
  readonly inFlight: boolean;
}

/** By sandbox id. One list owns it: its rows write, the page around them reads. */
export type SandboxRowFactsStore = StoreApi<
  ReadonlyMap<string, SandboxRowFacts>
>;

const NOTHING_KNOWN: SandboxRowFacts = {
  awake: false,
  nothingRunning: false,
  dialogOpen: false,
  menuOpen: false,
  inFlight: false,
};

export function createSandboxRowFactsStore(): SandboxRowFactsStore {
  return createStore<ReadonlyMap<string, SandboxRowFacts>>(() => new Map());
}

function publish(
  store: SandboxRowFactsStore,
  sandboxId: string,
  facts: Partial<SandboxRowFacts>,
): void {
  store.setState(
    (rows) =>
      new Map(rows).set(sandboxId, {
        ...(rows.get(sandboxId) ?? NOTHING_KNOWN),
        ...facts,
      }),
    true,
  );
}

/** Publishes what a row reads of its sandbox, and forgets the row once it goes. */
export function usePublishSandboxRowReads(
  store: SandboxRowFactsStore,
  sandboxId: string,
  { awake, nothingRunning }: Pick<SandboxRowFacts, "awake" | "nothingRunning">,
): void {
  useLayoutEffect(() => {
    publish(store, sandboxId, { awake, nothingRunning });
  }, [store, sandboxId, awake, nothingRunning]);
  useLayoutEffect(
    () => () =>
      store.setState((rows) => {
        const rest = new Map(rows);
        rest.delete(sandboxId);
        return rest;
      }, true),
    [store, sandboxId],
  );
}

/** Publishes what the person is doing on a row, from whichever actions it draws. */
export function usePublishSandboxRowUse(
  store: SandboxRowFactsStore,
  sandboxId: string,
  { dialogOpen, inFlight }: Pick<SandboxRowFacts, "dialogOpen" | "inFlight">,
): void {
  useLayoutEffect(() => {
    publish(store, sandboxId, { dialogOpen, inFlight });
  }, [store, sandboxId, dialogOpen, inFlight]);
}

/** Publishes that a row's menu is open, from inside the open menu. */
export function usePublishSandboxRowMenuOpen(
  store: SandboxRowFactsStore,
  sandboxId: string,
): void {
  useLayoutEffect(() => {
    publish(store, sandboxId, { menuOpen: true });
    return () => {
      // A row that goes with its menu is already forgotten.
      if (store.getState().has(sandboxId))
        publish(store, sandboxId, { menuOpen: false });
    };
  }, [store, sandboxId]);
}
