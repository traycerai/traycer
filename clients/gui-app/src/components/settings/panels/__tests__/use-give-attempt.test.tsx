import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { HostOwnershipResult } from "@traycer-clients/shared/host-client/host-ownership";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { AuthService } from "@/lib/auth/auth-service";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { authQueryKeys, hostQueryKeys } from "@/lib/query-keys";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import {
  GIVE_ATTEMPT_ID,
  giveMoveStatus,
} from "@/components/settings/panels/__tests__/team-give-test-support";
import { useGiveAttempt } from "@/components/settings/panels/use-give-attempt";
import { useHandedGivesStore } from "@/stores/settings/handed-gives-store";

const HOST = "host-a";
const USER = "user-a";
const TEAM = "team-a";
const statusKey = hostQueryKeys.method(HOST, "environment.status", {});
const emptyStatus = environmentStatusFixture({ move: null });

function owner(kind: "team" | "user", id: string): HostOwnershipResult {
  return {
    kind: "ok",
    host: {
      hostId: HOST,
      owner: kind === "team" ? { kind, id, name: "Team" } : { kind, id },
      kind: "personal",
      remoteAccess: false,
    },
  };
}

function setup(
  answersBefore: number,
  initialStatus: Promise<typeof emptyStatus>,
) {
  const auth = new AuthService({
    runnerHost: new MockRunnerHost({
      signInUrl: "https://auth.invalid",
      authnBaseUrl: "https://auth.invalid",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    }),
  });
  const era = vi
    .spyOn(auth, "currentAuthEra")
    .mockReturnValue({ identity: USER, credentialGeneration: 1 });
  const read = vi.spyOn(auth, "readHostOwnership");
  let nextStatus = initialStatus;
  const localHost = { ...mockLocalHostEntry, hostId: HOST };
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (id) => (id === HOST ? localHost : null),
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req",
      handlers: { "environment.status": () => nextStatus },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "test" }),
  );
  const client = spine.createRequester(localHost);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const give = {
    attemptId: "attempt",
    answersBefore,
    team: { environmentId: "env-a", teamId: TEAM },
    auth,
    userId: USER,
    hostId: HOST,
  };
  const wrapper = ({ children }: { readonly children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return {
    auth,
    era,
    read,
    client,
    queryClient,
    give,
    wrapper,
    setStatus: (value: Promise<typeof emptyStatus>) => {
      nextStatus = value;
    },
  };
}

beforeEach(() => {
  useHandedGivesStore.setState({ gives: [] });
  recordNegotiatedHostManifest(HOST, {
    "environment.status": { major: 1, minor: 1 },
  });
});
afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
  vi.restoreAllMocks();
});

describe("useGiveAttempt", () => {
  it.each([
    ["target team", owner("team", TEAM), true],
    ["another team", owner("team", "other"), false],
    ["a user", owner("user", USER), false],
  ] as const)(
    "decides a cleared attempt from the owner naming %s",
    async (_label, answer, given) => {
      const status = Promise.withResolvers<typeof emptyStatus>();
      const rig = setup(0, status.promise);
      const read = Promise.withResolvers<HostOwnershipResult>();
      rig.read.mockReturnValue(read.promise);
      const hook = renderHook(() => useGiveAttempt(rig.client, rig.give), {
        wrapper: rig.wrapper,
      });
      await act(async () => {
        status.resolve(emptyStatus);
        await status.promise;
      });
      await waitFor(() => expect(rig.read).toHaveBeenCalledOnce());
      await act(async () => {
        read.resolve(answer);
        await read.promise;
      });
      await waitFor(() => expect(hook.result.current.ended).toBe(!given));
      expect(hook.result.current.given).toBe(given);
      expect(hook.result.current.confirmed).toBe(given);
      expect(hook.result.current.ended).toBe(!given);
    },
  );

  it.each([
    "not-found",
    "unauthorized",
    "network-error",
    "throw",
    "other era",
  ] as const)("retries after %s decides nothing", async (failure) => {
    const status = Promise.withResolvers<typeof emptyStatus>();
    const rig = setup(0, status.promise);
    const first = Promise.withResolvers<HostOwnershipResult>();
    const second = Promise.withResolvers<HostOwnershipResult>();
    rig.read
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    if (failure === "other era")
      rig.era.mockReturnValueOnce({
        identity: "other",
        credentialGeneration: 1,
      });
    const hook = renderHook(() => useGiveAttempt(rig.client, rig.give), {
      wrapper: rig.wrapper,
    });
    await act(async () => {
      status.resolve(emptyStatus);
      await status.promise;
    });
    if (failure !== "other era") {
      await waitFor(() => expect(rig.read).toHaveBeenCalledOnce());
      await act(async () => {
        if (failure === "throw") first.reject(new Error("offline"));
        else first.resolve({ kind: failure });
        await first.promise.catch(() => undefined);
      });
    } else {
      await waitFor(() => expect(rig.era).toHaveBeenCalled());
    }
    expect(hook.result.current.given).toBe(false);
    expect(hook.result.current.ended).toBe(false);
    if (failure === "other era")
      rig.read.mockReset().mockReturnValue(second.promise);
    const later = Promise.withResolvers<typeof emptyStatus>();
    rig.setStatus(later.promise);
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 1000);
    const refetch = rig.queryClient.invalidateQueries({ queryKey: statusKey });
    await act(async () => {
      later.resolve(emptyStatus);
      await refetch;
    });
    await waitFor(() =>
      expect(rig.read).toHaveBeenCalledTimes(failure === "other era" ? 1 : 2),
    );
    await act(async () => {
      second.resolve(owner("team", TEAM));
      await second.promise;
    });
    await waitFor(() => expect(hook.result.current.confirmed).toBe(true));
  });

  it("keeps a lost start undecided while the person owns it, then accepts the team", async () => {
    const status = Promise.withResolvers<typeof emptyStatus>();
    const rig = setup(0, status.promise);
    const reads = [
      Promise.withResolvers<HostOwnershipResult>(),
      Promise.withResolvers<HostOwnershipResult>(),
      Promise.withResolvers<HostOwnershipResult>(),
    ] as const;
    rig.read
      .mockReturnValueOnce(reads[0].promise)
      .mockReturnValueOnce(reads[1].promise)
      .mockReturnValueOnce(reads[2].promise);
    const give = { ...rig.give, attemptId: null };
    const hook = renderHook(() => useGiveAttempt(rig.client, give), {
      wrapper: rig.wrapper,
    });
    await act(async () => {
      status.resolve(emptyStatus);
      await status.promise;
    });
    await waitFor(() => expect(rig.read).toHaveBeenCalledTimes(1));
    await act(async () => {
      reads[0].resolve(owner("user", USER));
      await reads[0].promise;
    });
    expect(hook.result.current.given).toBe(false);
    expect(hook.result.current.ended).toBe(false);
    const now = Date.now();
    const clock = vi.spyOn(Date, "now");
    for (const index of [1, 2] as const) {
      const later = Promise.withResolvers<typeof emptyStatus>();
      rig.setStatus(later.promise);
      clock.mockReturnValue(now + index * 1000);
      const refetch = rig.queryClient.invalidateQueries({
        queryKey: statusKey,
      });
      await act(async () => {
        later.resolve(emptyStatus);
        await refetch;
      });
      await waitFor(() => expect(rig.read).toHaveBeenCalledTimes(index + 1));
      await act(async () => {
        reads[index].resolve(
          index === 1 ? owner("user", USER) : owner("team", TEAM),
        );
        await reads[index].promise;
      });
      if (index === 1) {
        expect(hook.result.current.ended).toBe(false);
        expect(hook.result.current.given).toBe(false);
      }
    }
    await waitFor(() => expect(hook.result.current.confirmed).toBe(true));
  });

  it.each(["this team", "another team"] as const)(
    "follows a lost start only after a status names %s",
    async (target) => {
      const status = Promise.withResolvers<typeof emptyStatus>();
      const rig = setup(0, status.promise);
      const read = Promise.withResolvers<HostOwnershipResult>();
      rig.read.mockReturnValue(read.promise);
      const give = { ...rig.give, attemptId: null };
      const hook = renderHook(() => useGiveAttempt(rig.client, give), {
        wrapper: rig.wrapper,
      });
      expect(hook.result.current.attemptId).toBeNull();
      await act(async () => {
        status.resolve(
          giveMoveStatus("running", GIVE_ATTEMPT_ID, {
            kind: "team",
            environmentId: "env-a",
            teamId: target === "this team" ? TEAM : "other",
          }),
        );
        await status.promise;
      });
      if (target === "another team") {
        await waitFor(() => expect(rig.read).toHaveBeenCalledOnce());
        await act(async () => {
          read.resolve(owner("user", USER));
          await read.promise;
        });
        expect(hook.result.current.attemptId).toBeNull();
        expect(hook.result.current.ended).toBe(false);
        return;
      }
      await waitFor(() =>
        expect(hook.result.current.attemptId).toBe(GIVE_ATTEMPT_ID),
      );
      const later = Promise.withResolvers<typeof emptyStatus>();
      rig.setStatus(later.promise);
      const refetch = rig.queryClient.invalidateQueries({
        queryKey: statusKey,
      });
      await act(async () => {
        later.resolve(emptyStatus);
        await refetch;
      });
      await waitFor(() => expect(rig.read).toHaveBeenCalledOnce());
      await act(async () => {
        read.resolve(owner("user", USER));
        await read.promise;
      });
      await waitFor(() => expect(hook.result.current.ended).toBe(true));
      expect(hook.result.current.attemptId).toBe(GIVE_ATTEMPT_ID);
    },
  );

  it("ignores a cached null answer from before the start", () => {
    const pending = Promise.withResolvers<typeof emptyStatus>();
    const rig = setup(1, pending.promise);
    rig.queryClient.setQueryData(statusKey, emptyStatus);
    const hook = renderHook(() => useGiveAttempt(rig.client, rig.give), {
      wrapper: rig.wrapper,
    });
    expect(hook.result.current.given).toBe(false);
    expect(hook.result.current.ended).toBe(false);
    expect(rig.read).not.toHaveBeenCalled();
  });

  it.each(["cached person", "previous team read"] as const)(
    "starts a new owner read after null with %s",
    async (order) => {
      const status = Promise.withResolvers<typeof emptyStatus>();
      const rig = setup(0, status.promise);
      const read = Promise.withResolvers<HostOwnershipResult>();
      if (order === "cached person")
        rig.queryClient.setQueryData(
          authQueryKeys.hostOwnership(rig.auth, USER, HOST),
          owner("user", USER),
        );
      else {
        rig.read.mockResolvedValueOnce(owner("team", TEAM));
        await rig.auth.readHostOwnership(HOST, rig.auth.currentAuthEra());
      }
      rig.read.mockReturnValueOnce(read.promise);
      const before = rig.read.mock.calls.length;
      const hook = renderHook(() => useGiveAttempt(rig.client, rig.give), {
        wrapper: rig.wrapper,
      });
      expect(rig.read).toHaveBeenCalledTimes(before);
      await act(async () => {
        status.resolve(emptyStatus);
        await status.promise;
      });
      await waitFor(() => expect(rig.read).toHaveBeenCalledTimes(before + 1));
      await act(async () => {
        read.resolve(owner("team", TEAM));
        await read.promise;
      });
      await waitFor(() => expect(hook.result.current.confirmed).toBe(true));
      expect(hook.result.current.given).toBe(true);
      expect(hook.result.current.ended).toBe(false);
    },
  );

  it("keeps a confirmed decision across a later status answer", async () => {
    const status = Promise.withResolvers<typeof emptyStatus>();
    const rig = setup(0, status.promise);
    const read = Promise.withResolvers<HostOwnershipResult>();
    rig.read.mockReturnValue(read.promise);
    const hook = renderHook(() => useGiveAttempt(rig.client, rig.give), {
      wrapper: rig.wrapper,
    });
    await act(async () => {
      status.resolve(emptyStatus);
      await status.promise;
    });
    await waitFor(() => expect(rig.read).toHaveBeenCalledOnce());
    await act(async () => {
      read.resolve(owner("team", TEAM));
      await read.promise;
    });
    await waitFor(() => expect(hook.result.current.confirmed).toBe(true));
    const later = Promise.withResolvers<typeof emptyStatus>();
    rig.setStatus(later.promise);
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 1000);
    const refetch = rig.queryClient.invalidateQueries({ queryKey: statusKey });
    await act(async () => {
      later.resolve(emptyStatus);
      await refetch;
    });
    expect(hook.result.current.confirmed).toBe(true);
    expect(hook.result.current.given).toBe(true);
    expect(hook.result.current.ended).toBe(false);
    expect(rig.read).toHaveBeenCalledOnce();
  });
});
