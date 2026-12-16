import { profileBindingsEqual } from "@traycer/protocol/host/provider-profile-inheritance";
import {
  ARTIFACT_FILE_OBJECT_FIELD,
  artifactHeadSchema,
  artifactObjectRefSchema,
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
import { chatRunSettingsSchema } from "@traycer/protocol/persistence/epic/schemas";
import {
  projectVisibleRoleClaims,
  roleClaimSchema,
  type RoleClaim,
} from "@traycer/protocol/persistence/epic/role-claims";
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
  AgentRolesSlice,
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
  EMPTY_AGENT_ROLES_SLICE,
  EMPTY_ARRAY,
  EMPTY_CHATS_SLICE,
  EMPTY_PROJECTED_SLICES,
} from "./types";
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

export function getRoleClaimsMap(doc: Y.Doc): Y.Map<unknown> | null {
  const value = getEpicMap(doc).get("roleClaims");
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

function projectArtifactObjectFields(
  entry: Y.Map<unknown>,
): Partial<ArtifactProjection> | null {
  const layout = entry.get("layout");
  const relativePath = entry.get("relativePath");
  const rawHead = entry.get("head");
  const head = artifactHeadSchema.safeParse(
    rawHead instanceof Y.Map ? rawHead.toJSON() : rawHead,
  );
  const rawObject = entry.get(ARTIFACT_FILE_OBJECT_FIELD);
  const object = artifactObjectRefSchema.safeParse(
    rawObject instanceof Y.Map ? rawObject.toJSON() : rawObject,
  );
  const kind = entry.get("kind");
  if ((kind === "html" || kind === "canvas") && !head.success) return null;
  if (kind === "file" && !object.success) return null;
  return {
    layout:
      layout === "file" || entry.get("kind") === "file" ? "file" : "folder",
    ...(typeof relativePath === "string" ? { relativePath } : {}),
    ...(head.success ? { head: head.data } : {}),
    ...(object.success ? { object: object.data } : {}),
  };
}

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

export function projectArtifact(
  id: string,
  entry: Y.Map<unknown>,
): ArtifactProjection | null {
  const kind = readArtifactKind(entry);
  if (kind === null) return null;
  const status =
    kind === "ticket" || kind === "story"
      ? readMaybeNumber(entry, "status")
      : null;
  const artifactRoomId = readMaybeNullableString(entry, "artifactRoomId");
  const objectFields = projectArtifactObjectFields(entry);
  if (objectFields === null) return null;
  return {
    id,
    kind,
    title: readMaybeString(entry, "title"),
    folderName: readMaybeString(entry, "folderName"),
    ...objectFields,
    parentId: readMaybeNullableString(entry, "parentId"),
    artifactRoomId:
      artifactRoomId !== null && artifactRoomId.length > 0
        ? artifactRoomId
        : null,
    createdAt: readMaybeNumber(entry, "createdAt"),
    updatedAt: readMaybeNumber(entry, "updatedAt"),
    status,
    createdManually: readMaybeBoolean(entry, "createdManually"),
  };
}

export function projectDeletedArtifact(
  id: string,
  entry: Y.Map<unknown>,
): DeletedArtifactProjection | null {
  const kind = readArtifactKind(entry);
  if (kind === null) return null;
  const status =
    kind === "ticket" || kind === "story"
      ? readMaybeNumber(entry, "status")
      : null;
  const createdAt = entry.get("createdAt");
  const parentId = entry.get("parentId");
  return {
    id,
    kind,
    title: readMaybeString(entry, "title"),
    deletedAt: readMaybeString(entry, "deletedAt"),
    ...(typeof createdAt === "number" ? { createdAt } : {}),
    ...(typeof parentId === "string" || parentId === null ? { parentId } : {}),
    status,
  };
}

export function projectChat(
  id: string,
  entry: Y.Map<unknown>,
  currentUserId: string | null,
): ChatProjection {
  const userId = readMaybeNullableString(entry, "userId");
  return {
    id,
    title: readMaybeString(entry, "title"),
    parentId: readMaybeNullableString(entry, "parentId"),
    createdAt: readMaybeNumber(entry, "createdAt"),
    updatedAt: readMaybeNumber(entry, "updatedAt"),
    userId,
    // A doc entry carries no `origin`, so it answers by owner equality.
    ownedByViewer: isChatVisibleToUser(null, userId, currentUserId, null),
    hostId: readMaybeNullableString(entry, "hostId"),
    isTitleEditedByUser: readMaybeBoolean(entry, "isTitleEditedByUser"),
    // A chat projected FROM THE DOC is doc-homed by construction - the doc is
    // where this row lives, whatever the registry may also hold - so this arm
    // is the one place the fact needs no plane to state it. The rule reads
    // the same way from the host side: a legacy-hydrated row is `home: "doc"`,
    // and the routing gate must see `true` rather than today's `false`, which
    // would send its rename to a writer that cannot address it.
    docResident: true,
    settings: coerceChatRunSettings(entry.get("settings")),
    archivedAt: readMaybeNullableNumber(entry, "archivedAt"),
    pendingMove: false,
  };
}

/**
 * Trust the host-written shape (it persists protocol-valid settings) but
 * guard the discriminant so a malformed/absent value projects as `null`
 * rather than a bogus object. Explicitly coerce optional fields that the
 * schema added later (e.g. `serviceTier`) so chats persisted before those
 * fields existed don't leak `undefined` through a `string | null` type -
 * `chatRunSettingsEq` and any downstream `=== null` check would otherwise
 * compare undefined and produce spurious inequality.
 */
function coerceChatRunSettings(raw: unknown): ChatRunSettings | null {
  // The host persists settings as a nested Y.Map (`createTypedMap`), so the
  // replicated entry must be serialized before schema validation - zod cannot
  // read fields off a Y.Map and would reject every real record.
  const value = raw instanceof Y.Map ? raw.toJSON() : raw;
  const parsed = chatRunSettingsSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * Stable per-row id for the messages slice. Decoupled from the raw
 * `messageId` so user + assistant rows share one keyspace and React keys
 * stay stable across snapshot/delta and the optimistic→real swap:
 *   - user      → `user:<messageId>`
 *   - assistant → `assistant:<turnId>` (fallback `assistant:ts:<ts>:<index>`)
 */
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
    a.anchorMessageId === b.anchorMessageId &&
    a.anchorAt === b.anchorAt &&
    a.chatKind === b.chatKind &&
    externalFactsEq(a.external, b.external) &&
    chatOldHistoryKey(a.oldHistory) === chatOldHistoryKey(b.oldHistory) &&
    a.description === b.description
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
  return oldHistory.state === "folded"
    ? `folded:${oldHistory.messageId}:${String(oldHistory.at)}`
    : oldHistory.state;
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

// ─── Slice builders (full-doc sweep) ──────────────────────────────────────

// Full-doc sweep of a `byId`/`allIds` map slice (live artifacts, deleted-
// artifact tombstones): project every live `Y.Map` child, drop nulls, and
// collapse an empty result to the shared `EMPTY_ARRAY` so identity stays stable.
function projectMapSlice<T>(
  doc: Y.Doc,
  resolveMap: (doc: Y.Doc) => Y.Map<unknown> | null,
  project: (id: string, entry: Y.Map<unknown>) => T | null,
  emptySlice: {
    readonly byId: Readonly<Record<string, T>>;
    readonly allIds: readonly string[];
  },
): {
  readonly byId: Readonly<Record<string, T>>;
  readonly allIds: readonly string[];
} {
  const map = resolveMap(doc);
  if (map === null) return emptySlice;
  const byId: Record<string, T> = {};
  const allIds: string[] = [];
  for (const [id, entry] of map.entries()) {
    if (!(entry instanceof Y.Map)) continue;
    const projected = project(id, entry as Y.Map<unknown>);
    if (projected === null) continue;
    byId[id] = projected;
    allIds.push(id);
  }
  return { byId, allIds: allIds.length === 0 ? EMPTY_ARRAY : allIds };
}

function projectArtifactsSlice(doc: Y.Doc): ArtifactsSlice {
  return projectMapSlice(
    doc,
    getArtifactsMap,
    projectArtifact,
    EMPTY_PROJECTED_SLICES.artifacts,
  );
}

function projectDeletedArtifactsSlice(doc: Y.Doc): DeletedArtifactsSlice {
  return projectMapSlice(
    doc,
    getDeletedArtifactsMap,
    projectDeletedArtifact,
    EMPTY_PROJECTED_SLICES.deletedArtifacts,
  );
}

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

function projectChatsSlice(
  doc: Y.Doc,
  currentUserId: string | null,
): ChatsSlice {
  const map = getChatsMap(doc);
  if (map === null) {
    return EMPTY_PROJECTED_SLICES.chats;
  }
  const byId: Record<string, ChatProjection> = {};
  const allIds: string[] = [];
  for (const [id, entry] of map.entries()) {
    if (!(entry instanceof Y.Map)) continue;
    const projected = projectChat(id, entry as Y.Map<unknown>, currentUserId);
    if (!projected.ownedByViewer) continue;
    byId[id] = projected;
    allIds.push(id);
  }
  return {
    byId,
    allIds: allIds.length === 0 ? EMPTY_ARRAY : allIds,
  };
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
 * them. A chat that ALSO has a frozen doc entry keeps that entry's settings -
 * see {@link unionChatsSlice}.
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
 */
export function chatProjectionFromRecord(
  record: HeldChatRecordRow,
  currentUserId: string | null,
  answeredForViewer: string | null,
): ChatProjection {
  return {
    id: record.chatId,
    title: record.title,
    parentId: record.parentChatId,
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
    archivedAt: record.archived
      ? (record.archivedAt ?? record.updatedAt)
      : null,
    pendingMove: record.pendingMove,
    appearance: record.appearance,
    threadOf: record.threadOf,
    external: record.external,
    anchorMessageId: record.anchorMessageId,
    anchorAt: record.anchorAt,
    chatKind: record.chatKind,
    oldHistory: record.oldHistory,
    description: record.description,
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
 * the viewer may see before this runs, and {@link unionChatsSlice} drops any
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
  return a.allIds.every((id) => chatProjectionsEq(a.byId[id], b.byId[id]));
}

/**
 * The renderer's chat record table: the doc projection UNIONED with the host's
 * store-backed rows.
 *
 * ## Why a union, and who wins
 *
 * The two sources describe the same chats at different ages. Since the
 * single-write pivot NOTHING maintains a doc chat entry: a chat created after
 * the upgrade never gets one, and an existing entry freezes at whatever an
 * earlier build last projected, until the upgrade sweep deletes it outright once
 * publication is proven. The registry row, by contrast, is written by the same
 * commit that decides the fact. So for every field both carry, the ROW wins -
 * not as a tie-break preference but because the doc's copy is a stale mirror by
 * construction.
 *
 * The single exception is `settings`, and it is not a conflict at all: the row
 * does not carry the tuple (only the harness summary), so a frozen doc entry is
 * the only place a client-side settings value can come from. Taking the row's
 * `null` there would DROP a value rather than replace it.
 *
 * ## Identity
 *
 * With no records (doc-only mode - an older host that lacks
 * `epic.listChatRecords`, or a response that has not arrived yet) the doc slice
 * is returned by REFERENCE. That is what makes the union free for every host
 * without the method: the record table, `allIds`, and every downstream slice
 * keep the exact identities the projector produced.
 */
export function unionChatsSlice(
  docChats: ChatsSlice,
  records: ChatsSlice,
): ChatsSlice {
  if (records.allIds.length === 0) return docChats;
  const byId: Record<string, ChatProjection> = { ...docChats.byId };
  const allIds: string[] = [...docChats.allIds];
  for (const id of records.allIds) {
    const record = records.byId[id];
    // The same display filter `projectChatsSlice` applies, applied to the same
    // effect: a host that answered for a DIFFERENT signed-in user (rows in hand
    // when the account switched) must not reach a slice this user reads.
    // Redundant against a correct host - the resolver is viewer-scoped - and a
    // boundary that only holds while the other side behaves is not one.
    //
    // It also has a SECOND job now that the record layer serves FOREIGN rows.
    // A foreign row on another of the viewer's OWN hosts passes here and lands
    // in the table, which is what makes cross-host chats renderable from one
    // read path. A COLLABORATOR's row (task-visibility, a different owner) does
    // not, and must not until this slice is re-keyed: `byId` is keyed on
    // `chatId` ALONE, while a chat is only identified server-side by the triple
    // `(taskId, ownerUserId, chatId)` - two users can legitimately hold the
    // same host-minted `chatId` in one task. Admitting other owners here would
    // collapse two people's chats into one entry. That re-keying is the real
    // precondition for retiring the sidebar's `epic.listCloudChats` arm, which
    // is where collaborators' chats are served from today.
    //
    // The one owner other than the viewer that passes is a row its serving
    // host lists as `origin: "own"` - a team host's environment-owned task
    // chat. That cannot collapse two chats: a host serves its own rows only to
    // a viewer who may act on them, and one host never holds two own rows with
    // one `chatId`. The stamp was made by `isChatVisibleToUser` when the record
    // slice was built for this viewer.
    if (!record.ownedByViewer) continue;
    if (!Object.hasOwn(byId, id)) {
      byId[id] = record;
      allIds.push(id);
      continue;
    }
    const doc = byId[id];
    if (doc.userId !== null && doc.userId !== record.userId) continue;
    const merged: ChatProjection = { ...record, settings: doc.settings };
    // Preserve the previous reference when nothing actually differs, so a chat
    // present in BOTH sources does not churn its `byId` entry on every poll.
    byId[id] = chatProjectionsEq(doc, merged) ? doc : merged;
  }
  return { byId, allIds };
}

/**
 * Whether this build projects an epic-doc replica at all.
 *
 * `true` for as long as the renderer subscribes at `epic.subscribe@1`, which
 * is every build up to and including the one that lands the `@2` client.
 *
 * It is a REQUEST FIELD, not a local detail: `epic.listChatRecords` serves
 * the doc-resident remainder only to a caller that declares `false`, because a
 * caller with a replica already holds those entries live and a second
 * poll-stale copy only gives its union a conflict to resolve. The host cannot
 * derive this - `epic.subscribe`'s major is negotiated independently of
 * `epic.listChatRecords`' minor - so this constant is the whole answer.
 *
 * FLIPPED at the cutover, together with both request declarations, and safe to
 * flip because the doc arm is no longer unconditional. `EpicDocRecordArms`
 * decides per population whether the doc is still a SOURCE, from what the host
 * negotiated:
 *
 *  - a host serving `@1.1` serves the doc-resident remainder, so it covers the
 *    rows this constant used to protect, and the doc arm is off - one row, one
 *    source, no duplicate-row conflict;
 *  - a host that cannot read this field at all (it predates the minor) never
 *    sees the declaration, and its doc arm stays ON because nothing else covers
 *    its rows.
 *
 * So the trade this comment used to describe no longer exists: the value that
 * was "safe" only because the doc arm was unconditional is now simply the true
 * answer to the question the field asks. The GUI does not project records out
 * of the epic doc on any path where a record plane can serve them.
 */
export const GUI_PROJECTS_EPIC_DOC_REPLICA = false;

function readRoleClaims(doc: Y.Doc): RoleClaim[] {
  const map = getRoleClaimsMap(doc);
  if (map === null) return [];
  const claims: RoleClaim[] = [];
  for (const [claimId, entry] of map.entries()) {
    if (!(entry instanceof Y.Map)) continue;
    const parsed = roleClaimSchema.safeParse(entry.toJSON());
    if (!parsed.success || parsed.data.claimId !== claimId) continue;
    claims.push(parsed.data);
  }
  return claims;
}

/**
 * The role-claim slice from a claim SET, whatever produced it.
 *
 * Split from {@link projectAgentRolesSlice} because the two sources of a claim
 * set say the same thing in different vocabularies: the `@1` root doc holds a
 * `roleClaims` map, and `epic.state.subscribe@1.0` carries the whole visible set
 * as one revisioned row (claims are create/destroy-only, so what races is the
 * SET, and the set's revision is what fences it). Everything downstream of
 * having the claims - the visibility filter, the grouping, the shared empty
 * identity - is identical, and a second copy of it is where the two paths would
 * quietly start disagreeing about which claims a viewer may see.
 */
export function projectAgentRolesSliceFromClaims(
  claims: readonly RoleClaim[],
  currentUserId: string | null,
  chats: ChatsSlice,
): AgentRolesSlice {
  if (currentUserId === null) return EMPTY_AGENT_ROLES_SLICE;
  const liveAgentIds = new Set(chats.allIds);
  const visibleClaims = projectVisibleRoleClaims(claims, {
    userId: currentUserId,
    liveAgentIds,
  });
  if (visibleClaims.length === 0) return EMPTY_AGENT_ROLES_SLICE;
  const claimsByAgentId = new Map<string, RoleClaim[]>();
  for (const claim of visibleClaims) {
    const current = claimsByAgentId.get(claim.agentId);
    if (current === undefined) {
      claimsByAgentId.set(claim.agentId, [claim]);
    } else {
      current.push(claim);
    }
  }
  return { byAgentId: Object.fromEntries(claimsByAgentId) };
}

/** The `@1` root doc's claim set, through the one shared projection. */
export function projectAgentRolesSlice(
  doc: Y.Doc,
  currentUserId: string | null,
  chats: ChatsSlice,
): AgentRolesSlice {
  return projectAgentRolesSliceFromClaims(
    readRoleClaims(doc),
    currentUserId,
    chats,
  );
}

/**
 * The `@1` root doc's epic header. Exported because the lane path needs the
 * same SHAPE from `epic-meta` rows and the equivalence test compares the two.
 */
export function projectEpicHeader(doc: Y.Doc): EpicHeader {
  const epic = getEpicMap(doc);
  return {
    title: readMaybeString(epic, "title"),
    updatedAt: readMaybeNumber(epic, "updatedAt"),
  };
}

// ─── Tree slice (composed from artifacts + chats) ─────────────────────────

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

/**
 * Whether the epic doc is still a chat record SOURCE.
 *
 * `false` - the post-cutover normal - means the record plane covers the chats
 * completely and the doc's copy must not be unioned in. `true` means the record
 * plane is structurally absent and the doc is the only source there is.
 *
 * Keyed on what the host ANSWERED: chats are complete on any host that answers
 * `epic.listChatRecords` AT ALL, at any minor - `EpicChatRegistry.hydrate()`
 * runs `hydrateLegacyDocSecondary` unconditionally, before any resolver, so a
 * doc-only chat is served back as a `home: "doc"` registry row. Absent only
 * when the method answers `E_HOST_UNSUPPORTED`, and a released-floor host
 * answers exactly that, so its chats exist ONLY in the doc. Deleting this arm
 * outright would make such an epic render empty - not degraded, empty.
 *
 * **Its deletion is a Phase 5 follow-up**, on the same support-horizon
 * decision that retires the `@1` legacy adapters. On the LANE path it is
 * `false` by construction.
 */
export interface EpicDocRecordArms {
  readonly chats: boolean;
}

/**
 * The doc is not a chat source - a host complete on the record plane, and
 * every lane connection. Shared so the common case is one reference.
 */
export const RECORD_PLANE_COVERS_CHATS: EpicDocRecordArms = Object.freeze({
  chats: false,
});

/** The doc is the chat source - a released-floor host that answers no list. */
export const DOC_IS_THE_ONLY_RECORD_SOURCE: EpicDocRecordArms = Object.freeze({
  chats: true,
});

/**
 * Everything a projection folds in besides the doc itself.
 *
 * Grouped rather than passed positionally because all three share one
 * property: they arrive on their own schedule and must be read AT projection
 * time, never captured when the session was constructed. The projector holds a
 * lazy getter for each for that reason. (It also keeps `projectFullState`
 * inside the repo's parameter-count limit, which is the same pressure pointing
 * the same way.)
 */
export interface ProjectionInputs {
  /**
   * The host's store-backed chat records (`epic.listChatRecords`). Empty in
   * doc-only mode - an older host, or before the first response - and the union
   * then returns the doc slice itself.
   */
  readonly chatRecords: ChatsSlice;
  /**
   * Metadata mutations this client has stamped and has no answer for yet.
   * Empty when nothing is in flight, and every applier is then a reference
   * pass-through, so the common case costs nothing.
   */
  readonly pendingOverlay: PendingMetadataOverlay;
  /**
   * Receives dead overlay outcomes and the pre-overlay values. A held write
   * can lose its target even when no chain was reported dead.
   * `null` for callers projecting without a sweep.
   */
  readonly reportDeadMutations:
    | ((
        outcomes: readonly DeadPendingMutation[],
        state: PendingOverlayAuthoritativeState,
      ) => void)
    | null;
  /**
   * Whether the doc is still a record source, per population. Required and
   * never defaulted: an absent-means-`true` convention would silently restore
   * the double-count this change removes on every caller someone forgets, and
   * an absent-means-`false` one would silently empty a released-floor host's
   * epic. See {@link EpicDocRecordArms}.
   */
  readonly docArm: EpicDocRecordArms;
}

/**
 * The five populations a projection is composed FROM, whatever produced them.
 *
 * The projection has two heads now. The `@1` head reads them out of the root
 * `Y.Doc`; the lane head decodes them from `epic.state.subscribe@1.0` rows
 * through the shared record table. Everything downstream of having them - the
 * unions, the dead-mutation sweep, the role-claim visibility filter, the
 * optimistic overlay, the tree - is identical, and {@link composeEpicProjection}
 * is that shared tail.
 *
 * This split is what makes the cutover's exit line ("indistinguishable to the
 * projection layer from the legacy adapter on identical epic content")
 * structural rather than aspirational: there is one composition, so the only
 * thing two adapters can differ on is what they put in HERE, which is exactly
 * what the equivalence test compares.
 */
export interface EpicRawProjectionSources {
  readonly artifacts: ArtifactsSlice;
  readonly deletedArtifacts: DeletedArtifactsSlice;
  /**
   * The doc's own chat entries, ALWAYS the doc's true content - never blanked
   * to express that the doc is no longer a source. That distinction is
   * {@link ProjectionInputs.docArm}'s job, and conflating them would break the
   * incremental patcher, which reconciles a doc patch against this slice's own
   * history rather than against the union.
   */
  readonly docChats: ChatsSlice;
  readonly epicHeader: EpicHeader;
  readonly roleClaims: readonly RoleClaim[];
}

/** Read the `@1` root doc into {@link EpicRawProjectionSources}. */
export function readEpicRawProjectionSources(
  doc: Y.Doc,
  currentUserId: string | null,
): EpicRawProjectionSources {
  return {
    artifacts: projectArtifactsSlice(doc),
    deletedArtifacts: projectDeletedArtifactsSlice(doc),
    docChats: projectChatsSlice(doc, currentUserId),
    epicHeader: projectEpicHeader(doc),
    roleClaims: readRoleClaims(doc),
  };
}

/**
 * The chat table as this CONNECTION should see it.
 *
 * The gate is applied here and nowhere else, because the union has two callers
 * - the full composition and the incremental patcher - and a gate applied at
 * one of them is a gate that holds until the other one runs. Passing the shared
 * empty slice rather than skipping the union keeps the record side's visibility
 * filter and reference-preservation on exactly one code path.
 */
export function unionChatsForConnection(
  docChats: ChatsSlice,
  chatRecords: ChatsSlice,
  docArm: EpicDocRecordArms,
): ChatsSlice {
  return unionChatsSlice(
    docArm.chats ? docChats : EMPTY_CHATS_SLICE,
    chatRecords,
  );
}

/**
 * Compose a projection from raw populations. The one tail both heads run.
 *
 * Ordering here is load-bearing and is the incumbent's, unchanged: the dead
 * sweep runs on the PRE-overlay unions (the only point where the unions and the
 * overlay are both in hand), the overlay lands on the union outputs components
 * read and BEFORE the tree is built so a pending reparent restructures
 * `childrenByParent` for free, and `docChats` is deliberately
 * never overlaid because they are input state that must reconcile against the
 * doc's history rather than against a display patch.
 */
export function composeEpicProjection(
  raw: EpicRawProjectionSources,
  currentUserId: string | null,
  inputs: ProjectionInputs,
): EpicProjectedSlices {
  const { chatRecords, pendingOverlay, reportDeadMutations } = inputs;
  const { artifacts, deletedArtifacts, docChats } = raw;
  const chats = unionChatsForConnection(docChats, chatRecords, inputs.docArm);
  const epicHeader = raw.epicHeader;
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
  const agentRoles = projectAgentRolesSliceFromClaims(
    raw.roleClaims,
    currentUserId,
    chats,
  );
  // The optimistic overlay lands HERE - on the union outputs components read,
  // and BEFORE the tree is built, so a pending reparent restructures
  // `childrenByParent` / `rootIds` for free instead of needing the tree
  // patched a second time.
  //
  // `docChats` is deliberately NOT overlaid: it is the
  // projector's own input state, and an incremental doc patch has to reconcile
  // against the doc's history rather than against a display patch.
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
    docChats,
    chats: overlaidChats,
    agentRoles,
    tree,
  };
}

/**
 * The `@1` head: read the root doc, then run the shared composition.
 *
 * Kept as its own name because every existing caller - the projector's three
 * call sites and the characterisation tests - asks for exactly this, and
 * because "project the doc" and "compose a projection" are genuinely two steps
 * once there are two heads.
 */
export function projectFullState(
  doc: Y.Doc,
  currentUserId: string | null,
  inputs: ProjectionInputs,
): EpicProjectedSlices {
  return composeEpicProjection(
    readEpicRawProjectionSources(doc, currentUserId),
    currentUserId,
    inputs,
  );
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
