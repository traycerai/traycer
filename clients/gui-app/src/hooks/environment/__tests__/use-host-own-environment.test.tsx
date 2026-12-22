import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { EnvironmentListResponseV11 } from "@traycer/protocol/host/environment/contracts";
import type { HostRpcRegistry } from "@/lib/host";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import {
  authnHostRowFixture,
  createOwnEnvironmentAuthRuntime,
  installOwnEnvironmentTransport,
  jsonResponse,
  signInOwnEnvironment,
  WINDOW_HOST,
  type OwnEnvironmentAuthRuntime,
  type OwnEnvironmentTransport,
} from "./own-environment-authn-test-support";
import { OwnEnvironmentAuthProvider } from "./own-environment-auth-provider";
import { useHostOwnEnvironment } from "@/hooks/environment/use-host-own-environment";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";

const PERSONAL_ID = "env-personal";
const TEAM_A_ID = "env-team-a";
const TEAM_B_ID = "env-team-b";

const authnHostRecord = authnHostRowFixture({
  hostId: WINDOW_HOST,
  hostName: "window host",
  hostPlatform: "linux",
  enrolledByUserId: null,
  hostKind: "personal",
  boundAt: null,
  online: true,
  reportedAt: null,
  items: [],
  hasLocalRow: null,
});

const personalDirectory: EnvironmentListResponseV11 = {
  environments: [
    {
      environmentId: PERSONAL_ID,
      ownerKind: "user",
      ownerId: "user-1",
      roomId: "room-personal",
      label: "Personal",
      effectiveRole: "owner",
      kind: "personal",
      hostCount: 1,
      providerHandle: null,
    },
  ],
};

const teamDirectory: EnvironmentListResponseV11 = {
  environments: [
    {
      environmentId: TEAM_A_ID,
      ownerKind: "organization",
      ownerId: "team-1",
      roomId: "room-a",
      label: "Team A",
      effectiveRole: "owner",
      kind: "team",
      hostCount: 1,
      providerHandle: null,
    },
    {
      environmentId: TEAM_B_ID,
      ownerKind: "organization",
      ownerId: "team-2",
      roomId: "room-b",
      label: "Team B",
      effectiveRole: "owner",
      kind: "team",
      hostCount: 1,
      providerHandle: null,
    },
  ],
};

let runtime: OwnEnvironmentAuthRuntime;
let transport: OwnEnvironmentTransport;
let directory: EnvironmentListResponseV11;
let route: (url: URL, method: string) => Response | undefined;

function installTransport(): void {
  transport = installOwnEnvironmentTransport(
    (request) => {
      const routed = route(request.url, request.method);
      if (routed !== undefined) return routed;
      if (request.url.pathname === "/api/environments") {
        return jsonResponse(200, { environments: directory.environments });
      }
      return undefined;
    },
    { environments: directory.environments },
  );
}

function mount(
  handlers: MockHandlerMap<HostRpcRegistry>,
  methods: readonly string[],
) {
  const client = buildEnvironmentClient({
    hostId: WINDOW_HOST,
    handlers,
  }).client;
  recordNegotiatedHostMethods(WINDOW_HOST, methods);
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false },
    },
  });
  const wrapper = (props: { children: ReactNode }) => (
    <OwnEnvironmentAuthProvider binding={runtime.binding}>
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    </OwnEnvironmentAuthProvider>
  );
  return {
    ...renderHook(() => useHostOwnEnvironment(client, WINDOW_HOST, true), {
      wrapper,
    }),
    queryClient,
  };
}

beforeEach(async () => {
  route = () => undefined;
  directory = personalDirectory;
  installTransport();
  runtime = createOwnEnvironmentAuthRuntime();
  await signInOwnEnvironment(runtime);
  useAuthStore.setState({ shareableTeams: [] });
  recordNegotiatedHostMethods(WINDOW_HOST, ["environment.status"]);
});

afterEach(() => {
  cleanup();
  transport.restore();
  runtime.dispose();
  useAuthStore.setState({ status: "signed-out" });
  resetNegotiatedManifests();
});

describe("the window host's own environment through authn", () => {
  it("names the listed Personal environment for a Personal host", async () => {
    directory = personalDirectory;
    const { result } = mount(
      {
        "environment.status": () =>
          environmentStatusFixture({ principal: { kind: "personal" } }),
      },
      ["environment.status"],
    );

    await waitFor(() =>
      expect(result.current).toMatchObject({
        environmentId: PERSONAL_ID,
        resolved: true,
      }),
    );
    const environmentReads = transport.requests
      .map((request) => request.url.pathname)
      .filter((path) => path.includes("/environments"));
    expect(environmentReads).toEqual(["/api/environments"]);
  });

  it("names the team environment whose authn host list contains this host", async () => {
    directory = teamDirectory;
    useAuthStore.setState({
      shareableTeams: [
        { teamId: "team-1", slug: "team-a", avatarUrl: null },
        { teamId: "team-2", slug: "team-b", avatarUrl: null },
      ],
    });
    route = (url, method) => {
      const path = url.pathname;
      if (path.endsWith("/hosts") && method === "GET") {
        const environmentId = path.split("/")[4];
        return jsonResponse(200, {
          hosts: environmentId === TEAM_B_ID ? [authnHostRecord] : [],
        });
      }
      if (path.endsWith("/members") && method === "GET") {
        return jsonResponse(200, { viewer: { effectiveRole: "editor" } });
      }
      return undefined;
    };
    const { result } = mount(
      {
        "environment.status": () =>
          environmentStatusFixture({
            principal: { kind: "team", teamName: "Team B" },
          }),
      },
      ["environment.status"],
    );

    await waitFor(() =>
      expect(result.current).toMatchObject({
        environmentId: TEAM_B_ID,
        resolved: true,
      }),
    );
    expect(
      transport.requests.some(
        (request) =>
          request.url.pathname === "/api/v3/environments/env-team-b/hosts",
      ),
    ).toBe(true);
  });

  it("waits when one team host list fails, then names the team whose retry holds this host", async () => {
    directory = teamDirectory;
    useAuthStore.setState({
      shareableTeams: [
        { teamId: "team-1", slug: "team-a", avatarUrl: null },
        { teamId: "team-2", slug: "team-b", avatarUrl: null },
      ],
    });
    let teamBListFailed = true;
    route = (url, method) => {
      if (url.pathname.endsWith("/hosts") && method === "GET") {
        const environmentId = url.pathname.split("/")[4];
        if (environmentId === TEAM_B_ID && teamBListFailed) {
          return jsonResponse(503, {});
        }
        return jsonResponse(200, {
          hosts: environmentId === TEAM_B_ID ? [authnHostRecord] : [],
        });
      }
      if (url.pathname.endsWith("/members") && method === "GET") {
        return jsonResponse(200, { viewer: { effectiveRole: "editor" } });
      }
      return undefined;
    };
    const { result, queryClient } = mount(
      {
        "environment.status": () =>
          environmentStatusFixture({
            principal: { kind: "team", teamName: "Team B" },
          }),
      },
      ["environment.status"],
    );

    await waitFor(() => {
      expect(
        queryClient.getQueryCache().findAll({
          predicate: (query) =>
            query.queryKey.includes("environment.host.list") &&
            query.state.status === "error",
        }),
      ).toHaveLength(1);
    });
    await waitFor(() =>
      expect(result.current).toMatchObject({
        failed: true,
        resolved: false,
        environmentId: null,
      }),
    );
    expect(
      transport.requests.some((request) =>
        request.url.pathname.endsWith("/secrets"),
      ),
    ).toBe(false);

    const teamBHostReadsBeforeRetry = transport.requests.filter(
      (request) =>
        request.url.pathname === "/api/v3/environments/" + TEAM_B_ID + "/hosts",
    ).length;
    teamBListFailed = false;
    result.current.retry();
    await waitFor(() =>
      expect(result.current).toMatchObject({
        environmentId: TEAM_B_ID,
        resolved: true,
        failed: false,
      }),
    );
    expect(
      transport.requests.filter(
        (request) =>
          request.url.pathname ===
          "/api/v3/environments/" + TEAM_A_ID + "/hosts",
      ),
    ).not.toHaveLength(0);
    expect(
      transport.requests.filter(
        (request) =>
          request.url.pathname ===
          "/api/v3/environments/" + TEAM_B_ID + "/hosts",
      ).length,
    ).toBeGreaterThan(teamBHostReadsBeforeRetry);
  });

  it("resolves to no named environment only after every team host list answers without this host", async () => {
    directory = teamDirectory;
    useAuthStore.setState({
      shareableTeams: [
        { teamId: "team-1", slug: "team-a", avatarUrl: null },
        { teamId: "team-2", slug: "team-b", avatarUrl: null },
      ],
    });
    route = (url, method) => {
      if (url.pathname.endsWith("/hosts") && method === "GET") {
        return jsonResponse(200, { hosts: [] });
      }
      if (url.pathname.endsWith("/members") && method === "GET") {
        return jsonResponse(200, { viewer: { effectiveRole: "editor" } });
      }
      return undefined;
    };
    const { result } = mount(
      {
        "environment.status": () =>
          environmentStatusFixture({
            principal: { kind: "team", teamName: "Team B" },
          }),
      },
      ["environment.status"],
    );

    expect(result.current).toMatchObject({ resolved: false, local: false });
    await waitFor(() =>
      expect(result.current).toMatchObject({
        environmentId: null,
        resolved: true,
        local: false,
      }),
    );
  });

  it("keeps both host support gates and the status failure closed", async () => {
    const statusClient = buildEnvironmentClient({
      hostId: WINDOW_HOST,
      handlers: { "environment.status": () => environmentStatusFixture({}) },
    }).client;
    recordNegotiatedHostMethods(WINDOW_HOST, []);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const wrapper = (props: { children: ReactNode }) => (
      <OwnEnvironmentAuthProvider binding={runtime.binding}>
        <QueryClientProvider client={queryClient}>
          {props.children}
        </QueryClientProvider>
      </OwnEnvironmentAuthProvider>
    );
    const { result } = renderHook(
      () => useHostOwnEnvironment(statusClient, WINDOW_HOST, true),
      { wrapper },
    );

    await waitFor(() =>
      expect(result.current).toMatchObject({
        environmentId: null,
        resolved: true,
        failed: false,
        local: true,
      }),
    );
    expect(
      transport.requests.filter((request) =>
        request.url.pathname.startsWith("/api/v3/environments"),
      ),
    ).toEqual([]);
  });

  it("does not name or read secrets for a host with no principal", async () => {
    const { result } = mount(
      {
        "environment.status": () =>
          environmentStatusFixture({ principal: null }),
      },
      ["environment.status"],
    );

    await waitFor(() =>
      expect(result.current).toMatchObject({
        environmentId: null,
        resolved: true,
        failed: false,
        local: true,
      }),
    );
    expect(
      transport.requests.some((request) =>
        request.url.pathname.startsWith("/api/v3/environments/"),
      ),
    ).toBe(false);
  });

  it("settles an absent Personal row and discovers it on explicit retry", async () => {
    directory = { environments: [] };
    const { result } = mount(
      {
        "environment.status": () =>
          environmentStatusFixture({ principal: { kind: "personal" } }),
      },
      ["environment.status"],
    );
    expect(result.current.resolved).toBe(false);
    await waitFor(() =>
      expect(result.current).toMatchObject({
        environmentId: null,
        resolved: true,
        failed: false,
        local: false,
      }),
    );
    directory = personalDirectory;
    result.current.retry();
    await waitFor(() =>
      expect(result.current).toMatchObject({
        environmentId: PERSONAL_ID,
        resolved: true,
        failed: false,
        local: false,
      }),
    );
  });

  it("keeps Personal unresolved after a cold environment-list failure", async () => {
    route = (url, method) =>
      url.pathname === "/api/environments" && method === "GET"
        ? jsonResponse(503, {})
        : undefined;
    const { result } = mount(
      {
        "environment.status": () =>
          environmentStatusFixture({
            principal: { kind: "personal" },
          }),
      },
      ["environment.status"],
    );

    await waitFor(() =>
      expect(
        transport.requests.some(
          (request) => request.url.pathname === "/api/environments",
        ),
      ).toBe(true),
    );
    await waitFor(() =>
      expect(result.current).toMatchObject({
        environmentId: null,
        resolved: false,
        failed: true,
      }),
    );
    expect(
      transport.requests.some((request) =>
        request.url.pathname.endsWith("/secrets"),
      ),
    ).toBe(false);
  });

  it("retries a failed Personal directory read and names it once it answers", async () => {
    let directoryFailed = true;
    route = (url, method) => {
      if (
        url.pathname === "/api/environments" &&
        method === "GET" &&
        directoryFailed
      ) {
        return jsonResponse(503, {});
      }
      return undefined;
    };
    const { result, queryClient } = mount(
      {
        "environment.status": () =>
          environmentStatusFixture({
            principal: { kind: "personal" },
          }),
      },
      ["environment.status"],
    );

    await waitFor(() => {
      expect(
        queryClient.getQueryCache().findAll({
          predicate: (query) =>
            query.queryKey.includes("environment.list") &&
            query.state.status === "error",
        }),
      ).toHaveLength(1);
    });
    await waitFor(() =>
      expect(result.current).toMatchObject({
        environmentId: null,
        resolved: false,
        failed: true,
      }),
    );

    directoryFailed = false;
    result.current.retry();
    await waitFor(() =>
      expect(result.current).toMatchObject({
        environmentId: PERSONAL_ID,
        resolved: true,
        failed: false,
      }),
    );
    expect(
      transport.requests.filter(
        (request) => request.url.pathname === "/api/environments",
      ),
    ).toHaveLength(2);
    expect(
      transport.requests.some((request) =>
        request.url.pathname.endsWith("/secrets"),
      ),
    ).toBe(false);
  });

  it("does not resolve a failed status as an environment", async () => {
    const { result } = mount(
      {
        "environment.status": () => {
          throw new Error("status read failed");
        },
      },
      ["environment.status"],
    );

    await waitFor(() =>
      expect(result.current).toMatchObject({
        environmentId: null,
        resolved: true,
        failed: true,
        local: false,
      }),
    );
    expect(
      transport.requests.filter((request) =>
        request.url.pathname.startsWith("/api/v3/environments"),
      ),
    ).toEqual([]);
  });
});
