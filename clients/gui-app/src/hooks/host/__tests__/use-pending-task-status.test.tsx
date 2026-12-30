import { __setBrowserDocumentHiddenForTests } from "@/lib/dom/document-visibility";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useWaitingRowDoorbell } from "@/hooks/host/use-send-interest";
import { ringHoldsFor } from "@/hooks/host/use-cloud-recovery-ring";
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
  const changes = new Set<() => void>();
  const subscribe = (fn: () => void) => {
    changes.add(fn);
    return () => changes.delete(fn);
  };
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
    store: { getState: () => task, subscribe },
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
    changes,
    subscribe,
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
    subscribe: fixture.subscribe,
  }),
}));
vi.mock("@/lib/registries/epic-session-controller", () => ({
  getEpicSessionController: () => ({ openStatusTransport: fixture.open }),
}));
vi.mock("@traycer-clients/shared/host-transport/remote/index", () => ({
  hasReadyRemoteSession: () => fixture.ready,
  subscribeRemoteSessionReadiness: fixture.subscribe,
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
  waiting: true,
  admission: 1,
};
function notify() {
  for (const listener of fixture.changes) listener();
}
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
  notify();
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
  notify();
  expect(socket.sessions).toHaveLength(1);
  expect(socket.sessions[0]?.closed).toBe(false);
  mounted.unmount();
  expect(socket.sessions[0]?.closed).toBe(true);
  expect(close).toHaveBeenCalledOnce();
});

it.each(["publication", "role", "session", "sign-out", "target", "transport"])(
  "ends demand on loss of %s",
  async (loss) => {
    const { mounted, socket, close } = await openTask();
    if (loss === "publication") fixture.task.durabilityStatus = "local";
    if (loss === "role") fixture.task.permissionRole = "editor";
    if (loss === "session") socket.sessions[0]?.emitStatus("reconnecting");
    if (loss === "sign-out") useAuthStore.setState({ status: "signed-out" });
    if (loss === "target")
      mounted.rerender({ ...send, hostId: "other", waiting: false });
    if (loss === "transport") socket.sessions[0]?.emitStatus("closed");
    notify();
    expect(socket.sessions[0]?.closed).toBe(true);
    expect(close).toHaveBeenCalledOnce();
    expect(fixture.open).toHaveBeenCalledOnce();
  },
);

it.each([
  "unpublished",
  "team",
  "history",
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

it("holds only the waiting host's doorbell and never dials to listen", () => {
  const client = new QueryClient();
  const held = ringHoldsFor(client).getSnapshot;
  fixture.ready = false;
  const caller = renderHook(
    (id: string) => useWaitingRowDoorbell(id, "owner"),
    {
      initialProps: "first",
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );
  expect(held()).toEqual([]);
  fixture.ready = true;
  notify();
  expect(held()).toEqual(["first"]);
  caller.rerender("second");
  expect(held()).toEqual(["second"]);
  fixture.ready = false;
  notify();
  expect(held()).toEqual([]);
  fixture.ready = true;
  notify();
  expect(held()).toEqual(["second"]);
  useAuthStore.setState({ status: "signed-out" });
  expect(held()).toEqual([]);
  caller.unmount();
  client.clear();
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

it("drops a pending import when the window hides before transport issue", async () => {
  fixture.ready = false;
  renderHook(() => usePendingTaskStatus(send));
  fixture.ready = true;
  notify();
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
  notify();
  expect(fixture.open).toHaveBeenCalledOnce();
});
