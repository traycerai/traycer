/**
 * The rig for column 1's `proof` piece: one document that moves from the pool
 * to a computer, with each server's stream at the document-stream minor the
 * test names.
 *
 * The app side is the real one: controller, registry, runtime workers, stores
 * and the real `ArtifactStreamClient`. Only the servers are scripted, and the
 * scripted boundary is the stream session under that client. A frame is
 * parsed by the schema of the minor its session negotiated, so a server "at
 * minor 1" cannot send a position, and the session says which minor it
 * negotiated (`getNegotiatedSchemaVersion`, `getMethodSchemaVersion`) to
 * whatever in the app asks.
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
} from "@traycer-clients/shared/host-transport/i-stream-session";
import { epicStateSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/state-subscribe";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { __setEpicRuntimeWorkerFactoryForTests } from "@/lib/registries/epic-runtime-worker-factory-slot";
import { openTestEpicTab } from "@/lib/registries/test-support/epic-session-controller-test-support";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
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

/** What a scripted server sends on one document's stream. */
export interface ProofBodyLane {
  readonly artifactId: string;
  readonly authorityEpoch: string;
  /** The minor this stream negotiated. */
  readonly minor: number;
  /** Every batch the app sent on this stream, in order. */
  readonly updates: Array<{
    readonly docGuid: string;
    readonly update: Uint8Array;
  }>;
  closed: boolean;
  /** The seed. `publishedSeq` and `seedCoverage` reach the app only at a minor that has them. */
  doc(
    docGuid: string,
    doc: Y.Doc,
    extras: { readonly publishedSeq?: number },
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
}

export interface ProofTaskSession {
  status: EpicStatusStreamCallbacks | null;
  state: EpicStateStreamCallbacks | null;
  /** The minor of every document stream this session opens. */
  readonly minor: number;
  readonly bodyLanes: ProofBodyLane[];
}

export interface ProofSpy {
  readonly sessions: ProofTaskSession[];
  readonly workers: InProcessEpicRuntimeWorker[];
}

type FrameSender = (
  frame: Record<string, unknown>,
  bytes: Uint8Array | null,
) => void;

/**
 * The stream client of one connection, at the minor it negotiated. The session
 * it opens hands the frames a test sends to the app's own `ArtifactStreamClient`,
 * and records the batches that client sends back.
 */
function scriptedStreams(
  minor: number,
  wire: {
    readonly sent: ProofBodyLane["updates"];
    readonly onOpen: (send: FrameSender) => void;
    readonly onClose: () => void;
  },
): IStreamClient<HostStreamRpcRegistry> {
  const version = { major: 1, minor };
  const session = (): IStreamSession => {
    let handler: ServerFrameHandler | null = null;
    wire.onOpen((frame, bytes) => {
      if (handler === null) throw new Error("the stream has no handler yet");
      handler(
        {
          ...frame,
          kind: String(frame["kind"]),
          hasBinaryPayload: bytes !== null,
        },
        bytes,
      );
    });
    return {
      sendClientFrame: (envelope, payload) => {
        if (envelope.kind === "applyUpdate" && payload !== null)
          wire.sent.push({
            docGuid: String(envelope["docGuid"]),
            update: payload,
          });
      },
      onServerFrame: (next) => {
        handler = next;
      },
      onStatusChange: () => undefined,
      getNegotiatedSchemaVersion: () => version,
      hasSentOpenRequest: () => true,
      requestReconnect: () => undefined,
      close: wire.onClose,
    };
  };
  return {
    subscribe: () => {
      throw new Error("the body stream subscribes with a params provider");
    },
    subscribeWithParamsProvider: session,
    getMethodSchemaVersion: () => version,
  };
}

/**
 * Installs the worker factory the app opens its runtimes through. Each task
 * session is one server; `minorOf` gives the document-stream minor of the
 * session at that index (0 is the first server the window opens on).
 */
export function installProofSpy(
  minorOf: (sessionIndex: number) => number,
): ProofSpy {
  const spy: ProofSpy = { sessions: [], workers: [] };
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
    const laneSelection: Pick<
      EpicLaneSelectionSources,
      "support" | "subscribeSupport" | "unaries"
    > = {
      support: () => "supported",
      subscribeSupport: () => () => undefined,
      unaries: absentLaneUnaries(),
    };
    const workerLaneSelection: EpicLaneSelectionSources = {
      ...laneSelection,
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
        const wire: { send: FrameSender | null } = { send: null };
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
          closed: false,
          doc: (docGuid, doc, extras) =>
            send(
              {
                kind: "doc",
                ...base,
                docGuid,
                stateVectorBase64: encodeDocStateVectorBase64(doc),
                ...published(extras.publishedSeq),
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
        };
        const client = new ArtifactStreamClient({
          ...request,
          wsStreamClient: scriptedStreams(session.minor, {
            sent: lane.updates,
            onOpen: (next) => {
              wire.send = next;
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
    return worker.createWorker();
  });
  return spy;
}

function paragraphBodyDoc(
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

/** A body of plain paragraphs, destroyed when the test ends. */
export function bodyDoc(
  artifactId: string,
  paragraphs: readonly string[],
  clientId: number,
): Y.Doc {
  const doc = paragraphBodyDoc(artifactId, paragraphs, clientId);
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

function firstParagraphText(fragment: Y.XmlFragment): Y.XmlText {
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
    roleClaims: { revision: 0, claims: [] },
    commentThreads: [],
  });
  if (frame.kind !== "snapshot") throw new Error("expected state snapshot");
  return frame;
}

/** A server the window talks to: its copy, and what it does with a batch. */
export interface ProofServer {
  readonly hostId: string;
  readonly handle: OpenEpicStoreHandle;
  readonly lane: ProofBodyLane;
  readonly epoch: string;
  readonly guid: string;
  /** The server's own copy of the document. */
  readonly doc: Y.Doc;
  /** Whether the server takes and answers every batch it is sent. */
  answers: boolean;
  /** The position the server states on its next answer. */
  answerPosition: number | undefined;
  /** The position the server states on its seed. */
  readonly seedPosition: number | undefined;
}

export interface ProofScenarioOptions {
  readonly name: string;
  readonly poolMinor: number;
  readonly computerMinor: number;
  /** Paragraphs of the pool's seed. */
  readonly poolSeed: readonly string[];
  /** The position the pool states on its seed, or none. */
  readonly poolSeedPosition: number | undefined;
}

export interface ProofScenario {
  readonly epicId: string;
  readonly artifactId: string;
  readonly pool: ProofServer;
  readonly spy: ProofSpy;
  /** What the window shows, or null while it shows nothing. */
  shown(): string[] | null;
  /** The host of the handle the window shows the document from. */
  shownBy(): string | null;
  unsynced(): boolean;
  /** The host of the handle holding the display through a move, or none. */
  heldBy(): string | null;
  /** The person types a word at the end of the window's first paragraph. */
  type(word: string): void;
  /** Delivers the pool's batches to its copy and answers them. */
  settle(): Promise<void>;
  /** The task moves to the computer, which serves this copy. */
  openComputer(
    seed: Y.Doc,
    seedPosition: number | undefined,
  ): Promise<ProofServer>;
}

/**
 * The window opens a document on the pool. The pool's seed, its answers and
 * the computer that follows are driven by the test through the returned
 * scenario; a server answers every batch while `answers` is true.
 */
export async function openOnPool(
  options: ProofScenarioOptions,
): Promise<ProofScenario> {
  const name = options.name;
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
  const spy = installProofSpy((index) =>
    index === 0 ? options.poolMinor : options.computerMinor,
  );
  // The computer is in the fleet and not yet connected: the pool serves.
  const authority = mountTestSelectionAuthority({
    hosts: [
      {
        hostId: COMPUTER_HOST_ID,
        kind: "remote",
        teamOwned: false,
        route: "relay",
      },
    ],
    savedPick: COMPUTER_HOST_ID,
    readyComputers: [],
  });
  openTestEpicTab(tabId, epicId, "Proof task");
  getEpicSessionController().attachSurface(epicId, tabId);

  // The tile: it shows and writes the held body while one is held, and the
  // current handle's otherwise (`collab-tile-body.tsx`).
  const tile: {
    handle: OpenEpicStoreHandle | null;
    release: () => void;
  } = { handle: null, release: () => undefined };
  const followTile = (): void => {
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
  const shownFragment = (): Y.XmlFragment | null => {
    followTile();
    return (
      tile.handle?.store.getState().getArtifactFragment(artifactId) ?? null
    );
  };

  const servers: ProofServer[] = [];
  const flushAll = async (): Promise<void> => {
    for (let pass = 0; pass < 6; pass += 1)
      await act(async () => {
        for (const worker of spy.workers) await worker.flush();
      });
    followTile();
  };
  // Each server takes the batches it was sent, once, and answers them.
  const taken = new Map<ProofServer, number>();
  const serve = async (): Promise<void> => {
    for (const server of servers) {
      const from = taken.get(server) ?? 0;
      const writes = server.lane.updates.slice(from);
      if (writes.length === 0 || !server.answers) continue;
      taken.set(server, server.lane.updates.length);
      for (const { update } of writes) Y.applyUpdate(server.doc, update);
      await act(async () => {
        server.lane.docAck(server.guid, server.doc, {
          publishedSeq: server.answerPosition,
        });
        await spy.workers[servers.indexOf(server)]?.flush();
      });
    }
  };
  const fingerprint = (): string =>
    JSON.stringify({
      shown: shownFragmentTexts(),
      by: tile.handle?.hostId ?? null,
      held:
        registry.heldArtifactBody(epicId, artifactId)?.source.hostId ?? null,
      unsynced: registry.hasUnsyncedEdits(epicId),
      sent: servers.map((server) => server.lane.updates.length),
    });
  const shownFragmentTexts = (): string[] | null => {
    const fragment = shownFragment();
    return fragment === null ? null : paragraphTexts(fragment);
  };
  // Drives the app and the servers until nothing moves between two rounds.
  const settle = async (): Promise<void> => {
    let previous = "";
    for (let round = 0; round < 24; round += 1) {
      await flushAll();
      await serve();
      await flushAll();
      const now = fingerprint();
      if (now === previous) return;
      previous = now;
    }
    throw new Error("the window and the servers never came to rest");
  };

  const openHost = async ({
    hostId,
    sessionIndex,
    epoch,
    seed,
    seedPosition,
    serverClientId,
  }: {
    readonly hostId: string;
    readonly sessionIndex: number;
    readonly epoch: string;
    readonly seed: Y.Doc;
    readonly seedPosition: number | undefined;
    readonly serverClientId: number;
  }): Promise<ProofServer> => {
    const previous = registry.peek(epicId);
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
    act(() => {
      status.onConnectionStatus("open", null, null, null);
      state.onConnectionStatus("open", null, null, null);
      status.onSnapshot(poolStatusLaneSnapshot(epoch), true);
      state.onSnapshot(stateSnapshot(epoch, artifactId));
    });
    await waitFor(() => {
      const current = registry.peek(epicId);
      expect(current).not.toBeNull();
      expect(current).not.toBe(previous);
    });
    const handle = registry.peek(epicId);
    assertTestFixture(handle, "expected the next host's handle");
    followTile();
    const liveLane = (): ProofBodyLane | undefined =>
      session.bodyLanes.find(
        (lane) => lane.authorityEpoch === epoch && !lane.closed,
      );
    await waitFor(() => expect(liveLane()).toBeDefined());
    const lane = liveLane();
    assertTestFixture(lane, "expected the next host's body lane");
    const guid = `${epoch}-guid`;
    const doc = new Y.Doc();
    doc.clientID = serverClientId;
    onTestFinished(() => doc.destroy());
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(seed));
    const server: ProofServer = {
      hostId,
      handle,
      lane,
      epoch,
      guid,
      doc,
      answers: true,
      answerPosition: undefined,
      seedPosition,
    };
    servers.push(server);
    await act(async () => {
      lane.doc(guid, doc, { publishedSeq: seedPosition });
      await spy.workers[sessionIndex]?.flush();
    });
    await waitFor(() =>
      expect(
        handle.store.getState().getArtifactBodyAvailability(artifactId),
      ).toBe("ready"),
    );
    await flushAll();
    return server;
  };

  const poolSeed = bodyDoc(artifactId, options.poolSeed, 6001);
  const pool = await openHost({
    hostId: POOL_HOST_ID,
    sessionIndex: 0,
    epoch: `${name}-pool`,
    seed: poolSeed,
    seedPosition: options.poolSeedPosition,
    serverClientId: 6002,
  });
  expect(registry.heldArtifactBody(epicId, artifactId)).toBeNull();

  return {
    epicId,
    artifactId,
    pool,
    spy,
    shown: shownFragmentTexts,
    shownBy: () => {
      followTile();
      return tile.handle?.hostId ?? null;
    },
    unsynced: () => registry.hasUnsyncedEdits(epicId),
    heldBy: () =>
      registry.heldArtifactBody(epicId, artifactId)?.source.hostId ?? null,
    type: (word) => {
      const fragment = shownFragment();
      assertTestFixture(fragment, "expected the window's body");
      typeAtEnd(fragment, word);
    },
    settle,
    openComputer: async (seed, seedPosition) => {
      authority.connectComputer(COMPUTER_HOST_ID);
      authority.finishReturnDamping();
      return openHost({
        hostId: COMPUTER_HOST_ID,
        sessionIndex: 1,
        epoch: `${name}-computer`,
        seed,
        seedPosition,
        serverClientId: 6003,
      });
    },
  };
}

/**
 * A server's copy changes, and it sends the change to the window as a refresh:
 * `edit` runs on its copy's body.
 */
export function serverRefresh(
  server: ProofServer,
  artifactId: string,
  edit: (fragment: Y.XmlFragment) => void,
  extras: { readonly publishedSeq?: number },
): void {
  const before = Y.encodeStateVector(server.doc);
  edit(server.doc.getXmlFragment(artifactBodyFragmentName(artifactId)));
  server.lane.docUpdate(
    server.guid,
    Y.encodeStateAsUpdate(server.doc, before),
    extras,
  );
}

/** Replaces the last word of the first paragraph with another. */
export function replaceLastWord(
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
