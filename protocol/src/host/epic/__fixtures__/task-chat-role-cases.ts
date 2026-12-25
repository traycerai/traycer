import type { ChatKind } from "../chat-records";

/**
 * How a GUI chat of a task reads by the facts its record carries, where the
 * task's artifacts are known. Every reader of a chat's role must agree, so
 * each tests against this one table, imported by package specifier.
 *
 * A stated kind decides alone; a chat with none reads by its position.
 */

/** Where the chat's parent is, as the task knows it. */
export type TaskChatRoleCaseParent =
  | "none"
  | "task-chat"
  | "task-terminal-agent"
  | "artifact"
  /** An id the task shows nothing under: possibly a chat not arrived yet. */
  | "not-shown";

/**
 * `unresolved-bot` is a chat no fact settles: it may still turn out to be a
 * child of a chat not arrived yet, so nothing a bot alone is offered applies.
 */
export type TaskChatRoleCaseRole =
  | "bot"
  | "unresolved-bot"
  | "thread"
  | "agent"
  | "artifact-chat";

export interface TaskChatRoleCase {
  readonly name: string;
  readonly isThread: boolean;
  readonly parent: TaskChatRoleCaseParent;
  readonly chatKind: ChatKind | null;
  readonly role: TaskChatRoleCaseRole;
}

export const TASK_CHAT_ROLE_CASES: ReadonlyArray<TaskChatRoleCase> = [
  {
    name: "a top-level bot",
    isThread: false,
    parent: "none",
    chatKind: "bot",
    role: "bot",
  },
  {
    name: "a person's chat under a chat of the task",
    isThread: false,
    parent: "task-chat",
    chatKind: "bot",
    role: "bot",
  },
  {
    name: "another task's agent's chat under its sender",
    isThread: false,
    parent: "not-shown",
    chatKind: "bot",
    role: "bot",
  },
  {
    name: "a same-task agent's chat under its sender",
    isThread: false,
    parent: "task-chat",
    chatKind: "agent",
    role: "agent",
  },
  {
    name: "a same-task agent's chat before its sender arrives",
    isThread: false,
    parent: "not-shown",
    chatKind: "agent",
    role: "agent",
  },
  {
    name: "a thread",
    isThread: true,
    parent: "task-chat",
    chatKind: "thread",
    role: "thread",
  },
  {
    name: "a chat with a thread origin that states another kind",
    isThread: true,
    parent: "task-chat",
    chatKind: "bot",
    role: "bot",
  },
  {
    name: "an unlabelled thread",
    isThread: true,
    parent: "task-chat",
    chatKind: null,
    role: "thread",
  },
  {
    name: "an unlabelled thread under a parent the task does not show",
    isThread: true,
    parent: "not-shown",
    chatKind: null,
    role: "thread",
  },
  {
    name: "a chat on an artifact",
    isThread: false,
    parent: "artifact",
    chatKind: "bot",
    role: "bot",
  },
  {
    name: "an unlabelled chat on an artifact",
    isThread: false,
    parent: "artifact",
    chatKind: null,
    role: "artifact-chat",
  },
  {
    name: "an unlabelled top-level chat",
    isThread: false,
    parent: "none",
    chatKind: null,
    role: "bot",
  },
  {
    name: "an unlabelled chat under a chat of the task",
    isThread: false,
    parent: "task-chat",
    chatKind: null,
    role: "agent",
  },
  {
    name: "an unlabelled chat under a terminal agent of the task",
    isThread: false,
    parent: "task-terminal-agent",
    chatKind: null,
    role: "agent",
  },
  {
    name: "an unlabelled chat under a parent the task does not show",
    isThread: false,
    parent: "not-shown",
    chatKind: null,
    role: "unresolved-bot",
  },
];
