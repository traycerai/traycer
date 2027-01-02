import { __setBrowserDocumentHiddenForTests } from "@/lib/dom/document-visibility";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import {
  markEpicCreatedThisSession,
  clearSessionCreatedEpics,
} from "@/lib/epics/session-created-epics";
import { useAuthStore } from "@/stores/auth/auth-store";
import { usePendingTaskStatus } from "@/hooks/host/use-pending-task-status";

const fixture = vi.hoisted(() => {
  function channel() {
    const listeners = new Set<() => void>();
    return {
      subscribe: (fn: () => void) => {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
      notify() {
        for (const listener of listeners) listener();
      },
    };
  }
  const registry = channel();
  const taskStore = channel();
  const readiness = channel();
  const { subscribe } = channel();
  const task = {
    snapshotLoaded: true,
    hostTransportStatus: "open",
    cloudSyncStatus: "connected",
    permissionRole: "owner",
    permissionRevision: 1,
    statusAuthorityEpoch: "a",
    durabilityStatus: "cloud",
    chats: { allIds: new Array<string>() },
    accessLost: false,
    epicDeleted: null,
  };
  const handle = {
    userId: "owner",
    store: { getState: () => task, subscribe: taskStore.subscribe },
  };
  const binding = {
    auth: {
      chosenSignIn: () => ({ userId: "owner", sessionFamily: "first" }),
      getRequestContextProvider: () => ({
        onChange: subscribe,
        onBearerRotated: subscribe,
        onSessionVerified: subscribe,
      }),
    },
  };
  return {
    taskStore,
    registry,
    readiness,
    task,
    handle,
    binding,
    open: vi.fn(),
    ready: true,
    serving: "origin",
    team: false,
    supported: true,
  };
});
vi.mock("@/lib/host", () => ({ useHostBinding: () => fixture.binding }));
vi.mock("@/lib/host/host-owner", () => ({
  readHostOwner: () => ({ kind: fixture.team ? "team" : "user", id: "owner" }),
}));
vi.mock("@/lib/registries/epic-session-registry", () => ({
  getEpicSessionHostId: () => fixture.serving,
  getOpenEpicRegistry: () => ({
    peek: () => fixture.handle,
    subscribe: fixture.registry.subscribe,
  }),
}));
vi.mock("@/lib/registries/epic-session-controller", () => ({
  getEpicSessionController: () => ({ openStatusTransport: fixture.open }),
}));
vi.mock("@traycer-clients/shared/host-transport/remote/index", () => ({
  hasReadyRemoteSession: () => fixture.ready,
  subscribeRemoteSessionReadiness: fixture.readiness.subscribe,
}));
vi.mock(
  "@traycer-clients/shared/host-transport/negotiated-stream-version-registry",
  () => ({
    getNegotiatedStreamMethodVersion: () =>
      fixture.supported ? { major: 1, minor: 3 } : null,
  }),
);

const send = {
  epicId: "task",
  userId: "owner",
  hostId: "destination",
  createdTaskHostId: "origin",
  waiting: true,
  admission: 1,
};
beforeEach(() => {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "owner", userName: "test", email: "test@example.com" },
      { userId: "owner", username: "test" },
      [],
    );
  markEpicCreatedThisSession("task", "origin");
});
afterEach(() => {
  cleanup();
  __setBrowserDocumentHiddenForTests(false);
  vi.useRealTimers();
  fixture.open.mockReset();
  fixture.task.durabilityStatus = "cloud";
  fixture.task.permissionRole = "owner";
  fixture.task.chats.allIds = [];
  fixture.serving = "origin";
  fixture.ready = true;
  fixture.team = false;
  fixture.supported = true;
  clearSessionCreatedEpics();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

async function openTask() {
  const socket = new FakeStreamClient(true);
  const close = vi.fn();
  const subscribe = vi.spyOn(socket, "subscribe");
  fixture.open.mockReturnValue({ wsStreamClient: socket, close });
  fixture.ready = false;
  const mounted = renderHook(usePendingTaskStatus, { initialProps: send });
  expect(fixture.open).not.toHaveBeenCalled();
  fixture.ready = true;
  fixture.readiness.notify();
  await vi.dynamicImportSettled();
  expect(fixture.open).toHaveBeenCalledWith("destination");
  expect(subscribe).toHaveBeenCalledWith("epic.status.subscribe", {
    epicId: "task",
  });
  return { mounted, socket, close };
}

it("keeps a single status subscription through the create and drops it on settlement", async () => {
  const { mounted, socket, close } = await openTask();
  mounted.rerender({ ...send, waiting: false });
  fixture.readiness.notify();
  expect(socket.sessions).toHaveLength(1);
  expect(socket.sessions[0]?.closed).toBe(false);
  mounted.unmount();
  expect(socket.sessions[0]?.closed).toBe(true);
  expect(close).toHaveBeenCalledOnce();
});

it.each([{ durabilityStatus: "local" }, { permissionRole: "editor" }])(
  "closes on a task-store change alone (%o)",
  async (patch) => {
    const { socket, close } = await openTask();
    Object.assign(fixture.task, patch);
    fixture.taskStore.notify();
    expect(socket.sessions[0].closed).toBe(true);
    expect(close).toHaveBeenCalledOnce();
    expect(fixture.open).toHaveBeenCalledOnce();
  },
);

it("closes when the registry alone reports that the destination serves the task", async () => {
  const { socket, close } = await openTask();
  fixture.serving = send.hostId;
  fixture.registry.notify();
  expect(socket.sessions[0].closed).toBe(true);
  expect(close).toHaveBeenCalledOnce();
});

it.each(["session", "sign-out", "target", "transport"])(
  "ends demand on loss of %s",
  async (loss) => {
    const { mounted, socket, close } = await openTask();
    if (loss === "session") socket.sessions[0]?.emitStatus("reconnecting");
    if (loss === "sign-out") useAuthStore.setState({ status: "signed-out" });
    if (loss === "target")
      mounted.rerender({ ...send, hostId: "other", waiting: false });
    if (loss === "transport") socket.sessions[0]?.emitStatus("closed");
    fixture.readiness.notify();
    expect(socket.sessions[0]?.closed).toBe(true);
    expect(close).toHaveBeenCalledOnce();
    expect(fixture.open).toHaveBeenCalledOnce();
  },
);

it.each([
  "unpublished",
  "team",
  "history",
  "different create host",
  "served",
  "unsupported",
  "immediate",
  "old",
])("skips a task that is %s", async (reason) => {
  if (reason === "unpublished") fixture.task.durabilityStatus = "local";
  if (reason === "team") fixture.team = true;
  if (reason === "history") fixture.task.chats.allIds = ["previous"];
  if (reason === "served") fixture.serving = "destination";
  if (reason === "unsupported") fixture.supported = false;
  if (reason === "old") clearSessionCreatedEpics();
  if (reason === "different create host")
    markEpicCreatedThisSession("task", "another-origin");
  renderHook(() =>
    usePendingTaskStatus({ ...send, waiting: reason !== "immediate" }),
  );
  await vi.dynamicImportSettled();
  expect(fixture.open).not.toHaveBeenCalled();
});

it("releases the stream even if the create never settles", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { socket, close } = await openTask();
  vi.advanceTimersByTime(30_000);
  expect(socket.sessions[0]?.closed).toBe(true);
  expect(close).toHaveBeenCalledOnce();
});

it.each([
  { permissionRole: "editor", closes: true },
  { permissionRole: "viewer", closes: true },
  { permissionRole: "owner", closes: false },
  { permissionRole: null, closes: false },
])(
  "checks destination role $permissionRole even before its dirty state is known",
  async ({ permissionRole, closes }) => {
    const { socket, close } = await openTask();
    const lane = socket.sessions[0];
    lane.emit(
      {
        kind: "snapshot",
        authorityEpoch: "destination",
        securityEpoch: 0,
        cloudSyncStatus: "connected",
        durability: "cloud",
        artifactSync: { rooms: "current", waitingNewArtifacts: 0 },
        migration: null,
        hasBinaryPayload: false,
        deletion: { state: "unknown" },
        dirty: null,
        permissionRole,
      },
      null,
    );
    expect(fixture.task.permissionRole).toBe("owner");
    expect(lane.closed).toBe(closes);
    expect(close).toHaveBeenCalledTimes(closes ? 1 : 0);
  },
);

it("does not open early if the task's create marker expires during the readiness wait", async () => {
  vi.useFakeTimers();
  markEpicCreatedThisSession("task", "origin");
  vi.advanceTimersByTime(119_000);
  fixture.ready = false;
  renderHook(() => usePendingTaskStatus(send));

  vi.advanceTimersByTime(2_000);
  fixture.ready = true;
  fixture.readiness.notify();
  await vi.dynamicImportSettled();
  expect(fixture.open).not.toHaveBeenCalled();
});

it("drops a pending import when the window hides before transport issue", async () => {
  fixture.ready = false;
  renderHook(() => usePendingTaskStatus(send));
  fixture.ready = true;
  fixture.readiness.notify();
  __setBrowserDocumentHiddenForTests(true);
  __setBrowserDocumentHiddenForTests(false);
  await vi.dynamicImportSettled();
  expect(fixture.open).not.toHaveBeenCalled();
});

it("closes speculative status on hide even when another surface holds the session", async () => {
  const { socket, close } = await openTask();
  __setBrowserDocumentHiddenForTests(true);
  expect(socket.sessions[0].closed).toBe(true);
  expect(close).toHaveBeenCalledOnce();
  __setBrowserDocumentHiddenForTests(false);
  fixture.readiness.notify();
  expect(fixture.open).toHaveBeenCalledOnce();
});
