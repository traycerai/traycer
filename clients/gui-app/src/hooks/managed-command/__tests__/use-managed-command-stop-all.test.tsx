import { type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  mockLocalHostEntry,
  mockRemoteHostEntry,
} from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import type { ManagedCommand } from "@traycer/protocol/host/managed-command/unary-schemas";
import {
  HostTransportFailureError,
  markNeverSent,
} from "@traycer/protocol/host-transport/remote/rpc-types";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * "Stop all" over a chat's host-supervised commands, driven against a real
 * `HostClient` and a mock host that refuses some of the stops.
 *
 * The point of the aggregate is what it does NOT do: one dead or unhappy host
 * used to produce one toast per row, because each stop was its own mutation
 * judging its own failure.
 */

const { toastError } = vi.hoisted(() => ({ toastError: vi.fn() }));
const directoryState = vi.hoisted(() => ({
  available: true,
  undialableHostIds: new Set<string>(),
}));

vi.mock("sonner", () => ({
  toast: { error: toastError, success: vi.fn(), info: vi.fn() },
}));

const bound = vi.hoisted(
  (): { binding: RealSignInBinding["binding"] | null } => ({ binding: null }),
);
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => bound.binding,
}));

vi.mock("@/lib/host", () => ({
  useHostClient: () => hostClient,
  // The SPINE, a separate export.
  useHostRuntimeClient: () => hostClient,
  useHostDirectory: () => ({
    findById: (hostId: string) => {
      if (
        !directoryState.available ||
        directoryState.undialableHostIds.has(hostId)
      ) {
        return null;
      }
      return hostId === mockRemoteHostEntry.hostId
        ? mockRemoteHostEntry
        : mockLocalHostEntry;
    },
  }),
}));

import {
  useManagedCommandStop,
  useManagedCommandStopAll,
  useManagedCommandStopAllIsPending,
} from "@/hooks/managed-command/use-managed-command-lifecycle-mutations";

const EPIC_ID = "epic-1";

/** Command ids the mock host refuses to stop. */
const refusedCommandIds = new Set<string>();
/** When set, every stop waits on it - the observable in-flight window. */
let stopGate: Promise<void> | null = null;
let releaseStopGate: (() => void) | null = null;
const stoppedCommandIds: string[] = [];
/** The stops left with the chat's host, as it received them. */
const owedStops: { chatId: string; commandId: string }[] = [];
/** When set, a stop waits on it, then fails as never having reached its host. */
let unreachedGate: Promise<void> | null = null;
/** How the chat's host answers a stop left with it; `refuses` rejects. */
let chatHostAnswer: "pending" | "not-found" | "refuses" = "pending";

let hostClient: HostClient<HostRpcRegistry>;
let queryClient: QueryClient;

function stoppedCommand(commandId: string): ManagedCommand {
  return {
    id: commandId,
    monitoring: true,
    description: "deploy watcher",
    command: "tail -f deploy.log",
    cwd: "/work/repo",
    cadence: { debounceMs: 500, maxWaitMs: 15_000, throttleMs: 5_000 },
    status: { state: "stopped", stoppedAtMs: 5 },
    chatId: "chat-1",
    relaunchOnHostRestart: false,
    createdAtMs: 1,
    updatedAtMs: 5,
  };
}

function wrapper(props: { readonly children: ReactNode }): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
}

beforeEach(() => {
  toastError.mockClear();
  directoryState.available = true;
  directoryState.undialableHostIds.clear();
  owedStops.length = 0;
  chatHostAnswer = "pending";
  stopGate = null;
  releaseStopGate = null;
  unreachedGate = null;
  refusedCommandIds.clear();
  stoppedCommandIds.length = 0;
  queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "stop-all-request",
    handlers: {
      "managedCommand.stop": async (request) => {
        if (unreachedGate !== null) {
          await unreachedGate;
          const notReached = new HostTransportFailureError({
            code: "RPC_ERROR",
            message: "the shell's host was not reached",
            requestId: "stop-all-request",
            method: "managedCommand.stop",
            fatalDetails: null,
          });
          markNeverSent(notReached);
          throw notReached;
        }
        if (stopGate !== null) await stopGate;
        if (refusedCommandIds.has(request.commandId)) {
          throw new Error(`no such process: ${request.commandId}`);
        }
        stoppedCommandIds.push(request.commandId);
        return { command: stoppedCommand(request.commandId) };
      },
      "managedCommand.stopRemote": (request) => {
        if (chatHostAnswer === "refuses") {
          return Promise.reject(new Error("no reference"));
        }
        if (chatHostAnswer === "not-found") {
          return Promise.resolve({ status: "not-found" });
        }
        owedStops.push({
          chatId: request.chatId,
          commandId: request.commandId,
        });
        return Promise.resolve({ status: "pending" });
      },
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) => {
      if (hostId === mockLocalHostEntry.hostId) return mockLocalHostEntry;
      if (hostId === mockRemoteHostEntry.hostId) return mockRemoteHostEntry;
      return null;
    },
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "stop-all-token",
    }),
  );
  hostClient = spine.createRequester(mockLocalHostEntry);
});

afterEach(() => {
  cleanup();
  hostClient.dispose();
  bound.binding = null;
  useAuthStore.getState().setSignedOut();
  vi.unstubAllGlobals();
});

describe("useManagedCommandStopAll", () => {
  it("fails once with the real reason when no host client can be built", async () => {
    directoryState.available = false;
    const { result } = renderHook(() => useManagedCommandStopAll("chat-1"), {
      wrapper,
    });

    act(() => {
      result.current.mutate({
        epicId: EPIC_ID,
        chatHostId: mockLocalHostEntry.hostId,
        targets: [
          { hostId: mockLocalHostEntry.hostId, commandId: "cmd-1" },
          { hostId: mockLocalHostEntry.hostId, commandId: "cmd-2" },
        ],
      });
    });
    await waitFor(() => {
      expect(result.current.isError).toBe(true);
    });

    // Nothing was sent and nothing was manufactured: one typed failure routed
    // through the host-error policy (its rendered form is the fallback copy,
    // since a client-unavailable error carries no user-facing message).
    expect(stoppedCommandIds).toEqual([]);
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(toastError).toHaveBeenCalledWith("Couldn't stop them.");
  });

  it("says a partial failure once, naming how many of how many", async () => {
    refusedCommandIds.add("cmd-2");
    const { result } = renderHook(() => useManagedCommandStopAll("chat-1"), {
      wrapper,
    });

    act(() => {
      result.current.mutate({
        epicId: EPIC_ID,
        chatHostId: mockLocalHostEntry.hostId,
        targets: [
          { hostId: mockLocalHostEntry.hostId, commandId: "cmd-1" },
          { hostId: mockLocalHostEntry.hostId, commandId: "cmd-2" },
          { hostId: mockLocalHostEntry.hostId, commandId: "cmd-3" },
        ],
      });
    });
    await waitFor(() => {
      expect(result.current.isError).toBe(true);
    });

    // A refusal does not abandon the rest: every stop is sent before the
    // outcome is judged.
    expect(stoppedCommandIds).toEqual(["cmd-1", "cmd-3"]);
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(toastError).toHaveBeenCalledWith("Couldn't stop 1 of 3 shells.");
  });

  it("routes a wholesale failure through the host-error policy, once", async () => {
    refusedCommandIds.add("cmd-1");
    refusedCommandIds.add("cmd-2");
    const { result } = renderHook(() => useManagedCommandStopAll("chat-1"), {
      wrapper,
    });

    act(() => {
      result.current.mutate({
        epicId: EPIC_ID,
        chatHostId: mockLocalHostEntry.hostId,
        targets: [
          { hostId: mockLocalHostEntry.hostId, commandId: "cmd-1" },
          { hostId: mockLocalHostEntry.hostId, commandId: "cmd-2" },
        ],
      });
    });
    await waitFor(() => {
      expect(result.current.isError).toBe(true);
    });

    // The whole point: a host that fails everything is ONE piece of news, not
    // one per row.
    expect(toastError).toHaveBeenCalledTimes(1);
    // All rejections share one systemic cause, so the TYPED error is thrown
    // and the standard policy renders it - not the count, which is reserved
    // for partial failures with mixed causes.
    expect(toastError).toHaveBeenCalledWith("Couldn't stop them.");
  });

  it("reports a batch in flight to every observer, not just its own", async () => {
    // Two hooks over one QueryClient stand in for the same chat open in two
    // tiles: the second tile's button reads the shared pending, so it goes
    // dead the moment the first tile's batch starts.
    stopGate = new Promise<void>((resolve) => {
      releaseStopGate = resolve;
    });
    const first = renderHook(() => useManagedCommandStopAll("chat-1"), {
      wrapper,
    });
    const second = renderHook(
      () => useManagedCommandStopAllIsPending("chat-1"),
      {
        wrapper,
      },
    );
    expect(second.result.current).toBe(false);

    act(() => {
      first.result.current.mutate({
        epicId: EPIC_ID,
        chatHostId: mockLocalHostEntry.hostId,
        targets: [{ hostId: mockLocalHostEntry.hostId, commandId: "cmd-1" }],
      });
    });
    await waitFor(() => {
      expect(second.result.current).toBe(true);
    });
    act(() => {
      releaseStopGate?.();
    });
    await waitFor(() => {
      expect(second.result.current).toBe(false);
    });
  });

  it("stays quiet when every stop lands", async () => {
    const { result } = renderHook(() => useManagedCommandStopAll("chat-1"), {
      wrapper,
    });

    act(() => {
      result.current.mutate({
        epicId: EPIC_ID,
        chatHostId: mockLocalHostEntry.hostId,
        targets: [
          { hostId: mockLocalHostEntry.hostId, commandId: "cmd-1" },
          { hostId: mockLocalHostEntry.hostId, commandId: "cmd-2" },
        ],
      });
    });
    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });

    expect(stoppedCommandIds).toEqual(["cmd-1", "cmd-2"]);
    expect(toastError).not.toHaveBeenCalled();
  });

  it("leaves a stop with the chat's host when the shell's host cannot be dialled", async () => {
    directoryState.undialableHostIds.add(mockRemoteHostEntry.hostId);
    const { result } = renderHook(() => useManagedCommandStopAll("chat-1"), {
      wrapper,
    });

    act(() => {
      result.current.mutate({
        epicId: EPIC_ID,
        chatHostId: mockLocalHostEntry.hostId,
        targets: [
          { hostId: mockLocalHostEntry.hostId, commandId: "cmd-local" },
          { hostId: mockRemoteHostEntry.hostId, commandId: "cmd-remote" },
        ],
      });
    });
    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });

    expect(stoppedCommandIds).toEqual(["cmd-local"]);
    expect(owedStops).toEqual([{ chatId: "chat-1", commandId: "cmd-remote" }]);
    expect(toastError).not.toHaveBeenCalled();
  });

  it("owes nothing for a stop the shell's host refused", async () => {
    refusedCommandIds.add("cmd-remote");
    const { result } = renderHook(() => useManagedCommandStopAll("chat-1"), {
      wrapper,
    });

    act(() => {
      result.current.mutate({
        epicId: EPIC_ID,
        chatHostId: mockLocalHostEntry.hostId,
        targets: [
          { hostId: mockLocalHostEntry.hostId, commandId: "cmd-local" },
          { hostId: mockRemoteHostEntry.hostId, commandId: "cmd-remote" },
        ],
      });
    });
    await waitFor(() => {
      expect(result.current.isError).toBe(true);
    });

    expect(stoppedCommandIds).toEqual(["cmd-local"]);
    expect(owedStops).toEqual([]);
    expect(toastError).toHaveBeenCalledWith("Couldn't stop 1 of 2 shells.");
  });

  it.each(["refuses", "not-found"] as const)(
    "reports the unreachable host when the chat's host %s the stop",
    async (answer) => {
      directoryState.undialableHostIds.add(mockRemoteHostEntry.hostId);
      chatHostAnswer = answer;
      const { result } = renderHook(() => useManagedCommandStopAll("chat-1"), {
        wrapper,
      });

      act(() => {
        result.current.mutate({
          epicId: EPIC_ID,
          chatHostId: mockLocalHostEntry.hostId,
          targets: [
            { hostId: mockRemoteHostEntry.hostId, commandId: "cmd-remote" },
          ],
        });
      });
      await waitFor(() => {
        expect(result.current.isError).toBe(true);
      });

      expect(toastError).toHaveBeenCalledWith("Couldn't stop them.");
      expect(owedStops).toEqual([]);
    },
  );
});

describe("a stop pressed under a sign-in that ends while the shell's host is dialled", () => {
  async function inFlightUnreached(
    signIn: RealSignInBinding,
    press: () => void,
  ): Promise<() => void> {
    bound.binding = signIn.binding;
    directoryState.undialableHostIds.clear();
    let release: () => void = () => undefined;
    unreachedGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    act(press);
    await waitFor(() => {
      expect(
        queryClient
          .getMutationCache()
          .getAll()
          .some((mutation) => mutation.state.status === "pending"),
      ).toBe(true);
    });
    await signIn.switchTo("user-b");
    return release;
  }

  it("sends no stop to the chat's host, and says nothing, for one shell", async () => {
    const signIn = await createRealSignInBinding();
    try {
      bound.binding = signIn.binding;
      const { result } = renderHook(() => useManagedCommandStop(), { wrapper });
      const release = await inFlightUnreached(signIn, () => {
        result.current.mutate({
          epicId: EPIC_ID,
          hostId: mockRemoteHostEntry.hostId,
          commandId: "cmd-remote",
          chat: { hostId: mockLocalHostEntry.hostId, chatId: "chat-1" },
        });
      });
      release();
      await waitFor(() => {
        expect(result.current.isError).toBe(true);
      });

      expect(owedStops).toEqual([]);
      expect(toastError).not.toHaveBeenCalled();
    } finally {
      signIn.dispose();
    }
  });

  it("sends no stop to the chat's host, and says nothing, for a batch", async () => {
    const signIn = await createRealSignInBinding();
    try {
      bound.binding = signIn.binding;
      const { result } = renderHook(() => useManagedCommandStopAll("chat-1"), {
        wrapper,
      });
      const release = await inFlightUnreached(signIn, () => {
        result.current.mutate({
          epicId: EPIC_ID,
          chatHostId: mockLocalHostEntry.hostId,
          targets: [
            { hostId: mockRemoteHostEntry.hostId, commandId: "cmd-remote" },
          ],
        });
      });
      release();
      await waitFor(() => {
        expect(result.current.isError).toBe(true);
      });

      expect(owedStops).toEqual([]);
      expect(toastError).not.toHaveBeenCalled();
    } finally {
      signIn.dispose();
    }
  });
});
