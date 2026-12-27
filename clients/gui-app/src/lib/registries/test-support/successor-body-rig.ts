/**
 * The rig for a successor's body: one document that moves from server to
 * server while the window is open on it, each server's document stream at the
 * minor the test names.
 *
 * The app side is the real one: controller, registry, runtime workers, stores,
 * selection authority and the real `ArtifactStreamClient`. Only the servers are
 * scripted, and the scripted boundary is the stream session under that client.
 * A frame is parsed by the schema of the minor its session negotiated, so a
 * server "at minor 1" cannot send a position. The minor is also answered
 * before any document stream is open: the connection the main thread opened
 * for a host (`openTransport`) answers `getMethodSchemaVersion` with it, as the
 * handshake does in production.
 *
 * A server is a session the app opened. Whether the app opens a document
 * stream on it is the app's choice: `stream()` is null until it does, and the
 * server's seed goes out only on a stream that is open.
 */
import { act, waitFor } from "@testing-library/react";
import { expect, onTestFinished } from "vitest";
import * as Y from "yjs";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { ArtifactStreamClient } from "@traycer-clients/shared/host-transport/artifact-stream-client";
import type { EpicStatusStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-status-stream-client";
import type { EpicStateStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-state-stream-client";
import type { IStreamClient } from "@traycer-clients/shared/host-transport/i-stream-client";
import type {
  IStreamSession,
  ServerFrameHandler,
  StatusChangeHandler,
  StreamFrameEnvelope,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import { epicStateSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/state-subscribe";
import { epicStatusSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/status-subscribe";
import type { ArtifactSeedCoverage } from "@traycer/protocol/host/epic/artifact-subscribe";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { registerRecordingBodyEditorHandoff } from "@/lib/registries/test-support/recording-body-editor-handoff";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { __setEpicRuntimeWorkerFactoryForTests } from "@/lib/registries/epic-runtime-worker-factory-slot";
import {
  defaultTestEpicSessionEnvironment,
  installTestEpicSessionEnvironment,
  openTestEpicTab,
  type TestEpicSessionEnvironment,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { RETURN_TO_TARGET_STABILITY_MS } from "@traycer-clients/shared/host-selection/selection-authority-engine";
import { fakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import {
  assertTestFixture,
  poolStatusLaneSnapshot,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import { absentLaneUnaries } from "@/stores/epics/open-epic/test-support/absent-lane-unaries";
import {
  createInProcessEpicRuntimeWorker,
  type InProcessEpicRuntimeWorker,
} from "@/stores/epics/open-epic/test-support/in-process-epic-runtime-worker";
import type { EpicLaneSelectionSources } from "@/stores/epics/open-epic/runtime/epic-replica-runtime";
import type { EpicRuntimeStreamFactories } from "@/stores/epics/open-epic/runtime/worker/epic-runtime-composition";
import { encodeDocStateVectorBase64 } from "@/stores/epics/open-epic/runtime/dirty-watermark";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { useAuthStore } from "@/stores/auth/auth-store";

export const COMPUTER_HOST_ID = "host-a";
export const OTHER_COMPUTER_HOST_ID = "host-b";

export type ConnectionStatus = "open" | "reconnecting";

/** What a scripted server sends on one document's stream. */
export interface ProofBodyLane {
  readonly artifactId: string;
  readonly authorityEpoch: string;
  /** The minor this stream negotiated. */
  readonly minor: number;
  /** Every batch the app sent on this stream while it was open. */
  readonly updates: Array<{
    readonly docGuid: string;
    readonly update: Uint8Array;
  }>;
  /** Every text control sent over this existing artifact stream. */
  readonly clientFrames: Array<{
    readonly envelope: StreamFrameEnvelope;
    readonly binaryPayload: Uint8Array | null;
  }>;
  closed: boolean;
  /** The seed. `publishedSeq` reaches the app only at a minor that has it. */
  doc(
    docGuid: string,
    doc: Y.Doc,
    extras: {
      readonly publishedSeq?: number;
      readonly seedCoverage?: ArtifactSeedCoverage;
      readonly readOnly?: true;
    },
  ): void;
  docUpdate(
    docGuid: string,
    update: Uint8Array,
    extras: { readonly publishedSeq?: number },
  ): void;
  /** The answer for everything `doc` holds. */
  docAck(
    docGuid: string,
    doc: Y.Doc,
    extras: { readonly publishedSeq?: number },
  ): void;
  /** Answers one question about what arrived of earlier documents. */
  sessionRecords(
    question: StreamFrameEnvelope,
    arrived: readonly ArtifactSeedCoverage[],
  ): void;
  refuseNotFound(): void;
  /** The stream loses its connection, or gets it back. */
  setStatus(status: ConnectionStatus): void;
}

export interface ProofTaskSession {
  status: EpicStatusStreamCallbacks | null;
  state: EpicStateStreamCallbacks | null;
  /** The minor of every document stream this session opens; a restart changes it. */
  minor: number;
  readonly bodyLanes: ProofBodyLane[];
}

export interface ProofSpy {
  readonly sessions: ProofTaskSession[];
  readonly workers: InProcessEpicRuntimeWorker[];
  readonly workerFaults: Array<(message: string) => void>;
}

type FrameSender = (
  frame: Record<string, unknown>,
  bytes: Uint8Array | null,
) => void;

/**
 * The stream client of one connection, at the minor it negotiated. The session
 * it opens hands the frames a test sends to the app's own `ArtifactStreamClient`,
 * and records the batches that client sends back while the stream is open.
 */
function scriptedStreams(
  session: { readonly minor: number },
  wire: {
    readonly sent: ProofBodyLane["updates"];
    readonly clientFrames: ProofBodyLane["clientFrames"];
    readonly onOpen: (
      send: FrameSender,
      setStatus: (status: ConnectionStatus) => void,
    ) => void;
    readonly onClose: () => void;
  },
): IStreamClient<HostStreamRpcRegistry> {
  const version = () => ({ major: 1, minor: session.minor });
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
        wire.clientFrames.push({ envelope, binaryPayload: payload });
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

/**
 * Installs the worker factory the app opens its runtimes through. Each task
 * session is one server; `minorOf` gives the document-stream minor of the
 * session at that index.
 */
function installProofSpy(minorOf: (sessionIndex: number) => number): ProofSpy {
  const spy: ProofSpy = { sessions: [], workers: [], workerFaults: [] };
  __setEpicRuntimeWorkerFactoryForTests(() => {
    const own: { current: ProofTaskSession | null } = { current: null };
    const ensureSession = (): ProofTaskSession => {
      if (own.current !== null) return own.current;
      const session: ProofTaskSession = {
        status: null,
        state: null,
        minor: minorOf(spy.sessions.length),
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
        const published = (publishedSeq: number | undefined) =>
          publishedSeq === undefined ? {} : { publishedSeq };
        const lane: ProofBodyLane = {
          artifactId: request.artifactId,
          authorityEpoch: request.authorityEpoch,
          minor: session.minor,
          updates: [],
          clientFrames: [],
          closed: false,
          doc: (docGuid, doc, extras) =>
            send(
              {
                kind: "doc",
                ...base,
                docGuid,
                stateVectorBase64: encodeDocStateVectorBase64(doc),
                ...published(extras.publishedSeq),
                ...(extras.readOnly === true
                  ? { readOnly: true as const }
                  : {}),
                ...(extras.seedCoverage === undefined
                  ? {}
                  : { seedCoverage: extras.seedCoverage }),
              },
              Y.encodeStateAsUpdate(doc),
            ),
          docUpdate: (docGuid, update, extras) =>
            send(
              {
                kind: "docUpdate",
                ...base,
                docGuid,
                ...published(extras.publishedSeq),
              },
              update,
            ),
          docAck: (docGuid, doc, extras) =>
            send(
              {
                kind: "docAck",
                ...base,
                docGuid,
                coverageStateVectorBase64: encodeDocStateVectorBase64(doc),
                ...published(extras.publishedSeq),
              },
              null,
            ),
          sessionRecords: (question, arrived) => {
            const asked: unknown = question["sessions"];
            const sessions = Array.isArray(asked) ? asked.map(String) : [];
            send(
              {
                kind: "sessionRecords",
                ...base,
                docGuid: question["docGuid"],
                requestId: question["requestId"],
                records: sessions.map((docGuid) => {
                  const known = arrived.find((one) => one.docGuid === docGuid);
                  return known === undefined
                    ? { result: "none", docGuid }
                    : { result: "record", ...known };
                }),
              },
              null,
            );
          },
          refuseNotFound: () =>
            send(
              {
                kind: "unavailable",
                ...base,
                code: "artifactNotFound",
                reason: "The artifact is not in the task",
                terminal: true,
              },
              null,
            ),
          setStatus: (status) => wire.setStatus?.(status),
        };
        const client = new ArtifactStreamClient({
          ...request,
          wsStreamClient: scriptedStreams(session, {
            sent: lane.updates,
            clientFrames: lane.clientFrames,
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
      laneSelection: workerLaneSelection,
    };
    const worker = createInProcessEpicRuntimeWorker(factories);
    spy.workers.push(worker);
    return {
      ...worker.createWorker(),
      onWorkerFault: (listener) => {
        spy.workerFaults.push(listener);
      },
    };
  });
  return spy;
}

/**
 * Connections the main thread opens: each answers the minor its host agreed
 * for `artifact.subscribe`, before any document stream is open.
 */
function installProofTransports(
  minorOfOpening: (hostId: string, opening: number) => number,
  resolveHostClient:
    | TestEpicSessionEnvironment["resolveHostClient"]
    | undefined,
): Map<string, number> {
  // What each host agreed on its current connection.
  const hostMinors = new Map<string, number>();
  const openings = new Map<string, number>();
  const environment = defaultTestEpicSessionEnvironment();
  installTestEpicSessionEnvironment({
    ...environment,
    resolveHostClient: resolveHostClient ?? environment.resolveHostClient,
    openTransport: (hostId) => {
      const transport = fakeDurableStreamTransports().opener(hostId);
      const opening = openings.get(hostId) ?? 0;
      openings.set(hostId, opening + 1);
      hostMinors.set(hostId, minorOfOpening(hostId, opening));
      return {
        ...transport,
        wsStreamClient: {
          ...transport.wsStreamClient,
          getMethodSchemaVersion: (method) => {
            const minor = hostMinors.get(hostId);
            return method === "artifact.subscribe" && minor !== undefined
              ? { major: 1, minor }
              : null;
          },
        },
      };
    },
  });
  return hostMinors;
}

/** A body of plain paragraphs, destroyed when the test ends. */
export function bodyDoc(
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
  onTestFinished(() => doc.destroy());
  return doc;
}

export function paragraphTexts(fragment: Y.XmlFragment): string[] {
  const texts: string[] = [];
  for (let index = 0; index < fragment.length; index += 1) {
    const paragraph: unknown = fragment.get(index);
    if (!(paragraph instanceof Y.XmlElement))
      throw new Error("expected a body paragraph");
    const text: unknown = paragraph.get(0);
    if (!(text instanceof Y.XmlText))
      throw new Error("expected paragraph text");
    texts.push(String(text.toJSON()));
  }
  return texts;
}

export function firstParagraphText(fragment: Y.XmlFragment): Y.XmlText {
  const paragraph = fragment.get(0);
  if (!(paragraph instanceof Y.XmlElement))
    throw new Error("expected the first paragraph");
  const text = paragraph.get(0);
  if (!(text instanceof Y.XmlText))
    throw new Error("expected text in the first paragraph");
  return text;
}

/** One person's word at the end of the first paragraph. */
export function typeAtEnd(fragment: Y.XmlFragment, word: string): void {
  const text = firstParagraphText(fragment);
  text.insert(text.length, ` ${word}`);
}

/** Bold on, or off, for the first `length` characters: the same characters, other marks. */
export function setBoldFirst(
  fragment: Y.XmlFragment,
  length: number,
  on: boolean,
): void {
  firstParagraphText(fragment).format(0, length, { bold: on ? true : null });
}

/** Replaces a word of the first paragraph with another. */
export function replaceWord(
  fragment: Y.XmlFragment,
  oldWord: string,
  newWord: string,
): void {
  const text = firstParagraphText(fragment);
  const at = String(text.toJSON()).lastIndexOf(` ${oldWord}`);
  if (at < 0) throw new Error(`expected ${oldWord} in the paragraph`);
  text.delete(at, oldWord.length + 1);
  text.insert(at, ` ${newWord}`);
}

export function textOf(doc: Y.Doc, artifactId: string): string[] {
  return paragraphTexts(
    doc.getXmlFragment(artifactBodyFragmentName(artifactId)),
  );
}

/** A receipt: a snapshot of a server's copy, under its document guid. */
/** Every edit of `docGuid` that `doc` holds now, as a server names it. */
export function snapshotCoverage(
  docGuid: string,
  doc: Y.Doc,
): ArtifactSeedCoverage {
  const bytes = Y.encodeSnapshot(Y.snapshot(doc));
  const binary = Array.from(bytes, (byte) => String.fromCharCode(byte)).join(
    "",
  );
  return { docGuid, snapshotBase64: btoa(binary) };
}

function roleLost(server: Pick<ProofServer, "authorityEpoch">) {
  const frame = epicStatusSubscribeServerFrameSchemaV11.parse({
    kind: "permissionChanged",
    hasBinaryPayload: false,
    authorityEpoch: server.authorityEpoch,
    securityEpoch: 2,
    permissionRole: null,
  });
  if (frame.kind !== "permissionChanged") throw new Error("expected a role");
  return frame;
}

function stateSnapshot(authorityEpoch: string, artifactId: string) {
  const frame = epicStateSubscribeServerFrameSchemaV11.parse({
    kind: "snapshot",
    hasBinaryPayload: false,
    basis: "cold",
    authorityEpoch,
    position: 0,
    reconciledWithCloud: false,
    epicMeta: { revision: 0, meta: { title: "Proof task", updatedAt: 1000 } },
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
    commentThreads: [],
  });
  if (frame.kind !== "snapshot") throw new Error("expected state snapshot");
  return frame;
}

/** A server the window talks to: its copy, and what it does with a batch. */
export interface ProofServer {
  readonly hostId: string;
  readonly minor: number;
  readonly authorityEpoch: string;
  readonly stateLane: EpicStateStreamCallbacks;
  readonly statusLane: EpicStatusStreamCallbacks;
  /** The document guid its stream serves. */
  readonly guid: string;
  /** The server's own copy of the document. */
  readonly doc: Y.Doc;
  /** Whether the server takes and answers every batch it is sent. */
  answers: boolean;
  /** The position the server states on its next answer. */
  answerPosition: number | undefined;
  /** What it answers when asked which edits of earlier documents arrived. */
  arrived: readonly ArtifactSeedCoverage[];
  /** The document stream the app has open on this server, or null. */
  stream(): ProofBodyLane | null;
  /** Every batch the app sent this server, on any stream, while it was open. */
  received(): ProofBodyLane["updates"];
  /** The server's copy changes by `edit`, and it sends the change as a refresh. */
  refresh(
    edit: (fragment: Y.XmlFragment) => void,
    extras: { readonly publishedSeq?: number },
  ): void;
}

export interface RestartOptions {
  /** The minor its connection agrees after it restarts. */
  readonly minor: number;
  /** Its copy after the restart: a new document guid, seeded on the stream. */
  readonly seed: Y.Doc;
  readonly seedPosition: number | undefined;
}

/** One server the window will meet, in order. A host may come more than once. */
export interface ProofHost {
  readonly hostId: string;
  /** The minor its document streams agree on. */
  readonly minor: number;
}

/** The copy a server serves in a session the app opens by itself. */
export type OpenedCopy = {
  readonly seedPosition: number | undefined;
  /** The position it states on its answers; none by default. */
  readonly answerPosition?: number;
  readonly answers?: boolean;
  readonly retainDocumentIdentity?: true;
} & (
  | {
      readonly paragraphs: readonly string[];
      readonly receiptFrom?: Pick<ProofServer, "guid" | "doc">;
    }
  | { readonly savedByPrevious: true }
);

export interface ProofScenarioOptions {
  readonly name: string;
  /**
   * Sessions the app opens without a move of the selection (a replaced pool
   * makes it open a fresh one), by their index, and the copy each serves. The
   * rig serves such a session while it settles; if the app never opens it,
   * nothing happens.
   */
  readonly openedByApp: ReadonlyMap<number, OpenedCopy>;
  readonly hosts: readonly ProofHost[];
  /** Scripted unary requester for each server, published by the controller. */
  readonly resolveHostClient?: TestEpicSessionEnvironment["resolveHostClient"];
  /** Advertise a cloud-backed task in the status lane for comment-room tests. */
  readonly cloudDurability?: boolean;
  /** Paragraphs of the first server's seed. */
  readonly seed: readonly string[];
  /** The position the first server states on its seed, or none. */
  readonly seedPosition: number | undefined;
  /** Observe the mounted surface before the first task lane answers. */
  readonly beforeFirstAnswer?: () => void;
}

export interface MoveOptions {
  /** The server's copy: its seed once the app opens a stream. */
  readonly seed: Y.Doc;
  readonly seedPosition: number | undefined;
  /** A loaded state snapshot with neither the artifact record nor its tombstone. */
  readonly omitArtifactRecord?: boolean;
  /** Leave a successor document request unanswered while its metadata is absent. */
  readonly deferBodySeed?: boolean;
  /** A server that comes back keeps its document guid and its epoch. */
  readonly sameAs?: ProofServer;
  /** The seed carries a receipt: a snapshot of this server's copy as it is now. */
  readonly receiptFrom?: ProofServer;
  /** Runs while the move waits: its session is open, and nothing was sent on it. */
  readonly beforeReady?: () => void;
  /** What the server says arrived of earlier documents; nothing by default. */
  readonly arrived?: readonly ArtifactSeedCoverage[];
  /** What moves the window, instead of the selection leaving or finding a computer. */
  readonly movedBy?: () => void;
}

export interface ProofScenario {
  readonly epicId: string;
  readonly artifactId: string;
  /** The first server: the one the window opened on. */
  readonly first: ProofServer;
  /** What the window shows, or null while it shows nothing. */
  shown(): string[] | null;
  /** The host of the handle the window shows the document from. */
  shownBy(): string | null;
  unsynced(): boolean;
  /** The person types a word at the end of the window's first paragraph. */
  type(word: string): void;
  /** The person makes another change in the document the window shows. */
  edit(change: (fragment: Y.XmlFragment) => void): void;
  /**
   * The person types if the window shows the document and it takes a word, and
   * says whether it did. A document that is not shown, or is not writable, takes none.
   */
  tryType(word: string): boolean;
  /** The person closes the document's tile; the task stays open. */
  closeTile(): void;
  /** The person opens the document again. */
  openTile(): void;
  /** Drives the app and every server until nothing moves between two rounds. */
  settle(): Promise<void>;
  /** The same for a number of rounds, with the person at work between the steps. */
  runWhile(rounds: number, between: (round: number) => void): Promise<void>;
  /**
   * The next server's session is open and ready, with nothing waited for after
   * it: the app may or may not mount a handle or open a document stream on it.
   */
  moveToNext(options: MoveOptions): Promise<ProofServer>;
  /** The servers served so far, in the order their sessions opened. */
  servers(): readonly ProofServer[];
  /** The pool is replaced: its task lane states a new authority epoch. */
  replace(server: ProofServer): void;
  /** The server's connection drops: its task lanes and document streams. */
  lose(server: ProofServer): void;
  /**
   * A server that lost its connection is back on the same session, with the
   * document it had: the connection and the streams open again and the server
   * seeds the same document.
   */
  reconnect(server: ProofServer): void;
  /** The server's task status fails for good: its status lane closes with a fatal that is not retryable. */
  fail(server: Pick<ProofServer, "statusLane">): void;
  /** The server says the person may not open the task: no role, then the fatal. */
  refuse(server: Pick<ProofServer, "statusLane" | "authorityEpoch">): void;
  /**
   * The next session the app opens, which never gets to serve: the test ends
   * it with `fail` or `refuse`. The one after it is the next server's.
   */
  opensInVain(): Promise<Pick<ProofServer, "statusLane" | "authorityEpoch">>;
  faultWorker(server: ProofServer): void;
  retryAfterWorkerFault(server: ProofServer): void;
  /**
   * A server that lost its connection is back on the same session, maybe at
   * another minor and with another copy: the connection and the streams open
   * again and the app asks for the document again.
   */
  restart(server: ProofServer, options: RestartOptions): void;
}

/**
 * The window opens a document on the first server. Later servers and their
 * copies are driven by the test; a server answers every batch while `answers`
 * is true.
 */
export async function openProofScenario(
  options: ProofScenarioOptions,
): Promise<ProofScenario> {
  const { name, hosts } = options;
  const statusSnapshot = (epoch: string) => {
    const frame = {
      ...poolStatusLaneSnapshot(epoch),
      artifactPair: "state1" as const,
    };
    return options.cloudDurability === true
      ? { ...frame, durability: "cloud" as const }
      : frame;
  };
  const first = hosts.at(0);
  assertTestFixture(first, "expected a first host");
  const epicId = `epic-${name}`;
  const tabId = `tab-${name}`;
  const artifactId = `spec-${name}`;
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
  const spy = installProofSpy((index) => hosts[index]?.minor ?? 5);
  // The nth connection to a host agrees what the nth time it appears in `hosts` says.
  const hostMinors = installProofTransports((hostId, opening) => {
    const appearances = hosts.filter((host) => host.hostId === hostId);
    return (appearances.at(opening) ?? appearances.at(-1) ?? first).minor;
  }, options.resolveHostClient);
  const computers = [
    ...new Set(
      hosts.map((host) => host.hostId).filter((id) => id !== POOL_HOST_ID),
    ),
  ];
  const authority = mountTestSelectionAuthority({
    hosts: computers.map((hostId) => ({
      hostId,
      kind: "remote" as const,
      teamOwned: false,
      route: "relay" as const,
    })),
    readyComputers: first.hostId === POOL_HOST_ID ? [] : [first.hostId],
    authenticatedSessions: true,
  });
  openTestEpicTab(tabId, epicId, "Proof task");
  getEpicSessionController().attachSurface(epicId, tabId);

  // The tile: it shows and writes the held body while one is held, and the
  // current handle's otherwise (`collab-tile-body.tsx`).
  const tile: {
    handle: OpenEpicStoreHandle | null;
    release: () => void;
    closed: boolean;
  } = {
    handle: null,
    release: () => undefined,
    closed: false,
  };
  const followTile = (): void => {
    if (tile.closed) return;
    const current = registry.peek(epicId);
    const shownBy =
      registry.heldArtifactBody(epicId, artifactId)?.source ?? current;
    if (shownBy === null || shownBy === tile.handle) return;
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
  };
  onTestFinished(() => tile.release());
  const shownTexts = (): string[] | null => {
    followTile();
    const fragment = tile.handle?.store
      .getState()
      .getArtifactFragment(artifactId);
    return fragment === undefined || fragment === null
      ? null
      : paragraphTexts(fragment);
  };

  interface SessionSeed {
    readonly seed: Y.Doc;
    readonly seedPosition: number | undefined;
    readonly sameAs: ProofServer | undefined;
    readonly receiptFrom: Pick<ProofServer, "guid" | "doc"> | undefined;
    readonly arrived?: readonly ArtifactSeedCoverage[];
    readonly omitArtifactRecord?: boolean;
    readonly deferBodySeed?: boolean;
    readonly beforeReady?: () => void;
  }
  interface ServerRecord {
    readonly server: ProofServer;
    readonly sessionIndex: number;
    readonly epoch: string;
    guid: string;
    doc: Y.Doc;
    seedPosition: number | undefined;
    readonly seedCoverage: ArtifactSeedCoverage | undefined;
    readonly deferBodySeed: boolean;
    seeded: boolean;
    taken: number;
    /** The questions about earlier documents it has answered. */
    readonly answered: WeakSet<StreamFrameEnvelope>;
  }
  const records: ServerRecord[] = [];
  /** Sessions the app opened that never got to serve. */
  let inVain = 0;
  // A server sends its copy on every stream the app opens.
  const seededLanes = new WeakSet<ProofBodyLane>();
  const flushAll = async (): Promise<void> => {
    for (let pass = 0; pass < 6; pass += 1)
      await act(async () => {
        for (const worker of spy.workers) await worker.flush();
      });
    followTile();
  };
  const streamOf = (record: ServerRecord): ProofBodyLane | null =>
    spy.sessions
      .at(record.sessionIndex)
      ?.bodyLanes.find(
        (lane) => lane.authorityEpoch === record.epoch && !lane.closed,
      ) ?? null;
  // A server seeds a stream once the app opens one, takes the batches it is
  // sent, once, and answers them.
  const serve = async (): Promise<void> => {
    for (const record of records) {
      const { server } = record;
      const lane = streamOf(record);
      if (lane === null || record.deferBodySeed) continue;
      if (!seededLanes.has(lane)) lane.setStatus("open");
      if (!record.seeded || !seededLanes.has(lane)) {
        record.seeded = true;
        seededLanes.add(lane);
        await act(async () => {
          lane.doc(record.guid, record.doc, {
            publishedSeq: record.seedPosition,
            seedCoverage: record.seedCoverage,
          });
          await spy.workers[record.sessionIndex]?.flush();
        });
      }
      for (const { envelope } of lane.clientFrames) {
        if (envelope.kind !== "needSessionRecords") continue;
        if (record.answered.has(envelope)) continue;
        record.answered.add(envelope);
        await act(async () => {
          lane.sessionRecords(envelope, server.arrived);
          await spy.workers[record.sessionIndex]?.flush();
        });
      }
      const writes = server.received().slice(record.taken);
      if (writes.length === 0 || !server.answers) continue;
      record.taken += writes.length;
      for (const { update } of writes) Y.applyUpdate(record.doc, update);
      await act(async () => {
        lane.docAck(record.guid, record.doc, {
          publishedSeq: server.answerPosition,
        });
        await spy.workers[record.sessionIndex]?.flush();
      });
    }
  };
  const fingerprint = (): string =>
    JSON.stringify({
      shown: shownTexts(),
      by: tile.handle?.hostId ?? null,
      held:
        registry.heldArtifactBody(epicId, artifactId)?.source.hostId ?? null,
      unsynced: registry.hasUnsyncedEdits(epicId),
      sessions: spy.sessions.map((session) => session.bodyLanes.length),
      servers: records.map((record) => [
        record.seeded,
        record.server.received().length,
      ]),
    });
  // A session the app opened by itself gets its snapshots and its copy.
  const serveOpenedByApp = async (): Promise<void> => {
    for (;;) {
      const index = records.length;
      const copy = options.openedByApp.get(index);
      if (copy === undefined || spy.sessions.length <= index + inVain) return;
      const previous = records.at(index - 1)?.server;
      assertTestFixture(previous, "expected the previous pool");
      const paragraphs =
        "paragraphs" in copy
          ? copy.paragraphs
          : textOf(previous.doc, artifactId);
      const { server } = await openSession(index, {
        seed:
          copy.retainDocumentIdentity === true
            ? previous.doc
            : bodyDoc(artifactId, paragraphs, 6700 + index),
        seedPosition: copy.seedPosition,
        sameAs: copy.retainDocumentIdentity === true ? previous : undefined,
        receiptFrom: "savedByPrevious" in copy ? previous : copy.receiptFrom,
      });
      server.answerPosition = copy.answerPosition;
      server.answers = copy.answers ?? true;
    }
  };
  const runWhile = async (
    rounds: number,
    between: (round: number) => void,
  ): Promise<void> => {
    for (let round = 0; round < rounds; round += 1) {
      between(round);
      await act(async () => {
        for (const worker of spy.workers) await worker.flush();
      });
      followTile();
      between(round);
      await serveOpenedByApp();
      between(round);
      await serve();
    }
  };
  const settle = async (): Promise<void> => {
    let previous = "";
    for (let round = 0; round < 24; round += 1) {
      await flushAll();
      await serveOpenedByApp();
      await serve();
      await flushAll();
      const now = fingerprint();
      if (now === previous) return;
      previous = now;
    }
    throw new Error("the window and the servers never came to rest");
  };

  const seedOf = (move: MoveOptions): SessionSeed => ({
    seed: move.seed,
    seedPosition: move.seedPosition,
    sameAs: move.sameAs,
    receiptFrom: move.receiptFrom,
    arrived: move.arrived,
    omitArtifactRecord: move.omitArtifactRecord === true,
    deferBodySeed: move.deferBodySeed === true,
    beforeReady: move.beforeReady,
  });

  // The session for the next server is open and has had its snapshots.
  const openSession = async (
    index: number,
    {
      seed,
      seedPosition,
      sameAs,
      receiptFrom,
      arrived,
      omitArtifactRecord,
      deferBodySeed,
      beforeReady,
    }: SessionSeed,
  ): Promise<ServerRecord> => {
    const host = hosts[index];
    assertTestFixture(host, "expected a host for this server");
    const earlier = records.find((record) => record.server === sameAs);
    const epoch = earlier?.epoch ?? `${name}-${String(index)}`;
    const sessionIndex = index + inVain;
    await waitFor(() => expect(spy.sessions).toHaveLength(sessionIndex + 1));
    const session = spy.sessions.at(sessionIndex);
    assertTestFixture(session, "expected the next host's session");
    await waitFor(() => {
      expect(session.status).not.toBeNull();
      expect(session.state).not.toBeNull();
    });
    const { status, state } = session;
    assertTestFixture(status, "expected the status lane");
    assertTestFixture(state, "expected the state lane");
    beforeReady?.();
    act(() => {
      status.onConnectionStatus("open", null, null, null);
      state.onConnectionStatus("open", null, null, null);
      status.onSnapshot(statusSnapshot(epoch), true);
      const snapshot = stateSnapshot(epoch, artifactId);
      state.onSnapshot(
        omitArtifactRecord === true
          ? { ...snapshot, artifactRecords: [] }
          : snapshot,
      );
    });
    const doc = new Y.Doc();
    doc.clientID = 6002 + index * 10;
    onTestFinished(() => doc.destroy());
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(seed));
    const record: ServerRecord = {
      sessionIndex,
      epoch,
      guid: earlier?.guid ?? `${epoch}-guid`,
      doc,
      seedPosition,
      seedCoverage:
        receiptFrom === undefined
          ? undefined
          : snapshotCoverage(receiptFrom.guid, receiptFrom.doc),
      deferBodySeed: deferBodySeed === true,
      seeded: false,
      taken: 0,
      answered: new WeakSet(),
      server: {
        hostId: host.hostId,
        authorityEpoch: epoch,
        stateLane: state,
        statusLane: status,
        get minor() {
          return session.minor;
        },
        get guid() {
          return record.guid;
        },
        get doc() {
          return record.doc;
        },
        answers: true,
        answerPosition: undefined,
        arrived: arrived ?? [],
        stream: () => streamOf(record),
        received: () => session.bodyLanes.flatMap((lane) => lane.updates),
        refresh: (edit, extras) => {
          const lane = streamOf(record);
          assertTestFixture(lane, "expected an open document stream");
          const before = Y.encodeStateVector(record.doc);
          edit(record.doc.getXmlFragment(artifactBodyFragmentName(artifactId)));
          lane.docUpdate(
            record.guid,
            Y.encodeStateAsUpdate(record.doc, before),
            extras,
          );
        },
      },
    };
    records.push(record);
    return record;
  };

  const firstRecord = await openSession(0, {
    seed: bodyDoc(artifactId, options.seed, 6001),
    seedPosition: options.seedPosition,
    sameAs: undefined,
    receiptFrom: undefined,
    beforeReady: options.beforeFirstAnswer,
  });
  await waitFor(() => expect(registry.peek(epicId)).not.toBeNull());
  followTile();
  await waitFor(() => expect(streamOf(firstRecord)).not.toBeNull());
  await settle();
  await waitFor(() =>
    expect(
      registry
        .peek(epicId)
        ?.store.getState()
        .getArtifactBodyAvailability(artifactId),
    ).toBe("ready"),
  );
  expect(registry.heldArtifactBody(epicId, artifactId)).toBeNull();

  const tryType = (word: string): boolean => {
    followTile();
    const fragment = tile.handle?.store
      .getState()
      .getArtifactFragment(artifactId);
    if (fragment === undefined || fragment === null) return false;
    typeAtEnd(fragment, word);
    return true;
  };

  function faultWorker(server: ProofServer): void {
    const record = records.find((entry) => entry.server === server);
    assertTestFixture(record, "expected a server of this scenario");
    const fault = spy.workerFaults.at(record.sessionIndex);
    assertTestFixture(fault, "expected the live runtime fault listener");
    act(() => fault("test runtime worker exited"));
  }

  /** The status lane closes with a fatal that is not retryable. */
  function closeForGood(
    server: Pick<ProofServer, "statusLane">,
    code: string,
    reason: string,
  ): void {
    act(() =>
      server.statusLane.onConnectionStatus(
        "closed",
        {
          kind: "fatalError",
          details: {
            code,
            reason,
            incompatibleMethods: null,
            upgradeGuidance: null,
            retryable: false,
          },
          signInVerdict: null,
        },
        null,
        null,
      ),
    );
  }

  return {
    epicId,
    artifactId,
    first: firstRecord.server,
    shown: shownTexts,
    shownBy: () => {
      followTile();
      return tile.handle?.hostId ?? null;
    },
    unsynced: () => registry.hasUnsyncedEdits(epicId),
    type: (word) => {
      expect(tryType(word), "the window takes the typed word").toBe(true);
    },
    tryType,
    edit: (change) => {
      followTile();
      const fragment = tile.handle?.store
        .getState()
        .getArtifactFragment(artifactId);
      assertTestFixture(fragment, "expected the document the window shows");
      change(fragment);
    },
    closeTile: () => {
      tile.release();
      tile.release = () => undefined;
      tile.handle = null;
      tile.closed = true;
    },
    openTile: () => {
      tile.closed = false;
      followTile();
    },
    settle,
    runWhile,
    moveToNext: async (move) => {
      const index = records.length;
      const target = hosts[index];
      const previous = hosts[index - 1];
      assertTestFixture(target, "expected a host for the next server");
      assertTestFixture(previous, "expected a previous host");
      // The app may have dialed again before it gave the last attempt up.
      if (inVain > 0) inVain = spy.sessions.length - records.length;
      if (move.movedBy !== undefined) {
        act(move.movedBy);
      } else if (target.hostId === POOL_HOST_ID) {
        authority.goCold(previous.hostId);
      } else {
        // A computer that comes back has lost its connection first.
        if (previous.hostId === target.hostId)
          authority.loseSession(target.hostId);
        authority.connectComputer(target.hostId);
        if (hosts.slice(0, index).some((host) => host.hostId === target.hostId))
          authority.advance(RETURN_TO_TARGET_STABILITY_MS);
        else authority.finishReturnDamping();
      }
      return (await openSession(index, seedOf(move))).server;
    },
    servers: () => records.map((record) => record.server),
    replace: (server) => {
      const record = records.find((entry) => entry.server === server);
      assertTestFixture(record, "expected a server of this scenario");
      const session = spy.sessions.at(record.sessionIndex);
      assertTestFixture(session?.status, "expected the status lane");
      const { status } = session;
      act(() => {
        status.onConnectionStatus("open", null, null, null);
        status.onSnapshot(statusSnapshot(`${record.epoch}-replaced`), true);
      });
    },
    restart: (server, restart) => {
      const record = records.find((entry) => entry.server === server);
      assertTestFixture(record, "expected a server of this scenario");
      const session = spy.sessions.at(record.sessionIndex);
      assertTestFixture(session, "expected the server's session");
      const { status, state } = session;
      assertTestFixture(status, "expected the status lane");
      assertTestFixture(state, "expected the state lane");
      session.minor = restart.minor;
      hostMinors.set(server.hostId, restart.minor);
      const doc = new Y.Doc();
      doc.clientID = 6502 + record.sessionIndex * 10;
      onTestFinished(() => doc.destroy());
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(restart.seed));
      record.doc = doc;
      record.guid = `${record.epoch}-restarted-guid`;
      record.seedPosition = restart.seedPosition;
      record.seeded = false;
      record.taken = server.received().length;
      act(() => {
        status.onConnectionStatus("open", null, null, null);
        state.onConnectionStatus("open", null, null, null);
        status.onSnapshot(statusSnapshot(record.epoch), true);
        state.onSnapshot(stateSnapshot(record.epoch, artifactId));
        for (const lane of session.bodyLanes) lane.setStatus("open");
      });
    },
    lose: (server) => {
      const record = records.find((entry) => entry.server === server);
      assertTestFixture(record, "expected a server of this scenario");
      const session = spy.sessions.at(record.sessionIndex);
      assertTestFixture(session, "expected the server's session");
      act(() => {
        session.status?.onConnectionStatus("reconnecting", null, null, null);
        session.state?.onConnectionStatus("reconnecting", null, null, null);
        for (const lane of session.bodyLanes) lane.setStatus("reconnecting");
      });
    },
    reconnect: (server) => {
      const record = records.find((entry) => entry.server === server);
      assertTestFixture(record, "expected a server of this scenario");
      const session = spy.sessions.at(record.sessionIndex);
      assertTestFixture(session, "expected the server's session");
      const { status, state } = session;
      assertTestFixture(status, "expected the status lane");
      assertTestFixture(state, "expected the state lane");
      record.seeded = false;
      act(() => {
        status.onConnectionStatus("open", null, null, null);
        state.onConnectionStatus("open", null, null, null);
        status.onSnapshot(statusSnapshot(record.epoch), true);
        state.onSnapshot(stateSnapshot(record.epoch, artifactId));
        for (const lane of session.bodyLanes) lane.setStatus("open");
      });
    },
    faultWorker,
    retryAfterWorkerFault: (server) => {
      faultWorker(server);
      act(() => getEpicSessionController().retry(epicId));
    },
    fail: (server) =>
      closeForGood(
        server,
        "POOL_TASK_UNAVAILABLE",
        "The pool cannot serve this task",
      ),
    opensInVain: async () => {
      const index = records.length + inVain;
      inVain += 1;
      const lane = await waitFor(() => {
        const status = spy.sessions.at(index)?.status;
        assertTestFixture(status, "expected the status lane being opened");
        return status;
      });
      return { statusLane: lane, authorityEpoch: `${name}-${String(index)}` };
    },
    refuse: (server) => {
      act(() => {
        server.statusLane.onConnectionStatus("open", null, null, null);
        server.statusLane.onSnapshot(
          statusSnapshot(server.authorityEpoch),
          true,
        );
      });
      act(() => server.statusLane.onTransition(roleLost(server), true));
      closeForGood(
        server,
        "EPIC_ACCESS_DENIED",
        "The task is not available to this viewer",
      );
    },
  };
}
