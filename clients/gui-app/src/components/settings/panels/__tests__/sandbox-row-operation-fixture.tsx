/* oxlint-disable react/only-export-components -- a test module, which fast refresh never loads */
/**
 * The sandbox row operation suites' mocks, per-test reset and helpers. Import
 * it before anything it mocks.
 */
import { useStoppedSandboxSendReceiptStore } from "@/stores/sandboxes/stopped-sandbox-send-receipt-store";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { create } from "zustand";
import type { HostSandboxState } from "@traycer/protocol/host/host-status";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { SandboxLifecycleVerbFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { SandboxActivityGroup } from "@/components/hosts/sandbox-activity";
import { DrawnSandboxRow } from "@/components/settings/panels/__tests__/drawn-sandbox-row-actions-fixture";
import { SandboxRowActions } from "@/components/settings/panels/sandbox-row-actions";
import {
  createFakeSandboxBinding,
  type FakeSandboxBinding,
} from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { useSandboxList } from "@/hooks/sandboxes/use-sandbox-list-query";
import { useSampledNow } from "@/lib/relative-time";
import type {
  SandboxPageConfiguration,
  SandboxSessionReport,
} from "@/lib/sandboxes/sandbox-row-lines";
import type {
  HostBusyBreakdownV2,
  HostStatusSessions,
} from "@traycer/protocol/host/status/contracts";
import type { SandboxRowVerb } from "@/hooks/sandboxes/use-sandbox-operation";
import { useAuthStore } from "@/stores/auth/auth-store";
import { clearSandboxPageRequest } from "@/stores/sandboxes/sandbox-page-request-store";
import { resetSandboxesPage } from "@/stores/sandboxes/sandboxes-page-store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { systemTabModalApiFixture } from "@/stores/tabs/__tests__/system-tab-modal-api-fixture";
import { createSandboxRowFactsStore } from "@/stores/sandboxes/sandbox-row-facts-store";
import { AUTHENTICATED_USER_FIXTURE_ID } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { resetHostDirectoryRows } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import {
  SandboxBillingRuntime,
  type SandboxBillingEnvironmentAnswer,
} from "@/hooks/sandboxes/__tests__/sandbox-billing-runtime-fixture";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { createFakeRunnerHost } from "../../../../../__tests__/create-fake-runner-host";
import { dropLibraryStylesheets } from "@/__tests__/drop-library-stylesheets";
import { HostRuntimeContext } from "@/lib/host";

export interface NamedHostStatus {
  readonly busySessionCount: number;
  readonly sessions: HostStatusSessions;
  readonly busyBreakdown: HostBusyBreakdownV2;
}

const mocks = vi.hoisted(() => ({
  binding: null as FakeSandboxBinding | null,
  entry: null as RemoteHostDirectoryEntry | null,
  configuration: { kind: "personal" } as SandboxPageConfiguration | null,
  environmentRole: "admin" as "admin" | "editor" | "viewer" | null,
  environmentListLoading: false,
  environmentListFailed: false,
  /** What the list passes for a viewer who can add the credits a row uses. */
  offersAddCredits: false,
  openLink: vi.fn(),
  report: { kind: "unknown" } as SandboxSessionReport,
  /** `host.status` as a named host answers it; `null` keeps the real client. */
  hostStatus: null as ((hostId: string) => Promise<NamedHostStatus>) | null,
}));
export { mocks };
/**
 * Whether the rows are mounted, as none is while Settings is closed, whether
 * they are drawn, as one on another page is not, and what they publish for the
 * list around them.
 */
export const useRowDrawingStore = create(() => ({
  mounted: true,
  drawn: true,
  facts: createSandboxRowFactsStore(),
}));
const environmentListClientHosts: number[] = [];
export let billingBinding: HostRuntimeBinding<HostRpcRegistry> | null = null;
vi.mock("@/lib/host/fleet-refresh", () => ({ requestFleetRefresh: vi.fn() }));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
  useHostDirectoryEntryForHostId: () => null,
}));
vi.mock("@/lib/auth-error-toast", () => ({ toastFromAuthError: vi.fn() }));
vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => mocks.openLink }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: vi.fn() }),
}));
vi.mock("@/hooks/host/use-composer-surface-host-pin", () => ({
  useComposerSurfaceHostKey: () => "landing:row-operation",
}));
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ close: vi.fn() }),
}));
vi.mock("@/components/composer/use-staged-sandbox-send", () => ({
  useStagedSandboxRunner: () => vi.fn(),
  startStagedTerminal: vi.fn(),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-session-report", () => ({
  useSandboxSessionReport: () => ({
    report: mocks.report,
    failed: false,
  }),
  useSandboxRowSessionReport: () => ({
    report: mocks.report,
    failed: false,
    resumePending: false,
  }),
}));
vi.mock("@/lib/host/binding-host-client", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/host/binding-host-client")>();
  return {
    ...actual,
    resolveNamedHostClient: (
      ...args: Parameters<typeof actual.resolveNamedHostClient>
    ) => {
      const hostStatus = mocks.hostStatus;
      return hostStatus === null
        ? actual.resolveNamedHostClient(...args)
        : { request: () => hostStatus(args[1]) };
    },
  };
});
vi.mock("@/components/host/host-restart-sessions", () => ({
  KnownHostSessionsList: () => null,
}));
vi.mock(
  "@/hooks/sandboxes/use-sandbox-configurations",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/sandboxes/use-sandbox-configurations")
      >();
    return {
      ...actual,
      useSandboxConfigurations: () => ({
        configurations:
          mocks.configuration === null
            ? [{ kind: "personal" as const }]
            : [{ kind: "personal" as const }, mocks.configuration],
        teamEnvironmentIds: new Set(
          mocks.configuration?.kind === "team" &&
            mocks.configuration.environmentId !== null
            ? [mocks.configuration.environmentId]
            : [],
        ),
        complete: true,
        personalEnvironmentId:
          mocks.configuration?.kind === "personal" ? "env-personal" : null,
      }),
      useSandboxWakeString: () => null,
    };
  },
);
vi.mock("@/hooks/sandboxes/use-sandbox-costs-query", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/sandboxes/use-sandbox-costs-query")
    >();
  return {
    ...actual,
    useSandboxCosts: () => ({ data: undefined }),
  };
});
vi.mock("@/hooks/auth/use-auth-user-query", () => ({
  useAuthUser: () => ({ data: null }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-catalogue-query", () => ({
  useSandboxCatalogue: () => ({ data: undefined }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-runway-warning", () => ({
  useSandboxRunwayWarning: () => ({ kind: "none" }),
}));
vi.mock("@/hooks/sandboxes/use-refresh-sandbox-costs", () => ({
  useRefreshSandboxCosts: () => undefined,
  useSandboxCostsObserver: () => undefined,
}));
vi.mock("@/hooks/sandboxes/use-sandbox-egress-events", () => ({
  useSandboxEgressEvents: () => [],
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostSupportsMethod: () => false,
  useHostMethodSupport: () => false,
}));
vi.mock("@/hooks/sandboxes/use-sandbox-grants-query", () => ({
  useSandboxGrants: () => ({ data: undefined }),
}));
vi.mock(
  "@/hooks/sandboxes/use-sandbox-repair-guest-configuration-mutation",
  () => ({
    useSandboxRepairGuestConfiguration: () => ({
      isPending: false,
      mutate: vi.fn(),
    }),
    useSandboxRepairGuestConfigurationOnHost: () => ({
      isPending: false,
      mutate: vi.fn(),
    }),
    useSandboxRepairGuestSetupOnHost: () => ({
      isPending: false,
      mutate: vi.fn(),
    }),
    useSandboxRetryApplyingSupported: () => false,
    useSandboxGuestSetupRepairSupported: () => false,
    useSandboxSettingsOperation: () => null,
  }),
);
vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", () => ({
  useTabHostId: () => "host-sbx-1",
}));
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => mocks.entry,
}));

beforeEach(() => {
  dropLibraryStylesheets();
  environmentListClientHosts.length = 0;
  billingBinding = null;
  mocks.binding = createFakeSandboxBinding();
  mocks.entry = null;
  useRowDrawingStore.setState({
    mounted: true,
    drawn: true,
    facts: createSandboxRowFactsStore(),
  });
  useStoppedSandboxSendReceiptStore.setState({ receipts: {}, strips: {} });
  resetSandboxesPage();
  mocks.configuration = { kind: "personal" };
  mocks.environmentRole = "admin";
  mocks.environmentListLoading = false;
  mocks.environmentListFailed = false;
  setSystemTabModalApi(systemTabModalApiFixture(() => undefined));
  mocks.offersAddCredits = false;
  // Each test's query client numbers its records from the start again.
  resetSandboxesPage();
  mocks.openLink.mockReset();
  mocks.report = { kind: "unknown" };
  mocks.hostStatus = null;
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId: "u1", userName: "Ada", email: "ada@example.test" },
    contextMetadata: { userId: "u1", username: "ada" },
  });
});
afterEach(() => {
  cleanup();
  resetHostDirectoryRows();
  environmentListClientHosts.length = 0;
  clearSandboxPageRequest();
  setSystemTabModalApi(null);
  useAuthStore.setState({
    status: "signed-out",
    contextMetadata: null,
    profile: null,
  });
});

interface VerbCase {
  readonly verb: SandboxRowVerb;
  readonly label: string;
  readonly pending: string;
  readonly reference: string;
  readonly initial: HostSandboxState;
  readonly reached: HostSandboxState;
}
export const SUSPEND_CASE: VerbCase = {
  verb: "suspend",
  label: "Suspend",
  pending: "Suspending…",
  reference: "SBX-0601",
  initial: "awake",
  reached: "suspended",
};
export const CASES: readonly VerbCase[] = [
  {
    verb: "start",
    label: "Start",
    pending: "Starting…",
    reference: "SBX-0508",
    initial: "stopped",
    reached: "awake",
  },
  {
    verb: "resume",
    label: "Resume",
    pending: "Resuming…",
    reference: "SBX-0507",
    initial: "suspended",
    reached: "awake",
  },
  SUSPEND_CASE,
  {
    verb: "stop",
    label: "Stop",
    pending: "Stopping…",
    reference: "SBX-0701",
    initial: "awake",
    reached: "stopped",
  },
  {
    verb: "destroy",
    label: "Destroy",
    pending: "Destroying…",
    reference: "SBX-0801",
    initial: "awake",
    reached: "destroyed",
  },
];
const stopCase = CASES.find((entry) => entry.verb === "stop");
if (stopCase === undefined) throw new Error("Expected the Stop case");
export const STOP_CASE: VerbCase = stopCase;
export const FROZEN_DESTROY_CASE: VerbCase = {
  verb: "destroy",
  label: "Destroy",
  pending: "Destroying…",
  reference: "SBX-0801",
  initial: "suspended",
  reached: "destroyed",
};

export const LISTED_UNDER: SandboxPageConfiguration = { kind: "personal" };

function Rows(): ReactNode {
  const list = useSandboxList();
  const now = useSampledNow();
  const facts = useRowDrawingStore((state) => state.facts);
  const drawn = useRowDrawingStore((state) => state.drawn);
  const mounted = useRowDrawingStore((state) => state.mounted);
  if (!mounted) return null;
  return list.data?.sandboxes.map((summary) => {
    const row = {
      pod: null,
      summary,
      configuration: LISTED_UNDER,
      credits: mocks.configuration,
      payerLost: false,
      unreachable: false,
      frozenOffersAddCredits: mocks.offersAddCredits,
      now,
      settingsFailed: false,
    };
    return (
      <section key={summary.id} aria-label={summary.displayName}>
        <SandboxRowActions {...row} listFailed={list.isError} facts={facts}>
          {(use) => (drawn ? <DrawnSandboxRow {...row} use={use} /> : null)}
        </SandboxRowActions>
      </section>
    );
  });
}

function billingEnvironmentAnswer(): SandboxBillingEnvironmentAnswer {
  if (mocks.environmentListLoading) return { kind: "loading" };
  if (mocks.environmentListFailed) return { kind: "failed" };
  if (mocks.environmentRole === null) return { kind: "loading" };
  return { kind: "ready", role: mocks.environmentRole };
}

export async function renderWithRunnerHost(
  children: ReactNode,
  client: QueryClient,
) {
  // A press is made on the sign-in current when it is pressed, and ends once
  // another begins: the runtime's service must have signed the user in first.
  await waitFor(() =>
    expect(billingBinding?.auth.chosenSignIn().userId).toBe(
      AUTHENTICATED_USER_FIXTURE_ID,
    ),
  );
  const binding = billingBinding;
  if (binding === null) {
    throw new Error("The billing runtime binding was not prepared");
  }
  return render(
    <RunnerHostProvider runnerHost={createFakeRunnerHost({})}>
      <HostRuntimeContext.Provider value={binding}>
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      </HostRuntimeContext.Provider>
    </RunnerHostProvider>,
  );
}

/** The last operation's failure, as the sandbox's own page tells it. */
export async function failureOnPage(
  summary: SandboxSummary,
  client: QueryClient,
): Promise<HTMLElement> {
  await renderWithRunnerHost(
    <SandboxActivityGroup summary={summary} />,
    client,
  );
  return screen.getByTestId("sandbox-activity-operation-failure");
}

export function setup(
  testCase: VerbCase,
  overrides: Partial<SandboxSummary> | null,
) {
  const binding = mocks.binding;
  if (binding === null) throw new Error("Expected the signed-in binding");
  if (mocks.configuration?.kind === "team") {
    binding.auth.getTeamEnvironment.mockResolvedValue({
      kind: "ok",
      environmentId: mocks.configuration.environmentId ?? "env-acme",
    });
  }
  const answer = Promise.withResolvers<SandboxLifecycleVerbFetchResult>();
  binding.auth.runSandboxVerb.mockReturnValue(answer.promise);
  binding.auth.destroySandbox.mockReturnValue(answer.promise);
  let environmentId: string | null = null;
  if (mocks.configuration?.kind === "personal") {
    environmentId = "env-personal";
  } else if (mocks.configuration?.kind === "team") {
    environmentId = mocks.configuration.environmentId;
  }
  const main = sandboxSummaryFixture({
    id: "sbx-build",
    displayName: "build-box",
    state: testCase.initial,
    environmentId,
    ...(overrides ?? {}),
  });
  const other = sandboxSummaryFixture({
    id: "sbx-other",
    displayName: "other-box",
    hostId: "host-other",
  });
  binding.auth.listSandboxes.mockResolvedValue({
    kind: "ok",
    response: { sandboxes: [main, other] },
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <SandboxBillingRuntime
      answer={billingEnvironmentAnswer()}
      hostId="billing-host"
      environmentId={
        mocks.configuration?.kind === "team"
          ? (mocks.configuration.environmentId ?? "env-acme")
          : "env-acme"
      }
      queryClient={client}
      onBinding={(runtimeBinding: HostRuntimeBinding<HostRpcRegistry>) => {
        billingBinding = runtimeBinding;
        const fakeBinding = mocks.binding;
        if (fakeBinding === null) {
          throw new Error("the fake AuthService answers were not prepared");
        }
        vi.spyOn(runtimeBinding.auth, "getTeamEnvironment").mockImplementation(
          (teamId) => fakeBinding.auth.getTeamEnvironment(teamId),
        );
        vi.spyOn(runtimeBinding.auth, "listSandboxes").mockImplementation(() =>
          fakeBinding.auth.listSandboxes(),
        );
        vi.spyOn(runtimeBinding.auth, "runSandboxVerb").mockImplementation(
          (...args) => fakeBinding.auth.runSandboxVerb(...args),
        );
        vi.spyOn(runtimeBinding.auth, "destroySandbox").mockImplementation(
          (...args) => fakeBinding.auth.destroySandbox(...args),
        );
        vi.spyOn(
          runtimeBinding.auth,
          "supportsCapacityWait",
        ).mockImplementation(() => fakeBinding.auth.supportsCapacityWait());
        vi.spyOn(runtimeBinding.auth, "cancelSandboxWake").mockImplementation(
          (sandboxId, operationId) =>
            fakeBinding.auth.cancelSandboxWake(sandboxId, operationId),
        );
      }}
      onEnvironmentListRead={() => {
        environmentListClientHosts.push(1);
      }}
    >
      <Rows />
    </SandboxBillingRuntime>,
  );
  return { answer, binding, client, main, other };
}

export async function waitForEnvironmentList(
  client: QueryClient,
  result: "success" | "error" | null,
): Promise<void> {
  await waitFor(
    () => {
      expect(environmentListClientHosts.length).toBeGreaterThan(0);
      if (result !== null) {
        expect(
          client
            .getQueryCache()
            .getAll()
            .some(
              (query) =>
                query.queryKey.includes("environment.list") &&
                query.state.status === result,
            ),
        ).toBe(true);
      }
    },
    {
      onTimeout: (error) => {
        const queries = client
          .getQueryCache()
          .getAll()
          .map((query) => {
            const data = query.state.data;
            const kind =
              typeof data === "object" && data !== null && "kind" in data
                ? data.kind
                : undefined;
            return {
              queryKey: query.queryKey.map((part) =>
                typeof part === "object" && part !== null
                  ? Object.keys(part)
                  : part,
              ),
              status: query.state.status,
              fetchStatus: query.state.fetchStatus,
              kind,
            };
          });
        error.message += `\nQuery state: ${JSON.stringify({ queries, environmentListClientHosts })}`;
        return error;
      },
    },
  );
}

/** The row's one control, its "⋯". */
export function menuButton(row: HTMLElement): HTMLElement {
  return within(row).getByRole("button", { name: /^Actions for / });
}

/** Opens one row's menu, where another view may draw the same sandbox. */
export async function openMenuIn(row: HTMLElement): Promise<HTMLElement> {
  await userEvent.click(menuButton(row));
  return screen.findByRole("menu");
}

export async function chooseInRow(
  row: HTMLElement,
  item: string,
): Promise<void> {
  const menu = await openMenuIn(row);
  await userEvent.click(within(menu).getByRole("menuitem", { name: item }));
}

/** The row's two status lines, the second `null` where there is none. */
export function statusLines(
  row: HTMLElement,
): readonly [string | null, string | null] {
  return [
    within(row).getByTestId("sandboxes-row-state").textContent,
    within(row).queryByTestId("sandboxes-row-next")?.textContent ?? null,
  ];
}

export async function press(testCase: VerbCase): Promise<HTMLElement> {
  const row = await screen.findByRole("region", { name: "build-box" });
  await pressIn(row, testCase);
  return row;
}

/** Presses the case's action from the "⋯" in `row`, through its confirmation. */
export async function pressIn(
  row: HTMLElement,
  testCase: VerbCase,
): Promise<void> {
  await chooseInRow(row, testCase.label);
  if (
    testCase.verb === "suspend" ||
    testCase.verb === "stop" ||
    testCase.verb === "destroy"
  ) {
    const dialog = screen.getByRole("dialog");
    if (testCase.verb === "destroy") {
      await userEvent.type(
        within(dialog).getByRole("textbox", {
          name: "Type the name to confirm",
        }),
        "build-box",
      );
    }
    await userEvent.click(
      within(dialog).getByRole("button", { name: testCase.label }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  }
}
