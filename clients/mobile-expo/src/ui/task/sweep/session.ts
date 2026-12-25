import {
  bannersFromSessionOutcomes,
  captureReviewSnapshot,
  consentCoversRow,
  mergeSessionOutcomes,
  reconcileSessionOutcomes,
  SWEEP_UNCHECKED_COPY,
  worktreeIdentity,
  type SweepReviewSnapshot,
  type SweepSessionOutcome,
} from "@/lib/epics/sweep-consequences";
import {
  runWorktreeCleanup,
  worktreeCleanupFailureDetail,
  type WorktreeCleanupOutcome,
} from "@/lib/epics/run-worktree-cleanup";
import { oldestResolvedAt } from "@/lib/worktree/oldest-resolved-at";
import { useWorktreeIntentMemoryStore } from "@/stores/worktree/worktree-intent-memory-store";
import { useWorktreeIntentStagingStore } from "@/stores/worktree/worktree-intent-staging-store";
import {
  createPlane,
  type Plane,
  type Readable,
} from "../../../live/directory/plane";
import type { Remote } from "../../../live/directory/rpc";
import { toast } from "../../shell/toast";
import {
  ownedPaths,
  readRows,
  type SweepRow,
  type SweepRows,
} from "./candidates";

const NONE: ReadonlySet<string> = new Set();

export interface Sweep {
  readonly status: "loading" | "ready" | "failed";
  readonly rows: SweepRows;
  /** The disk is being read again. The rows shown may be out of date. */
  readonly checking: boolean;
  /** Ticks the person changed, by path. */
  readonly ticks: ReadonlyMap<string, boolean>;
  /** Agreed to, and being checked one last time before anything is removed. */
  readonly proving: ReadonlySet<string>;
  readonly outcomes: ReadonlyMap<string, SweepSessionOutcome>;
  /** A removal that stopped because it would do more than was agreed to. */
  readonly parked: SweepReviewSnapshot | null;
}

const START: Sweep = {
  status: "loading",
  rows: [],
  checking: false,
  ticks: new Map(),
  proving: NONE,
  outcomes: new Map(),
  parked: null,
};

/**
 * One choice of worktrees on one computer. It outlives its screen, because a
 * removal runs in the background and may come back with a question.
 */
export interface SweepSession extends Readable<Sweep> {
  refresh(): void;
  tick(paths: readonly string[], on: boolean): void;
  /** Takes the parked review, once. */
  takeParked(): SweepReviewSnapshot | null;
  /**
   * Checks `agreed` again, then removes them or parks a review. It ends when
   * there is nothing more to do on the computer.
   */
  start(
    agreed: SweepRows,
    hostName: string | null,
    review: () => void,
  ): Promise<void>;
}

const removals = new WeakMap<Remote, Plane<ReadonlySet<string>>>();

/** Paths being removed on this computer, whichever screen asked for it. */
export function removingPaths(remote: Remote): Plane<ReadonlySet<string>> {
  const held = removals.get(remote);
  if (held !== undefined) return held;
  const plane = createPlane(NONE, () => () => undefined);
  removals.set(remote, plane);
  return plane;
}

const sessions = new WeakMap<Remote, Map<string, SweepSession>>();

export function sweepSession(
  remote: Remote,
  taskIds: readonly string[],
): SweepSession {
  const key = [...new Set(taskIds)].sort().join(",");
  const held = sessions.get(remote) ?? new Map<string, SweepSession>();
  sessions.set(remote, held);
  const existing = held.get(key);
  if (existing !== undefined) return existing;
  const session = createSession(remote, new Set(taskIds), () =>
    held.delete(key),
  );
  held.set(key, session);
  return session;
}

function createSession(
  remote: Remote,
  taskIds: ReadonlySet<string>,
  forget: () => void,
): SweepSession {
  let reading: Promise<SweepRows> | null = null;
  let watched = false;
  const plane = createPlane<Sweep>(START, () => {
    watched = true;
    read().catch(() => undefined);
    return () => {
      watched = false;
      forgetIfDone();
    };
  });
  const patch = (next: Partial<Sweep>) =>
    plane.set({ ...plane.get(), ...next });
  const forgetIfDone = () => {
    const { proving, parked, ticks, outcomes } = plane.get();
    if (
      !watched &&
      proving.size === 0 &&
      parked === null &&
      ticks.size === 0 &&
      outcomes.size === 0
    )
      forget();
  };

  /** A second caller joins the read already running. */
  function read(): Promise<SweepRows> {
    reading ??= readNow().finally(() => {
      reading = null;
    });
    return reading;
  }

  async function readNow(): Promise<SweepRows> {
    patch({ checking: true });
    try {
      const paths = await ownedPaths(remote, taskIds);
      if (plane.get().status !== "ready" && paths.length > 0)
        patch({
          status: "ready",
          rows: await readRows(remote, taskIds, paths, false),
        });
      const rows = await readRows(remote, taskIds, paths, true);
      const { rows: before, ticks, outcomes } = plane.get();
      patch({
        status: "ready",
        checking: false,
        rows,
        ticks: ticksAfter(ticks, before, rows),
        outcomes: reconcileSessionOutcomes(outcomes, rows),
      });
      return rows;
    } catch (error) {
      const { status } = plane.get();
      patch({
        checking: false,
        status: status === "ready" ? "ready" : "failed",
      });
      throw error;
    }
  }

  async function remove(targets: SweepRows): Promise<void> {
    const removing = removingPaths(remote);
    const paths = targets.map((row) => row.entry.worktreePath);
    removing.set(new Set([...removing.get(), ...paths]));
    try {
      const [onlyTask] = taskIds;
      const outcome = await runWorktreeCleanup(
        () => ({ wsStreamClient: remote.streamClient, close: () => undefined }),
        {
          hostId: remote.hostId,
          paths,
          source: "task_sweep",
          epicId: taskIds.size === 1 ? onlyTask : undefined,
          stopOwnersPaths: new Set(
            targets
              .filter((row) => row.entry.inUse)
              .map((row) => row.entry.worktreePath),
          ),
        },
      );
      settle(targets, outcome);
    } finally {
      const left = new Set(removing.get());
      for (const path of paths) left.delete(path);
      removing.set(left);
    }
  }

  function settle(targets: SweepRows, outcome: WorktreeCleanupOutcome): void {
    const gone = new Set(outcome.removed);
    const failed = outcome.failed.map((failure) => failure.worktreePath);
    const { rows, ticks, outcomes } = plane.get();
    const nextTicks = new Map(ticks);
    for (const path of gone) nextTicks.delete(path);
    for (const path of [...outcome.uncertain, ...failed])
      nextTicks.set(path, false);
    patch({
      rows: rows.filter((row) => !gone.has(row.entry.worktreePath)),
      ticks: nextTicks,
      outcomes: mergeSessionOutcomes(
        outcomes,
        { removed: outcome.removed, uncertain: outcome.uncertain, failed },
        new Map(
          targets.map((row) => [row.entry.worktreePath, worktreeIdentity(row)]),
        ),
      ),
    });
    forgetFolderChoices(remote.hostId, targets, gone);
    sayOutcome(outcome);
  }

  async function prove(
    agreed: SweepRows,
    hostName: string | null,
    review: () => void,
  ): Promise<{ readonly removal: Promise<void> } | null> {
    const byPath = new Map(agreed.map((row) => [row.entry.worktreePath, row]));
    let fresh: SweepRows;
    try {
      fresh = await read();
    } catch {
      toast({ tone: "error", message: SWEEP_UNCHECKED_COPY });
      return null;
    }
    const selected = fresh.filter((row) => byPath.has(row.entry.worktreePath));
    if (selected.length === 0) {
      toast({
        message:
          "Nothing was removed — the selected worktrees changed while they were being checked.",
      });
      return null;
    }
    if (selected.some((row) => row.disabled || row.entry.resolvedAt === null)) {
      toast({ tone: "error", message: SWEEP_UNCHECKED_COPY });
      return null;
    }
    const covered = selected.every((row) => {
      const seen = byPath.get(row.entry.worktreePath);
      return seen !== undefined && consentCoversRow(seen, row, taskIds);
    });
    if (covered) return { removal: remove(selected).finally(forgetIfDone) };
    patch({
      parked: captureReviewSnapshot(
        selected,
        taskIds,
        bannersFromSessionOutcomes(plane.get().outcomes),
      ),
    });
    if (watched) return null;
    toast({
      message:
        hostName === null
          ? "Sweep needs your confirmation."
          : `Sweep on ${hostName} needs your confirmation.`,
      action: { label: "Review sweep", onPress: review },
    });
    return null;
  }

  return {
    get: plane.get,
    subscribe: plane.subscribe,
    refresh: () =>
      void read().catch(() =>
        toast({ tone: "error", message: "Couldn’t refresh worktree details." }),
      ),
    tick(paths, on) {
      const ticks = new Map(plane.get().ticks);
      for (const path of paths) ticks.set(path, on);
      patch({ ticks });
    },
    takeParked() {
      const { parked } = plane.get();
      if (parked !== null) patch({ parked: null });
      return parked;
    },
    async start(agreed, hostName, review) {
      if (agreed.length === 0 || plane.get().proving.size > 0) return;
      patch({ proving: new Set(agreed.map((row) => row.entry.worktreePath)) });
      toast({
        message: `Sweeping ${agreed.length} worktree${agreed.length === 1 ? "" : "s"} in the background…`,
      });
      const proved = await prove(agreed, hostName, review).finally(() => {
        patch({ proving: NONE });
        forgetIfDone();
      });
      await proved?.removal;
    },
  };
}

/**
 * Agreement does not carry over: a worktree that work started in, or that went
 * away, loses the tick the person gave it.
 */
export function ticksAfter(
  ticks: ReadonlyMap<string, boolean>,
  before: SweepRows,
  after: SweepRows,
): ReadonlyMap<string, boolean> {
  if (ticks.size === 0) return ticks;
  const wasIdle = new Set(
    before
      .filter((row) => !row.entry.inUse)
      .map((row) => row.entry.worktreePath),
  );
  const now = new Map(after.map((row) => [row.entry.worktreePath, row]));
  return new Map(
    [...ticks].filter(([path]) => {
      const row = now.get(path);
      return row !== undefined && !(row.entry.inUse && wasIdle.has(path));
    }),
  );
}

export function isTicked(row: SweepRow, sweep: Sweep): boolean {
  return sweep.ticks.get(row.entry.worktreePath) ?? row.defaultChecked;
}

/** New chats stop offering folders and branches that are gone. */
function forgetFolderChoices(
  hostId: string,
  targets: SweepRows,
  gone: ReadonlySet<string>,
): void {
  if (gone.size === 0) return;
  const removed = {
    worktreePaths: gone,
    branches: targets.flatMap(({ entry }) =>
      entry.branch !== null && gone.has(entry.worktreePath)
        ? [{ repoIdentifier: entry.repoIdentifier, branch: entry.branch }]
        : [],
    ),
  };
  useWorktreeIntentStagingStore
    .getState()
    .purgeRemovedWorktreeIntents(hostId, removed);
  useWorktreeIntentMemoryStore
    .getState()
    .purgeRemovedWorktreeIntents(hostId, removed);
}

function sayOutcome({ removed, failed, uncertain }: WorktreeCleanupOutcome) {
  const count = (paths: readonly unknown[], words: string) =>
    paths.length === 0
      ? []
      : [`${paths.length} worktree${paths.length === 1 ? "" : "s"} ${words}`];
  const parts = [
    ...count(removed, "swept"),
    ...count(failed, "couldn’t be removed"),
    ...count(uncertain, "unconfirmed"),
  ];
  if (parts.length === 0) return;
  const detail = worktreeCleanupFailureDetail(failed);
  toast({
    tone: failed.length + uncertain.length === 0 ? "success" : "error",
    message: [parts.join(", "), ...(detail === null ? [] : [detail])].join(
      "\n",
    ),
  });
}

export function checkedAt(rows: SweepRows): number | null {
  return oldestResolvedAt(rows.map((row) => row.entry.resolvedAt));
}
