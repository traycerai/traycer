import { observeSandboxSetup } from "@/lib/host/return-watch";
import {
  nextListRead,
  recordSetupRead,
  useSetupAfter,
} from "@/hooks/sandboxes/use-sandbox-setup-held";
import {
  SandboxHeaderActions,
  SandboxHeaderNotices,
} from "@/components/hosts/sandbox-card";
import { SandboxDetailsDrawerHost } from "@/components/hosts/sandbox-details-drawer";
import {
  recordSandboxRowAnswer,
  useSandboxList,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import { recordAnsweredDestroyState } from "@/hooks/sandboxes/record-answered-destroy-state";
import type { QueryClient } from "@tanstack/react-query";
import {
  closeSandboxDetails,
  openSandboxDetails,
  useSandboxDetailsStore,
} from "@/stores/sandboxes/sandbox-details-store";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  EnvironmentConfigurationItem,
  EnvironmentConfigurationItemWriteResponse,
} from "@traycer/protocol/host/environment/configuration-contracts";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import {
  recordNegotiatedHostMethods,
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  configurationItem,
  mountTeamPage,
  poolSource,
  requireTeamEnvironmentAuthnBinding,
  requireTeamHostClient,
  resetTeamPageHarness,
  setTeamEnvironmentCloudOverride,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import userEvent from "@testing-library/user-event";
import { EditorView } from "@uiw/react-codemirror";
import { frozenDestroyAt } from "@/lib/sandboxes/sandbox-balance";
import type { ComponentProps, ReactElement, ReactNode } from "react";
import type {
  SandboxVerbFetchResult,
  SandboxListFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  createFakeSandboxBinding,
  refusal,
  type FakeSandboxBinding,
} from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import {
  offlineSandboxHost,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { SANDBOX_FIRST_BOOT_FAILURE_COPIES } from "@/lib/sandboxes/__tests__/sandbox-first-boot-failure-copies";
import {
  authQueryKeys,
  sandboxMutationKeys,
  sandboxQueryKeys,
} from "@/lib/query-keys";
import { sandboxSetupQueryKeys } from "@/lib/query-keys/sandbox-setup-query-keys";
import type {
  SandboxAutomationResponse,
  SandboxCatalogue,
  SandboxListResponse,
  SandboxSummary,
  UserSandboxCost,
} from "@traycer/protocol/host/sandbox-control";
import type { SandboxSetupBuild } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import type {
  SandboxSetupSettings,
  SandboxSetupTarget,
} from "@/components/sandbox-setup/sandbox-setup-account";
import type { SandboxSetupData } from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import type { SandboxAutomationOpened } from "@/hooks/sandboxes/use-sandbox-automation-open-mutation";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import {
  AUTHENTICATED_USER_FIXTURE_ID,
  createAuthenticatedUserFixture,
} from "@traycer-clients/shared/test-fixtures/authenticated-user";
import type { SandboxSessionReport } from "@/lib/sandboxes/sandbox-row-lines";
import { toast } from "sonner";
import { toastFromAuthError } from "@/lib/auth-error-toast";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useLandingPanelStore } from "@/stores/home/landing-panel-store";
import { useSurfaceHostSelectionStore } from "@/stores/host/surface-host-selection-store";
import {
  agentSessionFixture,
  liveSessionReport,
  sandboxOperationFixture,
  sandboxSummaryFixture,
  terminalSessionFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  formatSandboxDate,
  sandboxRowActionLabel,
  sandboxRowActions,
  type SandboxPageConfiguration,
} from "@/lib/sandboxes/sandbox-row-lines";
import { SANDBOXES_CANT_BE_CREATED } from "@/lib/sandboxes/sandbox-strings";
import { useSandboxShapeMemoryStore } from "@/stores/composer/sandbox-shape-memory-store";
import { ConfigurationSourceContext } from "@/components/settings/environment/configuration-source";
import {
  SettingsModalContent,
  SettingsPanelForSection,
} from "@/components/settings/settings-modal-content";
import { Route as MachineSetupRoute } from "@/routes/settings.machine-setup";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";

const CATALOGUE: SandboxCatalogue = {
  providers: [
    {
      provider: "firecracker",
      os: ["linux"],
      shape: {
        cpuMin: 1,
        cpuMax: 16,
        cpuStep: 1,
        memoryPerCpuMinMb: 1024,
        memoryPerCpuMaxMb: 8192,
        memoryMinMb: 1024,
        memoryMaxMb: 65536,
        memoryStepMb: 512,
        diskMinMb: 10240,
        diskMaxMb: 102400,
        diskDefaultMb: 20480,
      },
      suspendFidelity: "memory",
      stoppedStorage: "snapshot",
      wakeClass: "resume",
      shapes: null,
      dockerInGuest: true,
      creatable: true,
      notCreatableReason: null,
      regions: [
        {
          id: "us-east",
          label: "US East",
          fromPriceMcPerHour: { awakeMc: 120, suspendedMc: 4, stoppedMc: 2 },
          pricing: null,
        },
      ],
    },
  ],
};

/** The provider lists two shapes, so a team can default to the larger. */
const LISTED_CATALOGUE: SandboxCatalogue = {
  providers: CATALOGUE.providers.map((provider) => ({
    ...provider,
    shapes: [
      { cpus: 2, memoryMb: 4096, diskMb: 20_480, default: true },
      { cpus: 4, memoryMb: 8192, diskMb: 40_960, default: false },
    ],
  })),
};

const mocks = vi.hoisted(() => ({
  /**
   * The fakes below stand for reads a row subscribes to (the directory, its
   * host's status). Rows are memoised, so a change reaches a row only as the
   * real reads deliver it: announced, never by re-rendering the page.
   */
  changes: (() => {
    let version = 0;
    const listeners = new Set<() => void>();
    return {
      subscribe: (listener: () => void): (() => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      version: (): number => version,
      announce: (): void => {
        version += 1;
        for (const listener of listeners) listener();
      },
    };
  })(),
  binding: null as FakeSandboxBinding | null,
  fallbackBinding: null as FakeSandboxBinding | null,
  entry: null as HostDirectoryEntry | null,
  sandboxes: [] as readonly SandboxSummary[],
  settingsItems: [] as readonly {
    readonly kind: string;
    readonly status: string;
  }[],
  /** `false` while the list query has not answered. */
  listed: true,
  /** The list read answered with an error. */
  listFailed: false,
  /** The signed-in user read; `null` runs the real read. */
  authUser: null as {
    readonly data: AuthenticatedUser | undefined;
    readonly isPending: boolean;
    readonly isError: boolean;
  } | null,
  realActions: false,
  /** The Automations read and open run through their real hooks and query. */
  realAutomation: false,
  /** The Setup reads run through their real hook and queries. */
  realSetupReads: false,
  configurations: [{ kind: "personal" }] as SandboxPageConfiguration[],
  personalEnvironmentId: null as string | null,
  catalogue: null as SandboxCatalogue | null,
  setupDataByOs: new Map<
    string,
    {
      readonly settings: SandboxSetupSettings;
      readonly builds: readonly SandboxSetupBuild[];
    }
  >(),
  report: { kind: "unknown" } as SandboxSessionReport,
  /** Rows whose report differs from `report`, by sandbox id. */
  reports: new Map<string, SandboxSessionReport>(),
  sessionFailed: false,
  resumePending: false,
  realSessions: false,
  /** How many times the list, and any of its rows, has rendered. */
  renders: { list: 0, rows: 0 },
  costs: null as UserSandboxCost | null,
  /** `GET /api/sandboxes/automation`; `null` while it has not answered. */
  automation: null as SandboxAutomationResponse | null,
  openAutomation: vi.fn<() => Promise<SandboxAutomationOpened>>(),
  openLink: vi.fn<(url: string, kind: string, event: null) => void>(),
  close: vi.fn(),
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => requireTeamHostClient(),
  useHostBinding: () => {
    const authnBinding = requireTeamEnvironmentAuthnBinding();
    const sandboxBinding = mocks.binding ?? mocks.fallbackBinding;
    return {
      ...authnBinding,
      ...(sandboxBinding ?? {}),
      // The list is cached under its `auth`'s identity, so authn members go onto that object.
      auth:
        sandboxBinding === null
          ? { ...authnBinding.auth }
          : Object.assign(sandboxBinding.auth, authnBinding.auth),
    };
  },
}));
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostClient: () => requireTeamHostClient(),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => "user-me",
}));

/** The router's commit boundary: every navigation the page asks for. */
const navigations = vi.hoisted(() => [] as object[]);
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useRouter: () => null,
  useNavigate: () => (options: object) => {
    navigations.push(options);
    return new Promise<void>(() => undefined);
  },
}));
vi.mock(
  "@/hooks/sandboxes/use-sandbox-configurations",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/sandboxes/use-sandbox-configurations")
    >()),
    useSandboxConfigurations: () => ({
      configurations: mocks.configurations,
      teamEnvironmentIds: new Set(
        mocks.configurations.flatMap((configuration) =>
          configuration.kind === "team" && configuration.environmentId !== null
            ? [configuration.environmentId]
            : [],
        ),
      ),
      complete: true,
      personalEnvironmentId: mocks.personalEnvironmentId,
    }),
    useSandboxWakeString: () => null,
  }),
);
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", async (importOriginal) => {
  const original =
    await importOriginal<
      typeof import("@/hooks/sandboxes/use-sandbox-list-query")
    >();
  return {
    ...original,
    useSandboxList: (...args: Parameters<typeof original.useSandboxList>) => {
      const query = original.useSandboxList(...args);
      return mocks.binding === null
        ? {
            ...query,
            data: mocks.listed ? { sandboxes: mocks.sandboxes } : undefined,
            isError: mocks.listFailed,
            isFetching: false,
            refetch: vi.fn(),
          }
        : query;
    },
  };
});
vi.mock("@/hooks/auth/use-auth-user-query", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@/hooks/auth/use-auth-user-query")>();
  return {
    ...original,
    useAuthUser: () => {
      const real = original.useAuthUser();
      return mocks.authUser ?? real;
    },
  };
});
vi.mock("@/hooks/sandboxes/use-sandbox-settings-status", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useSandboxSettingsStatus: () => {
      useSyncExternalStore(mocks.changes.subscribe, mocks.changes.version);
      return { data: { items: mocks.settingsItems } };
    },
  };
});
vi.mock("@/hooks/sandboxes/use-sandbox-costs-query", () => ({
  useSandboxCosts: () => ({ data: mocks.costs }),
}));
vi.mock("@/hooks/sandboxes/use-refresh-sandbox-costs", () => ({
  useRefreshSandboxCosts: () => {
    mocks.renders.list += 1;
  },
}));
vi.mock("@/hooks/sandboxes/use-sandbox-catalogue-query", () => ({
  useSandboxCatalogue: () => ({ data: mocks.catalogue }),
}));
vi.mock(
  "@/hooks/sandbox-setup/use-sandbox-setup-reads",
  async (importOriginal) => {
    const original =
      await importOriginal<
        typeof import("@/hooks/sandbox-setup/use-sandbox-setup-reads")
      >();
    return {
      ...original,
      useSandboxSetupData: (
        target: SandboxSetupTarget | null,
      ): SandboxSetupData => {
        const real = original.useSandboxSetupData(
          mocks.realSetupReads ? target : null,
        );
        if (mocks.realSetupReads) return real;
        if (target === null) return { kind: "unread" };
        const data =
          mocks.setupDataByOs.get(`${target.environmentId}/${target.os}`) ??
          mocks.setupDataByOs.get(target.os);
        return data === undefined
          ? { kind: "idle" }
          : { kind: "active", target, ...data };
      },
      useSandboxSetupDecline: () => ({
        isError: false,
        data: { setup: { enabled: true, turnOnCount: 4 }, declined: false },
      }),
    };
  },
);
// What Settings draws around a section reads the account's computers, which no
// test here stands up.
vi.mock("@/components/settings/environment/environment-pick-upkeep", () => ({
  EnvironmentPickUpkeep: () => null,
}));
vi.mock("@/components/settings/settings-sidebar", () => ({
  SettingsSidebar: () => null,
}));
vi.mock(
  "@/components/settings/personal/personal-page-frame",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/settings/personal/personal-page-frame")
    >()),
    PersonalPageFrame: (props: { readonly children: ReactNode }) =>
      props.children,
  }),
);
vi.mock("@/hooks/host/use-composer-surface-host-pin", () => ({
  useComposerSurfaceHostKey: () => "landing:window-test",
}));
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "laptop",
  useDerivedEffectiveHostId: () => "laptop",
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () =>
    mocks.realSessions ? requireTeamHostClient() : null,
}));
vi.mock("@/hooks/host/use-host-directory-entry", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useHostDirectoryEntry: () => {
      useSyncExternalStore(mocks.changes.subscribe, mocks.changes.version);
      return mocks.entry;
    },
  };
});
vi.mock(
  "@/hooks/sandboxes/use-sandbox-session-report",
  async (importOriginal) => {
    const original =
      await importOriginal<
        typeof import("@/hooks/sandboxes/use-sandbox-session-report")
      >();
    const { useSyncExternalStore } = await import("react");
    return {
      useSandboxSessionReport: () => ({
        report: mocks.report,
        failed: mocks.sessionFailed,
      }),
      useSandboxRowSessionReport: (summary: SandboxSummary) => {
        mocks.renders.rows += 1;
        useSyncExternalStore(mocks.changes.subscribe, mocks.changes.version);
        const real = original.useSandboxRowSessionReport(summary);
        return mocks.realSessions
          ? real
          : {
              report: mocks.reports.get(summary.id) ?? mocks.report,
              failed: mocks.sessionFailed,
              resumePending: mocks.resumePending,
            };
      },
    };
  },
);
vi.mock(
  "@/hooks/sandboxes/use-sandbox-automation-query",
  async (importOriginal) => {
    const original =
      await importOriginal<
        typeof import("@/hooks/sandboxes/use-sandbox-automation-query")
      >();
    return {
      ...original,
      useSandboxAutomation: (environmentId: string | null) => {
        const real = original.useSandboxAutomation(environmentId);
        return mocks.realAutomation ? real : { data: mocks.automation };
      },
      useSandboxTeamPods: (environmentIds: readonly string[]) => {
        const real = original.useSandboxTeamPods(environmentIds);
        return mocks.realAutomation ? real : new Map();
      },
    };
  },
);
vi.mock(
  "@/hooks/sandboxes/use-sandbox-automation-open-mutation",
  async (importOriginal) => {
    const original =
      await importOriginal<
        typeof import("@/hooks/sandboxes/use-sandbox-automation-open-mutation")
      >();
    return {
      ...original,
      useSandboxAutomationOpen: (feedback: "toast" | "inline") => {
        const real = original.useSandboxAutomationOpen(feedback);
        return mocks.realAutomation
          ? real
          : {
              mutateAsync: mocks.openAutomation,
              mutate: vi.fn(),
              isPending: false,
              isError: false,
              reset: vi.fn(),
            };
      },
    };
  },
);

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({ signInUrl: "https://platform.example.dev/sign-in" }),
  useRunnerHostOrNull: () => ({
    signInUrl: "https://platform.example.dev/sign-in",
  }),
}));
vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => mocks.openLink,
}));
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({
    close: mocks.close,
    openSettings: vi.fn(),
  }),
}));
vi.mock("@/components/composer/use-staged-sandbox-send", () => ({
  useStagedSandboxRunner: () => vi.fn(),
  startStagedTerminal: vi.fn(),
}));
vi.mock("@/lib/host/fleet-refresh", () => ({ requestFleetRefresh: vi.fn() }));
vi.mock("@/lib/auth-error-toast", () => ({ toastFromAuthError: vi.fn() }));

// The actions have their own verbs and dialogs; the page's contract is which
// primary action each row offers, so the stub renders the model's own pick.
vi.mock(
  "@/components/settings/panels/sandbox-row-actions",
  async (importOriginal) => {
    const original =
      await importOriginal<
        typeof import("@/components/settings/panels/sandbox-row-actions")
      >();
    return {
      ...original,
      SandboxRowActions: (
        props: ComponentProps<typeof original.SandboxRowActions>,
      ) => {
        if (mocks.realActions) return <original.SandboxRowActions {...props} />;
        const { primary } = sandboxRowActions(props);
        return props.children(
          <span data-testid="row-primary">
            {primary === null ? "" : sandboxRowActionLabel(primary)}
          </span>,
        );
      },
    };
  },
);

import { SandboxesSettingsPanel } from "@/components/settings/panels/sandboxes-settings-panel";
import { useSandboxDefaultsLookup } from "@/hooks/sandboxes/use-sandbox-defaults";
import { resetSandboxesPage } from "@/stores/sandboxes/sandboxes-page-store";
import {
  __resetTabNavigationControllerForTesting,
  tabNavigationController,
} from "@/lib/tab-navigation";
import {
  __resetTabSyncCoordinatorForTesting,
  installTabSyncCoordinator,
} from "@/lib/tab-sync/tab-sync-coordinator";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { browserLandingDraftKey } from "@/stores/home/__tests__/browser-draft-storage.fixture";
import { SandboxSetupOffer } from "@/components/sandbox-setup/sandbox-setup-offer";
import { tabItemId } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";
import type { TabRef } from "@/stores/tabs/types";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  readStagedSandbox,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import { landingDraftOwnSurfaceKey } from "@/stores/host/surface-host-selection-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
import { sandboxSettingsRowAnchor } from "@/stores/sandboxes/sandboxes-page-store";
import { SANDBOXES } from "@/components/settings/environment/sandboxes-page.definitions";

const SETTINGS_REF: TabRef = { kind: "settings", id: "settings" };

/** A window whose tab strip holds Settings as its selected tab. */
async function withSettingsTabSelected(): Promise<void> {
  navigations.length = 0;
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  __resetTabSyncCoordinatorForTesting();
  __resetTabNavigationControllerForTesting();
  useTabsStore.setState({
    version: 2,
    items: [{ kind: "tab", id: tabItemId(SETTINGS_REF), ref: SETTINGS_REF }],
    activeItemId: tabItemId(SETTINGS_REF),
    stripOrder: [SETTINGS_REF],
    systemTabs: {
      history: null,
      settings: {
        id: "settings",
        kind: "settings",
        name: "Settings",
        lastPath: "/settings/sandboxes",
      },
    },
  });
  installTabSyncCoordinator({ readyPromise: Promise.resolve() });
  await Promise.resolve();
  await Promise.resolve();
}

function holdListClock(): void {
  const now = vi.spyOn(Date, "now").mockReturnValue(1_791_000_020_000);
  onTestFinished(() => {
    now.mockRestore();
  });
}

function expectTiedListOutcome(
  client: QueryClient,
  queryKey: readonly unknown[],
  status: "success" | "error",
): void {
  const state = client.getQueryState(queryKey);
  expect(state?.status).toBe(status);
  expect(state?.errorUpdatedAt).toBe(state?.dataUpdatedAt);
}

// Destroy updates host records before the list row. The registry query
// prefix also matches the list, so check the outcome between writes.
async function recordSiblingDestroy(
  client: QueryClient,
  queryKey: readonly unknown[],
  destroyed: SandboxSummary,
  expectHeld: () => void,
): Promise<void> {
  act(() => recordAnsweredDestroyState(client, null, destroyed, () => true));
  expectTiedListOutcome(client, queryKey, "error");
  expectHeld();
  await act(() =>
    recordSandboxRowAnswer(client, queryKey, destroyed, () => true),
  );
  expectTiedListOutcome(client, queryKey, "error");
}

function row(id: string, overrides: Partial<SandboxSummary>): SandboxSummary {
  return sandboxSummaryFixture({
    id,
    hostId: `host-${id}`,
    displayName: id,
    ...overrides,
  });
}

const PERSONAL_ENV = "env-personal";
const TEAM_ENV = "env-acme";
const setupRepository = { owner: "acme", repo: "api" };
const setupSettings: SandboxSetupSettings = {
  setup: { enabled: true, turnOnCount: 4 },
  canEdit: true,
  waiting: [],
  approved: null,
  running: null,
  history: [],
};

function descriptor(
  environmentId: string,
  ownerKind: "user" | "organization",
  ownerId: string,
  effectiveRole: "owner" | "admin" | "editor" | "viewer",
): EnvironmentDescriptorV11 {
  return {
    environmentId,
    ownerKind,
    ownerId,
    roomId: `room-${environmentId}`,
    label: ownerId,
    effectiveRole,
    kind: ownerKind === "user" ? "personal" : "team",
    hostCount: 0,
    providerHandle: `handle-${environmentId}`,
  };
}

/** What the host answers for the account's environments, item rows and rosters. */
const host = {
  status: vi.fn(() => new Promise<never>(() => undefined)),
  environments: [] as EnvironmentDescriptorV11[],
  items: {} as Record<string, EnvironmentConfigurationItem[]>,
  members: [] as Array<{
    readonly userId: string;
    readonly displayName: string | null;
    readonly effectiveRole: "admin" | "editor" | "viewer";
    readonly inviteState: "accepted" | "pending";
  }>,
  put: null as
    | null
    | (() =>
        | EnvironmentConfigurationItemWriteResponse
        | Promise<EnvironmentConfigurationItemWriteResponse>),
};
let harness: TeamPageHarness | null = null;

const SANDBOX_DEFAULTS_VALUE = {
  os: "linux",
  cpus: 4,
  memoryMb: 8192,
  diskMb: 40_960,
  idleMinutes: 45,
  restingMinutes: null,
};

function defaultsItem(
  value: EnvironmentConfigurationItem["value"],
  revision: number,
): EnvironmentConfigurationItem {
  return configurationItem({
    kind: "sandbox_defaults",
    key: "sandbox",
    value,
    revision,
  });
}

function hostPage(): TeamPageHarness {
  harness = mountTeamPage(poolSource("owner"), {
    "host.status": host.status,
    "environment.list": () => ({ environments: host.environments }),
    "environment.configuration.items": (params) => ({
      items: host.items[params.environmentId] ?? [],
    }),
    "environment.members": () => ({
      members: host.members.map((member) => ({
        ...member,
        avatarUrl: null,
        linkedPlan: false,
        invitedAddress: null,
        email: null,
      })),
      nextCursor: null,
      legacyRoleNoticeSeenAt: null,
      legacyMembers: [],
    }),
    "environment.configuration.items.put": () =>
      host.put === null ? { outcome: "saved", revision: 1 } : host.put(),
  });
  return harness;
}

/** `rerender` first announces what the test changed in the fakes. */
function renderUi(ui: ReactElement) {
  const page = harness ?? hostPage();
  const view = render(ui, { wrapper: page.Wrapper });
  return {
    ...view,
    rerender: (next: ReactElement): void => {
      act(() => mocks.changes.announce());
      view.rerender(next);
    },
  };
}

function renderPanel(sandboxes: readonly SandboxSummary[]): void {
  mocks.sandboxes = sandboxes;
  renderUi(<SandboxesSettingsPanel />);
}

// Like the host options, keep rendering the last listed row on a failed refresh.
function ConnectedOverview() {
  const summary = useSandboxList(false).data?.sandboxes[0];
  if (!summary) return null;
  const sandbox = {
    summary,
    state: summary.state,
    registryState: summary.state,
    frozen: summary.frozen,
    ownerKind: "user" as const,
    teamOwned: false,
  };
  return (
    <>
      <SandboxHeaderNotices sandbox={sandbox} teamName={null} />
      <SandboxHeaderActions
        sandbox={sandbox}
        hostName={summary.displayName}
        onDestroyed={null}
        renderActions={null}
      />
    </>
  );
}

function rowOf(id: string): HTMLElement {
  const found = screen
    .getAllByTestId("sandboxes-row")
    .find((candidate) => candidate.getAttribute("data-sandbox-row") === id);
  if (found === undefined) throw new Error(`no row ${id}`);
  return found;
}

function names(): string[] {
  return screen
    .queryAllByTestId("sandboxes-row-name")
    .map((node) => node.textContent);
}

function tab(name: string | RegExp): HTMLElement {
  return screen.getByRole("tab", { name });
}

/** Radix selects a tab on the press. */
function openTab(name: "Setup" | "Defaults" | RegExp): void {
  fireEvent.mouseDown(tab(name), { button: 0 });
}

const LIST_TAB = /^Your sandboxes/;

function segment(name: "All" | "Awake" | "Asleep"): HTMLElement {
  return within(screen.getByRole("group", { name: "Show" })).getByRole(
    "button",
    { name: new RegExp(`^${name}`) },
  );
}

function segmentCounts(): string[] {
  return within(screen.getByRole("group", { name: "Show" }))
    .getAllByRole("button")
    .map((button) => button.textContent);
}

function tabCount(): string {
  return screen.getByTestId("sandboxes-tab-count").textContent;
}

function strip(): HTMLElement {
  return screen.getByRole("region", { name: "Right now" });
}

/** The figure the strip shows under `label`, with its unit. */
function figure(label: string): string {
  const value = within(strip()).getByText(label).nextElementSibling;
  if (value === null) throw new Error(`no figure for ${label}`);
  return value.textContent;
}

function searchFor(value: string): void {
  fireEvent.change(screen.getByTestId("sandboxes-search"), {
    target: { value },
  });
}

/** The retired route's real guard in front of the page it redirects to. */
function machineSetupRouter(initialEntry: string) {
  const rootRoute = createRootRoute();
  return createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/settings/sandboxes",
      }),
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/settings/machine-setup",
        beforeLoad: MachineSetupRoute.options.beforeLoad as (args: {
          preload: boolean;
        }) => void,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: [initialEntry] }),
  });
}

describe("<SandboxesSettingsPanel />", () => {
  beforeEach(() => {
    useSetupAfter.setState(new Map(), true);
    mocks.binding = null;
    mocks.fallbackBinding = createFakeSandboxBinding();
    mocks.entry = null;
    resetNegotiatedManifests();
    recordNegotiatedHostMethods("auto-host", ["terminal.plain.create"]);
    useAuthStore.setState({ status: "signed-out", contextMetadata: null });
    mocks.sandboxes = [];
    mocks.settingsItems = [];
    mocks.listed = true;
    mocks.listFailed = false;
    mocks.authUser = null;
    mocks.realActions = false;
    mocks.configurations = [{ kind: "personal" }];
    mocks.personalEnvironmentId = null;
    mocks.catalogue = null;
    mocks.setupDataByOs.clear();
    mocks.realSetupReads = false;
    mocks.report = { kind: "unknown" };
    mocks.reports.clear();
    useSettingsSearchStore.setState({ pendingReveal: null });
    mocks.sessionFailed = false;
    mocks.resumePending = false;
    mocks.realSessions = false;
    mocks.renders = { list: 0, rows: 0 };
    host.status.mockClear();
    mocks.costs = null;
    mocks.automation = null;
    mocks.realAutomation = false;
    mocks.openAutomation.mockReset();
    mocks.openLink.mockReset();
    mocks.close.mockReset();
    useLandingPanelStore.getState().resetForTests();
    useSurfaceHostSelectionStore.setState({ selections: {} });
    host.environments = [descriptor(PERSONAL_ENV, "user", "u1", "owner")];
    host.items = {};
    host.members = [];
    host.put = null;
    harness = null;
    resetSandboxesPage();
    useSettingsEnvironmentPickStore.setState({
      pick: null,
      defaultPick: PERSONAL_PICK,
    });
    useSandboxShapeMemoryStore.setState({
      byHost: {},
      lastConfigurationByHost: {},
    });
  });

  it("shows each default as an ellipsis while the catalogue has not answered", () => {
    renderPanel([]);
    openTab("Defaults");
    expect(screen.getByTestId("sandboxes-defaults-size").textContent).toBe("…");
    expect(screen.getByTestId("sandboxes-defaults-idle").textContent).toBe("…");
    expect(screen.getByTestId("sandboxes-defaults-resting").textContent).toBe(
      "…",
    );
    expect(
      screen.getByText("Cloud machines your agents and shells run on."),
    ).toBeTruthy();
  });

  it("says sandboxes can't be created once the catalogue answers with no shape", async () => {
    mocks.catalogue = { providers: [] };
    host.environments = [descriptor(PERSONAL_ENV, "user", "u1", "viewer")];
    renderPanel([]);
    openTab("Defaults");
    await waitFor(() => {
      expect(screen.getByTestId("sandboxes-defaults-size").textContent).toBe(
        SANDBOXES_CANT_BE_CREATED,
      );
    });
    expect(screen.getByTestId("sandboxes-defaults-idle").textContent).toBe("…");
    expect(screen.getByTestId("sandboxes-defaults-resting").textContent).toBe(
      "…",
    );
  });

  describe("the defaults card", () => {
    const TEAM = {
      kind: "team",
      teamId: "team-1",
      teamName: "Acme",
      environmentId: TEAM_ENV,
    } as const;

    function viewTeamAs(
      role: "owner" | "admin" | "editor" | "viewer",
      remembered: { cpus: number; memoryMb: number; idleMinutes: number },
    ): void {
      mocks.catalogue = LISTED_CATALOGUE;
      mocks.configurations = [{ kind: "personal" }, TEAM];
      host.environments = [
        descriptor(PERSONAL_ENV, "user", "u1", "owner"),
        descriptor(TEAM_ENV, "organization", "team-1", role),
      ];
      host.items = { [TEAM_ENV]: [defaultsItem(SANDBOX_DEFAULTS_VALUE, 3)] };
      useSettingsEnvironmentPickStore.setState({
        pick: { kind: "team", environmentId: TEAM_ENV },
      });
      useSandboxShapeMemoryStore.getState().remember("laptop", "team-1", {
        os: "linux",
        cpus: remembered.cpus,
        memoryMb: remembered.memoryMb,
        diskMb: null,
        region: "us-east",
        idleMinutes: remembered.idleMinutes,
        destroyAfterRestingMinutes: 120,
      });
    }

    it("shows every member the team's item, whatever each remembered from their own gear", async () => {
      const seen: string[] = [];
      for (const remembered of [
        { cpus: 8, memoryMb: 16_384, idleMinutes: 90 },
        { cpus: 1, memoryMb: 1024, idleMinutes: 5 },
      ]) {
        resetTeamPageHarness();
        harness = null;
        viewTeamAs("viewer", remembered);
        renderPanel([]);
        openTab("Defaults");
        await waitFor(() => {
          expect(
            screen.getByTestId("sandboxes-defaults-summary").textContent,
          ).toContain("4 vCPU");
        });
        seen.push(screen.getByTestId("sandboxes-defaults-summary").textContent);
        cleanup();
      }

      expect(seen[0]).toBe(seen[1]);
      expect(seen[0]).toContain("Linux · 4 vCPU · 8 GBfrom $0.12/h");
      expect(seen[0]).toContain("Suspend when idle for45 minutes");
      expect(seen[0]).toContain("Destroy when asleep fornever");
    });

    it("shows the spec's defaults when the configuration has no item", async () => {
      mocks.catalogue = CATALOGUE;
      host.environments = [descriptor(PERSONAL_ENV, "user", "u1", "viewer")];
      useSandboxShapeMemoryStore.getState().remember("laptop", "personal", {
        os: "linux",
        cpus: 4,
        memoryMb: 8192,
        diskMb: null,
        region: "us-east",
        idleMinutes: 45,
        destroyAfterRestingMinutes: null,
      });
      renderPanel([]);
      openTab("Defaults");

      await waitFor(() => {
        expect(
          screen.getByTestId("sandboxes-defaults-summary").textContent,
        ).toContain("Linux · 2 vCPU · 4 GB");
      });
      expect(screen.getByTestId("sandboxes-defaults-size").textContent).toBe(
        "Linux · 2 vCPU · 4 GBfrom $0.12/h",
      );
      expect(screen.getByTestId("sandboxes-defaults-idle").textContent).toBe(
        "10 minutes",
      );
      expect(screen.getByTestId("sandboxes-defaults-resting").textContent).toBe(
        "7 days",
      );
    });

    it("shows Personal defaults and Save on arrival", async () => {
      mocks.catalogue = CATALOGUE;
      host.environments = [descriptor(PERSONAL_ENV, "user", "u1", "owner")];
      renderPanel([]);
      openTab("Defaults");

      expect(await screen.findByTestId("sandboxes-defaults-form")).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "Save defaults" }),
      ).toBeTruthy();
      expect(
        screen.getByRole("textbox", { name: "Suspend when idle for" }),
      ).toHaveProperty("value", "10");
      expect(
        screen.getByRole("textbox", { name: "Destroy when asleep for" }),
      ).toHaveProperty("value", "7");
      const size = screen.getByRole("combobox", { name: "Size" });
      expect(size.textContent).toBe("Linux · 2 vCPU · 4 GBfrom $0.12/h");
      expect(screen.queryByTestId("sandboxes-defaults-editors")).toBeNull();
      expect(
        screen.getByText("Used when a new Personal sandbox starts."),
      ).toBeTruthy();
      expect(
        screen.getByText("Existing sandboxes keep their own settings."),
      ).toBeTruthy();
      fireEvent.click(size);
      expect(
        within(screen.getByRole("group", { name: "Linux" })).getByRole(
          "option",
          { name: /2 vCPU · 4 GB/ },
        ).textContent,
      ).toBe("2 vCPU · 4 GBfrom $0.12/h");
    });

    it("shows a team's default form without repeating the environment", async () => {
      viewTeamAs("editor", { cpus: 8, memoryMb: 16_384, idleMinutes: 90 });
      renderPanel([]);
      openTab("Defaults");

      expect(
        await screen.findByTestId("sandboxes-defaults-idle-input"),
      ).toHaveProperty("value", "45");
      expect(
        screen.getByTestId("sandboxes-defaults-form").textContent,
      ).not.toContain("Acme");
      expect(
        screen.getByText("Used when a new Acme sandbox starts."),
      ).toBeTruthy();
      const size = screen.getByRole("combobox", { name: "Size" });
      expect(size.textContent).toBe("Linux · 4 vCPU · 8 GBfrom $0.12/h");
      fireEvent.click(size);
      expect(
        screen.getByRole("option", { name: /2 vCPU · 4 GB/ }).textContent,
      ).toBe("2 vCPU · 4 GB20 GB disk$0.12/h");
      expect(
        screen.getByRole("option", { name: /4 vCPU · 8 GB/ }).textContent,
      ).toBe("4 vCPU · 8 GB40 GB diskfrom $0.12/h");
    });

    it("gives a viewer the item read-only, naming who can change it", async () => {
      viewTeamAs("viewer", { cpus: 8, memoryMb: 16_384, idleMinutes: 90 });
      host.members = [
        {
          userId: "u-1",
          displayName: "Ada",
          effectiveRole: "admin",
          inviteState: "accepted",
        },
        {
          userId: "u-2",
          displayName: "Bo",
          effectiveRole: "editor",
          inviteState: "accepted",
        },
        {
          userId: "u-3",
          displayName: "Cy",
          effectiveRole: "viewer",
          inviteState: "accepted",
        },
        {
          userId: "u-4",
          displayName: "Di",
          effectiveRole: "editor",
          inviteState: "pending",
        },
      ];
      renderPanel([]);
      openTab("Defaults");

      expect(
        await screen.findByText("Ada, Bo can change defaults."),
      ).toBeTruthy();
      expect(screen.getByRole("button", { name: "Members" })).toBeTruthy();
      expect(screen.queryByText(/Cy|Di/u)).toBeNull();
      expect(screen.queryByTestId("sandboxes-defaults-form")).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Save defaults" }),
      ).toBeNull();
    });

    it("gives an editor the form on the item's values, saving it at the read revision", async () => {
      viewTeamAs("editor", { cpus: 8, memoryMb: 16_384, idleMinutes: 90 });
      renderPanel([]);
      openTab("Defaults");

      const idle = await screen.findByTestId("sandboxes-defaults-idle-input");
      expect(
        screen.getByRole("button", { name: "Save defaults" }),
      ).toBeDefined();
      expect(idle).toHaveProperty("value", "45");
      expect(
        screen.getByRole("combobox", { name: "Size" }).textContent,
      ).toContain("4 vCPU");
      fireEvent.change(idle, { target: { value: "2" } });
      fireEvent.click(screen.getByRole("button", { name: "Save defaults" }));

      await waitFor(() => {
        expect(
          harness?.paramsOf("environment.configuration.items.put"),
        ).toEqual([
          {
            environmentId: TEAM_ENV,
            kind: "sandbox_defaults",
            key: "sandbox",
            os: null,
            value: { ...SANDBOX_DEFAULTS_VALUE, idleMinutes: 2 },
            revision: 3,
            from: null,
          },
        ]);
      });
    });

    it("keeps the save's label and shows the working dots while it is in flight", async () => {
      viewTeamAs("editor", { cpus: 8, memoryMb: 16_384, idleMinutes: 90 });
      let finish: (
        response: EnvironmentConfigurationItemWriteResponse,
      ) => void = () => undefined;
      host.put = () =>
        new Promise((resolve) => {
          finish = resolve;
        });
      renderPanel([]);
      openTab("Defaults");

      const idle = await screen.findByTestId("sandboxes-defaults-idle-input");
      fireEvent.change(idle, { target: { value: "2" } });
      fireEvent.click(screen.getByRole("button", { name: "Save defaults" }));

      const saving = await screen.findByTestId("sandboxes-defaults-saving");
      const save = screen.getByTestId("sandboxes-defaults-save");
      expect(save.contains(saving)).toBe(true);
      expect(screen.getByRole("button", { name: "Save defaults" })).toBe(save);
      expect(save).toHaveProperty("disabled", true);

      act(() => {
        finish({ outcome: "saved", revision: 4 });
      });
      await waitFor(() => {
        expect(screen.queryByTestId("sandboxes-defaults-saving")).toBeNull();
      });
    });

    it("refuses an idle period under 2 minutes without writing", async () => {
      viewTeamAs("editor", { cpus: 8, memoryMb: 16_384, idleMinutes: 90 });
      renderPanel([]);
      openTab("Defaults");

      const idle = await screen.findByTestId("sandboxes-defaults-idle-input");
      fireEvent.change(idle, { target: { value: "1" } });

      expect(screen.getByRole("alert").textContent).toBe("At least 2 minutes.");
      expect(
        screen.getByRole("textbox", {
          name: "Suspend when idle for",
          description: "At least 2 minutes.",
        }),
      ).toBe(idle);
      expect(idle.getAttribute("aria-invalid")).toBe("true");
      const save = screen.getByRole("button", { name: "Save defaults" });
      expect(save).toHaveProperty("disabled", true);

      // A refused submit, then an accepted one: only the second is written.
      fireEvent.submit(screen.getByTestId("sandboxes-defaults-form"));
      fireEvent.change(idle, { target: { value: "3" } });
      fireEvent.click(save);
      await waitFor(() => {
        expect(
          harness?.paramsOf("environment.configuration.items.put"),
        ).toMatchObject([{ value: { idleMinutes: 3 } }]);
      });
    });

    it("refuses an empty or unwhole resting number at its field, then saves the typed one", async () => {
      viewTeamAs("editor", { cpus: 8, memoryMb: 16_384, idleMinutes: 90 });
      renderPanel([]);
      openTab("Defaults");

      const resting = await screen.findByTestId(
        "sandboxes-defaults-resting-input",
      );
      fireEvent.click(
        screen.getByRole("combobox", { name: "Destroy when asleep for unit" }),
      );
      fireEvent.click(screen.getByRole("option", { name: "days" }));

      const refusal = "Enter a whole number.";
      const save = screen.getByRole("button", { name: "Save defaults" });
      expect(resting).toHaveProperty("value", "");
      expect(screen.getByRole("alert").textContent).toBe(refusal);
      expect(save).toHaveProperty("disabled", true);
      fireEvent.change(resting, { target: { value: "1.5" } });

      expect(
        screen.getByRole("textbox", {
          name: "Destroy when asleep for",
          description: refusal,
        }),
      ).toBe(resting);
      expect(resting.getAttribute("aria-invalid")).toBe("true");
      expect(save).toHaveProperty("disabled", true);

      fireEvent.change(resting, { target: { value: "3" } });
      fireEvent.click(save);
      await waitFor(() => {
        expect(
          harness?.paramsOf("environment.configuration.items.put"),
        ).toMatchObject([{ value: { restingMinutes: 4_320 } }]);
      });
    });

    it("says another member changed the defaults when the save conflicts, after the reread", async () => {
      viewTeamAs("editor", { cpus: 8, memoryMb: 16_384, idleMinutes: 90 });
      host.put = () => {
        host.items[TEAM_ENV] = [
          defaultsItem({ ...SANDBOX_DEFAULTS_VALUE, idleMinutes: 10 }, 4),
        ];
        return {
          outcome: "conflict",
          current: { revision: 4, changedBy: "Grace", changedAt: 2 },
        };
      };
      renderPanel([]);
      openTab("Defaults");

      const idle = await screen.findByTestId("sandboxes-defaults-idle-input");
      fireEvent.change(idle, { target: { value: "2" } });
      fireEvent.click(screen.getByRole("button", { name: "Save defaults" }));

      expect(await screen.findByText(/Changed by Grace/)).toBeTruthy();
      await waitFor(() => {
        expect(
          screen.getByTestId("sandboxes-defaults-idle-input"),
        ).toHaveProperty("value", "10");
      });
      expect(screen.getByText(/Changed by Grace/)).toBeTruthy();
    });

    it("switches the open defaults editor to the selected configuration", async () => {
      viewTeamAs("editor", { cpus: 8, memoryMb: 16_384, idleMinutes: 90 });
      const personal = {
        ...SANDBOX_DEFAULTS_VALUE,
        idleMinutes: 90,
        restingMinutes: 60,
      };
      host.items[PERSONAL_ENV] = [defaultsItem(personal, 3)];
      mocks.sandboxes = [];
      // A composer keeps every configuration's defaults read, so a switch
      // finds the other one's already answered.
      function ComposerDefaultsReader(): null {
        useSandboxDefaultsLookup(true);
        return null;
      }
      renderUi(
        <>
          <SandboxesSettingsPanel />
          <ComposerDefaultsReader />
        </>,
      );
      openTab("Defaults");

      expect(
        await screen.findByRole("button", { name: "Save defaults" }),
      ).toBeTruthy();
      expect(
        await screen.findByTestId("sandboxes-defaults-idle-input"),
      ).toHaveProperty("value", "45");
      act(() => {
        useSettingsEnvironmentPickStore.setState({ pick: PERSONAL_PICK });
      });

      expect(await screen.findByTestId("sandboxes-defaults-form")).toBeTruthy();
      await waitFor(() => {
        expect(
          screen.getByTestId("sandboxes-defaults-idle-input"),
        ).toHaveProperty("value", "90");
      });
      fireEvent.change(screen.getByTestId("sandboxes-defaults-idle-input"), {
        target: { value: "91" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Save defaults" }));

      await waitFor(() => {
        expect(
          harness?.paramsOf("environment.configuration.items.put"),
        ).toEqual([
          {
            environmentId: PERSONAL_ENV,
            kind: "sandbox_defaults",
            key: "sandbox",
            os: null,
            value: { ...personal, idleMinutes: 91 },
            revision: 3,
            from: null,
          },
        ]);
      });
    });

    it("keeps a configuration's save outcome to that configuration", async () => {
      viewTeamAs("editor", { cpus: 8, memoryMb: 16_384, idleMinutes: 90 });
      host.put = () => ({
        outcome: "conflict",
        current: { revision: 4, changedBy: "Grace", changedAt: 2 },
      });
      renderPanel([]);
      openTab("Defaults");

      const idle = await screen.findByTestId("sandboxes-defaults-idle-input");
      fireEvent.change(idle, { target: { value: "2" } });
      fireEvent.click(screen.getByRole("button", { name: "Save defaults" }));
      expect(await screen.findByText(/Changed by Grace/)).toBeTruthy();
      act(() => {
        useSettingsEnvironmentPickStore.setState({ pick: PERSONAL_PICK });
      });

      expect(
        await screen.findByText("Used when a new Personal sandbox starts."),
      ).toBeTruthy();
      expect(screen.queryByText(/Changed by Grace/)).toBeNull();
    });
  });
  afterEach(() => {
    cleanup();
    resetNegotiatedManifests();
    useAuthStore.setState({ status: "signed-out", contextMetadata: null });
    resetTeamPageHarness();
  });

  it("renders one row per state with its badge and primary action", () => {
    mocks.personalEnvironmentId = PERSONAL_ENV;
    renderPanel([
      row("awake-1", { state: "awake" }),
      row("suspended-1", { state: "suspended" }),
      row("stopped-1", { state: "stopped" }),
      row("frozen-1", {
        state: "suspended",
        frozen: true,
        frozenAt: 1,
        environmentId: PERSONAL_ENV,
      }),
      row("failed-1", { state: "failed", failureCode: "boom" }),
    ]);

    const expected: Record<string, [string, string]> = {
      "awake-1": ["Awake", "Suspend"],
      "suspended-1": ["Suspended", "Resume"],
      "stopped-1": ["Stopped", "Start"],
      "frozen-1": ["Suspended", "Add credits ↗"],
      "failed-1": ["Failed", "Retry"],
    };
    for (const [id, [badge, primary]] of Object.entries(expected)) {
      const element = rowOf(id);
      expect(
        within(element).getByTestId("sandboxes-row-state").textContent,
      ).toBe(badge);
      expect(within(element).getByTestId("row-primary").textContent).toBe(
        primary,
      );
      if (id === "frozen-1") {
        expect(within(element).getByText("Out of credits")).toBeDefined();
      }
    }
  });

  it.each(["stopping", "starting"] as const)(
    "shows an updating %s automation badge",
    (state) => {
      const id = `updating-${state}`;
      renderPanel([row(id, { kind: "automation", state, updating: true })]);

      const element = within(rowOf(id)).getByTestId("sandboxes-row-state");
      expect(element.textContent).toBe("Updating");
      expect(element.getAttribute("data-variant")).toBe("info");
    },
  );

  it("keeps the stopping state word and badge when an automation is not updating", () => {
    renderPanel([
      row("stopping-automation", {
        kind: "automation",
        state: "stopping",
        updating: false,
      }),
    ]);

    const badge = within(rowOf("stopping-automation")).getByTestId(
      "sandboxes-row-state",
    );
    expect(badge.textContent).toBe("Stopping");
    expect(badge.getAttribute("data-variant")).toBe("muted");
  });

  it("offers no Add credits on a frozen row whose owner is not known", () => {
    renderPanel([
      row("frozen-unknown", {
        state: "suspended",
        frozen: true,
        frozenAt: 1,
        environmentId: null,
      }),
    ]);

    const element = rowOf("frozen-unknown");
    expect(within(element).getByTestId("row-primary").textContent).toBe(
      "Resume",
    );
    expect(within(element).queryByText("Add credits ↗")).toBeNull();
  });

  it("holds setup across Settings, Details and overview after a connected list refresh fails", async () => {
    await expectConnectedRefresh(false);
  });

  it("holds failed settings on a connected list refresh error without a setup guard", async () => {
    await expectConnectedRefresh(true);
  });

  // The list keeps equal rows as one object, so the memoized row sees the same
  // summary before, during and after the failed refresh: only the list-failed
  // primitive can hide and then restore its setup details.
  async function expectConnectedRefresh(guestConfigured: boolean) {
    holdListClock();
    const original = row("connected", {
      state: "awake",
      phase: "ready",
      guestConfigured,
    });
    // Another sandbox on the account, whose lifecycle answer rewrites the list.
    const sibling = row("sibling", { state: "suspended" });
    const starting = {
      ...sibling,
      state: "starting" as const,
      lastTransitionAt: sibling.lastTransitionAt + 1,
    };
    const destroyed = {
      ...starting,
      state: "destroyed" as const,
      lastTransitionAt: starting.lastTransitionAt + 1,
    };
    mocks.realActions = true;
    mocks.report = liveSessionReport({ agents: [], terminals: [] }, false);
    mocks.entry = sandboxHostEntry(original.hostId, null);
    observeSandboxSetup([mocks.entry], new Set());
    recordNegotiatedHostManifest(original.hostId, {
      "host.sandbox.repairGuestConfiguration": {
        major: 1,
        minor: guestConfigured ? 1 : 0,
      },
    });
    mocks.settingsItems = [{ kind: "setup_script", status: "failed" }];
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    Object.assign(binding.auth, {
      getSandboxCost: () => Promise.resolve(refusal(404, "sandbox_not_found")),
    });
    const reads = binding.auth.listSandboxes;
    const { queryClient } = hostPage();
    const userId = AUTHENTICATED_USER_FIXTURE_ID;
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId, username: "viewer" },
    });
    const queryKey = sandboxQueryKeys.list(binding.auth, userId);
    // Match the app's freshness window when the repair button mounts.
    queryClient.setQueryDefaults(queryKey, { staleTime: 60_000 });
    reads
      .mockResolvedValueOnce({
        kind: "ok",
        response: { sandboxes: [original, sibling] },
      })
      .mockResolvedValueOnce(refusal(503, "provider-error"))
      .mockResolvedValueOnce({
        kind: "ok",
        response: { sandboxes: [original] },
      });
    const cached = () =>
      queryClient.getQueryData<SandboxListResponse>(queryKey)?.sandboxes[0];
    const refresh = () =>
      act(() => queryClient.invalidateQueries({ queryKey }));

    openSandboxDetails(original.id);
    onTestFinished(closeSandboxDetails);
    renderUi(
      <>
        <SandboxesSettingsPanel />
        <SandboxDetailsDrawerHost />
        <ConnectedOverview />
      </>,
    );

    function expectSetupVisible() {
      expect(rowOf(original.id).textContent).toContain("SBX-0520");
      expect(
        screen.getByTestId("sandbox-details-settings-delivery").textContent,
      ).toContain("SBX-0520");
      if (guestConfigured) {
        expect(screen.getByTestId("sandbox-row-retry-applying")).toBeTruthy();
        expect(
          screen.queryByTestId("sandbox-card-guest-config-failure"),
        ).toBeNull();
        expect(screen.queryByTestId("sandbox-card-repair")).toBeNull();
        return;
      }
      expect(screen.getByTestId("sandbox-row-repair-setup")).toBeTruthy();
      expect(
        screen.getByTestId("sandbox-details-status").textContent,
      ).toContain("didn't apply");
      expect(
        screen.getByTestId("sandbox-card-guest-config-failure"),
      ).toBeTruthy();
      expect(screen.getByTestId("sandbox-card-repair")).toBeTruthy();
    }

    function expectSetupHeld() {
      const settings = rowOf(original.id);
      expect(settings.textContent).not.toMatch(
        /didn't apply|SBX-0520|Repair setup|Retry applying/,
      );
      expect(within(settings).getByTestId("sandbox-row-suspend")).toBeTruthy();
      expect(
        within(settings).getByTestId("sandboxes-row-state").textContent,
      ).toBe("Awake");
      const drawer = screen.getByTestId("sandbox-details-drawer");
      expect(drawer.textContent).not.toMatch(
        /didn't apply|SBX-0520|Repair setup/,
      );
      expect(
        screen.queryByTestId("sandbox-details-settings-delivery"),
      ).toBeNull();
      expect(
        screen.getByTestId("sandbox-details-status").textContent,
      ).toContain("Awake");
      expect([
        screen.queryByTestId("sandbox-card-guest-config-failure") !== null,
        screen.queryByTestId("sandbox-card-repair") !== null,
      ]).toEqual([false, false]);
      expect(screen.getByTestId("sandbox-card-suspend")).toBeTruthy();
    }

    await waitFor(expectSetupVisible);
    expect(cached()).toBe(original);
    if (guestConfigured) {
      // Keep the cached row but start without the in-memory setup guard.
      act(() => useSetupAfter.setState(new Map(), true));
      expectSetupVisible();
      expect(useSetupAfter.getState().has(original.hostId)).toBe(false);
    }
    expect(reads).toHaveBeenCalledTimes(1);
    await refresh();
    expect(queryClient.getQueryState(queryKey)?.status).toBe("error");
    expect(cached()).toBe(original);
    await waitFor(expectSetupHeld);
    expect(reads).toHaveBeenCalledTimes(2);

    // A lifecycle write for the sibling cannot confirm this row's setup.
    await act(() =>
      recordSandboxRowAnswer(queryClient, queryKey, starting, () => true),
    );
    await waitFor(() =>
      expect(rowOf(sibling.id).getAttribute("data-state")).toBe("awake"),
    );
    expectSetupHeld();
    await recordSiblingDestroy(
      queryClient,
      queryKey,
      destroyed,
      expectSetupHeld,
    );
    expect(
      queryClient
        .getQueryData<SandboxListResponse>(queryKey)
        ?.sandboxes.map((listed) => listed.state),
    ).toEqual(["awake", "destroyed"]);
    // Wait for React to hear the write: a destroyed row's public state is stopped.
    await waitFor(() =>
      expect(rowOf(sibling.id).getAttribute("data-state")).toBe("stopped"),
    );
    expectSetupHeld();
    expect(reads).toHaveBeenCalledTimes(2);

    await refresh();
    await waitFor(expectSetupVisible);
    expect(cached()).toBe(original);
    expectTiedListOutcome(queryClient, queryKey, "success");
    expect(reads).toHaveBeenCalledTimes(3);
  }

  it("holds stale setup and cached settings repairs while preserving Stop and withdrawal", async () => {
    mocks.realActions = true;
    mocks.settingsItems = [{ kind: "setup_script", status: "failed" }];
    recordNegotiatedHostManifest("host-setup-failed", {
      "host.sandbox.repairGuestConfiguration": { major: 1, minor: 1 },
    });
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "u-viewer", username: "viewer" },
    });
    const sandbox = row("setup-failed", {
      state: "awake",
      guestConfigured: false,
      withdrawalEndsAt: Date.now() + 60_000,
    });
    mocks.sessionFailed = true;
    observeSandboxSetup([offlineSandboxHost(sandbox.hostId)], new Set());
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    // The row's own check re-reads the list; that read still lists it awake.
    binding.auth.listSandboxes.mockImplementation(() =>
      Promise.resolve({ kind: "ok", response: { sandboxes: [sandbox] } }),
    );

    renderUi(<SandboxesSettingsPanel />);

    await waitFor(() =>
      expect(
        within(rowOf(sandbox.id)).getByTestId("sandboxes-row-clock")
          .textContent,
      ).toBe("Running, but Traycer can't connect"),
    );
    const held = within(rowOf(sandbox.id));
    expect(held.queryByText(/settings didn't apply/)).toBeNull();
    expect(held.queryByRole("button", { name: "Retry applying" })).toBeNull();
    expect(held.queryByRole("button", { name: "Repair setup" })).toBeNull();
    expect(held.getByRole("button", { name: "Stop" })).toBeTruthy();
    expect(held.getByTestId("sandboxes-row-withdrawal")).toBeTruthy();
  });

  it("keeps a legacy row's current setup failure until an outage, then restores it only for a fresh ready matching row", () => {
    mocks.realActions = true;
    mocks.settingsItems = [{ kind: "setup_script", status: "failed" }];
    const legacy = row("legacy", {
      state: "awake",
      guestConfigured: true,
      phase: null,
    });
    mocks.sandboxes = [legacy];
    recordNegotiatedHostManifest(legacy.hostId, {
      "host.sandbox.repairGuestConfiguration": { major: 1, minor: 1 },
    });
    // The first list read precedes any outage: its guard starts before every
    // boundary and, with no ready phase, carries no guest report.
    act(() => recordSetupRead([legacy], nextListRead()));
    expect(useSetupAfter.getState().get(legacy.hostId)?.since).toBe(-1);
    expect(useSetupAfter.getState().get(legacy.hostId)?.report).toBeUndefined();

    const panel = renderUi(<SandboxesSettingsPanel />);
    const settings = () => within(rowOf(legacy.id));
    function expectFailureShown() {
      expect(settings().getByTestId("sandboxes-row-clock").textContent).toMatch(
        /settings didn't apply · SBX-0520/,
      );
      expect(settings().getByTestId("sandbox-row-retry-applying")).toBeTruthy();
    }
    function expectFailureHeld() {
      expect(rowOf(legacy.id).textContent).not.toMatch(
        /didn't apply|SBX-0520|Retry applying/,
      );
      expect(settings().getByTestId("sandbox-row-suspend")).toBeTruthy();
    }
    expectFailureShown();

    act(() =>
      observeSandboxSetup([offlineSandboxHost(legacy.hostId)], new Set()),
    );
    expectFailureHeld();

    // The host returns: a configured flag alone does not restore it, and
    // neither does another read with no ready phase.
    act(() =>
      observeSandboxSetup([sandboxHostEntry(legacy.hostId, null)], new Set()),
    );
    expectFailureHeld();
    act(() => recordSetupRead([{ ...legacy }], nextListRead()));
    panel.rerender(<SandboxesSettingsPanel />);
    expectFailureHeld();

    const ready = { ...legacy, phase: "ready" as const };
    mocks.sandboxes = [ready];
    act(() => recordSetupRead([ready], nextListRead()));
    panel.rerender(<SandboxesSettingsPanel />);
    expectFailureShown();
  });

  it("keeps the charge notice and Stop action when setup failed and the host is unreachable", async () => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "u-viewer", username: "viewer" },
    });
    mocks.sessionFailed = true;
    mocks.settingsItems = [{ kind: "setup_script", status: "failed" }];
    const sandbox = row("setup-unreachable", {
      environmentId: PERSONAL_ENV,
      state: "awake",
    });
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    // The row's own check re-reads the list; that read still lists it awake.
    binding.auth.listSandboxes.mockImplementation(() =>
      Promise.resolve({ kind: "ok", response: { sandboxes: [sandbox] } }),
    );

    renderUi(<SandboxesSettingsPanel />);

    await waitFor(() =>
      expect(
        within(rowOf(sandbox.id)).getByTestId("sandboxes-row-clock")
          .textContent,
      ).toBe("Running, but Traycer can't connect"),
    );
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2);
    const failed = within(rowOf(sandbox.id));
    expect(failed.getAllByText("You pay while it is awake.")).toHaveLength(1);
    expect(failed.getByTestId("row-primary").textContent).toBe("Stop");
  });

  it.each([
    { signal: "guest setup failed", guestConfigured: false, failed: false },
    { signal: "a setting failed", guestConfigured: true, failed: true },
  ])(
    "shows the setup facts and each inline recovery action when $signal",
    async ({ guestConfigured, failed: settingFailed }) => {
      mocks.realActions = true;
      recordNegotiatedHostManifest("host-setup-failed", {
        "host.sandbox.repairGuestConfiguration": { major: 1, minor: 1 },
      });
      mocks.settingsItems = settingFailed
        ? [{ kind: "setup_script", status: "failed" }]
        : [];
      const sandbox = row("setup-failed", {
        environmentId: PERSONAL_ENV,
        state: "awake",
        guestConfigured,
        failureCode: null,
      });
      mocks.sandboxes = [sandbox];

      renderUi(<SandboxesSettingsPanel />);

      const failed = within(rowOf(sandbox.id));
      expect(failed.getByTestId("sandboxes-row-clock").textContent).toBe(
        "Personal's settings didn't apply · SBX-0520",
      );
      expect(failed.getAllByText("You pay while it is awake.")).toHaveLength(1);
      for (const name of [
        "Retry applying",
        "Open terminal",
        "Stop",
        "Choose another host",
        "Details",
      ]) {
        expect(failed.getAllByRole("button", { name })).toHaveLength(1);
      }
      await userEvent.click(
        failed.getByRole("button", { name: "More actions for setup-failed" }),
      );
      expect(
        screen.getAllByRole("menuitem").map((item) => item.textContent),
      ).toEqual(["Rename", "Destroy"]);
    },
  );

  it("puts an agent sandbox's creator on the shape line and keeps the setup evidence", () => {
    const sandbox = row("burst-setup", {
      environmentId: PERSONAL_ENV,
      state: "awake",
      burst: true,
      guestConfigured: false,
      createdByAgentId: "agent-1",
      createdByAgentName: "Planner",
      createdByTaskTitle: "Sandbox setup",
    });
    renderPanel([sandbox]);

    const burst = within(rowOf(sandbox.id));
    expect(burst.getByText("Agent sandbox")).toBeTruthy();
    expect(burst.queryByText("Setup failed")).toBeNull();
    expect(
      burst.getByText(
        "Linux · 2 vCPU · 4 GB · $0.12 an hour while awake · created by Planner for Sandbox setup",
      ),
    ).toBeTruthy();
    expect(burst.getByTestId("sandboxes-row-clock").textContent).toBe(
      "Personal's settings didn't apply · SBX-0520",
    );
    expect(burst.getByText("You pay while it is awake.")).toBeTruthy();
    expect(burst.getByText("Sandbox setup did not apply.")).toBeTruthy();
  });

  it("keeps setup evidence without a personal charge claim when ownership is unknown", () => {
    const sandbox = row("setup-unknown", {
      state: "awake",
      environmentId: null,
      guestConfigured: false,
    });
    renderPanel([sandbox]);

    const failed = within(rowOf(sandbox.id));
    expect(failed.getByText("Sandbox setup did not apply.")).toBeTruthy();
    expect(failed.queryByText(/you pay while it is awake/i)).toBeNull();
  });

  it("does not show the setup charge notice for healthy or frozen sandboxes", () => {
    const healthy = row("healthy", {
      state: "awake",
      guestConfigured: true,
      environmentId: PERSONAL_ENV,
    });
    const frozen = row("frozen", {
      state: "suspended",
      frozen: true,
      frozenAt: 1,
      environmentId: PERSONAL_ENV,
    });
    mocks.sandboxes = [healthy, frozen];

    renderUi(<SandboxesSettingsPanel />);

    for (const sandbox of [healthy, frozen]) {
      expect(
        within(rowOf(sandbox.id)).queryByText("You pay while it is awake."),
      ).toBeNull();
    }
  });

  it("renders the failed-create sentence and keeps Retry, Destroy and Details", () => {
    mocks.realActions = true;
    renderPanel([
      row("build-box", {
        state: "failed",
        failureCode: "create:kube-create-service-account",
        lastTransitionAt: new Date(2026, 9, 25, 11, 1).getTime(),
      }),
    ]);

    const failed = within(rowOf("build-box"));
    expect(failed.getByTestId("sandboxes-row-clock").textContent).toBe(
      "Couldn't start at 11:01 · The sandbox service couldn't start it. · SBX-0412",
    );
    expect(
      failed.getByRole("button", { name: "Retry" }).hasAttribute("disabled"),
    ).toBe(false);
    expect(failed.queryByText("Add credits ↗")).toBeNull();
    const destroy = failed.getByRole("button", {
      name: "Destroy build-box",
    });
    expect(destroy.textContent).toBe("Destroy");
    expect(failed.getByRole("button", { name: "Details" })).toBeTruthy();
    expect(
      failed.queryByRole("button", { name: "More actions for build-box" }),
    ).toBeNull();
  });

  it("offers a creating row Destroy inline, with Details and no menu", () => {
    mocks.realActions = true;
    renderPanel([row("fresh-box", { state: "creating" })]);

    const creating = within(rowOf("fresh-box"));
    expect(
      creating.queryByRole("button", { name: "More actions for fresh-box" }),
    ).toBeNull();
    expect(
      creating.getByRole("button", { name: "Destroy fresh-box" }),
    ).toBeTruthy();
    expect(creating.getByRole("button", { name: "Details" })).toBeTruthy();
  });

  it.each(SANDBOX_FIRST_BOOT_FAILURE_COPIES)(
    "shows the %s failure reason on the failed row",
    (stage, explanation) => {
      const failed = row("first-boot", {
        state: "failed",
        failureCode: stage,
        lastTransitionAt: new Date(2026, 9, 25, 11, 1).getTime(),
      });
      renderPanel([failed]);

      const clock = within(rowOf(failed.id)).getByTestId("sandboxes-row-clock");
      expect(clock.textContent).toContain(explanation);
      expect(clock.textContent).not.toContain(stage);
    },
  );

  it("offers an awake agent sandbox Keep instead of Suspend", () => {
    renderPanel([row("agent-1", { state: "awake", burst: true })]);
    expect(
      within(rowOf("agent-1")).getByTestId("row-primary").textContent,
    ).toBe("Keep this sandbox");
  });

  describe("an agent sandbox's idle and resting line", () => {
    function clockOf(id: string): string {
      return within(rowOf(id)).getByTestId("sandboxes-row-clock").textContent;
    }

    it("says a setup build's sandbox is removed when the build ends, with no Keep, awake or at rest", () => {
      renderPanel([
        row("build", { state: "awake", burst: true, setupBuild: true }),
        row("build-rest", {
          state: "suspended",
          burst: true,
          setupBuild: true,
        }),
      ]);
      expect(clockOf("build")).toContain("· removed when the setup build ends");
      expect(
        within(rowOf("build")).getByTestId("row-primary").textContent,
      ).toBe("");
      expect(clockOf("build-rest")).toContain(
        "· removed when the setup build ends",
      );
    });

    it("draws no Keep and no primary button on an awake setup build's row, and keeps its menu", async () => {
      mocks.realActions = true;
      renderPanel([
        row("build", { state: "awake", burst: true, setupBuild: true }),
      ]);
      const build = within(rowOf("build"));
      expect(build.queryByTestId("sandbox-row-keep")).toBeNull();
      expect(
        build.getAllByRole("button").map((button) => button.textContent),
      ).toEqual(["Details", ""]);
      await userEvent.click(
        build.getByRole("button", { name: "More actions for build" }),
      );
      const menu = await screen.findByTestId("sandbox-row-menu-content");
      expect(
        within(menu)
          .getAllByRole("menuitem")
          .map((item) => item.textContent),
      ).toEqual([
        "Open a tab",
        "Open terminal",
        "Rename",
        "Idle settings…",
        "Stop",
        "Destroy",
      ]);
    });

    it("starts an agent's and a setup build's clause lowercase mid-line, as an ordinary row's", () => {
      renderPanel([
        row("ordinary", { state: "awake" }),
        row("agent", {
          state: "awake",
          burst: true,
          setupBuild: false,
          destroyAfterRestingMinutes: 7 * 24 * 60,
        }),
        row("build-rest", {
          state: "suspended",
          burst: true,
          setupBuild: true,
        }),
      ]);
      expect(clockOf("ordinary")).toContain("· suspends after 10 idle min");
      expect(clockOf("agent")).toContain("· suspends after 10 idle min");
      expect(clockOf("agent")).toContain(
        " · destroyed after 7 days suspended or stopped",
      );
      expect(clockOf("build-rest")).toContain(
        "· resumes on your next action · removed when the setup build ends",
      );
    });

    it("keeps a kept setup build's ordinary actions and gives it no Keep", () => {
      renderPanel([
        row("kept-build", {
          state: "awake",
          burst: false,
          setupBuild: true,
        }),
      ]);
      expect(clockOf("kept-build")).toContain(
        "· removed when the setup build ends",
      );
      expect(
        within(rowOf("kept-build")).getByTestId("row-primary").textContent,
      ).toBe("Suspend");
    });

    it("says an agent sandbox with no resting period is kept until you destroy it, awake and at rest", () => {
      renderPanel([
        row("kept", {
          state: "awake",
          burst: true,
          setupBuild: false,
          destroyAfterRestingMinutes: null,
        }),
        row("kept-rest", {
          state: "suspended",
          burst: true,
          setupBuild: false,
          destroyAfterRestingMinutes: null,
        }),
      ]);
      expect(clockOf("kept")).toContain(
        "· suspends after 10 idle min · kept until you destroy it",
      );
      expect(clockOf("kept-rest")).toContain("kept until you destroy it");
    });

    it("says only the idle rule when the server reports neither a setup build nor a resting period", () => {
      renderPanel([
        row("unreported", {
          state: "awake",
          burst: true,
          destroyAfterRestingMinutes: null,
        }),
        row("unreported-rest", {
          state: "suspended",
          burst: true,
          destroyAfterRestingMinutes: null,
        }),
      ]);
      expect(clockOf("unreported")).toContain("· suspends after 10 idle min");
      expect(clockOf("unreported")).not.toContain("kept until you destroy it");
      expect(clockOf("unreported-rest")).not.toContain(
        "kept until you destroy it",
      );
      expect(clockOf("unreported-rest")).not.toContain("destroyed after");
    });

    it("says an agent sandbox with a resting period is destroyed after it", () => {
      renderPanel([
        row("periodic", {
          state: "awake",
          burst: true,
          setupBuild: false,
          destroyAfterRestingMinutes: 7 * 24 * 60,
        }),
      ]);
      expect(clockOf("periodic")).toContain(
        "· suspends after 10 idle min · destroyed after 7 days suspended or stopped",
      );
    });

    it("says only the idle rule on a withdrawn agent sandbox", () => {
      renderPanel([
        row("withdrawn", {
          state: "awake",
          burst: true,
          setupBuild: false,
          destroyAfterRestingMinutes: 7 * 24 * 60,
          withdrawalEndsAt: 1_900_000_000_000,
        }),
      ]);
      expect(clockOf("withdrawn")).toContain("· suspends after 10 idle min");
      expect(clockOf("withdrawn")).not.toContain("destroyed after");
    });

    it("still offers an ordinary awake agent sandbox Keep", () => {
      renderPanel([
        row("ordinary", { state: "awake", burst: true, setupBuild: false }),
      ]);
      expect(
        within(rowOf("ordinary")).getByTestId("row-primary").textContent,
      ).toBe("Keep this sandbox");
    });
  });

  describe("row ordering", () => {
    /** The page with its real row actions, signed in so they can be sent. */
    function renderActionableRows(rows: readonly SandboxSummary[]) {
      mocks.realActions = true;
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: "u1", username: "ada" },
      });
      if (mocks.fallbackBinding === null) throw new Error("no sandbox binding");
      // The dialogs read the local entry.
      Object.assign(mocks.fallbackBinding.directory, {
        getLocalEntry: () => null,
      });
      mocks.sandboxes = rows;
      const view = renderUi(<SandboxesSettingsPanel />);
      return {
        binding: mocks.fallbackBinding,
        /** A list read in which `id` is awake and has just been active. */
        readAwake: (id: string, lastActivityAt: number): void => {
          mocks.sandboxes = mocks.sandboxes.map((summary) =>
            summary.id === id
              ? { ...summary, state: "awake", lastActivityAt }
              : summary,
          );
          view.rerender(<SandboxesSettingsPanel />);
        },
      };
    }

    it("keeps a row in its place while its Suspend confirmation is open", async () => {
      const page = renderActionableRows([
        row("first", { lastActivityAt: 300 }),
        row("held", { lastActivityAt: 200 }),
        row("last", { state: "suspended", lastActivityAt: 100 }),
      ]);
      fireEvent.click(within(rowOf("held")).getByTestId("sandbox-row-suspend"));
      const dialog = await screen.findByRole("dialog");

      page.readAwake("last", 400);
      expect(names()).toEqual(["last", "held", "first"]);

      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      await waitFor(() => {
        expect(names()).toEqual(["last", "first", "held"]);
      });
    });

    it("keeps a failed row in its place while its Destroy is confirmed and while it runs", async () => {
      const page = renderActionableRows([
        row("first", { state: "stopped", lastActivityAt: 300 }),
        row("held", { state: "failed", lastActivityAt: 200 }),
        row("last", { state: "stopped", lastActivityAt: 100 }),
      ]);
      const answer = Promise.withResolvers<{
        readonly kind: "ok";
        readonly settled: boolean;
      }>();
      page.binding.auth.destroySandbox.mockImplementation(() => answer.promise);
      fireEvent.click(
        within(rowOf("held")).getByTestId("sandbox-row-menu-destroy"),
      );
      const dialog = await screen.findByRole("dialog");

      page.readAwake("last", 400);
      expect(names()).toEqual(["last", "held", "first"]);

      fireEvent.change(
        within(dialog).getByTestId("sandbox-confirm-destroy-typed"),
        { target: { value: "held" } },
      );
      fireEvent.click(within(dialog).getByRole("button", { name: "Destroy" }));
      await waitFor(() => {
        expect(page.binding.auth.destroySandbox).toHaveBeenCalled();
      });
      expect(screen.queryByRole("dialog")).toBeNull();
      page.readAwake("first", 500);
      expect(names()).toEqual(["first", "held", "last"]);

      await act(async () => {
        answer.resolve({ kind: "ok", settled: true });
        await answer.promise;
      });
      await waitFor(() => {
        expect(names()).toEqual(["first", "last", "held"]);
      });
    });

    it("brings the top of the list into view for the pager, not for a page the list resets", () => {
      mocks.sandboxes = Array.from({ length: 11 }, (_, index) =>
        row(`box-${index + 10}`, {}),
      );
      const scrollTo = vi.fn();
      function Paged() {
        return (
          <div data-testid="pane" style={{ overflowY: "auto" }}>
            <SandboxesSettingsPanel />
          </div>
        );
      }
      const view = renderUi(<Paged />);
      const pane = screen.getByTestId("pane");
      const card = screen
        .getByTestId("sandboxes-list")
        .querySelector("ul")?.parentElement;
      if (!card) throw new Error("no list card");
      Object.defineProperties(pane, {
        scrollTo: { value: scrollTo },
        scrollHeight: { value: 2000 },
        clientHeight: { value: 400 },
        scrollTop: { value: 500 },
      });
      vi.spyOn(pane, "getBoundingClientRect").mockReturnValue(
        new DOMRect(0, 100, 600, 400),
      );
      vi.spyOn(card, "getBoundingClientRect").mockReturnValue(
        new DOMRect(0, -200, 600, 900),
      );
      const next = (): void => {
        fireEvent.click(
          screen.getByRole("button", { name: "Go to next page" }),
        );
        expect(names()).toEqual(["box-20"]);
      };

      next();
      expect(scrollTo.mock.calls).toEqual([
        [expect.objectContaining({ top: 200 })],
      ]);

      scrollTo.mockClear();
      searchFor("box");
      expect(names()).toHaveLength(10);
      expect(scrollTo).not.toHaveBeenCalled();

      next();
      scrollTo.mockClear();
      mocks.sandboxes = mocks.sandboxes.slice(0, 10);
      view.rerender(<Paged />);
      expect(names()).toHaveLength(10);
      expect(scrollTo).not.toHaveBeenCalled();
    });

    it("holds row positions through activity reports while rendering fresh data", () => {
      mocks.sandboxes = [
        row("sleeping", { state: "suspended", lastActivityAt: 300 }),
        row("older", { lastActivityAt: 100 }),
        row("newer", { lastActivityAt: 200 }),
      ];
      const { rerender } = renderUi(<SandboxesSettingsPanel />);
      expect(names()).toEqual(["newer", "older", "sleeping"]);

      mocks.sandboxes = [
        row("older", { lastActivityAt: 400 }),
        row("sleeping", { state: "suspended", lastActivityAt: 500 }),
        row("newer", { lastActivityAt: 200 }),
      ];
      rerender(<SandboxesSettingsPanel />);
      expect(names()).toEqual(["newer", "older", "sleeping"]);

      mocks.sandboxes = mocks.sandboxes.map((summary) => ({
        ...summary,
        displayName: `${summary.id} refreshed`,
      }));
      mocks.report = liveSessionReport(
        { agents: [agentSessionFixture({})], terminals: [] },
        false,
      );
      rerender(<SandboxesSettingsPanel />);
      expect(names()).toEqual([
        "newer refreshed",
        "older refreshed",
        "sleeping refreshed",
      ]);
      expect(
        within(rowOf("older")).getByTestId("sandboxes-row-sessions")
          .textContent,
      ).toContain("1 session running");
    });

    it("orders awake and resuming rows first, and moves a row that freezes among the rest", () => {
      mocks.sandboxes = [
        row("older", { lastActivityAt: 100 }),
        row("newer", { state: "resuming", lastActivityAt: 200 }),
        row("sleeping", { state: "suspended", lastActivityAt: 300 }),
      ];
      const { rerender } = renderUi(<SandboxesSettingsPanel />);
      expect(names()).toEqual(["newer", "older", "sleeping"]);

      mocks.sandboxes = [
        row("older", { lastActivityAt: 400 }),
        row("newer", { lastActivityAt: 200 }),
        row("sleeping", { state: "awake", lastActivityAt: 300 }),
      ];
      rerender(<SandboxesSettingsPanel />);
      expect(names()).toEqual(["older", "sleeping", "newer"]);

      mocks.sandboxes = mocks.sandboxes.map((summary) =>
        summary.id === "older" ? { ...summary, frozen: true } : summary,
      );
      rerender(<SandboxesSettingsPanel />);
      expect(names()).toEqual(["sleeping", "newer", "older"]);
    });

    it("keeps the order when a transition lands in the same public state", () => {
      mocks.sandboxes = [
        row("waking", { state: "resuming", lastActivityAt: 100 }),
        row("awake", { lastActivityAt: 200 }),
      ];
      const { rerender } = renderUi(<SandboxesSettingsPanel />);

      mocks.sandboxes = [
        row("waking", { state: "awake", lastActivityAt: 300 }),
        row("awake", { lastActivityAt: 200 }),
      ];
      rerender(<SandboxesSettingsPanel />);
      expect(names()).toEqual(["awake", "waking"]);
      expect(
        within(rowOf("waking")).getByTestId("row-primary").textContent,
      ).toBe("Suspend");
    });

    it("moves a row up to the awake ones when its wait for a machine ends", () => {
      const waiting = row("waiting", {
        state: "resuming",
        lastActivityAt: 300,
        wakeOperationId: "0b6f3c1e-2a4d-4a53-9a57-1b1f7f0f4d21",
        capacityWait: {
          operationId: "0b6f3c1e-2a4d-4a53-9a57-1b1f7f0f4d21",
          since: 1,
        },
      });
      const awake = row("awake", { lastActivityAt: 100 });
      mocks.sandboxes = [waiting, awake];
      const { rerender } = renderUi(<SandboxesSettingsPanel />);
      expect(names()).toEqual(["awake", "waiting"]);

      mocks.sandboxes = [{ ...waiting, capacityWait: undefined }, awake];
      rerender(<SandboxesSettingsPanel />);
      expect(names()).toEqual(["waiting", "awake"]);
    });

    it("places every added row by the rule and counts it immediately", () => {
      mocks.sandboxes = [
        row("older", { lastActivityAt: 100 }),
        row("sleeping", { state: "suspended", lastActivityAt: 400 }),
      ];
      const { rerender } = renderUi(<SandboxesSettingsPanel />);

      mocks.sandboxes = [
        ...mocks.sandboxes,
        row("middle", { lastActivityAt: 200 }),
        row("newest", { lastActivityAt: 300 }),
      ];
      rerender(<SandboxesSettingsPanel />);
      expect(names()).toEqual(["newest", "middle", "older", "sleeping"]);
      expect(tabCount()).toBe("4");
    });

    it("drops a removed row and updates the count", () => {
      mocks.sandboxes = [
        row("older", { lastActivityAt: 100 }),
        row("newer", { lastActivityAt: 200 }),
        row("removed", { state: "suspended", lastActivityAt: 300 }),
      ];
      const { rerender } = renderUi(<SandboxesSettingsPanel />);

      mocks.sandboxes = [
        row("older", { lastActivityAt: 400 }),
        row("newer", { lastActivityAt: 200 }),
      ];
      rerender(<SandboxesSettingsPanel />);
      expect(names()).toEqual(["older", "newer"]);
      expect(tabCount()).toBe("2");
    });

    it("breaks equal activity keys by id in both state groups", () => {
      renderPanel([
        row("z-sleeping", { state: "suspended", lastActivityAt: 200 }),
        row("z-awake", { lastActivityAt: null, lastTransitionAt: 100 }),
        row("a-sleeping", { state: "suspended", lastActivityAt: 200 }),
        row("a-awake", { lastActivityAt: 100 }),
      ]);
      expect(names()).toEqual([
        "a-awake",
        "z-awake",
        "a-sleeping",
        "z-sleeping",
      ]);
    });

    it("retains positions when a search is cleared after a report", () => {
      mocks.sandboxes = [
        row("older", { lastActivityAt: 100 }),
        row("newer", { lastActivityAt: 200 }),
      ];
      const { rerender } = renderUi(<SandboxesSettingsPanel />);
      fireEvent.change(screen.getByTestId("sandboxes-search"), {
        target: { value: "older" },
      });
      expect(names()).toEqual(["older"]);

      mocks.sandboxes = [
        row("older", { lastActivityAt: 300 }),
        row("newer", { lastActivityAt: 200 }),
      ];
      rerender(<SandboxesSettingsPanel />);
      fireEvent.change(screen.getByTestId("sandboxes-search"), {
        target: { value: "" },
      });
      expect(names()).toEqual(["newer", "older"]);
    });

    it("sorts from current activity again when the page reopens", () => {
      mocks.sandboxes = [
        row("older", { lastActivityAt: 100 }),
        row("newer", { lastActivityAt: 200 }),
      ];
      const { unmount } = renderUi(<SandboxesSettingsPanel />);
      expect(names()).toEqual(["newer", "older"]);
      unmount();

      mocks.sandboxes = [
        row("older", { lastActivityAt: 300 }),
        row("newer", { lastActivityAt: 200 }),
      ];
      renderUi(<SandboxesSettingsPanel />);
      expect(names()).toEqual(["older", "newer"]);
    });
  });

  it("shows a row's withdrawal notice only when the server announces one", () => {
    const endsAt = new Date(2026, 11, 1).getTime();
    renderPanel([
      row("withdrawn", { withdrawalEndsAt: endsAt }),
      row("plain", { withdrawalEndsAt: null }),
    ]);

    expect(
      within(rowOf("withdrawn")).getByTestId("sandboxes-row-withdrawal")
        .textContent,
    ).toContain("stops running");
    expect(
      within(rowOf("plain")).queryByTestId("sandboxes-row-withdrawal"),
    ).toBeNull();
  });

  it("keeps a frozen payer consequence once on its own line before the removal date", () => {
    const frozenAt = Date.UTC(2026, 9, 9);
    mocks.personalEnvironmentId = PERSONAL_ENV;
    renderPanel([
      row("frozen", {
        state: "suspended",
        frozen: true,
        frozenAt,
        destroyAt: frozenDestroyAt(frozenAt),
        withdrawalEndsAt: Date.UTC(2026, 11, 1),
        environmentId: PERSONAL_ENV,
      }),
    ]);

    expect(
      within(rowOf("frozen")).getByTestId("sandboxes-row-withdrawal")
        .textContent,
    ).toBe(
      "This sandbox stops running and is rebuilt from your environment. Files outside the repository are lost.",
    );
    const frozen = rowOf("frozen");
    expect(within(frozen).getByTestId("sandboxes-row-clock").textContent).toBe(
      `Will be removed on ${formatSandboxDate(frozenDestroyAt(frozenAt), false)}`,
    );
    const consequence = within(frozen).getByTestId(
      "sandboxes-row-payer-consequence",
    );
    expect(consequence.textContent).toBe("Your credits ran out.");
    expect(consequence.className).toContain("wrap-anywhere");
    expect(frozen.textContent.match(/Your credits ran out\./gu)).toHaveLength(
      1,
    );
    expect(
      consequence.compareDocumentPosition(
        within(frozen).getByTestId("row-primary"),
      ) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    expect(within(rowOf("frozen")).getAllByText("Out of credits")).toHaveLength(
      1,
    );
  });

  it("tells a stopped row its paused session was lost and that its files are unchanged, since the list says nothing else of them", () => {
    renderPanel([
      row("stopped-lost", {
        state: "stopped",
        operation: sandboxOperationFixture({
          fromState: "suspended",
          state: "stopped",
          outcomeDetail: "suspended-session-lost",
        }),
      }),
    ]);

    expect(
      within(rowOf("stopped-lost")).getByTestId("sandboxes-row-session-notice")
        .textContent,
    ).toBe(
      "Your paused session was lost when your sandbox stopped. Your files are unchanged.",
    );
  });

  it("narrows the list by the search, the segments and the Filter menu, counting the whole list", async () => {
    renderPanel([
      row("alpha", { state: "awake" }),
      row("beta", { state: "suspended" }),
      row("gamma", { state: "suspended", burst: true }),
    ]);
    expect(segmentCounts()).toEqual(["All3", "Awake1", "Asleep2"]);

    searchFor("bet");
    expect(names()).toEqual(["beta"]);
    expect(segmentCounts()).toEqual(["All3", "Awake1", "Asleep2"]);
    searchFor("");

    fireEvent.click(segment("Awake"));
    expect(names()).toEqual(["alpha"]);
    expect(segment("Awake").getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(segment("Asleep"));
    expect(names().sort()).toEqual(["beta", "gamma"]);
    expect(screen.queryByTestId("sandboxes-filter-count")).toBeNull();

    await userEvent.click(screen.getByTestId("sandboxes-filter"));
    await userEvent.click(screen.getByTestId("sandboxes-filter-kind-agent"));
    await userEvent.keyboard("{Escape}");
    expect(names()).toEqual(["gamma"]);
    expect(screen.getByTestId("sandboxes-filter-count").textContent).toBe("1");
    expect(segmentCounts()).toEqual(["All3", "Awake1", "Asleep2"]);
  });

  describe("Destroy all idle through the Settings list query", () => {
    function prepareList(rows: readonly SandboxSummary[]) {
      const binding = createFakeSandboxBinding();
      // The Destroy dialog's focus and notification hooks read the local entry.
      Object.assign(binding.directory, { getLocalEntry: () => null });
      mocks.binding = binding;
      mocks.realActions = true;
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: "u1", username: "ada" },
      });
      binding.auth.listSandboxes.mockResolvedValue({
        kind: "ok",
        response: { sandboxes: rows },
      });
      return binding;
    }

    function mount(rows: readonly SandboxSummary[]) {
      const binding = prepareList(rows);
      const page = hostPage();
      renderUi(<SandboxesSettingsPanel />);
      return { binding, client: page.queryClient };
    }

    async function choose(group: string, value: string): Promise<void> {
      await userEvent.click(
        screen.getByRole("button", { name: "Filter sandboxes" }),
      );
      await userEvent.click(
        screen.getByTestId(`sandboxes-filter-${group}-${value}`),
      );
      await userEvent.keyboard("{Escape}");
    }

    async function chooseSegment(name: "All" | "Asleep"): Promise<void> {
      await userEvent.click(segment(name));
    }

    async function confirmIdle(): Promise<HTMLElement> {
      fireEvent.click(
        await screen.findByRole("button", { name: "Destroy all idle" }),
      );
      return screen.getByRole("dialog", { name: /Destroy \d+ idle sandbox/ });
    }

    const first = row("idle-a", { state: "suspended", burst: true });
    const second = row("idle-b", { state: "suspended", burst: false });
    const automation = row("Automations", {
      state: "suspended",
      kind: "automation",
    });

    it.each(["suspended", "stopped"] as const)(
      "offers Destroy all idle on Asleep only, for %s rows that are not Automations",
      async (state) => {
        mount([
          { ...second, state },
          { ...automation, state },
        ]);
        await screen.findByText("idle-b");
        const offer = () =>
          screen.queryByRole<HTMLButtonElement>("button", {
            name: "Destroy all idle",
          });
        expect(offer()).toBeNull();
        await userEvent.click(segment("Awake"));
        expect(offer()).toBeNull();

        await chooseSegment("Asleep");
        for (const kind of ["sandbox", "automation", "all"]) {
          await choose("kind", kind);
          expect(offer()?.disabled).toBe(kind === "automation");
        }
      },
    );

    it("disables Destroy all idle when no sleeping row is suspended or stopped", async () => {
      mount([
        row("broken", { state: "failed", failureCode: "boom" }),
        row("chilled", { state: "awake", frozen: true, frozenAt: 1 }),
      ]);
      await screen.findByText("broken");
      await chooseSegment("Asleep");
      expect(names().sort()).toEqual(["broken", "chilled"]);
      expect(
        screen.getByRole<HTMLButtonElement>("button", {
          name: "Destroy all idle",
        }).disabled,
      ).toBe(true);
    });

    it("disables Destroy all idle for a picked team viewer and restores it for an editor", async () => {
      mocks.catalogue = CATALOGUE;
      const environmentId = "env-a";
      mocks.configurations.push({
        kind: "team",
        teamId: "team-a",
        teamName: "Acme",
        environmentId,
      });
      host.environments.push(
        descriptor(environmentId, "organization", "team-a", "viewer"),
      );
      useSettingsEnvironmentPickStore.setState({
        pick: { kind: "team", environmentId },
      });
      prepareList([{ ...first, environmentId }]);
      const panel = (role: "viewer" | "editor") => (
        <ConfigurationSourceContext.Provider value={poolSource(role)}>
          <SandboxesSettingsPanel />
        </ConfigurationSourceContext.Provider>
      );
      const view = renderUi(panel("viewer"));

      await screen.findByText(first.displayName);
      await chooseSegment("Asleep");
      const opener = screen.getByRole<HTMLButtonElement>("button", {
        name: "Destroy all idle",
      });
      expect(opener.disabled).toBe(true);
      view.rerender(panel("editor"));
      expect(opener.disabled).toBe(false);
    });

    it("confirms the enumerated filtered names and count without Automations, then keeps that set", async () => {
      mocks.configurations.push({
        kind: "team",
        teamId: "t1",
        teamName: "Acme",
        environmentId: TEAM_ENV,
      });
      const { binding, client } = mount([
        first,
        second,
        automation,
        row("elsewhere", { state: "suspended", environmentId: TEAM_ENV }),
        row("awake", { state: "awake" }),
      ]);
      await screen.findByText("idle-a");
      await chooseSegment("Asleep");
      const dialog = await confirmIdle();
      expect(within(dialog).getByRole("heading").textContent).toBe(
        "Destroy 2 idle sandboxes?",
      );
      expect(
        within(dialog).getByTestId("sandbox-destroy-all-idle-targets")
          .textContent,
      ).toBe("idle-aidle-b");
      expect(dialog.textContent).toContain(
        "Files on these sandboxes cannot be recovered; published conversations stay readable.",
      );
      const expanded = [
        first,
        second,
        automation,
        row("idle-new", { state: "suspended" }),
      ];
      binding.auth.listSandboxes.mockResolvedValue({
        kind: "ok",
        response: { sandboxes: expanded },
      });
      await act(async () => {
        await client.invalidateQueries({
          queryKey: sandboxQueryKeys.listAll(),
        });
      });
      expect(within(dialog).getByRole("heading").textContent).toBe(
        "Destroy 2 idle sandboxes?",
      );
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Destroy 2" }),
      );
      await waitFor(() =>
        expect(binding.auth.destroySandbox.mock.calls).toEqual([
          [first.id, true, true],
          [second.id, true, true],
        ]),
      );
    });

    it("destroys only the kept Stopped row matching Kind, Started by and search", async () => {
      const kept = row("keep-match", { state: "stopped", burst: false });
      const { binding } = mount([
        kept,
        row("keep-agent", { state: "stopped", burst: true }),
        row("keep-other", {
          state: "stopped",
          createdBy: { userId: "u2", displayName: "Bea" },
        }),
        row("other-name", { state: "stopped" }),
        { ...automation, state: "stopped" },
      ]);
      await screen.findByText(kept.displayName);
      await chooseSegment("Asleep");
      await choose("kind", "sandbox");
      await choose("started", "you");
      fireEvent.change(
        screen.getByRole("textbox", { name: "Search by name or task" }),
        { target: { value: "keep" } },
      );
      const dialog = await confirmIdle();
      expect(within(dialog).getByRole("heading").textContent).toBe(
        "Destroy 1 idle sandbox?",
      );
      expect(
        within(dialog).getByTestId("sandbox-destroy-all-idle-targets")
          .textContent,
      ).toBe("keep-match");
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Destroy 1" }),
      );
      await waitFor(() =>
        expect(binding.auth.destroySandbox.mock.calls).toEqual([
          [kept.id, true, true],
        ]),
      );
    });

    it("requires the running target's typed name before destroying any target", async () => {
      mocks.report = liveSessionReport(
        { agents: [agentSessionFixture({ working: true })], terminals: [] },
        true,
      );
      const { binding } = mount([first]);
      await screen.findByText("idle-a");
      await chooseSegment("Asleep");
      const dialog = await confirmIdle();
      const confirm = within(dialog).getByRole("button", { name: "Destroy 1" });
      expect(confirm.hasAttribute("disabled")).toBe(true);
      const input = within(dialog).getByRole("textbox", {
        name: "Type the name to confirm",
      });
      fireEvent.change(input, { target: { value: "wrong" } });
      fireEvent.click(confirm);
      expect(binding.auth.destroySandbox).not.toHaveBeenCalled();
      fireEvent.change(input, { target: { value: "idle-a" } });
      fireEvent.click(confirm);
      await waitFor(() =>
        expect(binding.auth.destroySandbox.mock.calls).toEqual([
          [first.id, true, true],
        ]),
      );
    });

    it("rechecks each target and skips one that wakes, loses authority, or becomes Automations", async () => {
      const lost = row("idle-lost", { state: "suspended" });
      const changed = row("idle-changed", { state: "suspended" });
      const raced = row("idle-race", { state: "suspended" });
      const { binding } = mount([first, second, lost, changed, raced]);
      await screen.findByText("idle-a");
      await chooseSegment("Asleep");
      const dialog = await confirmIdle();
      binding.auth.listSandboxes.mockResolvedValue({
        kind: "ok",
        response: {
          sandboxes: [
            first,
            { ...second, state: "awake" },
            { ...changed, kind: "automation" },
            raced,
          ],
        },
      });
      binding.auth.destroySandbox.mockImplementation((sandboxId) =>
        Promise.resolve(
          sandboxId === raced.id
            ? refusal(409, "sandbox_transition_conflict")
            : { kind: "ok", settled: true },
        ),
      );
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Destroy 5" }),
      );
      await waitFor(() =>
        expect(dialog.textContent).toContain(
          "idle-lost · no longer available to destroy, left as it is",
        ),
      );
      expect(dialog.textContent).toContain(
        "idle-b · no longer idle, left as it is",
      );
      expect(dialog.textContent).toContain(
        "idle-changed · no longer available to destroy, left as it is",
      );
      expect(dialog.textContent).toContain(
        "idle-race · no longer idle, left as it is",
      );
      expect(binding.auth.destroySandbox.mock.calls).toEqual([
        [first.id, true, true],
        [raced.id, true, true],
      ]);
    });

    it("shows per-row pending and failure, and retries only failed targets after the list grows", async () => {
      const { binding, client } = mount([first, second]);
      const pending = Promise.withResolvers<SandboxVerbFetchResult>();
      binding.auth.destroySandbox
        .mockReturnValueOnce(pending.promise)
        .mockResolvedValueOnce(refusal(503, "provider-error"));
      await screen.findByText("idle-a");
      await chooseSegment("Asleep");
      const dialog = await confirmIdle();
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Destroy 2" }),
      );
      expect(
        (await within(rowOf(first.id)).findByRole("status", { hidden: true }))
          .textContent,
      ).toBe("Destroying · pending");
      await act(async () => {
        pending.resolve({ kind: "ok", settled: true });
        await pending.promise;
      });
      const failed = await within(rowOf(second.id)).findByRole("alert", {
        hidden: true,
      });
      expect(failed.textContent).toContain(
        "Couldn't destroy idle-b. Traycer refused that request.",
      );
      expect(failed.textContent).toContain("Support reference: SBX-0413");
      expect(
        within(failed).getByRole("button", { name: "Retry", hidden: true }),
      ).toBeTruthy();
      expect(
        within(failed).getByRole("button", { name: "Details", hidden: true }),
      ).toBeTruthy();
      const newcomer = row("idle-new", { state: "suspended" });
      binding.auth.listSandboxes.mockResolvedValue({
        kind: "ok",
        response: { sandboxes: [first, second, newcomer] },
      });
      await act(async () => {
        await client.invalidateQueries({
          queryKey: sandboxQueryKeys.listAll(),
        });
      });
      fireEvent.click(within(dialog).getByRole("button", { name: "Retry" }));
      await waitFor(() =>
        expect(binding.auth.destroySandbox.mock.calls).toEqual([
          [first.id, true, true],
          [second.id, true, true],
          [second.id, true, true],
        ]),
      );
    });

    it.each([
      {
        status: 409,
        code: "sandbox_transition_conflict",
        message: "no longer idle, left as it is",
      },
      {
        status: 404,
        code: "sandbox_not_found",
        message: "no longer available to destroy, left as it is",
      },
    ])(
      "sends the idle precondition and renders $code as that target's skip",
      async ({ status, code, message }) => {
        const { binding } = mount([first]);
        binding.auth.destroySandbox.mockResolvedValueOnce(
          refusal(status, code),
        );
        await screen.findByText("idle-a");
        await chooseSegment("Asleep");
        const dialog = await confirmIdle();
        fireEvent.click(
          within(dialog).getByRole("button", { name: "Destroy 1" }),
        );
        await waitFor(() =>
          expect(dialog.textContent).toContain(`idle-a · ${message}`),
        );
        expect(binding.auth.destroySandbox.mock.calls).toEqual([
          [first.id, true, true],
        ]);
        expect(
          within(dialog)
            .getByRole("button", { name: "Retry" })
            .hasAttribute("disabled"),
        ).toBe(true);
        expect(
          within(rowOf(first.id)).queryByRole("alert", { hidden: true }),
        ).toBeNull();
      },
    );

    it("shows a refused Destroy (HTTP 400) on an awake row and keeps the row", async () => {
      const awake = row("awake-a", { state: "awake", burst: false });
      const { binding } = mount([awake]);
      binding.auth.destroySandbox.mockResolvedValueOnce(
        refusal(400, "FST_ERR_CTP_EMPTY_JSON_BODY"),
      );
      const { toastFromAuthError: shown } = await vi.importActual<
        typeof import("@/lib/auth-error-toast")
      >("@/lib/auth-error-toast");
      vi.mocked(toastFromAuthError).mockImplementationOnce(shown);
      const error = vi.spyOn(toast, "error");
      onTestFinished(() => error.mockRestore());
      await screen.findByText("awake-a");
      await userEvent.click(
        within(rowOf(awake.id)).getByRole("button", {
          name: "More actions for awake-a",
        }),
      );
      await userEvent.click(
        await screen.findByTestId("sandbox-row-menu-destroy"),
      );
      const dialog = await screen.findByRole("dialog", {
        name: "Destroy awake-a?",
      });
      await userEvent.type(
        within(dialog).getByTestId("sandbox-confirm-destroy-typed"),
        "awake-a",
      );
      await userEvent.click(
        within(dialog).getByRole("button", { name: "Destroy" }),
      );

      await waitFor(() =>
        expect(error).toHaveBeenCalledWith(
          "Couldn't destroy the sandbox.",
          expect.objectContaining({
            description: "Traycer refused that request.",
          }),
        ),
      );
      expect(names()).toEqual(["awake-a"]);
    });

    it("rechecks a row Retry from a failed batch instead of destroying a target that woke", async () => {
      const { binding } = mount([first]);
      binding.auth.destroySandbox.mockResolvedValueOnce(
        refusal(503, "provider-error"),
      );
      await screen.findByText("idle-a");
      await chooseSegment("Asleep");
      const dialog = await confirmIdle();
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Destroy 1" }),
      );
      await within(rowOf(first.id)).findByRole("alert", { hidden: true });
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      await chooseSegment("All");
      binding.auth.listSandboxes.mockResolvedValue({
        kind: "ok",
        response: { sandboxes: [{ ...first, state: "awake" }] },
      });
      fireEvent.click(
        within(rowOf(first.id)).getByRole("button", { name: "Retry" }),
      );
      await waitFor(() =>
        expect(rowOf(first.id).textContent).toContain("Skipped idle-a"),
      );
      expect(binding.auth.destroySandbox.mock.calls).toEqual([
        [first.id, true, true],
      ]);
    });
  });

  it("lists the Environment group's picked configuration, with no picker of its own", () => {
    mocks.configurations = [
      { kind: "personal" },
      {
        kind: "team",
        teamId: "team-1",
        teamName: "Acme",
        environmentId: "env-acme",
      },
    ];
    renderPanel([
      row("mine", { environmentId: null, createdBy: null, frozen: true }),
      row("acme-box", { environmentId: "env-acme" }),
    ]);
    expect(names()).toEqual(["mine"]);
    expect(rowOf("mine").textContent).not.toContain("Your credits ran out");
    expect(
      within(rowOf("mine")).queryByRole("button", {
        name: "Add credits ↗",
      }),
    ).toBeNull();
    expect(screen.queryByTestId("sandboxes-configuration")).toBeNull();

    act(() => {
      useSettingsEnvironmentPickStore
        .getState()
        .setPick({ kind: "team", environmentId: "env-acme" });
    });

    expect(names()).toEqual(["acme-box"]);
  });

  it("keeps Personal's and a team's own search as the person switches between them", () => {
    mocks.configurations = [
      { kind: "personal" },
      {
        kind: "team",
        teamId: "team-1",
        teamName: "Acme",
        environmentId: "env-acme",
      },
    ];
    renderPanel([
      row("mine", { environmentId: null }),
      row("acme-box", { environmentId: "env-acme" }),
    ]);
    const search = (): HTMLInputElement =>
      screen.getByTestId<HTMLInputElement>("sandboxes-search");
    const pickTeam = (): void =>
      act(() =>
        useSettingsEnvironmentPickStore
          .getState()
          .setPick({ kind: "team", environmentId: "env-acme" }),
      );
    searchFor("mine");

    pickTeam();
    expect(search().value).toBe("");
    searchFor("acme");

    act(() =>
      useSettingsEnvironmentPickStore.getState().setPick(PERSONAL_PICK),
    );
    expect(search().value).toBe("mine");
    pickTeam();
    expect(search().value).toBe("acme");
  });

  it("stages this configuration's New sandbox row on a new task's tab from New task, creating nothing", async () => {
    useStagedSandboxStore.setState({ bySurface: {} });
    mocks.catalogue = CATALOGUE;
    // Settings is open as a tab of its own, the selected one.
    await withSettingsTabSelected();
    renderPanel([]);

    fireEvent.click(screen.getByRole("button", { name: "New task" }));

    // A new task's draft tab is selected, not only routed to.
    const selected = useTabsStore.getState().activeItemId;
    expect(selected).not.toBe(tabItemId(SETTINGS_REF));
    const draftId = useLandingDraftStore.getState().activeDraftId;
    if (draftId === null) throw new Error("expected a new task's draft");
    expect(selected).toBe(tabItemId({ kind: "draft", id: draftId }));
    expect(navigations).toContainEqual(
      expect.objectContaining({
        to: "/draft/$draftId",
        params: { draftId },
      }),
    );

    const stage = readStagedSandbox("landing:window-test");
    expect(stage?.phase).toBe("staged");
    expect(stage?.target).toMatchObject({
      kind: "new",
      configuration: { kind: "personal" },
      shape: { os: "linux", cpus: 2, memoryMb: 4096, region: "us-east" },
    });
    useStagedSandboxStore.setState({ bySurface: {} });
  });

  it("opens an ordinary staged draft from Settings without setup origin", async () => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-me", username: "me" },
    });
    mocks.configurations = [
      { kind: "personal" },
      {
        kind: "team",
        teamId: "team-acme",
        teamName: "Acme",
        environmentId: TEAM_ENV,
      },
    ];
    mocks.catalogue = CATALOGUE;
    mocks.setupDataByOs.set("linux", { settings: setupSettings, builds: [] });
    host.environments = [
      {
        ...descriptor(TEAM_ENV, "organization", "team-acme", "editor"),
        label: "Acme",
      },
    ];
    await withSettingsTabSelected();
    act(() => {
      useSettingsEnvironmentPickStore
        .getState()
        .setPick({ kind: "team", environmentId: TEAM_ENV });
    });
    renderPanel([]);
    openTab("Setup");

    fireEvent.click(
      await screen.findByRole("button", { name: "Set up with an agent" }),
    );

    const draftId = useLandingDraftStore.getState().activeDraftId;
    if (draftId === null) throw new Error("expected Settings to open a draft");
    const draft = useLandingDraftStore
      .getState()
      .drafts.find((entry) => entry.id === draftId);
    if (draft === undefined) throw new Error("expected the opened draft row");
    expect(draft.content.content?.[0]).toEqual({
      type: "paragraph",
      content: [{ type: "text", text: "Set up this environment." }],
    });
    expect(draft.settings).toBeNull();
    expect(draft.sandboxSetupOrigin).toBeUndefined();
    expect(readStagedSandbox(landingDraftOwnSurfaceKey(draftId))).toMatchObject(
      {
        phase: "staged",
        target: {
          kind: "new",
          configuration: {
            kind: "team",
            teamId: "team-acme",
            teamName: "Acme",
          },
          shape: { os: "linux" },
        },
      },
    );
    expect(mocks.close).toHaveBeenCalledOnce();
  });

  it("shows Set up with an agent once while several sandboxes are awake", async () => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-me", username: "me" },
    });
    mocks.configurations = [
      { kind: "personal" },
      {
        kind: "team",
        teamId: "team-acme",
        teamName: "Acme",
        environmentId: TEAM_ENV,
      },
    ];
    mocks.catalogue = CATALOGUE;
    mocks.setupDataByOs.set("linux", { settings: setupSettings, builds: [] });
    host.environments = [
      {
        ...descriptor(TEAM_ENV, "organization", "team-acme", "editor"),
        label: "Acme",
      },
    ];
    await withSettingsTabSelected();
    act(() => {
      useSettingsEnvironmentPickStore
        .getState()
        .setPick({ kind: "team", environmentId: TEAM_ENV });
    });
    renderPanel([
      row("a", { state: "awake", environmentId: TEAM_ENV }),
      row("b", { state: "awake", environmentId: TEAM_ENV }),
      row("c", { state: "awake", environmentId: TEAM_ENV }),
    ]);
    openTab("Setup");

    expect(
      await screen.findAllByRole("button", { name: "Set up with an agent" }),
    ).toHaveLength(1);
    for (const id of ["a", "b", "c"]) {
      expect(
        within(rowOf(id)).queryByRole("button", {
          name: "Set up with an agent",
        }),
      ).toBeNull();
    }
  });

  it("opens the offer as an editable draft with persisted origin and target", async () => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-me", username: "me" },
    });
    mocks.personalEnvironmentId = PERSONAL_ENV;
    mocks.catalogue = CATALOGUE;
    host.environments = [descriptor(PERSONAL_ENV, "user", "user-me", "owner")];
    await withSettingsTabSelected();
    renderUi(
      <SandboxSetupOffer
        repository={setupRepository}
        origin={{
          hostId: "host-origin",
          epicId: "epic-origin",
        }}
        target={{ environmentId: PERSONAL_ENV, os: "linux" }}
        settings={setupSettings}
        builds={[]}
        review={null}
        showDescription
      />,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Set up" }));

    const draftId = useLandingDraftStore.getState().activeDraftId;
    if (draftId === null) throw new Error("expected the offer to open a draft");
    const readDraft = () =>
      useLandingDraftStore
        .getState()
        .drafts.find((entry) => entry.id === draftId);
    const draft = readDraft();
    if (draft === undefined) throw new Error("expected the opened draft row");
    expect(draft.content.content?.[0]).toEqual({
      type: "paragraph",
      content: [
        {
          type: "text",
          text: "Set up acme/api for this environment.",
        },
      ],
    });
    expect(draft.settings).toBeNull();
    expect(draft.sandboxSetupOrigin).toEqual({
      hostId: "host-origin",
      epicId: "epic-origin",
      environmentId: PERSONAL_ENV,
      repository: setupRepository,
    });
    expect(readStagedSandbox(landingDraftOwnSurfaceKey(draftId))).toMatchObject(
      {
        phase: "staged",
        target: {
          kind: "new",
          configuration: { kind: "personal" },
          shape: { os: "linux" },
        },
      },
    );

    act(() => {
      useLandingDraftStore.getState().setDraftContent(
        draftId,
        {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "Edited prompt" }],
            },
          ],
        },
        null,
      );
    });
    expect(readDraft()?.content.content?.[0]).toEqual({
      type: "paragraph",
      content: [{ type: "text", text: "Edited prompt" }],
    });
    expect(readDraft()?.sandboxSetupOrigin).toEqual(draft.sandboxSetupOrigin);

    const persisted: unknown = JSON.parse(
      localStorage.getItem(browserLandingDraftKey()) ?? "null",
    );
    expect(persisted).toHaveProperty("state.drafts[0].id", draftId);
    expect(persisted).toHaveProperty(
      "state.drafts[0].sandboxSetupOrigin",
      draft.sandboxSetupOrigin,
    );
    expect(persisted).toHaveProperty(
      "state.drafts[0].sandboxSetupStage.picked",
      null,
    );
    expect(persisted).toHaveProperty(
      "state.drafts[0].sandboxSetupStage.opened.kind",
      "new",
    );
    await useLandingDraftStore.persist.rehydrate();
    const rehydratedDraft = readDraft();
    if (rehydratedDraft === undefined)
      throw new Error("expected the offered draft to rehydrate");
    expect(rehydratedDraft.id).toBe(draftId);
    expect(rehydratedDraft.sandboxSetupOrigin).toEqual(
      draft.sandboxSetupOrigin,
    );
    expect(rehydratedDraft.sandboxSetupStage).toEqual(draft.sandboxSetupStage);
  });

  it("stages the configuration's item, periods included, from New task when the person picked nothing", async () => {
    useStagedSandboxStore.setState({ bySurface: {} });
    mocks.catalogue = LISTED_CATALOGUE;
    host.items = {
      [PERSONAL_ENV]: [
        defaultsItem({ ...SANDBOX_DEFAULTS_VALUE, idleMinutes: 2 }, 1),
      ],
    };
    useSandboxShapeMemoryStore.getState().remember("laptop", "personal", {
      os: "linux",
      cpus: 2,
      memoryMb: 4096,
      diskMb: null,
      region: "us-east",
      idleMinutes: 90,
      destroyAfterRestingMinutes: 60,
    });
    await withSettingsTabSelected();
    renderPanel([]);
    openTab("Defaults");
    await waitFor(() => {
      expect(
        screen.getByTestId("sandboxes-defaults-idle-input"),
      ).toHaveProperty("value", "2");
    });
    openTab(LIST_TAB);

    fireEvent.click(screen.getByRole("button", { name: "New task" }));

    expect(readStagedSandbox("landing:window-test")?.target).toMatchObject({
      kind: "new",
      shape: {
        cpus: 4,
        memoryMb: 8192,
        idleMinutes: 2,
        destroyAfterRestingMinutes: null,
      },
    });
    useStagedSandboxStore.setState({ bySurface: {} });
  });

  it("shows starter, keeper and task details with one inline Details control", async () => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-me", username: "me" },
    });
    mocks.realActions = true;
    renderPanel([
      row("sbx-kept", {
        displayName:
          "A sandbox name that must stay completely visible on one wrapping line",
        burst: false,
        createdByAgentId: "agent-1",
        createdByAgentName: "Planner",
        createdByTaskTitle: "Sandbox setup",
        createdBy: null,
        keptBy: { userId: "user-me", displayName: "Me" },
      }),
    ]);

    const kept = rowOf("sbx-kept");
    const name = within(kept).getByTestId("sandboxes-row-name");
    expect(name.textContent).toBe(
      "A sandbox name that must stay completely visible on one wrapping line",
    );
    expect(within(kept).getByText("Started by Planner")).toBeTruthy();
    expect(within(kept).getByText("Kept by you")).toBeTruthy();
    expect(kept.textContent).toContain("created by Planner for Sandbox setup");
    expect(kept.textContent).not.toContain("For task");
    await userEvent.click(
      within(kept).getByRole("button", { name: "Details" }),
    );
    expect(useSandboxDetailsStore.getState().sandboxId).toBe("sbx-kept");
    await userEvent.click(
      within(kept).getByRole("button", { name: /^More actions for/ }),
    );
    const menu = await screen.findByTestId("sandbox-row-menu-content");
    expect(
      within(menu).queryByRole("menuitem", { name: "Details" }),
    ).toBeNull();
    useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  });

  describe("inline session details", () => {
    const AWAKE = row("sbx-awake", { state: "awake" });

    it("shows the live session count and names on the row", () => {
      mocks.report = liveSessionReport(
        {
          agents: [agentSessionFixture({ name: "Planner", working: true })],
          terminals: [terminalSessionFixture({ name: "make watch" })],
        },
        true,
      );
      renderPanel([AWAKE]);

      expect(
        within(rowOf("sbx-awake")).getByTestId("sandboxes-row-sessions")
          .textContent,
      ).toContain("2 sessions running");
      expect(within(rowOf("sbx-awake")).getByText("Planner")).toBeTruthy();
      expect(within(rowOf("sbx-awake")).getByText("make watch")).toBeTruthy();
    });

    it("shows an empty live report without inventing session names", () => {
      mocks.report = liveSessionReport({ agents: [], terminals: [] }, false);
      renderPanel([AWAKE]);

      expect(
        within(rowOf("sbx-awake")).queryByTestId("sandboxes-row-session-pill"),
      ).toBeNull();
    });

    it("shows that the session count is unknown", () => {
      renderPanel([AWAKE]);

      expect(
        within(rowOf("sbx-awake")).getByText(/Sessions unknown/u),
      ).toBeTruthy();
    });
  });

  describe("a row's session notice follows its own state, not the public grouping", () => {
    const NOTICE = "sandboxes-row-session-notice";

    it.each([
      { state: "starting", word: "Starting" },
      { state: "resuming", word: "Resuming" },
    ] as const)(
      "says Restarting beside its own $word badge for a $state row grouped under awake",
      ({ state, word }) => {
        renderPanel([
          row("sbx-retry", {
            state,
            operation: sandboxOperationFixture({
              fromState: state === "starting" ? "stopped" : "suspended",
              state,
              outcomeDetail: "wake-retry",
            }),
          }),
        ]);

        expect(
          within(rowOf("sbx-retry")).getByTestId("sandboxes-row-state")
            .textContent,
        ).toBe(word);
        expect(within(rowOf("sbx-retry")).getByTestId(NOTICE).textContent).toBe(
          "Restarting your sandbox",
        );
      },
    );

    it("says the session expired for a resuming row that a conversion is stopping", () => {
      renderPanel([
        row("sbx-converting", {
          state: "resuming",
          operation: sandboxOperationFixture({
            state: "resuming",
            outcomeDetail: "suspended-session-expiry",
          }),
        }),
      ]);

      expect(
        within(rowOf("sbx-converting")).getByTestId(NOTICE).textContent,
      ).toBe("Your paused session has expired. Your sandbox is being stopped.");
    });

    it("says the session was lost, and that the files are unchanged, for a stopped row that is also frozen", () => {
      renderPanel([
        row("sbx-lost-frozen", {
          state: "stopped",
          frozen: true,
          frozenAt: 1,
          operation: sandboxOperationFixture({
            state: "stopped",
            outcomeDetail: "suspended-session-lost",
          }),
        }),
      ]);

      expect(
        within(rowOf("sbx-lost-frozen")).getByTestId(NOTICE).textContent,
      ).toBe(
        "Your paused session was lost when your sandbox stopped. Your files are unchanged.",
      );
    });

    it("says nothing for a stopped row whose last operation was an ordinary stop", () => {
      renderPanel([
        row("sbx-plain-stop", {
          state: "stopped",
          operation: sandboxOperationFixture({
            state: "stopped",
            outcomeDetail: null,
          }),
        }),
      ]);

      expect(within(rowOf("sbx-plain-stop")).queryByTestId(NOTICE)).toBeNull();
    });
  });

  describe("the strip's day total", () => {
    const TEAM_DAY_ENV = "env-team-day";
    const TEAM_DAY = {
      kind: "team",
      teamId: "team-1",
      teamName: "Acme",
      environmentId: TEAM_DAY_ENV,
    } as const;

    function costsOf(
      todayByEnvironment: UserSandboxCost["todayByEnvironment"],
      rowTodayMc: number,
    ): UserSandboxCost {
      return {
        sandboxes: [
          {
            sandboxId: "sbx-a",
            currentRateMillicreditsPerHour: 120,
            state: "awake",
            frozen: false,
            charged: {
              computeMillicredits: 0,
              storageMillicredits: 0,
              sinceCreatedAt: 0,
            },
            pendingMillicredits: 0,
            segments: [],
            todayMillicredits: rowTodayMc,
            todayAwakeMs: null,
            history: [],
            keptFilesMillicredits: null,
          },
        ],
        awakeBurnMillicreditsPerHour: 120,
        todayYoursMillicredits: 0,
        todayByEnvironment,
      };
    }

    it("sums the environments that are none of the viewer's teams' for Personal, destroyed sandboxes included", () => {
      mocks.configurations = [{ kind: "personal" }, TEAM_DAY];
      mocks.costs = costsOf(
        [
          {
            environmentId: "env-personal",
            todayMillicredits: 300,
            todayYoursMillicredits: 300,
          },
          {
            environmentId: "env-other",
            todayMillicredits: 200,
            todayYoursMillicredits: 200,
          },
          {
            environmentId: TEAM_DAY_ENV,
            todayMillicredits: 5_000,
            todayYoursMillicredits: 700,
          },
        ],
        // The listed row's own day: the total is the server's, not this.
        20,
      );
      renderPanel([row("sbx-a", {})]);

      expect(strip().textContent).toContain("$0.50 today");
    });

    it("reads the team's own environment for a team", () => {
      mocks.configurations = [{ kind: "personal" }, TEAM_DAY];
      host.environments = [
        descriptor(PERSONAL_ENV, "user", "u1", "owner"),
        descriptor(TEAM_DAY_ENV, "organization", "team-1", "viewer"),
      ];
      useSettingsEnvironmentPickStore.setState({
        pick: { kind: "team", environmentId: TEAM_DAY_ENV },
      });
      mocks.costs = costsOf(
        [
          {
            environmentId: "env-personal",
            todayMillicredits: 300,
            todayYoursMillicredits: 300,
          },
          {
            environmentId: TEAM_DAY_ENV,
            todayMillicredits: 5_000,
            todayYoursMillicredits: 700,
          },
        ],
        20,
      );
      renderPanel([row("sbx-a", { environmentId: TEAM_DAY_ENV })]);

      expect(strip().textContent).toContain("$5.00 today");
    });

    it("falls back to the listed rows' sum when the server sends no per-environment totals", () => {
      mocks.costs = costsOf([], 20);
      renderPanel([row("sbx-a", {})]);

      expect(strip().textContent).toContain("$0.02 today");
    });

    it("says No sandboxes yet. on an empty Personal list, with the strip only once something was spent today", () => {
      function spentToday(todayMillicredits: number): UserSandboxCost {
        return costsOf(
          [
            {
              environmentId: "env-personal",
              todayMillicredits,
              todayYoursMillicredits: todayMillicredits,
            },
          ],
          0,
        );
      }
      mocks.costs = spentToday(0);
      renderPanel([]);

      expect(screen.getByTestId("sandboxes-empty").textContent).toContain(
        "No sandboxes yet.",
      );
      expect(screen.queryByTestId("sandboxes-summary")).toBeNull();

      cleanup();
      mocks.costs = spentToday(300);
      renderPanel([]);

      expect(screen.getByTestId("sandboxes-empty").textContent).toContain(
        "No sandboxes yet.",
      );
      expect(strip().textContent).toContain("$0.30 today");
    });
  });

  describe("a team row's credits", () => {
    const ACME = {
      kind: "team",
      teamId: "team-1",
      teamName: "Acme",
      environmentId: TEAM_ENV,
    } as const;
    const PAYER = { userId: "user-payer", displayName: "Priya" };

    function viewAs(userId: string): void {
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId, username: userId },
      });
      mocks.configurations = [ACME];
      host.environments = [
        descriptor(TEAM_ENV, "organization", "team-1", "editor"),
      ];
      useSettingsEnvironmentPickStore.setState({
        pick: { kind: "team", environmentId: TEAM_ENV },
      });
    }

    function clockOf(id: string): string {
      return within(rowOf(id)).getByTestId("sandboxes-row-clock").textContent;
    }

    function shapeOf(id: string): string {
      const line = within(rowOf(id)).getByText((_content, element) => {
        if (element === null || element.tagName !== "P") return false;
        return element.textContent.startsWith("Linux ·");
      });
      return line.textContent;
    }

    it("names the team's credits and has no Paid by badge for either member", () => {
      const awake = row("sbx-paid", {
        state: "awake",
        environmentId: TEAM_ENV,
        wakePayer: PAYER,
      });
      viewAs(PAYER.userId);
      renderPanel([awake]);
      expect(within(rowOf(awake.id)).queryByText(/Paid by/)).toBeNull();
      expect(shapeOf(awake.id)).toContain("uses Acme's credits");
      expect(tab(/^Acme's sandboxes/)).toBeTruthy();
      expect(
        screen.getByText(
          "Cloud machines your team's agents and shells run on.",
        ),
      ).toBeTruthy();
      cleanup();

      viewAs("user-other");
      renderPanel([awake]);
      expect(within(rowOf(awake.id)).queryByText(/Paid by/)).toBeNull();
      expect(shapeOf(awake.id)).toBe(
        "Linux · 2 vCPU · 4 GB · $0.12 an hour while awake · uses Acme's credits",
      );
      expect(within(rowOf(awake.id)).queryByText(/a member/)).toBeNull();
    });

    it("keeps team credits and setup evidence without a personal charge claim when another member woke the sandbox", () => {
      viewAs("user-other");
      const sandbox = row("team-setup-failed", {
        state: "awake",
        environmentId: TEAM_ENV,
        guestConfigured: false,
        wakePayer: PAYER,
      });
      renderPanel([sandbox]);

      const failed = within(rowOf(sandbox.id));
      expect(shapeOf(sandbox.id)).toContain("uses Acme's credits");
      expect(failed.getByText("Sandbox setup did not apply.")).toBeTruthy();
      expect(failed.queryByText(/you pay while it is awake/i)).toBeNull();
    });

    it("shows no Paid by badge on a personal row, a resting row, or an unnamed payer", () => {
      renderPanel([row("sbx-personal", { state: "awake", wakePayer: PAYER })]);
      expect(within(rowOf("sbx-personal")).queryByText(/Paid by/)).toBeNull();
      cleanup();

      viewAs("user-other");
      const resting = row("sbx-rest-badge", {
        state: "suspended",
        environmentId: TEAM_ENV,
        wakePayer: PAYER,
      });
      renderPanel([resting]);
      expect(within(rowOf(resting.id)).queryByText(/Paid by/)).toBeNull();
      cleanup();

      const unnamed = row("sbx-unnamed", {
        state: "awake",
        environmentId: TEAM_ENV,
        wakePayer: { userId: "user-hidden", displayName: null },
      });
      renderPanel([unnamed]);
      expect(within(rowOf(unnamed.id)).queryByText(/Paid by/)).toBeNull();
      expect(within(rowOf(unnamed.id)).queryByText(/a member/)).toBeNull();
      expect(shapeOf(unnamed.id)).not.toContain("paid by");
      expect(shapeOf(unnamed.id)).toBe(
        "Linux · 2 vCPU · 4 GB · $0.12 an hour while awake · uses Acme's credits",
      );
    });

    it("names team storage and credits when the payer has no display name", () => {
      viewAs("user-other");
      const resting = row("sbx-unnamed-rest", {
        state: "suspended",
        environmentId: TEAM_ENV,
        wakePayer: { userId: "user-hidden", displayName: null },
      });
      renderPanel([resting]);
      expect(clockOf(resting.id)).toContain("storage uses Acme's credits");
      expect(clockOf(resting.id)).not.toContain("a member");
      expect(shapeOf(resting.id)).toBe(
        "Linux · 2 vCPU · 4 GB · $0.12 an hour while awake · uses Acme's credits",
      );
      expect(shapeOf(resting.id)).not.toContain(
        "waking it makes you the payer",
      );
      expect(
        within(rowOf(resting.id)).queryByTestId(
          "sandboxes-row-payer-consequence",
        ),
      ).toBeNull();
      cleanup();

      const awake = row("sbx-unnamed-awake", {
        state: "awake",
        environmentId: TEAM_ENV,
        wakePayer: { userId: "user-hidden", displayName: null },
      });
      renderPanel([awake]);
      expect(within(rowOf(awake.id)).queryByText(/Paid by/)).toBeNull();
      expect(within(rowOf(awake.id)).queryByText(/a member/)).toBeNull();
      expect(shapeOf(awake.id)).toBe(
        "Linux · 2 vCPU · 4 GB · $0.12 an hour while awake · uses Acme's credits",
      );
    });

    it("names team storage and credits for a resting row despite its previous payer", () => {
      const resting = row("sbx-resting", {
        state: "suspended",
        environmentId: TEAM_ENV,
        wakePayer: PAYER,
      });
      viewAs(PAYER.userId);
      renderPanel([resting]);
      expect(clockOf(resting.id)).toContain("storage uses Acme's credits");
      expect(clockOf(resting.id)).not.toContain("Storage uses");
      expect(shapeOf(resting.id)).toBe(
        "Linux · 2 vCPU · 4 GB · $0.12 an hour while awake · uses Acme's credits",
      );
      expect(shapeOf(resting.id)).not.toContain(
        "waking it makes you the payer",
      );
      expect(
        within(rowOf(resting.id)).queryByTestId(
          "sandboxes-row-payer-consequence",
        ),
      ).toBeNull();
      expect(within(rowOf(resting.id)).queryByText(/Paid by/)).toBeNull();
      cleanup();

      viewAs("user-other");
      renderPanel([resting]);
      expect(clockOf(resting.id)).toContain("storage uses Acme's credits");
      expect(clockOf(resting.id)).not.toContain("Resuming changes the payer");
      expect(shapeOf(resting.id)).toBe(
        "Linux · 2 vCPU · 4 GB · $0.12 an hour while awake · uses Acme's credits",
      );
      expect(
        within(rowOf(resting.id)).queryByTestId(
          "sandboxes-row-payer-consequence",
        ),
      ).toBeNull();
    });

    it("names team storage with no wake payer and preserves personal storage wording", () => {
      viewAs("user-other");
      const unnamed = row("sbx-no-payer", {
        state: "stopped",
        environmentId: TEAM_ENV,
        wakePayer: null,
      });
      renderPanel([unnamed]);
      expect(clockOf(unnamed.id)).toContain("storage uses Acme's credits");
      expect(shapeOf(unnamed.id)).toBe(
        "Linux · 2 vCPU · 4 GB · $0.12 an hour while awake · uses Acme's credits",
      );
      expect(shapeOf(unnamed.id)).not.toContain(
        "waking it makes you the payer",
      );
      cleanup();

      useAuthStore.setState({ status: "signed-out", contextMetadata: null });
      mocks.configurations = [{ kind: "personal" }];
      host.environments = [descriptor(PERSONAL_ENV, "user", "u1", "owner")];
      useSettingsEnvironmentPickStore.setState({ pick: PERSONAL_PICK });
      mocks.personalEnvironmentId = PERSONAL_ENV;
      const personal = row("sbx-personal-rest", {
        state: "suspended",
        environmentId: PERSONAL_ENV,
      });
      renderPanel([personal]);
      expect(clockOf(personal.id)).toContain("storage uses your credits");
      expect(shapeOf(personal.id)).not.toContain(
        "waking it makes you the payer",
      );
      expect(within(rowOf(personal.id)).queryByText(/Paid by/)).toBeNull();
    });

    it("names the team's frozen credits once before Resume", () => {
      const frozen = row("sbx-frozen-payer", {
        state: "suspended",
        frozen: true,
        frozenAt: Date.UTC(2026, 9, 20),
        environmentId: TEAM_ENV,
        wakePayer: PAYER,
      });
      viewAs("user-other");
      renderPanel([frozen]);

      const frozenRow = rowOf(frozen.id);
      const consequence = within(frozenRow).getByTestId(
        "sandboxes-row-payer-consequence",
      );
      expect(consequence.textContent).toBe("Acme's credits ran out.");
      expect(frozenRow.textContent).not.toContain("Resuming changes the payer");
      expect(frozenRow.textContent).not.toContain(
        "waking it makes you the payer",
      );
      expect(frozenRow.textContent).not.toContain("storage uses");
      expect(
        within(frozenRow).getByText(
          "Linux · 2 vCPU · 4 GB · $0.12 an hour while awake · uses Acme's credits",
        ),
      ).toBeTruthy();
      expect(within(frozenRow).queryByText(/Paid by/)).toBeNull();
      expect(within(frozenRow).getByTestId("row-primary").textContent).toBe(
        "Resume",
      );
      expect(
        within(frozenRow).getByTestId("sandboxes-row-clock").textContent,
      ).toBe(
        `Will be removed on ${formatSandboxDate(frozenDestroyAt(frozen.frozenAt ?? 0), false)}`,
      );
    });
  });

  it.each([false, true])(
    "shows another member's destroy before frozen=%s, then removes the row when the list drops it",
    (frozen) => {
      mocks.configurations = [
        {
          kind: "team",
          teamId: "t1",
          teamName: "Acme",
          environmentId: TEAM_ENV,
        },
      ];
      mocks.sessionFailed = true;
      const sandbox = row("sbx-gone", {
        state: "destroying",
        frozen,
        environmentId: TEAM_ENV,
      });
      mocks.sandboxes = [sandbox];
      const panel = renderUi(<SandboxesSettingsPanel />);
      const destroying = rowOf(sandbox.id);
      expect(
        within(destroying).getByTestId("sandboxes-row-state").textContent,
      ).toBe("Destroying");
      if (frozen) {
        expect(
          within(destroying).queryByTestId("sandboxes-row-clock"),
        ).toBeNull();
      } else {
        expect(
          within(destroying).getByTestId("sandboxes-row-clock").textContent,
        ).toBe("Pending.");
      }
      expect(
        within(destroying).queryByTestId("sandboxes-row-sessions"),
      ).toBeNull();

      // GET /api/sandboxes excludes destroyed rows.
      mocks.sandboxes = [];
      panel.rerender(<SandboxesSettingsPanel />);
      expect(screen.queryByTestId("sandboxes-row")).toBeNull();
    },
  );

  it("keeps Resume pending through the awake ACK until the host reports", () => {
    const sandbox = row("sbx-resume", { state: "resuming" });
    mocks.sandboxes = [sandbox];
    mocks.resumePending = true;
    // A previous wake's count must not accompany this pending line.
    mocks.report = { kind: "stale", count: 4, at: Date.now() };
    const panel = renderUi(<SandboxesSettingsPanel />);
    const clock = (): string =>
      within(rowOf(sandbox.id)).getByTestId("sandboxes-row-clock").textContent;
    expect(clock()).toBe("Pending.");
    expect(
      within(rowOf(sandbox.id)).queryByTestId("sandboxes-row-sessions"),
    ).toBeNull();

    mocks.sandboxes = [{ ...sandbox, state: "awake" }];
    mocks.sessionFailed = true;
    panel.rerender(<SandboxesSettingsPanel />);
    expect(clock()).toBe("Pending.");

    mocks.resumePending = false;
    mocks.sessionFailed = false;
    mocks.report = liveSessionReport({ agents: [], terminals: [] }, false);
    panel.rerender(<SandboxesSettingsPanel />);
    expect(clock()).not.toBe("Pending.");
    expect(
      within(rowOf(sandbox.id)).getByTestId("sandboxes-row-sessions")
        .textContent,
    ).toContain("0 sessions running");

    // Lifecycle state changes always take over from the pending wake.
    mocks.resumePending = false;
    mocks.sandboxes = [{ ...sandbox, state: "stopped" }];
    panel.rerender(<SandboxesSettingsPanel />);
    expect(clock()).toContain("Stopped");
  });

  it("yields an unanswered Resume to the lifecycle-confirmed unreachable line", async () => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "u-viewer", username: "viewer" },
    });
    mocks.realSessions = true;
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    const resuming = row("sbx-resume-unreachable", { state: "resuming" });
    const awake = { ...resuming, state: "awake" } satisfies SandboxSummary;
    const online = sandboxHostEntry(resuming.hostId, null);
    mocks.entry = online;
    const confirmation = Promise.withResolvers<SandboxListFetchResult>();
    binding.auth.listSandboxes
      .mockResolvedValueOnce({
        kind: "ok",
        response: { sandboxes: [resuming] },
      })
      .mockResolvedValueOnce({ kind: "ok", response: { sandboxes: [awake] } })
      .mockReturnValue(confirmation.promise);
    const page = hostPage();
    const panel = renderUi(<SandboxesSettingsPanel />);
    const clock = (): string =>
      within(rowOf(resuming.id)).getByTestId("sandboxes-row-clock").textContent;
    await waitFor(() => expect(host.status).toHaveBeenCalledTimes(1));
    expect(clock()).toBe("Pending.");

    await act(() =>
      page.queryClient.invalidateQueries({
        queryKey: sandboxQueryKeys.list(binding.auth, "u-viewer"),
      }),
    );
    expect(clock()).toBe("Pending.");

    const offline: RemoteHostDirectoryEntry = {
      ...online,
      transportDialability: "not-dialable",
      remoteStatus: { ...online.remoteStatus, connectivity: "offline" },
    };
    mocks.entry = offline;
    panel.rerender(<SandboxesSettingsPanel />);
    await waitFor(() =>
      expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(3),
    );
    // Losing the host alone does not replace the pending lifecycle line.
    expect(clock()).toBe("Pending.");
    await act(async () => {
      confirmation.resolve({ kind: "ok", response: { sandboxes: [awake] } });
      await confirmation.promise;
    });
    // host.status is still unanswered; the fresh lifecycle read owns this verdict.
    await waitFor(() =>
      expect(clock()).toBe("Running, but Traycer can't connect"),
    );
  });

  it.each(["destroying", "awake", "destroyed"] as const)(
    "checks a stale awake row's lifecycle on host loss before presenting %s",
    async (nextState) => {
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: "u-viewer", username: "viewer" },
      });
      const binding = createFakeSandboxBinding();
      mocks.binding = binding;
      const sandbox = row("sbx-team", {
        state: "awake",
        environmentId: TEAM_ENV,
      });
      mocks.configurations = [
        {
          kind: "team",
          teamId: "t1",
          teamName: "Acme",
          environmentId: TEAM_ENV,
        },
      ];
      const online = sandboxHostEntry(sandbox.hostId, {
        id: "t1",
        name: "Acme",
      });
      mocks.entry = online;
      binding.auth.listSandboxes.mockResolvedValueOnce({
        kind: "ok",
        response: { sandboxes: [sandbox] },
      });
      const answer = Promise.withResolvers<SandboxListFetchResult>();
      binding.auth.listSandboxes.mockReturnValue(answer.promise);
      const page = hostPage();
      const panel = renderUi(<SandboxesSettingsPanel />);
      const initialRow = await screen.findByTestId("sandboxes-row");
      const lifecycle = within(initialRow).getByTestId(
        "sandboxes-row-clock",
      ).textContent;
      expect(page.queryClient.getMutationCache().getAll()).toEqual([]);

      // Both a missing row and an offline registry row must check the server.
      const gone: RemoteHostDirectoryEntry | null =
        nextState === "awake"
          ? {
              ...online,
              transportDialability: "not-dialable",
              remoteStatus: { ...online.remoteStatus, connectivity: "offline" },
            }
          : null;
      mocks.entry = gone;
      panel.rerender(<SandboxesSettingsPanel />);
      await waitFor(() =>
        expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2),
      );
      expect(
        within(rowOf(sandbox.id)).getByTestId("sandboxes-row-clock")
          .textContent,
      ).toBe(lifecycle);

      // A flapping directory joins the outstanding read, never cancels/restarts it.
      mocks.entry = online;
      panel.rerender(<SandboxesSettingsPanel />);
      mocks.entry = gone;
      panel.rerender(<SandboxesSettingsPanel />);
      expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2);
      expect(
        within(rowOf(sandbox.id)).getByTestId("sandboxes-row-clock")
          .textContent,
      ).toBe(lifecycle);

      await act(async () => {
        answer.resolve({
          kind: "ok",
          response: {
            sandboxes:
              nextState === "destroyed"
                ? []
                : [{ ...sandbox, state: nextState }],
          },
        });
        await answer.promise;
      });
      if (nextState === "destroyed") {
        await waitFor(() =>
          expect(screen.queryByTestId("sandboxes-row")).toBeNull(),
        );
      } else {
        const expected =
          nextState === "destroying"
            ? "Pending."
            : "Running, but Traycer can't connect";
        await waitFor(() =>
          expect(
            within(rowOf(sandbox.id)).getByTestId("sandboxes-row-clock")
              .textContent,
          ).toBe(expected),
        );
        panel.rerender(<SandboxesSettingsPanel />);
        expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2);
        if (nextState === "destroying") {
          binding.auth.listSandboxes.mockResolvedValue({
            kind: "ok",
            response: { sandboxes: [] },
          });
          await act(() =>
            page.queryClient.invalidateQueries({
              queryKey: authQueryKeys.registeredHostsAll(),
            }),
          );
          await waitFor(() =>
            expect(screen.queryByTestId("sandboxes-row")).toBeNull(),
          );
        }
      }
    },
  );

  it("keeps lifecycle after a failed status check's list refresh, then uses the next registry read", async () => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "u-viewer", username: "viewer" },
    });
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    const sandbox = row("sbx-status", { state: "awake" });
    mocks.entry = sandboxHostEntry(sandbox.hostId, null);
    binding.auth.listSandboxes.mockResolvedValueOnce({
      kind: "ok",
      response: { sandboxes: [sandbox] },
    });
    const answer = Promise.withResolvers<SandboxListFetchResult>();
    binding.auth.listSandboxes.mockReturnValue(answer.promise);
    const page = hostPage();
    const panel = renderUi(<SandboxesSettingsPanel />);
    const initial = await screen.findByTestId("sandboxes-row");
    const lifecycle = within(initial).getByTestId(
      "sandboxes-row-clock",
    ).textContent;
    mocks.sessionFailed = true;
    panel.rerender(<SandboxesSettingsPanel />);
    await waitFor(() =>
      expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2),
    );
    expect(
      within(rowOf(sandbox.id)).getByTestId("sandboxes-row-clock").textContent,
    ).toBe(lifecycle);
    await act(async () => {
      answer.resolve({ kind: "network-error", detail: "offline" });
      await answer.promise;
    });
    await waitFor(() =>
      expect(
        page.queryClient.getQueryState(
          sandboxQueryKeys.list(binding.auth, "u-viewer"),
        )?.status,
      ).toBe("error"),
    );
    expect(
      within(rowOf(sandbox.id)).getByTestId("sandboxes-row-clock").textContent,
    ).toBe(lifecycle);

    binding.auth.listSandboxes.mockImplementation(() =>
      Promise.resolve({ kind: "ok", response: { sandboxes: [sandbox] } }),
    );
    await act(() =>
      page.queryClient.invalidateQueries({
        queryKey: authQueryKeys.registeredHostsAll(),
      }),
    );
    await waitFor(() =>
      expect(
        within(rowOf(sandbox.id)).getByTestId("sandboxes-row-clock")
          .textContent,
      ).toBe("Running, but Traycer can't connect"),
    );
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(3);
  });

  it("keeps Suspend through a lifecycle answer for another sandbox until a real list read confirms the outage", async () => {
    holdListClock();
    mocks.realActions = true;
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "u-viewer", username: "viewer" },
    });
    const binding = createFakeSandboxBinding();
    mocks.binding = binding;
    const reads = binding.auth.listSandboxes;
    const cachedAwake = row("sbx-cached", {
      state: "awake",
      guestConfigured: false,
    });
    const other = row("sbx-other", { state: "suspended" });
    const destroyedOther = {
      ...other,
      state: "destroyed" as const,
      lastTransitionAt: other.lastTransitionAt + 1,
    };
    mocks.entry = sandboxHostEntry(cachedAwake.hostId, null);
    observeSandboxSetup([mocks.entry], new Set());
    reads
      .mockResolvedValueOnce({
        kind: "ok",
        response: { sandboxes: [cachedAwake, other] },
      })
      .mockResolvedValueOnce({ kind: "network-error", detail: "offline" });
    const page = hostPage();
    const queryKey = sandboxQueryKeys.list(binding.auth, "u-viewer");
    const panel = renderUi(<SandboxesSettingsPanel />);
    const clock = () =>
      within(rowOf(cachedAwake.id)).getByTestId("sandboxes-row-clock")
        .textContent;
    const suspend = () =>
      within(rowOf(cachedAwake.id)).queryByTestId("sandbox-row-suspend");
    const stop = () =>
      within(rowOf(cachedAwake.id)).queryByRole("button", { name: "Stop" });
    await waitFor(() =>
      expect(rowOf(cachedAwake.id).textContent).toContain("SBX-0520"),
    );

    // The host disconnects: the outage's lifecycle read is the second request.
    const offline = offlineSandboxHost(cachedAwake.hostId);
    mocks.entry = offline;
    mocks.sessionFailed = true;
    act(() => observeSandboxSetup([offline], new Set()));
    panel.rerender(<SandboxesSettingsPanel />);
    await waitFor(() => expect(reads).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(page.queryClient.getQueryState(queryKey)?.status).toBe("error"),
    );
    const heldClock = clock();
    expect(heldClock).not.toBe("Running, but Traycer can't connect");
    expect(suspend()).toBeTruthy();
    expect(stop()).toBeNull();

    // A successful Destroy of another sandbox rewrites the list with the old
    // read's provenance: it is not a newer list read for this row.
    await recordSiblingDestroy(
      page.queryClient,
      queryKey,
      destroyedOther,
      () => {
        expect(clock()).toBe(heldClock);
        expect(suspend()).toBeTruthy();
        expect(stop()).toBeNull();
      },
    );
    await waitFor(() =>
      expect(rowOf(other.id).getAttribute("data-state")).toBe("stopped"),
    );
    panel.rerender(<SandboxesSettingsPanel />);
    expect(clock()).toBe(heldClock);
    expect(suspend()).toBeTruthy();
    expect(stop()).toBeNull();
    expect(reads).toHaveBeenCalledTimes(2);

    // A real list read that still lists the row awake confirms the outage.
    reads.mockImplementation(() =>
      Promise.resolve({
        kind: "ok",
        response: { sandboxes: [cachedAwake] },
      }),
    );
    await act(() => page.queryClient.invalidateQueries({ queryKey }));
    await waitFor(() =>
      expect(clock()).toBe("Running, but Traycer can't connect"),
    );
    expect(stop()).toBeTruthy();
    expect(suspend()).toBeNull();
    expectTiedListOutcome(page.queryClient, queryKey, "success");
    expect(reads).toHaveBeenCalledTimes(3);
  });

  describe("a held team pod Retry belongs to its mounted row", () => {
    const POD_ROW = "sbx-pod";
    const ACME: SandboxPageConfiguration = {
      kind: "team",
      teamId: "t-acme",
      teamName: "Acme",
      environmentId: "env-acme",
    };
    const BETA: SandboxPageConfiguration = {
      kind: "team",
      teamId: "t-beta",
      teamName: "Beta",
      environmentId: "env-beta",
    };

    /** Acme's failed pod in a separate team configuration from Beta. */
    function mountHeldRetry(): {
      readonly binding: FakeSandboxBinding;
      readonly answerLookup: () => void;
    } {
      const binding = createFakeSandboxBinding();
      mocks.binding = binding;
      mocks.realActions = true;
      mocks.realAutomation = true;
      mocks.configurations = [{ kind: "personal" }, ACME, BETA];
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: "u1", username: "ada" },
      });
      const pod = row(POD_ROW, {
        kind: "automation",
        state: "failed",
        environmentId: "env-acme",
        displayName: "Automations",
      });
      binding.auth.listSandboxes.mockResolvedValue({
        kind: "ok",
        response: { sandboxes: [pod] },
      });
      const lookups: Array<() => void> = [];
      binding.auth.getSandboxAutomation.mockImplementation((environmentId) => {
        if (environmentId !== "env-acme") {
          return Promise.resolve({
            kind: "ok",
            automation: { available: true, sandbox: null, pods: [] },
          });
        }
        return new Promise((resolve) => {
          lookups.push(() =>
            resolve({
              kind: "ok",
              automation: {
                available: true,
                sandbox: null,
                pods: [
                  {
                    sandbox: pod,
                    ordinal: 2,
                    liveShells: 0,
                    headroom: 1,
                  },
                ],
              },
            }),
          );
        });
      });
      binding.auth.openSandboxAutomation.mockResolvedValue({
        kind: "ok",
        sandbox: { ...pod, state: "awake" },
        settled: true,
      });
      useSettingsEnvironmentPickStore
        .getState()
        .setPick({ kind: "team", environmentId: "env-acme" });
      renderUi(<SandboxesSettingsPanel />);
      return {
        binding,
        answerLookup: () => {
          for (const answer of lookups) answer();
        },
      };
    }

    async function clickRetryHeldInLookup(binding: FakeSandboxBinding) {
      await userEvent.click(await screen.findByTestId("sandbox-row-retry"));
      await waitFor(() => {
        expect(binding.auth.getSandboxAutomation).toHaveBeenCalled();
      });
    }

    /** The held Retry's mutation, with any wake it starts, has finished. */
    async function settleHeldRetry(userId: string): Promise<void> {
      const client = harness?.queryClient;
      if (client === undefined) throw new Error("no page is mounted");
      await waitFor(() => {
        expect(
          client.isMutating({
            mutationKey: sandboxMutationKeys.automationRetry(
              userId,
              "env-acme",
              POD_ROW,
            ),
            exact: true,
          }),
        ).toBe(0);
      });
    }

    it("wakes nothing when the page switches configuration before the lookup answers", async () => {
      const { binding, answerLookup } = mountHeldRetry();
      await clickRetryHeldInLookup(binding);

      act(() => {
        useSettingsEnvironmentPickStore
          .getState()
          .setPick({ kind: "team", environmentId: "env-beta" });
      });
      expect(screen.queryByTestId("sandbox-row-retry")).toBeNull();
      answerLookup();
      await settleHeldRetry("u1");

      expect(binding.auth.openSandboxAutomation).not.toHaveBeenCalled();
      expect(useLandingPanelStore.getState().tabs).toHaveLength(0);
    });

    it("still wakes the pod when a search hides the row whose Retry was pressed", async () => {
      const { binding, answerLookup } = mountHeldRetry();
      await clickRetryHeldInLookup(binding);

      await userEvent.type(screen.getByTestId("sandboxes-search"), "zzz");
      expect(screen.queryByTestId("sandbox-row-retry")).toBeNull();
      answerLookup();
      await settleHeldRetry("u1");

      expect(binding.auth.openSandboxAutomation).toHaveBeenCalledTimes(1);
      expect(binding.auth.openSandboxAutomation).toHaveBeenCalledWith({
        environmentId: "env-acme",
        ordinal: 2,
      });
      expect(useLandingPanelStore.getState().tabs).toHaveLength(0);
    });

    it("wakes nothing when the row unmounts and the account changes before the lookup answers", async () => {
      const { binding, answerLookup } = mountHeldRetry();
      await clickRetryHeldInLookup(binding);

      act(() => {
        useSettingsEnvironmentPickStore
          .getState()
          .setPick({ kind: "team", environmentId: "env-beta" });
      });
      act(() => {
        useAuthStore.setState({
          status: "signed-in",
          contextMetadata: { userId: "u2", username: "grace" },
        });
      });
      answerLookup();
      await settleHeldRetry("u1");

      expect(binding.auth.openSandboxAutomation).not.toHaveBeenCalled();
      expect(useLandingPanelStore.getState().tabs).toHaveLength(0);
    });
  });

  describe("an Automations host that is not created yet", () => {
    const NOT_CREATED: SandboxAutomationResponse = {
      available: true,
      sandbox: null,
      pods: [],
    };
    const OPENED = row("sbx-auto", {
      kind: "automation",
      hostId: "auto-host",
      state: "awake",
    });

    function unstarted(): HTMLElement {
      return screen.getByTestId("sandboxes-row-automations-unstarted");
    }

    it("lists a released Automations row with Open terminal and no menu, and counts it", () => {
      mocks.automation = NOT_CREATED;
      renderPanel([row("sbx-a", {}), row("sbx-b", {})]);

      const automations = unstarted();
      expect(
        within(automations).getByTestId("sandboxes-row-name").textContent,
      ).toBe("Automations");
      expect(
        within(automations).getByTestId("sandboxes-row-state").textContent,
      ).toBe("Not running");
      expect(
        within(automations).getByTestId("sandboxes-row-clock").textContent,
      ).toBe("Files are kept; starts when you open a shell.");
      expect(
        within(automations).getAllByText("Automations").length,
      ).toBeGreaterThan(1);
      expect(
        within(automations).getByText(
          "Runs your long-running shells · agents can't run here",
        ),
      ).toBeTruthy();
      expect(
        within(automations).getByRole("button", { name: "Open terminal" }),
      ).toBeDefined();
      expect(
        within(automations).queryByRole("button", {
          name: /^More actions/,
        }),
      ).toBeNull();
      expect(tabCount()).toBe("3");
      expect(figure("Awake now")).toBe("2of 3 sandboxes");
    });

    it("lists the Automations row ahead of the sandboxes, on page 1 only", () => {
      mocks.automation = NOT_CREATED;
      const boxes = Array.from(
        { length: 10 },
        (_, index) => `box-${index + 10}`,
      );
      renderPanel(boxes.map((id) => row(id, {})));
      expect(names()).toEqual(["Automations", ...boxes.slice(0, 9)]);

      fireEvent.click(screen.getByRole("button", { name: "Page 2" }));

      expect(names()).toEqual(["box-19"]);
    });

    it("matches a Personal automation by its visible name while ordinary names keep their spacing", () => {
      const automation = { ...OPENED, displayName: "Night   shift" };
      const ordinary = row("ordinary", { displayName: "Night shift" });
      renderPanel([automation, ordinary]);

      const search = screen.getByTestId("sandboxes-search");
      fireEvent.change(search, { target: { value: "night   SHIFT" } });
      expect(names()).toEqual([automation.displayName]);

      fireEvent.change(search, { target: { value: "night shift" } });
      expect(names().sort()).toEqual(
        [automation.displayName, ordinary.displayName].sort(),
      );
    });

    it("badges a listed Automations row beside its state", () => {
      renderPanel([OPENED]);
      const listed = rowOf(OPENED.id);
      expect(
        within(listed).getByTestId("sandboxes-row-state").textContent,
      ).toBe("Awake");
      expect(within(listed).getByText("Automations")).toBeTruthy();
    });

    it("describes a team's unstarted Automations host without an hourly price", () => {
      mocks.configurations = [
        { kind: "personal" },
        {
          kind: "team",
          teamId: "team-1",
          teamName: "Acme",
          environmentId: TEAM_ENV,
        },
      ];
      host.environments = [
        descriptor(PERSONAL_ENV, "user", "u1", "owner"),
        descriptor(TEAM_ENV, "organization", "team-1", "editor"),
      ];
      useSettingsEnvironmentPickStore.setState({
        pick: { kind: "team", environmentId: TEAM_ENV },
      });
      mocks.automation = NOT_CREATED;
      renderPanel([]);

      expect(
        within(unstarted()).getByText(
          "Runs Acme's long-running shells · agents can't run here · uses Acme's shared credits, not a member's allowance",
        ),
      ).toBeTruthy();
      expect(
        within(unstarted()).getByTestId("sandboxes-row-state").textContent,
      ).toBe("Not running");
    });

    it("leaves the row out where a filter excludes it", () => {
      mocks.automation = NOT_CREATED;
      renderPanel([row("sbx-a", {})]);
      expect(
        screen.getByTestId("sandboxes-row-automations-unstarted"),
      ).toBeDefined();

      fireEvent.change(screen.getByTestId("sandboxes-search"), {
        target: { value: "build" },
      });

      expect(
        screen.queryByTestId("sandboxes-row-automations-unstarted"),
      ).toBeNull();
    });

    it("stops listing it once the control plane lists the host", () => {
      mocks.automation = NOT_CREATED;
      renderPanel([OPENED]);

      expect(
        screen.queryByTestId("sandboxes-row-automations-unstarted"),
      ).toBeNull();
    });

    it("reserves the first terminal pane and closes Settings before Automations enrollment", () => {
      mocks.automation = NOT_CREATED;
      renderPanel([row("sbx-a", {})]);
      const button = within(unstarted()).getByRole("button", {
        name: "Open terminal",
      });
      fireEvent.click(button);
      const pending = useLandingPanelStore.getState().placeholder;
      expect(pending?.automation).toMatchObject({
        existing: null,
        teamEnvironmentId: null,
      });
      expect(mocks.close).toHaveBeenCalledTimes(1);
      expect(useLandingPanelStore.getState().fallbackLayout).toMatchObject({
        panelOpen: true,
        maximized: true,
      });
      // Network work belongs to the pane, which this Settings test does not mount.
      expect(mocks.openAutomation).not.toHaveBeenCalled();
      fireEvent.click(button);
      expect(useLandingPanelStore.getState().placeholder).toBe(pending);
      expect(mocks.close).toHaveBeenCalledTimes(1);
      expect(
        screen.queryByText("Couldn't open a terminal on Automations."),
      ).toBeNull();
    });

    it("keeps the pane request through row replacement and Settings unmount", () => {
      mocks.automation = NOT_CREATED;
      const panel = renderUi(<SandboxesSettingsPanel />);
      fireEvent.click(
        within(unstarted()).getByRole("button", { name: "Open terminal" }),
      );
      const pending = useLandingPanelStore.getState().placeholder;
      mocks.automation = { available: true, sandbox: OPENED, pods: [] };
      mocks.sandboxes = [OPENED];
      panel.rerender(<SandboxesSettingsPanel />);
      expect(
        screen.queryByTestId("sandboxes-row-automations-unstarted"),
      ).toBeNull();
      expect(useLandingPanelStore.getState().placeholder).toBe(pending);
      panel.unmount();
      expect(useLandingPanelStore.getState().placeholder).toBe(pending);
      expect(useSurfaceHostSelectionStore.getState().selections).toEqual({});
    });
  });

  describe("the page's tabs", () => {
    it("opens on the list", () => {
      renderPanel([]);

      expect(tab(LIST_TAB).getAttribute("aria-selected")).toBe("true");
      expect(
        screen.getByText("Cloud machines your agents and shells run on."),
      ).toBeTruthy();
    });

    it.each([
      {
        way: "the Machine setup route",
        open: async (): Promise<void> => {
          __resetTabNavigationControllerForTesting();
          onTestFinished(__resetTabNavigationControllerForTesting);
          const router = machineSetupRouter("/settings/machine-setup");
          await router.load();
          const { pathname, state } = router.state.location;
          expect(pathname).toBe("/settings/sandboxes");
          tabNavigationController.observeLocation(
            { pathname, state, search: {} },
            "REPLACE",
            router.navigate,
          );
          renderPanel([]);
        },
      },
      {
        way: "a tab remembering Machine setup",
        open: (): Promise<void> => {
          renderUi(<SettingsPanelForSection section="machine-setup" />);
          return Promise.resolve();
        },
      },
      {
        way: "the modal remembering Machine setup",
        open: (): Promise<void> => {
          renderUi(<SettingsModalContent section="machine-setup" />);
          return Promise.resolve();
        },
      },
    ])("opens on Setup from $way", async ({ open }) => {
      await open();

      expect(tab("Setup").getAttribute("aria-selected")).toBe("true");
    });

    it("stays on the list while the Machine setup route is only preloaded", async () => {
      const router = machineSetupRouter("/settings/sandboxes");
      await router.load();
      renderPanel([]);

      await act(async () => {
        await router.preloadRoute({ to: "/settings/machine-setup" });
      });

      expect(tab(LIST_TAB).getAttribute("aria-selected")).toBe("true");
    });

    it("keeps an unsaved defaults edit through a visit to another tab", async () => {
      mocks.catalogue = CATALOGUE;
      renderPanel([]);
      openTab("Defaults");
      fireEvent.change(
        await screen.findByTestId("sandboxes-defaults-idle-input"),
        { target: { value: "77" } },
      );

      openTab(LIST_TAB);
      openTab("Defaults");

      expect(
        screen.getByTestId("sandboxes-defaults-idle-input"),
      ).toHaveProperty("value", "77");
    });

    it("keeps the segment, search and page through another tab and reopening, until the account changes", () => {
      mocks.sandboxes = [
        ...Array.from({ length: 11 }, (_, index) =>
          row(`box-${index + 10}`, { state: "suspended" }),
        ),
        row("box-awake", {}),
        row("other", { state: "suspended" }),
      ];
      const first = renderUi(<SandboxesSettingsPanel />);
      fireEvent.click(segment("Asleep"));
      searchFor("box");
      fireEvent.click(screen.getByRole("button", { name: "Page 2" }));
      const expectKept = (): void => {
        expect(names()).toEqual(["box-20"]);
        expect(segment("Asleep").getAttribute("aria-pressed")).toBe("true");
        expect(screen.getByTestId("sandboxes-search")).toHaveProperty(
          "value",
          "box",
        );
      };

      openTab("Setup");
      openTab(LIST_TAB);
      expectKept();

      first.unmount();
      const second = renderUi(<SandboxesSettingsPanel />);
      expectKept();

      second.unmount();
      act(() => resetSandboxesPage());
      renderUi(<SandboxesSettingsPanel />);
      expect(segment("All").getAttribute("aria-pressed")).toBe("true");
      expect(screen.getByTestId("sandboxes-search")).toHaveProperty(
        "value",
        "",
      );
      expect(names()[0]).toBe("box-awake");
    });

    it("selects the list, clears what hides a linked row and opens its page", () => {
      renderPanel([
        ...Array.from({ length: 11 }, (_, index) =>
          row(`other-${index + 10}`, {}),
        ),
        row("wanted", { state: "suspended" }),
      ]);
      fireEvent.click(segment("Awake"));
      searchFor("other");
      openTab("Setup");

      act(() => {
        useSettingsSearchStore
          .getState()
          .requestReveal("sandboxes", sandboxSettingsRowAnchor("wanted"));
      });

      expect(tab(LIST_TAB).getAttribute("aria-selected")).toBe("true");
      expect(segment("All").getAttribute("aria-pressed")).toBe("true");
      expect(screen.getByTestId("sandboxes-search")).toHaveProperty(
        "value",
        "",
      );
      expect(names()).toEqual(["other-20", "wanted"]);
    });

    it("selects Setup when a link reveals it", () => {
      renderPanel([]);

      act(() => {
        useSettingsSearchStore
          .getState()
          .requestReveal("sandboxes", SANDBOXES.definitions.setupTab.anchor);
      });

      expect(tab("Setup").getAttribute("aria-selected")).toBe("true");
    });

    it("keeps the picked configuration's own tab while a link is still waiting for its row", () => {
      addTeamConfiguration();
      renderPanel([]);
      pickTeam();
      openTab("Setup");
      act(() => {
        useSettingsEnvironmentPickStore.setState({
          pick: { kind: "personal" },
        });
      });

      // No list holds this row, so nothing ends the reveal.
      act(() => {
        useSettingsSearchStore
          .getState()
          .requestReveal("sandboxes", sandboxSettingsRowAnchor("not-listed"));
      });
      pickTeam();

      expect(useSettingsSearchStore.getState().pendingReveal).not.toBeNull();
      expect(tab("Setup").getAttribute("aria-selected")).toBe("true");
    });

    const SETUP_TAB = /^Setup/;
    const PERSONAL_SCRIPT = "echo personal";
    const TYPED_SCRIPT = "echo typed";
    const APPROVED_VERSION_ID = "11111111-1111-4111-8111-111111111111";

    function approvedScript(script: string) {
      return {
        settings: {
          ...setupSettings,
          approved: {
            versionId: APPROVED_VERSION_ID,
            approvalNumber: 1,
            approvedAt: "2026-11-28T00:00:00.000Z",
            approver: null,
            repositories: [],
            script,
          },
        },
        builds: [],
      };
    }

    async function scriptEditor(os: "Linux" | "Windows"): Promise<EditorView> {
      const view = EditorView.findFromDOM(
        await screen.findByRole("textbox", { name: `Setup script (${os})` }),
      );
      if (view === null) throw new Error("expected a CodeMirror editor");
      return view;
    }

    function typeScript(view: EditorView, script: string): void {
      act(() => {
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: script },
        });
      });
    }

    async function scriptText(): Promise<string> {
      return (await scriptEditor("Linux")).state.doc.toString();
    }

    function unsavedMark(): HTMLElement | null {
      return within(tab(SETUP_TAB)).queryByRole("img", { name: "Unsaved" });
    }

    function addTeamConfiguration(): void {
      mocks.configurations = [
        { kind: "personal" },
        {
          kind: "team",
          teamId: "team-acme",
          teamName: "Acme",
          environmentId: TEAM_ENV,
        },
      ];
      host.environments = [
        descriptor(PERSONAL_ENV, "user", "u1", "owner"),
        descriptor(TEAM_ENV, "organization", "team-acme", "editor"),
      ];
    }

    function pickTeam(): void {
      act(() => {
        useSettingsEnvironmentPickStore.setState({
          pick: { kind: "team", environmentId: TEAM_ENV },
        });
      });
    }

    type SetupRead =
      | "settings"
      | "version"
      | "edit"
      | "repositories"
      | "builds";

    /**
     * The setup account behind the real reads: Personal has an approved Linux
     * script and none for Windows, and no builds.
     */
    function realSetupAccount() {
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: "user-me", username: "me" },
      });
      mocks.realSetupReads = true;
      mocks.catalogue = CATALOGUE;
      mocks.personalEnvironmentId = PERSONAL_ENV;
      const page = hostPage();
      const gates = new Map<
        SetupRead,
        {
          readonly reached: PromiseWithResolvers<void>;
          readonly released: PromiseWithResolvers<void>;
        }
      >();
      const account = {
        page,
        edits: [] as unknown[],
        editStatus: 200,
        /** The repositories of the approved Linux setup. */
        repositories: [] as Array<typeof setupRepository>,
        /** Holds every later request for `read` until `release`. */
        hold: (read: SetupRead) => {
          const gate = {
            reached: Promise.withResolvers<void>(),
            released: Promise.withResolvers<void>(),
          };
          gates.set(read, gate);
          return {
            reached: gate.reached.promise,
            release: (): void => {
              gates.delete(read);
              gate.released.resolve();
            },
          };
        },
      };
      function answered<T>(read: SetupRead, answer: () => T): Promise<T> {
        const gate = gates.get(read);
        if (gate === undefined) return Promise.resolve(answer());
        gate.reached.resolve();
        return gate.released.promise.then(answer);
      }
      const settingsFor = (body: unknown): SandboxSetupSettings => {
        if (JSON.stringify(body).includes('"os":"windows"'))
          return setupSettings;
        const { settings } = approvedScript(PERSONAL_SCRIPT);
        return {
          ...settings,
          approved: {
            ...settings.approved,
            repositories: account.repositories,
          },
        };
      };
      const editAnswer = () => ({
        status: account.editStatus,
        text: JSON.stringify({
          environmentId: PERSONAL_ENV,
          os: "linux",
          versionId: APPROVED_VERSION_ID,
          turnOnCount: 4,
          approvalNumber: 2,
        }),
      });
      const versionAnswer = () => ({
        status: 200,
        text: JSON.stringify({
          setup: setupSettings.setup,
          version: {
            versionId: APPROVED_VERSION_ID,
            os: "linux",
            state: "approved",
            current: true,
            replaced: false,
            sender: null,
            approver: null,
            discarder: null,
            baseVersionId: null,
            sourceHostId: null,
            author: null,
            proposalRepositories: [],
            baseScript: null,
            content: {
              script: PERSONAL_SCRIPT,
              needsSecrets: false,
              repositories: [],
              repositoryVersions: [],
              card: {
                summary: "",
                installed: [],
                checks: [],
                toCommit: [],
                updates: [],
                downloadUrls: [],
              },
            },
          },
        }),
      });
      const cloud =
        requireTeamEnvironmentAuthnBinding().auth.environmentCloud();
      setTeamEnvironmentCloudOverride({
        ...cloud,
        bearer: { kind: "cloud", getBearerToken: () => "setup-token" },
        onOriginSignIn: () => true,
        transport: (request) => {
          switch (new URL(request.url).pathname.split("/").at(-1)) {
            case "settings":
              return answered("settings", () => ({
                status: 200,
                text: JSON.stringify(settingsFor(request.body)),
              }));
            case "version":
              return answered("version", versionAnswer);
            case "edit":
              account.edits.push(request.body);
              return answered("edit", editAnswer);
            case "repositories":
              return answered("repositories", () => ({
                status: 200,
                text: JSON.stringify({ approvals: [] }),
              }));
            default:
              return cloud.transport(request);
          }
        },
      });
      if (mocks.fallbackBinding === null) throw new Error("no sandbox binding");
      Object.assign(mocks.fallbackBinding.auth, {
        listSandboxSetupBuilds: () =>
          answered("builds", () => ({
            kind: "ok" as const,
            value: { builds: [] },
          })),
      });
      return account;
    }

    function saveButton(): HTMLElement {
      return screen.getByRole("button", { name: "Save" });
    }

    /** Types into the real reads' Linux script, once it can be saved. */
    async function typeUnsavedScript(): Promise<void> {
      openTab(SETUP_TAB);
      typeScript(await scriptEditor("Linux"), TYPED_SCRIPT);
      await waitFor(() => {
        expect(saveButton()).toHaveProperty("disabled", false);
      });
    }

    it("keeps an unsaved script until the setup is read again after its answer left the cache, and saves it", async () => {
      const account = realSetupAccount();
      const view = renderUi(<SandboxesSettingsPanel />);
      await typeUnsavedScript();

      mocks.personalEnvironmentId = null;
      view.rerender(<SandboxesSettingsPanel />);
      act(() => {
        account.page.queryClient.removeQueries({
          queryKey: sandboxSetupQueryKeys.environment("user-me", PERSONAL_ENV),
        });
      });
      const settings = account.hold("settings");
      const builds = account.hold("builds");
      mocks.personalEnvironmentId = PERSONAL_ENV;
      view.rerender(<SandboxesSettingsPanel />);
      await act(() => settings.reached);
      expect(unsavedMark()).not.toBeNull();

      // The builds are asked for only once Settings' "on" has been rendered.
      settings.release();
      await act(() => builds.reached);
      expect(unsavedMark()).not.toBeNull();
      builds.release();

      expect(await scriptText()).toBe(TYPED_SCRIPT);
      await waitFor(() => {
        expect(saveButton()).toHaveProperty("disabled", false);
      });
      fireEvent.click(saveButton());

      await waitFor(() => {
        expect(unsavedMark()).toBeNull();
      });
      expect(account.edits).toEqual([
        {
          environmentId: PERSONAL_ENV,
          os: "linux",
          turnOnCount: 4,
          baseVersionId: APPROVED_VERSION_ID,
          script: TYPED_SCRIPT,
          needsSecrets: false,
        },
      ]);
    });

    it("says a save failed while the environment was unread, once it is read again", async () => {
      const account = realSetupAccount();
      const view = renderUi(<SandboxesSettingsPanel />);
      await typeUnsavedScript();
      const edit = account.hold("edit");
      fireEvent.click(saveButton());
      await act(() => edit.reached);

      mocks.personalEnvironmentId = null;
      view.rerender(<SandboxesSettingsPanel />);
      account.editStatus = 500;
      edit.release();
      await waitFor(() => {
        expect(account.page.queryClient.isMutating()).toBe(0);
      });
      mocks.personalEnvironmentId = PERSONAL_ENV;
      view.rerender(<SandboxesSettingsPanel />);

      expect(await screen.findByText("Could not save setup.")).toBeTruthy();
      expect(await scriptText()).toBe(TYPED_SCRIPT);
    });

    it("marks Setup for an unsaved Windows script", async () => {
      mocks.catalogue = CATALOGUE;
      mocks.personalEnvironmentId = PERSONAL_ENV;
      mocks.setupDataByOs.set("linux", approvedScript(PERSONAL_SCRIPT));
      mocks.setupDataByOs.set("windows", approvedScript("echo windows"));
      renderPanel([]);
      openTab(SETUP_TAB);
      fireEvent.mouseDown(await screen.findByRole("tab", { name: "Windows" }), {
        button: 0,
      });
      const editor = await scriptEditor("Windows");
      expect(unsavedMark()).toBeNull();

      typeScript(editor, TYPED_SCRIPT);

      expect(unsavedMark()).not.toBeNull();
    });

    it("leaves the list's rows alone while a setup script is typed", async () => {
      mocks.catalogue = CATALOGUE;
      mocks.personalEnvironmentId = PERSONAL_ENV;
      mocks.setupDataByOs.set("linux", approvedScript(PERSONAL_SCRIPT));
      renderPanel([row("first", {}), row("second", {})]);
      openTab(SETUP_TAB);
      const editor = await scriptEditor("Linux");
      const rows = screen.getAllByTestId("sandboxes-row");
      const renders = { ...mocks.renders };

      typeScript(editor, TYPED_SCRIPT);

      expect(unsavedMark()).not.toBeNull();
      expect(mocks.renders).toEqual(renders);
      screen.getAllByTestId("sandboxes-row").forEach((node, index) => {
        expect(node).toBe(rows[index]);
      });
    });

    it("starts another configuration's list with All shown and nothing searched", () => {
      mocks.personalEnvironmentId = PERSONAL_ENV;
      addTeamConfiguration();
      renderPanel([
        row("mine", { state: "suspended" }),
        row("acme-awake", { environmentId: TEAM_ENV }),
        row("acme-asleep", { state: "suspended", environmentId: TEAM_ENV }),
      ]);
      fireEvent.click(segment("Asleep"));
      searchFor("mine");

      pickTeam();

      expect(names().sort()).toEqual(["acme-asleep", "acme-awake"]);
      expect(segment("All").getAttribute("aria-pressed")).toBe("true");
      expect(screen.getByTestId("sandboxes-search")).toHaveProperty(
        "value",
        "",
      );
    });

    it("keeps an unsaved script through a visit to another tab, and marks Setup until it is put back", async () => {
      mocks.catalogue = CATALOGUE;
      mocks.personalEnvironmentId = PERSONAL_ENV;
      mocks.setupDataByOs.set("linux", approvedScript(PERSONAL_SCRIPT));
      renderPanel([]);
      openTab(SETUP_TAB);
      const editor = await scriptEditor("Linux");
      expect(unsavedMark()).toBeNull();

      typeScript(editor, TYPED_SCRIPT);
      expect(unsavedMark()).not.toBeNull();
      openTab("Defaults");
      expect(unsavedMark()).not.toBeNull();
      openTab(SETUP_TAB);
      expect(await scriptText()).toBe(TYPED_SCRIPT);

      typeScript(await scriptEditor("Linux"), PERSONAL_SCRIPT);
      expect(unsavedMark()).toBeNull();
    });

    it("drops an unsaved script when another configuration is picked", async () => {
      mocks.catalogue = CATALOGUE;
      mocks.personalEnvironmentId = PERSONAL_ENV;
      addTeamConfiguration();
      mocks.setupDataByOs.set("linux", approvedScript(PERSONAL_SCRIPT));
      mocks.setupDataByOs.set(`${TEAM_ENV}/linux`, approvedScript("echo acme"));
      renderPanel([]);
      openTab(SETUP_TAB);
      typeScript(await scriptEditor("Linux"), TYPED_SCRIPT);

      pickTeam();
      expect(unsavedMark()).toBeNull();
      expect(await scriptText()).toBe("echo acme");

      act(() => {
        useSettingsEnvironmentPickStore.setState({ pick: PERSONAL_PICK });
      });
      expect(unsavedMark()).toBeNull();
      expect(await scriptText()).toBe(PERSONAL_SCRIPT);
    });

    it("drops a repository change being saved when another configuration is picked", async () => {
      const account = realSetupAccount();
      account.repositories = [setupRepository];
      addTeamConfiguration();
      const change = account.hold("repositories");
      const addButton = () =>
        screen.findByRole<HTMLButtonElement>("button", {
          name: "Add repository",
        });
      const pressEnter = (view: EditorView) =>
        fireEvent.keyDown(view.contentDOM, { key: "Enter" });
      renderPanel([]);
      openTab(SETUP_TAB);
      const actions = await screen.findByRole("button", {
        name: "Actions for acme/api",
      });
      const personalAdd = await addButton();
      await waitFor(() => expect(personalAdd.disabled).toBe(false));
      fireEvent.pointerDown(actions, { button: 0, ctrlKey: false });
      fireEvent.click(screen.getByRole("menuitem", { name: "Remove" }));
      fireEvent.click(
        within(screen.getByRole("dialog")).getByRole("button", {
          name: "Remove",
        }),
      );
      await act(() => change.reached);
      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
      expect((await addButton()).getAttribute("aria-busy")).toBe("true");
      const locked = await scriptEditor("Linux");
      pressEnter(locked);
      expect(locked.state.doc.toString()).toBe(PERSONAL_SCRIPT);

      pickTeam();
      const teamAdd = await addButton();
      await waitFor(() => expect(teamAdd.disabled).toBe(false));
      expect(teamAdd.getAttribute("aria-busy")).toBe("false");
      expect(teamAdd.getAttribute("aria-disabled")).toBeNull();
      const editor = await scriptEditor("Linux");
      pressEnter(editor);
      expect(editor.state.doc.toString()).not.toBe(PERSONAL_SCRIPT);
    });

    it("keeps an unsaved script while the Personal environment is briefly unread", async () => {
      mocks.catalogue = CATALOGUE;
      mocks.personalEnvironmentId = PERSONAL_ENV;
      mocks.setupDataByOs.set("linux", approvedScript(PERSONAL_SCRIPT));
      const view = renderUi(<SandboxesSettingsPanel />);
      openTab(SETUP_TAB);
      typeScript(await scriptEditor("Linux"), TYPED_SCRIPT);

      mocks.personalEnvironmentId = null;
      view.rerender(<SandboxesSettingsPanel />);
      mocks.personalEnvironmentId = PERSONAL_ENV;
      view.rerender(<SandboxesSettingsPanel />);

      expect(await scriptText()).toBe(TYPED_SCRIPT);
      expect(unsavedMark()).not.toBeNull();
    });

    it("reads Setup with the page, before its tab is opened, once the environment is known", async () => {
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: "user-me", username: "me" },
      });
      mocks.realSetupReads = true;
      hostPage();
      const cloud =
        requireTeamEnvironmentAuthnBinding().auth.environmentCloud();
      const settingsReads: unknown[] = [];
      setTeamEnvironmentCloudOverride({
        ...cloud,
        bearer: { kind: "cloud", getBearerToken: () => "setup-token" },
        onOriginSignIn: () => true,
        transport: (request) => {
          if (!request.url.endsWith("/api/v3/sandbox-setup/settings"))
            return cloud.transport(request);
          settingsReads.push(request.body);
          return Promise.resolve({ status: 404, text: "{}" });
        },
      });
      const view = renderUi(<SandboxesSettingsPanel />);
      expect(settingsReads).toEqual([]);

      mocks.personalEnvironmentId = PERSONAL_ENV;
      view.rerender(<SandboxesSettingsPanel />);

      await waitFor(() => {
        expect(settingsReads).toEqual([
          { environmentId: PERSONAL_ENV, os: "linux" },
          { environmentId: PERSONAL_ENV, os: "windows" },
        ]);
      });
      expect(tab(LIST_TAB).getAttribute("aria-selected")).toBe("true");
    });
  });

  describe("the strip and the Nothing running filter", () => {
    const WAIT_ID = "0b6f3c1e-2a4d-4a53-9a57-1b1f7f0f4d21";
    const NO_SESSIONS = liveSessionReport({ agents: [], terminals: [] }, false);
    const ONE_SESSION = liveSessionReport(
      { agents: [agentSessionFixture({})], terminals: [] },
      false,
    );

    /** Four awake rows with nothing, something or no word on what runs. */
    function reportedRows(): readonly SandboxSummary[] {
      mocks.reports.set("empty", NO_SESSIONS);
      mocks.reports.set("busy", ONE_SESSION);
      mocks.reports.set("stale", { kind: "stale", count: 0, at: 1 });
      mocks.reports.set("unknown", { kind: "unknown" });
      mocks.reports.set("asleep", NO_SESSIONS);
      return [
        row("empty", {}),
        row("busy", {}),
        row("stale", {}),
        row("unknown", {}),
        row("asleep", { state: "suspended" }),
      ];
    }

    function review(): void {
      fireEvent.click(within(strip()).getByRole("button", { name: "Review" }));
    }

    it("counts awake and resuming rows and adds up their prices, leaving out a row waiting for a machine", () => {
      renderPanel([
        row("growing", {
          priceMcPerHour: {
            awakeMc: 130,
            suspendedMc: 4,
            stoppedMc: 2,
            offer: { startAwakeMc: 130, ceilingAwakeMc: 1_440 },
          },
        }),
        row("fixed", {}),
        row("unpriced", { priceMcPerHour: null }),
        row("resuming", { state: "resuming" }),
        row("waiting", {
          state: "resuming",
          wakeOperationId: WAIT_ID,
          capacityWait: { operationId: WAIT_ID, since: 1 },
        }),
        row("suspended", { state: "suspended" }),
      ]);

      expect(figure("Awake now")).toBe("4of 6 sandboxes");
      expect(figure("Costing")).toBe("from $0.37–$1.68an hour");
      expect(segmentCounts()).toEqual(["All6", "Awake4", "Asleep2"]);
      fireEvent.click(segment("Asleep"));
      expect(names().sort()).toEqual(["suspended", "waiting"]);
    });

    it("shows no sum where no awake row has a price", () => {
      renderPanel([
        row("unpriced", { priceMcPerHour: null }),
        row("also-unpriced", { priceMcPerHour: null }),
        row("suspended", { state: "suspended" }),
      ]);

      expect(figure("Costing")).toBe("—");
      expect(strip().textContent).not.toContain("$0.00");
      expect(strip().textContent).not.toContain("an hour");
      expect(strip().textContent).toContain("Billed by the hour while awake");
    });

    it("counts as nothing running only an awake row with a live report of no session", () => {
      renderPanel(reportedRows());

      expect(figure("Awake with nothing running")).toBe("1Review");
    });

    it("reviews exactly the counted rows, until the chip is removed", () => {
      renderPanel(reportedRows());
      searchFor("busy");

      review();

      expect(names()).toEqual(["empty"]);
      expect(screen.getByTestId("sandboxes-search")).toHaveProperty(
        "value",
        "",
      );
      fireEvent.click(
        screen.getByRole("button", {
          name: "Remove filter: Nothing running",
        }),
      );
      expect(names()).toHaveLength(5);
    });

    it("drops a reviewed row once a session starts on it", () => {
      renderPanel(reportedRows());
      review();

      mocks.reports.set("empty", ONE_SESSION);
      act(() => mocks.changes.announce());

      expect(names()).toEqual([]);
      expect(screen.getByText("No sandboxes match.")).toBeTruthy();
      expect(figure("Awake with nothing running")).toBe("0");
    });

    it("drops the Nothing running filter when Asleep is chosen", () => {
      renderPanel(reportedRows());
      review();

      fireEvent.click(segment("Asleep"));

      expect(names()).toEqual(["asleep"]);
      expect(
        screen.queryByRole("button", {
          name: "Remove filter: Nothing running",
        }),
      ).toBeNull();
    });

    it("keeps the figure when a segment or a search hides the counted row", () => {
      renderPanel(reportedRows());

      fireEvent.click(segment("Asleep"));
      expect(figure("Awake with nothing running")).toBe("1Review");
      searchFor("nowhere");

      expect(screen.getByText("No sandboxes match.")).toBeTruthy();
      expect(figure("Awake with nothing running")).toBe("1Review");
    });
  });

  describe("a team's usage link", () => {
    function pickAcmeTeam(): void {
      mocks.configurations = [
        { kind: "personal" },
        {
          kind: "team",
          teamId: "team-1",
          teamName: "acme",
          environmentId: TEAM_ENV,
        },
      ];
      host.environments = [
        descriptor(PERSONAL_ENV, "user", "u1", "owner"),
        descriptor(TEAM_ENV, "organization", "team-1", "owner"),
      ];
      useSettingsEnvironmentPickStore.setState({
        pick: { kind: "team", environmentId: TEAM_ENV },
      });
    }

    it("opens the team's usage under its environment", async () => {
      pickAcmeTeam();
      renderPanel([row("team-box", { environmentId: TEAM_ENV })]);

      fireEvent.click(await screen.findByTestId("sandboxes-team-usage"));

      expect(mocks.openLink).toHaveBeenCalledWith(
        "https://platform.example.dev/team/acme/environment/usage",
        "account",
        null,
      );
    });

    it("keeps the strip and the usage link for a team with no sandboxes", async () => {
      pickAcmeTeam();
      renderPanel([]);

      expect(
        (await screen.findByTestId("sandboxes-empty")).textContent,
      ).toContain("No sandboxes yet.");
      expect(
        within(screen.getByTestId("sandboxes-summary")).getByRole("button", {
          name: "Team usage and credits",
        }),
      ).toBeTruthy();
    });
  });

  describe("a team's pods", () => {
    const ACME_ENV = "env-acme";
    const EPOCH = new Date("2026-01-01T00:00:00Z");

    function podRow(
      id: string,
      displayName: string,
      overrides: Partial<SandboxSummary>,
    ): SandboxSummary {
      return row(id, {
        kind: "automation",
        environmentId: ACME_ENV,
        displayName,
        ...overrides,
      });
    }

    function member(teamId: string): AuthenticatedUser {
      const user = createAuthenticatedUserFixture(undefined);
      const subscription = {
        id: "sub-team",
        userID: AUTHENTICATED_USER_FIXTURE_ID,
        orgID: null,
        teamID: teamId,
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
        bundleSummary: {
          bundleTotal: 0,
          bundleConsumed: 0,
          bundleRemaining: 0,
        },
        team: {
          id: teamId,
          slug: "acme",
          avatarUrl: null,
          privacyMode: false,
          createdAt: EPOCH,
          updatedAt: EPOCH,
        },
      } satisfies AuthenticatedUser["teamSubscriptions"][number];
      return { ...user, teamSubscriptions: [subscription] };
    }

    /** The user read and the signed-in viewer a healthy page has. */
    const MEMBER_READ = {
      data: member("t-acme"),
      isPending: false,
      isError: false,
    };

    function mountTeam(
      sandboxes: readonly SandboxSummary[],
      slots: readonly { readonly id: string; readonly ordinal: number }[],
      read: NonNullable<typeof mocks.authUser>,
      viewerId: string,
    ): void {
      mocks.realActions = true;
      mocks.configurations = [
        { kind: "personal" },
        {
          kind: "team",
          teamId: "t-acme",
          teamName: "Acme",
          environmentId: ACME_ENV,
        },
      ];
      mocks.authUser = read;
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: viewerId, username: "ada" },
      });
      mocks.automation = {
        available: true,
        sandbox: null,
        pods: slots.flatMap(({ id, ordinal }) => {
          const sandbox = sandboxes.find((candidate) => candidate.id === id);
          return sandbox === undefined
            ? []
            : [{ sandbox, ordinal, liveShells: 0, headroom: 1 }];
        }),
      };
      useSettingsEnvironmentPickStore
        .getState()
        .setPick({ kind: "team", environmentId: ACME_ENV });
      renderPanel(sandboxes);
    }

    function nameOf(id: string): string {
      return within(rowOf(id)).getByTestId("sandboxes-row-name").textContent;
    }

    /** The pod row's More menu, or `null` when Rename stands alone. */
    async function menuOf(
      id: string,
      label: string,
    ): Promise<readonly string[] | null> {
      const more = within(rowOf(id)).queryByRole("button", {
        name: `More actions for ${label}`,
      });
      if (more === null) return null;
      await userEvent.click(more);
      return (await screen.findAllByRole("menuitem")).map(
        (item) => item.textContent,
      );
    }

    it("labels each pod by its slot, keeping a gap's number", () => {
      mountTeam(
        [podRow("pod-a", "Auto", {}), podRow("pod-c", "Auto", {})],
        [
          { id: "pod-a", ordinal: 0 },
          { id: "pod-c", ordinal: 2 },
        ],
        MEMBER_READ,
        AUTHENTICATED_USER_FIXTURE_ID,
      );
      expect(nameOf("pod-a")).toBe("Auto (Pod 1)");
      expect(nameOf("pod-c")).toBe("Auto (Pod 3)");
    });

    it("ends a pod's label by its id when an ordinary sandbox already reads as it, leaving the ordinary name alone", () => {
      mountTeam(
        [
          podRow("pod-111111", "Auto", {}),
          row("plain", {
            environmentId: ACME_ENV,
            displayName: "Auto (Pod 1)",
          }),
        ],
        [{ id: "pod-111111", ordinal: 0 }],
        MEMBER_READ,
        AUTHENTICATED_USER_FIXTURE_ID,
      );
      expect(nameOf("pod-111111")).toBe("Auto (Pod ending in 111111)");
      expect(nameOf("plain")).toBe("Auto (Pod 1)");
    });

    it("searches a pod by its label, and a filter leaves every label as it was", async () => {
      mountTeam(
        [podRow("pod-a", "Auto", {}), podRow("pod-c", "Auto", {})],
        [
          { id: "pod-a", ordinal: 0 },
          { id: "pod-c", ordinal: 2 },
        ],
        MEMBER_READ,
        AUTHENTICATED_USER_FIXTURE_ID,
      );
      await userEvent.type(screen.getByTestId("sandboxes-search"), "pod  3");
      expect(names()).toEqual(["Auto (Pod 3)"]);
    });

    it("gives the viewer a member of the team its lifecycle actions", async () => {
      mountTeam(
        [podRow("pod-a", "Auto", {})],
        [{ id: "pod-a", ordinal: 0 }],
        MEMBER_READ,
        AUTHENTICATED_USER_FIXTURE_ID,
      );
      expect(await menuOf("pod-a", "Auto (Pod 1)")).toEqual([
        "Rename",
        "Stop",
        "Destroy",
      ]);
    });

    it("withholds lifecycle actions while the list read has an error", async () => {
      mocks.listFailed = true;
      mountTeam(
        [podRow("pod-a", "Auto", {})],
        [{ id: "pod-a", ordinal: 0 }],
        MEMBER_READ,
        AUTHENTICATED_USER_FIXTURE_ID,
      );
      expect(await menuOf("pod-a", "Auto (Pod 1)")).toBeNull();
      expect(
        within(rowOf("pod-a")).getByRole("button", {
          name: "Rename Auto (Pod 1)",
        }),
      ).toBeTruthy();
    });

    function mountFailedPod(listFailed: boolean): void {
      mocks.listFailed = listFailed;
      mocks.settingsItems = [{ kind: "setup_script", status: "failed" }];
      mountTeam(
        [podRow("pod-a", "Auto", { state: "awake", guestConfigured: false })],
        [{ id: "pod-a", ordinal: 0 }],
        MEMBER_READ,
        AUTHENTICATED_USER_FIXTURE_ID,
      );
    }

    it("withholds a team pod's setup failure and lifecycle actions while the list read has an error, keeping Rename", async () => {
      mountFailedPod(true);

      expect(
        within(rowOf("pod-a")).queryByText(
          "Sandbox setup and Setup script did not apply.",
        ),
      ).toBeNull();
      expect(await menuOf("pod-a", "Auto (Pod 1)")).toBeNull();
      expect(
        within(rowOf("pod-a")).getByRole("button", {
          name: "Rename Auto (Pod 1)",
        }),
      ).toBeTruthy();
    });

    it("shows a team pod's setup failure and its lifecycle menu when the list read answered", async () => {
      mountFailedPod(false);

      expect(
        within(rowOf("pod-a")).getByText(
          "Sandbox setup and Setup script did not apply.",
        ),
      ).toBeTruthy();
      expect(await menuOf("pod-a", "Auto (Pod 1)")).toContain("Rename");
    });

    it("keeps a pod's lifecycle actions withheld through a lifecycle answer for another sandbox until a real list read", async () => {
      holdListClock();
      const binding = createFakeSandboxBinding();
      mocks.binding = binding;
      const reads = binding.auth.listSandboxes;
      const pod = podRow("pod-a", "Auto", {});
      mocks.entry = sandboxHostEntry(pod.hostId, {
        id: "t-acme",
        name: "Acme",
      });
      const other = row("plain", {
        state: "suspended",
        environmentId: ACME_ENV,
      });
      const destroyedOther = {
        ...other,
        state: "destroyed" as const,
        lastTransitionAt: other.lastTransitionAt + 1,
      };
      reads.mockResolvedValueOnce({
        kind: "ok",
        response: { sandboxes: [pod, other] },
      });
      const page = hostPage();
      const queryKey = sandboxQueryKeys.list(
        binding.auth,
        AUTHENTICATED_USER_FIXTURE_ID,
      );
      mountTeam(
        [pod, other],
        [{ id: "pod-a", ordinal: 0 }],
        MEMBER_READ,
        AUTHENTICATED_USER_FIXTURE_ID,
      );
      const more = () =>
        within(rowOf("pod-a")).queryByRole("button", {
          name: "More actions for Auto (Pod 1)",
        });
      await waitFor(() => expect(more()).toBeTruthy());

      reads.mockResolvedValueOnce({ kind: "network-error", detail: "offline" });
      await act(() => page.queryClient.invalidateQueries({ queryKey }));
      await waitFor(() =>
        expect(page.queryClient.getQueryState(queryKey)?.status).toBe("error"),
      );
      await waitFor(() => expect(more()).toBeNull());
      expect(reads).toHaveBeenCalledTimes(2);

      await recordSiblingDestroy(
        page.queryClient,
        queryKey,
        destroyedOther,
        () => expect(more()).toBeNull(),
      );
      await waitFor(() =>
        expect(rowOf(other.id).getAttribute("data-state")).toBe("stopped"),
      );
      expect(more()).toBeNull();
      expect(
        within(rowOf("pod-a")).getByRole("button", {
          name: "Rename Auto (Pod 1)",
        }),
      ).toBeTruthy();
      expect(reads).toHaveBeenCalledTimes(2);

      reads.mockResolvedValue({ kind: "ok", response: { sandboxes: [pod] } });
      await act(() => page.queryClient.invalidateQueries({ queryKey }));
      await waitFor(() => expect(more()).toBeTruthy());
      expectTiedListOutcome(page.queryClient, queryKey, "success");
      expect(await menuOf("pod-a", "Auto (Pod 1)")).toEqual([
        "Rename",
        "Stop",
        "Destroy",
      ]);
    });

    it("withholds lifecycle actions when the membership read failed", async () => {
      mountTeam(
        [podRow("pod-a", "Auto", {})],
        [{ id: "pod-a", ordinal: 0 }],
        { data: undefined, isPending: false, isError: true },
        AUTHENTICATED_USER_FIXTURE_ID,
      );
      expect(await menuOf("pod-a", "Auto (Pod 1)")).toBeNull();
      expect(
        within(rowOf("pod-a")).getByRole("button", {
          name: "Rename Auto (Pod 1)",
        }),
      ).toBeTruthy();
    });

    it("withholds lifecycle actions when a refetch failed after an earlier answer", async () => {
      mountTeam(
        [podRow("pod-a", "Auto", {})],
        [{ id: "pod-a", ordinal: 0 }],
        { data: member("t-acme"), isPending: false, isError: true },
        AUTHENTICATED_USER_FIXTURE_ID,
      );
      expect(await menuOf("pod-a", "Auto (Pod 1)")).toBeNull();
    });

    it("withholds lifecycle actions when the viewer's read does not name this team", async () => {
      mountTeam(
        [podRow("pod-a", "Auto", {})],
        [{ id: "pod-a", ordinal: 0 }],
        { data: member("t-other"), isPending: false, isError: false },
        AUTHENTICATED_USER_FIXTURE_ID,
      );
      expect(await menuOf("pod-a", "Auto (Pod 1)")).toBeNull();
    });

    it("warns of running shells in a released pod's Destroy while the host registry reports it awake", async () => {
      const pod = podRow("pod-a", "Auto", { state: "released" });
      // The host's own list, as an awake host answers it.
      mocks.report = liveSessionReport({ agents: [], terminals: [] }, false);
      mocks.entry = sandboxHostEntry(pod.hostId, {
        id: "t-acme",
        name: "acme",
      });
      mountTeam(
        [pod],
        [{ id: "pod-a", ordinal: 0 }],
        MEMBER_READ,
        AUTHENTICATED_USER_FIXTURE_ID,
      );
      expect(await menuOf("pod-a", "Auto (Pod 1)")).toEqual([
        "Rename",
        "Start",
        "Destroy",
      ]);
      await userEvent.click(screen.getByRole("menuitem", { name: "Destroy" }));
      const dialog = await screen.findByRole("dialog");
      expect(dialog.textContent).toContain(
        "Destroying this pod ends any running shells.",
      );
      expect(dialog.textContent).not.toContain("Nothing is running on it.");
    });

    /** A released pod's Settings Destroy while the registry reports `state`. */
    async function releasedPodDestroy(
      state: "starting" | "resuming" | "released",
    ): Promise<HTMLElement> {
      const pod = podRow("pod-a", "Auto", { state: "released" });
      mocks.report = liveSessionReport({ agents: [], terminals: [] }, false);
      const entry: RemoteHostDirectoryEntry = {
        ...sandboxHostEntry(pod.hostId, { id: "t-acme", name: "acme" }),
        sandbox: {
          state,
          frozen: false,
          profile: "automation",
          ownerTeamName: "acme",
          ownerTeamId: "t-acme",
        },
      };
      mocks.entry = entry;
      mountTeam(
        [pod],
        [{ id: "pod-a", ordinal: 0 }],
        MEMBER_READ,
        AUTHENTICATED_USER_FIXTURE_ID,
      );
      expect(await menuOf("pod-a", "Auto (Pod 1)")).toEqual([
        "Rename",
        "Start",
        "Destroy",
      ]);
      await userEvent.click(screen.getByRole("menuitem", { name: "Destroy" }));
      return screen.findByRole("dialog");
    }

    it.each(["starting", "resuming"] as const)(
      "makes no claim that nothing runs on a released pod's Destroy while the registry is %s",
      async (state) => {
        const dialog = await releasedPodDestroy(state);
        expect(dialog.textContent).toContain(
          "Destroying this pod ends any running shells.",
        );
        expect(dialog.textContent).not.toContain("Nothing is running on it.");
      },
    );

    it("says nothing runs on a released pod's Destroy when the registry also has it released (V8)", async () => {
      const dialog = await releasedPodDestroy("released");
      expect(dialog.textContent).toContain(
        "Nothing is running on it. The disk is not recoverable; files on it were never synced anywhere. Published conversations stay readable.",
      );
    });

    it("withholds lifecycle actions when the membership read answered for another viewer", async () => {
      mountTeam(
        [podRow("pod-a", "Auto", {})],
        [{ id: "pod-a", ordinal: 0 }],
        MEMBER_READ,
        "someone-else",
      );
      expect(await menuOf("pod-a", "Auto (Pod 1)")).toBeNull();
      expect(
        within(rowOf("pod-a")).getByRole("button", {
          name: "Rename Auto (Pod 1)",
        }),
      ).toBeTruthy();
    });
  });
});
