import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { ReactNode } from "react";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { HostRpcRegistry } from "@traycer/protocol/host";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  useGettingStartedChecklist,
  useGettingStartedGuideIsComplete,
} from "@/components/onboarding/getting-started-checklist";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import {
  authnHostRowFixture,
  authnSecretRowFixture,
  createOwnEnvironmentAuthRuntime,
  installOwnEnvironmentTransport,
  jsonResponse,
  signInOwnEnvironment,
  type OwnEnvironmentAuthRuntime,
  type OwnEnvironmentRoute,
  type OwnEnvironmentTransport,
} from "@/hooks/environment/__tests__/own-environment-authn-test-support";
import { OwnEnvironmentAuthProvider } from "@/hooks/environment/__tests__/own-environment-auth-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";

const HOST_ID = "host-onboarding";
const PERSONAL_ID = "env-personal";
const TEAM_ID = "env-team";

const hostBoundary = vi.hoisted(
  (): {
    client: HostClient<HostRpcRegistry> | null;
  } => ({ client: null }),
);

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useOptionalHostClient: () => hostBoundary.client,
  };
});
const guideFacts = vi.hoisted(
  (): {
    tasks: ReadonlyArray<object>;
    personalHosts: ReadonlyArray<{
      readonly hostId: string;
      readonly kind: "personal" | "sandbox";
    }>;
    /** What `GET /api/sandboxes` answers. */
    sandboxes: ReadonlyArray<SandboxSummary>;
  } => ({ tasks: [], personalHosts: [], sandboxes: [] }),
);

vi.mock("@/hooks/epics/use-cloud-epic-tasks-query", () => ({
  useCloudEpicTasksQuery: () => ({ tasks: guideFacts.tasks }),
}));
vi.mock(
  "@/components/settings/environment/use-hosts-running-configuration",
  () => ({
    useHostsRunningPersonal: () => ({
      hosts: guideFacts.personalHosts,
      state: "ready",
      collisions: [],
      retry: () => undefined,
    }),
  }),
);
vi.mock("@/hooks/auth/use-auth-user-query", () => ({
  useAuthUser: () => ({ data: null }),
}));
vi.mock("@/lib/sandboxes/staged-sandbox-in-window", () => ({
  sandboxIsStagedInThisWindow: () => false,
  useStagedSandboxInThisWindow: () => null,
}));
vi.mock("@/components/settings/move/this-computer", () => ({
  useThisComputer: () => ({
    hostId: null,
    hostName: "this computer",
    client: null,
  }),
}));
vi.mock("@/components/settings/move/use-this-computers-move", () => ({
  useThisComputersMove: () => "unknown",
}));

const authnHostRecord = authnHostRowFixture({
  hostId: HOST_ID,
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

const secret = {
  secretId: "secret-1",
  name: "DEPLOY_KEY",
  kind: "api_key",
  protocol: null,
  destinations: [],
  currentVersionId: "version-1",
  revoked: false,
  updatedAt: 1,
  variables: [],
};

const personalDirectory = {
  environments: [
    {
      environmentId: PERSONAL_ID,
      ownerKind: "user",
      ownerId: "user-1",
      roomId: "room-personal",
      label: "Personal",
    },
  ],
};

const teamDirectory = {
  environments: [
    {
      environmentId: TEAM_ID,
      ownerKind: "organization",
      ownerId: "team-1",
      roomId: "room-team",
      label: "Acme",
    },
  ],
};

let runtime: OwnEnvironmentAuthRuntime;
let transport: OwnEnvironmentTransport;
let route: OwnEnvironmentRoute;

function mountChecklist(
  handlers: MockHandlerMap<HostRpcRegistry>,
  hostBound: boolean,
): QueryClient {
  const client = hostBound
    ? buildEnvironmentClient({ hostId: HOST_ID, handlers }).client
    : null;
  hostBoundary.client = client;
  if (client !== null) {
    recordNegotiatedHostMethods(HOST_ID, [
      "environment.status",
      "providers.list",
    ]);
  }
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  render(
    <OwnEnvironmentAuthProvider binding={runtime.binding}>
      <QueryClientProvider client={queryClient}>
        <GuideSecretCard />
      </QueryClientProvider>
    </OwnEnvironmentAuthProvider>,
  );
  return queryClient;
}

function GuideSecretCard(): ReactNode {
  const checklist = useGettingStartedChecklist();
  const entry = checklist.entries.find(({ card }) => card.id === "secret");
  return (
    <output data-testid="guide-secret-card">
      {entry === undefined ? "not shown" : String(entry.presentation.done)}
    </output>
  );
}

function GuideRail(): ReactNode {
  const complete = useGettingStartedGuideIsComplete();
  return <output data-testid="guide-in-rail">{String(!complete)}</output>;
}

function authnRequestsFor(path: string): string[] {
  return transport.requests
    .filter((request) => request.url.pathname.endsWith(path))
    .map((request) => request.url.pathname);
}

beforeEach(async () => {
  route = (request) => {
    const path = request.url.pathname;
    const environmentId = path.split("/")[4];
    if (path === "/api/sandboxes" && request.method === "GET") {
      return jsonResponse(200, { sandboxes: guideFacts.sandboxes });
    }
    if (path.endsWith("/hosts") && request.method === "GET") {
      return jsonResponse(200, {
        hosts:
          environmentId === PERSONAL_ID || environmentId === TEAM_ID
            ? [authnHostRecord]
            : [],
      });
    }
    if (path.endsWith("/members") && request.method === "GET") {
      return jsonResponse(200, { viewer: { effectiveRole: "editor" } });
    }
    if (path.endsWith("/secrets") && request.method === "GET") {
      return jsonResponse(200, {
        secrets: [
          authnSecretRowFixture({
            id: secret.secretId,
            name: secret.name,
            kind: secret.kind,
            protocol: secret.kind,
            hosts: secret.destinations,
            currentVersionId: secret.currentVersionId,
            updatedAt: secret.updatedAt,
            variables: [],
          }),
        ],
      });
    }
    return undefined;
  };
  transport = installOwnEnvironmentTransport(route, personalDirectory);
  runtime = createOwnEnvironmentAuthRuntime();
  await signInOwnEnvironment(runtime);
  useAuthStore.setState({ shareableTeams: [] });
});

afterEach(() => {
  guideFacts.tasks = [];
  guideFacts.personalHosts = [];
  guideFacts.sandboxes = [];
  cleanup();
  transport.restore();
  runtime.dispose();
  hostBoundary.client = null;
  useAuthStore.setState({ status: "signed-out" });
  resetNegotiatedManifests();
});

describe("the Guide's secret card through authn", () => {
  it("checks a live Personal secret even when the host does not serve the secrets-list method", async () => {
    const hostSecrets: string[] = [];
    const handlers: MockHandlerMap<HostRpcRegistry> = {
      "environment.status": () =>
        environmentStatusFixture({
          principal: { kind: "personal" },
        }),
      "providers.list": () => ({ providers: [], native: null }),
      "environment.secrets.list": () => {
        hostSecrets.push("list");
        return { secrets: [], removed: [] };
      },
    };
    mountChecklist(handlers, true);

    await waitFor(() => {
      expect(screen.getByTestId("guide-secret-card").textContent).toBe("true");
    });
    expect(authnRequestsFor("/" + PERSONAL_ID + "/secrets")).toEqual([
      "/api/v3/environments/" + PERSONAL_ID + "/secrets",
    ]);
    expect(hostSecrets).toEqual([]);
  });

  it("names the host's own team environment in its onboarding secrets read", async () => {
    useAuthStore.setState({
      shareableTeams: [{ teamId: "team-1", slug: "acme", avatarUrl: null }],
    });
    const hostSecrets: string[] = [];
    const handlers: MockHandlerMap<HostRpcRegistry> = {
      "environment.status": () =>
        environmentStatusFixture({
          principal: { kind: "team", teamName: "Acme" },
        }),
      "providers.list": () => ({ providers: [], native: null }),
      "environment.secrets.list": () => {
        hostSecrets.push("list");
        return { secrets: [], removed: [] };
      },
    };
    transport.restore();
    transport = installOwnEnvironmentTransport(route, teamDirectory);
    mountChecklist(handlers, true);

    await waitFor(() => {
      expect(screen.getByTestId("guide-secret-card").textContent).toBe("true");
    });
    const secretReads = transport.requests
      .filter(
        (request) =>
          request.method === "GET" && request.url.pathname.endsWith("/secrets"),
      )
      .map((request) => request.url.pathname);
    expect(secretReads).not.toHaveLength(0);
    expect(
      secretReads.every(
        (path) => path === "/api/v3/environments/" + TEAM_ID + "/secrets",
      ),
    ).toBe(true);
    expect(hostSecrets).toEqual([]);
  });

  it("leaves the card out on a computer in no environment, and asks for no secrets", async () => {
    mountChecklist(
      {
        "environment.status": () =>
          environmentStatusFixture({ principal: null }),
        "providers.list": () => ({ providers: [], native: null }),
      },
      true,
    );

    await waitFor(() => {
      expect(screen.getByTestId("guide-secret-card").textContent).toBe(
        "not shown",
      );
    });
    expect(authnRequestsFor("/secrets")).toEqual([]);
  });

  it("checks Personal's secret on the cloud with no computer, from the account's environment list", async () => {
    mountTestSelectionAuthority({ hosts: [] });
    mountChecklist({}, false);

    await waitFor(() => {
      expect(screen.getByTestId("guide-secret-card").textContent).toBe("true");
    });
    expect(authnRequestsFor("/" + PERSONAL_ID + "/secrets")).toEqual([
      "/api/v3/environments/" + PERSONAL_ID + "/secrets",
    ]);
  });

  /** The Guide on the cloud with no computer, this computer the first host. */
  function mountGuideOnCloud(second: {
    readonly hostId: string;
    readonly kind: "personal" | "sandbox";
  }): QueryClient {
    guideFacts.tasks = [{}];
    guideFacts.personalHosts = [
      { hostId: "this-computer", kind: "personal" },
      second,
    ];
    mountTestSelectionAuthority({ hosts: [] });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    hostBoundary.client = null;
    render(
      <OwnEnvironmentAuthProvider binding={runtime.binding}>
        <QueryClientProvider client={queryClient}>
          <GuideRail />
          <GuideSecretCard />
        </QueryClientProvider>
      </OwnEnvironmentAuthProvider>,
    );
    return queryClient;
  }

  it.each([
    { second: "a second computer", kind: "personal" as const, sandboxes: [] },
    {
      second: "an ordinary sandbox",
      kind: "sandbox" as const,
      sandboxes: [sandboxSummaryFixture({ hostId: "second-host" })],
    },
  ])(
    "drops the Guide group from the rail on the cloud once the secret is the last step, the second host $second",
    async ({ kind, sandboxes }) => {
      guideFacts.sandboxes = sandboxes;
      mountGuideOnCloud({ hostId: "second-host", kind });

      await waitFor(() => {
        expect(screen.getByTestId("guide-in-rail").textContent).toBe("false");
      });
    },
  );

  it.each([
    {
      second: "the Automations host",
      sandboxes: [
        sandboxSummaryFixture({ hostId: "second-host", kind: "automation" }),
      ],
    },
    { second: "a sandbox the list has no row for", sandboxes: [] },
  ])(
    "keeps the Guide group in the rail when the second host is $second",
    async ({ sandboxes }) => {
      guideFacts.sandboxes = sandboxes;
      const queryClient = mountGuideOnCloud({
        hostId: "second-host",
        kind: "sandbox",
      });

      // Every other step has its answer, the sandbox list included.
      await waitFor(() => {
        expect(screen.getByTestId("guide-secret-card").textContent).toBe(
          "true",
        );
        expect(authnRequestsFor("/api/sandboxes")).not.toHaveLength(0);
        expect(queryClient.isFetching()).toBe(0);
      });
      expect(screen.getByTestId("guide-in-rail").textContent).toBe("true");
    },
  );
});
