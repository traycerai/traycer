import { afterEach, expect, it, vi } from "vitest";
import { PoolArmClient } from "@/hooks/environment/__tests__/arm-pool-test-support";
import { act, cleanup, renderHook } from "@testing-library/react";
import { EnvironmentArmScopeMount } from "../environment-arm-scope-mount";
import { useRailTeammates } from "@/components/task-bots/task-panel/use-teammate-task-bots";
import { useAuthStore } from "@/stores/auth/auth-store";

const directory = vi.hoisted(() => ({
  status: "error",
  client: null as PoolArmClient | null,
  environments: [] as {
    environmentId: string;
    ownerKind: string;
    ownerId: string;
  }[],
  pool: true,
  unsupported: false,
}));
vi.mock(
  "@traycer-clients/shared/host-client/host-rpc-routing",
  async (original) => ({
    ...(await original<
      typeof import("@traycer-clients/shared/host-client/host-rpc-routing")
    >()),
    readProcessHostRpcTierPlan: () => ({
      pool: directory.pool ? { hostId: "pool" } : null,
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
    if (directory.unsupported) return "unsupported";
    return directory.client === null ? null : "supported";
  },
}));
vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({
    data:
      directory.status === "ready"
        ? { environments: directory.environments }
        : undefined,
    isFetching: directory.status === "pending",
    isError: directory.status === "error",
  }),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (original) => ({
  ...(await original<typeof import("@/hooks/chats/use-cloud-chat-queries")>()),
  useCloudChatHasCloudAuthorization: () => true,
  useCloudChatList: () => ({
    isSuccess: true,
    isError: false,
    data: { chats: [] },
  }),
}));

afterEach(() => {
  cleanup();
  directory.client = null;
  directory.environments = [];
  directory.pool = true;
  directory.unsupported = false;
  directory.status = "error";
  useAuthStore.setState(useAuthStore.getInitialState());
});

function renderStatus(team: boolean) {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "viewer", username: "viewer" },
    shareableTeams: team
      ? [{ teamId: "team", slug: "team", avatarUrl: null }]
      : [],
  });
  return renderHook(() => useRailTeammates("task", undefined).status, {
    wrapper: ({ children }) => (
      <>
        <EnvironmentArmScopeMount />
        {children}
      </>
    ),
  });
}

it("does not certify an empty bot list when team discovery fails, and recovers", () => {
  directory.status = "pending";
  const { result, rerender } = renderStatus(true);
  expect(result.current).toBe("pending");
  directory.status = "error";
  rerender();
  expect(result.current).toBe("failed");
  directory.status = "ready";
  rerender();
  expect(result.current).toBe("complete");
});
it.each(["no team", "no pool", "unsupported"])(
  "ignores a directory failure with %s",
  (mode) => {
    directory.pool = mode !== "no pool";
    directory.unsupported = mode === "unsupported";
    expect(renderStatus(mode !== "no team").result.current).toBe("complete");
  },
);

it("waits for a cached team's client and first chat answer", () => {
  directory.status = "ready";
  directory.environments = [
    { environmentId: "env_team", ownerKind: "organization", ownerId: "team" },
  ];
  const { result, rerender } = renderStatus(true);
  expect(result.current).toBe("pending");
  const client = new PoolArmClient();
  directory.client = client;
  rerender();
  expect(result.current).toBe("pending");
  expect(client.armSessions).toHaveLength(1);
  act(() => {
    client.armSessions[0]?.emit(
      { kind: "snapshot", generation: 1, hasBinaryPayload: false, chats: [] },
      null,
    );
  });
  expect(result.current).toBe("complete");
});
