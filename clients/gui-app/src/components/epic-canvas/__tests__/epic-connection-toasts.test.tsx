import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import * as Y from "yjs";
import type { PermissionRole } from "@traycer/protocol/host/epic/unary-schemas";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import type { EpicStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-stream-client";
import { EpicConnectionToasts } from "@/components/epic-canvas/panels/epic-connection-toasts";
import { TestEpicSessionTab } from "@/lib/registries/test-support/test-epic-session-tab";
import { EpicSessionGate } from "@/providers/epic-session-gate";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import { createInProcessEpicRuntimeWorker } from "@/stores/epics/open-epic/test-support/in-process-epic-runtime-worker";
import { installTestLaneEpicSessions } from "@/lib/registries/test-support/epic-session-controller-test-support";
import {
  laneTask,
  type LaneSessionDriver,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";

const routerState = vi.hoisted(() => ({
  isActiveTab: true,
}));

const sonner = vi.hoisted(() => ({
  info: vi.fn(),
  success: vi.fn(),
  warning: vi.fn(),
}));

const navigateMock = vi.hoisted(() => vi.fn());

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigateMock,
  useRouterState: () => routerState.isActiveTab,
}));

vi.mock("sonner", () => ({
  toast: {
    info: sonner.info,
    success: sonner.success,
    warning: sonner.warning,
  },
}));

vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));

// `EpicSessionProvider` opens its own durable transport via this factory, and
// UNCONDITIONALLY now: the stream-factory override that used to short-circuit
// before `openTransport` ran is gone, so a stub that threw here - which was
// this file's shape, safe only because it was never reached - would now fail
// every test. The fake supplies "no socket in tests" at the opener instead.
// What this suite drives the session's stream with is the WORKER factory.
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});

vi.mock("@/lib/host/stream-runtime-context", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/host/stream-runtime-context")
  >()),
  useWsStreamClient: () => null,
}));

vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => "host-test",
}));

// The epic session reads the authority's effective host directly.
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "host-test",
  useDerivedEffectiveHostId: () => "host-test",
}));

interface ControlledStream {
  readonly callbacks: EpicStreamCallbacks;
  closeCount: number;
}

const EPIC_ID = "epic-role-toast";

function buildMeta(role: PermissionRole | null): SnapshotMetaEpic {
  return {
    schemaVersion: "1.0",
    epicLight:
      role === null
        ? null
        : {
            id: EPIC_ID,
            title: "Epic Role Toast",
            initialUserPrompt: "",
            ticketCount: 0,
            specCount: 0,
            storyCount: 0,
            reviewCount: 0,
            status: "open",
            createdAt: 0,
            updatedAt: 0,
            createdBy: "u",
            version: "1",
          },
    permissionRole: role,
    repos: [],
    workspaces: [],
    repoMapping: [],
    workspaceFolders: [],
    unresolvedRepos: [],
    hostStateVectorBase64: "AA==",
  };
}

function emptySnapshot(): Uint8Array {
  return Y.encodeStateAsUpdate(new Y.Doc());
}

/**
 * What was installed before this suite's worker, so `afterEach` can put it
 * back. NEVER `null`: the jsdom setup file installs a coreless worker for every
 * suite, and `null` means "use the production constructor" - the one form
 * (`new Worker(new URL(...))`) jsdom cannot execute.
 */
let previousWorkerFactory: (() => RuntimeWorkerLike) | null = null;

/**
 * The suite's stream, one seam over.
 *
 * The factory itself is unchanged - the same callbacks, the same `closeCount`.
 * What changed is where it is installed: a stream factory built on MAIN cannot
 * cross `postMessage` to a runtime that lives in the worker, so it is supplied
 * to the worker's own composition instead, through the shared in-process helper
 * `openStoreForTest` also uses.
 */
function installControlledFactory(): ReadonlyArray<ControlledStream> {
  const streams: ControlledStream[] = [];
  previousWorkerFactory = getEpicRuntimeWorkerFactoryOverride();
  // A FRESH helper per spawn. One instance owns one bridge pair and one
  // composition, so a shared one would hand two sessions the same runtime -
  // and would hand a re-acquired session a pipe its predecessor's
  // `terminate()` already severed. Constructing per call is also what the
  // deleted stream override did: the provider called it once per session.
  __setEpicRuntimeWorkerFactoryForTests(() =>
    createInProcessEpicRuntimeWorker({
      streamClientFactory: (_epicId, callbacks) => {
        const stream: ControlledStream = {
          callbacks,
          closeCount: 0,
        };
        streams.push(stream);
        return {
          applyUpdate: () => undefined,
          awareness: () => undefined,
          applyArtifactRoomUpdate: () => undefined,
          artifactRoomAwareness: () => undefined,
          retryMigration: () => undefined,
          close: () => {
            stream.closeCount += 1;
          },
        };
      },
      laneSelection: null,
    }).createWorker(),
  );
  return streams;
}

/** Sessions open on lanes the test serves; the session joins the list once its lanes open. */
function installLaneSessions(): LaneSessionDriver[] {
  const sessions: LaneSessionDriver[] = [];
  previousWorkerFactory = getEpicRuntimeWorkerFactoryOverride();
  installTestLaneEpicSessions(sessions);
  return sessions;
}

function serveOwner(lanes: LaneSessionDriver): void {
  lanes.serve(laneTask({ title: "Epic Role Toast", permissionRole: "owner" }));
}

function renderToasts() {
  return render(
    <TestEpicSessionTab epicId={EPIC_ID} tabId={EPIC_ID}>
      <EpicSessionGate fallback={null}>
        <EpicConnectionToasts epicId={EPIC_ID} />
      </EpicSessionGate>
    </TestEpicSessionTab>,
  );
}

function getHandle() {
  const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
  if (handle === null) {
    throw new Error("expected epic session handle");
  }
  return handle;
}

describe("<EpicConnectionToasts />", () => {
  beforeEach(() => {
    window.localStorage.clear();
    __getOpenEpicRegistryForTests().disposeAll();
    routerState.isActiveTab = true;
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
    __getOpenEpicRegistryForTests().disposeAll();
    // RESTORED, not nulled - see `previousWorkerFactory`.
    __setEpicRuntimeWorkerFactoryForTests(previousWorkerFactory);
    vi.useRealTimers();
  });

  it("fires a neutral info toast for owner to editor transitions", async () => {
    const sessions = installLaneSessions();
    renderToasts();
    await waitFor(() => {
      expect(sessions).toHaveLength(1);
    });

    act(() => {
      serveOwner(sessions[0]);
    });

    const handle = getHandle();
    await waitFor(() => {
      expect(handle.store.getState().permissionRole).toBe("owner");
    });

    act(() => {
      handle.store.setState({ permissionRole: "editor" });
    });

    await waitFor(() => {
      expect(sonner.info).toHaveBeenCalledWith(
        "Your role on this task is now Editor.",
        { id: "epic-role:epic-role-toast", cancel: null },
      );
    });
    expect(sonner.warning).not.toHaveBeenCalled();
  });

  it("keeps unsynced edits and the open stream across an owner to editor move", async () => {
    const streams = installControlledFactory();
    renderToasts();

    act(() => {
      streams[0].callbacks.onSnapshot(buildMeta("owner"), emptySnapshot());
    });

    const handle = getHandle();
    await waitFor(() => {
      expect(handle.store.getState().permissionRole).toBe("owner");
    });

    // A replica REPLACEMENT would show in `bindingVersion`, the binding epoch
    // the runtime advances when it swaps a replica (the doc lives on the
    // worker thread, so main has no `Y.Doc` reference to compare).
    const originalBinding = handle.store.getState().bindingVersion;

    // A real local edit, through the root-state port. `applyLocalUpdate` is
    // gone; `applyRootUpdate(update, /* asLocalEdit */ true)` is the member
    // that puts local bytes into the replica, and it needs real update bytes
    // rather than a placeholder because it actually applies them.
    const donor = new Y.Doc();
    donor.getMap("epic").set("unsynced", "edit");
    await act(async () => {
      await handle.applyRootUpdate(Y.encodeStateAsUpdate(donor), true);
    });
    donor.destroy();
    expect(handle.store.getState().unsyncedQueueSize).toBe(1);

    act(() => {
      streams[0].callbacks.onPermissionChanged("editor");
    });

    await waitFor(() => {
      expect(sonner.info).toHaveBeenCalledWith(
        "Your role on this task is now Editor.",
        { id: "epic-role:epic-role-toast", cancel: null },
      );
    });
    // Both remaining roles write, so the move keeps every local write path.
    expect(sonner.warning).not.toHaveBeenCalled();
    expect(handle.store.getState().unsyncedQueueSize).toBe(1);
    expect(handle.store.getState().bindingVersion).toBe(originalBinding);
    expect(streams).toHaveLength(1);
    expect(streams[0].closeCount).toBe(0);
  });

  it("does not toast sustained disconnect and reconnect cycles", async () => {
    const sessions = installLaneSessions();
    renderToasts();
    await waitFor(() => {
      expect(sessions).toHaveLength(1);
    });

    act(() => {
      serveOwner(sessions[0]);
    });

    const handle = getHandle();
    await waitFor(() => {
      expect(handle.store.getState().permissionRole).toBe("owner");
    });

    // The served task is open with its cloud caught up, so the drop below is a
    // genuine reconnect, not first-time bootstrap (which fires no toast).
    const status = sessions[0].statusCallbacks();
    act(() => {
      status.onConnectionStatus("reconnecting", null, null, null);
    });

    act(() => {
      status.onConnectionStatus("open", null, null, null);
    });

    expect(sonner.warning).not.toHaveBeenCalled();
    expect(sonner.success).not.toHaveBeenCalled();
  });
});
