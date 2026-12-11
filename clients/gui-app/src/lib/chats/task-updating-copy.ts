/**
 * What the row at the top of a task and its progress window say while a run
 * updates the task's chats; the first sentence of {@link TASK_UPDATING_MESSAGE}.
 */
export const TASK_CHATS_UPDATING_SENTENCE =
  "This task's chats are still being updated.";

/**
 * What the app says when a task's host refuses a new thread or nested chat
 * with `TASK_UPDATING`: its chat file is still in its old format, and the
 * create can run once it is updated.
 */
export const TASK_UPDATING_MESSAGE = `${TASK_CHATS_UPDATING_SENTENCE} Try again after Traycer restarts on its computer.`;
