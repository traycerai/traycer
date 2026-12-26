/**
 * The rig for the wait between a pool and the computer it returns to: a task
 * the pool serves, open in one window with one to three documents, and a
 * computer that comes back while the person types.
 *
 * The registry, the session controller, the stores, the runtime workers, the
 * one-batch-in-flight sending, the hold, the capture and the replay are the
 * app's own. Scripted are the servers' frames, and nothing else:
 *   - the pool takes every update its lane is sent, answers when the test says
 *     so, and holds its own copy of each document;
 *   - the computer opens on a copy of its own, takes the pool's save when the
 *     test says so, takes every write its lane is sent, and answers it.
 * Both servers start from the same document history, so a word written once
 * and saved by the other server is one word, as in the cloud's copy.
 * The tile is a stand-in for collab-tile-body.tsx: it follows the body the
 * registry shows, and registers a lease, a mounted body and a writer on it.
 * Edits go straight into the shown Y text, one insertion per key.
 */
import { afterEach, beforeEach, expect, onTestFinished, vi } from "vitest";
import { act, cleanup } from "@testing-library/react";
import * as Y from "yjs";
import {
  artifactSubscribeServerFrameSchemaV13,
  artifactSubscribeServerFrameSchemaV15,
} from "@traycer/protocol/host/epic/artifact-subscribe";
import { epicStateSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/state-subscribe";
import { epicStatusSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/status-subscribe";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { RETURN_TO_TARGET_STABILITY_MS } from "@traycer-clients/shared/host-selection/selection-authority-engine";
import { beginPendingChatCreation } from "@/lib/chats/pending-chat-creations";
import { setEpicSurfaceVisibility } from "@/lib/browser-view/tiles/surface-host-opened-tab";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import {
  getEpicSessionController,
  type EpicSessionController,
} from "@/lib/registries/epic-session-controller";
import {
  __getOpenEpicRegistryForTests,
  type EpicSessionPresentationState,
} from "@/lib/registries/epic-session-registry";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import {
  defaultTestEpicSessionEnvironment,
  installTestEpicSessionEnvironment,
  openTestEpicTab,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import {
  assertPoolTaskLanes,
  assertTestFixture,
  COMPLETE_TEST_LANE_MANIFEST,
  installPoolTaskTransportSpy,
  poolStatusLaneSnapshot,
  type CapturedPoolBodyLane,
  type CapturedPoolTaskSession,
  type PoolTaskTransportSpy,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import { closeDenied } from "@/lib/registries/test-support/pool-task-tab-fixture";
import { registerRecordingBodyEditorHandoff } from "@/lib/registries/test-support/recording-body-editor-handoff";
import { tapRuntimeWorkerFatals } from "@/lib/registries/test-support/runtime-worker-fatal-tap";
import { __resetEpicParkingForTests } from "@/lib/epics/epic-parking";
import { resetFakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import { encodeDocStateVectorBase64 } from "@/stores/epics/open-epic/runtime/dirty-watermark";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { OpenEpicSessionRegistry } from "@/stores/epics/open-epic/session-registry";
import type { InProcessEpicRuntimeWorker } from "@/stores/epics/open-epic/test-support/in-process-epic-runtime-worker";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityPlaneAnsweringForTests,
} from "@/stores/agent-activity-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useAuthStore } from "@/stores/auth/auth-store";

const COMPUTER_HOST_ID = "host-a";
const POOL_FIRST_POSITION = 10;
const COMPUTER_FIRST_POSITION = 5;

/** What every document says before anyone types. */
export const WAIT_RIG_BASE_TEXT = "published words";

/** The text of the paragraph nobody changes, when a document has one. */
export const WAIT_RIG_UNCHANGED_TEXT = "a paragraph that nobody changes";

/** Registers the per-test setup and cleanup of a suite that uses the rig. */
export function useWaitRigHooks(): void {
  let previousWorkerFactory: (() => RuntimeWorkerLike) | null = null;
  beforeEach(() => {
    window.localStorage.clear();
    __getOpenEpicRegistryForTests().disposeAll();
    __resetEpicParkingForTests();
    __setAgentActivityPlaneAnsweringForTests();
    resetFakeDurableStreamTransports();
    installTestEpicSessionEnvironment(defaultTestEpicSessionEnvironment());
    previousWorkerFactory = getEpicRuntimeWorkerFactoryOverride();
  });
  afterEach(() => {
    cleanup();
    __getOpenEpicRegistryForTests().disposeAll();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    __resetEpicParkingForTests();
    __resetAgentActivityStoreForTests();
    __setEpicRuntimeWorkerFactoryForTests(previousWorkerFactory);
    useAuthStore.setState({
      status: "signed-out",
      profile: null,
      contextMetadata: null,
    });
    vi.restoreAllMocks();
    vi.useRealTimers();
  });
}

function specRecord(id: string) {
  return {
    kind: "spec",
    id,
    folderName: `${id}-folder`,
    title: `Document ${id}`,
    createdAt: 1000,
    updatedAt: 1000,
    createdManually: true,
    parentId: null,
    revision: 1,
  } as const;
}

function deletedRecord(id: string) {
  return {
    kind: "spec",
    id,
    title: `Document ${id}`,
    deletedAt: "2026-11-28T00:00:00.000Z",
    revision: 2,
  } as const;
}

function stateSnapshot(
  epoch: string,
  artifactIds: readonly string[],
  deletedIds: readonly string[],
) {
  const frame = epicStateSubscribeServerFrameSchemaV11.parse({
    kind: "snapshot",
    hasBinaryPayload: false,
    basis: "cold",
    authorityEpoch: epoch,
    position: 0,
    reconciledWithCloud: false,
    epicMeta: { revision: 0, meta: { title: "Wait task", updatedAt: 1000 } },
    artifactRecords: artifactIds.map(specRecord),
    deletedArtifacts: deletedIds.map(deletedRecord),
    commentThreads: [],
  });
  if (frame.kind !== "snapshot") throw new Error("expected state snapshot");
  return frame;
}

export function openTaskLanes(
  session: CapturedPoolTaskSession,
  epoch: string,
  artifactIds: readonly string[],
  deletedIds: readonly string[],
): void {
  assertPoolTaskLanes(session, "expected the task lanes");
  act(() => {
    session.status.onConnectionStatus("open", null, null, null);
    session.state.onConnectionStatus("open", null, null, null);
    session.status.onSnapshot(
      { ...poolStatusLaneSnapshot(epoch), artifactPair: "state1" },
      true,
    );
    session.state.onSnapshot(stateSnapshot(epoch, artifactIds, deletedIds));
  });
}

function bodyOf(artifactId: string, doc: Y.Doc): Y.XmlFragment {
  return doc.getXmlFragment(artifactBodyFragmentName(artifactId));
}

/** The text of one body paragraph; throws on any other shape. */
function paragraphTextOf(fragment: Y.XmlFragment, index: number): Y.XmlText {
  const paragraph = fragment.get(index);
  if (!(paragraph instanceof Y.XmlElement)) {
    throw new Error("expected a body paragraph");
  }
  const text = paragraph.get(0);
  if (!(text instanceof Y.XmlText)) throw new Error("expected paragraph text");
  return text;
}

/** Every paragraph's plain text, in order. */
export function paragraphsOf(fragment: Y.XmlFragment): string[] {
  const paragraphs: string[] = [];
  for (let index = 0; index < fragment.length; index += 1) {
    const text: unknown = paragraphTextOf(fragment, index).toJSON();
    if (typeof text !== "string") throw new Error("expected text content");
    paragraphs.push(text);
  }
  return paragraphs;
}

/** The paragraphs of a document a server holds. */
export function documentParagraphs(artifactId: string, doc: Y.Doc): string[] {
  return paragraphsOf(bodyOf(artifactId, doc));
}

/** How many times `part` occurs in `text`, overlaps not counted. */
export function occurrences(text: string, part: string): number {
  return text.split(part).length - 1;
}

/** One document of the task, as each server holds it. */
export interface WaitRigDocument {
  readonly artifactId: string;
  /** The pool's copy. It takes every update the pool's lane is sent. */
  poolDoc: Y.Doc;
  /** The computer's copy. It begins behind, and takes the pool's save later. */
  computerDoc: Y.Doc;
  poolGuid: string;
  /** Every key the person typed in this document, in order. */
  typed: string;
  /** The pool's paragraphs right after it took the first update it was sent. */
  poolFirstBatch: string[] | null;
  /** Its body lane on the pool, once the window has opened the document. */
  poolLane: CapturedPoolBodyLane | null;
  poolTook: number;
  /** How many of the updates it took the pool has answered. */
  poolAnsweredTook: number;
}

export interface WaitRigComputer {
  readonly session: CapturedPoolTaskSession;
  readonly worker: InProcessEpicRuntimeWorker;
  readonly epoch: string;
  readonly index: number;
}

export async function waitForWorkerOutcome<T>(
  outcome: Promise<T>,
  worker: InProcessEpicRuntimeWorker,
): Promise<T> {
  const workerCompletion = worker.flush();
  if (vi.isFakeTimers())
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
  await Promise.all([outcome, workerCompletion]);
  return outcome;
}

export interface WaitRig {
  readonly epicId: string;
  readonly tabId: string;
  readonly controller: EpicSessionController;
  readonly registry: OpenEpicSessionRegistry;
  readonly spy: PoolTaskTransportSpy;
  readonly poolHandle: OpenEpicStoreHandle;
  readonly poolSession: CapturedPoolTaskSession;
  readonly documents: readonly WaitRigDocument[];
  /** Every presentation the tab was given from the start of the return. */
  readonly presentations: string[];
  doc(artifactId: string): WaitRigDocument;
  /** The document's body lane on the pool; throws while it is not open. */
  poolLaneOf(artifactId: string): CapturedPoolBodyLane;
  /** The person opens a document the window did not show yet. */
  openDocument(artifactId: string): Promise<void>;
  /** The person closes a document: no tile shows it any more. */
  closeDocument(artifactId: string): Promise<void>;
  /** The host that serves the tab's session now. */
  servingHostId(): string | null;
  presentation(): EpicSessionPresentationState;
  /** Drives every worker until it has nothing more to do, and follows the tile. */
  flush(): Promise<void>;
  /** Waits until the pool lane has received at least `count` writes. */
  waitForPoolUpdates(artifactId: string, count: number): Promise<void>;
  /** One key per character, at the end of the first paragraph on screen. */
  type(artifactId: string, characters: string): void;
  /** All the characters as one insertion, as a paste or a composition is. */
  insert(artifactId: string, characters: string): void;
  /** The body paragraphs the window shows. */
  shown(artifactId: string): string[];
  hasUnsyncedEdits(): boolean;
  /** The pool takes what its lane was sent. Returns how many updates. */
  poolTakes(artifactId: string): number;
  /** The pool answers: its copy covers everything it took. */
  poolAnswers(artifactId: string): Promise<void>;
  /** The pool answers and its runtime acknowledgement completes. */
  poolAnswersAndWait(artifactId: string): Promise<void>;
  /**
   * The same answer, with no position stated. The pool's position still moves
   * on by one, so the next `poolAnswers` states the one after it.
   */
  poolAnswersWithoutPosition(artifactId: string): Promise<void>;
  /** Another person's paragraph, in the pool's copy and sent to the window. */
  otherPersonTypesOnPool(artifactId: string, words: string): Promise<void>;
  /**
   * Another person deletes a paragraph of the pool's copy; the pool sends the
   * change to the window, if the document is open on it.
   */
  otherPersonDeletesOnPool(
    artifactId: string,
    paragraphIndex: number,
  ): Promise<void>;
  /** The return starts: the computer's candidate session opens its task. */
  beginReturn(options: {
    readonly sessionIndex: number;
    readonly explicit: boolean;
  }): Promise<WaitRigComputer>;
  /** Starts the return and opens candidate lanes through their session event. */
  beginReturnAndWait(options: {
    readonly sessionIndex: number;
    readonly explicit: boolean;
  }): Promise<WaitRigComputer>;
  /**
   * A later try: the controller started a candidate session after `known`
   * sessions were opened. Opens its task, and returns it.
   */
  openCandidate(sessionIndex: number): Promise<WaitRigComputer>;
  /** Opens candidate lanes and waits for their runtime to process them. */
  openCandidateAndWait(sessionIndex: number): Promise<WaitRigComputer>;
  /** The pool's runtime dies. */
  poolDies(): void;
  /** Reopens a pool document lane with its current document and waits for it. */
  poolDocumentComesBack(artifactId: string): Promise<void>;
  /** The computer's records now have a document made on the pool. */
  computerLearnsRecord(
    computer: WaitRigComputer,
    artifactId: string,
  ): Promise<void>;
  /** The computer's records show a document deleted. */
  computerRecordsDeleted(
    computer: WaitRigComputer,
    artifactId: string,
  ): Promise<void>;
  /**
   * The computer refuses a document it does not know: if its session asked for
   * the document at all, it answers `artifactNotFound`.
   */
  computerRefusesUnknown(
    computer: WaitRigComputer,
    artifactId: string,
  ): Promise<void>;
  /** Drives the pool until it has nothing more to take: it takes and answers. */
  poolSettles(artifactId: string): Promise<void>;
  /** The computer's runtime dies. */
  computerDies(computer: WaitRigComputer): void;
  /** The runtime dies and its fatal callback's worker work completes. */
  computerDiesAndWait(computer: WaitRigComputer): Promise<void>;
  /** The candidate session the controller opened at that index, with no lane opened. */
  candidateAt(sessionIndex: number): WaitRigComputer;
  /** Opens a candidate's records lane without publishing a task status. */
  candidatePublishesRecords(computer: WaitRigComputer): void;
  /** The pool's task state changes: a record is revised and the lane sends it. */
  poolTaskStateChanges(artifactId: string): Promise<void>;
  /** The computer goes away: the pool serves the task again. */
  computerGoesAway(): void;
  /** The computer is reachable again, and stays so long enough to be the target. */
  computerComesBack(): void;
  /** Makes another configured computer the selected target. */
  selectComputer(hostId: string): void;
  /** Publish the same selection authority snapshot again. */
  republishSelection(): void;
  /**
   * The pool's new session opens its task and serves every open document from
   * the copy the pool holds.
   */
  poolServesAgain(sessionIndex: number): Promise<void>;
  /** A new authority epoch fences the original pool before its replacement. */
  fencePoolAndWait(): Promise<void>;
  /** Opens a replacement pool task and awaits its installation. */
  poolReplacesAndWait(sessionIndex: number): Promise<OpenEpicStoreHandle>;
  /**
   * News that a document was deleted and the pool's answer to its batch reach
   * the window in one step, in the order given.
   */
  poolDeletesAndAnswers(
    artifactId: string,
    order: "deletion first" | "answer first",
  ): Promise<void>;
  /** The computer's connection to the cloud is back. */
  computerCloudBack(computer: WaitRigComputer): void;
  /** The window holds a chat the person created, which a move must carry. */
  holdChatCreation(): Promise<void>;
  /** The pool's pipe is queued: what the window asks of it waits. */
  parkPoolReads(): void;
  /** What waited on the pool's pipe is delivered. */
  releasePoolReads(): Promise<void>;
  /** The return starts and the computer's candidate session exists, with no lane opened. */
  triggerReturn(options: {
    readonly sessionIndex: number;
    readonly explicit: boolean;
  }): Promise<WaitRigComputer>;
  /**
   * The computer takes in the pool's save, and the person types before and
   * after it in the same step, with nothing driven between.
   */
  computerTakesPoolSaveWhileTyping(
    computer: WaitRigComputer,
    artifactId: string,
    keys: { readonly before: string; readonly after: string },
  ): Promise<void>;
  /**
   * The pool's connection for a document breaks and opens again, and the pool
   * serves the copy it holds (what it took, nothing more) on the new connection.
   */
  poolConnectionBreaks(artifactId: string): Promise<void>;
  /**
   * The pool's connection for a document reports that it is reconnecting
   * (`breaks`) or closed (`closes`) with a batch sent. The pool took the batch,
   * its answer is lost, and the connection opens again with a whole copy that
   * has the batch and states `position`.
   */
  poolConnectionReturnsAt(
    artifactId: string,
    options: {
      readonly how: "breaks" | "closes";
      readonly position: number;
      /** Runs after the break and before the copy comes back. */
      readonly beforeReturn: (() => Promise<void>) | null;
      /** When set, each message to the window is released alone, then this runs. */
      readonly afterEach: (() => void) | null;
    },
  ): Promise<void>;
  /**
   * Another person's paragraph, in the pool's copy and sent to the window as an
   * update that states `position`.
   */
  otherPersonTypesOnPoolAt(
    artifactId: string,
    words: string,
    position: number,
  ): Promise<void>;
  /**
   * The cloud brings what the computer's copy has and the pool's lacks to the
   * pool, and the pool sends it to the window.
   */
  cloudBringsComputerLinesToPool(artifactId: string): Promise<void>;
  /** The computer's copy already has everything the pool took of a document. */
  computerAlreadyHolds(artifactId: string): void;
  /** Another window of the person writes a line on the computer's copy. */
  otherWindowTypesOnComputer(
    computer: WaitRigComputer,
    artifactId: string,
    words: string,
  ): Promise<void>;
  /** The computer's connection to the cloud is lost. */
  computerLosesCloud(computer: WaitRigComputer): void;
  /** The computer refuses the task: its lanes are closed with a denial. */
  computerRefusesTask(computer: WaitRigComputer): void;
  /** The computer cannot serve one document, for good. */
  computerCannotServe(
    computer: WaitRigComputer,
    artifactId: string,
    code: "artifactNotFound" | "bodyUnavailable",
  ): Promise<void>;
  /** The computer serves a document that its role makes read-only. */
  computerSeedsReadOnly(
    computer: WaitRigComputer,
    artifactId: string,
  ): Promise<void>;
  /** The computer's body lane for a document, once it has opened one. */
  computerLane(
    computer: WaitRigComputer,
    artifactId: string,
  ): Promise<CapturedPoolBodyLane>;
  /** The computer serves its copy of a document as the seed. */
  computerSeeds(computer: WaitRigComputer, artifactId: string): Promise<void>;
  /** The computer seeds its current copy and its runtime handles the frame. */
  computerSeedsAndWait(
    computer: WaitRigComputer,
    artifactId: string,
  ): Promise<void>;
  /** The computer seeds, then the caller changes lane state before the worker handles the frame. */
  computerSeedsAndWaitWithInterruption(
    computer: WaitRigComputer,
    artifactId: string,
    afterDelivery: () => void,
  ): Promise<void>;
  /** The computer serves its copy at a stated document-stream minor. */
  computerSeedsAtMinor(
    computer: WaitRigComputer,
    artifactId: string,
    servedMinor: number,
  ): Promise<void>;
  /** The computer's copy takes in the pool's save of a document. */
  computerTakesPoolSave(
    computer: WaitRigComputer,
    artifactId: string,
  ): Promise<void>;
  /** The computer takes the pool save and its runtime handles the frame. */
  computerTakesPoolSaveAndWait(
    computer: WaitRigComputer,
    artifactId: string,
  ): Promise<void>;
  /** Applies captured carried updates to the computer body and acknowledges them. */
  computerAcknowledgesBodyUpdates(
    computer: WaitRigComputer,
    artifactId: string,
    fromUpdate: number,
  ): Promise<void>;
  /**
   * The same save, stating exactly `position`; the computer's copy then stands
   * there.
   */
  computerTakesPoolSaveAt(
    computer: WaitRigComputer,
    artifactId: string,
    position: number,
  ): Promise<void>;
  computerTakesPoolSaveAtAndWait(
    computer: WaitRigComputer,
    artifactId: string,
    position: number,
  ): Promise<void>;
  /** The computer takes every write its lane was sent, and answers it. */
  computerServes(
    computer: WaitRigComputer,
    artifactId: string,
  ): Promise<number>;
}

interface TileState {
  handle: OpenEpicStoreHandle | null;
  release: () => void;
}

interface WaitRigOptions {
  readonly name: string;
  readonly documentCount: number;
  /** How many documents, from the first, the window shows from the start. */
  readonly openDocumentCount: number;
  /**
   * How many documents, from the last, were made on the pool a moment ago: the
   * computer's records do not have them until `computerLearnsRecord`.
   */
  readonly newOnPoolCount: number;
  /**
   * How many documents, from the last, the computer lists only among its
   * deleted documents from its first snapshot.
   */
  readonly deletedOnComputerCount: number;
  /** A second paragraph with its own text, which nobody ever changes. */
  readonly withUnchangedParagraph: boolean;
  /**
   * Which servers state a position on the chain. The pool states one on its
   * seed and on each answer. The computer states one on its seed and on the
   * save it takes in; a copy that never takes the save of a document stays at
   * its first position, which is below the pool's. A server that states none
   * speaks a minor without positions.
   */
  readonly statesPositions: {
    readonly pool: boolean;
    readonly computer: boolean;
  };
  /**
   * How many documents, from the last, have no position on either server,
   * whatever `statesPositions` says: their seeds, answers and saves state none.
   */
  readonly withoutPositionCount: number;
  /** Supplies index standing for the same epoch as the peer's paged records. */
  readonly offerIndexForEpoch?: (
    side: "pool" | "computer",
    epoch: string,
  ) => boolean;
}

export function openWaitRig(options: WaitRigOptions): Promise<WaitRig> {
  return openWaitRigForHostClientKind(options, "remote", null);
}

export function openWaitRigWithLocalHostClient(
  options: WaitRigOptions,
): Promise<WaitRig> {
  return openWaitRigForHostClientKind(options, "local", null);
}

export function openWaitRigWithTwoLocalHostClients(
  options: WaitRigOptions,
  additionalHostId: string,
): Promise<WaitRig> {
  return openWaitRigForHostClientKind(options, "local", additionalHostId);
}

function localTargetHostClient(hostId: string): HostClient<HostRpcRegistry> {
  const hostEntry = { ...mockLocalHostEntry, hostId };
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => `request-${hostId}`,
      handlers: {},
    }),
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (candidateId) => (candidateId === hostId ? hostEntry : null),
  });
  return client.createRequester(hostEntry);
}

async function openWaitRigForHostClientKind(
  options: WaitRigOptions,
  hostClientKind: "local" | "remote",
  additionalHostId: string | null,
): Promise<WaitRig> {
  const { name } = options;
  const epicId = `epic-${name}`;
  const tabId = `tab-${name}`;
  function openPeerTask(
    session: CapturedPoolTaskSession,
    {
      side,
      epoch,
    }: {
      readonly side: "pool" | "computer";
      readonly epoch: string;
    },
    ids: readonly string[],
    deleted: readonly string[],
  ): void {
    if (options.offerIndexForEpoch?.(side, epoch) !== true) {
      openTaskLanes(session, epoch, ids, deleted);
      return;
    }
    assertPoolTaskLanes(session, "expected the paged task lanes");
    const { onV2Frame } = session.state;
    assertTestFixture(onV2Frame, "expected the state@2 receiver");
    act(() => {
      session.status.onConnectionStatus("open", null, null, null);
      session.status.onPairSupport?.(true);
      session.status.onSnapshot(
        { ...poolStatusLaneSnapshot(epoch), artifactPair: "state2Index1" },
        true,
      );
      session.state.onNegotiatedMajor?.(2);
      session.state.onConnectionStatus("open", null, null, null);
      const {
        artifactRecords: _rows,
        deletedArtifacts: _deleted,
        ...snapshot
      } = stateSnapshot(epoch, [], []);
      onV2Frame(snapshot);
    });
  }
  const artifactIds = Array.from(
    { length: options.documentCount },
    (_, index) => `spec-${name}-${String(index)}`,
  );
  const shownIds = new Set(artifactIds.slice(0, options.openDocumentCount));
  const missingOnComputer = new Set(
    artifactIds.slice(artifactIds.length - options.newOnPoolCount),
  );
  const deletedOnComputer = new Set<string>(
    artifactIds.slice(artifactIds.length - options.deletedOnComputerCount),
  );
  const stateSeqByComputer = new Map<string, number>();
  let poolStateSeq = 0;
  // The pool's last answered position per document, and the position the
  // computer's copy stands at, for the servers that state positions.
  const withoutPosition = new Set(
    artifactIds.slice(artifactIds.length - options.withoutPositionCount),
  );
  const poolStatesPosition = (artifactId: string): boolean =>
    options.statesPositions.pool && !withoutPosition.has(artifactId);
  const computerStatesPosition = (artifactId: string): boolean =>
    options.statesPositions.computer && !withoutPosition.has(artifactId);
  const poolPosition = new Map<string, number>();
  const computerPosition = new Map<string, number>();
  const poolStandsAt = (artifactId: string): number =>
    poolPosition.get(artifactId) ?? POOL_FIRST_POSITION;
  /**
   * The position a copy of the pool's text stands at: the last answer, and the
   * next one when the pool has taken a batch it has not answered yet (the
   * answer will name that position).
   */
  const positionOfPoolText = (artifactId: string): number => {
    const d = document(artifactId);
    return poolStandsAt(artifactId) + (d.poolTook > d.poolAnsweredTook ? 1 : 0);
  };
  /** The computer's copy takes in the pool's text, and stands where that text stands. */
  const takesInPoolText = (artifactId: string): number | undefined => {
    if (!computerStatesPosition(artifactId)) return undefined;
    const position = positionOfPoolText(artifactId);
    computerPosition.set(artifactId, position);
    return position;
  };
  const computerStates = (artifactId: string): number | undefined =>
    computerStatesPosition(artifactId)
      ? (computerPosition.get(artifactId) ?? COMPUTER_FIRST_POSITION)
      : undefined;
  useAuthStore.setState({
    status: "signed-in",
    profile: {
      userId: "synthetic-user",
      userName: "synthetic-user",
      email: "synthetic-user",
    },
    contextMetadata: { userId: "synthetic-user", username: "synthetic-user" },
  });
  if (hostClientKind === "local") {
    const targetClient = localTargetHostClient(COMPUTER_HOST_ID);
    const additionalClient =
      additionalHostId === null
        ? null
        : localTargetHostClient(additionalHostId);
    installTestEpicSessionEnvironment({
      ...defaultTestEpicSessionEnvironment(),
      resolveHostClient: (hostId) => {
        if (hostId === COMPUTER_HOST_ID) return targetClient;
        if (hostId === additionalHostId) return additionalClient;
        return null;
      },
    });
  }
  const controller = getEpicSessionController();
  const registry = __getOpenEpicRegistryForTests();
  const spy = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
  const fatals = tapRuntimeWorkerFatals();
  const waitForRegistry = (predicate: () => boolean): Promise<void> => {
    if (predicate()) return Promise.resolve();
    return new Promise((resolve) => {
      let unsubscribe = (): void => undefined;
      unsubscribe = registry.subscribe(() => {
        if (!predicate()) return;
        unsubscribe();
        resolve();
      });
    });
  };
  const waitForStoreState = (
    handle: OpenEpicStoreHandle,
    predicate: () => boolean,
  ): Promise<void> => {
    if (predicate()) return Promise.resolve();
    return new Promise((resolve) => {
      let unsubscribe = (): void => undefined;
      unsubscribe = handle.store.subscribe(() => {
        if (!predicate()) return;
        unsubscribe();
        resolve();
      });
    });
  };
  // The task first opens on the computer, then the pool takes it over.
  const authority = mountTestSelectionAuthority({
    hosts: [
      {
        hostId: COMPUTER_HOST_ID,
        kind: "remote",
        teamOwned: false,
        route: "relay",
      },
      ...(additionalHostId === null
        ? []
        : [
            {
              hostId: additionalHostId,
              kind: "local" as const,
              teamOwned: false,
              route: "direct" as const,
            },
          ]),
    ],
    readyComputers: [COMPUTER_HOST_ID],
    authenticatedSessions: true,
  });
  openTestEpicTab(tabId, epicId, "Wait task");
  const firstComputerReady = spy.waitForSession(0);
  controller.attachSurface(epicId, tabId);
  // The person is looking at the task, so the app does not park it.
  setEpicSurfaceVisibility(epicId, tabId, true);
  onTestFinished(() => setEpicSurfaceVisibility(epicId, tabId, false));
  const firstComputer = await firstComputerReady;
  openPeerTask(
    firstComputer,
    { epoch: `${name}-first`, side: "pool" },
    artifactIds,
    [],
  );
  const firstWorker = spy.workers.at(0);
  assertTestFixture(firstWorker, "expected the first computer worker");
  await waitForWorkerOutcome(
    waitForRegistry(() => registry.peek(epicId) !== null),
    firstWorker,
  );
  const firstHandle = registry.peek(epicId);

  const poolReady = spy.waitForSession(1);
  authority.goCold(COMPUTER_HOST_ID);
  const poolSession = await poolReady;
  const poolWorker = spy.workers.at(1);
  assertTestFixture(poolWorker, "expected the pool runtime worker");
  let poolEpoch = `${name}-pool`;
  const poolInstalled = waitForRegistry(() => {
    const current = registry.peek(epicId);
    return current !== null && current !== firstHandle;
  });
  openPeerTask(
    poolSession,
    { epoch: poolEpoch, side: "pool" },
    artifactIds,
    [],
  );
  await waitForWorkerOutcome(poolInstalled, poolWorker);
  const poolHandle = registry.peek(epicId);
  assertTestFixture(poolHandle, "expected the pool handle");
  expect(poolHandle.hostId).toBe(POOL_HOST_ID);

  // The tile: it shows and writes the body the registry shows for a document.
  const tiles = new Map<string, TileState>();
  const followTiles = (): void => {
    for (const artifactId of shownIds) {
      let tile = tiles.get(artifactId);
      if (tile === undefined) {
        tile = { handle: null, release: () => undefined };
        tiles.set(artifactId, tile);
      }
      const current = registry.peek(epicId);
      const shownBy =
        registry.heldArtifactBody(epicId, artifactId)?.source ?? current;
      if (shownBy === null || shownBy === tile.handle) continue;
      const releasePrevious = tile.release;
      const releaseLease = shownBy.store
        .getState()
        .acquireArtifactBodyLease(artifactId);
      // The tile shows the seeded spec as a spec.
      const unmount = shownBy.observeMountedBody?.(artifactId, "spec");
      let unregisterHandoff: (() => void) | null = null;
      let unsubscribeForBody: (() => void) | null = null;
      let registering = false;
      const ensureHandoff = (): boolean => {
        if (unregisterHandoff !== null) return true;
        if (registering) return false;
        if (shownBy.store.getState().getArtifactFragment(artifactId) === null)
          return false;
        registering = true;
        try {
          const registration = registerRecordingBodyEditorHandoff(
            shownBy,
            artifactId,
            () => true,
          );
          unregisterHandoff = () => registration.unregister();
          unsubscribeForBody?.();
          unsubscribeForBody = null;
          return true;
        } finally {
          registering = false;
        }
      };
      if (!ensureHandoff()) {
        const subscribe = shownBy.store.subscribe;
        unsubscribeForBody = subscribe.call(shownBy.store, ensureHandoff);
        ensureHandoff();
      }
      const stopWriter = shownBy.registerBodyWriter?.(
        artifactId,
        () => undefined,
      );
      tile.handle = shownBy;
      tile.release = () => {
        stopWriter?.();
        unsubscribeForBody?.();
        unregisterHandoff?.();
        unmount?.();
        releaseLease();
      };
      releasePrevious();
      ensureHandoff();
    }
  };
  onTestFinished(() => {
    for (const tile of tiles.values()) tile.release();
  });

  // While the pool's reads are parked its pipe is queued, and no drive of the
  // rig delivers it: only `releasePoolReads` does.
  let poolReadsParked = false;
  const flush = async (): Promise<void> => {
    for (let pass = 0; pass < 6; pass += 1) {
      await act(async () => {
        const workers = spy.workers.filter(
          (worker) => !poolReadsParked || worker !== spy.workers.at(1),
        );
        if (!vi.isFakeTimers()) {
          for (const worker of workers) await worker.flush();
          return;
        }
        // Each independent pipe settles at a timer boundary; advance them together.
        const pending = { done: false };
        const flushed = Promise.all(
          workers.map((worker) => worker.flush()),
        ).finally(() => {
          pending.done = true;
        });
        for (let tick = 0; !pending.done; tick += 1) {
          if (tick === 100)
            throw new Error("the wait rig worker pipe did not settle");
          await vi.advanceTimersByTimeAsync(1);
        }
        await flushed;
      });
    }
    followTiles();
  };

  const computerTookByLane = new WeakMap<CapturedPoolBodyLane, number>();
  const documents: WaitRigDocument[] = artifactIds.map((artifactId, index) => {
    // Both servers start from one history, as the cloud's copy is one.
    const seed = new Y.Doc();
    seed.clientID = 7000 + index;
    const paragraph = new Y.XmlElement("paragraph");
    paragraph.insert(0, [new Y.XmlText(WAIT_RIG_BASE_TEXT)]);
    bodyOf(artifactId, seed).insert(0, [paragraph]);
    if (options.withUnchangedParagraph) {
      const unchanged = new Y.XmlElement("paragraph");
      unchanged.insert(0, [new Y.XmlText(WAIT_RIG_UNCHANGED_TEXT)]);
      const fragment = bodyOf(artifactId, seed);
      fragment.insert(fragment.length, [unchanged]);
    }
    const history = Y.encodeStateAsUpdate(seed);
    seed.destroy();
    const copy = (clientID: number): Y.Doc => {
      const doc = new Y.Doc();
      Y.applyUpdate(doc, history);
      doc.clientID = clientID;
      onTestFinished(() => doc.destroy());
      return doc;
    };
    return {
      artifactId,
      poolDoc: copy(8000 + index),
      computerDoc: copy(9000 + index),
      poolGuid: `${poolEpoch}-guid-${artifactId}`,
      typed: "",
      poolFirstBatch: null,
      poolLane: null,
      poolTook: 0,
      poolAnsweredTook: 0,
    };
  });
  const document = (artifactId: string): WaitRigDocument => {
    const found = documents.find((d) => d.artifactId === artifactId);
    assertTestFixture(found, "expected a document of the rig");
    return found;
  };
  const poolLaneOf = (artifactId: string): CapturedPoolBodyLane => {
    const lane = document(artifactId).poolLane;
    assertTestFixture(lane, "expected the document to be open on the pool");
    return lane;
  };

  /** The pool serves a document the window has just opened. */
  const deliverPoolDoc = (
    lane: CapturedPoolBodyLane,
    d: WaitRigDocument,
  ): void => {
    deliverPositionedDoc(lane, poolEpoch, {
      docGuid: d.poolGuid,
      doc: d.poolDoc,
      publishedSeq: poolStatesPosition(d.artifactId)
        ? poolStandsAt(d.artifactId)
        : undefined,
      readOnly: undefined,
    });
  };
  const poolServes = async (d: WaitRigDocument): Promise<void> => {
    const laneReady = spy.waitForBodyLane(1, d.artifactId, undefined);
    followTiles();
    const lane = await waitForWorkerOutcome(laneReady, poolWorker);
    d.poolLane = lane;
    const bodyReady = waitForStoreState(
      poolHandle,
      () =>
        poolHandle.store
          .getState()
          .getArtifactBodyAvailability(d.artifactId) === "ready",
    );
    act(() => {
      deliverPoolDoc(lane, d);
    });
    await waitForWorkerOutcome(bodyReady, poolWorker);
  };
  followTiles();
  for (const d of documents) {
    if (shownIds.has(d.artifactId)) await poolServes(d);
  }

  const shownFragment = (artifactId: string): Y.XmlFragment => {
    followTiles();
    const fragment = tiles
      .get(artifactId)
      ?.handle?.store.getState()
      .getArtifactFragment(artifactId);
    assertTestFixture(fragment, "expected the tile's body");
    return fragment;
  };

  const presentations: string[] = [];
  const stopRecording = controller.subscribe(() => {
    if (!useEpicCanvasStore.getState().openTabOrder.includes(tabId)) return;
    const presentation = controller.readTabSnapshot(epicId, tabId).presentation;
    presentations.push(`${presentation.kind}:${presentation.targetHostId}`);
  });
  onTestFinished(stopRecording);

  const insertAtEnd = (artifactId: string, characters: string): void => {
    const text = paragraphTextOf(shownFragment(artifactId), 0);
    text.insert(text.length, characters);
    document(artifactId).typed += characters;
  };
  const laneAnswerAndWait = async (
    lane: CapturedPoolBodyLane,
    epoch: string,
    answer: {
      readonly guid: string;
      readonly doc: Y.Doc;
      readonly publishedSeq: number | undefined;
    },
  ): Promise<void> => {
    act(() => {
      deliverPositionedDocAck(lane, epoch, {
        docGuid: answer.guid,
        coverageStateVectorBase64: encodeDocStateVectorBase64(answer.doc),
        publishedSeq: answer.publishedSeq,
      });
    });
    const sessionIndex = spy.sessions.findIndex((session) =>
      session.bodyLanes.includes(lane),
    );
    const worker = spy.workers.at(sessionIndex);
    assertTestFixture(worker, "expected the answering runtime worker");
    await waitForWorkerOutcome(Promise.resolve(), worker);
  };
  const laneAnswer = async (
    lane: CapturedPoolBodyLane,
    epoch: string,
    answer: {
      readonly guid: string;
      readonly doc: Y.Doc;
      readonly publishedSeq: number | undefined;
    },
  ): Promise<void> => {
    act(() => {
      deliverPositionedDocAck(lane, epoch, {
        docGuid: answer.guid,
        coverageStateVectorBase64: encodeDocStateVectorBase64(answer.doc),
        publishedSeq: answer.publishedSeq,
      });
    });
    await flush();
  };

  const openCandidate = async (
    sessionIndex: number,
  ): Promise<WaitRigComputer> => {
    const session = await spy.waitForSession(sessionIndex);
    const worker = spy.workers.at(sessionIndex);
    assertTestFixture(session, "expected the computer's candidate session");
    assertTestFixture(worker, "expected the computer's candidate worker");
    const epoch = `${name}-computer-${String(sessionIndex)}`;
    openPeerTask(
      session,
      { epoch, side: "computer" },
      artifactIds.filter(
        (id) => !missingOnComputer.has(id) && !deletedOnComputer.has(id),
      ),
      artifactIds.filter((id) => deletedOnComputer.has(id)),
    );
    await flush();
    return { session, worker, epoch, index: sessionIndex };
  };

  const openCandidateAndWait = async (
    sessionIndex: number,
  ): Promise<WaitRigComputer> => {
    const session = await spy.waitForSession(sessionIndex);
    const worker = spy.workers.at(sessionIndex);
    assertTestFixture(session, "expected the computer's candidate session");
    assertTestFixture(worker, "expected the computer's candidate worker");
    const epoch = `${name}-computer-${String(sessionIndex)}`;
    openPeerTask(
      session,
      { epoch, side: "computer" },
      artifactIds.filter(
        (id) => !missingOnComputer.has(id) && !deletedOnComputer.has(id),
      ),
      artifactIds.filter((id) => deletedOnComputer.has(id)),
    );
    await waitForWorkerOutcome(Promise.resolve(), worker);
    return { session, worker, epoch, index: sessionIndex };
  };

  const deliverStateDelta = async (
    computer: WaitRigComputer,
    change: { upsert: string | null; tombstone: string | null },
  ): Promise<void> => {
    const { session } = computer;
    assertPoolTaskLanes(session, "expected the computer's lanes");
    const seq = (stateSeqByComputer.get(computer.epoch) ?? 0) + 1;
    stateSeqByComputer.set(computer.epoch, seq);
    const frame = epicStateSubscribeServerFrameSchemaV11.parse({
      kind: "delta",
      hasBinaryPayload: false,
      authorityEpoch: computer.epoch,
      seq,
      artifactUpserts:
        change.upsert === null ? [] : [specRecord(change.upsert)],
      artifactTombstones:
        change.tombstone === null
          ? []
          : [
              {
                kind: "spec",
                id: change.tombstone,
                title: `Document ${change.tombstone}`,
                deletedAt: "2026-11-28T00:00:00.000Z",
                revision: 2,
              },
            ],
      commentThreadUpserts: [],
      commentThreadRemovals: [],
      epicMeta: null,
    });
    if (frame.kind !== "delta") throw new Error("expected a state delta");
    act(() => session.state.onDelta(frame));
    await flush();
  };

  /**
   * The computer's copy takes the diff of the pool's copy so far, and the
   * save states the position `positionOfSave` returns.
   */
  const takesPoolSave = async (
    computer: WaitRigComputer,
    artifactId: string,
    positionOfSave: () => number | undefined,
  ): Promise<void> => {
    const lane = await rig.computerLane(computer, artifactId);
    const d = document(artifactId);
    const save = Y.encodeStateAsUpdate(
      d.poolDoc,
      Y.encodeStateVector(d.computerDoc),
    );
    Y.applyUpdate(d.computerDoc, save);
    const position = positionOfSave();
    act(() => {
      deliverPositionedDocUpdate(lane, computer.epoch, {
        docGuid: computerGuid(computer, d),
        update: save,
        publishedSeq: position,
      });
    });
    await flush();
  };

  const takesPoolSaveAndWait = async (
    computer: WaitRigComputer,
    artifactId: string,
    positionOfSave: () => number | undefined,
  ): Promise<void> => {
    const lane = await rig.computerLane(computer, artifactId);
    const d = document(artifactId);
    const save = Y.encodeStateAsUpdate(
      d.poolDoc,
      Y.encodeStateVector(d.computerDoc),
    );
    Y.applyUpdate(d.computerDoc, save);
    const position = positionOfSave();
    act(() => {
      deliverPositionedDocUpdate(lane, computer.epoch, {
        docGuid: computerGuid(computer, d),
        update: save,
        publishedSeq: position,
      });
    });
    await waitForWorkerOutcome(Promise.resolve(), computer.worker);
  };

  const rig: WaitRig = {
    epicId,
    tabId,
    controller,
    registry,
    spy,
    poolHandle,
    poolSession,
    documents,
    presentations,
    doc: document,
    poolLaneOf,
    openDocument: async (artifactId) => {
      shownIds.add(artifactId);
      await poolServes(document(artifactId));
    },
    closeDocument: async (artifactId) => {
      shownIds.delete(artifactId);
      tiles.get(artifactId)?.release();
      tiles.delete(artifactId);
      await waitForWorkerOutcome(Promise.resolve(), poolWorker);
      followTiles();
    },
    servingHostId: () => registry.peek(epicId)?.hostId ?? null,
    presentation: () => controller.readTabSnapshot(epicId, tabId).presentation,
    flush,
    waitForPoolUpdates: async (artifactId, count) => {
      const update = spy.waitForBodyUpdates(1, artifactId, count);
      const worker = spy.workers.at(1);
      assertTestFixture(worker, "expected the pool's runtime worker");
      await waitForWorkerOutcome(update, worker);
    },
    type: insertAtEnd,
    insert: insertAtEnd,
    shown: (artifactId) => paragraphsOf(shownFragment(artifactId)),
    hasUnsyncedEdits: () => registry.hasUnsyncedEdits(epicId),
    poolTakes: (artifactId) => {
      const d = document(artifactId);
      const lane = poolLaneOf(artifactId);
      const fresh = lane.updates.slice(d.poolTook);
      for (const { update } of fresh) Y.applyUpdate(d.poolDoc, update);
      d.poolTook = lane.updates.length;
      if (fresh.length > 0 && d.poolFirstBatch === null) {
        d.poolFirstBatch = documentParagraphs(artifactId, d.poolDoc);
      }
      return fresh.length;
    },
    poolAnswers: (artifactId) => {
      const d = document(artifactId);
      d.poolAnsweredTook = d.poolTook;
      let position: number | undefined;
      if (poolStatesPosition(artifactId)) {
        position = poolStandsAt(artifactId) + 1;
        poolPosition.set(artifactId, position);
      }
      return laneAnswer(poolLaneOf(artifactId), poolEpoch, {
        guid: d.poolGuid,
        doc: d.poolDoc,
        publishedSeq: position,
      });
    },
    poolAnswersAndWait: (artifactId) => {
      const d = document(artifactId);
      d.poolAnsweredTook = d.poolTook;
      let position: number | undefined;
      if (poolStatesPosition(artifactId)) {
        position = poolStandsAt(artifactId) + 1;
        poolPosition.set(artifactId, position);
      }
      return laneAnswerAndWait(poolLaneOf(artifactId), poolEpoch, {
        guid: d.poolGuid,
        doc: d.poolDoc,
        publishedSeq: position,
      });
    },
    poolAnswersWithoutPosition: (artifactId) => {
      const d = document(artifactId);
      d.poolAnsweredTook = d.poolTook;
      poolPosition.set(artifactId, poolStandsAt(artifactId) + 1);
      return laneAnswer(poolLaneOf(artifactId), poolEpoch, {
        guid: d.poolGuid,
        doc: d.poolDoc,
        publishedSeq: undefined,
      });
    },
    otherPersonTypesOnPool: async (artifactId, words) => {
      const d = document(artifactId);
      const before = Y.encodeStateVector(d.poolDoc);
      const paragraph = new Y.XmlElement("paragraph");
      paragraph.insert(0, [new Y.XmlText(words)]);
      const fragment = bodyOf(artifactId, d.poolDoc);
      fragment.insert(fragment.length, [paragraph]);
      await act(async () => {
        deliverDocUpdate(
          poolLaneOf(artifactId),
          poolEpoch,
          d.poolGuid,
          Y.encodeStateAsUpdate(d.poolDoc, before),
        );
        await Promise.resolve();
      });
      await flush();
    },
    otherPersonDeletesOnPool: async (artifactId, paragraphIndex) => {
      const d = document(artifactId);
      const before = Y.encodeStateVector(d.poolDoc);
      bodyOf(artifactId, d.poolDoc).delete(paragraphIndex, 1);
      await act(async () => {
        deliverDocUpdate(
          poolLaneOf(artifactId),
          poolEpoch,
          d.poolGuid,
          Y.encodeStateAsUpdate(d.poolDoc, before),
        );
        await Promise.resolve();
      });
      await flush();
    },
    beginReturn: ({ sessionIndex, explicit }) => {
      if (explicit) controller.openOnOriginalHost(epicId);
      else {
        authority.connectComputer(COMPUTER_HOST_ID);
        authority.advance(RETURN_TO_TARGET_STABILITY_MS);
      }
      return openCandidate(sessionIndex);
    },
    beginReturnAndWait: async ({ sessionIndex, explicit }) => {
      if (explicit) controller.openOnOriginalHost(epicId);
      else {
        authority.connectComputer(COMPUTER_HOST_ID);
        authority.advance(RETURN_TO_TARGET_STABILITY_MS);
      }
      return openCandidateAndWait(sessionIndex);
    },
    triggerReturn: async ({ sessionIndex, explicit }) => {
      if (explicit) controller.openOnOriginalHost(epicId);
      else {
        authority.connectComputer(COMPUTER_HOST_ID);
        authority.advance(RETURN_TO_TARGET_STABILITY_MS);
      }
      const session = await spy.waitForSession(sessionIndex);
      const worker = spy.workers.at(sessionIndex);
      assertTestFixture(session, "expected the computer's candidate session");
      assertTestFixture(worker, "expected the computer's candidate worker");
      return {
        session,
        worker,
        epoch: `${name}-computer-${String(sessionIndex)}`,
        index: sessionIndex,
      };
    },
    candidateAt: (sessionIndex) => {
      const session = spy.sessions.at(sessionIndex);
      const worker = spy.workers.at(sessionIndex);
      assertTestFixture(session, "expected the candidate session");
      assertTestFixture(worker, "expected the candidate worker");
      return {
        session,
        worker,
        epoch: `${name}-computer-${String(sessionIndex)}`,
        index: sessionIndex,
      };
    },
    candidatePublishesRecords: (computer) => {
      const { session } = computer;
      assertPoolTaskLanes(session, "expected the candidate lanes");
      act(() => {
        session.state.onConnectionStatus("open", null, null, null);
        session.state.onSnapshot(
          stateSnapshot(computer.epoch, artifactIds, []),
        );
      });
    },
    poolTaskStateChanges: async (artifactId) => {
      assertPoolTaskLanes(poolSession, "expected the pool's lanes");
      poolStateSeq += 1;
      const frame = epicStateSubscribeServerFrameSchemaV11.parse({
        kind: "delta",
        hasBinaryPayload: false,
        authorityEpoch: poolEpoch,
        seq: poolStateSeq,
        artifactUpserts: [
          {
            ...specRecord(artifactId),
            title: `Document revised ${String(poolStateSeq)}`,
            updatedAt: 1000 + poolStateSeq,
            revision: 1 + poolStateSeq,
          },
        ],
        artifactTombstones: [],
        commentThreadUpserts: [],
        commentThreadRemovals: [],
        epicMeta: null,
      });
      if (frame.kind !== "delta") throw new Error("expected a state delta");
      act(() => poolSession.state.onDelta(frame));
      await flush();
    },
    republishSelection: () => {
      authority.advance(0);
    },
    computerGoesAway: () => {
      authority.goCold(COMPUTER_HOST_ID);
    },
    computerComesBack: () => {
      authority.connectComputer(COMPUTER_HOST_ID);
      authority.advance(RETURN_TO_TARGET_STABILITY_MS);
    },
    selectComputer: (hostId) => {
      authority.connectComputer(hostId);
      authority.advance(RETURN_TO_TARGET_STABILITY_MS);
    },
    poolServesAgain: async (sessionIndex) => {
      const session = await spy.waitForSession(sessionIndex);
      const worker = spy.workers.at(sessionIndex);
      assertTestFixture(worker, "expected the returning pool worker");
      poolEpoch = `${name}-pool-${String(sessionIndex)}`;
      openPeerTask(
        session,
        { epoch: poolEpoch, side: "pool" },
        artifactIds,
        [],
      );
      for (const d of documents) {
        if (!shownIds.has(d.artifactId)) continue;
        const laneReady = spy.waitForBodyLane(
          sessionIndex,
          d.artifactId,
          undefined,
        );
        followTiles();
        const lane = await waitForWorkerOutcome(laneReady, worker);
        d.poolLane = lane;
        d.poolTook = 0;
        d.poolAnsweredTook = 0;
        act(() => deliverPoolDoc(lane, d));
      }
      await flush();
    },
    fencePoolAndWait: async () => {
      assertPoolTaskLanes(poolSession, "expected the original pool lanes");
      const { status } = poolSession;
      const fenced = waitForStoreState(
        poolHandle,
        () => poolHandle.store.getState().poolTaskStatus === "replace",
      );
      act(() => {
        status.onSnapshot(poolStatusLaneSnapshot(`${name}-new-epoch`), true);
      });
      await waitForWorkerOutcome(fenced, poolWorker);
    },
    poolReplacesAndWait: async (sessionIndex) => {
      const session = await spy.waitForSession(sessionIndex);
      const worker = spy.workers.at(sessionIndex);
      assertTestFixture(worker, "expected the returning pool worker");
      poolEpoch = `${name}-pool-${String(sessionIndex)}`;
      const installed = waitForRegistry(() => {
        const mounted = registry.peek(epicId);
        return mounted !== null && mounted !== poolHandle;
      });
      openPeerTask(
        session,
        { epoch: poolEpoch, side: "pool" },
        artifactIds,
        [],
      );
      await waitForWorkerOutcome(installed, worker);
      const current = registry.peek(epicId);
      assertTestFixture(current, "expected a mounted replacement pool");
      return current;
    },
    poolDeletesAndAnswers: async (artifactId, order) => {
      assertPoolTaskLanes(poolSession, "expected the pool's lanes");
      const d = document(artifactId);
      poolStateSeq += 1;
      const tombstone = epicStateSubscribeServerFrameSchemaV11.parse({
        kind: "delta",
        hasBinaryPayload: false,
        authorityEpoch: poolEpoch,
        seq: poolStateSeq,
        artifactUpserts: [],
        artifactTombstones: [
          {
            kind: "spec",
            id: artifactId,
            title: `Document ${artifactId}`,
            deletedAt: "2026-11-28T00:00:00.000Z",
            revision: 2,
          },
        ],
        commentThreadUpserts: [],
        commentThreadRemovals: [],
        epicMeta: null,
      });
      if (tombstone.kind !== "delta") throw new Error("expected a state delta");
      const lane = poolLaneOf(artifactId);
      d.poolAnsweredTook = d.poolTook;
      const news = (): void => poolSession.state.onDelta(tombstone);
      const answer = (): void =>
        deliverDocAck(
          lane,
          poolEpoch,
          d.poolGuid,
          encodeDocStateVectorBase64(d.poolDoc),
        );
      await act(async () => {
        if (order === "deletion first") {
          news();
          answer();
        } else {
          answer();
          news();
        }
        await Promise.resolve();
      });
      await flush();
    },
    computerCloudBack: (computer) => {
      const { session } = computer;
      assertPoolTaskLanes(session, "expected the computer's lanes");
      const frame = epicStatusSubscribeServerFrameSchemaV11.parse({
        kind: "cloudSyncStatus",
        hasBinaryPayload: false,
        authorityEpoch: computer.epoch,
        status: "connected",
      });
      if (frame.kind !== "cloudSyncStatus") throw new Error("expected a frame");
      act(() => session.status.onTransition(frame, true));
    },
    holdChatCreation: async () => {
      act(() => {
        beginPendingChatCreation(epicId, {
          chatId: `chat-${name}`,
          hostId: POOL_HOST_ID,
          parentChatId: null,
          title: "",
          ownerUserId: "synthetic-user",
        });
      });
      await flush();
      expect(poolHandle.store.getState().holdsPendingChatCreations).toBe(true);
    },
    parkPoolReads: () => {
      const worker = spy.workers.at(1);
      assertTestFixture(worker, "expected the pool's worker");
      worker.setDelivery("queued");
      poolReadsParked = true;
    },
    releasePoolReads: async () => {
      poolReadsParked = false;
      spy.workers.at(1)?.setDelivery("sync");
      await flush();
    },
    computerTakesPoolSaveWhileTyping: async (computer, artifactId, keys) => {
      const lane = await rig.computerLane(computer, artifactId);
      const d = document(artifactId);
      const save = Y.encodeStateAsUpdate(
        d.poolDoc,
        Y.encodeStateVector(d.computerDoc),
      );
      Y.applyUpdate(d.computerDoc, save);
      const position = takesInPoolText(artifactId);
      await act(async () => {
        insertAtEnd(artifactId, keys.before);
        deliverPositionedDocUpdate(lane, computer.epoch, {
          docGuid: computerGuid(computer, d),
          update: save,
          publishedSeq: position,
        });
        insertAtEnd(artifactId, keys.after);
        await Promise.resolve();
      });
      await flush();
    },
    poolConnectionBreaks: async (artifactId) => {
      const d = document(artifactId);
      const lane = poolLaneOf(artifactId);
      act(() =>
        lane.callbacks.onConnectionStatus("reconnecting", null, null, null),
      );
      await flush();
      await act(async () => {
        lane.callbacks.onConnectionStatus("open", null, null, null);
        deliverPoolDoc(lane, d);
        await Promise.resolve();
      });
      await flush();
    },
    poolDocumentComesBack: async (artifactId) => {
      const d = document(artifactId);
      const lane = poolLaneOf(artifactId);
      const worker = spy.workers.at(1);
      assertTestFixture(worker, "expected the pool worker");
      await act(async () => {
        lane.callbacks.onConnectionStatus("open", null, null, null);
        deliverPoolDoc(lane, d);
        await Promise.resolve();
      });
      await waitForWorkerOutcome(Promise.resolve(), worker);
    },
    poolConnectionReturnsAt: async (
      artifactId,
      { how, position, beforeReturn, afterEach },
    ) => {
      const d = document(artifactId);
      const lane = poolLaneOf(artifactId);
      act(() =>
        lane.callbacks.onConnectionStatus(
          how === "closes" ? "closed" : "reconnecting",
          null,
          null,
          null,
        ),
      );
      await flush();
      rig.poolTakes(artifactId);
      d.poolAnsweredTook = d.poolTook;
      poolPosition.set(artifactId, position);
      const live = (): CapturedPoolBodyLane | undefined =>
        poolSession.bodyLanes.findLast(
          (candidate) =>
            candidate.artifactId === artifactId && !candidate.closed,
        );
      const serving = live();
      assertTestFixture(serving, "expected the pool's body lane");
      d.poolLane = serving;
      if (beforeReturn !== null) await beforeReturn();
      // With `afterEach`, the worker's messages to the window are held and
      // released one at a time, and the window is free to act after each.
      const worker = spy.workers.at(1);
      assertTestFixture(worker, "expected the pool's worker");
      if (afterEach !== null) worker.setDelivery("queued");
      await act(async () => {
        serving.callbacks.onConnectionStatus("open", null, null, null);
        deliverPoolDoc(serving, d);
        await Promise.resolve();
      });
      if (afterEach === null) {
        await flush();
        return;
      }
      for (let step = 0; step < 500; step += 1) {
        const delivered = await act(() => worker.deliverNext());
        if (!delivered) break;
        afterEach();
      }
      worker.setDelivery("sync");
      await flush();
    },
    otherPersonTypesOnPoolAt: async (artifactId, words, position) => {
      const d = document(artifactId);
      const before = Y.encodeStateVector(d.poolDoc);
      const paragraph = new Y.XmlElement("paragraph");
      paragraph.insert(0, [new Y.XmlText(words)]);
      const fragment = bodyOf(artifactId, d.poolDoc);
      fragment.insert(fragment.length, [paragraph]);
      poolPosition.set(artifactId, position);
      await act(async () => {
        deliverPositionedDocUpdate(poolLaneOf(artifactId), poolEpoch, {
          docGuid: d.poolGuid,
          update: Y.encodeStateAsUpdate(d.poolDoc, before),
          publishedSeq: position,
        });
        await Promise.resolve();
      });
      await flush();
    },
    cloudBringsComputerLinesToPool: async (artifactId) => {
      const d = document(artifactId);
      const update = Y.encodeStateAsUpdate(
        d.computerDoc,
        Y.encodeStateVector(d.poolDoc),
      );
      Y.applyUpdate(d.poolDoc, update);
      await act(async () => {
        deliverDocUpdate(poolLaneOf(artifactId), poolEpoch, d.poolGuid, update);
        await Promise.resolve();
      });
      await flush();
    },
    computerAlreadyHolds: (artifactId) => {
      const d = document(artifactId);
      Y.applyUpdate(d.computerDoc, Y.encodeStateAsUpdate(d.poolDoc));
      takesInPoolText(artifactId);
    },
    otherWindowTypesOnComputer: async (computer, artifactId, words) => {
      const lane = await rig.computerLane(computer, artifactId);
      const d = document(artifactId);
      const before = Y.encodeStateVector(d.computerDoc);
      const paragraph = new Y.XmlElement("paragraph");
      paragraph.insert(0, [new Y.XmlText(words)]);
      const fragment = bodyOf(artifactId, d.computerDoc);
      fragment.insert(fragment.length, [paragraph]);
      await act(async () => {
        deliverDocUpdate(
          lane,
          computer.epoch,
          computerGuid(computer, d),
          Y.encodeStateAsUpdate(d.computerDoc, before),
        );
        await Promise.resolve();
      });
      await flush();
    },
    openCandidate,
    poolSettles: async (artifactId) => {
      for (let pass = 0; pass < 20; pass += 1) {
        await flush();
        const d = document(artifactId);
        const taken = rig.poolTakes(artifactId);
        // A batch taken earlier and never answered is answered too.
        if (taken === 0 && d.poolAnsweredTook === d.poolTook) return;
        await rig.poolAnswers(artifactId);
      }
    },
    computerLearnsRecord: async (computer, artifactId) => {
      missingOnComputer.delete(artifactId);
      await deliverStateDelta(computer, {
        upsert: artifactId,
        tombstone: null,
      });
    },
    computerRecordsDeleted: async (computer, artifactId) => {
      deletedOnComputer.add(artifactId);
      await deliverStateDelta(computer, {
        upsert: null,
        tombstone: artifactId,
      });
    },
    computerRefusesUnknown: async (computer, artifactId) => {
      const lane = computer.session.bodyLanes.findLast(
        (l) => l.artifactId === artifactId && !l.closed,
      );
      if (lane === undefined) return;
      const frame = artifactSubscribeServerFrameSchemaV13.parse({
        kind: "unavailable",
        hasBinaryPayload: false,
        authorityEpoch: computer.epoch,
        artifactId,
        code: "artifactNotFound",
        reason: "the computer does not know the document",
        terminal: true,
      });
      if (frame.kind !== "unavailable") throw new Error("expected a frame");
      act(() => lane.callbacks.onUnavailable(frame));
      await flush();
    },
    poolDies: () => {
      const fatal = fatals.at(1);
      assertTestFixture(fatal, "expected the pool's worker");
      act(() => fatal());
    },
    computerDies: (computer) => {
      const fatal = fatals.at(computer.index);
      assertTestFixture(fatal, "expected the candidate's worker");
      act(() => fatal());
    },
    computerDiesAndWait: async (computer) => {
      const fatal = fatals.at(computer.index);
      assertTestFixture(fatal, "expected the candidate's worker");
      await act(async () => {
        fatal();
        await vi.advanceTimersByTimeAsync(0);
      });
    },
    openCandidateAndWait: (sessionIndex) => openCandidateAndWait(sessionIndex),
    computerLosesCloud: (computer) => {
      const { session } = computer;
      assertPoolTaskLanes(session, "expected the computer's lanes");
      const frame = epicStatusSubscribeServerFrameSchemaV11.parse({
        kind: "cloudSyncStatus",
        hasBinaryPayload: false,
        authorityEpoch: computer.epoch,
        status: "disconnected",
      });
      if (frame.kind !== "cloudSyncStatus") throw new Error("expected a frame");
      act(() => session.status.onTransition(frame, true));
    },
    computerRefusesTask: (computer) => closeDenied(computer.session, "state"),
    computerCannotServe: async (computer, artifactId, code) => {
      const lane = await rig.computerLane(computer, artifactId);
      const frame = artifactSubscribeServerFrameSchemaV13.parse({
        kind: "unavailable",
        hasBinaryPayload: false,
        authorityEpoch: computer.epoch,
        artifactId,
        code,
        reason: "the computer cannot serve the document",
        terminal: true,
      });
      if (frame.kind !== "unavailable") throw new Error("expected a frame");
      act(() => lane.callbacks.onUnavailable(frame));
      await flush();
    },
    computerSeedsReadOnly: async (computer, artifactId) => {
      const lane = await rig.computerLane(computer, artifactId);
      const d = document(artifactId);
      await act(async () => {
        deliverPositionedDoc(lane, computer.epoch, {
          docGuid: computerGuid(computer, d),
          doc: d.computerDoc,
          publishedSeq: computerStates(artifactId),
          readOnly: true,
        });
        await Promise.resolve();
      });
      await flush();
    },
    computerLane: async (computer, artifactId) => {
      const worker = spy.workers.at(computer.index);
      assertTestFixture(worker, "expected the computer runtime worker");
      const lane = await waitForWorkerOutcome(
        spy.waitForBodyLane(computer.index, artifactId, undefined),
        worker,
      );
      if (lane.authorityEpoch !== computer.epoch)
        throw new Error("expected the computer's body lane");
      return lane;
    },
    computerSeeds: async (computer, artifactId) => {
      const lane = await rig.computerLane(computer, artifactId);
      const d = document(artifactId);
      act(() => {
        deliverPositionedDoc(lane, computer.epoch, {
          docGuid: computerGuid(computer, d),
          doc: d.computerDoc,
          publishedSeq: computerStates(artifactId),
          readOnly: undefined,
        });
      });
      await flush();
    },
    computerSeedsAndWait: async (computer, artifactId) => {
      const lane = await rig.computerLane(computer, artifactId);
      const d = document(artifactId);
      act(() => {
        deliverPositionedDoc(lane, computer.epoch, {
          docGuid: computerGuid(computer, d),
          doc: d.computerDoc,
          publishedSeq: computerStates(artifactId),
          readOnly: undefined,
        });
      });
      await waitForWorkerOutcome(Promise.resolve(), computer.worker);
    },
    computerSeedsAndWaitWithInterruption: async (
      computer,
      artifactId,
      afterDelivery,
    ) => {
      const lane = await rig.computerLane(computer, artifactId);
      const d = document(artifactId);
      act(() => {
        deliverPositionedDoc(lane, computer.epoch, {
          docGuid: computerGuid(computer, d),
          doc: d.computerDoc,
          publishedSeq: computerStates(artifactId),
          readOnly: undefined,
        });
        afterDelivery();
      });
      await waitForWorkerOutcome(Promise.resolve(), computer.worker);
    },
    computerSeedsAtMinor: async (computer, artifactId, servedMinor) => {
      const lane = await rig.computerLane(computer, artifactId);
      const d = document(artifactId);
      act(() => {
        deliverPositionedDocAtMinor(
          lane,
          computer.epoch,
          {
            docGuid: computerGuid(computer, d),
            doc: d.computerDoc,
            publishedSeq: computerStates(artifactId),
            readOnly: undefined,
          },
          servedMinor,
        );
      });
      await waitForWorkerOutcome(Promise.resolve(), computer.worker);
    },
    computerTakesPoolSave: (computer, artifactId) =>
      takesPoolSave(computer, artifactId, () => takesInPoolText(artifactId)),
    computerTakesPoolSaveAndWait: (computer, artifactId) =>
      takesPoolSaveAndWait(computer, artifactId, () =>
        takesInPoolText(artifactId),
      ),
    computerAcknowledgesBodyUpdates: async (
      computer,
      artifactId,
      fromUpdate,
    ) => {
      const lane = await rig.computerLane(computer, artifactId);
      const d = document(artifactId);
      const carried = lane.updates.slice(fromUpdate);
      const first = carried.at(0);
      assertTestFixture(
        first,
        "expected a carried update on the computer lane",
      );
      for (const { update } of carried) Y.applyUpdate(d.computerDoc, update);
      computerPosition.set(artifactId, positionOfPoolText(artifactId));
      const coverageStateVectorBase64 = encodeDocStateVectorBase64(
        d.computerDoc,
      );
      const docGuids = new Set(carried.map(({ docGuid }) => docGuid));
      for (const docGuid of docGuids)
        deliverPositionedDocAck(lane, computer.epoch, {
          docGuid,
          coverageStateVectorBase64,
          publishedSeq: computerStates(artifactId),
        });
      await waitForWorkerOutcome(Promise.resolve(), computer.worker);
    },
    computerTakesPoolSaveAt: (computer, artifactId, position) =>
      takesPoolSave(computer, artifactId, () => {
        computerPosition.set(artifactId, position);
        return position;
      }),
    computerTakesPoolSaveAtAndWait: (computer, artifactId, position) =>
      takesPoolSaveAndWait(computer, artifactId, () => {
        computerPosition.set(artifactId, position);
        return position;
      }),
    computerServes: async (computer, artifactId) => {
      const lane = await rig.computerLane(computer, artifactId);
      const d = document(artifactId);
      let taken = 0;
      // Each answer lets the next batch out, so serve until a pass is quiet.
      for (let pass = 0; pass < 20; pass += 1) {
        await flush();
        const fresh = lane.updates.slice(computerTookByLane.get(lane) ?? 0);
        if (fresh.length === 0) break;
        computerTookByLane.set(lane, lane.updates.length);
        taken += fresh.length;
        for (const { update } of fresh) Y.applyUpdate(d.computerDoc, update);
        await laneAnswer(lane, computer.epoch, {
          guid: computerGuid(computer, d),
          doc: d.computerDoc,
          publishedSeq: undefined,
        });
      }
      return taken;
    },
  };
  return rig;
}

function computerGuid(computer: WaitRigComputer, d: WaitRigDocument): string {
  return `${computer.epoch}-guid-${d.artifactId}`;
}

export function deliverPositionedDoc(
  lane: CapturedPoolBodyLane,
  authorityEpoch: string,
  input: {
    readonly docGuid: string;
    readonly doc: Y.Doc;
    readonly publishedSeq: number | undefined;
    readonly readOnly: true | undefined;
  },
): void {
  deliverPositionedDocAtMinor(lane, authorityEpoch, input, 5);
}

function deliverPositionedDocAtMinor(
  lane: CapturedPoolBodyLane,
  authorityEpoch: string,
  {
    docGuid,
    doc,
    publishedSeq,
    readOnly,
  }: {
    readonly docGuid: string;
    readonly doc: Y.Doc;
    readonly publishedSeq: number | undefined;
    readonly readOnly: true | undefined;
  },
  servedMinor: number,
): void {
  const frame = artifactSubscribeServerFrameSchemaV15.parse({
    kind: "doc",
    hasBinaryPayload: true,
    authorityEpoch,
    artifactId: lane.artifactId,
    docGuid,
    stateVectorBase64: encodeDocStateVectorBase64(doc),
    ...(publishedSeq === undefined ? {} : { publishedSeq }),
    ...(readOnly === undefined ? {} : { readOnly }),
  });
  if (frame.kind !== "doc") throw new Error("expected artifact doc frame");
  const served = { ...frame, servedMinor };
  lane.callbacks.onDoc(
    publishedSeq === undefined ? frame : served,
    Y.encodeStateAsUpdate(doc),
  );
}

export function deliverPositionedDocAck(
  lane: CapturedPoolBodyLane,
  authorityEpoch: string,
  {
    docGuid,
    coverageStateVectorBase64,
    publishedSeq,
  }: {
    readonly docGuid: string;
    readonly coverageStateVectorBase64: string;
    readonly publishedSeq: number | undefined;
  },
): void {
  const frame = artifactSubscribeServerFrameSchemaV15.parse({
    kind: "docAck",
    hasBinaryPayload: false,
    authorityEpoch,
    artifactId: lane.artifactId,
    docGuid,
    coverageStateVectorBase64,
    ...(publishedSeq === undefined ? {} : { publishedSeq }),
  });
  if (frame.kind !== "docAck") throw new Error("expected coverage frame");
  lane.callbacks.onDocAck(frame);
}

function deliverDocAck(
  lane: CapturedPoolBodyLane,
  authorityEpoch: string,
  docGuid: string,
  coverageStateVectorBase64: string,
): void {
  deliverPositionedDocAck(lane, authorityEpoch, {
    docGuid,
    coverageStateVectorBase64,
    publishedSeq: undefined,
  });
}

function deliverPositionedDocUpdate(
  lane: CapturedPoolBodyLane,
  authorityEpoch: string,
  {
    docGuid,
    update,
    publishedSeq,
  }: {
    readonly docGuid: string;
    readonly update: Uint8Array;
    readonly publishedSeq: number | undefined;
  },
): void {
  const frame = artifactSubscribeServerFrameSchemaV15.parse({
    kind: "docUpdate",
    hasBinaryPayload: true,
    authorityEpoch,
    artifactId: lane.artifactId,
    docGuid,
    ...(publishedSeq === undefined ? {} : { publishedSeq }),
  });
  if (frame.kind !== "docUpdate") throw new Error("expected update frame");
  lane.callbacks.onDocUpdate(frame, update);
}

function deliverDocUpdate(
  lane: CapturedPoolBodyLane,
  authorityEpoch: string,
  docGuid: string,
  update: Uint8Array,
): void {
  deliverPositionedDocUpdate(lane, authorityEpoch, {
    docGuid,
    update,
    publishedSeq: undefined,
  });
}
