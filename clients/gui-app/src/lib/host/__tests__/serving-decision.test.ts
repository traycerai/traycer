import { keylessDirectoryPq } from "@traycer-clients/shared/test-fixtures/remote-host-identity";
import { act, renderHook } from "@testing-library/react";
import { QueryObserver } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { poolHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  createHostRpcTierPlan,
  hostRpcServingTierHostId,
} from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  recordNegotiatedStreamMethodVersions,
  resetNegotiatedStreamVersions,
} from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import { CURRENT_TEAM_COMPUTER_METHODS } from "@traycer-clients/shared/test-fixtures/account-wide-manifest";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import { queryClient } from "@/lib/query-client";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import {
  readHostServingDecision,
  useHostServingDecision,
} from "@/lib/host/serving-decision";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { LIST_CLOUD_TASKS_REQUEST } from "@/lib/cloud-epic-tasks-query";
import { cloudEpicTasksQueryKey } from "@/lib/cloud-epic-tasks-query/query";

const teamComputer: HostDirectoryEntry = {
  hostId: "team-computer",
  label: "Team computer",
  kind: "remote",
  websocketUrl: "wss://team-computer.test/rpc",
  version: "1.0.0",
  transportDialability: "dialable",
  owner: { kind: "team", id: "team-1", name: "Team" },
};
const legacyTeamSandbox: RemoteHostDirectoryEntry = {
  ...keylessDirectoryPq,
  hostId: "legacy-team-sandbox",
  label: "Legacy team sandbox",
  kind: "remote",
  websocketUrl: "wss://legacy-team-sandbox.test/rpc",
  version: "1.0.0",
  transportDialability: "dialable",
  owner: null,
  remoteStatus: {
    connectivity: "connectable",
    viewerReachability: "unknown",
    clientCloud: "ok",
    updateState: "current",
    appVersion: null,
    lastSeenAt: null,
  },
  publicKey: "legacy-team-sandbox-key",
  relayFuseGrace: false,
  sandbox: {
    state: "awake",
    frozen: false,
    profile: "agent",
    ownerTeamName: "Team",
    ownerTeamId: "team-1",
  },
};
const pool = poolHostDirectoryEntry("wss://pool.test/rpc");
if (pool === null) throw new Error("pool fixture must build");

describe("app serving decision uses the cached team binding", () => {
  afterEach(() => {
    queryClient.clear();
    useSelectionAuthorityStore.getState().reset();
    resetNegotiatedManifests();
  });

  it("lets matching skill uploads use the team peer while account policy stays on the pool", () => {
    useSelectionAuthorityStore.setState({
      servingPeer: { kind: "computer", hostId: teamComputer.hostId },
    });
    recordNegotiatedHostMethods(teamComputer.hostId, [
      "autoPolicy.get",
      "environment.configuration.skills.upload",
    ]);
    queryClient.setQueryData(
      hostQueryKeys.method<HostRpcRegistry, "environment.binding.read">(
        pool.hostId,
        "environment.binding.read",
        { hostId: teamComputer.hostId },
      ),
      {
        hostId: teamComputer.hostId,
        environment: {
          environmentId: "environment-team",
          ownerKind: "organization",
          ownerId: "team-1",
          roomId: "room-team",
          label: "Team",
        },
        explicit: true,
        enrolledByUserId: "viewer-1",
        canUnbind: false,
      },
    );

    const serving = readHostServingDecision((hostId) =>
      hostId === teamComputer.hostId ? teamComputer : null,
    );
    const plan = createHostRpcTierPlan(pool);
    expect(serving.servingPeerEnvironmentId).toBe("environment-team");
    expect(
      hostRpcServingTierHostId(
        "environment.configuration.skills.upload",
        null,
        plan,
        null,
        serving,
        "environment-team",
      ),
    ).toBe(teamComputer.hostId);
    expect(
      hostRpcServingTierHostId(
        "environment.configuration.skills.upload",
        null,
        plan,
        null,
        serving,
        "environment-other",
      ),
    ).toBe(pool.hostId);
    expect(
      hostRpcServingTierHostId(
        "autoPolicy.get",
        null,
        plan,
        null,
        serving,
        null,
      ),
    ).toBe(pool.hostId);
  });

  it("uses the cached team binding for a legacy team-owned sandbox", () => {
    useSelectionAuthorityStore.setState({
      servingPeer: {
        kind: "computer",
        hostId: legacyTeamSandbox.hostId,
      },
    });
    recordNegotiatedHostMethods(legacyTeamSandbox.hostId, [
      ...CURRENT_TEAM_COMPUTER_METHODS,
    ]);
    queryClient.setQueryData(
      hostQueryKeys.method<HostRpcRegistry, "environment.binding.read">(
        pool.hostId,
        "environment.binding.read",
        { hostId: legacyTeamSandbox.hostId },
      ),
      {
        hostId: legacyTeamSandbox.hostId,
        environment: {
          environmentId: "environment-team",
          ownerKind: "organization",
          ownerId: "team-1",
          roomId: "room-team",
          label: "Team",
        },
        explicit: true,
        enrolledByUserId: "viewer-1",
        canUnbind: false,
      },
    );

    const serving = readHostServingDecision((hostId) =>
      hostId === legacyTeamSandbox.hostId ? legacyTeamSandbox : null,
    );
    expect(serving.servingPeerEnvironmentId).toBe("environment-team");
    expect(
      hostRpcServingTierHostId(
        "environment.configuration.skills.upload",
        null,
        createHostRpcTierPlan(pool),
        null,
        serving,
        "environment-team",
      ),
    ).toBe(legacyTeamSandbox.hostId);
  });

  it("keeps account-wide History keys and dispatch on the effective computer when the build has no pool", async () => {
    const computer = remoteEntry("effective-computer", null);
    const directory = new Map([[computer.hostId, computer]]);
    useSelectionAuthorityStore.getState().applyKernelSnapshot({
      attached: true,
      targetHostId: computer.hostId,
      effectiveHostId: computer.hostId,
      servingPeer: { kind: "computer", hostId: computer.hostId },
      noPeerPresentation: null,
      leases: [],
      selectionRevision: 4,
    });
    const serving = readHostServingDecision(
      (hostId) => directory.get(hostId) ?? null,
    );
    const plan = createHostRpcTierPlan(poolHostDirectoryEntry(""));
    expect(plan.pool).toBeNull();

    const answerHostId = hostRpcServingTierHostId(
      "epic.listTasks",
      computer.hostId,
      plan,
      null,
      serving,
      null,
    );
    expect(answerHostId).toBe(computer.hostId);
    if (answerHostId === null) throw new Error("effective computer is missing");
    expect(
      cloudEpicTasksQueryKey(
        answerHostId,
        "serving-decision-user",
        LIST_CLOUD_TASKS_REQUEST,
      ).slice(0, 3),
    ).toEqual(["host", computer.hostId, "cloud.listTasks"]);

    const messenger = new MockHostMessenger({
      registry: hostRpcRegistry,
      requestId: () => "no-pool-history-request",
      handlers: {
        "epic.listTasks": () => ({ tasks: [], hasMore: false }),
      },
    });
    const client = new HostClient({
      registry: hostRpcRegistry,
      schedulingPolicy: hostRpcSchedulingPolicy,
      invalidator: createHostQueryInvalidator(queryClient),
      messenger,
      findHostById: (hostId) => directory.get(hostId) ?? null,
      routing: {
        plan,
        selectedHostId: () => null,
        serving: () =>
          readHostServingDecision((hostId) => directory.get(hostId) ?? null),
      },
    });
    client.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "test-token",
        identity: {
          userId: "serving-decision-user",
          username: "Serving decision user",
          providerHandle: "serving-decision-user",
        },
      }),
    );
    try {
      await client
        .createRequesterForHostId(answerHostId)
        .request("epic.listTasks", LIST_CLOUD_TASKS_REQUEST);
      expect(
        messenger.calls.map((call) => call.authority.endpoint.hostId),
      ).toEqual([computer.hostId]);
    } finally {
      client.dispose();
    }
  });
});

describe("useHostServingDecision across a stream re-handshake", () => {
  const FEED = "host.notifications.feed.subscribe";

  afterEach(() => {
    useSelectionAuthorityStore.getState().reset();
    resetNegotiatedStreamVersions();
    resetNegotiatedManifests();
  });

  it("follows both handshakes after switching from an account read to a stream family", () => {
    const peer = remoteEntry("personal", null);
    const plan = createHostRpcTierPlan(pool);
    useSelectionAuthorityStore.setState({
      servingPeer: { kind: "computer", hostId: peer.hostId },
    });
    let renders = 0;
    const hook = renderHook(
      (method: string) => {
        renders += 1;
        const serving = useHostServingDecision(() => peer, method);
        return hostRpcServingTierHostId(
          method,
          null,
          plan,
          null,
          serving,
          null,
        );
      },
      { initialProps: "epic.listTasks" },
    );
    const initial = renders;
    act(() => {
      recordNegotiatedStreamMethodVersions(
        peer.hostId,
        new Map([["organization.subscribe", { major: 1, minor: 1 }]]),
      );
    });
    expect(renders).toBe(initial);
    hook.rerender("organization.read");
    expect(hook.result.current).toBe(peer.hostId);
    act(() => {
      recordNegotiatedHostMethods(peer.hostId, ["organization.read"]);
    });
    expect(hook.result.current).toBe(pool.hostId);
    act(() => {
      recordNegotiatedHostMethods(peer.hostId, [
        "organization.read",
        "organization.refresh",
        "organization.command",
      ]);
    });
    expect(hook.result.current).toBe(peer.hostId);
    act(() => {
      recordNegotiatedStreamMethodVersions(peer.hostId, new Map());
    });
    expect(hook.result.current).toBe(pool.hostId);

    hook.rerender("epic.listTasks");
    expect(hook.result.current).toBe(pool.hostId);
    act(() => {
      recordNegotiatedHostMethods(peer.hostId, ["epic.listTasks"]);
    });
    expect(hook.result.current).toBe(peer.hostId);
    hook.unmount();
  });

  function mountDecision() {
    useSelectionAuthorityStore.setState({
      servingPeer: { kind: "computer", hostId: teamComputer.hostId },
    });
    recordNegotiatedStreamMethodVersions(
      teamComputer.hostId,
      new Map([[FEED, { major: 1, minor: 9 }]]),
    );
    let renders = 0;
    const hook = renderHook(() => {
      renders += 1;
      return useHostServingDecision(
        (hostId) => (hostId === teamComputer.hostId ? teamComputer : null),
        null,
      );
    });
    return { hook, renders: () => renders };
  }

  it("hands back the same decision, with no render, when the same versions are recorded again", () => {
    const { hook, renders } = mountDecision();
    const decision = hook.result.current;
    const rendersBefore = renders();

    act(() => {
      recordNegotiatedStreamMethodVersions(
        teamComputer.hostId,
        new Map([[FEED, { major: 1, minor: 9 }]]),
      );
    });

    expect(hook.result.current).toBe(decision);
    expect(renders()).toBe(rendersBefore);
    hook.unmount();
  });

  it("hands back a new decision when a version moves", () => {
    const { hook } = mountDecision();
    const decision = hook.result.current;

    act(() => {
      recordNegotiatedStreamMethodVersions(
        teamComputer.hostId,
        new Map([[FEED, { major: 1, minor: 10 }]]),
      );
    });

    expect(hook.result.current).not.toBe(decision);
    expect(hook.result.current.servingPeerStreamMethods?.get(FEED)).toEqual({
      major: 1,
      minor: 10,
    });
    hook.unmount();
  });
});

describe("useHostServingDecision environment query subscriptions", () => {
  afterEach(() => {
    queryClient.clear();
    useSelectionAuthorityStore.getState().reset();
    resetNegotiatedManifests();
    resetNegotiatedStreamVersions();
    vi.restoreAllMocks();
  });

  it.each([
    ["no peer", null],
    ["Traycer cloud", { kind: "pool" }],
    ["a non-team computer", { kind: "computer", hostId: "personal" }],
  ] as const)(
    "does not subscribe to query data for %s",
    (_label, servingPeer) => {
      const personal = remoteEntry("personal", null);
      useSelectionAuthorityStore.setState({ servingPeer });
      const cache = queryClient.getQueryCache();
      const subscribe = vi.spyOn(cache, "subscribe");
      const hook = renderHook(() =>
        useHostServingDecision(
          (hostId) => (hostId === personal.hostId ? personal : null),
          null,
        ),
      );

      expect(subscribe).not.toHaveBeenCalled();
      hook.unmount();
      subscribe.mockRestore();
    },
  );

  it("re-reads team environment bindings only for matching cache changes and reflects add, update, and remove", () => {
    useSelectionAuthorityStore.setState({
      servingPeer: { kind: "computer", hostId: teamComputer.hostId },
    });
    const cache = queryClient.getQueryCache();
    const findAll = vi.spyOn(cache, "findAll");
    const hook = renderHook(() =>
      useHostServingDecision(
        (hostId) => (hostId === teamComputer.hostId ? teamComputer : null),
        null,
      ),
    );
    expect(hook.result.current.servingPeerEnvironmentId).toBeNull();
    const initialReads = findAll.mock.calls.length;

    queryClient.setQueryData(["unrelated", "value"], "changed");
    expect(findAll).toHaveBeenCalledTimes(initialReads);

    const bindingKey = hostQueryKeys.method<
      HostRpcRegistry,
      "environment.binding.read"
    >(pool.hostId, "environment.binding.read", {
      hostId: teamComputer.hostId,
    });
    const binding = (environmentId: string) => ({
      hostId: teamComputer.hostId,
      environment: {
        environmentId,
        ownerKind: "organization" as const,
        ownerId: "team-1",
        roomId: `room-${environmentId}`,
        label: "Team",
      },
      explicit: true,
      enrolledByUserId: "viewer-1",
      canUnbind: false,
    });

    act(() => {
      queryClient.setQueryData(bindingKey, binding("environment-a"));
    });
    expect(hook.result.current.servingPeerEnvironmentId).toBe("environment-a");

    act(() => {
      queryClient.setQueryData(bindingKey, binding("environment-b"));
    });
    expect(hook.result.current.servingPeerEnvironmentId).toBe("environment-b");

    const observerOptions = {
      queryKey: bindingKey,
      queryFn: () => Promise.resolve(binding("environment-b")),
      enabled: false,
    };
    const observer = new QueryObserver(queryClient, observerOptions);
    const readsBeforeObserverOptions = findAll.mock.calls.length;
    observer.setOptions({ ...observerOptions, staleTime: 5_000 });
    expect(findAll).toHaveBeenCalledTimes(readsBeforeObserverOptions);
    observer.destroy();

    act(() => queryClient.removeQueries({ queryKey: bindingKey, exact: true }));
    expect(hook.result.current.servingPeerEnvironmentId).toBeNull();

    const hostBindingKey = hostQueryKeys.method<
      HostRpcRegistry,
      "environment.host.read"
    >(teamComputer.hostId, "environment.host.read", {});
    act(() => {
      queryClient.setQueryData(hostBindingKey, binding("environment-host"));
    });
    expect(hook.result.current.servingPeerEnvironmentId).toBe(
      "environment-host",
    );
    act(() =>
      queryClient.removeQueries({ queryKey: hostBindingKey, exact: true }),
    );
    expect(hook.result.current.servingPeerEnvironmentId).toBeNull();

    hook.unmount();
    findAll.mockRestore();
  });
});
