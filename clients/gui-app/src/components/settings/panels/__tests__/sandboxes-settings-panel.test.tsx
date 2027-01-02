import { BOOKED_MAC_ROW } from "@traycer/protocol/host/__tests__/__fixtures__/sandbox-booking";
import { useSandboxConfigurations } from "@/hooks/sandboxes/use-sandbox-configurations";
import {
  startEnvironmentListClock,
  advanceEnvironmentTime,
} from "@/hooks/environment/__tests__/environment-list-test-clock";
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
import { sandboxHeaderMenu } from "@/components/hosts/__tests__/sandbox-header-menu";
import {
  recordSandboxRowAnswer,
  useSandboxList,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import { recordAnsweredDestroyState } from "@/hooks/sandboxes/record-answered-destroy-state";
import type { QueryClient } from "@tanstack/react-query";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { systemTabModalApiFixture } from "@/stores/tabs/__tests__/system-tab-modal-api-fixture";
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
import { sandboxesPanelBinding } from "./sandboxes-panel-binding";
import {
  offlineSandboxHost,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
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
import type { SandboxAutomationOpened } from "@/hooks/sandboxes/use-sandbox-automation-open-mutation";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import {
  AUTHENTICATED_USER_FIXTURE_ID,
  createAuthenticatedUserFixture,
} from "@traycer-clients/shared/test-fixtures/authenticated-user";
import type { SandboxSessionReport } from "@/lib/sandboxes/sandbox-row-lines";
import {
  chooseInRowMenu,
  menuLines,
  openRowMenu,
} from "./sandbox-row-menu-fixture";
import { sandboxUsageAnswer } from "@/components/usage-analytics/__tests__/sandbox-usage-answers";
import { getViewerTimeZone } from "@/lib/usage-analytics/viewer-timezone";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import { lastNCalendarDays } from "@/lib/usage-analytics/day-window";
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
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  formatSandboxDate,
  formatSandboxUtcDay,
  sandboxRowActionLabel,
  sandboxRowActions,
  type SandboxPageConfiguration,
} from "@/lib/sandboxes/sandbox-row-lines";
import { SANDBOXES_CANT_BE_CREATED } from "@/lib/sandboxes/sandbox-strings";
import { useSandboxShapeMemoryStore } from "@/stores/composer/sandbox-shape-memory-store";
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
    return sandboxBinding === null
      ? authnBinding
      : sandboxesPanelBinding(authnBinding, sandboxBinding);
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
    useSandboxConfigurations: vi.fn(() => ({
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
    })),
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
            isSuccess: mocks.listed && !mocks.listFailed,
            isError: mocks.listFailed,
            isFetching: false,
            refetch: () =>
              Promise.resolve({
                isSuccess: true,
                data: { sandboxes: mocks.sandboxes },
              }),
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
  useSandboxCatalogue: () => ({
    data: mocks.catalogue ?? undefined,
    isSuccess: mocks.catalogue !== null,
  }),
}));
vi.mock(
  "@/hooks/sandbox-setup/use-sandbox-setup-reads",
  async (importOriginal) => {
    const original =
      await importOriginal<
        typeof import("@/hooks/sandbox-setup/use-sandbox-setup-reads")
      >();
    /** What the Setup tab takes from a read, answered from `setupDataByOs`. */
    interface SetupReadStandIn<Data> {
      readonly data: Data | undefined;
      readonly dataUpdatedAt: number;
      readonly errorUpdateCount: number;
      readonly isError: boolean;
      readonly isFetched: boolean;
    }
    function answered<Data>(data: Data | undefined): SetupReadStandIn<Data> {
      return {
        data,
        dataUpdatedAt: 0,
        errorUpdateCount: 0,
        isError: false,
        isFetched: data !== undefined,
      };
    }
    const setupDataFor = (environmentId: string, os: string) =>
      mocks.setupDataByOs.get(`${environmentId}/${os}`) ??
      mocks.setupDataByOs.get(os);
    return {
      ...original,
      useSandboxSetupSettings: (target: SandboxSetupTarget | null) => {
        const real = original.useSandboxSetupSettings(
          mocks.realSetupReads ? target : null,
        );
        if (mocks.realSetupReads) return real;
        return answered(
          target === null
            ? undefined
            : (setupDataFor(target.environmentId, target.os)?.settings ?? null),
        );
      },
      useSandboxSetupBuilds: (
        environmentId: string | null,
        enabled: boolean,
      ) => {
        const real = original.useSandboxSetupBuilds(
          environmentId,
          mocks.realSetupReads && enabled,
        );
        if (mocks.realSetupReads) return real;
        return answered(
          environmentId === null || !enabled
            ? undefined
            : ["linux", "windows"].flatMap(
                (os) => setupDataFor(environmentId, os)?.builds ?? [],
              ),
        );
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
      useSandboxRowSessionReport: (
        summary: SandboxSummary,
        reading: boolean,
      ) => {
        mocks.renders.rows += 1;
        useSyncExternalStore(mocks.changes.subscribe, mocks.changes.version);
        const real = original.useSandboxRowSessionReport(summary, reading);
        return mocks.realSessions
          ? real
          : {
              report: mocks.reports.get(summary.id) ?? mocks.report,
              failed: mocks.sessionFailed,
              answered: reading,
              answeredAt: 1,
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

vi.mock("@/components/settings/host-scope/use-host-options", () => ({
  useHostOptions: () => ({ hosts: [], readHosts: () => [] }),
}));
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
        return props.children({
          outcome: null,
          menu: (
            <span data-testid="row-primary">
              {primary === null ? "" : sandboxRowActionLabel(primary)}
            </span>
          ),
          fix: null,
          rowRef: null,
          focusRow: () => undefined,
        });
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
import {
  useSandboxesPageStore,
  dismissMacSetupSheet,
  sandboxSettingsRowAnchor,
} from "@/stores/sandboxes/sandboxes-page-store";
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
  /** The cost card's read by period; `null` answers it with an error. */
  sandboxUsage: null as
    | null
    | ((windowDays: number) => Parameters<typeof sandboxUsageAnswer>[1]),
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
    "host.usage.sandboxSummary": (params) => {
      if (host.sandboxUsage === null) throw new Error("no sandbox usage");
      return sandboxUsageAnswer(params, host.sandboxUsage(params.windowDays));
    },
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
      <SandboxHeaderNotices
        sandbox={sandbox}
        teamName={null}
        onDestroyed={null}
      />
      <SandboxHeaderActions
        sandbox={sandbox}
        onDestroyed={null}
        renderActions={sandboxHeaderMenu(summary.displayName, undefined)}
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

/** A row's first status line: what it is doing, or what is wrong with it. */
function stateOf(id: string): string {
  return within(rowOf(id)).getByTestId("sandboxes-row-state").textContent;
}

/** A row's second status line; `null` where it has none. */
function nextOf(id: string): string | null {
  const line = within(rowOf(id)).queryByTestId("sandboxes-row-next");
  return line === null ? null : line.textContent;
}

function purposeOf(row: HTMLElement): string {
  return within(row).getByTestId("sandboxes-row-purpose").textContent;
}

/**
 * What the row's menu offers; the menu is closed again. Opened by the keyboard,
 * which leaves an open drawer or dialog around the page where it is.
 */
async function menuOfRow(id: string): Promise<readonly string[]> {
  const trigger = within(rowOf(id)).getByRole("button", {
    name: /^Actions for /,
    // An open drawer or dialog hides the page behind it from the query.
    hidden: true,
  });
  fireEvent.keyDown(trigger, { key: "Enter" });
  const menu = await screen.findByRole("menu");
  const lines = menuLines(menu);
  fireEvent.keyDown(menu, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  return lines;
}

const HEALTHY_AWAKE_MENU = [
  "Suspend",
  "Open terminal",
  "New task here",
  "—",
  "Rename",
  "Idle settings…",
  "Stop",
  "—",
  "Destroy",
];

const UNREACHABLE_MENU = ["Stop", "—", "Rename", "—", "Destroy"];

function setupFailedMenu(repair: "Retry applying" | "Repair setup"): string[] {
  return [
    repair,
    "—",
    "Open terminal",
    "Suspend",
    "Stop",
    "Choose another host",
    "—",
    "Rename",
    "—",
    "Destroy",
  ];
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
    setSystemTabModalApi(systemTabModalApiFixture(() => undefined));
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
    host.sandboxUsage = null;
    mocks.authUser = null;
    mocks.realActions = false;
    mocks.configurations = [{ kind: "personal" }];
    vi.mocked(useSandboxConfigurations).mockReset();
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
    setSystemTabModalApi(null);
    resetNegotiatedManifests();
    useAuthStore.setState({ status: "signed-out", contextMetadata: null });
    resetTeamPageHarness();
  });

  it("renders one row per state with its state line and primary action", () => {
    mocks.personalEnvironmentId = PERSONAL_ENV;
    renderPanel([
      row("awake-1", { state: "awake" }),
      row("starting-1", { state: "starting" }),
      row("resuming-1", { state: "resuming" }),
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
      "starting-1": ["Starting…", ""],
      "resuming-1": ["Resuming…", ""],
      "suspended-1": ["Suspended", "Resume"],
      "stopped-1": ["Stopped", "Start"],
      "frozen-1": ["Out of credits", "Add credits ↗"],
      "failed-1": ["Failed to start", "Retry"],
    };
    for (const [id, [state, primary]] of Object.entries(expected)) {
      expect(stateOf(id)).toBe(state);
      expect(within(rowOf(id)).getByTestId("row-primary").textContent).toBe(
        primary,
      );
    }
  });

  it.each(["stopping", "starting"] as const)(
    "reads Updating for an updating %s automation",
    (state) => {
      const id = `updating-${state}`;
      renderPanel([row(id, { kind: "automation", state, updating: true })]);

      expect(stateOf(id)).toBe("Updating…");
    },
  );

  it("reads Stopping for a stopping automation that is not updating", () => {
    renderPanel([
      row("stopping-automation", {
        kind: "automation",
        state: "stopping",
        updating: false,
      }),
    ]);

    expect(stateOf("stopping-automation")).toBe("Stopping…");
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

  it("holds setup across Settings and overview after a connected list refresh fails", async () => {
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

    renderUi(
      <>
        <SandboxesSettingsPanel />
        <ConnectedOverview />
      </>,
    );

    const repair = guestConfigured ? "Retry applying" : "Repair setup";
    function expectSetupVisible() {
      expect(stateOf(original.id)).toBe("Setup failed");
      expect(nextOf(original.id)).toBe(
        `0 of ${guestConfigured ? 1 : 2} settings applied · SBX-0520`,
      );
      if (guestConfigured) {
        expect(
          screen.queryByTestId("sandbox-card-guest-config-failure"),
        ).toBeNull();
        expect(screen.queryByTestId("sandbox-card-repair")).toBeNull();
        return;
      }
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
      expect(stateOf(original.id)).toBe("Nothing running");
      expect([
        screen.queryByTestId("sandbox-card-guest-config-failure") !== null,
        screen.queryByTestId("sandbox-card-repair") !== null,
      ]).toEqual([false, false]);
    }

    await waitFor(expectSetupVisible);
    expect(await menuOfRow(original.id)).toEqual(setupFailedMenu(repair));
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
    expect(await menuOfRow(original.id)).toEqual(HEALTHY_AWAKE_MENU);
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

    expect(await menuOfRow(original.id)).toEqual(HEALTHY_AWAKE_MENU);

    await refresh();
    await waitFor(expectSetupVisible);
    expect(await menuOfRow(original.id)).toEqual(setupFailedMenu(repair));
    expect(cached()).toBe(original);
    expectTiedListOutcome(queryClient, queryKey, "success");
    expect(reads).toHaveBeenCalledTimes(3);
  }

  it("holds stale setup and cached settings repairs on an unreachable row, preserving Stop", async () => {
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

    await waitFor(() => expect(stateOf(sandbox.id)).toBe("Can't connect"));
    expect(await menuOfRow(sandbox.id)).toEqual(UNREACHABLE_MENU);
  });

  it("keeps a legacy row's current setup failure until an outage, then restores it only for a fresh ready matching row", async () => {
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
    function expectFailureShown() {
      expect(stateOf(legacy.id)).toBe("Setup failed");
      expect(nextOf(legacy.id)).toBe("0 of 1 settings applied · SBX-0520");
    }
    function expectFailureHeld() {
      expect(stateOf(legacy.id)).toBe("Awake");
      expect(rowOf(legacy.id).textContent).not.toContain("SBX-0520");
    }
    expectFailureShown();
    expect(await menuOfRow(legacy.id)).toEqual(
      setupFailedMenu("Retry applying"),
    );

    act(() =>
      observeSandboxSetup([offlineSandboxHost(legacy.hostId)], new Set()),
    );
    expectFailureHeld();
    expect(await menuOfRow(legacy.id)).toEqual(HEALTHY_AWAKE_MENU);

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

  it("offers Stop on an unreachable row whose setup failed", async () => {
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

    await waitFor(() => expect(stateOf(sandbox.id)).toBe("Can't connect"));
    expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2);
    expect(
      within(rowOf(sandbox.id)).getByTestId("row-primary").textContent,
    ).toBe("Stop");
  });

  it.each([
    {
      signal: "guest setup failed and its host reports no settings",
      guestConfigured: false,
      failed: false,
      line: "SBX-0520",
    },
    {
      signal: "a setting failed",
      guestConfigured: true,
      failed: true,
      line: "0 of 1 settings applied · SBX-0520",
    },
  ])(
    "reads Setup failed with each recovery action when $signal",
    async ({ guestConfigured, failed: settingFailed, line }) => {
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

      expect(stateOf(sandbox.id)).toBe("Setup failed");
      expect(nextOf(sandbox.id)).toBe(line);
      expect(await menuOfRow(sandbox.id)).toEqual(
        setupFailedMenu("Retry applying"),
      );
    },
  );

  it.each([
    {
      made: "for a task",
      createdByTaskTitle: "Sandbox setup",
      purpose: "Sandbox setup",
    },
    {
      made: "by an agent with no task",
      createdByTaskTitle: null,
      purpose: "Created by Planner",
    },
  ])(
    "says what a Personal sandbox made $made is for under its name",
    ({ createdByTaskTitle, purpose }) => {
      renderPanel([
        row("made", {
          burst: true,
          createdByAgentId: "agent-1",
          createdByAgentName: "Planner",
          createdByTaskTitle,
        }),
      ]);

      expect(purposeOf(rowOf("made"))).toBe(purpose);
    },
  );

  it("reads Failed to start with its support reference and keeps Retry and Destroy", async () => {
    mocks.realActions = true;
    renderPanel([
      row("build-box", {
        state: "failed",
        failureCode: "create:kube-create-service-account",
      }),
    ]);

    expect(stateOf("build-box")).toBe("Failed to start");
    expect(nextOf("build-box")).toBe("SBX-0412");
    expect(await menuOfRow("build-box")).toEqual(["Retry", "—", "Destroy"]);
  });

  it("offers a creating row only Destroy", async () => {
    mocks.realActions = true;
    renderPanel([row("fresh-box", { state: "creating" })]);

    expect(stateOf("fresh-box")).toBe("Creating…");
    expect(await menuOfRow("fresh-box")).toEqual(["Destroy"]);
  });

  it("offers an awake agent sandbox Keep instead of Suspend", () => {
    renderPanel([row("agent-1", { state: "awake", burst: true })]);
    expect(
      within(rowOf("agent-1")).getByTestId("row-primary").textContent,
    ).toBe("Keep this sandbox");
  });

  describe("an agent sandbox's idle and resting line", () => {
    it("says a setup build's sandbox is removed when the build ends, with no Keep, awake or at rest", () => {
      renderPanel([
        row("build", { state: "awake", burst: true, setupBuild: true }),
        row("build-rest", {
          state: "suspended",
          burst: true,
          setupBuild: true,
        }),
      ]);
      expect(nextOf("build")).toBe("Removed when the setup build ends");
      expect(
        within(rowOf("build")).getByTestId("row-primary").textContent,
      ).toBe("");
      expect(nextOf("build-rest")).toBe("Removed when the setup build ends");
    });

    it("offers no Keep on an awake setup build's row, and keeps the rest of its menu", async () => {
      mocks.realActions = true;
      renderPanel([
        row("build", { state: "awake", burst: true, setupBuild: true }),
      ]);
      expect(await menuOfRow("build")).toEqual([
        "Open terminal",
        "New task here",
        "—",
        "Rename",
        "Idle settings…",
        "Stop",
        "—",
        "Destroy",
      ]);
    });

    it("keeps a kept setup build's ordinary actions and gives it no Keep", () => {
      renderPanel([
        row("kept-build", {
          state: "awake",
          burst: false,
          setupBuild: true,
        }),
      ]);
      expect(nextOf("kept-build")).toBe("Removed when the setup build ends");
      expect(
        within(rowOf("kept-build")).getByTestId("row-primary").textContent,
      ).toBe("Suspend");
    });

    it("says an agent sandbox with no resting period is kept until you destroy it, once at rest", () => {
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
      expect(nextOf("kept")).toBe("Suspends after 10 min idle");
      expect(nextOf("kept-rest")).toBe("Kept until you destroy it");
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
      expect(nextOf("unreported")).toBe("Suspends after 10 min idle");
      expect(nextOf("unreported-rest")).toBeNull();
    });

    it("says the day a resting agent sandbox is removed", () => {
      const destroyAt = new Date(2027, 2, 1, 12).getTime();
      renderPanel([
        row("periodic", {
          state: "suspended",
          burst: true,
          setupBuild: false,
          destroyAfterRestingMinutes: 7 * 24 * 60,
          destroyAt,
        }),
      ]);
      expect(nextOf("periodic")).toBe(
        `Removed on ${formatSandboxDate(destroyAt, false)}`,
      );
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

    it("replaces Resume with a payer change when membership is lost", async () => {
      renderActionableRows([
        row("private", {
          environmentId: PERSONAL_ENV,
          state: "suspended",
          payerTeamId: "former",
          frozen: true,
          frozenAt: 1,
        }),
      ]);
      act(() => useAuthStore.setState({ status: "unverified" }));
      expect(
        within(rowOf("private")).queryByText(/The team no longer pays/),
      ).toBeNull();
      act(() => useAuthStore.setState({ status: "signed-in" }));
      expect(
        within(rowOf("private")).getByText(/The team no longer pays/),
      ).toBeTruthy();
      expect(rowOf("private").textContent).not.toMatch(/out of credits/i);
      const menu = await openRowMenu("private");
      expect(menuLines(menu)[0]).toBe("Change who pays…");
      expect(
        within(menu).queryByRole("menuitem", { name: "Resume" }),
      ).toBeNull();
      fireEvent.click(
        within(menu).getByRole("menuitem", { name: "Change who pays…" }),
      );
      expect(
        screen.getByRole("radio", { name: "Your own account", checked: true }),
      ).toBeTruthy();
    });

    it("keeps a row in its place while its Suspend confirmation is open", async () => {
      const page = renderActionableRows([
        row("first", { lastActivityAt: 300 }),
        row("held", { lastActivityAt: 200 }),
        row("last", { state: "suspended", lastActivityAt: 100 }),
      ]);
      await chooseInRowMenu("held", "Suspend");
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
      await chooseInRowMenu("held", "Destroy");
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
      expect(stateOf("older")).toBe("1 session running");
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

  it("says when a withdrawn row is removed, only where the server announces one", () => {
    const endsAt = Date.UTC(2026, 11, 1);
    renderPanel([
      row("withdrawn", {
        burst: true,
        setupBuild: false,
        destroyAfterRestingMinutes: 7 * 24 * 60,
        withdrawalEndsAt: endsAt,
      }),
      row("plain", { withdrawalEndsAt: null }),
    ]);

    expect(nextOf("withdrawn")).toBe(
      `Removed on ${formatSandboxUtcDay(endsAt)}`,
    );
    expect(nextOf("plain")).toBe("Suspends after 10 min idle");
  });

  it("says when a frozen Personal row is removed, ahead of its withdrawal day", () => {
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

    expect(stateOf("frozen")).toBe("Out of credits");
    expect(nextOf("frozen")).toBe(
      `Removed on ${formatSandboxDate(frozenDestroyAt(frozenAt), false)}`,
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

  describe("destroying ticked rows through the Settings list query", () => {
    function mount(rows: readonly SandboxSummary[]) {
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
      hostPage();
      renderUi(<SandboxesSettingsPanel />);
      return { binding };
    }

    /** Ticks each row and presses the bar's Destroy; answers the dialog. */
    async function confirmTicked(
      rows: readonly SandboxSummary[],
    ): Promise<HTMLElement> {
      for (const target of rows) {
        fireEvent.click(
          await screen.findByRole("checkbox", {
            name: `Select ${target.displayName}`,
          }),
        );
      }
      const noun = rows.length === 1 ? "sandbox" : "sandboxes";
      fireEvent.click(
        screen.getByRole("button", {
          name: `Destroy ${rows.length} selected ${noun}`,
        }),
      );
      return screen.getByRole("dialog", {
        name: `Destroy ${rows.length} ${noun}?`,
      });
    }

    function targetLines(dialog: HTMLElement): readonly string[] {
      return within(dialog)
        .getAllByTestId("sandbox-destroy-selected-target")
        .map((target) => target.textContent);
    }

    const first = row("idle-a", { state: "suspended", burst: true });
    const second = row("idle-b", { state: "suspended", burst: false });

    it("skips a ticked row that woke or became an Automations host, saying why, and reads one the list no longer has as destroyed", async () => {
      const lost = row("idle-lost", { state: "suspended" });
      const changed = row("idle-changed", { state: "suspended" });
      const { binding } = mount([first, second, changed, lost]);
      const dialog = await confirmTicked([first, second, changed, lost]);
      binding.auth.listSandboxes.mockResolvedValue({
        kind: "ok",
        response: {
          sandboxes: [
            first,
            { ...second, state: "awake" },
            { ...changed, kind: "automation" },
          ],
        },
      });
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Destroy 4" }),
      );

      await waitFor(() =>
        expect(targetLines(dialog)).toEqual([
          "idle-aDestroyed",
          "idle-bSkipped · no longer idle, left as it is",
          "idle-changedSkipped · no longer available to destroy, left as it is",
          "idle-lostDestroyed",
        ]),
      );
      expect(binding.auth.destroySandbox.mock.calls).toEqual([
        [first.id, true, true],
      ]);
      expect(names()).toContain(second.displayName);
    });

    it("says Destroying… on each row while the batch runs, then puts Retry destroy on the row that failed and Retry in the dialog", async () => {
      const { binding } = mount([first, second]);
      const firstAnswer = Promise.withResolvers<SandboxVerbFetchResult>();
      const secondAnswer = Promise.withResolvers<SandboxVerbFetchResult>();
      binding.auth.destroySandbox.mockImplementation((sandboxId) =>
        sandboxId === first.id ? firstAnswer.promise : secondAnswer.promise,
      );
      const dialog = await confirmTicked([first, second]);
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Destroy 2" }),
      );
      await waitFor(() =>
        expect([stateOf(first.id), stateOf(second.id)]).toEqual([
          "Destroying…",
          "Destroying…",
        ]),
      );
      await act(async () => {
        firstAnswer.resolve({ kind: "ok", settled: true });
        secondAnswer.resolve(refusal(503, "provider-error"));
        await Promise.all([firstAnswer.promise, secondAnswer.promise]);
      });

      await within(rowOf(second.id)).findByRole("alert", { hidden: true });
      expect(stateOf(second.id)).toBe("Couldn't destroy");
      expect(nextOf(second.id)).toBe("SBX-0413");
      expect(
        within(dialog)
          .getByRole("button", { name: "Retry" })
          .hasAttribute("disabled"),
      ).toBe(false);
      expect((await menuOfRow(second.id))[0]).toBe("Retry destroy");
    });

    it("says a target the server no longer finds was left, with nothing to retry and no failure on its row", async () => {
      const { binding } = mount([first]);
      binding.auth.destroySandbox.mockResolvedValueOnce(
        refusal(404, "sandbox_not_found"),
      );
      const dialog = await confirmTicked([first]);
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Destroy 1" }),
      );

      await waitFor(() =>
        expect(dialog.textContent).toContain(
          "Skipped · no longer available to destroy, left as it is",
        ),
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
    });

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
      await chooseInRowMenu("awake-a", "Destroy");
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

    it("asks again on a row Retry from a failed batch, and destroys a target that woke only once confirmed, with no guard", async () => {
      const { binding } = mount([first]);
      binding.auth.destroySandbox.mockResolvedValueOnce(
        refusal(503, "provider-error"),
      );
      const dialog = await confirmTicked([first]);
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Destroy 1" }),
      );
      await within(rowOf(first.id)).findByRole("alert", { hidden: true });
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      binding.auth.listSandboxes.mockResolvedValue({
        kind: "ok",
        response: { sandboxes: [{ ...first, state: "awake" }] },
      });
      await chooseInRowMenu("idle-a", "Retry destroy");
      const asked = await screen.findByRole("dialog", {
        name: "Destroy idle-a?",
      });
      expect(binding.auth.destroySandbox.mock.calls).toEqual([
        [first.id, true, true],
      ]);

      await userEvent.type(
        within(asked).getByTestId("sandbox-confirm-destroy-typed"),
        "idle-a",
      );
      await userEvent.click(
        within(asked).getByRole("button", { name: "Destroy" }),
      );
      await waitFor(() =>
        expect(binding.auth.destroySandbox.mock.calls).toEqual([
          [first.id, true, true],
          [first.id, false, true],
        ]),
      );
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

  it("passes an unpaid macOS sheet request from blank team Setup and returns to the same tab on cancel", async () => {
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
    mocks.setupDataByOs.set("macos", {
      settings: { ...setupSettings, setup: { enabled: true, turnOnCount: 0 } },
      builds: [],
    });
    host.environments = [
      descriptor(TEAM_ENV, "organization", "team-acme", "editor"),
    ];
    await withSettingsTabSelected();
    act(() =>
      useSettingsEnvironmentPickStore
        .getState()
        .setPick({ kind: "team", environmentId: TEAM_ENV }),
    );
    renderPanel([]);
    openTab("Setup");
    const draft = useLandingDraftStore.getState().activeDraftId;
    const button = await screen.findByRole("button", {
      name: "Set up with an agent",
    });
    expect(
      screen.getByText("You see the price before you book a Mac."),
    ).toBeTruthy();
    fireEvent.click(button);
    await waitFor(() =>
      expect(useSandboxesPageStore.getState().macSetupSheet).not.toBeNull(),
    );
    const request = useSandboxesPageStore.getState().macSetupSheet;
    expect(request).toEqual({
      os: "macos",
      payer: { kind: "team", id: "team-acme" },
      environmentId: TEAM_ENV,
      message: "Set up this environment.",
      choice: { kind: "book" },
    });
    if (!request) throw new Error("Expected the sheet");
    act(() => dismissMacSetupSheet(request));
    expect(
      screen.getByRole("tab", { name: "macOS", selected: true }),
    ).toBeTruthy();
    expect(useLandingDraftStore.getState().activeDraftId).toBe(draft);
    expect(mocks.close).not.toHaveBeenCalled();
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

  it("opens Personal Setup when the failed list finally names the environment", async () => {
    const real = await vi.importActual<
      typeof import("@/hooks/sandboxes/use-sandbox-configurations")
    >("@/hooks/sandboxes/use-sandbox-configurations");
    vi.mocked(useSandboxConfigurations).mockImplementation(
      real.useSandboxConfigurations,
    );
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-me", username: "me" },
    });
    mocks.catalogue = CATALOGUE;
    mocks.setupDataByOs.set("linux", { settings: setupSettings, builds: [] });
    host.environments = [descriptor(PERSONAL_ENV, "user", "user-me", "owner")];
    await withSettingsTabSelected();
    const reads = vi
      .spyOn(hostPage().auth, "listEnvironments")
      .mockResolvedValueOnce({ kind: "no_response" });
    startEnvironmentListClock();
    renderPanel([]);
    openTab("Setup");
    await advanceEnvironmentTime(29_999);
    expect(reads).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByRole("button", { name: "Set up with an agent" }),
    ).toBeNull();
    await advanceEnvironmentTime(1_000);
    expect(
      screen.getByRole("button", { name: "Set up with an agent" }),
    ).toBeTruthy();
  });

  it("restores one Set up with an agent action when the list recovers on the open Setup tab", async () => {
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
    const reads = vi
      .spyOn(hostPage().auth, "listEnvironments")
      .mockResolvedValueOnce({ kind: "no_response" });
    startEnvironmentListClock();
    renderPanel([
      row("a", { state: "awake", environmentId: TEAM_ENV }),
      row("b", { state: "awake", environmentId: TEAM_ENV }),
      row("c", { state: "awake", environmentId: TEAM_ENV }),
    ]);
    // The inactive tab stays mounted to preserve edits.
    await advanceEnvironmentTime(30_000);
    expect(reads).toHaveBeenCalledTimes(1);
    openTab("Setup");
    await advanceEnvironmentTime(1_000);

    expect(
      screen.getAllByRole("button", { name: "Set up with an agent" }),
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

  it("names a row in full and says what it is for", () => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-me", username: "me" },
    });
    mocks.realActions = true;
    const displayName =
      "A sandbox name that must stay completely visible on one wrapping line";
    renderPanel([
      row("sbx-kept", {
        displayName,
        burst: false,
        createdByAgentId: "agent-1",
        createdByAgentName: "Planner",
        createdByTaskTitle: "Sandbox setup",
        createdBy: null,
        keptBy: { userId: "user-me", displayName: "Me" },
      }),
    ]);

    const kept = rowOf("sbx-kept");
    expect(within(kept).getByTestId("sandboxes-row-name").textContent).toBe(
      displayName,
    );
    expect(purposeOf(kept)).toBe("Sandbox setup");
    useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  });

  describe("a row's sessions", () => {
    function running(count: number): SandboxSessionReport {
      return liveSessionReport(
        {
          agents: Array.from({ length: count }, (_, index) =>
            agentSessionFixture({
              sessionId: `chat-${index}`,
              name: "Planner",
              working: true,
            }),
          ),
          terminals: [],
        },
        count > 0,
      );
    }

    it.each([
      { report: running(1), line: "1 session running" },
      { report: running(12), line: "12 sessions running" },
      { report: running(0), line: "Nothing running" },
      { report: { kind: "unknown" } as const, line: "Awake" },
    ])("reads $line, naming no session", ({ report, line }) => {
      mocks.report = report;
      renderPanel([row("sbx-awake", { state: "awake" })]);

      expect(stateOf("sbx-awake")).toBe(line);
      expect(rowOf("sbx-awake").textContent).not.toContain("Planner");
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

    it("sums only the owner-paid charges outside team environments, destroyed sandboxes included", () => {
      mocks.configurations = [{ kind: "personal" }, TEAM_DAY];
      mocks.costs = costsOf(
        [
          {
            environmentId: "env-personal",
            todayMillicredits: 900,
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

    const workCutoffAtMs = new Date(2099, 0, 3, 18).getTime();
    const paidUntilMs = workCutoffAtMs + 300_000;
    const booked = {
      ...BOOKED_MAC_ROW,
      environmentId: PERSONAL_ENV,
      state: "stopped",
      booking: {
        ...BOOKED_MAC_ROW.booking,
        workCutoffAt: workCutoffAtMs,
        paidUntil: paidUntilMs,
      },
      macCost: { state: "covered", workCutoffAtMs, paidUntilMs },
    } satisfies SandboxSummary;

    function showMac(summary: SandboxSummary) {
      mocks.realActions = true;
      mocks.personalEnvironmentId = PERSONAL_ENV;
      mocks.sandboxes = [summary];
      return renderUi(<SandboxesSettingsPanel />);
    }

    it.each(["list failure", "cost conflict"] as const)(
      "withdraws the Mac disk promise on %s with the last list still mounted",
      (reason) => {
        const kept = row("sbx-a", {
          os: "macos",
          state: "stopped",
          environmentId: PERSONAL_ENV,
          priceMcPerHour: null,
          macCost: {
            state: "kept",
            keptUntilMs: paidUntilMs,
            diskHourlyMc: 16,
          },
        });
        const panel = showMac(kept);
        expect(rowOf(kept.id).textContent).toContain("Disk kept until");
        const costs = costsOf([], 16);
        mocks.listFailed = reason === "list failure";
        mocks.costs = {
          ...costs,
          sandboxes: [
            {
              ...costs.sandboxes[0],
              state: "stopped",
              macCost: mocks.listFailed ? kept.macCost : { state: "uncertain" },
            },
          ],
        };
        panel.rerender(<SandboxesSettingsPanel />);
        expect(rowOf(kept.id).textContent).not.toContain("Disk kept until");
      },
    );

    it.each(["list failure", "cost conflict"] as const)(
      "withdraws Mac Start on %s without replacing the listed booking",
      async (reason) => {
        const panel = showMac(booked);
        const menu = await openRowMenu(BOOKED_MAC_ROW.displayName);
        const start = () =>
          within(menu).queryByRole("menuitem", { name: "Start" });
        expect(start()).toBeTruthy();
        const costs = costsOf([], 0);
        mocks.listFailed = reason === "list failure";
        mocks.costs = {
          ...costs,
          sandboxes: [
            {
              ...costs.sandboxes[0],
              sandboxId: booked.id,
              state: "stopped",
              macCost: mocks.listFailed
                ? booked.macCost
                : {
                    state: "covered",
                    workCutoffAtMs: workCutoffAtMs + 1,
                    paidUntilMs,
                  },
            },
          ],
        };
        panel.rerender(<SandboxesSettingsPanel />);
        expect(start()).toBeNull();
        expect(rowOf(booked.id).textContent).not.toContain("Booked until");
        mocks.listFailed = false;
        mocks.costs = null;
        panel.rerender(<SandboxesSettingsPanel />);
        expect(start()).toBeTruthy();
      },
    );

    it.each([-1, 0, 1])(
      "checks the mounted Mac row at dispatch, cutoff offset %i ms",
      async (offset) => {
        const clock = vi
          .spyOn(Date, "now")
          .mockReturnValue(workCutoffAtMs - 1000);
        onTestFinished(() => {
          clock.mockRestore();
        });
        showMac(booked);
        const start = within(
          await openRowMenu(BOOKED_MAC_ROW.displayName),
        ).getByRole("menuitem", { name: "Start" });
        clock.mockReturnValue(workCutoffAtMs + offset);
        await act(async () => {
          fireEvent.click(start);
          await Promise.resolve();
        });
        expect(
          mocks.fallbackBinding?.auth.runSandboxVerb,
        ).toHaveBeenCalledTimes(offset < 0 ? 1 : 0);
      },
    );

    it.each(
      [
        refusal(502, "provider_failed"),
        refusal(409, "sandbox_transition_conflict"),
      ].flatMap((failure) =>
        ["uncertain", "shifted cutoff", "cutoff", "eligible"].map((read) => ({
          failure,
          read,
        })),
      ),
    )(
      "rechecks row Start after a $failure.status ($read)",
      async ({ failure, read }) => {
        const clock = vi
          .spyOn(Date, "now")
          .mockReturnValue(workCutoffAtMs - 1000);
        onTestFinished(() => {
          clock.mockRestore();
        });
        const request = mocks.fallbackBinding?.auth.runSandboxVerb;
        request?.mockResolvedValue(failure);
        const panel = showMac(booked);
        const menu = () => openRowMenu(BOOKED_MAC_ROW.displayName);
        fireEvent.click(
          within(await menu()).getByRole("menuitem", { name: "Start" }),
        );
        await within(rowOf(booked.id)).findByText("Couldn't start");
        const items = within(await menu());
        const retry = () =>
          items.queryByRole("menuitem", { name: "Retry start" });
        expect(retry()).toBeTruthy();
        if (read === "uncertain" || read === "shifted cutoff") {
          const costs = costsOf([], 0);
          mocks.costs = {
            ...costs,
            sandboxes: [
              {
                ...costs.sandboxes[0],
                sandboxId: booked.id,
                state: "stopped",
                macCost:
                  read === "uncertain"
                    ? { state: "uncertain" }
                    : {
                        state: "covered",
                        workCutoffAtMs: workCutoffAtMs + 1,
                        paidUntilMs,
                      },
              },
            ],
          };
          panel.rerender(<SandboxesSettingsPanel />);
          expect(retry()).toBeNull();
        } else {
          if (read === "cutoff") clock.mockReturnValue(workCutoffAtMs);
          fireEvent.click(items.getByRole("menuitem", { name: "Retry start" }));
          if (read === "cutoff")
            expect(
              within(await menu()).queryByRole("menuitem", {
                name: "Retry start",
              }),
            ).toBeNull();
        }
        if (read !== "eligible")
          expect(
            within(rowOf(booked.id)).getByText("Couldn't start"),
          ).toBeTruthy();
        await waitFor(() =>
          expect(request).toHaveBeenCalledTimes(read === "eligible" ? 2 : 1),
        );
      },
    );

    it.each(
      [
        refusal(409, "sandbox_transition_conflict"),
        refusal(502, "provider_failed"),
      ].flatMap((failure) => [
        { failure, path: "observed awake", cached: false },
        { failure, path: "missed awake", cached: false },
        { failure, path: "missed awake", cached: true },
      ]),
    )(
      "dismisses a failed Mac Start ($failure.status) after $path (cached $cached)",
      async ({ failure, path, cached }) => {
        const binding = mocks.fallbackBinding;
        if (!binding) throw new Error("Expected sandbox binding");
        binding.auth.runSandboxVerb.mockResolvedValue(failure);
        const { queryClient } = harness ?? hostPage();
        const panel = showMac(booked);
        const start = within(await openRowMenu(booked.displayName)).getByRole(
          "menuitem",
          { name: "Start" },
        );
        if (cached) {
          const userId =
            useAuthStore.getState().contextMetadata?.userId ?? null;
          queryClient.setQueryData(
            sandboxQueryKeys.list(binding.auth, userId),
            { sandboxes: [booked] },
          );
        }
        fireEvent.click(start);
        await within(rowOf(booked.id)).findByText("Couldn't start");
        expect(
          queryClient.getMutationCache().getAll().at(-1)?.state.context,
        ).toMatchObject({
          pressedFrom: cached ? "stopped" : null,
        });
        for (const [state, generation] of [
          ["awake", 3],
          ["stopped", 4],
        ] as const) {
          if (state === "awake" && path === "missed awake") continue;
          mocks.sandboxes = [
            {
              ...booked,
              state,
              lastTransitionAt: booked.lastTransitionAt + generation * 1000,
              booking: { ...booked.booking, generation },
            },
          ];
          panel.rerender(<SandboxesSettingsPanel />);
          expect(
            within(rowOf(booked.id)).queryByText("Couldn't start"),
          ).toBeNull();
        }
        const items = within(await openRowMenu(booked.displayName));
        expect(
          items.queryByRole("menuitem", { name: "Retry start" }),
        ).toBeNull();
        expect(items.getByRole("menuitem", { name: "Start" })).toBeTruthy();
        expect(
          mocks.fallbackBinding?.auth.runSandboxVerb,
        ).toHaveBeenCalledTimes(1);
      },
    );

    it("omits the hourly rate for a team-funded personal Mac alone and counts only a paying peer", () => {
      const costs = costsOf([], 20);
      mocks.costs = {
        ...costs,
        sandboxes: [
          ...costs.sandboxes,
          {
            ...costs.sandboxes[0],
            sandboxId: booked.id,
            todayMillicredits: 420,
          },
        ],
      };
      const mac = { ...booked, payerTeamId: "team-1", state: "awake" as const };
      mocks.sandboxes = [mac];
      const panel = renderUi(<SandboxesSettingsPanel />);
      expect(rowOf(mac.id)).toBeTruthy();
      expect(strip().textContent).not.toContain("an hour");
      expect(strip().textContent).not.toContain("$0.42");
      mocks.sandboxes = [mac, row("sbx-a", { environmentId: PERSONAL_ENV })];
      panel.rerender(<SandboxesSettingsPanel />);
      expect(strip().textContent).toContain("$0.12");
      expect(strip().textContent).toContain("$0.02 today");
    });

    it("excludes team-paid rows from Personal's live rate and fallback day total", () => {
      const personal = costsOf([], 20);
      mocks.costs = {
        ...personal,
        sandboxes: [
          ...personal.sandboxes,
          {
            ...personal.sandboxes[0],
            sandboxId: "sbx-b",
            todayMillicredits: 420,
          },
        ],
      };
      renderPanel([
        row("sbx-a", { environmentId: PERSONAL_ENV, payerTeamId: null }),
        row("sbx-b", { environmentId: PERSONAL_ENV, payerTeamId: "team-1" }),
      ]);
      expect(strip().textContent).toContain("$0.12");
      expect(strip().textContent).toContain("$0.02 today");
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

    /** One sandbox charged 1.00 on the day `daysAgo` days before today. */
    function usageCharged(
      daysAgo: number,
    ): Parameters<typeof sandboxUsageAnswer>[1] {
      const date = lastNCalendarDays(
        daysAgo + 1,
        getViewerTimeZone(),
        Date.now(),
      )[0];
      return {
        window: { fromAtMs: 0, toAtMs: Date.now() + 1 },
        coverage: "complete",
        sandboxes: [
          {
            sandboxId: "sbx-a",
            settledAmountMc: 1_000,
            awakeMinutes: 35,
            suspendedMinutes: 0,
            label: null,
            lifetimeAwakeMinutes: 35,
            days: [{ date, settledAmountMc: 1_000 }],
          },
        ],
      };
    }

    function noUsage(): Parameters<typeof sandboxUsageAnswer>[1] {
      return { ...usageCharged(0), sandboxes: [] };
    }

    function signIn(): void {
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: "user-me", username: "me" },
      });
    }

    it("leaves today's figure out once the cost card draws a Today bar", async () => {
      host.sandboxUsage = () => usageCharged(0);
      signIn();
      mocks.costs = costsOf([], 20);
      renderPanel([row("sbx-a", {})]);

      await screen.findByTestId("sandboxes-cost-chart");

      expect(strip().textContent).not.toContain("$0.02 today");
    });

    it("shows no cost card to a new account whose only row is the unstarted Automations one", async () => {
      const windows: number[] = [];
      host.sandboxUsage = (windowDays) => {
        windows.push(windowDays);
        return noUsage();
      };
      signIn();
      mocks.automation = { available: true, sandbox: null, pods: [] };
      renderPanel([]);

      expect(
        screen.getByTestId("sandboxes-row-automations-unstarted"),
      ).toBeDefined();
      await waitFor(() => expect(windows).toEqual([7, 90]));
      await waitFor(() =>
        expect(
          harness?.queryClient
            .getQueryCache()
            .findAll({
              predicate: (query) =>
                hostQueryKeys.matchesMethodOnAnyHost(
                  query.queryKey,
                  "host.usage.sandboxSummary",
                ),
            })
            .map((query) => query.state.status),
        ).toEqual(["success", "success"]),
      );
      expect(screen.queryByTestId("sandboxes-cost-dashboard")).toBeNull();
    });

    it("shows the cost card for an account whose only charge is older than the default period", async () => {
      host.sandboxUsage = (windowDays) =>
        windowDays === 7 ? noUsage() : usageCharged(14);
      signIn();
      const user = userEvent.setup();
      renderPanel([]);

      const card = within(
        await screen.findByTestId("sandboxes-cost-dashboard"),
      );
      expect(card.getByTestId("sandboxes-cost-total").textContent).toBe(
        "$0.00",
      );
      expect(card.getByText("No sandbox usage in this period.")).toBeDefined();
      expect(card.getByRole("tab", { name: "7 days" })).toBeDefined();
      expect(card.getByRole("tab", { name: "90 days" })).toBeDefined();

      await user.click(card.getByRole("tab", { name: "30 days" }));

      await waitFor(() =>
        expect(card.getByTestId("sandboxes-cost-total").textContent).toBe(
          "$1.00",
        ),
      );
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

  describe("a team's list", () => {
    const ACME = {
      kind: "team",
      teamId: "team-1",
      teamName: "Acme",
      environmentId: TEAM_ENV,
    } as const;

    function viewAs(role: "admin" | "editor"): void {
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: "user-me", username: "me" },
      });
      mocks.catalogue = CATALOGUE;
      mocks.configurations = [ACME];
      host.environments = [
        descriptor(TEAM_ENV, "organization", "team-1", role),
      ];
      mocks.fallbackBinding?.auth.getTeamEnvironment.mockResolvedValue({
        kind: "ok",
        environmentId: TEAM_ENV,
      });
      useSettingsEnvironmentPickStore.setState({
        pick: { kind: "team", environmentId: TEAM_ENV },
      });
    }

    it("is titled for the team", () => {
      viewAs("editor");
      renderPanel([]);

      expect(tab(/^Acme's sandboxes/)).toBeTruthy();
      expect(
        screen.getByText(
          "Cloud machines your team's agents and shells run on.",
        ),
      ).toBeTruthy();
    });

    it.each([
      {
        starter: "You",
        createdBy: { userId: "user-me", displayName: "Me" },
      },
      {
        starter: "Grace",
        createdBy: { userId: "user-grace", displayName: "Grace" },
      },
    ])(
      "says under a row's name that $starter started it, and what for",
      ({ starter, createdBy }) => {
        viewAs("editor");
        renderPanel([
          row("sbx-task", {
            environmentId: TEAM_ENV,
            createdBy,
            createdByTaskTitle: "Sandbox setup",
          }),
        ]);

        expect(purposeOf(rowOf("sbx-task"))).toBe(`${starter} · Sandbox setup`);
      },
    );

    it("names who stopped a sandbox", () => {
      viewAs("editor");
      renderPanel([
        row("sbx-stopped", {
          state: "stopped",
          environmentId: TEAM_ENV,
          operation: sandboxOperationFixture({
            state: "stopped",
            actor: { userId: "user-grace", displayName: "Grace" },
          }),
        }),
      ]);

      expect(stateOf("sbx-stopped")).toBe("Stopped by Grace");
    });

    it.each([
      { role: "admin", first: "Add credits ↗" },
      { role: "editor", first: "Resume" },
    ] as const)(
      "says a frozen row's team ran out of credits and offers an $role $first first",
      async ({ role, first }) => {
        mocks.realActions = true;
        viewAs(role);
        renderPanel([
          row("sbx-frozen", {
            state: "suspended",
            frozen: true,
            frozenAt: Date.UTC(2026, 9, 20),
            environmentId: TEAM_ENV,
          }),
        ]);

        expect(stateOf("sbx-frozen")).toBe("Out of credits");
        expect(nextOf("sbx-frozen")).toBe("Acme's credits ran out");
        // Nobody is an Admin until the person's environments are read.
        await waitFor(() =>
          expect(
            harness?.queryClient
              .getQueryCache()
              .getAll()
              .filter((query) =>
                JSON.stringify(query.queryKey).includes("environment.list"),
              )
              .map((query) => query.state.status),
          ).toEqual(["success"]),
        );
        expect(await menuOfRow("sbx-frozen")).toEqual([
          first,
          "—",
          "Rename",
          "—",
          "Destroy",
        ]);
      },
    );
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
      expect(stateOf(sandbox.id)).toBe("Destroying…");
      expect(within(destroying).queryByTestId("sandboxes-row-next")).toBeNull();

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
    expect(stateOf(sandbox.id)).toBe("Resuming…");

    mocks.sandboxes = [{ ...sandbox, state: "awake" }];
    mocks.sessionFailed = true;
    panel.rerender(<SandboxesSettingsPanel />);
    expect(stateOf(sandbox.id)).toBe("Resuming…");

    mocks.resumePending = false;
    mocks.sessionFailed = false;
    mocks.report = liveSessionReport({ agents: [], terminals: [] }, false);
    panel.rerender(<SandboxesSettingsPanel />);
    expect(stateOf(sandbox.id)).toBe("Nothing running");

    // Lifecycle state changes always take over from the pending wake.
    mocks.resumePending = false;
    mocks.sandboxes = [{ ...sandbox, state: "stopped" }];
    panel.rerender(<SandboxesSettingsPanel />);
    expect(stateOf(sandbox.id)).toBe("Stopped");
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
    await waitFor(() => expect(host.status).toHaveBeenCalledTimes(1));
    expect(stateOf(resuming.id)).toBe("Resuming…");

    await act(() =>
      page.queryClient.invalidateQueries({
        queryKey: sandboxQueryKeys.list(binding.auth, "u-viewer"),
      }),
    );
    expect(stateOf(resuming.id)).toBe("Resuming…");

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
    expect(stateOf(resuming.id)).toBe("Resuming…");
    await act(async () => {
      confirmation.resolve({ kind: "ok", response: { sandboxes: [awake] } });
      await confirmation.promise;
    });
    // host.status is still unanswered; the fresh lifecycle read owns this verdict.
    await waitFor(() => expect(stateOf(resuming.id)).toBe("Can't connect"));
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
      await screen.findByTestId("sandboxes-row");
      const lifecycle = stateOf(sandbox.id);
      expect(lifecycle).toBe("Awake");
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
      expect(stateOf(sandbox.id)).toBe(lifecycle);

      // A flapping directory joins the outstanding read, never cancels/restarts it.
      mocks.entry = online;
      panel.rerender(<SandboxesSettingsPanel />);
      mocks.entry = gone;
      panel.rerender(<SandboxesSettingsPanel />);
      expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2);
      expect(stateOf(sandbox.id)).toBe(lifecycle);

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
          nextState === "destroying" ? "Destroying…" : "Can't connect";
        await waitFor(() => expect(stateOf(sandbox.id)).toBe(expected));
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
    await screen.findByTestId("sandboxes-row");
    const lifecycle = stateOf(sandbox.id);
    expect(lifecycle).toBe("Awake");
    mocks.sessionFailed = true;
    panel.rerender(<SandboxesSettingsPanel />);
    await waitFor(() =>
      expect(binding.auth.listSandboxes).toHaveBeenCalledTimes(2),
    );
    expect(stateOf(sandbox.id)).toBe(lifecycle);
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
    expect(stateOf(sandbox.id)).toBe(lifecycle);

    binding.auth.listSandboxes.mockImplementation(() =>
      Promise.resolve({ kind: "ok", response: { sandboxes: [sandbox] } }),
    );
    await act(() =>
      page.queryClient.invalidateQueries({
        queryKey: authQueryKeys.registeredHostsAll(),
      }),
    );
    await waitFor(() => expect(stateOf(sandbox.id)).toBe("Can't connect"));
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
    const lines = () => [stateOf(cachedAwake.id), nextOf(cachedAwake.id)];
    await waitFor(() => expect(stateOf(cachedAwake.id)).toBe("Setup failed"));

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
    expect(reads.mock.calls[1]).toEqual(["sandbox-query:reconcile"]);
    const held = lines();
    expect(held[0]).toBe("Awake");
    expect(await menuOfRow(cachedAwake.id)).toEqual(HEALTHY_AWAKE_MENU);

    // A successful Destroy of another sandbox rewrites the list with the old
    // read's provenance: it is not a newer list read for this row.
    await recordSiblingDestroy(page.queryClient, queryKey, destroyedOther, () =>
      expect(lines()).toEqual(held),
    );
    await waitFor(() =>
      expect(rowOf(other.id).getAttribute("data-state")).toBe("stopped"),
    );
    panel.rerender(<SandboxesSettingsPanel />);
    expect(lines()).toEqual(held);
    expect(await menuOfRow(cachedAwake.id)).toEqual(HEALTHY_AWAKE_MENU);
    expect(reads).toHaveBeenCalledTimes(2);

    // A real list read that still lists the row awake confirms the outage.
    reads.mockImplementation(() =>
      Promise.resolve({
        kind: "ok",
        response: { sandboxes: [cachedAwake] },
      }),
    );
    await act(() => page.queryClient.invalidateQueries({ queryKey }));
    await waitFor(() => expect(stateOf(cachedAwake.id)).toBe("Can't connect"));
    expect(await menuOfRow(cachedAwake.id)).toEqual(UNREACHABLE_MENU);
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
      await screen.findByTestId("sandboxes-row");
      await chooseInRowMenu("Automations", "Retry");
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
      expect(screen.queryByTestId("sandboxes-row")).toBeNull();
      answerLookup();
      await settleHeldRetry("u1");

      expect(binding.auth.openSandboxAutomation).not.toHaveBeenCalled();
      expect(useLandingPanelStore.getState().tabs).toHaveLength(0);
    });

    it("still wakes the pod when a search hides the row whose Retry was pressed", async () => {
      const { binding, answerLookup } = mountHeldRetry();
      await clickRetryHeldInLookup(binding);

      await userEvent.type(screen.getByTestId("sandboxes-search"), "zzz");
      expect(screen.queryByTestId("sandboxes-row")).toBeNull();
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

    it("lists a released Automations row whose menu holds only Open terminal, and counts it", async () => {
      mocks.automation = NOT_CREATED;
      renderPanel([row("sbx-a", {}), row("sbx-b", {})]);

      const automations = within(unstarted());
      expect(automations.getByTestId("sandboxes-row-name").textContent).toBe(
        "Automations",
      );
      expect(purposeOf(unstarted())).toBe(
        "Built in, for your long-running shells",
      );
      expect(automations.getByTestId("sandboxes-row-state").textContent).toBe(
        "Not running",
      );
      expect(automations.getByTestId("sandboxes-row-next").textContent).toBe(
        "The next shell starts it",
      );
      expect(automations.getByTestId("sandboxes-row-cost").textContent).toBe(
        "—",
      );
      expect(tabCount()).toBe("3");
      expect(figure("Awake now")).toBe("2of 3 sandboxes");
      expect(menuLines(await openRowMenu("Automations"))).toEqual([
        "Open terminal",
      ]);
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

    it("describes a listed Automations row as built in", () => {
      renderPanel([OPENED]);

      expect(stateOf(OPENED.id)).toBe("Awake");
      expect(purposeOf(rowOf(OPENED.id))).toBe(
        "Built in, for your long-running shells",
      );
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

      expect(purposeOf(unstarted())).toBe(
        "Built in, for the team's long-running shells",
      );
      expect(
        within(unstarted()).getByTestId("sandboxes-row-state").textContent,
      ).toBe("Not running");
      expect(
        within(unstarted()).getByTestId("sandboxes-row-cost").textContent,
      ).toBe("—");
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

    it("reserves the first terminal pane and closes Settings before Automations enrollment", async () => {
      mocks.automation = NOT_CREATED;
      renderPanel([row("sbx-a", {})]);
      await chooseInRowMenu("Automations", "Open terminal");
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
      await chooseInRowMenu("Automations", "Open terminal");
      expect(useLandingPanelStore.getState().placeholder).toBe(pending);
      expect(mocks.close).toHaveBeenCalledTimes(1);
      expect(
        screen.queryByText("Couldn't open a terminal on Automations."),
      ).toBeNull();
    });

    it("keeps the pane request through row replacement and Settings unmount", async () => {
      mocks.automation = NOT_CREATED;
      const panel = renderUi(<SandboxesSettingsPanel />);
      await chooseInRowMenu("Automations", "Open terminal");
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
          { environmentId: PERSONAL_ENV, os: "macos" },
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

    const LIFECYCLE_MENU = [
      "Open terminal",
      "—",
      "Rename",
      "Stop",
      "—",
      "Destroy",
    ];
    const WITHHELD_MENU = ["Open terminal", "—", "Rename"];
    const RELEASED_MENU = [
      "Open terminal",
      "—",
      "Rename",
      "Start",
      "—",
      "Destroy",
    ];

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
      expect(await menuOfRow("pod-a")).toEqual(LIFECYCLE_MENU);
    });

    it("withholds lifecycle actions while the list read has an error", async () => {
      mocks.listFailed = true;
      mountTeam(
        [podRow("pod-a", "Auto", {})],
        [{ id: "pod-a", ordinal: 0 }],
        MEMBER_READ,
        AUTHENTICATED_USER_FIXTURE_ID,
      );
      expect(await menuOfRow("pod-a")).toEqual(WITHHELD_MENU);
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

      expect(stateOf("pod-a")).toBe("Awake");
      expect(await menuOfRow("pod-a")).toEqual(WITHHELD_MENU);
    });

    it("shows a team pod's setup failure and its lifecycle menu when the list read answered", async () => {
      mountFailedPod(false);

      expect(stateOf("pod-a")).toBe("Setup failed");
      expect(nextOf("pod-a")).toBe("0 of 2 settings applied · SBX-0520");
      expect(await menuOfRow("pod-a")).toEqual([
        "Open terminal",
        "Choose another host",
        "—",
        "Rename",
        "Stop",
        "—",
        "Destroy",
      ]);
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
      await vi.waitFor(async () =>
        expect(await menuOfRow("pod-a")).toEqual(LIFECYCLE_MENU),
      );

      reads.mockResolvedValueOnce({ kind: "network-error", detail: "offline" });
      await act(() => page.queryClient.invalidateQueries({ queryKey }));
      await waitFor(() =>
        expect(page.queryClient.getQueryState(queryKey)?.status).toBe("error"),
      );
      expect(await menuOfRow("pod-a")).toEqual(WITHHELD_MENU);
      expect(reads).toHaveBeenCalledTimes(2);

      await recordSiblingDestroy(
        page.queryClient,
        queryKey,
        destroyedOther,
        () => expect(stateOf("pod-a")).toBe("Awake"),
      );
      await waitFor(() =>
        expect(rowOf(other.id).getAttribute("data-state")).toBe("stopped"),
      );
      expect(await menuOfRow("pod-a")).toEqual(WITHHELD_MENU);
      expect(reads).toHaveBeenCalledTimes(2);

      reads.mockResolvedValue({ kind: "ok", response: { sandboxes: [pod] } });
      await act(() => page.queryClient.invalidateQueries({ queryKey }));
      expectTiedListOutcome(page.queryClient, queryKey, "success");
      await vi.waitFor(async () =>
        expect(await menuOfRow("pod-a")).toEqual(LIFECYCLE_MENU),
      );
    });

    it("withholds lifecycle actions when the membership read failed", async () => {
      mountTeam(
        [podRow("pod-a", "Auto", {})],
        [{ id: "pod-a", ordinal: 0 }],
        { data: undefined, isPending: false, isError: true },
        AUTHENTICATED_USER_FIXTURE_ID,
      );
      expect(await menuOfRow("pod-a")).toEqual(WITHHELD_MENU);
    });

    it("withholds lifecycle actions when a refetch failed after an earlier answer", async () => {
      mountTeam(
        [podRow("pod-a", "Auto", {})],
        [{ id: "pod-a", ordinal: 0 }],
        { data: member("t-acme"), isPending: false, isError: true },
        AUTHENTICATED_USER_FIXTURE_ID,
      );
      expect(await menuOfRow("pod-a")).toEqual(WITHHELD_MENU);
    });

    it("withholds lifecycle actions when the viewer's read does not name this team", async () => {
      mountTeam(
        [podRow("pod-a", "Auto", {})],
        [{ id: "pod-a", ordinal: 0 }],
        { data: member("t-other"), isPending: false, isError: false },
        AUTHENTICATED_USER_FIXTURE_ID,
      );
      expect(await menuOfRow("pod-a")).toEqual(WITHHELD_MENU);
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
      expect(await menuOfRow("pod-a")).toEqual(RELEASED_MENU);
      await chooseInRowMenu("Auto (Pod 1)", "Destroy");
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
      expect(await menuOfRow("pod-a")).toEqual(RELEASED_MENU);
      await chooseInRowMenu("Auto (Pod 1)", "Destroy");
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
        "Nothing is running on it. The disk and its files are lost. Published chat history stays readable.",
      );
    });

    it("withholds lifecycle actions when the membership read answered for another viewer", async () => {
      mountTeam(
        [podRow("pod-a", "Auto", {})],
        [{ id: "pod-a", ordinal: 0 }],
        MEMBER_READ,
        "someone-else",
      );
      expect(await menuOfRow("pod-a")).toEqual(WITHHELD_MENU);
    });
  });
});
