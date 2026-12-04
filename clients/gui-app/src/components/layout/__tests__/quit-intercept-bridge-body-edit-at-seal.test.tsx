/**
 * A body edit that reaches the store after the exit was sealed.
 *
 * Main seals a window by asking for its work with a fence: the renderer holds
 * the fence and answers with it, which is its promise that nothing new is
 * admitted until main lets go. The fence stops input events; the mounted body
 * editor's local update reaches the store another way - an active
 * composition, or an editor action that was already under way, writes straight
 * into the body document. These cases drive that real path (a local edit to the
 * resident body fragment of a real store, over the real bridge to a worker that
 * has not answered yet) under the real `QuitInterceptBridge`, with the
 * preload's `appLifecycle` faked at its edge.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import * as Y from "yjs";
import { createMainBridgeEndpoint } from "@traycer-clients/shared/replica-runtime/worker/bridge-endpoint";
import { createFakeBridgePair } from "@traycer-clients/shared/replica-runtime/worker/test-support/fake-bridge-pair";
import { stubMainCallHandlers } from "@traycer-clients/shared/replica-runtime/worker/test-support/stub-main-call-handlers";
import { isMainToWorkerFrame } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { QuitInterceptBridge } from "@/components/layout/bridges/quit-intercept-bridge";
import { releaseUnsyncedExitFence } from "@/lib/windows/unsynced-exit-fence";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  createOpenEpicStore,
  type EpicRuntimeBinding,
} from "@/stores/epics/open-epic/store";
import { createProcessBackedAccountingPort } from "@/stores/epics/open-epic/runtime/process-backed-accounting-port";
import { createRendererRuntimeEnvironment } from "@/stores/epics/open-epic/runtime/runtime-environment";

const EPIC_ID = "epic-body-edit";
const ARTIFACT_ID = "artifact-body";
const FENCE_ID = "fence-1";

interface FreshRequest {
  readonly requestId: string;
  readonly fenceId: string | undefined;
  readonly reviewOnly: boolean;
}

interface Reply {
  readonly heldFenceId: string | undefined;
  /** What the window said it held: the Epic and the revision of its work. */
  readonly work: ReadonlyArray<readonly [string, string]>;
}

interface Edge {
  /** Main's fresh-snapshot query, and the window's answer to it. */
  query(request: FreshRequest): Promise<Reply>;
}

function installEdge(): Edge {
  const handlers: {
    fresh: ((request: unknown) => void) | null;
    release: ((fenceId: string) => void) | null;
  } = { fresh: null, release: null };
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
    onReleaseUnsyncedExitFence: (handler: (fenceId: string) => void) => {
      handlers.release = handler;
      return { dispose: () => undefined };
    },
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
        ...(request.fenceId === undefined ? {} : { fenceId: request.fenceId }),
        ...(request.reviewOnly ? { reviewOnly: true } : {}),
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
 * A real store whose artifact body is resident, over the real bridge, to a
 * worker that answers the lease and leaves every `body/update` unanswered.
 */
async function openBodyEpic(): Promise<{ readonly fragment: Y.XmlFragment }> {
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
  const lease = handle.store
    .getState()
    .acquireResidentArtifactBodyLease(ARTIFACT_ID, "linger");
  await lease.resident;
  const fragment = handle.store.getState().getArtifactFragment(ARTIFACT_ID);
  if (fragment === null)
    throw new Error("artifact body did not become resident");
  __getOpenEpicRegistryForTests().acquireMounted(EPIC_ID, () => handle);
  return { fragment };
}

/** One paragraph of text through the live fragment: a LOCAL edit. */
function typeInto(fragment: Y.XmlFragment, text: string): void {
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText(text)]);
  fragment.insert(0, [paragraph]);
}

describe("a body edit against the exit fence", () => {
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

  // GUARD (passes today): an update dispatched before the seal marks the
  // Epic's work the moment it is dispatched, so the sealing answer carries it
  // - main sees it and the person is asked - however late the worker takes
  // delivery.
  it("GUARD: a body update dispatched before the seal is in the sealing answer", async () => {
    const edge = installEdge();
    const { fragment } = await openBodyEpic();
    render(<QuitInterceptBridge />);
    typeInto(fragment, "dispatched before the seal");

    const sealed = await edge.query({
      requestId: "seal-1",
      fenceId: FENCE_ID,
      reviewOnly: true,
    });

    expect(sealed.work.map(([epicId]) => epicId)).toEqual([EPIC_ID]);
  });

  // While the fence is held the window's work is what it sealed: an update
  // that reaches the store afterwards is either refused (the next answer is
  // unchanged) or admitted with the fence no longer claimed (the window does
  // not answer a second query with the fence it was holding).
  it("a body update that reaches the store after the seal does not change work the window still claims to hold sealed", async () => {
    const edge = installEdge();
    const { fragment } = await openBodyEpic();
    render(<QuitInterceptBridge />);
    const sealed = await edge.query({
      requestId: "seal-1",
      fenceId: FENCE_ID,
      reviewOnly: true,
    });
    expect(sealed.heldFenceId).toBe(FENCE_ID);
    expect(sealed.work).toEqual([]);

    typeInto(fragment, "delivered after the seal");
    const next = await edge.query({
      requestId: "seal-2",
      fenceId: FENCE_ID,
      reviewOnly: true,
    });

    // What the window claims to hold sealed is what it sealed.
    const claimed = next.heldFenceId === FENCE_ID ? next.work : sealed.work;
    expect(claimed).toEqual(sealed.work);
  });
});
