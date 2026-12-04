/**
 * A direct body writer that resumes after the exit was sealed.
 *
 * The seal holds the window's input fence and the store's own write entry
 * points, and the body editor filters its transactions. Code that writes the
 * body document directly - outside the ProseMirror editor - passes none of
 * that. The canvas editor's layout store is one: its writes (a board, a page, a
 * note) go straight into maps of the artifact's body document, and a gesture
 * that was under way when the exit was sealed - a drag the pointer is still
 * dragging, which the input fence does not stop - commits them afterwards.
 * Parked, sealed, and then resumed, such a writer must not change the body
 * behind a sealed answer that still stands.
 *
 * The real `CanvasLayoutStore` (the writer the canvas editor's gestures call),
 * the real store over the real bridge to a worker, the real
 * `QuitInterceptBridge` and the real fence module run; the preload's
 * `appLifecycle` is faked at its edge. The gesture is modelled by an async
 * step the test holds open before it calls the store's `transact`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import * as Y from "yjs";
import { createMainBridgeEndpoint } from "@traycer-clients/shared/replica-runtime/worker/bridge-endpoint";
import { createFakeBridgePair } from "@traycer-clients/shared/replica-runtime/worker/test-support/fake-bridge-pair";
import { stubMainCallHandlers } from "@traycer-clients/shared/replica-runtime/worker/test-support/stub-main-call-handlers";
import { isMainToWorkerFrame } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { upsertNote } from "@traycer/protocol/persistence/epic/canvas-layout";
import { CanvasLayoutStore } from "@/components/canvas-artifact/canvas-layout-store";
import { QuitInterceptBridge } from "@/components/layout/bridges/quit-intercept-bridge";
import { releaseUnsyncedExitFence } from "@/lib/windows/unsynced-exit-fence";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  createOpenEpicStore,
  type EpicRuntimeBinding,
  type OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import { createProcessBackedAccountingPort } from "@/stores/epics/open-epic/runtime/process-backed-accounting-port";
import { createRendererRuntimeEnvironment } from "@/stores/epics/open-epic/runtime/runtime-environment";

const EPIC_ID = "epic-direct-writer";
const ARTIFACT_ID = "artifact-canvas";
const FENCE_ID = "fence-1";

const NOTE_ID = "note-1";

interface Reply {
  readonly heldFenceId: string | undefined;
  /** What the window said it held: the Epic and the revision of its work. */
  readonly work: ReadonlyArray<readonly [string, string]>;
}

interface Edge {
  /** Main's fresh-snapshot query, and the window's answer to it. */
  query(request: { requestId: string; fenceId: string }): Promise<Reply>;
}

/** The preload's `appLifecycle`, faked at its edge. */
function installAppLifecycle(): Edge {
  const handlers: { fresh: ((request: unknown) => void) | null } = {
    fresh: null,
  };
  const replies = new Map<string, Reply>();
  const appLifecycle = {
    setUnsyncedEditsSnapshot: vi.fn(() => Promise.resolve()),
    acknowledgeQuitRequest: vi.fn(() => Promise.resolve()),
    respondToQuitRequest: vi.fn(() => Promise.resolve()),
    onQuitRequested: () => ({ dispose: () => undefined }),
    onQuitRequestWithdrawn: () => ({ dispose: () => undefined }),
    onGetFreshUnsyncedSnapshot: (handler: (request: unknown) => void) => {
      handlers.fresh = handler;
      return { dispose: () => undefined };
    },
    onReleaseUnsyncedExitFence: () => ({ dispose: () => undefined }),
    respondFreshUnsyncedSnapshot: vi.fn((reply: unknown) => {
      if (reply === null || typeof reply !== "object") return Promise.resolve();
      const requestId: unknown = Reflect.get(reply, "requestId");
      const held: unknown = Reflect.get(reply, "heldFenceId");
      const snapshot: unknown = Reflect.get(reply, "snapshot");
      if (typeof requestId === "string" && Array.isArray(snapshot)) {
        replies.set(requestId, {
          heldFenceId: typeof held === "string" ? held : undefined,
          work: snapshot.map((row: unknown): readonly [string, string] => [
            String(
              row !== null && typeof row === "object"
                ? Reflect.get(row, "epicId")
                : "",
            ),
            String(
              row !== null && typeof row === "object"
                ? Reflect.get(row, "workRevision")
                : "",
            ),
          ]),
        });
      }
      return Promise.resolve();
    }),
  };
  Reflect.set(window, "runnerHost", { appLifecycle });
  return {
    query: async (request) => {
      if (handlers.fresh === null) throw new Error("no fresh-query subscriber");
      handlers.fresh({
        requestId: request.requestId,
        fenceId: request.fenceId,
        reviewOnly: true,
      });
      await waitFor(() => {
        expect(replies.has(request.requestId)).toBe(true);
      });
      const reply = replies.get(request.requestId);
      if (reply === undefined) throw new Error("no reply");
      return reply;
    },
  };
}

/**
 * A real store over the real bridge to a worker that grants every body lease
 * (an empty document) and leaves every `body/update` unanswered. The body is
 * resident only through the lease this file takes.
 */
function openEpic(): OpenEpicStoreHandle {
  const pair = createFakeBridgePair("sync");
  pair.worker.subscribe((message) => {
    if (!isMainToWorkerFrame(message) || message.frame !== "call") return;
    const { callId, call } = message;
    if (call.kind !== "body/materialize") return;
    const seed = new Y.Doc();
    const update = Y.encodeStateAsUpdate(seed);
    seed.destroy();
    pair.worker.post(
      {
        frame: "result",
        callId,
        result: {
          outcome: "ok",
          value: {
            docKey: call.request.artifactId,
            update,
            docGuid: `guid-${call.request.artifactId}`,
            hold: `hold-${call.request.artifactId}`,
            attachment: `attachment-${call.request.artifactId}`,
            seedMode: "full",
            hostStateVector: null,
            awarenessFrames: [],
          },
        },
      },
      [],
    );
  });
  const main = createMainBridgeEndpoint(pair.main, stubMainCallHandlers({}));
  const binding: EpicRuntimeBinding = {
    port: main,
    command: () => {},
    awarenessOut: () => {},
    currentUser: () => {},
    detach: () => {},
    dispose: () => {},
  };
  const handle = createOpenEpicStore({
    epicId: EPIC_ID,
    userId: null,
    hostId: "test-host",
    onWakeTransport: () => undefined,
    runtime: binding,
    accounting: createProcessBackedAccountingPort({
      hostId: "test-host",
      epicId: EPIC_ID,
      environment: createRendererRuntimeEnvironment(),
    }),
  });
  handle.projection.apply({ installedArm: "lanes" }, 1);
  __getOpenEpicRegistryForTests().acquireMounted(EPIC_ID, () => handle);
  return handle;
}

/** The canvas artifact's body document, resident in the open Epic. */
async function openCanvasBody(handle: OpenEpicStoreHandle): Promise<Y.Doc> {
  const lease = handle.store
    .getState()
    .acquireResidentArtifactBodyLease(ARTIFACT_ID, "linger");
  await lease.resident;
  const doc = handle.store.getState().getArtifactFragment(ARTIFACT_ID)?.doc;
  if (doc === null || doc === undefined) {
    throw new Error("artifact body did not become resident");
  }
  return doc;
}

/**
 * A canvas gesture that commits a note to the layout when it ends: the async
 * step is the test's to release, the write is the layout store's own.
 */
async function endGesture(
  layout: CanvasLayoutStore,
  gestureEnds: Promise<void>,
): Promise<void> {
  await gestureEnds;
  layout.transact((handle) => {
    upsertNote(handle, NOTE_ID, { text: "dropped after the seal" });
  });
}

function noteWritten(layout: CanvasLayoutStore): boolean {
  return Object.hasOwn(layout.getSnapshot().layout.notes, NOTE_ID);
}

describe("a direct body writer against the exit fence", () => {
  beforeEach(() => {
    __getOpenEpicRegistryForTests().disposeAll();
    Reflect.deleteProperty(window, "runnerHost");
  });

  afterEach(() => {
    releaseUnsyncedExitFence(FENCE_ID);
    cleanup();
    __getOpenEpicRegistryForTests().disposeAll();
    Reflect.deleteProperty(window, "runnerHost");
  });

  // GUARD (passes today): a layout write that lands before the seal changes
  // the body while no fence is held, so the sealing answer carries the Epic.
  // It shows the case below drives a writer that really edits the body.
  it("GUARD: a layout write that lands before the seal is in the sealing answer", async () => {
    const appLifecycle = installAppLifecycle();
    const handle = openEpic();
    const layout = new CanvasLayoutStore(
      await openCanvasBody(handle),
      ARTIFACT_ID,
    );
    layout.subscribe(() => undefined);
    render(<QuitInterceptBridge />);

    await endGesture(layout, Promise.resolve());
    const sealed = await appLifecycle.query({
      requestId: "seal-1",
      fenceId: FENCE_ID,
    });

    expect(noteWritten(layout)).toBe(true);
    expect(sealed.work.map(([epicId]) => epicId)).toEqual([EPIC_ID]);
  });

  // The gesture is parked before its write, the window is sealed, and the
  // gesture ends. The window may not change the body behind a sealed answer it
  // still claims: either the write was refused, or it was admitted and the
  // window no longer claims the seal or carries the new work.
  it("a layout write that lands after the seal does not change the body behind a sealed answer that still stands", async () => {
    const appLifecycle = installAppLifecycle();
    const handle = openEpic();
    const layout = new CanvasLayoutStore(
      await openCanvasBody(handle),
      ARTIFACT_ID,
    );
    layout.subscribe(() => undefined);
    render(<QuitInterceptBridge />);
    const gestureEnds = Promise.withResolvers<void>();
    const gesture = endGesture(layout, gestureEnds.promise);
    const sealed = await appLifecycle.query({
      requestId: "seal-1",
      fenceId: FENCE_ID,
    });
    expect(sealed.heldFenceId).toBe(FENCE_ID);
    expect(sealed.work).toEqual([]);

    gestureEnds.resolve();
    await gesture;
    const next = await appLifecycle.query({
      requestId: "seal-2",
      fenceId: FENCE_ID,
    });

    const sealedAnswerStands =
      next.heldFenceId === FENCE_ID &&
      JSON.stringify(next.work) === JSON.stringify(sealed.work);
    expect({ bodyChanged: sealedAnswerStands && noteWritten(layout) }).toEqual({
      bodyChanged: false,
    });
  });
});
