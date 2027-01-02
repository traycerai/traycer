import { directory } from "@traycer/protocol/environment/__tests__/multi-environment-fixtures";
import { directoryPageSchema } from "@traycer/protocol/environment/directory";
import { useAuthStore } from "@/stores/auth/auth-store";
import { NamedSettingsProvider } from "../named-settings-provider";
import {
  QueryClient,
  QueryClientProvider,
  queryOptions,
} from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
  type RenderResult,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import type {
  EnvironmentHostRecordV13,
  EnvironmentInvitation,
} from "@traycer/protocol/host/environment/contracts";
import type { EnvironmentStatusResponseV11 } from "@traycer/protocol/host/environment-schemas";
import { createFakeRunnerHost } from "@/../__tests__/create-fake-runner-host";
import {
  installPhoneViewport,
  restorePhoneViewport,
} from "@/components/settings/__tests__/phone-viewport";
import { EnvironmentSidebarGroupTop } from "@/components/settings/environment/environment-sidebar-switcher";
import {
  localPickerRow,
  type LocalPickerRow,
} from "@/components/settings/environment/environment-picker-model";
import type { HostsRunningConfiguration } from "@/components/settings/environment/hosts-running-configuration-model";
import type { LiveConfigurationMembership } from "@/components/settings/environment/use-hosts-running-configuration";
import type { EnvironmentPickerStatusModel } from "@/components/settings/environment/use-environment-picker-model";
import { EnvironmentsPage } from "@/components/settings/environments/environments-page";
import { buildLocalDetailViewModel } from "@/components/settings/environments/environments-page-model";
import type { HostHealth } from "@/components/settings/host-scope/host-health";
import {
  hostScopeFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import type { HostScope } from "@/components/settings/host-scope/use-host-scope";
import { makeRegisteredHostItem } from "@/components/settings/move/one-plan/__tests__/one-plan-move-test-fixtures";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { EnvironmentHostLists } from "@/hooks/environment/use-environment-host-lists-query";
import { environmentStatusQueryOptions } from "@/hooks/environment/use-registered-host-environment-statuses";
import type { IdleSandboxes } from "@traycer-clients/shared/environment/configuration-hosts";
import type { SettingsEnvironment } from "@traycer-clients/shared/environment/environment-list";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import {
  PERSONAL_PICK,
  UNRESOLVED_PICK,
  environmentPickValue,
  type EnvironmentPick,
} from "@/lib/settings-environment-pages";
import type { HostRpcRegistry } from "@/lib/host";
import { hostQueryKeys } from "@/lib/query-keys";
import type { SettingsSectionId } from "@/lib/settings-sections";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useAddHostDialogStore } from "@/stores/settings/add-host-dialog-store";
import { useEnvironmentsPageStore } from "@/stores/settings/environments-page-store";
import { useMoveSheetStore } from "@/stores/settings/move-sheet-store";
import { useOnePlanMoveStore } from "@/stores/settings/one-plan-move-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useHostsPageStore } from "@/stores/settings/hosts-page-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import type {
  OpenSettingsModalOpts,
  SystemTabModalApi,
} from "@/stores/tabs/use-system-tab-modal";

const ONLINE_HEALTH: HostHealth = {
  state: "online",
  label: "Online",
  detail: null,
  tone: "live",
};

const OFFLINE_HEALTH: HostHealth = {
  state: "offline",
  label: "Offline",
  detail: null,
  tone: "idle",
};

interface EnvironmentsTestHarnessState {
  hostScope: HostScope;
  pickerModel: EnvironmentPickerStatusModel;
  personalRunning: HostsRunningConfiguration &
    Pick<LiveConfigurationMembership, "unreadListedHostId">;
  environments: readonly SettingsEnvironment[];
  environmentsError: boolean;
  environmentsRetry: "cached" | "uncached" | null;
  environmentsRefetch: () => void;
  invitations: readonly EnvironmentInvitation[];
  hostLists: EnvironmentHostLists;
  askedIdleSandboxes: Set<IdleSandboxes>;
}

function makeDefaultHostScope(): HostScope {
  const macHost = hostScopeOptionFixture({
    hostId: "host-mac",
    name: "MacBook Pro",
    isLocalMachine: true,
    health: ONLINE_HEALTH,
  });
  return hostScopeFixture({
    hosts: [macHost],
    activeHostId: "host-mac",
  });
}

function makeInitialState(): EnvironmentsTestHarnessState {
  return {
    hostScope: makeDefaultHostScope(),
    pickerModel: {
      picker: {
        localRows: [],
        defaultPick: PERSONAL_PICK,
      },
      statuses: new Map<string, EnvironmentStatusResponseV11 | null>(),
      moved: null,
    },
    personalRunning: {
      hosts: [
        {
          hostId: "host-mac",
          hostName: "MacBook Pro",
          name: "MacBook Pro",
          kind: "personal",
          isThisComputer: true,
        },
      ],
      state: "ready",
      readFailed: false,
      thisComputerUnread: false,
      unreadListedHostId: null,
      retry: () => {},
    },
    environments: [
      {
        environmentId: "env-personal",
        ownerKind: "user",
        ownerId: "user-1",
        roomId: "room-personal",
        label: "Personal",
        effectiveRole: "owner",
        kind: "personal",
        hostCount: 1,
        providerHandle: null,
      },
      {
        environmentId: "env-acme",
        ownerKind: "organization",
        ownerId: "org-acme",
        roomId: "room-acme",
        label: "Acme Eng",
        effectiveRole: "admin",
        kind: "team",
        hostCount: 4,
        providerHandle: "acme-eng",
      },
    ],
    environmentsError: false,
    environmentsRetry: null,
    environmentsRefetch: () => {},
    invitations: [],
    hostLists: {
      hostsByEnvironmentId: new Map(),
      failedEnvironmentIds: new Set(),
      retryFailed: () => {},
    },
    askedIdleSandboxes: new Set(),
  };
}

let harnessState: EnvironmentsTestHarnessState = makeInitialState();

vi.mock("@/lib/keybindings/platform", async () =>
  (await import("@/__tests__/create-platform-mock")).createPlatformMock({
    mac: true,
  }),
);

const mockState = vi.hoisted(() => ({
  getState: (): EnvironmentsTestHarnessState => harnessState,
}));

const openLinkMock = vi.hoisted(() =>
  vi.fn<(url: string, kind: string, event: unknown) => Promise<void>>(() =>
    Promise.resolve(),
  ),
);

vi.mock("@/components/settings/host-scope/use-host-scope", async () => {
  const actual = await vi.importActual<
    typeof import("@/components/settings/host-scope/use-host-scope")
  >("@/components/settings/host-scope/use-host-scope");
  return {
    ...actual,
    useHostScopeFor: () => mockState.getState().hostScope,
  };
});

vi.mock(
  "@/components/settings/environment/use-environment-picker-model",
  () => ({
    useEnvironmentPickerModel: () => mockState.getState().pickerModel,
  }),
);

vi.mock(
  "@/components/settings/environment/use-hosts-running-configuration",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/settings/environment/use-hosts-running-configuration")
    >()),
    useHostsRunningPersonal: () => mockState.getState().personalRunning,
  }),
);

vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => {
    const s = mockState.getState();
    const pending = s.environmentsRetry === "uncached";
    return {
      data:
        s.environmentsError && s.environmentsRetry !== "cached"
          ? undefined
          : { environments: [...s.environments] },
      isSuccess: !pending && !s.environmentsError,
      isPending: pending,
      isError: s.environmentsError && !pending,
      isFetching: s.environmentsRetry !== null,
      isEnabled: true,
      errorUpdateCount: s.environmentsError ? 1 : 0,
      refetch: s.environmentsRefetch,
    };
  },
}));

vi.mock("@/hooks/environment/use-environment-invitations", () => ({
  useEnvironmentInvitationsQuery: () => ({
    data: { invitations: [...mockState.getState().invitations] },
    isPending: false,
    isError: false,
  }),
  useEnvironmentInvitationAcceptMutation: () => ({
    isPending: false,
    mutate: (
      _variables: { readonly environmentId: string },
      options:
        | {
            readonly onSuccess?: (response: {
              readonly outcome: "accepted" | "not_found";
            }) => void;
          }
        | undefined,
    ) => {
      options?.onSuccess?.({ outcome: "accepted" });
    },
  }),
}));

vi.mock("@/hooks/environment/use-environment-host-lists-query", () => ({
  useEnvironmentHostLists: (
    ids: readonly string[],
    _enabled: boolean,
    idleSandboxes: IdleSandboxes,
  ) => {
    mockState.getState().askedIdleSandboxes.add(idleSandboxes);
    const lists = mockState.getState().hostLists;
    return {
      ...lists,
      hostsByEnvironmentId: new Map(
        [...lists.hostsByEnvironmentId].filter(([id]) => ids.includes(id)),
      ),
    };
  },
}));

const settingsAuth = { fetchAuthenticatedUser: () => Promise.resolve(null) };
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useAuthService: () => settingsAuth,
}));

vi.mock("@/hooks/environment/use-reread-environment-list-on-focus", () => ({
  useRereadEnvironmentListOnFocus: () => {},
}));

vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => openLinkMock,
}));

interface ModalApiSpies {
  readonly api: SystemTabModalApi;
  readonly setSection: Mock<(section: SettingsSectionId) => void>;
  readonly openSettings: Mock<(opts: OpenSettingsModalOpts) => void>;
}

function makeModalApiSpies(): ModalApiSpies {
  const setSection = vi.fn<(section: SettingsSectionId) => void>();
  const openSettings = vi.fn<(opts: OpenSettingsModalOpts) => void>();
  const api: SystemTabModalApi = {
    active: { kind: "settings", section: "environments" },
    openSettings,
    openHistory: vi.fn(),
    close: vi.fn(),
    setSection,
    isOverlayActive: (kind) => kind === "settings",
  };
  return { api, setSection, openSettings };
}

function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false },
    },
  });
}

function renderWithProviders(ui: React.ReactNode): RenderResult {
  return renderWithQueryClient(ui, makeQueryClient());
}

function renderWithQueryClient(
  ui: React.ReactNode,
  queryClient: QueryClient,
): RenderResult {
  const runnerHost = createFakeRunnerHost({});
  return render(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <TooltipProvider>{children}</TooltipProvider>
        </RunnerHostProvider>
      </QueryClientProvider>
    ),
  });
}

function SidebarAndPage() {
  return (
    <>
      <EnvironmentSidebarGroupTop
        label="Environment"
        globalScope={harnessState.hostScope}
        mode={{
          kind: "modal",
          activeSection: "providers",
          onSelect: () => {},
        }}
        variant="rail"
      />
      <EnvironmentsPage />
    </>
  );
}

function makeLocalRow(input: {
  readonly hostId: string;
  readonly name: string;
  readonly verb: LocalPickerRow["verb"];
  readonly defaultsToLocal: boolean;
}): LocalPickerRow {
  return {
    kind: "local",
    hostId: input.hostId,
    name: input.name,
    subtitle: `${input.name} local settings`,
    verb: input.verb,
    needsUpdate: false,
    defaultsToLocal: input.defaultsToLocal,
  };
}

function makeTeamHostRecord(input: {
  readonly hostId: string;
  readonly hostName: string;
  readonly online: boolean;
}): EnvironmentHostRecordV13 {
  return {
    hostId: input.hostId,
    hostLabel: input.hostName,
    hostPlatform: "darwin",
    enrolledByUserId: "user-1",
    kind: "personal",
    boundAt: 1_700_000_000_000,
    reachable: input.online,
    lastReportedAt: 1_700_000_000_000,
    applied: [],
    hasLocalRow: false,
  };
}

function setPickDirectly(pick: EnvironmentPick): void {
  useSettingsEnvironmentPickStore.getState().setDefaultPick(pick, "host-mac");
  useSettingsEnvironmentPickStore.getState().setPick(pick);
}

function resetStores(): void {
  useSettingsEnvironmentPickStore.setState(
    useSettingsEnvironmentPickStore.getInitialState(),
    true,
  );
  useHostsPageStore.getState().reset();
  useSettingsHostScopeStore.setState(
    useSettingsHostScopeStore.getInitialState(),
    true,
  );
  useEnvironmentsPageStore.setState(
    useEnvironmentsPageStore.getInitialState(),
    true,
  );
  useAddHostDialogStore.getState().closeDialog();
  useMoveSheetStore.getState().closeSheet();
  useOnePlanMoveStore.getState().close();
  setSystemTabModalApi(null);
}

describe("EnvironmentsPage & EnvironmentSidebarGroupTop", () => {
  beforeEach(() => {
    resetStores();
    harnessState = makeInitialState();
    setPickDirectly(PERSONAL_PICK);
  });

  afterEach(() => {
    cleanup();
    restorePhoneViewport();
    resetStores();
    vi.clearAllMocks();
  });

  it("counts updates from the same version and eligibility facts as Hosts, including a failed check", () => {
    const mac = hostScopeOptionFixture({
      hostId: "host-mac",
      version: "0.0.0-dev",
      updateState: "failed",
    });
    const record = {
      ...makeTeamHostRecord({
        hostId: mac.hostId,
        hostName: mac.name,
        online: true,
      }),
      latestAvailableVersion: "2.0.1",
    };
    harnessState.hostScope = hostScopeFixture({
      hosts: [mac],
      activeHostId: mac.hostId,
    });
    harnessState.hostLists = {
      ...harnessState.hostLists,
      hostsByEnvironmentId: new Map([
        ["env-personal", [record]],
        [
          "env-acme",
          [
            { ...record, hostId: "build", appVersion: "1.0.0" },
            {
              ...record,
              hostId: "queued",
              appVersion: "1.0.0",
              desiredVersion: "2.0.1",
            },
            {
              ...record,
              hostId: "managed",
              appVersion: "1.0.0",
              updatesExternallyManaged: true,
            },
            {
              ...record,
              hostId: "offline",
              appVersion: "1.0.0",
              reachable: false,
            },
          ],
        ],
      ]),
    };
    renderWithProviders(<EnvironmentsPage />);
    expect(screen.getByTestId("environments-detail-meta").textContent).toBe(
      "Individual · 1 host · 1 can update",
    );
    expect(screen.getByText("MacBook Pro")).toBeTruthy();
    expect(screen.getAllByLabelText("Update available")).toHaveLength(1);
    fireEvent.click(screen.getByTestId("environments-row-team-env-acme"));
    expect(
      screen.getByTestId("environments-detail-meta").textContent,
    ).toContain("4 hosts · 1 can update");
    expect(screen.getAllByLabelText("Update available")).toHaveLength(1);
  });

  it("lists the environments' hosts without the idle sandboxes", () => {
    renderWithProviders(<EnvironmentsPage />);

    expect(harnessState.askedIdleSandboxes).toEqual(new Set(["left-out"]));
  });

  it("uses the raw Personal name for collisions in preview, search and Open", () => {
    const ids = ["00000000-0101", "00000000-0202"];
    harnessState.personalRunning = {
      ...harnessState.personalRunning,
      hosts: ids.map((hostId, i) => ({
        hostId,
        hostName: "Studio",
        name: i === 0 ? "Studio (this computer)" : "Studio",
        isThisComputer: i === 0,
        kind: "personal",
      })),
    };
    setSystemTabModalApi(makeModalApiSpies().api);
    renderWithProviders(<EnvironmentsPage />);
    expect(
      screen.getByTestId("environments-preview-host-00000000-0101").textContent,
    ).toContain("Studio0101This computer");
    expect(
      screen.getByTestId("environments-preview-host-00000000-0202").textContent,
    ).toContain("Studio0202");
    fireEvent.change(screen.getByTestId("environments-search-input"), {
      target: { value: "0101" },
    });
    const match = screen.getByTestId("environments-search-host-00000000-0101");
    expect(match.textContent).toContain("0101");
    fireEvent.click(match);
    const open = screen.getByTestId("environments-open-host");
    expect(open.textContent).toBe("Open Studio · 0101");
    fireEvent.click(open);
    expect(
      useSettingsHostScopeStore.getState().hostByEnvironment.personal,
    ).toEqual({ hostId: ids[0], name: "Studio" });
  });

  it("uses the host platform in the return link, Personal preview and search", () => {
    setPickDirectly({ kind: "team", environmentId: "env-acme" });
    const local = hostScopeOptionFixture({
      hostId: "host-mac",
      name: "Studio",
      platform: "win32-x64",
      isLocalMachine: true,
    });
    harnessState.hostScope = hostScopeFixture({ hosts: [local] });
    renderWithProviders(<SidebarAndPage />);
    expect(screen.getByTestId("environment-return-this-mac").textContent).toBe(
      "Personal · This computer",
    );
    expect(
      screen.getByTestId("environments-page-subtitle").textContent,
    ).toContain("This computer (Studio) is in Personal");
    fireEvent.click(screen.getByTestId("environments-row-personal"));
    expect(
      screen.getByTestId("environments-preview-host-host-mac").textContent,
    ).toContain("This computer");
    fireEvent.change(screen.getByTestId("environments-search-input"), {
      target: { value: "This computer" },
    });
    expect(
      screen.getByTestId("environments-row-personal").textContent,
    ).toContain("This computer");
    expect(
      screen.getByTestId("environments-search-host-host-mac").textContent,
    ).toContain("This computer");
  });

  it("keeps a listed computer whose status read failed under Personal", async () => {
    harnessState.personalRunning = {
      ...harnessState.personalRunning,
      hosts: [],
      thisComputerUnread: true,
      unreadListedHostId: "host-mac",
    };
    const queryClient = new QueryClient();
    await expect(
      queryClient.fetchQuery(
        queryOptions({
          ...environmentStatusQueryOptions(null, "host-mac", false),
          queryFn: () => Promise.reject(new Error("status read failed")),
          retry: false,
        }),
      ),
    ).rejects.toThrow("status read failed");
    renderWithQueryClient(<EnvironmentsPage />, queryClient);
    const row = within(
      screen.getByTestId("environments-hosts-preview"),
    ).getByTestId("environments-preview-host-host-mac");
    expect(row.textContent).toContain("MacBook Pro");
    expect(row.textContent).toContain("Can't reach");
    queryClient.clear();
  });

  it("uses the answered empty inventory in the team row and detail after a destroy", () => {
    setPickDirectly({ kind: "team", environmentId: "env-acme" });
    const page = renderWithProviders(<SidebarAndPage />);
    const trigger = screen.getByTestId("environment-picker-trigger");
    expect(trigger.textContent).not.toContain("4 hosts");
    const teamBefore = screen.getByTestId("environments-row-team-env-acme");
    expect(teamBefore.textContent).toContain("4 hosts");

    const removed: EnvironmentHostRecordV13 = {
      ...makeTeamHostRecord({
        hostId: "gone",
        hostName: "Gone",
        online: false,
      }),
      kind: "sandbox",
      sandboxState: "destroying",
    };
    harnessState.hostLists = {
      ...harnessState.hostLists,
      hostsByEnvironmentId: new Map([["env-acme", [removed]]]),
    };
    page.rerender(<SidebarAndPage />);
    expect(trigger.textContent).not.toContain("no hosts yet");
    const team = screen.getByTestId("environments-row-team-env-acme");
    expect(team.textContent).toContain("no hosts yet");
    fireEvent.click(team);
    expect(
      screen.getByTestId("environments-detail-meta").textContent,
    ).toContain("no hosts yet");
  });

  it("shows known members beside the host count and keeps the role in the detail", () => {
    harnessState.environments = harnessState.environments.map((row) => ({
      ...row,
      memberCount: row.ownerKind === "organization" ? 1 : null,
    }));
    renderWithProviders(<EnvironmentsPage />);
    const team = screen.getByTestId("environments-row-team-env-acme");
    expect(team.textContent).toContain("1 member · 4 hosts");
    expect(team.textContent).not.toContain("Admin");
    fireEvent.click(team);
    expect(
      screen.getByTestId("environments-detail-meta").textContent,
    ).toContain("Team · 1 member · Admin");
  });

  it("omits duplicated host counts from sidebar switcher and uses end-truncation across switcher and Environments UI", () => {
    const longTeamName =
      "Very Long Engineering Team Name That Truncates At The End";
    const longHostName = "very-long-production-workstation-name.internal";
    harnessState.personalRunning = {
      ...harnessState.personalRunning,
      hosts: [
        {
          hostId: "host-mac",
          hostName: "MacBook Pro",
          name: "MacBook Pro",
          kind: "personal",
          isThisComputer: true,
        },
        {
          hostId: "host-mini",
          hostName: "Mac Mini",
          name: "Mac Mini",
          kind: "personal",
          isThisComputer: false,
        },
      ],
    };
    harnessState.environments = [
      harnessState.environments[0],
      {
        ...harnessState.environments[1],
        label: longTeamName,
        hostCount: 7,
      },
    ];
    harnessState.hostLists = {
      ...harnessState.hostLists,
      hostsByEnvironmentId: new Map([
        [
          "env-acme",
          [
            makeTeamHostRecord({
              hostId: "host-long",
              hostName: longHostName,
              online: true,
            }),
            ...Array.from({ length: 6 }, (_, index) =>
              makeTeamHostRecord({
                hostId: `host-${String(index)}`,
                hostName: `Worker ${String(index + 1)}`,
                online: false,
              }),
            ),
          ],
        ],
      ]),
    };

    const view = renderWithProviders(<SidebarAndPage />);
    const trigger = screen.getByTestId("environment-picker-trigger");
    expect(trigger.textContent).toContain("Personal");
    expect(trigger.textContent).toContain("Individual");
    expect(trigger.textContent).not.toContain("2 hosts");
    expect(trigger.querySelector('[dir="ltr"]')).toBeNull();

    setPickDirectly({ kind: "team", environmentId: "env-acme" });
    view.rerender(<SidebarAndPage />);
    expect(trigger.textContent).toContain(longTeamName);
    expect(trigger.textContent).toContain("Team");
    expect(trigger.textContent).not.toContain("Team · View only");
    expect(trigger.textContent).not.toContain("7 hosts");
    expect(trigger.querySelector('[dir="ltr"]')).toBeNull();
    const returnButton = screen.getByTestId("environment-return-this-mac");
    expect(returnButton.querySelector('[dir="ltr"]')).toBeNull();
    expect(returnButton.querySelector(".truncate")).not.toBeNull();

    harnessState.environments = [
      harnessState.environments[0],
      {
        ...harnessState.environments[1],
        effectiveRole: "viewer",
      },
    ];
    view.rerender(<SidebarAndPage />);
    expect(trigger.textContent).toContain("Team · View only");
    expect(trigger.textContent).not.toContain("7 hosts");

    setPickDirectly(PERSONAL_PICK);
    view.rerender(<SidebarAndPage />);
    const teamRow = screen.getByTestId("environments-row-team-env-acme");
    expect(teamRow.querySelector('[dir="ltr"]')).toBeNull();
    expect(teamRow.querySelector(".truncate")?.textContent).toBe(longTeamName);

    fireEvent.click(teamRow);
    const detail = screen.getByTestId("environments-detail-pane");
    expect(detail.querySelector('[dir="ltr"]')).toBeNull();
    const detailMeta = screen.getByTestId("environments-detail-meta");
    expect(detailMeta.closest(".flex.items-start")?.className).toContain(
      "min-w-[min(100%,10rem)]",
    );
    const openSettings = screen.getByTestId("environments-open-settings");
    expect(openSettings.className).toContain("max-w-[min(100%,18rem)]");
    expect(openSettings.querySelector(".truncate")?.textContent).toBe(
      `Open ${longTeamName}'s settings`,
    );
    const allHosts = screen.getByTestId("environments-all-hosts");
    expect(allHosts.className).toContain("max-w-[min(100%,16rem)]");
    expect(allHosts.querySelector(".truncate")?.textContent).toBe(
      `Open ${longTeamName}'s 7 hosts`,
    );

    const previewHost = screen.getByTestId(
      "environments-preview-host-host-long",
    );
    expect(previewHost.querySelector('[dir="ltr"]')).toBeNull();
    expect(previewHost.querySelector(".truncate")?.textContent).toBe(
      longHostName,
    );
    fireEvent.click(previewHost);
    const openHost = screen.getByTestId("environments-open-host");
    expect(openHost.className).toContain("max-w-[min(100%,18rem)]");
    expect(openHost.querySelector(".truncate")?.textContent).toBe(
      `Open ${longHostName} in ${longTeamName}`,
    );
  });

  it("omits unresolved member counts without claiming the team is empty", () => {
    renderWithProviders(<EnvironmentsPage />);
    const team = screen.getByTestId("environments-row-team-env-acme");
    expect(team.textContent).toContain("4 hosts");
    expect(team.textContent).not.toMatch(/member|Admin/);
  });

  it("loads the active team's hosts when the previewed team disappears", () => {
    const [personal, active] = harnessState.environments;
    setPickDirectly({ kind: "team", environmentId: active.environmentId });
    harnessState.environments = [
      personal,
      active,
      {
        ...active,
        environmentId: "preview",
        ownerId: "org-preview",
        label: "Preview",
      },
    ];
    harnessState.hostLists = {
      ...harnessState.hostLists,
      hostsByEnvironmentId: new Map([
        [
          active.environmentId,
          [
            makeTeamHostRecord({
              hostId: "active-box",
              hostName: "Build computer",
              online: true,
            }),
          ],
        ],
      ]),
    };
    const page = renderWithProviders(<EnvironmentsPage />);
    fireEvent.click(screen.getByTestId("environments-row-team-preview"));
    const pane = within(screen.getByTestId("environments-detail-pane"));
    expect(pane.queryByText("Build computer")).toBeNull();
    harnessState.environments = [personal, active];
    page.rerender(<EnvironmentsPage />);
    expect(pane.getByText("Build computer")).toBeTruthy();
  });

  it("keeps pending, failed, and answered-empty team host lists distinct", () => {
    const retryFailed = vi.fn();
    const page = renderWithProviders(<EnvironmentsPage />);
    fireEvent.click(screen.getByTestId("environments-row-team-env-acme"));
    const pane = within(screen.getByTestId("environments-detail-pane"));
    expect(pane.getByRole("status").textContent).toBe("Loading hosts…");
    expect(pane.queryByText("No hosts yet")).toBeNull();

    harnessState.hostLists = {
      hostsByEnvironmentId: new Map(),
      failedEnvironmentIds: new Set(["env-acme"]),
      retryFailed,
    };
    page.rerender(<EnvironmentsPage />);
    expect(pane.getByRole("status").textContent).toBe("Couldn't load hosts");
    fireEvent.click(pane.getByRole("button", { name: "Try again" }));
    expect(retryFailed).toHaveBeenCalledTimes(1);
    expect(pane.queryByText("No hosts yet")).toBeNull();

    harnessState.hostLists = {
      hostsByEnvironmentId: new Map([["env-acme", []]]),
      failedEnvironmentIds: new Set(),
      retryFailed,
    };
    page.rerender(<EnvironmentsPage />);
    expect(pane.getByText("No hosts yet")).not.toBeNull();
    expect(pane.queryByRole("status")).toBeNull();
  });

  it("classifies hidden Local rows by the rows actually omitted", () => {
    const hostIds = [
      "host-mac",
      "online-one",
      "online-two",
      "online-three",
      "online-four",
    ];
    harnessState.pickerModel = {
      ...harnessState.pickerModel,
      picker: {
        defaultPick: PERSONAL_PICK,
        localRows: hostIds.map((hostId) =>
          makeLocalRow({
            hostId,
            name: hostId,
            verb: "move_to_personal",
            defaultsToLocal: false,
          }),
        ),
      },
    };
    harnessState.hostScope = hostScopeFixture({
      hosts: hostIds.map((hostId) =>
        hostScopeOptionFixture({
          hostId,
          name: hostId,
          isLocalMachine: hostId === "host-mac",
          health: hostId === "host-mac" ? OFFLINE_HEALTH : ONLINE_HEALTH,
        }),
      ),
      activeHostId: "host-mac",
    });

    renderWithProviders(<EnvironmentsPage />);

    expect(
      screen.getByTestId("environments-row-local-online-one"),
    ).not.toBeNull();
    expect(
      screen.getByTestId("environments-row-local-online-four"),
    ).not.toBeNull();
    expect(screen.queryByTestId("environments-row-local-host-mac")).toBeNull();
    expect(screen.getByTestId("environments-show-more-local").textContent).toBe(
      "1 offline",
    );
  });

  it("keeps the long Local title and shortens Open without changing the selected computer", () => {
    const hostId = "remote";
    const name = "hardik-remote-host-2";
    harnessState.pickerModel = {
      ...harnessState.pickerModel,
      picker: {
        defaultPick: PERSONAL_PICK,
        localRows: [
          makeLocalRow({
            hostId,
            name,
            verb: "move_to_personal",
            defaultsToLocal: false,
          }),
        ],
      },
    };
    harnessState.hostScope = hostScopeFixture({
      hosts: [
        hostScopeOptionFixture({
          hostId,
          name,
          platform: "linux",
          health: OFFLINE_HEALTH,
          isLocalMachine: false,
        }),
      ],
    });
    renderWithProviders(<EnvironmentsPage />);
    fireEvent.click(screen.getByTestId("environments-row-local-remote"));
    expect(screen.getByRole("heading", { name })).toBeTruthy();
    expect(screen.getByTestId("environments-detail-meta").textContent).toBe(
      "Local · Linux · Offline",
    );
    expect(screen.getByTestId("environments-open-settings").textContent).toBe(
      "Open settings",
    );
    expect(
      screen.getByTestId("environments-move-remote").hasAttribute("disabled"),
    ).toBe(true);
  });

  it("shows cached Local provider and variable counts for the previewed host", () => {
    const hostId = "local-one";
    const other = "local-two";
    harnessState.pickerModel = {
      ...harnessState.pickerModel,
      picker: {
        defaultPick: PERSONAL_PICK,
        localRows: [hostId, other].map((id) =>
          makeLocalRow({
            hostId: id,
            name: id,
            verb: "move_to_personal",
            defaultsToLocal: false,
          }),
        ),
      },
    };
    const queryClient = makeQueryClient();
    const catalog = {
      providers: [
        { providerId: "codex", enabled: true },
        { providerId: "claude-code", enabled: false },
      ],
    };
    for (const id of [hostId, other]) {
      queryClient.setQueryData(
        hostQueryKeys.method<HostRpcRegistry, "providers.list">(
          id,
          "providers.list",
          { native: null },
        ),
        catalog,
      );
    }
    queryClient.setQueryData(
      hostQueryKeys.method<HostRpcRegistry, "config.env.list">(
        hostId,
        "config.env.list",
        {},
      ),
      { entries: [] },
    );
    renderWithQueryClient(<EnvironmentsPage />, queryClient);
    fireEvent.click(screen.getByTestId("environments-row-local-local-one"));
    expect(
      screen.getByTestId("environments-detail-meta").textContent,
    ).toContain("1 provider · 0 variables");
    fireEvent.click(screen.getByTestId("environments-row-local-local-two"));
    expect(screen.getByTestId("environments-detail-meta").textContent).toBe(
      "Local · Offline · 1 provider",
    );
  });

  it("previews clicked rows and search updates without mutating the active environment pick", () => {
    harnessState = {
      ...makeInitialState(),
      pickerModel: {
        picker: {
          localRows: [
            makeLocalRow({
              hostId: "host-laptop",
              name: "Work Laptop",
              verb: "move_to_personal",
              defaultsToLocal: false,
            }),
          ],
          defaultPick: PERSONAL_PICK,
        },
        statuses: new Map(),
        moved: null,
      },
      hostScope: hostScopeFixture({
        hosts: [
          hostScopeOptionFixture({
            hostId: "host-mac",
            name: "MacBook Pro",
            isLocalMachine: true,
            health: ONLINE_HEALTH,
          }),
          hostScopeOptionFixture({
            hostId: "host-laptop",
            name: "Work Laptop",
            isLocalMachine: false,
            health: ONLINE_HEALTH,
          }),
        ],
        activeHostId: "host-mac",
      }),
    };

    renderWithProviders(<EnvironmentsPage />);

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
      PERSONAL_PICK,
    );

    fireEvent.click(screen.getByTestId("environments-row-team-env-acme"));
    expect(screen.getByTestId("environments-detail-meta")).not.toBeNull();
    expect(
      screen.getByTestId("environments-open-settings").textContent,
    ).toContain("Open Acme Eng's settings");
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
      PERSONAL_PICK,
    );

    fireEvent.click(screen.getByTestId("environments-row-local-host-laptop"));
    expect(screen.getByTestId("environments-detail-meta")).not.toBeNull();
    expect(
      screen.getByTestId("environments-open-settings").textContent,
    ).toContain("Open Work Laptop's settings");
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
      PERSONAL_PICK,
    );

    fireEvent.change(screen.getByTestId("environments-search-input"), {
      target: { value: "Acme" },
    });
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
      PERSONAL_PICK,
    );
  });

  it("switches directly from the sidebar and leaves a team-only section when returning to Personal", async () => {
    setPickDirectly({ kind: "team", environmentId: "env-acme" });
    const onSelect = vi.fn();
    renderWithProviders(
      <EnvironmentSidebarGroupTop
        label="Environment"
        globalScope={harnessState.hostScope}
        mode={{ kind: "modal", activeSection: "members", onSelect }}
        variant="rail"
      />,
    );
    const trigger = screen.getByRole("button", { name: "Switch environment" });
    fireEvent.click(trigger);
    const current = await screen.findByRole("option", { name: "Acme Eng" });
    expect(current.getAttribute("data-checked")).toBe("true");
    fireEvent.click(
      screen.getByRole("option", { name: /^Personal\s*Individual$/ }),
    );
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
      PERSONAL_PICK,
    );
    expect(onSelect.mock.calls).toEqual([["providers"]]);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });

  it("finds Personal by the kind line it shows", async () => {
    setPickDirectly({ kind: "team", environmentId: "env-acme" });
    renderWithProviders(
      <EnvironmentSidebarGroupTop
        label="Environment"
        globalScope={harnessState.hostScope}
        mode={{ kind: "modal", activeSection: "providers", onSelect: vi.fn() }}
        variant="rail"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Switch environment" }));
    const input = await screen.findByPlaceholderText("Find an environment");
    fireEvent.change(input, { target: { value: "individual" } });
    expect(
      await screen.findByRole("option", { name: /^Personal\s*Individual$/ }),
    ).toBeTruthy();
    expect(screen.queryByRole("option", { name: "Acme Eng" })).toBeNull();
  });

  it("finds a specific same-named Local computer and keeps the current Providers page", async () => {
    const localRows = ["desk-alpha", "desk-beta"].map((hostId) =>
      makeLocalRow({
        hostId,
        name: "Studio",
        verb: "move_to_personal",
        defaultsToLocal: true,
      }),
    );
    harnessState.pickerModel = {
      ...harnessState.pickerModel,
      picker: { defaultPick: PERSONAL_PICK, localRows },
    };
    const onSelect = vi.fn();
    renderWithProviders(
      <EnvironmentSidebarGroupTop
        label="Environment"
        globalScope={harnessState.hostScope}
        mode={{ kind: "modal", activeSection: "providers", onSelect }}
        variant="rail"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Switch environment" }));
    const input = await screen.findByPlaceholderText("Find an environment");
    fireEvent.change(input, { target: { value: "BETA" } });
    const result = await screen.findByRole("option", { name: /Studio · beta/ });
    expect(screen.queryByRole("option", { name: /Studio · lpha/ })).toBeNull();
    fireEvent.click(result);
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "local",
      hostId: "desk-beta",
      hostName: "Studio",
    });
    expect(onSelect).not.toHaveBeenCalled();
  });

  it.each(["mcp-servers", "secrets", "sandboxes", "storage"] as const)(
    "opens the Host page when a Local computer is picked with %s open",
    async (activeSection) => {
      harnessState.pickerModel = {
        ...harnessState.pickerModel,
        picker: {
          defaultPick: PERSONAL_PICK,
          localRows: [
            makeLocalRow({
              hostId: "desk-alpha",
              name: "Studio",
              verb: "move_to_personal",
              defaultsToLocal: true,
            }),
          ],
        },
      };
      const onSelect = vi.fn();
      renderWithProviders(
        <EnvironmentSidebarGroupTop
          label="Environment"
          globalScope={harnessState.hostScope}
          mode={{ kind: "modal", activeSection, onSelect }}
          variant="rail"
        />,
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Switch environment" }),
      );
      fireEvent.click(await screen.findByRole("option", { name: /Studio/ }));
      expect(onSelect.mock.calls).toEqual([["host"]]);
    },
  );

  it.each([
    ["mcp-servers", [["host"]]],
    ["providers", []],
    ["environments", []],
  ] as const)(
    "changes the page from %s on This Mac only when Local lacks it",
    (activeSection, opened) => {
      harnessState.pickerModel = {
        ...harnessState.pickerModel,
        picker: {
          defaultPick: PERSONAL_PICK,
          localRows: [
            makeLocalRow({
              hostId: "host-mac",
              name: "MacBook Pro",
              verb: "move_to_personal",
              defaultsToLocal: true,
            }),
          ],
        },
      };
      setPickDirectly(PERSONAL_PICK);
      const onSelect = vi.fn();
      renderWithProviders(
        <EnvironmentSidebarGroupTop
          label="Environment"
          globalScope={harnessState.hostScope}
          mode={{ kind: "modal", activeSection, onSelect }}
          variant="rail"
        />,
      );

      fireEvent.click(screen.getByTestId("environment-return-this-mac"));

      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
        kind: "local",
        hostId: "host-mac",
        hostName: "MacBook Pro",
      });
      expect(onSelect.mock.calls).toEqual(opened);
    },
  );

  it("switches environment on explicit Open click, maps returnSection, and restores This Mac via sidebar button", () => {
    const localMacRow = makeLocalRow({
      hostId: "host-mac",
      name: "MacBook Pro",
      verb: "move_to_personal",
      defaultsToLocal: true,
    });
    harnessState = {
      ...makeInitialState(),
      pickerModel: {
        picker: {
          localRows: [localMacRow],
          defaultPick: {
            kind: "local",
            hostId: "host-mac",
            hostName: "MacBook Pro",
          },
        },
        statuses: new Map(),
        moved: null,
      },
      personalRunning: {
        hosts: [],
        state: "ready",
        readFailed: false,
        thisComputerUnread: false,
        unreadListedHostId: null,
        retry: () => {},
      },
    };
    const localMacPick: EnvironmentPick = {
      kind: "local",
      hostId: "host-mac",
      hostName: "MacBook Pro",
    };
    setPickDirectly(localMacPick);
    const spies = makeModalApiSpies();
    setSystemTabModalApi(spies.api);
    renderWithProviders(<SidebarAndPage />);
    fireEvent.click(
      screen.getByRole("button", { name: "Manage environments" }),
    );
    expect(useEnvironmentsPageStore.getState().returnSection).toBe("providers");
    expect(screen.queryByTestId("environment-return-this-mac")).toBeNull();

    fireEvent.click(screen.getByTestId("environments-row-team-env-acme"));
    fireEvent.click(screen.getByTestId("environments-open-settings"));

    const teamPick: EnvironmentPick = {
      kind: "team",
      environmentId: "env-acme",
    };
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(teamPick);
    expect(spies.setSection).toHaveBeenCalledWith("providers");

    const returnBtn = screen.getByTestId("environment-return-this-mac");
    expect(returnBtn.textContent).toContain("MacBook Pro · This Mac");
    // Preview another row and enter a search query while on EnvironmentsPage,
    // then click `<- MacBook Pro · This Mac`: activePick returns to This Mac and
    // transient preview/search state resets so the detail pane follows This Mac.
    fireEvent.click(screen.getByTestId("environments-row-personal"));
    fireEvent.change(screen.getByTestId("environments-search-input"), {
      target: { value: "Personal" },
    });
    fireEvent.click(returnBtn);
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
      localMacPick,
    );
    expect(useEnvironmentsPageStore.getState().selectedEnv).toBeNull();
    expect(useEnvironmentsPageStore.getState().searchQuery).toBe("");
    expect(screen.getByTestId("environments-current-badge")).not.toBeNull();

    // Returning from a team-only section ("sandboxes") to Local maps to "host".
    useEnvironmentsPageStore.getState().openFromSidebar("sandboxes");
    setPickDirectly({ kind: "team", environmentId: "env-acme" });
    spies.setSection.mockClear();

    fireEvent.click(screen.getByTestId("environments-row-local-host-mac"));
    fireEvent.click(screen.getByTestId("environments-open-settings"));

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
      localMacPick,
    );
    expect(spies.setSection).toHaveBeenCalledWith("host");
  });

  it("keeps an explicit Personal pick and disables Move when an online setup row appears", () => {
    const [mac] = harnessState.hostScope.hosts;
    harnessState.personalRunning = {
      ...harnessState.personalRunning,
      hosts: [],
      thisComputerUnread: true,
    };
    const store = useSettingsEnvironmentPickStore;
    store.setState({ pick: null, defaultPick: UNRESOLVED_PICK });
    harnessState.pickerModel = {
      ...harnessState.pickerModel,
      picker: { localRows: [], defaultPick: UNRESOLVED_PICK },
    };
    setSystemTabModalApi(makeModalApiSpies().api);
    const page = renderWithProviders(<EnvironmentsPage />);
    const row = within(screen.getByTestId("environments-row-personal"));
    expect(row.queryByLabelText("Current environment")).toBeNull();
    expect(screen.queryByTestId("environments-current-badge")).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: "Open Personal's settings" }),
    );

    const status = environmentStatusFixture({
      principal: null,
      setup: { stage: "applying", state: "stalled" },
    });
    const setup = localPickerRow(mac, status, { major: 1, minor: 1 });
    if (setup?.kind !== "setup") throw new Error("Expected a setup row");
    harnessState.pickerModel = {
      statuses: new Map([[mac.hostId, status]]),
      picker: {
        localRows: [setup],
        defaultPick: { kind: "local", hostId: mac.hostId, hostName: mac.name },
      },
      moved: null,
    };
    page.rerender(<EnvironmentsPage />);
    expect(store.getState().pick).toEqual(PERSONAL_PICK);
    expect(row.getByLabelText("Current environment")).not.toBeNull();
    expect(screen.getByTestId("environments-current-badge")).not.toBeNull();

    fireEvent.click(screen.getByTestId("environments-row-local-host-mac"));
    const move = screen.getByTestId("environments-move-host-mac");
    expect(move.textContent).toBe("Move to Personal…");
    expect(move).toHaveProperty("disabled", true);
    fireEvent.click(move);
    expect(useOnePlanMoveStore.getState().request).toBeNull();
  });

  it("uses the team owner for This Mac when team labels collide", () => {
    const [personal, acme] = harnessState.environments;
    const [mac] = harnessState.hostScope.hosts;
    harnessState.personalRunning = {
      ...harnessState.personalRunning,
      hosts: [],
    };
    harnessState.pickerModel = {
      ...harnessState.pickerModel,
      statuses: new Map([
        [
          mac.hostId,
          environmentStatusFixture({
            principal: { kind: "team", teamName: acme.label },
          }),
        ],
      ]),
    };
    const page = renderWithProviders(<SidebarAndPage />);
    const row = screen.getByTestId("environments-row-team-env-acme");
    expect(row.textContent).toContain("This Mac");

    harnessState.environments = [
      personal,
      { ...acme, environmentId: "env-other", ownerId: "org-other" },
      acme,
    ];
    page.rerender(<SidebarAndPage />);
    expect(screen.queryByTestId("environment-return-this-mac")).toBeNull();

    const item = makeRegisteredHostItem({
      hostId: mac.hostId,
      displayName: mac.name,
      connectivity: "connectable",
      owner: { kind: "team", id: acme.ownerId, name: acme.label },
    });
    harnessState.hostScope = hostScopeFixture({
      hosts: [{ ...mac, item }],
      activeHostId: mac.hostId,
    });
    page.rerender(<SidebarAndPage />);
    expect(row.textContent).toContain("This Mac");
    expect(
      screen.getByTestId("environments-row-team-env-other").textContent,
    ).not.toContain("This Mac");
    fireEvent.click(screen.getByTestId("environment-return-this-mac"));
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: acme.environmentId,
    });
  });

  it("waits for confirmed Personal placement before showing This Mac", () => {
    const team = { kind: "team", environmentId: "env-acme" } as const;
    setPickDirectly(team);
    const confirmed = harnessState.personalRunning;
    const knownHosts = Array.from({ length: 7 }, (_, index) => ({
      hostId: `personal-host-${index + 1}`,
      hostName: `Personal Host ${index + 1}`,
      name: `Personal Host ${index + 1}`,
      kind: "personal" as const,
      isThisComputer: false,
    }));
    harnessState.personalRunning = {
      ...confirmed,
      hosts: [],
      thisComputerUnread: true,
    };
    const page = renderWithProviders(<SidebarAndPage />);
    expect(screen.queryByTestId("environment-return-this-mac")).toBeNull();
    const subtitle = screen.getByTestId("environments-page-subtitle");
    expect(subtitle.textContent).not.toContain("is in Personal");
    expect(
      screen.getByTestId("environments-row-personal").textContent,
    ).not.toContain("no hosts yet");
    fireEvent.click(screen.getByTestId("environments-row-personal"));
    const detail = within(screen.getByTestId("environments-detail-pane"));
    expect(detail.queryByText("Loading hosts…")).toBeNull();
    expect(detail.queryByText("No hosts yet")).toBeNull();
    expect(detail.getByRole("button", { name: "Add a host" })).toHaveProperty(
      "disabled",
      false,
    );
    expect(detail.getByTestId("environments-detail-meta").textContent).toBe(
      "Individual",
    );
    expect(screen.queryByTestId("environment-return-this-mac")).toBeNull();

    harnessState.personalRunning = {
      ...harnessState.personalRunning,
      hosts: knownHosts,
    };
    page.rerender(<SidebarAndPage />);
    expect(detail.queryByText("Loading hosts…")).toBeNull();
    expect(detail.getByTestId("environments-detail-meta").textContent).toBe(
      "Individual",
    );
    const preview = detail.getByTestId("environments-hosts-preview");
    expect(
      within(preview).getAllByTestId(/^environments-preview-host-/),
    ).toHaveLength(6);
    expect(detail.getByTestId("environments-all-hosts").textContent).toBe(
      "Open Personal's hosts",
    );
    expect(screen.queryByTestId("environment-return-this-mac")).toBeNull();

    harnessState.personalRunning = {
      ...confirmed,
      hosts: [...knownHosts, ...confirmed.hosts],
    };
    page.rerender(<SidebarAndPage />);
    expect(screen.getByTestId("environment-return-this-mac").textContent).toBe(
      "Personal · This Mac",
    );
    expect(subtitle.textContent).toContain("is in Personal");
    expect(screen.getByTestId("environments-detail-meta").textContent).toBe(
      "Individual · 8 hosts",
    );
    expect(screen.getByTestId("environments-all-hosts").textContent).toBe(
      "Open Personal's 8 hosts",
    );
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(team);
  });

  it("preserves preview state on modified route clicks and prepares on plain activation", async () => {
    const root = createRootRoute({
      component: () => (
        <EnvironmentSidebarGroupTop
          label="Environment"
          globalScope={harnessState.hostScope}
          mode={{ kind: "route", activeSection: "providers" }}
          variant="rail"
        />
      ),
    });
    const router = createRouter({
      routeTree: root.addChildren([
        createRoute({
          getParentRoute: () => root,
          path: "/settings/providers",
        }),
        createRoute({
          getParentRoute: () => root,
          path: "/settings/environments",
        }),
      ]),
      history: createMemoryHistory({ initialEntries: ["/settings/providers"] }),
    });
    const store = useEnvironmentsPageStore;
    const team = { kind: "team", environmentId: "env-acme" } as const;
    store.getState().setSearchQuery("Acme");
    store.getState().previewHost(team, "build-box", "environment");
    const nextResolved = (): Promise<void> =>
      new Promise((resolve) => {
        const unsubscribe = router.subscribe("onResolved", () => {
          unsubscribe();
          resolve();
        });
      });
    const mounted = nextResolved();
    renderWithProviders(<RouterProvider router={router} />);
    await act(() => router.load());
    await mounted;
    const trigger = screen.getByRole("link", { name: "Manage environments" });
    for (const modifier of [{ metaKey: true }, { ctrlKey: true }]) {
      // Suppress browser navigation after the router handles the click.
      window.addEventListener("click", (event) => event.preventDefault(), {
        once: true,
      });
      fireEvent.click(trigger, modifier);
    }
    expect(store.getState()).toMatchObject({
      searchQuery: "Acme",
      selectedEnv: team,
      selectedHostId: "build-box",
      mobileDetailOpen: true,
    });

    const switched = nextResolved();
    fireEvent.click(trigger);
    await act(() => router.load());
    await switched;
    expect(router.state.location.pathname).toBe("/settings/environments");
    expect(store.getState()).toMatchObject({
      searchQuery: "",
      selectedEnv: null,
      selectedHostId: null,
      mobileDetailOpen: false,
      returnSection: "providers",
    });
  });

  it("filters environments and hosts in unified search and clears stale preview when query changes", () => {
    const teamHosts = [
      makeTeamHostRecord({
        hostId: "host-build-box",
        hostName: "Build Box",
        online: true,
      }),
    ];
    harnessState = {
      ...makeInitialState(),
      hostLists: {
        hostsByEnvironmentId: new Map([["env-acme", teamHosts]]),
        failedEnvironmentIds: new Set(),
        retryFailed: () => {},
      },
      pickerModel: {
        picker: {
          localRows: [
            makeLocalRow({
              hostId: "host-mini",
              name: "Studio Mini",
              verb: "move_to_personal",
              defaultsToLocal: false,
            }),
          ],
          defaultPick: PERSONAL_PICK,
        },
        statuses: new Map(),
        moved: null,
      },
      hostScope: hostScopeFixture({
        hosts: [
          hostScopeOptionFixture({
            hostId: "host-mac",
            name: "MacBook Pro",
            isLocalMachine: true,
            health: ONLINE_HEALTH,
          }),
          hostScopeOptionFixture({
            hostId: "host-mini",
            name: "Studio Mini",
            isLocalMachine: false,
            health: ONLINE_HEALTH,
          }),
        ],
        activeHostId: "host-mac",
      }),
    };

    renderWithProviders(<EnvironmentsPage />);
    const input = screen.getByTestId("environments-search-input");

    // Pick a host result matched via unified search.
    fireEvent.change(input, { target: { value: "Build" } });
    const buildHostRow = screen.getByTestId(
      "environments-search-host-host-build-box",
    );
    expect(buildHostRow.textContent).toContain("In Acme Eng");
    fireEvent.click(buildHostRow);
    expect(screen.getByTestId("environments-open-host")).not.toBeNull();

    // Change query so Build Box no longer matches, while Studio Mini remains.
    fireEvent.change(input, { target: { value: "Studio" } });
    expect(screen.queryByTestId("environments-open-host")).toBeNull();
    expect(screen.queryByTestId("environments-open-settings")).toBeNull();
    expect(
      screen.getByTestId("environments-select-result").textContent,
    ).toContain("Select a result");

    // Narrow to zero matches across everything: empty detail pane + no-matches notice.
    fireEvent.change(input, { target: { value: "zz-nonexistent-99" } });
    expect(screen.getByTestId("environments-no-matches")).not.toBeNull();
    expect(screen.queryByTestId("environments-select-result")).toBeNull();
    expect(screen.queryByTestId("environments-open-host")).toBeNull();
    expect(screen.queryByTestId("environments-open-settings")).toBeNull();
  });

  it("clears a Local preview when its search result disappears", () => {
    harnessState.pickerModel = {
      ...harnessState.pickerModel,
      picker: {
        defaultPick: PERSONAL_PICK,
        localRows: [
          makeLocalRow({
            hostId: "host-studio-mini",
            name: "Studio Mini",
            verb: "move_to_personal",
            defaultsToLocal: false,
          }),
        ],
      },
    };
    const page = renderWithProviders(<EnvironmentsPage />);
    fireEvent.change(screen.getByTestId("environments-search-input"), {
      target: { value: "Studio" },
    });
    fireEvent.click(
      screen.getByTestId("environments-row-local-host-studio-mini"),
    );
    expect(screen.getByTestId("environments-open-settings")).toHaveProperty(
      "disabled",
      false,
    );

    harnessState.pickerModel = {
      ...harnessState.pickerModel,
      picker: { ...harnessState.pickerModel.picker, localRows: [] },
    };
    page.rerender(<EnvironmentsPage />);

    expect(screen.queryByTestId("environments-no-matches")).toBeNull();
    expect(screen.getByText("Searching hosts…")).not.toBeNull();
    harnessState.hostLists = {
      ...harnessState.hostLists,
      hostsByEnvironmentId: new Map([["env-acme", []]]),
    };
    page.rerender(<EnvironmentsPage />);
    expect(screen.getByTestId("environments-no-matches")).not.toBeNull();
    expect(screen.queryByTestId("environments-select-result")).toBeNull();
    expect(screen.queryByTestId("environments-open-settings")).toBeNull();
    expect(useEnvironmentsPageStore.getState().selectedEnv).toBeNull();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
      PERSONAL_PICK,
    );
  });

  it("offers Retry for an incomplete search and shows the only match when the team answers", () => {
    const retryFailed = vi.fn();
    harnessState.hostLists = {
      hostsByEnvironmentId: new Map(),
      failedEnvironmentIds: new Set(["env-acme"]),
      retryFailed,
    };
    const page = renderWithProviders(<EnvironmentsPage />);
    fireEvent.change(screen.getByTestId("environments-search-input"), {
      target: { value: "Only Runner" },
    });
    expect(screen.queryByTestId("environments-no-matches")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(retryFailed).toHaveBeenCalledTimes(1);
    harnessState.hostLists = {
      hostsByEnvironmentId: new Map([
        [
          "env-acme",
          [
            makeTeamHostRecord({
              hostId: "only",
              hostName: "Only Runner",
              online: true,
            }),
          ],
        ],
      ]),
      failedEnvironmentIds: new Set(),
      retryFailed,
    };
    page.rerender(<EnvironmentsPage />);
    expect(
      screen.getByTestId("environments-search-host-only").textContent,
    ).toContain("Only Runner");
    expect(screen.queryByText(/Some hosts could not be searched/)).toBeNull();
  });

  it("disambiguates duplicate host names with 4-char short IDs including trailing fallback and opens host in env", () => {
    const dupId1 = "runner-dup-1";
    const dupId2 = "runner-dup-2";
    const acmeHosts = [
      makeTeamHostRecord({
        hostId: dupId1,
        hostName: "CI Runner",
        online: true,
      }),
      makeTeamHostRecord({
        hostId: dupId2,
        hostName: "CI Runner",
        online: false,
      }),
    ];
    harnessState = {
      ...makeInitialState(),
      hostLists: {
        hostsByEnvironmentId: new Map([["env-acme", acmeHosts]]),
        failedEnvironmentIds: new Set(),
        retryFailed: () => {},
      },
    };
    const spies = makeModalApiSpies();
    setSystemTabModalApi(spies.api);

    renderWithProviders(<EnvironmentsPage />);

    fireEvent.change(screen.getByTestId("environments-search-input"), {
      target: { value: "CI Runner" },
    });
    const hostRow1 = screen.getByTestId(`environments-search-host-${dupId1}`);
    const hostRow2 = screen.getByTestId(`environments-search-host-${dupId2}`);
    expect(hostRow1.textContent).toContain("dup1");
    expect(hostRow2.textContent).toContain("dup2");

    fireEvent.click(hostRow1);
    const openHostBtn = screen.getByTestId("environments-open-host");
    expect(openHostBtn.textContent).toContain(
      "Open CI Runner · dup1 in Acme Eng",
    );

    useHostsPageStore.getState().setQuery("Previous computer");
    useHostsPageStore.getState().selectTab("ports");
    fireEvent.click(openHostBtn);
    expect(useHostsPageStore.getState()).toMatchObject({
      query: "",
      tab: "overview",
      mobileDetailOpen: true,
      reveal: { hostId: dupId1 },
    });
    const teamPick: EnvironmentPick = {
      kind: "team",
      environmentId: "env-acme",
    };
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(teamPick);
    expect(
      useSettingsHostScopeStore.getState().hostByEnvironment[
        environmentPickValue(teamPick)
      ],
    ).toEqual({
      hostId: dupId1,
      name: "CI Runner",
    });
    expect(spies.setSection).toHaveBeenCalledWith("host");
  });

  it("keeps same-name host labels unique across prefix and suffix collisions", () => {
    const ids = ["same-aa-1111", "same-bb-1111", "1111-zzzz", "safe-yyyy"];
    harnessState.hostLists = {
      hostsByEnvironmentId: new Map([
        [
          "env-acme",
          ids.map((hostId) =>
            makeTeamHostRecord({
              hostId,
              hostName: "CI Runner",
              online: true,
            }),
          ),
        ],
      ]),
      failedEnvironmentIds: new Set(),
      retryFailed: () => {},
    };
    renderWithProviders(<EnvironmentsPage />);
    fireEvent.change(screen.getByTestId("environments-search-input"), {
      target: { value: "CI Runner" },
    });

    const labels = ids.map((hostId) => {
      const row = screen.getByTestId(`environments-search-host-${hostId}`);
      return within(row).getByText(/^[a-z0-9-]{4,}$/i).textContent;
    });
    expect(new Set(labels).size).toBe(ids.length);
    expect(labels[3]).toBe("safe");
  });

  it("keeps a parent-search host preview through handoff and clears stale direct-host search", () => {
    harnessState.hostLists = {
      hostsByEnvironmentId: new Map([
        [
          "env-acme",
          [
            makeTeamHostRecord({
              hostId: "host-build-box",
              hostName: "Build Box",
              online: true,
            }),
          ],
        ],
      ]),
      failedEnvironmentIds: new Set(),
      retryFailed: () => {},
    };
    const firstPage = renderWithProviders(<EnvironmentsPage />);
    const search = screen.getByTestId("environments-search-input");
    fireEvent.change(search, { target: { value: "Acme" } });
    fireEvent.click(screen.getByTestId("environments-row-team-env-acme"));
    fireEvent.click(
      screen.getByTestId("environments-preview-host-host-build-box"),
    );
    expect(screen.getByTestId("environments-open-host").textContent).toContain(
      "Build Box",
    );

    useEnvironmentsPageStore.getState().beginHandoff();
    firstPage.unmount();
    const promotedPage = renderWithProviders(<EnvironmentsPage />);
    expect(screen.getByTestId("environments-open-host").textContent).toContain(
      "Build Box",
    );

    fireEvent.change(screen.getByTestId("environments-search-input"), {
      target: { value: "Build Box" },
    });
    fireEvent.click(
      screen.getByTestId("environments-search-host-host-build-box"),
    );
    expect(screen.getByTestId("environments-open-host").textContent).toContain(
      "Build Box",
    );
    fireEvent.change(screen.getByTestId("environments-search-input"), {
      target: { value: "Acme" },
    });
    expect(screen.queryByTestId("environments-open-host")).toBeNull();
    expect(screen.getByTestId("environments-select-result")).not.toBeNull();

    promotedPage.unmount();
    expect(useEnvironmentsPageStore.getState().searchOrigin).toBeNull();
  });

  it("clears a vanished preview host after promotion when another Acme host matches", () => {
    const acmeRunner = makeTeamHostRecord({
      hostId: "host-acme-runner",
      hostName: "Acme Runner",
      online: true,
    });
    const buildBox = makeTeamHostRecord({
      hostId: "host-build-box",
      hostName: "Build Box",
      online: true,
    });
    harnessState.hostLists = {
      ...harnessState.hostLists,
      hostsByEnvironmentId: new Map([["env-acme", [acmeRunner, buildBox]]]),
    };
    const firstPage = renderWithProviders(<EnvironmentsPage />);
    const search = screen.getByTestId("environments-search-input");
    fireEvent.change(search, { target: { value: "Runner" } });
    fireEvent.click(
      screen.getByTestId("environments-search-host-host-acme-runner"),
    );
    fireEvent.click(
      screen.getByTestId("environments-preview-host-host-acme-runner"),
    );
    expect(search).toHaveProperty("value", "Runner");
    fireEvent.click(
      screen.getByTestId("environments-preview-host-host-build-box"),
    );
    expect(search).toHaveProperty("value", "");
    expect(screen.getByTestId("environments-open-host").textContent).toBe(
      "Open Build Box in Acme Eng",
    );
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
      PERSONAL_PICK,
    );

    fireEvent.change(search, { target: { value: "Personal" } });
    expect(screen.queryByTestId("environments-open-host")).toBeNull();
    expect(screen.getByTestId("environments-select-result")).not.toBeNull();

    fireEvent.change(search, { target: { value: "Acme" } });
    fireEvent.click(
      screen.getByTestId("environments-search-host-host-acme-runner"),
    );
    fireEvent.click(
      screen.getByTestId("environments-preview-host-host-build-box"),
    );
    expect(search).toHaveProperty("value", "Acme");
    expect(screen.getByTestId("environments-open-host").textContent).toBe(
      "Open Build Box in Acme Eng",
    );

    useEnvironmentsPageStore.getState().beginHandoff();
    firstPage.unmount();
    const promotedPage = renderWithProviders(<EnvironmentsPage />);
    expect(screen.getByTestId("environments-open-host").textContent).toBe(
      "Open Build Box in Acme Eng",
    );

    harnessState.hostLists = {
      ...harnessState.hostLists,
      hostsByEnvironmentId: new Map([["env-acme", [acmeRunner]]]),
    };
    promotedPage.rerender(<EnvironmentsPage />);
    expect(screen.queryByTestId("environments-open-host")).toBeNull();
    expect(screen.getByTestId("environments-select-result")).not.toBeNull();
  });

  it("caps Cloud/Team host preview at 6 with All N hosts and hides host preview on Local with online/offline Move states", () => {
    const eightHosts: EnvironmentHostRecordV13[] = Array.from(
      { length: 8 },
      (_, idx) =>
        makeTeamHostRecord({
          hostId: `team-host-${idx + 1}`,
          hostName: `Fleet Node ${idx + 1}`,
          online: true,
        }),
    );
    harnessState = {
      ...makeInitialState(),
      hostLists: {
        hostsByEnvironmentId: new Map([["env-acme", eightHosts]]),
        failedEnvironmentIds: new Set(),
        retryFailed: () => {},
      },
      pickerModel: {
        picker: {
          localRows: [
            makeLocalRow({
              hostId: "host-online",
              name: "Online Box",
              verb: "move_to_personal",
              defaultsToLocal: false,
            }),
            makeLocalRow({
              hostId: "host-offline",
              name: "Offline Box",
              verb: "move_to_personal",
              defaultsToLocal: false,
            }),
            {
              kind: "local",
              hostId: "host-outdated",
              name: "Outdated Mini",
              subtitle: "Update to view these settings.",
              verb: null,
              needsUpdate: true,
              defaultsToLocal: false,
            },
          ],
          defaultPick: PERSONAL_PICK,
        },
        statuses: new Map(),
        moved: null,
      },
      hostScope: hostScopeFixture({
        hosts: [
          hostScopeOptionFixture({
            hostId: "host-mac",
            name: "MacBook Pro",
            isLocalMachine: true,
            health: ONLINE_HEALTH,
          }),
          hostScopeOptionFixture({
            hostId: "host-online",
            name: "Online Box",
            isLocalMachine: false,
            health: ONLINE_HEALTH,
          }),
          hostScopeOptionFixture({
            hostId: "host-offline",
            name: "Offline Box",
            isLocalMachine: false,
            health: OFFLINE_HEALTH,
          }),
          hostScopeOptionFixture({
            hostId: "host-outdated",
            name: "Outdated Mini",
            isLocalMachine: false,
            health: ONLINE_HEALTH,
          }),
        ],
        activeHostId: "host-mac",
      }),
    };

    renderWithProviders(<EnvironmentsPage />);

    // Team detail: capped at 6 preview hosts + "Open Acme Eng's 8 hosts".
    fireEvent.click(screen.getByTestId("environments-row-team-env-acme"));
    const preview = screen.getByTestId("environments-hosts-preview");
    const previewItems = within(preview).getAllByTestId(
      /^environments-preview-host-/,
    );
    expect(previewItems).toHaveLength(6);
    expect(screen.getByTestId("environments-all-hosts").textContent).toContain(
      "Open Acme Eng's 8 hosts",
    );

    // Local online detail: no host preview, enabled "Move to Personal…".
    fireEvent.click(screen.getByTestId("environments-row-local-host-online"));
    expect(screen.queryByTestId("environments-hosts-preview")).toBeNull();
    const moveOnlineBtn = screen.getByTestId("environments-move-host-online");
    expect(moveOnlineBtn).toHaveProperty("disabled", false);
    expect(moveOnlineBtn.textContent).toContain("Move to Personal");
    fireEvent.click(moveOnlineBtn);
    expect(useOnePlanMoveStore.getState().request).toMatchObject({
      hostId: "host-online",
      from: "local",
      to: { kind: "personal" },
    });
    expect(useMoveSheetStore.getState().target).toBeNull();

    // Local offline detail: no host preview, disabled "Move when online".
    fireEvent.click(screen.getByTestId("environments-row-local-host-offline"));
    expect(screen.queryByTestId("environments-hosts-preview")).toBeNull();
    const moveOfflineBtn = screen.getByTestId("environments-move-host-offline");
    expect(moveOfflineBtn).toHaveProperty("disabled", true);
    expect(moveOfflineBtn.textContent).toContain("Move when online");

    // Local needsUpdate detail: surfaces "Update to view these settings." and disables both CTAs.
    fireEvent.click(screen.getByTestId("environments-row-local-host-outdated"));
    expect(screen.getByTestId("environments-detail-meta").textContent).toBe(
      "Local · macOS · Update to view these settings.",
    );
    expect(
      screen.getByTestId("environments-move-host-outdated"),
    ).toHaveProperty("disabled", true);
    expect(screen.getByTestId("environments-open-settings")).toHaveProperty(
      "disabled",
      true,
    );

    // Offline fallback when local row record is absent uses "Move when online".
    expect(
      buildLocalDetailViewModel(
        { kind: "local", hostId: "host-away", hostName: "Away Mac" },
        undefined,
        "",
      ),
    ).toEqual({
      displayName: "Away Mac",
      shortId: null,
      metaLine: "Local · Offline",
      moveButtonDisabled: true,
      moveButtonLabel: "Move when online",
      openSettingsDisabled: false,
    });
  });

  it("shows named siblings on a fresh phone before its settings source resolves", () => {
    installPhoneViewport(390);
    const saved = useAuthStore.getState();
    useSettingsEnvironmentPickStore.setState({
      pick: null,
      defaultPick: UNRESOLVED_PICK,
    });
    harnessState.pickerModel = {
      ...harnessState.pickerModel,
      picker: { localRows: [], defaultPick: UNRESOLVED_PICK },
    };
    const owner = { kind: "personal", userId: "user-1" };
    const first = directory.authorized[0];
    const personal = { ...first, owner, role: "owner", audience: "personal" };
    const page = directoryPageSchema.parse({
      ...directory,
      owners: [
        { ...directory.owners[0], owner, seatId: null, total: 2 },
        { ...directory.owners[0], total: 2 },
      ],
      authorized: [
        { ...personal, environmentId: "env_00000000000000000000000007" },
        {
          ...personal,
          environmentId: "env_00000000000000000000000008",
          name: "Side project",
          isDefault: false,
        },
        first,
        {
          ...first,
          environmentId: "env_00000000000000000000000009",
          name: "Production",
          isDefault: false,
        },
      ],
    });
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: {
        userId: "user-1",
        username: "Meera",
        directory: page,
        scopedMethods: new Map([
          ["scoped.directory.list", { major: 1, minor: 0 }],
        ]),
      },
      shareableTeams: [{ teamId: "team", slug: "Acme", avatarUrl: null }],
    });
    try {
      renderWithProviders(
        <NamedSettingsProvider>
          <EnvironmentsPage />
        </NamedSettingsProvider>,
      );
      expect(
        screen.getByRole("group", { name: "Side project" }),
      ).not.toBeNull();
      expect(screen.queryByLabelText("Current environment")).toBeNull();
      fireEvent.click(screen.getByTestId(page.authorized[3].environmentId));
      expect(
        screen.getByTestId("environments-open-settings").textContent,
      ).toContain("Acme / Production");
      expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();
    } finally {
      cleanup();
      useAuthStore.setState(saved, true);
    }
  });

  it("keeps invitation review and preview-only search with a complete named directory", () => {
    const saved = useAuthStore.getState();
    const owner = { kind: "personal", userId: "user-1" };
    const page = directoryPageSchema.parse({
      ...directory,
      owners: [
        { ...directory.owners[0], owner, seatId: null, total: 1 },
        directory.owners[0],
      ],
      authorized: [
        {
          ...directory.authorized[0],
          owner,
          role: "owner",
          audience: "personal",
          environmentId: "env_00000000000000000000000007",
        },
        { ...directory.authorized[0], name: "Engineering", isDefault: false },
      ],
    });
    const id = page.authorized[1].environmentId;
    harnessState.invitations = [
      {
        environmentId: "env-invited",
        teamName: "Orbit Labs",
        role: "editor",
        paidPlan: false,
      },
    ];
    harnessState.hostLists = {
      ...harnessState.hostLists,
      hostsByEnvironmentId: new Map([[id, []]]),
    };
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: {
        userId: "user-1",
        username: "Meera",
        directory: page,
        scopedMethods: new Map([
          ["scoped.directory.list", { major: 1, minor: 0 }],
        ]),
      },
      shareableTeams: [{ teamId: "team", slug: "Acme", avatarUrl: null }],
    });
    try {
      renderWithProviders(
        <NamedSettingsProvider>
          <EnvironmentsPage />
        </NamedSettingsProvider>,
      );
      const search = screen.getByTestId("environments-search-input");
      fireEvent.change(search, { target: { value: "Engineering" } });
      expect(screen.queryByTestId(page.authorized[0].environmentId)).toBeNull();
      fireEvent.click(screen.getByTestId(id));
      expect(
        screen.getByTestId("environments-open-settings").textContent,
      ).toContain("Acme / Engineering");
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        PERSONAL_PICK,
      );
      expect(screen.getByTestId("environments-add-host")).not.toBeNull();
      fireEvent.change(search, { target: { value: "" } });
      fireEvent.click(
        screen.getByTestId("environments-invitation-review-env-invited"),
      );
      expect(screen.getByTestId("invite-accept-dialog").textContent).toContain(
        "Orbit Labs",
      );
      expect(screen.getByTestId("invite-accept-grant")).not.toBeNull();
      expect(screen.getByTestId("invite-accept").hasAttribute("disabled")).toBe(
        false,
      );
    } finally {
      cleanup();
      useAuthStore.setState(saved, true);
    }
  });

  it("handles Create team, invitation Review & Accept reset, retry notices, and Finish moving", () => {
    const retryTeamsSpy = vi.fn();
    const retryComputersSpy = vi.fn();
    const invitation: EnvironmentInvitation = {
      environmentId: "env-invited",
      teamName: "Orbit Labs",
      role: "editor",
      paidPlan: false,
    };
    const spies = makeModalApiSpies();
    setSystemTabModalApi(spies.api);

    harnessState = {
      ...makeInitialState(),
      environmentsError: true,
      environmentsRefetch: retryTeamsSpy,
      invitations: [invitation],
      personalRunning: {
        hosts: [],
        state: "failed",
        readFailed: true,
        thisComputerUnread: false,
        unreadListedHostId: null,
        retry: retryComputersSpy,
      },
      hostScope: hostScopeFixture({
        hosts: [
          hostScopeOptionFixture({
            hostId: "host-mac",
            name: "MacBook Pro",
            isLocalMachine: true,
            health: ONLINE_HEALTH,
          }),
          hostScopeOptionFixture({
            hostId: "host-finishing",
            name: "Finishing Mac",
            isLocalMachine: false,
            health: ONLINE_HEALTH,
          }),
        ],
        activeHostId: "host-mac",
      }),
      pickerModel: {
        picker: {
          localRows: [
            makeLocalRow({
              hostId: "host-finishing",
              name: "Finishing Mac",
              verb: "finish_moving",
              defaultsToLocal: false,
            }),
          ],
          defaultPick: PERSONAL_PICK,
        },
        statuses: new Map(),
        moved: null,
      },
    };

    const page = renderWithProviders(<EnvironmentsPage />);

    // Create team link/button opens /settings?create-team=1 via openLink
    fireEvent.click(screen.getByTestId("environments-create-team"));
    expect(openLinkMock).toHaveBeenCalledTimes(1);
    expect(openLinkMock.mock.calls[0]?.[0]).toBe(
      "https://auth.example.invalid/settings?create-team=1",
    );
    expect(openLinkMock.mock.calls[0]?.[1]).toBe("account");

    // Teams error retry
    const teamsNotice = screen.getByTestId("environments-teams-failed");
    fireEvent.click(
      within(teamsNotice).getByRole("button", { name: "Try again" }),
    );
    expect(retryTeamsSpy).toHaveBeenCalledTimes(1);
    for (const retry of ["uncached", "cached"] as const) {
      harnessState.environmentsRetry = retry;
      page.rerender(<EnvironmentsPage />);
      const notice = screen.getByTestId("environments-teams-failed");
      const button = within(notice).getByRole("button", { name: "Try again" });
      expect(button).toHaveProperty("disabled", true);
      expect(button.getAttribute("aria-busy")).toBe("true");
      expect(
        within(button).getByTestId("environments-teams-retrying"),
      ).not.toBeNull();
    }

    // Local computers error retry
    fireEvent.click(screen.getByTestId("environments-computers-retry"));
    expect(retryComputersSpy).toHaveBeenCalledTimes(1);

    // Preview Local row first, then open invitation Review and press Accept:
    // activePick switches to the accepted team and stale preview selection clears.
    fireEvent.click(
      screen.getByTestId("environments-row-local-host-finishing"),
    );
    expect(useEnvironmentsPageStore.getState().selectedEnv).toEqual({
      kind: "local",
      hostId: "host-finishing",
      hostName: "Finishing Mac",
    });
    fireEvent.click(
      screen.getByTestId("environments-invitation-review-env-invited"),
    );
    const dialog = screen.getByTestId("invite-accept-dialog");
    expect(dialog).not.toBeNull();
    expect(dialog.textContent).toContain("Orbit Labs");
    fireEvent.click(screen.getByTestId("invite-accept"));
    expect(screen.queryByTestId("invite-accept-dialog")).toBeNull();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: "env-invited",
    });
    expect(useEnvironmentsPageStore.getState().selectedEnv).toBeNull();

    // Finish moving (both inline list button and detail button exist)
    fireEvent.click(
      screen.getByTestId("environments-row-local-host-finishing"),
    );
    expect(
      screen.getByTestId("environments-finish-host-finishing"),
    ).not.toBeNull();
    fireEvent.click(
      screen.getByTestId("environments-list-finish-host-finishing"),
    );
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBe(
      "host-finishing",
    );
    expect(spies.setSection).toHaveBeenCalledWith("host");
  });

  it("supports <768px mobile drill-down, preserves state across #6570 promotion handoff, and resets on modal close", () => {
    installPhoneViewport(390);
    harnessState = makeInitialState();
    useEnvironmentsPageStore.getState().openFromSidebar("providers");

    const firstRender = renderWithProviders(<EnvironmentsPage />);

    // Below 768px starts on list without detail pane.
    expect(screen.queryByTestId("environments-detail-pane")).toBeNull();
    fireEvent.change(screen.getByTestId("environments-search-input"), {
      target: { value: "Acme" },
    });
    fireEvent.click(screen.getByTestId("environments-row-team-env-acme"));

    // Drilled into detail with mobile back button.
    expect(screen.getByTestId("environments-detail-pane")).not.toBeNull();
    const backBtn = screen.getByTestId("environments-mobile-back");
    expect(backBtn.textContent).toContain("Environments");

    // #6570 modal->tab promotion marks handoff before unmount: detail, query & returnSection survive.
    useEnvironmentsPageStore.getState().beginHandoff();
    firstRender.unmount();
    const promotedRender = renderWithProviders(<EnvironmentsPage />);

    expect(useEnvironmentsPageStore.getState().handoffPending).toBe(false);
    expect(useEnvironmentsPageStore.getState().returnSection).toBe("providers");
    expect(screen.getByTestId("environments-detail-pane")).not.toBeNull();

    fireEvent.click(screen.getByTestId("environments-mobile-back"));
    expect(screen.queryByTestId("environments-detail-pane")).toBeNull();
    expect(screen.getByTestId("environments-search-input")).toHaveProperty(
      "value",
      "Acme",
    );

    // Normal unmount (modal close or navigating away without handoff) resets transient state.
    promotedRender.unmount();
    expect(useEnvironmentsPageStore.getState().searchQuery).toBe("");
    expect(useEnvironmentsPageStore.getState().selectedEnv).toBeNull();
    expect(useEnvironmentsPageStore.getState().mobileDetailOpen).toBe(false);
    expect(useEnvironmentsPageStore.getState().returnSection).toBeNull();

    renderWithProviders(<EnvironmentsPage />);
    expect(screen.queryByTestId("environments-detail-pane")).toBeNull();
    expect(screen.getByTestId("environments-search-input")).toHaveProperty(
      "value",
      "",
    );
  });
});
