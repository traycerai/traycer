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
 * `threadOf`, a child of a chat in this task. `artifact-chat` is a chat with
 * no stated kind parented at one of this task's artifacts.
 */
export type TaskChatRole = "bot" | "thread" | "agent" | "artifact-chat";

/**
 * One chat row, reduced to the fields classification reads. `threadOf` and
 * `chatKind` are `null` when the record plane has not stated them.
 * `pendingMove` is a terminal agent the host is still converting into a chat.
 */
export interface ClassifiableTaskChat {
  readonly id: string;
  readonly parentId: string | null;
  readonly threadOf: string | null;
  readonly chatKind: ChatKind | null;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly archivedAt: number | null;
  readonly pendingMove: boolean;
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
  readonly pendingMove?: boolean;
}

/**
 * Ids of every chat and artifact in the task, archived and deleted
 * included. `artifactIds` is `null` where the task's artifacts are
 * not known (a task that is not open, read from its chat records alone).
 * `uncheckedChatIds` are the chats the task's chat update on their own
 * computer could not check (`uncheckedTaskChatIds`): empty where that
 * computer's answer is not known.
 */
export interface TaskChatCensus {
  readonly chatIds: ReadonlySet<string>;
  readonly artifactIds: ReadonlySet<string> | null;
  readonly uncheckedChatIds: ReadonlySet<string>;
}

export interface TaskChatCensusIds {
  readonly chatIds: ReadonlyArray<string>;
  readonly artifactIds: ReadonlyArray<string> | null;
  readonly uncheckedChatIds: ReadonlyArray<string>;
}

export function censusOf(ids: TaskChatCensusIds): TaskChatCensus {
  return {
    chatIds: new Set(ids.chatIds),
    artifactIds: ids.artifactIds === null ? null : new Set(ids.artifactIds),
    uncheckedChatIds: new Set(ids.uncheckedChatIds),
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
    parentId: statedString(source.parentId),
    threadOf: statedString(source.threadOf),
    chatKind: source.chatKind ?? null,
    createdAt: source.createdAt,
    updatedAt: source.updatedAt,
    archivedAt: source.archivedAt,
    pendingMove: source.pendingMove === true,
  };
}

/**
 * A role, and whether a bot's rests on a parent the census does not hold: a
 * parent that may be a chat of this task that has not arrived yet, and would
 * make the chat a child once it does. A chat its own computer could not check
 * waits for no parent: that computer has read the task and found none, and the
 * chat is listed read-only by its powers rather than hidden.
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
 * one for a chat: the kind the chat's creating host stated decides alone.
 *
 * A chat with no stated kind reads by its position: a stated `threadOf` makes
 * it a thread, a parent among this task's artifacts an artifact chat, no
 * parent a bot, a chat of this task as parent a child, and any other parent
 * leaves it a bot that is not settled, since the parent may be a chat of this
 * task that has not arrived.
 *
 * With the artifacts unknown, such a chat under a parent this task holds no
 * chat under reads as an artifact's: people open chats on artifacts.
 */
function readTaskChat(
  record: ClassifiableTaskChat,
  census: TaskChatCensus,
): TaskChatReading {
  if (record.chatKind !== null) return settled(record.chatKind);
  if (record.threadOf !== null) return settled("thread");
  const parentId = record.parentId;
  if (parentId === null) return settled("bot");
  const parentInTask = census.chatIds.has(parentId);
  if (isArtifactParent(parentId, parentInTask, census)) {
    return settled("artifact-chat");
  }
  if (parentInTask) return settled("agent");
  return {
    role: "bot",
    parentUnresolved: !census.uncheckedChatIds.has(record.id),
  };
}

/**
 * Whether the parent is one of this task's artifacts: by the artifacts where
 * they are known, whatever else holds the same id; else a parent this task
 * holds no chat under.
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
 * has not shown yet, which may still turn out to be its own chat, and for a
 * terminal agent the host is still converting into a chat, which cannot be
 * opened until the host says the move is done. What only a bot has (the Bots
 * list and its count, Bot settings, a new thread, the conversation view, a
 * tab of its own when the task opens) reads this, never
 * {@link classifyTaskChat}.
 */
export function settledTaskChatRole(
  record: ClassifiableTaskChat,
  census: TaskChatCensus,
): TaskChatRole | null {
  if (record.pendingMove) return null;
  const reading = readTaskChat(record, census);
  return reading.parentUnresolved ? null : reading.role;
}

/**
 * The parent a bot's role rests on that the census does not hold, as
 * {@link settledTaskChatRole} waits on it: a chat of this task that may not
 * have arrived yet. `null` when the role does not wait on a parent.
 */
export function unresolvedTaskChatParent(
  record: ClassifiableTaskChat,
  census: TaskChatCensus,
): string | null {
  return readTaskChat(record, census).parentUnresolved ? record.parentId : null;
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
