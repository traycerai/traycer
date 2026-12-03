/**
 * The story the column 1 release tests tell: a window shows a task on the
 * server pool, types words there, and the task returns to the person's
 * computer. Only the servers' frames are scripted (the pool's, then the
 * computer's); the registry, controller, stores and runtime workers are real.
 *
 * The window is "w2". It never saw the other window's word `vn2a`, which sits
 * at the end of the same paragraph on the pool. Its own word `vn2b` reached the
 * pool and was answered, and then the pool went away. The computer's copy
 * holds `a`, and `b` reaches it later as the pool's saved revision.
 */
import { act, waitFor } from "@testing-library/react";
import { expect, onTestFinished } from "vitest";
import * as Y from "yjs";
import { artifactSubscribeServerFrameSchemaV15 } from "@traycer/protocol/host/epic/artifact-subscribe";
import type { ArtifactSeedCoverage } from "@traycer/protocol/host/epic/artifact-subscribe";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { epicStateSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/state-subscribe";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { encodeDocStateVectorBase64 } from "@/stores/epics/open-epic/runtime/dirty-watermark";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import { __resetEpicParkingForTests } from "@/lib/epics/epic-parking";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityPlaneAnsweringForTests,
} from "@/stores/agent-activity-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { setDesktopEpicOwnershipBridge } from "@/lib/windows/desktop-epic-ownership";
import { resetFakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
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
} from "@/lib/registries/test-support/epic-session-pool-test-support";

/** One paragraph, as a server's copy of the document holds it. */
function paragraphBodyDoc(
  artifactId: string,
  text: string,
  clientId: number,
): Y.Doc {
  const doc = new Y.Doc();
  doc.clientID = clientId;
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText(text)]);
  doc
    .getXmlFragment(artifactBodyFragmentName(artifactId))
    .insert(0, [paragraph]);
  return doc;
}

function contentOf(text: Y.XmlText): string {
  const content: unknown = text.toJSON();
  if (typeof content !== "string")
    throw new Error("expected paragraph text content");
  return content;
}

export function paragraphTexts(fragment: Y.XmlFragment): string[] {
  const paragraphs: string[] = [];
  for (let index = 0; index < fragment.length; index += 1) {
    const paragraph: unknown = fragment.get(index);
    if (!(paragraph instanceof Y.XmlElement)) {
      throw new Error("expected a body paragraph");
    }
    const text: unknown = paragraph.get(0);
    if (!(text instanceof Y.XmlText))
      throw new Error("expected paragraph text");
    paragraphs.push(contentOf(text));
  }
  return paragraphs;
}

function firstParagraphText(fragment: Y.XmlFragment): Y.XmlText {
  const paragraph = fragment.get(0);
  if (!(paragraph instanceof Y.XmlElement)) {
    throw new Error("expected the first paragraph");
  }
  const text = paragraph.get(0);
  if (!(text instanceof Y.XmlText)) {
    throw new Error("expected text in the first paragraph");
  }
  return text;
}

/** A change to the first paragraph, made where `anchor` is found in it. */
export type ParagraphEdit = (text: Y.XmlText) => void;

function locate(text: Y.XmlText, word: string): number {
  const at = contentOf(text).indexOf(word);
  if (at < 0) throw new Error(`expected "${word}" in the paragraph`);
  return at;
}

export const edits = {
  /** A word at the end of the line. */
  append:
    (word: string): ParagraphEdit =>
    (text) =>
      text.insert(text.length, ` ${word}`),
  /** A word right after `anchor`, in the middle of the line. */
  after:
    (anchor: string, word: string): ParagraphEdit =>
    (text) =>
      text.insert(locate(text, anchor) + anchor.length, ` ${word}`),
  /** A word removed, with the space before it. */
  remove:
    (word: string): ParagraphEdit =>
    (text) =>
      text.delete(locate(text, word) - 1, word.length + 1),
  /** A word typed over. */
  replace:
    (from: string, to: string): ParagraphEdit =>
    (text) => {
      const at = locate(text, from);
      text.delete(at, from.length);
      text.insert(at, to);
    },
} as const;

/** The same structured check the n2 rig makes: a state the person could see. */
export interface ReleaseRigSnapshot {
  /** What the window shows. */
  readonly shown: readonly string[] | null;
  /** What the computer holds. */
  readonly computer: readonly string[];
  /** What the pool holds. */
  readonly pool: readonly string[];
  /** The host of the body the window keeps showing in place of the new copy. */
  readonly held: string | null;
  /** The pill: the window owes something. */
  readonly unsynced: boolean;
  readonly poolWrites: number;
  readonly computerWrites: number;
  /** The body writer's suspend/resume calls, as `<host>:<suspended>`. */
  readonly suspensions: readonly string[];
  /** Handles kept alive for the document beside the current one. */
  readonly retained: number;
  readonly carrySources: number;
}

export interface SeedOptions {
  /** Words the computer's copy holds after "published words". */
  readonly words: readonly string[];
  readonly position?: number;
  /** The computer's seed states that it holds the pool's document up to now. */
  readonly receipt?: "pool-document";
  /** Typed in the window after the computer's handle is installed, before its seed arrives. */
  readonly typedBeforeSeed?: ParagraphEdit;
}

export interface ReleaseRig {
  readonly artifactId: string;
  /** The window's edit, made in the editor the tile shows. */
  readonly type: (edit: ParagraphEdit) => Promise<void>;
  /** The other window's word, at the end of the line on the pool. */
  readonly otherWindowTypesOnPool: (word: string) => void;
  /** The pool takes what w2 sent and answers it. */
  readonly poolAnswers: (position: number | undefined) => Promise<void>;
  /** The pool's lane drops: the pool is gone. */
  readonly poolLeaves: () => Promise<void>;
  /** The task is served by the computer; its seed arrives. */
  readonly computerSeeds: (seed: SeedOptions) => Promise<void>;
  /** The computer takes in the pool's saved revision of w2's word. */
  readonly computerEdits: (
    edit: ParagraphEdit,
    position: number | undefined,
    delivery: "now" | "frame-only",
  ) => Promise<void>;
  /** The computer's frame is processed. */
  readonly drive: () => Promise<void>;
  readonly snapshot: () => ReleaseRigSnapshot;
  /**
   * Drive the servers until the window reaches `goal`, or fail with the last
   * difference. Nothing here waits for a time to pass.
   */
  readonly reaches: (goal: {
    readonly text: readonly string[];
  }) => Promise<void>;
}

export interface ReleaseRigOptions {
  readonly name: string;
}

/** Reset what the registry, workers and stores keep between tests. */
export function prepareColumn1ReleaseWorld(): () => void {
  window.localStorage.clear();
  __getOpenEpicRegistryForTests().disposeAll();
  __resetEpicParkingForTests();
  __setAgentActivityPlaneAnsweringForTests();
  resetFakeDurableStreamTransports();
  installTestEpicSessionEnvironment(defaultTestEpicSessionEnvironment());
  setTestEffectiveHost("host-a", true);
  const previousWorkerFactory = getEpicRuntimeWorkerFactoryOverride();
  return () => {
    __getOpenEpicRegistryForTests().disposeAll();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    __resetEpicParkingForTests();
    __resetAgentActivityStoreForTests();
    useSelectionAuthorityStore.getState().reset();
    __setEpicRuntimeWorkerFactoryForTests(previousWorkerFactory);
    setDesktopEpicOwnershipBridge(null);
    useAuthStore.setState({
      status: "signed-out",
      profile: null,
      contextMetadata: null,
    });
  };
}

export async function openReleaseRig(
  options: ReleaseRigOptions,
): Promise<ReleaseRig> {
  const { name } = options;
  const epicId = `epic-${name}`;
  const tabId = `tab-${name}`;
  const artifactId = `spec-${name}`;
  const base = 3000;
  useAuthStore.setState({
    status: "signed-in",
    profile: {
      userId: "synthetic-user",
      userName: "synthetic-user",
      email: "synthetic-user",
    },
    contextMetadata: { userId: "synthetic-user", username: "synthetic-user" },
  });
  const controller = getEpicSessionController();
  const registry = __getOpenEpicRegistryForTests();
  const spy = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);

  const bodyOf = (doc: Y.Doc) =>
    doc.getXmlFragment(artifactBodyFragmentName(artifactId));
  const served = (clientId: number, words: readonly string[]) => {
    const doc = paragraphBodyDoc(
      artifactId,
      ["published words", ...words].join(" "),
      clientId,
    );
    onTestFinished(() => doc.destroy());
    return doc;
  };
  const stateSnapshot = (authorityEpoch: string) => {
    const frame = epicStateSubscribeServerFrameSchemaV11.parse({
      kind: "snapshot",
      hasBinaryPayload: false,
      basis: "cold",
      authorityEpoch,
      position: 0,
      reconciledWithCloud: false,
      epicMeta: {
        revision: 0,
        meta: { title: "Release task", updatedAt: 1000 },
      },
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
  };

  // The frames a server sends on the document stream, with a position where
  // the server states one.
  const sendDoc = (
    lane: CapturedPoolBodyLane,
    guid: string,
    doc: Y.Doc,
    extra: {
      readonly position: number | undefined;
      readonly receipt: ArtifactSeedCoverage | undefined;
    },
  ) => {
    const frame = artifactSubscribeServerFrameSchemaV15.parse({
      kind: "doc",
      hasBinaryPayload: true,
      authorityEpoch: lane.authorityEpoch,
      artifactId,
      docGuid: guid,
      stateVectorBase64: encodeDocStateVectorBase64(doc),
      ...(extra.position === undefined ? {} : { publishedSeq: extra.position }),
      ...(extra.receipt === undefined ? {} : { seedCoverage: extra.receipt }),
    });
    if (frame.kind !== "doc") throw new Error("expected artifact doc frame");
    lane.callbacks.onDoc(frame, Y.encodeStateAsUpdate(doc));
  };
  const sendUpdate = (
    lane: CapturedPoolBodyLane,
    guid: string,
    update: Uint8Array,
    position: number | undefined,
  ) => {
    const frame = artifactSubscribeServerFrameSchemaV15.parse({
      kind: "docUpdate",
      hasBinaryPayload: true,
      authorityEpoch: lane.authorityEpoch,
      artifactId,
      docGuid: guid,
      ...(position === undefined ? {} : { publishedSeq: position }),
    });
    if (frame.kind !== "docUpdate") throw new Error("expected update frame");
    lane.callbacks.onDocUpdate(frame, update);
  };
  const sendAck = (
    lane: CapturedPoolBodyLane,
    guid: string,
    doc: Y.Doc,
    position: number | undefined,
  ) => {
    const frame = artifactSubscribeServerFrameSchemaV15.parse({
      kind: "docAck",
      hasBinaryPayload: false,
      authorityEpoch: lane.authorityEpoch,
      artifactId,
      docGuid: guid,
      coverageStateVectorBase64: encodeDocStateVectorBase64(doc),
      ...(position === undefined ? {} : { publishedSeq: position }),
    });
    if (frame.kind !== "docAck") throw new Error("expected ack frame");
    lane.callbacks.onDocAck(frame);
  };

  // The tile: it shows and writes the held body while one is held, and the
  // current handle's otherwise.
  const tile: {
    handle: OpenEpicStoreHandle | null;
    release: () => void;
    readonly suspensions: string[];
  } = { handle: null, release: () => {}, suspensions: [] };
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
    const stopWriter = shownBy.registerBodyWriter?.(artifactId, (suspended) =>
      tile.suspensions.push(`${shownBy.hostId}:${String(suspended)}`),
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
  const shownFragment = () => {
    followTile();
    const fragment = tile.handle?.store
      .getState()
      .getArtifactFragment(artifactId);
    assertTestFixture(fragment, "expected the tile's body");
    return fragment;
  };
  const readShown = (): readonly string[] | null => {
    followTile();
    const fragment = tile.handle?.store
      .getState()
      .getArtifactFragment(artifactId);
    return fragment === null || fragment === undefined
      ? null
      : paragraphTexts(fragment);
  };

  const flushAll = async () => {
    for (let pass = 0; pass < 6; pass += 1)
      await act(async () => {
        for (const worker of spy.workers) await worker.flush();
      });
    followTile();
  };

  // The window opens on the person's computer, holds nothing, and is moved to
  // the pool.
  setTestEffectiveHost("host-a", true);
  openTestEpicTab(tabId, epicId, "Release task");
  controller.attachSurface(epicId, tabId);
  const openHost = async (hostId: string, index: number, epoch: string) => {
    const previous = index === 0 ? null : registry.peek(epicId);
    setTestEffectiveHost(hostId, true);
    await waitFor(() => expect(spy.sessions).toHaveLength(index + 1));
    const session = spy.sessions.at(index);
    assertPoolTaskLanes(session, "expected the host's task lanes");
    act(() => {
      session.status.onConnectionStatus("open", null, null, null);
      session.state.onConnectionStatus("open", null, null, null);
      session.status.onSnapshot(poolStatusLaneSnapshot(epoch), true);
      session.state.onSnapshot(stateSnapshot(epoch));
    });
    await waitFor(() => {
      const current = registry.peek(epicId);
      expect(current).not.toBeNull();
      expect(current).not.toBe(previous);
    });
    const handle = registry.peek(epicId);
    assertTestFixture(handle, "expected the host's handle");
    // The first host's body is demanded by a lease alone; later hosts' by the tile.
    const releaseFirstLease =
      index === 0
        ? handle.store.getState().acquireArtifactBodyLease(artifactId)
        : () => {};
    if (index > 0) followTile();
    const liveLane = () =>
      session.bodyLanes.find(
        (lane) =>
          lane.artifactId === artifactId &&
          lane.authorityEpoch === epoch &&
          !lane.closed,
      );
    await waitFor(() => expect(liveLane()).toBeDefined());
    const lane = liveLane();
    assertTestFixture(lane, "expected the host's body lane");
    const worker = spy.workers.at(index);
    assertTestFixture(worker, "expected the host's worker");
    return {
      handle,
      lane,
      worker,
      epoch,
      guid: `${epoch}-guid`,
      releaseFirstLease,
    };
  };

  const source = await openHost("host-a", 0, `${name}-first-epoch`);
  const sourceDoc = served(base, []);
  await act(async () => {
    sendDoc(source.lane, source.guid, sourceDoc, {
      position: undefined,
      receipt: undefined,
    });
    await source.worker.flush();
  });
  await waitFor(() =>
    expect(
      source.handle.store.getState().getArtifactBodyAvailability(artifactId),
    ).toBe("ready"),
  );
  source.releaseFirstLease();

  // w2 on the pool.
  const pool = await openHost(POOL_HOST_ID, 1, `${name}-pool`);
  const poolDoc = served(base + 1, []);
  const poolBeforeOtherWindow = { vector: Y.encodeStateVector(poolDoc) };
  await act(async () => {
    sendDoc(pool.lane, pool.guid, poolDoc, {
      position: 70,
      receipt: undefined,
    });
    await pool.worker.flush();
  });
  await waitFor(() =>
    expect(
      pool.handle.store.getState().getArtifactBodyAvailability(artifactId),
    ).toBe("ready"),
  );
  await flushAll();
  expect(registry.heldArtifactBody(epicId, artifactId)).toBeNull();
  expect(tile.handle).toBe(pool.handle);

  let poolTaken = 0;
  const computerRef: {
    doc: Y.Doc | null;
    lane: CapturedPoolBodyLane | null;
    worker: { flush: () => Promise<void> } | null;
    epoch: string;
    guid: string;
    taken: number;
  } = {
    doc: null,
    lane: null,
    worker: null,
    epoch: "",
    guid: "",
    taken: 0,
  };

  // The computer takes and acknowledges whatever w2 sends it.
  const serveComputer = async () => {
    const { lane, doc, worker } = computerRef;
    if (lane === null || doc === null || worker === null) return;
    for (;;) {
      await flushAll();
      const writes = lane.updates.slice(computerRef.taken);
      if (writes.length === 0) return;
      computerRef.taken = lane.updates.length;
      for (const { update } of writes) Y.applyUpdate(doc, update);
      await act(async () => {
        sendAck(lane, computerRef.guid, doc, undefined);
        await worker.flush();
      });
    }
  };

  const snapshot = (): ReleaseRigSnapshot => ({
    shown: readShown(),
    computer:
      computerRef.doc === null ? [] : paragraphTexts(bodyOf(computerRef.doc)),
    pool: paragraphTexts(bodyOf(poolDoc)),
    held: registry.heldArtifactBody(epicId, artifactId)?.source.hostId ?? null,
    unsynced: registry.hasUnsyncedEdits(epicId),
    poolWrites: pool.lane.updates.length,
    computerWrites: computerRef.lane?.updates.length ?? 0,
    suspensions: [...tile.suspensions],
    retained: registry.retainedCountForTests(epicId),
    carrySources: registry.bodyCarrySources(epicId).length,
  });

  return {
    artifactId,
    type: async (edit) => {
      edit(firstParagraphText(shownFragment()));
      await serveComputer();
      await flushAll();
    },
    otherWindowTypesOnPool: (word) => {
      const otherWindow = new Y.Doc();
      otherWindow.clientID = base + 2;
      onTestFinished(() => otherWindow.destroy());
      Y.applyUpdate(otherWindow, Y.encodeStateAsUpdate(poolDoc));
      const text = firstParagraphText(bodyOf(otherWindow));
      text.insert(text.length, ` ${word}`);
      Y.applyUpdate(
        poolDoc,
        Y.encodeStateAsUpdate(otherWindow, poolBeforeOtherWindow.vector),
      );
    },
    poolAnswers: async (position) => {
      await waitFor(() =>
        expect(pool.lane.updates.length).toBeGreaterThan(poolTaken),
      );
      const writes = pool.lane.updates.slice(poolTaken);
      poolTaken = pool.lane.updates.length;
      for (const { update } of writes) Y.applyUpdate(poolDoc, update);
      await act(async () => {
        sendAck(pool.lane, pool.guid, poolDoc, position);
        await pool.worker.flush();
      });
      await flushAll();
    },
    poolLeaves: async () => {
      act(() =>
        pool.lane.callbacks.onConnectionStatus(
          "reconnecting",
          null,
          null,
          null,
        ),
      );
      await flushAll();
    },
    computerSeeds: async (seed) => {
      const computer = await openHost("host-a", 2, `${name}-computer`);
      const doc = served(base + 3, seed.words);
      computerRef.doc = doc;
      computerRef.lane = computer.lane;
      computerRef.worker = computer.worker;
      computerRef.epoch = computer.epoch;
      computerRef.guid = computer.guid;
      if (seed.typedBeforeSeed !== undefined) {
        seed.typedBeforeSeed(firstParagraphText(shownFragment()));
        await flushAll();
      }
      const receipt =
        seed.receipt === undefined
          ? undefined
          : {
              docGuid: pool.guid,
              snapshotBase64: btoa(
                Array.from(Y.encodeSnapshot(Y.snapshot(poolDoc)), (byte) =>
                  String.fromCharCode(byte),
                ).join(""),
              ),
            };
      await act(async () => {
        sendDoc(computer.lane, computer.guid, doc, {
          position: seed.position,
          receipt,
        });
        await computer.worker.flush();
      });
      await serveComputer();
    },
    computerEdits: async (edit, position, delivery) => {
      const { doc, lane, worker } = computerRef;
      assertTestFixture(doc, "the computer has not seeded yet");
      assertTestFixture(lane, "the computer has no lane");
      assertTestFixture(worker, "the computer has no worker");
      const before = Y.encodeStateVector(doc);
      edit(firstParagraphText(bodyOf(doc)));
      const update = Y.encodeStateAsUpdate(doc, before);
      if (delivery === "now") {
        await act(async () => {
          sendUpdate(lane, computerRef.guid, update, position);
          await worker.flush();
        });
        await serveComputer();
      } else {
        act(() => sendUpdate(lane, computerRef.guid, update, position));
      }
    },
    drive: async () => {
      await serveComputer();
    },
    snapshot,
    reaches: async (goal) => {
      await waitFor(
        async () => {
          await serveComputer();
          expect(snapshot()).toMatchObject({
            shown: goal.text,
            computer: goal.text,
            held: null,
            unsynced: false,
            retained: 0,
            carrySources: 0,
          });
        },
        { timeout: 4000 },
      );
    },
  };
}

/** How many times `word` appears across the paragraphs. */
export function occurrences(texts: readonly string[], word: string): number {
  return texts.join(" ").split(word).length - 1;
}
