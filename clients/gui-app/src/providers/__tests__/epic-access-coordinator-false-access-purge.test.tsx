/**
 * Keeping unsent local drafts across non-removal computer access loss, and
 * purging them only on deletion or a person-scoped denial from Traycer cloud.
 *
 * Real: EpicAccessCoordinator, OpenEpicSessionRegistry, heldBodyJournal
 * (backed by fake IndexedDB + Web Locks), tabCommandCoordinator, canvas/tabs
 * stores, auth store, and HostClient routing. Faked: cloud RPC answers,
 * remote-session readiness events, router, and sonner.
 */
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import * as Y from "yjs";
import { hostRpcRegistry } from "@traycer/protocol/host";
import type { TaskContextResult } from "@traycer/protocol/host/epic/unary-schemas";
import type { HostOwnerPrincipal } from "@traycer/protocol/host/host-status";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  poolEntry,
  remoteEntry,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import type { HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { heldBodyJournal } from "@/lib/persist/held-body-journal";
import {
  installFakeWebLocks,
  type FakeWebLocks,
} from "@/lib/persist/test-support/fake-web-locks";
import { journalKeys } from "@/lib/persist/test-support/held-body-journal-reader";
import {
  __getOpenEpicRegistryForTests,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { EpicAccessCoordinator } from "@/providers/epic-access-coordinator";
import { useAuthStore } from "@/stores/auth/auth-store";
import { createEmptyCanvas } from "@/stores/epics/canvas/canvas-state";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { CanvasEditsOwner } from "@/stores/epics/open-epic/session-registry";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import type { RendererBodyCutRef } from "@/stores/epics/open-epic/runtime/worker/renderer-body-cut";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { openStoreForTestAtHost } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { useTabsStore } from "@/stores/tabs/store";

const EPIC_ID = "epic-1";
const SECOND_EPIC_ID = "epic-2";
const COMPUTER_ID = "host-a";
const TEAM: HostOwnerPrincipal = { kind: "team", id: "team-1", name: "Team" };
const VIEWER: HostOwnerPrincipal = { kind: "user", id: "user-1" };
const FOUND: TaskContextResult = { status: "found", task: { epic: null } };
const DENIED: TaskContextResult = { status: "unknown", reason: "denied" };
const NOT_FOUND_OR_NOT_PERMITTED: TaskContextResult = {
  status: "unknown",
  reason: "not-found-or-not-permitted",
};

const mocks = vi.hoisted(() => {
  const readinessListeners = new Set<() => void>();
  return {
    toastInfo: vi.fn(),
    navigate: vi.fn(() => Promise.resolve()),
    binding: { current: null as object | null },
    computer: { current: null as object | null },
    poolReady: { current: true },
    readinessListeners,
    emitReadiness() {
      for (const listener of [...readinessListeners]) listener();
    },
  };
});

vi.mock("sonner", () => ({ toast: { info: mocks.toastInfo } }));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => mocks.navigate,
  useRouterState: () => null,
}));

vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  getHostBindingSnapshot: () => mocks.binding.current,
}));

vi.mock(
  "@traycer-clients/shared/host-client/host-connection-registry",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@traycer-clients/shared/host-client/host-connection-registry")
    >()),
    readHostDirectoryEntry: () => mocks.computer.current,
  }),
);

vi.mock(
  "@traycer-clients/shared/host-transport/remote/active-remote-sessions",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@traycer-clients/shared/host-transport/remote/active-remote-sessions")
    >()),
    hasReadyRemoteSession: (hostId: string) =>
      hostId === POOL_HOST_ID ? mocks.poolReady.current : false,
    subscribeRemoteSessionReadiness: (listener: () => void) => {
      mocks.readinessListeners.add(listener);
      return () => {
        mocks.readinessListeners.delete(listener);
      };
    },
  }),
);

let fakeLocks: FakeWebLocks | null = null;
const cleanups: Array<() => void> = [];

function signIn(userId: string): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: "Viewer", email: "viewer@example.com" },
      { userId, username: "viewer" },
      [],
    );
}

function makeBodyCut(sequence: number): RendererBodyCutRef {
  const doc = new Y.Doc();
  const base = Y.encodeStateAsUpdate(doc);
  doc.getText("body").insert(0, `draft ${String(sequence)}`);
  const update = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  return {
    artifactId: "spec-1",
    binding: "binding-1",
    cutId: `binding-1:${String(sequence)}`,
    attachment: "at-doc-1",
    sequence,
    capture: () => null,
    readHeld: () => ({
      docGuid: "doc-1",
      basis: { update: base, previous: null },
      update,
    }),
    isOwed: () => true,
    state: () => "recoverable",
    workerAttachment: () => null,
    retire: () => undefined,
  };
}

async function seedJournalDraft(
  userId: string,
  epicId: string,
  sequence: number,
): Promise<void> {
  heldBodyJournal.hold(userId, epicId, makeBodyCut(sequence));
  await heldBodyJournal.flush();
}

function seedRetainedDraft(
  epicId: string,
  userId: string,
  hostId: string,
): void {
  const registry = __getOpenEpicRegistryForTests();
  const dirty = openStoreForTestAtHost(
    {
      epicId,
      userId,
      factories: silentLaneFactories(),
      writeCommand: null,
    },
    hostId,
  );
  handleHostIds.set(dirty, hostId);
  dirty.store.setState({ isDirty: true, unsyncedQueueSize: 1 });
  act(() => {
    registry.acquire(epicId, () => dirty);
    registry.release(epicId, "keep", {
      hostStamp: hostId,
      ownerIdentityKey: userId,
    });
  });
  expect(registry.retainedCountForTests(epicId)).toBe(1);
}

function seedCanvasDraft(epicId: string): {
  readonly isUnsent: () => boolean;
} {
  let unsent = true;
  const listeners = new Set<() => void>();
  const owner: CanvasEditsOwner = {
    subscribe: (notify) => {
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
    hasUnsentEdits: () => unsent,
    hasUnsavedEdits: () => unsent,
    discardUnsentEdits: () => {
      unsent = false;
      for (const notify of listeners) notify();
    },
  };
  const detach = __getOpenEpicRegistryForTests().holdCanvasEdits(epicId, owner);
  cleanups.push(detach);
  return { isUnsent: () => unsent };
}

function installCloud(
  responder: (
    taskIds: readonly string[],
  ) => Promise<Readonly<Record<string, TaskContextResult>>>,
) {
  const asked = vi.fn<(taskIds: readonly string[]) => void>();
  const hostClient = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    messenger: new MockHostMessenger({
      registry: hostRpcRegistry,
      requestId: () => "pool-check",
      handlers: {
        "epic.getTaskContexts": async ({ taskIds }) => {
          asked(taskIds);
          return { tasks: await responder(taskIds) };
        },
      },
    }),
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (id) => (id === poolEntry.hostId ? poolEntry : null),
  });
  hostClient.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "test" }),
  );
  mocks.binding.current = { hostClient };
  return asked;
}

function openTask(options: {
  readonly epicId?: string;
  readonly tabId?: string;
  readonly hostId?: string;
  readonly owner?: HostOwnerPrincipal;
  readonly userId?: string;
}): OpenEpicStoreHandle {
  const epicId = options.epicId ?? EPIC_ID;
  const tabId = options.tabId ?? `tab-${epicId}`;
  const hostId = options.hostId ?? COMPUTER_ID;
  const userId = options.userId ?? "user-1";
  if (hostId !== POOL_HOST_ID) {
    mocks.computer.current = {
      ...remoteEntry(hostId, null),
      owner: options.owner ?? VIEWER,
    };
  }
  const handle = openStoreForTestAtHost(
    {
      epicId,
      userId,
      factories: silentLaneFactories(),
      writeCommand: null,
    },
    hostId,
  );
  handleHostIds.set(handle, hostId);
  act(() => {
    __getOpenEpicRegistryForTests().acquire(epicId, () => handle);
    const canvas = useEpicCanvasStore.getState();
    useEpicCanvasStore.setState({
      tabsById: {
        ...canvas.tabsById,
        [tabId]: { tabId, epicId, name: `Task ${epicId}` },
      },
      canvasByTabId: {
        ...canvas.canvasByTabId,
        [tabId]: createEmptyCanvas(),
      },
      openTabOrder: [...canvas.openTabOrder, tabId],
      activeTabId: tabId,
      mostRecentTabIdByEpicId: {
        ...canvas.mostRecentTabIdByEpicId,
        [epicId]: tabId,
      },
      artifactTreeByEpicId: {
        ...canvas.artifactTreeByEpicId,
        [epicId]: [],
      },
    });
    const ref = { kind: "epic" as const, id: tabId };
    const tabs = useTabsStore.getState();
    useTabsStore.setState({
      version: 2,
      items: [...tabs.items, { kind: "tab", id: `tab:epic:${tabId}`, ref }],
      activeItemId: `tab:epic:${tabId}`,
      stripOrder: [...tabs.stripOrder, ref],
      systemTabs: { history: null, settings: null },
    });
  });
  return handle;
}

function mountCoordinator(): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <EpicAccessCoordinator />
    </QueryClientProvider>,
  );
}

async function emitSignalAndWaitClose(
  handle: OpenEpicStoreHandle,
  signal: Partial<OpenEpicState>,
): Promise<void> {
  const tabId = `tab-${handle.epicId}`;
  act(() => handle.store.setState(signal));
  await waitFor(() =>
    expect(useEpicCanvasStore.getState().openTabOrder).not.toContain(tabId),
  );
}

async function reset(): Promise<void> {
  for (const fn of cleanups.splice(0)) fn();
  __getOpenEpicRegistryForTests().disposeAll();
  heldBodyJournal.purgeEpic("user-1", EPIC_ID);
  heldBodyJournal.purgeEpic("user-1", SECOND_EPIC_ID);
  heldBodyJournal.purgeEpic("user-2", EPIC_ID);
  await heldBodyJournal.flush();
  heldBodyJournal.forgetHeld();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useAuthStore.getState().setSignedOut();
  mocks.binding.current = null;
  mocks.computer.current = null;
  mocks.poolReady.current = true;
  mocks.readinessListeners.clear();
  mocks.toastInfo.mockClear();
}

describe("non-removal computer access loss keeps drafts until person-scoped denial", () => {
  beforeAll(() => {
    installFreshIndexedDb();
  });

  beforeEach(async () => {
    fakeLocks = installFakeWebLocks();
    await reset();
    signIn("user-1");
  });

  afterEach(async () => {
    cleanup();
    await reset();
    fakeLocks?.releaseAll();
    fakeLocks?.restore();
    fakeLocks = null;
  });

  it("keeps IndexedDB, retained buffer, and canvas drafts when a team computer refuses a task the person can still open", async () => {
    const asked = installCloud(() => Promise.resolve({ [EPIC_ID]: FOUND }));
    await seedJournalDraft("user-1", EPIC_ID, 1);
    seedRetainedDraft(EPIC_ID, "user-1", COMPUTER_ID);
    const canvas = seedCanvasDraft(EPIC_ID);
    const handle = openTask({ owner: TEAM });
    mountCoordinator();

    await emitSignalAndWaitClose(handle, { accessLost: true });
    await waitFor(() => expect(asked).toHaveBeenCalledTimes(1));
    await heldBodyJournal.flush();

    expect((await journalKeys()).length).toBeGreaterThan(0);
    expect(__getOpenEpicRegistryForTests().retainedCountForTests(EPIC_ID)).toBe(
      1,
    );
    expect(canvas.isUnsent()).toBe(true);
  });

  it("purges IndexedDB, retained buffer, canvas drafts, and clears quit-warning rows when pool confirms unknown(denied)", async () => {
    const registry = __getOpenEpicRegistryForTests();
    const asked = installCloud(() => Promise.resolve({ [EPIC_ID]: DENIED }));
    await seedJournalDraft("user-1", EPIC_ID, 1);
    seedRetainedDraft(EPIC_ID, "user-1", COMPUTER_ID);
    const canvas = seedCanvasDraft(EPIC_ID);
    const handle = openTask({ owner: VIEWER });
    const notifications = vi.fn();
    cleanups.push(registry.subscribe(notifications));
    mountCoordinator();

    expect(
      registry.unsyncableWork().some((row) => row.epicId === EPIC_ID),
    ).toBe(true);
    await emitSignalAndWaitClose(handle, { accessLost: true });
    await waitFor(() =>
      expect(asked).toHaveBeenCalledExactlyOnceWith([EPIC_ID]),
    );
    await waitFor(async () => expect(await journalKeys()).toEqual([]));

    expect(registry.retainedCountForTests(EPIC_ID)).toBe(0);
    expect(canvas.isUnsent()).toBe(false);
    expect(
      registry.unsyncableWork().some((row) => row.epicId === EPIC_ID),
    ).toBe(false);
    expect(notifications).toHaveBeenCalled();
  });

  it("detects IndexedDB-only drafts when in-memory stores are empty and purges them on pool unknown(denied)", async () => {
    const asked = installCloud(() => Promise.resolve({ [EPIC_ID]: DENIED }));
    await seedJournalDraft("user-1", EPIC_ID, 1);
    // Drop in-memory batch entries while keeping IndexedDB rows intact.
    heldBodyJournal.closeTask("user-1", EPIC_ID, false);
    await heldBodyJournal.flush();
    heldBodyJournal.forgetHeld();
    expect((await journalKeys()).length).toBeGreaterThan(0);

    const handle = openTask({ owner: VIEWER });
    mountCoordinator();

    await emitSignalAndWaitClose(handle, { accessLost: true });
    await waitFor(() =>
      expect(asked).toHaveBeenCalledExactlyOnceWith([EPIC_ID]),
    );
    await waitFor(async () => expect(await journalKeys()).toEqual([]));
  });

  it("verifies computer unavailable(NOT_FOUND) when drafts exist: purges only unknown(denied), keeps not-found-or-not-permitted and confirmed-absent, and skips RPC when clean", async () => {
    const unavailableSignal: Partial<OpenEpicState> = {
      snapshotFetchError: {
        code: "NOT_FOUND",
        message: "Task not found",
        upgradeGuidance: null,
      },
    };

    // 1. Clean session: zero RPCs.
    const askedClean = installCloud(() =>
      Promise.resolve({ [EPIC_ID]: DENIED }),
    );
    const cleanHandle = openTask({ owner: VIEWER });
    mountCoordinator();
    await emitSignalAndWaitClose(cleanHandle, unavailableSignal);
    await heldBodyJournal.flush();
    expect(askedClean).not.toHaveBeenCalled();
    cleanup();
    await reset();
    signIn("user-1");

    // 2. Local-homed / not-found-or-not-permitted: keeps drafts.
    const askedLocal = installCloud(() =>
      Promise.resolve({
        [EPIC_ID]: NOT_FOUND_OR_NOT_PERMITTED,
      }),
    );
    await seedJournalDraft("user-1", EPIC_ID, 1);
    seedRetainedDraft(EPIC_ID, "user-1", COMPUTER_ID);
    const localHandle = openTask({ owner: VIEWER });
    mountCoordinator();
    await emitSignalAndWaitClose(localHandle, unavailableSignal);
    await waitFor(() => expect(askedLocal).toHaveBeenCalledTimes(1));
    await heldBodyJournal.flush();
    expect((await journalKeys()).length).toBeGreaterThan(0);
    expect(__getOpenEpicRegistryForTests().retainedCountForTests(EPIC_ID)).toBe(
      1,
    );
    cleanup();
    await reset();
    signIn("user-1");

    // 3. confirmed-absent from pool is not treated as a purge trigger.
    const askedAbsent = installCloud(() =>
      Promise.resolve({
        [EPIC_ID]: { status: "confirmed-absent" },
      }),
    );
    await seedJournalDraft("user-1", EPIC_ID, 1);
    seedRetainedDraft(EPIC_ID, "user-1", COMPUTER_ID);
    const absentHandle = openTask({ owner: VIEWER });
    mountCoordinator();
    await emitSignalAndWaitClose(absentHandle, unavailableSignal);
    await waitFor(() => expect(askedAbsent).toHaveBeenCalledTimes(1));
    await heldBodyJournal.flush();
    expect((await journalKeys()).length).toBeGreaterThan(0);
    expect(__getOpenEpicRegistryForTests().retainedCountForTests(EPIC_ID)).toBe(
      1,
    );
    cleanup();
    await reset();
    signIn("user-1");

    // 4. unknown(denied): purges IndexedDB + retained buffer.
    const askedDenied = installCloud(() =>
      Promise.resolve({ [EPIC_ID]: DENIED }),
    );
    await seedJournalDraft("user-1", EPIC_ID, 1);
    seedRetainedDraft(EPIC_ID, "user-1", COMPUTER_ID);
    const deniedHandle = openTask({ owner: VIEWER });
    mountCoordinator();
    await emitSignalAndWaitClose(deniedHandle, unavailableSignal);
    await waitFor(() => expect(askedDenied).toHaveBeenCalledTimes(1));
    await waitFor(async () => expect(await journalKeys()).toEqual([]));
    expect(__getOpenEpicRegistryForTests().retainedCountForTests(EPIC_ID)).toBe(
      0,
    );
  });

  it("keeps drafts while pool is unreachable and purges them in one batched RPC when pool becomes ready", async () => {
    mocks.poolReady.current = false;
    let poolOnline = false;
    const asked = installCloud((taskIds) => {
      if (!poolOnline) return Promise.reject(new Error("pool unreachable"));
      return Promise.resolve(
        Object.fromEntries(taskIds.map((id) => [id, DENIED])),
      );
    });
    await seedJournalDraft("user-1", EPIC_ID, 1);
    await seedJournalDraft("user-1", SECOND_EPIC_ID, 2);
    seedRetainedDraft(EPIC_ID, "user-1", COMPUTER_ID);
    seedRetainedDraft(SECOND_EPIC_ID, "user-1", COMPUTER_ID);
    const first = openTask({ epicId: EPIC_ID, owner: VIEWER });
    const second = openTask({ epicId: SECOND_EPIC_ID, owner: VIEWER });
    mountCoordinator();

    await emitSignalAndWaitClose(first, { accessLost: true });
    await emitSignalAndWaitClose(second, { accessLost: true });
    await waitFor(() => expect(asked).toHaveBeenCalledTimes(2));
    await heldBodyJournal.flush();

    // Still kept while pool is down.
    expect((await journalKeys()).length).toBeGreaterThan(0);
    expect(__getOpenEpicRegistryForTests().retainedCountForTests(EPIC_ID)).toBe(
      1,
    );
    expect(
      __getOpenEpicRegistryForTests().retainedCountForTests(SECOND_EPIC_ID),
    ).toBe(1);

    // Pool returns: one batched RPC purges both tasks.
    poolOnline = true;
    mocks.poolReady.current = true;
    act(() => mocks.emitReadiness());

    await waitFor(async () => expect(await journalKeys()).toEqual([]));
    expect(__getOpenEpicRegistryForTests().retainedCountForTests(EPIC_ID)).toBe(
      0,
    );
    expect(
      __getOpenEpicRegistryForTests().retainedCountForTests(SECOND_EPIC_ID),
    ).toBe(0);
    expect(asked).toHaveBeenCalledTimes(3);
    expect(asked.mock.calls[2]?.[0]?.slice().sort()).toEqual([
      EPIC_ID,
      SECOND_EPIC_ID,
    ]);
  });

  it("wakes pending pool verification when auth returns to signed-in and clears it on sign-out", async () => {
    useAuthStore.setState({ status: "unverified" });
    mocks.poolReady.current = true;
    const asked = installCloud(() => Promise.resolve({ [EPIC_ID]: DENIED }));
    await seedJournalDraft("user-1", EPIC_ID, 1);
    seedRetainedDraft(EPIC_ID, "user-1", COMPUTER_ID);
    const handle = openTask({ owner: VIEWER });
    mountCoordinator();

    await emitSignalAndWaitClose(handle, { accessLost: true });
    await heldBodyJournal.flush();
    // Unverified auth cannot reach cloud yet; drafts stay kept.
    expect(asked).not.toHaveBeenCalled();
    expect((await journalKeys()).length).toBeGreaterThan(0);

    // Auth verifies for the same user -> pool check runs and purges.
    act(() => signIn("user-1"));
    await waitFor(() =>
      expect(asked).toHaveBeenCalledExactlyOnceWith([EPIC_ID]),
    );
    await waitFor(async () => expect(await journalKeys()).toEqual([]));
    expect(__getOpenEpicRegistryForTests().retainedCountForTests(EPIC_ID)).toBe(
      0,
    );

    // Sign-out clears pending checks so re-signing-in does not replay them.
    useAuthStore.setState({ status: "unverified" });
    await seedJournalDraft("user-1", SECOND_EPIC_ID, 2);
    const second = openTask({ epicId: SECOND_EPIC_ID, owner: VIEWER });
    await emitSignalAndWaitClose(second, { accessLost: true });
    await heldBodyJournal.flush();
    expect(asked).toHaveBeenCalledTimes(1);

    act(() => useAuthStore.getState().setSignedOut());
    act(() => signIn("user-1"));
    act(() => mocks.emitReadiness());
    await heldBodyJournal.flush();
    expect(asked).toHaveBeenCalledTimes(1);
  });

  it("purges immediately on pool accessLost and on epicDeleted without an extra pool RPC", async () => {
    const asked = installCloud(() => Promise.resolve({ [EPIC_ID]: FOUND }));
    await seedJournalDraft("user-1", EPIC_ID, 1);
    seedRetainedDraft(EPIC_ID, "user-1", POOL_HOST_ID);
    const canvas = seedCanvasDraft(EPIC_ID);
    const poolHandle = openTask({ hostId: POOL_HOST_ID });
    mountCoordinator();

    await emitSignalAndWaitClose(poolHandle, { accessLost: true });
    await waitFor(async () => expect(await journalKeys()).toEqual([]));
    expect(__getOpenEpicRegistryForTests().retainedCountForTests(EPIC_ID)).toBe(
      0,
    );
    expect(canvas.isUnsent()).toBe(false);
    expect(asked).not.toHaveBeenCalled();

    cleanup();
    await reset();
    signIn("user-1");

    const askedOnDelete = installCloud(() =>
      Promise.resolve({ [EPIC_ID]: FOUND }),
    );
    await seedJournalDraft("user-1", EPIC_ID, 1);
    seedRetainedDraft(EPIC_ID, "user-1", COMPUTER_ID);
    const compHandle = openTask({ owner: TEAM });
    mountCoordinator();

    await emitSignalAndWaitClose(compHandle, {
      epicDeleted: {
        deletedByTraycerUserId: "user-1",
        deletedByDisplayName: "Viewer",
      },
    });
    await waitFor(async () => expect(await journalKeys()).toEqual([]));
    expect(__getOpenEpicRegistryForTests().retainedCountForTests(EPIC_ID)).toBe(
      0,
    );
    expect(askedOnDelete).not.toHaveBeenCalled();
  });

  it("does not purge when a reopened successor is already connecting before a late pool denial arrives", async () => {
    const deferred =
      Promise.withResolvers<Readonly<Record<string, TaskContextResult>>>();
    const asked = installCloud(() => deferred.promise);
    await seedJournalDraft("user-1", EPIC_ID, 1);
    seedRetainedDraft(EPIC_ID, "user-1", COMPUTER_ID);
    const canvas = seedCanvasDraft(EPIC_ID);
    const handle = openTask({ owner: VIEWER });
    mountCoordinator();

    await emitSignalAndWaitClose(handle, { accessLost: true });
    await waitFor(() => expect(asked).toHaveBeenCalledTimes(1));

    // Reopen a successor that is still connecting (`permissionRole: null`,
    // `accessLost: false`, `epicDeleted: null`).
    const successor = openTask({ owner: VIEWER });
    expect(successor.store.getState().permissionRole).toBeNull();
    expect(successor.store.getState().accessLost).toBe(false);

    await act(async () => {
      deferred.resolve({ [EPIC_ID]: DENIED });
      await Promise.resolve();
    });
    await heldBodyJournal.flush();

    expect((await journalKeys()).length).toBeGreaterThan(0);
    expect(__getOpenEpicRegistryForTests().retainedCountForTests(EPIC_ID)).toBe(
      1,
    );
    expect(canvas.isUnsent()).toBe(true);
  });

  it("does not let a late pool denial from a signed-out account touch the next account's drafts", async () => {
    const deferred =
      Promise.withResolvers<Readonly<Record<string, TaskContextResult>>>();
    const asked = installCloud(() => deferred.promise);
    await seedJournalDraft("user-1", EPIC_ID, 1);
    const firstHandle = openTask({ owner: VIEWER, userId: "user-1" });
    mountCoordinator();

    await emitSignalAndWaitClose(firstHandle, { accessLost: true });
    await waitFor(() => expect(asked).toHaveBeenCalledTimes(1));

    // Sign out (bumps disposalGeneration) and switch to user-2 on the same epicId.
    act(() => {
      __getOpenEpicRegistryForTests().disposeAll();
      signIn("user-2");
    });
    await seedJournalDraft("user-2", EPIC_ID, 2);
    seedRetainedDraft(EPIC_ID, "user-2", COMPUTER_ID);
    const user2Canvas = seedCanvasDraft(EPIC_ID);

    await act(async () => {
      deferred.resolve({ [EPIC_ID]: DENIED });
      await Promise.resolve();
    });
    await heldBodyJournal.flush();

    const remainingAccounts = (await journalKeys()).map((key) => key[0]);
    expect(remainingAccounts).toContain("user-2");
    expect(__getOpenEpicRegistryForTests().retainedCountForTests(EPIC_ID)).toBe(
      1,
    );
    expect(user2Canvas.isUnsent()).toBe(true);
  });
});
