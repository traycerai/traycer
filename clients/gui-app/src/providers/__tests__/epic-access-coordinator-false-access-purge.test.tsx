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
import {
  GET_TASK_CONTEXTS_MAX_IDS,
  type TaskContextResult,
} from "@traycer/protocol/host/epic/unary-schemas";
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
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";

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

const UNAVAILABLE: Partial<OpenEpicState> = {
  snapshotFetchError: {
    code: "NOT_FOUND",
    message: "Task not found",
    upgradeGuidance: null,
  },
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

function deferredAnswer() {
  return Promise.withResolvers<Readonly<Record<string, TaskContextResult>>>();
}

/** Lets an answer pass through the query cache and the device's writes. */
async function settleAnswers(): Promise<void> {
  await act(async () => {
    for (let turn = 0; turn < 3; turn += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await heldBodyJournal.flush();
    }
  });
}

/**
 * The app ends and starts again: nothing of its memory is left, its tabs are
 * closed, and only what it wrote to the device is there.
 */
async function restartApp(userId: string): Promise<void> {
  cleanup();
  await heldBodyJournal.flush();
  __getOpenEpicRegistryForTests().disposeAll();
  await heldBodyJournal.flush();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useAuthStore.getState().setSignedOut();
  mocks.readinessListeners.clear();
  signIn(userId);
  mountCoordinator();
}

/**
 * Restarts the app and waits until the new run has read which tasks it still
 * has to ask about, and has acted on that. Resolves with what it read.
 */
async function restartAndReadQuestions(userId: string): Promise<unknown> {
  const read = vi.spyOn(
    __getOpenEpicRegistryForTests(),
    "tasksWithOpenAccessQuestion",
  );
  cleanups.push(() => read.mockRestore());
  await restartApp(userId);
  await waitFor(() => expect(read).toHaveBeenCalled());
  const pending: unknown = read.mock.results[0].value;
  read.mockRestore();
  return act(async () => await pending);
}

/** Closes the task on a computer's refusal while the cloud can't be reached. */
async function loseAccessWhileCloudIsAway(): Promise<void> {
  mocks.poolReady.current = false;
  const asked = installCloud(() => Promise.reject(new Error("no connection")));
  await seedJournalDraft("user-1", EPIC_ID, 1);
  const handle = openTask({ owner: VIEWER });
  mountCoordinator();
  await emitSignalAndWaitClose(handle, { accessLost: true });
  await waitFor(() => expect(asked).toHaveBeenCalledTimes(1));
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

  it("keeps the words when the old computer refuses while the window follows a moved task", async () => {
    const asked = installCloud(() => Promise.resolve({ [EPIC_ID]: DENIED }));
    await seedJournalDraft("user-1", EPIC_ID, 1);
    const handle = openTask({ owner: TEAM });
    __getOpenEpicRegistryForTests().followedEpics.add(EPIC_ID);
    mountCoordinator();
    await emitSignalAndWaitClose(handle, { accessLost: true });
    await settleAnswers();
    // No team-specific toast needs a lookup now, and a moved task never
    // asks for a draft purge verdict on its old computer's refusal.
    expect(asked).not.toHaveBeenCalled();
    expect((await journalKeys()).length).toBeGreaterThan(0);
  });

  it("keeps the words when the pool refuses while the window follows a moved task", async () => {
    installCloud(() => Promise.resolve({ [EPIC_ID]: DENIED }));
    await seedJournalDraft("user-1", EPIC_ID, 1);
    const handle = openTask({ hostId: POOL_HOST_ID });
    __getOpenEpicRegistryForTests().followedEpics.add(EPIC_ID);
    mountCoordinator();
    await emitSignalAndWaitClose(handle, { accessLost: true });
    __getOpenEpicRegistryForTests().followedEpics.delete(EPIC_ID);
    await settleAnswers();
    expect((await journalKeys()).length).toBeGreaterThan(0);
  });

  it("forgets the following once Traycer cloud has proved the role, so a later refusal is a real one", async () => {
    await seedJournalDraft("user-1", EPIC_ID, 1);
    const handle = openTask({ hostId: POOL_HOST_ID });
    const registry = __getOpenEpicRegistryForTests();
    registry.followedEpics.add(EPIC_ID);
    act(() =>
      handle.store.setState({
        permissionRole: "owner",
        hostTransportStatus: "open",
      }),
    );
    expect(registry.followedEpics.has(EPIC_ID)).toBe(false);
    mountCoordinator();
    await emitSignalAndWaitClose(handle, { accessLost: true });
    await waitFor(async () => expect((await journalKeys()).length).toBe(0));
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

  it.each([
    ["the cloud can't tell", NOT_FOUND_OR_NOT_PERMITTED],
    ["the cloud has no such task", { status: "confirmed-absent" }],
  ] satisfies [string, TaskContextResult][])(
    "keeps the drafts of a refused task when %s",
    async (_label, answer) => {
      const asked = installCloud(() => Promise.resolve({ [EPIC_ID]: answer }));
      await seedJournalDraft("user-1", EPIC_ID, 1);
      seedRetainedDraft(EPIC_ID, "user-1", COMPUTER_ID);
      const handle = openTask({ owner: VIEWER });
      mountCoordinator();
      await emitSignalAndWaitClose(handle, { accessLost: true });
      await waitFor(() => expect(asked).toHaveBeenCalledTimes(1));
      await settleAnswers();
      expect(await journalKeys()).toHaveLength(1);
      expect(
        __getOpenEpicRegistryForTests().retainedCountForTests(EPIC_ID),
      ).toBe(1);
    },
  );

  it("asks nothing about a refused task without drafts", async () => {
    const asked = installCloud(() => Promise.resolve({ [EPIC_ID]: DENIED }));
    const handle = openTask({ owner: VIEWER });
    mountCoordinator();
    await emitSignalAndWaitClose(handle, { accessLost: true });
    await settleAnswers();
    expect(asked).not.toHaveBeenCalled();
  });

  it("keeps every draft when a computer can't find the task, whatever the cloud would say", async () => {
    const asked = installCloud(() => Promise.resolve({ [EPIC_ID]: DENIED }));
    await seedJournalDraft("user-1", EPIC_ID, 1);
    seedRetainedDraft(EPIC_ID, "user-1", COMPUTER_ID);
    const canvas = seedCanvasDraft(EPIC_ID);
    const handle = openTask({ owner: VIEWER });
    mountCoordinator();

    await emitSignalAndWaitClose(handle, UNAVAILABLE);
    await settleAnswers();

    expect(await journalKeys()).toHaveLength(1);
    expect(__getOpenEpicRegistryForTests().retainedCountForTests(EPIC_ID)).toBe(
      1,
    );
    expect(canvas.isUnsent()).toBe(true);
    expect(asked).not.toHaveBeenCalled();
  });

  it("keeps what another window stored when a computer can't find the task", async () => {
    installCloud(() => Promise.resolve({ [EPIC_ID]: DENIED }));
    vi.resetModules();
    const other = await import("@/lib/persist/held-body-journal");
    expect(other.heldBodyJournal).not.toBe(heldBodyJournal);
    other.heldBodyJournal.hold("user-1", EPIC_ID, makeBodyCut(7));
    await other.heldBodyJournal.flush();
    const handle = openTask({ owner: VIEWER });
    mountCoordinator();

    await emitSignalAndWaitClose(handle, UNAVAILABLE);
    await settleAnswers();

    expect(await journalKeys()).toHaveLength(1);
  });

  it("ignores the denial of an older check while a newer one is waiting, which then finds the task", async () => {
    const answers = [deferredAnswer(), deferredAnswer()];
    const asked = installCloud(
      () => answers[asked.mock.calls.length - 1].promise,
    );
    await seedJournalDraft("user-1", EPIC_ID, 1);
    const first = openTask({ owner: VIEWER });
    mountCoordinator();
    await emitSignalAndWaitClose(first, { accessLost: true });
    await waitFor(() => expect(asked).toHaveBeenCalledTimes(1));

    // The same question is not sent twice at once: the newer one waits.
    const second = openTask({ owner: VIEWER });
    await emitSignalAndWaitClose(second, { accessLost: true });
    await settleAnswers();
    expect(asked).toHaveBeenCalledTimes(1);

    answers[0].resolve({ [EPIC_ID]: DENIED });
    await waitFor(() => expect(asked).toHaveBeenCalledTimes(2));
    answers[1].resolve({ [EPIC_ID]: FOUND });
    await settleAnswers();

    expect(await journalKeys()).toHaveLength(1);
  });

  it("ignores a late denial for what was written before a computer could no longer find the task", async () => {
    const answer = deferredAnswer();
    const asked = installCloud(() => answer.promise);
    await seedJournalDraft("user-1", EPIC_ID, 1);
    const first = openTask({ owner: VIEWER });
    mountCoordinator();
    await emitSignalAndWaitClose(first, { accessLost: true });
    await waitFor(() => expect(asked).toHaveBeenCalledTimes(1));

    const second = openTask({ owner: VIEWER });
    await seedJournalDraft("user-1", EPIC_ID, 2);
    const written = await journalKeys();
    await emitSignalAndWaitClose(second, UNAVAILABLE);
    answer.resolve({ [EPIC_ID]: DENIED });
    await settleAnswers();

    expect(await journalKeys()).toEqual(written);
  });

  it("ignores a late denial once the task was open again and closed by the person", async () => {
    const answer = deferredAnswer();
    const asked = installCloud(() => answer.promise);
    await seedJournalDraft("user-1", EPIC_ID, 1);
    const first = openTask({ owner: VIEWER });
    mountCoordinator();
    await emitSignalAndWaitClose(first, { accessLost: true });
    await waitFor(() => expect(asked).toHaveBeenCalledTimes(1));

    openTask({ owner: VIEWER });
    await seedJournalDraft("user-1", EPIC_ID, 2);
    act(() =>
      tabCommandCoordinator.handleEpicAccessLossKeepingDrafts(
        [EPIC_ID],
        "user-1",
      ),
    );
    expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).toBeNull();

    answer.resolve({ [EPIC_ID]: DENIED });
    await settleAnswers();

    expect((await journalKeys()).length).toBeGreaterThan(0);
  });

  it.each([
    ["refused again", { accessLost: true }],
    ["not found by a computer", UNAVAILABLE],
  ] satisfies [string, Partial<OpenEpicState>][])(
    "ignores a batched denial for a task %s since, and still follows it for the others",
    async (_label, signal) => {
      mocks.poolReady.current = false;
      const batched = deferredAnswer();
      const asked = installCloud((taskIds) =>
        taskIds.length === 2
          ? batched.promise
          : Promise.reject(new Error("no connection")),
      );
      await seedJournalDraft("user-1", EPIC_ID, 1);
      await seedJournalDraft("user-1", SECOND_EPIC_ID, 2);
      const first = openTask({ epicId: EPIC_ID, owner: VIEWER });
      const other = openTask({ epicId: SECOND_EPIC_ID, owner: VIEWER });
      mountCoordinator();
      await emitSignalAndWaitClose(first, { accessLost: true });
      await emitSignalAndWaitClose(other, { accessLost: true });
      await waitFor(() => expect(asked).toHaveBeenCalledTimes(2));
      await settleAnswers();
      mocks.poolReady.current = true;
      act(() => mocks.emitReadiness());
      await waitFor(() => expect(asked).toHaveBeenCalledTimes(3));

      // A newer check gets no answer either, so it waits where the older was.
      const again = openTask({ epicId: EPIC_ID, owner: VIEWER });
      await emitSignalAndWaitClose(again, signal);
      mocks.poolReady.current = false;
      await settleAnswers();

      batched.resolve({ [EPIC_ID]: DENIED, [SECOND_EPIC_ID]: DENIED });
      await settleAnswers();

      expect((await journalKeys()).map((key) => key[1])).toEqual([EPIC_ID]);
    },
  );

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

  it("wakes pending pool verification when auth returns to signed-in and asks again after a sign-out", async () => {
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

    // Sign-out forgets the question in memory; the device still has it, so the
    // same account is asked about again when it signs in.
    useAuthStore.setState({ status: "unverified" });
    await seedJournalDraft("user-1", SECOND_EPIC_ID, 2);
    const second = openTask({ epicId: SECOND_EPIC_ID, owner: VIEWER });
    await emitSignalAndWaitClose(second, { accessLost: true });
    await heldBodyJournal.flush();
    expect(asked).toHaveBeenCalledTimes(1);

    act(() => useAuthStore.getState().setSignedOut());
    act(() => mocks.emitReadiness());
    await heldBodyJournal.flush();
    expect(asked).toHaveBeenCalledTimes(1);

    act(() => signIn("user-1"));
    await waitFor(() => expect(asked).toHaveBeenCalledTimes(2));
    expect(asked).toHaveBeenLastCalledWith([SECOND_EPIC_ID]);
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

  it("purges at once when the opening of a chat says that the task is deleted", async () => {
    const asked = installCloud(() => Promise.resolve({ [EPIC_ID]: FOUND }));
    await seedJournalDraft("user-1", EPIC_ID, 1);
    seedRetainedDraft(EPIC_ID, "user-1", COMPUTER_ID);
    const canvas = seedCanvasDraft(EPIC_ID);
    const handle = openTask({});
    mountCoordinator();

    await emitSignalAndWaitClose(handle, { aheadTakenBack: "deleted" });
    await waitFor(async () => expect(await journalKeys()).toEqual([]));
    expect(__getOpenEpicRegistryForTests().retainedCountForTests(EPIC_ID)).toBe(
      0,
    );
    expect(canvas.isUnsent()).toBe(false);
    expect(asked).not.toHaveBeenCalled();
  });

  it("keeps every draft when it says that the person is refused, until the cloud says so of them", async () => {
    const answer =
      Promise.withResolvers<Readonly<Record<string, TaskContextResult>>>();
    const asked = installCloud(() => answer.promise);
    await seedJournalDraft("user-1", EPIC_ID, 1);
    const canvas = seedCanvasDraft(EPIC_ID);
    const handle = openTask({});
    mountCoordinator();

    await emitSignalAndWaitClose(handle, { aheadTakenBack: "refused" });
    await waitFor(() => expect(asked).toHaveBeenCalledTimes(1));
    await heldBodyJournal.flush();
    expect((await journalKeys()).length).toBeGreaterThan(0);
    expect(canvas.isUnsent()).toBe(true);

    answer.resolve({ [EPIC_ID]: DENIED });
    await waitFor(async () => expect(await journalKeys()).toEqual([]));
    expect(canvas.isUnsent()).toBe(false);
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

  it("asks again after a restart and purges the drafts once the cloud says the person was removed", async () => {
    await loseAccessWhileCloudIsAway();
    let isOnline = false;
    const asked = installCloud(() =>
      isOnline
        ? Promise.resolve({ [EPIC_ID]: DENIED })
        : Promise.reject(new Error("no connection")),
    );
    await restartApp("user-1");
    await waitFor(() =>
      expect(asked).toHaveBeenCalledExactlyOnceWith([EPIC_ID]),
    );
    await heldBodyJournal.flush();
    // The cloud is not reached yet: nothing is deleted.
    expect(await journalKeys()).toHaveLength(1);

    isOnline = true;
    mocks.poolReady.current = true;
    act(() => mocks.emitReadiness());
    await waitFor(async () => expect(await journalKeys()).toEqual([]));
    expect(asked).toHaveBeenCalledTimes(2);

    // The question went with the drafts.
    await seedJournalDraft("user-1", EPIC_ID, 2);
    await restartApp("user-1");
    expect(
      await __getOpenEpicRegistryForTests().tasksWithOpenAccessQuestion(
        "user-1",
      ),
    ).toEqual([]);
    expect(asked).toHaveBeenCalledTimes(2);
    expect(await journalKeys()).toHaveLength(1);
  });

  it("keeps the drafts after a restart when the person can still open the task, and does not ask a third time", async () => {
    await loseAccessWhileCloudIsAway();
    mocks.poolReady.current = true;
    const asked = installCloud(() => Promise.resolve({ [EPIC_ID]: FOUND }));
    await restartApp("user-1");
    await waitFor(() =>
      expect(asked).toHaveBeenCalledExactlyOnceWith([EPIC_ID]),
    );
    await waitFor(async () =>
      expect(
        await __getOpenEpicRegistryForTests().tasksWithOpenAccessQuestion(
          "user-1",
        ),
      ).toEqual([]),
    );

    // The question is gone for good, whatever the cloud would say later.
    const later = installCloud(() => Promise.resolve({ [EPIC_ID]: DENIED }));
    expect(await restartAndReadQuestions("user-1")).toEqual([]);
    expect(asked).toHaveBeenCalledTimes(1);
    expect(later).not.toHaveBeenCalled();
    expect(await journalKeys()).toHaveLength(1);
    expect(await heldBodyJournal.take("user-1", EPIC_ID)).toHaveLength(1);
  });

  it.each([
    ["the request fails", null],
    ["the cloud can't tell", NOT_FOUND_OR_NOT_PERMITTED],
    ["the cloud has an error", { status: "unknown", reason: "server" }],
  ] satisfies [string, TaskContextResult | null][])(
    "deletes nothing after a restart when %s, and asks again after the next one",
    async (_label, answer) => {
      await loseAccessWhileCloudIsAway();
      mocks.poolReady.current = true;
      const unclear = installCloud(() =>
        answer === null
          ? Promise.reject(new Error("no connection"))
          : Promise.resolve({ [EPIC_ID]: answer }),
      );
      await restartApp("user-1");
      await waitFor(() => expect(unclear).toHaveBeenCalledTimes(1));
      await heldBodyJournal.flush();
      expect(await journalKeys()).toHaveLength(1);

      const asked = installCloud(() => Promise.resolve({ [EPIC_ID]: DENIED }));
      await restartApp("user-1");
      await waitFor(async () => expect(await journalKeys()).toEqual([]));
      expect(asked).toHaveBeenCalledExactlyOnceWith([EPIC_ID]);
    },
  );

  it("does not ask for another account after a restart, and leaves the first account's drafts alone", async () => {
    await loseAccessWhileCloudIsAway();
    mocks.poolReady.current = true;
    const asked = installCloud(() => Promise.resolve({ [EPIC_ID]: DENIED }));
    await seedJournalDraft("user-2", EPIC_ID, 2);
    await restartApp("user-2");
    expect(
      await __getOpenEpicRegistryForTests().tasksWithOpenAccessQuestion(
        "user-2",
      ),
    ).toEqual([]);
    expect(asked).not.toHaveBeenCalled();
    expect(await journalKeys()).toHaveLength(2);

    act(() => signIn("user-1"));
    await waitFor(async () =>
      expect((await journalKeys()).map((key) => key[0])).toEqual(["user-2"]),
    );
  });

  it.each([
    [
      "the computer let the person into again",
      { permissionRole: "editor" },
      null,
    ],
    ["not found by a computer since", {}, UNAVAILABLE],
  ] satisfies [
    string,
    Partial<OpenEpicState>,
    Partial<OpenEpicState> | null,
  ][])(
    "asks nothing after a restart about a refused task %s, and keeps what was written",
    async (_label, opened, loss) => {
      await loseAccessWhileCloudIsAway();
      const successor = openTask({ owner: VIEWER });
      act(() => successor.store.setState(opened));
      await seedJournalDraft("user-1", EPIC_ID, 2);
      const written = await journalKeys();
      if (loss !== null) await emitSignalAndWaitClose(successor, loss);

      mocks.poolReady.current = true;
      const asked = installCloud(() => Promise.resolve({ [EPIC_ID]: DENIED }));
      expect(await restartAndReadQuestions("user-1")).toEqual([]);

      expect(await journalKeys()).toEqual(written);
      expect(asked).not.toHaveBeenCalled();
    },
  );

  it("keeps no question when a computer can't find the task, and deletes nothing after a restart", async () => {
    const asked = installCloud(() => Promise.resolve({ [EPIC_ID]: DENIED }));
    await seedJournalDraft("user-1", EPIC_ID, 1);
    const handle = openTask({ owner: VIEWER });
    mountCoordinator();
    await emitSignalAndWaitClose(handle, UNAVAILABLE);
    expect(
      await __getOpenEpicRegistryForTests().tasksWithOpenAccessQuestion(
        "user-1",
      ),
    ).toEqual([]);

    expect(await restartAndReadQuestions("user-1")).toEqual([]);
    expect(asked).not.toHaveBeenCalled();
    expect(await journalKeys()).toHaveLength(1);
  });

  it("does not ask when a computer can't find the task while the open questions are still being read", async () => {
    await loseAccessWhileCloudIsAway();
    const registry = __getOpenEpicRegistryForTests();
    const read = registry.tasksWithOpenAccessQuestion.bind(registry);
    const slow = Promise.withResolvers<void>();
    const held = Promise.withResolvers<readonly string[]>();
    const spy = vi
      .spyOn(registry, "tasksWithOpenAccessQuestion")
      .mockImplementation(async (userId) => {
        const open = await read(userId);
        held.resolve(open);
        await slow.promise;
        return open;
      });
    cleanups.push(() => spy.mockRestore());
    mocks.poolReady.current = true;
    const asked = installCloud(() => Promise.resolve({ [EPIC_ID]: DENIED }));
    await restartApp("user-1");
    expect(await held.promise).toEqual([EPIC_ID]);

    const handle = openTask({ owner: VIEWER });
    await emitSignalAndWaitClose(handle, UNAVAILABLE);
    // The coordinator takes the answer before this wait resumes.
    await act(async () => {
      slow.resolve();
      await spy.mock.results[0].value;
    });

    expect(asked).not.toHaveBeenCalled();
    expect(await journalKeys()).toHaveLength(1);
  });

  it("asks nothing after a restart about a task whose drafts have all arrived", async () => {
    const registry = __getOpenEpicRegistryForTests();
    registry.openAccessQuestion("user-1", EPIC_ID);
    expect(await registry.hasEpicDrafts("user-1", EPIC_ID)).toBe(false);
    const asked = installCloud(() => Promise.resolve({ [EPIC_ID]: DENIED }));
    await restartApp("user-1");
    expect(
      await __getOpenEpicRegistryForTests().tasksWithOpenAccessQuestion(
        "user-1",
      ),
    ).toEqual([]);
    expect(asked).not.toHaveBeenCalled();
  });

  it("asks about more tasks than one request takes in several, and a failed one leaves only its own open", async () => {
    const registry = __getOpenEpicRegistryForTests();
    const epicIds = Array.from(
      { length: 2 * GET_TASK_CONTEXTS_MAX_IDS + 1 },
      (_, index) => `epic-many-${String(index).padStart(3, "0")}`,
    );
    cleanups.push(() => {
      for (const epicId of epicIds) heldBodyJournal.purgeEpic("user-1", epicId);
    });
    for (const [index, epicId] of epicIds.entries()) {
      heldBodyJournal.hold("user-1", epicId, makeBodyCut(index + 1));
      registry.openAccessQuestion("user-1", epicId);
    }
    await heldBodyJournal.flush();
    expect(await journalKeys()).toHaveLength(epicIds.length);

    let isOnline = false;
    mocks.poolReady.current = true;
    const asked = installCloud((taskIds) =>
      isOnline || !taskIds.includes(epicIds[0])
        ? Promise.resolve(Object.fromEntries(taskIds.map((id) => [id, DENIED])))
        : Promise.reject(new Error("no connection")),
    );
    await restartApp("user-1");
    await waitFor(async () =>
      expect((await journalKeys()).map((key) => key[1])).toEqual(
        epicIds.slice(0, GET_TASK_CONTEXTS_MAX_IDS),
      ),
    );
    expect(asked.mock.calls.map(([taskIds]) => taskIds.length)).toEqual([
      GET_TASK_CONTEXTS_MAX_IDS,
      GET_TASK_CONTEXTS_MAX_IDS,
      1,
    ]);

    isOnline = true;
    act(() => mocks.emitReadiness());
    await waitFor(async () => expect(await journalKeys()).toEqual([]));
    expect(asked).toHaveBeenCalledTimes(4);
  });

  it("deletes after a restart although the memory of the account is dropped while the cloud answers", async () => {
    await loseAccessWhileCloudIsAway();
    mocks.poolReady.current = true;
    const first =
      Promise.withResolvers<Readonly<Record<string, TaskContextResult>>>();
    let isFirst = true;
    const asked = installCloud(() => {
      if (!isFirst) return Promise.resolve({ [EPIC_ID]: DENIED });
      isFirst = false;
      return first.promise;
    });
    await restartApp("user-1");
    await waitFor(() => expect(asked).toHaveBeenCalledTimes(1));
    act(() => __getOpenEpicRegistryForTests().disposeAll());
    first.resolve({ [EPIC_ID]: DENIED });
    await waitFor(async () => expect(await journalKeys()).toEqual([]));
    expect(asked).toHaveBeenCalledTimes(2);
  });
});
