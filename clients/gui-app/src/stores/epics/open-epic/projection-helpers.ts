import { profileBindingsEqual } from "@traycer/protocol/host/provider-profile-inheritance";
import {
  type ArtifactHead,
  type ArtifactObjectRef,
} from "@traycer/protocol/persistence/epic/artifacts";
import { chatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { censusOf } from "@/lib/bots-in-tasks/classify-task-chat";
/**
 * Pure projection + Y.Doc-mutation helpers shared between the projector
 * and the store's mutation actions. No React, no zustand, no module
 * state - every function takes its inputs explicitly so it can be
 * exhaustively unit-tested.
 *
 * Y.Doc shape this projects from (mirrors the host V200 epic schema):
 *
 *   doc.getMap("epic") = {
 *     title:                    string,
 *     artifacts: Y.Map<string, Y.Map<{
 *        id, kind, title, parentId, createdAt, updatedAt,
 *        artifactRoomId?: string, status?: number,
 *     }>>,
 *     chats:     Y.Map<string, Y.Map<{
 *        id, title, parentId, createdAt, updatedAt, userId, ...
 *     }>>,  // messages/blocks live in flat YKeyValue collections; the GUI
 *           // never reads them from the doc (chat.subscribe streams Message[])
 *   }
 */
import type { EpicArtifactKind } from "@traycer/protocol/common/registry";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type {
  ChatOldHistory,
  ChatRecordOrigin,
} from "@traycer/protocol/host/epic/chat-records";
import type { ChatRunSettings } from "@traycer/protocol/persistence/epic/schemas";
import * as Y from "yjs";
import type {
  DeadPendingMutation,
  PendingMetadataOverlay,
  PendingOverlayAuthoritativeState,
} from "./pending-metadata-overlay";
import {
  applyPendingOverlayToArtifacts,
  applyPendingOverlayToChats,
  applyPendingOverlayToEpicHeader,
  collectDeadPendingMutationOutcomes,
} from "./pending-metadata-overlay";
import type {
  ArtifactProjection,
  ArtifactsSlice,
  ChatProjection,
  ChatsSlice,
  HeldChatRecordRow,
  DeletedArtifactProjection,
  DeletedArtifactsSlice,
  EpicHeader,
  EpicProjectedSlices,
  EpicTreeNodeType,
  TreeNode,
  TreeSlice,
} from "./types";
import {
  EMPTY_ARRAY,
  EMPTY_CHATS_SLICE,
  EMPTY_PROJECTED_SLICES,
  FIRST_MESSAGE_WITHOUT_TIME,
} from "./types";
import { knownHarnessId } from "@/lib/chat/sender-display";
import { displayTitle } from "@/lib/display-title";
import { DEFAULT_SORT_MODE, makeNodeComparator } from "@/lib/epic-sort";

import type { OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";

// ─── Type-narrow Y.Doc readers ────────────────────────────────────────────

export function getEpicMap(doc: Y.Doc): Y.Map<unknown> {
  return doc.getMap("epic");
}

export function getArtifactsMap(doc: Y.Doc): Y.Map<unknown> | null {
  const value = getEpicMap(doc).get("artifacts");
  return value instanceof Y.Map ? (value as Y.Map<unknown>) : null;
}

export function getDeletedArtifactsMap(doc: Y.Doc): Y.Map<unknown> | null {
  const value = getEpicMap(doc).get("deletedArtifacts");
  return value instanceof Y.Map ? (value as Y.Map<unknown>) : null;
}

export function getDeletedArtifactEntry(
  doc: Y.Doc,
  id: string,
): Y.Map<unknown> | null {
  const map = getDeletedArtifactsMap(doc);
  if (map === null) return null;
  const entry = map.get(id);
  return entry instanceof Y.Map ? (entry as Y.Map<unknown>) : null;
}

export function getChatsMap(doc: Y.Doc): Y.Map<unknown> | null {
  const value = getEpicMap(doc).get("chats");
  return value instanceof Y.Map ? (value as Y.Map<unknown>) : null;
}

export function getArtifactEntry(
  doc: Y.Doc,
  id: string,
): Y.Map<unknown> | null {
  const map = getArtifactsMap(doc);
  if (map === null) return null;
  const entry = map.get(id);
  return entry instanceof Y.Map ? (entry as Y.Map<unknown>) : null;
}

export function getChatEntry(doc: Y.Doc, id: string): Y.Map<unknown> | null {
  const map = getChatsMap(doc);
  if (map === null) return null;
  const entry = map.get(id);
  return entry instanceof Y.Map ? (entry as Y.Map<unknown>) : null;
}

export function readMaybeString(map: Y.Map<unknown>, key: string): string {
  const value = map.get(key);
  return typeof value === "string" ? value : "";
}

export function readMaybeNumber(map: Y.Map<unknown>, key: string): number {
  const value = map.get(key);
  return typeof value === "number" ? value : 0;
}

export function readMaybeBoolean(map: Y.Map<unknown>, key: string): boolean {
  const value = map.get(key);
  return typeof value === "boolean" ? value : false;
}

export function readMaybeNullableString(
  map: Y.Map<unknown>,
  key: string,
): string | null {
  const value = map.get(key);
  return typeof value === "string" ? value : null;
}

/**
 * Nullable-number reader for fields whose ABSENCE is meaningful (`archivedAt`),
 * unlike {@link readMaybeNumber}, which floors a missing value to `0`. A record
 * persisted before the field existed must project as `null` ("not archived"),
 * and `0` would read as an epoch-zero archive timestamp instead.
 */
export function readMaybeNullableNumber(
  map: Y.Map<unknown>,
  key: string,
): number | null {
  const value = map.get(key);
  return typeof value === "number" ? value : null;
}

export function readArtifactKind(map: Y.Map<unknown>): EpicArtifactKind | null {
  const value = map.get("kind");
  if (
    value === "spec" ||
    value === "ticket" ||
    value === "story" ||
    value === "review" ||
    value === "html" ||
    value === "canvas" ||
    value === "file"
  ) {
    return value;
  }
  return null;
}

// ─── Per-entry projectors ─────────────────────────────────────────────────

export function artifactHeadsEqual(
  a: ArtifactHead | undefined,
  b: ArtifactHead | undefined,
): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined || a.capturedAt !== b.capturedAt)
    return false;
  const paths = Object.keys(a.files);
  return (
    paths.length === Object.keys(b.files).length &&
    paths.every((path) => {
      if (!Object.hasOwn(b.files, path)) return false;
      const left = a.files[path];
      const right = b.files[path];
      return (
        left.sha256 === right.sha256 &&
        left.byteLength === right.byteLength &&
        left.mediaType === right.mediaType &&
        left.status === right.status
      );
    })
  );
}

export function messageRowId(message: OpenMessage, index: number): string {
  if (message.role === "user") return `user:${message.messageId}`;
  if (message.turnId !== null) return `assistant:${message.turnId}`;
  return `assistant:ts:${message.timestamp}:${index}`;
}

// ─── Equality short-circuits ──────────────────────────────────────────────

function artifactObjectsEqual(
  a: ArtifactObjectRef | undefined,
  b: ArtifactObjectRef | undefined,
): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return (
    a.sha256 === b.sha256 &&
    a.byteLength === b.byteLength &&
    a.mediaType === b.mediaType &&
    a.status === b.status
  );
}

function artifactObjectFieldsEqual(
  a: ArtifactProjection,
  b: ArtifactProjection,
): boolean {
  return (
    a.layout === b.layout &&
    a.relativePath === b.relativePath &&
    artifactObjectsEqual(a.object, b.object) &&
    artifactHeadsEqual(a.head, b.head)
  );
}

export function artifactProjectionsEq(
  a: ArtifactProjection,
  b: ArtifactProjection,
): boolean {
  return (
    a.id === b.id &&
    a.kind === b.kind &&
    a.title === b.title &&
    a.folderName === b.folderName &&
    artifactObjectFieldsEqual(a, b) &&
    a.parentId === b.parentId &&
    a.artifactRoomId === b.artifactRoomId &&
    a.createdAt === b.createdAt &&
    a.updatedAt === b.updatedAt &&
    a.status === b.status &&
    a.createdManually === b.createdManually
  );
}

export function deletedArtifactProjectionsEq(
  a: DeletedArtifactProjection,
  b: DeletedArtifactProjection,
): boolean {
  return (
    a.id === b.id &&
    a.kind === b.kind &&
    a.title === b.title &&
    a.deletedAt === b.deletedAt &&
    a.createdAt === b.createdAt &&
    a.parentId === b.parentId &&
    a.status === b.status
  );
}

export function chatProjectionsEq(
  a: ChatProjection,
  b: ChatProjection,
): boolean {
  return (
    a.id === b.id &&
    a.title === b.title &&
    a.parentId === b.parentId &&
    a.createdAt === b.createdAt &&
    a.updatedAt === b.updatedAt &&
    a.userId === b.userId &&
    a.ownedByViewer === b.ownedByViewer &&
    a.hostId === b.hostId &&
    a.isTitleEditedByUser === b.isTitleEditedByUser &&
    a.archivedAt === b.archivedAt &&
    // In the gate because it CHANGES: a delta seeds `null` and the next poll
    // states the home, and a projection that compared equal across that
    // transition would leave every write affordance judging the row on the
    // value it had before the answer arrived.
    a.docResident === b.docResident &&
    a.pendingMove === b.pendingMove &&
    chatRunSettingsEq(a.settings, b.settings) &&
    a.listedHarnessId === b.listedHarnessId &&
    a.runSettingsSummary === b.runSettingsSummary &&
    chatBotFactsEq(a, b)
  );
}

/**
 * The mascot and the description change on a live row, so they are in the
 * gate; the thread facts are fixed at creation but arrive with the first row
 * that states them, which may follow one that did not.
 */
function chatBotFactsEq(a: ChatProjection, b: ChatProjection): boolean {
  return (
    chatAppearanceKey(a.appearance) === chatAppearanceKey(b.appearance) &&
    a.threadOf === b.threadOf &&
    // A pending stand-in leaves the origin out where a served row states
    // `null`; both mean "none", so the handover keeps the row.
    (a.originThreadId ?? null) === (b.originThreadId ?? null) &&
    a.anchorMessageId === b.anchorMessageId &&
    a.anchorAt === b.anchorAt &&
    a.chatKind === b.chatKind &&
    externalFactsEq(a.external, b.external) &&
    chatOldHistoryKey(a.oldHistory) === chatOldHistoryKey(b.oldHistory) &&
    a.description === b.description &&
    a.firstMessageAt === b.firstMessageAt
  );
}

function externalFactsEq(
  a: ChatProjection["external"],
  b: ChatProjection["external"],
): boolean {
  return (
    a?.provider === b?.provider &&
    a?.conversationId === b?.conversationId &&
    a?.title === b?.title &&
    a?.url === b?.url
  );
}

function chatOldHistoryKey(oldHistory: ChatOldHistory | undefined): string {
  if (oldHistory === undefined) return "";
  if (oldHistory.state === "folded") {
    return `folded:${oldHistory.messageId}:${String(oldHistory.at)}`;
  }
  if (oldHistory.state === "unavailable") {
    return `unavailable:${oldHistory.reason}`;
  }
  return oldHistory.state;
}

function chatAppearanceKey(appearance: ChatAppearance | undefined): string {
  if (appearance === undefined) return "";
  return JSON.stringify([
    appearance.mark?.shape ?? null,
    appearance.color,
    appearance.eyewear ?? null,
    appearance.accessory ?? null,
    appearance.createdColor ?? null,
  ]);
}

function chatRunSettingsEq(
  a: ChatRunSettings | null,
  b: ChatRunSettings | null,
): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  // Keyed by every `ChatRunSettings` field via `satisfies`: adding a field to
  // the type forces an entry here (compile error otherwise), so the comparison
  // can't silently ignore a new field.
  const fieldsEqual = {
    harnessId: a.harnessId === b.harnessId,
    model: a.model === b.model,
    permissionMode: a.permissionMode === b.permissionMode,
    reasoningEffort: a.reasoningEffort === b.reasoningEffort,
    serviceTier: a.serviceTier === b.serviceTier,
    agentMode: a.agentMode === b.agentMode,
    ultracode: a.ultracode === b.ultracode,
    profileId: a.profileId === b.profileId,
    profileBinding: profileBindingsEqual(a.profileBinding, b.profileBinding),
  } satisfies Record<keyof ChatRunSettings, boolean>;
  return Object.values(fieldsEqual).every((equal) => equal);
}

export function treeNodesEq(a: TreeNode, b: TreeNode): boolean {
  return (
    a.id === b.id &&
    a.parentId === b.parentId &&
    a.title === b.title &&
    a.type === b.type &&
    a.status === b.status &&
    a.createdAt === b.createdAt &&
    a.updatedAt === b.updatedAt
  );
}

export function arrayShallowEq<T>(a: readonly T[], b: readonly T[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function pickStableIds(
  next: readonly string[],
  prev: readonly string[],
): readonly string[] {
  if (arrayShallowEq(next, prev)) return prev;
  if (next.length === 0) return EMPTY_ARRAY;
  return next;
}

/**
 * Splice previously published row references into a freshly-computed
 * `byId`/`allIds` slice. Returns the PREVIOUS slice by reference when every
 * row and the id order survived, so a full projection that changed nothing in
 * this slice is invisible to its subscribers.
 */
export function spliceIdSlice<T>(
  next: {
    readonly byId: Readonly<Record<string, T>>;
    readonly allIds: readonly string[];
  },
  prev: {
    readonly byId: Readonly<Record<string, T>>;
    readonly allIds: readonly string[];
  },
  eq: (a: T, b: T) => boolean,
): {
  readonly byId: Readonly<Record<string, T>>;
  readonly allIds: readonly string[];
} {
  const nextKeys = Object.keys(next.byId);
  let identical = nextKeys.length === Object.keys(prev.byId).length;
  let sameAsNext = true;
  const byId: Record<string, T> = {};
  for (const key of nextKeys) {
    const row = next.byId[key];
    if (Object.hasOwn(prev.byId, key) && eq(prev.byId[key], row)) {
      byId[key] = prev.byId[key];
      if (prev.byId[key] !== row) sameAsNext = false;
    } else {
      byId[key] = row;
      identical = false;
    }
  }
  const allIds = pickStableIds(next.allIds, prev.allIds);
  if (identical && allIds === prev.allIds) return prev;
  if (sameAsNext && allIds === next.allIds) return next;
  return { byId, allIds };
}

// ─── Slice builders (full-doc sweep) ──────────────────────────────────────

/**
 * Chats are private to their owners. The shared epic Y.Doc
 * carries every collaborator's records, so the projector is the chokepoint that
 * keeps another user's agents out of every downstream slice.
 *
 * Fail open when ownership is unknown so a user never loses sight of their own
 * work: a record with no `userId` yet or an unauthenticated/hydrating session
 * (`currentUserId === null`) stays visible. Only a record KNOWN to belong to a
 * different user is hidden. Host owner gates are the hard privacy boundary;
 * this is the display filter.
 */
function isOwnedRecordVisibleToUser(
  ownerUserId: string | null,
  currentUserId: string | null,
): boolean {
  if (currentUserId === null) return true;
  if (ownerUserId === null) return true;
  return ownerUserId === currentUserId;
}

/**
 * Whether a chat is the viewer's own: THE one decision, made where a
 * {@link ChatProjection} is built and carried as `ownedByViewer`.
 *
 * `origin` is the serving host's word on a record row, `null` for a row that
 * has none (a doc entry, a pending stand-in). An `own` row admits whatever its
 * owner is: a team host keys its task chats by its environment id, so an
 * admitted member's own chat names an owner that is not the member, and the
 * host lists that row as `own` only to a viewer who may act on it.
 *
 * The host is the authority for an `own` row only for the identity it
 * answered, so the arm admits only when `answeredForViewer` - whom the table's
 * rows were answered for - IS the current viewer. After an account switch the
 * previous identity's `own` rows stop admitting until the new identity's first
 * answer re-stamps it. A `null` stamp admits only while the viewer is `null`
 * too, the boot fail-open the owner arm below already gives; once a viewer is
 * known, rows nobody stamped wait for an answer. Every other case answers by
 * owner equality, failing open as described above, so the viewer's own rows
 * show whatever the stamp says.
 */
export function isChatVisibleToUser(
  origin: ChatRecordOrigin | null,
  ownerUserId: string | null,
  currentUserId: string | null,
  answeredForViewer: string | null,
): boolean {
  if (origin === "own" && answeredForViewer === currentUserId) return true;
  return isOwnedRecordVisibleToUser(ownerUserId, currentUserId);
}

/**
 * The bot a chat is a thread of: its `threadOf` when that is a non-empty
 * string, else `null`. The field is optional, so a worker's row carries none
 * rather than `null`, and a strict null test would read every chat as a thread.
 */
export function threadBotId(threadOf: string | undefined): string | null {
  return threadOf !== undefined && threadOf.length > 0 ? threadOf : null;
}

/**
 * One host-served registry row, in the renderer's chat-record shape.
 *
 * ## `settings` is `null`, and that is the row's honest answer
 *
 * The registry carries a settings SUMMARY (the harness id) and not the tuple -
 * see `chat-registry-row.ts` for why a growing settings object has no place in
 * an index that holds every chat at once. Synthesizing a `ChatRunSettings` from
 * a harness id would mean inventing a model, a permission mode and an agent
 * mode this host never said anything about, so a store-only chat reads as
 * "settings not known here" until its own `chat.subscribe` stream supplies
 * them. The raw summary is carried for thread
 * inheritance. `listedHarnessId` identifies a harness recognized by this build.
 *
 * ## `archivedAt` is derived from `archived`, not copied
 *
 * The renderer has exactly one archived-ness carrier - `archivedAt !== null` is
 * the predicate the sidebar, the tree filter, the quote targets and the comm
 * graph all read - while the two sync planes disagree about the TYPE of that
 * fact: the host registry stores a TIMESTAMP, the cloud row stores a BOOLEAN,
 * and a FOREIGN row is a replica of the cloud row. So copying `archivedAt`
 * straight through would read every foreign archived chat as active, which is
 * the one way this projection can silently lie about state rather than merely
 * lack detail. `archived` is the rendering-authoritative field per the
 * contract; the timestamp is display detail, and `updatedAt` stands in when the
 * plane that answered never carried one.
 *
 * A thread's operational parent stays its bot. Its stored parent is the
 * immediate display parent, initially the fork source and later the move
 * destination. The Bots list and header path use `originThreadId` to place nested threads.
 */
export function chatProjectionFromRecord(
  record: HeldChatRecordRow,
  currentUserId: string | null,
  answeredForViewer: string | null,
): ChatProjection {
  const botId = threadBotId(record.threadOf);
  const archived = record.remoteArchive?.pending
    ? record.remoteArchive.archived
    : record.archived;
  return {
    id: record.chatId,
    title: record.title,
    parentId: botId ?? record.parentChatId,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    userId: record.ownerUserId,
    ownedByViewer: isChatVisibleToUser(
      record.origin,
      record.ownerUserId,
      currentUserId,
      answeredForViewer,
    ),
    // Never `null` here, unlike a legacy doc entry: the registry row always
    // names the host that minted the chat.
    hostId: record.originHostId,
    isTitleEditedByUser: record.isTitleEditedByUser,
    // Carried, never inferred. `null` here is the delta plane declining to
    // state the home, and collapsing it to `false` is exactly the write-routing
    // misroute the field exists to prevent.
    docResident: record.docResident,
    settings: null,
    listedHarnessId:
      record.runSettingsSummary === null
        ? undefined
        : (knownHarnessId(record.runSettingsSummary) ?? undefined),
    runSettingsSummary: record.runSettingsSummary ?? undefined,
    archivedAt: archived ? (record.archivedAt ?? record.updatedAt) : null,
    pendingMove: record.pendingMove,
    appearance: record.appearance,
    threadOf: record.threadOf,
    originThreadId:
      botId !== null && record.parentChatId !== botId
        ? record.parentChatId
        : null,
    external: record.external,
    anchorMessageId: record.anchorMessageId,
    anchorAt: record.anchorAt,
    chatKind: record.chatKind,
    oldHistory: record.oldHistory,
    description: record.description,
    firstMessageAt:
      record.firstMessageAt === FIRST_MESSAGE_WITHOUT_TIME
        ? undefined
        : record.firstMessageAt,
  };
}

/**
 * Whether `chatId` is a chat the serving host is still converting from a
 * terminal agent: nothing may open it or start a session on it. An id with no
 * chat entry is not pending.
 */
export function isChatPendingMove(chats: ChatsSlice, chatId: string): boolean {
  return Object.hasOwn(chats.byId, chatId) && chats.byId[chatId].pendingMove;
}

/**
 * {@link isChatPendingMove} for the agent on `hostId`: a same-id agent moving
 * on another host is not this one, so it holds nothing here. `hostId: null`
 * and a record with no host match any host.
 */
export function isChatPendingMoveOnHost(
  chats: ChatsSlice,
  chatId: string,
  hostId: string | null,
): boolean {
  if (!isChatPendingMove(chats, chatId)) return false;
  const recordHostId = chats.byId[chatId].hostId;
  return hostId === null || recordHostId === null || recordHostId === hostId;
}

/**
 * The host-served rows as a slice, each stamped `ownedByViewer` for
 * `currentUserId` against the table's `answeredForViewer` (see
 * {@link isChatVisibleToUser}).
 *
 * A pure mapping, with no ownership filter: the record table selects the rows
 * the viewer may see before this runs, and the final projection drops any
 * entry not stamped as the viewer's. The stamp is not frozen at arrival: the
 * table re-runs this over its retained rows on every recompute, and a user
 * switch republishes before it re-projects.
 */
export function chatRecordsSlice(
  records: readonly HeldChatRecordRow[],
  currentUserId: string | null,
  answeredForViewer: string | null,
): ChatsSlice {
  const byId: Record<string, ChatProjection> = {};
  const allIds: string[] = [];
  for (const record of records) {
    const projected = chatProjectionFromRecord(
      record,
      currentUserId,
      answeredForViewer,
    );
    const existing = byId[projected.id];
    if (currentUserId !== null && Object.hasOwn(byId, projected.id)) {
      if (
        existing.userId === currentUserId &&
        projected.userId?.startsWith("env_")
      )
        continue;
      if (
        projected.userId === currentUserId &&
        existing.userId?.startsWith("env_")
      ) {
        byId[projected.id] = projected;
        continue;
      }
    }
    byId[projected.id] = projected;
    allIds.push(projected.id);
  }
  return { byId, allIds: allIds.length === 0 ? EMPTY_ARRAY : allIds };
}

/**
 * Whether two chat tables say the same thing, entry for entry.
 *
 * The record channel's change gate: a poll that re-serves an unchanged list
 * must not re-project the epic, and reference equality cannot answer that -
 * every response is freshly parsed objects.
 */
export function chatSlicesEq(a: ChatsSlice, b: ChatsSlice): boolean {
  if (a === b) return true;
  if (!arrayShallowEq(a.allIds, b.allIds)) return false;
  return a.allIds.every(
    (id) =>
      a.byId[id] === b.byId[id] || chatProjectionsEq(a.byId[id], b.byId[id]),
  );
}

/**
 * The editable table is keyed by chat ID, so collaborator rows cannot be
 * admitted here. The ownership stamp includes team-host environment chats
 * served as own to this viewer.
 */
function ownedChatRecords(records: ChatsSlice): ChatsSlice {
  const byId: Record<string, ChatProjection> = {};
  const allIds: string[] = [];
  for (const id of records.allIds) {
    const row = records.byId[id];
    if (!row.ownedByViewer) continue;
    byId[id] = row;
    allIds.push(id);
  }
  return allIds.length === 0 ? EMPTY_CHATS_SLICE : { byId, allIds };
}

/** Ask the host to include document-resident chats in the list. */
export const GUI_PROJECTS_EPIC_DOC_REPLICA = false;

interface RawTreeRecord {
  readonly id: string;
  readonly parentIdRaw: string | null;
  readonly title: string;
  readonly type: EpicTreeNodeType;
  readonly status: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

function collectRawTreeRecords(
  artifacts: ArtifactsSlice,
  chats: ChatsSlice,
): ReadonlyArray<RawTreeRecord> {
  const out: RawTreeRecord[] = [];
  // Read as the task panel reads a chat; a chat on a deleted artifact, which
  // these slices do not name, is unsettled here as there, so it keeps "chat".
  const census = censusOf({
    chatIds: chats.allIds,
    artifactIds: artifacts.allIds,
    // The worker holds no chat update answer: an unchecked chat with no title
    // keeps the name of a chat whose parent has not arrived.
    uncheckedChatIds: [],
  });
  for (const id of chats.allIds) {
    const chat = chats.byId[id];
    out.push({
      id,
      parentIdRaw: chat.parentId,
      // An untitled row is named by its kind: "New bot", "New thread",
      // "Untitled agent". `type` stays the structural "chat" discriminator.
      title: displayTitle(chat.title, chatTitleKind(chat, census)),
      type: "chat",
      status: null,
      createdAt: chat.createdAt,
      updatedAt: chat.updatedAt,
    });
  }
  for (const id of artifacts.allIds) {
    const artifact = artifacts.byId[id];
    out.push({
      id,
      parentIdRaw: artifact.parentId,
      title: displayTitle(artifact.title, artifact.kind),
      type: artifact.kind,
      status: artifact.status,
      createdAt: artifact.createdAt,
      updatedAt: artifact.updatedAt,
    });
  }
  return out;
}

/**
 * Resolve `parentIdRaw` to its effective parent in the rendered tree.
 *
 * Two parent-child families coexist in the same `TreeSlice`:
 *   - **Artifact tree** - `spec`/`ticket`/`story`/`review` nest under
 *     other artifacts (folder structure). Artifacts NEVER nest under a
 *     chat.
 *   - **Agent tree** - a `chat` nests under another chat:
 *     `agent.create` sets the new agent's
 *     `parentId` to its sender, so a child agent surfaces under the
 *     agent that spawned it. Agents NEVER nest under an artifact.
 *
 * Resolution rules:
 *   - `null` → `null` (root)
 *   - unknown id → `null` (orphan promotion - e.g. stale `parentId`
 *     after the parent was deleted)
 *   - cross-family pairing (artifact ↔ agent in either direction) →
 *     `null` (orphan promotion)
 *   - same-family pairing → keep `rawParentId`
 */
function resolveEffectiveParent(
  rawParentId: string | null,
  childType: EpicTreeNodeType,
  byId: ReadonlyMap<string, RawTreeRecord>,
): string | null {
  if (rawParentId === null) return null;
  const parent = byId.get(rawParentId);
  if (parent === undefined) return null;
  const childIsAgent = childType === "chat";
  const parentIsAgent = parent.type === "chat";
  return childIsAgent === parentIsAgent ? rawParentId : null;
}

// Canonical projector order = the sidebar's default sort (most recent
// activity first). Sharing `DEFAULT_SORT_MODE` keeps this in lockstep with
// the presentation-layer re-sort, so the default case is a genuine no-op
// downstream (`sortNodeIds` with a null comparator returns ids untouched).
const compareNodes = makeNodeComparator(DEFAULT_SORT_MODE);

export function projectTreeSlice(
  artifacts: ArtifactsSlice,
  chats: ChatsSlice,
): TreeSlice {
  const raw = collectRawTreeRecords(artifacts, chats);
  if (raw.length === 0) {
    return EMPTY_PROJECTED_SLICES.tree;
  }
  const rawById = new Map<string, RawTreeRecord>();
  for (const r of raw) rawById.set(r.id, r);

  const nodeById: Record<string, TreeNode> = {};
  for (const r of raw) {
    const parentId = resolveEffectiveParent(r.parentIdRaw, r.type, rawById);
    nodeById[r.id] = {
      id: r.id,
      parentId,
      title: r.title,
      type: r.type,
      status: r.status,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    };
  }

  const buckets = new Map<string | null, TreeNode[]>();
  for (const id of Object.keys(nodeById)) {
    const node = nodeById[id];
    const bucket = buckets.get(node.parentId);
    if (bucket === undefined) {
      buckets.set(node.parentId, [node]);
    } else {
      bucket.push(node);
    }
  }

  const childrenByParent: Record<string, readonly string[]> = {};
  let rootIds: readonly string[] = EMPTY_ARRAY;
  for (const [parentId, nodes] of buckets.entries()) {
    nodes.sort(compareNodes);
    const ids = nodes.map((n) => n.id);
    if (parentId === null) {
      rootIds = ids;
    } else {
      childrenByParent[parentId] = ids;
    }
  }

  return { rootIds, childrenByParent, nodeById };
}

// ─── Full-doc projection (snapshot + initial attach) ──────────────────────

export interface ProjectionInputs {
  readonly chatRecords: ChatsSlice;
  readonly pendingOverlay: PendingMetadataOverlay;
  readonly reportDeadMutations:
    | ((
        outcomes: readonly DeadPendingMutation[],
        state: PendingOverlayAuthoritativeState,
      ) => void)
    | null;
}

export interface EpicRawProjectionSources {
  readonly artifacts: ArtifactsSlice;
  readonly deletedArtifacts: DeletedArtifactsSlice;
  readonly epicHeader: EpicHeader;
}

export function composeEpicProjection(
  raw: EpicRawProjectionSources,
  inputs: ProjectionInputs,
): EpicProjectedSlices {
  const { chatRecords, pendingOverlay, reportDeadMutations } = inputs;
  const { artifacts, deletedArtifacts, epicHeader } = raw;
  const chats = ownedChatRecords(chatRecords);
  // Sweep finished overlay chains against the PRE-overlay values - the only
  // place both the union slices and the overlay are in hand together. Runs
  // before the appliers so a chain proven dead here never patches this
  // projection either (the map mutation the callback performs is visible to
  // nothing else mid-projection; the appliers below read the same `pendingOverlay`
  // reference, which the callback edits in place).
  if (reportDeadMutations !== null) {
    const state: PendingOverlayAuthoritativeState = {
      artifacts,
      chats,
      epicTitle: epicHeader.title,
      deletedArtifacts,
    };
    reportDeadMutations(
      collectDeadPendingMutationOutcomes(pendingOverlay, state),
      state,
    );
  }
  // Fold optimistic metadata before building the tree so moves are visible immediately.
  const overlaidArtifacts = applyPendingOverlayToArtifacts(
    artifacts,
    pendingOverlay,
  );
  const overlaidChats = applyPendingOverlayToChats(chats, pendingOverlay);
  const tree = projectTreeSlice(overlaidArtifacts, overlaidChats);
  return {
    epic: applyPendingOverlayToEpicHeader(epicHeader, pendingOverlay),
    artifacts: overlaidArtifacts,
    deletedArtifacts,
    chats: overlaidChats,
    tree,
  };
}

// ─── Y.Doc mutation helpers (used by store actions) ───────────────────────

export type AddableArtifactType =
  | "chat"
  | "spec"
  | "ticket"
  | "story"
  | "review";

export const NEW_ARTIFACT_TITLES: Readonly<
  Record<AddableArtifactType, string>
> = {
  chat: "New agent",
  spec: "New spec",
  ticket: "New ticket",
  story: "New story",
  review: "New review",
};

export function ensureMap(parent: Y.Map<unknown>, key: string): Y.Map<unknown> {
  const existing = parent.get(key);
  if (existing instanceof Y.Map) return existing as Y.Map<unknown>;
  const next = new Y.Map<unknown>();
  parent.set(key, next);
  return next;
}
