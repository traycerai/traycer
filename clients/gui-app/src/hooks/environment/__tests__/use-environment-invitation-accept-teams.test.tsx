import "../../../../__tests__/test-browser-apis";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  EnvironmentDescriptorV11,
  EnvironmentListResponseV11,
} from "@traycer/protocol/host/environment/contracts";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import type { AuthIdentityValidationResult } from "@traycer-clients/shared/auth/auth-validation-types";
import type { EnvironmentDirectoryResult } from "@traycer-clients/shared/host-client/environment-directory";
import {
  AUTHENTICATED_USER_FIXTURE_ID,
  createAuthenticatedUserFixture,
} from "@traycer-clients/shared/test-fixtures/authenticated-user";
import {
  createFakeEnvironmentCloudServices,
  createFakeEnvironmentCloudTransport,
  jsonEnvironmentAnswer,
} from "../../../../__tests__/create-fake-runner-host";
import type { AuthService } from "@/lib/auth/auth-service";
import { EnvironmentsPage } from "@/components/settings/environments/environments-page";
import { createAppQueryClient } from "@/lib/query-client";
import { hostQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { ENVIRONMENT_CLOUD_QUERY_SCOPE } from "../use-environment-cloud";
import { useEnvironmentInvitationAcceptMutation } from "../use-environment-invitations";

const mocks = vi.hoisted(() => ({
  binding: null as {
    readonly auth: AuthService;
    readonly directory: {
      readonly refresh: () => Promise<readonly never[]>;
      readonly list: () => Promise<readonly never[]>;
      readonly findById: () => null;
      readonly onChange: () => { readonly dispose: () => void };
    };
  } | null,
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => mocks.binding,
}));
vi.mock("@/components/settings/host-scope/use-host-scope", async () => {
  const { hostScopeFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  const useScope = () => hostScopeFixture({});
  return {
    WINDOW_HOST_SELECTION: {
      scopedHostId: null,
      setScopedHostId: () => undefined,
    },
    useHostScope: useScope,
    usePersonalHostScope: useScope,
    useHostScopeFor: useScope,
  };
});
vi.mock("@/providers/use-runner-host", () => {
  const runnerHost = {
    hostManagement: null,
    signInUrl: "",
    onLocalHostChange: () => ({ dispose: () => undefined }),
    refreshHostFleet: () => Promise.resolve(),
  };
  return {
    useRunnerHost: () => runnerHost,
    useRunnerHostOrNull: () => runnerHost,
  };
});

const EPOCH = new Date(0);
const BEARER = "t1";

const PERSONAL_ROW: EnvironmentDescriptorV11 = {
  environmentId: "env-personal",
  ownerKind: "user",
  ownerId: AUTHENTICATED_USER_FIXTURE_ID,
  roomId: "room-personal",
  label: "Personal",
  effectiveRole: "owner",
  kind: "personal",
  hostCount: 0,
  providerHandle: null,
};

const TEAM_ROW: EnvironmentDescriptorV11 = {
  environmentId: "env-new",
  ownerKind: "organization",
  ownerId: "team-new",
  roomId: "room-new",
  label: "Acme New",
  effectiveRole: "editor",
  kind: "team",
  hostCount: 1,
  providerHandle: "acme-new",
};

function userWithTheTeam(): AuthenticatedUser {
  const user = createAuthenticatedUserFixture(undefined);
  const subscription = {
    id: "sub-team",
    userID: AUTHENTICATED_USER_FIXTURE_ID,
    orgID: null,
    teamID: "team-new",
    customerId: "cus-team",
    createdAt: EPOCH,
    updatedAt: EPOCH,
    subscriptionExpiry: null,
    trialEndsAt: null,
    subscriptionStatus: "ULTRA_1X_V3",
    hasPaymentMethod: true,
    rechargeRateSeconds: 60,
    isInTrial: false,
    totalPlanCredits: 500,
    hasActiveBundle: false,
    bundleSummary: { bundleTotal: 0, bundleConsumed: 0, bundleRemaining: 0 },
    team: {
      id: "team-new",
      slug: "acme-new",
      avatarUrl: null,
      privacyMode: false,
      createdAt: EPOCH,
      updatedAt: EPOCH,
    },
  } satisfies AuthenticatedUser["teamSubscriptions"][number];
  return { ...user, teamSubscriptions: [subscription] };
}

function directoryRows(
  rows: readonly EnvironmentDescriptorV11[],
): EnvironmentDirectoryResult {
  return {
    kind: "ok",
    list: {
      environments: rows.map((row) => ({
        environmentId: row.environmentId,
        ownerKind: row.ownerKind,
        ownerId: row.ownerId,
        roomId: row.roomId,
        label: row.label,
      })),
    },
  };
}

function AcceptButton(): ReactNode {
  const accept = useEnvironmentInvitationAcceptMutation();
  return (
    <button
      type="button"
      onClick={() => accept.mutate({ environmentId: TEAM_ROW.environmentId })}
    >
      Accept
    </button>
  );
}

describe("accepting an invitation reads the account before the environment list", () => {
  let queryClient: QueryClient;
  let auth: AuthService | null = null;

  beforeEach(() => {
    queryClient = createAppQueryClient();
    const defaults = queryClient.getDefaultOptions();
    queryClient.setDefaultOptions({
      ...defaults,
      mutations: { ...defaults.mutations, retry: false },
      queries: { ...defaults.queries, retry: false },
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    queryClient.clear();
    auth?.dispose();
    auth = null;
    mocks.binding = null;
    useAuthStore.setState({
      status: "signed-out",
      contextMetadata: null,
      shareableTeams: [],
    });
  });

  async function mountAccept(
    accountHasTeam: boolean,
    initialRead: Promise<EnvironmentDirectoryResult> | null,
  ): Promise<{
    readonly events: string[];
    readonly joined: { current: boolean };
  }> {
    const events: string[] = [];
    const joined = { current: false };
    const rows = (): EnvironmentDescriptorV11[] =>
      joined.current ? [PERSONAL_ROW, TEAM_ROW] : [PERSONAL_ROW];
    const services = createFakeEnvironmentCloudServices({
      listEnvironments: () => {
        events.push("list-request");
        return initialRead !== null && !joined.current
          ? initialRead
          : Promise.resolve(directoryRows(rows()));
      },
      transport: createFakeEnvironmentCloudTransport({
        environments: rows,
        onRequest: (request) => {
          if (
            request.method !== "GET" ||
            new URL(request.url).pathname !==
              "/api/v3/environments/me/settings-summary"
          )
            return null;
          return jsonEnvironmentAnswer({
            version: 1,
            summaries: rows().map((row) => ({
              environmentId: row.environmentId,
              effectiveRole: row.effectiveRole,
              hostCount: row.hostCount,
              memberCount: row.ownerKind === "user" ? null : 1,
            })),
          });
        },
      }),
      runnerHostOverrides: {
        validateAuthTokenIdentity:
          (): Promise<AuthIdentityValidationResult> => {
            events.push("reread");
            return Promise.resolve({
              kind: "valid",
              user:
                joined.current || accountHasTeam
                  ? userWithTheTeam()
                  : createAuthenticatedUserFixture(undefined),
            });
          },
      },
    });
    const service = services.auth;
    auth = service;
    service.applyExternalSession({
      status: "signed-in",
      token: BEARER,
      profile: {
        userId: AUTHENTICATED_USER_FIXTURE_ID,
        userName: "Test User",
        email: "test@example.com",
        avatarUrl: null,
      },
      user: accountHasTeam
        ? userWithTheTeam()
        : createAuthenticatedUserFixture(undefined),
    });
    vi.spyOn(service, "listEnvironmentInvitations").mockResolvedValue({
      invitations: [],
    });
    vi.spyOn(service, "acceptEnvironmentInvitation").mockResolvedValue({
      outcome: "accepted",
    });
    mocks.binding = {
      auth: service,
      directory: {
        refresh: () => Promise.resolve([]),
        list: () => Promise.resolve([]),
        findById: () => null,
        onChange: () => ({ dispose: () => undefined }),
      },
    };
    render(
      <QueryClientProvider client={queryClient}>
        <AcceptButton />
        <EnvironmentsPage />
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(events).toEqual(["list-request"]);
      if (initialRead === null) expect(queryClient.isFetching()).toBe(0);
    });
    expect(screen.queryByTestId("environments-row-team-env-new")).toBeNull();

    return { events, joined };
  }

  it("replaces a directory read started before accepting a seat on a known team", async () => {
    const prior = Promise.withResolvers<EnvironmentDirectoryResult>();
    const { joined } = await mountAccept(true, prior.promise);
    joined.current = true;
    try {
      await userEvent.click(screen.getByRole("button", { name: "Accept" }));
      expect(
        await screen.findByTestId("environments-row-team-env-new"),
      ).toBeTruthy();
    } finally {
      await act(async () => {
        prior.resolve(directoryRows([PERSONAL_ROW]));
        await prior.promise;
      });
    }
    expect(screen.getByTestId("environments-row-team-env-new")).toBeTruthy();
  });

  it("refreshes a list opened during account revalidation with a warm directory", async () => {
    const { joined } = await mountAccept(true, null);
    cleanup();
    // Retain just the warm directory, as after a Personal-only visit.
    queryClient.removeQueries({
      queryKey: hostQueryKeys.methodScope(
        ENVIRONMENT_CLOUD_QUERY_SCOPE,
        "environment.list",
      ),
    });
    if (auth === null) throw new Error("Account not mounted");
    const release = Promise.withResolvers<null>();
    const revalidate = vi
      .spyOn(auth, "revalidateCurrentContextAfterInvalidation")
      .mockReturnValueOnce(release.promise);
    render(
      <QueryClientProvider client={queryClient}>
        <AcceptButton />
      </QueryClientProvider>,
    );
    joined.current = true;
    await userEvent.click(screen.getByRole("button", { name: "Accept" }));
    await waitFor(() => expect(revalidate).toHaveBeenCalledOnce());
    render(
      <QueryClientProvider client={queryClient}>
        <EnvironmentsPage />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    await act(async () => {
      release.resolve(null);
      await release.promise;
    });
    expect(
      await screen.findByTestId("environments-row-team-env-new"),
    ).toBeTruthy();
  });

  it.each([
    {
      title: "draws the team just joined after the account gains membership",
      accountHasTeam: false,
      expectedEvents: ["reread", "teams-in-store", "list-request"],
    },
    {
      // With no change to the team set, only explicit invalidation brings the new row.
      title: "draws the team just joined when the account already carried it",
      accountHasTeam: true,
      expectedEvents: ["reread", "list-request"],
    },
  ])("$title", async ({ accountHasTeam, expectedEvents }) => {
    const { events, joined } = await mountAccept(accountHasTeam, null);
    events.length = 0;
    joined.current = true;
    const unsubscribe = useAuthStore.subscribe((state, previous) => {
      if (state.shareableTeams.length > previous.shareableTeams.length)
        events.push("teams-in-store");
    });
    try {
      await userEvent.click(screen.getByRole("button", { name: "Accept" }));
      const row = await screen.findByRole("button", {
        name: /^Acme New\s*1 member\b/,
      });
      expect(row.getAttribute("data-testid")).toBe(
        "environments-row-team-env-new",
      );
      await userEvent.click(row);
      expect(
        screen.getByRole("heading", { name: "Acme New", level: 2 }),
      ).toBeTruthy();
      const meta = screen.getByTestId("environments-detail-meta").textContent;
      expect(meta).toContain("Team · 1 member · Editor");
      expect(meta).not.toContain("Viewer");
      expect(events).toEqual(expectedEvents);
      const lists = queryClient.getQueriesData<EnvironmentListResponseV11>({
        type: "active",
        predicate: (query) =>
          hostQueryKeys.matchesMethodOnAnyHost(
            query.queryKey,
            "environment.list",
          ),
      });
      expect(
        lists
          .flatMap(([, data]) => data?.environments ?? [])
          .find((environment) => environment.environmentId === "env-new"),
      ).toMatchObject({ effectiveRole: "editor", providerHandle: "acme-new" });
    } finally {
      unsubscribe();
    }
    await act(async () => {
      await queryClient.cancelQueries();
    });
  });
});
