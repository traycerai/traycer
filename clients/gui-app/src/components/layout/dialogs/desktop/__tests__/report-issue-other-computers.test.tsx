import { useEffect, useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import type {
  DesktopSupportBridge,
  DesktopSupportFreezeEvidenceResult,
} from "@/lib/windows/types";
import { ReportIssueDialogHost } from "@/components/layout/dialogs/report-issue-dialog-host";
import { installAuthValidationFetch } from "../../../../../../__tests__/test-browser-apis";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  MockHostMessenger,
  type MockHandlerMap,
} from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { remoteEntry as routingRemoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import type {
  RemoteHostDirectoryEntry,
  RemoteHostFetchOutcome,
  RemoteHostFetcher,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import type { ExternalSession } from "@/lib/auth/auth-service";
import { HostRuntimeProvider, type MessengerFactory } from "@/lib/host";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import {
  getHostBindingSnapshot,
  subscribeHostBindingSnapshot,
} from "@/lib/host/runtime";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  REPORT_OTHER_HOST_LOG_READ_TIMEOUT_MS,
  REPORT_OTHER_HOST_LOGS_HOLD_MS,
} from "@/hooks/support/use-support-other-host-logs";
import {
  REPORT_OTHER_HOST_LOG_TAIL_LINES,
  REPORT_OTHER_HOST_VERSION_MAX_CHARS,
} from "@traycer-clients/shared/support/image-attachment-guards";
import {
  baseSnapshot,
  bugIntentField,
  createRunnerHost,
  createSupportBridgeHarness,
  lastSubmittedForm,
  openManualReport,
  renderReportIssueDialog,
  resetStores,
  switchState,
  type SupportBridgeHarness,
} from "./report-issue-dialog-fixture";

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    message: vi.fn(),
  },
}));

const OTHER_COMPUTER_HOST_ID = "other-mac";
const OTHER_COMPUTER_NAME = `label-${OTHER_COMPUTER_HOST_ID}`;
const OTHER_COMPUTER_B_HOST_ID = "other-mac-b";
const OTHER_COMPUTER_B_NAME = `label-${OTHER_COMPUTER_B_HOST_ID}`;
const OTHER_COMPUTER_LOG_SWITCH = "Include Recent logs from other computers";

type OtherComputerTailHandler = NonNullable<
  MockHandlerMap<HostRpcRegistry>["diagnostics.logs.tail"]
>;

const disposeComputerFixtures: Array<() => void> = [];

function remoteEntry(
  hostId: string,
  sandbox: Parameters<typeof routingRemoteEntry>[1],
) {
  const entry = routingRemoteEntry(hostId, sandbox);
  return {
    ...entry,
    version: "2.0.0",
    remoteStatus: { ...entry.remoteStatus, appVersion: "2.0.0" },
  };
}

type ComputerRunnerHost = MockRunnerHost & {
  support: DesktopSupportBridge;
};

function createComputerRunnerHost(
  harness: SupportBridgeHarness,
): ComputerRunnerHost {
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "http://localhost:5005",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: false,
    traycerCli: undefined,
  });
  const bridged = createRunnerHost(harness);
  return Object.assign(runnerHost, {
    support: bridged.support,
    openExternalLink: (url: string) => bridged.openExternalLink(url),
  });
}

function hostTail(lines: readonly string[]): OtherComputerTailHandler {
  return () => ({
    status: "available" as const,
    target: "host" as const,
    path: "/tmp/other-host.log",
    lines: [...lines],
    truncated: false,
  });
}

interface MountedComputerDialog {
  readonly messenger: MockHostMessenger<HostRpcRegistry>;
}

interface HeldSignInStorageProbe {
  readonly release: () => void;
}

function holdSignInStorageProbe(
  runnerHost: ComputerRunnerHost,
): HeldSignInStorageProbe {
  let releaseProbe: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    releaseProbe = resolve;
  });
  runnerHost.tokenStore.getSignInStorageLow = () => gate.then(() => false);
  return { release: releaseProbe };
}

function signedInSessionFor(userId: string, token: string): ExternalSession {
  const now = new Date("2026-07-30T10:00:00.000Z");
  return {
    status: "signed-in",
    token,
    profile: {
      userId,
      userName: `${userId} display`,
      email: `${userId}@example.com`,
      avatarUrl: null,
    },
    user: {
      user: {
        id: userId,
        name: `${userId} display`,
        providerId: `gh-${userId}`,
        providerHandle: userId,
        providerType: "GITHUB",
        email: `${userId}@example.com`,
        avatarUrl: null,
        activatedAt: null,
        createdAt: now,
        updatedAt: now,
        lastSeenAt: null,
        privacyMode: false,
        isLearningEnabled: true,
      },
      userSubscription: {
        id: `sub-${userId}`,
        userID: userId,
        orgID: null,
        teamID: null,
        customerId: `cus-${userId}`,
        createdAt: now,
        updatedAt: now,
        subscriptionExpiry: null,
        trialEndsAt: null,
        subscriptionStatus: "FREE",
        hasPaymentMethod: false,
        isInTrial: false,
        rechargeRateSeconds: 0,
      },
      teamSubscriptions: [],
      payAsYouGoUsage: { allowPayAsYouGo: false },
      environments: { personal: null, teams: [] },
      actingAs: null,
    },
  };
}

function installNegotiatedUser(userId: string): void {
  const at = "2024-01-01T00:00:00.000Z";
  const stub = (input: unknown): Promise<Response> => {
    const url = typeof input === "string" ? input : String(input);
    if (!url.endsWith("/api/v3/user/negotiated")) {
      return Promise.reject(new Error(`fetch disabled in tests for ${url}`));
    }
    return Promise.resolve(
      new Response(
        JSON.stringify({
          user: {
            id: userId,
            name: `${userId} display`,
            providerId: `gh-${userId}`,
            providerHandle: userId,
            providerType: "GITHUB",
            email: `${userId}@example.com`,
            avatarUrl: null,
            activatedAt: null,
            createdAt: at,
            updatedAt: at,
            lastSeenAt: null,
            privacyMode: false,
            isLearningEnabled: true,
          },
          userSubscription: {
            id: `sub-${userId}`,
            userID: userId,
            orgID: null,
            teamID: null,
            customerId: `cus-${userId}`,
            createdAt: at,
            updatedAt: at,
            subscriptionExpiry: null,
            trialEndsAt: null,
            subscriptionStatus: "FREE",
            hasPaymentMethod: false,
            isInTrial: false,
            rechargeRateSeconds: 0,
          },
          teamSubscriptions: [],
          payAsYouGoUsage: { allowPayAsYouGo: false },
        }),
        {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "x-traycer-user-record-version": "2.0",
          },
        },
      ),
    );
  };
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    writable: true,
    value: stub,
  });
}

function computerHostRuntime(
  messengerFactory: MessengerFactory<HostRpcRegistry>,
  remoteFetcher: RemoteHostFetcher,
): ReactNode {
  return (
    <HostRuntimeProvider
      registry={hostRpcRegistry}
      messengerFactory={messengerFactory}
      invalidator={null}
      requestId={null}
      remoteFetcher={remoteFetcher}
      fallback={null}
    >
      {null}
    </HostRuntimeProvider>
  );
}

async function signInComputerUser(
  runnerHost: ComputerRunnerHost,
): Promise<void> {
  await runnerHost.tokenStore.signIn(
    { token: "user-token", refreshToken: "user-token-refresh" },
    { id: "user-1", email: "test@example.com", name: "Test User" },
  );
}

function renderDialogWithHostRuntime(args: {
  readonly runnerHost: ComputerRunnerHost;
  readonly tail: OtherComputerTailHandler;
  readonly hostRuntime: (
    messengerFactory: MessengerFactory<HostRpcRegistry>,
  ) => ReactNode;
}): MountedComputerDialog {
  const restoreFetch = installAuthValidationFetch();
  disposeComputerFixtures.push(restoreFetch);
  let requestSerial = 0;
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => {
      requestSerial += 1;
      return `other-computer-${requestSerial}`;
    },
    handlers: { "diagnostics.logs.tail": args.tail },
  });
  const messengerFactory: MessengerFactory<HostRpcRegistry> = () => messenger;
  const rootRoute = createRootRoute({
    component: () => (
      <RunnerHostProvider runnerHost={args.runnerHost}>
        <ReportIssueDialogHost />
        {args.hostRuntime(messengerFactory)}
      </RunnerHostProvider>
    ),
  });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => null,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { messenger };
}

async function openComputerDialog(args: {
  readonly runnerHost: ComputerRunnerHost;
  readonly tail: OtherComputerTailHandler;
  readonly remoteFetcher: RemoteHostFetcher;
}): Promise<MountedComputerDialog> {
  await signInComputerUser(args.runnerHost);
  return renderDialogWithHostRuntime({
    runnerHost: args.runnerHost,
    tail: args.tail,
    hostRuntime: (messengerFactory) =>
      computerHostRuntime(messengerFactory, args.remoteFetcher),
  });
}

function openSignedOutComputerDialog(args: {
  readonly runnerHost: ComputerRunnerHost;
  readonly tail: OtherComputerTailHandler;
  readonly remoteFetcher: RemoteHostFetcher;
}): MountedComputerDialog {
  return renderDialogWithHostRuntime({
    runnerHost: args.runnerHost,
    tail: args.tail,
    hostRuntime: (messengerFactory) =>
      computerHostRuntime(messengerFactory, args.remoteFetcher),
  });
}

type PublishedBinding = HostRuntimeBinding<HostRpcRegistry>;

function whenHostBinding(
  predicate: (binding: PublishedBinding | null) => boolean,
): Promise<PublishedBinding | null> {
  return new Promise((resolve) => {
    let settled = false;
    let unsubscribe = (): void => undefined;
    const finish = (binding: PublishedBinding | null): void => {
      if (settled || !predicate(binding)) {
        return;
      }
      settled = true;
      unsubscribe();
      resolve(binding);
    };
    unsubscribe = subscribeHostBindingSnapshot(() => {
      finish(getHostBindingSnapshot());
    });
    finish(getHostBindingSnapshot());
  });
}

function whenDiscoveryConcluded(binding: PublishedBinding): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    let dispose = (): void => undefined;
    const finish = (): void => {
      if (settled || !binding.directory.hasConcludedDiscovery()) {
        return;
      }
      settled = true;
      dispose();
      resolve();
    };
    const subscription = binding.directory.onChange(() => {
      finish();
    });
    dispose = () => {
      subscription.dispose();
    };
    finish();
  });
}

function whenDirectoryListsHost(
  directory: PublishedBinding["directory"],
  hostId: string,
  accept: () => boolean,
): Promise<void> {
  return new Promise((resolve) => {
    let dispose = (): void => undefined;
    const subscription = directory.onChange((entries) => {
      if (!accept() || !entries.some((entry) => entry.hostId === hostId)) {
        return;
      }
      dispose();
      resolve();
    });
    dispose = () => {
      subscription.dispose();
    };
  });
}

async function mountComputerDialog(args: {
  readonly runnerHost: ComputerRunnerHost;
  readonly tail: OtherComputerTailHandler;
  readonly remoteFetcher: RemoteHostFetcher;
}): Promise<MountedComputerDialog> {
  const mounted = await openComputerDialog(args);
  await act(async () => {
    await whenHostBinding((candidate) => candidate !== null);
  });
  return mounted;
}

async function waitUntilDiscoveryConcluded(): Promise<void> {
  const binding = getHostBindingSnapshot();
  if (binding === null) {
    throw new Error("host binding is not published");
  }
  await act(async () => {
    await whenDiscoveryConcluded(binding);
  });
}

async function renderReachableComputers(
  runnerHost: ComputerRunnerHost,
  hostIds: readonly string[],
  tail: OtherComputerTailHandler,
): Promise<MountedComputerDialog> {
  const mounted = await mountComputerDialog({
    runnerHost,
    tail,
    remoteFetcher: () =>
      Promise.resolve({
        kind: "hosts",
        entries: hostIds.map((hostId) => remoteEntry(hostId, null)),
      }),
  });
  await waitUntilDiscoveryConcluded();
  return mounted;
}

async function renderReachableComputer(
  runnerHost: ComputerRunnerHost,
  tail: OtherComputerTailHandler,
): Promise<MountedComputerDialog> {
  return renderReachableComputers(runnerHost, [OTHER_COMPUTER_HOST_ID], tail);
}

interface HeldRegistryMount extends MountedComputerDialog {
  readonly release: (entries: readonly RemoteHostDirectoryEntry[]) => void;
}

async function renderHeldRegistry(
  runnerHost: ComputerRunnerHost,
  tail: OtherComputerTailHandler,
): Promise<HeldRegistryMount> {
  let resolveOutcome: (outcome: RemoteHostFetchOutcome) => void = () =>
    undefined;
  const pending = new Promise<RemoteHostFetchOutcome>((resolve) => {
    resolveOutcome = resolve;
  });
  let markFetchStarted: () => void = () => undefined;
  const fetchStarted = new Promise<void>((resolve) => {
    markFetchStarted = resolve;
  });
  const mounted = await mountComputerDialog({
    runnerHost,
    tail,
    remoteFetcher: () => {
      markFetchStarted();
      return pending;
    },
  });
  await fetchStarted;
  return {
    ...mounted,
    release: (entries) => {
      resolveOutcome({ kind: "hosts", entries });
    },
  };
}

async function renderConcludedFetcher(
  runnerHost: ComputerRunnerHost,
  tail: OtherComputerTailHandler,
  remoteFetcher: RemoteHostFetcher,
): Promise<void> {
  await mountComputerDialog({ runnerHost, tail, remoteFetcher });
  await waitUntilDiscoveryConcluded();
}

interface RestartableComputerDialog extends MountedComputerDialog {
  readonly restart: (entries: readonly RemoteHostDirectoryEntry[]) => void;
}

async function renderRestartableComputers(
  runnerHost: ComputerRunnerHost,
  hostIds: readonly string[],
  tail: OtherComputerTailHandler,
): Promise<RestartableComputerDialog> {
  await signInComputerUser(runnerHost);
  const listing: { current: readonly RemoteHostDirectoryEntry[] } = {
    current: hostIds.map((hostId) => remoteEntry(hostId, null)),
  };
  const remoteFetcher: RemoteHostFetcher = () =>
    Promise.resolve({ kind: "hosts", entries: listing.current });
  const restartRef: {
    current: (entries: readonly RemoteHostDirectoryEntry[]) => void;
  } = {
    current: () => undefined,
  };
  function RestartableHostRuntime(props: {
    readonly messengerFactory: MessengerFactory<HostRpcRegistry>;
  }): ReactNode {
    const [epoch, setEpoch] = useState(0);
    useEffect(() => {
      restartRef.current = (entries) => {
        listing.current = entries;
        setEpoch((value) => value + 1);
      };
    }, []);
    return (
      <HostRuntimeProvider
        key={epoch}
        registry={hostRpcRegistry}
        messengerFactory={props.messengerFactory}
        invalidator={null}
        requestId={null}
        remoteFetcher={remoteFetcher}
        fallback={null}
      >
        {null}
      </HostRuntimeProvider>
    );
  }
  const mounted = renderDialogWithHostRuntime({
    runnerHost,
    tail,
    hostRuntime: (messengerFactory) => (
      <RestartableHostRuntime messengerFactory={messengerFactory} />
    ),
  });
  await act(async () => {
    await whenHostBinding((candidate) => candidate !== null);
  });
  await waitUntilDiscoveryConcluded();
  return {
    ...mounted,
    restart: (entries) => {
      restartRef.current(entries);
    },
  };
}

function publishedAuth(): {
  applyExternalSession: (session: ExternalSession) => void;
  signOut: () => Promise<boolean>;
} {
  const binding = getHostBindingSnapshot();
  if (binding === null) {
    throw new Error("host binding is not published");
  }
  return binding.auth;
}

async function waitForRestartedDiscovery(
  previous: HostRuntimeBinding<HostRpcRegistry>,
): Promise<void> {
  const binding = await act(async () => {
    const published = await whenHostBinding(
      (candidate) => candidate !== null && candidate !== previous,
    );
    return published;
  });
  if (binding === null) {
    throw new Error("host binding is not published");
  }
  await act(async () => {
    await whenDiscoveryConcluded(binding);
  });
}

async function submitEnabledReport(intent: string): Promise<void> {
  await waitFor(() => {
    expect(sendReportButton().hasAttribute("disabled")).toBe(false);
  });
  fireEvent.change(bugIntentField(), { target: { value: intent } });
  fireEvent.click(sendReportButton());
  await screen.findByRole("heading", { name: "Report sent" });
}

async function openOtherComputerLogs(): Promise<void> {
  const label = await screen.findByText("Recent logs from other computers");
  const row = label.parentElement;
  if (row === null) throw new Error("Other computers row is missing");
  fireEvent.click(within(row).getByRole("button", { name: "view" }));
}

function sendReportButton(): HTMLElement {
  return screen.getByRole("button", { name: "Send report" });
}

function actionDisabled(name: string): boolean {
  return screen.getByRole("button", { name }).hasAttribute("disabled");
}

async function waitUntilReportPrepared(): Promise<void> {
  expect(await screen.findByText(/Your email \(/)).not.toBeNull();
}

function computerLogRow(name: string): HTMLElement {
  const label = screen.getByText(name);
  const row = label.parentElement;
  if (row === null) throw new Error(`${name} row is missing`);
  return row;
}

function manualBugHarness(): SupportBridgeHarness {
  return createSupportBridgeHarness({
    snapshot: undefined,
    submitReport: undefined,
    buildPublicDraft: undefined,
    openExternalLink: undefined,
    frozenDesktopLines: undefined,
    frozenHostLines: undefined,
  });
}

describe("Report issue dialog — other computers' log tails", () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetStores();
    vi.mocked(toast.success).mockClear();
    vi.mocked(toast.error).mockClear();
    vi.mocked(toast.info).mockClear();
  });

  afterEach(() => {
    cleanup();
    resetStores();
    vi.useRealTimers();
    vi.restoreAllMocks();
    for (const dispose of disposeComputerFixtures.splice(0)) dispose();
  });

  it("lists the computer by name and shows the lines freezeOtherHostLogs returned", async () => {
    const harness = manualBugHarness();
    harness.answerFreezeOtherHostLogs = (input) =>
      Promise.resolve({
        logs: input.logs.map((log) => ({
          hostId: log.hostId,
          lines: log.lines === null ? null : ["frozen scrubbed line"],
        })),
      });
    await renderReachableComputer(
      createComputerRunnerHost(harness),
      hostTail(["raw line from the computer"]),
    );
    openManualReport();

    await openOtherComputerLogs();

    expect(await screen.findByText(OTHER_COMPUTER_NAME)).not.toBeNull();
    expect(screen.getByText("frozen scrubbed line")).not.toBeNull();
    expect(screen.queryByText("raw line from the computer")).toBeNull();
  });

  it("says a computer could not be read when its log tail rejects", async () => {
    await renderReachableComputer(
      createComputerRunnerHost(manualBugHarness()),
      () => Promise.reject(new Error("tail unavailable")),
    );
    openManualReport();

    await openOtherComputerLogs();

    expect(await screen.findByText(OTHER_COMPUTER_NAME)).not.toBeNull();
    expect(screen.getByText("Could not be read.")).not.toBeNull();
  });

  it("holds Send until the freeze resolves, then sends the tails", async () => {
    let releaseFreeze = (): void => undefined;
    const freezeHeld = new Promise<void>((resolve) => {
      releaseFreeze = resolve;
    });
    const harness = manualBugHarness();
    harness.answerFreezeOtherHostLogs = (input) =>
      freezeHeld.then(() => ({
        logs: input.logs.map((log) => ({
          hostId: log.hostId,
          lines: log.lines,
        })),
      }));
    await renderReachableComputer(
      createComputerRunnerHost(harness),
      hostTail(["raw line from the computer"]),
    );
    openManualReport();

    await screen.findByRole("switch", { name: OTHER_COMPUTER_LOG_SWITCH });
    await waitFor(() => {
      expect(harness.freezeOtherHostLogCalls).toHaveLength(1);
    });
    expect(sendReportButton().hasAttribute("disabled")).toBe(true);
    fireEvent.click(sendReportButton());
    expect(harness.submittedForms).toHaveLength(0);

    releaseFreeze();
    await waitFor(() => {
      expect(sendReportButton().hasAttribute("disabled")).toBe(false);
    });
    fireEvent.change(bugIntentField(), {
      target: { value: "The other computer's log belongs in this report" },
    });
    fireEvent.click(sendReportButton());

    await screen.findByRole("heading", { name: "Report sent" });
    expect(lastSubmittedForm(harness).includeOtherHostLogs).toBe(true);
  });

  it("reads each computer with the host tail request, and an unanswered one does not block the other", async () => {
    const stalledHostId = "other-stalled";
    const answeredHostId = "other-ready";
    const answeredLine = "answered line";
    const asked: Array<{
      readonly hostId: string;
      readonly params: Parameters<OtherComputerTailHandler>[0];
    }> = [];
    let messenger: MockHostMessenger<HostRpcRegistry> | null = null;
    const harness = manualBugHarness();
    const mounted = await renderReachableComputers(
      createComputerRunnerHost(harness),
      [stalledHostId, answeredHostId],
      (params) => {
        const hostId = messenger?.calls.at(-1)?.authority.endpoint.hostId;
        if (hostId === undefined) {
          throw new Error("tail was asked without a computer");
        }
        asked.push({ hostId, params });
        if (hostId === stalledHostId) {
          return new Promise<never>(() => undefined);
        }
        return hostTail([answeredLine])(params);
      },
    );
    messenger = mounted.messenger;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    openManualReport();

    await screen.findByRole("switch", { name: OTHER_COMPUTER_LOG_SWITCH });
    await waitFor(() => {
      expect(asked).toHaveLength(2);
    });
    expect(sendReportButton().hasAttribute("disabled")).toBe(true);
    expect(harness.freezeOtherHostLogCalls).toHaveLength(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(REPORT_OTHER_HOST_LOG_READ_TIMEOUT_MS);
    });

    await openOtherComputerLogs();
    expect(
      within(computerLogRow(`label-${stalledHostId}`)).getByText(
        "Could not be read.",
      ),
    ).not.toBeNull();
    expect(
      within(computerLogRow(`label-${answeredHostId}`)).getByText(answeredLine),
    ).not.toBeNull();
    await waitFor(() => {
      expect(sendReportButton().hasAttribute("disabled")).toBe(false);
    });
    expect(harness.freezeOtherHostLogCalls).toHaveLength(1);
    expect(harness.freezeOtherHostLogCalls[0]?.logs).toEqual([
      { hostId: stalledHostId, version: "2.0.0", lines: null },
      { hostId: answeredHostId, version: "2.0.0", lines: [answeredLine] },
    ]);
    expect(asked.map((entry) => entry.hostId)).toEqual([
      stalledHostId,
      answeredHostId,
    ]);
    expect(asked.map((entry) => entry.params)).toEqual([
      { target: "host", tailLines: REPORT_OTHER_HOST_LOG_TAIL_LINES },
      { target: "host", tailLines: REPORT_OTHER_HOST_LOG_TAIL_LINES },
    ]);
  });

  it("enables Send while a computer is still unanswered once the switch is off", async () => {
    let asked = false;
    const harness = manualBugHarness();
    await renderReachableComputer(createComputerRunnerHost(harness), () => {
      asked = true;
      return new Promise<never>(() => undefined);
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    openManualReport();

    const logSwitch = await screen.findByRole("switch", {
      name: OTHER_COMPUTER_LOG_SWITCH,
    });
    await waitFor(() => {
      expect(asked).toBe(true);
    });
    expect(sendReportButton().hasAttribute("disabled")).toBe(true);
    fireEvent.click(logSwitch);
    expect(sendReportButton().hasAttribute("disabled")).toBe(false);
    fireEvent.change(bugIntentField(), {
      target: { value: "Leave the other computers out" },
    });
    fireEvent.click(sendReportButton());

    await screen.findByRole("heading", { name: "Report sent" });
    expect(lastSubmittedForm(harness).includeOtherHostLogs).toBe(false);
  });

  it("trims a tail to the last 500 lines before freezing it", async () => {
    const lines = Array.from(
      { length: REPORT_OTHER_HOST_LOG_TAIL_LINES + 100 },
      (_, index) => `line-${index}`,
    );
    const harness = manualBugHarness();
    await renderReachableComputer(
      createComputerRunnerHost(harness),
      hostTail(lines),
    );
    openManualReport();

    await waitFor(() => {
      expect(harness.freezeOtherHostLogCalls).toHaveLength(1);
    });
    expect(harness.freezeOtherHostLogCalls[0]?.logs[0]?.lines).toEqual(
      lines.slice(-REPORT_OTHER_HOST_LOG_TAIL_LINES),
    );
  });

  it("sends includeOtherHostLogs false and never freezes when no other computer is reachable", async () => {
    const harness = manualBugHarness();
    openManualReport();
    renderReportIssueDialog(createRunnerHost(harness));
    await waitUntilReportPrepared();

    expect(screen.queryByText("Recent logs from other computers")).toBeNull();
    expect(
      screen.queryByRole("switch", { name: OTHER_COMPUTER_LOG_SWITCH }),
    ).toBeNull();
    fireEvent.change(bugIntentField(), {
      target: { value: "No other computer is connected" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send report" }));

    await screen.findByRole("heading", { name: "Report sent" });
    expect(harness.freezeOtherHostLogCalls).toHaveLength(0);
    expect(lastSubmittedForm(harness).includeOtherHostLogs).toBe(false);
  });

  it("sends includeOtherHostLogs false when the switch is turned off", async () => {
    const harness = manualBugHarness();
    await renderReachableComputer(
      createComputerRunnerHost(harness),
      hostTail(["raw line from the computer"]),
    );
    openManualReport();

    const logSwitch = await screen.findByRole("switch", {
      name: OTHER_COMPUTER_LOG_SWITCH,
    });
    expect(logSwitch.getAttribute("data-state")).toBe("checked");
    fireEvent.click(logSwitch);
    expect(logSwitch.getAttribute("data-state")).toBe("unchecked");
    fireEvent.change(bugIntentField(), {
      target: { value: "Leave the other computers out" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send report" }));

    await screen.findByRole("heading", { name: "Report sent" });
    expect(lastSubmittedForm(harness).includeOtherHostLogs).toBe(false);
  });

  it("turns the other-computers switch off when the report type leaves bug", async () => {
    await renderReachableComputer(
      createComputerRunnerHost(manualBugHarness()),
      hostTail(["raw line from the computer"]),
    );
    openManualReport();

    expect(
      (
        await screen.findByRole("switch", { name: OTHER_COMPUTER_LOG_SWITCH })
      ).getAttribute("data-state"),
    ).toBe("checked");
    fireEvent.click(screen.getByRole("radio", { name: "Idea" }));
    expect(switchState(OTHER_COMPUTER_LOG_SWITCH)).toBe("unchecked");
  });

  it("leaves the fallback actions enabled when local evidence cannot be frozen", async () => {
    const harness = createSupportBridgeHarness({
      snapshot: undefined,
      submitReport: () => {
        throw new Error("submitReport must not run without frozen evidence");
      },
      buildPublicDraft: undefined,
      openExternalLink: undefined,
      frozenDesktopLines: undefined,
      frozenHostLines: undefined,
    });
    const runnerHost = createComputerRunnerHost(harness);
    const support = runnerHost.support;
    await renderReachableComputer(
      Object.assign(runnerHost, {
        support: {
          ...support,
          freezeEvidence: () =>
            Promise.reject(new Error("could not freeze evidence")),
        },
      }),
      hostTail(["raw line from the computer"]),
    );
    openManualReport();

    expect(
      await screen.findByText(
        "We couldn't prepare private evidence for this report. Nothing was sent; you can still save a diagnostic bundle or open a GitHub issue.",
      ),
    ).not.toBeNull();
    expect(
      await screen.findByRole("switch", { name: OTHER_COMPUTER_LOG_SWITCH }),
    ).not.toBeNull();
    expect(actionDisabled("Save diagnostic bundle")).toBe(false);
    expect(actionDisabled("Preview public GitHub issue")).toBe(false);
  });

  it("disables Save diagnostic bundle while a computer has not answered, and leaves Preview public GitHub issue enabled", async () => {
    let asked = false;
    const harness = createSupportBridgeHarness({
      snapshot: { ...baseSnapshot, privateDeliveryAvailable: false },
      submitReport: () => {
        throw new Error("submitReport must not be called up front");
      },
      buildPublicDraft: undefined,
      openExternalLink: undefined,
      frozenDesktopLines: undefined,
      frozenHostLines: undefined,
    });
    await renderReachableComputer(createComputerRunnerHost(harness), () => {
      asked = true;
      return new Promise<never>(() => undefined);
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    openManualReport();

    await waitFor(() => {
      expect(asked).toBe(true);
    });
    expect(actionDisabled("Save diagnostic bundle")).toBe(true);
    expect(actionDisabled("Preview public GitHub issue")).toBe(false);
  });

  it("keeps Save diagnostic bundle disabled on the opened screen until an unanswered computer is frozen", async () => {
    let asked = false;
    const harness = createSupportBridgeHarness({
      snapshot: { ...baseSnapshot, privateDeliveryAvailable: false },
      submitReport: () => {
        throw new Error("submitReport must not be called up front");
      },
      buildPublicDraft: undefined,
      openExternalLink: undefined,
      frozenDesktopLines: undefined,
      frozenHostLines: undefined,
    });
    await renderReachableComputer(createComputerRunnerHost(harness), () => {
      asked = true;
      return new Promise<never>(() => undefined);
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    openManualReport();

    await waitFor(() => {
      expect(asked).toBe(true);
    });
    fireEvent.change(bugIntentField(), {
      target: {
        value: "Open GitHub while the other computer has not answered",
      },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Preview public GitHub issue" }),
    );
    await screen.findByRole("heading", { name: "Preview the public issue" });
    fireEvent.click(screen.getByRole("button", { name: "Open GitHub draft" }));
    expect(
      await screen.findByRole("heading", { name: "GitHub draft opened" }),
    ).not.toBeNull();
    expect(actionDisabled("Save diagnostic bundle")).toBe(true);
    expect(harness.savedBundles).toHaveLength(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(REPORT_OTHER_HOST_LOG_READ_TIMEOUT_MS);
    });

    await waitFor(() => {
      expect(actionDisabled("Save diagnostic bundle")).toBe(false);
    });
    expect(harness.freezeOtherHostLogCalls[0]?.logs).toEqual([
      { hostId: OTHER_COMPUTER_HOST_ID, version: "2.0.0", lines: null },
    ]);
    fireEvent.click(
      screen.getByRole("button", { name: "Save diagnostic bundle" }),
    );
    await waitFor(() => {
      expect(harness.savedBundles).toHaveLength(1);
    });
    expect(harness.savedBundles[0]?.includeOtherHostLogs).toBe(true);
  });

  it("saves a bundle without other-computer tails when their row was never on screen", async () => {
    const tailLine = "line from the computer listed after the draft opened";
    const harness = createSupportBridgeHarness({
      snapshot: { ...baseSnapshot, privateDeliveryAvailable: false },
      submitReport: () => {
        throw new Error("submitReport must not be called up front");
      },
      buildPublicDraft: undefined,
      openExternalLink: undefined,
      frozenDesktopLines: undefined,
      frozenHostLines: undefined,
    });
    const held = await renderHeldRegistry(
      createComputerRunnerHost(harness),
      hostTail([tailLine]),
    );
    openManualReport();

    expect(
      await screen.findByText(
        "Private reporting is not available in this build. You can save a diagnostic bundle and open a GitHub issue instead.",
      ),
    ).not.toBeNull();
    expect(
      screen.queryByRole("switch", { name: OTHER_COMPUTER_LOG_SWITCH }),
    ).toBeNull();
    fireEvent.change(bugIntentField(), {
      target: {
        value: "Open GitHub before any other computer is listed",
      },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Preview public GitHub issue" }),
    );
    await screen.findByRole("heading", { name: "Preview the public issue" });
    fireEvent.click(screen.getByRole("button", { name: "Open GitHub draft" }));
    expect(
      await screen.findByRole("heading", { name: "GitHub draft opened" }),
    ).not.toBeNull();
    expect(harness.freezeOtherHostLogCalls).toHaveLength(0);

    held.release([remoteEntry(OTHER_COMPUTER_HOST_ID, null)]);

    await waitFor(() => {
      expect(harness.freezeOtherHostLogCalls).toHaveLength(1);
      expect(actionDisabled("Save diagnostic bundle")).toBe(false);
    });
    expect(harness.freezeOtherHostLogCalls[0]?.logs).toEqual([
      {
        hostId: OTHER_COMPUTER_HOST_ID,
        version: "2.0.0",
        lines: [tailLine],
      },
    ]);
    fireEvent.click(
      screen.getByRole("button", { name: "Save diagnostic bundle" }),
    );
    await waitFor(() => {
      expect(harness.savedBundles).toHaveLength(1);
    });
    expect(harness.savedBundles[0]?.includeOtherHostLogs).toBe(false);
  });

  it("holds Send while the registry has not answered, then freezes the computer and sends its tail", async () => {
    const tailLine = "line from the listed computer";
    const harness = manualBugHarness();
    const held = await renderHeldRegistry(
      createComputerRunnerHost(harness),
      hostTail([tailLine]),
    );
    openManualReport();

    await waitUntilReportPrepared();
    expect(
      screen.queryByRole("switch", { name: OTHER_COMPUTER_LOG_SWITCH }),
    ).toBeNull();
    expect(sendReportButton().hasAttribute("disabled")).toBe(true);
    expect(harness.freezeOtherHostLogCalls).toHaveLength(0);

    held.release([remoteEntry(OTHER_COMPUTER_HOST_ID, null)]);

    await waitFor(() => {
      expect(sendReportButton().hasAttribute("disabled")).toBe(false);
    });
    expect(
      screen.getByRole("switch", { name: OTHER_COMPUTER_LOG_SWITCH }),
    ).not.toBeNull();
    expect(harness.freezeOtherHostLogCalls).toHaveLength(1);
    expect(harness.freezeOtherHostLogCalls[0]?.logs).toEqual([
      {
        hostId: OTHER_COMPUTER_HOST_ID,
        version: "2.0.0",
        lines: [tailLine],
      },
    ]);
    await openOtherComputerLogs();
    expect(await screen.findByText(OTHER_COMPUTER_NAME)).not.toBeNull();
    expect(screen.getByText(tailLine)).not.toBeNull();
    fireEvent.change(bugIntentField(), {
      target: { value: "The listed computer's tail belongs in this report" },
    });
    fireEvent.click(sendReportButton());

    await screen.findByRole("heading", { name: "Report sent" });
    expect(lastSubmittedForm(harness).includeOtherHostLogs).toBe(true);
  });

  it("sends without other-computer tails once the hold runs out with the registry still unanswered", async () => {
    const harness = manualBugHarness();
    await renderHeldRegistry(
      createComputerRunnerHost(harness),
      hostTail(["never listed"]),
    );
    vi.useFakeTimers({ shouldAdvanceTime: true });
    openManualReport();

    await waitUntilReportPrepared();
    expect(sendReportButton().hasAttribute("disabled")).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(REPORT_OTHER_HOST_LOGS_HOLD_MS);
    });

    await waitFor(() => {
      expect(sendReportButton().hasAttribute("disabled")).toBe(false);
    });
    expect(harness.freezeOtherHostLogCalls).toHaveLength(0);
    fireEvent.change(bugIntentField(), {
      target: { value: "The list never arrived, so send without it" },
    });
    fireEvent.click(sendReportButton());

    await screen.findByRole("heading", { name: "Report sent" });
    expect(lastSubmittedForm(harness).includeOtherHostLogs).toBe(false);
  });

  it("sends without other-computer tails once the hold runs out while the freeze has not settled", async () => {
    const harness = manualBugHarness();
    harness.answerFreezeOtherHostLogs = () =>
      new Promise<never>(() => undefined);
    await renderReachableComputer(
      createComputerRunnerHost(harness),
      hostTail(["raw line from the computer"]),
    );
    vi.useFakeTimers({ shouldAdvanceTime: true });
    openManualReport();

    await waitFor(() => {
      expect(harness.freezeOtherHostLogCalls).toHaveLength(1);
    });
    expect(sendReportButton().hasAttribute("disabled")).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(REPORT_OTHER_HOST_LOGS_HOLD_MS);
    });

    await waitFor(() => {
      expect(sendReportButton().hasAttribute("disabled")).toBe(false);
    });
    fireEvent.change(bugIntentField(), {
      target: { value: "The freeze never settled, so send without the tail" },
    });
    fireEvent.click(sendReportButton());

    await screen.findByRole("heading", { name: "Report sent" });
    expect(lastSubmittedForm(harness).includeOtherHostLogs).toBe(false);
  });

  it("keeps Send disabled when the local freeze lands after the hold would have run out", async () => {
    let asked = false;
    const harness = manualBugHarness();
    let releaseFreeze = (): void => undefined;
    const freezeHeld = new Promise<DesktopSupportFreezeEvidenceResult>(
      (resolve) => {
        releaseFreeze = () => {
          resolve({
            reportId: "rpt_frozen",
            contactEmail: harness.snapshot.user.email,
          });
        };
      },
    );
    let freezeAsked = false;
    const runnerHost = createComputerRunnerHost(harness);
    const support = runnerHost.support;
    await renderReachableComputer(
      Object.assign(runnerHost, {
        support: {
          ...support,
          freezeEvidence: () => {
            freezeAsked = true;
            return freezeHeld;
          },
        },
      }),
      () => {
        asked = true;
        return new Promise<never>(() => undefined);
      },
    );
    vi.useFakeTimers({ shouldAdvanceTime: true });
    openManualReport();

    await waitFor(() => {
      expect(freezeAsked).toBe(true);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(REPORT_OTHER_HOST_LOGS_HOLD_MS + 1);
    });
    await act(async () => {
      releaseFreeze();
      await freezeHeld;
    });
    await waitFor(() => {
      expect(asked).toBe(true);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(sendReportButton().hasAttribute("disabled")).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(REPORT_OTHER_HOST_LOG_READ_TIMEOUT_MS);
    });
    await waitFor(() => {
      expect(sendReportButton().hasAttribute("disabled")).toBe(false);
    });
    expect(harness.freezeOtherHostLogCalls[0]?.logs).toEqual([
      { hostId: OTHER_COMPUTER_HOST_ID, version: "2.0.0", lines: null },
    ]);
  });

  it("drops a version past the cap and splits a broken tail line before freezing", async () => {
    const entry: RemoteHostDirectoryEntry = {
      ...remoteEntry(OTHER_COMPUTER_HOST_ID, null),
      version: "v".repeat(REPORT_OTHER_HOST_VERSION_MAX_CHARS + 1),
    };
    const harness = manualBugHarness();
    await renderConcludedFetcher(
      createComputerRunnerHost(harness),
      hostTail(["a\nb"]),
      () => Promise.resolve({ kind: "hosts", entries: [entry] }),
    );
    openManualReport();

    await waitFor(() => {
      expect(harness.freezeOtherHostLogCalls).toHaveLength(1);
    });
    expect(harness.freezeOtherHostLogCalls[0]?.logs).toEqual([
      { hostId: OTHER_COMPUTER_HOST_ID, version: null, lines: ["a", "b"] },
    ]);
  });

  it("shows the computer and sends its tail when the dialog opens before the binding is published", async () => {
    const tailLine = "line frozen after the binding arrived";
    const harness = manualBugHarness();
    harness.answerFreezeOtherHostLogs = (input) =>
      Promise.resolve({
        logs: input.logs.map((log) => ({
          hostId: log.hostId,
          lines: log.lines === null ? null : [tailLine],
        })),
      });
    const runnerHost = createComputerRunnerHost(harness);
    const startup = holdSignInStorageProbe(runnerHost);
    await openComputerDialog({
      runnerHost,
      tail: hostTail(["raw line from the computer"]),
      remoteFetcher: () =>
        Promise.resolve({
          kind: "hosts",
          entries: [remoteEntry(OTHER_COMPUTER_HOST_ID, null)],
        }),
    });
    expect(getHostBindingSnapshot()).toBeNull();
    openManualReport();
    expect(
      await screen.findByRole("heading", { name: "Report an issue" }),
    ).not.toBeNull();
    expect(getHostBindingSnapshot()).toBeNull();

    await act(async () => {
      startup.release();
      await whenHostBinding((candidate) => candidate !== null);
    });
    await waitUntilDiscoveryConcluded();
    await openOtherComputerLogs();

    expect(await screen.findByText(OTHER_COMPUTER_NAME)).not.toBeNull();
    expect(screen.getByText(tailLine)).not.toBeNull();
    expect(screen.queryByText("raw line from the computer")).toBeNull();
    await waitFor(() => {
      expect(sendReportButton().hasAttribute("disabled")).toBe(false);
    });
    fireEvent.change(bugIntentField(), {
      target: { value: "The computer was listed after the dialog opened" },
    });
    fireEvent.click(sendReportButton());

    await screen.findByRole("heading", { name: "Report sent" });
    expect(lastSubmittedForm(harness).includeOtherHostLogs).toBe(true);
  });

  it("sends includeOtherHostLogs false after a different person signs in", async () => {
    const tailLine = "line frozen for the first person";
    const harness = manualBugHarness();
    harness.answerFreezeOtherHostLogs = (input) =>
      Promise.resolve({
        logs: input.logs.map((log) => ({
          hostId: log.hostId,
          lines: log.lines === null ? null : [tailLine],
        })),
      });
    await renderReachableComputer(
      createComputerRunnerHost(harness),
      hostTail(["raw line from the computer"]),
    );
    openManualReport();
    await openOtherComputerLogs();
    expect(await screen.findByText(tailLine)).not.toBeNull();

    const binding = getHostBindingSnapshot();
    if (binding === null) {
      throw new Error("host binding is not published");
    }
    binding.auth.applyExternalSession(
      signedInSessionFor("user-2", "user-2-token"),
    );
    expect(useAuthStore.getState().profile?.userId).toBe("user-2");

    await waitFor(() => {
      expect(screen.queryByText("Recent logs from other computers")).toBeNull();
      expect(sendReportButton().hasAttribute("disabled")).toBe(false);
    });
    fireEvent.change(bugIntentField(), {
      target: { value: "This draft belongs to someone else now" },
    });
    fireEvent.click(sendReportButton());

    await screen.findByRole("heading", { name: "Report sent" });
    expect(lastSubmittedForm(harness).includeOtherHostLogs).toBe(false);
    expect(screen.queryByText("Recent logs from other computers")).toBeNull();
  });

  it("keeps the row gone after the same person signs out and back in", async () => {
    const tailLine = "line frozen for user-1";
    const harness = manualBugHarness();
    const runnerHost = createComputerRunnerHost(harness);
    const listedComputer: RemoteHostFetchOutcome = {
      kind: "hosts",
      entries: [remoteEntry(OTHER_COMPUTER_HOST_ID, null)],
    };
    let holdReturningListing = false;
    let markReturningFetchStarted: () => void = () => undefined;
    const returningFetchStarted = new Promise<void>((resolve) => {
      markReturningFetchStarted = resolve;
    });
    const releaseReturningListings: Array<
      (outcome: RemoteHostFetchOutcome) => void
    > = [];
    await mountComputerDialog({
      runnerHost,
      tail: hostTail([tailLine]),
      remoteFetcher: () => {
        if (!holdReturningListing) {
          return Promise.resolve(listedComputer);
        }
        markReturningFetchStarted();
        return new Promise((resolve) => {
          releaseReturningListings.push(resolve);
        });
      },
    });
    await waitUntilDiscoveryConcluded();
    openManualReport();
    await openOtherComputerLogs();
    expect(await screen.findByText(tailLine)).not.toBeNull();

    const auth = publishedAuth();
    await act(async () => {
      await auth.signOut();
    });
    expect(useAuthStore.getState().contextMetadata).toBeNull();
    await waitFor(() => {
      expect(screen.queryByText("Recent logs from other computers")).toBeNull();
      expect(sendReportButton().hasAttribute("disabled")).toBe(false);
    });
    await waitUntilDiscoveryConcluded();

    holdReturningListing = true;
    const binding = getHostBindingSnapshot();
    if (binding === null) {
      throw new Error("host binding is not published");
    }
    let acceptListing = false;
    const listingApplied = whenDirectoryListsHost(
      binding.directory,
      OTHER_COMPUTER_HOST_ID,
      () => acceptListing,
    );
    auth.applyExternalSession(signedInSessionFor("user-1", "user-1-again"));
    expect(useAuthStore.getState().contextMetadata?.userId).toBe("user-1");
    await act(async () => {
      await returningFetchStarted;
      acceptListing = true;
      for (const release of releaseReturningListings) {
        release(listedComputer);
      }
      await listingApplied;
    });
    expect(screen.queryByText("Recent logs from other computers")).toBeNull();
    await submitEnabledReport("The same person signed back in");
    expect(lastSubmittedForm(harness).includeOtherHostLogs).toBe(false);
    expect(screen.queryByText("Recent logs from other computers")).toBeNull();
  });

  it("does not list the next person's computer when the host runtime restarts", async () => {
    const tailLine = "line frozen for computer A";
    const harness = manualBugHarness();
    const runnerHost = createComputerRunnerHost(harness);
    const mounted = await renderRestartableComputers(
      runnerHost,
      [OTHER_COMPUTER_HOST_ID],
      hostTail([tailLine]),
    );
    openManualReport();
    await openOtherComputerLogs();
    expect(await screen.findByText(tailLine)).not.toBeNull();
    await waitFor(() => {
      expect(harness.freezeOtherHostLogCalls).toHaveLength(1);
    });

    const previous = getHostBindingSnapshot();
    if (previous === null) {
      throw new Error("host binding is not published");
    }
    installNegotiatedUser("user-2");
    await runnerHost.tokenStore.signIn(
      { token: "user-2-token", refreshToken: "user-2-token-refresh" },
      { id: "user-2", email: "user-2@example.com", name: "user-2 display" },
    );
    previous.auth.applyExternalSession(
      signedInSessionFor("user-2", "user-2-token"),
    );
    expect(useAuthStore.getState().contextMetadata?.userId).toBe("user-2");
    act(() => {
      mounted.restart([remoteEntry(OTHER_COMPUTER_B_HOST_ID, null)]);
    });
    await waitForRestartedDiscovery(previous);
    const replacement = getHostBindingSnapshot();
    if (replacement === null) {
      throw new Error("host binding is not published");
    }
    expect(replacement.auth).not.toBe(previous.auth);
    expect(useAuthStore.getState().contextMetadata?.userId).toBe("user-2");

    expect(screen.queryByText("Recent logs from other computers")).toBeNull();
    expect(screen.queryByText(OTHER_COMPUTER_B_NAME)).toBeNull();
    expect(harness.freezeOtherHostLogCalls).toHaveLength(1);
    await submitEnabledReport("Another person is signed in on a new runtime");
    expect(lastSubmittedForm(harness).includeOtherHostLogs).toBe(false);
  });

  it("does not list or freeze when the person changes while the registry is held", async () => {
    const harness = manualBugHarness();
    const held = await renderHeldRegistry(
      createComputerRunnerHost(harness),
      hostTail(["line that must not freeze"]),
    );
    openManualReport();
    await waitUntilReportPrepared();
    expect(
      screen.queryByRole("switch", { name: OTHER_COMPUTER_LOG_SWITCH }),
    ).toBeNull();
    expect(harness.freezeOtherHostLogCalls).toHaveLength(0);

    publishedAuth().applyExternalSession(
      signedInSessionFor("user-2", "user-2-token"),
    );
    expect(useAuthStore.getState().contextMetadata?.userId).toBe("user-2");
    held.release([remoteEntry(OTHER_COMPUTER_HOST_ID, null)]);
    await waitUntilDiscoveryConcluded();

    expect(screen.queryByText("Recent logs from other computers")).toBeNull();
    expect(harness.freezeOtherHostLogCalls).toHaveLength(0);
    await submitEnabledReport("The list arrived for someone else");
    expect(lastSubmittedForm(harness).includeOtherHostLogs).toBe(false);
  });

  it("keeps the frozen computer when the host runtime restarts with an empty list", async () => {
    const tailLine = "line frozen before the runtime restarted";
    const harness = manualBugHarness();
    const mounted = await renderRestartableComputers(
      createComputerRunnerHost(harness),
      [OTHER_COMPUTER_HOST_ID],
      hostTail([tailLine]),
    );
    openManualReport();
    await openOtherComputerLogs();
    expect(await screen.findByText(OTHER_COMPUTER_NAME)).not.toBeNull();
    expect(screen.getByText(tailLine)).not.toBeNull();

    const previous = getHostBindingSnapshot();
    if (previous === null) {
      throw new Error("host binding is not published");
    }
    expect(useAuthStore.getState().contextMetadata?.userId).toBe("user-1");
    act(() => {
      mounted.restart([]);
    });
    await waitForRestartedDiscovery(previous);

    expect(screen.getByText("Recent logs from other computers")).not.toBeNull();
    expect(screen.getByText(OTHER_COMPUTER_NAME)).not.toBeNull();
    expect(screen.getByText(tailLine)).not.toBeNull();
    await submitEnabledReport("The same person still holds this draft");
    expect(lastSubmittedForm(harness).includeOtherHostLogs).toBe(true);
  });

  it("sends without other-computer tails when nobody is signed in", async () => {
    const harness = manualBugHarness();
    const runnerHost = createComputerRunnerHost(harness);
    useAuthStore.getState().setSignedOut();
    openSignedOutComputerDialog({
      runnerHost,
      tail: hostTail(["line nobody should see"]),
      remoteFetcher: () =>
        Promise.resolve({
          kind: "hosts",
          entries: [remoteEntry(OTHER_COMPUTER_HOST_ID, null)],
        }),
    });
    await act(async () => {
      await whenHostBinding((candidate) => candidate !== null);
    });
    await waitUntilDiscoveryConcluded();
    expect(await runnerHost.tokenStore.get()).toBeNull();
    expect(useAuthStore.getState().contextMetadata).toBeNull();
    openManualReport();
    await waitUntilReportPrepared();

    expect(screen.queryByText("Recent logs from other computers")).toBeNull();
    expect(harness.freezeOtherHostLogCalls).toHaveLength(0);
    await submitEnabledReport("Nobody is signed in");
    expect(lastSubmittedForm(harness).includeOtherHostLogs).toBe(false);
  });

  it("leaves other computers' tails out when the host runtime is replaced while they are read", async () => {
    let tailRequests = 0;
    const harness = manualBugHarness();
    const mounted = await renderRestartableComputers(
      createComputerRunnerHost(harness),
      [OTHER_COMPUTER_HOST_ID],
      (params) => {
        tailRequests += 1;
        if (tailRequests === 1) return new Promise<never>(() => undefined);
        return hostTail(["line the replacement must not be asked for"])(params);
      },
    );
    vi.useFakeTimers({ shouldAdvanceTime: true });
    openManualReport();
    await waitUntilReportPrepared();
    await waitFor(() => {
      expect(tailRequests).toBe(1);
    });

    const previous = getHostBindingSnapshot();
    if (previous === null) {
      throw new Error("host binding is not published");
    }
    act(() => {
      mounted.restart([remoteEntry(OTHER_COMPUTER_HOST_ID, null)]);
    });
    await waitForRestartedDiscovery(previous);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(REPORT_OTHER_HOST_LOG_READ_TIMEOUT_MS);
    });
    await waitFor(() => {
      expect(sendReportButton().hasAttribute("disabled")).toBe(false);
    });

    expect(screen.getByText("Recent logs from other computers")).not.toBeNull();
    expect(harness.freezeOtherHostLogCalls).toHaveLength(0);
    expect(tailRequests).toBe(1);
    fireEvent.change(bugIntentField(), {
      target: {
        value: "The host runtime was replaced while the tail was read",
      },
    });
    fireEvent.click(sendReportButton());
    await screen.findByRole("heading", { name: "Report sent" });
    expect(lastSubmittedForm(harness).includeOtherHostLogs).toBe(false);
  });

  it("omits other-computer tails when the person changes as the report is built", async () => {
    const harness = manualBugHarness();
    await renderReachableComputer(
      createComputerRunnerHost(harness),
      hostTail(["line frozen before send"]),
    );
    openManualReport();
    await openOtherComputerLogs();
    expect(await screen.findByText("line frozen before send")).not.toBeNull();
    await waitFor(() => {
      expect(harness.freezeOtherHostLogCalls).toHaveLength(1);
    });
    fireEvent.change(bugIntentField(), {
      target: { value: "The person changes as the report is built" },
    });
    await waitFor(() => {
      expect(sendReportButton().hasAttribute("disabled")).toBe(false);
    });

    fireEvent.click(sendReportButton());
    publishedAuth().applyExternalSession(
      signedInSessionFor("user-2", "user-2-token"),
    );
    expect(useAuthStore.getState().contextMetadata?.userId).toBe("user-2");
    await screen.findByRole("heading", { name: "Report sent" });
    expect(lastSubmittedForm(harness).includeOtherHostLogs).toBe(false);
  });
});
