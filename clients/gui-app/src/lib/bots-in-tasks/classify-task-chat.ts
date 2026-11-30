import type { ChatCreatorOrigin } from "@traycer/protocol/host/epic/chat-records";
import type {
  ArtifactsSlice,
  DeletedArtifactsSlice,
} from "@/stores/epics/open-epic/types";

/**
 * Which pane, if any, a task chat belongs in.
 *
 * `bot` is a top-level GUI chat, including one another task's agent started.
 * `thread` carries `threadOf`. `agent` is a child chat of a chat or terminal
 * agent in this task. `terminal-agent` is a terminal-agent row.
 * `artifact-chat` is parented at one of this task's artifacts.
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
 * `threadOf`, `creatorIsAgent` and `creatorOrigin` are `null` when the record
 * plane has not stated them. `null` on `creatorIsAgent` is not `false`:
 * absence still means "a parent that is a chat of this task is a child
 * agent".
 */
export interface ClassifiableTaskChat {
  readonly id: string;
  readonly kind: "chat" | "terminal-agent";
  readonly parentId: string | null;
  readonly threadOf: string | null;
  readonly creatorIsAgent: boolean | null;
  readonly creatorOrigin: ChatCreatorOrigin | null;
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
  readonly creatorIsAgent?: boolean | null;
  readonly creatorOrigin?: ChatCreatorOrigin | null;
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
    creatorIsAgent: source.creatorIsAgent ?? null,
    creatorOrigin: source.creatorOrigin ?? null,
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
    creatorIsAgent: null,
    creatorOrigin: null,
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
 * Order is the classification: a terminal-agent row is that kind before any
 * parent rule; a stated `threadOf` is a thread before the parent rules; then
 * a parent among this task's artifacts is an artifact chat.
 *
 * With the origin unknown or not stated, a chat an agent created
 * (`creatorIsAgent`) is an agent's, under any parent or none, as the host
 * reads it: a parent this task has not shown may be a same-task agent's chat
 * that has not arrived.
 *
 * With `creatorOrigin` stated it decides the rest: a person's chat, or one
 * another task's agent started, is a bot; a same-task agent's is a child,
 * whether or not its parent has arrived; a chat nobody recorded the creator
 * of is a child of a parent that is a chat or terminal agent of this task,
 * and otherwise a bot.
 *
 * Without it, the reading that predates the fact: a parent that is neither a
 * chat nor a terminal agent of this task is a bot (a task another task's
 * agent started names that agent's chat); a child of a chat is an agent;
 * everything else is a bot, including a top-level chat whose parent is null.
 *
 * With the artifacts unknown, a parent this task holds no chat or terminal
 * agent under reads as an artifact unless an agent created the chat: people
 * open chats on artifacts, and an agent's chat outside this task's chats is
 * the one that started the task.
 */
function readTaskChat(
  record: ClassifiableTaskChat,
  census: TaskChatCensus,
): TaskChatReading {
  if (record.kind === "terminal-agent") return settled("terminal-agent");
  if (record.threadOf !== null) return settled("thread");
  const parentId = record.parentId;
  const origin = record.creatorOrigin;
  const agentWithoutOrigin =
    (origin === null || origin === "unknown") && record.creatorIsAgent === true;
  if (parentId === null) {
    return settled(origin === "agent" || agentWithoutOrigin ? "agent" : "bot");
  }
  const parentInTask =
    census.chatIds.has(parentId) || census.terminalAgentIds.has(parentId);
  if (!parentInTask && isArtifactParent(record, parentId, census)) {
    return settled("artifact-chat");
  }
  if (agentWithoutOrigin) return settled("agent");
  if (origin !== null) return readByOrigin(origin, parentInTask);
  if (!parentInTask) return { role: "bot", parentUnresolved: true };
  const parentIsChat = census.chatIds.has(parentId);
  if (record.creatorIsAgent === null && parentIsChat) return settled("agent");
  return settled("bot");
}

/** Whether a parent this task holds no chat or terminal agent under is an artifact. */
function isArtifactParent(
  record: ClassifiableTaskChat,
  parentId: string,
  census: TaskChatCensus,
): boolean {
  if (census.artifactIds !== null) return census.artifactIds.has(parentId);
  const origin = record.creatorOrigin;
  const agentCreated =
    origin === null
      ? record.creatorIsAgent === true
      : origin === "agent" || origin === "agent-other-task";
  return !agentCreated;
}

/** The role a stated creator decides, for a chat with a parent that is not an artifact. */
function readByOrigin(
  origin: ChatCreatorOrigin,
  parentInTask: boolean,
): TaskChatReading {
  switch (origin) {
    case "person":
    case "agent-other-task":
      return settled("bot");
    case "agent":
      return settled("agent");
    case "unknown":
      return parentInTask
        ? settled("agent")
        : { role: "bot", parentUnresolved: true };
  }
}

/** Classify one row against the task's own ids ({@link readTaskChat}). */
export function classifyTaskChat(
  record: ClassifiableTaskChat,
  census: TaskChatCensus,
): TaskChatRole {
  return readTaskChat(record, census).role;
}

/**
 * Whether a row is a bot that may be offered what only a bot has (a new
 * thread, the factory contact, a tab of its own when the task opens): a bot
 * whose role does not rest on a parent this task has not shown yet, which
 * may still turn out to be its own chat.
 */
export function isSettledBot(
  record: ClassifiableTaskChat,
  census: TaskChatCensus,
): boolean {
  const reading = readTaskChat(record, census);
  return reading.role === "bot" && !reading.parentUnresolved;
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

/** Active bot rows, in the order they were added to the task. */
export function botsForPane(
  records: ReadonlyArray<ClassifiableTaskChat>,
  census: TaskChatCensus,
): ReadonlyArray<ClassifiableTaskChat> {
  return inOrderAdded(
    records.filter(
      (record) =>
        record.archivedAt === null &&
        classifyTaskChat(record, census) === "bot",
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
