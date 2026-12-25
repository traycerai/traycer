/**
 * A task delete whose press's sign-in ended: what it keeps, what it reconciles
 * and who it tells. Ending the sign-in leaves the page open to the same
 * account (its notice shows) or to another one (its notice is hidden).
 *
 * Real: the hook, `useHostMutation`'s request boundary, the write press and
 * its notice, the worktree cleanup and its stream opener. Faked at their
 * boundaries: the hosts (one client per host id, each request held until the
 * test answers it), the sign-in, the one-shot stream dial, sonner and the
 * reportable toasts.
 */
import { createElement, type ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import {
  QueryClient,
  QueryClientProvider,
  onlineManager,
} from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { HostRequestAbortedError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { BatchDeleteResponse } from "@traycer/protocol/host/epic/unary-schemas";
import { hostQueryKeys } from "@/lib/query-keys";
import {
  createEndablePressBinding,
  type EndablePressBinding,
} from "@/hooks/epic/__tests__/endable-press-binding";

interface HeldRequest {
  readonly hostId: string;
  readonly ids: readonly string[];
  readonly resolve: (response: BatchDeleteResponse) => void;
  readonly reject: (error: Error) => void;
}

const mocks = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastWarning: vi.fn(),
  toastError: vi.fn(),
  toastMessage: vi.fn(),
  toastFromHostError: vi.fn(),
  reportableWarningToast:
    vi.fn<
      typeof import("@/lib/reportable-error-toast").reportableWarningToast
    >(),
  reportableErrorToast: vi.fn(),
  toastHostUnknownOutcome: vi.fn(),
  publishDeletedEpicNotification: vi.fn(),
  openOneShotStreamTransport: vi.fn(),
}));

const hosts = vi.hoisted(() => {
  const state: { held: HeldRequest[] } = { held: [] };
  const clientFor = (hostId: string) => ({
    getActiveHostId: (): string => hostId,
    getRequestContextUserId: (): string => "user-1",
    getRequestContext: () => ({ credentials: "token-a" }),
    // A delete carries its retry key, so each leg is sent keyed.
    requestWithOptions: (
      _method: string,
      params: { readonly ids: readonly string[] },
    ): Promise<BatchDeleteResponse> =>
      new Promise((resolve, reject) => {
        state.held.push({ hostId, ids: params.ids, resolve, reject });
      }),
  });
  return { state, clientFor };
});

const bound = vi.hoisted((): { auth: EndablePressBinding["auth"] | null } => ({
  auth: null,
}));

vi.mock("sonner", () => ({
  toast: {
    message: mocks.toastMessage,
    success: mocks.toastSuccess,
    warning: mocks.toastWarning,
    error: mocks.toastError,
    dismiss: () => undefined,
    getToasts: () => [],
  },
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => hosts.clientFor("computer-1"),
  useHostDirectory: () => ({ findById: () => ({ hostId: "computer-1" }) }),
  useHostBinding: () => ({
    hostId: null,
    hostClient: { createRequesterForHostId: hosts.clientFor },
  }),
}));
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => ({
    hostId: null,
    hostClient: { createRequesterForHostId: hosts.clientFor },
    auth: bound.auth,
  }),
}));
vi.mock("@/lib/host/local-host-id-snapshot", () => ({
  readLocalHostIdSnapshot: () => "computer-1",
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => () => Promise.resolve(),
  useRouterState: (options: {
    readonly select: (state: {
      readonly location: { readonly pathname: string };
    }) => unknown;
  }) => options.select({ location: { pathname: "/epics" } }),
}));
vi.mock("@/lib/host/one-shot-stream-transport", () => ({
  openOneShotStreamTransport: mocks.openOneShotStreamTransport,
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({
    authnBaseUrl: "https://authn.invalid",
    hostTokens: {},
  }),
}));
vi.mock("@/lib/host-error-toast", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host-error-toast")>()),
  toastFromHostError: mocks.toastFromHostError,
  toastHostUnknownOutcome: mocks.toastHostUnknownOutcome,
}));
vi.mock("@/lib/reportable-error-toast", () => ({
  reportableWarningToast: mocks.reportableWarningToast,
  reportableErrorToast: mocks.reportableErrorToast,
}));
vi.mock("@/lib/epics/deleted-epic-events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/epics/deleted-epic-events")>()),
  publishDeletedEpicNotification: mocks.publishDeletedEpicNotification,
}));

import {
  useEpicBatchDelete,
  type BatchDeleteEpicVariables,
} from "@/hooks/epic/use-epic-batch-delete-mutation";
import { useAuthStore } from "@/stores/auth/auth-store";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";

const ENDED_CLEANUP_REASON = "The sign-in ended before the deletion was sent.";

const MIXED_HISTORY: BatchDeleteEpicVariables = {
  ids: ["local-1", "cloud-1"],
  isLocalHomedNow: () => false,
  boundUserId: "user-1",
  history: {
    acceptedPeerId: "computer-1",
    listPeerId: POOL_HOST_ID,
    acceptedRows: new Map([
      ["local-1", { home: "local", listedByPeerId: "computer-1" }],
      ["cloud-1", { home: "cloud", listedByPeerId: POOL_HOST_ID }],
    ]),
  },
  worktreeCleanup: null,
};

const SINGLE_WITH_CLEANUP: BatchDeleteEpicVariables = {
  ids: ["task-1"],
  isLocalHomedNow: () => false,
  boundUserId: "user-1",
  worktreeCleanup: {
    candidates: [{ worktreePath: "/wt/a", ownerEpicIds: ["task-1"] }],
  },
};

const SINGLE: BatchDeleteEpicVariables = {
  ...SINGLE_WITH_CLEANUP,
  worktreeCleanup: null,
};

function abortedAfterDispatch(): HostRequestAbortedError {
  return new HostRequestAbortedError({
    message: "aborted",
    requestId: "abort-1",
    method: "epic.batchDelete",
    mayHaveDispatched: true,
  });
}

function press(variables: BatchDeleteEpicVariables) {
  const held = createEndablePressBinding();
  bound.auth = held.auth;
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const invalidate = vi.spyOn(queryClient, "invalidateQueries");
  const { result } = renderHook(() => useEpicBatchDelete(), {
    wrapper: (props: { readonly children: ReactNode }) =>
      createElement(
        QueryClientProvider,
        { client: queryClient },
        props.children,
      ),
  });
  const settled = result.current.mutateAsync(variables).then(
    () => null,
    (error: unknown) => error,
  );
  return { held, queryClient, invalidate, settled };
}

function invalidatedHosts(pressed: {
  readonly invalidate: MockInstance<QueryClient["invalidateQueries"]>;
}) {
  return pressed.invalidate.mock.calls.map((call) => call[0]?.queryKey);
}

beforeEach(() => {
  hosts.state.held.length = 0;
  for (const mock of Object.values(mocks)) mock.mockClear();
  mountTestSelectionAuthority({
    hosts: [
      {
        hostId: "computer-1",
        kind: "remote",
        teamOwned: false,
        route: "relay",
      },
    ],
    readyComputers: ["computer-1"],
    pool: "disabled",
  });
});

afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  bound.auth = null;
  useAuthStore.getState().setSignedOut();
});

function outcomeToasts(): number {
  return (
    mocks.toastSuccess.mock.calls.length +
    mocks.toastWarning.mock.calls.length +
    mocks.toastError.mock.calls.length +
    mocks.reportableWarningToast.mock.calls.length +
    mocks.reportableErrorToast.mock.calls.length
  );
}

describe("a History delete over a computer and the pool whose sign-in ended between its legs", () => {
  it.each([
    {
      name: "tells both where its notice shows",
      end: (held: EndablePressBinding) => held.endOnSameAccount(),
      outcomeToasts: 1,
      unknownToasts: 1,
    },
    {
      name: "tells neither where its notice is hidden",
      end: (held: EndablePressBinding) => held.endOnAnotherAccount(),
      outcomeToasts: 0,
      unknownToasts: 0,
    },
  ])(
    "keeps the computer leg's deletions, records the pool leg as unknown, and $name",
    async (scenario) => {
      const pressed = press(MIXED_HISTORY);
      await waitFor(() => expect(hosts.state.held).toHaveLength(2));
      const computer = hosts.state.held.find(
        (leg) => leg.hostId === "computer-1",
      );
      const pool = hosts.state.held.find((leg) => leg.hostId === POOL_HOST_ID);
      if (computer === undefined || pool === undefined) throw new Error("legs");

      act(() => scenario.end(pressed.held));
      computer.resolve({
        results: [{ taskId: "local-1", success: true, home: "local" }],
      });
      pool.reject(abortedAfterDispatch());
      await pressed.settled;

      expect(mocks.publishDeletedEpicNotification).toHaveBeenCalledWith(
        expect.objectContaining({ epicIds: ["local-1"] }),
      );
      expect(invalidatedHosts(pressed)).toContainEqual(
        hostQueryKeys.scope(POOL_HOST_ID),
      );
      expect(outcomeToasts()).toBe(scenario.outcomeToasts);
      expect(mocks.toastHostUnknownOutcome).toHaveBeenCalledTimes(
        scenario.unknownToasts,
      );
    },
  );

  it("judges each leg by what it sent: the pool's answer stands and the computer leg cancelled before it was sent fails as not sent", async () => {
    const pressed = press(MIXED_HISTORY);
    await waitFor(() => expect(hosts.state.held).toHaveLength(2));
    const computer = hosts.state.held.find(
      (leg) => leg.hostId === "computer-1",
    );
    const pool = hosts.state.held.find((leg) => leg.hostId === POOL_HOST_ID);
    if (computer === undefined || pool === undefined) throw new Error("legs");

    act(() => pressed.held.endOnSameAccount());
    pool.resolve({
      results: [{ taskId: "cloud-1", success: true, home: "cloud" }],
    });
    computer.reject(
      new HostRequestAbortedError({
        message: "Remote unary was aborted before it was sent",
        requestId: "abort-presend",
        method: "epic.batchDelete",
        mayHaveDispatched: false,
      }),
    );
    await pressed.settled;

    expect(mocks.publishDeletedEpicNotification).toHaveBeenCalledWith(
      expect.objectContaining({ epicIds: ["cloud-1"] }),
    );
    expect(mocks.reportableWarningToast).toHaveBeenCalledTimes(1);
    expect(mocks.reportableWarningToast.mock.calls[0]?.[0]).toBe(
      "Deleted 1 of 2 tasks",
    );
    expect(
      mocks.reportableWarningToast.mock.calls[0]?.[1]?.description,
    ).toContain("sign-in ended before it was sent");
    expect(mocks.toastHostUnknownOutcome).not.toHaveBeenCalled();
  });

  it("fails each task of a leg refused before it was sent as not sent, with the reason", async () => {
    const held = createEndablePressBinding();
    bound.auth = held.auth;
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const { result } = renderHook(() => useEpicBatchDelete(), {
      wrapper: (props: { readonly children: ReactNode }) =>
        createElement(
          QueryClientProvider,
          { client: queryClient },
          props.children,
        ),
    });
    onlineManager.setOnline(false);
    const settled = result.current.mutateAsync(MIXED_HISTORY).then(
      () => null,
      (error: unknown) => error,
    );
    await waitFor(() =>
      expect(queryClient.getMutationCache().getAll()[0]?.state.isPaused).toBe(
        true,
      ),
    );
    act(() => held.endOnSameAccount());
    onlineManager.setOnline(true);
    await settled;

    expect(hosts.state.held).toEqual([]);
    expect(mocks.reportableErrorToast).toHaveBeenCalledTimes(1);
    expect(mocks.reportableErrorToast.mock.calls[0]?.[1]).toEqual({
      description:
        "They were not deleted because the sign-in ended before they were sent. Choose them again to delete them.",
    });
  });
});

describe("a delete to one computer whose sign-in ended after it may have been sent", () => {
  it.each([
    {
      name: "tells the unknown outcome where its notice shows",
      end: (held: EndablePressBinding) => held.endOnSameAccount(),
      unknownToasts: 1,
    },
    {
      name: "says nothing where its notice is hidden",
      end: (held: EndablePressBinding) => held.endOnAnotherAccount(),
      unknownToasts: 0,
    },
  ])("reconciles the computer and $name", async (scenario) => {
    const pressed = press(SINGLE);
    await waitFor(() => expect(hosts.state.held).toHaveLength(1));

    act(() => scenario.end(pressed.held));
    hosts.state.held[0]?.reject(abortedAfterDispatch());
    await pressed.settled;

    expect(invalidatedHosts(pressed)).toContainEqual(
      hostQueryKeys.scope("computer-1"),
    );
    expect(mocks.toastHostUnknownOutcome).toHaveBeenCalledTimes(
      scenario.unknownToasts,
    );
    expect(mocks.toastFromHostError).not.toHaveBeenCalled();
    expect(outcomeToasts()).toBe(0);
  });

  it.each([
    {
      name: "says its failure where its notice shows",
      end: (held: EndablePressBinding) => held.endOnSameAccount(),
      said: 1,
    },
    {
      name: "says nothing where its notice is hidden",
      end: (held: EndablePressBinding) => held.endOnAnotherAccount(),
      said: 0,
    },
  ])(
    "that was never sent $name, and still refreshes the lists",
    async (scenario) => {
      const held = createEndablePressBinding();
      bound.auth = held.auth;
      const queryClient = new QueryClient({
        defaultOptions: {
          queries: { retry: false },
          mutations: { retry: false },
        },
      });
      const invalidate = vi.spyOn(queryClient, "invalidateQueries");
      const { result } = renderHook(() => useEpicBatchDelete(), {
        wrapper: (props: { readonly children: ReactNode }) =>
          createElement(
            QueryClientProvider,
            { client: queryClient },
            props.children,
          ),
      });
      onlineManager.setOnline(false);
      const settled = result.current.mutateAsync(SINGLE).then(
        () => null,
        (error: unknown) => error,
      );
      await waitFor(() =>
        expect(queryClient.getMutationCache().getAll()[0]?.state.isPaused).toBe(
          true,
        ),
      );
      act(() => scenario.end(held));
      onlineManager.setOnline(true);
      await settled;

      expect(hosts.state.held).toEqual([]);
      expect(mocks.toastFromHostError).toHaveBeenCalledTimes(scenario.said);
      expect(invalidate).toHaveBeenCalledWith({
        queryKey: hostQueryKeys.scope("computer-1"),
      });
    },
  );
});

describe("a delete with approved worktrees whose sign-in ended before its cleanup", () => {
  it.each([
    {
      name: "says the removal was not sent where its notice shows",
      end: (held: EndablePressBinding) => held.endOnSameAccount(),
      said: true,
    },
    {
      name: "says nothing where its notice is hidden",
      end: (held: EndablePressBinding) => held.endOnAnotherAccount(),
      said: false,
    },
  ])("opens nothing and $name", async (scenario) => {
    const pressed = press(SINGLE_WITH_CLEANUP);
    await waitFor(() => expect(hosts.state.held).toHaveLength(1));

    act(() => scenario.end(pressed.held));
    hosts.state.held[0]?.resolve({
      results: [{ taskId: "task-1", success: true, home: "cloud" }],
    });
    await pressed.settled;
    await waitFor(() =>
      expect(invalidatedHosts(pressed)).toContainEqual(
        hostQueryKeys.methodScope("computer-1", "worktree.listAllForHost"),
      ),
    );

    expect(mocks.openOneShotStreamTransport).not.toHaveBeenCalled();
    if (scenario.said) {
      expect(mocks.reportableWarningToast).toHaveBeenCalledTimes(1);
      expect(mocks.reportableWarningToast.mock.calls[0]?.[1]).toEqual({
        description: `/wt/a: ${ENDED_CLEANUP_REASON}`,
      });
    } else {
      expect(outcomeToasts()).toBe(0);
    }
  });
});
