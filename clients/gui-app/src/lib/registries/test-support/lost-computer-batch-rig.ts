/**
 * Rig for a batch in flight to a lost computer: a document open in one window, served by
 * a computer, then by the pool, then by the computer again. The registry, the
 * controller, the stores and the in-process workers are the app's; only the
 * servers' frames are scripted.
 *
 * The scripted computer answers as a real one does: its body is its journal
 * (what it took from the window) joined with the pool's revision of the room
 * by Yjs, and what it returns is whatever that join holds, so a word the
 * window sent to the pool is a second insertion on the computer.
 */
import { act, cleanup, waitFor } from "@testing-library/react";
import { expect, onTestFinished, vi } from "vitest";
import * as Y from "yjs";
import type { ArtifactSeedCoverage } from "@traycer/protocol/host/epic/artifact-subscribe";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { ArtifactStreamClient } from "@traycer-clients/shared/host-transport/artifact-stream-client";
import type { EpicStatusStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-status-stream-client";
import type { EpicStateStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-state-stream-client";
import type { IStreamClient } from "@traycer-clients/shared/host-transport/i-stream-client";
import type {
  IStreamSession,
  ServerFrameHandler,
  StatusChangeHandler,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import { absentLaneUnaries } from "@/stores/epics/open-epic/test-support/absent-lane-unaries";
import {
  createInProcessEpicRuntimeWorker,
  type InProcessEpicRuntimeWorker,
} from "@/stores/epics/open-epic/test-support/in-process-epic-runtime-worker";
import type { EpicLaneSelectionSources } from "@/stores/epics/open-epic/runtime/epic-replica-runtime";
import type { EpicRuntimeStreamFactories } from "@/stores/epics/open-epic/runtime/worker/epic-runtime-composition";
import { fakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import { epicStateSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/state-subscribe";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import {
  defaultTestEpicSessionEnvironment,
  installTestEpicSessionEnvironment,
  openTestEpicTab,
  setTestEffectiveHost,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import {
  assertTestFixture,
  poolStatusLaneSnapshot,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import { __resetEpicParkingForTests } from "@/lib/epics/epic-parking";
import { resetFakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityPlaneAnsweringForTests,
} from "@/stores/agent-activity-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { setDesktopEpicOwnershipBridge } from "@/lib/windows/desktop-epic-ownership";
import { encodeDocStateVectorBase64 } from "@/stores/epics/open-epic/runtime/dirty-watermark";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";
import {
  isMainToWorkerFrame,
  type BridgeCallResult,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { BridgeMessageEventLike } from "@traycer-clients/shared/replica-runtime/worker/bridge-transports";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { OpenEpicSessionRegistry } from "@/stores/epics/open-epic/session-registry";

export { POOL_HOST_ID, assertTestFixture };

export const COMPUTER_HOST_ID = "host-a";
/** The newest minor of the document stream: it has receipts and positions. */
export const CURRENT_MINOR = 5;
export const SEED_TEXT = "published words";

// ── Documents ───────────────────────────────────────────────────────────────

export function paragraphDoc(
  artifactId: string,
  paragraphs: readonly string[],
  clientId: number,
): Y.Doc {
  const doc = new Y.Doc();
  doc.clientID = clientId;
  doc.getXmlFragment(artifactBodyFragmentName(artifactId)).insert(
    0,
    paragraphs.map((text) => {
      const paragraph = new Y.XmlElement("paragraph");
      paragraph.insert(0, [new Y.XmlText(text)]);
      return paragraph;
    }),
  );
  return doc;
}

/** A copy of `source` under another client id: the same items, a new writer. */
export function copyOf(source: Y.Doc, clientId: number): Y.Doc {
  const copy = new Y.Doc();
  copy.clientID = clientId;
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(source));
  return copy;
}

/** Joins documents the way the cloud's room joins two copies of one room. */
export function joinDocs(clientId: number, ...docs: readonly Y.Doc[]): Y.Doc {
  const joined = new Y.Doc();
  joined.clientID = clientId;
  for (const doc of docs) Y.applyUpdate(joined, Y.encodeStateAsUpdate(doc));
  return joined;
}

export function paragraphTexts(fragment: Y.XmlFragment): string[] {
  return fragment.toArray().map((paragraph) => {
    if (!(paragraph instanceof Y.XmlElement)) {
      throw new Error("expected a body paragraph");
    }
    const text = paragraph.get(0);
    if (!(text instanceof Y.XmlText))
      throw new Error("expected paragraph text");
    return String(text.toJSON());
  });
}

export function firstParagraphText(fragment: Y.XmlFragment): Y.XmlText {
  const paragraph = fragment.get(0);
  const text = paragraph instanceof Y.XmlElement ? paragraph.get(0) : undefined;
  if (!(text instanceof Y.XmlText)) {
    throw new Error("expected text in the first paragraph");
  }
  return text;
}

export function paragraphTextAt(
  fragment: Y.XmlFragment,
  index: number,
): Y.XmlText {
  const paragraph = fragment.get(index);
  const text = paragraph instanceof Y.XmlElement ? paragraph.get(0) : undefined;
  if (!(text instanceof Y.XmlText)) {
    throw new Error(`expected text in paragraph ${String(index)}`);
  }
  return text;
}

export function appendParagraph(fragment: Y.XmlFragment, text: string): void {
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText(text)]);
  fragment.insert(fragment.length, [paragraph]);
}

/**
 * What a real computer does with a batch it takes: it compares the texts and
 * writes the difference under its own client id, so the window's own ids are
 * not in its copy.
 */
export function writeTexts(
  doc: Y.Doc,
  artifactId: string,
  texts: readonly string[],
): void {
  const fragment = doc.getXmlFragment(artifactBodyFragmentName(artifactId));
  doc.transact(() => {
    const current = paragraphTexts(fragment);
    texts.forEach((next, index) => {
      const before = current.at(index);
      if (before === undefined) {
        appendParagraph(fragment, next);
        return;
      }
      let head = 0;
      while (
        head < before.length &&
        head < next.length &&
        before[head] === next[head]
      )
        head += 1;
      let tail = 0;
      while (
        tail < before.length - head &&
        tail < next.length - head &&
        before[before.length - 1 - tail] === next[next.length - 1 - tail]
      )
        tail += 1;
      const text = paragraphTextAt(fragment, index);
      text.delete(head, before.length - head - tail);
      text.insert(head, next.slice(head, next.length - tail));
    });
    if (current.length > texts.length)
      fragment.delete(texts.length, current.length - texts.length);
  });
}

/** The receipt a computer sends for a copy that holds exactly `doc`. */
export function receiptOf(docGuid: string, doc: Y.Doc): ArtifactSeedCoverage {
  const bytes = Y.encodeSnapshot(Y.snapshot(doc));
  const binary = Array.from(bytes, (byte) => String.fromCharCode(byte)).join(
    "",
  );
  return { docGuid, snapshotBase64: btoa(binary) };
}

// ── Servers ─────────────────────────────────────────────────────────────────

export type BodySyncState = "syncing" | "synced";

export type ConnectionStatus = "open" | "reconnecting";

/** What a scripted server sends on one document's stream. */
export interface HoldLane {
  readonly artifactId: string;
  readonly authorityEpoch: string;
  /** Every batch the app sent on this stream while it was open. */
  readonly updates: Array<{
    readonly docGuid: string;
    readonly update: Uint8Array;
  }>;
  closed: boolean;
  /** The seed. A receipt or a position reaches the app only at a minor that has it. */
  doc(
    docGuid: string,
    doc: Y.Doc,
    extras: {
      readonly receipt: ArtifactSeedCoverage | null;
      readonly position: number | null;
      /** The server serves the copy without taking edits to it. */
      readonly readOnly: boolean;
    },
  ): void;
  /** The server cannot serve the body for the moment and will try again: not final. */
  unavailable(): void;
  /** The answer for everything `doc` holds. */
  docAck(docGuid: string, doc: Y.Doc, position: number | undefined): void;
  /** What the server says of its copy against the cloud; a document in its room has it, one on the chain never. */
  bodySync(state: BodySyncState): void;
  /** The cloud's copy, or anything else the server learns, reaches its copy. */
  docUpdate(
    docGuid: string,
    update: Uint8Array,
    position: number | undefined,
  ): void;
  setStatus(status: ConnectionStatus): void;
}

export interface HoldSession {
  status: EpicStatusStreamCallbacks | null;
  state: EpicStateStreamCallbacks | null;
  /** The minor of every document stream this session opens. */
  readonly minor: number;
  readonly bodyLanes: HoldLane[];
}

interface HoldSpy {
  readonly sessions: HoldSession[];
  readonly workers: InProcessEpicRuntimeWorker[];
}

/** How the read of the first session's confirmed state answers: as it does, with a rejection, or empty. */
export type FirstSessionRead = "works" | "rejects" | "empty";

/**
 * The first session's worker, with the call that reads what it carried
 * (`body/read-carry`) answered as `read()` says, and every other call passed
 * on untouched.
 */
function breakingReads(
  inner: RuntimeWorkerLike,
  read: () => FirstSessionRead,
): RuntimeWorkerLike {
  const listeners = new Set<(event: BridgeMessageEventLike) => void>();
  return {
    postMessage(message, transfer) {
      if (
        isMainToWorkerFrame(message) &&
        message.frame === "call" &&
        message.call.kind === "body/read-carry" &&
        read() !== "works"
      ) {
        const result: BridgeCallResult<unknown> =
          read() === "rejects"
            ? {
                outcome: "error",
                name: "Error",
                message: "the first session could not be read",
              }
            : { outcome: "ok", value: { bodies: [], complete: true } };
        const { callId } = message;
        queueMicrotask(() => {
          for (const listener of listeners)
            listener({ data: { frame: "result", callId, result } });
        });
        return;
      }
      inner.postMessage(message, transfer);
    },
    addEventListener(type, listener) {
      listeners.add(listener);
      inner.addEventListener(type, listener);
    },
    removeEventListener(type, listener) {
      listeners.delete(listener);
      inner.removeEventListener(type, listener);
    },
    terminate: () => inner.terminate(),
    onWorkerFault: (listener) => inner.onWorkerFault(listener),
  };
}

type FrameSender = (
  frame: Record<string, unknown>,
  bytes: Uint8Array | null,
) => void;

/**
 * The stream client of one connection, at the minor it negotiated. The frames
 * a test sends go through the app's own `ArtifactStreamClient`, which parses
 * them by that minor, and the batches the client sends back are recorded while
 * the stream is open and connected.
 */
function scriptedStreams(
  minor: number,
  wire: {
    readonly sent: HoldLane["updates"];
    readonly onOpen: (
      send: FrameSender,
      setStatus: (status: ConnectionStatus) => void,
    ) => void;
    readonly onClose: () => void;
  },
): IStreamClient<HostStreamRpcRegistry> {
  const version = () => ({ major: 1, minor });
  const openSession = (): IStreamSession => {
    let handler: ServerFrameHandler | null = null;
    let statusHandler: StatusChangeHandler | null = null;
    let reconnecting = false;
    wire.onOpen(
      (frame, bytes) => {
        if (handler === null) throw new Error("the stream has no handler yet");
        handler(
          {
            ...frame,
            kind: String(frame["kind"]),
            hasBinaryPayload: bytes !== null,
          },
          bytes,
        );
      },
      (status) => {
        reconnecting = status === "reconnecting";
        statusHandler?.(status, null, null, null);
      },
    );
    return {
      sendClientFrame: (envelope, payload) => {
        if (reconnecting) return;
        if (envelope.kind === "applyUpdate" && payload !== null)
          wire.sent.push({
            docGuid: String(envelope["docGuid"]),
            update: payload,
          });
      },
      onServerFrame: (next) => {
        handler = next;
      },
      onStatusChange: (next) => {
        statusHandler = next;
      },
      getNegotiatedSchemaVersion: version,
      hasSentOpenRequest: () => true,
      requestReconnect: () => undefined,
      close: wire.onClose,
    };
  };
  return {
    subscribe: () => {
      throw new Error("the body stream subscribes with a params provider");
    },
    subscribeWithParamsProvider: openSession,
    getMethodSchemaVersion: version,
  };
}

/** Each task session is one server; `minorOfHost` is its document-stream minor. */
function installHoldSpy(
  hostOfNextSession: () => string,
  minorOfHost: (hostId: string) => number,
  firstSessionRead: { current: FirstSessionRead },
): HoldSpy {
  const spy: HoldSpy = { sessions: [], workers: [] };
  __setEpicRuntimeWorkerFactoryForTests(() => {
    const own: { current: HoldSession | null } = { current: null };
    const ensureSession = (): HoldSession => {
      if (own.current !== null) return own.current;
      const session: HoldSession = {
        status: null,
        state: null,
        minor: minorOfHost(hostOfNextSession()),
        bodyLanes: [],
      };
      own.current = session;
      spy.sessions.push(session);
      return session;
    };
    const workerLaneSelection: EpicLaneSelectionSources = {
      support: () => "supported",
      subscribeSupport: () => () => undefined,
      unaries: absentLaneUnaries(),
      stateStreamClientFactory: (_epicId, callbacks) => {
        ensureSession().state = callbacks;
        return { close: () => undefined };
      },
      statusStreamClientFactory: (_epicId, callbacks) => {
        ensureSession().status = callbacks;
        return { close: () => undefined };
      },
      artifactStreamClientFactory: (request) => {
        const session = ensureSession();
        const wire: {
          send: FrameSender | null;
          setStatus: ((status: ConnectionStatus) => void) | null;
        } = { send: null, setStatus: null };
        const send: FrameSender = (frame, bytes) => {
          if (wire.send === null) throw new Error("the stream has not opened");
          wire.send(frame, bytes);
        };
        const base = {
          authorityEpoch: request.authorityEpoch,
          artifactId: request.artifactId,
        };
        const lane: HoldLane = {
          artifactId: request.artifactId,
          authorityEpoch: request.authorityEpoch,
          updates: [],
          closed: false,
          doc: (docGuid, doc, extras) =>
            send(
              {
                kind: "doc",
                ...base,
                docGuid,
                stateVectorBase64: encodeDocStateVectorBase64(doc),
                ...(extras.position === null
                  ? {}
                  : { publishedSeq: extras.position }),
                ...(extras.readOnly ? { readOnly: true } : {}),
                ...(extras.receipt === null
                  ? {}
                  : { seedCoverage: extras.receipt }),
              },
              Y.encodeStateAsUpdate(doc),
            ),
          bodySync: (state) => send({ kind: "bodySync", ...base, state }, null),
          unavailable: () =>
            send(
              {
                kind: "unavailable",
                ...base,
                code: "bodyUnavailable",
                reason: "the room is retrying",
                terminal: false,
              },
              null,
            ),
          docUpdate: (docGuid, update, position) =>
            send(
              {
                kind: "docUpdate",
                ...base,
                docGuid,
                ...(position === undefined ? {} : { publishedSeq: position }),
              },
              update,
            ),
          docAck: (docGuid, doc, position) =>
            send(
              {
                kind: "docAck",
                ...base,
                docGuid,
                coverageStateVectorBase64: encodeDocStateVectorBase64(doc),
                ...(position === undefined ? {} : { publishedSeq: position }),
              },
              null,
            ),
          setStatus: (status) => wire.setStatus?.(status),
        };
        const client = new ArtifactStreamClient({
          ...request,
          wsStreamClient: scriptedStreams(session.minor, {
            sent: lane.updates,
            onOpen: (next, setStatus) => {
              wire.send = next;
              wire.setStatus = setStatus;
            },
            onClose: () => {
              lane.closed = true;
            },
          }),
        });
        session.bodyLanes.push(lane);
        return client;
      },
    };
    const factories: EpicRuntimeStreamFactories = {
      streamClientFactory: () => ({
        applyUpdate: () => undefined,
        awareness: () => undefined,
        applyArtifactRoomUpdate: () => undefined,
        artifactRoomAwareness: () => undefined,
        retryMigration: () => undefined,
        close: () => undefined,
      }),
      laneSelection: workerLaneSelection,
    };
    const worker = createInProcessEpicRuntimeWorker(factories);
    spy.workers.push(worker);
    const created = worker.createWorker();
    return spy.workers.length === 1
      ? breakingReads(created, () => firstSessionRead.current)
      : created;
  });
  return spy;
}

/** Connections the main thread opens: each answers its host's minor before any stream is open. */
function installHoldTransports(minorOfHost: (hostId: string) => number): void {
  installTestEpicSessionEnvironment({
    ...defaultTestEpicSessionEnvironment(),
    openTransport: (hostId) => {
      const transport = fakeDurableStreamTransports().opener(hostId);
      return {
        ...transport,
        wsStreamClient: {
          ...transport.wsStreamClient,
          getMethodSchemaVersion: (method) =>
            method === "artifact.subscribe"
              ? { major: 1, minor: minorOfHost(hostId) }
              : null,
        },
      };
    },
  });
}

function assertHoldLanes(
  session: HoldSession | undefined,
  message: string,
): asserts session is HoldSession & {
  status: EpicStatusStreamCallbacks;
  state: EpicStateStreamCallbacks;
} {
  if (
    session === undefined ||
    session.status === null ||
    session.state === null
  )
    throw new Error(message);
}

function taskStateSnapshot(authorityEpoch: string, artifactId: string) {
  const frame = epicStateSubscribeServerFrameSchemaV11.parse({
    kind: "snapshot",
    hasBinaryPayload: false,
    basis: "cold",
    authorityEpoch,
    position: 0,
    reconciledWithCloud: false,
    epicMeta: { revision: 0, meta: { title: "Hold task", updatedAt: 1000 } },
    artifactRecords: [
      {
        kind: "spec",
        id: artifactId,
        folderName: `${artifactId}-folder`,
        title: "Synthetic artifact",
        createdAt: 1000,
        updatedAt: 1000,
        createdManually: true,
        parentId: null,
        revision: 1,
      },
    ],
    deletedArtifacts: [],
    roleClaims: { revision: 0, claims: [] },
    commentThreads: [],
  });
  if (frame.kind !== "snapshot") throw new Error("expected a state snapshot");
  return frame;
}

// ── Suite setup ─────────────────────────────────────────────────────────────

export interface HoldSuiteState {
  previousWorkerFactory: (() => RuntimeWorkerLike) | null;
}

export function resetHoldSuite(state: HoldSuiteState): void {
  window.localStorage.clear();
  __getOpenEpicRegistryForTests().disposeAll();
  __resetEpicParkingForTests();
  __setAgentActivityPlaneAnsweringForTests();
  resetFakeDurableStreamTransports();
  installTestEpicSessionEnvironment(defaultTestEpicSessionEnvironment());
  setTestEffectiveHost(COMPUTER_HOST_ID, true);
  state.previousWorkerFactory = getEpicRuntimeWorkerFactoryOverride();
}

export function cleanupHoldSuite(state: HoldSuiteState): void {
  cleanup();
  __getOpenEpicRegistryForTests().disposeAll();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  __resetEpicParkingForTests();
  __resetAgentActivityStoreForTests();
  useSelectionAuthorityStore.getState().reset();
  __setEpicRuntimeWorkerFactoryForTests(state.previousWorkerFactory);
  setDesktopEpicOwnershipBridge(null);
  useAuthStore.setState({
    status: "signed-out",
    profile: null,
    contextMetadata: null,
  });
  vi.restoreAllMocks();
  vi.useRealTimers();
}

// ── The rig ─────────────────────────────────────────────────────────────────

export interface HoldHost {
  readonly hostId: string;
  readonly epoch: string;
  readonly session: HoldSession;
  readonly handle: OpenEpicStoreHandle;
  readonly lane: HoldLane;
  /** The copy's text after each frame the window sent it that added something the copy did not have. */
  readonly addedTexts: string[];
}

export interface HoldRig {
  readonly epicId: string;
  readonly artifactId: string;
  readonly registry: OpenEpicSessionRegistry;
  /** The first host: the computer the window starts on, unless the case starts on the pool. */
  readonly computer: HoldHost;
  /** The seed the computer served, under the computer's client id. */
  readonly seed: Y.Doc;
  readonly clientIds: {
    readonly computer: number;
    readonly pool: number;
    readonly returned: number;
  };
  /** A document the rig destroys when the test ends. */
  own: <T extends Y.Doc>(doc: T) => T;
  /** The person edits the body their tile shows. */
  edit: (change: (fragment: Y.XmlFragment) => void) => void;
  shown: () => string[] | null;
  shownBy: () => string | null;
  held: () => string | null;
  unsynced: () => boolean;
  /** Runs every worker until nothing it owes is pending. */
  flush: () => Promise<void>;
  /** The minor `hostId` speaks from its next session on (a restarted computer may speak another). */
  setMinor: (hostId: string, minor: number) => void;
  /** The effective host changes and that host's task opens. */
  openHost: (hostId: string, epoch: string) => Promise<HoldHost>;
  /**
   * The server's task lane states a new authority epoch: the server is replaced
   * by another one of the same kind, and the app opens a task on it.
   */
  replaceHost: (host: HoldHost, epoch: string) => Promise<HoldHost>;
  /** The lane stops answering but the session is not replaced. */
  dropLane: (host: HoldHost) => void;
  /** The same lane reports itself open again, with no new session. */
  reopenLane: (host: HoldHost) => void;
  /** The read of what the first session confirmed answers as `mode` says, from now on. */
  readFirstSession: (mode: FirstSessionRead) => void;
  /** How many servers the window has opened a task on. */
  sessionCount: () => number;
  /** The server says the document is unavailable for the moment, not for good. */
  unavailable: (host: HoldHost) => Promise<void>;
  /** The server says its copy is `syncing` or `synced` with the cloud. */
  says: (host: HoldHost, state: BodySyncState) => Promise<void>;
  /** The cloud's copy reaches the server: `update` is applied to `doc` and sent on. */
  learns: (
    host: HoldHost,
    docGuid: string,
    doc: Y.Doc,
    update: Uint8Array,
  ) => Promise<void>;
  /** The same, and the copy now derives from `position` on the chain. */
  learnsAt: (
    host: HoldHost,
    frame: {
      readonly docGuid: string;
      readonly doc: Y.Doc;
      readonly update: Uint8Array;
      readonly position: number;
    },
  ) => Promise<void>;
  /** The server answers the batch it has taken, covering `doc`. */
  acknowledge: (host: HoldHost, docGuid: string, doc: Y.Doc) => Promise<void>;
  /** The same, stating `position` on the chain for the revision the batch landed in. */
  acknowledgeAt: (
    host: HoldHost,
    docGuid: string,
    doc: Y.Doc,
    position: number,
  ) => Promise<void>;
  /**
   * The server serves `doc` and then takes and answers whatever the window
   * sends it. Returns the step that takes what the window has sent since.
   */
  serve: (
    host: HoldHost,
    frame: {
      readonly docGuid: string;
      readonly doc: Y.Doc;
      readonly receipt: ArtifactSeedCoverage | null;
      /** The position the copy states, when the server's minor has one. */
      readonly position?: number;
      /** What the server says of the copy against the cloud, after the copy; none for a document on the chain. */
      readonly bodySync?: BodySyncState;
      /** The copy is served without taking edits to it. */
      readonly readOnly?: boolean;
      /** False: the server does not take or answer what the window sends it, until another copy of the document is served. */
      readonly answers?: boolean;
    },
  ) => Promise<() => Promise<void>>;
}

/** A stable base for the client ids of one test, with room for the ids a test derives from it. */
function clientBaseFor(name: string): number {
  let hash = 7;
  for (const character of name)
    hash = (hash * 31 + character.charCodeAt(0)) % 90000;
  return 1000 + hash * 100;
}

export async function openHoldRig(options: {
  readonly name: string;
  readonly firstGuid: string;
  /** The host that serves the window first: the computer unless a case says the pool. */
  readonly firstHostId?: string;
  /** The paragraphs the document starts with; the first is `SEED_TEXT`. */
  readonly seedParagraphs?: readonly string[];
  /** The document-stream minor each host speaks, by host id; the newest otherwise. */
  readonly minors?: Readonly<Record<string, number>>;
}): Promise<HoldRig> {
  const { name } = options;
  const firstHostId = options.firstHostId ?? COMPUTER_HOST_ID;
  const epicId = `epic-${name}`;
  const artifactId = `spec-${name}`;
  const firstEpoch = `${name}-computer-epoch`;
  useAuthStore.setState({
    status: "signed-in",
    profile: {
      userId: "synthetic-user",
      userName: "synthetic-user",
      email: "synthetic-user",
    },
    contextMetadata: { userId: "synthetic-user", username: "synthetic-user" },
  });
  const registry = __getOpenEpicRegistryForTests();
  // Which host the next session opens for, and the minor each host speaks.
  const hostOf = { next: firstHostId };
  const minors = new Map<string, number>(
    Object.entries(options.minors ?? {}).map(([hostId, minor]) => [
      hostId,
      minor,
    ]),
  );
  const minorOfHost = (hostId: string) => minors.get(hostId) ?? CURRENT_MINOR;
  installHoldTransports(minorOfHost);
  const firstSessionRead: { current: FirstSessionRead } = { current: "works" };
  const spy = installHoldSpy(() => hostOf.next, minorOfHost, firstSessionRead);
  setTestEffectiveHost(firstHostId, true);
  openTestEpicTab(`tab-${name}`, epicId, "Hold task");
  getEpicSessionController().attachSurface(epicId, `tab-${name}`);

  // Client ids come from the name, so two writers' words at one place end in
  // the same order whichever rows ran before.
  const clientBase = clientBaseFor(name);
  const clientIds = {
    computer: clientBase,
    pool: clientBase + 1,
    returned: clientBase + 3,
  };
  const owned: Y.Doc[] = [];
  const own = <T extends Y.Doc>(doc: T): T => {
    owned.push(doc);
    return doc;
  };
  onTestFinished(() => {
    for (const doc of owned) doc.destroy();
  });

  // The tile: it shows and writes the held body while one is held, and the
  // current handle's otherwise.
  const tile: {
    handle: OpenEpicStoreHandle | null;
    release: () => void;
  } = { handle: null, release: () => {} };
  const followTile = () => {
    const current = registry.peek(epicId);
    const shownBy =
      registry.heldArtifactBody(epicId, artifactId)?.source ?? current;
    if (shownBy === null || shownBy === tile.handle) return;
    const releasePrevious = tile.release;
    const releaseLease = shownBy.store
      .getState()
      .acquireArtifactBodyLease(artifactId);
    const unmount = shownBy.observeMountedBody?.(artifactId);
    const stopWriter = shownBy.registerBodyWriter?.(
      artifactId,
      () => undefined,
    );
    tile.handle = shownBy;
    tile.release = () => {
      stopWriter?.();
      unmount?.();
      releaseLease();
    };
    releasePrevious();
  };
  onTestFinished(() => tile.release());
  const fragment = () => {
    followTile();
    const body = tile.handle?.store.getState().getArtifactFragment(artifactId);
    assertTestFixture(body, "expected the tile's body");
    return body;
  };
  const flush = async () => {
    for (let pass = 0; pass < 6; pass += 1) {
      await act(async () => {
        for (const worker of spy.workers) await worker.flush();
      });
    }
    followTile();
  };

  const bodyOf = (doc: Y.Doc) =>
    doc.getXmlFragment(artifactBodyFragmentName(artifactId));

  // `index` is the position of the session the app opens for this host.
  const openHostAt = async (
    index: number,
    hostId: string,
    epoch: string,
  ): Promise<HoldHost> => {
    const previous = registry.peek(epicId);
    hostOf.next = hostId;
    setTestEffectiveHost(hostId, true);
    await waitFor(() => expect(spy.sessions).toHaveLength(index + 1));
    const session = spy.sessions.at(index);
    assertHoldLanes(session, "expected the next host's lanes");
    act(() => {
      session.status.onConnectionStatus("open", null, null, null);
      session.state.onConnectionStatus("open", null, null, null);
      session.status.onSnapshot(poolStatusLaneSnapshot(epoch), true);
      session.state.onSnapshot(taskStateSnapshot(epoch, artifactId));
    });
    await waitFor(() => {
      const current = registry.peek(epicId);
      expect(current).not.toBeNull();
      expect(current).not.toBe(previous);
    });
    const handle = registry.peek(epicId);
    assertTestFixture(handle, "expected the next host's handle");
    followTile();
    const liveLane = () =>
      session.bodyLanes.find(
        (lane) =>
          lane.artifactId === artifactId &&
          lane.authorityEpoch === epoch &&
          !lane.closed,
      );
    await waitFor(() => expect(liveLane()).toBeDefined());
    const lane = liveLane();
    assertTestFixture(lane, "expected the next host's body lane");
    return { hostId, epoch, session, handle, lane, addedTexts: [] };
  };

  const openHost = (hostId: string, epoch: string) =>
    openHostAt(spy.sessions.length, hostId, epoch);

  // The first host opens and serves the seed.
  await waitFor(() => expect(spy.sessions).toHaveLength(1));
  const firstSession = spy.sessions.at(0);
  assertHoldLanes(firstSession, "expected the computer's lanes");
  act(() => {
    firstSession.status.onConnectionStatus("open", null, null, null);
    firstSession.state.onConnectionStatus("open", null, null, null);
    firstSession.status.onSnapshot(poolStatusLaneSnapshot(firstEpoch), true);
    firstSession.state.onSnapshot(taskStateSnapshot(firstEpoch, artifactId));
  });
  await waitFor(() => expect(registry.peek(epicId)).not.toBeNull());
  const computerHandle = registry.peek(epicId);
  assertTestFixture(computerHandle, "expected the computer's handle");
  expect(computerHandle.hostId).toBe(
    firstHostId === POOL_HOST_ID ? computerHandle.hostId : firstHostId,
  );
  followTile();
  await waitFor(() => expect(firstSession.bodyLanes).toHaveLength(1));
  const computerLane = firstSession.bodyLanes.at(0);
  assertTestFixture(computerLane, "expected the computer's body lane");
  const seed = own(
    paragraphDoc(
      artifactId,
      options.seedParagraphs ?? [SEED_TEXT],
      clientIds.computer,
    ),
  );
  const computer: HoldHost = {
    hostId: firstHostId,
    epoch: firstEpoch,
    session: firstSession,
    handle: computerHandle,
    lane: computerLane,
    addedTexts: [],
  };
  const serve: HoldRig["serve"] = async (host, frame) => {
    let taken = 0;
    const turn = async () => {
      if (frame.answers === false) {
        await flush();
        return;
      }
      for (let pass = 0; pass < 4; pass += 1) {
        await flush();
        const writes = host.lane.updates.slice(taken);
        if (writes.length === 0) continue;
        taken = host.lane.updates.length;
        const textBefore = paragraphTexts(bodyOf(frame.doc)).join(" | ");
        const stateBefore = Y.encodeStateVector(frame.doc);
        for (const { update } of writes) Y.applyUpdate(frame.doc, update);
        const textAfter = paragraphTexts(bodyOf(frame.doc)).join(" | ");
        const stateAfter = Y.encodeStateVector(frame.doc);
        // A frame that repeats what the copy already has adds nothing.
        const sameState =
          stateBefore.length === stateAfter.length &&
          stateBefore.every((byte, index) => byte === stateAfter[index]);
        if (textBefore !== textAfter || !sameState)
          host.addedTexts.push(textAfter);
        await act(async () => {
          host.lane.docAck(frame.docGuid, frame.doc, undefined);
          await Promise.resolve();
        });
      }
      await flush();
    };
    await act(async () => {
      host.lane.doc(frame.docGuid, frame.doc, {
        receipt: frame.receipt,
        position: frame.position ?? null,
        readOnly: frame.readOnly ?? false,
      });
      if (frame.bodySync !== undefined) host.lane.bodySync(frame.bodySync);
      await Promise.resolve();
    });
    await turn();
    return turn;
  };
  await act(async () => {
    computerLane.doc(options.firstGuid, seed, {
      receipt: null,
      position: null,
      readOnly: false,
    });
    await Promise.resolve();
  });
  await flush();
  await waitFor(() =>
    expect(
      computerHandle.store.getState().getArtifactBodyAvailability(artifactId),
    ).toBe("ready"),
  );
  expect(registry.hasUnsyncedEdits(epicId)).toBe(false);

  const learn = async (
    host: HoldHost,
    frame: {
      readonly docGuid: string;
      readonly doc: Y.Doc;
      readonly update: Uint8Array;
      readonly position: number | undefined;
    },
  ) => {
    Y.applyUpdate(frame.doc, frame.update);
    await act(async () => {
      host.lane.docUpdate(frame.docGuid, frame.update, frame.position);
      await Promise.resolve();
    });
    await flush();
  };
  const answer = async (
    host: HoldHost,
    docGuid: string,
    doc: Y.Doc,
    position: number | undefined,
  ) => {
    await act(async () => {
      host.lane.docAck(docGuid, doc, position);
      await Promise.resolve();
    });
    await flush();
  };

  return {
    epicId,
    artifactId,
    registry,
    computer,
    seed,
    clientIds,
    own,
    edit: (change) => {
      const body = fragment();
      if (body.doc === null)
        throw new Error("expected the body to have a document");
      body.doc.transact(() => change(body));
    },
    shown: () => {
      followTile();
      const body = tile.handle?.store
        .getState()
        .getArtifactFragment(artifactId);
      return body === null || body === undefined ? null : paragraphTexts(body);
    },
    shownBy: () => tile.handle?.hostId ?? null,
    held: () =>
      registry.heldArtifactBody(epicId, artifactId)?.source.hostId ?? null,
    unsynced: () => registry.hasUnsyncedEdits(epicId),
    flush,
    setMinor: (hostId, minor) => minors.set(hostId, minor),
    openHost,
    replaceHost: async (host, epoch) => {
      const { status } = host.session;
      assertTestFixture(status, "expected the replaced server's status lane");
      const index = spy.sessions.length;
      act(() => {
        status.onSnapshot(poolStatusLaneSnapshot(`${host.epoch}-replaced`), true);
      });
      await waitFor(() => expect(spy.sessions).toHaveLength(index + 1));
      return openHostAt(index, host.hostId, epoch);
    },
    dropLane: (host) => act(() => host.lane.setStatus("reconnecting")),
    serve,
    reopenLane: (host) => act(() => host.lane.setStatus("open")),
    readFirstSession: (mode) => {
      firstSessionRead.current = mode;
    },
    sessionCount: () => spy.sessions.length,
    unavailable: async (host) => {
      await act(async () => {
        host.lane.unavailable();
        await Promise.resolve();
      });
      await flush();
    },
    says: async (host, state) => {
      await act(async () => {
        host.lane.bodySync(state);
        await Promise.resolve();
      });
      await flush();
    },
    learns: (host, docGuid, doc, update) =>
      learn(host, { docGuid, doc, update, position: undefined }),
    learnsAt: (host, frame) => learn(host, frame),
    acknowledge: (host, docGuid, doc) =>
      answer(host, docGuid, doc, undefined),
    acknowledgeAt: (host, docGuid, doc, position) =>
      answer(host, docGuid, doc, position),
  };
}
