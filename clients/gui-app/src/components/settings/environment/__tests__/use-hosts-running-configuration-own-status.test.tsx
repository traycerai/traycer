import { refreshMovedHostLists } from "@/hooks/environment/environment-host-list-key";
import {
  QueryClient,
  QueryClientProvider,
  queryOptions,
} from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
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

it("rechecks a retained host list at dispatch for both listed and unreachable computers", async () => {
  const client = personalQueryClient();
  const status = environmentStatusQueryOptions(null, "own", false);
  await expect(
    client.fetchQuery({
      ...status,
      queryFn: () => Promise.reject(new Error("status read failed")),
      retry: false,
    }),
  ).rejects.toThrow("status read failed");
  const { result } = renderPersonalMembership(client);
  const { isMemberAtDispatch, isUnreachableListedAtDispatch } = result.current;
  expect(isMemberAtDispatch("other")).toBe(true);
  expect(isUnreachableListedAtDispatch("own")).toBe(true);
  const depart = (hostId: string) =>
    refreshMovedHostLists(client, "", {
      hostId,
      sourceEnvironmentId: "personal-env",
      targetEnvironmentId: "team-env",
    });
  depart("other");
  expect(isMemberAtDispatch("other")).toBe(false);
  expect(isUnreachableListedAtDispatch("own")).toBe(true);
  depart("own");
  expect(isUnreachableListedAtDispatch("own")).toBe(false);
});

it("does not readmit a moved computer when the prior list resolves just before cancellation", async () => {
  const client = personalQueryClient();
  const { result } = renderPersonalMembership(client);
  const { isMemberAtDispatch } = result.current;
  const queryKey = environmentCloudQuery(
    "environment.host.list",
    { environmentId: "personal-env" },
    "",
    [],
  ).queryKey;
  const response = { hosts: [listedHost("other")] };
  const old = Promise.withResolvers<typeof response>();
  const fetchList = vi
    .fn<() => Promise<typeof response>>()
    .mockReturnValueOnce(old.promise)
    .mockResolvedValue(response);
  const read = client.fetchQuery({ queryKey, queryFn: fetchList });
  expect(isMemberAtDispatch("other")).toBe(true);
  old.resolve(response);
  await old.promise;
  refreshMovedHostLists(client, "", {
    hostId: "other",
    sourceEnvironmentId: "personal-env",
    targetEnvironmentId: "team-env",
  });
  await read;
  expect(isMemberAtDispatch("other")).toBe(false);
  // A policy edit patches the retained list but cannot confirm membership.
  client.setQueryData(queryKey, response);
  expect(isMemberAtDispatch("other")).toBe(false);
  await expect(
    client.fetchQuery({
      queryKey,
      queryFn: () => Promise.reject(new Error("offline")),
    }),
  ).rejects.toThrow("offline");
  client.setQueryData(queryKey, response);
  expect(isMemberAtDispatch("other")).toBe(false);
  // An identical answer from a new request does confirm it.
  await client.fetchQuery({ queryKey, queryFn: fetchList });
  expect(isMemberAtDispatch("other")).toBe(true);
});

it("releases an arriving list when the host answers with identical rows", async () => {
  facts.connectable = false;
  const client = personalQueryClient();
  const { result } = renderPersonalMembership(client);
  expect(result.current.state).toBe("ready");
  const key = environmentCloudQuery(
    "environment.host.list",
    { environmentId: "personal-env" },
    "",
    [],
  ).queryKey;
  const data = client.getQueryData(key);
  if (!data) throw new Error("Expected the cached list");
  act(() =>
    refreshMovedHostLists(client, "", {
      hostId: "other",
      sourceEnvironmentId: "team-env",
      targetEnvironmentId: "personal-env",
    }),
  );
  expect(result.current.state).toBe("loading");
  const fetchList = vi.fn().mockResolvedValue(data);
  await act(async () => {
    await client.fetchQuery({
      queryKey: key,
      queryFn: fetchList,
    });
  });
  expect(result.current.state).toBe("ready");
  expect(result.current.isMemberAtDispatch("other")).toBe(true);
});
