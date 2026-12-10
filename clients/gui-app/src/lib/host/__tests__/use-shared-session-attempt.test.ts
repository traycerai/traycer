import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { HostStreamClientBuildParams } from "@/hooks/host/use-host-stream-client-for";

// The subject is the hook that turns the app's live host inputs into one
// attach attempt: which target and user it names, that it reads every input
// live, and that a host with no entry or no signed-in user dials nothing.
const mocks = vi.hoisted(() => {
  const userId: { current: string | null } = { current: "user-a" };
  const credentials: { current: string | null } = { current: "bearer-1" };
  return {
    settleSharedSessionAttempt:
      vi.fn<
        (
          params: HostStreamClientBuildParams,
          signal: AbortSignal,
        ) => Promise<"settled" | "not-shared">
      >(),
    userId,
    credentials,
    entries: { current: new Map<string, unknown>() },
    runnerHost: {
      authnBaseUrl: "http://authn.test",
      hostTokens: { kind: "host-tokens" },
    },
    auth: { revalidateForReconnect: () => Promise.resolve("rotated") },
  };
});
// The setup file replaces this module with a fake for every jsdom suite, so a
// suite about the real hook has to take it back.
vi.unmock("@/lib/host/use-durable-stream-transport");
vi.mock("@/hooks/host/use-host-stream-client-for", () => ({
  settleSharedSessionAttempt: mocks.settleSharedSessionAttempt,
}));
vi.mock("@/lib/host", () => ({
  useHostClient: () => ({
    getRequestContextUserId: () => mocks.userId.current,
    getRequestContext: () =>
      mocks.credentials.current === null
        ? null
        : { credentials: mocks.credentials.current },
  }),
  // The directory as it was at this render: what a closure that kept it from
  // an earlier render would read, against what the live ref reads.
  useHostDirectory: () => {
    const rendered = mocks.entries.current;
    return {
      findById: (hostId: string) => rendered.get(hostId) ?? null,
      onChange: () => ({ dispose: () => undefined }),
    };
  },
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => mocks.runnerHost,
}));
vi.mock("@/lib/host/stream-auth-revalidator", () => ({
  useStreamAuthRevalidator: () => mocks.auth,
}));
vi.mock("@/lib/host/transport-key", () => ({
  dialableHostEndpoint: (entry: { readonly hostId: string } | null) =>
    entry === null
      ? null
      : { hostId: entry.hostId, websocketUrl: "ws://dialable.test" },
}));

import { useSharedSessionAttempt } from "@/lib/host/use-durable-stream-transport";
import { useAuthStore } from "@/stores/auth/auth-store";

const TARGET: HostDirectoryEntry = {
  hostId: "host-a",
  label: "Host A",
  kind: "local",
  websocketUrl: "ws://host-a/rpc",
  version: null,
  transportDialability: "dialable",
};

function builtParams(): HostStreamClientBuildParams {
  const params = mocks.settleSharedSessionAttempt.mock.calls.at(0)?.[0];
  if (params === undefined) throw new Error("no attempt was settled");
  return params;
}

beforeEach(() => {
  mocks.userId.current = "user-a";
  mocks.credentials.current = "bearer-1";
  mocks.entries.current = new Map([[TARGET.hostId, TARGET]]);
  mocks.settleSharedSessionAttempt.mockResolvedValue("not-shared");
});

afterEach(() => {
  mocks.settleSharedSessionAttempt.mockReset();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

describe("useSharedSessionAttempt", () => {
  it("settles the host's shared session for the signed-in user, handing the caller's signal and the live inputs of a long-lived warm session", async () => {
    const { result } = renderHook(() => useSharedSessionAttempt());
    const signal = new AbortController().signal;

    const outcome = await result.current("host-a", signal);

    expect(outcome).toBe("not-shared");
    expect(mocks.settleSharedSessionAttempt).toHaveBeenCalledTimes(1);
    expect(mocks.settleSharedSessionAttempt.mock.calls[0]?.[1]).toBe(signal);
    expect(builtParams()).toMatchObject({
      target: TARGET,
      userId: "user-a",
      authnBaseUrl: "http://authn.test",
      hostTokens: mocks.runnerHost.hostTokens,
      auth: mocks.auth,
      proactiveWakeEligible: true,
      autoStart: true,
      watchHostTokens: true,
    });
  });

  it("reads the endpoint, the bearer and the cloud verdict live, when the session asks", async () => {
    const { result } = renderHook(() => useSharedSessionAttempt());
    await result.current("host-a", new AbortController().signal);
    const params = builtParams();

    expect(params.endpoint()).toEqual({
      hostId: "host-a",
      websocketUrl: "ws://dialable.test",
    });
    expect(params.bearer()).toBe("bearer-1");
    mocks.credentials.current = "bearer-2";
    expect(params.bearer()).toBe("bearer-2");
    mocks.credentials.current = null;
    expect(params.bearer()).toBeNull();
    useAuthStore.setState({ status: "unverified" });
    expect(params.cloudAuthorized()).toBe(false);
    useAuthStore.setState({ status: "signed-in" });
    expect(params.cloudAuthorized()).toBe(true);
  });

  it("is one function across renders, and reads the directory as it is when called", async () => {
    const { result, rerender } = renderHook(() => useSharedSessionAttempt());
    const first = result.current;
    const moved: HostDirectoryEntry = {
      ...TARGET,
      websocketUrl: "ws://host-a-moved/rpc",
    };
    mocks.entries.current = new Map([[TARGET.hostId, moved]]);

    rerender();
    await first("host-a", new AbortController().signal);

    expect(result.current).toBe(first);
    expect(builtParams().target).toBe(moved);
  });

  it("settles without dialing anything for a host the directory does not list", async () => {
    const { result } = renderHook(() => useSharedSessionAttempt());

    const outcome = await result.current(
      "host-unknown",
      new AbortController().signal,
    );

    expect(outcome).toBe("settled");
    expect(mocks.settleSharedSessionAttempt).not.toHaveBeenCalled();
  });

  it("settles without dialing anything when nobody is signed in", async () => {
    mocks.userId.current = null;
    const { result } = renderHook(() => useSharedSessionAttempt());

    const outcome = await result.current(
      "host-a",
      new AbortController().signal,
    );

    expect(outcome).toBe("settled");
    expect(mocks.settleSharedSessionAttempt).not.toHaveBeenCalled();
  });
});
