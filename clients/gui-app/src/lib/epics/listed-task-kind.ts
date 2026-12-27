import { Factory, Layers, type LucideIcon } from "lucide-react";
import {
  taskKindSchema,
  type TaskKind,
} from "@traycer/protocol/host/epic/task-kind";
import { isAssistantTaskId } from "@traycer/protocol/host/epic/assistant-task";

/**
 * The kinds a list of tasks shows, and a task can be changed to. The
 * assistant's task has Tracy's row, and takes its kind only when it is made.
 */
export const listedTaskKindSchema = taskKindSchema.exclude(["assistant"]);
export type ListedTaskKind = Exclude<TaskKind, "assistant">;

/** The icon that stands for each kind, over its list and in a link to one. */
export const TASK_KIND_ICON: Readonly<Record<ListedTaskKind, LucideIcon>> = {
  task: Layers,
  factory: Factory,
};

/**
 * The kind a list shows a task as, `null` where the answer names none, or
 * `undefined` for a person's assistant, which no list shows. Its id says so
 * where its kind does not.
 */
export function listedTaskKindOf(
  kind: TaskKind | undefined,
  epic: { readonly id: string; readonly createdBy: string },
): ListedTaskKind | null | undefined {
  if (kind === "assistant") return undefined;
  if (kind !== undefined) return kind;
  return isAssistantTaskId(epic.id, epic.createdBy) ? undefined : null;
}
