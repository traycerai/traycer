/**
 * Which pane, if any, a task chat belongs in.
 *
 * `bot` is a top-level GUI chat. `thread` carries `threadOf`. `agent` is a
 * child chat of a chat or terminal agent in this task. `terminal-agent` is a
 * terminal-agent row. `artifact-chat` is parented at something that is neither.
 */
export type TaskChatRole =
  | "bot"
  | "thread"
  | "agent"
  | "terminal-agent"
  | "artifact-chat";

/**
 * One chat or terminal-agent row, reduced to the fields classification reads.
 *
 * `threadOf` and `creatorIsAgent` are `null` when the record plane has not
 * stated them. `null` on `creatorIsAgent` is not `false`: absence still means
 * "a parent that is a chat of this task is a child agent".
 */
export interface ClassifiableTaskChat {
  readonly id: string;
  readonly kind: "chat" | "terminal-agent";
  readonly parentId: string | null;
  readonly threadOf: string | null;
  readonly creatorIsAgent: boolean | null;
  readonly updatedAt: number;
  readonly archivedAt: number | null;
}

/**
 * A chat row that may or may not carry the two fields yet. Callers pass a
 * `ChatProjection` directly; the missing fields read as absent.
 */
export interface TaskChatSource {
  readonly id: string;
  readonly parentId: string | null;
  readonly updatedAt: number;
  readonly archivedAt: number | null;
  readonly threadOf?: string | null;
  readonly creatorIsAgent?: boolean | null;
}

/** Ids of every chat and terminal agent in the task, archived included. */
export interface TaskChatCensus {
  readonly chatIds: ReadonlySet<string>;
  readonly terminalAgentIds: ReadonlySet<string>;
}

export interface TaskChatCensusIds {
  readonly chatIds: ReadonlyArray<string>;
  readonly terminalAgentIds: ReadonlyArray<string>;
}

export function censusOf(ids: TaskChatCensusIds): TaskChatCensus {
  return {
    chatIds: new Set(ids.chatIds),
    terminalAgentIds: new Set(ids.terminalAgentIds),
  };
}

function statedString(value: string | null | undefined): string | null {
  if (value === undefined || value === null || value.length === 0) return null;
  return value;
}

export function classifiableChat(source: TaskChatSource): ClassifiableTaskChat {
  const creatorIsAgent = source.creatorIsAgent;
  return {
    id: source.id,
    kind: "chat",
    parentId: statedString(source.parentId),
    threadOf: statedString(source.threadOf),
    creatorIsAgent: creatorIsAgent === undefined ? null : creatorIsAgent,
    updatedAt: source.updatedAt,
    archivedAt: source.archivedAt,
  };
}

export function classifiableTerminalAgent(
  source: TaskChatSource,
): ClassifiableTaskChat {
  return {
    id: source.id,
    kind: "terminal-agent",
    parentId: statedString(source.parentId),
    threadOf: null,
    creatorIsAgent: null,
    updatedAt: source.updatedAt,
    archivedAt: source.archivedAt,
  };
}

/**
 * Classify one row against the task's own ids.
 *
 * Order is the classification: a terminal-agent row is that kind before any
 * parent rule; a stated `threadOf` is a thread before the parent rules; a
 * parent that is neither a chat nor a terminal agent of this task is an
 * artifact chat; a child of a chat (or, when `creatorIsAgent` is true, of a
 * terminal agent) is an agent. Everything else is a bot, including a
 * top-level chat whose parent is null.
 */
export function classifyTaskChat(
  record: ClassifiableTaskChat,
  census: TaskChatCensus,
): TaskChatRole {
  if (record.kind === "terminal-agent") return "terminal-agent";
  if (record.threadOf !== null) return "thread";
  const parentId = record.parentId;
  if (parentId === null) return "bot";
  const parentIsChat = census.chatIds.has(parentId);
  const parentIsTerminalAgent = census.terminalAgentIds.has(parentId);
  if (!parentIsChat && !parentIsTerminalAgent) return "artifact-chat";
  if (record.creatorIsAgent === null && parentIsChat) return "agent";
  if (
    record.creatorIsAgent === true &&
    (parentIsChat || parentIsTerminalAgent)
  ) {
    return "agent";
  }
  return "bot";
}

/**
 * Active bot rows, most recently updated first. Equal timestamps break on
 * id so the order does not depend on the input order.
 */
export function botsForPane(
  records: ReadonlyArray<ClassifiableTaskChat>,
  census: TaskChatCensus,
): ReadonlyArray<ClassifiableTaskChat> {
  return records
    .filter(
      (record) =>
        record.archivedAt === null &&
        classifyTaskChat(record, census) === "bot",
    )
    .slice()
    .sort((left, right) => {
      if (right.updatedAt !== left.updatedAt) {
        return right.updatedAt - left.updatedAt;
      }
      if (left.id < right.id) return -1;
      if (left.id > right.id) return 1;
      return 0;
    });
}
