import type { BotsOrdering } from "@/lib/bots-in-tasks/bots-ordering";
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
 * - **answered → released**: the lock ends and the order the drop left is no
 *   longer shown: the served order is.
 *   - A save the host refused, at its answer (`release`).
 *   - A save the host took (`acknowledged`), once the view shows it: the save
 *     waiting, or what came of it (`settle`). The host's answer can come
 *     before its view shows the save, and the order served until then is the
 *     one from before the drop, which is never drawn in the drop's place.
 *   - The pool's, once that one read settles, served or not (`release`).
 * - **sending, and no answer** (`unanswered`): the send ended without the
 *   computer's word, which may still have the save. What came of it is read
 *   from the newest view there is, which the page may not have drawn yet. A
 *   save that view shows the computer took becomes a save the host took. For
 *   any other, the lock ends and the order the drop left goes, as for a
 *   refusal, and unless that view ended it the save is remembered until a
 *   view settles it: one that names its command waiting makes it a save the
 *   host took, one that names it failed or serves the task at a newer
 *   version ends it.
 *
 * Nothing waits after that: there are no timers and no second read. One thing
 * is kept, passively, for a save the host took: the order shown before the
 * drop. If the host reports that save failed while the task is still served
 * with what it showed of the save, its lists show that order again in its
 * place; once the task is served at a newer version, or not served, it is
 * forgotten. What the host shows of a save that failed is never taken again,
 * and a task an answer shows a save waiting on (its own `botOrder:<task>`) is
 * not reordered until the wait is gone.
 *
 * A drop made on a sorted list (`sorted`) saves the list as it was drawn, so
 * the task's list is drawn in Custom, over the ordering the person chose,
 * while that order shows (`custom`): while the save is out and its order
 * held, and while the view shows a save the host took. Any drop sets the task to
 * Custom only once the save is kept (`onDropKept`), so a save
 * that is refused or fails leaves the sort as it was, in the snapshot that
 * shows the earlier order again. A save no answer came for is kept once a
 * view serves its task past it with the order it left. Ordering the list
 * again (`ordered`) ends this for the task's saves, kept or not.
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
  /** Whether the drop was made on a list drawn in a sort. */
  readonly sorted: boolean;
  /** Snapshot of the task's own choice, independent of the layout default. */
  readonly orderingAtDrop: BotsOrdering | undefined;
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
  /**
   * Tasks a drop on their sorted list draws in Custom now: its save is out
   * and its order held, or the host took it and the view shows it.
   */
  readonly custom: ReadonlySet<string>;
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
  /**
   * The save was refused, or the pool's answer to it is read: the lock ends,
   * and the order it left goes.
   */
  readonly release: (save: BotOrderSave) => void;
  /**
   * The host took the save, still out: kept for its failure, and released
   * once the view shows the save or what came of it (`settle`). `newest` is
   * the newest view there is: the save is settled at once when `settle` was
   * last given that very view, and otherwise by the `settle` that follows
   * with it or a later one, never by a view from before it.
   */
  readonly acknowledged: (
    save: BotOrderSave,
    newest: OrganizationView | undefined,
  ) => void;
  /**
   * The send ended with no answer, and the computer may still have the save.
   * `newest`, the newest view there is, alone says what came of it; `settle`
   * may not have been given that view yet. A save it shows the computer took
   * (`shownTaken`) stays out as one the host took, for a `settle` with
   * `newest` or a later view to release. Any other is released as a refused
   * one is: forgotten when `newest` names it failed or serves the task past
   * it with another order, and otherwise remembered until a view settles it.
   */
  readonly unanswered: (
    save: BotOrderSave,
    newest: OrganizationView | undefined,
  ) => void;
  /**
   * The tasks the window shows now. A save of a task it does not show stops
   * showing the dropped order; the lock lasts until the save is released.
   */
  readonly shown: (taskIds: ReadonlyArray<string>) => void;
  /**
   * The latest view: releases a save the host took once the view shows it or
   * what came of it, tells `onFailed`'s listeners of one the host reports
   * failed, and forgets one whose task the view serves at a newer version or
   * not at all. A save no answer came for becomes one the host took once the
   * view names its command waiting.
   */
  readonly settle: (view: OrganizationView | undefined) => void;
  /** Hears each save the host took and could not save; returns the unsubscribe. */
  readonly onFailed: (listener: (save: BotOrderSave) => void) => () => void;
  /** The pool applied the save. Call before `release`. */
  readonly kept: (save: BotOrderSave) => void;
  /**
   * Hears each drop whose save is kept, one the pool applied,
   * one the host took that the view serves past, or one no answer came for
   * that the view serves past with the order it left, unless the person
   * ordered the list since; returns the unsubscribe.
   */
  readonly onDropKept: (listener: (save: BotOrderSave) => void) => () => void;
  /**
   * The person chose the task's ordering: no earlier drop draws it
   * in Custom from here, or is heard as kept.
   */
  readonly ordered: (taskId: string) => void;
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
   * Whether `newest` shows the computer took the save `commandId` has out: so
   * a send of it that ends with no answer has not failed. `newest` is the
   * newest view, which `settle` may not have been given yet.
   */
  readonly shownTaken: (
    commandId: string,
    newest: OrganizationView | undefined,
  ) => boolean;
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
   * Forgets the saves, the ones the host took, the ones no answer came for
   * and the unconfirmed tasks. The readers stay: each belongs to a mounted
   * order request, which releases its own.
   */
  readonly reset: () => void;
}

const EMPTY: BotOrderEditsSnapshot = {
  saves: new Map(),
  unconfirmed: new Set(),
  projected: new Set(),
  custom: new Set(),
};

export function createBotOrderEdits(): BotOrderEdits {
  let snapshot = EMPTY;
  let shownTasks: ReadonlySet<string> = new Set();
  const listeners = new Set<() => void>();
  const failedListeners = new Set<(save: BotOrderSave) => void>();
  const keptListeners = new Set<(save: BotOrderSave) => void>();
  const readers = new Set<{
    readonly taskIds: ReadonlySet<string>;
    readonly read: () => Promise<void>;
  }>();
  // The saves the host took, by command, until the view shows their outcome,
  // and the commands it reported failed.
  const taken = new Map<string, BotOrderSave>();
  const failedCommands = new Set<string>();
  // The saves no answer came for, by command, until a view settles them.
  const late = new Map<string, BotOrderSave>();
  let latestView: OrganizationView | undefined;
  // The drops by command, until their save ends or the
  // person orders the task's list again.
  const pendingDrops = new Map<string, BotOrderSave>();
  const customTasks = (
    saves: ReadonlyMap<string, SaveState>,
  ): ReadonlySet<string> => {
    const tasks = new Set<string>();
    for (const save of pendingDrops.values()) {
      if (!save.sorted) continue;
      const out = saves.get(save.taskId);
      if (
        (out?.save === save && out.holds) ||
        (taken.has(save.commandId) &&
          latestView !== undefined &&
          showsSave(latestView, save))
      )
        tasks.add(save.taskId);
    }
    return sameSet(tasks, snapshot.custom) ? snapshot.custom : tasks;
  };
  const keptDrop = (save: BotOrderSave): void => {
    if (!pendingDrops.delete(save.commandId)) return;
    for (const listener of [...keptListeners]) listener(save);
  };
  // The host reports `save` failed: the order shown before it is restored
  // while `view` still shows what the host showed of it.
  const failedSave = (save: BotOrderSave, view: OrganizationView): void => {
    pendingDrops.delete(save.commandId);
    failedCommands.add(save.commandId);
    if (showsSave(view, save))
      for (const listener of [...failedListeners]) listener(save);
  };
  // What `view` says of a save the host took: failed (restored while the
  // view still shows it), or served at a newer version, or not served.
  // Whether it shows the save, waiting or ended, so its order need not be
  // held in the served order's place.
  const settleTaken = (save: BotOrderSave, view: OrganizationView): boolean => {
    if (namesCommand(view.failures, save)) {
      taken.delete(save.commandId);
      failedSave(save, view);
      return true;
    }
    if (view.botOrders === undefined) return false;
    const served = view.botOrders.find((order) => order.taskId === save.taskId);
    if (served === undefined) {
      taken.delete(save.commandId);
      pendingDrops.delete(save.commandId);
      return true;
    }
    if (newerBotOrderVersion(served.version, save.version)) {
      taken.delete(save.commandId);
      keptDrop(save);
      return true;
    }
    return showsSave(view, save);
  };
  // Ends a save no answer came for once `view` says what came of it: named
  // waiting, it becomes a save the host took.
  const settleLate = (save: BotOrderSave, view: OrganizationView): void => {
    const outcome = unansweredOutcome(view, save);
    if (outcome === "waiting") return;
    late.delete(save.commandId);
    if (outcome === "failed") failedSave(save, view);
    else if (outcome === "taken") taken.set(save.commandId, save);
    else if (outcome === "kept") keptDrop(save);
    else pendingDrops.delete(save.commandId);
  };
  const notify = (): void => {
    for (const listener of [...listeners]) listener();
  };
  const publish = (next: BotOrderEditsSnapshot): void => {
    snapshot = { ...next, custom: customTasks(next.saves) };
    notify();
  };
  // After a change of what `custom` reads that left the saves as they were.
  const publishCustom = (): void => {
    if (customTasks(snapshot.saves) !== snapshot.custom) publish(snapshot);
  };
  const replace = (taskId: string, next: SaveState | null): void => {
    const saves = new Map(snapshot.saves);
    if (next === null) saves.delete(taskId);
    else saves.set(taskId, next);
    publish({ ...snapshot, saves });
  };
  // Settles against `view` the saves no answer came for, then the ones the
  // host took, and releases, in one update, the ones it shows.
  const settleAll = (view: OrganizationView): void => {
    const out = new Map(snapshot.saves);
    for (const save of [...late.values()]) settleLate(save, view);
    for (const save of [...taken.values()]) {
      if (settleTaken(save, view) && out.get(save.taskId)?.save === save)
        out.delete(save.taskId);
    }
    if (out.size === snapshot.saves.size) publishCustom();
    else publish({ ...snapshot, saves: out });
  };
  // The host took `save`, the one its task has out, as its answer or
  // `newest`, the newest view there is, says. The view may have shown the save
  // before that, so it is settled now when `newest` is the view `settle` last
  // gave. A view from before `newest` says nothing of this save, and no other
  // save is settled here: the `settle` with `newest` follows.
  const took = (
    save: BotOrderSave,
    newest: OrganizationView | undefined,
  ): void => {
    taken.set(save.commandId, save);
    if (
      newest !== undefined &&
      latestView === newest &&
      settleTaken(save, newest)
    )
      replace(save.taskId, null);
    else publishCustom();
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
      pendingDrops.set(save.commandId, save);
      replace(save.taskId, { save, holds: shownTasks.has(save.taskId) });
      return true;
    },
    release: (save) => {
      if (snapshot.saves.get(save.taskId)?.save !== save) return;
      // Released with nothing taken: the save was refused.
      if (!taken.has(save.commandId)) pendingDrops.delete(save.commandId);
      replace(save.taskId, null);
    },
    acknowledged: (save, newest) => {
      // A save answered after a reset belongs to the computer or person the
      // store has forgotten.
      if (snapshot.saves.get(save.taskId)?.save !== save) return;
      took(save, newest);
    },
    unanswered: (save, newest) => {
      if (snapshot.saves.get(save.taskId)?.save !== save) return;
      const outcome =
        newest === undefined ? "waiting" : unansweredOutcome(newest, save);
      if (outcome === "taken" || outcome === "kept") {
        took(save, newest);
        return;
      }
      if (newest !== undefined && outcome === "failed")
        failedSave(save, newest);
      else if (outcome === "gone") pendingDrops.delete(save.commandId);
      else late.set(save.commandId, save);
      replace(save.taskId, null);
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
      settleAll(view);
    },
    onFailed: (listener) => {
      failedListeners.add(listener);
      return () => {
        failedListeners.delete(listener);
      };
    },
    kept: keptDrop,
    onDropKept: (listener) => {
      keptListeners.add(listener);
      return () => {
        keptListeners.delete(listener);
      };
    },
    ordered: (taskId) => {
      for (const save of [...pendingDrops.values()])
        if (save.taskId === taskId) pendingDrops.delete(save.commandId);
      publishCustom();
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
    shownTaken: (commandId, newest) => {
      if (newest === undefined) return false;
      return [...snapshot.saves.values()].some(({ save }) => {
        if (save.commandId !== commandId) return false;
        const outcome = unansweredOutcome(newest, save);
        return outcome === "taken" || outcome === "kept";
      });
    },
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
      late.clear();
      pendingDrops.clear();
      failedCommands.clear();
      latestView = undefined;
      if (snapshot === EMPTY) return;
      snapshot = EMPTY;
      notify();
    },
  };
}

/** Whether `view` still serves the task with what the host showed of `save`. */
function showsSave(view: OrganizationView, save: BotOrderSave): boolean {
  const served = view.botOrders?.find((order) => order.taskId === save.taskId);
  return (
    served !== undefined &&
    served.version === save.version &&
    sameEntries(served.entries, save.entries)
  );
}

function sameEntries(
  left: ReadonlyArray<string>,
  right: ReadonlyArray<string>,
): boolean {
  return (
    left.length === right.length &&
    left.every((entry, index) => entry === right[index])
  );
}

/**
 * What `view` says of a save no answer came for, which may never have
 * arrived: `failed` or `taken` once it names the save's command failed or
 * waiting, and at a newer version of its task `kept` with the order the save
 * left, `gone` with another. A view that does not serve the task, or serves
 * it as it was, says nothing of the save: `waiting`.
 */
function unansweredOutcome(
  view: OrganizationView,
  save: BotOrderSave,
): "failed" | "taken" | "kept" | "gone" | "waiting" {
  if (namesCommand(view.failures, save)) return "failed";
  if (namesCommand(view.pending, save)) return "taken";
  const served = view.botOrders?.find((order) => order.taskId === save.taskId);
  if (
    served === undefined ||
    !newerBotOrderVersion(served.version, save.version)
  )
    return "waiting";
  return sameEntries(served.entries, save.entries) ? "kept" : "gone";
}

/** Whether one of a view's waiting or failed `items` is `save`'s command. */
function namesCommand(
  items: ReadonlyArray<{ readonly commandIds: ReadonlyArray<string> }>,
  save: BotOrderSave,
): boolean {
  return items.some((item) => item.commandIds.includes(save.commandId));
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
 * `sorted` says the drop was made on a list drawn in a sort.
 */
export interface BotOrderEditsValue {
  readonly edits: BotOrderEdits;
  readonly save: (
    taskId: string,
    shown: BotOrderShown,
    entries: ReadonlyArray<string>,
    sorted: boolean,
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
