/**
 * A named body's grant follows the body's proof, whoever shows it.
 *
 * A body no window shows must not keep the sync pill on "Reconnecting…". The
 * registry counts a room as reconnecting while its display no longer matches
 * the room's proof, for every known artifact, shown or not. So a room with no
 * holder has to settle itself: either its display is the proof again, or the
 * worker's grant is gone and so is the display.
 *
 * Every case runs the real store, the real in-process worker and fake lane
 * streams. The linger runs on a fake clock. Every refusal is the worker's own:
 * another client present on the body lane pins its room, and leaving lifts the
 * pin.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { Awareness, encodeAwarenessUpdate } from "y-protocols/awareness";
import type {
  ArtifactStreamClientFactory,
  EpicStateStreamClientFactory,
  EpicStatusStreamClientFactory,
} from "@traycer-clients/shared/epic-lanes";
import type { ArtifactStreamCallbacks } from "@traycer-clients/shared/host-transport/artifact-stream-client";
import type {
  EpicStateSnapshotFrame,
  EpicStateStreamCallbacks,
} from "@traycer-clients/shared/host-transport/epic-state-stream-client";
import type {
  EpicStatusSnapshotFrame,
  EpicStatusStreamCallbacks,
} from "@traycer-clients/shared/host-transport/epic-status-stream-client";
import type {
  RuntimeWorkerCallKind,
  RuntimeWorkerCallRequest,
  RuntimeWorkerCallResponse,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { artifactSubscribeServerFrameSchemaV10 } from "@traycer/protocol/host/epic/artifact-subscribe";
import { epicStateSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/state-subscribe";
import { epicStatusSubscribeServerFrameSchemaV12 } from "@traycer/protocol/host/epic/status-subscribe";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import {
  deriveEpicSyncPillState,
  summarizeEpicWriteCommands,
  type EpicHostDirtyState,
  type EpicSyncPillState,
} from "@/lib/epic-sync-pill-state";
import {
  installTestOwedBodyWorkOwner,
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { EpicLaneSelectionSources } from "@/stores/epics/open-epic/runtime/epic-replica-runtime";
import { encodeDocStateVectorBase64 } from "@/stores/epics/open-epic/runtime/dirty-watermark";
import { ARTIFACT_ROOM_LEASE_POLICY } from "../runtime/artifact-room-tier";
import { absentLaneUnaries } from "../test-support/absent-lane-unaries";
import type { OpenEpicState } from "../store";
import { hasUnprovenArtifactBody } from "../types";

const workerCores = vi.hoisted(
  () => [] as { heldBodyDocKeysForTests(): readonly string[] }[],
);

vi.mock("../runtime/worker/epic-runtime-core", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../runtime/worker/epic-runtime-core")
    >();
  return {
    ...actual,
    createEpicRuntimeWorkerCore: (
      ...args: Parameters<typeof actual.createEpicRuntimeWorkerCore>
    ) => {
      const core = actual.createEpicRuntimeWorkerCore(...args);
      workerCores.push(core);
      return core;
    },
  };
});

/**
 * A fake clock for the timers that outlast a bridge round trip. The bridge
 * pipe settles on real macrotask timers, so only a timer of a second or more
 * (the linger, the worker's cooldown) is the test's to fire.
 */
interface LingerClock {
  /** Fire what falls due in `ms`, settling the pipe after each timer. */
  advance(ms: number, settle: () => Promise<void>): Promise<void>;
  pendingCount(): number;
  restore(): void;
}

const FAKE_TIMER_FLOOR_MS = 1000;

function installLingerClock(): LingerClock {
  // The DOM signature: timer ids are numbers in this window, not Node handles.
  const timers: WindowOrWorkerGlobalScope = window;
  const realSetTimeout = timers.setTimeout.bind(window);
  const realClearTimeout = timers.clearTimeout.bind(window);
  const pending = new Map<number, { at: number; fire: () => void }>();
  let now = 0;
  let nextId = -1;
  const setSpy = vi
    .spyOn(timers, "setTimeout")
    .mockImplementation((handler, timeout) => {
      const delay = timeout ?? 0;
      if (delay < FAKE_TIMER_FLOOR_MS) {
        return realSetTimeout(handler, delay);
      }
      const id = nextId--;
      pending.set(id, {
        at: now + delay,
        // Due now: the real timer queue runs it ahead of the settle that
        // follows, as it would have run had its delay passed.
        fire: () => {
          realSetTimeout(handler, 0);
        },
      });
      return id;
    });
  const clearSpy = vi.spyOn(timers, "clearTimeout").mockImplementation((id) => {
    if (typeof id === "number" && id < 0) pending.delete(id);
    else realClearTimeout(id);
  });
  return {
    async advance(ms, settle) {
      const until = now + ms;
      for (;;) {
        let dueId: number | null = null;
        let dueAt = until;
        for (const [id, timer] of pending) {
          if (timer.at <= dueAt) {
            dueId = id;
            dueAt = timer.at;
          }
        }
        if (dueId === null) break;
        const timer = pending.get(dueId);
        pending.delete(dueId);
        if (timer === undefined) break;
        now = Math.max(now, timer.at);
        timer.fire();
        await settle();
      }
      now = until;
      await settle();
    },
    pendingCount: () => pending.size,
    restore() {
      setSpy.mockRestore();
      clearSpy.mockRestore();
    },
  };
}

/** The shown tab: open throughout every case. */
const T = "art-t";
/** The tab the window left: its body is the one that lingers. */
const S = "art-s";
const E1 = "epoch-1";
const E2 = "epoch-2";
const GUID = "guid-s";
const LINGER_MS = ARTIFACT_ROOM_LEASE_POLICY.cooldownMs;

function statusSnapshot(authorityEpoch: string): EpicStatusSnapshotFrame {
  const parsed = epicStatusSubscribeServerFrameSchemaV12.parse({
    kind: "snapshot",
    hasBinaryPayload: false,
    authorityEpoch,
    securityEpoch: 1,
    permissionRole: "editor",
    cloudSyncStatus: "connected",
    durability: "cloud",
    dirty: false,
    migration: null,
    deletion: { state: "none" },
  });
  if (parsed.kind !== "snapshot") {
    throw new Error(`expected a status snapshot, got ${parsed.kind}`);
  }
  return parsed;
}

function stateSnapshot(
  authorityEpoch: string,
  basis: EpicStateSnapshotFrame["basis"],
): EpicStateSnapshotFrame {
  const parsed = epicStateSubscribeServerFrameSchemaV11.parse({
    kind: "snapshot",
    hasBinaryPayload: false,
    authorityEpoch,
    basis,
    position: 1,
    reconciledWithCloud: true,
    artifactRecords: [],
    deletedArtifacts: [],
    commentThreads: [],
    roleClaims: { revision: 1, claims: [] },
    epicMeta: {
      revision: 1,
      meta: { title: "Grant follows proof", updatedAt: 1000 },
    },
  });
  if (parsed.kind !== "snapshot") {
    throw new Error(`expected a state snapshot, got ${parsed.kind}`);
  }
  return parsed;
}

function hostDirtyStateOf(state: OpenEpicState): EpicHostDirtyState {
  if (!state.hasDirtySnapshotForOpenCycle || state.rootDirty === null) {
    return "unknown";
  }
  if (state.rootDirty) return "dirty";
  return Object.values(state.artifactRoomDirtyByArtifactRoomId).some(
    (dirty) => dirty,
  )
    ? "dirty"
    : "clean";
}

/** The pill's verdict, with the unproven-body leg `useEpicSyncPillState` adds. */
function pillOf(state: OpenEpicState): EpicSyncPillState {
  return deriveEpicSyncPillState({
    servedByPool: false,
    hasPendingPoolCommentWrite: false,
    hostTransportStatus:
      state.hostTransportStatus === "open" &&
      hasUnprovenArtifactBody(
        state.artifactRooms,
        state.isArtifactBodyReconnecting,
      )
        ? "reconnecting"
        : state.hostTransportStatus,
    cloudSyncStatus: state.cloudSyncStatus,
    hasFreshCloudSyncStatus: state.hasFreshCloudSyncStatus,
    hostDirtyState: hostDirtyStateOf(state),
    hasUnsyncedDocClassChanges: state.isDirty,
    writeCommands: summarizeEpicWriteCommands(state.writeCommands),
    hasConnectedOnce: state.hasConnectedOnce,
    durability: state.durabilityStatus ?? undefined,
    localProtection: state.localProtection ?? undefined,
    durabilityLegsNegotiated: state.durabilityLegsNegotiated,
    cloudFreshness: state.cloudFreshness ?? undefined,
    artifactSync: state.artifactSync ?? undefined,
  });
}

interface BodyLane {
  readonly opened: {
    authorityEpoch: string;
    callbacks: ArtifactStreamCallbacks;
  }[];
  closes: number;
}

interface LaneWrite {
  readonly artifactId: string;
  readonly docGuid: string;
  readonly update: Uint8Array;
}

interface WorkerCall {
  readonly kind: RuntimeWorkerCallKind;
  /** The artifact the call names; every body call names one. */
  readonly artifactId: string | null;
  readonly request: unknown;
  /** `undefined` until the call settles. */
  answer: unknown;
}

interface HeldMaterialize {
  /** Run the real worker's materialize, then hand its answer to main. */
  deliver(): Promise<RuntimeWorkerCallResponse<"body/materialize">>;
}

function callArtifactId<K extends RuntimeWorkerCallKind>(
  kind: K,
  request: RuntimeWorkerCallRequest<K>,
): string | null {
  switch (kind) {
    case "body/materialize": {
      const materialize =
        request as RuntimeWorkerCallRequest<"body/materialize">;
      return materialize.artifactId;
    }
    case "body/release":
    case "body/demote":
    case "body/update": {
      const keyed = request as RuntimeWorkerCallRequest<"body/release">;
      return keyed.docKey;
    }
    default:
      return null;
  }
}

function isMaterializeAnswer(
  answer: unknown,
): answer is RuntimeWorkerCallResponse<"body/materialize"> {
  return typeof answer === "object" && answer !== null && "docKey" in answer;
}

function completionTargetGuid(call: WorkerCall): string | null {
  if (call.kind !== "body/update") return null;
  const request = call.request as RuntimeWorkerCallRequest<"body/update">;
  return request.completion?.target.docGuid ?? null;
}

/** What the store, the pill and the worker boundary show for one body. */
function describeBody(rig: Rig, artifactId: string): string {
  const ends = rig
    .callsOf(artifactId, ["body/release", "body/demote"])
    .map((call) => JSON.stringify(call.answer))
    .join(" | ");
  return `display ${rig.lastGrantAttachment(artifactId)}, proof ${rig.proofAttachment(artifactId)}, calls in flight ${rig.callsInFlight(artifactId)}, timers pending ${rig.pendingTimers()}, pill ${rig.pill()}, worker holds ${rig.workerHolds(artifactId)}, end answers ${ends}`;
}

function bodyDocument(artifactId: string, content: string): Y.Doc {
  const doc = new Y.Doc();
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText(content)]);
  doc
    .getXmlFragment(artifactBodyFragmentName(artifactId))
    .insert(0, [paragraph]);
  return doc;
}

function appendText(doc: Y.Doc, artifactId: string, text: string): void {
  const paragraph = doc
    .getXmlFragment(artifactBodyFragmentName(artifactId))
    .get(0);
  const content = paragraph instanceof Y.XmlElement ? paragraph.get(0) : null;
  if (!(content instanceof Y.XmlText)) {
    throw new Error(`expected ${artifactId} to hold a paragraph`);
  }
  doc.transact(() => {
    content.insert(content.length, text);
  });
}

interface Rig {
  readonly handle: OpenedStoreForTest;
  /** Opens both control lanes at `E1`. */
  announceEpoch(): Promise<void>;
  /** An editor tab mounts the body, as the layout effect does. */
  mount(artifactId: string): () => void;
  /** The host serves the body on its newest lane. */
  serve(artifactId: string, authorityEpoch: string): Promise<void>;
  /** The host serves a different document under the same artifact. */
  serveReplacement(
    artifactId: string,
    authorityEpoch: string,
    docGuid: string,
  ): Promise<Y.Doc>;
  /** A person types into the shown body. */
  type(artifactId: string, text: string): Promise<void>;
  /** What the host's copy of a document reads after the lanes' writes land on it. */
  hostCopyAfterWrites(artifactId: string, docGuid: string, host: Y.Doc): string;
  /**
   * The computer rotates its journal: the status lane names `E2`, every old
   * body lane is refused as stale, the records lane replaces its authority.
   */
  rotate(): Promise<void>;
  /** Another client enters or leaves the body's lane. */
  peerEnters(artifactId: string, authorityEpoch: string): Promise<void>;
  peerLeaves(artifactId: string, authorityEpoch: string): Promise<void>;
  /** Hold the next `body/materialize` for this artifact at the boundary. */
  holdMaterialize(artifactId: string): Promise<HeldMaterialize>;
  advance(ms: number): Promise<void>;
  /** Linger and cooldown timers armed and not yet fired. */
  pendingTimers(): number;
  restoreClock(): void;
  settle(): Promise<void>;
  reconnecting(artifactId: string): boolean;
  pill(): EpicSyncPillState;
  workerHolds(artifactId: string): boolean;
  callsOf(
    artifactId: string,
    kinds: readonly RuntimeWorkerCallKind[],
  ): WorkerCall[];
  /** The attachment the worker's latest answered materialize for the body named. */
  lastGrantAttachment(artifactId: string): string | null;
  /** Calls for the body that main posted and the worker has not answered. */
  callsInFlight(artifactId: string): number;
  proofAttachment(artifactId: string): string | null;
  /** What S's proof read from its first attachment on, `null` when it read none. */
  proofHistoryOfS(): readonly (string | null)[];
}

function createRig(): Rig {
  let statusCallbacks: EpicStatusStreamCallbacks | null = null;
  let stateCallbacks: EpicStateStreamCallbacks | null = null;
  const lanes = new Map<string, BodyLane>();
  const authorities = new Map<string, Y.Doc>();
  const peers = new Map<string, Awareness>();
  const calls: WorkerCall[] = [];
  const laneWrites: LaneWrite[] = [];
  const clock = installLingerClock();
  const proofHistory: (string | null)[] = [];
  let heldMaterialize: {
    readonly artifactId: string;
    readonly captured: (held: HeldMaterialize) => void;
  } | null = null;

  function laneOf(artifactId: string): BodyLane {
    let lane = lanes.get(artifactId);
    if (lane === undefined) {
      lane = { opened: [], closes: 0 };
      lanes.set(artifactId, lane);
    }
    return lane;
  }

  const statusFactory: EpicStatusStreamClientFactory = (_epicId, callbacks) => {
    statusCallbacks = callbacks;
    return { close: () => undefined };
  };
  const stateFactory: EpicStateStreamClientFactory = (_epicId, callbacks) => {
    stateCallbacks = callbacks;
    return { close: () => undefined };
  };
  const artifactFactory: ArtifactStreamClientFactory = ({
    artifactId,
    authorityEpoch,
    callbacks,
  }) => {
    const lane = laneOf(artifactId);
    lane.opened.push({ authorityEpoch, callbacks });
    return {
      applyUpdate: (docGuid, update) => {
        laneWrites.push({ artifactId, docGuid, update });
      },
      awareness: () => undefined,
      close: () => {
        lane.closes += 1;
      },
    };
  };
  const laneSelection: EpicLaneSelectionSources = {
    support: () => "supported",
    subscribeSupport: () => () => {},
    unaries: absentLaneUnaries(),
    stateStreamClientFactory: stateFactory,
    statusStreamClientFactory: statusFactory,
    artifactStreamClientFactory: artifactFactory,
  };

  const handle = openStoreForTest({
    epicId: "epic-grant-follows-proof",
    userId: null,
    factories: {
      streamClientFactory: () => {
        throw new Error("the legacy stream must not open on the lane arm");
      },
      laneSelection,
    },
    writeCommand: null,
  });
  installTestOwedBodyWorkOwner(handle);
  handle.store.subscribe((state) => {
    const proof = state.artifactRooms.attachmentByArtifactId?.[S] ?? null;
    if (proofHistory.length === 0 && proof === null) return;
    if (proofHistory.at(-1) !== proof) proofHistory.push(proof);
  });
  const core = workerCores.at(-1);
  if (core === undefined) throw new Error("the worker composed no core");

  const originalWorkerCall = handle.workerPort.call.bind(handle.workerPort);
  handle.workerPort.call = async function <K extends RuntimeWorkerCallKind>(
    kind: K,
    request: RuntimeWorkerCallRequest<K>,
    transfer: readonly ArrayBuffer[],
  ): Promise<RuntimeWorkerCallResponse<K>> {
    const artifactId = callArtifactId(kind, request);
    const record: WorkerCall = {
      kind,
      artifactId,
      request,
      answer: undefined,
    };
    calls.push(record);
    if (
      kind === "body/materialize" &&
      heldMaterialize !== null &&
      heldMaterialize.artifactId === artifactId
    ) {
      const { captured } = heldMaterialize;
      heldMaterialize = null;
      let settleForMain:
        | ((answer: RuntimeWorkerCallResponse<"body/materialize">) => void)
        | null = null;
      const answerForMain = new Promise<
        RuntimeWorkerCallResponse<"body/materialize">
      >((resolve) => {
        settleForMain = resolve;
      });
      captured({
        async deliver() {
          const answer = await originalWorkerCall(
            "body/materialize",
            request as RuntimeWorkerCallRequest<"body/materialize">,
            transfer,
          );
          record.answer = answer;
          settleForMain?.(answer);
          return answer;
        },
      });
      return answerForMain;
    }
    const answer = await originalWorkerCall(kind, request, transfer);
    record.answer = answer;
    return answer;
  };

  function liveStatus(): EpicStatusStreamCallbacks {
    if (statusCallbacks === null) throw new Error("no status client");
    return statusCallbacks;
  }
  function liveState(): EpicStateStreamCallbacks {
    if (stateCallbacks === null) throw new Error("no records client");
    return stateCallbacks;
  }
  function newestBody(artifactId: string): ArtifactStreamCallbacks {
    const newest = laneOf(artifactId).opened.at(-1);
    if (newest === undefined) {
      throw new Error(`no body lane was opened for ${artifactId}`);
    }
    return newest.callbacks;
  }

  async function settle(): Promise<void> {
    await handle.flush();
    await handle.flush();
  }

  function awarenessFrame(artifactId: string, authorityEpoch: string) {
    const parsed = artifactSubscribeServerFrameSchemaV10.parse({
      kind: "awareness",
      hasBinaryPayload: true,
      authorityEpoch,
      artifactId,
    });
    if (parsed.kind !== "awareness") throw new Error("expected awareness");
    return parsed;
  }

  function peerOf(artifactId: string): Awareness {
    let peer = peers.get(artifactId);
    if (peer === undefined) {
      peer = new Awareness(new Y.Doc());
      peers.set(artifactId, peer);
    }
    return peer;
  }

  async function seed({
    artifactId,
    authorityEpoch,
    docGuid,
    authority,
    offered,
  }: {
    readonly artifactId: string;
    readonly authorityEpoch: string;
    readonly docGuid: string;
    readonly authority: Y.Doc;
    readonly offered: boolean;
  }): Promise<void> {
    authorities.set(artifactId, authority);
    const common = {
      kind: "doc",
      hasBinaryPayload: true,
      authorityEpoch,
      artifactId,
      docGuid,
      stateVectorBase64: encodeDocStateVectorBase64(authority),
    } as const;
    const parsed = artifactSubscribeServerFrameSchemaV10.parse(
      offered ? { ...common, seededFromOffer: true } : common,
    );
    if (parsed.kind !== "doc") throw new Error("expected a doc frame");
    newestBody(artifactId).onDoc(parsed, Y.encodeStateAsUpdate(authority));
    await settle();
  }

  function lastCompletedMaterialize(
    artifactId: string,
  ): WorkerCall | undefined {
    return calls
      .filter(
        (call) =>
          call.kind === "body/materialize" &&
          call.artifactId === artifactId &&
          call.answer !== undefined,
      )
      .at(-1);
  }

  return {
    handle,
    async announceEpoch(): Promise<void> {
      liveStatus().onConnectionStatus("open", null, null, null);
      liveState().onConnectionStatus("open", null, null, null);
      liveStatus().onSnapshot(statusSnapshot(E1), true);
      liveState().onSnapshot(stateSnapshot(E1, "cold"));
      await settle();
    },
    mount(artifactId) {
      return handle.store.getState().acquireArtifactBodyLease(artifactId);
    },
    async serve(artifactId, authorityEpoch): Promise<void> {
      const held = authorities.get(artifactId);
      await seed({
        artifactId,
        authorityEpoch,
        docGuid: artifactId === S ? GUID : `guid-${artifactId}`,
        authority: held ?? bodyDocument(artifactId, `body of ${artifactId}`),
        offered: held !== undefined,
      });
    },
    async serveReplacement(
      artifactId,
      authorityEpoch,
      docGuid,
    ): Promise<Y.Doc> {
      const replacement = bodyDocument(
        artifactId,
        `replaced body of ${artifactId}`,
      );
      await seed({
        artifactId,
        authorityEpoch,
        docGuid,
        authority: replacement,
        offered: false,
      });
      return replacement;
    },
    async type(artifactId, text): Promise<void> {
      const doc = handle.store.getState().getArtifactFragment(artifactId)?.doc;
      if (doc === null || doc === undefined) {
        throw new Error(`expected ${artifactId} to be shown`);
      }
      appendText(doc, artifactId, text);
      await settle();
    },
    hostCopyAfterWrites(artifactId, docGuid, host) {
      const copy = new Y.Doc();
      Y.applyUpdate(copy, Y.encodeStateAsUpdate(host));
      for (const write of laneWrites) {
        if (write.artifactId === artifactId && write.docGuid === docGuid) {
          Y.applyUpdate(copy, write.update);
        }
      }
      return JSON.stringify(
        copy.getXmlFragment(artifactBodyFragmentName(artifactId)).toJSON(),
      );
    },
    async rotate(): Promise<void> {
      const stale = [S, T].flatMap((artifactId) => {
        const newest = laneOf(artifactId).opened.at(-1);
        return newest === undefined ? [] : [{ artifactId, ...newest }];
      });
      liveStatus().onSnapshot(statusSnapshot(E2), true);
      for (const { artifactId, callbacks } of stale) {
        const parsed = artifactSubscribeServerFrameSchemaV10.parse({
          kind: "unavailable",
          hasBinaryPayload: false,
          authorityEpoch: E1,
          artifactId,
          code: "staleAuthorityEpoch",
          reason: "the epic replica was replaced",
          terminal: true,
        });
        if (parsed.kind !== "unavailable")
          throw new Error("expected unavailable");
        callbacks.onUnavailable(parsed);
      }
      liveState().onSnapshot(stateSnapshot(E2, "authorityEpochChanged"));
      await settle();
    },
    async peerEnters(artifactId, authorityEpoch): Promise<void> {
      const peer = peerOf(artifactId);
      peer.setLocalState({ user: { name: "peer", color: "#336699" } });
      newestBody(artifactId).onAwareness(
        awarenessFrame(artifactId, authorityEpoch),
        encodeAwarenessUpdate(peer, [peer.clientID]),
      );
      await settle();
    },
    async peerLeaves(artifactId, authorityEpoch): Promise<void> {
      const peer = peerOf(artifactId);
      peer.setLocalState(null);
      newestBody(artifactId).onAwareness(
        awarenessFrame(artifactId, authorityEpoch),
        encodeAwarenessUpdate(peer, [peer.clientID]),
      );
      await settle();
    },
    holdMaterialize(artifactId) {
      return new Promise((resolve) => {
        heldMaterialize = { artifactId, captured: resolve };
      });
    },
    advance: (ms) => clock.advance(ms, settle),
    pendingTimers: () => clock.pendingCount(),
    restoreClock: () => {
      clock.restore();
    },
    settle,
    reconnecting: (artifactId) =>
      handle.store.getState().isArtifactBodyReconnecting(artifactId),
    pill: () => pillOf(handle.store.getState()),
    workerHolds: (artifactId) =>
      core.heldBodyDocKeysForTests().includes(artifactId),
    callsOf: (artifactId, kinds) =>
      calls.filter(
        (call) => call.artifactId === artifactId && kinds.includes(call.kind),
      ),
    lastGrantAttachment(artifactId) {
      const answer = lastCompletedMaterialize(artifactId)?.answer;
      return isMaterializeAnswer(answer) ? (answer.attachment ?? null) : null;
    },
    callsInFlight: (artifactId) =>
      calls.filter(
        (call) => call.artifactId === artifactId && call.answer === undefined,
      ).length,
    proofAttachment: (artifactId) =>
      handle.store.getState().artifactRooms.attachmentByArtifactId?.[
        artifactId
      ] ?? null,
    proofHistoryOfS: () => proofHistory,
  };
}

describe("a named body no window shows", () => {
  const rigs: Rig[] = [];

  afterEach(() => {
    for (const rig of rigs.splice(0)) {
      rig.handle.dispose();
      rig.restoreClock();
    }
  });

  /** T open, S shown then left, both served at `E1`. */
  async function rigWithLeftTab(): Promise<{
    rig: Rig;
    releaseS: () => void;
  }> {
    const rig = createRig();
    rigs.push(rig);
    await rig.announceEpoch();
    rig.mount(T);
    const releaseS = rig.mount(S);
    await rig.settle();
    await rig.serve(T, E1);
    await rig.serve(S, E1);
    expect(rig.reconnecting(S), "S is shown and proven at E1").toBe(false);
    expect(rig.workerHolds(S), "the worker grants S at E1").toBe(true);
    expect(rig.pill(), "the pill reads synced before the rotation").toBe(
      "synced",
    );
    return { rig, releaseS };
  }

  it("A: a refused end of a left tab's grant does not strand it across a rotation", async () => {
    const { rig, releaseS } = await rigWithLeftTab();
    await rig.peerEnters(S, E1);
    releaseS();
    await rig.settle();

    await rig.rotate();
    await rig.serve(T, E2);
    await rig.serve(S, E2);
    await rig.peerLeaves(S, E2);
    await rig.advance(LINGER_MS);

    expect(
      rig.reconnecting(S),
      `S still reads reconnecting one linger window after the refusal ended (${describeBody(rig, S)})`,
    ).toBe(false);
    expect(
      rig.pill(),
      "the pill must not wait on a body no window shows",
    ).not.toBe("reconnecting");
    expect(rig.workerHolds(S), "the worker no longer holds S").toBe(false);
  });

  it("B: an abandoned materialize whose release is refused does not strand the grant", async () => {
    const { rig, releaseS } = await rigWithLeftTab();
    await rig.peerEnters(S, E1);

    const materializing = rig.holdMaterialize(S);
    await rig.serve(S, E1);
    const held = await materializing;
    releaseS();
    await rig.settle();
    await rig.serve(S, E1);
    expect(
      rig.proofHistoryOfS().includes(null),
      "S's proof moved from attachment to attachment with no null between",
    ).toBe(false);
    expect(rig.proofHistoryOfS(), "S's proof moved twice").toHaveLength(3);

    await held.deliver();
    await rig.settle();

    expect(
      rig.reconnecting(S),
      `S still reads reconnecting after the abandoned materialize was answered (${describeBody(rig, S)})`,
    ).toBe(false);
    expect(rig.pill(), "the pill reads synced over the held grant").toBe(
      "synced",
    );
    expect(rig.workerHolds(S), "the worker holds S while it is pinned").toBe(
      true,
    );

    await rig.peerLeaves(S, E1);
    await rig.advance(LINGER_MS);
    expect(
      rig.workerHolds(S),
      "the worker lets S go once the pin is gone",
    ).toBe(false);
    expect(rig.reconnecting(S), "S is not reconnecting once gone").toBe(false);
  });

  it("C: a refusal that outlasts the rotation does not strand the grant", async () => {
    const { rig, releaseS } = await rigWithLeftTab();
    await rig.peerEnters(S, E1);
    releaseS();
    await rig.settle();
    await rig.advance(LINGER_MS);
    expect(
      rig
        .callsOf(S, ["body/release", "body/demote"])
        .map((call) => call.answer),
      "the worker refused the first end of S's grant",
    ).toEqual([expect.objectContaining({ reason: "pinned" })]);

    await rig.rotate();
    await rig.serve(T, E2);
    await rig.serve(S, E2);

    expect(
      rig.reconnecting(S),
      `S still reads reconnecting after the rotation, with its grant refused (${describeBody(rig, S)})`,
    ).toBe(false);
    expect(rig.pill(), "the pill reads synced over the held grant").toBe(
      "synced",
    );

    await rig.advance(3 * LINGER_MS);
    expect(rig.reconnecting(S), "S stays proven while refused").toBe(false);
    expect(rig.workerHolds(S), "the worker still holds S while pinned").toBe(
      true,
    );

    await rig.peerLeaves(S, E2);
    await rig.advance(LINGER_MS);
    expect(
      rig.workerHolds(S),
      "the worker lets S go once the pin is gone",
    ).toBe(false);
    expect(rig.reconnecting(S), "S is not reconnecting once gone").toBe(false);
  });

  it("recovers a superseded named replay without another key or server change", async () => {
    const { rig } = await rigWithLeftTab();
    const guid = "guid-after-restart";
    await rig.type(S, " first-key");
    const port = rig.handle.workerPort;
    const call = port.call.bind(port);
    const refused = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let submissions = 0;
    port.call = async function <K extends RuntimeWorkerCallKind>(
      kind: K,
      request: RuntimeWorkerCallRequest<K>,
      transfer: readonly ArrayBuffer[],
    ): Promise<RuntimeWorkerCallResponse<K>> {
      if (kind === "body/update") {
        const update = request as RuntimeWorkerCallRequest<"body/update">;
        if (update.completion?.target.docGuid === guid && ++submissions === 1) {
          if (update.binding === undefined)
            throw new Error("expected a named replay");
          await call(
            "body/materialize",
            { artifactId: S, binding: update.binding, sourceDocGuid: guid },
            [],
          );
          const answer = await call(kind, request, transfer);
          expect(answer).toMatchObject({ admission: { kind: "refused" } });
          refused.resolve();
          await release.promise;
          return answer;
        }
      }
      return call(kind, request, transfer);
    };
    try {
      const host = await rig.serveReplacement(S, E1, guid);
      await refused.promise;
      const paragraph = rig.handle.store
        .getState()
        .getArtifactFragment(S)
        ?.get(1);
      const leaf = paragraph instanceof Y.XmlElement ? paragraph.get(0) : null;
      if (!(leaf instanceof Y.XmlText))
        throw new Error("expected the carried paragraph");
      leaf.insert(leaf.length, " final-key");
      await rig.settle();
      release.resolve();
      await vi.waitFor(async () => {
        await rig.settle();
        expect(submissions).toBe(2);
        const saved = rig.hostCopyAfterWrites(S, guid, host);
        expect(JSON.parse(saved)).toBe(
          `<paragraph>replaced body of ${S}</paragraph><paragraph>body of ${S} first-key final-key</paragraph>`,
        );
      });
    } finally {
      release.resolve();
    }
  });

  it("D: unsent edits of a replaced body nobody shows reach its successor without an end first", async () => {
    const { rig, releaseS } = await rigWithLeftTab();
    await rig.type(S, " typed-in-s");
    releaseS();
    await rig.settle();

    const successor = await rig.serveReplacement(S, E1, "guid-s2");

    const replays = rig
      .callsOf(S, ["body/update"])
      .filter((call) => completionTargetGuid(call) === "guid-s2");
    expect(
      replays,
      `no body/update with a completion reached the successor (S calls ${rig
        .callsOf(S, [
          "body/materialize",
          "body/release",
          "body/demote",
          "body/update",
        ])
        .map((call) => call.kind.slice(5))
        .join(",")})`,
    ).not.toHaveLength(0);
    expect(
      rig.hostCopyAfterWrites(S, "guid-s2", successor),
      "the successor's lane carried the edit",
    ).toContain("typed-in-s");
    expect(
      rig.callsOf(S, ["body/release", "body/demote"]),
      "no end of S's grant was asked before the replay",
    ).toHaveLength(0);
    expect(
      rig.reconnecting(S),
      `S is proven by the successor (${describeBody(rig, S)})`,
    ).toBe(false);
    await rig.advance(3 * LINGER_MS);
    expect(rig.pill(), "the pill must not wait on the successor").not.toBe(
      "reconnecting",
    );
  });
});
