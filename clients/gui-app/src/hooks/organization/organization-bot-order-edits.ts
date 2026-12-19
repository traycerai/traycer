import { createContext } from "react";
import type { OrganizationView } from "@traycer/protocol/host/organization/contracts";

/**
 * A person's save of one task's Bots order goes through ONE lifecycle, and
 * this store is where it is kept:
 *
 *     dropped → sending → acknowledged → settled
 *                       ↘ refused / conflict → settled
 *
 * - **dropped → sending** (`begin`): the drop sends the whole new order at the
 *   version the person was shown. While it is `sending`, the task is locked:
 *   no other reorder of it starts.
 * - **sending → acknowledged** (`accept`): the computer took it. The pool has
 *   saved it; the host has queued it.
 * - **sending → refused / conflict** (`refuse`): the computer turned it down.
 * - **acknowledged → refused / conflict** (`settle`): the host could not save
 *   a save it had queued (a failure naming the command).
 * - **acknowledged → settled** (`settle`): a served order newer than the
 *   version sent arrived, or the task is not served any more.
 *
 * The lock ends at acknowledged, refused or conflict, never later.
 *
 * The order the drop left is shown, by every list that follows the person's
 * order, only from the drop until a served order newer than the version sent
 * arrives or the save is refused, and only while the window shows the task
 * (`shown`). While it is shown nobody reorders the task: what is on screen
 * has no served version to send. A refusal takes it away at once, and with it
 * anything the computer projected from the save (the provider restores the
 * last confirmed order through `mergeBotOrders`).
 *
 * No outcome waits on nothing. From the answer on, the task's order is read
 * again and again, backing off, until an answer carries it and (after an
 * acknowledgement) shows the save settled; except while the computer shows
 * the save still waiting on it (`botOrder:<task>`), when it sends the outcome
 * itself.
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
  readonly phase: "sending" | "acknowledged";
  /** Whether the task's lists show the order the drop left. */
  readonly holds: boolean;
}

export interface BotOrderEditsSnapshot {
  /** The save of each task that has not settled, at most one. */
  readonly saves: ReadonlyMap<string, SaveState>;
  /**
   * Tasks whose order on screen may be out of date: the last answer to their
   * order request carried no orders (a pool read that failed), or a save of
   * theirs was refused. Nobody reorders them until an answer serves them.
   */
  readonly unconfirmed: ReadonlySet<string>;
}

/**
 * How long a task waits before its order is read again, read after read,
 * after a save's answer and until an answer shows the outcome. The last one
 * repeats.
 */
export const BOT_ORDER_OUTCOME_READ_DELAYS_MS = [
  1_000, 2_000, 4_000, 8_000, 16_000, 30_000,
] as const;

/**
 * The person's own Bots-order saves on the computer that serves their
 * organization, kept by the lifecycle above, and which tasks' orders are not
 * confirmed. Everything here belongs to one computer and one person; `reset`
 * forgets it when either changes.
 */
export interface BotOrderEdits {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => BotOrderEditsSnapshot;
  /** dropped → sending; `false` when the task has a save sending already. */
  readonly begin: (save: BotOrderSave) => boolean;
  /** sending → acknowledged. */
  readonly accept: (save: BotOrderSave) => void;
  /** sending → refused or conflict. */
  readonly refuse: (save: BotOrderSave) => void;
  /**
   * The tasks the window shows now. A save of a task it does not show stops
   * holding the dropped order; its lifecycle goes on.
   */
  readonly shown: (taskIds: ReadonlyArray<string>) => void;
  /**
   * The latest view: settles each acknowledged save it shows the outcome of,
   * and tells `onFailed`'s listener of one the host could not save.
   */
  readonly settle: (view: OrganizationView | undefined) => void;
  /**
   * Hears each save the host could not save, to put back in the view the
   * order confirmed before it in place of what the host projected from it;
   * returns the unsubscribe.
   */
  readonly onFailed: (listener: (save: BotOrderSave) => void) => () => void;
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
  /**
   * Forgets the saves and the unconfirmed tasks, and stops their reads. The
   * refreshers stay: each belongs to a mounted order request, which releases
   * its own.
   */
  readonly reset: () => void;
}

const EMPTY: BotOrderEditsSnapshot = {
  saves: new Map(),
  unconfirmed: new Set(),
};

export function createBotOrderEdits(): BotOrderEdits {
  let snapshot = EMPTY;
  let latestView: OrganizationView | undefined;
  let shownTasks: ReadonlySet<string> = new Set();
  const listeners = new Set<() => void>();
  const failedListeners = new Set<(save: BotOrderSave) => void>();
  const refreshers = new Set<{
    readonly taskIds: ReadonlySet<string>;
    readonly refresh: () => Promise<unknown>;
  }>();
  // Tasks whose order is read until an answer carries it, and their timers.
  const awaited = new Set<string>();
  const reads = new Map<string, number>();
  const publish = (next: BotOrderEditsSnapshot): void => {
    snapshot = next;
    for (const listener of [...listeners]) listener();
  };
  const stateOf = (save: BotOrderSave): SaveState | null => {
    const state = snapshot.saves.get(save.taskId);
    return state?.save === save ? state : null;
  };
  const replace = (save: BotOrderSave, next: SaveState | null): void => {
    const saves = new Map(snapshot.saves);
    if (next === null) saves.delete(save.taskId);
    else saves.set(save.taskId, next);
    publish({ ...snapshot, saves });
  };
  const markUnconfirmed = (taskId: string): void => {
    if (snapshot.unconfirmed.has(taskId)) return;
    publish({
      ...snapshot,
      unconfirmed: new Set(snapshot.unconfirmed).add(taskId),
    });
  };
  const refresh = async (taskId: string): Promise<boolean> => {
    const entry = [...refreshers].find((candidate) =>
      candidate.taskIds.has(taskId),
    );
    if (entry === undefined) return false;
    await entry.refresh();
    return true;
  };
  const stopReads = (taskId: string): void => {
    const timer = reads.get(taskId);
    if (timer !== undefined) window.clearTimeout(timer);
    reads.delete(taskId);
  };
  const stillAwaited = (taskId: string): boolean =>
    awaited.has(taskId) || snapshot.saves.get(taskId)?.phase === "acknowledged";
  // Reads the task's order now, unless the computer shows a save of it still
  // waiting, and again after the next delay while it is still awaited. A task
  // no mounted request can read is not awaited any more: nothing would end
  // the wait.
  const readUntilAnswered = (taskId: string, attempt: number): void => {
    stopReads(taskId);
    if (!stillAwaited(taskId)) return;
    const waiting =
      latestView?.pending.some(
        (item) => item.scope === `botOrder:${taskId}`,
      ) === true;
    const read = waiting ? Promise.resolve(true) : refresh(taskId);
    void read
      .catch(() => true)
      .then((readable) => {
        if (!stillAwaited(taskId) || reads.has(taskId)) return;
        if (!readable) {
          awaited.delete(taskId);
          const state = snapshot.saves.get(taskId);
          if (state !== undefined) replace(state.save, null);
          return;
        }
        const delays = BOT_ORDER_OUTCOME_READ_DELAYS_MS;
        reads.set(
          taskId,
          window.setTimeout(
            () => {
              reads.delete(taskId);
              readUntilAnswered(taskId, attempt + 1);
            },
            delays[Math.min(attempt, delays.length - 1)],
          ),
        );
      });
  };
  // Any outcome: the task's order is read until an answer carries it.
  const awaitAnswer = (taskId: string): void => {
    awaited.add(taskId);
    readUntilAnswered(taskId, 0);
  };
  const failed = (save: BotOrderSave): void => {
    replace(save, null);
    markUnconfirmed(save.taskId);
    for (const listener of [...failedListeners]) listener(save);
    awaitAnswer(save.taskId);
  };
  const settleOne = (state: SaveState): void => {
    const { save } = state;
    if (state.phase !== "acknowledged" || latestView === undefined) return;
    if (
      latestView.failures.some((failure) =>
        failure.commandIds.includes(save.commandId),
      )
    ) {
      failed(save);
      return;
    }
    if (latestView.botOrders === undefined) return;
    const served = latestView.botOrders.find(
      (order) => order.taskId === save.taskId,
    );
    if (
      served === undefined ||
      newerBotOrderVersion(served.version, save.version)
    )
      replace(save, null);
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
      if (snapshot.saves.get(save.taskId)?.phase === "sending") return false;
      replace(save, {
        save,
        phase: "sending",
        holds: shownTasks.has(save.taskId),
      });
      return true;
    },
    accept: (save) => {
      const state = stateOf(save);
      if (state?.phase !== "sending") return;
      const acknowledged: SaveState = { ...state, phase: "acknowledged" };
      replace(save, acknowledged);
      settleOne(acknowledged);
      awaitAnswer(save.taskId);
    },
    refuse: (save) => {
      if (stateOf(save)?.phase !== "sending") return;
      replace(save, null);
      markUnconfirmed(save.taskId);
      awaitAnswer(save.taskId);
    },
    shown: (taskIds) => {
      shownTasks = new Set(taskIds);
      for (const state of [...snapshot.saves.values()]) {
        if (state.holds && !shownTasks.has(state.save.taskId))
          replace(state.save, { ...state, holds: false });
      }
    },
    settle: (view) => {
      latestView = view;
      for (const state of [...snapshot.saves.values()]) settleOne(state);
    },
    answered: (taskIds, carried) => {
      if (carried) {
        for (const taskId of taskIds) {
          awaited.delete(taskId);
          if (!stillAwaited(taskId)) stopReads(taskId);
        }
      }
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
    onFailed: (listener) => {
      failedListeners.add(listener);
      return () => {
        failedListeners.delete(listener);
      };
    },
    registerRefresh: (taskIds, onRefresh) => {
      const entry = { taskIds: new Set(taskIds), refresh: onRefresh };
      refreshers.add(entry);
      return () => {
        refreshers.delete(entry);
      };
    },
    reset: () => {
      for (const timer of reads.values()) window.clearTimeout(timer);
      reads.clear();
      awaited.clear();
      if (snapshot !== EMPTY) publish(EMPTY);
    },
  };
}

/**
 * The order a save leaves shown for its task, `null` for none: the dropped
 * order, from the drop until the save settles or is refused, while the window
 * shows the task.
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
 * (`shown`), and returns the save, `null` while one is sending for the task.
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
