import { cutKnownSeq } from "../runtime/worker/renderer-body-cut";
import type { EpicArtifactRecord } from "@traycer/protocol/host/epic/state-subscribe";
/**
 * A body whose room leaves `ready` while a tile still holds it, and comes
 * back.
 *
 * ## The defect this pins
 *
 * A room leaving `ready` (a non-terminal `unavailable`, `terminal: false`)
 * runs `dropBodiesWhoseRoomIsGone`, which calls `bodyLeases.forget(docKey)`.
 * Before the fix, `forget` deleted the bridge's `entries` record for that
 * docKey and posted NOTHING to either side - it did not move the still-held
 * lease into `awaiting`, and it did not release the worker's retained demand
 * either. Two locks on the same door:
 *
 *   - `retryBodiesWhoseRoomBecameReady` only ever walks the bridge's
 *     `awaiting` map. A docKey `forget` had deleted outright was invisible to
 *     it, so the next `doc` frame for a room that came back never triggered a
 *     re-materialize.
 *   - Even if something else HAD asked again, `attachBodyObserver` used to
 *     early-return when a binding already existed for that docKey - but the
 *     `Y.Doc` it was bound to had just been destroyed
 *     (`tier.invalidate` -> `discardEverythingFor`). The observer stayed
 *     attached to a dead object, so a re-materialized replica's updates never
 *     reached main even in the one path that WOULD have re-asked.
 *
 * The symptom: a tile that never released its lease sat on "Reconnecting to
 * this document..." forever once its room flapped, even though the host went
 * on to serve the body again on the very next snapshot.
 *
 * The fix, read from the diff: `forget` now moves a still-held body back into
 * `awaiting` with its lease count intact (the same state a cold open is in),
 * so `retryBodiesWhoseRoomBecameReady` finds it the moment the room reads
 * `ready` again; and `attachBodyObserver` unconditionally detaches whatever
 * it was bound to before rebinding, so a re-materialized doc's updates always
 * reach the observer that is watching it now, not whichever one happened to
 * attach first.
 *
 * ## What each case pins
 *
 *   1. A still-held body re-materializes when its room becomes ready again -
 *      the `forget` -> `awaiting` -> retry path, driven end to end through the
 *      real store, host and (in-process) worker.
 *   2. The recovered body keeps receiving live updates - the OBSERVER-REBIND
 *      proof. Without it case 1 could pass on a re-materialize that installs
 *      once and then goes silent, which is indistinguishable from the fix at
 *      a single snapshot but is exactly the old defect one edit later.
 *   3 & 4. A lease that never comes back releases the worker's demand anyway
 *      - once from a fresh unmount, once from a lingering doc the drop
 *      catches before its cooldown would have. Both must reach zero WITHOUT
 *      the fix leaving a phantom holder that pins the subscription for the
 *      rest of the session.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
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
  ReplayCompletion,
  RuntimeWorkerCallKind,
  RuntimeWorkerCallRequest,
  RuntimeWorkerCallResponse,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import {
  artifactSubscribeServerFrameSchemaV10,
  artifactSubscribeServerFrameSchemaV13,
  artifactSubscribeServerFrameSchemaV17,
  type ArtifactPlacing,
  artifactSubscribeServerFrameSchemaV15,
  artifactSubscribeServerFrameSchemaV18,
} from "@traycer/protocol/host/epic/artifact-subscribe";
import { epicStateSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/state-subscribe";
import { epicStatusSubscribeServerFrameSchemaV12 } from "@traycer/protocol/host/epic/status-subscribe";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { HELD_BODY_RESTORE_HOLD_MS } from "@/stores/epics/open-epic/held-body-restore-hold";
import type { EpicLaneSelectionSources } from "@/stores/epics/open-epic/runtime/epic-replica-runtime";
import { encodeDocStateVectorBase64 } from "@/stores/epics/open-epic/runtime/dirty-watermark";
import { useAuthStore } from "@/stores/auth/auth-store";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { laneArtifactRecord } from "../test-support/lane-session-fixture";
import { absentLaneUnaries } from "../test-support/absent-lane-unaries";

const ARTIFACT = "art-1";
const EPOCH = "epoch-1";
const RESTARTED_EPOCH = "epoch-2";
const DOC_GUID = "guid-1";
let nextRecoveryEpicId = 0;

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
    throw new Error(`expected a snapshot frame, got ${parsed.kind}`);
  }
  return parsed;
}

function stateSnapshot(
  authorityEpoch: string,
  basis: EpicStateSnapshotFrame["basis"],
  artifacts: EpicArtifactRecord[],
): EpicStateSnapshotFrame {
  const parsed = epicStateSubscribeServerFrameSchemaV11.parse({
    kind: "snapshot",
    hasBinaryPayload: false,
    authorityEpoch,
    basis,
    position: 1,
    reconciledWithCloud: true,
    artifactRecords: artifacts,
    deletedArtifacts: [],
    commentThreads: [],
    epicMeta: {
      revision: 1,
      meta: { title: "Recovery fixture", updatedAt: 1000 },
    },
  });
  if (parsed.kind !== "snapshot") {
    throw new Error(`expected a state snapshot, got ${parsed.kind}`);
  }
  return parsed;
}

/** One tile's worth of leases: the two hooks `CollabTileBody` mounts. */
interface TileLeases {
  release(): void;
}

interface RecoveryRig {
  readonly handle: OpenedStoreForTest;
  readonly sentCommandIds: readonly string[];
  subscriptionCount(): number;
  announceEpoch(): Promise<void>;
  /** Mount a tile: BOTH hooks lease, exactly as `CollabTileBody` does. */
  mountTile(): Promise<TileLeases>;
  /** The host serves this body, full bytes under the given content. */
  seed(content: string): Promise<Y.Doc>;
  /** As `seed`, with the saved `version` the host states, if any. */
  seedSaved(content: string, version: number | undefined): Promise<Y.Doc>;
  /**
   * A remote edit on the SAME document identity, expressed as a delta against
   * a state vector taken before the edit - the shape a live collaborator's
   * change actually takes on the wire.
   */
  deliverRemoteEdit(
    donor: Y.Doc,
    beforeEdit: Uint8Array,
    docGuid: string,
  ): Promise<void>;
  /** The room leaves `ready` - a non-terminal `unavailable` on the open lane. */
  dropRoom(): Promise<void>;
  closeCount(): number;
  /** Whether the arm still holds an open subscription for the body. */
  subscriptionIsOpen(): boolean;
  /** Simulate independent records and body socket loss. */
  disconnect(): Promise<void>;
  /** Recover records without delivering the current body seed. */
  recoverRecords(
    authorityEpoch: string,
    basis: EpicStateSnapshotFrame["basis"],
  ): Promise<void>;
  /** Only the records lane drops and reopens; no lead frame follows. */
  reconnectRecords(): Promise<void>;
  openRecordsTransport(): Promise<void>;
  refuseRecords(recordsSupport: "supported" | "unsupported"): Promise<void>;
  denyStatusProbeAuthentication(): Promise<void>;
  deliverStatus(): Promise<void>;
  /** The records lane's fresh lead frame at the current authority. */
  deliverRecords(basis: EpicStateSnapshotFrame["basis"]): Promise<void>;
  /** Recover the body socket before its seed arrives. */
  recoverBodyTransport(): Promise<void>;
  resetBodyTransport(): Promise<void>;
  /** A held physical attachment reconnects without replacing the body seed. */
  holdBodyTransport(): Promise<void>;
  continueBodyTransport(): Promise<void>;
  /** Re-serve a compatible seed from the same Yjs lineage. */
  reseed(donor: Y.Doc, docGuid: string, authorityEpoch: string): Promise<void>;
  setPublishedSeq(publishedSeq: number | undefined): void;
  reseedFresh(donor: Y.Doc): Promise<void>;
  /** A new document replaces the body, saved as `version`. */
  reseedSaved(donor: Y.Doc, docGuid: string, version: number): Promise<void>;
  /** The task was refused: the computer's own copy, read only, as a new document. */
  serveKeptCopy(donor: Y.Doc, authorityEpoch: string): Promise<void>;
  /** From here on the host takes questions about the documents of held edits. */
  takeRecordQuestions(): void;
  recordQuestions(): readonly RecordQuestion[];
  answerRecordQuestion(
    question: RecordQuestion | undefined,
    records: ReadonlyMap<string, Y.Snapshot> | "nothing",
  ): Promise<void>;
  /** Captured client body writes, including their document generation. */
  writes(): readonly BodyWrite[];
  captureBodyAcknowledger(): (authority: Y.Doc) => Promise<void>;
  changePermission(
    role: "owner" | "editor" | null,
    securityEpoch: number,
  ): Promise<void>;
  restatePermission(
    role: "editor" | null,
    securityEpoch: number,
  ): Promise<void>;
  /** Both lanes are back, and the status names this role. */
  reconnectAs(role: "owner" | "editor", securityEpoch: number): Promise<void>;
  /** The authority applies one captured write and acknowledges its coverage. */
  applyAndAcknowledgeWrite(
    writeIndex: number,
    docGuid: string,
    authority: Y.Doc,
    authorityEpoch: string,
  ): Promise<string>;
  holdNextBodyMaterialize(): Promise<HeldBodyMaterialize>;
  /** Hold the next renderer-to-worker body/update until the test chooses when
   * B receives it and when main sees B's correlated reply. */
  holdNextBodyUpdate(): Promise<HeldBodyUpdate>;
  bodyUpdateRequests(): readonly BodyUpdateRequest[];
  bodyMaterializeRequests(): readonly BodyMaterializeRequest[];
}

interface RecordQuestion {
  readonly docGuid: string;
  readonly requestId: string;
  readonly sessions: readonly string[];
  readonly heldSince: number | undefined;
}

type BodyUpdateRequest = RuntimeWorkerCallRequest<"body/update">;
type BodyUpdateResponse = RuntimeWorkerCallResponse<"body/update">;
type BodyMaterializeRequest = RuntimeWorkerCallRequest<"body/materialize">;
type BodyMaterializeResponse = RuntimeWorkerCallResponse<"body/materialize">;

interface HeldBodyUpdate {
  readonly request: BodyUpdateRequest;
  /** Invoke the real in-process worker call, once. */
  runWorker(): Promise<BodyUpdateResponse>;
  /** Deliver that worker's response to the renderer-side caller. */
  deliver(): Promise<BodyUpdateResponse>;
  /** Reject before the worker receives this call. */
  rejectBeforeWorker(error: Error): void;
  /** Let B answer, then make the renderer-side caller lose that reply. */
  rejectAfterWorker(error: Error): Promise<BodyUpdateResponse>;
}

interface HeldBodyMaterialize {
  readonly request: BodyMaterializeRequest;
  /** Invoke B's real materialize and establish its hold. */
  runWorker(): Promise<BodyMaterializeResponse>;
  /** Deliver the materialize reply to the renderer-side attempt. */
  deliver(): Promise<BodyMaterializeResponse>;
  /** Replace only the bytes delivered to the renderer after B has answered. */
  deliverWithUpdate(update: Uint8Array): Promise<BodyMaterializeResponse>;
}

function bodyAck(
  docGuid: string,
  authorityEpoch: string,
  authority: Y.Doc,
  publishedSeq: number | undefined,
) {
  const parsed = artifactSubscribeServerFrameSchemaV17.parse({
    kind: "docAck",
    hasBinaryPayload: false,
    authorityEpoch,
    artifactId: ARTIFACT,
    docGuid,
    coverageStateVectorBase64: encodeDocStateVectorBase64(authority),
    ...(publishedSeq === undefined ? {} : { publishedSeq }),
  });
  if (parsed.kind !== "docAck") throw new Error("expected a docAck frame");
  return parsed;
}

interface BodyWrite {
  readonly authorityEpoch: string;
  readonly docGuid: string;
  readonly update: Uint8Array;
  readonly placed: ArtifactPlacing | null;
}

function bodyDocument(content: string): Y.Doc {
  const doc = new Y.Doc();
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText(content)]);
  doc.getXmlFragment(artifactBodyFragmentName(ARTIFACT)).insert(0, [paragraph]);
  return doc;
}

function appendUnsupportedXmlElement(
  base: Y.Doc,
  update: Uint8Array,
): { readonly update: Uint8Array; readonly bodyJson: string } {
  const candidate = new Y.Doc();
  Y.applyUpdate(candidate, Y.encodeStateAsUpdate(base));
  Y.applyUpdate(candidate, update);
  const body = candidate.getXmlFragment(artifactBodyFragmentName(ARTIFACT));
  body.insert(body.length, [new Y.XmlElement("unsupported")]);
  const result = {
    update: Y.encodeStateAsUpdate(candidate),
    bodyJson: JSON.stringify(body.toJSON()),
  };
  candidate.destroy();
  return result;
}

function firstBodyText(fragment: Y.XmlFragment): Y.XmlText {
  const paragraph = fragment.get(0);
  if (!(paragraph instanceof Y.XmlElement)) {
    throw new Error("expected the seeded paragraph");
  }
  const text = paragraph.get(0);
  if (!(text instanceof Y.XmlText)) {
    throw new Error("expected the seeded paragraph text");
  }
  return text;
}

function appendText(fragment: Y.XmlFragment, suffix: string): void {
  const text = firstBodyText(fragment);
  text.insert(text.length, suffix);
}

function residentFragment(rig: RecoveryRig): Y.XmlFragment {
  const fragment = rig.handle.store.getState().getArtifactFragment(ARTIFACT);
  if (fragment === null || fragment.doc === null) {
    throw new Error("expected the mounted body to be resident");
  }
  return fragment;
}

function residentBodyDoc(rig: RecoveryRig): Y.Doc {
  const doc = residentFragment(rig).doc;
  if (doc === null) throw new Error("expected the resident body document");
  return doc;
}

async function editBody(rig: RecoveryRig, suffix: string): Promise<void> {
  const fragment = residentFragment(rig);
  const doc = fragment.doc;
  if (doc === null) throw new Error("expected the body document");
  doc.transact(() => appendText(fragment, suffix));
  await rig.handle.flush();
  await rig.handle.flush();
}

function bodyText(doc: Y.Doc): string {
  return JSON.stringify(
    doc.getXmlFragment(artifactBodyFragmentName(ARTIFACT)).toJSON(),
  );
}

async function runWorkerOnlyBodyUpdate(
  rig: RecoveryRig,
  suffix: string,
  localSequence: number,
): Promise<{
  readonly request: BodyUpdateRequest;
  readonly response: BodyUpdateResponse;
}> {
  const docKey = rig.handle.runtime.getArtifactBodyDocKey(ARTIFACT);
  const binding = rig.bodyMaterializeRequests().at(-1)?.binding;
  if (docKey === null || binding === undefined) {
    throw new Error("expected the current named body binding");
  }
  const attachment = rig.handle.runtime.getArtifactBodyAttachment(docKey);
  const current = rig.handle.runtime.encodeArtifactBodyColdState(docKey);
  if (attachment === null || current === null) {
    throw new Error("expected the displayed worker body and attachment");
  }
  const authored = new Y.Doc();
  try {
    Y.applyUpdate(authored, current.update);
    const before = Y.encodeStateVector(authored);
    authored.transact(() =>
      appendText(
        authored.getXmlFragment(artifactBodyFragmentName(ARTIFACT)),
        suffix,
      ),
    );
    const request: BodyUpdateRequest = {
      docKey,
      docGuid: current.docGuid,
      localSequence,
      update: Y.encodeStateAsUpdate(authored, before),
      binding,
      attachment,
    };
    const response = await rig.handle.workerPort.call(
      "body/update",
      request,
      [],
    );
    expect(request.rendererOwned).toBeUndefined();
    expectAdmission(response, "worker-owned");
    const requestCount = rig.bodyUpdateRequests().length;
    rig.handle.body.applyDocUpdate(
      docKey,
      request.update,
      request.docGuid,
      attachment,
    );
    await rig.handle.flush();
    await rig.handle.flush();
    expect(rig.bodyUpdateRequests()).toHaveLength(requestCount);
    return { request, response };
  } finally {
    authored.destroy();
  }
}

function expectMaterializedWorkerSource(
  source: NonNullable<BodyMaterializeResponse["sources"]>[number],
  request: BodyUpdateRequest,
  before: string,
  after: string,
): void {
  expect(source.sourceAttachment).toBe(request.attachment);
  expect(source.includedLocalSequence).toBe(request.localSequence);
  expect(source.cutId).toEqual(expect.any(String));
  const base = new Y.Doc();
  const local = new Y.Doc();
  try {
    Y.applyUpdate(base, source.baseUpdate);
    Y.applyUpdate(local, source.localUpdate);
    expect(bodyText(base)).toBe(JSON.stringify(before));
    expect(bodyText(local)).toBe(JSON.stringify(after));
    expect(Y.snapshotContainsUpdate(Y.snapshot(local), request.update)).toBe(
      true,
    );
  } finally {
    base.destroy();
    local.destroy();
  }
}

function expectOptionalMaterializedWorkerSource(
  grant: BodyMaterializeResponse,
  request: BodyUpdateRequest | undefined,
  before: string,
  after: string,
): void {
  if (request === undefined) return;
  const source = grant.sources?.find(
    (candidate) => candidate.includedLocalSequence === request.localSequence,
  );
  if (source === undefined) {
    throw new Error("expected worker-only materialization");
  }
  expectMaterializedWorkerSource(source, request, before, after);
}

async function rotateThroughIntermediateBody(
  rig: RecoveryRig,
  intermediate: Promise<HeldBodyMaterialize> | null,
): Promise<void> {
  if (intermediate === null) return;
  const interimBody = bodyDocument("intermediate");
  try {
    await rig.reseed(interimBody, "intermediate-guid", EPOCH);
  } finally {
    interimBody.destroy();
  }
  await (await intermediate).runWorker();
}

function completionOf(request: BodyUpdateRequest): ReplayCompletion {
  const completion = maybeCompletionOf(request);
  if (completion === null) {
    throw new Error("expected a completion-bound body/update request");
  }
  return completion;
}

function maybeCompletionOf(
  request: BodyUpdateRequest,
): ReplayCompletion | null {
  return request.completion ?? null;
}

function expectAdmission(response: unknown, kind: string): void {
  expect(response).toHaveProperty("admission.kind", kind);
}

function writeIndexFor(rig: RecoveryRig, docGuid: string): number {
  const index = rig.writes().findIndex((write) => write.docGuid === docGuid);
  if (index < 0) throw new Error(`no body write for ${docGuid}`);
  return index;
}

function createRecoveryRig(input: {
  readonly role: EpicStatusSnapshotFrame["permissionRole"];
  readonly artifactRecords: EpicArtifactRecord[];
}): RecoveryRig {
  let statusCallbacks: EpicStatusStreamCallbacks | null = null;
  let stateCallbacks: EpicStateStreamCallbacks | null = null;
  let bodyCallbacks: ArtifactStreamCallbacks | null = null;
  let subscribes = 0;
  let closes = 0;
  const bodyWrites: BodyWrite[] = [];
  let takesRecordQuestions = false;
  const recordQuestions: RecordQuestion[] = [];
  const sentCommandIds: string[] = [];

  const statusFactory: EpicStatusStreamClientFactory = (_epicId, cbs) => {
    statusCallbacks = cbs;
    return { close: () => undefined };
  };
  const stateFactory: EpicStateStreamClientFactory = (_epicId, callbacks) => {
    stateCallbacks = callbacks;
    return { close: () => undefined };
  };
  const artifactFactory: ArtifactStreamClientFactory = ({
    authorityEpoch,
    callbacks,
  }) => {
    subscribes += 1;
    bodyCallbacks = callbacks;
    return {
      applyUpdate: (docGuid, update, placed) => {
        const write = { authorityEpoch, docGuid, update, placed };
        bodyWrites.push(write);
      },
      awareness: () => undefined,
      needSessionRecords: (docGuid, requestId, sessions, heldSince) => {
        if (takesRecordQuestions)
          recordQuestions.push({ docGuid, requestId, sessions, heldSince });
        return takesRecordQuestions;
      },
      // COUNTED: "the demand came off" is a claim about something NOT
      // happening on its own, and a close is the only event that could
      // falsify it.
      close: () => {
        closes += 1;
      },
    };
  };

  let recordsSupport: "supported" | "unsupported" = "supported";
  const laneSelection: EpicLaneSelectionSources = {
    support: (method) =>
      method === "epic.state.subscribe" ? recordsSupport : "supported",
    subscribeSupport: () => () => {},
    unaries: absentLaneUnaries(),
    stateStreamClientFactory: stateFactory,
    statusStreamClientFactory: statusFactory,
    artifactStreamClientFactory: artifactFactory,
  };

  const handle = openStoreForTest({
    epicId: `epic-room-leaves-ready-recovery-${++nextRecoveryEpicId}`,
    userId: "synthetic-user",
    factories: {
      laneSelection,
    },
    writeCommand: (commandId) => {
      sentCommandIds.push(commandId);
      return Promise.resolve({ hostId: "task-host" });
    },
  });
  const acquired = __getOpenEpicRegistryForTests().acquire(
    handle.epicId,
    () => handle,
  );
  if (acquired !== handle)
    throw new Error("expected the registry to acquire this test handle");

  // Keep the real in-process worker and bridge. Only the selected call's
  // admission/reply boundary is stepped by the test: `runWorker` lets B
  // accept before main observes the response, while an unstarted call can be
  // carried past attachment replacement and admitted late.
  const originalWorkerCall = handle.workerPort.call.bind(handle.workerPort);
  const bodyUpdateRequests: BodyUpdateRequest[] = [];
  const bodyMaterializeRequests: BodyMaterializeRequest[] = [];
  let shouldHoldNextMaterialize = false;
  let resolveHeldMaterialize: ((held: HeldBodyMaterialize) => void) | null =
    null;
  let shouldHoldNextBodyUpdate = false;
  let resolveHeldBodyUpdate: ((held: HeldBodyUpdate) => void) | null = null;
  handle.workerPort.call = async function <K extends RuntimeWorkerCallKind>(
    kind: K,
    request: RuntimeWorkerCallRequest<K>,
    transfer: readonly ArrayBuffer[],
  ): Promise<RuntimeWorkerCallResponse<K>> {
    if (kind === "body/materialize") {
      bodyMaterializeRequests.push(request as BodyMaterializeRequest);
    }
    if (kind === "body/update") {
      bodyUpdateRequests.push(request as BodyUpdateRequest);
    }
    if (kind === "body/materialize" && shouldHoldNextMaterialize) {
      shouldHoldNextMaterialize = false;
      const materializeRequest = request as BodyMaterializeRequest;
      let settleForRenderer:
        | ((response: BodyMaterializeResponse) => void)
        | null = null;
      const responseForRenderer = new Promise<BodyMaterializeResponse>(
        (resolve) => {
          settleForRenderer = resolve;
        },
      );
      let workerResponse: Promise<BodyMaterializeResponse> | null = null;
      const runWorker = (): Promise<BodyMaterializeResponse> => {
        workerResponse ??= originalWorkerCall(
          "body/materialize",
          materializeRequest,
          transfer,
        );
        return workerResponse;
      };
      const deliverResponse = (
        response: BodyMaterializeResponse,
      ): BodyMaterializeResponse => {
        if (settleForRenderer === null) {
          throw new Error("materialize renderer response was already settled");
        }
        settleForRenderer(response);
        settleForRenderer = null;
        return response;
      };
      const held: HeldBodyMaterialize = {
        request: materializeRequest,
        runWorker,
        async deliver(): Promise<BodyMaterializeResponse> {
          return deliverResponse(await runWorker());
        },
        async deliverWithUpdate(
          update: Uint8Array,
        ): Promise<BodyMaterializeResponse> {
          return deliverResponse({ ...(await runWorker()), update });
        },
      };
      resolveHeldMaterialize?.(held);
      resolveHeldMaterialize = null;
      return responseForRenderer;
    }
    if (kind !== "body/update" || !shouldHoldNextBodyUpdate) {
      return originalWorkerCall(kind, request, transfer);
    }
    shouldHoldNextBodyUpdate = false;
    const bodyRequest = request as BodyUpdateRequest;
    let settleForRenderer: ((response: BodyUpdateResponse) => void) | null =
      null;
    let rejectForRenderer: ((error: Error) => void) | null = null;
    const responseForRenderer = new Promise<BodyUpdateResponse>(
      (resolve, reject) => {
        settleForRenderer = resolve;
        rejectForRenderer = reject;
      },
    );
    let workerResponse: Promise<BodyUpdateResponse> | null = null;
    const runWorker = (): Promise<BodyUpdateResponse> => {
      workerResponse ??= originalWorkerCall(
        "body/update",
        bodyRequest,
        transfer,
      );
      return workerResponse;
    };
    const held: HeldBodyUpdate = {
      request: bodyRequest,
      runWorker,
      async deliver(): Promise<BodyUpdateResponse> {
        const response = await runWorker();
        if (settleForRenderer === null) {
          throw new Error("body/update renderer response was already settled");
        }
        settleForRenderer(response);
        settleForRenderer = null;
        rejectForRenderer = null;
        return response;
      },
      rejectBeforeWorker(error: Error): void {
        if (workerResponse !== null) {
          throw new Error("cannot reject a body/update after B received it");
        }
        if (rejectForRenderer === null) {
          throw new Error("body/update renderer response was already settled");
        }
        rejectForRenderer(error);
        rejectForRenderer = null;
        settleForRenderer = null;
      },
      async rejectAfterWorker(error: Error): Promise<BodyUpdateResponse> {
        const response = await runWorker();
        if (rejectForRenderer === null) {
          throw new Error("body/update renderer response was already settled");
        }
        rejectForRenderer(error);
        rejectForRenderer = null;
        settleForRenderer = null;
        return response;
      },
    };
    resolveHeldBodyUpdate?.(held);
    resolveHeldBodyUpdate = null;
    return responseForRenderer;
  };

  function liveStatus(): EpicStatusStreamCallbacks {
    if (statusCallbacks === null) throw new Error("no status client");
    return statusCallbacks;
  }

  function liveState(): EpicStateStreamCallbacks {
    if (stateCallbacks === null) throw new Error("no records client");
    return stateCallbacks;
  }

  function liveBody(): ArtifactStreamCallbacks {
    if (bodyCallbacks === null) throw new Error("no body lane was opened");
    return bodyCallbacks;
  }

  // Two drains, matching every other suite in this directory: the projection
  // lands on the first, and the re-materialize (or, here, the recovery
  // retry) it triggers is queued behind the drain that caused it.
  async function settle(): Promise<void> {
    await handle.flush();
    await handle.flush();
  }

  let framePublishedSeq: number | undefined;
  function sendBodySeed(
    donor: Y.Doc,
    docGuid: string,
    authorityEpoch: string,
    { delta, version }: { delta: boolean; version: number | undefined },
  ): void {
    const common = {
      kind: "doc",
      hasBinaryPayload: true,
      authorityEpoch,
      artifactId: ARTIFACT,
      docGuid,
      stateVectorBase64: encodeDocStateVectorBase64(donor),
      ...(version === undefined ? {} : { publishedSeq: version }),
    } as const;
    const parsed = artifactSubscribeServerFrameSchemaV17.parse(
      delta ? { ...common, seededFromOffer: true } : common,
    );
    if (parsed.kind !== "doc") {
      throw new Error(`expected a doc frame, got ${parsed.kind}`);
    }
    liveBody().onDoc(parsed, Y.encodeStateAsUpdate(donor));
  }

  return {
    handle,
    sentCommandIds,
    subscriptionCount: () => subscribes,
    async announceEpoch(): Promise<void> {
      liveStatus().onConnectionStatus("open", null, null, null);
      liveState().onConnectionStatus("open", null, null, null);
      liveStatus().onSnapshot(
        { ...statusSnapshot(EPOCH), permissionRole: input.role },
        true,
      );
      liveState().onSnapshot(
        stateSnapshot(EPOCH, "cold", input.artifactRecords),
      );
      await settle();
    },
    async mountTile(): Promise<TileLeases> {
      const state = handle.store.getState();
      // TWO, not one - the fragment hook and the awareness hook, exactly as
      // `CollabTileBody` takes them. Held for the whole test unless the case
      // itself releases them: the point is recovery of a lease that was NEVER
      // let go, which is what a mounted-and-still-open tile actually does.
      const releaseFragment = state.acquireArtifactBodyLease(ARTIFACT);
      const releaseAwareness = state.acquireArtifactBodyLease(ARTIFACT);
      await settle();
      return {
        release: () => {
          releaseFragment();
          releaseAwareness();
        },
      };
    },
    seed(content: string): Promise<Y.Doc> {
      return this.seedSaved(content, undefined);
    },
    async seedSaved(
      content: string,
      version: number | undefined,
    ): Promise<Y.Doc> {
      const donor = new Y.Doc();
      const paragraph = new Y.XmlElement("paragraph");
      paragraph.insert(0, [new Y.XmlText(content)]);
      donor
        .getXmlFragment(artifactBodyFragmentName(ARTIFACT))
        .insert(0, [paragraph]);
      const parsed = artifactSubscribeServerFrameSchemaV15.parse({
        kind: "doc",
        hasBinaryPayload: true,
        authorityEpoch: EPOCH,
        artifactId: ARTIFACT,
        docGuid: DOC_GUID,
        stateVectorBase64: encodeDocStateVectorBase64(donor),
        ...(version === undefined ? {} : { publishedSeq: version }),
      });
      if (parsed.kind !== "doc") {
        throw new Error(`expected a doc frame, got ${parsed.kind}`);
      }
      liveBody().onDoc(parsed, Y.encodeStateAsUpdate(donor));
      await settle();
      return donor;
    },
    async deliverRemoteEdit(donor, beforeEdit, docGuid): Promise<void> {
      const parsed = artifactSubscribeServerFrameSchemaV10.parse({
        kind: "docUpdate",
        hasBinaryPayload: true,
        authorityEpoch: EPOCH,
        artifactId: ARTIFACT,
        docGuid,
      });
      if (parsed.kind !== "docUpdate") {
        throw new Error(`expected a docUpdate frame, got ${parsed.kind}`);
      }
      liveBody().onDocUpdate(parsed, Y.encodeStateAsUpdate(donor, beforeEdit));
      await settle();
    },
    async disconnect(): Promise<void> {
      liveStatus().onConnectionStatus("reconnecting", null, null, null);
      liveState().onConnectionStatus("reconnecting", null, null, null);
      liveBody().onConnectionStatus("reconnecting", null, null, null);
      await settle();
    },
    async recoverRecords(
      authorityEpoch: string,
      basis: EpicStateSnapshotFrame["basis"],
    ): Promise<void> {
      liveStatus().onConnectionStatus("open", null, null, null);
      liveState().onConnectionStatus("open", null, null, null);
      liveStatus().onSnapshot(statusSnapshot(authorityEpoch), true);
      liveState().onSnapshot(
        stateSnapshot(authorityEpoch, basis, input.artifactRecords),
      );
      await settle();
    },
    async refuseRecords(supportAfterRefusal): Promise<void> {
      recordsSupport = supportAfterRefusal;
      liveState().onConnectionStatus(
        "closed",
        {
          kind: "fatalError",
          signInVerdict: null,
          details: {
            code: "INCOMPATIBLE",
            reason: "epic.state.subscribe is not served by this host",
            incompatibleMethods: null,
            upgradeGuidance: null,
          },
        },
        null,
        null,
      );
      await settle();
    },
    async denyStatusProbeAuthentication(): Promise<void> {
      const probe = liveStatus();
      recordsSupport = "supported";
      probe.onHandshake?.(() => true);
      probe.onConnectionStatus("open", null, null, null);
      probe.onConnectionStatus(
        "closed",
        {
          kind: "fatalError",
          signInVerdict: null,
          details: {
            code: "UNAUTHORIZED",
            reason: "The host rejected the sign-in",
            incompatibleMethods: null,
            upgradeGuidance: null,
          },
        },
        null,
        null,
      );
      await settle();
    },
    async deliverStatus(): Promise<void> {
      liveStatus().onConnectionStatus("open", null, null, null);
      liveStatus().onSnapshot(
        { ...statusSnapshot(EPOCH), permissionRole: input.role },
        true,
      );
      await settle();
    },
    async openRecordsTransport(): Promise<void> {
      liveState().onConnectionStatus("open", null, null, null);
      await settle();
    },
    async reconnectRecords(): Promise<void> {
      liveState().onConnectionStatus("reconnecting", null, null, null);
      liveState().onConnectionStatus("open", null, null, null);
      await settle();
    },
    async deliverRecords(
      basis: EpicStateSnapshotFrame["basis"],
    ): Promise<void> {
      liveState().onConnectionStatus("open", null, null, null);
      liveState().onSnapshot(
        stateSnapshot(EPOCH, basis, input.artifactRecords),
      );
      await settle();
    },
    async recoverBodyTransport(): Promise<void> {
      liveBody().onConnectionStatus("open", null, null, null);
      await settle();
    },
    async resetBodyTransport(): Promise<void> {
      liveBody().onConnectionStatus("reconnecting", null, null, null);
      await settle();
    },
    async holdBodyTransport(): Promise<void> {
      liveBody().onConnectionStatus("reconnecting", null, null, "held");
      await settle();
    },
    async continueBodyTransport(): Promise<void> {
      liveBody().onConnectionStatus("open", null, null, "continued");
      await settle();
    },
    async reseed(
      donor: Y.Doc,
      docGuid: string,
      authorityEpoch: string,
    ): Promise<void> {
      sendBodySeed(donor, docGuid, authorityEpoch, {
        delta: docGuid === DOC_GUID,
        version: framePublishedSeq,
      });
      await settle();
    },
    setPublishedSeq(publishedSeq: number | undefined): void {
      framePublishedSeq = publishedSeq;
    },
    async serveKeptCopy(donor, authorityEpoch) {
      const parsed = artifactSubscribeServerFrameSchemaV13.parse({
        kind: "doc",
        hasBinaryPayload: true,
        readOnly: true,
        authorityEpoch,
        artifactId: ARTIFACT,
        docGuid: "guid-kept",
        stateVectorBase64: encodeDocStateVectorBase64(donor),
      });
      if (parsed.kind !== "doc")
        throw new Error(`expected a doc frame, got ${parsed.kind}`);
      liveBody().onDoc(parsed, Y.encodeStateAsUpdate(donor));
      await settle();
    },
    async reseedFresh(donor) {
      sendBodySeed(donor, DOC_GUID, EPOCH, {
        delta: false,
        version: framePublishedSeq,
      });
      await settle();
    },
    async reseedSaved(donor, docGuid, version) {
      sendBodySeed(donor, docGuid, EPOCH, { delta: false, version });
      await settle();
    },
    writes: () => bodyWrites,
    takeRecordQuestions() {
      takesRecordQuestions = true;
    },
    recordQuestions: () => recordQuestions,
    async answerRecordQuestion(question, records) {
      if (question === undefined) throw new Error("nothing was asked");
      const parsed = artifactSubscribeServerFrameSchemaV18.parse({
        kind: "sessionRecords",
        hasBinaryPayload: false,
        authorityEpoch: EPOCH,
        artifactId: ARTIFACT,
        docGuid: question.docGuid,
        requestId: question.requestId,
        records: question.sessions.map((docGuid) => {
          if (records === "nothing") return { result: "nothing", docGuid };
          const record = records.get(docGuid);
          return record === undefined
            ? { result: "none", docGuid }
            : {
                result: "record",
                docGuid,
                snapshotBase64: btoa(
                  String.fromCharCode(...Y.encodeSnapshot(record)),
                ),
              };
        }),
      });
      if (parsed.kind !== "sessionRecords")
        throw new Error(`expected session records, got ${parsed.kind}`);
      liveBody().onSessionRecords(parsed);
      await settle();
    },
    captureBodyAcknowledger() {
      const callbacks = liveBody();
      return async (authority) => {
        callbacks.onDocAck(bodyAck(DOC_GUID, EPOCH, authority, undefined));
        await settle();
      };
    },
    async changePermission(role, securityEpoch) {
      const parsed = epicStatusSubscribeServerFrameSchemaV12.parse({
        kind: "permissionChanged",
        hasBinaryPayload: false,
        authorityEpoch: EPOCH,
        securityEpoch,
        permissionRole: role,
      });
      if (parsed.kind !== "permissionChanged") {
        throw new Error("expected a permissionChanged frame");
      }
      liveStatus().onTransition(parsed, true);
      await settle();
    },
    async restatePermission(role, securityEpoch) {
      liveStatus().onSnapshot(
        { ...statusSnapshot(EPOCH), permissionRole: role, securityEpoch },
        true,
      );
      // A changed security epoch resets every record, so a regrant lands only
      // with fresh records; a restated revocation leaves none to send.
      if (role !== null)
        liveState().onSnapshot(
          stateSnapshot(EPOCH, "cold", input.artifactRecords),
        );
      await settle();
    },
    async reconnectAs(role, securityEpoch) {
      liveStatus().onConnectionStatus("open", null, null, null);
      liveState().onConnectionStatus("open", null, null, null);
      liveStatus().onSnapshot(
        { ...statusSnapshot(EPOCH), permissionRole: role, securityEpoch },
        true,
      );
      liveState().onSnapshot(
        stateSnapshot(EPOCH, "cold", input.artifactRecords),
      );
      await settle();
    },
    bodyUpdateRequests: () => bodyUpdateRequests,
    bodyMaterializeRequests: () => bodyMaterializeRequests,
    holdNextBodyMaterialize(): Promise<HeldBodyMaterialize> {
      if (shouldHoldNextMaterialize || resolveHeldMaterialize !== null) {
        throw new Error("a materialize hold is already armed");
      }
      shouldHoldNextMaterialize = true;
      return new Promise((resolve) => {
        resolveHeldMaterialize = resolve;
      });
    },
    holdNextBodyUpdate(): Promise<HeldBodyUpdate> {
      if (shouldHoldNextBodyUpdate || resolveHeldBodyUpdate !== null) {
        throw new Error("a body/update hold is already armed");
      }
      shouldHoldNextBodyUpdate = true;
      return new Promise((resolve) => {
        resolveHeldBodyUpdate = resolve;
      });
    },
    async applyAndAcknowledgeWrite(
      writeIndex: number,
      docGuid: string,
      authority: Y.Doc,
      authorityEpoch: string,
    ): Promise<string> {
      const write = bodyWrites.at(writeIndex);
      if (write === undefined) {
        throw new Error(`no body write at index ${writeIndex} to acknowledge`);
      }
      Y.applyUpdate(authority, write.update);
      const ack = bodyAck(
        docGuid,
        authorityEpoch,
        authority,
        framePublishedSeq,
      );
      liveBody().onDocAck(ack);
      await settle();
      return ack.coverageStateVectorBase64;
    },
    async dropRoom(): Promise<void> {
      const parsed = artifactSubscribeServerFrameSchemaV10.parse({
        kind: "unavailable",
        hasBinaryPayload: false,
        authorityEpoch: EPOCH,
        artifactId: ARTIFACT,
        code: "bodyUnavailable",
        reason: "test: the room stopped being ready",
        // NON-TERMINAL. This is the defect's whole precondition: a terminal
        // refusal is a different (already-covered) recovery contract, and
        // "retrying" is the availability value a room flapping out of `ready`
        // actually produces (`lane-body-translation.ts`).
        terminal: false,
      });
      if (parsed.kind !== "unavailable") {
        throw new Error(`expected an unavailable frame, got ${parsed.kind}`);
      }
      liveBody().onUnavailable(parsed);
      await settle();
    },
    closeCount: () => closes,
    subscriptionIsOpen: () => subscribes > 0 && closes < subscribes,
  };
}

async function changeBodyText(
  rig: RecoveryRig,
  change: (text: Y.XmlText) => void,
): Promise<void> {
  const fragment = rig.handle.store.getState().getArtifactFragment(ARTIFACT);
  const paragraph = fragment?.get(0);
  const text = paragraph instanceof Y.XmlElement ? paragraph.get(0) : null;
  if (!(text instanceof Y.XmlText))
    throw new Error("expected a live body text");
  change(text);
  await rig.handle.flush();
  await rig.handle.flush();
}

function applyFirstWriteWithoutAcknowledging(
  rig: RecoveryRig,
  authority: Y.Doc,
): void {
  const first = rig.writes().at(0);
  if (first === undefined)
    throw new Error("expected an outstanding body write");
  expect(first.docGuid).toBe(DOC_GUID);
  Y.applyUpdate(authority, first.update);
}

describe("a body whose room leaves ready while a lease is still held", () => {
  const opened: OpenedStoreForTest[] = [];

  function signIn(): void {
    useAuthStore.setState({
      profile: {
        userId: "synthetic-user",
        userName: "synthetic-user",
        email: "synthetic-user",
      },
    });
  }

  afterEach(() => {
    vi.useRealTimers();
    useAuthStore.setState({ profile: null });
    const registry = __getOpenEpicRegistryForTests();
    for (const handle of opened.splice(0)) {
      registry.release(handle.epicId, "discard", null);
    }
  });

  function rigUnderTest(): RecoveryRig {
    const rig = createRecoveryRig({ role: "editor", artifactRecords: [] });
    opened.push(rig.handle);
    return rig;
  }

  it("keeps pending artifact divergence through a records-only reseed", async () => {
    const rig = rigUnderTest();
    const registry = __getOpenEpicRegistryForTests();
    await rig.announceEpoch();
    const tile = await rig.mountTile();
    const authority = await rig.seed("saved");
    try {
      await editBody(rig, " pending");
      expect(rig.writes()).toHaveLength(1);
      expect(rig.handle.store.getState().locallyDivergentRoomIds).toEqual([
        ARTIFACT,
      ]);

      await rig.reconnectRecords();
      await rig.deliverRecords("resumeTooOld");
      const after = rig.handle.store.getState();
      expect(after.snapshotLoaded).toBe(true);
      expect(after.locallyDivergentRoomIds).toEqual([ARTIFACT]);
      expect(after.getArtifactFragment(ARTIFACT)?.toJSON()).toContain(
        "saved pending",
      );
      expect(registry.hasUnsyncedEdits(rig.handle.epicId)).toBe(true);

      await rig.applyAndAcknowledgeWrite(0, DOC_GUID, authority, EPOCH);
      expect(rig.handle.store.getState().locallyDivergentRoomIds).toEqual([]);
      expect(registry.hasUnsyncedEdits(rig.handle.epicId)).toBe(false);
    } finally {
      tile.release();
      authority.destroy();
    }
  });

  it("keeps unacknowledged text and the exit guard when a refusal probe reports terminal authentication failure", async () => {
    const rig = rigUnderTest();
    const { handle } = rig;
    const registry = __getOpenEpicRegistryForTests();
    await rig.announceEpoch();
    const tile = await rig.mountTile();
    const authority = await rig.seed("saved");
    try {
      await editBody(rig, " unacknowledged");
      expect(rig.writes()).toHaveLength(1);
      await rig.refuseRecords("unsupported");
      expect(handle.store.getState().snapshotFetchError?.code).toBe(
        "INCOMPATIBLE",
      );
      handle.requestFreshSnapshot();
      await handle.flush();
      await rig.denyStatusProbeAuthentication();
      expect(handle.store.getState()).toMatchObject({
        snapshotFetchError: {
          code: "UNAUTHORIZED",
          message: "This computer couldn't verify your sign-in. Try again.",
        },
        accessLost: false,
        isDirty: true,
        permissionRole: null,
      });
      expect(
        handle.store.getState().getArtifactFragment(ARTIFACT)?.toJSON(),
      ).toContain("saved unacknowledged");
      expect(registry.hasUnsyncedEdits(handle.epicId)).toBe(true);
      expect(rig.writes()).toHaveLength(1);
    } finally {
      tile.release();
      authority.destroy();
    }
  });

  it("retains an unacknowledged edit on refusal and sends it only after the retry's status and records agree", async () => {
    const rig = createRecoveryRig({
      role: "editor",
      artifactRecords: [
        laneArtifactRecord({
          id: ARTIFACT,
          kind: "spec",
          title: "Spec",
          parentId: null,
          revision: 0,
        }),
      ],
    });
    const { handle } = rig;
    opened.push(handle);
    const registry = __getOpenEpicRegistryForTests();
    await rig.announceEpoch();
    const tile = await rig.mountTile();
    const authority = await rig.seed("saved");
    try {
      const oldAck = rig.captureBodyAcknowledger();
      await editBody(rig, " pending");
      expect(rig.writes()).toHaveLength(1);
      expect(registry.hasUnsyncedEdits(handle.epicId)).toBe(true);

      await rig.refuseRecords("supported");
      expect(handle.store.getState().snapshotFetchError?.code).toBe(
        "INCOMPATIBLE",
      );
      expect(registry.hasUnsyncedEdits(handle.epicId)).toBe(true);

      handle.requestFreshSnapshot();
      await handle.flush();
      await rig.deliverStatus();
      await rig.openRecordsTransport();
      await rig.recoverBodyTransport();
      await rig.reseed(authority, DOC_GUID, EPOCH);
      expect(handle.store.getState()).toMatchObject({
        hostTransportStatus: "open",
        permissionRole: null,
      });
      expect(
        handle.store.getState().getArtifactFragment(ARTIFACT)?.toJSON(),
      ).toContain("saved pending");
      expect(handle.store.getState().isDirty).toBe(true);
      expect(registry.hasUnsyncedEdits(handle.epicId)).toBe(true);
      expect(rig.writes()).toHaveLength(1);

      await rig.deliverRecords("cold");
      expect(handle.store.getState().permissionRole).toBe("editor");
      expect(rig.writes()).toHaveLength(2);
      expect(handle.store.getState().isDirty).toBe(true);
      expect(registry.hasUnsyncedEdits(handle.epicId)).toBe(true);
      const replay = rig.writes()[1];
      Y.applyUpdate(authority, replay.update);
      expect(bodyText(authority)).toContain("saved pending");
      await oldAck(authority);
      expect(handle.store.getState().isDirty).toBe(true);
      expect(registry.hasUnsyncedEdits(handle.epicId)).toBe(true);

      const currentAck = rig.captureBodyAcknowledger();
      await currentAck(authority);
      expect(handle.store.getState().isDirty).toBe(false);
      expect(registry.hasUnsyncedEdits(handle.epicId)).toBe(false);
    } finally {
      tile.release();
      authority.destroy();
    }
  });

  it.each(["unsent", "applied without acknowledgment"] as const)(
    "saves a %s edit in the same editor after its owner becomes an editor",
    async (delivery) => {
      const rig = createRecoveryRig({
        role: "owner",
        artifactRecords: [
          laneArtifactRecord({
            id: ARTIFACT,
            kind: "spec",
            title: "Spec",
            parentId: null,
            revision: 0,
          }),
        ],
      });
      const { handle } = rig;
      opened.push(handle);
      const registry = __getOpenEpicRegistryForTests();
      await rig.announceEpoch();
      const tile = await rig.mountTile();
      const unobserve = handle.observeMountedBody?.(ARTIFACT, "spec");
      const authority = await rig.seed("saved");
      try {
        expect(handle.store.getState().permissionRole).toBe("owner");
        const oldAck = rig.captureBodyAcknowledger();
        if (delivery === "unsent") await rig.holdBodyTransport();
        await editBody(rig, " before");
        const shown = residentFragment(rig);
        const oldWriteCount = delivery === "unsent" ? 0 : 1;
        expect(rig.writes()).toHaveLength(oldWriteCount);
        if (delivery !== "unsent") {
          applyFirstWriteWithoutAcknowledging(rig, authority);
          expect(bodyText(authority)).toContain("before");
        }
        expect(registry.hasUnsyncedEdits(handle.epicId)).toBe(true);

        await rig.changePermission("editor", 2);
        const changed = handle.store.getState();
        expect(changed.permissionRole).toBe("editor");
        expect(changed.accessLost).toBe(false);
        expect(changed.displayedWriterByArtifactId[ARTIFACT]).toBe("writable");
        expect(changed.getArtifactBodyAvailability(ARTIFACT)).toBe("ready");
        expect(residentFragment(rig)).toBe(shown);
        expect(rig.subscriptionCount()).toBe(1);

        if (delivery === "unsent") await rig.continueBodyTransport();
        else await oldAck(authority);
        await editBody(rig, " after");
        for (const index of rig.writes().keys())
          await rig.applyAndAcknowledgeWrite(index, DOC_GUID, authority, EPOCH);
        expect(bodyText(authority)).toContain("saved before after");
        expect(registry.hasUnsyncedEdits(handle.epicId)).toBe(false);
      } finally {
        unobserve?.();
        tile.release();
        authority.destroy();
      }
    },
  );

  it("keeps the same editor body across an outage and saves its late typing on acknowledgement", async () => {
    const rig = rigUnderTest();
    await rig.announceEpoch();
    const tile = await rig.mountTile();

    const authority = await rig.seed("hello");
    const first = rig.handle.store.getState().getArtifactFragment(ARTIFACT);
    if (first === null) throw new Error("expected a materialized fragment");
    expect(first.toJSON()).toContain("hello");

    await rig.dropRoom();
    expect(rig.handle.store.getState().getArtifactFragment(ARTIFACT)).toBe(
      first,
    );
    expect(
      rig.handle.store.getState().getArtifactBodyAvailability(ARTIFACT),
    ).toBe("ready");

    await editBody(rig, " saved while the room was unavailable");
    expect(rig.handle.store.getState().getArtifactFragment(ARTIFACT)).toBe(
      first,
    );
    expect(first.toJSON()).toContain("saved while the room was unavailable");
    expect(rig.writes()).toHaveLength(0);
    expect(rig.handle.store.getState().isDirty).toBe(true);

    await rig.reseed(authority, DOC_GUID, EPOCH);

    const recovered = rig.handle.store.getState().getArtifactFragment(ARTIFACT);
    if (recovered === null) {
      throw new Error("expected the body to be resident again");
    }
    expect(recovered.toJSON()).toContain("hello");
    expect(recovered.toJSON()).toContain(
      "saved while the room was unavailable",
    );
    expect(rig.writes()).toHaveLength(1);
    expect(rig.handle.store.getState().isDirty).toBe(true);
    expect(rig.handle.isClean()).toBe(false);
    await rig.applyAndAcknowledgeWrite(0, DOC_GUID, authority, EPOCH);
    expect(
      authority.getXmlFragment(artifactBodyFragmentName(ARTIFACT)).toJSON(),
    ).toBe("<paragraph>hello saved while the room was unavailable</paragraph>");
    expect(rig.writes()).toHaveLength(1);
    expect(rig.handle.store.getState().isDirty).toBe(false);

    tile.release();
  });

  it("the recovered body keeps receiving live updates", async () => {
    // The observer-rebind proof. A re-materialize that installs once and then
    // goes silent is indistinguishable from case 1 above at a single
    // snapshot, and is exactly what the old `attachBodyObserver` early-return
    // produced: bound to a `Y.Doc` the tier had already destroyed, so a
    // second recovery's updates never reached main.
    const rig = rigUnderTest();
    await rig.announceEpoch();
    const tile = await rig.mountTile();

    await rig.seed("hello");
    await rig.dropRoom();
    const donor = await rig.seed("recovered");

    const beforeLedger = rig.handle.store.getState();
    const seeded = beforeLedger.getArtifactFragment(ARTIFACT)?.toJSON();
    expect(seeded).toContain("recovered");
    const beforeLedgerWrite = Y.encodeStateVector(donor);
    donor.getMap("commandLedger").set("committed-command", {
      outcome: { kind: "done" },
      atMs: 1000,
    });
    await rig.deliverRemoteEdit(donor, beforeLedgerWrite, DOC_GUID);

    const afterLedger = rig.handle.store.getState();
    expect(afterLedger.artifacts).toBe(beforeLedger.artifacts);
    expect(afterLedger.tree).toBe(beforeLedger.tree);
    expect(afterLedger.epic).toBe(beforeLedger.epic);
    expect(afterLedger.getArtifactFragment(ARTIFACT)?.toJSON()).toBe(seeded);

    const beforeEdit = Y.encodeStateVector(donor);
    const paragraph = donor
      .getXmlFragment(artifactBodyFragmentName(ARTIFACT))
      .get(0);
    if (!(paragraph instanceof Y.XmlElement)) {
      throw new Error("expected the seeded paragraph");
    }
    const text = paragraph.get(0);
    if (!(text instanceof Y.XmlText)) {
      throw new Error("expected the seeded paragraph text");
    }
    text.insert(text.length, " plus a live edit");
    await rig.deliverRemoteEdit(donor, beforeEdit, DOC_GUID);

    const fragment = rig.handle.store.getState().getArtifactFragment(ARTIFACT);
    if (fragment === null) throw new Error("expected a materialized fragment");
    expect(fragment.toJSON()).toContain("recovered");
    expect(fragment.toJSON()).toContain("plus a live edit");

    tile.release();
  });

  it("keeps the held body's seed and first receipt while a local edit waits through continuation", async () => {
    const rig = rigUnderTest();
    await rig.announceEpoch();
    const tile = await rig.mountTile();
    const authority = await rig.seed("base");
    const authorityBody = authority.getXmlFragment(
      artifactBodyFragmentName(ARTIFACT),
    );
    const fragment = rig.handle.store.getState().getArtifactFragment(ARTIFACT);
    if (fragment === null || fragment.doc === null) {
      throw new Error("expected the mounted body to be resident");
    }
    const localDoc = fragment.doc;
    const paragraph = fragment.get(0);
    if (!(paragraph instanceof Y.XmlElement)) {
      throw new Error("expected the mounted body paragraph");
    }
    const text = paragraph.get(0);
    if (!(text instanceof Y.XmlText)) {
      throw new Error("expected the mounted body paragraph text");
    }

    localDoc.transact(() => {
      text.insert(text.length, " first");
    });
    await rig.handle.flush();
    await rig.handle.flush();
    expect(rig.writes()).toHaveLength(1);
    expect(rig.writes().at(0)?.docGuid).toBe(DOC_GUID);
    expect(rig.writes().at(0)?.authorityEpoch).toBe(EPOCH);

    const subscriptionCount = rig.subscriptionCount();
    await rig.holdBodyTransport();
    localDoc.transact(() => {
      text.insert(text.length, " second");
    });
    await rig.handle.flush();
    await rig.handle.flush();
    expect(fragment.doc).toBe(localDoc);
    expect(rig.subscriptionCount()).toBe(subscriptionCount);
    expect(rig.writes()).toHaveLength(1);
    expect(rig.handle.store.getState().isDirty).toBe(true);

    await rig.continueBodyTransport();
    expect(fragment.doc).toBe(localDoc);
    expect(rig.subscriptionCount()).toBe(subscriptionCount);
    expect(rig.writes()).toHaveLength(1);

    await rig.applyAndAcknowledgeWrite(0, DOC_GUID, authority, EPOCH);
    expect(rig.handle.store.getState().isDirty).toBe(true);
    expect(rig.handle.isClean()).toBe(false);
    expect(rig.writes()).toHaveLength(2);
    expect(rig.writes().at(1)?.docGuid).toBe(DOC_GUID);
    expect(rig.writes().at(1)?.authorityEpoch).toBe(EPOCH);

    await rig.applyAndAcknowledgeWrite(1, DOC_GUID, authority, EPOCH);
    expect(JSON.stringify(authorityBody.toJSON())).toContain(
      "base first second",
    );
    expect(rig.handle.store.getState().isDirty).toBe(false);
    expect(rig.handle.isClean()).toBe(true);
    tile.release();
  });

  it("fences a late same-GUID ACK on discard and restores the lane for both holders", async () => {
    const rig = rigUnderTest();
    await rig.announceEpoch();
    const firstTile = await rig.mountTile();
    const secondTile = await rig.mountTile();
    const authority = await rig.seed("abcd");
    try {
      const oldAcknowledge = rig.captureBodyAcknowledger();
      await changeBodyText(rig, (text) =>
        text.insert(text.length, " old write"),
      );
      expect(rig.writes()).toHaveLength(1);
      applyFirstWriteWithoutAcknowledging(rig, authority);

      rig.handle.store.getState().discardUnsyncedEdits();
      await rig.handle.flush();
      await rig.handle.flush();
      expect(rig.closeCount()).toBe(1);
      expect(rig.subscriptionCount()).toBe(2);
      await rig.recoverBodyTransport();
      await rig.reseedFresh(authority);
      firstTile.release();
      expect(rig.subscriptionIsOpen()).toBe(true);

      await changeBodyText(rig, (text) => text.delete(0, 1));
      const second = rig.writes().at(1);
      if (second === undefined) throw new Error("expected the successor write");
      expect(second.docGuid).toBe(DOC_GUID);
      expect(Y.parseUpdateMeta(second.update).to.size).toBe(0);
      const oldCoverage = encodeDocStateVectorBase64(authority);
      await oldAcknowledge(authority);
      expect(rig.handle.store.getState().isDirty).toBe(true);
      const currentCoverage = await rig.applyAndAcknowledgeWrite(
        1,
        DOC_GUID,
        authority,
        EPOCH,
      );
      expect(currentCoverage).toBe(oldCoverage);
      expect(
        authority.getXmlFragment(artifactBodyFragmentName(ARTIFACT)).toJSON(),
      ).toContain("bcd old write");
      expect(rig.handle.store.getState().isDirty).toBe(false);

      rig.handle.store.getState().discardUnsyncedEdits();
      await rig.handle.flush();
      expect(rig.subscriptionCount()).toBe(2);
    } finally {
      firstTile.release();
      secondTile.release();
      authority.destroy();
    }
  });

  describe.each([
    ["editor", "owner"],
    ["owner", "editor"],
  ] as const)("a person who goes from %s to %s", (from, to) => {
    async function openAs(role: "owner" | "editor") {
      signIn();
      const rig = createRecoveryRig({ role, artifactRecords: [] });
      opened.push(rig.handle);
      await rig.announceEpoch();
      const tile = await rig.mountTile();
      const authority = await rig.seed("hello");
      return { rig, tile, authority, shown: residentFragment(rig) };
    }

    async function expectAllSaved(
      rig: RecoveryRig,
      authority: Y.Doc,
      text: string,
    ): Promise<void> {
      for (const index of rig.writes().keys())
        await rig.applyAndAcknowledgeWrite(index, DOC_GUID, authority, EPOCH);
      expect(
        authority.getXmlFragment(artifactBodyFragmentName(ARTIFACT)).toJSON(),
      ).toBe(`<paragraph>${text}</paragraph>`);
      expect(rig.handle.store.getState().isDirty).toBe(false);
    }

    it("goes on typing in the same document, and no letter is lost", async () => {
      const { rig, tile, authority, shown } = await openAs(from);
      await editBody(rig, " one");
      const letterOnItsWay = rig.holdNextBodyUpdate();
      await editBody(rig, " two");
      const letter = await letterOnItsWay;

      await rig.changePermission(to, 2);
      expectAdmission(await letter.deliver(), "worker-owned");
      await editBody(rig, " three");

      expect(rig.handle.store.getState().permissionRole).toBe(to);
      expect(residentFragment(rig)).toBe(shown);
      expect(rig.subscriptionCount()).toBe(1);
      expect(rig.subscriptionIsOpen()).toBe(true);
      await expectAllSaved(rig, authority, "hello one two three");
      tile.release();
      authority.destroy();
    });

    it("keeps what was typed while the connection was away during the change", async () => {
      const { rig, tile, authority, shown } = await openAs(from);
      await rig.disconnect();
      await editBody(rig, " offline");

      await rig.reconnectAs(to, 2);
      await rig.recoverBodyTransport();
      await rig.reseed(authority, DOC_GUID, EPOCH);

      expect(rig.handle.store.getState().permissionRole).toBe(to);
      expect(residentFragment(rig)).toBe(shown);
      expect(rig.subscriptionCount()).toBe(1);
      await expectAllSaved(rig, authority, "hello offline");
      tile.release();
      authority.destroy();
    });
  });

  it.each([
    { acknowledged: true, answered: true },
    { acknowledged: false, answered: true },
    { acknowledged: false, answered: false },
  ])(
    "goes on showing a refused task's document, read only, without opening the task again (last edit acknowledged: $acknowledged, host says it arrived: $answered)",
    async ({ acknowledged, answered }) => {
      signIn();
      const rig = rigUnderTest();
      await rig.announceEpoch();
      const tile = await rig.mountTile();
      const authority = await rig.seed("hello");
      await editBody(rig, " unsent");
      if (acknowledged)
        await rig.applyAndAcknowledgeWrite(0, DOC_GUID, authority, EPOCH);

      if (answered) rig.takeRecordQuestions();
      const kept = bodyDocument("hello unsent");
      await rig.serveKeptCopy(kept, EPOCH);
      if (!acknowledged && answered) {
        Y.applyUpdate(authority, rig.writes()[0].update);
        await rig.answerRecordQuestion(
          rig.recordQuestions().at(-1),
          new Map([[DOC_GUID, Y.snapshot(authority)]]),
        );
      }

      const state = rig.handle.store.getState();
      expect(state.poolTaskStatus).not.toBe("replace");
      expect(state.accessLost).toBe(false);
      expect(state.getArtifactBodyAvailability(ARTIFACT)).toBe("ready");
      expect(state.displayedWriterByArtifactId[ARTIFACT]).not.toBe("writable");
      // Where the host does not say that the last words arrived, they stand
      // there once more: nobody can write here, and none of them may be missing.
      expect(residentFragment(rig).toJSON()).toBe(
        acknowledged || answered
          ? "<paragraph>hello unsent</paragraph>"
          : "<paragraph>hello unsent unsent</paragraph>",
      );
      expect(rig.writes()).toHaveLength(1);
      tile.release();
      authority.destroy();
      kept.destroy();
    },
  );

  it("keeps a mounted unacknowledged edit local through an in-place authority reset to a kept copy", async () => {
    const rig = rigUnderTest();
    await rig.announceEpoch();
    const tile = await rig.mountTile();
    const live = await rig.seed("published");
    const kept = bodyDocument("published");
    try {
      await editBody(rig, " unsent");
      expect(rig.writes()).toHaveLength(1);
      expect(
        live.getXmlFragment(artifactBodyFragmentName(ARTIFACT)).toJSON(),
      ).toBe("<paragraph>published</paragraph>");
      await rig.disconnect();
      await rig.recoverRecords(RESTARTED_EPOCH, "authorityEpochChanged");
      expect(rig.subscriptionCount()).toBe(2);
      await rig.recoverBodyTransport();
      await rig.serveKeptCopy(kept, RESTARTED_EPOCH);

      const state = rig.handle.store.getState();
      expect(state.artifactRooms.readOnlyByArtifactId?.[ARTIFACT]).toBe(true);
      expect(state.getArtifactBodyAvailability(ARTIFACT)).toBe("ready");
      expect(residentFragment(rig).toJSON()).toContain("unsent");
      expect(rig.writes()).toHaveLength(1);
    } finally {
      tile.release();
      live.destroy();
      kept.destroy();
    }
  });

  it.each([1, 2])(
    "keeps the abandoned lane closed until a writable regrant at security epoch %s",
    async (securityEpoch) => {
      const rig = rigUnderTest();
      await rig.announceEpoch();
      const tile = await rig.mountTile();
      const authority = await rig.seed("abcd");
      try {
        const oldAcknowledge = rig.captureBodyAcknowledger();
        await changeBodyText(rig, (text) =>
          text.insert(text.length, " old write"),
        );
        expect(rig.writes()).toHaveLength(1);
        applyFirstWriteWithoutAcknowledging(rig, authority);

        await rig.changePermission(null, securityEpoch);
        expect(rig.subscriptionIsOpen()).toBe(false);
        expect(rig.subscriptionCount()).toBe(1);
        rig.handle.store.getState().retryArtifactBody(ARTIFACT);
        await rig.handle.flush();
        await rig.restatePermission(null, securityEpoch);
        expect(rig.subscriptionCount()).toBe(1);
        expect(rig.writes()).toHaveLength(1);

        if (securityEpoch === 1)
          await rig.changePermission("editor", securityEpoch);
        else await rig.restatePermission("editor", securityEpoch);
        expect(rig.subscriptionCount()).toBe(2);
        await rig.recoverBodyTransport();
        await rig.reseedFresh(authority);
        await changeBodyText(rig, (text) => text.delete(0, 1));
        expect(rig.writes()).toHaveLength(2);
        const successor = rig.writes().at(1);
        if (successor === undefined)
          throw new Error("expected the successor write");
        expect(Y.parseUpdateMeta(successor.update).to.size).toBe(0);
        await oldAcknowledge(authority);
        expect(rig.handle.store.getState().isDirty).toBe(true);
        await rig.applyAndAcknowledgeWrite(1, DOC_GUID, authority, EPOCH);
        expect(rig.handle.store.getState().isDirty).toBe(false);
      } finally {
        tile.release();
        authority.destroy();
      }
    },
  );

  describe("while only the records lane is reconnecting", () => {
    const enqueueTitle = (rig: RecoveryRig, title: string) =>
      rig.handle.store.getState().enqueueWriteCommand({
        kind: "update-epic-title",
        title,
        updatedAt: 1,
      });

    async function typeWhileRecordsReconnect(rig: RecoveryRig) {
      await rig.announceEpoch();
      const tile = await rig.mountTile();
      const authority = await rig.seed("abcd");
      await rig.reconnectRecords();
      await changeBodyText(rig, (text) => text.insert(text.length, " local"));
      expect(bodyText(residentBodyDoc(rig))).toContain("abcd local");
      expect(rig.writes()).toHaveLength(0);
      const commandId = await enqueueTitle(rig, "before records");
      expect(commandId).not.toBeNull();
      await rig.handle.flush();
      expect(rig.sentCommandIds).toEqual([]);
      return { tile, authority, commandId };
    }

    it("holds local words and a task rename until fresh records, then delivers both", async () => {
      const rig = rigUnderTest();
      const { tile, authority, commandId } =
        await typeWhileRecordsReconnect(rig);
      try {
        await rig.deliverRecords("cold");
        expect(rig.handle.store.getState().permissionRole).toBe("editor");
        expect(rig.sentCommandIds).toEqual([commandId]);
        expect(rig.writes()).toHaveLength(1);
        await rig.applyAndAcknowledgeWrite(0, DOC_GUID, authority, EPOCH);
        expect(bodyText(authority)).toContain("abcd local");
        expect(rig.handle.store.getState().isDirty).toBe(false);
      } finally {
        tile.release();
        authority.destroy();
      }
    });

    it("still discards the unsent words when the role is explicitly revoked", async () => {
      const rig = rigUnderTest();
      const { tile, authority } = await typeWhileRecordsReconnect(rig);
      try {
        await rig.changePermission(null, 1);
        await rig.deliverRecords("cold");
        expect(rig.subscriptionIsOpen()).toBe(false);
        expect(rig.handle.store.getState()).toMatchObject({
          permissionRole: null,
          accessLost: true,
        });
        expect(rig.writes()).toHaveLength(0);
        expect(await enqueueTitle(rig, "revoked")).toBeNull();

        await rig.changePermission("editor", 1);
        await rig.recoverBodyTransport();
        await rig.reseedFresh(authority);
        expect(rig.handle.store.getState().permissionRole).toBe("editor");
        expect(bodyText(residentBodyDoc(rig))).toBe(bodyText(authority));
        expect(rig.writes()).toHaveLength(0);
        expect(rig.sentCommandIds).toEqual([]);
      } finally {
        tile.release();
        authority.destroy();
      }
    });
  });

  it("does not reopen a held lane when discard clears only queued writes", async () => {
    const rig = rigUnderTest();
    await rig.announceEpoch();
    const tile = await rig.mountTile();
    const authority = await rig.seed("base");
    try {
      await rig.holdBodyTransport();
      await changeBodyText(rig, (text) => text.insert(text.length, " queued"));
      expect(rig.writes()).toHaveLength(0);
      expect(rig.handle.store.getState().isDirty).toBe(true);
      rig.handle.store.getState().discardUnsyncedEdits();
      await rig.handle.flush();
      await rig.continueBodyTransport();
      expect(rig.subscriptionCount()).toBe(1);
      expect(rig.closeCount()).toBe(0);
      expect(rig.writes()).toHaveLength(0);
      expect(rig.handle.store.getState().isDirty).toBe(false);
    } finally {
      tile.release();
      authority.destroy();
    }
  });

  it("keeps a delete-only replay dirty until the matching second coverage ack", async () => {
    const rig = rigUnderTest();
    await rig.announceEpoch();
    const tile = await rig.mountTile();
    const authority = new Y.Doc();
    const authorityBody = authority.getXmlFragment(
      artifactBodyFragmentName(ARTIFACT),
    );
    const firstParagraph = new Y.XmlElement("paragraph");
    firstParagraph.insert(0, [new Y.XmlText("first")]);
    const secondParagraph = new Y.XmlElement("paragraph");
    secondParagraph.insert(0, [new Y.XmlText("second")]);
    authorityBody.insert(0, [firstParagraph, secondParagraph]);
    await rig.reseed(authority, DOC_GUID, EPOCH);

    const fragment = rig.handle.store.getState().getArtifactFragment(ARTIFACT);
    if (fragment === null || fragment.doc === null) {
      throw new Error("expected the mounted body to be resident");
    }
    const localDoc = fragment.doc;
    const seededVector = Y.encodeStateVector(authority);
    const seededVectorBase64 = encodeDocStateVectorBase64(authority);
    localDoc.transact(() => {
      fragment.delete(0, 1);
    });
    await rig.handle.flush();
    await rig.handle.flush();
    expect(rig.writes()).toHaveLength(1);
    expect(Y.encodeStateVector(localDoc)).toEqual(seededVector);
    expect(rig.handle.store.getState().isDirty).toBe(true);

    localDoc.transact(() => {
      fragment.delete(0, 1);
    });
    await rig.handle.flush();
    await rig.handle.flush();
    expect(rig.writes()).toHaveLength(1);
    expect(Y.encodeStateVector(localDoc)).toEqual(seededVector);

    const firstWrite = rig.writes().at(0);
    if (firstWrite === undefined) {
      throw new Error("expected the first delete-only write");
    }
    const firstAckVector = await rig.applyAndAcknowledgeWrite(
      0,
      DOC_GUID,
      authority,
      EPOCH,
    );
    expect(firstAckVector).toBe(encodeDocStateVectorBase64(authority));
    expect(firstAckVector).toBe(seededVectorBase64);
    expect(rig.handle.store.getState().isDirty).toBe(true);
    expect(rig.handle.isClean()).toBe(false);
    expect(rig.writes()).toHaveLength(2);
    const secondWrite = rig.writes().at(1);
    if (secondWrite === undefined) {
      throw new Error("expected the second delete-only write");
    }
    expect(secondWrite.update).not.toEqual(firstWrite.update);
    expect(Y.encodeStateVector(authority)).toEqual(seededVector);

    const secondAckVector = await rig.applyAndAcknowledgeWrite(
      1,
      DOC_GUID,
      authority,
      EPOCH,
    );
    expect(secondAckVector).toBe(firstAckVector);
    expect(Y.encodeStateVector(authority)).toEqual(seededVector);
    expect(authorityBody.toJSON()).toBe("");
    expect(rig.handle.store.getState().isDirty).toBe(false);
    expect(rig.handle.isClean()).toBe(true);
    tile.release();
  });

  it("retains an outage edit until a compatible seed, sends it once, and clears dirty only on covering ack", async () => {
    const rig = rigUnderTest();
    await rig.announceEpoch();
    const tile = await rig.mountTile();

    const authority = await rig.seed("base");
    const fragment = rig.handle.store.getState().getArtifactFragment(ARTIFACT);
    if (fragment === null || fragment.doc === null) {
      throw new Error("expected the mounted body to be resident");
    }

    await rig.disconnect();
    const localDoc = fragment.doc;
    const paragraph = fragment.get(0);
    if (!(paragraph instanceof Y.XmlElement)) {
      throw new Error("expected the mounted body paragraph");
    }
    const text = paragraph.get(0);
    if (!(text instanceof Y.XmlText)) {
      throw new Error("expected the mounted body paragraph text");
    }
    localDoc.transact(() => {
      text.insert(text.length, " typed while reconnecting");
    });
    await rig.handle.flush();
    await rig.handle.flush();

    // Records may reconnect before artifact.subscribe has seeded this body.
    await rig.recoverRecords(EPOCH, "cold");
    expect(rig.handle.store.getState().isDirty).toBe(true);
    expect(rig.handle.isClean()).toBe(false);
    expect(rig.writes()).toHaveLength(0);

    await rig.recoverBodyTransport();
    expect(rig.writes()).toHaveLength(0);
    await rig.reseed(authority, DOC_GUID, EPOCH);

    expect(rig.writes()).toHaveLength(1);
    expect(rig.writes()[0]?.docGuid).toBe(DOC_GUID);
    await rig.applyAndAcknowledgeWrite(0, DOC_GUID, authority, EPOCH);

    const authorityBody = authority.getXmlFragment(
      artifactBodyFragmentName(ARTIFACT),
    );
    expect(authorityBody.toJSON()).toContain("typed while reconnecting");
    expect(rig.writes()).toHaveLength(1);
    expect(rig.handle.store.getState().isDirty).toBe(false);
    expect(rig.handle.isClean()).toBe(true);

    tile.release();
  });

  it("replays an outage edit as a new update after a same-visible-base seed replaces its Y.Doc", async () => {
    const rig = rigUnderTest();
    await rig.announceEpoch();
    const tile = await rig.mountTile();

    const oldAuthority = await rig.seed("base");
    const fragment = rig.handle.store.getState().getArtifactFragment(ARTIFACT);
    const localDoc = fragment?.doc;
    if (fragment === null || fragment.doc === null || localDoc === null) {
      throw new Error("expected the mounted body to be resident");
    }

    await rig.disconnect();
    if (localDoc === undefined) {
      throw new Error("expected the mounted body document to be resident");
    }
    const localParagraph = fragment.get(0);
    if (!(localParagraph instanceof Y.XmlElement)) {
      throw new Error("expected the mounted body paragraph");
    }
    const localText = localParagraph.get(0);
    if (!(localText instanceof Y.XmlText)) {
      throw new Error("expected the mounted body paragraph text");
    }
    localDoc.transact(() => {
      localText.insert(localText.length, " typed while reconnecting");
    });
    await rig.handle.flush();
    await rig.handle.flush();
    expect(rig.handle.store.getState().isDirty).toBe(true);
    expect(rig.handle.isClean()).toBe(false);

    const oldGenerationBytes = Y.encodeStateAsUpdate(
      localDoc,
      Y.encodeStateVector(oldAuthority),
    );
    const writesBeforeEpochChange = rig.writes().length;
    const subscriptionsBeforeEpochChange = rig.subscriptionCount();
    await rig.recoverRecords(RESTARTED_EPOCH, "authorityEpochChanged");
    expect(rig.subscriptionCount()).toBe(subscriptionsBeforeEpochChange + 1);
    expect(rig.writes()).toHaveLength(writesBeforeEpochChange);
    await rig.recoverBodyTransport();
    const replacementAuthority = new Y.Doc();
    const replacementParagraph = new Y.XmlElement("paragraph");
    replacementParagraph.insert(0, [new Y.XmlText("base")]);
    replacementAuthority
      .getXmlFragment(artifactBodyFragmentName(ARTIFACT))
      .insert(0, [replacementParagraph]);
    expect(replacementAuthority.clientID).not.toBe(oldAuthority.clientID);
    const writesBeforeReplacementSeed = rig.writes().length;
    await rig.reseed(replacementAuthority, "guid-2", RESTARTED_EPOCH);

    const replayedWrites = rig.writes().slice(writesBeforeReplacementSeed);
    expect(replayedWrites).toHaveLength(1);
    const replayed = replayedWrites.at(0);
    if (replayed === undefined)
      throw new Error("expected a replayed body update");
    expect(replayed.docGuid).toBe("guid-2");
    expect(replayed.authorityEpoch).toBe(RESTARTED_EPOCH);
    expect(replayed.update).not.toEqual(oldGenerationBytes);
    expect(rig.handle.store.getState().isDirty).toBe(true);
    expect(rig.handle.isClean()).toBe(false);

    expect(
      replacementAuthority
        .getXmlFragment(artifactBodyFragmentName(ARTIFACT))
        .toJSON(),
    ).not.toContain("typed while reconnecting");
    await rig.applyAndAcknowledgeWrite(
      0,
      "guid-2",
      replacementAuthority,
      RESTARTED_EPOCH,
    );
    expect(
      replacementAuthority
        .getXmlFragment(artifactBodyFragmentName(ARTIFACT))
        .toJSON(),
    ).toContain("typed while reconnecting");
    expect(rig.handle.store.getState().isDirty).toBe(false);
    expect(rig.handle.isClean()).toBe(true);

    tile.release();
  });

  it.each([
    { keys: "XY", peer: true, archive: false },
    { keys: "XYZ", peer: false, archive: false },
    { keys: "XYZ", peer: true, archive: true },
    { keys: "XY", peer: false, archive: true },
  ])(
    "replays consecutive old-grant keys $keys on a same-GUID regrant (peer=$peer, archive=$archive)",
    async ({ keys, peer, archive }) => {
      const rig = rigUnderTest();
      await rig.announceEpoch();
      const tile = await rig.mountTile();
      const authority = await rig.seed("base");
      const old = residentFragment(rig);
      const workerArchiveA = archive
        ? (await runWorkerOnlyBodyUpdate(rig, "A", 0)).request
        : undefined;
      const before = rig.writes().length;
      expect(before).toBe(archive ? 1 : 0);
      const authorityBody = authority.getXmlFragment(
        artifactBodyFragmentName(ARTIFACT),
      );
      if (peer) firstBodyText(authorityBody).insert(0, "peer ");
      const intermediate = archive ? rig.holdNextBodyMaterialize() : null;
      await rotateThroughIntermediateBody(rig, intermediate);
      // The worker grants the re-seeded body before its peer update reaches the old editor.
      const delayed: (() => void)[] = [];
      const applyDocUpdate = rig.handle.body.applyDocUpdate.bind(
        rig.handle.body,
      );
      const inbound = vi
        .spyOn(rig.handle.body, "applyDocUpdate")
        .mockImplementation((...args) => {
          delayed.push(() => applyDocUpdate(...args));
        });
      const pending = rig.holdNextBodyMaterialize();
      await rig.reseedFresh(authority);
      const materialize = await pending;
      const grant = await materialize.runWorker();
      await (await intermediate)?.deliver();
      expect(grant.docGuid).toBe(DOC_GUID);
      expectOptionalMaterializedWorkerSource(
        grant,
        workerArchiveA,
        "<paragraph>base</paragraph>",
        "<paragraph>baseA</paragraph>",
      );
      expect(old.toJSON()).toBe(
        archive
          ? "<paragraph>baseA</paragraph>"
          : "<paragraph>base</paragraph>",
      );
      const frames: Uint8Array[] = [];
      for (const key of keys) {
        expect(residentFragment(rig)).toBe(old);
        const pendingUpdate = rig.holdNextBodyUpdate();
        await editBody(rig, key);
        const call = await pendingUpdate;
        frames.push(call.request.update);
        expect(
          grant.sources?.some(
            (source) =>
              source.sourceAttachment === call.request.attachment &&
              source.includedLocalSequence === call.request.localSequence,
          ) ?? false,
        ).toBe(false);
        expect(call.request.attachment).not.toBe(grant.attachment);
        expectAdmission(await call.deliver(), "refused");
      }
      const expected = `<paragraph>${peer ? "peer " : ""}base${archive ? "A" : ""}${keys}</paragraph>`;
      const current = rig.holdNextBodyUpdate();
      await materialize.deliver();
      const replay = await current;
      expect(replay.request.attachment).toBe(grant.attachment);
      expectAdmission(await replay.deliver(), "worker-owned");
      inbound.mockRestore();
      for (const deliver of delayed) deliver();
      expect(rig.writes()).toHaveLength(before + 1);
      expect(rig.handle.store.getState().isDirty).toBe(true);
      expect.soft(residentFragment(rig).toJSON()).toBe(expected);
      await rig.applyAndAcknowledgeWrite(before, DOC_GUID, authority, EPOCH);
      expect(authorityBody.toJSON()).toBe(expected);
      const saved = Y.snapshot(authority);
      for (const frame of frames)
        expect(Y.snapshotContainsUpdate(saved, frame)).toBe(true);
      expect(rig.handle.isClean()).toBe(true);
      tile.release();
    },
  );

  it("keeps A's cut on C when a late zero-byte B completion is superseded", async () => {
    const rig = rigUnderTest();
    await rig.announceEpoch();
    const tile = await rig.mountTile();
    await rig.seed("base");
    await rig.disconnect();
    await editBody(rig, " owed-A");
    const aRequest = rig.bodyUpdateRequests().at(-1);
    if (aRequest === undefined)
      throw new Error("expected A's renderer-owned update");
    expect(rig.handle.store.getState().isDirty).toBe(true);
    expect(rig.writes()).toHaveLength(0);
    const aSnapshot = residentBodyDoc(rig);

    await rig.recoverRecords(RESTARTED_EPOCH, "authorityEpochChanged");
    await rig.recoverBodyTransport();
    const bCallReady = rig.holdNextBodyUpdate();
    await rig.reseed(aSnapshot, "guid-b", RESTARTED_EPOCH);
    const bCall = await bCallReady;
    const bCompletion = completionOf(bCall.request);
    expect(bCall.request.update).toHaveLength(0);
    expect(bCompletion.placement.kind).toBe("equal");
    expect(bCompletion.rendererSequences).toContain(aRequest.localSequence);
    expect(bCompletion.target.docGuid).toBe("guid-b");

    const cAuthority = bodyDocument("base");
    const cCallReady = rig.holdNextBodyUpdate();
    await rig.reseed(cAuthority, "guid-c", RESTARTED_EPOCH);
    const cCall = await cCallReady;
    const cCompletion = completionOf(cCall.request);
    expect(cCompletion.placement.kind).toBe("write");
    expect(cCompletion.target.docGuid).toBe("guid-c");
    expect(cCompletion.target.attachment).not.toBe(
      bCompletion.target.attachment,
    );
    expect(cCompletion.rendererSequences).toContain(aRequest.localSequence);

    expectAdmission(await cCall.deliver(), "worker-owned");
    expect(rig.writes()).toHaveLength(1);
    expect(rig.writes()[0]?.docGuid).toBe("guid-c");
    expect(rig.handle.store.getState().isDirty).toBe(true);

    // B's equality proof is admitted only after C owns the current target.
    expectAdmission(await bCall.deliver(), "refused");
    await rig.handle.flush();
    await rig.handle.flush();
    expect(rig.handle.store.getState().isDirty).toBe(true);

    await rig.applyAndAcknowledgeWrite(
      writeIndexFor(rig, "guid-c"),
      "guid-c",
      cAuthority,
      RESTARTED_EPOCH,
    );
    expect(bodyText(cAuthority).split("owed-A")).toHaveLength(2);
    expect(rig.handle.store.getState().isDirty).toBe(false);
    tile.release();
  });

  it("replays B's nonzero cut and later B edit on C in authored order", async () => {
    const rig = rigUnderTest();
    await rig.announceEpoch();
    const tile = await rig.mountTile();
    await rig.seed("base");
    await rig.disconnect();
    await editBody(rig, " owed-A");
    const aRequest = rig.bodyUpdateRequests().at(-1);
    if (aRequest === undefined)
      throw new Error("expected A's renderer-owned update");
    await rig.recoverRecords(RESTARTED_EPOCH, "authorityEpochChanged");
    await rig.recoverBodyTransport();

    const bAuthority = bodyDocument("base");
    const bCallReady = rig.holdNextBodyUpdate();
    await rig.reseed(bAuthority, "guid-b", RESTARTED_EPOCH);
    const bCall = await bCallReady;
    const bCompletion = completionOf(bCall.request);
    expect(bCall.request.update.byteLength).toBeGreaterThan(0);
    expect(bCompletion.placement.kind).toBe("write");
    expect(bCompletion.rendererSequences).toContain(aRequest.localSequence);
    expect(bCompletion.target.docGuid).toBe("guid-b");
    expectAdmission(await bCall.runWorker(), "worker-owned");

    await editBody(rig, " edit-B");
    const bEditRequest = rig.bodyUpdateRequests().at(-1);
    if (bEditRequest === undefined)
      throw new Error("expected B's renderer-owned update");
    expect(rig.writes().some((write) => write.docGuid === "guid-b")).toBe(true);
    expect(rig.handle.store.getState().isDirty).toBe(true);

    const cAuthority = bodyDocument("base");
    const cCallReady = rig.holdNextBodyUpdate();
    await rig.reseed(cAuthority, "guid-c", RESTARTED_EPOCH);
    const cCall = await cCallReady;
    const cCompletion = completionOf(cCall.request);
    expect(cCompletion.placement.kind).toBe("write");
    expect(cCompletion.target.docGuid).toBe("guid-c");
    expect(cCompletion.target.attachment).not.toBe(
      bCompletion.target.attachment,
    );
    expect(cCompletion.rendererSequences).toEqual(
      expect.arrayContaining([
        aRequest.localSequence,
        bEditRequest.localSequence,
      ]),
    );
    expectAdmission(await cCall.deliver(), "worker-owned");

    // The old B completion and its host ACK arrive after C is installed. They
    // cannot retire C's copy of either local edit.
    expectAdmission(await bCall.deliver(), "worker-owned");
    const bWriteIndexes = rig
      .writes()
      .flatMap((write, index) => (write.docGuid === "guid-b" ? [index] : []));
    expect(bWriteIndexes.length).toBeGreaterThan(0);
    for (const index of bWriteIndexes) {
      await rig.applyAndAcknowledgeWrite(
        index,
        "guid-b",
        bAuthority,
        RESTARTED_EPOCH,
      );
    }
    expect(rig.handle.store.getState().isDirty).toBe(true);

    await rig.applyAndAcknowledgeWrite(
      writeIndexFor(rig, "guid-c"),
      "guid-c",
      cAuthority,
      RESTARTED_EPOCH,
    );
    expect(bodyText(cAuthority)).toContain("base owed-A edit-B");
    expect(rig.handle.store.getState().isDirty).toBe(false);
    tile.release();
  });

  describe("while the app asks which held edits arrived", () => {
    /** " one" is saved but not acknowledged, and the host rebuilds the body. */
    async function askAfterMove(rig: RecoveryRig) {
      rig.takeRecordQuestions();
      await rig.announceEpoch();
      const tile = await rig.mountTile();
      const typedIn = await rig.seed("base");
      await editBody(rig, " one");
      Y.applyUpdate(typedIn, rig.writes()[0].update);
      const rebuilt = bodyDocument("base one");
      await rig.reseed(rebuilt, "guid-2", EPOCH);
      return {
        tile,
        rebuilt,
        records: new Map([[DOC_GUID, Y.snapshot(typedIn)]]),
      };
    }

    const shown = (rig: RecoveryRig) => residentFragment(rig).toJSON();
    const unsaved = (rig: RecoveryRig) => rig.handle.store.getState().isDirty;

    it("shows what the person types at once and sends each word once, through two lost connections", async () => {
      const rig = rigUnderTest();
      const { tile, rebuilt, records } = await askAfterMove(rig);
      expect(rig.recordQuestions()).toHaveLength(1);
      expect(rig.recordQuestions()[0].sessions).toEqual([DOC_GUID]);

      let text = "base one";
      for (const word of [" two", " three"]) {
        await rig.disconnect();
        text += word;
        await editBody(rig, word);
        expect(shown(rig)).toBe(`<paragraph>${text}</paragraph>`);
        expect(unsaved(rig)).toBe(true);
        await rig.recoverRecords(EPOCH, "cold");
        await rig.recoverBodyTransport();
        await rig.reseed(rebuilt, "guid-2", EPOCH);
        expect(shown(rig)).toBe(`<paragraph>${text}</paragraph>`);
      }
      text += " four";
      await editBody(rig, " four");
      expect(shown(rig)).toBe(`<paragraph>${text}</paragraph>`);
      expect(
        rig.writes().filter(({ docGuid }) => docGuid === "guid-2"),
      ).toEqual([]);

      await rig.answerRecordQuestion(rig.recordQuestions().at(-1), records);
      expect(shown(rig)).toBe(`<paragraph>${text}</paragraph>`);
      expect(unsaved(rig)).toBe(true);
      for (const { docGuid, update } of rig.writes())
        if (docGuid === "guid-2") Y.applyUpdate(rebuilt, update);
      expect(
        rebuilt.getXmlFragment(artifactBodyFragmentName(ARTIFACT)).toJSON(),
      ).toBe(`<paragraph>${text}</paragraph>`);
      await rig.applyAndAcknowledgeWrite(
        writeIndexFor(rig, "guid-2"),
        "guid-2",
        rebuilt,
        EPOCH,
      );
      expect(unsaved(rig)).toBe(false);
      tile.release();
    });

    it("places the edits in the next document when the host moves on meanwhile", async () => {
      const rig = rigUnderTest();
      const { tile, records } = await askAfterMove(rig);
      await rig.disconnect();
      await editBody(rig, " two");
      await rig.recoverRecords(EPOCH, "cold");
      await rig.recoverBodyTransport();
      const next = bodyDocument("base one");
      await rig.reseed(next, "guid-3", EPOCH);
      const question = rig.recordQuestions().at(-1);
      expect(question?.docGuid).toBe("guid-3");
      await rig.answerRecordQuestion(question, records);
      expect(shown(rig)).toBe("<paragraph>base one two</paragraph>");
      expect(rig.writes().some(({ docGuid }) => docGuid === "guid-2")).toBe(
        false,
      );
      tile.release();
    });

    it("asks again when a held connection continues", async () => {
      const rig = rigUnderTest();
      const { tile, records } = await askAfterMove(rig);
      await rig.holdBodyTransport();
      await editBody(rig, " two");
      expect(shown(rig)).toBe("<paragraph>base one two</paragraph>");
      await rig.continueBodyTransport();
      await rig.answerRecordQuestion(rig.recordQuestions().at(-1), records);
      expect(shown(rig)).toBe("<paragraph>base one two</paragraph>");
      tile.release();
    });

    it("waits for a host that takes 20 seconds to answer", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const rig = rigUnderTest();
      const { tile, records } = await askAfterMove(rig);
      await vi.advanceTimersByTimeAsync(20_000);
      await editBody(rig, " two");
      expect(shown(rig)).toBe("<paragraph>base one two</paragraph>");
      await rig.answerRecordQuestion(rig.recordQuestions().at(-1), records);
      expect(shown(rig)).toBe("<paragraph>base one two</paragraph>");
      tile.release();
    });

    const SAVED_VERSION = 7;

    /**
     * " word" is deleted, but that did not reach the host before it rebuilt the
     * body. `changes` is what the host then takes in while the app waits.
     */
    async function askAboutDeletion(rig: RecoveryRig) {
      rig.takeRecordQuestions();
      await rig.announceEpoch();
      const tile = await rig.mountTile();
      const typedIn = await rig.seedSaved("base word", SAVED_VERSION);
      await changeBodyText(rig, (text) => text.delete(4, 5));
      const missing = new Map([[DOC_GUID, Y.snapshot(typedIn)]]);
      Y.applyUpdate(typedIn, rig.writes()[0].update);
      const taken = new Map([[DOC_GUID, Y.snapshot(typedIn)]]);

      const host = bodyDocument("base word");
      await rig.reseed(host, "guid-2", EPOCH);
      const body = host.getXmlFragment(artifactBodyFragmentName(ARTIFACT));
      const change = async (edit: (text: Y.XmlText) => void) => {
        const before = Y.encodeStateVector(host);
        edit(firstBodyText(body));
        await rig.deliverRemoteEdit(host, before, "guid-2");
      };
      /** What the host has once it took in what the app placed. */
      const settled = () => {
        for (const { docGuid, update } of rig.writes())
          if (docGuid === "guid-2") Y.applyUpdate(host, update);
        return body.toJSON();
      };
      return { tile, missing, taken, change, settled };
    }

    it("leaves a word someone put back when the deletion arrived while the app asked", async () => {
      const rig = rigUnderTest();
      const { tile, missing, taken, change, settled } =
        await askAboutDeletion(rig);
      // Another host's version, which has the deletion, is merged in.
      await change((text) => text.delete(4, 5));
      await change((text) => text.insert(4, " word"));
      await change((text) => text.insert(text.length, " theirs"));
      expect(shown(rig)).toBe("<paragraph>base</paragraph>");

      await rig.answerRecordQuestion(rig.recordQuestions().at(-1), missing);
      expect(rig.recordQuestions()).toHaveLength(2);
      expect(shown(rig)).toBe("<paragraph>base</paragraph>");
      await rig.answerRecordQuestion(rig.recordQuestions().at(-1), taken);

      expect(shown(rig)).toBe("<paragraph>base word theirs</paragraph>");
      expect(settled()).toBe("<paragraph>base word theirs</paragraph>");
      tile.release();
    });

    it("deletes the word when the host says that nothing arrived", async () => {
      const rig = rigUnderTest();
      const { tile, settled } = await askAboutDeletion(rig);
      const question = rig.recordQuestions().at(-1);
      expect(question?.heldSince).toBe(SAVED_VERSION);
      await rig.answerRecordQuestion(question, "nothing");

      expect(shown(rig)).toBe("<paragraph>base</paragraph>");
      expect(settled()).toBe("<paragraph>base</paragraph>");
      tile.release();
    });

    it("leaves a word someone put back when that came after the host said that nothing arrived", async () => {
      const rig = rigUnderTest();
      const { tile, taken, change, settled } = await askAboutDeletion(rig);
      const question = rig.recordQuestions().at(-1);
      await change((text) => text.delete(4, 5));
      await change((text) => text.insert(4, " word"));
      await rig.answerRecordQuestion(question, "nothing");
      expect(rig.recordQuestions()).toHaveLength(2);
      await rig.answerRecordQuestion(rig.recordQuestions().at(-1), taken);

      expect(shown(rig)).toBe("<paragraph>base word</paragraph>");
      expect(settled()).toBe("<paragraph>base word</paragraph>");
      tile.release();
    });

    it("leaves a word someone put back when it was deleted in the old copy while the new one was on its way", async () => {
      const rig = rigUnderTest();
      rig.takeRecordQuestions();
      await rig.announceEpoch();
      const tile = await rig.mountTile();
      await rig.seedSaved("base word nearby", SAVED_VERSION);
      // The new copy has the word as someone else typed it again. The person
      // still sees the old one, and deletes the word they see. The deletion and
      // the new copy cross on their way to and from the worker.
      const loading = rig.holdNextBodyMaterialize();
      const host = bodyDocument("base word");
      await rig.reseedSaved(host, "guid-2", SAVED_VERSION + 1);
      const copy = await loading;
      await copy.runWorker();
      const versions: (number | undefined)[] = [];
      rig.handle.observeBodyCuts?.((event) => {
        if (event.kind === "owed") versions.push(cutKnownSeq(event.cut));
      });
      const sending = rig.holdNextBodyUpdate();
      await changeBodyText(rig, (text) => text.delete(4, 5));
      const deletion = await sending;
      await copy.deliver();
      await rig.handle.flush();
      const question = rig.recordQuestions().at(-1);
      expect(question).toBeDefined();
      expect(question?.heldSince).toBeUndefined();
      await rig.answerRecordQuestion(question, new Map());
      await deletion.deliver().catch(() => undefined);
      await rig.handle.flush();

      expect(shown(rig)).toBe("<paragraph>base word</paragraph>");
      // The window knew the new copy's version, but did not show its text.
      expect(versions).toEqual([undefined]);
      tile.release();
    });

    it("still deletes the word when others only typed while the app asked", async () => {
      const rig = rigUnderTest();
      const { tile, missing, change, settled } = await askAboutDeletion(rig);
      await change((text) => text.insert(text.length, " theirs"));
      await rig.answerRecordQuestion(rig.recordQuestions().at(-1), missing);
      await rig.answerRecordQuestion(rig.recordQuestions().at(-1), missing);

      expect(shown(rig)).toBe("<paragraph>base theirs</paragraph>");
      expect(settled()).toBe("<paragraph>base theirs</paragraph>");
      tile.release();
    });

    it.each(["missing", "nothing"] as const)(
      "asks for no longer than a minute when others never pause, and then repeats no deletion (%s)",
      async (said) => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const rig = rigUnderTest();
        const { tile, missing, change, settled } = await askAboutDeletion(rig);
        const answer = said === "nothing" ? said : missing;
        let seconds = 0;
        while (shown(rig) === "<paragraph>base</paragraph>" && seconds < 120) {
          await change((text) => text.insert(text.length, "."));
          await rig.answerRecordQuestion(rig.recordQuestions().at(-1), answer);
          await vi.advanceTimersByTimeAsync(10_000);
          seconds += 10;
        }

        expect(seconds).toBe(60);
        expect(shown(rig)).toBe("<paragraph>base word......</paragraph>");
        expect(settled()).toBe("<paragraph>base word......</paragraph>");
        tile.release();
      },
    );

    it("opens a page that shows nothing yet after five seconds, also when others never pause", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const rig = rigUnderTest();
      rig.takeRecordQuestions();
      await rig.announceEpoch();
      const tile = await rig.mountTile();
      // " one" was typed before the app was closed, in the host's last document.
      const typedIn = bodyDocument("base");
      const basis = Y.encodeStateAsUpdate(typedIn);
      const missing = new Map([[DOC_GUID, Y.snapshot(typedIn)]]);
      const before = Y.encodeStateVector(typedIn);
      appendText(
        typedIn.getXmlFragment(artifactBodyFragmentName(ARTIFACT)),
        " one",
      );
      rig.handle.restoreHeldBodyEdits?.(
        ARTIFACT,
        [
          {
            source: { attachment: "closed-app", docGuid: DOC_GUID },
            basis: { update: basis, previous: null, restored: true },
            update: Y.encodeStateAsUpdate(typedIn, before),
          },
        ],
        HELD_BODY_RESTORE_HOLD_MS,
      );
      const host = bodyDocument("base");
      await rig.reseed(host, "guid-2", EPOCH);

      let seconds = 0;
      const page = () =>
        rig.handle.store.getState().getArtifactFragment(ARTIFACT);
      for (; page() === null && seconds < 20; seconds += 1) {
        const last = Y.encodeStateVector(host);
        appendText(
          host.getXmlFragment(artifactBodyFragmentName(ARTIFACT)),
          ".",
        );
        await rig.deliverRemoteEdit(host, last, "guid-2");
        await rig.answerRecordQuestion(rig.recordQuestions().at(-1), missing);
        await vi.advanceTimersByTimeAsync(1000);
      }

      expect(seconds).toBe(5);
      expect(shown(rig)).toContain("base");
      expect(shown(rig)).toContain(" one");
      tile.release();
    });

    it("waits for the answer again when a page is loaded anew long after its kept edits were placed", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const rig = rigUnderTest();
      rig.takeRecordQuestions();
      await rig.announceEpoch();
      const tile = await rig.mountTile();
      // " one" was typed before the app was closed, and had not arrived.
      const typedIn = bodyDocument("base");
      const basis = Y.encodeStateAsUpdate(typedIn);
      const missing = Y.snapshot(typedIn);
      const before = Y.encodeStateVector(typedIn);
      appendText(
        typedIn.getXmlFragment(artifactBodyFragmentName(ARTIFACT)),
        " one",
      );
      rig.handle.restoreHeldBodyEdits?.(
        ARTIFACT,
        [
          {
            source: { attachment: "closed-app", docGuid: DOC_GUID },
            basis: { update: basis, previous: null, restored: true },
            update: Y.encodeStateAsUpdate(typedIn, before),
          },
        ],
        HELD_BODY_RESTORE_HOLD_MS,
      );
      const host = bodyDocument("base");
      await rig.reseed(host, "guid-2", EPOCH);
      await rig.answerRecordQuestion(
        rig.recordQuestions().at(-1),
        new Map([[DOC_GUID, missing]]),
      );
      expect(shown(rig)).toBe("<paragraph>base one</paragraph>");
      // The host takes it in, and its acknowledgement is lost.
      Y.applyUpdate(host, rig.writes()[writeIndexFor(rig, "guid-2")].update);

      const page = () =>
        rig.handle.store.getState().getArtifactFragment(ARTIFACT);
      await vi.advanceTimersByTimeAsync(HELD_BODY_RESTORE_HOLD_MS);
      // The person discards what is unsaved, which loads the page anew.
      rig.handle.store.getState().discardUnsyncedEdits();
      await rig.handle.flush();
      expect(page()).toBeNull();
      const asked = rig.recordQuestions().length;
      await rig.reseed(bodyDocument("base one"), "guid-3", EPOCH);
      expect(rig.recordQuestions().length).toBeGreaterThan(asked);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(page()).toBeNull();
      await rig.answerRecordQuestion(
        rig.recordQuestions().at(-1),
        new Map([
          [DOC_GUID, missing],
          ["guid-2", Y.snapshot(host)],
        ]),
      );

      expect(shown(rig)).toBe("<paragraph>base one</paragraph>");
      tile.release();
    });

    it("does not wait for a host that does not know the question", async () => {
      const rig = rigUnderTest();
      await rig.announceEpoch();
      const tile = await rig.mountTile();
      await rig.seed("base");
      await rig.disconnect();
      await editBody(rig, " one");
      await rig.recoverRecords(EPOCH, "cold");
      await rig.recoverBodyTransport();
      await rig.reseed(bodyDocument("base"), "guid-2", EPOCH);
      expect(rig.recordQuestions()).toEqual([]);
      expect(shown(rig)).toBe("<paragraph>base one</paragraph>");
      expect(rig.writes().at(-1)?.docGuid).toBe("guid-2");
      tile.release();
    });
  });

  it("keeps a visible B cut owed while its host batch is unconfirmed", async () => {
    const rig = rigUnderTest();
    await rig.announceEpoch();
    const tile = await rig.mountTile();
    const aAuthority = await rig.seed("base");
    const aCallReady = rig.holdNextBodyUpdate();
    await editBody(rig, " owed-A");
    const aRequest = rig.bodyUpdateRequests().at(0);
    if (aRequest === undefined) throw new Error("expected A's worker update");
    const aCall = await aCallReady;
    expect(aCall.request.update.byteLength).toBeGreaterThan(0);
    const priorFragment = residentFragment(rig);
    const priorDoc = priorFragment.doc;
    if (priorDoc === null) throw new Error("expected A's displayed document");
    await rig.dropRoom();
    aCall.rejectBeforeWorker(new Error("hold A bytes in the renderer"));
    await rig.handle.flush();
    await rig.handle.flush();
    expect(rig.writes()).toHaveLength(0);
    expect(rig.handle.store.getState().isDirty).toBe(true);

    // B's native retry reaches the worker while its materialize reply remains
    // parked. The host batch stays unconfirmed until the matching ACK.
    expect(rig.handle.store.getState().getArtifactFragment(ARTIFACT)).toBe(
      priorFragment,
    );
    expect(bodyText(priorDoc)).toContain("owed-A");
    const materializeReady = rig.holdNextBodyMaterialize();
    await rig.reseedFresh(aAuthority);
    const materialize = await materializeReady;
    const bGrant = await materialize.runWorker();
    if (
      bGrant.docKey === null ||
      bGrant.docGuid === null ||
      bGrant.update === null ||
      bGrant.hold === undefined ||
      bGrant.attachment === undefined ||
      materialize.request.binding === undefined
    ) {
      throw new Error("expected B's scoped body materialize grant");
    }

    const bReplica = new Y.Doc();
    Y.applyUpdate(bReplica, bGrant.update);
    expect(bodyText(bReplica)).not.toContain("owed-A");
    Y.applyUpdate(bReplica, aRequest.update);
    expect(bodyText(bReplica).split("owed-A")).toHaveLength(2);
    const bEdit = aRequest.update;
    const bLocalSequence =
      Math.max(
        ...rig.bodyUpdateRequests().map((request) => request.localSequence),
      ) + 1;
    const bAdmission = await rig.handle.workerPort.call(
      "body/update",
      {
        docKey: bGrant.docKey,
        docGuid: bGrant.docGuid,
        localSequence: bLocalSequence,
        update: bEdit,
        binding: materialize.request.binding,
        attachment: bGrant.attachment,
      },
      [],
    );
    expectAdmission(bAdmission, "worker-owned");
    expect(rig.writes()).toHaveLength(1);
    await rig.handle.flush();
    await rig.handle.flush();

    const bCompletionReady = rig.holdNextBodyUpdate();
    await materialize.deliver();
    await rig.handle.flush();
    await rig.handle.flush();
    const bCompletionCall = await bCompletionReady;
    const bCompletion = completionOf(bCompletionCall.request);
    // The document B was granted already has A's edit, so there is nothing to
    // send again. It stays owed until the host confirms the batch it is in.
    expect(bCompletion.placement.kind).toBe("equal");
    expect(bCompletion.target.docGuid).toBe(bGrant.docGuid);
    expect(bCompletion.rendererSequences).toContain(aRequest.localSequence);
    expectAdmission(await bCompletionCall.deliver(), "worker-owned");
    expect(rig.writes()).toHaveLength(1);
    expect(rig.handle.store.getState().isDirty).toBe(true);
    expect(rig.handle.isClean()).toBe(false);

    // The replay has A's exact native proof, so the worker deduplicates it
    // against B's already-pending batch. Only B's real host ACK retires A.
    const pendingBIndex = writeIndexFor(rig, bGrant.docGuid);
    await rig.applyAndAcknowledgeWrite(
      pendingBIndex,
      bGrant.docGuid,
      aAuthority,
      EPOCH,
    );
    expect(bodyText(aAuthority).split("owed-A")).toHaveLength(2);
    expect(rig.writes()).toHaveLength(1);
    expect(rig.handle.store.getState().isDirty).toBe(false);
    tile.release();
  });

  it("recovers the prior native settlement receipt before replaying its overlapping worker archive", async () => {
    const rig = rigUnderTest();
    await rig.announceEpoch();
    const tile = await rig.mountTile();
    const aAuthority = await rig.seed("base");

    const aCallReady = rig.holdNextBodyUpdate();
    await editBody(rig, " key");
    const aCall = await aCallReady;
    expect(rig.writes()).toHaveLength(0);

    const bCallReady = rig.holdNextBodyUpdate();
    await rig.reseedFresh(aAuthority);
    const bCall = await bCallReady;
    const bCompletion = completionOf(bCall.request);
    expect(bCompletion.target.docGuid).toBe(DOC_GUID);
    expect(bCompletion.rendererSequences).toContain(
      aCall.request.localSequence,
    );
    expect(bCompletion.rendererUpdates).toEqual([]);
    expect(bCompletion.sources).toEqual([]);
    expect(bCompletion.target.attachment).not.toBe(aCall.request.attachment);
    expectAdmission(await aCall.deliver(), "refused");
    expect(bCall.request.update).toEqual(aCall.request.update);
    const bResponse = await bCall.runWorker();
    expectAdmission(bResponse, "worker-owned");

    const bTail = (
      await runWorkerOnlyBodyUpdate(
        rig,
        " tail",
        aCall.request.localSequence + 1,
      )
    ).request;
    expect(bTail.docGuid).toBe(DOC_GUID);
    expect(bTail.attachment).toBe(bCompletion.target.attachment);
    expect(bTail.completion).toBeUndefined();
    expect(bTail.localSequence).toBeGreaterThan(aCall.request.localSequence);
    expect(rig.bodyUpdateRequests().at(-1)?.rendererOwned).toBeUndefined();
    const bWrite = rig.writes()[0];
    expect(bWrite.update).toEqual(aCall.request.update);

    const cAuthority = bodyDocument("base");
    const peer = new Y.XmlElement("paragraph");
    peer.insert(0, [new Y.XmlText("peer")]);
    cAuthority.getXmlFragment(artifactBodyFragmentName(ARTIFACT)).push([peer]);
    const materializeReady = rig.holdNextBodyMaterialize();
    await rig.reseed(cAuthority, "guid-overlap-c", EPOCH);
    const materialize = await materializeReady;
    expect(materialize.request.pendingCompletionIds).toContain(bCompletion.id);
    const cSeed = await materialize.runWorker();
    const bArchive = cSeed.sources?.find(
      (item) => item.sourceAttachment === bCompletion.target.attachment,
    );
    if (bArchive === undefined)
      throw new Error("expected the real archived B edit");
    expectMaterializedWorkerSource(
      bArchive,
      bTail,
      "<paragraph>base key</paragraph>",
      "<paragraph>base key tail</paragraph>",
    );
    const archived = new Y.Doc();
    Y.applyUpdate(archived, bArchive.localUpdate);
    const snapshot = Y.snapshot(archived);
    expect(Y.snapshotContainsUpdate(snapshot, aCall.request.update)).toBe(true);
    expect(Y.snapshotContainsUpdate(snapshot, bTail.update)).toBe(true);
    archived.destroy();
    expect(cSeed.settledCompletions).toEqual([
      {
        id: bCompletion.id,
        admission: bResponse.admission,
      },
    ]);

    const cCallReady = rig.holdNextBodyUpdate();
    await materialize.deliver();
    const cCall = await cCallReady;
    const cCompletion = completionOf(cCall.request);
    expect(
      cCompletion.sources.filter(({ cutId }) => cutId === bArchive.cutId),
    ).toHaveLength(1);
    expect(cCompletion.rendererSequences).toEqual([
      aCall.request.localSequence,
    ]);
    expectAdmission(await cCall.deliver(), "worker-owned");
    const expected =
      "<paragraph>base key tail</paragraph><paragraph>peer</paragraph>";
    expect(residentFragment(rig).toJSON()).toBe(expected);
    expect(rig.handle.store.getState().isDirty).toBe(true);
    await rig.applyAndAcknowledgeWrite(
      writeIndexFor(rig, "guid-overlap-c"),
      "guid-overlap-c",
      cAuthority,
      EPOCH,
    );
    expect(
      cAuthority.getXmlFragment(artifactBodyFragmentName(ARTIFACT)).toJSON(),
    ).toBe(expected);
    expect(rig.handle.store.getState().isDirty).toBe(false);
    await bCall.deliver();
    tile.release();
  });

  it("does not replay A on C after B is accepted before its delayed main reply", async () => {
    const rig = rigUnderTest();
    await rig.announceEpoch();
    const tile = await rig.mountTile();
    await rig.seed("base");
    await rig.disconnect();
    await editBody(rig, " owed-A");
    const aRequest = rig.bodyUpdateRequests().at(-1);
    if (aRequest === undefined)
      throw new Error("expected A's renderer-owned update");
    const aSnapshot = residentBodyDoc(rig);
    await rig.recoverRecords(RESTARTED_EPOCH, "authorityEpochChanged");
    await rig.recoverBodyTransport();

    const bCallReady = rig.holdNextBodyUpdate();
    await rig.reseed(aSnapshot, "guid-b", RESTARTED_EPOCH);
    const bCall = await bCallReady;
    const bCompletion = completionOf(bCall.request);
    expect(bCall.request.update).toHaveLength(0);
    expect(bCompletion.placement.kind).toBe("equal");
    const coveredRendererSequences = new Set(bCompletion.rendererSequences);
    expect(coveredRendererSequences).toEqual(new Set([aRequest.localSequence]));
    const bResponse = await bCall.runWorker();
    expectAdmission(bResponse, "authority-covered");
    await rig.handle.flush();

    // B's exact covered proof has reached the worker before C, but the
    // renderer-side completion remains parked until after C is materialized.
    const requestsBeforeC = rig.bodyUpdateRequests().length;
    const cAuthority = aSnapshot;
    await rig.reseed(cAuthority, "guid-c", RESTARTED_EPOCH);
    expect(bodyText(cAuthority).split("owed-A")).toHaveLength(2);
    const cRequests = rig.bodyUpdateRequests().slice(requestsBeforeC);
    for (const request of cRequests) {
      const completion = maybeCompletionOf(request);
      if (completion === null) continue;
      expect(
        completion.rendererSequences.some((sequence) =>
          coveredRendererSequences.has(sequence),
        ),
      ).toBe(false);
    }

    expectAdmission(await bCall.deliver(), "authority-covered");
    await rig.handle.flush();
    await rig.handle.flush();
    expect(rig.writes().some((write) => write.docGuid === "guid-c")).toBe(
      false,
    );
    expect(bodyText(cAuthority).split("owed-A")).toHaveLength(2);
    expect(rig.handle.store.getState().isDirty).toBe(false);
    tile.release();
  });

  it("settles a lost accepted B completion from C's materialize evidence", async () => {
    const rig = rigUnderTest();
    await rig.announceEpoch();
    const tile = await rig.mountTile();
    await rig.seed("base");

    // Hold A's original renderer cut before the worker sees it. The synthetic
    // B seed carries that same authored snapshot so coverage is proved by
    // Yjs identity rather than matching text from a separate document.
    const aCallReady = rig.holdNextBodyUpdate();
    await editBody(rig, " owed-A");
    const aCall = await aCallReady;
    const aSequence = aCall.request.localSequence;
    expect(aCall.request.update.byteLength).toBeGreaterThan(0);
    await rig.disconnect();
    aCall.rejectBeforeWorker(new Error("A update stayed renderer-only"));
    await rig.handle.flush();
    await rig.handle.flush();
    expect(rig.writes()).toHaveLength(0);
    expect(rig.handle.store.getState().isDirty).toBe(true);
    const aSnapshot = residentBodyDoc(rig);

    await rig.recoverRecords(RESTARTED_EPOCH, "authorityEpochChanged");
    await rig.recoverBodyTransport();

    const bCallReady = rig.holdNextBodyUpdate();
    await rig.reseed(aSnapshot, "guid-b", RESTARTED_EPOCH);
    const bCall = await bCallReady;
    const bCompletion = completionOf(bCall.request);
    expect(bCall.request.update).toHaveLength(0);
    expect(bCompletion.placement.kind).toBe("equal");
    expect(bCompletion.rendererSequences).toContain(aSequence);
    const aCutIds = new Set(bCompletion.sources.map((source) => source.cutId));

    // B accepts the exact zero-byte coverage, but the caller loses its reply.
    // Replace B immediately, before a retry can carry A's held cut.
    expectAdmission(
      await bCall.rejectAfterWorker(
        new Error("B response lost after acceptance"),
      ),
      "authority-covered",
    );
    const bodyUpdatesAtB = rig.bodyUpdateRequests().length;
    expect(rig.handle.store.getState().isDirty).toBe(true);

    const cAuthority = aSnapshot;
    const cMaterializeReady = rig.holdNextBodyMaterialize();
    const cSeed = rig.reseed(cAuthority, "guid-c", RESTARTED_EPOCH);
    const cMaterialize = await cMaterializeReady;
    expect(cMaterialize.request).toHaveProperty(
      "pendingCompletionIds",
      expect.arrayContaining([bCompletion.id]),
    );

    const cResponse = await cMaterialize.runWorker();
    const settledB = cResponse.settledCompletions?.find(
      (completion) => completion.id === bCompletion.id,
    );
    expect(settledB).toBeDefined();
    expect(settledB?.admission.kind).toBe("authority-covered");
    await cMaterialize.deliver();
    await cSeed;

    const installed = residentFragment(rig).doc;
    if (installed === null)
      throw new Error("expected C's body to be installed");
    expect(bodyText(installed)).toContain("base owed-A");
    expect(bodyText(cAuthority).split("owed-A")).toHaveLength(2);
    const updatesAfterB = rig.bodyUpdateRequests().slice(bodyUpdatesAtB);
    expect(
      updatesAfterB.every((request) => {
        const completion = maybeCompletionOf(request);
        return (
          request.update.byteLength === 0 &&
          completion !== null &&
          completion.id !== bCompletion.id &&
          !completion.rendererSequences.includes(aSequence) &&
          !completion.sources.some((source) => aCutIds.has(source.cutId))
        );
      }),
    ).toBe(true);
    expect(rig.writes().some((write) => write.docGuid === "guid-c")).toBe(
      false,
    );
    expect(rig.handle.store.getState().isDirty).toBe(false);
    expect(rig.handle.isClean()).toBe(true);
    tile.release();
  });

  it.each([false, true])(
    "resends outstanding edits after an artifact stream reset (first write saved: %s)",
    async (firstWriteSaved) => {
      const rig = rigUnderTest();
      await rig.announceEpoch();
      const tile = await rig.mountTile();
      const authority = await rig.seed("base");
      try {
        await changeBodyText(rig, (text) => text.insert(text.length, " first"));
        await changeBodyText(rig, (text) =>
          text.insert(text.length, " second"),
        );
        expect(rig.writes()).toHaveLength(1);
        if (firstWriteSaved)
          applyFirstWriteWithoutAcknowledging(rig, authority);
        await rig.resetBodyTransport();
        await rig.recoverBodyTransport();
        await rig.reseedFresh(authority);

        const retry = rig.writes().at(1);
        if (retry === undefined) throw new Error("expected a recovery write");
        const savedClocks = Y.decodeStateVector(Y.encodeStateVector(authority));
        for (const [client, start] of Y.parseUpdateMeta(retry.update).from) {
          expect(start).toBe(savedClocks.get(client) ?? 0);
        }
        expect(rig.handle.isClean()).toBe(false);
        await rig.applyAndAcknowledgeWrite(1, DOC_GUID, authority, EPOCH);
        const saved = authority.getXmlFragment(
          artifactBodyFragmentName(ARTIFACT),
        );
        expect(saved.toJSON()).toBe("<paragraph>base first second</paragraph>");
        expect(residentFragment(rig).toJSON()).toBe(saved.toJSON());
        expect(rig.writes()).toHaveLength(2);
        expect(rig.handle.isClean()).toBe(true);
      } finally {
        tile.release();
        authority.destroy();
      }
    },
  );

  it("retains an offline edit across a retryable bodyUnavailable before the same-GUID reseed", async () => {
    const rig = rigUnderTest();
    await rig.announceEpoch();
    const tile = await rig.mountTile();
    const authority = await rig.seed("base");
    const fragment = rig.handle.store.getState().getArtifactFragment(ARTIFACT);
    if (fragment === null || fragment.doc === null) {
      throw new Error("expected the mounted body to be resident");
    }
    const localDoc = fragment.doc;
    const paragraph = fragment.get(0);
    if (!(paragraph instanceof Y.XmlElement)) {
      throw new Error("expected the mounted body paragraph");
    }
    const text = paragraph.get(0);
    if (!(text instanceof Y.XmlText)) {
      throw new Error("expected the mounted body paragraph text");
    }

    await rig.disconnect();
    localDoc.transact(() => {
      text.insert(text.length, " typed before bodyUnavailable");
    });
    await rig.handle.flush();
    await rig.handle.flush();
    expect(rig.writes()).toHaveLength(0);
    expect(rig.handle.store.getState().isDirty).toBe(true);
    expect(rig.handle.isClean()).toBe(false);

    await rig.dropRoom();
    expect(rig.writes()).toHaveLength(0);
    expect(rig.handle.store.getState().isDirty).toBe(true);

    await rig.recoverRecords(EPOCH, "cold");
    await rig.recoverBodyTransport();
    expect(rig.writes()).toHaveLength(0);
    await rig.reseed(authority, DOC_GUID, EPOCH);

    expect(rig.writes()).toHaveLength(1);
    expect(rig.writes().at(0)?.docGuid).toBe(DOC_GUID);
    expect(rig.writes().at(0)?.authorityEpoch).toBe(EPOCH);
    await rig.applyAndAcknowledgeWrite(0, DOC_GUID, authority, EPOCH);

    const authorityBody = authority.getXmlFragment(
      artifactBodyFragmentName(ARTIFACT),
    );
    expect(JSON.stringify(authorityBody.toJSON())).toContain(
      "typed before bodyUnavailable",
    );
    expect(rig.handle.store.getState().isDirty).toBe(false);
    expect(rig.handle.isClean()).toBe(true);
    tile.release();
  });

  it("unmounting after the drop releases the worker's demand", async () => {
    const rig = rigUnderTest();
    await rig.announceEpoch();
    const tile = await rig.mountTile();

    await rig.seed("hello");
    expect(rig.subscriptionIsOpen()).toBe(true);

    await rig.dropRoom();

    tile.release();
    await rig.handle.flush();

    expect(rig.subscriptionIsOpen()).toBe(false);
    expect(rig.closeCount()).toBe(1);
  });

  it("refuses repairing same-GUID bytes while the worker owes an admitted edit", async () => {
    const rig = rigUnderTest();
    await rig.announceEpoch();
    const tile = await rig.mountTile();
    const authority = await rig.seed("base");
    const oldFragment = residentFragment(rig);
    const oldDoc = oldFragment.doc;
    if (oldDoc === null) throw new Error("expected the old body document");

    const updateReady = rig.holdNextBodyUpdate();
    const edit = editBody(rig, " worker-owned");
    const update = await updateReady;
    const admission = await update.runWorker();
    expectAdmission(admission, "worker-owned");
    expect(admission).toHaveProperty("admission.dirtyRevision");
    await update.deliver();
    await edit;
    await rig.handle.flush();
    await rig.handle.flush();
    expect(rig.handle.store.getState().isDirty).toBe(true);
    expect(rig.writes()).toHaveLength(1);

    await rig.disconnect();
    await rig.recoverRecords(RESTARTED_EPOCH, "authorityEpochChanged");
    await rig.recoverBodyTransport();

    const materializeReady = rig.holdNextBodyMaterialize();
    const targetSeed = rig.reseed(authority, DOC_GUID, RESTARTED_EPOCH);
    const materialize = await materializeReady;
    const actualResponse = await materialize.runWorker();
    expect(actualResponse).toHaveProperty("workerOwesBodyWork", true);
    expect(actualResponse.replay).toBeUndefined();
    expect(actualResponse.sources ?? []).toEqual([]);
    expect(actualResponse.docGuid).toBe(DOC_GUID);
    if (actualResponse.update === null) {
      throw new Error("expected worker materialize bytes");
    }
    const repairingCandidate = appendUnsupportedXmlElement(
      authority,
      actualResponse.update,
    );
    expect(repairingCandidate.bodyJson).toContain("worker-owned");
    expect(repairingCandidate.bodyJson).toContain("unsupported");

    const writesBeforeRefusal = rig.writes().length;
    await materialize.deliverWithUpdate(repairingCandidate.update);
    await targetSeed;

    expect(rig.handle.store.getState().getArtifactFragment(ARTIFACT)).toBe(
      oldFragment,
    );
    expect(bodyText(oldDoc)).toContain("worker-owned");
    expect(bodyText(oldDoc)).not.toContain("unsupported");
    expect(rig.handle.store.getState().isDirty).toBe(true);
    expect(rig.writes()).toHaveLength(writesBeforeRefusal);
    tile.release();

    const cleanRig = rigUnderTest();
    await cleanRig.announceEpoch();
    const cleanTile = await cleanRig.mountTile();
    await cleanRig.reseedFresh(authority);
    const cleanOldFragment = residentFragment(cleanRig);
    const cleanOldDoc = cleanOldFragment.doc;
    if (cleanOldDoc === null)
      throw new Error("expected the clean body's original document");
    const cleanBodyBefore = bodyText(cleanOldDoc);
    expect(cleanRig.handle.store.getState().isDirty).toBe(false);
    expect(cleanRig.writes()).toHaveLength(0);
    await cleanRig.disconnect();
    await cleanRig.recoverRecords(RESTARTED_EPOCH, "authorityEpochChanged");
    await cleanRig.recoverBodyTransport();

    const cleanMaterializeReady = cleanRig.holdNextBodyMaterialize();
    const cleanSeed = cleanRig.reseed(authority, DOC_GUID, RESTARTED_EPOCH);
    const cleanMaterialize = await cleanMaterializeReady;
    const cleanResponse = await cleanMaterialize.runWorker();
    expect(cleanResponse.workerOwesBodyWork).toBeUndefined();
    expect(cleanResponse.replay).toBeUndefined();
    expect(cleanResponse.sources ?? []).toEqual([]);
    await cleanMaterialize.deliverWithUpdate(repairingCandidate.update);
    await cleanSeed;

    const cleanInstalled = residentFragment(cleanRig);
    const cleanInstalledDoc = cleanInstalled.doc;
    if (cleanInstalledDoc === null)
      throw new Error("expected the clean body to remain resident");
    expect(bodyText(cleanInstalledDoc)).not.toBe(cleanBodyBefore);
    expect(bodyText(cleanInstalledDoc)).toBe(repairingCandidate.bodyJson);
    expect(cleanInstalled.toJSON()).toContain("unsupported");
    expect(cleanRig.handle.store.getState().isDirty).toBe(false);
    expect(cleanRig.writes()).toHaveLength(0);
    cleanTile.release();
  });

  it("a last release must not drop the worker's demand while another acquire is still resolving it", async () => {
    // The recipe: A holds the body, the room drops, and a SECOND
    // mount (B) starts acquiring the same artifact while A's release is still
    // in flight. Before the fix, the last KNOWN holder's release posted
    // `body/release` (or the equivalent awaiting release) as soon as its own
    // count hit zero, with no regard for an acquire that was ABOUT to be told
    // it shared that exact demand - so B's materialize resolved to a body the
    // worker had already dropped: no subscription, no observer, nothing a
    // later seed could ever reach.
    const rig = rigUnderTest();
    await rig.announceEpoch();
    const a = await rig.mountTile();

    await rig.seed("hello");
    await rig.dropRoom();

    // B mounts while A still holds its lease. NOT awaited yet: `mountTile`
    // takes its two leases synchronously before its first `await`, so B's
    // `body/materialize` is already in flight by the time A releases below.
    const bPending = rig.mountTile();
    a.release();

    const b = await bPending;
    await rig.handle.flush();

    // THE REDDENING ASSERTION pre-fix: a release posted the instant A's own
    // count reached zero, regardless of B's still-resolving acquire.
    expect(rig.subscriptionIsOpen()).toBe(true);
    expect(rig.closeCount()).toBe(0);

    // B recovers exactly like a fresh cold open does - the room being ready
    // again is what completes its still-retained demand.
    await rig.seed("recovered");
    const fragment = rig.handle.store.getState().getArtifactFragment(ARTIFACT);
    if (fragment === null) {
      throw new Error("expected the body to be resident for B");
    }
    expect(fragment.toJSON()).toContain("recovered");

    // NOT asserted closed here: B recovered while its ORIGINAL two leases are
    // still both live (a genuine single-holder resident body), so `b.release()`
    // is an ordinary last-holder release under "linger" retention - it arms the
    // cooldown exactly as `lane-body-lease-survives-mount.test.ts` and case 4
    // above do, and does not itself post anything. Confirmed empirically
    // (`closeCount()` stays 0, `subscriptionIsOpen()` stays true immediately
    // after this release+flush): this is not the defect under test, which is
    // already proven above by the "no extra close" assertions around A's
    // release while B's acquire was in flight.
    b.release();
    await rig.handle.flush();
  });

  it("a lingering body whose room leaves ready releases its demand", async () => {
    const rig = rigUnderTest();
    await rig.announceEpoch();
    const tile = await rig.mountTile();

    await rig.seed("hello");

    // Released while the room is STILL ready: this arms the cooldown rather
    // than posting anything immediately - the doc stays hot, on the bet that
    // the same lease comes back soon. Deliberately no timer is advanced: the
    // point of this case is that the room leaving `ready` must not wait for
    // that cooldown to notice demand is gone.
    tile.release();
    await rig.handle.flush();
    expect(rig.subscriptionIsOpen()).toBe(true);

    await rig.dropRoom();

    expect(rig.subscriptionIsOpen()).toBe(false);
    expect(rig.closeCount()).toBe(1);
  });

  it("bridges position-retired self-cancelled edits in the placed statement for a new document in the same store", async () => {
    const rig = rigUnderTest();
    rig.takeRecordQuestions();
    await rig.announceEpoch();
    const tile = await rig.mountTile();
    const oldAuthority = await rig.seed("while thi");
    const baseRecord = Y.snapshot(oldAuthority);

    const fragment = rig.handle.store.getState().getArtifactFragment(ARTIFACT);
    const localDoc = fragment?.doc;
    if (fragment === null || localDoc === null || localDoc === undefined)
      throw new Error("expected fragment");
    const localParagraph = fragment.get(0);
    if (!(localParagraph instanceof Y.XmlElement))
      throw new Error("expected paragraph");
    const localText = localParagraph.get(0);
    if (!(localText instanceof Y.XmlText)) throw new Error("expected text");

    // Type and delete "s" so the body folds back to "while thi", and acknowledge
    // it with publishedSeq 70 while the saved server record remains baseRecord.
    localText.insert(localText.length, "s");
    localText.delete(localText.length - 1, 1);
    await rig.handle.flush();
    await rig.handle.flush();
    rig.setPublishedSeq(70);
    for (let i = 0; i < rig.writes().length; i += 1) {
      await rig.applyAndAcknowledgeWrite(i, DOC_GUID, oldAuthority, EPOCH);
    }

    // Now delete "i" and "h" and type "his" without an acknowledgement.
    localText.delete(localText.length - 2, 2);
    localText.insert(localText.length, "his");
    const holds = Y.snapshot(localDoc);
    const client = localDoc.clientID;
    await rig.handle.flush();
    await rig.handle.flush();

    await rig.recoverRecords(RESTARTED_EPOCH, "authorityEpochChanged");
    await rig.recoverBodyTransport();
    const replacementAuthority = bodyDocument("while thi");
    const writesBeforeReseed = rig.writes().length;
    rig.setPublishedSeq(71);
    const reseedPromise = rig.reseed(
      replacementAuthority,
      "guid-2",
      RESTARTED_EPOCH,
    );
    await vi.waitFor(() => {
      expect(rig.recordQuestions().length).toBeGreaterThan(0);
    });
    await rig.answerRecordQuestion(
      rig.recordQuestions().at(-1),
      new Map([[DOC_GUID, baseRecord]]),
    );
    await reseedPromise;

    const replayed = rig.writes().slice(writesBeforeReseed).at(0);
    if (replayed === undefined) throw new Error("expected a replayed write");
    expect(replayed.docGuid).toBe("guid-2");
    expect(replayed.placed?.onPublishedSeq).toBe(71);
    expect(replayed.placed?.sessions).toHaveLength(1);
    const session = replayed.placed?.sessions[0];
    if (session === undefined) throw new Error("expected a placed session");
    expect(session.docGuid).toBe(DOC_GUID);
    const stated = Y.decodeSnapshot(
      Uint8Array.from(atob(session.snapshotBase64), (c) => c.charCodeAt(0)),
    );
    expect(stated.sv).toEqual(new Map([[client, holds.sv.get(client)]]));
    expect(Y.equalDeleteSets(stated.ds, holds.ds)).toBe(true);

    tile.release();
  });
});
