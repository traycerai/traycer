import type { TaskKind } from "@traycer/protocol/host/epic/task-kind";
import type { Remote } from "./rpc";

/** Settled edits kept for lists that have not read again since. */
const KEPT_EDITS = 200;

/** What a write changes on a task's rows. A field left out is unchanged. */
export interface TaskEdit {
  readonly title?: string;
  readonly pinned?: boolean;
  readonly kind?: TaskKind;
  readonly deleted?: true;
}

export interface PendingTaskEdit {
  /** The computer took the write. Lists read again and then drop the edit. */
  accept(): void;
  /** The computer refused it. Every list goes back to what it had. */
  refuse(): void;
}

interface HeldEdit {
  readonly taskId: string;
  readonly edit: TaskEdit;
  /** When it was accepted, or null while the computer has not answered. */
  acceptedAt: number | null;
}

interface TaskEdits {
  held: readonly HeldEdit[];
  readonly shown: Set<() => void>;
  readonly accepted: Set<() => void>;
}

const editsByRemote = new WeakMap<Remote, TaskEdits>();

function editsOf(remote: Remote): TaskEdits {
  const existing = editsByRemote.get(remote);
  if (existing !== undefined) return existing;
  const edits: TaskEdits = {
    held: [],
    shown: new Set(),
    accepted: new Set(),
  };
  editsByRemote.set(remote, edits);
  return edits;
}

function tell(listeners: ReadonlySet<() => void>): void {
  for (const listener of Array.from(listeners)) listener();
}

/** Shows a write in every task list at once, before the computer answers. */
export function beginTaskEdit(
  remote: Remote,
  taskId: string,
  edit: TaskEdit,
): PendingTaskEdit {
  const edits = editsOf(remote);
  const entry: HeldEdit = { taskId, edit, acceptedAt: null };
  edits.held = [...edits.held, entry];
  tell(edits.shown);
  return {
    accept() {
      if (entry.acceptedAt !== null || !edits.held.includes(entry)) return;
      entry.acceptedAt = Date.now();
      const settled = edits.held.filter((item) => item.acceptedAt !== null);
      const dropped = new Set(settled.slice(0, -KEPT_EDITS));
      if (dropped.size > 0)
        edits.held = edits.held.filter((item) => !dropped.has(item));
      tell(edits.shown);
      tell(edits.accepted);
    },
    refuse() {
      if (entry.acceptedAt !== null || !edits.held.includes(entry)) return;
      edits.held = edits.held.filter((item) => item !== entry);
      tell(edits.shown);
    },
  };
}

/**
 * The edits a list read at `readStartedAt` does not carry yet, by task. A
 * delete holds for good: a slow answer must not bring the task back.
 */
export function taskEditsSince(
  remote: Remote,
  readStartedAt: number,
): ReadonlyMap<string, TaskEdit> {
  const byTask = new Map<string, TaskEdit>();
  for (const { taskId, edit, acceptedAt } of editsOf(remote).held) {
    const unread = acceptedAt === null || acceptedAt >= readStartedAt;
    if (!unread && edit.deleted !== true) continue;
    byTask.set(taskId, { ...byTask.get(taskId), ...edit });
  }
  return byTask;
}

/** `shown` runs when the edits change, `accepted` when a list should reread. */
export function watchTaskEdits(
  remote: Remote,
  shown: () => void,
  accepted: () => void,
): () => void {
  const edits = editsOf(remote);
  const onShown = () => shown();
  const onAccepted = () => accepted();
  edits.shown.add(onShown);
  edits.accepted.add(onAccepted);
  return () => {
    edits.shown.delete(onShown);
    edits.accepted.delete(onAccepted);
  };
}
