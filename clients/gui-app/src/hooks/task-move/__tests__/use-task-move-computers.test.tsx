import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { EnvironmentHostRecordV11 } from "@traycer/protocol/host/environment/contracts";
import type { EpicMoveSourceFactsResponse } from "@traycer/protocol/host/epic/task-move";

const harness = vi.hoisted(() => ({
  request: vi.fn(),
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
    data: [{ hostId: "host-laptop", label: "MacBook Pro" }],
  }),
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  readHostMethodSupport: (hostId: string) => harness.supports.get(hostId),
}));

const { useTaskMoveSourceComputers, useTaskMoveTargetComputers } =
  await import("../use-task-move-computers");

const FACTS: EpicMoveSourceFactsResponse = { chats: [], folders: [] };

let queryClient: QueryClient;

function wrapper(props: { readonly children: ReactNode }): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  queryClient = new QueryClient();
  harness.request.mockReset();
  harness.supports.clear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useTaskMoveSourceComputers", () => {
  it("names a computer without the method as outdated, without asking it", async () => {
    harness.supports.set("host-laptop", false);
    const view = renderHook(
      () => useTaskMoveSourceComputers("task-1", ["host-laptop"]),
      { wrapper },
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(view.result.current).toEqual([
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
    await vi.advanceTimersByTimeAsync(0);
    expect(view.result.current[0]?.state).toBe("outdated");
  });

  it("calls a computer that never answers off after 10 seconds, and keeps an answer as ok", async () => {
    harness.request.mockReturnValueOnce(new Promise(() => undefined));
    const silent = renderHook(
      () => useTaskMoveSourceComputers("task-1", ["host-laptop"]),
      { wrapper },
    );
    await vi.advanceTimersByTimeAsync(9_000);
    expect(silent.result.current[0]?.state).toBe("checking");
    await vi.advanceTimersByTimeAsync(1_500);
    expect(silent.result.current[0]?.state).toBe("off");

    queryClient.clear();
    harness.request.mockResolvedValueOnce(FACTS);
    const answering = renderHook(
      () => useTaskMoveSourceComputers("task-1", ["host-laptop"]),
      { wrapper },
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(answering.result.current[0]).toEqual({
      hostId: "host-laptop",
      label: "MacBook Pro",
      state: "ok",
      facts: FACTS,
    });
  });
});

describe("useTaskMoveTargetComputers", () => {
  const BOX: EnvironmentHostRecordV11 = {
    hostId: "host-box",
    hostLabel: "build-box-01",
    hostPlatform: null,
    enrolledByUserId: null,
    kind: "personal",
    boundAt: null,
    reachable: true,
    lastReportedAt: null,
    applied: [],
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
    const view = renderHook(() => useTaskMoveTargetComputers([BOX], []), {
      wrapper,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(view.result.current[0]?.providerIds).toEqual(new Set(["claude"]));

    queryClient.clear();
    harness.request.mockReturnValue(new Promise(() => undefined));
    const silent = renderHook(() => useTaskMoveTargetComputers([BOX], []), {
      wrapper,
    });
    await vi.advanceTimersByTimeAsync(10_500);
    expect(silent.result.current[0]?.providerIds).toBeNull();
  });

  it("marks a computer that does not offer the task-move methods as outdated, and one not yet known as taking part", () => {
    harness.supports.set("host-box", false);
    const old = renderHook(() => useTaskMoveTargetComputers([BOX], []), {
      wrapper,
    });
    expect(old.result.current[0]?.outdated).toBe(true);
    harness.supports.clear();
    const unknown = renderHook(() => useTaskMoveTargetComputers([BOX], []), {
      wrapper,
    });
    expect(unknown.result.current[0]?.outdated).toBe(false);
  });

  it("leaves a computer that is off out", () => {
    const view = renderHook(
      () => useTaskMoveTargetComputers([{ ...BOX, reachable: false }], []),
      { wrapper },
    );
    expect(view.result.current).toEqual([]);
  });
});
