import type {
  AuthenticatedUser,
  AuthenticatedUserCampaignCredit,
} from "@traycer/protocol/auth";
import type {
  EnvironmentSecretV12,
  EnvironmentStatusResponseV12,
} from "@traycer/protocol/host/environment-schemas";
import type { RunningHost } from "@/components/settings/environment/hosts-running-configuration-model";
import type { ThisComputer } from "@/components/settings/move/this-computer";
import type { ThisComputersMove } from "@/components/settings/move/use-this-computers-move";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import type { StagedSandboxTarget } from "@/stores/composer/staged-sandbox-store";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import {
  composerSurfaceKey,
  landingDraftOwnSurfaceKey,
} from "@/stores/host/surface-host-selection-store";
import type { OpenSettingsModalOpts } from "@/stores/tabs/system-overlay-types";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  awaitingSeatPayment,
  teamSubscription,
  userSubscription,
  userWith,
} from "@/lib/sandboxes/__tests__/auth-user-fixture";
import {
  profile,
  provider,
} from "@/components/settings/panels/permissions/__tests__/judge-test-support";
import { useOnePlanMoveStore } from "@/stores/settings/one-plan-move-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { armSettingsOpenIntent } from "@/stores/tabs/settings-open-intent-store";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsScopeStore } from "@/stores/settings/settings-scope-store";
import { useSettingsVisit } from "@/stores/settings/settings-scope-store";
import { useSettingsSectionDeparture } from "@/stores/tabs/settings-open-intent-store";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import {
  DESKTOP_WIDTH,
  PHONE_WIDTH,
  restoreWindowWidth,
  setWindowWidth,
} from "@/__tests__/window-width";
import {
  CREDITS_INITIAL_SHAREABLE_TEAMS,
  creditsAuth,
  makeCreditsQueryClient,
} from "@/components/settings/panels/__tests__/credits-auth-fixture";
import {
  ACME,
  BETA,
  listCreditsEnvironments,
  pickTeam,
  resetEnvironmentPick,
} from "@/components/settings/panels/__tests__/credits-environment-fixture";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";

const mocks = vi.hoisted(() => ({
  providers: [] as ProviderCliState[],
  secrets: [] as EnvironmentSecretV12[],
  tasks: [] as readonly { readonly id: string }[],
  hosts: [] as RunningHost[],
  status: null as EnvironmentStatusResponseV12 | null,
  user: null as AuthenticatedUser | null,
  openLink: vi.fn(() => Promise.resolve()),
  thisComputer: {
    hostId: null as string | null,
    hostName: "this computer",
    client: null,
  },
  thisComputersMove: "unknown" as ThisComputersMove,
  useRealMove: false,
  windowSurface: "",
  openedSettings: null as OpenSettingsModalOpts | null,
  overlayActive: true,
}));

vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => mocks.openLink,
}));

vi.mock("@/hooks/providers/use-providers-list-query", () => ({
  useProvidersListForClient: () => ({
    data: { providers: mocks.providers },
  }),
}));

vi.mock("@/hooks/host/use-host-query", () => ({
  useHostQuery: (args: { readonly method: string }) => ({
    data: args.method === "environment.status" ? mocks.status : undefined,
    error: null,
  }),
}));

vi.mock("@/hooks/environment/use-host-own-environment", () => ({
  useHostOwnEnvironment: (
    client: unknown,
    hostId: string | null,
    enabled: boolean,
  ) => {
    const resolved = enabled && client !== null && hostId !== null;
    return {
      environmentId: resolved ? "env-personal" : null,
      resolved,
    };
  },
}));

vi.mock("@/hooks/environment/use-live-secrets-query", () => ({
  useLiveSecretsQuery: (args: { readonly enabled: boolean }) => ({
    data: args.enabled ? mocks.secrets : undefined,
    isError: false,
  }),
}));

vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostMethodSupport: () => true,
}));

vi.mock("@/hooks/host/use-requester-host-id", () => ({
  useRequesterHostId: () => "host-1",
}));

// This computer and where its settings stand: the move card's own boundary,
// faked here so these cases stay about the cards. The default says this
// window has no computer of its own, which hides the move card for every case
// but the one that sets it.
vi.mock("@/components/settings/move/this-computer", () => ({
  useThisComputer: () => mocks.thisComputer,
}));
vi.mock(
  "@/components/settings/move/use-this-computers-move",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/settings/move/use-this-computers-move")
      >();
    return {
      ...actual,
      useThisComputersMove: (
        computer: ThisComputer,
        enabled: boolean,
      ): ThisComputersMove =>
        mocks.useRealMove
          ? actual.useThisComputersMove(computer, enabled)
          : mocks.thisComputersMove,
    };
  },
);

vi.mock("@/hooks/epics/use-cloud-epic-tasks-query", () => ({
  useCloudEpicTasksQuery: () => ({ tasks: mocks.tasks }),
}));

// The computers Personal reaches come from one hook, not the account registry.
vi.mock(
  "@/components/settings/environment/use-hosts-running-configuration",
  () => ({
    useHostsRunningPersonal: () => ({
      hosts: mocks.hosts,
      state: "ready",
      collisions: [],
      retry: () => undefined,
    }),
  }),
);

vi.mock("@/hooks/sandboxes/use-sandbox-list-query", () => ({
  useSandboxRows: () => ({ data: [] }),
}));

vi.mock(
  "@/hooks/host/use-composer-surface-host-pin",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/host/use-composer-surface-host-pin")
    >()),
    useComposerSurfaceHostKey: () => mocks.windowSurface,
  }),
);

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useOptionalHostClient: () => ({}),
    useAuthService: () => creditsAuth,
    useHostBinding: () => ({ auth: creditsAuth }),
  };
});

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => ({ signInUrl: "https://traycer.ai/sign-in" }),
  useRunnerHost: () => ({ signInUrl: "https://traycer.ai/sign-in" }),
}));
vi.mock("@/hooks/auth/use-refresh-credits-on-traycer-turn", () => ({
  useRefreshCreditsOnTraycerTurn: () => undefined,
}));

const navigateMock = vi.hoisted(() => vi.fn());
const activateTabIntentMock = vi.hoisted(() =>
  vi.fn((_navigate: unknown, _intent: unknown, _options: unknown) => true),
);
const setSectionMock = vi.hoisted(() => vi.fn());
const startNewTaskMock = vi.hoisted(() => vi.fn());

vi.mock(
  "@/components/task-bots/new-conversation-actions",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/task-bots/new-conversation-actions")
    >()),
    startNewTask: startNewTaskMock,
  }),
);

vi.mock("@/lib/tab-navigation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/tab-navigation")>();
  return { ...actual, activateTabIntent: activateTabIntentMock };
});

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@tanstack/react-router")>();
  return { ...actual, useNavigate: () => navigateMock };
});

vi.mock("@/stores/tabs/system-tab-modal-bridge", () => ({
  getSystemTabModalApi: () => ({
    isOverlayActive: () => mocks.overlayActive,
    setSection: (section: OpenSettingsModalOpts["section"]) => {
      setSectionMock(section);
      useSettingsSectionStore.getState().setSection(section);
    },
    openSettings: (options: OpenSettingsModalOpts) => {
      mocks.openedSettings = options;
      armSettingsOpenIntent(options);
      if (mocks.overlayActive && options.section !== null)
        useSettingsSectionStore.getState().setSection(options.section);
    },
  }),
}));

import { GettingStartedSettingsPanel } from "@/components/settings/panels/getting-started-settings-panel";
import { CreditsSettingsPanel } from "@/components/settings/panels/credits-settings-panel";
import {
  RETIRED_PROVIDER_VARIABLES,
  RETIRED_SECRET_ROW_FIELDS,
} from "@traycer/protocol/host/released-wire-rows";

function storedKeyProvider(): ProviderCliState {
  return {
    ...provider("claude-code", [profile("work", "managed")]),
    apiKey: { supported: true, configured: true, source: "stored" },
  };
}

function secret(): EnvironmentSecretV12 {
  return {
    ...RETIRED_SECRET_ROW_FIELDS,
    providerVariables: [...RETIRED_PROVIDER_VARIABLES],
    secretId: "secret-1",
    name: "DEPLOY_KEY",
    kind: "api_key",
    protocol: null,
    destinations: [],
    currentVersionId: "v1",
    revoked: false,
    updatedAt: 1,
    variables: [],
  };
}

function runningHost(hostId: string, kind: RunningHost["kind"]): RunningHost {
  return {
    hostId,
    hostName: hostId,
    name: hostId,
    kind,
    isThisComputer: false,
  };
}

function personalHost(hostId: string): RunningHost {
  return runningHost(hostId, "personal");
}

function zeroUser(): AuthenticatedUser {
  return userWith(
    userSubscription({
      totalPlanCredits: 0,
      consumedFromPlan: 0,
      bonusCredits: 0,
      consumedFromBonus: 0,
      bundleRemaining: 0,
    }),
    [],
  );
}

function positiveUser(): AuthenticatedUser {
  return userWith(
    userSubscription({
      totalPlanCredits: 100,
      consumedFromPlan: 30,
      bonusCredits: 0,
      consumedFromBonus: 0,
      bundleRemaining: 0,
    }),
    [],
  );
}

function userWithPersonalOffer(
  teams: AuthenticatedUser["teamSubscriptions"],
): AuthenticatedUser {
  return {
    ...userWith(
      userSubscription({
        totalPlanCredits: 100,
        consumedFromPlan: 30,
        bonusCredits: 0,
        consumedFromBonus: 0,
        bundleRemaining: 0,
      }),
      [...teams],
    ),
    campaignCredits: [
      {
        campaignId: "personal-offer",
        name: "Personal offer",
        description: null,
        grantCredits: 5,
        remainingCredits: 5,
        endsAt: new Date(Date.now() + 86_400_000).toISOString(),
      } satisfies AuthenticatedUserCampaignCredit,
    ],
  };
}

const WINDOW_SURFACE = composerSurfaceKey("window-1");

function stageSandbox(
  target: Pick<StagedSandboxTarget, "kind" | "configuration">,
): void {
  const fullTarget: StagedSandboxTarget =
    target.kind === "new"
      ? newStage(target.configuration)
      : {
          kind: "existing",
          hostId: "host-1",
          sandboxId: "sandbox-1",
          name: "sandbox",
          configuration: target.configuration,
          verb: "resume",
        };
  useStagedSandboxStore.getState().stage(WINDOW_SURFACE, fullTarget);
}

/** One of the person's own that they chose to pay for themselves. */
function stageSelfPaidSandbox(): void {
  useStagedSandboxStore.getState().stage(WINDOW_SURFACE, {
    ...newStage({ kind: "personal" }),
    account: { type: "PERSONAL" },
  });
}

function newStage(
  configuration: StagedSandboxTarget["configuration"],
): Extract<StagedSandboxTarget, { kind: "new" }> {
  return {
    kind: "new",
    configuration,
    shape: {
      os: "linux",
      cpus: 2,
      memoryMb: 4096,
      diskMb: null,
      region: "us-east",
      idleMinutes: 30,
      destroyAfterRestingMinutes: 10_080,
    },
    name: "",
    wakeString: null,
  };
}

// The checklist reads Personal's environment through Query when no computer
// serves, so each rendered panel case gets its own client.
function renderPanel() {
  const queryClient = makeCreditsQueryClient();
  return render(
    <QueryClientProvider client={queryClient}>
      <GettingStartedSettingsPanel />
    </QueryClientProvider>,
  );
}

function renderChecklistWithDestination() {
  const queryClient = makeCreditsQueryClient();
  useSettingsSectionStore.getState().setSection("getting-started");
  const view = render(
    <QueryClientProvider client={queryClient}>
      <SettingsDestinationHarness />
    </QueryClientProvider>,
  );
  return { view, queryClient };
}

function SettingsDestinationHarness({
  surface = "modal",
}: {
  readonly surface?: "modal" | "tab" | "route" | null;
}) {
  const section = useSettingsSectionStore((state) => state.section);
  useSettingsVisit(surface);
  useSettingsSectionDeparture(section);
  if (surface === null) return null;
  return section === "credits" ? (
    <CreditsSettingsPanel />
  ) : (
    <GettingStartedSettingsPanel />
  );
}

describe("GettingStartedSettingsPanel", () => {
  beforeEach(() => {
    mocks.providers = [];
    mocks.secrets = [];
    mocks.tasks = [];
    mocks.hosts = [];
    mocks.status = null;
    mocks.user = zeroUser();
    mocks.windowSurface = WINDOW_SURFACE;
    creditsAuth.fetchAuthenticatedUser.mockReset();
    creditsAuth.fetchAuthenticatedUser.mockImplementation(() =>
      Promise.resolve(mocks.user),
    );
    creditsAuth.listCreditOffers.mockReset();
    creditsAuth.listCreditOffers.mockResolvedValue({ kind: "ok", offers: [] });
    creditsAuth.teamTransport.mockReset();
    creditsAuth.teamTransport.mockResolvedValue({
      status: 200,
      text: JSON.stringify({
        organization: { id: "team-1" },
        bundleSummary: { bundleRemaining: 0.001 },
        isOrgAdmin: true,
      }),
    });
    creditsAuth.listEnvironments.mockReset();
    creditsAuth.summaryTransport.mockReset();
    listCreditsEnvironments(creditsAuth, [ACME, BETA]);
    useStagedSandboxStore.setState({ bySurface: {} });
    mocks.thisComputer = {
      hostId: null,
      hostName: "this computer",
      client: null,
    };
    mocks.thisComputersMove = "unknown";
    mocks.useRealMove = false;
    mocks.openLink.mockClear();
    mocks.openedSettings = null;
    navigateMock.mockReset();
    activateTabIntentMock.mockClear();
    startNewTaskMock.mockReset();
    setSectionMock.mockReset();
    resetEnvironmentPick();
    useAccountContextStore.setState({ accountContext: { type: "PERSONAL" } });
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "u1", userName: "Ada", email: "ada@example.com" },
        { userId: "u1", username: "ada" },
        CREDITS_INITIAL_SHAREABLE_TEAMS,
      );
    useSettingsScopeStore.getState().reset();
    useSettingsSectionStore.setState({ section: "getting-started" });
    mocks.overlayActive = true;
    useOnePlanMoveStore.setState({
      request: null,
      keptLocalHostIds: new Set(),
      keptLocalByAccount: {},
    });
  });

  afterEach(() => {
    cleanup();
    useStagedSandboxStore.setState({ bySurface: {} });
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    useSettingsScopeStore.getState().reset();
    useSettingsSectionStore.setState({ section: null });
    useAccountContextStore.setState({ accountContext: { type: "PERSONAL" } });
    useOnePlanMoveStore.setState({
      request: null,
      keptLocalHostIds: new Set(),
      keptLocalByAccount: {},
    });
  });

  it("draws the design's four always-on steps and no tour, appearance, or browser cards", () => {
    renderPanel();

    expect(screen.getByRole("status").textContent).toBe("0 of 4 complete");
    expect(
      screen.getByRole("button", {
        name: "Add a key or sign in to a coding agent, Not started",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Start a task, Not started" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Add a secret if agents need one, Not started",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Install Traycer on another computer, Not started",
      }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Initial tour/ })).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Agent selection/ }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Appearance and layout/ }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Browser sign-ins/ }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /Add credits/ })).toBeNull();
  });

  it("completes Install on another computer from two Personal computers, not a computer and a sandbox", () => {
    mocks.hosts = [
      personalHost("a"),
      { ...personalHost("box"), kind: "sandbox" },
    ];
    renderPanel();
    expect(
      screen.getByRole("button", {
        name: "Install Traycer on another computer, Not started",
      }),
    ).toBeTruthy();
    cleanup();

    mocks.hosts = [personalHost("a"), personalHost("b")];
    renderPanel();
    expect(
      screen.getByRole("button", {
        name: "Install Traycer on another computer, Complete",
      }),
    ).toBeTruthy();
    expect(
      screen.getByTestId("getting-started-card-install").textContent,
    ).toContain("So your settings follow you to it.");
  });

  it("hides the credits step until a sandbox is staged in this window", () => {
    renderPanel();
    expect(screen.queryByTestId("getting-started-card-credits")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("0 of 4 complete");
  });

  it("shows the credits step once a sandbox is staged in this window", () => {
    stageSandbox({ kind: "new", configuration: { kind: "personal" } });
    renderPanel();

    expect(
      screen.getByRole("button", { name: "Add credits, Not started" }),
    ).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("0 of 5 complete");
    expect(
      screen.getByTestId("getting-started-card-credits").textContent,
    ).toContain("Credits pay for model use and sandboxes.");
  });

  it("completes a step by the fact it names, never by a click", () => {
    mocks.providers = [storedKeyProvider()];
    renderPanel();

    expect(screen.getByRole("status").textContent).toBe("1 of 4 complete");
    expect(
      screen.getByRole("button", {
        name: "Add a key or sign in to a coding agent, Complete",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Start a task, Not started" }),
    ).toBeTruthy();
  });

  it("keeps every step, ticked, once all are done", () => {
    mocks.providers = [storedKeyProvider()];
    mocks.tasks = [{ id: "task-1" }];
    mocks.secrets = [secret()];
    mocks.hosts = [personalHost("a"), personalHost("b")];
    renderPanel();

    expect(screen.getByRole("status").textContent).toBe("4 of 4 complete");
    expect(screen.getAllByRole("button", { name: /, Complete$/ })).toHaveLength(
      4,
    );
  });

  it("counts the credits step while a staged sandbox still needs credits", () => {
    mocks.providers = [storedKeyProvider()];
    mocks.tasks = [{ id: "task-1" }];
    mocks.secrets = [secret()];
    mocks.hosts = [personalHost("a"), personalHost("b")];
    stageSandbox({ kind: "new", configuration: { kind: "personal" } });
    mocks.user = zeroUser();
    renderPanel();

    expect(screen.getByRole("status").textContent).toBe("4 of 5 complete");
    expect(
      screen.getByRole("button", { name: "Add credits, Not started" }),
    ).toBeTruthy();
  });

  it("opens Providers, Secrets, Credits, a new task, and the download page from the cards", () => {
    stageSandbox({ kind: "new", configuration: { kind: "personal" } });
    renderPanel();

    fireEvent.click(screen.getByTestId("getting-started-card-provider"));
    expect(setSectionMock).toHaveBeenCalledWith("providers");

    fireEvent.click(screen.getByTestId("getting-started-card-secret"));
    expect(setSectionMock).toHaveBeenCalledWith("secrets");

    fireEvent.click(screen.getByTestId("getting-started-card-credits"));
    expect(useSettingsScopeStore.getState().credits).toMatchObject({
      payer: { type: "PERSONAL" },
      act: useSettingsEnvironmentPickStore.getState().acts,
    });

    // A new task opens as every New task control opens one, with its bot's greeting.
    fireEvent.click(screen.getByTestId("getting-started-card-task"));
    expect(startNewTaskMock).toHaveBeenCalledExactlyOnceWith({
      replace: false,
    });
    expect(activateTabIntentMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("getting-started-card-install"));
    expect(mocks.openLink).toHaveBeenCalledWith(
      "https://traycer.ai/download",
      "app",
      expect.objectContaining({ type: "click" }),
    );
  });

  it.each([
    ["secret", "secrets"],
    ["provider", "providers"],
  ])(
    "opens this window's own configuration from the %s card under a team pick",
    (card, section) => {
      useSettingsEnvironmentPickStore.setState({
        pick: { kind: "team", environmentId: "env-team" },
      });
      renderPanel();

      fireEvent.click(screen.getByTestId(`getting-started-card-${card}`));

      expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();
      expect(setSectionMock).toHaveBeenCalledWith(section);
    },
  );

  it("marks credits complete once the balance is above zero", async () => {
    stageSandbox({ kind: "new", configuration: { kind: "personal" } });
    mocks.user = positiveUser();
    renderPanel();

    expect(
      await screen.findByRole("button", { name: "Add credits, Complete" }),
    ).toBeTruthy();
  });

  it("does not add a credits step for stages in another window or a named draft", () => {
    useStagedSandboxStore
      .getState()
      .stage(composerSurfaceKey("window-2"), newStage({ kind: "personal" }));
    useStagedSandboxStore
      .getState()
      .stage(
        landingDraftOwnSurfaceKey("draft-1"),
        newStage({ kind: "personal" }),
      );
    renderPanel();

    expect(screen.getByRole("status").textContent).toBe("0 of 4 complete");
    expect(screen.queryByTestId("getting-started-card-credits")).toBeNull();
  });

  it.each(["new", "existing"] as const)(
    "completes the staged team credits step for %s",
    async (kind) => {
      stageSandbox({
        kind,
        configuration: { kind: "team", teamId: "team-1", teamName: "acme" },
      });
      useStagedSandboxStore
        .getState()
        .stage(composerSurfaceKey("window-2"), newStage({ kind: "personal" }));
      useStagedSandboxStore
        .getState()
        .stage(
          landingDraftOwnSurfaceKey("draft-1"),
          newStage({ kind: "personal" }),
        );
      mocks.user = {
        ...zeroUser(),
        teamSubscriptions: [awaitingSeatPayment(teamSubscription(0))],
      };
      renderPanel();

      expect(
        await screen.findByRole("button", { name: "Add credits, Complete" }),
      ).toBeTruthy();
      expect(screen.getByRole("status").textContent).toBe("1 of 5 complete");
    },
  );

  it("keeps an empty staged team incomplete even when Personal is funded", async () => {
    stageSandbox({
      kind: "new",
      configuration: { kind: "team", teamId: "team-1", teamName: "acme" },
    });
    mocks.user = {
      ...positiveUser(),
      teamSubscriptions: [awaitingSeatPayment(teamSubscription(0))],
    };
    creditsAuth.teamTransport.mockResolvedValue({
      status: 200,
      text: JSON.stringify({
        organization: { id: "team-1" },
        bundleSummary: { bundleRemaining: 0 },
        isOrgAdmin: false,
      }),
    });
    const { queryClient } = renderChecklistWithDestination();
    await waitFor(() =>
      expect(creditsAuth.teamTransport).toHaveBeenCalledTimes(1),
    );
    await waitFor(() => {
      expect(queryClient.isFetching()).toBe(0);
      expect(
        screen.getByRole("button", { name: "Add credits, Not started" }),
      ).toBeTruthy();
      expect(screen.getByRole("status").textContent).toBe("0 of 5 complete");
    });
    fireEvent.click(screen.getByTestId("getting-started-card-credits"));
    expect(await screen.findByText("acme · $0.00 left")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "View team billing" }),
    ).toBeTruthy();
    await waitFor(() =>
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
        kind: "team",
        environmentId: ACME.environmentId,
      }),
    );
    expect(useAccountContextStore.getState().accountContext).toEqual({
      type: "PERSONAL",
    });
  });

  it("picks Personal for a staged Personal balance and leaves the account context", async () => {
    stageSelfPaidSandbox();
    mocks.user = {
      ...positiveUser(),
      teamSubscriptions: [awaitingSeatPayment(teamSubscription(0))],
    };
    useAccountContextStore.setState({
      accountContext: { type: "TEAM", teamId: "team-1" },
    });
    pickTeam(ACME);
    renderChecklistWithDestination();
    fireEvent.click(screen.getByTestId("getting-started-card-credits"));
    expect(await screen.findByText("Personal · $70.00 left")).toBeTruthy();
    await waitFor(() =>
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        PERSONAL_PICK,
      ),
    );
    expect(useAccountContextStore.getState().accountContext).toEqual({
      type: "TEAM",
      teamId: "team-1",
    });
  });

  it("shares a failed staged team read with Credits and keeps Retry available", async () => {
    stageSandbox({
      kind: "new",
      configuration: { kind: "team", teamId: "team-1", teamName: "acme" },
    });
    mocks.user = {
      ...positiveUser(),
      teamSubscriptions: [awaitingSeatPayment(teamSubscription(0))],
    };
    creditsAuth.teamTransport.mockResolvedValueOnce({ status: 503, text: "" });
    const { queryClient } = renderChecklistWithDestination();
    await waitFor(() =>
      expect(creditsAuth.teamTransport).toHaveBeenCalledTimes(1),
    );
    await waitFor(() => {
      expect(queryClient.isFetching()).toBe(0);
      expect(
        screen.getByRole("button", { name: "Add credits, Not started" }),
      ).toBeTruthy();
      expect(screen.getByRole("status").textContent).toBe("0 of 5 complete");
    });
    fireEvent.click(screen.getByTestId("getting-started-card-credits"));
    expect(await screen.findByTestId("credits-error")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(creditsAuth.teamTransport).toHaveBeenCalledTimes(1);
    creditsAuth.teamTransport.mockResolvedValueOnce({
      status: 200,
      text: JSON.stringify({
        organization: { id: "team-1" },
        bundleSummary: { bundleRemaining: 0.001 },
        isOrgAdmin: true,
      }),
    });
    creditsAuth.fetchAuthenticatedUser.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("acme · $0.00 left")).toBeTruthy();
    expect(creditsAuth.fetchAuthenticatedUser).toHaveBeenCalledTimes(1);
  });

  it("clears a funded staged team step after a settled membership removal without focus", async () => {
    stageSandbox({
      kind: "new",
      configuration: { kind: "team", teamId: "team-1", teamName: "acme" },
    });
    mocks.user = {
      ...positiveUser(),
      teamSubscriptions: [awaitingSeatPayment(teamSubscription(0))],
    };
    creditsAuth.teamTransport.mockResolvedValue({
      status: 200,
      text: JSON.stringify({
        organization: { id: "team-1" },
        bundleSummary: { bundleRemaining: 1 },
        isOrgAdmin: true,
      }),
    });
    const { queryClient } = renderChecklistWithDestination();
    expect(
      await screen.findByRole("button", { name: "Add credits, Complete" }),
    ).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("1 of 5 complete");

    mocks.user = positiveUser();
    creditsAuth.fetchAuthenticatedUser.mockClear();
    act(() => {
      useAuthStore.setState({ shareableTeams: [] });
    });
    await waitFor(() =>
      expect(creditsAuth.fetchAuthenticatedUser).toHaveBeenCalled(),
    );
    await waitFor(() => {
      expect(queryClient.isFetching()).toBe(0);
      expect(
        screen.getByRole("button", { name: "Add credits, Not started" }),
      ).toBeTruthy();
      expect(screen.getByRole("status").textContent).toBe("0 of 5 complete");
    });
    expect(creditsAuth.teamTransport).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId("getting-started-card-credits"));
    expect(await screen.findByTestId("credits-error")).toBeTruthy();
    expect(screen.queryByText("Personal · $70.00 left")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add credits" })).toBeNull();
    expect(creditsAuth.teamTransport).toHaveBeenCalledTimes(1);
  });

  it("shares a pending staged team read when Credits opens", async () => {
    stageSandbox({
      kind: "new",
      configuration: { kind: "team", teamId: "team-1", teamName: "acme" },
    });
    mocks.user = {
      ...positiveUser(),
      teamSubscriptions: [awaitingSeatPayment(teamSubscription(0))],
    };
    const teamAnswer = Promise.withResolvers<{
      status: number;
      text: string;
    }>();
    creditsAuth.teamTransport.mockReturnValueOnce(teamAnswer.promise);
    const { queryClient } = renderChecklistWithDestination();

    await waitFor(() =>
      expect(creditsAuth.teamTransport).toHaveBeenCalledTimes(1),
    );
    fireEvent.click(screen.getByTestId("getting-started-card-credits"));
    expect(screen.queryByText(/acme · \$/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Add credits" })).toBeNull();

    teamAnswer.resolve({
      status: 200,
      text: JSON.stringify({
        organization: { id: "team-1" },
        bundleSummary: { bundleRemaining: 40 },
        isOrgAdmin: false,
      }),
    });
    expect(await screen.findByText("acme · $40.00 left")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "View team billing" }),
    ).toBeTruthy();
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(creditsAuth.teamTransport).toHaveBeenCalledTimes(1);
    expect(creditsAuth.fetchAuthenticatedUser).toHaveBeenCalledTimes(1);
  });

  it("clears a completed team step while a focus refresh is pending and preserves its error", async () => {
    stageSandbox({
      kind: "new",
      configuration: { kind: "team", teamId: "team-1", teamName: "acme" },
    });
    mocks.user = {
      ...zeroUser(),
      teamSubscriptions: [awaitingSeatPayment(teamSubscription(0))],
    };
    const refreshAnswer = Promise.withResolvers<{
      status: number;
      text: string;
    }>();
    creditsAuth.teamTransport
      .mockResolvedValueOnce({
        status: 200,
        text: JSON.stringify({
          organization: { id: "team-1" },
          bundleSummary: { bundleRemaining: 1 },
          isOrgAdmin: true,
        }),
      })
      .mockReturnValueOnce(refreshAnswer.promise);
    const { queryClient } = renderChecklistWithDestination();
    expect(
      await screen.findByRole("button", { name: "Add credits, Complete" }),
    ).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("1 of 5 complete");

    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() =>
      expect(creditsAuth.teamTransport).toHaveBeenCalledTimes(2),
    );
    expect(
      await screen.findByRole("button", { name: "Add credits, Not started" }),
    ).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("0 of 5 complete");

    refreshAnswer.resolve({ status: 503, text: "" });
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(
      screen.getByRole("button", { name: "Add credits, Not started" }),
    ).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("0 of 5 complete");
    fireEvent.click(screen.getByTestId("getting-started-card-credits"));
    expect(await screen.findByTestId("credits-error")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(creditsAuth.teamTransport).toHaveBeenCalledTimes(2);
  });

  it("does not fall back to funded Personal when the staged team is unavailable", async () => {
    stageSandbox({
      kind: "new",
      configuration: { kind: "team", teamId: "missing-team", teamName: "acme" },
    });
    mocks.user = positiveUser();
    const { queryClient } = renderChecklistWithDestination();
    await waitFor(() =>
      expect(creditsAuth.fetchAuthenticatedUser).toHaveBeenCalledTimes(1),
    );
    await waitFor(() => {
      expect(queryClient.isFetching()).toBe(0);
      expect(
        screen.getByRole("button", { name: "Add credits, Not started" }),
      ).toBeTruthy();
      expect(screen.getByRole("status").textContent).toBe("0 of 5 complete");
    });
    fireEvent.click(screen.getByTestId("getting-started-card-credits"));
    expect(await screen.findByTestId("credits-error")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add credits" })).toBeNull();
    expect(creditsAuth.teamTransport).not.toHaveBeenCalled();
  });

  it("shows the Personal campaign only for a staged Personal payer", async () => {
    const roster = userWithPersonalOffer([
      awaitingSeatPayment(teamSubscription(0)),
    ]);
    stageSelfPaidSandbox();
    mocks.user = roster;
    useAccountContextStore.setState({
      accountContext: { type: "TEAM", teamId: "team-1" },
    });
    renderChecklistWithDestination();
    fireEvent.click(screen.getByTestId("getting-started-card-credits"));
    expect(await screen.findByText("Personal offer")).toBeTruthy();

    cleanup();
    stageSandbox({
      kind: "new",
      configuration: { kind: "team", teamId: "team-1", teamName: "acme" },
    });
    mocks.user = userWithPersonalOffer([
      awaitingSeatPayment(teamSubscription(0)),
    ]);
    useAccountContextStore.setState({ accountContext: { type: "PERSONAL" } });
    const { queryClient } = renderChecklistWithDestination();
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    fireEvent.click(screen.getByTestId("getting-started-card-credits"));
    expect(await screen.findByText("acme · $0.00 left")).toBeTruthy();
    expect(screen.queryByText("Personal offer")).toBeNull();
    expect(screen.queryByTestId("credits-offers")).toBeNull();
  });

  it.each([
    { stagedPayer: "PERSONAL", savedPayer: "TEAM" },
    { stagedPayer: "TEAM", savedPayer: "PERSONAL" },
  ] as const)(
    "drops the staged $stagedPayer override after signing the same user out and in",
    async ({ stagedPayer, savedPayer }) => {
      const teamBalance = 42;
      mocks.user = userWithPersonalOffer([
        awaitingSeatPayment(teamSubscription(0)),
      ]);
      creditsAuth.teamTransport.mockResolvedValue({
        status: 200,
        text: JSON.stringify({
          organization: { id: "team-1" },
          bundleSummary: { bundleRemaining: teamBalance },
          isOrgAdmin: true,
        }),
      });
      if (stagedPayer === "TEAM")
        stageSandbox({
          kind: "new",
          configuration: { kind: "team", teamId: "team-1", teamName: "acme" },
        });
      else stageSelfPaidSandbox();

      renderChecklistWithDestination();
      fireEvent.click(screen.getByTestId("getting-started-card-credits"));
      if (stagedPayer === "TEAM") {
        expect(await screen.findByText("acme · $42.00 left")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Add credits" }));
        expect(mocks.openLink).toHaveBeenCalledWith(
          "https://traycer.ai/team/acme/billing?from=app",
          "account",
          expect.objectContaining({ type: "click" }),
        );
      } else {
        expect(await screen.findByText("Personal · $70.00 left")).toBeTruthy();
        expect(screen.getByText("Personal offer")).toBeTruthy();
      }

      cleanup();
      useAuthStore.getState().setSignedOut();
      expect(useSettingsScopeStore.getState().credits).toBeNull();
      useAuthStore
        .getState()
        .setSignedIn(
          { userId: "u1", userName: "Ada", email: "ada@example.com" },
          { userId: "u1", username: "ada" },
          CREDITS_INITIAL_SHAREABLE_TEAMS,
        );
      expect(useSettingsScopeStore.getState().credits).toBeNull();

      // The returning account's pick, set without an act of the person's: an
      // account still asked for would show over it.
      const savedPick =
        savedPayer === "TEAM"
          ? { kind: "team" as const, environmentId: ACME.environmentId }
          : PERSONAL_PICK;
      useSettingsEnvironmentPickStore.setState({ pick: savedPick });

      const queryClient = makeCreditsQueryClient();
      render(
        <QueryClientProvider client={queryClient}>
          <CreditsSettingsPanel />
        </QueryClientProvider>,
      );
      if (savedPayer === "TEAM") {
        expect(await screen.findByText("acme · $42.00 left")).toBeTruthy();
        mocks.openLink.mockClear();
        fireEvent.click(screen.getByRole("button", { name: "Add credits" }));
        expect(mocks.openLink).toHaveBeenCalledWith(
          "https://traycer.ai/team/acme/billing?from=app",
          "account",
          expect.objectContaining({ type: "click" }),
        );
      } else {
        expect(await screen.findByText("Personal · $70.00 left")).toBeTruthy();
        expect(screen.getByText("Personal offer")).toBeTruthy();
        mocks.openLink.mockClear();
        fireEvent.click(screen.getByRole("button", { name: "Add credits" }));
        expect(mocks.openLink).toHaveBeenCalledWith(
          "https://traycer.ai/billing?from=app",
          "account",
          expect.objectContaining({ type: "click" }),
        );
      }
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        savedPick,
      );
    },
  );

  it("keeps a staged team payer through modal-to-tab promotion, and the team stays picked after leaving Billing", async () => {
    stageSandbox({
      kind: "new",
      configuration: { kind: "team", teamId: "team-1", teamName: "acme" },
    });
    mocks.user = userWithPersonalOffer([
      awaitingSeatPayment(teamSubscription(0)),
    ]);
    creditsAuth.teamTransport.mockResolvedValue({
      status: 200,
      text: JSON.stringify({
        organization: { id: "team-1" },
        bundleSummary: { bundleRemaining: 0 },
        isOrgAdmin: false,
      }),
    });
    const { queryClient, view } = renderChecklistWithDestination();
    fireEvent.click(screen.getByTestId("getting-started-card-credits"));
    expect(await screen.findByText("acme · $0.00 left")).toBeTruthy();
    expect(useSettingsScopeStore.getState().credits?.payer).toEqual({
      type: "TEAM",
      teamId: "team-1",
    });

    useSettingsScopeStore.getState().beginHandoff();
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <SettingsDestinationHarness surface={null} />
      </QueryClientProvider>,
    );
    expect(useSettingsScopeStore.getState().credits?.payer).toEqual({
      type: "TEAM",
      teamId: "team-1",
    });
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <SettingsDestinationHarness surface="tab" />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("acme · $0.00 left")).toBeTruthy();
    expect(useSettingsScopeStore.getState().credits?.payer).toEqual({
      type: "TEAM",
      teamId: "team-1",
    });

    act(() => useSettingsSectionStore.getState().setSection("getting-started"));
    expect(useSettingsScopeStore.getState().credits).toBeNull();
    act(() => useSettingsSectionStore.getState().setSection("credits"));
    expect(await screen.findByText("acme · $0.00 left")).toBeTruthy();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: ACME.environmentId,
    });
  });

  it("clears the staged payer when the settings surface closes without a handoff, and keeps the team picked", async () => {
    stageSandbox({
      kind: "new",
      configuration: { kind: "team", teamId: "team-1", teamName: "acme" },
    });
    mocks.user = userWithPersonalOffer([
      awaitingSeatPayment(teamSubscription(0)),
    ]);
    creditsAuth.teamTransport.mockResolvedValue({
      status: 200,
      text: JSON.stringify({
        organization: { id: "team-1" },
        bundleSummary: { bundleRemaining: 0 },
        isOrgAdmin: false,
      }),
    });
    const { queryClient, view } = renderChecklistWithDestination();
    fireEvent.click(screen.getByTestId("getting-started-card-credits"));
    expect(await screen.findByText("acme · $0.00 left")).toBeTruthy();
    expect(useSettingsScopeStore.getState().credits?.payer).toEqual({
      type: "TEAM",
      teamId: "team-1",
    });

    view.rerender(
      <QueryClientProvider client={queryClient}>
        <SettingsDestinationHarness surface={null} />
      </QueryClientProvider>,
    );
    expect(useSettingsScopeStore.getState().credits).toBeNull();
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <SettingsDestinationHarness surface="tab" />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("acme · $0.00 left")).toBeTruthy();
    expect(useSettingsScopeStore.getState().credits).toBeNull();
  });

  it("clears a rejected staged team visit before opening Credits directly", async () => {
    stageSandbox({
      kind: "new",
      configuration: { kind: "team", teamId: "team-1", teamName: "acme" },
    });
    mocks.user = {
      ...positiveUser(),
      teamSubscriptions: [awaitingSeatPayment(teamSubscription(0))],
    };
    creditsAuth.teamTransport.mockResolvedValue({
      status: 200,
      text: JSON.stringify({
        organization: { id: "team-1" },
        bundleSummary: { bundleRemaining: 60 },
        isOrgAdmin: true,
      }),
    });
    mocks.overlayActive = false;
    renderChecklistWithDestination();
    fireEvent.click(screen.getByTestId("getting-started-card-credits"));
    expect(mocks.openedSettings?.section).toBe("credits");
    expect(useSettingsScopeStore.getState().credits?.payer).toEqual({
      type: "TEAM",
      teamId: "team-1",
    });
    mocks.openedSettings?.onRejected?.();
    expect(useSettingsScopeStore.getState().credits).toBeNull();
    act(() => useSettingsSectionStore.getState().setSection("credits"));
    expect(await screen.findByText("Personal · $70.00 left")).toBeTruthy();
    expect(screen.queryByText("acme · $60.00 left")).toBeNull();
  });

  it("keeps Credits in the active settings surface when the window narrows", async () => {
    setWindowWidth(DESKTOP_WIDTH);
    try {
      stageSandbox({ kind: "new", configuration: { kind: "personal" } });
      mocks.user = positiveUser();
      renderChecklistWithDestination();
      setWindowWidth(PHONE_WIDTH);
      fireEvent.click(screen.getByTestId("getting-started-card-credits"));
      expect(mocks.openedSettings).toBeNull();
      expect(useSettingsSectionStore.getState().section).toBe("credits");
      expect(useSettingsScopeStore.getState().credits?.payer).toEqual({
        type: "PERSONAL",
      });
      expect(await screen.findByText("Personal · $70.00 left")).toBeTruthy();
    } finally {
      restoreWindowWidth();
    }
  });

  it("invites the move and opens the sheet that shows what moves", () => {
    mocks.thisComputer = {
      hostId: "old",
      hostName: "Old laptop",
      client: null,
    };
    mocks.thisComputersMove = "not_moved";
    renderPanel();

    const card = screen.getByTestId("getting-started-card-move");
    expect(card.textContent).toContain("Move this computer to Personal");
    expect(card.textContent).toContain(
      "Computers in Personal share your settings. Your chats still run on the same computers.",
    );
    expect(card.textContent).toContain("Move to Personal");

    fireEvent.click(card);

    expect(useOnePlanMoveStore.getState().request).toEqual({
      hostId: "old",
      from: "local",
      to: { kind: "personal" },
      picked: null,
      opening: 1,
    });
  });

  it("shows the move item when consent is awaited after all planes moved", () => {
    mocks.useRealMove = true;
    mocks.thisComputer = {
      hostId: "old",
      hostName: "Old laptop",
      client: null,
    };
    mocks.status = environmentStatusFixture({
      principal: null,
      planes: { records: "moved", broker: "moved", room: "moved" },
      consent: null,
      setup: { stage: "moving_settings", state: "awaiting_consent" },
    });
    renderPanel();

    const card = screen.getByTestId("getting-started-card-move");
    expect(
      screen.getByRole("button", {
        name: "Move this computer to Personal, Not started",
      }),
    ).toBe(card);
    expect(card.textContent).toContain("Move this computer to Personal");
    expect(card.textContent).toContain("Move to Personal");

    fireEvent.click(card);

    expect(useOnePlanMoveStore.getState().request).toEqual({
      hostId: "old",
      from: "local",
      to: { kind: "personal" },
      picked: null,
      opening: 1,
    });
  });

  it("completes the move once this computer's settings are in Personal", () => {
    mocks.thisComputer = {
      hostId: "old",
      hostName: "Old laptop",
      client: null,
    };
    mocks.thisComputersMove = "moved";
    renderPanel();

    expect(
      screen.getByRole("button", {
        name: "Move this computer to Personal, Complete",
      }),
    ).toBeTruthy();
  });

  it("does not show the move card for a team-owned computer", () => {
    mocks.thisComputer = {
      hostId: "old",
      hostName: "Old laptop",
      client: null,
    };
    mocks.thisComputersMove = "team";
    renderPanel();

    expect(screen.queryByTestId("getting-started-card-move")).toBeNull();
  });
});
