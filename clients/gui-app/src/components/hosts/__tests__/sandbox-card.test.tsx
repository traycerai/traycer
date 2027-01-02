import { BOOKED_MAC_ROW } from "@traycer/protocol/host/__tests__/__fixtures__/sandbox-booking";
import { resetSandboxesPage } from "@/stores/sandboxes/sandboxes-page-store";
import { setMobileApp } from "@/lib/mobile-app";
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
const hideWarning = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/sandboxes/use-sandbox-patch-mutation", () => ({
  useSandboxPatch: () => ({
    mutate: hideWarning,
    isPending: mocks.hidePending,
  }),
}));

import { formatSandboxDate } from "@/lib/sandboxes/sandbox-row-lines";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HOST_SANDBOX_STATES } from "@traycer/protocol/host/host-status";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { SandboxEgressEvent } from "@traycer/protocol/host/sandbox-egress";
import type { SandboxPolicyObservation } from "@/hooks/sandboxes/use-sandbox-egress-events";
import type {
  SandboxGrant,
  SandboxGrantsSummary,
} from "@traycer/protocol/host/sandbox-secrets";
import { hostListItemToDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type {
  SandboxCatalogue,
  SandboxCost,
  SandboxSummary,
  UserSandboxCost,
} from "@traycer/protocol/host/sandbox-control";
import {
  frozenDestroyAt,
  type SandboxRunwayWarning,
} from "@/lib/sandboxes/sandbox-balance";
import { SANDBOX_REFUSAL_CODE_BUSY } from "@traycer/protocol/host/sandbox-control";
import {
  createFakeSandboxBinding,
  refusal,
  type FakeSandboxBinding,
} from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import {
  sandboxOperationFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { sandboxQueryKeys } from "@/lib/query-keys";
import {
  chooseAcme,
  ACME_ACCOUNT,
  memberWithoutPersonalCredits,
} from "@/hooks/sandboxes/__tests__/sandbox-payer-fixture";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import { useAuthStore } from "@/stores/auth/auth-store";
import { ConfigurationSourceContext } from "@/components/settings/environment/configuration-source";
import { teamConfigSource } from "@/components/settings/panels/__tests__/team-config-source-fixture";
import { observeSandboxSetup } from "@/lib/host/return-watch";
import {
  nextListRead,
  recordSetupRead,
  useSetupAfter,
} from "@/hooks/sandboxes/use-sandbox-setup-held";
import {
  offlineSandboxHost,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { SANDBOX_VERB_FETCH_TIMEOUT_MS } from "@traycer-clients/shared/host-client/sandbox-control";

const WINDOWS_SANDBOX_LIMITATION =
  "Windows sandboxes have no desktop or Computer Use.";

interface RepairGuestResult {
  readonly guestConfigured: boolean;
  readonly guestConfigFailureReason: string | null;
}

interface RepairGuestOptions {
  readonly onSuccess: (result: RepairGuestResult) => void;
}

const mocks = vi.hoisted(() => ({
  binding: null as FakeSandboxBinding | null,
  toastSuccess: vi.fn(),
  toastInfo: vi.fn(),
  toastWarning: vi.fn(),
  toastFromAuthError: vi.fn<(error: Error, title: string) => void>(),
  catalogue: null as SandboxCatalogue | null,
  costs: null as UserSandboxCost | null,
  user: null as AuthenticatedUser | null,
  warning: { kind: "none" } as SandboxRunwayWarning,
  /** What `useSandboxEgressEvents` returns; the hook spy records its argument. */
  egressEvents: {
    events: [] as readonly SandboxEgressEvent[],
    applied: null as SandboxPolicyObservation | null,
  },
  useEgressEvents: vi.fn<(hostId: string | null) => void>(),
  /** What `useHostSupportsMethod` answers for every method. */
  supportsMethod: false,
  useSupportsMethod: vi.fn<(hostId: string | null, method: string) => void>(),
  hidePending: false,
  repairPending: false,
  repairMutate:
    vi.fn<(variables: object, options: RepairGuestOptions) => void>(),
  /** What `useSandboxGrants` returns; the hook spy records its argument. */
  grantsData: undefined as SandboxGrantsSummary | null | undefined,
  grantsError: false,
  grantsFetchStatus: "idle" as "idle" | "paused" | "fetching",
  grantsFetching: false,
  grantsSuccess: false,
  grantsRefetch: vi.fn<
    () => Promise<{
      data: SandboxGrantsSummary | null | undefined;
      isSuccess: boolean;
    }>
  >(),
  useGrants:
    vi.fn<(environmentId: string | null, hostId: string | null) => void>(),
  openEnvironmentPage:
    vi.fn<
      (address: {
        readonly configurationId: string | null;
        readonly pageId: string;
      }) => void
    >(),
}));

vi.mock("sonner", () => ({
  toast: {
    success: mocks.toastSuccess,
    info: mocks.toastInfo,
    warning: mocks.toastWarning,
  },
}));
vi.mock("@/lib/auth-error-toast", () => ({
  toastFromAuthError: mocks.toastFromAuthError,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => mocks.binding,
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({ refreshHostFleet: vi.fn() }),
  useRunnerHostOrNull: () => ({}),
}));
vi.mock("@/lib/host/fleet-refresh", () => ({ requestFleetRefresh: vi.fn() }));
// The destroy dialog reads the host's running-session count; this suite has no
// host runtime.
vi.mock("@/hooks/sandboxes/use-sandbox-session-report", () => ({
  useSandboxSessionReport: () => ({
    report: { kind: "unknown" },
    failed: false,
  }),
}));
// The secrets section's live parts talk to the sandbox host itself; the card's
// own suite has no host runtime, and they have their own tests.
vi.mock("@/hooks/sandboxes/use-sandbox-egress-events", () => ({
  useSandboxEgressEvents: (hostId: string | null) => {
    mocks.useEgressEvents(hostId);
    return mocks.egressEvents;
  },
}));
vi.mock("@/hooks/sandboxes/use-sandbox-grants-query", () => ({
  useSandboxGrants: (environmentId: string | null, hostId: string | null) => {
    mocks.useGrants(environmentId, hostId);
    return {
      data: mocks.grantsData,
      isError: mocks.grantsError,
      fetchStatus: mocks.grantsFetchStatus,
      isFetching: mocks.grantsFetching,
      isSuccess: mocks.grantsSuccess,
      isEnabled: true,
      refetch: mocks.grantsRefetch,
    };
  },
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostSupportsMethod: (hostId: string | null, method: string) => {
    mocks.useSupportsMethod(hostId, method);
    return mocks.supportsMethod;
  },
}));
vi.mock(
  "@/hooks/sandboxes/use-sandbox-repair-guest-configuration-mutation",
  () => ({
    useSandboxRepairGuestConfiguration: () => ({
      isPending: mocks.repairPending,
      mutate: mocks.repairMutate,
    }),
  }),
);
vi.mock("@/hooks/sandboxes/use-refresh-sandbox-costs", () => ({
  useRefreshSandboxCosts: () => undefined,
}));
vi.mock("@/hooks/sandboxes/use-sandbox-catalogue-query", () => ({
  useSandboxCatalogue: () => ({ data: mocks.catalogue }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-session-report", () => ({
  useSandboxSessionReport: () => ({
    report: { kind: "unknown" },
    failed: false,
  }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-costs-query", () => ({
  useSandboxCosts: () => ({ data: mocks.costs, isError: false }),
}));
vi.mock("@/hooks/host/use-running-agents", () => ({
  useRunningAgents: () => [],
}));
// The sandbox's own host answers this one; `useSandboxSettingsStatus` has its own tests.
vi.mock("@/hooks/sandboxes/use-sandbox-settings-status", () => ({
  useSandboxSettingsStatus: () => ({ data: undefined }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-cost-query", () => ({
  useSandboxCost: () => ({ data: undefined, isLoading: false }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-runway-warning", () => ({
  useSandboxRunwayWarning: () => mocks.warning,
}));
vi.mock("@/hooks/auth/use-auth-user-query", () => ({
  useAuthUser: () => ({ data: mocks.user }),
}));
vi.mock("@/components/settings/environment/open-environment-page", () => ({
  openEnvironmentPage: (address: {
    readonly configurationId: string | null;
    readonly pageId: string;
  }) => mocks.openEnvironmentPage(address),
}));

import {
  SandboxAdded,
  SandboxCostsPanel,
  SandboxCostSummary,
  SandboxDiagnosticsFacts,
  SandboxHeaderActions,
  SandboxHeaderNotices,
  SandboxSecretsPanel,
  SandboxSize,
  SandboxStaysOn,
} from "@/components/hosts/sandbox-card";
import { sandboxHeaderMenu } from "@/components/hosts/__tests__/sandbox-header-menu";
import type { HostHealthState } from "@/components/settings/host-scope/host-health";
import {
  buildHostScopeOptions,
  type HostScopeSandbox,
} from "@/components/settings/host-scope/host-scope-model";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { systemTabModalApiFixture } from "@/stores/tabs/__tests__/system-tab-modal-api-fixture";

const NAME = "build-box";
const AUTOMATION_PRICE = { awakeMc: 120, suspendedMc: 40, stoppedMc: 20 };

/** The card's GitHub block: one list item per line, with no bare GitHub label above them. */
function expectGithubLines(lines: readonly string[]): void {
  const block = screen.getByTestId("sandbox-card-github");
  expect(block.closest("details:not([open])")).toBeNull();
  expect(within(block).queryByText("GitHub", { exact: true })).toBeNull();
  expect(within(block).queryByRole("heading")).toBeNull();
  expect(block.querySelectorAll("ul")).toHaveLength(1);
  expect(block.querySelector(":scope > ul")).not.toBeNull();
  expect(
    within(block)
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual(lines);
}

function renderCard(sandbox: HostScopeSandbox): () => void {
  const { refresh } = renderCardOnHost(sandbox, null, "online");
  return () => refresh(sandbox);
}

function renderCardDestroyed(
  sandbox: HostScopeSandbox,
  onDestroyed: (() => void) | null,
): void {
  renderCardOnHost(sandbox, onDestroyed, "online");
}

function renderCardOnHost(
  initial: HostScopeSandbox,
  onDestroyed: (() => void) | null,
  hostState: HostHealthState,
): { queryClient: QueryClient; refresh: (next: HostScopeSandbox) => void } {
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false }, queries: { retry: false } },
  });
  const tree = (sandbox: HostScopeSandbox) => (
    <QueryClientProvider client={queryClient}>
      <SandboxHeaderActions
        sandbox={sandbox}
        onDestroyed={onDestroyed}
        renderActions={sandboxHeaderMenu("Host name", true)}
      />
      <SandboxHeaderNotices
        sandbox={sandbox}
        teamName={null}
        onDestroyed={onDestroyed}
      />
      <div data-testid="sandbox-header-cost">
        <SandboxCostSummary sandbox={sandbox} />
      </div>
      {sandbox.summary === null ? null : (
        <>
          <SandboxStaysOn sandbox={sandbox} />
          <SandboxAdded summary={sandbox.summary} day="2 Aug" />
          <div data-testid="sandbox-size">
            <SandboxSize
              summary={sandbox.summary}
              teamOwned={sandbox.teamOwned}
            />
          </div>
          <SandboxSecretsPanel hostState={hostState} sandbox={sandbox} />
        </>
      )}
      <SandboxDiagnosticsFacts sandbox={sandbox} />
    </QueryClientProvider>
  );
  const view = render(tree(initial));
  return { queryClient, refresh: (next) => view.rerender(tree(next)) };
}

function sandboxOf(
  state: HostScopeSandbox["state"],
  frozen: boolean,
  overrides: Parameters<typeof sandboxSummaryFixture>[0],
): HostScopeSandbox {
  return {
    state,
    registryState: state,
    frozen,
    summary: sandboxSummaryFixture({
      displayName: NAME,
      state: state ?? "awake",
      frozen,
      ...overrides,
    }),
    ownerKind: "user",
    teamOwned: false,
  };
}

function oneSecretGrant(): SandboxGrantsSummary {
  return {
    version: 3,
    grants: [
      {
        secretName: "PROD_DB",
        kind: "password",
        protocol: "postgres",
        source: "approved",
        connectorName: null,
        rotation: null,
        routes: [
          {
            route: "route-1",
            destination: "db.internal",
            port: 5432,
            unready: null,
          },
        ],
      },
    ],
    github: null,
  };
}

function actionTestIds(): string[] {
  return screen
    .queryAllByTestId(/^sandbox-card-(suspend|resume|stop|start|destroy)$/)
    .map((el) => el.getAttribute("data-testid") ?? "");
}

const COST: SandboxCost = {
  sandboxId: "sbx_1",
  currentRateMillicreditsPerHour: 120,
  state: "awake",
  frozen: false,
  charged: {
    computeMillicredits: 5_000,
    storageMillicredits: 1_000,
    sinceCreatedAt: new Date(2026, 9, 1, 12).getTime(),
  },
  pendingMillicredits: 500,
  segments: [],
  todayMillicredits: 0,
  todayAwakeMs: null,
  history: [],
  keptFilesMillicredits: null,
};

/** A cost whose ledger posted `millicredits` in the last millisecond. */
function costToday(millicredits: number): SandboxCost {
  const now = Date.now();
  return {
    ...COST,
    segments: [{ state: "awake", fromAt: now - 1, toAt: now, millicredits }],
  };
}

beforeEach(() => {
  resetSandboxesPage();
  useSetupAfter.setState(new Map(), true);
  mocks.binding = createFakeSandboxBinding();
  mocks.catalogue = null;
  mocks.costs = null;
  mocks.warning = { kind: "none" };
  mocks.user = null;
  mocks.egressEvents = {
    events: [],
    applied: null,
  };
  mocks.supportsMethod = false;
  mocks.hidePending = false;
  mocks.repairPending = false;
  mocks.grantsData = undefined;
  mocks.grantsError = false;
  mocks.grantsFetchStatus = "idle";
  mocks.grantsFetching = false;
  mocks.grantsSuccess = false;
  mocks.grantsRefetch.mockReset();
  mocks.grantsRefetch.mockResolvedValue({ data: undefined, isSuccess: false });
  mocks.openEnvironmentPage.mockClear();
  mocks.useGrants.mockClear();
  mocks.useEgressEvents.mockClear();
  mocks.useSupportsMethod.mockClear();
  mocks.repairMutate.mockClear();
  mocks.toastSuccess.mockClear();
  mocks.toastInfo.mockClear();
  mocks.toastWarning.mockClear();
  mocks.toastFromAuthError.mockClear();
});
afterEach(() => {
  cleanup();
  setSystemTabModalApi(null);
});

const FIRECRACKER_CATALOGUE: SandboxCatalogue = {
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
      regions: [],
    },
  ],
};

describe("per state", () => {
  const ACTIONS: Record<string, readonly string[]> = {
    creating: ["destroy"],
    awake: ["suspend", "stop", "destroy"],
    suspending: ["destroy"],
    suspended: ["resume", "destroy"],
    resuming: [],
    stopping: ["destroy"],
    stopped: ["start", "destroy"],
    starting: [],
    destroying: [],
    destroyed: [],
    failed: ["destroy"],
    released: [],
  };

  it("renders exactly the allowed header actions in every lifecycle state", () => {
    for (const state of HOST_SANDBOX_STATES) {
      renderCard(sandboxOf(state, false, {}));
      expect(screen.queryByTestId("sandbox-card-state")).toBeNull();
      expect(actionTestIds()).toEqual(
        ACTIONS[state].map((action) => `sandbox-card-${action}`),
      );
      cleanup();
    }
  });

  it.each([
    ["awake", false, null, ["Suspend", "Stop", "Destroy"]],
    ["suspended", false, "Resume", ["Destroy"]],
    ["stopped", false, "Start", ["Destroy"]],
    ["suspended", true, null, ["Destroy"]],
    ["failed", false, null, ["Destroy"]],
  ] as const)(
    "keeps the %s %s sandbox's primary separate from More",
    (state, frozen, primary, menu) => {
      renderCard(sandboxOf(state, frozen, {}));

      if (primary === null) {
        expect(
          screen.queryByRole("button", {
            name: /^(Suspend|Resume|Start|Stop)$/,
          }),
        ).toBeNull();
      } else {
        expect(screen.getByRole("button", { name: primary })).toBeTruthy();
      }
      for (const label of menu) {
        expect(screen.getByRole("menuitem", { name: label })).toBeTruthy();
      }
      expect(
        screen.getAllByTestId(
          /^sandbox-card-(suspend|resume|stop|start|destroy)$/,
        ),
      ).toHaveLength((primary === null ? 0 : 1) + menu.length);
    },
  );

  it("shows a suspended state, a separate Out of credits badge and Destroy alone for a frozen row", () => {
    renderCard(
      sandboxOf("suspended", true, {
        frozenAt: new Date(2026, 9, 9, 12).getTime(),
      }),
    );
    expect(screen.getByTestId("sandbox-card-state-line").textContent).toMatch(
      /^Your credits ran out · Will be removed on /,
    );
    expect(actionTestIds()).toEqual(["sandbox-card-destroy"]);
  });

  it.each([
    [
      "start:firecracker-node-slot-unavailable",
      "No room to start this sandbox right now. Its files are safe.",
    ],
    [
      "resume:firecracker-node-slot-unavailable",
      "No room to start this sandbox right now. Its files are safe.",
    ],
    [
      "start:provider-timeout",
      "The last start didn't finish (SBX-0508). Start tries again.",
    ],
    [
      "start:firecracker-node-template-mismatch",
      "The sandbox image failed verification. The sandbox was stopped.",
    ],
  ])("shows the stopped row's explanation for %s", (failureCode, expected) => {
    renderCard(sandboxOf("stopped", false, { failureCode }));

    expect(screen.getByTestId("sandbox-card-state-line").textContent).toBe(
      expected,
    );
  });

  it.each([
    [
      "resume:firecracker-node-slot-unavailable",
      true,
      "This sandbox's files are still being saved, so it can't start yet. Try again in a few minutes.",
    ],
    [
      "resume:firecracker-node-unanswered",
      false,
      "This sandbox hasn't started yet. It may still start by itself, and its files are unchanged. If it doesn't, try again in a few minutes.",
    ],
  ] as const)(
    "shows the suspended row's new wake notice for %s (saving: %s)",
    (failureCode, filesStillSaving, expected) => {
      renderCard(
        sandboxOf("suspended", false, {
          failureCode,
          ...(filesStillSaving
            ? {
                operation: {
                  at: 1_791_000_020_000,
                  fromState: "resuming",
                  state: "suspended",
                  cause: "wake",
                  outcomeCause: "failure",
                  outcomeDetail: failureCode,
                  filesStillSaving: true,
                  actor: null,
                  gesture: null,
                },
              }
            : {}),
        }),
      );

      expect(screen.getByTestId("sandbox-card-state-line").textContent).toBe(
        expected,
      );
    },
  );

  it("says nothing of a suspended sandbox whose last wake found no room", () => {
    renderCard(
      sandboxOf("suspended", false, {
        failureCode: "resume:firecracker-node-slot-unavailable",
      }),
    );

    expect(screen.queryByTestId("sandbox-card-state-line")).toBeNull();
  });

  it("does not show a frozen notice for a destroyed row whose summary kept the frozen flag", () => {
    renderCard(sandboxOf("destroyed", false, { frozen: true }));
    expect(screen.queryByTestId("sandbox-card-state-line")).toBeNull();
    expect(actionTestIds()).toEqual([]);
  });

  it("offers a frozen-but-awake row Destroy as well: the meter freezes before it suspends", () => {
    renderCard(sandboxOf("awake", true, {}));
    expect(actionTestIds()).toEqual(["sandbox-card-destroy"]);
  });

  it("shows its size, rate and idle rule, and who started it", () => {
    renderCard(
      sandboxOf("awake", false, {
        burst: true,
        idleMinutes: 120,
        cpus: 4,
        memoryMb: 8192,
        region: "eu-west",
        regionLabel: null,
      }),
    );
    // The server sent no label for "eu-west": the raw id is not shown.
    expect(screen.getByTestId("sandbox-size").textContent).toBe(
      "4 vCPU · 8 GB memory · 20 GB disk",
    );
    expect(screen.getByTestId("sandbox-header-cost").textContent).toContain(
      "$0.12 an hour",
    );
    expect(screen.getByTestId("sandbox-card-stays-on").textContent).toBe(
      "Until 2 h idle",
    );
    expect(screen.getByTestId("sandbox-card-started-by").textContent).toBe(
      " by an agent",
    );
    cleanup();

    renderCard(sandboxOf("awake", false, { burst: false }));
    // No `createdBy`, and the teams are not read: it may be a team's.
    expect(screen.queryByTestId("sandbox-card-started-by")).toBeNull();
    expect(screen.getByTestId("sandbox-card-stays-on").textContent).toBe(
      "Until 10 min idle · kept until you destroy it",
    );
  });

  it("says a setup build's sandbox is removed when the build ends, awake or kept, and still offers Suspend", () => {
    renderCard(sandboxOf("awake", false, { burst: true, setupBuild: true }));
    expect(screen.getByTestId("sandbox-card-stays-on").textContent).toBe(
      "Removed when the setup build ends",
    );
    expect(screen.getByRole("menuitem", { name: "Suspend" })).toBeTruthy();
    cleanup();

    renderCard(sandboxOf("awake", false, { burst: false, setupBuild: true }));
    expect(screen.getByTestId("sandbox-card-stays-on").textContent).toBe(
      "Removed when the setup build ends",
    );
  });

  it.each([null, "boot-timeout", "stop:provider-error"])(
    "gives a failed setup build's sandbox its build lifetime (%s)",
    (failureCode) => {
      renderCard(
        sandboxOf("failed", false, {
          burst: true,
          setupBuild: true,
          failureCode,
        }),
      );
      expect(screen.getByTestId("sandbox-card-stays-on").textContent).toBe(
        "Removed when the setup build ends",
      );
      cleanup();
      renderCard(
        sandboxOf("failed", false, {
          burst: true,
          setupBuild: false,
          failureCode,
        }),
      );
      expect(screen.getByTestId("sandbox-card-stays-on").textContent).toBe(
        "Until 10 min idle, then destroyed",
      );
    },
  );

  const ASLEEP = /kept until|asleep/;
  const removalDate = Date.UTC(2027, 0, 15, 12);
  const removalDay = formatSandboxDate(removalDate, true);

  it.each([
    [0, "Until 10 min idle · kept until you destroy it"],
    [null, "Until 10 min idle · kept until you destroy it"],
    [10_080, "Until 10 min idle · destroyed after 7 days asleep"],
  ] as const)(
    "says how long a sandbox is kept asleep (resting period %s)",
    (period, line) => {
      renderCard(
        sandboxOf("suspended", false, { destroyAfterRestingMinutes: period }),
      );
      expect(screen.getByTestId("sandbox-card-stays-on").textContent).toBe(
        line,
      );
    },
  );

  it.each([
    { kind: "automation" },
    { burst: true, setupBuild: true },
    { withdrawalEndsAt: removalDate },
    { burst: true, destroyAfterRestingMinutes: null },
  ] as const)("says nothing about sleep for %o", (overrides) => {
    renderCard(sandboxOf("stopped", false, overrides));
    expect(screen.getByTestId("sandbox-card-stays-on").textContent).not.toMatch(
      ASLEEP,
    );
  });

  it.each([
    { rowFrozen: true, summaryFrozen: false },
    { rowFrozen: false, summaryFrozen: true },
  ])(
    "says nothing about sleep out of credits (row $rowFrozen, summary $summaryFrozen)",
    ({ rowFrozen, summaryFrozen }) => {
      renderCard(
        sandboxOf("stopped", rowFrozen, {
          frozen: summaryFrozen,
          destroyAfterRestingMinutes: 10_080,
        }),
      );
      expect(
        screen.getByTestId("sandbox-card-stays-on").textContent,
      ).not.toMatch(ASLEEP);
    },
  );

  it.each([
    [false, `${removalDay} unless used`],
    [true, removalDay],
  ])("names the day it is destroyed (frozen: %s)", (frozen, line) => {
    renderCard(sandboxOf("suspended", frozen, { destroyAt: removalDate }));
    expect(screen.getByTestId("sandbox-card-stays-on").textContent).toBe(
      `Destroyed on ${line}`,
    );
  });

  it.each([{ lifecycleFromRegistry: true }, { cachedListOnly: true }] as const)(
    "names no destroy day after a failed list refresh (%o)",
    (stale) => {
      renderCard({
        ...sandboxOf("suspended", false, { destroyAt: removalDate }),
        ...stale,
      });
      expect(
        screen.getByTestId("sandbox-card-stays-on").textContent,
      ).not.toContain("Destroyed on");
    },
  );

  it("says nothing of what a suspend keeps when the provider's answer is one it doesn't know", () => {
    mocks.catalogue = {
      providers: FIRECRACKER_CATALOGUE.providers.map((provider) => ({
        ...provider,
        suspendFidelity: "future-fidelity",
      })),
    };
    renderCard(sandboxOf("awake", false, { burst: true }));
    expect(screen.queryByTestId("sandbox-card-suspend-keeps")).toBeNull();
  });

  it.each([
    ["guest-config", "Sandbox settings couldn't be applied."],
    ["canary", "The sandbox couldn't connect to Traycer."],
    ["guest-runtime-unavailable", "Sandbox setup isn't available right now."],
    [
      "disk-full",
      "This sandbox's disk is full. Agents can't start here until you free up space.",
    ],
    [
      "outside-service",
      "The host runs outside its service. Save your work, then stop the sandbox and start it again.",
    ],
    [
      "<b>broker</b> unreachable",
      "Settings did not apply. Agents can't start here until they do.",
    ],
    [null, "Settings did not apply. Agents can't start here until they do."],
  ] as const)(
    "renders safe guest setup copy for %s",
    (guestConfigFailureReason, expected) => {
      renderCard(
        sandboxOf("awake", false, {
          guestConfigured: false,
          guestConfigFailureReason,
        }),
      );
      const failure = screen.getByTestId("sandbox-card-guest-config-failure");
      expect(failure.textContent).toBe(expected);
      expect(failure.querySelector("b")).toBeNull();
    },
  );

  // The stop and start are the way out, so the copy names them only on a
  // card that offers Stop: a frozen row offers Destroy alone, and a personal
  // Automations row offers no lifecycle verb at all.
  const outsideService = {
    guestConfigured: false,
    guestConfigFailureReason: "outside-service",
  } as const;
  it.each([
    {
      card: "a frozen sandbox",
      sandbox: sandboxOf("awake", true, outsideService),
      offersStop: false,
      expected: "The host runs outside its service.",
    },
    {
      card: "a personal Automations row",
      sandbox: sandboxOf("awake", false, {
        kind: "automation",
        ...outsideService,
      }),
      offersStop: false,
      expected: "The host runs outside its service.",
    },
    {
      card: "a team's Automations row",
      sandbox: {
        ...sandboxOf("awake", false, { kind: "automation", ...outsideService }),
        teamOwned: true,
      },
      offersStop: true,
      expected:
        "The host runs outside its service. Save your work, then stop the sandbox and start it again.",
    },
  ])(
    "tells $card to stop and start the sandbox only when it offers Stop",
    ({ sandbox, offersStop, expected }) => {
      renderCard(sandbox);
      expect(screen.queryByTestId("sandbox-card-stop") !== null).toBe(
        offersStop,
      );
      expect(
        screen.getByTestId("sandbox-card-guest-config-failure").textContent,
      ).toBe(expected);
    },
  );

  it("does not show the guest's configuration failure after it applied", () => {
    renderCard(sandboxOf("awake", false, { guestConfigured: true }));
    expect(
      screen.queryByTestId("sandbox-card-guest-config-failure"),
    ).toBeNull();
  });

  it.each(["suspended", "stopped", "awake"] as const)(
    "hides only the displayed Stop while %s",
    (state) => {
      renderCard(
        sandboxOf(state, false, {
          diskWritesUncertain: true,
          diskWarningStopId: "stop-a",
        }),
      );
      expect(
        screen.getByText(
          "A disk error may have damaged some files, so check them before continuing.",
        ),
      ).toBeTruthy();
      expect(
        screen.queryByTestId("sandbox-card-hide-warning-spinner"),
      ).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Hide" }));
      expect(hideWarning).toHaveBeenCalledWith({
        hideDiskWarningForStopId: "stop-a",
        displayName: null,
        idleMinutes: null,
        destroyAfterRestingMinutes: null,
      });
      expect(screen.getByRole("button", { name: "Hide" })).toBeTruthy();
    },
  );

  it("keeps Hide disabled with inline dots while dismissal is pending", () => {
    mocks.hidePending = true;
    renderCard(
      sandboxOf("stopped", false, {
        diskWritesUncertain: true,
        diskWarningStopId: "stop-a",
      }),
    );
    const button = screen.getByRole<HTMLButtonElement>("button", {
      name: "Hide",
    });
    expect(button.disabled).toBe(true);
    expect(
      within(button).getByTestId("sandbox-card-hide-warning-spinner"),
    ).toBeTruthy();
  });

  it("shows the warning without a button to a reader", () => {
    renderCard(sandboxOf("stopped", false, { diskWritesUncertain: true }));
    expect(screen.getByText(/A disk error may have damaged/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Hide" })).toBeNull();
  });

  it.each([
    [{ lowDiskFreeMb: 3072 }, "3 GB"],
    [{ lowDiskFreeMb: 400 }, "400 MB"],
    [{ lowDiskFreeMb: 0 }, "less than 100 MB"],
  ])("warns of an almost full disk: %o", (overrides, left) => {
    renderCard(sandboxOf("suspended", false, overrides));
    expect(screen.getByTestId("sandbox-card-low-disk").textContent).toBe(
      `This sandbox's disk is almost full: ${left} left.`,
    );
  });

  it.each([
    ["there is room", { lowDiskFreeMb: null }],
    ["the server doesn't say", {}],
    [
      "the disk is full",
      {
        lowDiskFreeMb: 0,
        guestConfigured: false,
        guestConfigFailureReason: "disk-full",
      },
    ],
  ])("shows no almost-full warning when %s", (_when, overrides) => {
    renderCard(sandboxOf("awake", false, overrides));
    expect(screen.queryByTestId("sandbox-card-low-disk")).toBeNull();
  });

  it("shows the withdrawal notice only when the server announces one", () => {
    const endsAt = new Date(2026, 11, 1).getTime();
    renderCard(sandboxOf("stopped", false, { withdrawalEndsAt: endsAt }));
    expect(screen.getByTestId("sandbox-card-withdrawal").textContent).toContain(
      "stops running",
    );
    cleanup();

    renderCard(sandboxOf("stopped", false, { withdrawalEndsAt: null }));
    expect(screen.queryByTestId("sandbox-card-withdrawal")).toBeNull();
  });

  // A frozen row's day-30 deadline can precede withdrawal. Showing
  // both dates could suggest the later one extends its lifetime.
  it("drops the announced day from a frozen row's notice, leaving the state line's day-30 date the only one on the card", () => {
    const frozenAt = Date.UTC(2026, 9, 9);
    renderCard(
      sandboxOf("suspended", true, {
        frozenAt,
        destroyAt: frozenDestroyAt(frozenAt),
        withdrawalEndsAt: Date.UTC(2026, 11, 1),
      }),
    );

    expect(screen.getByTestId("sandbox-card-withdrawal").textContent).toBe(
      "This sandbox stops running and is rebuilt from your environment. Files outside the repository are lost.",
    );
    expect(screen.getByTestId("sandbox-card-state-line").textContent).toMatch(
      /Will be removed on /,
    );
  });

  it("says a Windows sandbox has no desktop or Computer Use, and a Linux one says nothing of it", () => {
    renderCard(sandboxOf("awake", false, { os: "windows" }));
    expect(screen.getByText(WINDOWS_SANDBOX_LIMITATION)).toBeDefined();
    cleanup();

    renderCard(sandboxOf("awake", false, { os: "linux" }));
    expect(screen.queryByText(WINDOWS_SANDBOX_LIMITATION)).toBeNull();
  });

  it("names the region by the server's label, never its id", () => {
    renderCard(
      sandboxOf("awake", false, {
        region: "us-west-3",
        regionLabel: "United States (West)",
      }),
    );
    const size = screen.getByTestId("sandbox-size").textContent;
    expect(size).toContain(" · United States (West)");
    expect(size).not.toContain("us-west-3");
  });

  it("reads a day's cost below a cent as under $0.01", () => {
    mocks.costs = {
      sandboxes: [costToday(3)],
      awakeBurnMillicreditsPerHour: 120,
      todayYoursMillicredits: 0,
      todayByEnvironment: [],
    };
    renderCard(sandboxOf("awake", false, {}));
    expect(screen.getByTestId("sandbox-header-cost").textContent).toBe(
      "$0.12 an hour · under $0.01 today",
    );
  });

  it("reads a cent or more of today's cost in dollars", () => {
    mocks.costs = {
      sandboxes: [costToday(20)],
      awakeBurnMillicreditsPerHour: 120,
      todayYoursMillicredits: 0,
      todayByEnvironment: [],
    };
    renderCard(sandboxOf("awake", false, {}));
    expect(screen.getByTestId("sandbox-header-cost").textContent).toBe(
      "$0.12 an hour · $0.02 today",
    );
  });

  it("says what a suspend keeps from the provider's catalogue, on an agent's sandbox as on any, but not on a failed agent's", () => {
    mocks.catalogue = FIRECRACKER_CATALOGUE;
    renderCard(sandboxOf("awake", false, { burst: false }));
    expect(screen.getByTestId("sandbox-card-suspend-keeps").textContent).toBe(
      "Keeps memory",
    );
    cleanup();
    renderCard(sandboxOf("awake", false, { burst: true }));
    expect(screen.getByTestId("sandbox-card-suspend-keeps").textContent).toBe(
      "Keeps memory",
    );
    cleanup();
    // A failed agent's sandbox is destroyed once idle, never suspended.
    renderCard(sandboxOf("failed", false, { burst: true }));
    expect(screen.queryByTestId("sandbox-card-suspend-keeps")).toBeNull();
    cleanup();
    // An Automations row is released, never suspended.
    renderCard(
      sandboxOf("released", false, { burst: false, kind: "automation" }),
    );
    expect(screen.queryByTestId("sandbox-card-suspend-keeps")).toBeNull();
  });

  it("reads what a suspend keeps from the catalogue entry of the sandbox's own OS", () => {
    // A provider serving two OSes is one catalogue entry per OS, each with
    // its own suspend: the card of one OS never says what the other keeps.
    const entry = {
      provider: "multi-os-test-provider",
      shape: {
        cpuMin: 1,
        cpuMax: 4,
        cpuStep: 1,
        memoryPerCpuMinMb: 1024,
        memoryPerCpuMaxMb: 8192,
        memoryMinMb: 1024,
        memoryMaxMb: 16384,
        memoryStepMb: 512,
        diskMinMb: 10240,
        diskMaxMb: 51200,
        diskDefaultMb: 10240,
      },
      stoppedStorage: "disk",
      shapes: null,
      dockerInGuest: false,
      creatable: true,
      notCreatableReason: null,
      regions: [],
    };
    mocks.catalogue = {
      providers: [
        {
          ...entry,
          os: ["linux"],
          suspendFidelity: "disk",
          wakeClass: "cold-boot",
        },
        {
          ...entry,
          os: ["macos"],
          suspendFidelity: "none",
          wakeClass: "cold-boot",
        },
        {
          ...entry,
          os: ["windows"],
          suspendFidelity: "memory",
          wakeClass: "resume",
        },
      ],
    };
    renderCard(
      sandboxOf("awake", false, {
        provider: "multi-os-test-provider",
        os: "windows",
      }),
    );
    expect(screen.getByTestId("sandbox-card-suspend-keeps").textContent).toBe(
      "Keeps memory",
    );
    cleanup();
    renderCard(
      sandboxOf("awake", false, {
        provider: "multi-os-test-provider",
        os: "linux",
      }),
    );
    expect(
      screen.getByTestId("sandbox-card-suspend-keeps").textContent,
    ).toContain("disk only");
    cleanup();
    renderCard(
      sandboxOf("awake", false, {
        provider: "multi-os-test-provider",
        os: "macos",
      }),
    );
    expect(screen.queryByTestId("sandbox-card-suspend-keeps")).toBeNull();
  });
});

describe("size line", () => {
  it.each([
    [0, "2 vCPU · 4 GB memory"],
    [1, "2 vCPU · 4 GB memory · 1 MB disk"],
  ])("formats an awake sandbox with a %i MB disk", (diskMb, expected) => {
    renderCard(sandboxOf("awake", false, { diskMb }));

    expect(screen.getByTestId("sandbox-size").textContent).toBe(expected);
  });
});

describe("rates", () => {
  it.each([
    ["awake", "$0.12 an hour"],
    ["suspended", "under $0.01 an hour"],
    ["stopped", "under $0.01 an hour"],
  ] as const)("shows the rate it runs at when %s", (state, rate) => {
    renderCard(sandboxOf(state, false, {}));

    expect(screen.getByTestId("sandbox-header-cost").textContent).toBe(rate);
  });

  it("does not mistake an unpriced ledger zero for no billing", () => {
    mocks.costs = {
      sandboxes: [{ ...costToday(100), currentRateMillicreditsPerHour: 0 }],
      awakeBurnMillicreditsPerHour: 0,
      todayYoursMillicredits: 0,
      todayByEnvironment: [],
    };
    renderCard(sandboxOf("awake", false, { priceMcPerHour: null }));
    expect(screen.getByTestId("sandbox-header-cost").textContent).toBe(
      "$0.10 today",
    );
  });

  it("keeps the authoritative personal ledger rate during a transition", () => {
    mocks.costs = {
      sandboxes: [
        {
          ...COST,
          state: "resuming",
          currentRateMillicreditsPerHour: 250,
        },
      ],
      awakeBurnMillicreditsPerHour: 250,
      todayYoursMillicredits: 0,
      todayByEnvironment: [],
    };

    renderCard(sandboxOf("resuming", false, {}));

    const cost = screen.getByTestId("sandbox-header-cost").textContent;
    expect(cost).toContain("$0.25 an hour");
    expect(cost).not.toContain("$0.12 an hour");
  });

  it("says Not billing for a frozen personal sandbox", () => {
    mocks.costs = {
      sandboxes: [
        {
          ...COST,
          currentRateMillicreditsPerHour: 0,
          frozen: true,
          state: "suspended",
        },
      ],
      awakeBurnMillicreditsPerHour: 0,
      todayYoursMillicredits: 0,
      todayByEnvironment: [],
    };

    renderCard(sandboxOf("suspended", true, {}));

    expect(screen.getByTestId("sandbox-header-cost").textContent).toContain(
      "Not billing",
    );
  });
});

/**
 * The card's `sandbox` prop as the scope builder resolves it, for the cases
 * that are about WHICH answer the card shows: the host list's facts (registry
 * row, then directory entry) when it has them, the sandbox list's summary
 * otherwise. `listed` is what `GET /api/v3/hosts?include=sandboxState` said;
 * `null` is a registry row that carried no sandbox facts (and no directory
 * entry to copy them from). `"absent"` leaves both host lists empty.
 */
function resolvedSandbox(input: {
  readonly listed:
    | {
        readonly state: HostScopeSandbox["state"];
        readonly frozen: boolean;
      }
    | "absent"
    | null;
  readonly sandboxListFailed: boolean;
  readonly summary: Partial<SandboxSummary>;
}): HostScopeSandbox {
  const item: HostListItem = {
    hostId: "sbx-host",
    displayName: "Build box",
    platform: "linux",
    kind: "sandbox",
    publicKey: "pk",
    createdAt: "2026-01-01T00:00:00Z",
    updatePolicy: "manual",
    status: {
      connectivity: "connectable",
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "1.5.0",
      lastSeenAt: "2026-01-01T00:00:00Z",
    },
    profile: "agent",
    ...(input.listed === null || input.listed === "absent"
      ? {}
      : {
          sandboxState: input.listed.state,
          sandboxFrozen: input.listed.frozen,
        }),
  };
  const options = buildHostScopeOptions({
    leases: [],
    authorityAttached: false,
    directory:
      input.listed === null || input.listed === "absent"
        ? []
        : [hostListItemToDirectoryEntry(item, "wss://relay.example.test")],
    registry: input.listed === "absent" ? [] : [item],
    localHostId: null,
    activeHostId: null,
    localService: undefined,
    localPlatform: null,
    hasLiveSession: () => false,
    localHostSettingUp: false,
    localHostTerminalRunNote: null,
    sandboxes: [
      sandboxSummaryFixture({
        id: "sbx_1",
        hostId: "sbx-host",
        displayName: NAME,
        state: "suspended",
        ...input.summary,
      }),
    ],
    sandboxListFailed: input.sandboxListFailed,
    nowMs: 0,
  });
  const sandbox = options.find(
    (option) => option.hostId === "sbx-host",
  )?.sandbox;
  if (sandbox === undefined || sandbox === null) {
    throw new Error("the builder produced no sandbox facts for the row");
  }
  return sandbox;
}

describe("facts as the scope resolves them", () => {
  const resolvedLifecycleCases = [
    {
      label: "registry failure over a cached creating burst",
      listed: { state: "failed", frozen: false },
      summaryState: "creating",
      setupBuild: false,
      expectedIdle: "Until 12 min idle, then destroyed",
    },
    {
      label: "registry awake over a cached failed burst",
      listed: { state: "awake", frozen: false },
      summaryState: "failed",
      setupBuild: false,
      expectedIdle: "Until 12 min idle · kept until you destroy it",
    },
    {
      label: "failed setup build before ordinary burst policy",
      listed: { state: "failed", frozen: false },
      summaryState: "creating",
      setupBuild: true,
      expectedIdle: "Removed when the setup build ends",
    },
  ] satisfies readonly {
    readonly label: string;
    readonly listed: {
      readonly state: Exclude<HostScopeSandbox["state"], null>;
      readonly frozen: boolean;
    };
    readonly summaryState: SandboxSummary["state"];
    readonly setupBuild: boolean;
    readonly expectedIdle: string;
  }[];

  it.each(resolvedLifecycleCases)(
    "uses resolved lifecycle state for $label",
    ({ listed, summaryState, setupBuild, expectedIdle }) => {
      const sandbox = resolvedSandbox({
        listed,
        sandboxListFailed: true,
        summary: {
          state: summaryState,
          burst: true,
          setupBuild,
          idleMinutes: 12,
        },
      });
      expect(sandbox.state).toBe(listed.state);
      expect(sandbox.lifecycleFromRegistry).toBe(true);

      mocks.catalogue = FIRECRACKER_CATALOGUE;
      renderCard(sandbox);

      expect(screen.getByTestId("sandbox-card-stays-on").textContent).toBe(
        expectedIdle,
      );
    },
  );

  const unknownSummaryStates = [
    { summaryState: "creating", listed: null },
    { summaryState: "failed", listed: null },
    { summaryState: "failed", listed: "absent" },
  ] satisfies readonly {
    readonly summaryState: SandboxSummary["state"];
    readonly listed: "absent" | null;
  }[];

  it.each(unknownSummaryStates)(
    "makes no ordinary-burst idle promise when the host state is unknown over stale $summaryState data (registry $listed)",
    ({ summaryState, listed }) => {
      const sandbox = resolvedSandbox({
        listed,
        sandboxListFailed: true,
        summary: {
          state: summaryState,
          burst: true,
          idleMinutes: 12,
        },
      });
      expect(sandbox).toMatchObject(
        listed === "absent"
          ? { cachedListOnly: true, state: summaryState }
          : { lifecycleFromRegistry: true, state: null },
      );

      mocks.catalogue = FIRECRACKER_CATALOGUE;
      renderCard(sandbox);

      expect(screen.getByTestId("sandbox-card-last-active")).toBeDefined();
      expect(screen.queryByTestId("sandbox-card-stays-on")).toBeNull();
    },
  );

  it("waits for a private sandbox's summary before naming its frozen credits", () => {
    const sandbox = sandboxOf("suspended", true, {});
    renderCard({ ...sandbox, summary: null });
    expect(screen.queryByTestId("sandbox-card-state-line")).toBeNull();
    cleanup();
    renderCard(sandbox);
    expect(screen.getByTestId("sandbox-card-state-line").textContent).toBe(
      "Your credits ran out",
    );
  });

  it("shows the control plane's frozen flag, not the host list's thaw", () => {
    const sandbox = resolvedSandbox({
      listed: { state: "suspended", frozen: false },
      sandboxListFailed: false,
      summary: {
        frozen: true,
      },
    });
    // The control plane's row is the record: it says frozen.
    expect(sandbox.frozen).toBe(true);

    renderCard(sandbox);

    expect(screen.queryByTestId("sandbox-card-state-line")).toBeNull();
    expect(actionTestIds()).toEqual(["sandbox-card-destroy"]);
  });

  it("shows the control plane's thaw while the host list still says frozen", () => {
    const sandbox = resolvedSandbox({
      listed: { state: "suspended", frozen: true },
      sandboxListFailed: false,
      summary: {},
    });
    expect(sandbox.frozen).toBe(false);

    renderCard(sandbox);

    expect(screen.queryByTestId("sandbox-card-state")).toBeNull();
    expect(screen.queryByTestId("sandbox-card-state-line")).toBeNull();
    expect(actionTestIds()).toEqual([
      "sandbox-card-resume",
      "sandbox-card-destroy",
    ]);
  });

  it("keeps a frozen summary's payer unknown when the host list carries no sandbox facts", () => {
    const sandbox = resolvedSandbox({
      listed: null,
      sandboxListFailed: false,
      summary: {
        frozen: true,
      },
    });
    // The builder's fallback, not a hand-written prop.
    expect(sandbox.frozen).toBe(true);
    expect(sandbox.state).toBe("suspended");

    renderCard(sandbox);

    expect(screen.queryByTestId("sandbox-card-state-line")).toBeNull();
    expect(actionTestIds()).toEqual(["sandbox-card-destroy"]);
  });
});

describe("<SandboxHeaderNotices /> session notice follows the resolved state and frozen flag", () => {
  const NOTICE = "sandbox-card-session-notice";
  const DAY = 24 * 60 * 60 * 1000;

  it("tells an awake sandbox its paused session was lost in the restart and its files are unchanged", () => {
    renderCard(
      sandboxOf("awake", false, {
        operation: sandboxOperationFixture({
          fromState: "suspended",
          state: "awake",
          outcomeDetail: "wake-retried",
        }),
      }),
    );

    expect(screen.getByTestId("sandbox-card-session-notice").textContent).toBe(
      "Your paused session was lost when your sandbox restarted. Your files are unchanged.",
    );
  });

  it("says an expired paused session is being stopped with its sandbox", () => {
    renderCard(
      sandboxOf("stopping", false, {
        operation: sandboxOperationFixture({
          fromState: "suspended",
          state: "stopping",
          outcomeDetail: "suspended-session-lost",
        }),
      }),
    );

    expect(screen.getByTestId("sandbox-card-session-notice").textContent).toBe(
      "Your paused session has expired. Your sandbox is being stopped.",
    );
  });

  it("shows no resume warning for a row resolved stopped whose stale summary still says suspended", () => {
    renderCard(
      sandboxOf("stopped", false, {
        state: "suspended",
        suspendedSessionEndsAt: Date.now() + DAY,
      }),
    );

    expect(screen.queryByTestId(NOTICE)).toBeNull();
  });

  it("control: shows the resume warning for a row resolved suspended whose summary says stopped", () => {
    const endsAt = Date.now() + DAY;
    const day = new Date(endsAt).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
    renderCard(
      sandboxOf("suspended", false, {
        state: "stopped",
        suspendedSessionEndsAt: endsAt,
      }),
    );

    expect(screen.getByTestId(NOTICE).textContent).toBe(
      `Your paused session will be lost on ${day}. Resume your sandbox before then to keep it.`,
    );
  });

  it("says restarting for a row resolved resuming whose summary has not caught up, and nothing for one resolved awake", () => {
    const operation = sandboxOperationFixture({
      state: "starting",
      outcomeDetail: "wake-retry",
    });
    renderCard(sandboxOf("resuming", false, { state: "awake", operation }));
    expect(screen.getByTestId(NOTICE).textContent).toBe(
      "Restarting your sandbox",
    );

    cleanup();
    renderCard(sandboxOf("awake", false, { state: "starting", operation }));
    expect(screen.queryByTestId(NOTICE)).toBeNull();
  });

  it("says nothing while the state is unresolved, whatever the summary carries", () => {
    renderCard(
      sandboxOf(null, false, {
        state: "stopped",
        operation: sandboxOperationFixture({
          state: "stopped",
          outcomeDetail: "suspended-session-lost",
        }),
      }),
    );

    expect(screen.queryByTestId(NOTICE)).toBeNull();
  });

  it("adds the files clause for a row resolved stopped and frozen, though its summary says not frozen", () => {
    renderCard(
      sandboxOf("stopped", true, {
        frozen: false,
        operation: sandboxOperationFixture({
          state: "stopped",
          outcomeDetail: "suspended-session-lost",
        }),
      }),
    );

    expect(screen.getByTestId(NOTICE).textContent).toBe(
      "Your paused session was lost when your sandbox stopped. Your files are unchanged.",
    );
  });

  it("leaves the files clause out for a row resolved stopped whose stale summary does not yet say stopped", () => {
    renderCard(
      sandboxOf("stopped", false, {
        state: "suspended",
        operation: sandboxOperationFixture({
          state: "stopped",
          outcomeDetail: "suspended-session-lost",
        }),
      }),
    );

    expect(screen.getByTestId(NOTICE).textContent).toBe(
      "Your paused session was lost when your sandbox stopped.",
    );
  });

  it("leaves the files clause out for a row resolved stopped and not frozen, though its summary says frozen", () => {
    renderCard(
      sandboxOf("stopped", false, {
        frozen: true,
        operation: sandboxOperationFixture({
          state: "stopped",
          outcomeDetail: "suspended-session-lost",
        }),
      }),
    );

    expect(screen.getByTestId(NOTICE).textContent).toBe(
      "Your paused session was lost when your sandbox stopped.",
    );
  });
});

describe("without a summary", () => {
  // The details come from the sandbox list, which loads for a signed-in user.
  beforeEach(() => {
    useAuthStore.setState({ status: "signed-in" });
  });
  afterEach(() => {
    useAuthStore.setState({ status: "signed-out" });
  });

  function renderWithoutSummary(state: HostScopeSandbox["state"]): void {
    renderCard({
      state,
      registryState: state,
      frozen: false,
      summary: null,
      ownerKind: "unknown",
      teamOwned: false,
    });
  }

  it("says it is loading while the list has not answered", async () => {
    mocks.binding?.auth.listSandboxes.mockImplementation(
      () => new Promise(() => undefined),
    );
    renderWithoutSummary("suspended");

    await screen.findByText("Loading this sandbox's details…");
    expect(screen.queryByTestId("sandbox-card-details-reload")).toBeNull();
  });

  it("says the details could not be loaded when the list failed, and Retry reads the list again", async () => {
    mocks.binding?.auth.listSandboxes.mockResolvedValue({
      kind: "network-error",
      detail: "the request never completed (TypeError)",
    });
    renderWithoutSummary("suspended");

    const failed = await screen.findByTestId("sandbox-card-details-failed");
    expect(failed.textContent).toContain(
      "Couldn't load this sandbox's details.",
    );
    const retry = screen.getByTestId("sandbox-card-details-reload");
    expect(retry.textContent).toBe("Retry");
    const reads = mocks.binding?.auth.listSandboxes.mock.calls.length ?? 0;

    fireEvent.click(retry);

    await waitFor(() => {
      expect(mocks.binding?.auth.listSandboxes).toHaveBeenCalledTimes(
        reads + 1,
      );
    });
  });

  it("says a destroyed sandbox was destroyed once the list answered without it", async () => {
    mocks.binding?.auth.listSandboxes.mockResolvedValue({
      kind: "ok",
      response: { sandboxes: [] },
    });
    renderWithoutSummary("destroyed");

    const destroyed = await screen.findByTestId(
      "sandbox-card-details-destroyed",
    );
    expect(destroyed.textContent).toBe("This sandbox was destroyed.");
    expect(screen.queryByTestId("sandbox-card-details-reload")).toBeNull();
  });

  it("says any other sandbox missing from an answered list is not in it, and Refresh reads the list again", async () => {
    mocks.binding?.auth.listSandboxes.mockResolvedValue({
      kind: "ok",
      response: { sandboxes: [] },
    });
    renderWithoutSummary("suspended");

    const absent = await screen.findByTestId("sandbox-card-details-absent");
    expect(absent.textContent).toContain("Not in your sandbox list.");
    const refresh = screen.getByTestId("sandbox-card-details-reload");
    expect(refresh.textContent).toBe("Refresh");
    const reads = mocks.binding?.auth.listSandboxes.mock.calls.length ?? 0;

    fireEvent.click(refresh);

    await waitFor(() => {
      expect(mocks.binding?.auth.listSandboxes).toHaveBeenCalledTimes(
        reads + 1,
      );
    });
  });
});

describe("verbs", () => {
  function suspend(): void {
    fireEvent.click(screen.getByTestId("sandbox-card-suspend"));
  }

  const workCutoffAtMs = new Date(2099, 0, 3, 18).getTime();
  const paidUntilMs = workCutoffAtMs + 300_000;
  const covered = { state: "covered", workCutoffAtMs, paidUntilMs } as const;

  function bookedMacAt(
    state: "stopped" | "awake",
    generation: number,
  ): HostScopeSandbox {
    return sandboxOf(state, false, {
      ...BOOKED_MAC_ROW,
      state,
      lastTransitionAt: BOOKED_MAC_ROW.lastTransitionAt + generation * 1000,
      booking: {
        ...BOOKED_MAC_ROW.booking,
        generation,
        workCutoffAt: workCutoffAtMs,
        paidUntil: paidUntilMs,
      },
      macCost: covered,
    });
  }

  function mountBookedMac(): () => void {
    return renderCard(bookedMacAt("stopped", 2));
  }

  function setMacCost(
    macCost: NonNullable<SandboxCost["macCost"]> | null,
    state: "stopped" | "awake",
  ): void {
    mocks.costs = {
      sandboxes:
        macCost === null
          ? []
          : [
              {
                ...COST,
                sandboxId: BOOKED_MAC_ROW.id,
                state,
                currentRateMillicreditsPerHour: 0,
                macCost,
              },
            ],
      awakeBurnMillicreditsPerHour: 0,
      todayYoursMillicredits: 0,
      todayByEnvironment: [],
    };
  }

  const macReads = [
    { read: "absent", macCost: null, allowed: true },
    { read: "matching", macCost: covered, allowed: true },
    { read: "uncertain", macCost: { state: "uncertain" }, allowed: false },
    {
      read: "shifted cutoff",
      macCost: { ...covered, workCutoffAtMs: workCutoffAtMs + 1 },
      allowed: false,
    },
  ] as const;

  it.each(macReads)(
    "rechecks the mounted Mac card after a cost-only refresh ($read)",
    async ({ macCost, allowed }) => {
      const refresh = mountBookedMac();
      expect(screen.getByTestId("sandbox-card-start")).toBeTruthy();
      setMacCost(macCost, "stopped");
      refresh();
      expect(screen.getByTestId("sandbox-header-cost").textContent).toMatch(
        allowed ? /^Booked until / : /^Not known yet$/,
      );
      const start = screen.queryByTestId("sandbox-card-start");
      if (start) {
        await act(async () => {
          fireEvent.click(start);
          await Promise.resolve();
        });
      }
      expect(mocks.binding?.auth.runSandboxVerb).toHaveBeenCalledTimes(
        allowed ? 1 : 0,
      );
      expect(Boolean(start)).toBe(allowed);
    },
  );

  it.each([-1, 0, 1])(
    "checks the mounted Mac card at dispatch, cutoff offset %i ms",
    async (offset) => {
      const clock = vi
        .spyOn(Date, "now")
        .mockReturnValue(workCutoffAtMs - 1000);
      onTestFinished(() => {
        clock.mockRestore();
      });
      mountBookedMac();
      const start = screen.getByTestId("sandbox-card-start");
      clock.mockReturnValue(workCutoffAtMs + offset);
      await act(async () => {
        fireEvent.click(start);
        await Promise.resolve();
      });
      expect(mocks.binding?.auth.runSandboxVerb).toHaveBeenCalledTimes(
        offset < 0 ? 1 : 0,
      );
    },
  );

  it.each(
    [
      refusal(502, "provider_failed"),
      refusal(409, "sandbox_transition_conflict"),
    ].flatMap((failure) =>
      [...macReads, { read: "cutoff", macCost: covered, allowed: false }].map(
        (test) => ({ ...test, failure }),
      ),
    ),
  )(
    "rechecks Mac Start after a $failure.status ($read)",
    async ({ read, macCost, allowed, failure }) => {
      const clock = vi
        .spyOn(Date, "now")
        .mockReturnValue(workCutoffAtMs - 1000);
      onTestFinished(() => {
        clock.mockRestore();
      });
      const request = mocks.binding?.auth.runSandboxVerb;
      request?.mockResolvedValue(failure);
      setMacCost(covered, "stopped");
      const refresh = mountBookedMac();
      fireEvent.click(screen.getByTestId("sandbox-card-start"));
      const retry = () => screen.queryByRole("button", { name: "Try again" });
      await screen.findByRole("button", { name: "Try again" });
      expect(request).toHaveBeenCalledTimes(1);
      if (read === "cutoff") {
        clock.mockReturnValue(workCutoffAtMs);
      } else {
        setMacCost(macCost, "stopped");
        refresh();
      }
      const button = retry();
      if (button) {
        await act(async () => {
          fireEvent.click(button);
          await Promise.resolve();
        });
      }
      expect(request).toHaveBeenCalledTimes(allowed ? 2 : 1);
      if (!allowed) {
        expect(retry()).toBeNull();
        expect(screen.getByTestId("sandbox-card-operation")).toBeTruthy();
      }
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
      const binding = mocks.binding;
      if (!binding) throw new Error("Expected sandbox binding");
      const request = binding.auth.runSandboxVerb;
      request.mockResolvedValue(failure);
      setMacCost(covered, "stopped");
      const initial = bookedMacAt("stopped", 2);
      const { queryClient, refresh } = renderCardOnHost(
        initial,
        null,
        "online",
      );
      if (cached)
        queryClient.setQueryData(sandboxQueryKeys.list(binding.auth, null), {
          sandboxes: [initial.summary],
        });
      fireEvent.click(screen.getByTestId("sandbox-card-start"));
      await screen.findByRole("button", { name: "Try again" });
      expect(screen.getByTestId("sandbox-card-operation")).toBeTruthy();
      expect(
        queryClient.getMutationCache().getAll().at(-1)?.state.context,
      ).toMatchObject({
        pressedFrom: cached ? "stopped" : null,
      });
      if (path === "observed awake") {
        setMacCost(covered, "awake");
        refresh(bookedMacAt("awake", 3));
        expect(screen.queryByTestId("sandbox-card-operation")).toBeNull();
        expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
      }
      setMacCost(covered, "stopped");
      refresh(bookedMacAt("stopped", 4));
      expect(screen.queryByTestId("sandbox-card-operation")).toBeNull();
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
      expect(screen.getByTestId("sandbox-card-start")).toBeTruthy();
      expect(request).toHaveBeenCalledTimes(1);
    },
  );

  it("keeps the failed Mac Start on the same stop through a generation change and failed list refresh", async () => {
    const binding = mocks.binding;
    if (!binding) throw new Error("Expected sandbox binding");
    binding.auth.runSandboxVerb.mockResolvedValue(
      refusal(409, "sandbox_transition_conflict"),
    );
    const initial = bookedMacAt("stopped", 2);
    const { queryClient, refresh } = renderCardOnHost(initial, null, "online");
    const key = sandboxQueryKeys.list(binding.auth, null);
    const data = { sandboxes: [initial.summary] };
    queryClient.setQueryData(key, data);
    fireEvent.click(screen.getByTestId("sandbox-card-start"));
    await screen.findByRole("button", { name: "Try again" });
    const next = bookedMacAt("stopped", 3);
    if (!initial.summary || !next.summary)
      throw new Error("Expected listed Mac");
    refresh({
      ...next,
      summary: {
        ...next.summary,
        lastTransitionAt: initial.summary.lastTransitionAt,
      },
    });
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    await act(async () => {
      await expect(
        queryClient.fetchQuery({
          queryKey: key,
          queryFn: () => Promise.reject(new Error("offline")),
          retry: false,
        }),
      ).rejects.toThrow("offline");
    });
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull(),
    );
    expect(queryClient.getQueryData(key)).toEqual(data);
    expect(screen.getByTestId("sandbox-card-operation")).toBeTruthy();
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
  });

  it("keeps the failed Mac Start on the same stop across the minute tick at cutoff", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const clock = vi
      .spyOn(Date, "now")
      .mockReturnValue(workCutoffAtMs - 60_000);
    onTestFinished(() => {
      clock.mockRestore();
      vi.useRealTimers();
    });
    const request = mocks.binding?.auth.runSandboxVerb;
    request?.mockResolvedValue(refusal(409, "sandbox_transition_conflict"));
    mountBookedMac();
    fireEvent.click(screen.getByTestId("sandbox-card-start"));
    await screen.findByRole("button", { name: "Try again" });
    clock.mockReturnValue(workCutoffAtMs);
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.getByTestId("sandbox-card-operation")).toBeTruthy();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each(["linux", "windows"] as const)(
    "keeps the %s card's provider failure across a later stop",
    async (os) => {
      const request = mocks.binding?.auth.runSandboxVerb;
      request?.mockResolvedValue(refusal(502, "provider_failed"));
      const { refresh } = renderCardOnHost(
        sandboxOf("stopped", false, { os }),
        null,
        "online",
      );
      fireEvent.click(screen.getByTestId("sandbox-card-start"));
      await screen.findByRole("button", { name: "Try again" });
      for (const state of ["awake", "stopped"] as const) {
        refresh(sandboxOf(state, false, { os }));
        expect(screen.getByTestId("sandbox-card-operation")).toBeTruthy();
      }
      expect(request).toHaveBeenCalledTimes(1);
    },
  );

  it("clears a failed Mac Start when a later retry succeeds", async () => {
    const request = mocks.binding?.auth.runSandboxVerb;
    request
      ?.mockResolvedValueOnce(refusal(409, "sandbox_transition_conflict"))
      .mockResolvedValueOnce({ kind: "ok", settled: true, state: "awake" });
    mountBookedMac();
    fireEvent.click(screen.getByTestId("sandbox-card-start"));
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.queryByTestId("sandbox-card-operation")).toBeNull(),
    );
  });

  it.each(["linux", "windows"] as const)(
    "keeps %s Start retries after a 502",
    async (os) => {
      const request = mocks.binding?.auth.runSandboxVerb;
      request?.mockResolvedValue(refusal(502, "provider_failed"));
      renderCard(sandboxOf("stopped", false, { os }));
      fireEvent.click(screen.getByTestId("sandbox-card-start"));
      fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
      await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    },
  );

  it("shows the typed start refusal in the card's operation failure", async () => {
    mocks.binding?.auth.runSandboxVerb.mockResolvedValue({
      ...refusal(502, "provider_failed"),
      failureCode: "start:firecracker-node-slot-unavailable",
    });
    renderCard(sandboxOf("stopped", false, {}));

    fireEvent.click(screen.getByTestId("sandbox-card-start"));

    expect(
      await screen.findByText(
        /No room to start this sandbox right now\. Its files are safe\./,
      ),
    ).toBeTruthy();
  });

  it("shows the typed resume refusal in the card's operation failure", async () => {
    mocks.binding?.auth.runSandboxVerb.mockResolvedValue({
      ...refusal(502, "provider_failed"),
      failureCode: "resume:firecracker-node-slot-unavailable",
    });
    renderCard(sandboxOf("suspended", false, {}));

    fireEvent.click(screen.getByTestId("sandbox-card-resume"));

    expect(
      await screen.findByText(
        /No room to start this sandbox right now\. Its files are safe\./,
      ),
    ).toBeTruthy();
  });

  it("keeps the generic operation wording for another provider failure code", async () => {
    mocks.binding?.auth.runSandboxVerb.mockResolvedValue({
      ...refusal(502, "provider_failed"),
      failureCode: "start:provider-timeout",
    });
    renderCard(sandboxOf("stopped", false, {}));

    fireEvent.click(screen.getByTestId("sandbox-card-start"));

    expect((await screen.findByRole("alert")).textContent).toContain(
      `Couldn't start ${NAME}. Couldn't complete the sandbox action.`,
    );
  });

  it("toasts success naming the sandbox when the verb lands at rest (200)", async () => {
    renderCard(sandboxOf("awake", false, {}));
    suspend();
    await waitFor(() => {
      expect(mocks.toastSuccess).toHaveBeenCalledWith(`Suspended ${NAME}`);
    });
    expect(mocks.binding?.auth.runSandboxVerb).toHaveBeenCalledWith(
      "sbx_1",
      "suspend",
      { gesture: null, answerOnceRecorded: true },
      SANDBOX_VERB_FETCH_TIMEOUT_MS,
    );
    expect(mocks.toastInfo).not.toHaveBeenCalled();
  });

  it("offers Suspend anyway after a Suspend is refused as busy", async () => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "u1", username: "ada" },
    });
    onTestFinished(() => {
      useAuthStore.setState({ status: "signed-out", contextMetadata: null });
    });
    const binding = mocks.binding;
    const sandbox = sandboxOf("awake", false, {});
    if (binding === null || sandbox.summary === null) {
      throw new Error("Expected the signed-in binding and a summary");
    }
    binding.auth.runSandboxVerb.mockResolvedValue({
      ...refusal(409, SANDBOX_REFUSAL_CODE_BUSY),
      forceSuspendSupported: true,
    });
    const client = new QueryClient();
    // The card reads the list its surface has read; it starts no read itself.
    client.setQueryData(sandboxQueryKeys.list(binding.auth, "u1"), {
      sandboxes: [sandbox.summary],
    });
    render(
      <QueryClientProvider client={client}>
        <SandboxHeaderActions
          sandbox={sandbox}
          onDestroyed={null}
          renderActions={sandboxHeaderMenu("Host name", true)}
        />
        <SandboxHeaderNotices
          sandbox={sandbox}
          teamName={null}
          onDestroyed={null}
        />
      </QueryClientProvider>,
    );
    suspend();

    expect(
      await screen.findByRole("button", { name: "Suspend anyway" }),
    ).toBeTruthy();
  });

  it("a Suspend the server answers with a stopped row toasts Stopped, not Suspended", async () => {
    mocks.binding?.auth.runSandboxVerb.mockResolvedValue({
      kind: "ok",
      settled: true,
      state: "stopped",
    });
    renderCard(sandboxOf("awake", false, {}));
    suspend();
    await waitFor(() => {
      expect(mocks.toastSuccess).toHaveBeenCalledWith(`Stopped ${NAME}`);
    });
    expect(mocks.toastSuccess).not.toHaveBeenCalledWith(`Suspended ${NAME}`);
  });

  it("toasts info, not success, when the server's deadline passed with the row still moving (202)", async () => {
    mocks.binding?.auth.runSandboxVerb.mockResolvedValue({
      kind: "ok",
      settled: false,
      state: "suspending",
    });
    renderCard(sandboxOf("awake", false, {}));
    suspend();
    await waitFor(() => {
      expect(mocks.toastInfo).toHaveBeenCalledWith(`Suspending ${NAME}…`);
    });
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
  });

  it("says nothing when the row was destroyed while the verb waited (404 sandbox_not_found)", async () => {
    mocks.binding?.auth.runSandboxVerb.mockResolvedValue(
      refusal(404, "sandbox_not_found"),
    );
    renderCard(sandboxOf("awake", false, {}));
    suspend();
    await waitFor(() => {
      expect(mocks.binding?.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
    });
    // Let the mutation settle before asserting the absence of a toast.
    await waitFor(() => {
      expect(mocks.binding?.directory.refresh).toHaveBeenCalledTimes(1);
    });
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
    expect(mocks.toastInfo).not.toHaveBeenCalled();
    expect(mocks.toastFromAuthError).not.toHaveBeenCalled();
  });

  it("disables the other verbs while one runs but leaves Destroy usable", async () => {
    // Held in an object: TS narrows a `let` assigned only in a callback to `never`.
    const gate: { finish: (() => void) | null } = { finish: null };
    mocks.binding?.auth.runSandboxVerb.mockImplementation(
      () =>
        new Promise((resolve) => {
          gate.finish = () =>
            resolve({ kind: "ok", settled: true, state: "suspended" });
        }),
    );
    renderCard(sandboxOf("awake", false, {}));
    suspend();

    await waitFor(() => {
      expect(
        screen.getByTestId("sandbox-card-stop").getAttribute("aria-disabled"),
      ).toBe("true");
    });
    expect(
      screen.getByTestId("sandbox-card-suspend").getAttribute("aria-disabled"),
    ).toBe("true");
    expect(screen.getByRole("status").textContent).toContain(
      "Suspending · pending",
    );
    expect(
      screen.getByTestId("sandbox-card-destroy").getAttribute("aria-disabled"),
    ).toBeNull();

    gate.finish?.();
    await waitFor(() => {
      expect(
        screen.getByTestId("sandbox-card-stop").getAttribute("aria-disabled"),
      ).toBe(null);
    });
  });
});

describe("Automations row", () => {
  it("keeps a personal awake row free", () => {
    mocks.costs = {
      sandboxes: [costToday(3)],
      awakeBurnMillicreditsPerHour: 120,
      todayYoursMillicredits: 0,
      todayByEnvironment: [],
    };
    renderCard(
      sandboxOf("awake", false, { kind: "automation", priceMcPerHour: null }),
    );
    expect(actionTestIds()).toEqual([]);
    expect(screen.queryByTestId("sandbox-card-stop")).toBeNull();
    expect(screen.queryByTestId("sandbox-card-destroy")).toBeNull();
    expect(screen.getByTestId("sandbox-header-cost").textContent).toBe("Free");
    expect(screen.queryByTestId("sandbox-card-state-line")).toBeNull();
    expect(screen.getByTestId("sandbox-card-stays-on").textContent).toBe(
      "Until 10 min idle · files kept",
    );
  });

  it("shows a priced personal Automations row's rates and today's cost, never Free", () => {
    mocks.costs = {
      sandboxes: [costToday(3)],
      awakeBurnMillicreditsPerHour: 120,
      todayYoursMillicredits: 0,
      todayByEnvironment: [],
    };

    renderCard(
      sandboxOf("awake", false, {
        kind: "automation",
        priceMcPerHour: AUTOMATION_PRICE,
      }),
    );

    expect(screen.getByTestId("sandbox-header-cost").textContent).toBe(
      "$0.12 an hour · under $0.01 today",
    );
  });

  it("shows the listed rate for a team-owned awake Automations row", () => {
    mocks.costs = {
      sandboxes: [costToday(3)],
      awakeBurnMillicreditsPerHour: 120,
      todayYoursMillicredits: 0,
      todayByEnvironment: [],
    };
    const sandbox = {
      ...sandboxOf("awake", false, {
        kind: "automation",
        priceMcPerHour: AUTOMATION_PRICE,
      }),
      teamOwned: true,
    };

    renderCard(sandbox);

    expect(screen.getByTestId("sandbox-header-cost").textContent).toBe(
      "$0.12 an hour",
    );
  });

  it("does not call an unpriced team Automations row free", () => {
    const sandbox = {
      ...sandboxOf("awake", false, {
        kind: "automation",
        priceMcPerHour: null,
      }),
      teamOwned: true,
    };

    renderCard(sandbox);

    expect(screen.queryAllByText("Free", { exact: true })).toHaveLength(0);
    expect(screen.queryByText("Free today", { exact: true })).toBeNull();
    expect(screen.getByTestId("sandbox-header-cost").textContent).toBe(
      "Not known yet",
    );
    expect(screen.queryByTestId("sandbox-card-cost-today")).toBeNull();
    expect(screen.queryByTestId("sandbox-card-other-rate")).toBeNull();
  });

  it("guard: keeps a personal Automations row free during a transition", () => {
    renderCard(
      sandboxOf("resuming", false, {
        kind: "automation",
        priceMcPerHour: null,
      }),
    );

    expect(screen.getByText("Free", { exact: true })).toBeTruthy();
  });

  it("offers a released row no action", () => {
    renderCard(sandboxOf("released", false, { kind: "automation" }));
    expect(actionTestIds()).toEqual([]);
  });
});

it.each(["suspend", "destroy"] as const)(
  "keeps the failed %s details visible and lets a team viewer try again, a Destroy asking again first",
  async (action) => {
    // Settings can open, so only the header itself keeps Details off.
    setSystemTabModalApi(systemTabModalApiFixture(() => undefined));
    const request =
      action === "destroy"
        ? mocks.binding?.auth.destroySandbox
        : mocks.binding?.auth.runSandboxVerb;
    request?.mockResolvedValueOnce(refusal(502, "provider_failed"));
    const sandbox = sandboxOf("awake", false, {});
    const onDestroyed = vi.fn<() => void>();
    const queryClient = new QueryClient({
      defaultOptions: {
        mutations: { retry: false },
        queries: { retry: false },
      },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <ConfigurationSourceContext.Provider value={teamConfigSource("viewer")}>
          <SandboxHeaderActions
            sandbox={sandbox}
            onDestroyed={onDestroyed}
            renderActions={sandboxHeaderMenu("Host name", true)}
          />
          <SandboxHeaderNotices
            sandbox={sandbox}
            teamName={null}
            onDestroyed={onDestroyed}
          />
        </ConfigurationSourceContext.Provider>
      </QueryClientProvider>,
    );
    const confirmDestroy = async (): Promise<void> => {
      fireEvent.change(
        await screen.findByTestId("sandbox-confirm-destroy-typed"),
        { target: { value: NAME } },
      );
      fireEvent.click(screen.getByTestId("confirm-action"));
    };
    fireEvent.click(screen.getByTestId(`sandbox-card-${action}`));
    if (action === "destroy") await confirmDestroy();
    await screen.findByRole("alert");

    const failure = within(screen.getByTestId("sandbox-card-operation"));
    // The header is on the sandbox's own page, so there is nowhere to go.
    expect(failure.queryByRole("button", { name: "Details" })).toBeNull();
    const retry = failure.getByRole<HTMLButtonElement>("button", {
      name: "Try again",
    });
    expect(retry.disabled).toBe(false);
    fireEvent.click(retry);
    if (action === "destroy") {
      await screen.findByTestId("confirm-destructive-dialog");
      expect(request).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByTestId("confirm-cancel"));
      await waitFor(() =>
        expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull(),
      );
      expect(request).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      await confirmDestroy();
      await waitFor(() => expect(onDestroyed).toHaveBeenCalledTimes(1));
    }
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  },
);

describe("destroy", () => {
  function openDestroy(): void {
    fireEvent.click(screen.getByTestId("sandbox-card-destroy"));
  }
  function typeName(): void {
    fireEvent.change(screen.getByTestId("sandbox-confirm-destroy-typed"), {
      target: { value: NAME },
    });
  }

  it("asks for confirmation on a non-burst row and destroys nothing until it is given", async () => {
    renderCard(sandboxOf("suspended", false, { burst: false }));
    openDestroy();

    const dialog = await screen.findByTestId("confirm-destructive-dialog");
    expect(within(dialog).getByText(`Destroy ${NAME}?`)).toBeDefined();
    expect(
      within(dialog).getByText(/The disk and its files are lost/),
    ).toBeDefined();
    expect(mocks.binding?.auth.destroySandbox).not.toHaveBeenCalled();

    typeName();
    fireEvent.click(screen.getByTestId("confirm-action"));
    await waitFor(() => {
      expect(mocks.binding?.auth.destroySandbox).toHaveBeenCalledWith(
        "sbx_1",
        false,
        true,
      );
    });
    await waitFor(() => {
      expect(mocks.toastSuccess).toHaveBeenCalledWith(`Destroyed ${NAME}`);
    });
  });

  it("destroys nothing when the confirmation is cancelled", async () => {
    renderCard(sandboxOf("suspended", false, {}));
    openDestroy();
    await screen.findByTestId("confirm-destructive-dialog");
    fireEvent.click(screen.getByTestId("confirm-cancel"));
    await waitFor(() => {
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    });
    expect(mocks.binding?.auth.destroySandbox).not.toHaveBeenCalled();
  });

  it("toasts Destroying…, not Destroyed, when the server answers 202", async () => {
    mocks.binding?.auth.destroySandbox.mockResolvedValue({
      kind: "ok",
      settled: false,
    });
    renderCard(sandboxOf("suspended", false, {}));
    openDestroy();
    await screen.findByTestId("confirm-destructive-dialog");
    typeName();
    fireEvent.click(screen.getByTestId("confirm-action"));

    await waitFor(() => {
      expect(mocks.toastInfo).toHaveBeenCalledWith(`Destroying ${NAME}…`);
    });
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
  });

  it("toasts Destroyed when the row was already gone (404 sandbox_not_found)", async () => {
    mocks.binding?.auth.destroySandbox.mockResolvedValue(
      refusal(404, "sandbox_not_found"),
    );
    renderCard(sandboxOf("suspended", false, {}));
    openDestroy();
    await screen.findByTestId("confirm-destructive-dialog");
    typeName();
    fireEvent.click(screen.getByTestId("confirm-action"));
    await waitFor(() => {
      expect(mocks.toastSuccess).toHaveBeenCalledWith(`Destroyed ${NAME}`);
    });
  });

  describe("onDestroyed returns Settings to its default after removing an unenrolled sandbox", () => {
    async function confirmDestroy(): Promise<void> {
      openDestroy();
      await screen.findByTestId("confirm-destructive-dialog");
      typeName();
      fireEvent.click(screen.getByTestId("confirm-action"));
    }

    it("calls onDestroyed once when the destroy settled (gone)", async () => {
      const onDestroyed = vi.fn<() => void>();
      renderCardDestroyed(sandboxOf("suspended", false, {}), onDestroyed);
      await confirmDestroy();

      await waitFor(() => {
        expect(mocks.toastSuccess).toHaveBeenCalledWith(`Destroyed ${NAME}`);
      });
      expect(onDestroyed).toHaveBeenCalledTimes(1);
    });

    it("calls onDestroyed when the row was already gone (404 sandbox_not_found)", async () => {
      mocks.binding?.auth.destroySandbox.mockResolvedValue(
        refusal(404, "sandbox_not_found"),
      );
      const onDestroyed = vi.fn<() => void>();
      renderCardDestroyed(sandboxOf("suspended", false, {}), onDestroyed);
      await confirmDestroy();

      await waitFor(() => {
        expect(mocks.toastSuccess).toHaveBeenCalledWith(`Destroyed ${NAME}`);
      });
      expect(onDestroyed).toHaveBeenCalledTimes(1);
    });

    it("does not call onDestroyed when the destroy was accepted but is not gone yet (202)", async () => {
      mocks.binding?.auth.destroySandbox.mockResolvedValue({
        kind: "ok",
        settled: false,
      });
      const onDestroyed = vi.fn<() => void>();
      renderCardDestroyed(sandboxOf("suspended", false, {}), onDestroyed);
      await confirmDestroy();

      await waitFor(() => {
        expect(mocks.toastInfo).toHaveBeenCalledWith(`Destroying ${NAME}…`);
      });
      expect(onDestroyed).not.toHaveBeenCalled();
    });

    it("destroys without throwing when onDestroyed is null", async () => {
      renderCardDestroyed(sandboxOf("suspended", false, {}), null);
      await confirmDestroy();

      await waitFor(() => {
        expect(mocks.binding?.auth.destroySandbox).toHaveBeenCalledWith(
          "sbx_1",
          false,
          true,
        );
      });
      await waitFor(() => {
        expect(mocks.toastSuccess).toHaveBeenCalledWith(`Destroyed ${NAME}`);
      });
    });
  });

  describe("the typed-name gate", () => {
    async function openFrozen(): Promise<HTMLElement> {
      renderCard(sandboxOf("suspended", true, {}));
      openDestroy();
      await screen.findByTestId("confirm-destructive-dialog");
      const input = screen.getByTestId("sandbox-confirm-destroy-typed");
      if (!(input instanceof HTMLInputElement)) {
        throw new Error("the typed confirmation is not an input");
      }
      return input;
    }

    it("keeps Confirm disabled while the field is empty and shows no red reason yet", async () => {
      await openFrozen();
      expect(
        screen.getByTestId("confirm-action").hasAttribute("disabled"),
      ).toBe(true);
      expect(screen.queryByTestId("confirm-blocked-reason")).toBeNull();
    });

    it("explains itself once something wrong is typed, and stays disabled", async () => {
      const input = await openFrozen();
      fireEvent.change(input, { target: { value: "build" } });
      expect(screen.getByTestId("confirm-blocked-reason").textContent).toBe(
        `Type ${NAME} below to destroy it.`,
      );
      expect(
        screen.getByTestId("confirm-action").hasAttribute("disabled"),
      ).toBe(true);
    });

    it("enables Confirm on the exact name, ignoring surrounding spaces, and then destroys", async () => {
      const input = await openFrozen();
      fireEvent.change(input, { target: { value: `  ${NAME} ` } });
      expect(screen.queryByTestId("confirm-blocked-reason")).toBeNull();
      const confirm = screen.getByTestId("confirm-action");
      expect(confirm.hasAttribute("disabled")).toBe(false);

      fireEvent.click(confirm);
      await waitFor(() => {
        expect(mocks.binding?.auth.destroySandbox).toHaveBeenCalledWith(
          "sbx_1",
          false,
          true,
        );
      });
    });

    it("clears what was typed when the dialog is opened again", async () => {
      const input = await openFrozen();
      fireEvent.change(input, { target: { value: "build" } });
      fireEvent.click(screen.getByTestId("confirm-cancel"));
      await waitFor(() => {
        expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
      });
      openDestroy();
      const reopened = await screen.findByTestId(
        "sandbox-confirm-destroy-typed",
      );
      expect(reopened).toHaveProperty("value", "");
    });
  });
});

describe("inline secrets readiness", () => {
  it("shows ready routes inline for an awake sandbox", () => {
    mocks.grantsData = oneSecretGrant();
    renderCard(
      sandboxOf("awake", false, {
        phase: "proxy-reachable",
        routes: [{ route: "route-1", state: "ready", code: null }],
      }),
    );

    expect(
      screen.getByTestId("sandbox-card-grant-route").textContent,
    ).toContain("ready");
    expect(
      screen
        .getByText("PROD_DB", { exact: true })
        .closest("details:not([open])"),
    ).toBeNull();
  });

  it("says connecting while the sandbox is attaching", () => {
    mocks.grantsData = oneSecretGrant();
    renderCard(sandboxOf("awake", false, { phase: "attaching" }));

    expect(
      screen
        .getByTestId("sandbox-card-secrets-readiness")
        .getAttribute("data-tone"),
    ).toBe("pending");
  });

  it("does not claim a route is ready when its host is offline", () => {
    mocks.grantsData = oneSecretGrant();
    renderCardOnHost(
      sandboxOf("awake", false, {
        phase: "ready",
        routes: [{ route: "route-1", state: "ready", code: null }],
      }),
      null,
      "offline",
    );

    expect(
      screen.getByTestId("sandbox-card-grant-route").textContent,
    ).not.toContain("ready");
  });

  it("lists an environment key with no routes by name and mode, with no route line or reserved name", () => {
    mocks.grantsData = {
      version: 3,
      grants: [
        {
          secretName: "API_KEY",
          kind: "api_key",
          protocol: "https",
          source: "default",
          connectorName: null,
          rotation: null,
          routes: [],
        },
      ],
      github: null,
    };
    renderCard(sandboxOf("awake", false, { phase: "ready" }));

    const grant = screen.getByTestId("sandbox-card-grant");
    expect(grant.textContent).toContain("API_KEY");
    expect(grant.textContent).toContain("https · brokered");
    expect(grant.textContent).toContain("granted to every sandbox");
    expect(screen.queryByTestId("sandbox-card-grant-route")).toBeNull();
    expect(document.body.textContent).not.toContain(
      "environment.sandbox.local",
    );
  });
});

describe("secrets section", () => {
  function untrustedRefusalEvent(): Extract<
    SandboxEgressEvent,
    { kind: "egress.refused" }
  > {
    return {
      kind: "egress.refused",
      id: "ev-refused",
      at: new Date(2026, 9, 1, 12).getTime(),
      emitter: "reporter",
      untrusted: true,
      code: "grant_missing",
      route: null,
      host: "db.internal",
      protocol: "postgres",
      secret: "PROD_DB",
      howToRequest: null,
    };
  }

  it.each([false, true] as const)(
    "hides the empty secrets section while phase is absent (grants error: %s)",
    (grantsError) => {
      mocks.grantsError = grantsError;
      renderCard(sandboxOf("awake", false, { phase: null }));

      expect(screen.queryByTestId("sandbox-card-secrets")).toBeNull();
      expect(screen.queryByTestId("sandbox-card-secret-details")).toBeNull();
    },
  );

  it("mounts none of its live hooks while the sandbox reports no phase", () => {
    mocks.supportsMethod = true;

    renderCard(sandboxOf("awake", false, { phase: null }));

    expect(mocks.useEgressEvents).not.toHaveBeenCalled();
    expect(screen.queryByTestId("sandbox-card-repair")).toBeNull();
  });

  it("shows the section and no Docker note for an awake, ready sandbox", () => {
    mocks.grantsData = oneSecretGrant();
    renderCard(sandboxOf("awake", false, { phase: "ready" }));

    // No sandbox image carries Docker, so the card says nothing about
    // using secrets from a container.
    expect(screen.getByTestId("sandbox-card-secrets")).toBeTruthy();
    expect(screen.queryByTestId("sandbox-card-docker-note")).toBeNull();
  });

  it("shows no event list while there are no events", () => {
    renderCard(sandboxOf("awake", false, { phase: "ready" }));

    expect(screen.queryByTestId("sandbox-card-egress-events")).toBeNull();
    expect(screen.queryByTestId("sandbox-card-egress-event")).toBeNull();
  });

  it("shows a refused network event inline", () => {
    mocks.grantsData = { version: 3, grants: [], github: null };
    mocks.egressEvents = {
      events: [untrustedRefusalEvent()],
      applied: null,
    };

    renderCard(sandboxOf("awake", false, { phase: "ready" }));

    const events = screen.getByTestId("sandbox-card-egress-events");
    expect(
      within(events)
        .getByTestId("sandbox-card-egress-event")
        .closest("details:not([open])"),
    ).toBeNull();
    const item = screen.getByTestId("sandbox-card-egress-event");
    expect(item.getAttribute("data-tone")).toBe("refused");
    expect(item.textContent).toContain("reported by the sandbox");
  });

  it("shows an allowed connection without a warning", () => {
    mocks.egressEvents = {
      events: [{ ...untrustedRefusalEvent(), code: "egress_unlisted" }],
      applied: null,
    };

    renderCard(sandboxOf("awake", false, { phase: "ready" }));

    const item = screen.getByTestId("sandbox-card-egress-event");
    expect(item.className).not.toContain("warning");
    expect(item.textContent).toContain("Not on your allowed list");
    expect(item.textContent).toContain(
      "A connection to db.internal was allowed.",
    );
  });

  it("subscribes to the egress events of the summary's host while awake", () => {
    renderCard(sandboxOf("awake", false, { phase: "ready" }));

    expect(mocks.useEgressEvents).toHaveBeenLastCalledWith("host-sbx-1");
  });

  it("subscribes to nothing while the sandbox is suspended", () => {
    mocks.grantsData = { version: 3, grants: [], github: null };
    renderCard(sandboxOf("suspended", false, { phase: "ready" }));

    expect(screen.getByTestId("sandbox-card-secrets")).toBeTruthy();
    expect(mocks.useEgressEvents).toHaveBeenLastCalledWith(null);
    expect(mocks.useEgressEvents).not.toHaveBeenCalledWith("host-sbx-1");
  });

  it("subscribes to nothing for a frozen sandbox", () => {
    renderCard(sandboxOf("awake", true, { phase: "ready" }));

    expect(mocks.useEgressEvents).toHaveBeenLastCalledWith(null);
  });

  describe("the repair action", () => {
    /** Clicks Repair, then answers it with a setup that still fails. */
    function repairStillFails(guestConfigFailureReason: string | null): void {
      fireEvent.click(screen.getByTestId("sandbox-card-repair"));
      const options = mocks.repairMutate.mock.lastCall?.[1];
      if (options === undefined) {
        throw new Error("expected repair success options");
      }
      act(() => {
        options.onSuccess({ guestConfigured: false, guestConfigFailureReason });
      });
    }

    it("is hidden when the host does not serve the verb", () => {
      mocks.supportsMethod = false;

      renderCard(
        sandboxOf("awake", false, { phase: "ready", guestConfigured: false }),
      );

      expect(screen.queryByTestId("sandbox-card-repair")).toBeNull();
    });

    it("is hidden for a healthy guest, even on an awake sandbox whose host serves the verb", () => {
      mocks.supportsMethod = true;

      renderCard(
        sandboxOf("awake", false, { phase: "ready", guestConfigured: true }),
      );

      expect(screen.queryByTestId("sandbox-card-repair")).toBeNull();
    });

    it("is hidden while the guest's state is unknown", () => {
      mocks.supportsMethod = true;

      renderCard(
        sandboxOf("awake", false, { phase: "ready", guestConfigured: null }),
      );

      expect(screen.queryByTestId("sandbox-card-repair")).toBeNull();
    });

    it("is hidden while the sandbox is not awake, even when the host serves the verb", () => {
      mocks.supportsMethod = true;

      renderCard(
        sandboxOf("suspended", false, {
          phase: "ready",
          guestConfigured: false,
        }),
      );

      expect(screen.queryByTestId("sandbox-card-repair")).toBeNull();
    });

    it("asks the summary's host about the verb", () => {
      mocks.supportsMethod = true;

      renderCard(
        sandboxOf("awake", false, { phase: "ready", guestConfigured: false }),
      );

      expect(mocks.useSupportsMethod).toHaveBeenLastCalledWith(
        "host-sbx-1",
        "host.sandbox.repairGuestConfiguration",
      );
    });

    it("is shown for an awake sandbox whose guest failed, on a host that serves the verb, and runs the mutation with an empty request", () => {
      mocks.supportsMethod = true;
      renderCard(
        sandboxOf("awake", false, { phase: "ready", guestConfigured: false }),
      );

      const button = screen.getByTestId("sandbox-card-repair");
      expect(button.hasAttribute("disabled")).toBe(false);
      expect(screen.queryByTestId("sandbox-card-repair-spinner")).toBeNull();
      fireEvent.click(button);

      expect(mocks.repairMutate).toHaveBeenCalledTimes(1);
      expect(mocks.repairMutate.mock.lastCall?.[0]).toEqual({});
    });

    it.each([
      ["guest-config", "Sandbox settings couldn't be applied."],
      ["canary", "The sandbox couldn't connect to Traycer."],
      ["guest-runtime-unavailable", "Sandbox setup isn't available right now."],
      [
        "disk-full",
        "This sandbox's disk is full. Agents can't start here until you free up space.",
      ],
      [null, "Settings did not apply. Agents can't start here until they do."],
      [
        "unknown-step",
        "Settings did not apply. Agents can't start here until they do.",
      ],
      [
        "outside-service",
        "The host runs outside its service. Save your work, then stop the sandbox and start it again.",
      ],
    ] as const)(
      "toasts safe repair copy for %s",
      (guestConfigFailureReason, reason) => {
        mocks.supportsMethod = true;
        renderCard(
          sandboxOf("awake", false, {
            phase: "ready",
            guestConfigured: false,
          }),
        );
        repairStillFails(guestConfigFailureReason);

        expect(mocks.toastWarning).toHaveBeenCalledWith(
          `Sandbox setup is still failing. ${reason}`,
        );
      },
    );

    it("toasts no stop and start for a personal Automations row, which offers Repair but no Stop", () => {
      mocks.supportsMethod = true;
      renderCard(
        sandboxOf("awake", false, {
          kind: "automation",
          phase: "ready",
          guestConfigured: false,
        }),
      );
      expect(screen.queryByTestId("sandbox-card-stop")).toBeNull();
      repairStillFails("outside-service");

      expect(mocks.toastWarning).toHaveBeenCalledWith(
        "Sandbox setup is still failing. The host runs outside its service.",
      );
    });

    it("keeps the lifecycle primary when guest setup failed but the phase is unknown", () => {
      mocks.supportsMethod = true;
      renderCard(
        sandboxOf("awake", false, { phase: null, guestConfigured: false }),
      );

      expect(screen.getByTestId("sandbox-card-suspend")).toBeTruthy();
      expect(screen.queryByTestId("sandbox-card-repair")).toBeNull();
    });

    it("is disabled and shows a spinner while the repair is pending", () => {
      mocks.supportsMethod = true;
      mocks.repairPending = true;

      renderCard(
        sandboxOf("awake", false, { phase: "ready", guestConfigured: false }),
      );

      expect(
        screen.getByTestId("sandbox-card-repair").hasAttribute("disabled"),
      ).toBe(true);
      expect(screen.getByTestId("sandbox-card-repair-spinner")).toBeTruthy();
    });
  });
});

describe("host overview holds stale setup evidence", () => {
  it("hides stale guest failure on a frozen row while keeping credits and lifecycle actions", () => {
    const sandbox = sandboxOf("suspended", true, {
      guestConfigured: false,
      frozenAt: new Date(2026, 9, 9, 12).getTime(),
    });
    const summary = sandbox.summary;
    if (summary === null) throw new Error("expected sandbox summary");
    renderCard(sandbox);
    expect(
      screen.getByTestId("sandbox-card-guest-config-failure"),
    ).toBeTruthy();

    act(() => {
      observeSandboxSetup([offlineSandboxHost(summary.hostId)], new Set());
    });

    expect(
      screen.queryByTestId("sandbox-card-guest-config-failure"),
    ).toBeNull();
    expect(screen.getByTestId("sandbox-card-state-line").textContent).toMatch(
      /^Your credits ran out · Will be removed on /,
    );
    expect(actionTestIds()).toEqual(["sandbox-card-destroy"]);
  });

  it("restores failure and Repair setup after the same pair has a fresh list read", () => {
    mocks.supportsMethod = true;
    const sandbox = sandboxOf("awake", false, {
      phase: "ready",
      guestConfigured: false,
    });
    const original = sandbox.summary;
    if (original === null) throw new Error("expected sandbox summary");
    renderCard(sandbox);
    expect(
      screen.getByTestId("sandbox-card-guest-config-failure"),
    ).toBeTruthy();
    expect(screen.getByTestId("sandbox-card-repair")).toBeTruthy();

    act(() => {
      observeSandboxSetup([offlineSandboxHost(original.hostId)], new Set());
    });
    expect(
      screen.queryByTestId("sandbox-card-guest-config-failure"),
    ).toBeNull();
    expect(screen.queryByTestId("sandbox-card-repair")).toBeNull();
    expect(screen.getByTestId("sandbox-card-suspend")).toBeTruthy();

    const fresh = { ...original, guestConfigured: false };
    act(() => {
      observeSandboxSetup([sandboxHostEntry(original.hostId, null)], new Set());
      const seq = nextListRead();
      recordSetupRead([fresh], seq);
    });
    cleanup();
    renderCard({ ...sandbox, summary: fresh });

    expect(
      screen.getByTestId("sandbox-card-guest-config-failure"),
    ).toBeTruthy();
    expect(screen.getByTestId("sandbox-card-repair")).toBeTruthy();
  });
});

describe("egress events without refusals", () => {
  it.each([
    [
      "teardown-only",
      {
        kind: "egress.teardown",
        id: "ev-closed-only",
        at: new Date(2026, 9, 1, 12).getTime(),
        emitter: "gateway",
        untrusted: false,
        route: "route-1",
        reason: "secret_rotated",
      },
      "Connections closed",
    ],
    [
      "held-only",
      {
        kind: "egress.held",
        id: "ev-held-only",
        at: new Date(2026, 9, 1, 12).getTime(),
        emitter: "gateway",
        untrusted: false,
        route: "route-1",
        waitedMs: 1200,
      },
      "Connection held while waking",
    ],
  ] as const)("shows inline events for a %s list", (_name, event, headline) => {
    mocks.egressEvents = { events: [event], applied: null };

    renderCard(sandboxOf("awake", false, { phase: "ready" }));

    const events = screen.getByTestId("sandbox-card-egress-events");
    expect(
      within(events)
        .getByTestId("sandbox-card-egress-event")
        .closest("details:not([open])"),
    ).toBeNull();
    expect(
      screen.getByTestId("sandbox-card-egress-event").textContent,
    ).toContain(headline);
  });
});

describe("inline secrets and network", () => {
  function grant(
    secretName: string,
    route: string,
    destination: string,
  ): SandboxGrant {
    return {
      secretName,
      kind: "password",
      protocol: "postgres",
      source: "approved",
      connectorName: "private-connector",
      rotation: null,
      routes: [{ route, destination, port: 5432, unready: null }],
    };
  }

  function grantsOf(grants: readonly SandboxGrant[]): SandboxGrantsSummary {
    return { version: 3, grants, github: null };
  }

  it("shows grant and GitHub facts immediately", () => {
    mocks.grantsData = grantsOf([
      {
        ...grant("PROD_DB", "route-1", "db.internal"),
        rotation: {
          state: "enforced",
          classes: [
            {
              workerClass: "postgres",
              status: "acknowledged",
              evidence: [{ kind: "session_closed", count: 1 }],
            },
          ],
        },
      },
      grant("CACHE_KEY", "route-2", "cache.internal"),
    ]);
    mocks.grantsData = {
      ...mocks.grantsData,
      github: {
        reach: "available",
        linked: true,
        installations: [
          {
            account: "traycerai",
            repositorySelection: "selected",
            repositories: ["traycerai/traycer"],
          },
        ],
      },
    };

    renderCard(
      sandboxOf("awake", false, {
        phase: "ready",
        routes: [
          { route: "route-1", state: "ready", code: null },
          { route: "route-2", state: "ready", code: null },
        ],
      }),
    );

    const row = screen.getByTestId("sandbox-card-secrets");
    expect(row.textContent).toContain("Manage");
    const details = screen.getByTestId("sandbox-card-grants");
    expect(
      within(details)
        .getByTestId("sandbox-card-stand-in")
        .closest("details:not([open])"),
    ).toBeNull();
    expect(screen.queryByText("Details")).toBeNull();
    expect(
      within(details).getByTestId("sandbox-card-stand-in").textContent,
    ).toMatch(/stand-in|real value/);
    const database = within(details).getAllByTestId("sandbox-card-grant")[0];
    expect(database.textContent).toContain("PROD_DB");
    expect(database.querySelector("p")?.textContent).toBe(
      "PROD_DB · postgres · brokered · through connector private-connector · approved for this sandbox",
    );
    expect(
      within(database).getByTestId("sandbox-card-grant-route").textContent,
    ).toBe("db.internal:5432 · ready");
    expect(screen.getByTestId("sandbox-card-grant-rotation").textContent).toBe(
      "New value enforced: postgres, 1 session closed.",
    );
    expectGithubLines(["GitHub: traycerai: traycerai/traycer"]);
    fireEvent.click(within(row).getByRole("button", { name: "Manage" }));
    expect(mocks.openEnvironmentPage).toHaveBeenCalledWith({
      configurationId: "personal",
      pageId: "secrets",
    });
  });

  it("waits for a fresh grants read after observation and recovers on a later matching read", async () => {
    const target = {
      policyRevision: 12,
      bindingGeneration: 4,
      sharingGeneration: 8,
      registrationGen: 3,
    };
    const freshTarget = { ...target };
    const summary = { ...grantsOf([]), policyTarget: target };
    const pendingInitial = Promise.withResolvers<{
      data: SandboxGrantsSummary | null | undefined;
      isSuccess: boolean;
    }>();
    const pendingCheck = Promise.withResolvers<{
      data: SandboxGrantsSummary | null | undefined;
      isSuccess: boolean;
    }>();
    mocks.grantsData = undefined;
    mocks.grantsFetchStatus = "fetching";
    mocks.grantsFetching = true;
    mocks.grantsRefetch
      .mockImplementationOnce(() => pendingInitial.promise)
      .mockImplementationOnce(() => pendingCheck.promise);
    mocks.egressEvents = {
      events: [],
      applied: { ...target, isFresh: () => true, remainingMs: () => 90_000 },
    };
    const rerender = renderCard(sandboxOf("awake", false, { phase: "ready" }));

    expect(screen.getByText("Network policy · Unconfirmed")).toBeTruthy();
    expect(mocks.grantsRefetch).toHaveBeenCalledTimes(1);
    await act(async () => {
      mocks.grantsData = summary;
      mocks.grantsFetchStatus = "idle";
      mocks.grantsFetching = false;
      mocks.grantsSuccess = true;
      pendingInitial.resolve({ data: summary, isSuccess: true });
      await pendingInitial.promise;
      rerender();
    });
    await waitFor(() => expect(mocks.grantsRefetch).toHaveBeenCalledTimes(2));
    expect(screen.getByText("Network policy · Unconfirmed")).toBeTruthy();

    await act(async () => {
      mocks.grantsError = true;
      mocks.grantsSuccess = false;
      pendingCheck.resolve({ data: summary, isSuccess: false });
      await pendingCheck.promise;
      rerender();
    });
    expect(screen.getByText("Network policy · Unconfirmed")).toBeTruthy();

    // A successful focus read can first lack the mirror's target.
    mocks.grantsError = false;
    mocks.grantsSuccess = true;
    mocks.grantsData = grantsOf([]);
    rerender();
    expect(screen.getByText("Network policy · Unconfirmed")).toBeTruthy();

    mocks.grantsData = { ...summary, policyTarget: freshTarget };
    rerender();
    await waitFor(() =>
      expect(
        screen.getByText("Network policy · Last confirmed revision 12"),
      ).toBeTruthy(),
    );
  });

  it("shows failed routes inline and keeps Manage available", () => {
    mocks.grantsData = grantsOf([grant("PROD_DB", "route-1", "db.internal")]);

    renderCard(
      sandboxOf("awake", false, {
        phase: "ready",
        routes: [
          { route: "route-1", state: "unavailable", code: "connector_offline" },
        ],
      }),
    );

    const row = screen.getByTestId("sandbox-card-secrets");
    expect(row.textContent).toContain("Manage");

    expect(
      screen.getByTestId("sandbox-card-grant-route").textContent,
    ).toContain("Connector is offline");
    fireEvent.click(within(row).getByRole("button", { name: "Manage" }));
    expect(mocks.openEnvironmentPage).toHaveBeenCalledWith({
      configurationId: "personal",
      pageId: "secrets",
    });
  });

  it("retries a failed grants read and disables Retry during a refetch", () => {
    mocks.grantsError = true;
    renderCard(sandboxOf("awake", false, { phase: "ready" }));

    const row = screen.getByTestId("sandbox-card-secrets");
    expect(row.textContent).toContain("Couldn't load this sandbox's secrets");
    fireEvent.click(within(row).getByRole("button", { name: "Retry" }));
    expect(mocks.grantsRefetch).toHaveBeenCalledTimes(1);
    cleanup();

    mocks.grantsFetching = true;
    renderCard(sandboxOf("awake", false, { phase: "ready" }));
    expect(
      within(screen.getByTestId("sandbox-card-secrets"))
        .getByRole("button", { name: "Retry" })
        .hasAttribute("disabled"),
    ).toBe(true);
  });

  it("keeps cached grant facts without Retry when a refetch fails", () => {
    mocks.grantsData = grantsOf([grant("PROD_DB", "route-1", "db.internal")]);
    mocks.grantsError = true;
    renderCard(sandboxOf("awake", false, { phase: "ready" }));

    const row = screen.getByTestId("sandbox-card-secrets");
    expect(row.textContent).not.toContain("Couldn't load");
    expect(within(row).queryByRole("button", { name: "Retry" })).toBeNull();

    const details = screen.getByTestId("sandbox-card-grants");
    expect(
      within(details).getByTestId("sandbox-card-grant").textContent,
    ).toContain("PROD_DB");
    expect(mocks.grantsRefetch).not.toHaveBeenCalled();
  });

  it("shows saved grants while suspended and while the sandbox has no phase", () => {
    mocks.grantsData = grantsOf([grant("PROD_DB", "route-1", "db.internal")]);
    renderCard(sandboxOf("suspended", false, { phase: "ready" }));
    let details = screen.getByTestId("sandbox-card-grants");
    expect(
      within(details).getByTestId("sandbox-card-grant").textContent,
    ).toContain("PROD_DB");
    cleanup();

    renderCard(sandboxOf("awake", false, { phase: null }));
    details = screen.getByTestId("sandbox-card-grants");
    expect(
      within(details).getByTestId("sandbox-card-grant").textContent,
    ).toContain("PROD_DB");
    expect(mocks.useEgressEvents).not.toHaveBeenCalledWith("host-sbx-1");
  });

  it("shows broker unavailability even when the sandbox reports the route ready", () => {
    mocks.grantsData = grantsOf([
      {
        ...grant("PROD_DB", "route-1", "db.internal"),
        routes: [
          {
            route: "route-1",
            destination: "db.internal",
            port: 5432,
            unready: "connector_offline",
          },
        ],
      },
    ]);
    renderCard(
      sandboxOf("awake", false, {
        phase: "ready",
        routes: [{ route: "route-1", state: "ready", code: null }],
      }),
    );

    expect(
      screen.getByTestId("sandbox-card-grant-route").textContent,
    ).toContain("connector private-connector offline");
  });

  it("shows degraded readiness inline before and after grants load", () => {
    renderCard(sandboxOf("awake", false, { phase: "degraded(gateway)" }));
    expect(
      screen
        .getByTestId("sandbox-card-secrets-readiness")
        .closest("details:not([open])"),
    ).toBeNull();
    expect(
      screen.getByTestId("sandbox-card-secrets-readiness").textContent,
    ).toBe(
      "Degraded: requests to granted destinations are refused until it recovers.",
    );
    expect(
      screen.getByTestId("sandbox-card-secrets-readiness").textContent,
    ).not.toContain("gateway");
    cleanup();

    mocks.grantsData = grantsOf([grant("PROD_DB", "route-1", "db.internal")]);
    renderCard(sandboxOf("awake", false, { phase: "degraded(gateway)" }));
    const details = screen.getByTestId("sandbox-card-grants");
    expect(
      screen.getByTestId("sandbox-card-secrets-readiness").textContent,
    ).toBe(
      "Degraded: requests to granted destinations are refused until it recovers.",
    );
    expect(
      within(details).getByTestId("sandbox-card-grant").textContent,
    ).toContain("PROD_DB");
  });

  it.each([
    [
      "unknown",
      { reach: "unknown", linked: true, installations: [] },
      "Couldn't check GitHub access.",
    ],
    [
      "no_grant",
      { reach: "no_grant", linked: true, installations: [] },
      "No GitHub grant on this sandbox",
    ],
    [
      "available with no installations",
      { reach: "available", linked: true, installations: [] },
      "No GitHub repositories are available.",
    ],
  ] as const)("says GitHub reach is %s", (_state, github, exactLine) => {
    mocks.grantsData = { ...grantsOf([]), github };
    renderCard(sandboxOf("awake", false, { phase: "ready" }));

    expect(
      screen.getByTestId("sandbox-card-github").closest("details:not([open])"),
    ).toBeNull();
    expectGithubLines([exactLine]);
  });

  it("gives each account its own line with the account when its repositories are unavailable or none", () => {
    mocks.grantsData = {
      ...grantsOf([]),
      github: {
        reach: "available",
        linked: true,
        installations: [
          { account: "traycerai", repositorySelection: "all" },
          {
            account: "alice",
            repositorySelection: "selected",
            repositories: [],
          },
          {
            account: "bob",
            repositorySelection: "selected",
            repositories: ["bob/site"],
          },
        ],
      },
    };
    renderCard(sandboxOf("awake", false, { phase: "ready" }));

    expectGithubLines([
      "traycerai · Repository list unavailable",
      "alice · No repositories",
      "GitHub: bob: bob/site",
    ]);
  });

  it("lists an account with no repositories on its own line", () => {
    mocks.grantsData = {
      ...grantsOf([]),
      github: {
        reach: "available",
        linked: true,
        installations: [
          {
            account: "alice",
            repositorySelection: "selected",
            repositories: [],
          },
        ],
      },
    };
    renderCard(sandboxOf("awake", false, { phase: "ready" }));

    expectGithubLines(["alice · No repositories"]);
  });

  it.each([
    ["unknown", "Couldn't check GitHub access."],
    ["no_grant", "No GitHub grant on this sandbox"],
  ] as const)(
    "names no repository when reach is %s, even with installations present",
    (reach, exactLine) => {
      mocks.grantsData = {
        ...grantsOf([]),
        github: {
          reach,
          linked: true,
          installations: [
            {
              account: "traycerai",
              repositorySelection: "selected",
              repositories: ["traycerai/private"],
            },
          ],
        },
      };
      renderCard(sandboxOf("awake", false, { phase: "ready" }));

      expectGithubLines([exactLine]);
      expect(document.body.textContent).not.toContain("traycerai/private");
    },
  );

  it("shows no GitHub line for a legacy host that sends no reach, even when linked", () => {
    mocks.grantsData = {
      ...grantsOf([]),
      github: {
        linked: true,
        installations: [
          {
            account: "traycerai",
            repositorySelection: "all",
            repositories: ["traycerai/private"],
          },
        ],
      },
    };
    renderCard(sandboxOf("awake", false, { phase: "ready" }));

    expect(screen.queryByTestId("sandbox-card-github")).toBeNull();
    expect(document.body.textContent).not.toContain("traycerai/private");
  });

  describe("GitHub reach beside a grants read that is not current", () => {
    const AVAILABLE = {
      reach: "available",
      linked: true,
      installations: [
        {
          account: "traycerai",
          repositorySelection: "selected",
          repositories: ["traycerai/traycer"],
        },
      ],
    } as const;

    it("replaces stale GitHub names on error, hides them on pause and keeps the grants", () => {
      mocks.grantsData = {
        ...grantsOf([grant("PROD_DB", "route-1", "db.internal")]),
        github: AVAILABLE,
      };
      mocks.grantsError = true;
      renderCard(sandboxOf("awake", false, { phase: "ready" }));
      expectGithubLines(["Couldn't check GitHub access."]);
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
      expect(
        within(screen.getByTestId("sandbox-card-grants")).getByTestId(
          "sandbox-card-grant",
        ).textContent,
      ).toContain("PROD_DB");
      cleanup();

      mocks.grantsError = false;
      mocks.grantsFetchStatus = "paused";
      renderCard(sandboxOf("awake", false, { phase: "ready" }));
      expect(screen.queryByTestId("sandbox-card-github")).toBeNull();
      expect(
        within(screen.getByTestId("sandbox-card-grants")).getByTestId(
          "sandbox-card-grant",
        ).textContent,
      ).toContain("PROD_DB");
    });

    it("keeps the GitHub line while a refetch is in flight", () => {
      mocks.grantsData = { ...grantsOf([]), github: AVAILABLE };
      mocks.grantsFetching = true;
      mocks.grantsFetchStatus = "fetching";
      renderCard(sandboxOf("awake", false, { phase: "ready" }));

      expectGithubLines(["GitHub: traycerai: traycerai/traycer"]);
    });
  });

  it("shows a failed rotation inline beside its granted secret", () => {
    mocks.grantsData = grantsOf([
      {
        ...grant("PROD_DB", "route-1", "db.internal"),
        rotation: { state: "failed", classes: [] },
      },
    ]);
    renderCard(sandboxOf("awake", false, { phase: "ready" }));
    expect(
      screen
        .getByTestId("sandbox-card-grant-rotation")
        .closest("details:not([open])"),
    ).toBeNull();
    expect(
      screen.getByTestId("sandbox-card-grant-rotation").textContent,
    ).toContain("failed");
  });

  it("joins a known route address for an inline event beside a refusal", () => {
    mocks.grantsData = grantsOf([grant("PROD_DB", "route-1", "db.internal")]);
    mocks.egressEvents = {
      events: [
        {
          kind: "egress.teardown",
          id: "ev-closed",
          at: new Date(2026, 9, 1, 12).getTime(),
          emitter: "gateway",
          untrusted: false,
          route: "route-1",
          reason: "secret_rotated",
        },
        {
          kind: "egress.refused",
          id: "ev-refused",
          at: new Date(2026, 9, 1, 12).getTime(),
          emitter: "reporter",
          untrusted: true,
          code: "grant_missing",
          route: null,
          host: "db.internal",
          protocol: "postgres",
          secret: "PROD_DB",
          howToRequest: null,
        },
      ],
      applied: null,
    };
    renderCard(sandboxOf("awake", false, { phase: "ready" }));

    expect(
      screen
        .getByTestId("sandbox-card-egress-events")
        .closest("details:not([open])"),
    ).toBeNull();
    const closedEvents = screen
      .getAllByTestId("sandbox-card-egress-event")
      .filter((event) => event.getAttribute("data-tone") === "closed");
    expect(closedEvents).toHaveLength(1);
    expect(closedEvents[0].textContent).toContain("db.internal:5432 ·");
  });
});

describe("Overview Costs and Secrets tabs", () => {
  function renderCosts(sandbox: HostScopeSandbox): void {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    if (mocks.user && mocks.binding) {
      queryClient.setQueryData(
        sandboxQueryKeys.teamEnvironment(
          mocks.binding.auth,
          null,
          ACME_ACCOUNT.teamId,
        ),
        { kind: "ok", environmentId: "env-acme" },
      );
    }
    render(
      <QueryClientProvider client={queryClient}>
        <SandboxCostsPanel sandbox={sandbox} />
      </QueryClientProvider>,
    );
  }

  it("uses the reported Mac disk total and preserves storage and pending without a compute projection", () => {
    const keptUntilMs = new Date(2099, 0, 10).getTime();
    const macCost = { state: "kept", diskHourlyMc: 16, keptUntilMs } as const;
    mocks.user = memberWithoutPersonalCredits();
    mocks.warning = { kind: "critical", runwayMinutes: 4 };
    mocks.costs = {
      sandboxes: [
        {
          ...COST,
          state: "stopped",
          macCost,
          todayMillicredits: 16,
          currentRateMillicreditsPerHour: 0,
          charged: { ...COST.charged, computeMillicredits: 0 },
        },
      ],
      awakeBurnMillicreditsPerHour: 120,
      todayYoursMillicredits: 16,
      todayByEnvironment: [],
    };
    const sandbox = sandboxOf("stopped", false, {
      os: "macos",
      priceMcPerHour: null,
      macCost,
    });
    renderCard(sandbox);
    renderCosts(sandbox);
    expect(screen.getByTestId("sandbox-header-cost").textContent).toBe(
      "Booking ended · Disk kept until 10 Jan · $0.02/h",
    );
    expect(screen.getByTestId("sandbox-card-cost-today").textContent).toBe(
      "$0.02",
    );
    expect(
      screen.getByTestId("sandbox-card-cost-charged").textContent,
    ).toContain("$1.00 since");
    expect(screen.getByText("Storage")).toBeTruthy();
    expect(screen.getByText("$0.50")).toBeTruthy();
    expect(screen.queryByText("Compute")).toBeNull();
    expect(screen.queryByTestId("sandbox-balance-warning")).toBeNull();
    expect(
      screen.getByTestId("sandbox-card-balance").textContent,
    ).not.toContain("burn");
    expect(screen.queryByTestId("sandbox-card-start")).toBeNull();
    cleanup();
    setMobileApp(true);
    try {
      renderCosts(sandbox);
      expect(screen.getByTestId("sandbox-card-cost-today").textContent).toBe(
        "0.02 credits",
      );
      expect(screen.getByText("0.50 credits")).toBeTruthy();
      expect(screen.getByTestId("sandbox-card-balance").textContent).toBe(
        "0.00 credits",
      );
    } finally {
      setMobileApp(false);
    }
  });
  it("does not turn unknown or conflicting Mac evidence into Not billing", () => {
    const macCost = {
      state: "covered",
      paidUntilMs: new Date(2099, 0, 3, 18, 5).getTime(),
      workCutoffAtMs: new Date(2099, 0, 3, 18).getTime(),
    } as const;
    const sandbox = sandboxOf("awake", false, {
      os: "macos",
      priceMcPerHour: null,
      macCost,
    });
    renderCard(sandbox);
    expect(screen.getByTestId("sandbox-header-cost").textContent).toBe(
      "Booked until 3 Jan, 18:05",
    );
    cleanup();
    renderCard({ ...sandbox, lifecycleFromRegistry: true });
    expect(screen.getByTestId("sandbox-header-cost").textContent).toBe(
      "Not known yet",
    );
    cleanup();
    mocks.costs = {
      sandboxes: [
        {
          ...COST,
          macCost: { state: "uncertain" },
          currentRateMillicreditsPerHour: 0,
        },
      ],
      awakeBurnMillicreditsPerHour: 0,
      todayYoursMillicredits: 0,
      todayByEnvironment: [],
    };
    renderCard(sandbox);
    expect(screen.getByTestId("sandbox-header-cost").textContent).toBe(
      "Not known yet",
    );
  });

  function renderSecrets(sandbox: HostScopeSandbox): void {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <SandboxSecretsPanel hostState="online" sandbox={sandbox} />
      </QueryClientProvider>,
    );
  }

  describe("who pays for a private sandbox", () => {
    const change = "Change who pays";
    const own = { environmentId: "env-personal", payerTeamId: null };

    beforeEach(() => {
      mocks.user = memberWithoutPersonalCredits();
    });

    it("shows the listed team and omits personal balance and runway even with Personal selected", () => {
      chooseAcme();
      useAccountContextStore.setState({ accountContext: { type: "PERSONAL" } });
      mocks.warning = { kind: "critical", runwayMinutes: 4 };
      mocks.costs = {
        sandboxes: [COST],
        awakeBurnMillicreditsPerHour: 120,
        todayYoursMillicredits: 0,
        todayByEnvironment: [],
      };
      renderCosts(
        sandboxOf("suspended", false, {
          ...own,
          payerTeamId: ACME_ACCOUNT.teamId,
        }),
      );
      expect(screen.getByTestId("sandbox-card-paid-by").textContent).toBe(
        "Acme, for running time and storage",
      );
      expect(screen.getByRole("button", { name: change })).toHaveProperty(
        "disabled",
        false,
      );
      expect(screen.queryByText("Balance")).toBeNull();
      expect(screen.queryByTestId("sandbox-balance-warning")).toBeNull();
    });

    it.each(["suspended", "stopped"] as const)(
      "offers a change on a %s row paid by its owner even when Settings names Acme",
      (state) => {
        chooseAcme();
        renderCosts(sandboxOf(state, false, own));
        expect(screen.getByTestId("sandbox-card-paid-by").textContent).toBe(
          "You",
        );
        expect(screen.getByRole("button", { name: change })).toHaveProperty(
          "disabled",
          false,
        );
      },
    );

    it("keeps an older server's row owner-paid without a change action", () => {
      chooseAcme();
      renderCosts(
        sandboxOf("suspended", false, { environmentId: own.environmentId }),
      );
      expect(screen.getByTestId("sandbox-card-paid-by").textContent).toBe(
        "You",
      );
      expect(screen.queryByRole("button", { name: change })).toBeNull();
    });

    it("explains why the payer cannot change while awake", () => {
      chooseAcme();
      renderCosts(sandboxOf("awake", false, own));
      expect(screen.getByRole("button", { name: change })).toHaveProperty(
        "disabled",
        true,
      );
      expect(
        screen.getByText("Stop the sandbox to change who pays."),
      ).toBeTruthy();
    });

    it.each([
      ["a team environment", { environmentId: "env-acme" }],
      ["an Automations pod", { kind: "automation" }],
      ["a setup build", { setupBuild: true }],
    ] as const)("offers no payer change for %s", (_label, overrides) => {
      chooseAcme();
      renderCosts(sandboxOf("suspended", false, { ...own, ...overrides }));
      expect(screen.queryByRole("button", { name: change })).toBeNull();
    });

    it("offers no change when the owner has no other account", () => {
      chooseAcme();
      useAuthStore.setState({ shareableTeams: [] });
      mocks.user = { ...memberWithoutPersonalCredits(), teamSubscriptions: [] };
      renderCosts(sandboxOf("stopped", false, own));
      expect(screen.getByTestId("sandbox-card-paid-by").textContent).toBe(
        "You",
      );
      expect(screen.queryByRole("button", { name: change })).toBeNull();
    });

    it("waits for membership before offering recovery for a missing payer", () => {
      chooseAcme();
      useAuthStore.setState({ status: "unverified" });
      const sandbox = sandboxOf("suspended", false, {
        ...own,
        payerTeamId: "former-team",
      });
      renderCard(sandbox);
      renderCosts(sandbox);
      expect(screen.getByTestId("sandbox-card-paid-by").textContent).toBe(
        "Team account unavailable",
      );
      expect(screen.queryByText(/The team no longer pays/)).toBeNull();
      act(() => useAuthStore.setState({ status: "signed-in" }));
      const notice = within(screen.getByTestId("sandbox-card-payer-lost"));
      expect(
        notice.getByText(/The team no longer pays for this sandbox/),
      ).toBeTruthy();
      fireEvent.click(notice.getByRole("button", { name: change }));
      expect(
        screen.getByRole("radio", { name: "Your own account", checked: true }),
      ).toBeTruthy();
      expect(screen.getByRole("button", { name: "Save" })).toHaveProperty(
        "disabled",
        false,
      );
    });
  });

  it("does not call a summary-only Automations pod free before ownership arrives", () => {
    const summary = sandboxSummaryFixture({
      kind: "automation",
      state: "awake",
      createdBy: null,
      priceMcPerHour: AUTOMATION_PRICE,
    });
    const options = buildHostScopeOptions({
      directory: [],
      registry: [],
      sandboxes: [summary],
      leases: [],
      authorityAttached: false,
      localHostId: null,
      activeHostId: null,
      localService: undefined,
      localPlatform: null,
      hasLiveSession: () => false,
      localHostSettingUp: false,
      localHostTerminalRunNote: null,
      sandboxListFailed: false,
      nowMs: 0,
    });
    const sandbox = options[0]?.sandbox;
    if (sandbox === null) throw new Error("Missing sandbox");
    mocks.costs = {
      sandboxes: [COST],
      awakeBurnMillicreditsPerHour: 120,
      todayYoursMillicredits: 0,
      todayByEnvironment: [],
    };
    renderCard(sandbox);
    renderCosts(sandbox);
    expect(screen.queryAllByText("Free", { exact: true })).toHaveLength(0);
    expect(screen.queryByText("Free today", { exact: true })).toBeNull();
    expect(screen.getByText("$0.12 an hour", { exact: true })).toBeTruthy();
    expect(screen.getByText("$0.12 an hour while awake")).toBeTruthy();
  });

  it("splits the personal ledger into rate, today, charged, compute, storage, pending, and balance", () => {
    mocks.costs = {
      sandboxes: [{ ...COST, pendingMillicredits: 0 }],
      awakeBurnMillicreditsPerHour: 120,
      todayYoursMillicredits: 0,
      todayByEnvironment: [],
    };
    renderCosts(sandboxOf("awake", false, {}));

    expect(screen.getByText("$0.12 an hour while awake")).toBeTruthy();
    expect(
      screen.getByText("under $0.01 an hour while suspended or stopped"),
    ).toBeTruthy();
    expect(screen.getByTestId("sandbox-card-cost-today").textContent).toBe(
      "under $0.01",
    );
    expect(
      screen.getByTestId("sandbox-card-cost-charged").textContent,
    ).toContain("$6.00 since");
    expect(
      screen.getByTestId("sandbox-card-cost-charged").textContent,
    ).not.toContain("pending");
    expect(screen.getByText("$5.00")).toBeTruthy();
    expect(screen.getByText("$1.00")).toBeTruthy();
    expect(screen.getByText("Pending")).toBeTruthy();
    expect(screen.getAllByText("under $0.01").length).toBeGreaterThan(0);
    expect(screen.getByTestId("sandbox-card-balance").textContent).toBe(
      "Loading…",
    );
  });

  /** `sandboxFrozen`: the card's sandbox, apart from the cached cost row. */
  function renderLedger(cost: SandboxCost, sandboxFrozen: boolean): void {
    mocks.costs = {
      sandboxes: [cost],
      awakeBurnMillicreditsPerHour: 0,
      todayYoursMillicredits: 0,
      todayByEnvironment: [],
    };
    renderCosts(sandboxOf("suspended", sandboxFrozen, {}));
  }

  function ledgerLabels(): string[] {
    const ledger = screen.getByTestId("sandbox-card-balance").closest("dl");
    if (ledger === null) throw new Error("expected the ledger");
    return Array.from(
      ledger.querySelectorAll("dt"),
      (term) => term.textContent,
    );
  }

  const LEDGER_LABELS = [
    "Today",
    "Charged",
    "Compute",
    "Storage",
    "Pending",
    "Balance",
  ];

  it.each([
    [1_221, "$1.23"],
    [12_341, "$12.35"],
  ])(
    "lists a frozen sandbox's kept files (%i mc) after Storage, rounded up to %s",
    (keptFilesMillicredits, shown) => {
      renderLedger({ ...COST, frozen: true, keptFilesMillicredits }, true);

      expect(ledgerLabels()).toEqual([
        "Today",
        "Charged",
        "Compute",
        "Storage",
        "Kept files",
        "Pending",
        "Balance",
      ]);
      expect(screen.getByTestId("sandbox-card-kept-files").textContent).toBe(
        shown,
      );
    },
  );

  it.each([
    ["a frozen sandbox with no amount", true, true, null],
    ["a frozen sandbox with a zero amount", true, true, 0],
    ["a sandbox that is not frozen", false, false, 1_221],
    [
      "a thawed sandbox whose cached cost row still says frozen",
      false,
      true,
      1_221,
    ],
  ])(
    "adds no kept-files row for %s",
    (_label, sandboxFrozen, costFrozen, keptFilesMillicredits) => {
      renderLedger(
        { ...COST, frozen: costFrozen, keptFilesMillicredits },
        sandboxFrozen,
      );

      expect(ledgerLabels()).toEqual(LEDGER_LABELS);
    },
  );

  it("reads the kept files on the Storage row once a top-up has taken them", () => {
    renderLedger(
      {
        ...COST,
        frozen: false,
        charged: {
          ...COST.charged,
          storageMillicredits: COST.charged.storageMillicredits + 1_221,
        },
      },
      false,
    );

    expect(ledgerLabels()).toEqual(LEDGER_LABELS);
    expect(
      screen.getByText("Storage", { selector: "dt" }).nextElementSibling
        ?.textContent,
    ).toBe("$2.22");
  });

  it("guard: keeps a personal Automations row free with no storage rate", () => {
    renderCosts(
      sandboxOf("awake", false, { kind: "automation", priceMcPerHour: null }),
    );
    expect(screen.getByText("Free")).toBeTruthy();
    expect(screen.queryByText("Storage rate")).toBeNull();
    expect(screen.queryByText(/while suspended or stopped/)).toBeNull();
  });

  it("shows a priced personal Automations row's awake and storage rates", () => {
    renderCosts(
      sandboxOf("awake", false, {
        kind: "automation",
        priceMcPerHour: AUTOMATION_PRICE,
      }),
    );

    const cost = screen.getByTestId("sandbox-card-cost").textContent;
    expect(cost).not.toContain("Free");
    expect(cost).toContain("$0.12 an hour while awake");
    expect(cost).toContain("$0.04 an hour while suspended or stopped");
  });

  it("shows a team Automations row's awake and storage rates", () => {
    const sandbox = {
      ...sandboxOf("awake", false, {
        kind: "automation",
        priceMcPerHour: AUTOMATION_PRICE,
      }),
      teamOwned: true,
    };

    renderCosts(sandbox);

    const cost = screen.getByTestId("sandbox-card-cost").textContent;
    expect(cost).not.toContain("Free");
    expect(cost).toContain("$0.12 an hour while awake");
    expect(cost).toContain("$0.04 an hour while suspended or stopped");
  });

  it("guard: leaves unpriced team Automations rates unknown", () => {
    const sandbox = {
      ...sandboxOf("awake", false, {
        kind: "automation",
        priceMcPerHour: null,
      }),
      teamOwned: true,
    };

    renderCosts(sandbox);

    const cost = screen.getByTestId("sandbox-card-cost");
    expect(cost.textContent).not.toContain("Free");
    expect(within(cost).queryByText("Rate")).toBeNull();
    expect(within(cost).queryByText("Storage rate")).toBeNull();
  });

  it("draws no rate rows when the price is unknown", () => {
    mocks.costs = {
      sandboxes: [COST],
      awakeBurnMillicreditsPerHour: 120,
      todayYoursMillicredits: 0,
      todayByEnvironment: [],
    };
    renderCosts(sandboxOf("awake", false, { priceMcPerHour: null }));
    expect(screen.queryByText("Rate")).toBeNull();
    expect(screen.queryByText("Storage rate")).toBeNull();
    expect(screen.getByTestId("sandbox-card-cost-charged")).toBeTruthy();
  });

  it("keeps rate lines and drops the personal ledger for a team sandbox", () => {
    mocks.costs = {
      sandboxes: [COST],
      awakeBurnMillicreditsPerHour: 120,
      todayYoursMillicredits: 0,
      todayByEnvironment: [],
    };
    renderCosts({ ...sandboxOf("awake", false, {}), teamOwned: true });
    expect(screen.getByText("$0.12 an hour while awake")).toBeTruthy();
    expect(
      screen.getByText("under $0.01 an hour while suspended or stopped"),
    ).toBeTruthy();
    expect(screen.queryByTestId("sandbox-card-cost-today")).toBeNull();
    expect(screen.queryByTestId("sandbox-card-cost-charged")).toBeNull();
    expect(screen.queryByTestId("sandbox-card-balance")).toBeNull();
  });

  it("shows grants, readiness, the stand-in, and network events without a top border", () => {
    mocks.grantsData = {
      version: 3,
      grants: [
        {
          secretName: "PROD_DB",
          kind: "password",
          protocol: "postgres",
          source: "approved",
          connectorName: "private-connector",
          rotation: null,
          routes: [
            {
              route: "route-1",
              destination: "db.internal",
              port: 5432,
              unready: null,
            },
          ],
        },
      ],
      github: null,
    };
    mocks.egressEvents = {
      events: [
        {
          kind: "egress.refused",
          id: "ev-refused",
          at: new Date(2026, 9, 1, 12).getTime(),
          emitter: "reporter",
          untrusted: true,
          code: "grant_missing",
          route: null,
          host: "db.internal",
          protocol: "postgres",
          secret: "PROD_DB",
          howToRequest: null,
        },
      ],
      applied: null,
    };
    const sandbox = sandboxOf("awake", false, {
      phase: "ready",
      routes: [{ route: "route-1", state: "ready", code: null }],
    });
    renderSecrets(sandbox);

    const secrets = screen.getByTestId("sandbox-card-secrets");
    expect(secrets.className).not.toContain("border-t");
    expect(screen.getByTestId("sandbox-card-grants")).toBeTruthy();
    expect(screen.getByTestId("sandbox-card-secrets-readiness")).toBeTruthy();
    expect(screen.getByTestId("sandbox-card-stand-in")).toBeTruthy();
    expect(screen.getByTestId("sandbox-card-egress-events")).toBeTruthy();
  });
});
