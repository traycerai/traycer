/**
 * A direct body writer that resumes after the exit was sealed.
 *
 * The seal holds the window's input fence and the store's own write entry
 * points, and the body editor filters its transactions. Code that writes a
 * ticket's body fragment directly - outside the ProseMirror editor - passes
 * none of that. The add-image button is one: it prepares the image, then
 * acquires the body, appends an image node to the fragment and commits the
 * attachment. Parked at its asynchronous prepare, sealed, and then resumed, it
 * must not change the body, or commit the attachment, behind a sealed answer
 * that still stands.
 *
 * The real button, the real store over the real bridge to a worker, the real
 * `QuitInterceptBridge` and the real fence module run; the host's image
 * operations and the preload's `appLifecycle` are faked at their edges.
 */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as Y from "yjs";
import { artifactImageFinishResponseFixtures } from "@traycer/protocol/host/epic/unary-schemas";
import { createMainBridgeEndpoint } from "@traycer-clients/shared/replica-runtime/worker/bridge-endpoint";
import { createFakeBridgePair } from "@traycer-clients/shared/replica-runtime/worker/test-support/fake-bridge-pair";
import { stubMainCallHandlers } from "@traycer-clients/shared/replica-runtime/worker/test-support/stub-main-call-handlers";
import { isMainToWorkerFrame } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import { AddImageToArtifactButton } from "@/components/artifacts/add-image-to-artifact-button";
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
const ARTIFACT_ID = "artifact-ticket";
const FENCE_ID = "fence-1";

interface Preparation {
  readonly ok: true;
  readonly operationId: string;
  readonly attachmentHash: string;
  readonly mediaType: "image/png";
  readonly src: string;
}

const PREPARED: Preparation = {
  ok: true,
  operationId: "op-1",
  attachmentHash: "hash-1",
  mediaType: "image/png",
  src: "images/hash-1.png",
};

// The host edge of the add-image path, and the open Epic the button reads.
interface HostEdge {
  readonly prepareRemote: Mock;
  readonly commit: Mock;
  readonly abort: Mock;
  readonly handle: { current: OpenEpicStoreHandle | null };
}

const edge = vi.hoisted((): HostEdge => ({
  prepareRemote: vi.fn(),
  commit: vi.fn(),
  abort: vi.fn(),
  handle: { current: null },
}));

vi.mock("@/hooks/artifacts/use-artifact-image-operations", () => ({
  useArtifactImageOperations: () => ({
    supported: true,
    prepareBytes: vi.fn(),
    prepareRemote: edge.prepareRemote,
    commit: edge.commit,
    abort: edge.abort,
  }),
}));
vi.mock("@/lib/epic-selectors", () => ({
  useOpenEpicId: () => "epic-direct-writer",
  useEpicArtifactRecords: () => [
    { id: "artifact-ticket", name: "Ticket body", type: "spec" },
  ],
}));
vi.mock("@/providers/use-open-epic-handle", () => ({
  useOpenEpicHandle: () => edge.handle.current,
}));
vi.mock("@/lib/artifacts/node-display", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/artifacts/node-display")>()),
  // Read at module load by the settings store, which the link seam pulls in.
  DEFAULT_EPIC_NODE_ICON_COLORS: {
    chat: "#38bdf8",
    "terminal-agent": "#22d3ee",
    spec: "#fbbf24",
    ticket: "#a78bfa",
    story: "#34d399",
    review: "#fb7185",
    terminal: "#94a3b8",
  },
}));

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
 * NOT resident: the button acquires it itself, after it is resumed.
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
  edge.handle.current = handle;
  return handle;
}

function imageNodeCount(handle: OpenEpicStoreHandle): number {
  const fragment = handle.store.getState().getArtifactFragment(ARTIFACT_ID);
  if (fragment === null) return 0;
  return fragment
    .toArray()
    .filter((node) => node instanceof Y.XmlElement && node.nodeName === "image")
    .length;
}

/** The person picks the artifact; the operation runs until it parks at prepare. */
async function startAddImage(): Promise<void> {
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { mutations: { retry: false } } })
      }
    >
      <QuitInterceptBridge />
      <AddImageToArtifactButton
        source={{ kind: "remote", url: "https://cdn.example.com/shot.png" }}
        alt="shot"
        className={undefined}
      />
    </QueryClientProvider>,
  );
  fireEvent.click(
    screen.getByRole("button", { name: /add image to artifact/i }),
  );
  fireEvent.click(await screen.findByRole("button", { name: /ticket body/i }));
  await waitFor(() => {
    expect(edge.prepareRemote).toHaveBeenCalledTimes(1);
  });
}

/** The operation has gone as far as it goes: it committed, or it was refused. */
function operationSettled(): Promise<void> {
  return waitFor(() => {
    const mocks: Array<Mock> = [edge.commit, edge.abort];
    expect(mocks.some((mock) => mock.mock.calls.length > 0)).toBe(true);
  });
}

describe("a direct body writer against the exit fence", () => {
  beforeEach(() => {
    __getOpenEpicRegistryForTests().disposeAll();
    Reflect.deleteProperty(window, "runnerHost");
    edge.prepareRemote.mockReset();
    edge.commit.mockReset();
    edge.abort.mockReset();
    edge.commit.mockResolvedValue(
      artifactImageFinishResponseFixtures.commit.committed,
    );
    edge.abort.mockResolvedValue(
      artifactImageFinishResponseFixtures.abort.aborted,
    );
  });

  afterEach(() => {
    releaseUnsyncedExitFence(FENCE_ID);
    cleanup();
    __getOpenEpicRegistryForTests().disposeAll();
    Reflect.deleteProperty(window, "runnerHost");
  });

  // GUARD (passes today): an add-image that finishes before the seal changes
  // the body while no fence is held, so the sealing answer carries the Epic.
  // It shows the case below drives a path that really edits the body.
  it("GUARD: an add-image that finishes before the seal is in the sealing answer", async () => {
    const appLifecycle = installAppLifecycle();
    const handle = openEpic();
    edge.prepareRemote.mockResolvedValue(PREPARED);

    await startAddImage();
    await operationSettled();
    const sealed = await appLifecycle.query({
      requestId: "seal-1",
      fenceId: FENCE_ID,
    });

    expect(imageNodeCount(handle)).toBe(1);
    expect(sealed.work.map(([epicId]) => epicId)).toEqual([EPIC_ID]);
  });

  // The operation is parked before its fragment change, the window is sealed,
  // and the operation resumes. The window may not change the body, or commit
  // the attachment, behind a sealed answer it still claims: either it was
  // refused, or it was admitted and the window no longer claims the seal or
  // carries the new work.
  it("an add-image resumed after the seal changes neither the body nor the attachment behind a sealed answer that still stands", async () => {
    const appLifecycle = installAppLifecycle();
    const handle = openEpic();
    const parked = Promise.withResolvers<Preparation>();
    edge.prepareRemote.mockReturnValue(parked.promise);
    await startAddImage();
    const sealed = await appLifecycle.query({
      requestId: "seal-1",
      fenceId: FENCE_ID,
    });
    expect(sealed.heldFenceId).toBe(FENCE_ID);
    expect(sealed.work).toEqual([]);

    parked.resolve(PREPARED);
    await operationSettled();
    const next = await appLifecycle.query({
      requestId: "seal-2",
      fenceId: FENCE_ID,
    });

    const sealedAnswerStands =
      next.heldFenceId === FENCE_ID &&
      JSON.stringify(next.work) === JSON.stringify(sealed.work);
    expect({
      bodyChanged: sealedAnswerStands && imageNodeCount(handle) > 0,
      attachmentCommitted:
        sealedAnswerStands && edge.commit.mock.calls.length > 0,
    }).toEqual({ bodyChanged: false, attachmentCommitted: false });
  });
});
