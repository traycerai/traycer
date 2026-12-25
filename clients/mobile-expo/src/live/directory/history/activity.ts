import type { HistoryItem } from "@/components/home/data/home-page.data";
import {
  formatUpdatedLabel,
  toHistoryRecencyBucket,
} from "@/components/home/data/home-page.data";
import { isChatVisibleToUser } from "@/stores/epics/open-epic/projection-helpers";
import { createPlane, type Readable } from "../plane";
import { recordStream, type RecordFrame } from "../record-stream";
import type { Remote } from "../rpc";

const DEBOUNCE_MS = 750;
const RETRY_MS = [2_000, 5_000, 15_000, 30_000, 60_000];
/** How long a list is asked again for a change it does not show. */
const EXPECTED_FOR_MS = 10 * 60_000;
const MAX_TASKS = 64;
/** A removal names no task and no time, so it buys a fixed number of reads. */
const REMOVAL_READS = 3;

interface Change {
  /** The computer's clock. */
  readonly at: number;
  readonly expiresAt: number;
}

export interface OwnActivity {
  /** The person's newest chat change in each task, until a list carries it. */
  readonly changes: ReadonlyMap<string, Change>;
  /** Counts up with each chat change or removal. */
  readonly revision: number;
  readonly removals: number;
}

const QUIET: OwnActivity = { changes: new Map(), revision: 0, removals: 0 };

type ListedAt = Pick<HistoryItem, "epicId" | "recentAtMs">;

interface ActivityWatch extends Readable<OwnActivity> {
  /** A list read these rows, so the changes they carry are settled. */
  settle(items: readonly ListedAt[]): void;
}

const watches = new WeakMap<Remote, ActivityWatch>();

/**
 * Where the person's own chats changed in any task, open or not. The list of
 * tasks has no live stream, so it moves by these.
 */
export function ownActivity(remote: Remote): ActivityWatch {
  const held = watches.get(remote);
  if (held !== undefined) return held;
  const plane = createPlane<OwnActivity>(QUIET, () =>
    recordStream(remote).readAll({ frames, resumed: () => undefined }),
  );

  function frames(batch: readonly RecordFrame[]): void {
    const last = plane.get();
    const now = Date.now();
    const changes = new Map(
      [...last.changes].filter(([, change]) => change.expiresAt > now),
    );
    let { removals } = last;
    let seen = false;
    for (const { delta } of batch) {
      if (delta.kind !== "upsert") {
        removals += 1;
        seen = true;
        continue;
      }
      const { origin, ownerUserId, updatedAt } = delta.record;
      const own = isChatVisibleToUser(
        origin,
        ownerUserId,
        remote.userId,
        remote.userId,
      );
      if (!own) continue;
      const at = Math.max(changes.get(delta.epicId)?.at ?? 0, updatedAt);
      changes.delete(delta.epicId);
      changes.set(delta.epicId, { at, expiresAt: now + EXPECTED_FOR_MS });
      seen = true;
    }
    if (!seen) return;
    for (const taskId of [...changes.keys()].slice(0, -MAX_TASKS))
      changes.delete(taskId);
    plane.set({ changes, revision: last.revision + 1, removals });
  }

  const watch: ActivityWatch = {
    get: plane.get,
    subscribe: plane.subscribe,
    settle(items) {
      const last = plane.get();
      if (last.changes.size === 0) return;
      const carried = items.filter(
        (item) =>
          (item.recentAtMs ?? -Infinity) >=
          (last.changes.get(item.epicId)?.at ?? Infinity),
      );
      if (carried.length === 0) return;
      const changes = new Map(last.changes);
      for (const item of carried) changes.delete(item.epicId);
      plane.set({ ...last, changes });
    },
  };
  watches.set(remote, watch);
  return watch;
}

/** Puts a task the person changed `at` where the next read will. */
export function liftedItem(
  item: HistoryItem,
  at: number | undefined,
  nowMs: number,
): HistoryItem {
  if (at === undefined || at <= (item.recentAtMs ?? item.updatedAtMs))
    return item;
  return {
    ...item,
    recentAtMs: at,
    recentLabel: formatUpdatedLabel(at),
    recentBucket: toHistoryRecencyBucket(at, nowMs),
  };
}

/**
 * Reads a list again after the person's own activity, and keeps asking, more
 * and more slowly, until the list carries it.
 */
export function followActivity(
  remote: Remote,
  reread: () => Promise<void>,
): () => void {
  const watch = ownActivity(remote);
  let { revision, removals } = watch.get();
  let removalReads = 0;
  let attempts = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let ended = false;

  function schedule(delay: number): void {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(run, delay);
  }

  function run(): void {
    timer = null;
    const asked = watch.get().revision;
    if (removalReads > 0) removalReads -= 1;
    void reread().then(() => {
      if (ended || timer !== null) return;
      const now = Date.now();
      const { changes, revision: current } = watch.get();
      const owed = [...changes.values()].some(
        ({ expiresAt }) => expiresAt > now,
      );
      if (current === asked && !owed && removalReads === 0) return;
      schedule(RETRY_MS[Math.min(attempts, RETRY_MS.length - 1)]);
      attempts += 1;
    });
  }

  const stop = watch.subscribe(() => {
    const next = watch.get();
    if (next.revision === revision) return;
    revision = next.revision;
    if (next.removals !== removals) {
      removals = next.removals;
      removalReads = REMOVAL_READS;
    }
    attempts = 0;
    schedule(DEBOUNCE_MS);
  });
  return () => {
    ended = true;
    stop();
    if (timer !== null) clearTimeout(timer);
  };
}
