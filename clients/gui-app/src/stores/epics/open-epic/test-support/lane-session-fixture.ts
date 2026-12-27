/**
 * The lane-arm stream factories a suite opens an epic session with.
 *
 * A session reaches its host through three lanes: `epic.status.subscribe`
 * (permission, deletion, sync status), `epic.state.subscribe` (artifact rows,
 * tombstones, comment threads, the task's title) and one `artifact.subscribe`
 * per open body. The workspace context (repos, folders, `epicLight`) is the
 * `epic.getWorkspaceContext` unary, and chat rows come from the record list
 * (`applyChatRecords`), not from any lane. A suite serves a task through the
 * same seams production reads, so the store under test is the lane-arm store.
 *
 * Two forms:
 *
 * - {@link silentLaneFactories}: lane support is declared, so the arm installs
 *   at open, and no lane ever answers. Projection state is exactly what the
 *   suite writes with `store.setState`.
 * - {@link createLaneSessionDriver}: the same factories with each lane's latest
 *   callbacks captured, so a suite serves a task ({@link LaneSessionDriver.serve})
 *   and moves it on ({@link LaneSessionDriver.deliverStateDelta}).
 *
 * The `@1` stream factory these return throws: no suite opens `epic.subscribe`.
 */
import {
  epicArtifactRecordSchema,
  epicStateSubscribeServerFrameSchemaV18,
  epicStateSubscribeServerFrameSchemaV20,
  type EpicArtifactRecord,
  type EpicCommentThreadRecord,
  type EpicDeletedArtifactRecord,
} from "@traycer/protocol/host/epic/state-subscribe";
import { epicStatusSubscribeServerFrameSchemaV13 } from "@traycer/protocol/host/epic/status-subscribe";
import type { EarlyMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import type {
  ArtifactStreamClientFactory,
  EpicStateStreamClientFactory,
  EpicStatusStreamClientFactory,
} from "@traycer-clients/shared/epic-lanes";
import type {
  EpicStateDeltaFrame,
  EpicStateSnapshotFrame,
  EpicStateStreamCallbacks,
} from "@traycer-clients/shared/host-transport/epic-state-stream-client";
import type {
  EpicStatusSnapshotFrame,
  EpicStatusStreamCallbacks,
} from "@traycer-clients/shared/host-transport/epic-status-stream-client";
import type {
  ChatRecordSummaryV17,
  CompatibleChatRecordSummary,
} from "@traycer/protocol/host/epic/chat-records";
import type { ChatRowsAhead } from "../chats-ahead";
import type { OpenEpicStoreHandle } from "../store";
import type {
  EpicLaneSelectionSources,
  EpicLaneUnaries,
} from "../runtime/epic-replica-runtime";
import type { EpicRuntimeStreamFactories } from "../runtime/worker/epic-runtime-composition";
import { absentLaneUnaries } from "./absent-lane-unaries";
import type { OpenedStoreForTest } from "./open-store-for-test";

const inertArtifactStreamFactory: ArtifactStreamClientFactory = () => ({
  applyUpdate: () => undefined,
  awareness: () => undefined,
  close: () => undefined,
});

/** A role the status lane states, or `null` for "not known here". */
export type LanePermissionRole = "owner" | "editor" | "viewer" | null;

/** What a served task looks like on its status and records lanes. */
export interface LaneTask {
  readonly authorityEpoch: string;
  readonly permissionRole: LanePermissionRole;
  readonly title: string;
  readonly artifactRecords: readonly EpicArtifactRecord[];
  readonly deletedArtifacts: readonly EpicDeletedArtifactRecord[];
  readonly commentThreads: readonly EpicCommentThreadRecord[];
}

/** An editor's live, empty task: the ordinary served task. */
export function laneTask(overrides: Partial<LaneTask>): LaneTask {
  return {
    authorityEpoch: "epoch-1",
    permissionRole: "editor",
    title: "Lane task",
    artifactRecords: [],
    deletedArtifacts: [],
    commentThreads: [],
    ...overrides,
  };
}

/** What one records-lane commit changes. */
export interface LaneStateDelta {
  readonly artifactUpserts: readonly EpicArtifactRecord[];
  readonly artifactTombstones: readonly EpicDeletedArtifactRecord[];
  readonly commentThreadUpserts: readonly EpicCommentThreadRecord[];
  readonly commentThreadRemovals: EpicStateDeltaFrame["commentThreadRemovals"];
  readonly epicMeta: EpicStateDeltaFrame["epicMeta"];
}

/** A commit that changes nothing, to spread the one change a case makes into. */
export const NO_LANE_STATE_CHANGES: LaneStateDelta = {
  artifactUpserts: [],
  artifactTombstones: [],
  commentThreadUpserts: [],
  commentThreadRemovals: [],
  epicMeta: null,
};

interface LaneArtifactSpecBase {
  readonly id: string;
  readonly title: string;
  readonly parentId: string | null;
  readonly revision: number;
}

export type LaneArtifactSpec =
  | (LaneArtifactSpecBase & { readonly kind: "spec" | "review" })
  | (LaneArtifactSpecBase & {
      readonly kind: "ticket" | "story";
      /** Todo 0, in progress 1, complete 2, cancelled 3. */
      readonly status: 0 | 1 | 2 | 3;
    });

/** A markdown artifact row, parsed through the records lane's own schema. */
export function laneArtifactRecord(spec: LaneArtifactSpec): EpicArtifactRecord {
  const base = {
    id: spec.id,
    folderName: spec.id,
    title: spec.title,
    createdAt: 1000,
    updatedAt: 1000,
    createdManually: false,
    parentId: spec.parentId,
    revision: spec.revision,
  };
  return epicArtifactRecordSchema.parse(
    spec.kind === "ticket" || spec.kind === "story"
      ? { ...base, kind: spec.kind, status: spec.status }
      : { ...base, kind: spec.kind },
  );
}

/** A task's deletion state as the status lane states it. */
export type LaneTaskDeletion = EpicStatusSnapshotFrame["deletion"];

export const LIVE_TASK: LaneTaskDeletion = { state: "none" };

/** The status lane's snapshot. */
export function laneStatusSnapshot(input: {
  readonly authorityEpoch: string;
  readonly permissionRole: LanePermissionRole;
  readonly deletion: LaneTaskDeletion;
  /** The generation an editor's chat migration results belong to, if any. */
  readonly chatMigrationGeneration: string | null;
}): EpicStatusSnapshotFrame {
  const parsed = epicStatusSubscribeServerFrameSchemaV13.parse({
    kind: "snapshot",
    hasBinaryPayload: false,
    authorityEpoch: input.authorityEpoch,
    securityEpoch: 1,
    permissionRole: input.permissionRole,
    cloudSyncStatus: "connected",
    // Stated, because this lane always speaks the durability legs: an omitted
    // `durability` or `localProtection` is the wire's UNKNOWN, and the sync
    // pill and status dot read that as doubt about the task's backup.
    durability: "cloud",
    localProtection: "armed",
    dirty: false,
    migration: null,
    deletion: input.deletion,
    ...(input.chatMigrationGeneration === null
      ? {}
      : { chatMigrationGeneration: input.chatMigrationGeneration }),
  });
  if (parsed.kind !== "snapshot") {
    throw new Error(`expected a status snapshot, got ${parsed.kind}`);
  }
  return parsed;
}

/** The records lane's snapshot, every row replaced. */
export function laneStateSnapshot(input: {
  readonly authorityEpoch: string;
  readonly basis: "cold" | "authorityEpochChanged" | "resumeTooOld";
  readonly position: number;
  readonly title: string;
  readonly artifactRecords: readonly EpicArtifactRecord[];
  readonly deletedArtifacts: readonly EpicDeletedArtifactRecord[];
  readonly commentThreads: readonly EpicCommentThreadRecord[];
}): EpicStateSnapshotFrame {
  const parsed = epicStateSubscribeServerFrameSchemaV18.parse({
    kind: "snapshot",
    hasBinaryPayload: false,
    authorityEpoch: input.authorityEpoch,
    basis: input.basis,
    position: input.position,
    reconciledWithCloud: true,
    artifactRecords: input.artifactRecords,
    deletedArtifacts: input.deletedArtifacts,
    commentThreads: input.commentThreads,
    // Revision 0: a new host journal starts each entity there, so the first
    // commit that changes the title arrives at revision 1.
    epicMeta: { revision: 0, meta: { title: input.title, updatedAt: 1000 } },
  });
  if (parsed.kind !== "snapshot") {
    throw new Error(`expected a state snapshot, got ${parsed.kind}`);
  }
  return parsed;
}

export interface ListedChatSpec {
  readonly chatId: string;
  readonly title: string;
  readonly parentChatId: string | null;
  readonly ownerUserId: string;
  readonly originHostId: string;
  /**
   * Whether the chat lives in the task document rather than the chat store: a
   * chat from a task the VS Code extension created, which the host lists from
   * the document remainder.
   */
  readonly docResident: boolean;
}

/**
 * A chat row as `epic.listChatRecords` lists it at the current minor, which
 * states `publicId` explicitly (`null` here); a list negotiated at `@1.7`
 * carries no `publicId` key.
 *
 * A store row is at revision 1; a later change lists it again at a higher
 * revision. A document-resident row is shaped as the host builds the document
 * remainder: revision 0 on every read (a document entry has no registry seq, so
 * the app accepts a later answer for it at that same revision), owned by the
 * viewer (`origin: "own"`), private, and its owner as the starter.
 *
 * Not modelled: the host names an environment owner with no creator `"system"`
 * as the starter, where this takes any non-empty owner as a person; a
 * configured document chat carries its harness id as `runSettingsSummary`, here
 * always `null`; an archived document chat derives `archived` and `archivedAt`
 * from its timestamp, here never archived. A case that needs one states it.
 */
export function listedChatRecord(
  spec: ListedChatSpec,
): CompatibleChatRecordSummary {
  const row: ChatRecordSummaryV17 = {
    chatId: spec.chatId,
    ownerUserId: spec.ownerUserId,
    originHostId: spec.originHostId,
    title: spec.title,
    isTitleEditedByUser: false,
    parentChatId: spec.parentChatId,
    createdAt: 0,
    updatedAt: 0,
    archived: false,
    archivedAt: null,
    runSettingsSummary: null,
    revision: spec.docResident ? 0 : 1,
    visibility: "private",
    origin: "own",
    docResident: spec.docResident,
    evicted: false,
    pendingMove: false,
    head: null,
  };
  if (!spec.docResident) return { ...row, publicId: null, ownerEpoch: 0 };
  return {
    ...row,
    // The host's rule for a chat with no creator fact: the owner started it,
    // or the host did when no owner is named.
    starterUserId: spec.ownerUserId.length > 0 ? spec.ownerUserId : "system",
    publicId: null,
    ownerEpoch: 0,
  };
}

/** `record` as a bot's row that comes ahead of the task's own list, with `patch`. */
export function chatRowAhead(
  record: CompatibleChatRecordSummary,
  patch: Partial<ChatRowsAhead[number]>,
): ChatRowsAhead[number] {
  return {
    ...record,
    chatKind: "bot",
    parentKind: "none",
    publicId: null,
    ...patch,
  };
}

/**
 * Lists `rows` to the session through the store entry an `epic.listChatRecords`
 * snapshot reaches (`applyChatRecords`), and marks the list authoritative.
 *
 * It is not the record-list reader, and skips everything that reader does
 * around that entry: it issues no request and so captures no dispatch fence
 * (`issuedAtSeq` is `null`); checks neither the viewer the list was asked for
 * nor the session's reference generation; ingests no public references
 * (`applyChatRecordRefs`), evictions (`applyChatRecordEvictions`), recency
 * touches or publication redirect revision; keeps no list stamp and so never
 * revalidates; has no failed or unsupported result (`setChatRecordListFailed`);
 * and registers no reader (`chatRecordListReaders`), so a tile's wait on a
 * reading tab never starts. A suite whose subject is one of those drives the
 * reader (`useEpicSyncChatRecords`) instead.
 */
export function listChatRecords(
  handle: OpenEpicStoreHandle,
  rows: readonly CompatibleChatRecordSummary[],
): void {
  const state = handle.store.getState();
  state.applyChatRecords(rows, null);
  state.markChatRecordListAuthoritative();
}

/**
 * Lane unaries whose `epic.getWorkspaceContext` answers `context`. The others
 * reject, as {@link absentLaneUnaries} does.
 */
export function answeringWorkspaceContext(
  context: EarlyMetaEpic,
): EpicLaneUnaries {
  return {
    ...absentLaneUnaries(),
    getWorkspaceContext: () => Promise.resolve(context),
  };
}

/** A workspace context with no repos or folders, naming the task `title`. */
export function emptyWorkspaceContext(input: {
  readonly epicId: string;
  readonly title: string;
  readonly permissionRole: LanePermissionRole;
}): EarlyMetaEpic {
  return {
    epicLight: {
      id: input.epicId,
      title: input.title,
      initialUserPrompt: "",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "open",
      createdAt: 0,
      updatedAt: 0,
      createdBy: "lane-session-fixture",
      version: "1",
    },
    permissionRole: input.permissionRole,
    repos: [],
    workspaces: [],
    repoMapping: [],
    workspaceFolders: [],
    unresolvedRepos: [],
  };
}

function laneSelection(
  unaries: EpicLaneUnaries,
  statusFactory: EpicStatusStreamClientFactory,
  stateFactory: EpicStateStreamClientFactory,
): EpicLaneSelectionSources {
  return {
    // Declared, as a local host's resolved manifest declares it: the arm
    // installs at open rather than through the status-lane probe.
    support: () => "supported",
    subscribeSupport: () => () => {},
    unaries,
    statusStreamClientFactory: statusFactory,
    stateStreamClientFactory: stateFactory,
    artifactStreamClientFactory: inertArtifactStreamFactory,
  };
}

/** Lane factories whose lanes never answer. */
export function silentLaneFactories(): EpicRuntimeStreamFactories {
  return {
    laneSelection: laneSelection(
      absentLaneUnaries(),
      () => ({ close: () => undefined }),
      () => ({ close: () => undefined }),
    ),
  };
}

export interface LaneSessionDriver {
  readonly factories: EpicRuntimeStreamFactories;
  /**
   * Opens the status and records sockets and serves `task` on both: the status
   * snapshot, then a cold records snapshot at position 0. It models a fresh
   * task, every call: a later call restarts the records lane at position 0
   * rather than replaying a journal from where a re-dial left off.
   */
  serve(task: LaneTask): void;
  /** One commit on the records lane, at the next position. */
  deliverStateDelta(delta: LaneStateDelta): void;
  /** The latest status-lane callbacks; throws before the lane opened. */
  statusCallbacks(): EpicStatusStreamCallbacks;
  /** The latest records-lane callbacks; throws before the lane opened. */
  stateCallbacks(): EpicStateStreamCallbacks;
}

/** An editor's paged task as its status lane states it, at `authorityEpoch`. */
export function announcePagedTask(
  lanes: LaneSessionDriver,
  authorityEpoch: string,
): void {
  const status = lanes.statusCallbacks();
  status.onPairSupport?.(true);
  status.onConnectionStatus("open", null, null, null);
  status.onSnapshot(
    {
      ...laneStatusSnapshot({
        authorityEpoch,
        permissionRole: "editor",
        deletion: LIVE_TASK,
        chatMigrationGeneration: null,
      }),
      artifactPair: "state2Index1",
    },
    true,
  );
}

/** Serves the status and metadata lanes of an editor's paged task. */
export function servePagedTask(
  lanes: LaneSessionDriver,
  authorityEpoch: string,
): void {
  announcePagedTask(lanes, authorityEpoch);

  const state = lanes.stateCallbacks();
  state.onNegotiatedMajor?.(2);
  state.onConnectionStatus("open", null, null, null);
  const snapshot = epicStateSubscribeServerFrameSchemaV20.parse({
    kind: "snapshot",
    hasBinaryPayload: false,
    authorityEpoch,
    basis: "cold",
    position: 0,
    reconciledWithCloud: true,
    epicMeta: { revision: 0, meta: { title: "Paged task", updatedAt: 1000 } },
    commentThreads: [],
  });
  if (snapshot.kind !== "snapshot")
    throw new Error("expected a state snapshot");
  if (state.onV2Frame === undefined)
    throw new Error("expected a state@2 receiver");
  state.onV2Frame(snapshot);
}

/** A session opened over a {@link LaneSessionDriver}, with the driver. */
export interface LaneServedSession {
  readonly handle: OpenedStoreForTest;
  readonly lanes: LaneSessionDriver;
}

export function createLaneSessionDriver(options: {
  readonly unaries: EpicLaneUnaries;
  /**
   * Called each time the session opens its records lane with the status lane
   * already open: at the arm's install, and again on every re-dial.
   */
  readonly onLanesOpened: ((epicId: string) => void) | null;
}): LaneSessionDriver {
  let status: EpicStatusStreamCallbacks | null = null;
  let state: EpicStateStreamCallbacks | null = null;
  let authorityEpoch: string | null = null;
  let position = 0;

  function statusCallbacks(): EpicStatusStreamCallbacks {
    if (status === null) throw new Error("the status lane has not opened");
    return status;
  }

  function stateCallbacks(): EpicStateStreamCallbacks {
    if (state === null) throw new Error("the records lane has not opened");
    return state;
  }

  return {
    factories: {
      laneSelection: laneSelection(
        options.unaries,
        (_epicId, callbacks) => {
          status = callbacks;
          return { close: () => undefined };
        },
        (epicId, callbacks) => {
          state = callbacks;
          if (status !== null) options.onLanesOpened?.(epicId);
          return { close: () => undefined };
        },
      ),
    },
    serve(task) {
      const statusLane = statusCallbacks();
      authorityEpoch = task.authorityEpoch;
      position = 0;
      statusLane.onConnectionStatus("open", null, null, null);
      statusLane.onPairSupport?.(true);
      statusLane.onSnapshot(
        {
          ...laneStatusSnapshot({
            authorityEpoch: task.authorityEpoch,
            permissionRole: task.permissionRole,
            deletion: LIVE_TASK,
            chatMigrationGeneration: null,
          }),
          artifactPair: "state1",
        },
        true,
      );
      const stateLane = stateCallbacks();
      stateLane.onConnectionStatus("open", null, null, null);
      stateLane.onSnapshot(
        laneStateSnapshot({
          authorityEpoch: task.authorityEpoch,
          basis: "cold",
          position,
          title: task.title,
          artifactRecords: task.artifactRecords,
          deletedArtifacts: task.deletedArtifacts,
          commentThreads: task.commentThreads,
        }),
      );
    },
    deliverStateDelta(delta) {
      if (authorityEpoch === null) throw new Error("no task is served yet");
      position += 1;
      const parsed = epicStateSubscribeServerFrameSchemaV18.parse({
        kind: "delta",
        hasBinaryPayload: false,
        authorityEpoch,
        seq: position,
        ...delta,
      });
      if (parsed.kind !== "delta") {
        throw new Error(`expected a state delta, got ${parsed.kind}`);
      }
      stateCallbacks().onDelta(parsed);
    },
    statusCallbacks,
    stateCallbacks,
  };
}
