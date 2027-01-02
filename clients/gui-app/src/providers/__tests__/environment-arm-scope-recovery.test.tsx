import { afterEach, onTestFinished, expect, it, vi } from "vitest";
import { PoolArmClient } from "@/hooks/environment/__tests__/arm-pool-test-support";
import { act, cleanup, renderHook } from "@testing-library/react";
import { EnvironmentArmScopeMount } from "../environment-arm-scope-mount";
import { useRailTeammates } from "@/components/task-bots/task-panel/use-teammate-task-bots";
import { useCloudChatList } from "@/hooks/chats/use-cloud-chat-queries";
import { useAuthStore } from "@/stores/auth/auth-store";

import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { EpicSessionHostClientContext } from "@/lib/registries/epic-session-registry";
import {
  mountTeamPage,
  poolSource,
  resetTeamPageHarness,
  requireTeamHostBinding,
  requireTeamHostClient,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  advanceEnvironmentTime,
  startEnvironmentListClock,
} from "@/hooks/environment/__tests__/environment-list-test-clock";
import { subscribeTaskListRecovery } from "@/lib/host/task-list-recovery";

import {
  ScriptedRead,
  hostFailure,
  hostReadKey,
} from "@/lib/host/test-support/cloud-failure-reads";

const directory = vi.hoisted(() => ({
  client: null as PoolArmClient | null,
}));
vi.mock(
  "@traycer-clients/shared/host-client/host-rpc-routing",
  async (original) => ({
    ...(await original<
      typeof import("@traycer-clients/shared/host-client/host-rpc-routing")
    >()),
    readProcessHostRpcTierPlan: () => ({
      pool: { hostId: "pool" },
    }),
  }),
);
vi.mock("@/hooks/host/use-pool-tier", async (original) => ({
  ...(await original<typeof import("@/hooks/host/use-pool-tier")>()),
  useRoutedStreamClient: () => ({ client: directory.client }),
}));
vi.mock("@/lib/host/stream-runtime-context", async (original) => ({
  ...(await original<typeof import("@/lib/host/stream-runtime-context")>()),
  useStreamMethodSupportFor: () => {
    return directory.client === null ? null : "supported";
  },
}));
const poolState = vi.hoisted(() => ({
  ready: false,
  listeners: new Set<() => void>(),
  signal() {
    for (const listener of this.listeners) listener();
  },
}));
vi.mock(
  "@traycer-clients/shared/host-transport/remote/active-remote-sessions",
  async (original) => ({
    ...(await original<
      typeof import("@traycer-clients/shared/host-transport/remote/active-remote-sessions")
    >()),
    readyRemoteSessionServes: (hostId: string, userId: string) =>
      hostId === "pool" && userId === "viewer" && poolState.ready,
    subscribeRemoteSessionReadiness: (listener: () => void) => {
      poolState.listeners.add(listener);
      return () => poolState.listeners.delete(listener);
    },
  }),
);

afterEach(() => {
  poolState.ready = false;
  cleanup();
  resetTeamPageHarness();
  directory.client = null;
  useAuthStore.setState(useAuthStore.getInitialState());
});

function openPanel(dialogId: string | undefined) {
  startEnvironmentListClock();
  directory.client = new PoolArmClient();
  const network = {
    delayed: null as Promise<never> | null,
    directoryReads: 0,
    chatReads: 0,
    offline: false,
    refused: false,
  };
  const harness = mountTeamPage(poolSource("admin"), {
    "epic.listCloudChats": () => {
      network.chatReads++;
      if (network.delayed !== null) return network.delayed;
      if (network.offline || network.refused)
        return Promise.reject(
          hostFailure(
            network.refused ? "FORBIDDEN" : "RPC_ERROR",
            "epic.listCloudChats",
          ),
        );
      return Promise.resolve({ chats: [] });
    },
  });
  harness.queryClient.setDefaultOptions({
    queries: {
      retry: false,
      staleTime: 60_000,
      gcTime: Infinity,
      refetchOnReconnect: false,
      refetchOnWindowFocus: false,
    },
  });
  harness.auth.currentAuthEra = () => ({
    identity: "viewer",
    credentialGeneration: 1,
  });
  harness.auth.listEnvironments = () => {
    network.directoryReads++;
    if (network.refused) return Promise.resolve({ kind: "unauthorized" });
    return Promise.resolve(
      network.offline
        ? { kind: "no_response" }
        : { kind: "ok", list: { environments: [] } },
    );
  };
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "viewer", username: "viewer" },
    shareableTeams: [{ teamId: "team", slug: "team", avatarUrl: null }],
  });
  const binding = requireTeamHostBinding();
  vi.spyOn(binding.directory, "getLocalHostId").mockReturnValue(
    mockLocalHostEntry.hostId,
  );
  const sessions = vi.spyOn(
    binding.auth.getRequestContextProvider(),
    "onSessionVerified",
  );
  const verified = (identity: string) => {
    for (const [notify] of sessions.mock.calls)
      notify({ identity, credentialGeneration: 2 });
  };
  onTestFinished(
    subscribeTaskListRecovery(binding, harness.runnerHost, harness.queryClient),
  );
  function useMoveReview() {
    const query = useCloudChatList({
      client: requireTeamHostClient(),
      enabled: true,
      taskId: "task",
      ...(dialogId === undefined ? {} : { dialogId }),
    });
    if (query.isError) return "failed";
    return query.isSuccess ? "complete" : "loading";
  }
  const useStatus =
    dialogId === undefined
      ? () => useRailTeammates("task", undefined).status
      : useMoveReview;
  const { result } = renderHook(useStatus, {
    wrapper: ({ children }) => (
      <harness.Wrapper>
        <EpicSessionHostClientContext value={requireTeamHostClient()}>
          <EnvironmentArmScopeMount />
          {children}
        </EpicSessionHostClientContext>
      </harness.Wrapper>
    ),
  });
  const read = async (method: string) => {
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        predicate: (q) => q.queryKey[2] === method,
      });
    });
    await advanceEnvironmentTime(10);
  };
  return { result, network, read, binding, harness, verified };
}

it.each(["environment.list", "epic.listCloudChats"])(
  "recovers %s after a long cut without changing chats or polling offline",
  async (method) => {
    const { result, network, read, binding } = openPanel(undefined);
    await advanceEnvironmentTime(10);
    expect(result.current).toBe("complete");
    network.offline = true;
    await read(method);
    expect(result.current).toBe("failed");
    const directory = method === "environment.list";
    await advanceEnvironmentTime(180_000);
    expect(network.directoryReads).toBe(directory ? 2 : 1);
    expect(network.chatReads).toBe(directory ? 1 : 2);
    network.offline = false;
    binding.hostClient.notifyHostAvailabilityRecovered("pool", "reconnect");
    await advanceEnvironmentTime(10);
    expect(result.current).toBe("complete");
    expect(network.directoryReads).toBe(directory ? 3 : 1);
    expect(network.chatReads).toBe(directory ? 1 : 3);
  },
);

it("reads a failed list after the network returns with the local connection still open", async () => {
  const { result, network, read } = openPanel(undefined);
  await advanceEnvironmentTime(10);
  network.offline = true;
  await read("epic.listCloudChats");
  expect(result.current).toBe("failed");
  network.offline = false;
  window.dispatchEvent(new Event("online"));
  await advanceEnvironmentTime(500);
  expect(result.current).toBe("complete");
  expect(network.chatReads).toBe(3);
  expect(network.directoryReads).toBe(1);
});

it("recovers a private Move review after the network returns", async () => {
  const { result, network, read } = openPanel("review");
  await advanceEnvironmentTime(10);
  expect(result.current).toBe("complete");
  network.offline = true;
  await read("epic.listCloudChats");
  expect(result.current).toBe("failed");
  network.offline = false;
  window.dispatchEvent(new Event("online"));
  await advanceEnvironmentTime(500);
  expect(result.current).toBe("complete");
  expect(network.chatReads).toBe(3);
});

it("leaves a real refusal in place", async () => {
  const { result, network, read, binding } = openPanel(undefined);
  await advanceEnvironmentTime(10);
  network.refused = true;
  await read("epic.listCloudChats");
  await read("environment.list");
  binding.hostClient.notifyHostAvailabilityRecovered("pool", "reconnect");
  await advanceEnvironmentTime(10);
  expect(result.current).toBe("failed");
  expect(network.chatReads).toBe(2);
  expect(network.directoryReads).toBe(2);
});

it("asks the local record list on pool recovery without a computer reconnect or OS event", async () => {
  const { network, harness } = openPanel(undefined);
  const method = "epic.listChatRecords";
  const read = (hostId: string, viewer: string) => {
    const list = new ScriptedRead(
      harness.queryClient,
      [...hostReadKey(hostId, method, "task"), viewer, "fence"],
      () => Promise.reject(hostFailure("RPC_ERROR", method)),
    );
    onTestFinished(() => list.release());
    return list;
  };
  const local = read(mockLocalHostEntry.hostId, "viewer");
  const remote = read("another-host", "viewer");
  const other = read(mockLocalHostEntry.hostId, "other-viewer");
  await advanceEnvironmentTime(10);
  expect(local.state.status).toBe("error");
  local.answer = () => Promise.resolve("loaded");
  poolState.signal();
  await advanceEnvironmentTime(10);
  expect(local.calls).toBe(1);
  poolState.ready = true;
  poolState.signal();
  await advanceEnvironmentTime(10);
  expect(local.calls).toBe(2);
  expect(local.state.status).toBe("success");
  expect(other.calls).toBe(1);
  expect(remote.calls).toBe(1);
  expect(network.directoryReads).toBe(1);
  expect(network.chatReads).toBe(1);
});

it("lets a list already in flight finish and only re-asks if it failed", async () => {
  const { harness, binding } = openPanel(undefined);
  const method = "epic.listChatRecords";
  const held = Promise.withResolvers<string>();
  const list = new ScriptedRead(
    harness.queryClient,
    [
      ...hostReadKey(mockLocalHostEntry.hostId, method, "task"),
      "viewer",
      "fence",
    ],
    () => held.promise,
  );
  onTestFinished(() => list.release());
  await advanceEnvironmentTime(10);
  binding.hostClient.notifyHostAvailabilityRecovered("pool", "reconnect");
  await advanceEnvironmentTime(10);
  expect(list.calls).toBe(1);
  list.answer = () => Promise.resolve("loaded");
  held.reject(hostFailure("RPC_ERROR", method));
  await advanceEnvironmentTime(10);
  expect(list.calls).toBe(2);
  expect(list.state.status).toBe("success");
});

it("asks the local list when this viewer's session is verified again", async () => {
  const { result, network, read, verified } = openPanel(undefined);
  await advanceEnvironmentTime(10);
  network.offline = true;
  await read("epic.listCloudChats");
  expect(result.current).toBe("failed");
  network.offline = false;
  verified("another-viewer");
  await advanceEnvironmentTime(10);
  expect(network.chatReads).toBe(2);
  verified("viewer");
  await advanceEnvironmentTime(10);
  expect(result.current).toBe("complete");
  expect(network.chatReads).toBe(3);
  expect(network.directoryReads).toBe(1);
});

it("does not retry a recovery read again when the same pool also announces availability", async () => {
  const { harness, binding } = openPanel(undefined);
  const method = "epic.listChatRecords";
  const list = new ScriptedRead(
    harness.queryClient,
    [
      ...hostReadKey(mockLocalHostEntry.hostId, method, "task"),
      "viewer",
      "fence",
    ],
    () => Promise.reject(hostFailure("RPC_ERROR", method)),
  );
  onTestFinished(() => list.release());
  await advanceEnvironmentTime(10);
  const held = Promise.withResolvers<string>();
  list.answer = () => held.promise;
  poolState.ready = true;
  poolState.signal();
  await advanceEnvironmentTime(10);
  expect(list.calls).toBe(2);
  binding.hostClient.notifyHostAvailabilityRecovered("pool", "reconnect");
  await advanceEnvironmentTime(10);
  held.reject(hostFailure("RPC_ERROR", method));
  await advanceEnvironmentTime(10);
  expect(list.calls).toBe(2);
  expect(list.state.status).toBe("error");
});

it.each(["ready first", "availability first"])(
  "a settled failure consumes only the current pool recovery (%s)",
  async (order) => {
    const { result, network, read, binding } = openPanel(undefined);
    await advanceEnvironmentTime(10);
    network.offline = true;
    await read("epic.listCloudChats");
    expect(network.chatReads).toBe(2);

    const ready = () => {
      poolState.ready = true;
      poolState.signal();
    };
    const available = () =>
      binding.hostClient.notifyHostAvailabilityRecovered("pool", "reconnect");
    const [first, second] =
      order === "ready first" ? [ready, available] : [available, ready];
    first();
    await advanceEnvironmentTime(10);
    expect(network.chatReads).toBe(3);
    expect(result.current).toBe("failed");

    second();
    await advanceEnvironmentTime(10);
    expect(network.chatReads).toBe(3);

    poolState.ready = false;
    poolState.signal();
    network.offline = false;
    ready();
    await advanceEnvironmentTime(10);
    expect(network.chatReads).toBe(4);
    expect(result.current).toBe("complete");
  },
);

it.each([
  "online then pool",
  "online then verified",
  "pool then another pool recovery",
])(
  "rechecks a late failure when a distinct recovery overtakes the retry (%s)",
  async (sequence) => {
    const { result, network, read, verified } = openPanel(undefined);
    await advanceEnvironmentTime(10);
    network.offline = true;
    await read("epic.listCloudChats");
    expect(result.current).toBe("failed");
    await advanceEnvironmentTime(180_000);
    const held = Promise.withResolvers<never>();
    network.delayed = held.promise;
    if (sequence === "pool then another pool recovery") {
      poolState.ready = true;
      poolState.signal();
      poolState.ready = false;
      poolState.signal();
    } else {
      window.dispatchEvent(new Event("online"));
    }
    await advanceEnvironmentTime(500);
    expect(network.chatReads).toBe(3);
    network.offline = false;
    network.delayed = null;
    if (sequence === "online then verified") verified("viewer");
    else {
      poolState.ready = true;
      poolState.signal();
    }
    expect(network.chatReads).toBe(3);
    held.reject(hostFailure("RPC_ERROR", "epic.listCloudChats"));
    await advanceEnvironmentTime(10);
    expect(network.chatReads).toBe(4);
    expect(result.current).toBe("complete");
  },
);
