import { createContext } from "react";
import type { OrganizationView } from "@traycer/protocol/host/organization/contracts";

/**
 * A person's save of one task's Bots order goes through ONE lifecycle, and
 * this store is where it is kept:
 *
 *     dropped → sending → answered → released
 *
 * - **dropped → sending** (`begin`): the drop sends the whole new order at the
 *   version the person was shown. While it is out, the task is locked: no
 *   other reorder of it starts. The order it left is shown, by every list that
 *   follows the person's order, while the window shows the task (`shown`).
 * - **sending → answered**: the computer that takes organization edits
 *   answers, taking the command or refusing it.
 *   - The host answers once it has queued the command, before the cloud has
 *     it. Its own view then shows the save waiting (`botOrder:<task>`), which
 *     keeps the task from being reordered, and it pushes the outcome itself.
 *   - The pool answers once the cloud has applied the command, or refused it.
 *     It shows nothing of the save, so its answer is followed by ONE read of
 *     the task's order (`read`), awaited by its own request.
 * - **answered → released** (`release`): on the host's answer at once; on the
 *   pool's once that one read settles, served or not. The lock ends and the
 *   order the drop left is no longer shown: the served order is.
 *
 * Nothing waits after that: there are no timers and no second read. One thing
 * is kept, passively, for a save the host took (`acknowledged`): the order
 * shown before the drop. If the host reports that save failed while the task
 * is still served with what it showed of the save, its lists show that order
 * again in its place; once the task is served at a newer version, or not
 * served, it is forgotten. What the host shows of a save that failed is never
 * taken again, and a task an answer shows a save waiting on (its own
 * `botOrder:<task>`) is not reordered until the wait is gone.
 */
export interface BotOrderSave {
  readonly taskId: string;
  readonly commandId: string;
  /** The version the person was shown when the drag began, sent as is. */
  readonly version: string;
  /** The order the drop left, sent whole. */
  readonly entries: ReadonlyArray<string>;
  /** The order the person was shown at `version`, before the drop. */
  readonly shownBefore: ReadonlyArray<string>;
}

interface SaveState {
  readonly save: BotOrderSave;
  /** Whether the task's lists show the order the drop left. */
  readonly holds: boolean;
}

export interface BotOrderEditsSnapshot {
  /** The save each task has out, at most one: the task's lock. */
  readonly saves: ReadonlyMap<string, SaveState>;
  /**
   * Tasks whose last answer to their order request carried no orders at all
   * (a pool read that failed): the order they show may be out of date, so
   * nobody reorders them until an answer serves them again.
   */
  readonly unconfirmed: ReadonlySet<string>;
  /**
   * Tasks whose last answer to their order request showed a save of them
   * waiting: what it served of them is that save, not yet confirmed.
   */
  readonly projected: ReadonlySet<string>;
}

/**
 * The person's own Bots-order saves on the computer that serves their
 * organization, kept by the lifecycle above, and which tasks' orders are not
 * confirmed. Everything here belongs to one computer and one person; `reset`
 * forgets it when either changes.
 */
export interface BotOrderEdits {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => BotOrderEditsSnapshot;
  /** dropped → sending; `false` while the task has a save out. */
  readonly begin: (save: BotOrderSave) => boolean;
  /** The save's answer is in: the lock ends, and the order it left goes. */
  readonly release: (save: BotOrderSave) => void;
  /**
   * The host took the save, still out: kept for its failure (`settle`). Call
   * before `release`.
   */
  readonly acknowledged: (save: BotOrderSave) => void;
  /**
   * The tasks the window shows now. A save of a task it does not show stops
   * showing the dropped order; the lock lasts until the save's answer.
   */
  readonly shown: (taskIds: ReadonlyArray<string>) => void;
  /**
   * The latest view: tells `onFailed`'s listeners of a save the host took and
   * reports failed, and forgets one whose task the view serves at a newer
   * version or not at all.
   */
  readonly settle: (view: OrganizationView | undefined) => void;
  /** Hears each save the host took and could not save; returns the unsubscribe. */
  readonly onFailed: (listener: (save: BotOrderSave) => void) => () => void;
  /**
   * An answer to the order request of `taskIds` that came from the computer,
   * carrying orders or not (`carried`), and showing a save waiting on some
   * of them (`projected`).
   */
  readonly answered: (
    taskIds: ReadonlyArray<string>,
    carried: boolean,
    projected: ReadonlyArray<string>,
  ) => void;
  /** Whether the host reported a save of this window's command failed. */
  readonly failed: (commandId: string) => boolean;
  /**
   * Lets the order request of `taskIds` be read for one of them (`read`):
   * `onRead` resolves once its own request settles, served or not. Returns
   * the release.
   */
  readonly registerRead: (
    taskIds: ReadonlyArray<string>,
    onRead: () => Promise<void>,
  ) => () => void;
  /**
   * Reads the order request that holds `taskId` once; resolves once that
   * request settles, at once when no mounted request holds the task.
   */
  readonly read: (taskId: string) => Promise<void>;
  /**
   * Forgets the saves, the ones the host took and the unconfirmed tasks. The
   * readers stay: each belongs to a mounted order request, which releases its
   * own.
   */
  readonly reset: () => void;
}

const EMPTY: BotOrderEditsSnapshot = {
  saves: new Map(),
  unconfirmed: new Set(),
  projected: new Set(),
};

export function createBotOrderEdits(): BotOrderEdits {
  let snapshot = EMPTY;
  let shownTasks: ReadonlySet<string> = new Set();
  const listeners = new Set<() => void>();
  const failedListeners = new Set<(save: BotOrderSave) => void>();
  const readers = new Set<{
    readonly taskIds: ReadonlySet<string>;
    readonly read: () => Promise<void>;
  }>();
  // The saves the host took, by command, until the view shows their outcome,
  // and the commands it reported failed.
  const taken = new Map<string, BotOrderSave>();
  const failedCommands = new Set<string>();
  let latestView: OrganizationView | undefined;
  // What `view` says of a save the host took: failed (restored while the
  // view still shows it), or served at a newer version, or not served.
  const settleTaken = (save: BotOrderSave, view: OrganizationView): void => {
    if (
      view.failures.some((failure) =>
        failure.commandIds.includes(save.commandId),
      )
    ) {
      taken.delete(save.commandId);
      failedCommands.add(save.commandId);
      if (showsSave(view, save))
        for (const listener of [...failedListeners]) listener(save);
      return;
    }
    if (view.botOrders === undefined) return;
    const served = view.botOrders.find((order) => order.taskId === save.taskId);
    if (
      served === undefined ||
      newerBotOrderVersion(served.version, save.version)
    )
      taken.delete(save.commandId);
  };
  const publish = (next: BotOrderEditsSnapshot): void => {
    snapshot = next;
    for (const listener of [...listeners]) listener();
  };
  const replace = (taskId: string, next: SaveState | null): void => {
    const saves = new Map(snapshot.saves);
    if (next === null) saves.delete(taskId);
    else saves.set(taskId, next);
    publish({ ...snapshot, saves });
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
      replace(save.taskId, { save, holds: shownTasks.has(save.taskId) });
      return true;
    },
    release: (save) => {
      if (snapshot.saves.get(save.taskId)?.save === save)
        replace(save.taskId, null);
    },
    acknowledged: (save) => {
      // A save answered after a reset belongs to the computer or person the
      // store has forgotten.
      if (snapshot.saves.get(save.taskId)?.save !== save) return;
      taken.set(save.commandId, save);
      // The view may have shown its outcome before the answer came.
      if (latestView !== undefined) settleTaken(save, latestView);
    },
    shown: (taskIds) => {
      shownTasks = new Set(taskIds);
      for (const state of [...snapshot.saves.values()]) {
        if (state.holds && !shownTasks.has(state.save.taskId))
          replace(state.save.taskId, { ...state, holds: false });
      }
    },
    settle: (view) => {
      latestView = view;
      if (view === undefined) return;
      for (const save of [...taken.values()]) settleTaken(save, view);
    },
    onFailed: (listener) => {
      failedListeners.add(listener);
      return () => {
        failedListeners.delete(listener);
      };
    },
    answered: (taskIds, carried, projectedTaskIds) => {
      const unconfirmed = new Set(snapshot.unconfirmed);
      const projected = new Set(snapshot.projected);
      for (const taskId of taskIds) {
        if (carried) unconfirmed.delete(taskId);
        else unconfirmed.add(taskId);
        if (projectedTaskIds.includes(taskId)) projected.add(taskId);
        else projected.delete(taskId);
      }
      if (
        sameSet(unconfirmed, snapshot.unconfirmed) &&
        sameSet(projected, snapshot.projected)
      )
        return;
      publish({ ...snapshot, unconfirmed, projected });
    },
    failed: (commandId) => failedCommands.has(commandId),
    registerRead: (taskIds, onRead) => {
      const entry = { taskIds: new Set(taskIds), read: onRead };
      readers.add(entry);
      return () => {
        readers.delete(entry);
      };
    },
    read: async (taskId) => {
      const entry = [...readers].find((candidate) =>
        candidate.taskIds.has(taskId),
      );
      if (entry !== undefined) await entry.read();
    },
    reset: () => {
      taken.clear();
      failedCommands.clear();
      latestView = undefined;
      if (snapshot !== EMPTY) publish(EMPTY);
    },
  };
}

/** Whether `view` still serves the task with what the host showed of `save`. */
function showsSave(view: OrganizationView, save: BotOrderSave): boolean {
  const served = view.botOrders?.find((order) => order.taskId === save.taskId);
  return (
    served !== undefined &&
    served.version === save.version &&
    served.entries.length === save.entries.length &&
    served.entries.every((entry, index) => entry === save.entries[index])
  );
}

function sameSet(
  left: ReadonlySet<string>,
  right: ReadonlySet<string>,
): boolean {
  return left.size === right.size && [...left].every((key) => right.has(key));
}

/**
 * The order a save leaves shown for its task, `null` for none: the dropped
 * order, while the save is out and the window shows the task.
 */
export function heldBotOrder(
  snapshot: BotOrderEditsSnapshot,
  taskId: string,
): ReadonlyArray<string> | null {
  const state = snapshot.saves.get(taskId);
  return state?.holds === true ? state.save.entries : null;
}

/**
 * Whether `version` is newer than `than`. Versions are decimal counters, so a
 * longer one is the larger.
 */
export function newerBotOrderVersion(version: string, than: string): boolean {
  if (version.length !== than.length) return version.length > than.length;
  return version > than;
}

/**
 * The provider's Bots-order saves, and the one way to send one: `save` sends
 * the task's whole new order (`entries`) at the version the person was shown
 * (`shown`), and returns the save, `null` while one is out for the task.
 */
export interface BotOrderEditsValue {
  readonly edits: BotOrderEdits;
  readonly save: (
    taskId: string,
    shown: BotOrderShown,
    entries: ReadonlyArray<string>,
  ) => BotOrderSave | null;
}

/** A task's served order as the person was shown it. */
export interface BotOrderShown {
  readonly version: string;
  readonly entries: ReadonlyArray<string>;
}

/** `null` outside an organization provider: nothing there is reordered. */
export const BotOrderEditsContext = createContext<BotOrderEditsValue | null>(
  null,
);
