import { cloudChatIdOf } from "@traycer/protocol/persistence/chat-sync/cloud-chat-id";
import { buildEpicNodeTree } from "@/lib/artifacts/node-display";
import type { EpicNodeKind } from "@/lib/artifacts/node-display";
import type { TreeNodeNested } from "@/lib/tree-types";
import {
  isOpenableEpicNodeKind,
  isRecordBackedEpicNodeKind,
  type RecordBackedEpicNodeKind,
} from "@/stores/epics/canvas/types";

export interface AutoOpenRecord {
  readonly id: string;
  readonly parentId: string | null;
  readonly name: string;
  readonly type: EpicNodeKind;
  readonly hostId: string;
}

/**
 * Find the record a focus id (`focusArtifactId` or persisted
 * `lastFocusedArtifactId`) names. Matches exact `record.id === targetId` first
 * so non-chat artifacts with >36-char ids (such as migrated v1 specs/reviews)
 * are never hashed; falls back to `cloudChatIdOf(targetId)` only for `chat`
 * records, so a pre-cloud long chat id still opens its cloud-keyed chat.
 */
export function findFocusRecord<
  R extends { readonly id: string; readonly type: EpicNodeKind },
>(records: ReadonlyArray<R>, targetId: string): R | undefined {
  const exact = records.find((record) => record.id === targetId);
  if (exact !== undefined) return exact;
  const cloudId = cloudChatIdOf(targetId);
  if (cloudId === targetId) return undefined;
  return records.find(
    (record) => record.type === "chat" && record.id === cloudId,
  );
}

/**
 * The record id `targetId` resolves to against `records`, or `targetId` itself
 * when no matching record is present yet.
 */
export function resolveFocusArtifactId(
  records: ReadonlyArray<{ readonly id: string; readonly type: EpicNodeKind }>,
  targetId: string,
): string {
  return findFocusRecord(records, targetId)?.id ?? targetId;
}

/**
 * Last-activity clock per node id, for the rows that have one.
 *
 * Only agent rows (chats) carry activity; artifact rows
 * (spec / ticket / story / review) are ABSENT from this map rather than mapped
 * to `0`, because "never had an activity clock" and "last active at the epoch"
 * must not rank alike. An empty map is the legal "no recency available for this
 * epic" input.
 */
export type AutoOpenRecencyByNodeId = Readonly<Record<string, number>>;

interface AutoOpenTarget {
  readonly id: string;
  readonly type: RecordBackedEpicNodeKind;
  readonly name: string;
  readonly hostId: string;
}

/**
 * Kinds a LANDING may choose for itself.
 *
 * Plain terminals are renderer-only and never live in the cloud-backed records
 * auto-open consumes, so they stay excluded.
 *
 * Deliberately NARROWER than the set an explicit request may name: an object
 * artifact (html / canvas / file) is something a person asks for by name, not
 * somewhere a task should land on its own. Keeping the two apart is what lets
 * the request arm widen without moving any landing default.
 */
type AutoOpenLandingKind = Extract<
  RecordBackedEpicNodeKind,
  "chat" | "spec" | "ticket" | "story" | "review"
>;

function isAutoOpenLandingKind(
  type: EpicNodeKind,
): type is AutoOpenLandingKind {
  return (
    type === "chat" ||
    type === "spec" ||
    type === "ticket" ||
    type === "story" ||
    type === "review"
  );
}

/**
 * The chats a landing chooses among, complete: every agent row's recency, and
 * the caller's pick among the chats only the cloud lists.
 */
export interface AutoOpenLandingChats<CloudChat> {
  readonly recencyByNodeId: AutoOpenRecencyByNodeId;
  readonly cloudChat: CloudChat | null;
}

/**
 * What a task lands on: a record of this device's projection, or a chat the
 * cloud lists that this device holds no record of.
 */
export type AutoOpenLanding<CloudChat> =
  | { readonly kind: "record"; readonly record: AutoOpenTarget }
  | { readonly kind: "cloud-chat"; readonly chat: CloudChat };

/**
 * Which node an epic lands on.
 *
 * The order is explicit focus, then this device's remembered focus, then the
 * epic's most recently active agent row, then `cloudChat`, then the first
 * openable node in tree order. The third step is what a device with nothing
 * persisted for this epic hits - a task created on one machine and opened for
 * the first time on another - and tree order there is CREATION order, so
 * without it the landing is the oldest node in the task rather than the one
 * being worked in.
 *
 * `cloudChat` is the caller's pick among the chats only the cloud lists, a
 * collaborator's above all: those never become records here, so a task whose
 * chats are all someone else's has no agent row to land on. It ranks below
 * every agent row, so the viewer's own chats always win, and above the tree
 * fallback, which without it lands a shared task on an artifact or on nothing.
 *
 * `chats` is data, not a source: this resolver never reads a store, so an epic
 * with no agent rows is expressed by passing an empty recency map.
 *
 * It is `null` while those chats are incomplete. Artifacts sync with the task
 * while agent rows and the cloud list are answered later, so until then only
 * the remembered focus may be chosen: anything else could be an artifact, or
 * an older chat, standing in for the latest one.
 *
 * The first step answers a REQUEST and the others pick a LANDING, so they
 * admit different kinds - see `isAutoOpenLandingKind` and
 * `findRequestedRecord`.
 */
export function resolveAutoOpenTarget<CloudChat>(
  records: ReadonlyArray<AutoOpenRecord>,
  focusArtifactId: string | null,
  persistedFocus: string | null,
  chats: AutoOpenLandingChats<CloudChat> | null,
): AutoOpenLanding<CloudChat> | null {
  if (focusArtifactId !== null) {
    return recordLanding(findRequestedRecord(records, focusArtifactId));
  }

  const persistedMatch = findLandingRecord(records, persistedFocus);
  if (persistedMatch !== null) return recordLanding(persistedMatch);

  if (chats === null) return null;

  const mostRecent = findMostRecentlyActiveInTree(
    records,
    chats.recencyByNodeId,
  );
  if (mostRecent !== null) return recordLanding(mostRecent);

  if (chats.cloudChat !== null) {
    return { kind: "cloud-chat", chat: chats.cloudChat };
  }

  return recordLanding(findFirstOpenableInTree(records));
}

function recordLanding(
  record: AutoOpenTarget | null,
): { readonly kind: "record"; readonly record: AutoOpenTarget } | null {
  return record === null ? null : { kind: "record", record };
}

/**
 * The record an EXPLICIT request names, admitting every record-backed openable
 * kind - the same set the same-epic opener admits
 * (`open-projected-sidebar-node.ts`).
 *
 * A cross-task artifact click arrives here as the route's `focusArtifactId`,
 * and that is the ONLY thing that opens the artifact at the destination: the
 * cross-epic branch of `openResolvedArtifact` navigates and nothing more. So an
 * html, canvas or file artifact that opens on one side of the task boundary has
 * to open on the other - refusing it here is how a click used to land on the
 * task with the artifact left closed.
 */
function findRequestedRecord(
  records: ReadonlyArray<AutoOpenRecord>,
  artifactId: string,
): AutoOpenTarget | null {
  const match = findFocusRecord(records, artifactId);
  if (match === undefined) return null;
  if (!isRecordBackedEpicNodeKind(match.type)) return null;
  return {
    id: match.id,
    type: match.type,
    name: match.name,
    hostId: match.hostId,
  };
}

/** The record a LANDING may restore; see `isAutoOpenLandingKind`. */
function findLandingRecord(
  records: ReadonlyArray<AutoOpenRecord>,
  artifactId: string | null,
): AutoOpenTarget | null {
  if (artifactId === null) return null;
  const match = findFocusRecord(records, artifactId);
  if (match === undefined) return null;
  if (!isOpenableEpicNodeKind(match.type)) return null;
  if (!isAutoOpenLandingKind(match.type)) return null;
  return {
    id: match.id,
    type: match.type,
    name: match.name,
    hostId: match.hostId,
  };
}

function findFirstOpenableInTree(
  records: ReadonlyArray<AutoOpenRecord>,
): AutoOpenTarget | null {
  const tree = buildEpicNodeTree(records);
  return walkTree(tree, () => true);
}

/**
 * The openable node carrying the epic's highest recency stamp, or `null` when
 * no openable node has one.
 *
 * Resolved in two passes - find the winning stamp, then take the first node in
 * TREE order that carries it - so nodes sharing the newest stamp resolve to
 * the same node the tree-first fallback would have chosen. The alternative, a
 * single pass over `records`, would break ties by the record array's own
 * grouping (chats, then artifacts), which is not an
 * order any surface shows.
 */
function findMostRecentlyActiveInTree(
  records: ReadonlyArray<AutoOpenRecord>,
  recencyByNodeId: AutoOpenRecencyByNodeId,
): AutoOpenTarget | null {
  let newestAt: number | null = null;
  for (const record of records) {
    if (!isOpenableEpicNodeKind(record.type)) continue;
    if (!isAutoOpenLandingKind(record.type)) continue;
    if (!Object.hasOwn(recencyByNodeId, record.id)) continue;
    const activeAt = recencyByNodeId[record.id];
    if (newestAt === null || activeAt > newestAt) {
      newestAt = activeAt;
    }
  }
  if (newestAt === null) return null;
  const winningAt = newestAt;
  return walkTree(
    buildEpicNodeTree(records),
    (nodeId) =>
      Object.hasOwn(recencyByNodeId, nodeId) &&
      recencyByNodeId[nodeId] === winningAt,
  );
}

function walkTree(
  nodes: ReadonlyArray<
    TreeNodeNested<{
      readonly name: string;
      readonly type: AutoOpenRecord["type"];
      readonly hostId: string;
    }>
  >,
  accepts: (nodeId: string) => boolean,
): AutoOpenTarget | null {
  for (const node of nodes) {
    const nodeType = node.data.type;
    if (
      isOpenableEpicNodeKind(nodeType) &&
      isAutoOpenLandingKind(nodeType) &&
      accepts(node.id)
    ) {
      return {
        id: node.id,
        type: nodeType,
        name: node.data.name,
        hostId: node.data.hostId,
      };
    }
    const nested = node.children ?? [];
    if (nested.length === 0) continue;
    const childMatch = walkTree(nested, accepts);
    if (childMatch !== null) return childMatch;
  }
  return null;
}
