import type { ChatKind } from "@traycer/protocol/host/epic/chat-records";
import type {
  ArtifactsSlice,
  DeletedArtifactsSlice,
} from "@/stores/epics/open-epic/types";

/**
 * Which pane, if any, a task chat belongs in.
 *
 * `bot`, `thread` and `agent` are the chat's stated kind, or for a chat with
 * none, what its position makes it: a top-level chat, one carrying
 * `threadOf`, a child of a chat or terminal agent in this task.
 * `terminal-agent` is a terminal-agent row. `artifact-chat` is a chat with no
 * stated kind parented at one of this task's artifacts.
 */
export type TaskChatRole =
  | "bot"
  | "thread"
  | "agent"
  | "terminal-agent"
  | "artifact-chat";

/**
 * One chat or terminal-agent row, reduced to the fields classification reads.
 * `threadOf` and `chatKind` are `null` when the record plane has not stated
 * them.
 */
export interface ClassifiableTaskChat {
  readonly id: string;
  readonly kind: "chat" | "terminal-agent";
  readonly parentId: string | null;
  readonly threadOf: string | null;
  readonly chatKind: ChatKind | null;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly archivedAt: number | null;
}

/**
 * A chat row that may or may not carry the bot facts yet. Callers pass a
 * `ChatProjection` directly; the missing fields read as absent.
 */
export interface TaskChatSource {
  readonly id: string;
  readonly parentId: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly archivedAt: number | null;
  readonly threadOf?: string | null;
  readonly chatKind?: ChatKind | null;
}

/**
 * Ids of every chat, terminal agent and artifact in the task, archived and
 * deleted included. `artifactIds` is `null` where the task's artifacts are
 * not known (a task that is not open, read from its chat records alone).
 */
export interface TaskChatCensus {
  readonly chatIds: ReadonlySet<string>;
  readonly terminalAgentIds: ReadonlySet<string>;
  readonly artifactIds: ReadonlySet<string> | null;
}

export interface TaskChatCensusIds {
  readonly chatIds: ReadonlyArray<string>;
  readonly terminalAgentIds: ReadonlyArray<string>;
  readonly artifactIds: ReadonlyArray<string> | null;
}

export function censusOf(ids: TaskChatCensusIds): TaskChatCensus {
  return {
    chatIds: new Set(ids.chatIds),
    terminalAgentIds: new Set(ids.terminalAgentIds),
    artifactIds: ids.artifactIds === null ? null : new Set(ids.artifactIds),
  };
}

/** The open task's artifact ids, deleted ones included. */
export function taskArtifactIds(state: {
  readonly artifacts: ArtifactsSlice;
  readonly deletedArtifacts: DeletedArtifactsSlice;
}): ReadonlyArray<string> {
  return [...state.artifacts.allIds, ...state.deletedArtifacts.allIds];
}

function statedString(value: string | null | undefined): string | null {
  if (value === undefined || value === null || value.length === 0) return null;
  return value;
}

export function classifiableChat(source: TaskChatSource): ClassifiableTaskChat {
  return {
    id: source.id,
    kind: "chat",
    parentId: statedString(source.parentId),
    threadOf: statedString(source.threadOf),
    chatKind: source.chatKind ?? null,
    createdAt: source.createdAt,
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
    chatKind: null,
    createdAt: source.createdAt,
    updatedAt: source.updatedAt,
    archivedAt: source.archivedAt,
  };
}

/**
 * A role, and whether a bot's rests on a parent the census does not hold: a
 * parent that may be a chat of this task that has not arrived yet, and would
 * make the chat a child once it does.
 */
interface TaskChatReading {
  readonly role: TaskChatRole;
  readonly parentUnresolved: boolean;
}

function settled(role: TaskChatRole): TaskChatReading {
  return { role, parentUnresolved: false };
}

/**
 * Order is the classification, and the host's `taskChatRole` follows the same
 * one: a terminal-agent row is that kind; then the kind the chat's creating
 * host stated decides alone.
 *
 * A chat with no stated kind reads by its position: a stated `threadOf` makes
 * it a thread, a parent among this task's artifacts an artifact chat, no
 * parent a bot, a chat or terminal agent of this task as parent a child, and
 * any other parent leaves it a bot that is not settled, since the parent may
 * be a chat of this task that has not arrived.
 *
 * With the artifacts unknown, such a chat under a parent this task holds no
 * chat or terminal agent under reads as an artifact's: people open chats on
 * artifacts.
 */
function readTaskChat(
  record: ClassifiableTaskChat,
  census: TaskChatCensus,
): TaskChatReading {
  if (record.kind === "terminal-agent") return settled("terminal-agent");
  if (record.chatKind !== null) return settled(record.chatKind);
  if (record.threadOf !== null) return settled("thread");
  const parentId = record.parentId;
  if (parentId === null) return settled("bot");
  const parentInTask =
    census.chatIds.has(parentId) || census.terminalAgentIds.has(parentId);
  if (isArtifactParent(parentId, parentInTask, census)) {
    return settled("artifact-chat");
  }
  if (parentInTask) return settled("agent");
  return { role: "bot", parentUnresolved: true };
}

/**
 * Whether the parent is one of this task's artifacts: by the artifacts where
 * they are known, whatever else holds the same id; else a parent this task
 * holds no chat or terminal agent under.
 */
function isArtifactParent(
  parentId: string,
  parentInTask: boolean,
  census: TaskChatCensus,
): boolean {
  if (census.artifactIds !== null) return census.artifactIds.has(parentId);
  return !parentInTask;
}

/** Classify one row against the task's own ids ({@link readTaskChat}). */
export function classifyTaskChat(
  record: ClassifiableTaskChat,
  census: TaskChatCensus,
): TaskChatRole {
  return readTaskChat(record, census).role;
}

/**
 * The row's role, or `null` for a bot whose role rests on a parent this task
 * has not shown yet, which may still turn out to be its own chat. What only a
 * bot has (the Bots list and its count, Bot settings, a new thread, the
 * conversation view, a tab of its own when the task opens) reads this, never
 * {@link classifyTaskChat}.
 */
export function settledTaskChatRole(
  record: ClassifiableTaskChat,
  census: TaskChatCensus,
): TaskChatRole | null {
  const reading = readTaskChat(record, census);
  return reading.parentUnresolved ? null : reading.role;
}

/** Whether a row is a bot by {@link settledTaskChatRole}. */
export function isSettledBot(
  record: ClassifiableTaskChat,
  census: TaskChatCensus,
): boolean {
  return settledTaskChatRole(record, census) === "bot";
}

/**
 * Most recently updated first. Equal timestamps break on id so the order
 * does not depend on the input order.
 */
function newestFirst(
  records: ReadonlyArray<ClassifiableTaskChat>,
): ReadonlyArray<ClassifiableTaskChat> {
  return records.slice().sort((left, right) => {
    if (right.updatedAt !== left.updatedAt) {
      return right.updatedAt - left.updatedAt;
    }
    if (left.id < right.id) return -1;
    if (left.id > right.id) return 1;
    return 0;
  });
}

/**
 * The order bots were added to the task, oldest first, so a reply or a change
 * of state never moves a row under the pointer. Equal times break on id.
 */
function inOrderAdded(
  records: ReadonlyArray<ClassifiableTaskChat>,
): ReadonlyArray<ClassifiableTaskChat> {
  return records.slice().sort((left, right) => {
    if (left.createdAt !== right.createdAt) {
      return left.createdAt - right.createdAt;
    }
    if (left.id < right.id) return -1;
    if (left.id > right.id) return 1;
    return 0;
  });
}

/** Active {@link isSettledBot} rows, in the order they were added to the task. */
export function botsForPane(
  records: ReadonlyArray<ClassifiableTaskChat>,
  census: TaskChatCensus,
): ReadonlyArray<ClassifiableTaskChat> {
  return inOrderAdded(
    records.filter(
      (record) => record.archivedAt === null && isSettledBot(record, census),
    ),
  );
}

/**
 * Active {@link isSettledBot} rows, most recently updated first: the order a
 * task with no saved layout opens its bot tabs in, the newest in front.
 */
export function settledBotsForPane(
  records: ReadonlyArray<ClassifiableTaskChat>,
  census: TaskChatCensus,
): ReadonlyArray<ClassifiableTaskChat> {
  return newestFirst(
    records.filter(
      (record) => record.archivedAt === null && isSettledBot(record, census),
    ),
  );
}
