import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { EnvironmentHostRecordV13 } from "@traycer/protocol/host/environment/contracts";
import type { EpicMoveSourceFactsResponse } from "@traycer/protocol/host/epic/task-move";

const harness = vi.hoisted(() => ({
  request: vi.fn(),
  offline: false,
  supports: new Map<string, boolean | undefined>(),
}));

vi.mock("@/lib/host", () => ({ useHostBinding: () => null }));
vi.mock("@/lib/host/binding-host-client", () => ({
  resolveNamedHostClient: () => ({ request: harness.request }),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => "user-me",
}));
vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({
    data: [
      {
        hostId: "host-laptop",
        label: "MacBook Pro",
        kind: "local",
        transportDialability: harness.offline ? "not-dialable" : "dialable",
      },
    ],
  }),
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  readHostMethodSupport: (hostId: string) => harness.supports.get(hostId),
}));

const { useTaskMoveSourceComputers, useTaskMoveTargetComputers } =
  await import("../use-task-move-computers");

const FACTS: EpicMoveSourceFactsResponse = {
  truncated: false,
  chats: [],
  folders: [],
};

let queryClient: QueryClient;

function wrapper(props: { readonly children: ReactNode }): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
}

async function settleQueries(): Promise<void> {
  await act(async () => {
    await queryClient.refetchQueries();
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  harness.request.mockReset();
  harness.offline = false;
  harness.supports.clear();
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.useRealTimers();
});

describe("useTaskMoveSourceComputers", () => {
  it("names a computer without the method as outdated, without asking it", async () => {
    harness.supports.set("host-laptop", false);
    const view = renderHook(
      () => useTaskMoveSourceComputers("task-1", ["host-laptop"]),
      { wrapper },
    );
    await settleQueries();
    view.rerender();
    expect(view.result.current.sources).toEqual([
      { hostId: "host-laptop", label: "MacBook Pro", state: "outdated" },
    ]);
    expect(harness.request).not.toHaveBeenCalled();
  });

  it("names a computer whose request is refused as unserved as outdated", async () => {
    harness.request.mockRejectedValue(
      new HostRpcError({
        code: "E_HOST_UNSUPPORTED",
        requestId: "",
        method: "epic.move.sourceFacts",
        message: "no such method",
        fatalDetails: null,
      }),
    );
    const view = renderHook(
      () => useTaskMoveSourceComputers("task-1", ["host-laptop"]),
      { wrapper },
    );
    await settleQueries();
    view.rerender();
    expect(view.result.current.sources[0]?.state).toBe("outdated");
  });

  it("follows directory evidence after a failed local RPC even as the computer stops and starts", async () => {
    harness.request.mockRejectedValue(
      new HostRpcError({
        code: "RPC_ERROR",
        requestId: "",
        method: "epic.move.sourceFacts",
        message: "unavailable",
        fatalDetails: null,
      }),
    );
    const view = renderHook(
      () => useTaskMoveSourceComputers("task-1", ["host-laptop"]),
      { wrapper },
    );
    await settleQueries();
    view.rerender();
    expect(view.result.current.sources[0]?.state).toBe("error");
    harness.offline = true;
    view.rerender();
    expect(view.result.current.sources[0]?.state).toBe("off");
    harness.offline = false;
    view.rerender();
    expect(view.result.current.sources[0]?.state).toBe("error");
  });

  it("treats two missed asks as an incomplete check, and keeps an answer as ok", async () => {
    harness.request.mockReturnValue(new Promise(() => undefined));
    const silent = renderHook(
      () => useTaskMoveSourceComputers("task-1", ["host-laptop"]),
      { wrapper },
    );
    await vi.advanceTimersByTimeAsync(10_500);
    expect(silent.result.current.sources[0]?.state).toBe("checking");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(silent.result.current.sources[0]?.state).toBe("error");
    expect(harness.request).toHaveBeenCalledTimes(2);

    silent.unmount();
    queryClient.clear();
    harness.request.mockReset();
    harness.request.mockResolvedValueOnce(FACTS);
    const answering = renderHook(
      () => useTaskMoveSourceComputers("task-1", ["host-laptop"]),
      { wrapper },
    );
    await settleQueries();
    answering.rerender();
    expect(answering.result.current.sources[0]).toEqual({
      hostId: "host-laptop",
      label: "MacBook Pro",
      state: "ok",
      facts: FACTS,
    });
  });

  it("asks a computer again after the first timeout", async () => {
    harness.request
      .mockReturnValueOnce(new Promise(() => undefined))
      .mockResolvedValueOnce(FACTS);
    const view = renderHook(
      () => useTaskMoveSourceComputers("task-1", ["host-laptop"]),
      { wrapper },
    );
    await vi.advanceTimersByTimeAsync(10_500);
    expect(view.result.current.sources[0]?.state).toBe("ok");
  });

  it.each([true, false])(
    "uses offline evidence when a computer fails twice (offline %s)",
    async (offline) => {
      harness.offline = offline;
      harness.request.mockRejectedValue(new Error("boom"));
      const view = renderHook(
        () => useTaskMoveSourceComputers("task-1", ["host-laptop"]),
        { wrapper },
      );
      await settleQueries();
      view.rerender();
      expect(view.result.current.sources).toEqual([
        {
          hostId: "host-laptop",
          label: "MacBook Pro",
          state: offline ? "off" : "error",
        },
      ]);
      expect(harness.request).toHaveBeenCalledTimes(2);
    },
  );
});

describe("useTaskMoveTargetComputers", () => {
  const BOX: EnvironmentHostRecordV13 = {
    hostId: "host-box",
    hostLabel: "build-box-01",
    hostPlatform: null,
    enrolledByUserId: null,
    kind: "personal",
    boundAt: null,
    reachable: true,
    lastReportedAt: null,
    applied: [],
    hasLocalRow: null,
    sandboxState: null,
  };

  it("reads the accounts of each computer that is on; a read that times out is unknown", async () => {
    harness.request.mockImplementation((method: string) =>
      method === "providers.list"
        ? Promise.resolve({
            providers: [
              { providerId: "claude", profiles: [{}] },
              { providerId: "codex", profiles: [] },
            ],
          })
        : Promise.resolve({ mappings: [] }),
    );
    const view = renderHook(() => useTaskMoveTargetComputers([BOX]), {
      wrapper,
    });
    await settleQueries();
    view.rerender();
    expect(view.result.current[0]?.providerIds).toEqual(new Set(["claude"]));

    view.unmount();
    queryClient.clear();
    harness.request.mockReturnValue(new Promise(() => undefined));
    const silent = renderHook(() => useTaskMoveTargetComputers([BOX]), {
      wrapper,
    });
    await vi.advanceTimersByTimeAsync(10_500);
    expect(silent.result.current[0]?.providerIds).toBeNull();
  });

  it("lists a computer that is off as off and asks it nothing", async () => {
    const view = renderHook(
      () => useTaskMoveTargetComputers([{ ...BOX, reachable: false }]),
      { wrapper },
    );
    await settleQueries();
    expect(view.result.current[0]).toMatchObject({
      hostId: "host-box",
      off: true,
      providerIds: null,
      sandboxState: null,
    });
    expect(harness.request).not.toHaveBeenCalled();
  });

  it("maps a suspended sandbox lifecycle state onto its target computer", () => {
    const sandbox: EnvironmentHostRecordV13 = {
      ...BOX,
      hostId: "host-sandbox",
      kind: "sandbox",
      sandboxState: "suspended",
    };
    const view = renderHook(() => useTaskMoveTargetComputers([sandbox]), {
      wrapper,
    });
    expect(view.result.current[0]).toMatchObject({
      sandbox: true,
      sandboxState: "suspended",
    });
    expect(harness.request).not.toHaveBeenCalled();
  });

  it("does not ask a stopped sandbox for providers even when it is reachable", () => {
    const stopped: EnvironmentHostRecordV13 = {
      ...BOX,
      hostId: "host-stopped",
      kind: "sandbox",
      sandboxState: "stopped",
    };
    const view = renderHook(() => useTaskMoveTargetComputers([stopped]), {
      wrapper,
    });
    expect(view.result.current[0]).toMatchObject({
      sandboxState: "stopped",
      off: false,
      providerIds: null,
    });
    expect(harness.request).not.toHaveBeenCalled();
  });

  it.each([
    ["personal", BOX.hostId, "Computer"],
    ["personal", "person@example.com", "Computer"],
    ["sandbox", BOX.hostId, "Sandbox"],
    ["sandbox", "person@example.com", "Sandbox"],
    ["personal", "Build workstation", "Build workstation"],
    ["sandbox", "QA sandbox", "QA sandbox"],
  ] as const)(
    "shows a useful name for %s labeled %s",
    (kind, hostLabel, expected) => {
      const view = renderHook(
        () =>
          useTaskMoveTargetComputers([
            { ...BOX, hostLabel, kind, reachable: false },
          ]),
        { wrapper },
      );
      expect(view.result.current[0]?.label).toBe(expected);
    },
  );
});
