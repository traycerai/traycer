import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { DefaultRequestContextProvider } from "@traycer-clients/shared/auth/request-context-provider";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import {
  HostRpcError,
  HostTransportFailureError,
  type HostRequestAuthority,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  subscribeTaskHostAuthorizationReturn,
  subscribeTaskHostRefusalReset,
  useCurrentTaskHosts,
  type CurrentTaskHosts,
  useTaskHosts,
  useTaskHostsWithoutPoll,
} from "@/hooks/epic/use-task-hosts-query";
import type { ListTaskHostsResponse } from "@traycer/protocol/host/task-host-summary";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { stepAtCommit } from "@/lib/query/__tests__/step-at-commit";
import { createAppQueryClient } from "@/lib/query-client";
import { useAuthStore } from "@/stores/auth/auth-store";

// The real `useTaskHosts` over the real `useHostQuery` and a real `HostClient`,
// with the handler counting how often the host is asked.

const TASK_ID = "task-refused";
const VIEWER_ID = createAuthenticatedUserFixture(undefined).user.id;

function hostsOf(principalId: string): ListTaskHostsResponse {
  return {
    hosts: [
      {
        hostId: "host-1",
        label: null,
        principal: { kind: "user", id: principalId },
        reach: "same_principal",
        sandboxEnd: null,
      },
    ],
  };
}

/** A provider signed in as the given user, the viewer a verdict will name. */
function signedInProvider(userId: string): DefaultRequestContextProvider {
  const provider = new DefaultRequestContextProvider({ origin: "renderer" });
  const fixture = createAuthenticatedUserFixture(undefined);
  provider.setSignedIn({
    user: createAuthenticatedUserFixture({
      user: { ...fixture.user, id: userId },
    }),
    bearerToken: "tok-1",
    operationId: undefined,
    externalAbortSignal: undefined,
  });
  return provider;
}

function refusal(requestId: string): HostRpcError {
  return new HostRpcError({
    code: "FORBIDDEN",
    message: "refused",
    requestId,
    method: "epic.listTaskHosts",
    fatalDetails: null,
  });
}

/**
 * A real `HostClient` whose `epic.listTaskHosts` is the given handler, which
 * is told the credential each request carries.
 */
function mountFixture(
  listTaskHosts: (
    bearer: HostRequestAuthority["bearer"],
  ) => Promise<ListTaskHostsResponse>,
): {
  readonly spine: HostClient<HostRpcRegistry>;
  readonly client: HostClient<HostRpcRegistry>;
  readonly queryClient: QueryClient;
  readonly wrapper: (props: { readonly children: ReactNode }) => ReactNode;
} {
  const queryClient = createAppQueryClient();
  const messenger: MockHostMessenger<HostRpcRegistry> =
    new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "task-hosts",
      // The messenger records a call before it runs the handler, so the last
      // one is the request being answered.
      handlers: {
        "epic.listTaskHosts": () => {
          const call = messenger.calls.at(-1);
          if (call === undefined) {
            throw new Error("handler ran before the call was recorded");
          }
          return listTaskHosts(call.authority.bearer);
        },
      },
    });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  return {
    spine,
    client: spine.createRequester(mockLocalHostEntry),
    queryClient,
    wrapper: (props) =>
      createElement(
        QueryClientProvider,
        { client: queryClient },
        props.children,
      ),
  };
}

describe("the retries of a task-hosts read shared by its readers", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: VIEWER_ID, username: VIEWER_ID },
    });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    useAuthStore.setState(useAuthStore.getInitialState(), true);
  });

  function lostConnection(): HostTransportFailureError {
    return new HostTransportFailureError({
      code: "RPC_ERROR",
      message: "Lost the connection to this computer.",
      requestId: "task-hosts",
      method: "epic.listTaskHosts",
      fatalDetails: null,
    });
  }

  it("keeps retrying while a polling reader holds the read, and stops after three retries once only the non-polling reader is left", async () => {
    const requests = { value: 0 };
    const { client, wrapper } = mountFixture(() => {
      requests.value += 1;
      return Promise.reject(lostConnection());
    });
    const polling = renderHook(() => useTaskHosts(client, TASK_ID), {
      wrapper,
    });
    renderHook(() => useTaskHostsWithoutPoll(client, TASK_ID, true), {
      wrapper,
    });

    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(requests.value).toBeGreaterThan(4);

    polling.unmount();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    const settled = requests.value;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(requests.value).toBe(settled);
  });

  it("keeps retrying a read the non-polling reader started, still in flight, once a polling reader mounts", async () => {
    const requests = { value: 0 };
    let failFirst: () => void = () => undefined;
    const { client, queryClient, wrapper } = mountFixture(() => {
      requests.value += 1;
      if (requests.value === 1) {
        return new Promise<ListTaskHostsResponse>((_resolve, reject) => {
          failFirst = () => reject(lostConnection());
        });
      }
      return Promise.reject(lostConnection());
    });
    renderHook(() => useTaskHostsWithoutPoll(client, TASK_ID, true), {
      wrapper,
    });
    await vi.waitFor(() => {
      expect(requests.value).toBe(1);
    });
    renderHook(() => useTaskHosts(client, TASK_ID), { wrapper });
    expect(requests.value).toBe(1);

    failFirst();
    let mostFailures = 0;
    for (let step = 0; step < 12; step += 1) {
      await vi.advanceTimersByTimeAsync(10_000);
      const failures = queryClient
        .getQueryCache()
        .findAll({
          predicate: (query) => query.queryKey[2] === "epic.listTaskHosts",
        })
        .at(0)?.state.fetchFailureCount;
      mostFailures = Math.max(mostFailures, failures ?? 0);
    }

    expect(mostFailures).toBeGreaterThanOrEqual(5);
    expect(requests.value).toBeGreaterThan(4);
  });
});

describe("the hosts a reader acts on after cloud authorization returns", () => {
  beforeEach(() => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: VIEWER_ID, username: VIEWER_ID },
    });
  });

  afterEach(() => {
    cleanup();
    useAuthStore.setState(useAuthStore.getInitialState(), true);
  });

  it("names no host from an answer sent before the return until a read sent since has answered", async () => {
    const answers: Array<(hosts: ListTaskHostsResponse) => void> = [];
    const { client, queryClient, wrapper } = mountFixture(
      () =>
        new Promise<ListTaskHostsResponse>((resolve) => {
          answers.push(resolve);
        }),
    );
    const unsubscribe = subscribeTaskHostAuthorizationReturn({ queryClient });
    try {
      const reader = renderHook(
        () => useCurrentTaskHosts(client, TASK_ID, true),
        { wrapper },
      );
      await vi.waitFor(() => {
        expect(answers).toHaveLength(1);
      });
      act(() => {
        answers[0]?.(hostsOf(VIEWER_ID));
      });
      await vi.waitFor(() => {
        expect(reader.result.current.hosts?.map((host) => host.hostId)).toEqual(
          ["host-1"],
        );
      });

      act(() => {
        useAuthStore.setState({ status: "unverified" });
      });
      act(() => {
        useAuthStore.setState({ status: "signed-in" });
      });
      await vi.waitFor(() => {
        expect(answers).toHaveLength(2);
      });
      expect(reader.result.current.hosts).toBeUndefined();

      act(() => {
        answers[1]?.(hostsOf(VIEWER_ID));
      });
      await vi.waitFor(() => {
        expect(reader.result.current.hosts?.map((host) => host.hostId)).toEqual(
          ["host-1"],
        );
      });
    } finally {
      unsubscribe();
    }
  });

  function hostsNamed(...hostIds: string[]): ListTaskHostsResponse {
    return {
      hosts: hostIds.map((hostId) => ({
        hostId,
        label: null,
        principal: { kind: "user" as const, id: VIEWER_ID },
        reach: "same_principal" as const,
        sandboxEnd: null,
      })),
    };
  }

  function namedBy(reader: {
    readonly result: { readonly current: CurrentTaskHosts };
  }): string[] | undefined {
    return reader.result.current.hosts?.map((host) => host.hostId);
  }

  function taskHostsEntry(queryClient: QueryClient) {
    return queryClient
      .getQueryCache()
      .findAll({
        predicate: (query) => query.queryKey[2] === "epic.listTaskHosts",
      })
      .at(0);
  }

  function lossReturnAndVerification(provider: {
    readonly announceSessionVerified: () => void;
  }): void {
    act(() => {
      useAuthStore.setState({ status: "unverified" });
      useAuthStore.setState({ status: "signed-in" });
      provider.announceSessionVerified();
    });
  }

  it("keeps a pre-loss answer that resolved but had not been stored out of the new era", async () => {
    const answers: Array<(hosts: ListTaskHostsResponse) => void> = [];
    const { client, queryClient, wrapper } = mountFixture(
      () =>
        new Promise<ListTaskHostsResponse>((resolve) => {
          answers.push(resolve);
        }),
    );
    const provider = signedInProvider(VIEWER_ID);
    const stopReturn = subscribeTaskHostAuthorizationReturn({ queryClient });
    const stopReset = subscribeTaskHostRefusalReset({
      requestContextProvider: provider,
      queryClient,
    });
    try {
      const reader = renderHook(
        () => useCurrentTaskHosts(client, TASK_ID, true),
        { wrapper },
      );
      await vi.waitFor(() => {
        expect(answers).toHaveLength(1);
      });

      stepAtCommit(taskHostsEntry(queryClient), () => {
        lossReturnAndVerification(provider);
      });
      answers[0]?.(hostsNamed("host-c"));
      await vi.waitFor(() => {
        expect(answers).toHaveLength(2);
      });
      await act(async () => {
        // The return's re-ask runs in a microtask.
        await Promise.resolve();
      });
      expect(answers).toHaveLength(2);
      expect(namedBy(reader)).toBeUndefined();

      act(() => {
        answers[1]?.(hostsNamed("host-d"));
      });
      await vi.waitFor(() => {
        expect(namedBy(reader)).toEqual(["host-d"]);
      });
      // A further re-ask would leave only after the preflight and its awaits.
      await act(
        () =>
          new Promise<void>((resolve) => {
            setTimeout(resolve, 0);
          }),
      );
      expect(answers).toHaveLength(2);
    } finally {
      stopReset();
      stopReturn();
      provider.dispose();
    }
  });

  it("asks once for the new era when its reader is enabled again, and keeps a late pre-loss answer out, when the reader was disabled at the loss", async () => {
    const answers: Array<(hosts: ListTaskHostsResponse) => void> = [];
    const { client, queryClient, wrapper } = mountFixture(
      () =>
        new Promise<ListTaskHostsResponse>((resolve) => {
          answers.push(resolve);
        }),
    );
    const provider = signedInProvider(VIEWER_ID);
    const stopReturn = subscribeTaskHostAuthorizationReturn({ queryClient });
    const stopReset = subscribeTaskHostRefusalReset({
      requestContextProvider: provider,
      queryClient,
    });
    try {
      const reader = renderHook(
        ({ enabled }: { readonly enabled: boolean }) =>
          useCurrentTaskHosts(client, TASK_ID, enabled),
        { wrapper, initialProps: { enabled: true } },
      );
      await vi.waitFor(() => {
        expect(answers).toHaveLength(1);
      });

      stepAtCommit(taskHostsEntry(queryClient), () => {
        reader.rerender({ enabled: false });
        lossReturnAndVerification(provider);
      });
      answers[0]?.(hostsNamed("host-c"));
      await vi.waitFor(() => {
        expect(queryClient.isFetching()).toBe(0);
      });
      await act(async () => {
        // The return's re-ask runs in a microtask.
        await Promise.resolve();
      });
      expect(answers).toHaveLength(1);
      expect(namedBy(reader)).toBeUndefined();

      reader.rerender({ enabled: true });
      await vi.waitFor(() => {
        expect(answers).toHaveLength(2);
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(answers).toHaveLength(2);
      expect(namedBy(reader)).toBeUndefined();

      act(() => {
        answers[1]?.(hostsNamed("host-d"));
      });
      await vi.waitFor(() => {
        expect(namedBy(reader)).toEqual(["host-d"]);
      });
    } finally {
      stopReset();
      stopReturn();
      provider.dispose();
    }
  });

  it.each([
    {
      change: "the return is stopped",
      afterReturn: (stop: () => void) => {
        stop();
      },
    },
    {
      change: "the viewer changes",
      afterReturn: () => {
        useAuthStore.setState({
          contextMetadata: { userId: "someone-else", username: "someone-else" },
        });
      },
    },
  ])(
    "does not re-ask the task's hosts for a return that is overtaken in the same turn: $change",
    async ({ afterReturn }) => {
      const answers: Array<(hosts: ListTaskHostsResponse) => void> = [];
      const { client, queryClient, wrapper } = mountFixture(
        () =>
          new Promise<ListTaskHostsResponse>((resolve) => {
            answers.push(resolve);
          }),
      );
      const stop = subscribeTaskHostAuthorizationReturn({ queryClient });
      try {
        const reader = renderHook(
          () => useCurrentTaskHosts(client, TASK_ID, true),
          { wrapper },
        );
        await vi.waitFor(() => {
          expect(answers).toHaveLength(1);
        });
        act(() => {
          answers[0]?.(hostsNamed("host-c"));
        });
        await vi.waitFor(() => {
          expect(queryClient.isFetching()).toBe(0);
        });
        reader.unmount();
        const entry = queryClient
          .getQueryCache()
          .findAll({
            predicate: (query) => query.queryKey[2] === "epic.listTaskHosts",
          })
          .at(0);

        await act(async () => {
          useAuthStore.setState({ status: "unverified" });
          useAuthStore.setState({ status: "signed-in" });
          afterReturn(stop);
          // The return's re-ask runs in a microtask.
          await Promise.resolve();
        });

        expect(entry?.state.isInvalidated).toBe(false);
        expect(answers).toHaveLength(1);
      } finally {
        stop();
      }
    },
  );

  it.each([
    { read: "a pre-loss read in flight", answered: false },
    { read: "an answered read", answered: true },
  ])(
    "asks once for the new era when the loss, the return and the verified session come in one turn, with $read",
    async ({ answered }) => {
      const answers: Array<(hosts: ListTaskHostsResponse) => void> = [];
      const { client, queryClient, wrapper } = mountFixture(
        () =>
          new Promise<ListTaskHostsResponse>((resolve) => {
            answers.push(resolve);
          }),
      );
      const provider = signedInProvider(VIEWER_ID);
      const stopReturn = subscribeTaskHostAuthorizationReturn({ queryClient });
      const stopReset = subscribeTaskHostRefusalReset({
        requestContextProvider: provider,
        queryClient,
      });
      try {
        renderHook(() => useCurrentTaskHosts(client, TASK_ID, true), {
          wrapper,
        });
        await vi.waitFor(() => {
          expect(answers).toHaveLength(1);
        });
        if (answered) {
          act(() => {
            answers[0]?.(hostsNamed("host-c"));
          });
          await vi.waitFor(() => {
            expect(queryClient.isFetching()).toBe(0);
          });
        }

        act(() => {
          useAuthStore.setState({ status: "unverified" });
          useAuthStore.setState({ status: "signed-in" });
          provider.announceSessionVerified();
        });
        await vi.waitFor(() => {
          expect(answers).toHaveLength(2);
        });
        await vi.waitFor(() => {
          expect(queryClient.isFetching()).toBe(1);
        });

        expect(answers).toHaveLength(2);
      } finally {
        stopReset();
        stopReturn();
        provider.dispose();
      }
    },
  );
});

describe("subscribeTaskHostRefusalReset", () => {
  beforeEach(() => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: VIEWER_ID, username: VIEWER_ID },
    });
  });

  afterEach(() => {
    cleanup();
    useAuthStore.setState(useAuthStore.getInitialState(), true);
  });

  it("refetches a still-mounted refused read when the session is announced verified", async () => {
    // The verdict is withdrawn and returns inside one act, so the observer
    // never renders disabled: the reset is the only thing that can start the
    // refetch, and it must still reach a read it has just returned to pending.
    const hostRefuses = { value: true };
    const requests = { value: 0 };
    const { client, queryClient, wrapper } = mountFixture(() => {
      requests.value += 1;
      return hostRefuses.value
        ? Promise.reject(refusal(`task-hosts-${String(requests.value)}`))
        : Promise.resolve(hostsOf(VIEWER_ID));
    });
    const provider = signedInProvider(VIEWER_ID);
    const unsubscribe = subscribeTaskHostRefusalReset({
      requestContextProvider: provider,
      queryClient,
    });

    const mounted = renderHook(() => useTaskHosts(client, TASK_ID), {
      wrapper,
    });
    await vi.waitFor(() => {
      expect(mounted.result.current.isError).toBe(true);
    });

    hostRefuses.value = false;
    act(() => {
      useAuthStore.setState({ status: "unverified" });
      useAuthStore.setState({ status: "signed-in" });
      provider.announceSessionVerified();
    });

    // The reset runs once the cancel of the picked reads resolves, so wait for
    // its outcome: the refetch it allows, not an idle pending read.
    await vi.waitFor(() => {
      expect(requests.value).toBe(2);
      expect(mounted.result.current.data?.hosts[0]?.hostId).toBe("host-1");
    });
    expect(mounted.result.current.isError).toBe(false);

    unsubscribe();
    provider.dispose();
  });

  it("refetches a refused read held only by the non-polling reader when the session is announced verified", async () => {
    const hostRefuses = { value: true };
    const requests = { value: 0 };
    const { client, queryClient, wrapper } = mountFixture(() => {
      requests.value += 1;
      return hostRefuses.value
        ? Promise.reject(refusal(`task-hosts-${String(requests.value)}`))
        : Promise.resolve(hostsOf(VIEWER_ID));
    });
    const provider = signedInProvider(VIEWER_ID);
    const unsubscribe = subscribeTaskHostRefusalReset({
      requestContextProvider: provider,
      queryClient,
    });

    const mounted = renderHook(
      () => useTaskHostsWithoutPoll(client, TASK_ID, true),
      { wrapper },
    );
    await vi.waitFor(() => {
      expect(mounted.result.current.isError).toBe(true);
    });

    hostRefuses.value = false;
    act(() => {
      useAuthStore.setState({ status: "unverified" });
      useAuthStore.setState({ status: "signed-in" });
      provider.announceSessionVerified();
    });

    await vi.waitFor(() => {
      expect(requests.value).toBe(2);
      expect(mounted.result.current.data?.hosts[0]?.hostId).toBe("host-1");
    });

    unsubscribe();
    provider.dispose();
  });

  it("re-asks a read still in flight when the verdict returns, so a refusal that settles afterwards does not stay terminal", async () => {
    const heldRefusal = Promise.withResolvers<ListTaskHostsResponse>();
    const requests = { value: 0 };
    const { client, queryClient, wrapper } = mountFixture(() => {
      requests.value += 1;
      return requests.value === 1
        ? heldRefusal.promise
        : Promise.resolve(hostsOf(VIEWER_ID));
    });
    const provider = signedInProvider(VIEWER_ID);
    const unsubscribe = subscribeTaskHostRefusalReset({
      requestContextProvider: provider,
      queryClient,
    });

    const mounted = renderHook(() => useTaskHosts(client, TASK_ID), {
      wrapper,
    });
    await vi.waitFor(() => {
      expect(requests.value).toBe(1);
      expect(mounted.result.current.isFetching).toBe(true);
    });

    act(() => {
      provider.announceSessionVerified();
    });
    heldRefusal.reject(refusal("task-hosts-1"));

    await vi.waitFor(() => {
      expect(requests.value).toBe(2);
      expect(mounted.result.current.data?.hosts[0]?.hostId).toBe("host-1");
    });
    expect(mounted.result.current.isError).toBe(false);

    unsubscribe();
    provider.dispose();
  });

  it("does not refetch a viewer's read under a newer viewer's credential that commits right after the verdict", async () => {
    useAuthStore.setState({
      contextMetadata: { userId: "viewer-a", username: "viewer-a" },
    });
    const viewerBContext = createRequestContextFixture({
      origin: "renderer",
      bearerToken: "tok-b",
    });
    const heldFirst = Promise.withResolvers<ListTaskHostsResponse>();
    const requests = { value: 0, carryingViewerB: 0 };
    const { spine, client, queryClient, wrapper } = mountFixture((bearer) => {
      requests.value += 1;
      if (bearer === viewerBContext.credentials) {
        requests.carryingViewerB += 1;
      }
      if (requests.value === 1) return heldFirst.promise;
      // The host answers for the credential the request carries.
      return Promise.resolve(
        hostsOf(
          bearer === viewerBContext.credentials ? "viewer-b" : "viewer-a",
        ),
      );
    });
    const provider = signedInProvider("viewer-a");
    const unsubscribe = subscribeTaskHostRefusalReset({
      requestContextProvider: provider,
      queryClient,
    });

    const mounted = renderHook(() => useTaskHosts(client, TASK_ID), {
      wrapper,
    });
    await vi.waitFor(() => {
      expect(requests.value).toBe(1);
      expect(mounted.result.current.isFetching).toBe(true);
    });

    // The next viewer's credential commits in the same turn as the verdict,
    // ahead of the store viewer the A observer is still keyed to.
    act(() => {
      provider.announceSessionVerified();
      spine.setRequestContext(viewerBContext);
    });
    heldFirst.reject(refusal("task-hosts-1"));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    // The store still names viewer A, so no observer is keyed to B: a request
    // carrying B's credential could only be a refetch of A's read.
    expect(requests.carryingViewerB).toBe(0);
    const viewerAReads = queryClient
      .getQueryCache()
      .findAll({ predicate: (query) => query.queryKey.at(-1) === "viewer-a" });
    expect(viewerAReads).toHaveLength(1);
    expect(viewerAReads[0]?.state.data).not.toEqual(hostsOf("viewer-b"));

    unsubscribe();
    provider.dispose();
  });

  it("resets a failed read in the turn the verdict is announced", async () => {
    const requests = { value: 0 };
    const { client, queryClient, wrapper } = mountFixture(() => {
      requests.value += 1;
      return requests.value === 1
        ? Promise.reject(refusal("task-hosts-1"))
        : Promise.resolve(hostsOf(VIEWER_ID));
    });
    const provider = signedInProvider(VIEWER_ID);
    const unsubscribe = subscribeTaskHostRefusalReset({
      requestContextProvider: provider,
      queryClient,
    });

    const mounted = renderHook(() => useTaskHosts(client, TASK_ID), {
      wrapper,
    });
    await vi.waitFor(() => {
      expect(mounted.result.current.isError).toBe(true);
    });

    act(() => {
      provider.announceSessionVerified();
      const reads = queryClient.getQueryCache().findAll({
        predicate: (query) => query.queryKey.at(-1) === VIEWER_ID,
      });
      expect(reads.map((read) => read.state.status)).toEqual(["pending"]);
      expect(reads.map((read) => read.state.fetchStatus)).toEqual(["fetching"]);
    });
    await vi.waitFor(() => {
      expect(mounted.result.current.data?.hosts[0]?.hostId).toBe("host-1");
    });

    unsubscribe();
    provider.dispose();
  });

  it("leaves another viewer's failed read alone when the verdict names a different viewer", async () => {
    useAuthStore.setState({
      contextMetadata: { userId: "viewer-a", username: "viewer-a" },
    });
    const requests = { value: 0 };
    const { client, queryClient, wrapper } = mountFixture(() => {
      requests.value += 1;
      return Promise.reject(refusal(`task-hosts-${String(requests.value)}`));
    });
    const provider = signedInProvider("viewer-b");
    const unsubscribe = subscribeTaskHostRefusalReset({
      requestContextProvider: provider,
      queryClient,
    });

    const mounted = renderHook(() => useTaskHosts(client, TASK_ID), {
      wrapper,
    });
    await vi.waitFor(() => {
      expect(mounted.result.current.isError).toBe(true);
    });

    act(() => {
      provider.announceSessionVerified();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    expect(requests.value).toBe(1);
    expect(mounted.result.current.isError).toBe(true);

    unsubscribe();
    provider.dispose();
  });
});
