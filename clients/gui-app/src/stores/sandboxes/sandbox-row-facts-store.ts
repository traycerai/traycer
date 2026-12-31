import { useLayoutEffect } from "react";
import { createStore, type StoreApi } from "zustand";

/** What only a mounted Sandboxes row knows, for the page around it. */
export interface SandboxRowFacts {
  /** `sandboxRowAwake`. */
  readonly awake: boolean;
  /**
   * Its host's last report counts no session; `null` until an awake one's
   * host has answered.
   */
  readonly nothingRunning: boolean | null;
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
  nothingRunning: null,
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
  {
    menuOpen,
    dialogOpen,
    inFlight,
  }: Pick<SandboxRowFacts, "menuOpen" | "dialogOpen" | "inFlight">,
): void {
  // Together: a menu that closes as its choice begins never lets go between.
  useLayoutEffect(() => {
    publish(store, sandboxId, { menuOpen, dialogOpen, inFlight });
  }, [store, sandboxId, menuOpen, dialogOpen, inFlight]);
}
