import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type {
  HostListItem,
  HostListResponse,
} from "@traycer/protocol/host/host-status";
import type { SandboxListResponse } from "@traycer/protocol/host/sandbox-control";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { pickableHostOptions } from "@/components/settings/host-scope/host-option-model";
import { useHostOptions } from "@/components/settings/host-scope/use-host-options";

/**
 * A sandbox list whose FIRST read failed leaves every sandbox's control-plane
 * row unread, and the pickers fail closed on that (`hostOptionPickerGroup`),
 * while the directory and the registry both look loaded. It is a failed host
 * list by another name, so `listsFailed` says so and `retryLists` asks for the
 * sandbox list again.
 *
 * Wired through the real `useHostOptions`, with the three list hooks mocked at
 * their boundary, so a regression in the WIRING fails here and not only in the
 * pure predicate (`sandboxSummariesUnread`, covered in
 * `use-host-scope-status.test.ts`).
 */

interface QueryStub<Data> {
  readonly data: Data | undefined;
  readonly isError: boolean;
  readonly isPending: boolean;
  readonly isLoading: boolean;
  readonly fetchStatus: "fetching" | "paused" | "idle";
  readonly errorUpdateCount: number;
  readonly refetch: () => void;
}

const SANDBOX_HOST_ID = "sbx-host";

function registryRow(kind: "personal" | "sandbox"): HostListItem {
  return {
    hostId: SANDBOX_HOST_ID,
    displayName: "build-box",
    platform: "linux",
    kind,
    publicKey: "pk",
    createdAt: "2026-01-01T00:00:00Z",
    updatePolicy: "manual",
    status: {
      connectivity: "connectable",
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "1.5.0",
      lastSeenAt: "2026-01-01T00:00:00Z",
    },
    ...(kind === "sandbox"
      ? { sandboxState: "awake", sandboxFrozen: false, profile: "agent" }
      : {}),
  };
}

const queries = vi.hoisted<{
  readonly directoryRefetch: Mock;
  readonly registryRefetch: Mock;
  readonly sandboxRefetch: Mock;
  sandboxList: QueryStub<SandboxListResponse> | null;
  registryList: Omit<QueryStub<HostListResponse>, "refetch"> | null;
  registryHosts: readonly HostListItem[];
}>(() => ({
  directoryRefetch: vi.fn(),
  registryRefetch: vi.fn(),
  sandboxRefetch: vi.fn(),
  sandboxList: null,
  registryList: null,
  registryHosts: [],
}));

vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
}));
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useDerivedEffectiveHostId: () => mockLocalHostEntry.hostId,
}));
vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({
    data: [mockLocalHostEntry],
    isError: false,
    isPending: false,
    isLoading: false,
    fetchStatus: "idle" as const,
    errorUpdateCount: 0,
    refetch: queries.directoryRefetch,
  }),
}));
vi.mock("@/hooks/auth/use-registered-hosts-query", () => ({
  useRegisteredHosts: () => ({
    ...(queries.registryList ?? {
      data: { hosts: queries.registryHosts },
      isError: false,
      isPending: false,
      isLoading: false,
      fetchStatus: "idle" as const,
      errorUpdateCount: 0,
    }),
    refetch: queries.registryRefetch,
  }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", () => ({
  useSandboxList: () => queries.sandboxList,
}));
vi.mock("@/hooks/host/use-remote-sessions-poll-readiness", () => ({
  useRemoteSessionsPollReadiness: () => () => false,
}));
vi.mock("@/hooks/host/use-host-lease", () => ({
  useHostLeases: () => [],
}));
vi.mock("@/hooks/host/use-selection-authority-attached", () => ({
  useSelectionAuthorityAttached: () => true,
}));
const runnerHost = vi.hoisted<{ current: MockRunnerHost | null }>(() => ({
  current: null,
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => runnerHost.current,
}));

function sandboxList(
  data: SandboxListResponse | undefined,
  isError: boolean,
  isLoading: boolean,
): QueryStub<SandboxListResponse> {
  return {
    data,
    isError,
    isPending: data === undefined && !isError,
    isLoading,
    fetchStatus: isLoading ? "fetching" : "idle",
    errorUpdateCount: isError ? 1 : 0,
    refetch: queries.sandboxRefetch,
  };
}

function renderOptions() {
  runnerHost.current = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "http://localhost:5005",
    localHost: {
      hostId: mockLocalHostEntry.hostId,
      websocketUrl: "ws://127.0.0.1:4917/rpc",
      version: "0.0.0-mock",
      pid: 1,
      systemHostName: "test-mac",
      displayName: "test-mac",
      availability: "available",
    },
    hosts: [mockLocalHostEntry],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
    hostManagement: null,
  });
  const queryClient = new QueryClient();
  const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
  return renderHook(() => useHostOptions(), { wrapper });
}

beforeEach(() => {
  queries.registryList = null;
  queries.registryHosts = [registryRow("sandbox")];
  queries.directoryRefetch.mockClear();
  queries.registryRefetch.mockClear();
  queries.sandboxRefetch.mockClear();
});
afterEach(() => {
  cleanup();
  runnerHost.current = null;
});

describe("useHostOptions with a failed sandbox list", () => {
  it("reports the lists failed when the first sandbox read failed, and retryLists asks every list again", () => {
    queries.sandboxList = sandboxList(undefined, true, false);
    const { result } = renderOptions();

    expect(result.current.listsFailed).toBe(true);
    // The sandbox is listed, but its control-plane row is unread.
    const row = result.current.hosts.find((h) => h.hostId === SANDBOX_HOST_ID);
    expect(row?.sandbox?.summary).toBeNull();

    act(() => {
      result.current.retryLists();
    });

    expect(queries.sandboxRefetch).toHaveBeenCalled();
    expect(queries.directoryRefetch).toHaveBeenCalled();
    expect(queries.registryRefetch).toHaveBeenCalled();
  });

  it("does not report a failure while the first sandbox read is still loading", () => {
    queries.sandboxList = sandboxList(undefined, false, false);
    const { result } = renderOptions();

    expect(result.current.listsFailed).toBe(false);
  });

  it("does not report a failure when the sandbox list answered without that host's row, which stays out of the pickers", () => {
    queries.sandboxList = sandboxList({ sandboxes: [] }, false, false);
    const { result } = renderOptions();

    expect(result.current.listsFailed).toBe(false);
    expect(
      pickableHostOptions(result.current.hosts, null).map((h) => h.hostId),
    ).not.toContain(SANDBOX_HOST_ID);
  });

  it("keeps the last good answer through a later failed refetch: no failure to report", () => {
    queries.sandboxList = sandboxList({ sandboxes: [] }, true, false);
    const { result } = renderOptions();

    expect(result.current.listsFailed).toBe(false);
  });
});

describe("useHostOptions while the sandbox list is on its first read", () => {
  const pendingList = (): QueryStub<SandboxListResponse> =>
    sandboxList(undefined, false, true);

  it("is still loading, and its lists unresolved, while a listed sandbox has no summary row yet", () => {
    queries.sandboxList = pendingList();
    const { result } = renderOptions();

    // The directory and registry are answered; only the sandbox row is owed.
    expect(result.current.isLoading).toBe(true);
    expect(result.current.listsResolved).toBe(false);
    expect(result.current.listsFailed).toBe(false);
  });

  it("is not held by a pending sandbox list when no listed host is a sandbox", () => {
    queries.registryHosts = [registryRow("personal")];
    queries.sandboxList = pendingList();
    const { result } = renderOptions();

    expect(result.current.isLoading).toBe(false);
    expect(result.current.listsResolved).toBe(true);
  });

  it("resolves in the same render the list answers, with the sandbox pickable", () => {
    queries.sandboxList = pendingList();
    const { result, rerender } = renderOptions();
    expect(result.current.isLoading).toBe(true);
    expect(
      pickableHostOptions(result.current.hosts, null).map((h) => h.hostId),
    ).not.toContain(SANDBOX_HOST_ID);

    queries.sandboxList = sandboxList(
      {
        sandboxes: [
          sandboxSummaryFixture({
            id: "sbx_1",
            hostId: SANDBOX_HOST_ID,
            burst: false,
          }),
        ],
      },
      false,
      false,
    );
    rerender();

    expect(result.current.isLoading).toBe(false);
    expect(result.current.listsResolved).toBe(true);
    expect(
      pickableHostOptions(result.current.hosts, null).map((h) => h.hostId),
    ).toContain(SANDBOX_HOST_ID);
  });
});

describe("useHostOptions observer retry and fetch activity", () => {
  it("keeps retrying false during a healthy cached refresh with historic errors while reporting fetching", () => {
    queries.registryList = {
      data: { hosts: [registryRow("personal")] },
      isError: false,
      isPending: false,
      isLoading: false,
      fetchStatus: "fetching",
      errorUpdateCount: 2,
    };
    queries.sandboxList = sandboxList({ sandboxes: [] }, false, false);
    const { result } = renderOptions();

    expect(result.current.listSources.registry).toMatchObject({
      hasData: true,
      isError: false,
      fetching: true,
      retrying: false,
      errorCount: 2,
    });
  });

  it("reports retrying true for a genuine no-data retry with prior failures, false when paused, and skips in-flight siblings on retryLists", () => {
    queries.registryList = {
      data: undefined,
      isError: false,
      isPending: true,
      isLoading: true,
      fetchStatus: "fetching",
      errorUpdateCount: 1,
    };
    queries.sandboxList = sandboxList({ sandboxes: [] }, false, false);
    const { result, rerender } = renderOptions();

    expect(result.current.listSources.registry).toMatchObject({
      hasData: false,
      isPending: true,
      fetching: true,
      retrying: true,
      errorCount: 1,
    });

    act(() => {
      result.current.retryLists();
    });
    expect(queries.directoryRefetch).toHaveBeenCalledTimes(1);
    expect(queries.sandboxRefetch).toHaveBeenCalledTimes(1);
    expect(queries.registryRefetch).not.toHaveBeenCalled();

    queries.registryList = {
      data: undefined,
      isError: false,
      isPending: true,
      isLoading: false,
      fetchStatus: "paused",
      errorUpdateCount: 1,
    };
    rerender();

    expect(result.current.listSources.registry.retrying).toBe(false);
    expect(result.current.listSources.registry.fetching).toBe(false);
  });
});
