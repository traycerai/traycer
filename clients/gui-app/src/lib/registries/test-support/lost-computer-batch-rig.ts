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
import {
  artifactSubscribeServerFrameSchemaV14,
  type ArtifactSeedCoverage,
} from "@traycer/protocol/host/epic/artifact-subscribe";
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
  assertPoolTaskLanes,
  assertTestFixture,
  COMPLETE_TEST_LANE_MANIFEST,
  installPoolTaskTransportSpy,
  poolStatusLaneSnapshot,
  type CapturedPoolBodyLane,
  type CapturedPoolTaskSession,
  type PoolTaskTransportSpy,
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
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { OpenEpicSessionRegistry } from "@/stores/epics/open-epic/session-registry";

export { POOL_HOST_ID, assertTestFixture };

export const COMPUTER_HOST_ID = "host-a";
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

/** The receipt a computer sends for a copy that holds exactly `doc`. */
export function receiptOf(docGuid: string, doc: Y.Doc): ArtifactSeedCoverage {
  const bytes = Y.encodeSnapshot(Y.snapshot(doc));
  const binary = Array.from(bytes, (byte) => String.fromCharCode(byte)).join(
    "",
  );
  return { docGuid, snapshotBase64: btoa(binary) };
}

// ── Frames ──────────────────────────────────────────────────────────────────

export function deliverDoc(
  lane: CapturedPoolBodyLane,
  frame: {
    readonly docGuid: string;
    readonly doc: Y.Doc;
    readonly receipt: ArtifactSeedCoverage | null;
  },
): void {
  const parsed = artifactSubscribeServerFrameSchemaV14.parse({
    kind: "doc",
    hasBinaryPayload: true,
    authorityEpoch: lane.authorityEpoch,
    artifactId: lane.artifactId,
    docGuid: frame.docGuid,
    stateVectorBase64: encodeDocStateVectorBase64(frame.doc),
    ...(frame.receipt === null ? {} : { seedCoverage: frame.receipt }),
  });
  if (parsed.kind !== "doc") throw new Error("expected a doc frame");
  lane.callbacks.onDoc(parsed, Y.encodeStateAsUpdate(frame.doc));
}

export function deliverAck(
  lane: CapturedPoolBodyLane,
  docGuid: string,
  doc: Y.Doc,
): void {
  const parsed = artifactSubscribeServerFrameSchemaV14.parse({
    kind: "docAck",
    hasBinaryPayload: false,
    authorityEpoch: lane.authorityEpoch,
    artifactId: lane.artifactId,
    docGuid,
    coverageStateVectorBase64: encodeDocStateVectorBase64(doc),
  });
  if (parsed.kind !== "docAck") throw new Error("expected a docAck frame");
  lane.callbacks.onDocAck(parsed);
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
  readonly session: CapturedPoolTaskSession;
  readonly handle: OpenEpicStoreHandle;
  readonly lane: CapturedPoolBodyLane;
  /** Updates this lane has been sent, as the whole paragraph texts they make. */
  readonly sentTexts: string[];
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
  /** The effective host changes and that host's task opens. */
  openHost: (hostId: string, epoch: string) => Promise<HoldHost>;
  /** The lane stops answering but the session is not replaced. */
  dropLane: (host: HoldHost) => void;
  /** The same lane reports itself open again, with no new session. */
  reopenLane: (host: HoldHost) => void;
  /** How many servers the window has opened a task on. */
  sessionCount: () => number;
  /** The server answers the batch it has taken, covering `doc`. */
  acknowledge: (host: HoldHost, docGuid: string, doc: Y.Doc) => Promise<void>;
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
    },
  ) => Promise<() => Promise<void>>;
}

export async function openHoldRig(options: {
  readonly name: string;
  readonly firstGuid: string;
  readonly clientBase: number;
  /** The host that serves the window first: the computer unless a case says the pool. */
  readonly firstHostId?: string;
  /** The paragraphs the document starts with; the first is `SEED_TEXT`. */
  readonly seedParagraphs?: readonly string[];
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
  const spy: PoolTaskTransportSpy = installPoolTaskTransportSpy(
    COMPLETE_TEST_LANE_MANIFEST,
  );
  setTestEffectiveHost(firstHostId, true);
  openTestEpicTab(`tab-${name}`, epicId, "Hold task");
  getEpicSessionController().attachSurface(epicId, `tab-${name}`);

  const clientIds = {
    computer: options.clientBase,
    pool: options.clientBase + 1,
    returned: options.clientBase + 3,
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

  const openHost = async (hostId: string, epoch: string): Promise<HoldHost> => {
    const previous = registry.peek(epicId);
    const index = spy.sessions.length;
    setTestEffectiveHost(hostId, true);
    await waitFor(() => expect(spy.sessions).toHaveLength(index + 1));
    const session = spy.sessions.at(index);
    assertPoolTaskLanes(session, "expected the next host's lanes");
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
    return { hostId, epoch, session, handle, lane, sentTexts: [] };
  };

  // The first host opens and serves the seed.
  await waitFor(() => expect(spy.sessions).toHaveLength(1));
  const firstSession = spy.sessions.at(0);
  assertPoolTaskLanes(firstSession, "expected the computer's lanes");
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
    sentTexts: [],
  };
  const serve: HoldRig["serve"] = async (host, frame) => {
    let taken = 0;
    const turn = async () => {
      for (let pass = 0; pass < 4; pass += 1) {
        await flush();
        const writes = host.lane.updates.slice(taken);
        if (writes.length === 0) continue;
        taken = host.lane.updates.length;
        for (const { update } of writes) Y.applyUpdate(frame.doc, update);
        host.sentTexts.push(paragraphTexts(bodyOf(frame.doc)).join(" | "));
        await act(async () => {
          deliverAck(host.lane, frame.docGuid, frame.doc);
          await Promise.resolve();
        });
      }
      await flush();
    };
    await act(async () => {
      deliverDoc(host.lane, frame);
      await Promise.resolve();
    });
    await turn();
    return turn;
  };
  await act(async () => {
    deliverDoc(computerLane, {
      docGuid: options.firstGuid,
      doc: seed,
      receipt: null,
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

  return {
    epicId,
    artifactId,
    registry,
    computer,
    seed,
    clientIds,
    own,
    edit: (change) => change(fragment()),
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
    openHost,
    dropLane: (host) =>
      act(() =>
        host.lane.callbacks.onConnectionStatus(
          "reconnecting",
          null,
          null,
          null,
        ),
      ),
    serve,
    reopenLane: (host) =>
      act(() =>
        host.lane.callbacks.onConnectionStatus("open", null, null, null),
      ),
    sessionCount: () => spy.sessions.length,
    acknowledge: async (host, docGuid, doc) => {
      await act(async () => {
        deliverAck(host.lane, docGuid, doc);
        await Promise.resolve();
      });
      await flush();
    },
  };
}
