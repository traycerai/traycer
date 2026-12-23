import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type {
  HostListItem,
  HostOwnerPrincipal,
} from "@traycer/protocol/host/host-status";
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
import { keyedSeen } from "@/lib/persist/keyed-seen-store";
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
    toastInfo: vi.fn(),
    auth,
    read,
    hosts: { current: { hosts: [] as unknown[] }, updatedAt: 1 },
    environments: { current: { environments: [] as unknown[] } },
  };
});

vi.mock("sonner", async (importOriginal) => ({
  ...(await importOriginal<typeof import("sonner")>()),
  toast: {
    info: mocks.toastInfo,
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
    message: vi.fn(),
    dismiss: vi.fn(),
  },
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => ({ auth: mocks.auth.current }),
}));
vi.mock("@/hooks/auth/use-registered-hosts-query", () => ({
  useRegisteredHosts: () => ({
    data: mocks.hosts.current,
    dataUpdatedAt: mocks.hosts.updatedAt,
  }),
}));
vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({
    data: mocks.environments.current,
  }),
}));
vi.mock("@/hooks/host/use-host-lease", () => ({
  useHostLeases: () => [],
}));

import { useHostClaim } from "@/hooks/host/use-host-claim";
import { useClaimedComputerNotice } from "@/hooks/teams/use-claimed-computer-notice";
import {
  useClaimNoticesToldStore,
  useOwnClaimsStore,
} from "@/stores/hosts/claimed-computer-notice-store";

const ADA_SENTENCE = "Ada claimed this computer. It no longer belongs to Acme.";
const BO_SENTENCE = "Bo claimed this computer. It no longer belongs to Acme.";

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

function teamHost(hostId: string): HostListItem {
  const owner: HostOwnerPrincipal = {
    kind: "team",
    id: "team-a",
    name: "Acme",
  };
  return {
    hostId,
    displayName: hostId,
    platform: "linux",
    kind: "machine",
    publicKey: `pk-${hostId}`,
    createdAt: "2026-10-01T00:00:00.000Z",
    status: {
      connectivity: "connectable",
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "1.5.0",
      lastSeenAt: "2026-10-09T00:00:00.000Z",
    },
    updatePolicy: "manual",
    sandboxState: null,
    sandboxFrozen: false,
    profile: "agent",
    owner,
  };
}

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

function mount() {
  return mountWith(newQueryClient());
}

function mountWith(queryClient: QueryClient) {
  return renderHook(() => useClaimedComputerNotice(), {
    wrapper: (props: { readonly children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    ),
  });
}

function claimedEntryKey(): readonly unknown[] {
  return authQueryKeys.claimedComputers(mocks.auth.current, "user-a", "env-a");
}

function toldFor(userId: string, claim: ClaimedComputer): boolean {
  return keyedSeen(
    useClaimNoticesToldStore.getState().seen,
    userId,
    `${claim.hostId}@${claim.claimedAt}`,
  );
}

beforeEach(() => {
  window.localStorage.clear();
  useClaimNoticesToldStore.setState({ seen: {} });
  useOwnClaimsStore.setState({ byViewer: {} });
  mocks.auth.resetSignals();
  mocks.auth.resetService();
  mocks.hosts.current = { hosts: [] };
  mocks.hosts.updatedAt = 1;
  mocks.environments.current = { environments: [ACME] };
  mocks.read.mockReset();
  mocks.toastInfo.mockReset();
  signIn("user-a");
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useHostDoorStateStore.setState({ byHost: new Map() });
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
});

describe("useClaimedComputerNotice", () => {
  it("tells an untold claim on sign-in on a device that has seen no list, and not at the next sign-in", async () => {
    mocks.read.mockImplementation(() =>
      answer({ kind: "ok", claims: [CLAIM] }),
    );

    const view = mount();
    await waitFor(() =>
      expect(mocks.toastInfo).toHaveBeenCalledExactlyOnceWith(ADA_SENTENCE, {
        id: "claimed-computer:host-1@2026-11-14T10:00:00.000Z",
      }),
    );
    expect(mocks.read).toHaveBeenCalledWith("env-a", expect.any(AbortSignal));

    mocks.read.mockImplementation(() =>
      answer({ kind: "ok", claims: [LATER_CLAIM, CLAIM] }),
    );
    act(() => {
      useAuthStore.setState({ status: "signed-out", contextMetadata: null });
    });
    view.rerender();
    act(() => {
      signIn("user-a");
    });
    view.rerender();
    await waitFor(() =>
      expect(mocks.toastInfo).toHaveBeenLastCalledWith(BO_SENTENCE, {
        id: "claimed-computer:host-2@2026-11-14T11:00:00.000Z",
      }),
    );
    expect(mocks.toastInfo).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["failed", { kind: "failed" }],
    ["unauthorized", { kind: "unauthorized" }],
  ] as const)(
    "keeps an %s read waiting and tells the claim when the list refresh reads again",
    async (_kind, firstAnswer) => {
      mocks.read.mockImplementationOnce(() => answer(firstAnswer));
      const view = mount();
      await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(1));
      expect(mocks.toastInfo).not.toHaveBeenCalled();

      mocks.read.mockImplementation(() =>
        answer({ kind: "ok", claims: [CLAIM] }),
      );
      mocks.hosts.updatedAt = 2;
      view.rerender();

      await waitFor(() =>
        expect(mocks.toastInfo).toHaveBeenCalledExactlyOnceWith(ADA_SENTENCE, {
          id: "claimed-computer:host-1@2026-11-14T10:00:00.000Z",
        }),
      );
    },
  );

  it("reads again when a team computer leaves the list", async () => {
    mocks.hosts.current = { hosts: [teamHost("host-1")] };
    mocks.read.mockImplementationOnce(() => answer({ kind: "ok", claims: [] }));
    const view = mount();
    await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(1));

    mocks.read.mockImplementation(() =>
      answer({ kind: "ok", claims: [CLAIM] }),
    );
    mocks.hosts.current = { hosts: [] };
    mocks.hosts.updatedAt = 2;
    view.rerender();

    await waitFor(() =>
      expect(mocks.toastInfo).toHaveBeenCalledExactlyOnceWith(ADA_SENTENCE, {
        id: "claimed-computer:host-1@2026-11-14T10:00:00.000Z",
      }),
    );
    expect(mocks.read).toHaveBeenCalledTimes(2);
  });

  it("reads again when a team computer leaves the list while the sign-in read is still out", async () => {
    mocks.hosts.current = { hosts: [teamHost("host-1")] };
    let finishSignIn: (result: ClaimedComputersResult) => void = () =>
      undefined;
    mocks.read.mockImplementationOnce((_environmentId, signal) =>
      failedWhenAborted(
        signal,
        new Promise((resolve) => {
          finishSignIn = resolve;
        }),
      ),
    );
    let finishDeparture: (result: ClaimedComputersResult) => void = () =>
      undefined;
    mocks.read.mockImplementationOnce((_environmentId, signal) =>
      failedWhenAborted(
        signal,
        new Promise((resolve) => {
          finishDeparture = resolve;
        }),
      ),
    );
    const view = mount();
    await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(1));

    mocks.hosts.current = { hosts: [] };
    mocks.hosts.updatedAt = 2;
    view.rerender();

    act(() => {
      finishSignIn({ kind: "ok", claims: [] });
    });
    await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(2));
    act(() => {
      finishDeparture({ kind: "ok", claims: [CLAIM] });
    });
    await waitFor(() =>
      expect(mocks.toastInfo).toHaveBeenCalledExactlyOnceWith(ADA_SENTENCE, {
        id: "claimed-computer:host-1@2026-11-14T10:00:00.000Z",
      }),
    );
    expect(mocks.read).toHaveBeenCalledTimes(2);
  });

  it("leaves another reader's first read of the team to finish, and reads after it", async () => {
    let finishOther: (result: ClaimedComputersResult) => void = () => undefined;
    mocks.read.mockImplementationOnce((_environmentId, signal) =>
      failedWhenAborted(
        signal,
        new Promise((resolve) => {
          finishOther = resolve;
        }),
      ),
    );
    mocks.read.mockImplementationOnce(() =>
      answer({ kind: "ok", claims: [CLAIM] }),
    );
    const queryClient = newQueryClient();
    const other = queryClient.fetchQuery({
      queryKey: claimedEntryKey(),
      queryFn: ({ signal }) => mocks.read("env-a", signal),
    });
    mountWith(queryClient);

    act(() => {
      finishOther({ kind: "ok", claims: [] });
    });
    await expect(other).resolves.toEqual({ kind: "ok", claims: [] });
    await waitFor(() =>
      expect(mocks.toastInfo).toHaveBeenCalledExactlyOnceWith(ADA_SENTENCE, {
        id: "claimed-computer:host-1@2026-11-14T10:00:00.000Z",
      }),
    );
    expect(mocks.read).toHaveBeenCalledTimes(2);
  });

  it("reads again when another reader cancels its first read of the team and reads it itself", async () => {
    mocks.read.mockImplementationOnce(heldUntilAborted);
    mocks.read.mockImplementation(() =>
      answer({ kind: "ok", claims: [CLAIM] }),
    );
    const queryClient = newQueryClient();
    mountWith(queryClient);
    await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(1));

    await act(async () => {
      await queryClient.cancelQueries({
        queryKey: claimedEntryKey(),
        exact: true,
      });
      await queryClient.fetchQuery({
        queryKey: claimedEntryKey(),
        queryFn: ({ signal }) => mocks.read("env-a", signal),
        staleTime: 0,
      });
    });
    await waitFor(() =>
      expect(mocks.toastInfo).toHaveBeenCalledExactlyOnceWith(ADA_SENTENCE, {
        id: "claimed-computer:host-1@2026-11-14T10:00:00.000Z",
      }),
    );
  });

  it("reads again when another reader cancels a later read, which reverts to the earlier answer", async () => {
    mocks.hosts.current = { hosts: [teamHost("host-1")] };
    mocks.read.mockImplementationOnce(() => answer({ kind: "ok", claims: [] }));
    mocks.read.mockImplementationOnce(heldUntilAborted);
    mocks.read.mockImplementationOnce(() =>
      answer({ kind: "ok", claims: [CLAIM] }),
    );
    const queryClient = newQueryClient();
    const view = mountWith(queryClient);
    await waitFor(() =>
      expect(queryClient.getQueryData(claimedEntryKey())).toEqual({
        kind: "ok",
        claims: [],
      }),
    );

    mocks.hosts.current = { hosts: [] };
    mocks.hosts.updatedAt = 2;
    view.rerender();
    await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(2));
    act(() => {
      void queryClient.cancelQueries({
        queryKey: claimedEntryKey(),
        exact: true,
      });
    });
    await waitFor(() =>
      expect(mocks.toastInfo).toHaveBeenCalledExactlyOnceWith(ADA_SENTENCE, {
        id: "claimed-computer:host-1@2026-11-14T10:00:00.000Z",
      }),
    );
    expect(mocks.read).toHaveBeenCalledTimes(3);
  });
  it("tells nothing, and records nothing, when the account switches while the read waits", async () => {
    let finish: (result: ClaimedComputersResult) => void = () => undefined;
    mocks.read.mockImplementationOnce((_environmentId, signal) =>
      failedWhenAborted(
        signal,
        new Promise((resolve) => {
          finish = resolve;
        }),
      ),
    );
    let finishB: (result: ClaimedComputersResult) => void = () => undefined;
    mocks.read.mockImplementationOnce((_environmentId, signal) =>
      failedWhenAborted(
        signal,
        new Promise((resolve) => {
          finishB = resolve;
        }),
      ),
    );
    const view = mount();
    await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(1));

    act(() => {
      signIn("user-b");
    });
    view.rerender();
    await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(2));
    act(() => {
      finish({ kind: "ok", claims: [CLAIM] });
    });
    act(() => {
      finishB({ kind: "ok", claims: [LATER_CLAIM] });
    });

    await waitFor(() =>
      expect(mocks.toastInfo).toHaveBeenCalledExactlyOnceWith(BO_SENTENCE, {
        id: "claimed-computer:host-2@2026-11-14T11:00:00.000Z",
      }),
    );
    expect(toldFor("user-a", CLAIM)).toBe(false);
    expect(toldFor("user-b", CLAIM)).toBe(false);
  });

  it("tells the signed-in claimant about a claim from another computer", async () => {
    const ownClaim = { ...CLAIM, claimantName: "user-a" };
    mocks.read.mockImplementation(() =>
      answer({ kind: "ok", claims: [ownClaim] }),
    );

    mount();
    await waitFor(() =>
      expect(mocks.toastInfo).toHaveBeenCalledExactlyOnceWith(
        "user-a claimed this computer. It no longer belongs to Acme.",
        { id: `claimed-computer:${ownClaim.hostId}@${ownClaim.claimedAt}` },
      ),
    );
  });

  it.each([
    ["no matching claim", { kind: "ok", claims: [] }],
    ["a not-found answer", { kind: "not-found" }],
  ] as const)("does not tell a claim after %s", async (_case, result) => {
    mocks.read.mockImplementation(() => answer(result));

    mount();
    await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(1));
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.toastInfo).not.toHaveBeenCalled();
  });
});

function keyOf(argument: unknown): readonly unknown[] | null {
  const key: unknown =
    typeof argument === "object" &&
    argument !== null &&
    !Array.isArray(argument)
      ? Reflect.get(argument, "queryKey")
      : argument;
  return Array.isArray(key) ? key.map((part: unknown) => part) : null;
}

describe("useClaimedComputerNotice beside a claimed computer's cover", () => {
  afterEach(() => {
    useHostDoorStateStore.setState({ byHost: new Map() });
  });

  it("tells the claim once and lets the cover name the claimant, neither touching the other's read", async () => {
    mocks.read.mockImplementation(() =>
      answer({ kind: "ok", claims: [CLAIM] }),
    );
    const queryClient = newQueryClient();
    const writers = [
      vi.spyOn(queryClient, "setQueryData"),
      vi.spyOn(queryClient, "resetQueries"),
      vi.spyOn(queryClient, "removeQueries"),
      vi.spyOn(queryClient, "cancelQueries"),
      vi.spyOn(queryClient, "invalidateQueries"),
    ];
    const state: HostDoorState = {
      hostId: "host-1",
      kind: "host-claimed",
      detail: null,
    };
    noteHostDoorState(state);

    const view = renderHook(
      () => {
        useClaimedComputerNotice();
        return useHostClaim("host-1", state);
      },
      {
        wrapper: (props: { readonly children: ReactNode }) => (
          <QueryClientProvider client={queryClient}>
            {props.children}
          </QueryClientProvider>
        ),
      },
    );

    await waitFor(() =>
      expect(view.result.current).toEqual({
        claimantName: "Ada",
        teamName: "Acme",
      }),
    );
    await waitFor(() =>
      expect(mocks.toastInfo).toHaveBeenCalledExactlyOnceWith(ADA_SENTENCE, {
        id: "claimed-computer:host-1@2026-11-14T10:00:00.000Z",
      }),
    );
    expect(mocks.read).toHaveBeenCalledTimes(2);
    expect(queryClient.getQueryData(claimedEntryKey())).toEqual({
      kind: "ok",
      claims: [CLAIM],
    });
    const entry = claimedEntryKey();
    const touched = writers.flatMap((spy) =>
      spy.mock.calls.filter((call) => {
        const key = keyOf(call[0]);
        return (
          key !== null && entry.every((part, i) => Object.is(part, key[i]))
        );
      }),
    );
    expect(touched).toEqual([]);
  });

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
