import { createContext } from "react";
import type { OrganizationView } from "@traycer/protocol/host/organization/contracts";

/**
 * One save of a task's Bots order, from the drop until its outcome: the
 * task's local lock, and the order the drop left while the save is out.
 */
export interface BotOrderSave {
  readonly taskId: string;
  readonly commandId: string;
  /** The version the person was shown when the drag began, sent as is. */
  readonly version: string;
  readonly entries: ReadonlyArray<string>;
}

interface SaveState {
  readonly save: BotOrderSave;
  /** Whether the task's lists still show `save.entries`. */
  readonly holds: boolean;
  /** Whether the computer took the command. */
  readonly accepted: boolean;
}

export interface BotOrderEditsSnapshot {
  /** The save out for each task, at most one. */
  readonly saves: ReadonlyMap<string, SaveState>;
  /**
   * Tasks whose last answer to their order request carried no orders at all
   * (a pool read that failed): the order they show may be out of date, so
   * nobody reorders them until an answer serves them again.
   */
  readonly unconfirmed: ReadonlySet<string>;
}

/**
 * The person's own Bots-order edits on the computer that serves their
 * organization: the one save each task may have out, and which tasks' orders
 * are not confirmed. Everything here belongs to one computer and one person;
 * `reset` forgets it when either changes.
 */
export interface BotOrderEdits {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => BotOrderEditsSnapshot;
  /** Takes the task's lock for `save`; `false` when a save is out already. */
  readonly begin: (save: BotOrderSave) => boolean;
  /** The computer took the command; the save waits for its outcome. */
  readonly accept: (save: BotOrderSave) => void;
  /** The person left the task: its lists stop showing the dropped order. */
  readonly leave: (save: BotOrderSave) => void;
  /** The save's outcome is in: the lock goes, and the order it held. */
  readonly end: (save: BotOrderSave) => void;
  /**
   * Ends each taken save whose outcome `view` shows: its task's order is no
   * longer at the version it sent (saved, or replaced after a conflict), is
   * not served, or the command failed.
   */
  readonly settle: (view: OrganizationView | undefined) => void;
  /**
   * An answer to the order request of `taskIds`, carrying orders or not
   * (`carried`).
   */
  readonly answered: (taskIds: ReadonlyArray<string>, carried: boolean) => void;
  /**
   * Lets the order request of `taskIds` be refreshed for one of them;
   * returns the release.
   */
  readonly registerRefresh: (
    taskIds: ReadonlyArray<string>,
    refresh: () => Promise<unknown>,
  ) => () => void;
  /** Refreshes the order request that holds `taskId`, if one does. */
  readonly refresh: (taskId: string) => Promise<void>;
  /**
   * Forgets the saves and the unconfirmed tasks. The refreshers stay: each
   * belongs to a mounted order request, which releases its own.
   */
  readonly reset: () => void;
}

const EMPTY: BotOrderEditsSnapshot = {
  saves: new Map(),
  unconfirmed: new Set(),
};

export function createBotOrderEdits(): BotOrderEdits {
  let snapshot = EMPTY;
  const listeners = new Set<() => void>();
  const refreshers = new Set<{
    readonly taskIds: ReadonlySet<string>;
    readonly refresh: () => Promise<unknown>;
  }>();
  const publish = (next: BotOrderEditsSnapshot): void => {
    snapshot = next;
    for (const listener of [...listeners]) listener();
  };
  const withSave = (
    save: BotOrderSave,
    change: (state: SaveState) => SaveState | null,
  ): void => {
    const state = snapshot.saves.get(save.taskId);
    if (state?.save !== save) return;
    const next = change(state);
    if (next === state) return;
    const saves = new Map(snapshot.saves);
    if (next === null) saves.delete(save.taskId);
    else saves.set(save.taskId, next);
    publish({ ...snapshot, saves });
  };
  const end = (save: BotOrderSave): void => {
    withSave(save, () => null);
  };
  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    begin: (save) => {
      if (snapshot.saves.has(save.taskId)) return false;
      publish({
        ...snapshot,
        saves: new Map(snapshot.saves).set(save.taskId, {
          save,
          holds: true,
          accepted: false,
        }),
      });
      return true;
    },
    accept: (save) => {
      withSave(save, (state) =>
        state.accepted ? state : { ...state, accepted: true },
      );
    },
    leave: (save) => {
      withSave(save, (state) =>
        state.holds ? { ...state, holds: false } : state,
      );
    },
    end,
    settle: (view) => {
      for (const { save, accepted } of [...snapshot.saves.values()]) {
        if (accepted && saveSettled(save, view)) end(save);
      }
    },
    answered: (taskIds, carried) => {
      const changed = taskIds.some(
        (taskId) => snapshot.unconfirmed.has(taskId) !== !carried,
      );
      if (!changed) return;
      const unconfirmed = new Set(snapshot.unconfirmed);
      for (const taskId of taskIds) {
        if (carried) unconfirmed.delete(taskId);
        else unconfirmed.add(taskId);
      }
      publish({ ...snapshot, unconfirmed });
    },
    registerRefresh: (taskIds, refresh) => {
      const entry = { taskIds: new Set(taskIds), refresh };
      refreshers.add(entry);
      return () => {
        refreshers.delete(entry);
      };
    },
    refresh: async (taskId) => {
      const entry = [...refreshers].find((candidate) =>
        candidate.taskIds.has(taskId),
      );
      if (entry === undefined) return;
      await entry.refresh();
    },
    reset: () => {
      if (snapshot !== EMPTY) publish(EMPTY);
    },
  };
}

function saveSettled(
  save: BotOrderSave,
  view: OrganizationView | undefined,
): boolean {
  if (view === undefined) return false;
  if (
    view.failures.some((failure) => failure.commandIds.includes(save.commandId))
  )
    return true;
  const served = view.botOrders?.find((order) => order.taskId === save.taskId);
  return served?.version !== save.version;
}

/**
 * The provider's Bots-order edits, and the one way to send one: `save` sends
 * the task's whole new order at the version the person was shown, and
 * returns the save, `null` when one is out for the task already.
 */
export interface BotOrderEditsValue {
  readonly edits: BotOrderEdits;
  readonly save: (
    taskId: string,
    version: string,
    entries: ReadonlyArray<string>,
  ) => BotOrderSave | null;
}

/** `null` outside an organization provider: nothing there is reordered. */
export const BotOrderEditsContext = createContext<BotOrderEditsValue | null>(
  null,
);
