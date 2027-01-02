import {
  queryOptions,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PersonalPageFrame } from "@/components/settings/personal/personal-page-frame";
import {
  creditsAuth,
  makeCreditsQueryClient,
  useCreditsAuthFixture,
} from "@/components/settings/panels/__tests__/credits-auth-fixture";
import {
  listCreditsEnvironments,
  resetEnvironmentPick,
} from "@/components/settings/panels/__tests__/credits-environment-fixture";
import { EnvironmentPickUpkeep } from "@/components/settings/environment/environment-pick-upkeep";
import { UnresolvedEnvironmentPage } from "@/components/settings/environment/unresolved-environment-page";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { SETTINGS_SECTIONS } from "@/lib/settings-sections";
import { UNRESOLVED_PICK } from "@/lib/settings-environment-pages";
import type { HostRpcRegistry } from "@/lib/host";
import { queryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { serveComputer } from "@/lib/host/test-support/serving-computer";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  useEnvironmentPick,
  useSettingsEnvironmentPickStore,
} from "@/stores/settings/settings-environment-pick-store";

const scope = vi.hoisted(
  (): {
    failed: boolean;
    retry: () => void;
    activeHostId: string | null;
    hosts: HostScopeOption[];
  } => ({
    failed: false,
    retry: vi.fn(),
    activeHostId: "window-host",
    hosts: [],
  }),
);
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useAuthService: () => useCreditsAuthFixture(),
  useHostBinding: () => ({ auth: useCreditsAuthFixture() }),
}));
vi.mock("@/hooks/environment/use-registered-host-environment-statuses", () => {
  const statuses = new Map<string, null>();
  const failedHostIds = new Set<string>();
  return {
    useRegisteredHostEnvironmentAnswers: () => statuses,
    useRegisteredHostEnvironmentStatuses: () => ({ statuses, failedHostIds }),
    environmentStatusQueryOptions: () => ({ queryKey: ["status"] }),
  };
});
vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { hostOptionsFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  const options = hostOptionsFixture({});
  return { useHostOptions: () => options };
});
vi.mock("@/components/settings/host-scope/use-host-scope", async () => {
  const { hostScopeFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  return {
    WINDOW_HOST_SELECTION: {},
    useHostScopeFor: () =>
      hostScopeFixture({
        hosts: scope.hosts,
        activeHostId: scope.activeHostId,
        host: null,
        listsFailed: scope.failed,
        retryLists: scope.retry,
      }),
    usePersonalHostScope: () => hostScopeFixture({}),
  };
});

beforeEach(() => {
  scope.failed = false;
  scope.activeHostId = "window-host";
  scope.hosts = [];
  vi.mocked(scope.retry).mockClear();
  useSettingsEnvironmentPickStore.setState({
    pick: null,
    defaultPick: UNRESOLVED_PICK,
  });
});
afterEach(cleanup);

// The Environments page is where a configuration gets picked, so it is never
// held back, and Billing and Usage say for themselves what they can't show yet
// (`PersonalPageFrame`).
it.each(
  SETTINGS_SECTIONS.filter(
    (section) =>
      section.group === "personal" &&
      section.id !== "environments" &&
      section.id !== "credits" &&
      section.id !== "usage",
  ),
)(
  "holds $id without mounting its editors until a configuration is known",
  ({ id }) => {
    const queryClient = new QueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <PersonalPageFrame section={id}>
          <button>Edit configuration</button>
        </PersonalPageFrame>
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("environment-source-loading")).toBeTruthy();
    expect(screen.queryByText("Edit configuration")).toBeNull();
  },
);

it("mounts the Environments page itself while no configuration is known", () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <PersonalPageFrame section="environments">
        <button>Choose an environment</button>
      </PersonalPageFrame>
    </QueryClientProvider>,
  );
  expect(screen.getByText("Choose an environment")).toBeTruthy();
  expect(screen.queryByTestId("environment-source-loading")).toBeNull();
});

it("shows the failed host list and retries it without mounting a Personal page", () => {
  scope.failed = true;
  render(
    <QueryClientProvider client={new QueryClient()}>
      <PersonalPageFrame section="mcp-servers">
        <button>Edit configuration</button>
      </PersonalPageFrame>
    </QueryClientProvider>,
  );
  expect(screen.getByText("Couldn't load your hosts")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(scope.retry).toHaveBeenCalledOnce();
  expect(screen.queryByText("Edit configuration")).toBeNull();
});

it("observes an errored status read and retries that host's query", async () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const queryKey = queryKeys.hostMethod<HostRpcRegistry, "environment.status">(
    "window-host",
    "environment.status",
    {},
  );
  render(
    <QueryClientProvider client={queryClient}>
      <PersonalPageFrame section="providers">
        <button>Edit configuration</button>
      </PersonalPageFrame>
    </QueryClientProvider>,
  );
  await act(async () => {
    await queryClient
      .fetchQuery(
        queryOptions({
          queryKey,
          queryFn: () => Promise.reject(new Error("unavailable")),
        }),
      )
      .catch(() => undefined);
  });
  expect(screen.getByText("Couldn't read these settings.")).toBeTruthy();
  expect(screen.queryByTestId("environment-source-loading")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(queryClient.getQueryState(queryKey)?.isInvalidated).toBe(true);
  expect(screen.queryByText("Edit configuration")).toBeNull();
});

/** The page as Settings mounts it: held until the upkeep works a default out. */
function WaitingPage() {
  const pick = useEnvironmentPick();
  return pick.kind === "unresolved" ? (
    <UnresolvedEnvironmentPage />
  ) : (
    <p>Resolved to {pick.kind}</p>
  );
}

describe("a default pick that waits on Personal's host list", () => {
  const LINE = "Couldn't read these settings.";
  let hostList: () => Promise<{ status: number; text: string }>;

  beforeEach(() => {
    resetEnvironmentPick();
    useSettingsEnvironmentPickStore.setState({
      pick: null,
      defaultPick: UNRESOLVED_PICK,
    });
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "u1", userName: "Ada", email: "ada@example.com" },
        { userId: "u1", username: "ada" },
        [],
      );
    creditsAuth.listEnvironments.mockReset();
    creditsAuth.summaryTransport.mockReset();
    listCreditsEnvironments(creditsAuth, []);
    creditsAuth.teamTransport.mockReset();
    creditsAuth.teamTransport.mockImplementation(() => hostList());
  });
  afterEach(() => {
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    useSelectionAuthorityStore.getState().reset();
  });

  function mountWaitingPage(): void {
    render(
      <QueryClientProvider client={makeCreditsQueryClient()}>
        <EnvironmentPickUpkeep />
        <WaitingPage />
      </QueryClientProvider>,
    );
  }

  const answered = () =>
    Promise.resolve({ status: 200, text: JSON.stringify({ hosts: [] }) });
  const failing = () => Promise.resolve({ status: 503, text: "" });

  it.each([
    {
      pageHost: "no computer serves the window",
      activeHostId: null,
      hosts: [],
    },
    {
      pageHost: "the window is on a listed sandbox",
      activeHostId: "sandbox-host",
      hosts: [
        hostScopeOptionFixture({
          hostId: "sandbox-host",
          isLocalMachine: false,
          sandbox: {
            state: "awake",
            registryState: "awake",
            frozen: false,
            summary: sandboxSummaryFixture({ hostId: "sandbox-host" }),
            ownerKind: "unknown",
            teamOwned: false,
          },
        }),
      ],
    },
  ])(
    "says the read failed and resolves on Retry when $pageHost",
    async ({ activeHostId, hosts }) => {
      scope.activeHostId = activeHostId;
      scope.hosts = hosts;
      // The store holds a default for the serving host alone.
      if (activeHostId !== null) serveComputer(activeHostId);
      hostList = failing;
      mountWaitingPage();

      expect(await screen.findByText(LINE)).toBeTruthy();
      expect(screen.queryByTestId("environment-source-loading")).toBeNull();

      hostList = answered;
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));

      expect(await screen.findByText("Resolved to personal")).toBeTruthy();
      expect(screen.queryByText(LINE)).toBeNull();
    },
  );

  it("waits, with no error, while Personal's host list is pending", async () => {
    scope.activeHostId = null;
    hostList = () =>
      Promise.withResolvers<{ status: number; text: string }>().promise;
    mountWaitingPage();

    await waitFor(() =>
      expect(creditsAuth.teamTransport).toHaveBeenCalledTimes(1),
    );
    expect(screen.getByTestId("environment-source-loading")).toBeTruthy();
    expect(screen.queryByText(LINE)).toBeNull();
  });

  it("shows no error for a failed Personal list while the window's computer decides", async () => {
    scope.hosts = [hostScopeOptionFixture({ hostId: "window-host" })];
    hostList = failing;
    const client = makeCreditsQueryClient();
    render(
      <QueryClientProvider client={client}>
        <EnvironmentPickUpkeep />
        <WaitingPage />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(creditsAuth.teamTransport).toHaveBeenCalledTimes(1),
    );
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(screen.getByTestId("environment-source-loading")).toBeTruthy();
    expect(screen.queryByText(LINE)).toBeNull();
  });
});
