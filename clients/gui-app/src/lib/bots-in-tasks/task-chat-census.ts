import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import type {
  ChatProjection,
  ChatsSlice,
  RecordStandIns,
} from "@/stores/epics/open-epic/types";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import { chatTitleKind, type ChatTitleKind } from "./chat-title-kind";
import {
  censusOf,
  taskArtifactIds,
  type TaskChatCensus,
} from "./classify-task-chat";

/*
 * The open task's census, shared while its ids are unchanged, and a chat's kind
 * read through it. Kept apart from `chat-title-kind.ts`, which the epic runtime
 * worker reaches through the projection: the cache below is module state, and
 * a worker importing it would get a second copy (`worker-graph-singletons`).
 * Only the main thread's task readers import this module.
 */

export type TaskChatCensusState = Pick<
  OpenEpicState,
  "chats" | "artifacts" | "deletedArtifacts" | "chatMigration"
> &
  Partial<
    Pick<
      OpenEpicState,
      | "ordinaryTeamCensusHostId"
      | "chatRecords"
      | "recordStandIns"
      | "chatRecordListAuthoritative"
      | "hostTransportStatus"
      | "snapshotLoaded"
      | "accessLost"
      | "permissionRole"
    >
  >;

const NO_UNCHECKED_CHATS: ReadonlyArray<string> = [];

/** The last answer per migration result, kept while its content is unchanged. */
const uncheckedIdsByResult = new WeakMap<
  ChatMigrationResult,
  ReadonlyArray<string>
>();

/**
 * The open task's chats its status-lane computer says its chat update could
 * not check, stable by reference while the answer is unchanged.
 *
 * An entry names the chat its record is keyed by, its id and its owner: it
 * names this task's row with that id when the row's owner is that owner, or
 * is not known, as `chatPowers` reads it. A row with the same id and another
 * owner is another chat.
 */
export function uncheckedTaskChatIds(
  state: Pick<OpenEpicState, "chats" | "chatMigration">,
): ReadonlyArray<string> {
  const result = state.chatMigration.result;
  if (result === null || result.uncheckedChatIds.length === 0) {
    return NO_UNCHECKED_CHATS;
  }
  const { byId } = state.chats;
  const ids = result.uncheckedChatIds.flatMap((entry) => {
    if (!Object.hasOwn(byId, entry.chatId)) return [];
    const owner = byId[entry.chatId].userId;
    return owner === null || owner === entry.ownerUserId ? [entry.chatId] : [];
  });
  if (ids.length === 0) return NO_UNCHECKED_CHATS;
  const previous = uncheckedIdsByResult.get(result);
  if (
    previous !== undefined &&
    previous.length === ids.length &&
    previous.every((id, index) => id === ids[index])
  ) {
    return previous;
  }
  uncheckedIdsByResult.set(result, ids);
  return ids;
}

interface CachedCensus {
  readonly artifactIds: readonly string[];
  readonly deletedArtifactIds: readonly string[];
  readonly uncheckedChatIds: ReadonlyArray<string>;
  readonly base: TaskChatCensus;
  team: {
    readonly input: TeamCensusInput;
    readonly census: TaskChatCensus;
  } | null;
}

/**
 * The last census built per chat id list. The team exception also depends on
 * the admitted record and the lane's current result. Readers of an unchanged
 * task share the same census, including that set of team chats.
 */
const censusByChatIds = new WeakMap<readonly string[], CachedCensus>();

// Different tasks share the empty chat ids, even while their artifacts differ.
const emptyChatCensusByArtifacts = new WeakMap<
  readonly string[],
  WeakMap<readonly string[], TaskChatCensus>
>();

function emptyChatCensus(state: TaskChatCensusState): TaskChatCensus {
  const artifactIds = state.artifacts.allIds;
  const deletedIds = state.deletedArtifacts.allIds;
  let byDeletedIds = emptyChatCensusByArtifacts.get(artifactIds);
  if (byDeletedIds === undefined) {
    byDeletedIds = new WeakMap();
    emptyChatCensusByArtifacts.set(artifactIds, byDeletedIds);
  }
  const cached = byDeletedIds.get(deletedIds);
  if (cached !== undefined) return cached;
  const census = censusOf({
    chatIds: state.chats.allIds,
    artifactIds: taskArtifactIds(state),
    uncheckedChatIds: NO_UNCHECKED_CHATS,
  });
  byDeletedIds.set(deletedIds, census);
  return census;
}

/** The open task's chats and artifacts, as the task panel reads its chats. */
export function taskChatCensus(state: TaskChatCensusState): TaskChatCensus {
  const chatIds = state.chats.allIds;
  if (chatIds.length === 0) return emptyChatCensus(state);
  const uncheckedChatIds = uncheckedTaskChatIds(state);
  let cached = censusByChatIds.get(chatIds);
  if (
    cached === undefined ||
    cached.artifactIds !== state.artifacts.allIds ||
    cached.deletedArtifactIds !== state.deletedArtifacts.allIds ||
    cached.uncheckedChatIds !== uncheckedChatIds
  ) {
    cached = {
      artifactIds: state.artifacts.allIds,
      deletedArtifactIds: state.deletedArtifacts.allIds,
      uncheckedChatIds,
      base: censusOf({
        chatIds,
        artifactIds: taskArtifactIds(state),
        uncheckedChatIds,
      }),
      team: null,
    };
    censusByChatIds.set(chatIds, cached);
  }

  // A projection without the team inputs reads the base without evicting
  // the full task's answer (for example, the Send to recipient list).
  const team = teamCensusInput(state);
  if (team === null) return cached.base;
  const previous = cached.team;
  if (previous !== null && sameTeamCensusInput(previous.input, team)) {
    return previous.census;
  }

  const ordinaryTeamChatIds = admittedTeamChatIds(team);
  let census = cached.base;
  if (ordinaryTeamChatIds !== undefined) {
    census =
      previous !== null &&
      sameTeamChats(previous.census.ordinaryTeamChatIds, ordinaryTeamChatIds)
        ? previous.census
        : { ...cached.base, ordinaryTeamChatIds };
  }
  cached.team = { input: team, census };
  return census;
}

interface TeamCensusInput {
  readonly chats: ChatsSlice;
  readonly records: ChatsSlice;
  readonly recordStandIns: RecordStandIns;
  readonly hostId: string;
  readonly result: ChatMigrationResult;
}

function teamCensusInput(state: TaskChatCensusState): TeamCensusInput | null {
  const {
    ordinaryTeamCensusHostId: hostId,
    chatRecords: records,
    recordStandIns,
    permissionRole,
  } = state;
  const result = state.chatMigration.result;
  return hostId !== undefined &&
    hostId !== null &&
    records !== undefined &&
    recordStandIns !== undefined &&
    state.hostTransportStatus === "open" &&
    state.snapshotLoaded === true &&
    state.chatRecordListAuthoritative === true &&
    state.accessLost === false &&
    permissionRole !== undefined &&
    permissionRole !== null &&
    result?.outcome === "done" &&
    !result.kindlessAreUpdating
    ? { chats: state.chats, records, recordStandIns, hostId, result }
    : null;
}

function sameTeamCensusInput(
  left: TeamCensusInput,
  right: TeamCensusInput,
): boolean {
  return (
    left.chats === right.chats &&
    left.records === right.records &&
    left.recordStandIns === right.recordStandIns &&
    left.hostId === right.hostId &&
    left.result === right.result
  );
}

function sameTeamChats(
  previous: ReadonlySet<string> | undefined,
  next: ReadonlySet<string>,
): boolean {
  if (previous === undefined) return false;
  if (previous.size !== next.size) return false;
  for (const id of next) {
    if (!previous.has(id)) return false;
  }
  return true;
}

function admittedTeamChatIds(
  input: TeamCensusInput,
): ReadonlySet<string> | undefined {
  const { chats, records, recordStandIns, hostId, result } = input;
  const pendingChatIds = new Set(recordStandIns.pendingChatIds);
  const findings = new Set(
    [...result.uncheckedChatIds, ...result.setAsideChatIds].map(
      ({ chatId, ownerUserId }) => chatRecordKey(ownerUserId, hostId, chatId),
    ),
  );
  const ids = new Set<string>();
  for (const id of chats.allIds) {
    if (
      !Object.hasOwn(chats.byId, id) ||
      !Object.hasOwn(records.byId, id) ||
      pendingChatIds.has(id) ||
      Object.hasOwn(recordStandIns.provisionalChatSourceHosts, id)
    )
      continue;
    const row = chats.byId[id];
    const owner = row.userId;
    const record = records.byId[id];
    if (
      owner !== null &&
      owner.length > 0 &&
      owner === record.userId &&
      isOrdinaryTeamRow(row, hostId) &&
      isOrdinaryTeamRow(record, hostId) &&
      !findings.has(chatRecordKey(owner, hostId, id))
    )
      ids.add(id);
  }
  return ids.size === 0 ? undefined : ids;
}

function isOrdinaryTeamRow(row: ChatProjection, hostId: string): boolean {
  return (
    row.hostId === hostId &&
    row.ownedByViewer &&
    row.archivedAt === null &&
    !row.pendingMove &&
    row.chatKind === undefined &&
    (row.threadOf ?? "").length === 0
  );
}

/** {@link chatTitleKind} of a chat in a task's state; `chat` when it has no row there. */
export function chatTitleKindIn(
  state: TaskChatCensusState,
  chatId: string,
): ChatTitleKind {
  if (!Object.hasOwn(state.chats.byId, chatId)) return "chat";
  return chatTitleKind(state.chats.byId[chatId], taskChatCensus(state));
}
