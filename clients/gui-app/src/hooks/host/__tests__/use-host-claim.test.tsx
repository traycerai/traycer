import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import type {
  ClaimedComputer,
  ClaimedComputersResult,
} from "@traycer-clients/shared/auth/claimed-computers";
import type {
  AuthEra,
  RequestContextListener,
  RequestContextProvider,
} from "@traycer-clients/shared/auth/request-context-provider";
import type { AuthService } from "@/lib/auth/auth-service";
import { createAppQueryClient } from "@/lib/query-client";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import type { HostDoorState } from "@traycer-clients/shared/host-transport/host-door-state";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  clearHostDoorState,
  noteHostDoorState,
  useHostDoorStateStore,
} from "@/stores/host/host-door-state-store";
import { authQueryKeys } from "@/lib/query-keys/auth-query-keys";

const mocks = vi.hoisted(() => {
  const read =
    vi.fn<
      (
        environmentId: string,
        signal: AbortSignal | null,
      ) => Promise<ClaimedComputersResult>
    >();
  let era: AuthEra = { identity: "user-a", credentialGeneration: 1 };
  const changes = new Set<RequestContextListener>();
  const bearerRotations = new Set<(bearerChanged: boolean) => void>();
  const sessionVerifications = new Set<(nextEra: AuthEra) => void>();
  const requestContextProvider: Pick<
    RequestContextProvider,
    "onChange" | "onBearerRotated" | "onSessionVerified"
  > = {
    onChange: (listener) => {
      changes.add(listener);
      return () => changes.delete(listener);
    },
    onBearerRotated: (listener) => {
      bearerRotations.add(listener);
      return () => bearerRotations.delete(listener);
    },
    onSessionVerified: (listener) => {
      sessionVerifications.add(listener);
      return () => sessionVerifications.delete(listener);
    },
  };
  const currentAuthEra = vi.fn(() => era);
  const createAuth = () =>
    ({
      listClaimedComputers: read,
      currentAuthEra,
      getRequestContextProvider: () => requestContextProvider,
    }) satisfies Pick<
      AuthService,
      "listClaimedComputers" | "currentAuthEra"
    > & {
      getRequestContextProvider: () => Pick<
        RequestContextProvider,
        "onChange" | "onBearerRotated" | "onSessionVerified"
      >;
    };
  const auth = {
    current: createAuth(),
    resetService: () => {
      auth.current = createAuth();
    },
    setIdentity: (identity: string) => {
      era = { ...era, identity };
    },
    switchIdentity: (identity: string) => {
      era = { identity, credentialGeneration: 1 };
      for (const listener of [...changes]) listener(null, era);
    },
    rotateBearer: () => {
      era = { ...era, credentialGeneration: era.credentialGeneration + 1 };
      for (const listener of [...bearerRotations]) listener(true);
    },
    verifySession: () => {
      for (const listener of [...sessionVerifications]) listener(era);
    },
    resetSignals: () => {
      changes.clear();
      bearerRotations.clear();
      sessionVerifications.clear();
      era = { identity: "user-a", credentialGeneration: 1 };
    },
  };
  return {
    auth,
    read,
    environments: { current: { environments: [] as unknown[] } },
  };
});

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => ({ auth: mocks.auth.current }),
}));
vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({
    data: mocks.environments.current,
  }),
}));

import { useHostClaim } from "@/hooks/host/use-host-claim";

const CLAIM: ClaimedComputer = {
  hostId: "host-1",
  computerName: "Build Mac",
  claimantName: "Ada",
  claimedAt: "2026-11-14T10:00:00.000Z",
};

const LATER_CLAIM: ClaimedComputer = {
  hostId: "host-2",
  computerName: null,
  claimantName: "Bo",
  claimedAt: "2026-11-14T11:00:00.000Z",
};

const ACME: EnvironmentDescriptorV11 = {
  environmentId: "env-a",
  ownerKind: "organization",
  ownerId: "team-a",
  roomId: "room-a",
  label: "Acme",
  effectiveRole: "editor",
  kind: "team",
  hostCount: 1,
  providerHandle: null,
};

const BETA: EnvironmentDescriptorV11 = {
  ...ACME,
  environmentId: "env-b",
  ownerId: "team-b",
  roomId: "room-b",
  label: "Beta",
};

function signIn(userId: string): void {
  mocks.auth.setIdentity(userId);
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId, username: userId },
  });
}

function answer(
  result: ClaimedComputersResult,
): Promise<ClaimedComputersResult> {
  return Promise.resolve(result);
}

function failedWhenAborted(
  signal: AbortSignal | null,
  pending: Promise<ClaimedComputersResult>,
): Promise<ClaimedComputersResult> {
  if (signal === null) return pending;
  if (signal.aborted) return answer({ kind: "failed" });
  return new Promise((resolve) => {
    let finished = false;
    const abort = (): void => {
      if (finished) return;
      finished = true;
      resolve({ kind: "failed" });
    };
    signal.addEventListener("abort", abort, { once: true });
    void pending.then((result) => {
      if (finished) return;
      finished = true;
      signal.removeEventListener("abort", abort);
      resolve(result);
    });
  });
}

function heldUntilAborted(
  _environmentId: string,
  signal: AbortSignal | null,
): Promise<ClaimedComputersResult> {
  return new Promise((resolve) => {
    const fail = (): void => resolve({ kind: "failed" });
    if (signal === null) return;
    if (signal.aborted) {
      fail();
      return;
    }
    signal.addEventListener("abort", fail, { once: true });
  });
}

function newQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, queryKeyHashFn: hashAppQueryKey },
    },
  });
}

function claimedEntryKey(): readonly unknown[] {
  return authQueryKeys.claimedComputers(mocks.auth.current, "user-a", "env-a");
}

beforeEach(() => {
  window.localStorage.clear();
  mocks.auth.resetSignals();
  mocks.auth.resetService();
  mocks.environments.current = { environments: [ACME] };
  mocks.read.mockReset();
  signIn("user-a");
});

afterEach(() => {
  cleanup();
  useHostDoorStateStore.setState({ byHost: new Map() });
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
});

describe("useHostClaim", () => {
  it("names the claimant from one read when the auth service is a class instance", async () => {
    // Like the app's service: an instance that can reach itself, so only the
    // app's own key hash can file a read under it.
    class CyclicService {
      readonly self: CyclicService = this;
    }
    mocks.auth.current = Object.assign(new CyclicService(), mocks.auth.current);
    mocks.read.mockImplementation(() =>
      answer({ kind: "ok", claims: [CLAIM] }),
    );
    const queryClient = createAppQueryClient();
    const state: HostDoorState = {
      hostId: "host-1",
      kind: "host-claimed",
      detail: null,
    };
    noteHostDoorState(state);
    const view = renderHook(() => useHostClaim("host-1", state), {
      wrapper: (props: { readonly children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          {props.children}
        </QueryClientProvider>
      ),
    });

    await waitFor(() =>
      expect(view.result.current).toEqual({
        claimantName: "Ada",
        teamName: "Acme",
      }),
    );
    expect(mocks.read).toHaveBeenCalledTimes(1);
  });

  it("re-reads held unauthorized claims after the same viewer's bearer rotates", async () => {
    const generations: number[] = [];
    mocks.read.mockImplementation(() => {
      generations.push(
        mocks.auth.current.currentAuthEra().credentialGeneration,
      );
      return answer(
        generations.length === 1
          ? { kind: "unauthorized" }
          : { kind: "ok", claims: [CLAIM] },
      );
    });
    const queryClient = newQueryClient();
    const state: HostDoorState = {
      hostId: "host-1",
      kind: "host-claimed",
      detail: null,
    };
    noteHostDoorState(state);
    const view = renderHook(() => useHostClaim("host-1", state), {
      wrapper: (props: { readonly children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          {props.children}
        </QueryClientProvider>
      ),
    });

    await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(1));
    expect(view.result.current).toBeNull();
    act(() => mocks.auth.rotateBearer());

    await waitFor(() =>
      expect(view.result.current).toEqual({
        claimantName: "Ada",
        teamName: "Acme",
      }),
    );
    expect(generations).toEqual([1, 2]);
  });

  it("re-reads a thrown claim read after the same viewer's bearer rotates", async () => {
    const generations: number[] = [];
    mocks.read
      .mockRejectedValueOnce(new Error("claim read refused"))
      .mockImplementation(() => {
        generations.push(
          mocks.auth.current.currentAuthEra().credentialGeneration,
        );
        return answer({ kind: "ok", claims: [CLAIM] });
      });
    const queryClient = newQueryClient();
    const state: HostDoorState = {
      hostId: "host-1",
      kind: "host-claimed",
      detail: null,
    };
    noteHostDoorState(state);
    const view = renderHook(() => useHostClaim("host-1", state), {
      wrapper: (props: { readonly children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          {props.children}
        </QueryClientProvider>
      ),
    });

    await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(1));
    expect(view.result.current).toBeNull();
    act(() => mocks.auth.rotateBearer());

    await waitFor(() =>
      expect(view.result.current).toEqual({
        claimantName: "Ada",
        teamName: "Acme",
      }),
    );
    expect(generations).toEqual([2]);
  });

  it("repeats an in-flight claim refusal under the rotated bearer", async () => {
    const oldAnswer = Promise.withResolvers<ClaimedComputersResult>();
    const generations: number[] = [];
    mocks.read.mockImplementation((_environmentId, signal) => {
      generations.push(
        mocks.auth.current.currentAuthEra().credentialGeneration,
      );
      return generations.length === 1
        ? failedWhenAborted(signal, oldAnswer.promise)
        : answer({ kind: "ok", claims: [CLAIM] });
    });
    const queryClient = newQueryClient();
    const state: HostDoorState = {
      hostId: "host-1",
      kind: "host-claimed",
      detail: null,
    };
    noteHostDoorState(state);
    const view = renderHook(() => useHostClaim("host-1", state), {
      wrapper: (props: { readonly children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          {props.children}
        </QueryClientProvider>
      ),
    });
    await waitFor(() => expect(generations).toEqual([1]));

    act(() => mocks.auth.rotateBearer());
    await act(async () => {
      oldAnswer.resolve({ kind: "unauthorized" });
      await oldAnswer.promise;
    });

    await waitFor(() =>
      expect(view.result.current).toEqual({
        claimantName: "Ada",
        teamName: "Acme",
      }),
    );
    expect(generations).toEqual([1, 2]);
  });

  it("does not re-ask A2 after the claim query already retried under A2", async () => {
    const oldAnswer = Promise.withResolvers<ClaimedComputersResult>();
    const generations: number[] = [];
    mocks.read.mockImplementation((_environmentId, signal) => {
      const generation =
        mocks.auth.current.currentAuthEra().credentialGeneration;
      generations.push(generation);
      return generations.length === 1
        ? failedWhenAborted(signal, oldAnswer.promise)
        : answer({ kind: "unauthorized" });
    });
    const queryClient = newQueryClient();
    const state: HostDoorState = {
      hostId: "host-1",
      kind: "host-claimed",
      detail: null,
    };
    noteHostDoorState(state);
    const view = renderHook(() => useHostClaim("host-1", state), {
      wrapper: (props: { readonly children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          {props.children}
        </QueryClientProvider>
      ),
    });
    const queryKey = claimedEntryKey();

    await waitFor(() => expect(generations).toEqual([1]));
    act(() => mocks.auth.rotateBearer());
    expect(generations).toEqual([1]);
    await act(async () => {
      oldAnswer.resolve({ kind: "unauthorized" });
      await oldAnswer.promise;
    });
    await waitFor(() =>
      expect(queryClient.getQueryState(queryKey)?.fetchStatus).toBe("idle"),
    );

    expect(queryClient.getQueryData(queryKey)).toEqual({
      kind: "unauthorized",
    });
    expect(generations).toEqual([1, 2]);
    expect(view.result.current).toBeNull();
  });

  it.each([
    { label: "while both doors remain", dropSecond: false },
    { label: "when the second door is dropped", dropSecond: true },
  ])(
    "keeps the first claim state recovering after a joined read settles $label",
    async ({ dropSecond }) => {
      const firstRead = Promise.withResolvers<ClaimedComputersResult>();
      const joinedRead = Promise.withResolvers<ClaimedComputersResult>();
      const generations: number[] = [];
      mocks.read.mockImplementation((_environmentId, signal) => {
        const generation =
          mocks.auth.current.currentAuthEra().credentialGeneration;
        generations.push(generation);
        if (generations.length === 1)
          return failedWhenAborted(signal, firstRead.promise);
        if (generations.length === 2)
          return failedWhenAborted(signal, joinedRead.promise);
        return answer({ kind: "ok", claims: [CLAIM] });
      });
      const queryClient = newQueryClient();
      const firstState: HostDoorState = {
        hostId: "host-1",
        kind: "host-claimed",
        detail: null,
      };
      const secondState: HostDoorState = {
        hostId: "host-2",
        kind: "host-claimed",
        detail: null,
      };
      noteHostDoorState(firstState);
      noteHostDoorState(secondState);
      const wrapper = (props: { readonly children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          {props.children}
        </QueryClientProvider>
      );
      const first = renderHook(() => useHostClaim("host-1", firstState), {
        wrapper,
      });
      const second = renderHook(() => useHostClaim("host-2", secondState), {
        wrapper,
      });

      await waitFor(() => expect(generations).toEqual([1]));
      act(() => mocks.auth.rotateBearer());
      expect(generations).toEqual([1]);
      await act(async () => {
        firstRead.resolve({ kind: "unauthorized" });
        await firstRead.promise;
      });
      await waitFor(() => expect(generations).toEqual([1, 2]));

      if (dropSecond) {
        clearHostDoorState(secondState.hostId);
        second.unmount();
      }
      await act(async () => {
        joinedRead.resolve({ kind: "unauthorized" });
        await joinedRead.promise;
      });

      await waitFor(() =>
        expect(first.result.current).toEqual({
          claimantName: "Ada",
          teamName: "Acme",
        }),
      );
      expect(generations).toEqual([1, 2, 2]);
      first.unmount();
      if (!dropSecond) second.unmount();
    },
  );

  it("recovers a held failure when the same door state remounts after rotation", async () => {
    const generations: number[] = [];
    mocks.read.mockImplementation(() => {
      generations.push(
        mocks.auth.current.currentAuthEra().credentialGeneration,
      );
      return answer(
        generations.length === 1
          ? { kind: "unauthorized" }
          : { kind: "ok", claims: [CLAIM] },
      );
    });
    const queryClient = newQueryClient();
    const state: HostDoorState = {
      hostId: "host-1",
      kind: "host-claimed",
      detail: null,
    };
    noteHostDoorState(state);
    const wrapper = (props: { readonly children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    );
    const first = renderHook(() => useHostClaim("host-1", state), { wrapper });
    const queryKey = claimedEntryKey();
    await waitFor(() =>
      expect(queryClient.getQueryData(queryKey)).toEqual({
        kind: "unauthorized",
      }),
    );
    first.unmount();

    act(() => mocks.auth.rotateBearer());
    expect(generations).toEqual([1]);
    const remounted = renderHook(() => useHostClaim("host-1", state), {
      wrapper,
    });
    await waitFor(() =>
      expect(remounted.result.current).toEqual({
        claimantName: "Ada",
        teamName: "Acme",
      }),
    );
    expect(generations).toEqual([1, 2]);
    remounted.unmount();
  });

  it("re-reads a rotated failure after its recovery read is cancelled on unmount", async () => {
    const recoveryRead = Promise.withResolvers<ClaimedComputersResult>();
    const generations: number[] = [];
    mocks.read.mockImplementation((_environmentId, signal) => {
      const generation =
        mocks.auth.current.currentAuthEra().credentialGeneration;
      generations.push(generation);
      if (generations.length === 1) return answer({ kind: "unauthorized" });
      if (generations.length === 2)
        return failedWhenAborted(signal, recoveryRead.promise);
      return answer({ kind: "ok", claims: [CLAIM] });
    });
    const queryClient = newQueryClient();
    const state: HostDoorState = {
      hostId: "host-1",
      kind: "host-claimed",
      detail: null,
    };
    noteHostDoorState(state);
    const wrapper = (props: { readonly children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    );
    const first = renderHook(() => useHostClaim("host-1", state), { wrapper });
    const queryKey = claimedEntryKey();
    await waitFor(() =>
      expect(queryClient.getQueryData(queryKey)).toEqual({
        kind: "unauthorized",
      }),
    );

    act(() => mocks.auth.rotateBearer());
    await waitFor(() => expect(generations).toEqual([1, 2]));
    first.unmount();
    await waitFor(() =>
      expect(queryClient.getQueryState(queryKey)?.fetchStatus).toBe("idle"),
    );

    const remounted = renderHook(() => useHostClaim("host-1", state), {
      wrapper,
    });
    await waitFor(() =>
      expect(remounted.result.current).toEqual({
        claimantName: "Ada",
        teamName: "Acme",
      }),
    );
    expect(generations).toEqual([1, 2, 2]);
    remounted.unmount();
  });

  it("re-reads a cancelled rotated read when the cover remounts before cancellation settles", async () => {
    const recoveryRead = Promise.withResolvers<ClaimedComputersResult>();
    const generations: number[] = [];
    mocks.read.mockImplementation((_environmentId, signal) => {
      const generation =
        mocks.auth.current.currentAuthEra().credentialGeneration;
      generations.push(generation);
      if (generations.length === 1) return answer({ kind: "unauthorized" });
      if (generations.length === 2)
        return failedWhenAborted(signal, recoveryRead.promise);
      return answer({ kind: "ok", claims: [CLAIM] });
    });
    const queryClient = newQueryClient();
    const state: HostDoorState = {
      hostId: "host-1",
      kind: "host-claimed",
      detail: null,
    };
    noteHostDoorState(state);
    const wrapper = (props: { readonly children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    );
    const first = renderHook(() => useHostClaim("host-1", state), { wrapper });
    const queryKey = claimedEntryKey();
    await waitFor(() =>
      expect(queryClient.getQueryData(queryKey)).toEqual({
        kind: "unauthorized",
      }),
    );

    act(() => mocks.auth.rotateBearer());
    await waitFor(() => expect(generations).toEqual([1, 2]));
    first.unmount();
    const remounted = renderHook(() => useHostClaim("host-1", state), {
      wrapper,
    });

    await waitFor(() =>
      expect(remounted.result.current).toEqual({
        claimantName: "Ada",
        teamName: "Acme",
      }),
    );
    expect(generations).toEqual([1, 2, 2]);
    remounted.unmount();
  });

  it("reads once under A2 after an A to B to A2 round trip", async () => {
    const a1Read = Promise.withResolvers<ClaimedComputersResult>();
    const a2Read = Promise.withResolvers<ClaimedComputersResult>();
    const dispatches: Array<{
      readonly identity: string | null;
      readonly generation: number;
    }> = [];
    mocks.read.mockImplementation((_environmentId, signal) => {
      const era = mocks.auth.current.currentAuthEra();
      dispatches.push({
        identity: era.identity,
        generation: era.credentialGeneration,
      });
      if (dispatches.length === 1)
        return failedWhenAborted(signal, a1Read.promise);
      if (dispatches.length === 2)
        return failedWhenAborted(signal, a2Read.promise);
      if (era.credentialGeneration === 3) {
        return answer({ kind: "ok", claims: [CLAIM] });
      }
      return answer({ kind: "unauthorized" });
    });
    const queryClient = newQueryClient();
    const state: HostDoorState = {
      hostId: "host-1",
      kind: "host-claimed",
      detail: null,
    };
    noteHostDoorState(state);
    const view = renderHook(() => useHostClaim("host-1", state), {
      wrapper: (props: { readonly children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          {props.children}
        </QueryClientProvider>
      ),
    });
    const queryKey = claimedEntryKey();

    await waitFor(() =>
      expect(dispatches).toEqual([{ identity: "user-a", generation: 1 }]),
    );
    act(() => {
      mocks.auth.switchIdentity("user-b");
      mocks.auth.switchIdentity("user-a");
      mocks.auth.rotateBearer();
    });
    expect(dispatches).toEqual([{ identity: "user-a", generation: 1 }]);
    await act(async () => {
      a1Read.resolve({
        kind: "ok",
        claims: [{ ...CLAIM, claimantName: "Bo" }],
      });
      await a1Read.promise;
    });
    expect(view.result.current).toBeNull();
    await waitFor(() =>
      expect(dispatches).toEqual([
        { identity: "user-a", generation: 1 },
        { identity: "user-a", generation: 2 },
      ]),
    );
    await act(async () => {
      a2Read.resolve({ kind: "unauthorized" });
      await a2Read.promise;
    });
    await waitFor(() =>
      expect(queryClient.getQueryState(queryKey)?.fetchStatus).toBe("idle"),
    );
    expect(queryClient.getQueryData(queryKey)).toEqual({
      kind: "unauthorized",
    });
    expect(dispatches).toEqual([
      { identity: "user-a", generation: 1 },
      { identity: "user-a", generation: 2 },
    ]);

    act(() => mocks.auth.rotateBearer());
    await waitFor(() =>
      expect(view.result.current).toEqual({
        claimantName: "Ada",
        teamName: "Acme",
      }),
    );
    expect(dispatches).toEqual([
      { identity: "user-a", generation: 1 },
      { identity: "user-a", generation: 2 },
      { identity: "user-a", generation: 3 },
    ]);
  });

  it("abandons a claims read for another person, but not for a bearer refresh", async () => {
    const readSignal: { current: AbortSignal | null } = { current: null };
    mocks.read.mockImplementation((environmentId, signal) => {
      readSignal.current = signal;
      return heldUntilAborted(environmentId, signal);
    });
    const queryClient = newQueryClient();
    const state: HostDoorState = {
      hostId: "host-1",
      kind: "host-claimed",
      detail: null,
    };
    noteHostDoorState(state);
    const view = renderHook(() => useHostClaim("host-1", state), {
      wrapper: (props: { readonly children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          {props.children}
        </QueryClientProvider>
      ),
    });
    await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(1));
    const signal = readSignal.current;
    if (signal === null) throw new Error("Expected a claims read signal");

    act(() => mocks.auth.rotateBearer());
    expect(signal.aborted).toBe(false);
    expect(mocks.read).toHaveBeenCalledTimes(1);

    act(() => mocks.auth.switchIdentity("user-b"));
    expect(signal.aborted).toBe(true);
    await waitFor(() =>
      expect(queryClient.getQueryData(claimedEntryKey())).toEqual({
        kind: "failed",
      }),
    );
    expect(view.result.current).toBeNull();
  });

  it("does not re-read A's held claim after B signs in", async () => {
    const heldQueryClient = newQueryClient();
    mocks.read.mockImplementationOnce(() => answer({ kind: "unauthorized" }));
    const heldState: HostDoorState = {
      hostId: "host-1",
      kind: "host-claimed",
      detail: null,
    };
    noteHostDoorState(heldState);
    const held = renderHook(() => useHostClaim("host-1", heldState), {
      wrapper: (props: { readonly children: ReactNode }) => (
        <QueryClientProvider client={heldQueryClient}>
          {props.children}
        </QueryClientProvider>
      ),
    });
    const heldKey = authQueryKeys.claimedComputers(
      mocks.auth.current,
      "user-a",
      "env-a",
    );
    await waitFor(() =>
      expect(heldQueryClient.getQueryData(heldKey)).toEqual({
        kind: "unauthorized",
      }),
    );
    act(() => mocks.auth.switchIdentity("user-b"));
    expect(mocks.read).toHaveBeenCalledTimes(1);
    held.unmount();
    heldQueryClient.clear();
  });

  it("does not dispatch a delayed A cover read with B's sign-in or cache B's answer under A", async () => {
    const oldRead = Promise.withResolvers<ClaimedComputersResult>();
    const readIdentities: (string | null)[] = [];
    mocks.read.mockImplementation((_environmentId, signal) => {
      readIdentities.push(mocks.auth.current.currentAuthEra().identity);
      return failedWhenAborted(signal, oldRead.promise);
    });
    const queryClient = newQueryClient();
    const firstState: HostDoorState = {
      hostId: "host-1",
      kind: "host-claimed",
      detail: null,
    };
    noteHostDoorState(firstState);
    const wrapper = (props: { readonly children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    );
    const first = renderHook(() => useHostClaim("host-1", firstState), {
      wrapper,
    });
    await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(1));

    const nextState: HostDoorState = {
      ...firstState,
      detail: { code: "HOST_CLAIMED_AGAIN", doorReason: "host_claimed" },
    };
    noteHostDoorState(nextState);
    const delayed = renderHook(() => useHostClaim("host-1", nextState), {
      wrapper,
    });
    act(() => mocks.auth.switchIdentity("user-b"));
    await act(async () => {
      oldRead.resolve({ kind: "ok", claims: [LATER_CLAIM] });
      await oldRead.promise;
    });

    const key = authQueryKeys.claimedComputers(
      mocks.auth.current,
      "user-a",
      "env-a",
    );
    await waitFor(() => expect(readIdentities).toEqual(["user-a"]));
    expect(queryClient.getQueryData(key)).not.toEqual({
      kind: "ok",
      claims: [LATER_CLAIM],
    });
    first.unmount();
    delayed.unmount();
  });

  it("re-reads an unverified claim after session verification lands during the rotated read", async () => {
    const verificationAtRead: number[] = [];
    const heldRecoveryRead = Promise.withResolvers<ClaimedComputersResult>();
    let verified = 0;
    mocks.read.mockImplementation((_environmentId, signal) => {
      verificationAtRead.push(verified);
      if (verificationAtRead.length === 1)
        return answer({ kind: "unauthorized" });
      if (verificationAtRead.length === 2)
        return failedWhenAborted(signal, heldRecoveryRead.promise);
      return answer({ kind: "ok", claims: [CLAIM] });
    });
    useAuthStore.setState({ status: "unverified" });
    const queryClient = newQueryClient();
    const state: HostDoorState = {
      hostId: "host-1",
      kind: "host-claimed",
      detail: null,
    };
    noteHostDoorState(state);
    const view = renderHook(() => useHostClaim("host-1", state), {
      wrapper: (props: { readonly children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          {props.children}
        </QueryClientProvider>
      ),
    });
    await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(1));
    expect(view.result.current).toBeNull();

    act(() => mocks.auth.rotateBearer());
    await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(2));
    act(() => {
      verified += 1;
      mocks.auth.verifySession();
      useAuthStore.setState({ status: "signed-in" });
    });
    await act(async () => {
      heldRecoveryRead.resolve({ kind: "unauthorized" });
      await heldRecoveryRead.promise;
    });

    await waitFor(() =>
      expect(view.result.current).toEqual({
        claimantName: "Ada",
        teamName: "Acme",
      }),
    );
    expect(verificationAtRead).toEqual([0, 0, 1]);
  });

  it("keeps the settled claimant on the cover while another team's rotated read is out", async () => {
    const heldAnswer = Promise.withResolvers<ClaimedComputersResult>();
    const reads: Array<{ environmentId: string; generation: number }> = [];
    mocks.environments.current = { environments: [ACME, BETA] };
    mocks.read.mockImplementation((environmentId, signal) => {
      reads.push({
        environmentId,
        generation: mocks.auth.current.currentAuthEra().credentialGeneration,
      });
      if (environmentId === "env-a")
        return answer({ kind: "ok", claims: [CLAIM] });
      if (reads.filter((read) => read.environmentId === "env-b").length === 1)
        return answer({ kind: "unauthorized" });
      return failedWhenAborted(signal, heldAnswer.promise);
    });
    const queryClient = newQueryClient();
    const state: HostDoorState = {
      hostId: "host-1",
      kind: "host-claimed",
      detail: null,
    };
    noteHostDoorState(state);
    const view = renderHook(() => useHostClaim("host-1", state), {
      wrapper: (props: { readonly children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          {props.children}
        </QueryClientProvider>
      ),
    });
    await waitFor(() =>
      expect(view.result.current).toEqual({
        claimantName: "Ada",
        teamName: "Acme",
      }),
    );
    await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(2));
    act(() => mocks.auth.rotateBearer());
    await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(3));
    expect(view.result.current).toEqual({
      claimantName: "Ada",
      teamName: "Acme",
    });
    expect(reads).toEqual([
      { environmentId: "env-a", generation: 1 },
      { environmentId: "env-b", generation: 1 },
      { environmentId: "env-b", generation: 2 },
    ]);

    await act(async () => {
      heldAnswer.resolve({
        kind: "ok",
        claims: [
          {
            ...CLAIM,
            claimantName: "Bo",
            claimedAt: "2026-11-14T12:00:00.000Z",
          },
        ],
      });
      await heldAnswer.promise;
    });

    await waitFor(() =>
      expect(view.result.current).toEqual({
        claimantName: "Bo",
        teamName: "Beta",
      }),
    );
  });
});
