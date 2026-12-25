import {
  groupInputFromTask,
  type TaskListGroupInput,
} from "@/components/layout/tabs/side-strip/task-list-grouping";
import type { ListTaskLight } from "@traycer/protocol/host/epic/unary-schemas";
import type { TaskEdit } from "./task-edits";

/** A task as a list draws it. */
export interface TaskRow {
  readonly row: TaskListGroupInput;
  /** Null when the answer did not say. */
  readonly pinned: boolean | null;
  /** The computers the person's own chats of the task are on, or null as above. */
  readonly chatHostIds: readonly string[] | null;
}

/** `hostId` is the computer that keeps the task, where only one does. */
export function taskRowOf(task: ListTaskLight, hostId: string): TaskRow | null {
  const row = groupInputFromTask(task);
  if (row === null) return null;
  return {
    row: row.homeLocal ? { ...row, localHostId: hostId } : row,
    pinned: task.pinned ?? null,
    chatHostIds: task.chatHostIds ?? null,
  };
}

/** The row with a write shown on it that no read carries yet. */
export function editedRow(task: TaskRow, edit: TaskEdit | undefined): TaskRow {
  if (edit === undefined) return task;
  const { row, pinned } = task;
  return {
    ...task,
    row: {
      ...row,
      title: edit.title ?? row.title,
      kind: edit.kind ?? row.kind,
    },
    pinned: edit.pinned ?? pinned,
  };
}
