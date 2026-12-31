import { setMobileApp } from "@/lib/mobile-app";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ReactNode } from "react";
import { expect, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  POOL_HOST_ID,
  poolHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import {
  createHostRpcTierPlan,
  NO_SERVING_PEER_DECISION,
} from "@traycer-clients/shared/host-client/host-rpc-routing";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  HostRpcError,
  type RequestOfMethod,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { TooltipProvider } from "@/components/ui/tooltip";
import { UsageSummaryPanel } from "@/components/usage-analytics/usage-summary-panel";
import {
  ENVIRONMENTS,
  PERSONAL_ID,
  hostBucket,
  response,
} from "@/components/usage-analytics/__tests__/usage-summary-fixtures";
import { lastNCalendarDays } from "@/lib/usage-analytics/day-window";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { useAuthStore } from "@/stores/auth/auth-store";
import { buildUsageOwnerOptions } from "@/lib/usage-analytics/usage-owner-scope";
import { type UsageOwnerControl } from "@/hooks/usage-analytics/use-usage-owner-control";
import { type SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { sandboxUsageAnswer } from "@/components/usage-analytics/__tests__/sandbox-usage-answers";
import userEvent from "@testing-library/user-event";

type ModelUsageResponse = ResponseOfMethod<
  HostRpcRegistry,
  "host.usage.summary"
>;
export type SandboxRequest = RequestOfMethod<
  HostRpcRegistry,
  "host.usage.sandboxSummary"
>;
export type SandboxResponse = ResponseOfMethod<
  HostRpcRegistry,
  "host.usage.sandboxSummary"
>;

/** The account's first page of these rows, as the server answers it. */
export function accountAnswer(
  report: Pick<SandboxResponse, "coverage" | "sandboxes">,
): SandboxResponse {
  return sandboxUsageAnswer(
    { page: { limit: 10, cursor: null, sortBy: "charge" }, sandboxId: null },
    { window: { fromAtMs: 0, toAtMs: 1 }, ...report },
  );
}

export function destroyedSandboxReport(amountMc: number): SandboxResponse {
  return accountAnswer({
    coverage: "complete",
    sandboxes: [
      {
        sandboxId: "destroyed-sandbox",
        settledAmountMc: amountMc,
        awakeMinutes: 35,
        suspendedMinutes: 8,
        label: null,
        lifetimeAwakeMinutes: 900,
        days: [],
      },
    ],
  });
}

type ResourceRequest = RequestOfMethod<
  HostRpcRegistry,
  "host.usage.sandboxResources"
>;
type ResourceResponse = ResponseOfMethod<
  HostRpcRegistry,
  "host.usage.sandboxResources"
>;
/**
 * One sandbox's read of the account report: each of its rows carries its whole
 * charge on the window's last day, unless the report already gives it days.
 */
export function sandboxDailyAnswer(
  request: SandboxRequest,
  report: SandboxResponse,
): SandboxResponse {
  const days = lastNCalendarDays(
    request.windowDays,
    request.timezone,
    report.window.toAtMs - 1,
  );
  const lastDay = days[days.length - 1];
  return sandboxUsageAnswer(request, {
    window: report.window,
    coverage: report.coverage,
    sandboxes: report.sandboxes.map((row) => {
      const amountMc = row.settledAmountMc;
      if (row.days.length > 0 || amountMc === null || amountMc === 0)
        return row;
      return {
        ...row,
        days: [{ date: lastDay, settledAmountMc: amountMc }],
      };
    }),
  });
}

const emptyResource = { avg: [], peak: [], sandboxes: [] };
export const resourceAnswer: ResourceResponse = {
  coverage: "complete",
  grain: "hour",
  at: [],
  settledThroughMs: 0,
  asleep: [],
  running: [],
  cpuUsed: emptyResource,
  cpuGiven: emptyResource,
  memoryUsed: emptyResource,
  memoryGiven: emptyResource,
  diskUsed: emptyResource,
  diskGiven: emptyResource,
  keptAsleep: emptyResource,
  diskRead: emptyResource,
  diskWrite: emptyResource,
  diskActivityMeasured: false,
  sandboxes: [],
};
const PICKER_OWNER_CONTROL: UsageOwnerControl = {
  kind: "picker",
  options: buildUsageOwnerOptions(ENVIRONMENTS, false),
  defaultOwner: { kind: "environment", environmentId: PERSONAL_ID },
};

interface SandboxPanelFixture {
  resourceRequests: ResourceRequest[];
  resourceReply: (request: ResourceRequest) => ResourceResponse;
  staleTime: number;
  currentHostId: string;
  initialSandboxFailure: HostRpcError | null;
  initialSandboxReply: SandboxResponse | null;
  accountSandboxListError: boolean;
  accountSandboxRows: SandboxSummary[];
  target: "computer" | "pool";
  ownerControl: UsageOwnerControl;
}

function initialFixture(): SandboxPanelFixture {
  return {
    resourceRequests: [],
    resourceReply: () => resourceAnswer,
    staleTime: 0,
    currentHostId: mockLocalHostEntry.hostId,
    initialSandboxFailure: null,
    initialSandboxReply: null,
    accountSandboxListError: false,
    accountSandboxRows: [
      sandboxSummaryFixture({ id: "sandbox-a", displayName: "Alpha" }),
      sandboxSummaryFixture({ id: "sandbox-b", displayName: "Beta" }),
    ],
    target: "computer",
    ownerControl: PICKER_OWNER_CONTROL,
  };
}

/** What a test sets before it renders; every test starts from the same one. */
export const fixture = initialFixture();

/** For each file's `beforeEach`. */
export function resetSandboxPanelFixture(): void {
  Object.assign(fixture, initialFixture());
  // The resources read runs only in a focused window.
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  resetNegotiatedManifests();
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-fixture-1", username: "viewer-a" },
  });
}

/** For each file's `afterEach`. */
export function cleanUpSandboxPanel(): void {
  setMobileApp(false);
  vi.restoreAllMocks();
  cleanup();
  resetNegotiatedManifests();
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
}

function requiredPoolEntry() {
  const entry = poolHostDirectoryEntry("wss://pool.test/rpc");
  if (entry === null) throw new Error("pool fixture must build");
  return entry;
}

const poolEntry = requiredPoolEntry();

interface RenderedPanel {
  readonly sandboxRequests: SandboxRequest[];
  readonly spine: HostClient<HostRpcRegistry>;
  readonly messenger: MockHostMessenger<HostRpcRegistry>;
  readonly queryClient: QueryClient;
  readonly setModelReply: (
    reply: () => ModelUsageResponse | Promise<ModelUsageResponse>,
  ) => void;
  readonly setSandboxReply: (
    reply: (
      request: SandboxRequest,
    ) => SandboxResponse | Promise<SandboxResponse>,
  ) => void;
}

export function renderPanel(plane: "local-only" | null): RenderedPanel {
  const sandboxRequests: SandboxRequest[] = [];
  const targetEntry =
    fixture.target === "pool" ? poolEntry : mockLocalHostEntry;
  let modelReply: () => ModelUsageResponse | Promise<ModelUsageResponse> = () =>
    response({
      servedBy: plane === null ? "cloud" : "local",
      hostBuckets: [hostBucket("host-a", 3), hostBucket("host-b", 1)],
    });
  const defaultReport = accountAnswer({
    coverage: "complete",
    sandboxes: [
      {
        sandboxId: "sandbox-a",
        settledAmountMc: 1250,
        awakeMinutes: 35,
        suspendedMinutes: 8,
        label: null,
        lifetimeAwakeMinutes: 900,
        days: [],
      },
    ],
  });
  let sandboxReply: (
    request: SandboxRequest,
  ) => SandboxResponse | Promise<SandboxResponse> = (request) => {
    const report = fixture.initialSandboxReply ?? defaultReport;
    return request.page === null && request.sandboxId !== null
      ? sandboxDailyAnswer(request, report)
      : report;
  };
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "request-1",
    handlers: {
      "host.usage.summary": () => modelReply(),
      "host.usage.sandboxResources": (request) => {
        fixture.resourceRequests.push(request);
        return fixture.resourceReply(request);
      },
      "host.usage.sandboxSummary": (request) => {
        sandboxRequests.push(request);
        if (fixture.initialSandboxFailure !== null)
          return Promise.reject(fixture.initialSandboxFailure);
        return sandboxReply(request);
      },
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (hostId) => {
      if (hostId === mockLocalHostEntry.hostId) return mockLocalHostEntry;
      return hostId === POOL_HOST_ID ? poolEntry : null;
    },
    ...(fixture.target === "pool"
      ? {
          routing: {
            plan: createHostRpcTierPlan(poolEntry),
            selectedHostId: () => null,
            serving: () => NO_SERVING_PEER_DECISION,
          },
        }
      : {}),
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  const client = spine.createRequester(targetEntry);
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: fixture.staleTime },
      mutations: { retry: false },
    },
  });
  const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>{props.children}</TooltipProvider>
    </QueryClientProvider>
  );
  render(
    <UsageSummaryPanel
      client={client}
      hostNames={new Map()}
      currentHostId={fixture.currentHostId}
      plane={plane}
      ownerControl={fixture.ownerControl}
    />,
    { wrapper },
  );
  return {
    sandboxRequests,
    spine,
    messenger,
    queryClient,
    setModelReply: (reply) => {
      modelReply = reply;
    },
    setSandboxReply: (reply) => {
      sandboxReply = reply;
    },
  };
}

export async function openPane(name: "Models" | "Sandboxes"): Promise<void> {
  await userEvent.click(screen.getByRole("tab", { name }));
}

/** The panel with its Sandboxes pane open, which is what starts its reads. */
export async function renderSandboxes(): Promise<RenderedPanel> {
  const panel = renderPanel(null);
  await openPane("Sandboxes");
  return panel;
}

/** The "Charged" figure, or `null` where none is drawn. */
export function chargesTotal(): string | null {
  return screen.queryByTestId("usage-sandboxes-charged")?.textContent ?? null;
}

export async function findChargesTotal(amount: string): Promise<void> {
  await waitFor(() => expect(chargesTotal()).toBe(amount));
}

/** The whole Sandboxes report: its figures, status lines and cards. */
export function chargesSection(): HTMLElement {
  const report = screen.getByTestId("usage-sandboxes-figures").parentElement;
  if (report === null) throw new Error("missing sandbox summary");
  return report;
}

export const SELECT_PROMPT =
  "Select a sandbox to see its CPU, memory and disk.";
