import "../../../../__tests__/test-browser-apis";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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
} from "../../../../__tests__/create-fake-runner-host";
import type { AuthService } from "@/lib/auth/auth-service";
import { EnvironmentsPage } from "@/components/settings/environments/environments-page";
import { hostQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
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
    queryClient = new QueryClient({
      defaultOptions: {
        mutations: { retry: false },
        queries: { retry: false },
      },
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

  async function mountAccept(accountHasTeam: boolean): Promise<{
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
        return Promise.resolve(directoryRows(rows()));
      },
      transport: createFakeEnvironmentCloudTransport({ environments: rows }),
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
      expect(queryClient.isFetching()).toBe(0);
    });
    expect(screen.queryByTestId("environments-row-team-env-new")).toBeNull();

    return { events, joined };
  }

  it("draws the team just joined with its role, not as Read-only settings", async () => {
    const { events, joined } = await mountAccept(false);

    events.length = 0;
    joined.current = true;
    const unsubscribe = useAuthStore.subscribe((state, previous) => {
      if (state.shareableTeams.length > previous.shareableTeams.length)
        events.push("teams-in-store");
    });
    try {
      await userEvent.click(screen.getByRole("button", { name: "Accept" }));
      const row = await screen.findByTestId("environments-row-team-env-new");

      expect(events).toEqual(["reread", "teams-in-store", "list-request"]);
      expect(row.textContent).toContain("Acme New");
      expect(row.textContent).toContain("Editor");
      expect(row.textContent).not.toContain("Viewer");
      const lists = queryClient.getQueriesData<EnvironmentListResponseV11>({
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

  it("draws the team just joined when the account already carried it", async () => {
    const { events, joined } = await mountAccept(true);

    // The account already carries the team, so only the explicit invalidation brings the new row.
    events.length = 0;
    joined.current = true;
    const unsubscribe = useAuthStore.subscribe((state, previous) => {
      if (state.shareableTeams.length > previous.shareableTeams.length)
        events.push("teams-in-store");
    });
    try {
      await userEvent.click(screen.getByRole("button", { name: "Accept" }));
      const row = await screen.findByTestId("environments-row-team-env-new");

      expect(events).toEqual(["reread", "list-request"]);
      expect(row.textContent).toContain("Acme New");
      expect(row.textContent).toContain("Editor");
      expect(row.textContent).not.toContain("Viewer");
      const lists = queryClient.getQueriesData<EnvironmentListResponseV11>({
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
