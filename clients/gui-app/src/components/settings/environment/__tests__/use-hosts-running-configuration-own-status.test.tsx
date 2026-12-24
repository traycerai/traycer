import {
  QueryClient,
  QueryClientProvider,
  queryOptions,
} from "@tanstack/react-query";
import { cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { EnvironmentHostSummary } from "@traycer-clients/shared/environment/configuration-hosts";
import { useHostsRunningConfiguration } from "@/components/settings/environment/use-hosts-running-configuration";
import { environmentCloudQuery } from "@/hooks/environment/use-environment-cloud";
import { environmentStatusQueryOptions } from "@/hooks/environment/use-registered-host-environment-statuses";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";

const facts = vi.hoisted(() => ({ connectable: true }));

vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { hostOptionsFixture, hostScopeOptionFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  return {
    useHostOptions: () =>
      hostOptionsFixture({
        hosts: [
          hostScopeOptionFixture({
            hostId: "own",
            connectable: facts.connectable,
          }),
        ],
      }),
  };
});
vi.mock("@/lib/host", async (original) => ({
  ...(await original<typeof import("@/lib/host")>()),
  useHostClient: () => null,
}));
vi.mock("@/hooks/host/use-host-client-for", () => ({
  useHostClientFor: () => null,
}));
vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({
    data: {
      environments: [{ ownerKind: "user", environmentId: "personal-env" }],
    },
    error: null,
    isError: false,
    refetch: () => Promise.resolve(),
  }),
}));

afterEach(() => {
  cleanup();
  facts.connectable = true;
});

function listedHost(hostId: string): EnvironmentHostSummary {
  return {
    hostId,
    hostLabel: hostId,
    hostPlatform: null,
    enrolledByUserId: null,
    boundAt: 1,
    kind: "personal",
    reachable: false,
    lastReportedAt: 1,
    hasLocalRow: false,
  };
}

function personalQueryClient(): QueryClient {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  queryClient.setQueryData(
    environmentCloudQuery(
      "environment.host.list",
      { environmentId: "personal-env" },
      "",
      [],
    ).queryKey,
    { hosts: [listedHost("own"), listedHost("other")] },
  );
  return queryClient;
}

function renderPersonalMembership(queryClient: QueryClient) {
  const wrapper = ({ children }: { readonly children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return renderHook(
    () => useHostsRunningConfiguration({ kind: "personal" }, false),
    { wrapper },
  );
}

it("lets the list name this computer in Personal when its host has no route", () => {
  facts.connectable = false;

  const { result } = renderPersonalMembership(personalQueryClient());

  expect(result.current.hosts.map((host) => host.hostId)).toEqual([
    "own",
    "other",
  ]);
  expect(result.current.thisComputerUnread).toBe(false);
  expect(result.current.unreadListedHostId).toBeNull();
  expect(result.current.isMemberAtDispatch("own")).toBe(true);
});

it("holds this computer back while its status can still answer", () => {
  const { result } = renderPersonalMembership(personalQueryClient());

  expect(result.current.hosts.map((host) => host.hostId)).toEqual(["other"]);
  expect(result.current.thisComputerUnread).toBe(true);
  expect(result.current.unreadListedHostId).toBe("own");
});

it("stops admitting a render's unreachable computer once its status has answered, even if a refetch then fails", async () => {
  const queryClient = personalQueryClient();
  const status = environmentStatusQueryOptions(null, "own", false);
  const failStatusRead = () =>
    expect(
      queryClient.fetchQuery(
        queryOptions({
          ...status,
          queryFn: () => Promise.reject(new Error("status read failed")),
          retry: false,
          staleTime: 0,
        }),
      ),
    ).rejects.toThrow("status read failed");
  await failStatusRead();
  const { result } = renderPersonalMembership(queryClient);
  const { isUnreachableListedAtDispatch } = result.current;
  expect(isUnreachableListedAtDispatch("own")).toBe(true);

  queryClient.setQueryData(status.queryKey, environmentStatusFixture({}));
  await failStatusRead();

  expect(queryClient.getQueryState(status.queryKey)?.status).toBe("error");
  expect(isUnreachableListedAtDispatch("own")).toBe(false);
});
