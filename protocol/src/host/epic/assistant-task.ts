import { v5 as uuidv5 } from "uuid";

/**
 * The namespace {@link assistantTaskIdFor} derives under. Fixed for good:
 * another value gives every person a second assistant task and orphans the
 * first.
 */
export const ASSISTANT_TASK_NAMESPACE = "1716ed61-0788-4b2d-a9b0-c4ab2a7386e5";

/**
 * The id of a person's one assistant task. Derived, so two computers creating
 * it at once claim the same id and any reader recognises it without a cloud
 * read.
 *
 * The hash is a version-5 UUID's, marked version 8, the version for custom
 * schemes. Older imports left ordinary tasks with version-5 ids; no other
 * task id is version 8, so the server reserves that version for these.
 */
export function assistantTaskIdFor(userId: string): string {
  const hashed = uuidv5(userId, ASSISTANT_TASK_NAMESPACE);
  return `${hashed.slice(0, 14)}8${hashed.slice(15)}`;
}

export function isAssistantTaskId(epicId: string, userId: string): boolean {
  return epicId === assistantTaskIdFor(userId);
}
