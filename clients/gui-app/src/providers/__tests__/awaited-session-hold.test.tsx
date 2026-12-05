import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { createAppQueryClient } from "@/lib/query-client";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { tryRetainExistingRemoteSession } from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import { fleetHost } from "@traycer-clients/shared/host-selection/__tests__/selection-authority-harness";
import {
  EFFECTIVE_HOST_POST_SESSION_CEILING_MS,
  RETURN_TO_TARGET_STABILITY_MS,
} from "@traycer-clients/shared/host-selection/selection-authority-engine";

const state = vi.hoisted(() => ({
  credentials: { identity: { userId: "user-a" }, isReleased: false },
  release: vi.fn(),
  retain: vi.fn(),
  notify: new Set<() => void>(),
  readiness: new Set<() => void>(),
}));
vi.mock("@/lib/host/runtime", () => ({
  useHostBinding: () => ({
    directory: {
      onChange: () => ({ dispose: () => undefined }),
      findById: (hostId: string) => ({
        hostId,
        label: hostId,
        kind: "remote",
        publicKey: "key",
        websocketUrl: "wss://relay.invalid",
        remoteStatus: {},
        version: null,
        transportDialability: "not-dialable",
        owner: null,
        relayFuseGrace: false,
        sandbox: null,
      }),
    },
    hostClient: {
      onChange: (callback: () => void) => {
        state.notify.add(callback);
        return () => state.notify.delete(callback);
      },
      getRequestContext: () => ({ credentials: state.credentials }),
    },
  }),
}));
vi.mock(
  "@traycer-clients/shared/host-transport/remote/index",
  async (original) => ({
    ...(await original<
      typeof import("@traycer-clients/shared/host-transport/remote/index")
    >()),
    retainExistingRemoteHostSession: state.retain,
    subscribeRemoteSessionReadiness: (callback: () => void) => {
      state.readiness.add(callback);
      return () => state.readiness.delete(callback);
    },
  }),
);
import { CloudRecoveryDoorbellMount } from "@/providers/cloud-recovery-doorbell-mount";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  useSelectionAuthorityStore.getState().reset();
  state.notify.clear();
  state.readiness.clear();
  state.retain.mockReset();
  state.release.mockReset();
  state.credentials = { identity: { userId: "user-a" }, isReleased: false };
});

function depart() {
  const authority = mountTestSelectionAuthority({
    hosts: [fleetHost("alpha", "remote"), fleetHost("beta", "remote")],
    savedPick: "alpha",
    readyComputers: ["alpha", "beta"],
    pool: "disabled",
  });
  authority.loseSession("alpha");
  authority.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS);
  return authority;
}

describe("awaited session ownership", () => {
  it("releases both parked holds when an earlier departure returns", () => {
    const authority = mountTestSelectionAuthority({
      hosts: [
        fleetHost("alpha", "remote"),
        fleetHost("beta", "remote"),
        fleetHost("gamma", "remote"),
      ],
      readyComputers: ["alpha", "beta", "gamma"],
      pool: "disabled",
    });
    authority.loseSession("alpha");
    authority.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS);
    authority.loseSession("beta");
    authority.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS);
    expect(authority.snapshot().effectiveHostId).toBe("gamma");
    expect(authority.snapshot().awaitedHostIds).toEqual(["alpha", "beta"]);
    const releaseAlpha = Object.assign(vi.fn(), { isActive: () => true });
    const releaseBeta = Object.assign(vi.fn(), { isActive: () => true });
    state.retain.mockImplementation(({ hostId }: { hostId: string }) =>
      hostId === "alpha" ? releaseAlpha : releaseBeta,
    );
    render(
      <QueryClientProvider client={createAppQueryClient()}>
        <CloudRecoveryDoorbellMount />
      </QueryClientProvider>,
    );
    act(() => {
      authority.connectComputer("alpha");
      authority.advance(10_000);
      authority.connectComputer("beta");
      authority.advance(10_000);
    });
    expect(authority.snapshot().effectiveHostId).toBe("alpha");
    expect(authority.snapshot().awaitedHostIds).toEqual([]);
    expect(releaseAlpha).toHaveBeenCalledOnce();
    expect(releaseBeta).toHaveBeenCalledOnce();
    act(() => {
      authority.advance(RETURN_TO_TARGET_STABILITY_MS);
    });
    expect(authority.snapshot().effectiveHostId).toBe("alpha");
  });
  it("uses existing-only retention for an offline Activate target and releases it on a new selection", async () => {
    vi.useFakeTimers();
    const authority = mountTestSelectionAuthority({
      hosts: [fleetHost("alpha", "remote"), fleetHost("beta", "remote")],
      savedPick: "alpha",
      readyComputers: ["alpha"],
      pool: "disabled",
    });
    authority.refuseDial("beta");
    authority.refuseDial("beta");
    authority.refuseDial("beta");
    await act(async () => {
      await authority.activate("beta");
    });
    expect(authority.snapshot().effectiveHostId).toBe("alpha");
    expect(authority.snapshot().awaitedHostIds).toContain("beta");
    const dial = vi.spyOn(globalThis, "WebSocket");
    state.retain.mockImplementation(
      (input: {
        hostId: string;
        userId: string;
        hostPublicKey: string;
        relayAttachUrl: string;
      }) =>
        tryRetainExistingRemoteSession({
          ...input,
          authRecovery: "revalidate",
          authEpoch: "missing",
          openAuth: "session-grant-or-sign-in",
        }),
    );
    const timers = vi.getTimerCount();
    const missing = render(
      <QueryClientProvider client={createAppQueryClient()}>
        <CloudRecoveryDoorbellMount />
      </QueryClientProvider>,
    );
    expect(state.retain).toHaveBeenCalledWith(
      expect.objectContaining({ hostId: "beta" }),
    );
    expect(state.retain.mock.results.at(-1)?.value).toBeNull();
    expect(dial).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(timers);
    missing.unmount();
    state.retain.mockReturnValue(
      Object.assign(state.release, { isActive: () => true }),
    );
    const held = render(
      <QueryClientProvider client={createAppQueryClient()}>
        <CloudRecoveryDoorbellMount />
      </QueryClientProvider>,
    );
    await act(async () => {
      await authority.activate("alpha");
    });
    expect(state.release).toHaveBeenCalledTimes(1);
    expect(dial).not.toHaveBeenCalled();
    held.unmount();
    dial.mockRestore();
    vi.useRealTimers();
  });
  it("adds no timer when an awaited host has no cached session", () => {
    vi.useFakeTimers();
    try {
      depart();
      state.retain.mockReturnValue(null);
      const before = vi.getTimerCount();
      const mounted = render(
        <QueryClientProvider client={createAppQueryClient()}>
          <CloudRecoveryDoorbellMount />
        </QueryClientProvider>,
      );
      expect(state.retain).toHaveBeenCalledTimes(1);
      mounted.unmount();
      expect(vi.getTimerCount()).toBe(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it("releases its existing-session hold on return", () => {
    const authority = depart();
    state.retain.mockReturnValue(
      Object.assign(state.release, { isActive: () => true }),
    );
    render(
      <QueryClientProvider client={createAppQueryClient()}>
        <CloudRecoveryDoorbellMount />
      </QueryClientProvider>,
    );
    expect(state.retain).toHaveBeenCalledTimes(1);
    expect(state.retain).toHaveBeenCalledWith(
      expect.objectContaining({
        hostId: "alpha",
        userId: "user-a",
        hostPublicKey: "key",
        relayAttachUrl: "wss://relay.invalid",
      }),
    );
    act(() => {
      authority.connectComputer("alpha");
      authority.advance(RETURN_TO_TARGET_STABILITY_MS);
    });
    expect(state.release).toHaveBeenCalledTimes(1);
  });

  it("reacquires an existing successor after the held session closes", () => {
    depart();
    let active = true;
    const stale = Object.assign(vi.fn(), { isActive: () => active });
    const fresh = Object.assign(vi.fn(), { isActive: () => true });
    state.retain
      .mockReturnValueOnce(stale)
      .mockReturnValueOnce(null)
      .mockReturnValueOnce(fresh);
    const mounted = render(
      <QueryClientProvider client={createAppQueryClient()}>
        <CloudRecoveryDoorbellMount />
      </QueryClientProvider>,
    );
    act(() => {
      active = false;
      for (const callback of state.readiness) callback();
    });
    expect(stale).toHaveBeenCalledTimes(1);
    act(() => {
      for (const callback of state.readiness) callback();
    });
    expect(state.retain).toHaveBeenCalledTimes(3);
    mounted.unmount();
    expect(fresh).toHaveBeenCalledTimes(1);
  });

  it("releases when the computer leaves the fleet", () => {
    const authority = depart();
    state.retain.mockReturnValue(
      Object.assign(state.release, { isActive: () => true }),
    );
    render(
      <QueryClientProvider client={createAppQueryClient()}>
        <CloudRecoveryDoorbellMount />
      </QueryClientProvider>,
    );
    act(() => {
      authority.publishFleet([fleetHost("beta", "remote")], null);
    });
    expect(state.release).toHaveBeenCalledTimes(1);
  });

  it("releases when the host becomes incompatible", () => {
    const authority = depart();
    state.retain.mockReturnValue(
      Object.assign(state.release, { isActive: () => true }),
    );
    render(
      <QueryClientProvider client={createAppQueryClient()}>
        <CloudRecoveryDoorbellMount />
      </QueryClientProvider>,
    );
    act(() => {
      authority.reportIncompatible("alpha", {
        code: "protocol-major-behind",
        hostVersion: "1.0.0",
        minSupportedVersion: "2.0.0",
        clientCompatibility: null,
      });
    });
    expect(state.release).toHaveBeenCalledTimes(1);
  });

  it("releases on window close", () => {
    depart();
    state.retain.mockReturnValue(
      Object.assign(state.release, { isActive: () => true }),
    );
    const mounted = render(
      <QueryClientProvider client={createAppQueryClient()}>
        <CloudRecoveryDoorbellMount />
      </QueryClientProvider>,
    );
    mounted.unmount();
    expect(state.release).toHaveBeenCalledTimes(1);
  });

  it("releases on identity change and makes no hold when the cache misses", () => {
    depart();
    state.retain
      .mockReturnValueOnce(
        Object.assign(state.release, { isActive: () => true }),
      )
      .mockReturnValue(null);
    const mounted = render(
      <QueryClientProvider client={createAppQueryClient()}>
        <CloudRecoveryDoorbellMount />
      </QueryClientProvider>,
    );
    act(() => {
      state.credentials = { identity: { userId: "user-b" }, isReleased: false };
      for (const callback of state.notify) callback();
    });
    expect(state.release).toHaveBeenCalledTimes(1);
    expect(state.retain).toHaveBeenLastCalledWith(
      expect.objectContaining({ userId: "user-b" }),
    );
    mounted.unmount();
    expect(state.release).toHaveBeenCalledTimes(1);
  });
});
