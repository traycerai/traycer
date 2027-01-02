/**
 * A window shows a document served by the person's computer. Its connection to
 * the computer blinks while a word it typed is not answered, and it comes back
 * to the same computer. Only the computer's frames are scripted; the registry,
 * controller, stores and runtime workers are real.
 *
 * The computer is a real Y document: it applies the bytes the window sent it,
 * and what it answers on the return (its state vector, and the update the
 * window lacks) is computed from that document. So a word it got and a word it
 * did not get differ only in whether the batch was applied.
 */
import { act, waitFor } from "@testing-library/react";
import { expect, onTestFinished } from "vitest";
import * as Y from "yjs";
import { artifactSubscribeServerFrameSchemaV15 } from "@traycer/protocol/host/epic/artifact-subscribe";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { epicStateSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/state-subscribe";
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
import {
  fakeDurableStreamTransports,
  resetFakeDurableStreamTransports,
} from "@/lib/host/test-support/fake-durable-stream-transport";
import {
  defaultTestEpicSessionEnvironment,
  installTestEpicSessionEnvironment,
  openTestEpicTab,
  setTestEffectiveHost,
  type TestEpicSessionEnvironment,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import {
  assertPoolTaskLanes,
  assertTestFixture,
  COMPLETE_TEST_LANE_MANIFEST,
  installPoolTaskTransportSpy,
  poolStatusLaneSnapshot,
} from "@/lib/registries/test-support/epic-session-pool-test-support";

/** A change to the body, made where the words it names are found. */
export type BodyEdit = (fragment: Y.XmlFragment) => void;

function paragraphTextAt(fragment: Y.XmlFragment, index: number): Y.XmlText {
  const paragraph = fragment.get(index);
  if (!(paragraph instanceof Y.XmlElement)) {
    throw new Error(`expected paragraph ${String(index)}`);
  }
  const text = paragraph.get(0);
  if (!(text instanceof Y.XmlText)) {
    throw new Error(`expected text in paragraph ${String(index)}`);
  }
  return text;
}

function contentOf(text: Y.XmlText): string {
  const content: unknown = text.toJSON();
  if (typeof content !== "string") throw new Error("expected paragraph text");
  return content;
}

function paragraphTexts(fragment: Y.XmlFragment): string[] {
  return Array.from({ length: fragment.length }, (_, index) =>
    contentOf(paragraphTextAt(fragment, index)),
  );
}

/** Every edit names the paragraph it changes, counting from 0. */
export const edits = {
  append:
    (paragraph: number, word: string): BodyEdit =>
    (fragment) => {
      const text = paragraphTextAt(fragment, paragraph);
      text.insert(text.length, ` ${word}`);
    },
  prepend:
    (paragraph: number, word: string): BodyEdit =>
    (fragment) => {
      paragraphTextAt(fragment, paragraph).insert(0, `${word} `);
    },
  /** A word removed, with the space before it. */
  remove:
    (paragraph: number, word: string): BodyEdit =>
    (fragment) => {
      const text = paragraphTextAt(fragment, paragraph);
      const at = contentOf(text).indexOf(word);
      if (at < 0) throw new Error(`expected "${word}" in the paragraph`);
      text.delete(at - 1, word.length + 1);
    },
} as const;

export interface BlinkRigSnapshot {
  readonly shown: readonly string[] | null;
  readonly computer: readonly string[];
  /** The pill: the window owes something. */
  readonly unsynced: boolean;
  /** Batches the window has sent the computer, in all. */
  readonly writes: number;
  /** Batches among them that carry text; a batch of only deletions does not. */
  readonly textWrites: number;
  /** Words of this document the window still owes the computer. */
  readonly owedCuts: number;
  /** What the window waits for before it settles this document; null when nothing. */
  readonly awaiting: string | null;
}

export interface PendingSend {
  /** Pieces of text already inside the computer's state vector. */
  readonly textTheComputerHas: number;
  readonly textTheComputerLacks: number;
}

export interface BlinkRig {
  /** The window's edit, made in the editor the tile shows; the worker sends it. */
  readonly type: (edit: BodyEdit) => Promise<void>;
  /**
   * The computer takes the next `count` batches the window sent it (all by
   * default) and its answer is lost.
   */
  readonly computerTakes: (count: number | undefined) => Promise<void>;
  /** The computer never receives the next `count` batches (all by default). */
  readonly computerNeverReceives: (count: number | undefined) => Promise<void>;
  /** The computer takes the next batches and answers them. */
  readonly computerAnswers: () => Promise<void>;
  /** Another person changes the computer's copy. */
  readonly otherChanges: (edit: BodyEdit) => void;
  /** The connection to the computer is gone. */
  readonly connectionBlinks: () => void;
  /** The task's own streams are gone, or back. */
  readonly taskStreams: (up: boolean) => Promise<void>;
  readonly artifactId: string;
  readonly epicId: string;
  /**
   * The connection is back. The window names what it has; the computer
   * answers on the same document with its own whole state vector and only what
   * the window lacks.
   */
  readonly connectionReturns: () => Promise<void>;
  /**
   * What the window has sent since the computer last took batches, read
   * against the computer's own state: the pieces of text the computer already
   * has, and the pieces it lacks.
   */
  readonly pendingSend: () => PendingSend;
  /** The computer takes and answers what the window sends, until nothing more is sent. */
  readonly settle: () => Promise<void>;
  readonly snapshot: () => BlinkRigSnapshot;
  /** Drive the computer until the window shows `text`, synced, and the computer holds it. */
  readonly reaches: (text: readonly string[]) => Promise<void>;
}

export interface BlinkRigOptions {
  readonly name: string;
  readonly paragraphs: readonly string[];
  /** The position a document on the chain states; none for one in its room. */
  readonly position: number | undefined;
  /** The client the window reads the computer's row through. */
  readonly resolveHostClient?: TestEpicSessionEnvironment["resolveHostClient"];
}

/** Reset what the registry, workers and stores keep between tests. */
export function prepareConnectionBlinkWorld(): () => void {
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

export async function openConnectionBlinkRig(
  options: BlinkRigOptions,
): Promise<BlinkRig> {
  const { name, position } = options;
  const epicId = `epic-${name}`;
  const tabId = `tab-${name}`;
  const artifactId = `spec-${name}`;
  const authorityEpoch = `${name}-epoch`;
  const docGuid = `${name}-guid`;
  useAuthStore.setState({
    status: "signed-in",
    profile: {
      userId: "synthetic-user",
      userName: "synthetic-user",
      email: "synthetic-user",
    },
    contextMetadata: { userId: "synthetic-user", username: "synthetic-user" },
  });
  // The computer agreed on the current minor of the document stream.
  installTestEpicSessionEnvironment({
    ...defaultTestEpicSessionEnvironment(),
    ...(options.resolveHostClient === undefined
      ? {}
      : { resolveHostClient: options.resolveHostClient }),
    openTransport: (hostId) => {
      const transport = fakeDurableStreamTransports().opener(hostId);
      return {
        ...transport,
        wsStreamClient: {
          ...transport.wsStreamClient,
          getMethodSchemaVersion: (method) =>
            method === "artifact.subscribe" ? { major: 1, minor: 5 } : null,
        },
      };
    },
  });
  const controller = getEpicSessionController();
  const registry = __getOpenEpicRegistryForTests();
  const spy = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);

  const bodyOf = (doc: Y.Doc) =>
    doc.getXmlFragment(artifactBodyFragmentName(artifactId));

  const computerDoc = new Y.Doc();
  computerDoc.clientID = 4000;
  onTestFinished(() => computerDoc.destroy());
  bodyOf(computerDoc).insert(
    0,
    options.paragraphs.map((text) => {
      const paragraph = new Y.XmlElement("paragraph");
      paragraph.insert(0, [new Y.XmlText(text)]);
      return paragraph;
    }),
  );

  const stateSnapshot = () => {
    const frame = epicStateSubscribeServerFrameSchemaV11.parse({
      kind: "snapshot",
      hasBinaryPayload: false,
      basis: "cold",
      authorityEpoch,
      position: 0,
      reconciledWithCloud: false,
      epicMeta: {
        revision: 0,
        meta: { title: "Blink task", updatedAt: 1000 },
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
      commentThreads: [],
    });
    if (frame.kind !== "snapshot") throw new Error("expected state snapshot");
    return frame;
  };

  setTestEffectiveHost("host-a", true);
  openTestEpicTab(tabId, epicId, "Blink task");
  controller.attachSurface(epicId, tabId);
  await waitFor(() => expect(spy.sessions).toHaveLength(1));
  const session = spy.sessions.at(0);
  assertPoolTaskLanes(session, "expected the computer's task lanes");
  act(() => {
    session.status.onConnectionStatus("open", null, null, null);
    session.state.onConnectionStatus("open", null, null, null);
    session.status.onSnapshot(poolStatusLaneSnapshot(authorityEpoch), true);
    session.state.onSnapshot(stateSnapshot());
  });
  await waitFor(() => expect(registry.peek(epicId)).not.toBeNull());
  const handle: OpenEpicStoreHandle | null = registry.peek(epicId);
  assertTestFixture(handle, "expected the computer's handle");

  const releaseLease = handle.store
    .getState()
    .acquireArtifactBodyLease(artifactId);
  const unmount = handle.observeMountedBody?.(artifactId, "spec");
  const stopWriter = handle.registerBodyWriter?.(artifactId, () => undefined);
  onTestFinished(() => {
    stopWriter?.();
    unmount?.();
    releaseLease();
  });
  await waitFor(() => expect(session.bodyLanes).toHaveLength(1));
  const lane = session.bodyLanes.at(0);
  assertTestFixture(lane, "expected the body lane");
  const worker = spy.workers.at(0);
  assertTestFixture(worker, "expected the runtime worker");

  const flushAll = async () => {
    for (let pass = 0; pass < 6; pass += 1)
      await act(async () => {
        await worker.flush();
      });
  };

  const sendDoc = (update: Uint8Array, seededFromOffer: boolean) => {
    const frame = artifactSubscribeServerFrameSchemaV15.parse({
      kind: "doc",
      hasBinaryPayload: true,
      authorityEpoch,
      artifactId,
      docGuid,
      stateVectorBase64: encodeDocStateVectorBase64(computerDoc),
      ...(seededFromOffer ? { seededFromOffer: true } : {}),
      ...(position === undefined ? {} : { publishedSeq: position }),
    });
    if (frame.kind !== "doc") throw new Error("expected artifact doc frame");
    lane.callbacks.onDoc(frame, update);
  };
  const sendBodySync = () => {
    const frame = artifactSubscribeServerFrameSchemaV15.parse({
      kind: "bodySync",
      hasBinaryPayload: false,
      authorityEpoch,
      artifactId,
      state: "synced",
    });
    if (frame.kind !== "bodySync") throw new Error("expected bodySync frame");
    lane.callbacks.onBodySync(frame);
  };
  const sendAck = () => {
    const frame = artifactSubscribeServerFrameSchemaV15.parse({
      kind: "docAck",
      hasBinaryPayload: false,
      authorityEpoch,
      artifactId,
      docGuid,
      coverageStateVectorBase64: encodeDocStateVectorBase64(computerDoc),
      ...(position === undefined ? {} : { publishedSeq: position }),
    });
    if (frame.kind !== "docAck") throw new Error("expected ack frame");
    lane.callbacks.onDocAck(frame);
  };

  await act(async () => {
    sendDoc(Y.encodeStateAsUpdate(computerDoc), false);
    if (position === undefined) sendBodySync();
    await worker.flush();
  });
  await waitFor(() =>
    expect(
      handle.store.getState().getArtifactBodyAvailability(artifactId),
    ).toBe("ready"),
  );

  const windowFragment = () => {
    const fragment = handle.store.getState().getArtifactFragment(artifactId);
    assertTestFixture(fragment, "expected the window's body");
    return fragment;
  };

  let taken = 0;
  // Batches sent since the last one the computer dealt with.
  const unseen = () => lane.updates.slice(taken);
  const deal = async (
    count: number | undefined,
    what: "apply" | "ignore",
  ): Promise<void> => {
    await waitFor(() => expect(unseen().length).toBeGreaterThan(0));
    const batches = unseen().slice(0, count);
    taken += batches.length;
    if (what === "apply")
      for (const { update } of batches) Y.applyUpdate(computerDoc, update);
  };

  const settle = async () => {
    for (;;) {
      await flushAll();
      const batches = unseen();
      if (batches.length === 0) return;
      taken += batches.length;
      for (const { update } of batches) Y.applyUpdate(computerDoc, update);
      await act(async () => {
        sendAck();
        await worker.flush();
      });
    }
  };

  const snapshot = (): BlinkRigSnapshot => {
    const fragment = handle.store.getState().getArtifactFragment(artifactId);
    return {
      shown: fragment === null ? null : paragraphTexts(fragment),
      computer: paragraphTexts(bodyOf(computerDoc)),
      unsynced: registry.hasUnsyncedEdits(epicId),
      writes: lane.updates.length,
      textWrites: lane.updates.filter(
        ({ update }) => Y.decodeUpdate(update).structs.length > 0,
      ).length,
      owedCuts: handle.readOwedBodyCuts?.(artifactId).length ?? 0,
      awaiting:
        registry.bodyProgressForTests(epicId, artifactId)?.awaiting ?? null,
    };
  };

  return {
    type: async (edit) => {
      edit(windowFragment());
      await flushAll();
    },
    computerTakes: (count) => deal(count, "apply"),
    computerNeverReceives: (count) => deal(count, "ignore"),
    computerAnswers: async () => {
      await deal(undefined, "apply");
      await act(async () => {
        sendAck();
        await worker.flush();
      });
      await flushAll();
    },
    otherChanges: (edit) => edit(bodyOf(computerDoc)),
    artifactId,
    epicId,
    taskStreams: async (up) => {
      act(() => {
        const status = up ? "open" : "reconnecting";
        session.status.onConnectionStatus(status, null, null, null);
        session.state.onConnectionStatus(status, null, null, null);
        if (!up) return;
        session.status.onSnapshot(poolStatusLaneSnapshot(authorityEpoch), true);
        session.state.onSnapshot(stateSnapshot());
      });
      await flushAll();
    },
    connectionBlinks: () => {
      act(() =>
        lane.callbacks.onConnectionStatus("reconnecting", null, null, null),
      );
    },
    connectionReturns: async () => {
      const windowDoc = windowFragment().doc;
      assertTestFixture(windowDoc, "the window's body has no document");
      const offered = Y.encodeStateVector(windowDoc);
      act(() => lane.callbacks.onConnectionStatus("open", null, null, null));
      await act(async () => {
        sendDoc(Y.encodeStateAsUpdate(computerDoc, offered), true);
        if (position === undefined) sendBodySync();
        await worker.flush();
      });
      await flushAll();
    },
    pendingSend: () => {
      const vector = Y.decodeStateVector(Y.encodeStateVector(computerDoc));
      let has = 0;
      let lacks = 0;
      for (const { update } of unseen()) {
        for (const struct of Y.decodeUpdate(update).structs) {
          if (!(struct instanceof Y.Item)) continue;
          if (struct.id.clock < (vector.get(struct.id.client) ?? 0)) has += 1;
          else lacks += 1;
        }
      }
      return { textTheComputerHas: has, textTheComputerLacks: lacks };
    },
    settle,
    snapshot,
    reaches: async (text) => {
      await waitFor(
        async () => {
          await settle();
          expect(snapshot()).toMatchObject({
            shown: text,
            computer: text,
            unsynced: false,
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
