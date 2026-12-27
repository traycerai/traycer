/**
 * A task this window is deleting itself, whose session also hears the host's
 * `epicDeleted`. The host cannot tell the deleting window's lanes from any
 * other window's, so the window decides: while its own `epic.batchDelete` for
 * the task is pending, the mutation alone closes the tab and says so; any other
 * deletion signal closes the tab with the deleted-by notice.
 *
 * Real: the access coordinator, `useEpicBatchDelete`, the query client's
 * mutation cache, the pool session controller and runtime, and the status
 * lane's `epicDeleted` path into the session store. Faked at their
 * boundaries: the host (a client whose `epic.batchDelete` promise the test
 * settles), the router's navigate, and `sonner`.
 */
import { createElement, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { epicStatusSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/status-subscribe";
import type { BatchDeleteResponse } from "@traycer/protocol/host/epic/unary-schemas";
import { RetryableTransportError } from "@traycer-clients/shared/host-transport/host-messenger";
import { EpicAccessCoordinator } from "@/providers/epic-access-coordinator";
import {
  readPendingDeleteEpicIds,
  useEpicBatchDelete,
  type BatchDeleteEpicVariables,
} from "@/hooks/epic/use-epic-batch-delete-mutation";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import {
  defaultTestEpicSessionEnvironment,
  installTestEpicSessionEnvironment,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import {
  assertPoolTaskLanes,
  poolStateLaneSnapshot,
  poolStatusLaneSnapshot,
  type CapturedPoolTaskSession,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import { mountPoolTab } from "@/lib/registries/test-support/pool-task-tab-fixture";
import { __resetEpicParkingForTests } from "@/lib/epics/epic-parking";
import { resetFakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import { LANDING_ROUTE } from "@/lib/routes";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useTabsStore } from "@/stores/tabs/store";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";

const EPIC_ID = "epic-own-delete";
const TAB_ID = "tab-own-delete";
const TAB_NAME = "Synthetic task";
const TAB = { epicId: EPIC_ID, tabId: TAB_ID, tabName: TAB_NAME };
const EPOCH = "own-delete-epoch-1";
const DELETER = "Alice";
const DELETED_TOAST = `Task "${TAB_NAME}" was deleted`;
const ACCESS_TOAST_OPTIONS = { id: `epic-access:${EPIC_ID}`, cancel: null };

type ToastFn = (
  message: ReactNode,
  options: object | undefined,
) => string | number;

const mocks = vi.hoisted(() => ({
  toastInfo: vi.fn<ToastFn>(),
  toastMessage: vi.fn<ToastFn>(),
  toastSuccess: vi.fn<ToastFn>(),
  toastWarning: vi.fn<ToastFn>(),
  toastError: vi.fn<ToastFn>(),
  toastDismiss: vi.fn<(id: string | number | undefined) => string | number>(),
  navigate: vi.fn<(destination: unknown) => Promise<void>>(),
}));

interface HeldHostRequest {
  readonly resolve: (response: BatchDeleteResponse) => void;
  readonly reject: (error: Error) => void;
}

const host = vi.hoisted(() => {
  const state: {
    requests: {
      resolve: (response: BatchDeleteResponse) => void;
      reject: (error: Error) => void;
    }[];
  } = { requests: [] };
  const client = {
    getActiveHostId: (): string | null => "host-1",
    getRequestContextUserId: (): string | null => "user-1",
    // A Task delete always carries a retry key: the keyed entry point.
    requestWithOptions: (): Promise<BatchDeleteResponse> =>
      new Promise<BatchDeleteResponse>((resolve, reject) => {
        state.requests.push({ resolve, reject });
      }),
  };
  return { state, client };
});

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), {
    info: mocks.toastInfo,
    message: mocks.toastMessage,
    success: mocks.toastSuccess,
    warning: mocks.toastWarning,
    error: mocks.toastError,
    dismiss: mocks.toastDismiss,
    getToasts: () => [],
  }),
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => host.client,
}));

vi.mock("@/lib/host/use-worktree-delete-stream-transport", () => ({
  useWorktreeDeleteStreamTransportFactory: () => () => () => null,
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => mocks.navigate,
  useRouterState: (options: {
    readonly select: (state: {
      readonly location: { readonly pathname: string };
    }) => unknown;
  }) =>
    options.select({
      location: { pathname: `/epics/${EPIC_ID}/${TAB_ID}` },
    }),
}));

const DELETE_BUTTON = "delete the task";

function DeleteTaskButton(): ReactNode {
  const batchDelete = useEpicBatchDelete();
  const variables: BatchDeleteEpicVariables = {
    ids: [EPIC_ID],
    isLocalHomedNow: () => false,
    boundUserId: "user-1",
    worktreeCleanup: null,
  };
  return createElement(
    "button",
    { type: "button", onClick: () => batchDelete.mutate(variables) },
    DELETE_BUTTON,
  );
}

function treeFor(queryClient: QueryClient): ReactElement {
  return createElement(
    QueryClientProvider,
    { client: queryClient },
    createElement(EpicAccessCoordinator),
    createElement(DeleteTaskButton),
  );
}

function newQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

function hostRequest(index: number): HeldHostRequest {
  const request = host.state.requests.at(index);
  if (request === undefined) throw new Error("expected a held host request");
  return request;
}

const DELETED: BatchDeleteResponse = {
  results: [{ taskId: EPIC_ID, success: true, home: "cloud" }],
};
const REFUSED: BatchDeleteResponse = {
  results: [
    {
      taskId: EPIC_ID,
      success: false,
      errorMessage: "The host refused the delete.",
    },
  ],
};

/** The status lane hears the host's `epicDeleted` for the task. */
function hearEpicDeleted(
  session: CapturedPoolTaskSession | undefined,
  deletedBy: string,
): void {
  assertPoolTaskLanes(session, "expected the pool lanes");
  const frame = epicStatusSubscribeServerFrameSchemaV11.parse({
    kind: "epicDeleted",
    hasBinaryPayload: false,
    authorityEpoch: EPOCH,
    attribution: {
      deletedByDisplayName: deletedBy,
      deletedByTraycerUserId: `user-${deletedBy.toLowerCase()}`,
    },
  });
  if (frame.kind !== "epicDeleted") throw new Error("expected a deletion");
  act(() => {
    session.status.onTransition(frame, true);
  });
}

function seedLanes(session: CapturedPoolTaskSession | undefined): void {
  assertPoolTaskLanes(session, "expected the pool lanes being opened");
  act(() => {
    session.status.onConnectionStatus("open", null, null, null);
    session.state.onConnectionStatus("open", null, null, null);
    session.status.onSnapshot(poolStatusLaneSnapshot(EPOCH), true);
    session.state.onSnapshot(poolStateLaneSnapshot(EPOCH, TAB_NAME));
  });
}

describe("a task this window is deleting, whose session hears epicDeleted", () => {
  let queryClient: QueryClient;
  let previousWorkerFactory: (() => RuntimeWorkerLike) | null = null;

  beforeEach(() => {
    window.localStorage.clear();
    for (const fn of Object.values(mocks)) fn.mockReset();
    mocks.navigate.mockResolvedValue(undefined);
    host.state.requests.length = 0;
    useAuthStore.getState().setSignedIn(
      {
        userId: "user-1",
        userName: "Test User",
        email: "test@example.com",
        avatarUrl: null,
      },
      { userId: "user-1", username: "test-user" },
      [],
    );
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    __getOpenEpicRegistryForTests().disposeAll();
    __resetEpicParkingForTests();
    resetFakeDurableStreamTransports();
    installTestEpicSessionEnvironment(defaultTestEpicSessionEnvironment());
    previousWorkerFactory = getEpicRuntimeWorkerFactoryOverride();
    queryClient = newQueryClient();
  });

  afterEach(() => {
    cleanup();
    __getOpenEpicRegistryForTests().disposeAll();
    useAuthStore.getState().setSignedOut();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    __resetEpicParkingForTests();
    __setEpicRuntimeWorkerFactoryForTests(previousWorkerFactory);
    vi.restoreAllMocks();
  });

  /** The task's tab open and seeded in this window; returns its pool session. */
  async function openSeededTab(): Promise<CapturedPoolTaskSession | undefined> {
    const { spy } = mountPoolTab(TAB, treeFor(queryClient));
    await waitFor(() => expect(spy.sessions).toHaveLength(1));
    const session = spy.sessions.at(0);
    seedLanes(session);
    await waitFor(() =>
      expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).not.toBeNull(),
    );
    return session;
  }

  /** This window's `epic.batchDelete` sent to the host and not yet answered. */
  async function startOwnDelete(): Promise<void> {
    fireEvent.click(screen.getByRole("button", { name: DELETE_BUTTON }));
    await waitFor(() => expect(host.state.requests).toHaveLength(1));
    expect(readPendingDeleteEpicIds(queryClient).has(EPIC_ID)).toBe(true);
  }

  async function answerOwnDelete(
    answer: (request: HeldHostRequest) => void,
  ): Promise<void> {
    await act(async () => {
      answer(hostRequest(0));
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(readPendingDeleteEpicIds(queryClient).has(EPIC_ID)).toBe(false),
    );
  }

  const tabIsOpen = (): boolean =>
    useEpicCanvasStore.getState().openTabOrder.includes(TAB_ID);

  it("A: closes it with the delete's own notice and navigation, not the deleted-by notice", async () => {
    const session = await openSeededTab();
    await startOwnDelete();

    hearEpicDeleted(session, DELETER);
    await answerOwnDelete((request) => request.resolve(DELETED));
    await waitFor(() => expect(mocks.toastSuccess).toHaveBeenCalled());
    await waitFor(() => expect(tabIsOpen()).toBe(false));

    expect(mocks.toastSuccess).toHaveBeenCalledExactlyOnceWith(
      `Task "${TAB_NAME}" was deleted`,
    );
    expect(mocks.toastInfo).not.toHaveBeenCalled();
    expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith(LANDING_ROUTE);
  });

  it("A2: also when the opening of a chat says first that the task is deleted", async () => {
    await openSeededTab();
    await startOwnDelete();

    act(() => {
      __getOpenEpicRegistryForTests()
        .peek(EPIC_ID)
        ?.store.setState({ aheadTakenBack: "deleted" });
    });
    await act(() => Promise.resolve());
    expect(tabIsOpen()).toBe(true);
    await answerOwnDelete((request) => request.resolve(DELETED));
    await waitFor(() => expect(tabIsOpen()).toBe(false));

    expect(mocks.toastSuccess).toHaveBeenCalledExactlyOnceWith(
      `Task "${TAB_NAME}" was deleted`,
    );
    expect(mocks.toastInfo).not.toHaveBeenCalled();
    expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith(LANDING_ROUTE);
  });

  it("B: a delete the host refused leaves the tab to a later deletion by someone else, which closes it with their name", async () => {
    const session = await openSeededTab();
    await startOwnDelete();

    await answerOwnDelete((request) => request.resolve(REFUSED));
    expect(tabIsOpen()).toBe(true);
    hearEpicDeleted(session, "Bob");
    await waitFor(() => expect(tabIsOpen()).toBe(false));

    expect(mocks.toastInfo).toHaveBeenCalledExactlyOnceWith(
      `${DELETED_TOAST} by Bob`,
      ACCESS_TOAST_OPTIONS,
    );
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
  });

  it("C: a deletion heard while this window's delete was pending is not lost when that delete fails", async () => {
    const session = await openSeededTab();
    await startOwnDelete();

    hearEpicDeleted(session, DELETER);
    await answerOwnDelete((request) =>
      request.reject(
        new RetryableTransportError({
          replaySafetyFromKey: false,
          code: "RPC_ERROR",
          message: "Remote session is not ready",
          requestId: "request-1",
          method: "epic.batchDelete",
          fatalDetails: null,
        }),
      ),
    );
    await waitFor(() => expect(tabIsOpen()).toBe(false));

    expect(mocks.toastInfo).toHaveBeenCalledExactlyOnceWith(
      `${DELETED_TOAST} by ${DELETER}`,
      ACCESS_TOAST_OPTIONS,
    );
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
  });

  it("D: with no delete of this window pending, a deletion closes the tab with the deleted-by notice and returns to landing", async () => {
    const session = await openSeededTab();

    hearEpicDeleted(session, DELETER);
    await waitFor(() => expect(tabIsOpen()).toBe(false));

    expect(mocks.toastInfo).toHaveBeenCalledExactlyOnceWith(
      `${DELETED_TOAST} by ${DELETER}`,
      ACCESS_TOAST_OPTIONS,
    );
    expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith({
      ...LANDING_ROUTE,
      replace: true,
    });
  });

  it("E: a re-subscribed status lane whose snapshot says deleted and carries no role closes the tab as deleted by name, not as lost access", async () => {
    const session = await openSeededTab();
    assertPoolTaskLanes(session, "expected the pool lanes");
    const snapshot = epicStatusSubscribeServerFrameSchemaV11.parse({
      kind: "snapshot",
      hasBinaryPayload: false,
      authorityEpoch: EPOCH,
      securityEpoch: 1,
      permissionRole: null,
      cloudSyncStatus: "connected",
      dirty: false,
      migration: null,
      deletion: {
        state: "deleted",
        attribution: {
          deletedByDisplayName: DELETER,
          deletedByTraycerUserId: "user-alice",
        },
      },
    });
    if (snapshot.kind !== "snapshot") throw new Error("expected a snapshot");

    act(() => {
      session.status.onSnapshot(snapshot, true);
    });
    await waitFor(() => expect(tabIsOpen()).toBe(false));

    expect(mocks.toastInfo).toHaveBeenCalledExactlyOnceWith(
      `${DELETED_TOAST} by ${DELETER}`,
      ACCESS_TOAST_OPTIONS,
    );
    for (const toast of Object.values(mocks)) {
      for (const [message] of toast.mock.calls) {
        expect(String(message)).not.toContain("no longer have access");
      }
    }
  });
});
