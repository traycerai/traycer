import { useEffect, useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchEnvironmentTransport } from "@traycer-clients/shared/environment/environment-cloud";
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
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import { inertHostTokenSource } from "../../../../../../__tests__/create-fake-runner-host";
import { createInertSelectionAuthorityClient } from "@traycer-clients/shared/test-fixtures/selection-authority";
import { toast } from "sonner";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import type {
  DesktopReportIssueForm,
  DesktopSubmitReportResult,
  DesktopSupportBuildPublicDraftResult,
  DesktopSupportBridge,
  DesktopSupportFreezeEvidenceResult,
  DesktopSupportFreezeOtherHostLogsInput,
  DesktopSupportFreezeOtherHostLogsResult,
  DesktopSupportLogTarget,
  DesktopSupportSnapshot,
} from "@/lib/windows/types";
import {
  buildReportIssueDraftContext,
  createReportIssueDraftContext,
} from "@/lib/report-issue-draft-context";
import { captureReportIssueError } from "@/lib/report-issue-error-capture";
import {
  knownField,
  setSupportContextSnapshot,
  __resetSupportContextRegistryForTests,
} from "@/lib/support-context-registry";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { createReportIssueContext } from "@/lib/report-issue-context";
import { capturePersistedAgentError } from "@/lib/report-issue-error-capture";
import { routingSettledReportText } from "@/components/chat/fallback/routing-receipt";
import type { RoutingSettledNotice } from "@/components/chat/fallback/routing-settled-card";
import { ReportIssueDialogHost } from "@/components/layout/dialogs/report-issue-dialog-host";
import { installAuthValidationFetch } from "../../../../../../__tests__/test-browser-apis";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  MockHostMessenger,
  type MockHandlerMap,
} from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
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
import { getHostBindingSnapshot } from "@/lib/host/runtime";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  REPORT_OTHER_HOST_LOG_READ_TIMEOUT_MS,
  REPORT_OTHER_HOST_LOGS_HOLD_MS,
} from "@/hooks/support/use-support-other-host-logs";
import {
  REPORT_OTHER_HOST_LOG_TAIL_LINES,
  REPORT_OTHER_HOST_VERSION_MAX_CHARS,
} from "@traycer-clients/shared/support/image-attachment-guards";

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    message: vi.fn(),
  },
}));

const baseSnapshot: DesktopSupportSnapshot = {
  appName: "Traycer",
  appVersion: "1.2.3",
  platform: "darwin",
  arch: "arm64",
  user: {
    status: "signed-in",
    userName: "Test User",
    email: "test@example.com",
  },
  versions: { electron: "30.0.0", chrome: "124.0.0", node: "22.0.0" },
  host: {
    status: "ready",
    version: "0.4.0",
    pid: 1234,
    hostId: "host-1",
  },
  logs: [
    {
      target: "desktop",
      label: "Desktop Log",
      path: "/tmp/traycer-desktop.log",
    },
    {
      target: "host",
      label: "Host Log",
      path: "/tmp/host.log",
    },
  ],
  links: [],
  supportEmail: "support@traycer.ai",
  privateDeliveryAvailable: true,
};

function bugPublicDraft(
  form: DesktopReportIssueForm,
): DesktopSupportBuildPublicDraftResult {
  return {
    template: "bug_report.yml",
    title: form.overrideTitle ?? form.intent,
    fields: {
      "what-happened": form.intent,
      version: "1.2.3",
      os: "darwin (arm64)",
      component: "Desktop app",
      repro:
        "Not captured step-by-step - see the private support report rpt_test.",
    },
    truncated: false,
  };
}

function ideaPublicDraft(
  form: DesktopReportIssueForm,
): DesktopSupportBuildPublicDraftResult {
  return {
    template: "feature_request.yml",
    title: form.overrideTitle ?? form.intent,
    fields: {
      problem: form.intent,
      proposal: "<!-- Describe the solution you'd like. -->",
      alternatives: "<!-- Any alternatives considered. -->",
      component: "Desktop app",
    },
    truncated: false,
  };
}

function otherPublicDraft(
  form: DesktopReportIssueForm,
): DesktopSupportBuildPublicDraftResult {
  return {
    template: "general.yml",
    title: form.overrideTitle ?? form.intent,
    fields: {
      details: form.intent,
    },
    truncated: false,
  };
}

function publicDraftForForm(
  form: DesktopReportIssueForm,
): DesktopSupportBuildPublicDraftResult {
  if (form.type === "idea") return ideaPublicDraft(form);
  if (form.type === "other") return otherPublicDraft(form);
  return bugPublicDraft(form);
}

interface SupportBridgeHarness {
  readonly openedLinks: string[];
  readonly submittedForms: DesktopReportIssueForm[];
  readonly savedBundles: DesktopReportIssueForm[];
  readonly frozenLogReads: Array<{
    readonly draftId: number;
    readonly target: DesktopSupportLogTarget;
  }>;
  tailLogCalls: number;
  submitReport: (
    form: DesktopReportIssueForm,
  ) => Promise<DesktopSubmitReportResult>;
  buildPublicDraft: (
    form: DesktopReportIssueForm,
  ) => Promise<DesktopSupportBuildPublicDraftResult>;
  openExternalLink: (url: string) => Promise<void>;
  snapshot: DesktopSupportSnapshot;
  frozenDesktopLines: readonly string[];
  frozenHostLines: readonly string[];
  readonly freezeOtherHostLogCalls: DesktopSupportFreezeOtherHostLogsInput[];
  answerFreezeOtherHostLogs: (
    input: DesktopSupportFreezeOtherHostLogsInput,
  ) => Promise<DesktopSupportFreezeOtherHostLogsResult>;
}

function createSupportBridgeHarness(overrides: {
  readonly snapshot: DesktopSupportSnapshot | undefined;
  readonly submitReport:
    | ((form: DesktopReportIssueForm) => Promise<DesktopSubmitReportResult>)
    | undefined;
  readonly buildPublicDraft:
    | ((
        form: DesktopReportIssueForm,
      ) => Promise<DesktopSupportBuildPublicDraftResult>)
    | undefined;
  readonly openExternalLink: ((url: string) => Promise<void>) | undefined;
  readonly frozenDesktopLines: readonly string[] | undefined;
  readonly frozenHostLines: readonly string[] | undefined;
}): SupportBridgeHarness {
  const harness: SupportBridgeHarness = {
    openedLinks: [],
    submittedForms: [],
    savedBundles: [],
    frozenLogReads: [],
    tailLogCalls: 0,
    snapshot: overrides.snapshot ?? baseSnapshot,
    frozenDesktopLines: overrides.frozenDesktopLines ?? [
      "desktop line one",
      "desktop line two",
    ],
    frozenHostLines: overrides.frozenHostLines ?? ["host line one"],
    submitReport:
      overrides.submitReport ??
      (() =>
        Promise.resolve({
          status: "delivered" as const,
          reportId: "rpt_test",
        })),
    buildPublicDraft:
      overrides.buildPublicDraft ??
      ((form) => Promise.resolve(publicDraftForForm(form))),
    openExternalLink:
      overrides.openExternalLink ??
      ((url) => {
        harness.openedLinks.push(url);
        return Promise.resolve();
      }),
    freezeOtherHostLogCalls: [],
    answerFreezeOtherHostLogs: (input) =>
      Promise.resolve({
        logs: input.logs.map((log) => ({
          hostId: log.hostId,
          lines: log.lines,
        })),
      }),
  };
  return harness;
}

function createBaseRunnerHost(): IRunnerHost {
  return {
    browserView: null,
    sandboxArtifacts: null,
    selectionAuthority: createInertSelectionAuthorityClient(),
    refreshHostFleet: () => Promise.resolve({ kind: "published" as const }),
    onRegisteredHostsChange: () => null,
    signInUrl: "https://auth.example.invalid/sign-in",
    authnBaseUrl: "https://auth.example.invalid",
    environmentTransport: fetchEnvironmentTransport,
    relayBaseUrl: "wss://relay.example.invalid/attach",
    poolBaseUrl: "",
    hasLocalHost: true,
    sandboxControlUnavailableReason: null,
    canCopyImages: true,
    validateAuthTokenIdentity: () =>
      Promise.resolve({ kind: "rejected" as const }),
    listRegisteredHosts: () =>
      Promise.resolve({ kind: "network-error" as const }),
    updateHostVersionPolicy: () =>
      Promise.resolve({ kind: "network-error" as const }),
    readHostOwnership: () => Promise.resolve({ kind: "unauthorized" as const }),
    listTeamComputers: () => Promise.resolve({ kind: "unauthorized" as const }),
    mintTeamComputerInstallToken: () =>
      Promise.resolve({ kind: "unauthorized" as const }),
    releaseTeamComputer: () =>
      Promise.resolve({ kind: "unauthorized" as const }),
    deregisterHostFromAccount: () =>
      Promise.resolve({ kind: "network-error" as const }),
    listSandboxes: () => Promise.resolve({ kind: "unauthorized" as const }),
    listEnvironments: () => Promise.resolve({ kind: "unauthorized" as const }),
    getTeamChatAutoArchive: () =>
      Promise.resolve({ kind: "unauthorized" as const }),
    setTeamChatAutoArchive: () =>
      Promise.resolve({ kind: "unauthorized" as const }),
    saveAutoPolicy: () => Promise.resolve({ kind: "unauthorized" as const }),
    attachTaskEnvironment: () =>
      Promise.resolve({ kind: "unauthorized" as const }),
    getSandboxCost: () => Promise.resolve({ kind: "unauthorized" as const }),
    getSandboxCosts: () => Promise.resolve({ kind: "unauthorized" as const }),
    getSandboxCatalogue: () =>
      Promise.resolve({ kind: "unauthorized" as const }),
    getTraycerModels: () => Promise.resolve({ kind: "unauthorized" as const }),
    createSandbox: () => Promise.resolve({ kind: "unauthorized" as const }),
    destroySandbox: () => Promise.resolve({ kind: "unauthorized" as const }),
    patchSandbox: () => Promise.resolve({ kind: "unauthorized" as const }),
    keepSandbox: () => Promise.resolve({ kind: "unauthorized" as const }),
    runSandboxVerb: () => Promise.resolve({ kind: "unauthorized" as const }),
    getSandboxAutomation: () =>
      Promise.resolve({ kind: "unauthorized" as const }),
    openSandboxAutomation: () =>
      Promise.resolve({ kind: "unauthorized" as const }),
    readSlackApp: () => Promise.resolve({ kind: "unauthorized" as const }),
    getSlackAppManifest: () =>
      Promise.resolve({ kind: "unauthorized" as const }),
    registerSlackApp: () => Promise.resolve({ kind: "unauthorized" as const }),
    mintSlackAppInstallUrl: () =>
      Promise.resolve({ kind: "unauthorized" as const }),
    disconnectSlackApp: () =>
      Promise.resolve({ kind: "unauthorized" as const }),
    setSlackAppDms: () => Promise.resolve({ kind: "unauthorized" as const }),
    updateBotRunSettings: () =>
      Promise.resolve({ kind: "unauthorized" as const }),
    updateBotReplyMode: () =>
      Promise.resolve({ kind: "unauthorized" as const }),
    deleteBot: () => Promise.resolve({ kind: "unauthorized" as const }),
    getSandboxGrants: () => Promise.resolve({ kind: "unauthorized" as const }),
    getTeamEnvironment: () =>
      Promise.resolve({ kind: "unauthorized" as const }),
    getEnvironmentProviders: () =>
      Promise.resolve({ kind: "unauthorized" as const }),
    replaceEnvironmentApiKey: () =>
      Promise.resolve({ kind: "failed" as const }),
    decideSecretRequest: () =>
      Promise.resolve({ kind: "unauthorized" as const }),
    listUserSessions: () => Promise.resolve({ kind: "network-error" as const }),
    revokeUserSession: () =>
      Promise.resolve({ kind: "network-error" as const }),
    revokeAllSessions: () =>
      Promise.resolve({ kind: "network-error" as const }),
    mintHostCredential: () =>
      Promise.resolve({ kind: "network-error" as const }),
    hostTokens: inertHostTokenSource(),
    requestStepUpChallenge: () =>
      Promise.resolve({ kind: "network-error" as const }),
    verifyStepUpChallenge: () =>
      Promise.resolve({ kind: "network-error" as const }),
    mintLinkLoginCode: () =>
      Promise.resolve({ kind: "network-error" as const }),
    linkLoginStatus: () => Promise.resolve({ kind: "network-error" as const }),
    respondLinkLogin: () => Promise.resolve({ kind: "network-error" as const }),
    linkCodeScanner: null,
    deviceDescriber: null,
    linkLoginDeepLinks: null,
    openExternalLink: () => Promise.resolve(),
    getRegisteredUrlSchemes: () => Promise.resolve([]),
    requestMicrophoneAccess: () => Promise.resolve("granted" as const),
    openMicrophoneSettings: () => Promise.resolve(),
    openFullDiskAccessSettings: () => Promise.resolve(),
    beginAuthAttempt: () => undefined,
    onAuthCallback: () => ({ dispose: () => undefined }),
    deviceFlow: { start: () => Promise.resolve(null) },
    secureStorage: {
      get: () => Promise.resolve(null),
      set: () => Promise.resolve(),
      delete: () => Promise.resolve(),
    },
    notifications: {
      systemSettings: null,
      show: () => Promise.resolve("presented" as const),
      onForegroundDisplay: () => ({ dispose: () => undefined }),
      onClick: () => ({ dispose: () => undefined }),
    },
    tray: {
      showsEpics: true,
      setEpics: () => Promise.resolve(),
      setIndicator: () => Promise.resolve(),
      onEpicSelected: () => ({ dispose: () => undefined }),
    },
    workspaceFolders: {
      canPickNatively: true,
      pickFolders: () => Promise.resolve([]),
    },
    fileDrops: {
      resolveDroppedFilePaths: () => Promise.resolve([]),
      copyDroppedFilePaths: (paths) => Promise.resolve(paths),
      readNativeClipboardFilePaths: () => Promise.resolve([]),
    },
    fileSave: null,
    tokenStore: {
      getSignInStorageLow: () => Promise.resolve(false),
      subscribeSignInStorageLow: () => ({ dispose: () => undefined }),
      get: () => Promise.resolve(null),
      signIn: () => Promise.resolve("saved" as const),
      rotate: () =>
        Promise.resolve({
          outcome: "deleted" as const,
          pair: null,
          diskPressure: null,
          rejection: null,
        }),
      delete: () => Promise.resolve(),
      deleteIfToken: () => Promise.resolve("kept" as const),
      subscribe: () => ({ dispose: () => undefined }),
      migrateLegacyCredentials: () =>
        Promise.resolve("identity-unknown" as const),
    },
    onLocalHostChange: () => ({ dispose: () => undefined }),
    onLocalHostUnresponsive: () => ({ dispose: () => undefined }),
    onSystemResumed: () => ({ dispose: () => undefined }),
    onSystemSuspended: () => ({ dispose: () => undefined }),
    onVoiceTrayAction: () => ({ dispose: () => undefined }),
    onNetworkPathChanged: () => ({ dispose: () => undefined }),
    getVoiceAvailability: () =>
      Promise.resolve({
        kind: "ok" as const,
        available: false,
        voiceSelection: null,
      }),
    mintVoiceSession: () => Promise.resolve({ kind: "dormant" as const }),
    endVoiceSession: () =>
      Promise.resolve({ kind: "ok" as const, closedAt: null }),
    setVoiceSessionLive: () => Promise.resolve(),
    setVoiceSessionIndicator: () => Promise.resolve(),
    requestHostRespawn: () => Promise.resolve({ kind: "restarted" as const }),
    forceRestartUnresponsiveHost: () =>
      Promise.resolve({ kind: "restarted" as const }),
    getLastKnownLocalHostId: () => Promise.resolve(null),
    service: null,
    traycerCli: null,
    migration: null,
    hostManagement: null,
    hostTray: null,
    hostLifecycle: null,
    zoom: null,
    deliveredNotifications: null,
    pushPermission: null,
    appIconBadge: null,
    systemBack: null,
    statusBarTap: null,
    deviceDictation: null,
  };
}

function keepFirstOtherHostFreeze(
  harness: SupportBridgeHarness,
): (
  input: DesktopSupportFreezeOtherHostLogsInput,
) => Promise<DesktopSupportFreezeOtherHostLogsResult> {
  const firstByReportId = new Map<
    string,
    DesktopSupportFreezeOtherHostLogsResult
  >();
  return (input) => {
    harness.freezeOtherHostLogCalls.push(input);
    const kept = firstByReportId.get(input.reportId);
    if (kept !== undefined) return Promise.resolve(kept);
    return Promise.resolve(harness.answerFreezeOtherHostLogs(input)).then(
      (result) => {
        const already = firstByReportId.get(input.reportId);
        if (already !== undefined) return already;
        firstByReportId.set(input.reportId, result);
        return result;
      },
    );
  };
}

function createRunnerHost(
  harness: SupportBridgeHarness,
): IRunnerHost & { readonly support: DesktopSupportBridge } {
  return Object.assign(createBaseRunnerHost(), {
    openExternalLink: (url: string) => harness.openExternalLink(url),
    support: {
      getSnapshot: () => Promise.resolve(harness.snapshot),
      revealLog: (target: DesktopSupportLogTarget) =>
        Promise.resolve({ target, path: "" }),
      submitReport: (form: DesktopReportIssueForm) => {
        harness.submittedForms.push(form);
        return harness.submitReport(form);
      },
      tailLog: () => {
        harness.tailLogCalls += 1;
        return Promise.resolve({
          target: "desktop" as const,
          path: "",
          lines: [],
          truncated: false,
        });
      },
      freezeEvidence: () =>
        Promise.resolve({
          reportId: "rpt_frozen",
          contactEmail: harness.snapshot.user.email,
        }),
      discardFrozenEvidence: () => Promise.resolve(),
      readFrozenLogTail: (input: {
        readonly draftId: number;
        readonly target: DesktopSupportLogTarget;
      }) => {
        harness.frozenLogReads.push(input);
        const lines =
          input.target === "desktop"
            ? harness.frozenDesktopLines
            : harness.frozenHostLines;
        return Promise.resolve({
          target: input.target,
          path: `/tmp/frozen-${input.target}.log`,
          lines,
          truncated: false,
        });
      },
      freezeOtherHostLogs: keepFirstOtherHostFreeze(harness),
      saveDiagnosticBundle: (form: DesktopReportIssueForm) => {
        harness.savedBundles.push(form);
        return Promise.resolve({ path: "/tmp/bundle.json" });
      },
      getFingerprintOccurrence: () => Promise.resolve(null),
      buildPublicDraft: (form: DesktopReportIssueForm) =>
        harness.buildPublicDraft(form),
    },
  });
}

function buildRouter(runnerHost: IRunnerHost) {
  const rootRoute = createRootRoute({
    component: () => (
      <RunnerHostProvider runnerHost={runnerHost}>
        <ReportIssueDialogHost />
      </RunnerHostProvider>
    ),
  });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => null,
  });
  return createRouter({
    routeTree: rootRoute.addChildren([indexRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
}

function renderReportIssueDialog(runnerHost: IRunnerHost) {
  const router = buildRouter(runnerHost);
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
}

async function flushDialogEffects(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 5; i += 1) {
      await Promise.resolve();
    }
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  });
}

function resetStores(): void {
  useDesktopDialogStore.getState().close();
  useDesktopDialogStore.setState({
    reportIssueAvailable: false,
    reportIssueDraftId: 0,
    lastConfirmedReport: null,
    reportIssueDraftContext: null,
    reportIssueContext: null,
  });
  __resetSupportContextRegistryForTests();
}

function openManualReport(): void {
  useDesktopDialogStore.getState().openReportIssue();
}

function openErrorTriggeredReport(): void {
  const capture = captureReportIssueError({
    error: new Error("chat.subscribe timed out"),
    componentStack: "in ChatRuntime",
    errorCode: "RPC_ERROR",
    sourceAction: "chat.subscribe",
  });
  const draft = createReportIssueDraftContext({
    title: "Something went wrong",
    message: "The host returned an unexpected response.",
    code: "RPC_ERROR",
    source: "Epic canvas",
    capture,
  });
  useDesktopDialogStore.getState().openReportIssueDraft(draft);
}

function bugIntentField() {
  return screen.getByRole("textbox", {
    name: "What were you trying to do, and what went wrong?",
  });
}

function errorIntentField() {
  return screen.getByRole("textbox", {
    name: "What were you trying to do?",
  });
}

function ideaIntentField() {
  return screen.getByRole("textbox", {
    name: "What's your idea?",
  });
}

function otherIntentField() {
  return screen.getByRole("textbox", {
    name: "What's on your mind?",
  });
}

// VITE_TRAYCER_OSS_REPO is empty in unit tests, so buildGitHubIssueUrl returns
// a path-only string (`/issues/new?...`) that `new URL(url)` rejects. Parse
// the query string directly.
function paramsOfOpenedLink(url: string): URLSearchParams {
  const queryStart = url.indexOf("?");
  if (queryStart < 0) return new URLSearchParams();
  return new URLSearchParams(url.slice(queryStart + 1));
}

function switchState(name: string): string | null {
  return screen.getByRole("switch", { name }).getAttribute("data-state");
}

async function submitSatisfiedManualBug(intent: string): Promise<void> {
  fireEvent.change(bugIntentField(), { target: { value: intent } });
  fireEvent.click(screen.getByRole("button", { name: "Send report" }));
  expect(
    await screen.findByRole("heading", { name: "Report sent" }),
  ).not.toBeNull();
}

function lastSubmittedForm(
  harness: SupportBridgeHarness,
): DesktopReportIssueForm {
  const form = harness.submittedForms.at(-1);
  if (form === undefined) {
    throw new Error("Expected at least one submitted form.");
  }
  return form;
}

function lastToastErrorOptions(): {
  readonly description: string | undefined;
  readonly actionLabel: string | undefined;
} {
  const calls = vi.mocked(toast.error).mock.calls;
  if (calls.length === 0) {
    return { description: undefined, actionLabel: undefined };
  }
  const options = calls[calls.length - 1]?.[1];
  if (options === undefined) {
    return { description: undefined, actionLabel: undefined };
  }
  const description =
    typeof options.description === "string" ? options.description : undefined;
  const action = options.action;
  const actionLabel =
    action !== undefined &&
    action !== null &&
    typeof action === "object" &&
    "label" in action &&
    typeof action.label === "string"
      ? action.label
      : undefined;
  return { description, actionLabel };
}

describe("Report issue capture dialog (deep interactions)", () => {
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
    vi.restoreAllMocks();
  });

  describe("gate focus behavior (D7)", () => {
    it("blocks an empty manual bug submit, focuses intent, shows gate copy, and tracks report_issue_blocked", async () => {
      const track = vi.spyOn(Analytics.getInstance(), "track");
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: undefined,
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      fireEvent.click(screen.getByRole("button", { name: "Send report" }));

      expect(
        await screen.findByText(
          "Add a sentence, a screenshot, or pick where it happened - we need at least one to act on the report.",
        ),
      ).not.toBeNull();
      await waitFor(() => {
        expect(document.activeElement).toBe(bugIntentField());
      });
      expect(harness.submittedForms).toEqual([]);
      expect(track).toHaveBeenCalledWith(AnalyticsEvent.ReportIssueBlocked, {
        report_type: "bug",
        blocked_action: "send",
      });
    });

    it("satisfies the gate by typing intent and successfully submits on resubmit", async () => {
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: undefined,
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      fireEvent.click(screen.getByRole("button", { name: "Send report" }));
      await screen.findByText(
        "Add a sentence, a screenshot, or pick where it happened - we need at least one to act on the report.",
      );

      fireEvent.change(bugIntentField(), {
        target: { value: "Sending a message hangs forever" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Send report" }));

      expect(
        await screen.findByRole("heading", { name: "Report sent" }),
      ).not.toBeNull();
      expect(lastSubmittedForm(harness).intent).toBe(
        "Sending a message hangs forever",
      );
    });

    it("satisfies the gate for idea/other with an attached image and empty intent text", async () => {
      // Mirror the "satisfies the gate by typing intent" shape, but evidence
      // is a screenshot instead of typed text (hasImages).
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: undefined,
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      fireEvent.click(screen.getByRole("radio", { name: "Idea" }));
      fireEvent.click(screen.getByRole("button", { name: "Send report" }));
      await screen.findByText(
        "Add a sentence or a screenshot - we need at least one to act on the report.",
      );
      expect(harness.submittedForms).toEqual([]);

      await attachPngAndWaitForThumbnail("idea-shot.png");
      expect(
        await screen.findByRole("img", { name: "idea-shot.png" }),
      ).not.toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Send report" }));

      expect(
        await screen.findByRole("heading", { name: "Report sent" }),
      ).not.toBeNull();
      expect(
        screen.queryByText(
          "Add a sentence or a screenshot - we need at least one to act on the report.",
        ),
      ).toBeNull();
      const form = lastSubmittedForm(harness);
      expect(form.type).toBe("idea");
      expect(form.intent).toBe("");
      expect(form.images).toHaveLength(1);
      expect(form.images[0]?.fileName).toBe("idea-shot.png");
      expect(form.images[0]?.mimeType).toBe("image/png");
      expect(form.images[0]?.bytes).toBeInstanceOf(ArrayBuffer);
      expect(form.images[0]?.bytes.byteLength).toBeGreaterThan(0);
    });

    it("satisfies the gate by actively changing the location selector (not the pre-filled current value)", async () => {
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: undefined,
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      // Pre-filled "current" location alone must not satisfy the gate.
      fireEvent.click(screen.getByRole("button", { name: "Send report" }));
      await screen.findByText(
        "Add a sentence, a screenshot, or pick where it happened - we need at least one to act on the report.",
      );
      expect(harness.submittedForms).toEqual([]);

      fireEvent.click(screen.getByRole("combobox"));
      fireEvent.click(await screen.findByRole("option", { name: "Chat" }));
      fireEvent.click(screen.getByRole("button", { name: "Send report" }));

      expect(
        await screen.findByRole("heading", { name: "Report sent" }),
      ).not.toBeNull();
      expect(lastSubmittedForm(harness).location).toBe("Chat");
      expect(lastSubmittedForm(harness).intent).toBe("");
    });

    it("gates idea/other on text only (no location channel) and tracks the selected type", async () => {
      const track = vi.spyOn(Analytics.getInstance(), "track");
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: undefined,
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      fireEvent.click(screen.getByRole("radio", { name: "Idea" }));
      expect(screen.queryByText("Where did this happen?")).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Send report" }));
      expect(
        await screen.findByText(
          "Add a sentence or a screenshot - we need at least one to act on the report.",
        ),
      ).not.toBeNull();
      expect(track).toHaveBeenCalledWith(AnalyticsEvent.ReportIssueBlocked, {
        report_type: "idea",
        blocked_action: "send",
      });

      fireEvent.change(ideaIntentField(), {
        target: { value: "A keyboard shortcut for forking chats" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Send report" }));
      expect(
        await screen.findByRole("heading", { name: "Report sent" }),
      ).not.toBeNull();
      expect(lastSubmittedForm(harness).type).toBe("idea");
    });

    it("never blocks an error-triggered open even with empty intent", async () => {
      const track = vi.spyOn(Analytics.getInstance(), "track");
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: undefined,
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openErrorTriggeredReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      expect(errorIntentField()).not.toBeNull();
      expect((errorIntentField() as HTMLTextAreaElement).value).toBe("");
      fireEvent.click(screen.getByRole("button", { name: "Send report" }));

      expect(
        await screen.findByRole("heading", { name: "Report sent" }),
      ).not.toBeNull();
      const blockedCalls = track.mock.calls.filter(
        (call) => call[0] === AnalyticsEvent.ReportIssueBlocked,
      );
      expect(blockedCalls).toEqual([]);
      expect(harness.submittedForms).toHaveLength(1);
    });

    it("shows the soft sub-20-char hint without blocking submit", async () => {
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: undefined,
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      fireEvent.change(bugIntentField(), { target: { value: "short text" } });
      expect(
        screen.getByText(
          "A little more detail helps - one short sentence is usually enough.",
        ),
      ).not.toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Send report" }));
      expect(
        await screen.findByRole("heading", { name: "Report sent" }),
      ).not.toBeNull();
      expect(
        screen.queryByText(
          "A little more detail helps - one short sentence is usually enough.",
        ),
      ).toBeNull();
    });

    it("hides the soft hint once intent is long enough", async () => {
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: undefined,
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      fireEvent.change(bugIntentField(), { target: { value: "short" } });
      expect(
        screen.getByText(
          "A little more detail helps - one short sentence is usually enough.",
        ),
      ).not.toBeNull();

      fireEvent.change(bugIntentField(), {
        target: { value: "This sentence is definitely longer than twenty." },
      });
      expect(
        screen.queryByText(
          "A little more detail helps - one short sentence is usually enough.",
        ),
      ).toBeNull();
    });
  });

  describe("consent toggles", () => {
    it("shows consent details immediately for error-triggered and manual opens", async () => {
      const errorHarness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: undefined,
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openErrorTriggeredReport();
      renderReportIssueDialog(createRunnerHost(errorHarness));
      await flushDialogEffects();

      expect(switchState("Include App log tail")).toBe("checked");
      expect(switchState("Include Host log tail")).toBe("checked");
      expect(screen.queryByRole("button", { name: "details" })).toBeNull();

      cleanup();
      resetStores();

      const manualHarness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: undefined,
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(manualHarness));
      await flushDialogEffects();

      expect(switchState("Include App log tail")).toBe("checked");
      expect(switchState("Include Host log tail")).toBe("checked");
      expect(switchState("Include browser diagnostics")).toBe("checked");
      expect(screen.queryByRole("button", { name: "details" })).toBeNull();
    });

    it("defaults app and host logs OFF for idea/other and back ON for bug unless touched", async () => {
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: undefined,
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      expect(switchState("Include App log tail")).toBe("checked");

      fireEvent.click(screen.getByRole("radio", { name: "Idea" }));
      expect(switchState("Include App log tail")).toBe("unchecked");
      expect(switchState("Include Host log tail")).toBe("unchecked");
      expect(switchState("Include browser diagnostics")).toBe("checked");

      fireEvent.click(screen.getByRole("radio", { name: "Bug" }));
      expect(switchState("Include App log tail")).toBe("checked");
      expect(switchState("Include Host log tail")).toBe("checked");
      expect(switchState("Include browser diagnostics")).toBe("checked");

      // User-touched toggle must not be clobbered by a later type switch.
      fireEvent.click(
        screen.getByRole("switch", { name: "Include App log tail" }),
      );
      expect(switchState("Include App log tail")).toBe("unchecked");
      fireEvent.click(screen.getByRole("radio", { name: "Idea" }));
      expect(switchState("Include App log tail")).toBe("unchecked");
      fireEvent.click(screen.getByRole("radio", { name: "Bug" }));
      expect(switchState("Include App log tail")).toBe("unchecked");
    });

    it("keeps a browser diagnostics opt-out across a type switch", async () => {
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: undefined,
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      expect(switchState("Include browser diagnostics")).toBe("checked");

      fireEvent.click(
        screen.getByRole("switch", { name: "Include browser diagnostics" }),
      );
      expect(switchState("Include browser diagnostics")).toBe("unchecked");

      fireEvent.click(screen.getByRole("radio", { name: "Idea" }));
      expect(switchState("Include browser diagnostics")).toBe("unchecked");
      fireEvent.click(screen.getByRole("radio", { name: "Bug" }));
      expect(switchState("Include browser diagnostics")).toBe("unchecked");
    });

    it("submits includeDesktopLog/includeHostLog:false when the user toggles logs off", async () => {
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: undefined,
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      fireEvent.click(
        screen.getByRole("switch", { name: "Include App log tail" }),
      );
      fireEvent.click(
        screen.getByRole("switch", { name: "Include Host log tail" }),
      );
      fireEvent.change(bugIntentField(), {
        target: { value: "Logs should be withheld from this report" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Send report" }));

      await screen.findByRole("heading", { name: "Report sent" });
      const form = lastSubmittedForm(harness);
      expect(form.includeDesktopLog).toBe(false);
      expect(form.includeHostLog).toBe(false);
    });

    it("defaults includeBrowserDiagnostics on and submits false when the user opts out", async () => {
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: undefined,
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      expect(switchState("Include browser diagnostics")).toBe("checked");
      fireEvent.click(
        screen.getByRole("switch", { name: "Include browser diagnostics" }),
      );
      fireEvent.change(bugIntentField(), {
        target: { value: "Browser diagnostics were opted out" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Send report" }));

      await screen.findByRole("heading", { name: "Report sent" });
      const form = lastSubmittedForm(harness);
      expect(form.includeBrowserDiagnostics).toBe(false);
    });

    it("shows the private follow-up email and retains allowContact:true on the wire", async () => {
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: undefined,
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openErrorTriggeredReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      expect(
        screen.getByText(/Your email \(test@example.com\) is included/),
      ).not.toBeNull();
      expect(screen.queryByRole("checkbox")).toBeNull();
      // Diagnostics default on; toggle off so includeDiagnostics is false.
      // main is the sole authority on what that gates - the request still
      // carries privateDiagnostics regardless of the toggle.
      fireEvent.click(
        screen.getByRole("switch", {
          name: "Diagnostics (crash context, versions, provider info)",
        }),
      );
      fireEvent.click(screen.getByRole("button", { name: "Send report" }));

      await screen.findByRole("heading", { name: "Report sent" });
      const form = lastSubmittedForm(harness);
      expect(form.allowContact).toBe(true);
      expect(form.includeBrowserDiagnostics).toBe(true);
      expect(form.includeDiagnostics).toBe(false);
      expect(form.privateDiagnostics).toBeDefined();
    });

    it("shows the frozen draft email when the later snapshot differs", async () => {
      const harness = createSupportBridgeHarness({
        snapshot: {
          ...baseSnapshot,
          user: { ...baseSnapshot.user, email: "snapshot@traycer.ai" },
        },
        submitReport: undefined,
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      const runnerHost = createRunnerHost(harness);
      const support = runnerHost.support;
      openManualReport();
      renderReportIssueDialog(
        Object.assign(runnerHost, {
          support: {
            ...support,
            freezeEvidence: () =>
              Promise.resolve({
                reportId: "rpt_frozen",
                contactEmail: "frozen@traycer.ai",
              }),
          },
        }),
      );

      expect(
        await screen.findByText(/Your email \(frozen@traycer.ai\) is included/),
      ).not.toBeNull();
      expect(screen.queryByText(/snapshot@traycer.ai/)).toBeNull();
    });

    it("shows no follow-up email copy when signed out", async () => {
      const harness = createSupportBridgeHarness({
        snapshot: {
          ...baseSnapshot,
          user: {
            status: "signed-out",
            userName: null,
            email: null,
          },
        },
        submitReport: undefined,
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      expect(screen.queryByText(/Your email \(/)).toBeNull();
      expect(screen.queryByRole("checkbox")).toBeNull();
    });

    it("reads frozen log tails via support.readFrozenLogTail (not tailLog) and renders the lines", async () => {
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: undefined,
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: ["frozen desktop A", "frozen desktop B"],
        frozenHostLines: undefined,
      });
      openErrorTriggeredReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      // The view control sits next to each log switch; first is App log tail.
      const viewButtons = screen.getAllByRole("button", { name: "view" });
      fireEvent.click(viewButtons[0]);

      await waitFor(() => {
        expect(harness.frozenLogReads).toEqual([
          {
            draftId: useDesktopDialogStore.getState().reportIssueDraftId,
            target: "desktop",
          },
        ]);
      });
      expect(harness.tailLogCalls).toBe(0);
      expect(await screen.findByText(/frozen desktop A/)).not.toBeNull();
      expect(screen.getByText(/frozen desktop B/)).not.toBeNull();
    });
  });

  describe("type-chip routing", () => {
    it("updates the intent label and shows the location selector only for manual bug", async () => {
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: undefined,
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      expect(bugIntentField()).not.toBeNull();
      expect(screen.getByText("Where did this happen?")).not.toBeNull();
      // Manual opens never show frequency chips, even on bug.
      expect(screen.queryByText("How often?")).toBeNull();
      expect(screen.queryByRole("button", { name: "Once" })).toBeNull();

      fireEvent.click(screen.getByRole("radio", { name: "Idea" }));
      expect(ideaIntentField()).not.toBeNull();
      expect(screen.queryByText("Where did this happen?")).toBeNull();
      expect(screen.queryByText("How often?")).toBeNull();

      fireEvent.click(screen.getByRole("radio", { name: "Something else" }));
      expect(otherIntentField()).not.toBeNull();
      expect(screen.queryByText("Where did this happen?")).toBeNull();
    });

    it("submits the selected type field end-to-end", async () => {
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: undefined,
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      fireEvent.click(screen.getByRole("radio", { name: "Something else" }));
      fireEvent.change(otherIntentField(), {
        target: { value: "I am not sure how to categorize this" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Send report" }));
      await screen.findByRole("heading", { name: "Report sent" });
      expect(lastSubmittedForm(harness).type).toBe("other");
    });

    it("shows frequency chips only for error-triggered opens (never for manual)", async () => {
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: undefined,
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openErrorTriggeredReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      expect(screen.getByText("How often?")).not.toBeNull();
      expect(screen.getByRole("button", { name: "Once" })).not.toBeNull();
      expect(screen.getByRole("button", { name: "Not sure" })).not.toBeNull();
      // Error-triggered opens have no type chips / location selector.
      expect(screen.queryByRole("radio", { name: "Bug" })).toBeNull();
      expect(screen.queryByText("Where did this happen?")).toBeNull();
    });
  });

  describe("route template labeling (KB3)", () => {
    it("shows a human label for the route template in the expanded evidence review, never the raw path", async () => {
      setSupportContextSnapshot({ routeTemplate: knownField("/") });
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: undefined,
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openErrorTriggeredReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      fireEvent.click(screen.getByRole("button", { name: "Review" }));
      expect(screen.getByText("Where")).not.toBeNull();
      expect(screen.getByText("Start page")).not.toBeNull();
    });

    it("shows the typed label for the current route on a plain manual open, never 'Current location' (ADV-L6)", async () => {
      // The plain manual open never assembles a `draftContext` at all
      // (`openReportIssue()` sets it to null) - this is the actual repro:
      // the current-location option must still read the live registry.
      setSupportContextSnapshot({ routeTemplate: knownField("/") });
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: undefined,
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      fireEvent.click(screen.getByRole("combobox"));
      expect(
        await screen.findByRole("option", { name: "Start page (current)" }),
      ).not.toBeNull();
      expect(
        screen.queryByRole("option", { name: "Current location (current)" }),
      ).toBeNull();
      expect(screen.queryByRole("option", { name: "/ (current)" })).toBeNull();
    });

    it("falls back to the shared generic label, never 'Current location', when the registry never observed a route", async () => {
      // `setSupportContextSnapshot` untouched this test - the registry stays
      // at its all-`unavailable` reset state.
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: undefined,
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      fireEvent.click(screen.getByRole("combobox"));
      expect(
        await screen.findByRole("option", { name: "This screen (current)" }),
      ).not.toBeNull();
      expect(
        screen.queryByRole("option", { name: "Current location (current)" }),
      ).toBeNull();
    });

    it("labels a route template named like an inherited member with the shared generic label", async () => {
      setSupportContextSnapshot({ routeTemplate: knownField("constructor") });
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: undefined,
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      fireEvent.click(screen.getByRole("combobox"));
      expect(
        await screen.findByRole("option", { name: "This screen (current)" }),
      ).not.toBeNull();
    });
  });

  describe("delivery states", () => {
    it("renders the delivered confirmation with a copyable report id", async () => {
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: () =>
          Promise.resolve({ status: "delivered", reportId: "rpt_delivered" }),
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();
      await submitSatisfiedManualBug("delivered path works");

      expect(screen.getByText(/rpt_delivered/)).not.toBeNull();
      expect(
        screen.getByRole("button", { name: "Copy report ID" }),
      ).not.toBeNull();
      expect(
        screen.getByRole("button", { name: "Also post publicly on GitHub" }),
      ).not.toBeNull();
    });

    it("keeps the dialog open on unconfirmed with honest copy and a preview-gated GitHub fallback", async () => {
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: () =>
          Promise.resolve({
            status: "unconfirmed",
            reportId: "rpt_unconfirmed",
          }),
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      fireEvent.change(bugIntentField(), {
        target: { value: "Unconfirmed delivery should not claim failure" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Send report" }));

      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain(
        "We could not confirm your report was uploaded",
      );
      expect(useDesktopDialogStore.getState().activeDialog).toBe(
        "report-issue",
      );
      expect(
        screen.getByRole("button", { name: "Report on GitHub instead" }),
      ).not.toBeNull();
      expect(screen.getByRole("button", { name: "Try again" })).not.toBeNull();
      expect(harness.openedLinks).toEqual([]);

      // Fallback must go through the publish PREVIEW, never open immediately.
      fireEvent.click(
        screen.getByRole("button", { name: "Report on GitHub instead" }),
      );
      expect(
        await screen.findByRole("heading", {
          name: "Preview the public issue",
        }),
      ).not.toBeNull();
      expect(harness.openedLinks).toEqual([]);
    });

    it("retries an unconfirmed submit with Try again using the same form state", async () => {
      let calls = 0;
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: () => {
          calls += 1;
          if (calls === 1) {
            return Promise.resolve({
              status: "unconfirmed",
              reportId: "rpt_unconfirmed",
            });
          }
          return Promise.resolve({
            status: "delivered",
            reportId: "rpt_unconfirmed",
          });
        },
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      const intent = "Retry keeps the typed intent";
      fireEvent.change(bugIntentField(), { target: { value: intent } });
      fireEvent.click(screen.getByRole("button", { name: "Send report" }));
      await screen.findByRole("alert");
      expect(screen.getByDisplayValue(intent)).not.toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      expect(
        await screen.findByRole("heading", { name: "Report sent" }),
      ).not.toBeNull();
      expect(calls).toBe(2);
      expect(harness.submittedForms).toHaveLength(2);
      expect(harness.submittedForms[0]?.intent).toBe(intent);
      expect(harness.submittedForms[1]?.intent).toBe(intent);
    });

    it("shows the offline-saved banner on queued with no Try again, but a GitHub fallback", async () => {
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: () =>
          Promise.resolve({ status: "queued", reportId: "rpt_queued" }),
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      fireEvent.change(bugIntentField(), {
        target: { value: "Queued while offline should not claim delivery" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Send report" }));

      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain(
        "it will be sent automatically when the connection returns",
      );
      expect(useDesktopDialogStore.getState().activeDialog).toBe(
        "report-issue",
      );
      expect(
        screen.getByRole("button", { name: "Report on GitHub instead" }),
      ).not.toBeNull();
      // A resend would collapse at ingest against the store's own replay
      // (same event_id) and could only replace a stored report with a
      // dropped one - so, unlike every other non-delivered outcome, queued
      // offers no "Try again".
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
      expect(screen.queryByRole("heading", { name: "Report sent" })).toBeNull();
      expect(harness.openedLinks).toEqual([]);
    });

    it("names the wait on a rate-limited failure with seconds, and keeps the draft with Try again offered", async () => {
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: () =>
          Promise.resolve({
            status: "failed",
            reason: "rate-limited",
            retryAfterSeconds: 30,
          }),
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      const intent = "Rate-limited with a known wait keeps the draft";
      fireEvent.change(bugIntentField(), { target: { value: intent } });
      fireEvent.click(screen.getByRole("button", { name: "Send report" }));

      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain("try again in 30 seconds");
      expect(screen.getByDisplayValue(intent)).not.toBeNull();
      expect(screen.getByRole("button", { name: "Try again" })).not.toBeNull();
      expect(
        screen.getByRole("button", { name: "Report on GitHub instead" }),
      ).not.toBeNull();
      expect(screen.queryByRole("heading", { name: "Report sent" })).toBeNull();
    });

    it("does not invent a number when a rate-limited failure carries no retryAfterSeconds", async () => {
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: () =>
          Promise.resolve({
            status: "failed",
            reason: "rate-limited",
            retryAfterSeconds: null,
          }),
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      const intent = "Rate-limited with no known wait keeps the draft too";
      fireEvent.change(bugIntentField(), { target: { value: intent } });
      fireEvent.click(screen.getByRole("button", { name: "Send report" }));

      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain("try again in a few minutes");
      // No fabricated number: the header was absent and the copy must not
      // pretend the server said something it didn't.
      expect(alert.textContent).not.toMatch(/\d+\s+(second|minute)/);
      expect(screen.getByDisplayValue(intent)).not.toBeNull();
      expect(screen.getByRole("button", { name: "Try again" })).not.toBeNull();
    });

    // 1 is the table's other boundary and the one it used to miss: the header
    // parse rounds a positive delay up, so 1 is the smallest wait that reaches
    // the label at all - and it read as "1 seconds" while the minute branch
    // next to it already singularized.
    it.each([
      [1, "a second"],
      [2, "2 seconds"],
      [30, "30 seconds"],
      [60, "a minute"],
      [61, "2 minutes"],
      [200, "4 minutes"],
    ])(
      "rateLimitWaitLabel boundary: %i seconds reads as '%s'",
      async (retryAfterSeconds, expectedLabel) => {
        const harness = createSupportBridgeHarness({
          snapshot: undefined,
          submitReport: () =>
            Promise.resolve({
              status: "failed",
              reason: "rate-limited",
              retryAfterSeconds,
            }),
          buildPublicDraft: undefined,
          openExternalLink: undefined,
          frozenDesktopLines: undefined,
          frozenHostLines: undefined,
        });
        openManualReport();
        renderReportIssueDialog(createRunnerHost(harness));
        await flushDialogEffects();

        fireEvent.change(bugIntentField(), {
          target: { value: `Boundary case ${String(retryAfterSeconds)}` },
        });
        fireEvent.click(screen.getByRole("button", { name: "Send report" }));

        const alert = await screen.findByRole("alert");
        expect(alert.textContent).toContain(`try again in ${expectedLabel}`);
      },
    );

    it("renders the failed delivery banner with the same retry/fallback shape", async () => {
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: () =>
          Promise.resolve({ status: "failed", reason: "error" }),
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      fireEvent.change(bugIntentField(), {
        target: { value: "Failed delivery should keep the form" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Send report" }));

      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toBe(
        "Your report could not be sent. Nothing was lost - it is still here.",
      );
      expect(
        screen.getByRole("button", { name: "Report on GitHub instead" }),
      ).not.toBeNull();
      expect(screen.getByRole("button", { name: "Try again" })).not.toBeNull();
      expect(
        screen.getByDisplayValue("Failed delivery should keep the form"),
      ).not.toBeNull();
      expect(harness.openedLinks).toEqual([]);

      fireEvent.click(
        screen.getByRole("button", { name: "Report on GitHub instead" }),
      );
      expect(
        await screen.findByRole("heading", {
          name: "Preview the public issue",
        }),
      ).not.toBeNull();
      expect(harness.openedLinks).toEqual([]);
    });

    it("maps a rejected submitReport promise to the same failed retry/fallback shape", async () => {
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: () => Promise.reject(new Error("IPC bridge exploded")),
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      fireEvent.change(bugIntentField(), {
        target: { value: "Rejected promise should not be a dead end" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Send report" }));

      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toBe(
        "Your report could not be sent. Nothing was lost - it is still here.",
      );
      expect(
        screen.getByRole("button", { name: "Report on GitHub instead" }),
      ).not.toBeNull();
      expect(screen.getByRole("button", { name: "Try again" })).not.toBeNull();
      expect(
        screen.getByDisplayValue("Rejected promise should not be a dead end"),
      ).not.toBeNull();
      expect(harness.openedLinks).toEqual([]);
    });

    it("states unavailable up front with no Send round-trip when privateDeliveryAvailable is false", async () => {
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
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      expect(
        screen.getByText(
          "Private reporting is not available in this build. You can save a diagnostic bundle and open a GitHub issue instead.",
        ),
      ).not.toBeNull();
      expect(screen.queryByRole("button", { name: "Send report" })).toBeNull();
      expect(
        screen.getByRole("button", { name: "Save diagnostic bundle" }),
      ).not.toBeNull();
      expect(
        screen.getByRole("button", { name: "Open a GitHub issue" }),
      ).not.toBeNull();
      expect(screen.queryByText(/Your email \(/)).toBeNull();
      expect(screen.queryByRole("checkbox")).toBeNull();
      expect(harness.submittedForms).toEqual([]);
    });

    it("fails closed when the support snapshot cannot be loaded", async () => {
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: () => {
          throw new Error("submitReport must not be called without a snapshot");
        },
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      const runnerHost = createRunnerHost(harness);
      const support = runnerHost.support;
      openManualReport();
      renderReportIssueDialog(
        Object.assign(runnerHost, {
          support: {
            ...support,
            getSnapshot: () => Promise.reject(new Error("snapshot failed")),
          },
        }),
      );

      expect(
        await screen.findByText(
          "Private reporting is not available in this build. You can save a diagnostic bundle and open a GitHub issue instead.",
        ),
      ).not.toBeNull();
      expect(screen.queryByRole("button", { name: "Send report" })).toBeNull();
      expect(harness.submittedForms).toEqual([]);
    });

    it("fails closed to public and bundle fallbacks when evidence freezing fails", async () => {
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
      const runnerHost = createRunnerHost(harness);
      const support = runnerHost.support;
      openManualReport();
      renderReportIssueDialog(
        Object.assign(runnerHost, {
          support: {
            ...support,
            freezeEvidence: () =>
              Promise.reject(new Error("could not freeze evidence")),
          },
        }),
      );

      expect(
        await screen.findByText(
          "We couldn't prepare private evidence for this report. Nothing was sent; you can still save a diagnostic bundle or open a GitHub issue.",
        ),
      ).not.toBeNull();
      expect(screen.queryByRole("button", { name: "Send report" })).toBeNull();
      expect(
        screen.getByRole("button", { name: "Save diagnostic bundle" }),
      ).not.toBeNull();
      expect(
        screen.getByRole("button", { name: "Open a GitHub issue" }),
      ).not.toBeNull();
      expect(harness.submittedForms).toEqual([]);
    });

    it("renders unavailable after a submit that returns status unavailable", async () => {
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: () => Promise.resolve({ status: "unavailable" }),
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      fireEvent.change(bugIntentField(), {
        target: { value: "Submit-time unavailable path" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Send report" }));

      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain(
        "Private reporting is not available in this build",
      );
      expect(
        screen.getByRole("button", { name: "Save diagnostic bundle" }),
      ).not.toBeNull();
      expect(
        screen.getByRole("button", { name: "Open a GitHub issue" }),
      ).not.toBeNull();
      expect(harness.submittedForms).toHaveLength(1);
    });

    it("blocks 'Open a GitHub issue' and 'Save diagnostic bundle' with no evidence, same as Send (N1)", async () => {
      const harness = createSupportBridgeHarness({
        snapshot: { ...baseSnapshot, privateDeliveryAvailable: false },
        submitReport: undefined,
        buildPublicDraft: () => {
          throw new Error(
            "buildPublicDraft must not be called while the gate is unsatisfied",
          );
        },
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      fireEvent.click(
        screen.getByRole("button", { name: "Open a GitHub issue" }),
      );
      expect(
        await screen.findByText(
          "Add a sentence, a screenshot, or pick where it happened - we need at least one to act on the report.",
        ),
      ).not.toBeNull();
      expect(
        screen.getByRole("heading", { name: "Report an issue" }),
      ).not.toBeNull();

      fireEvent.click(
        screen.getByRole("button", { name: "Save diagnostic bundle" }),
      );
      expect(vi.mocked(toast.success)).not.toHaveBeenCalled();
      expect(
        screen.getByRole("heading", { name: "Report an issue" }),
      ).not.toBeNull();
    });

    it("blocks 'Report on GitHub instead' if the user clears their text after a failed submit (N1)", async () => {
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: () =>
          Promise.resolve({ status: "failed", reason: "error" }),
        buildPublicDraft: () => {
          throw new Error(
            "buildPublicDraft must not be called while the gate is unsatisfied",
          );
        },
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      fireEvent.change(bugIntentField(), {
        target: { value: "Failed delivery, about to clear this" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Send report" }));
      await screen.findByRole("alert");

      fireEvent.change(bugIntentField(), { target: { value: "" } });
      fireEvent.click(
        screen.getByRole("button", { name: "Report on GitHub instead" }),
      );

      expect(
        await screen.findByText(
          "Add a sentence, a screenshot, or pick where it happened - we need at least one to act on the report.",
        ),
      ).not.toBeNull();
      expect(
        screen.queryByRole("heading", { name: "Preview the public issue" }),
      ).toBeNull();
    });

    it("returns Back from the no-DSN preview to capture, not confirmed (KB1)", async () => {
      const harness = createSupportBridgeHarness({
        snapshot: { ...baseSnapshot, privateDeliveryAvailable: false },
        submitReport: undefined,
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      fireEvent.change(bugIntentField(), {
        target: { value: "No private channel in this build" },
      });
      fireEvent.click(
        screen.getByRole("button", { name: "Open a GitHub issue" }),
      );
      expect(
        await screen.findByRole("heading", {
          name: "Preview the public issue",
        }),
      ).not.toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Back" }));
      expect(
        await screen.findByRole("heading", { name: "Report an issue" }),
      ).not.toBeNull();
      expect(screen.queryByRole("heading", { name: "Report sent" })).toBeNull();
      expect(
        screen.getByDisplayValue("No private channel in this build"),
      ).not.toBeNull();
    });

    it("opens the honest 'GitHub draft opened' state on a no-DSN publish, never the private-send confirmation (KB1)", async () => {
      const harness = createSupportBridgeHarness({
        snapshot: { ...baseSnapshot, privateDeliveryAvailable: false },
        submitReport: undefined,
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      fireEvent.change(bugIntentField(), {
        target: { value: "No private channel, opening GitHub instead" },
      });
      fireEvent.click(
        screen.getByRole("button", { name: "Open a GitHub issue" }),
      );
      await screen.findByRole("heading", { name: "Preview the public issue" });

      fireEvent.click(
        screen.getByRole("button", { name: "Open GitHub draft" }),
      );

      expect(
        await screen.findByRole("heading", { name: "GitHub draft opened" }),
      ).not.toBeNull();
      expect(
        screen.getByText("Nothing was sent from this app."),
      ).not.toBeNull();
      expect(screen.queryByRole("heading", { name: "Report sent" })).toBeNull();
      expect(
        screen.queryByText("Sent privately to the Traycer team."),
      ).toBeNull();
      expect(harness.openedLinks).toHaveLength(1);
    });

    it("opens the honest 'GitHub draft opened' state after a definite failed submit's GitHub fallback, never confirms (KB1)", async () => {
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: () =>
          Promise.resolve({ status: "failed", reason: "error" }),
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      fireEvent.change(bugIntentField(), {
        target: { value: "Failed delivery, falling back to GitHub" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Send report" }));
      await screen.findByRole("alert");

      fireEvent.click(
        screen.getByRole("button", { name: "Report on GitHub instead" }),
      );
      await screen.findByRole("heading", { name: "Preview the public issue" });
      fireEvent.click(
        screen.getByRole("button", { name: "Open GitHub draft" }),
      );

      expect(
        await screen.findByRole("heading", { name: "GitHub draft opened" }),
      ).not.toBeNull();
      expect(screen.queryByRole("heading", { name: "Report sent" })).toBeNull();
    });

    it("still reaches the confirmed screen after an unconfirmed submit's GitHub fallback - a reportId exists, only the upload is unconfirmed (KB1)", async () => {
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: () =>
          Promise.resolve({
            status: "unconfirmed",
            reportId: "rpt_unconf_open",
          }),
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      fireEvent.change(bugIntentField(), {
        target: { value: "Unconfirmed delivery, also opening GitHub" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Send report" }));
      await screen.findByRole("alert");

      fireEvent.click(
        screen.getByRole("button", { name: "Report on GitHub instead" }),
      );
      await screen.findByRole("heading", { name: "Preview the public issue" });
      fireEvent.click(
        screen.getByRole("button", { name: "Open GitHub draft" }),
      );

      expect(
        await screen.findByRole("heading", { name: "Report sent" }),
      ).not.toBeNull();
      expect(screen.getByText(/rpt_unconf_open/)).not.toBeNull();
    });
  });

  describe("confirmation persistence", () => {
    it("toasts the prior report id when a new report replaces a live confirmation (G2)", async () => {
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: () =>
          Promise.resolve({ status: "delivered", reportId: "rpt_prior" }),
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();
      await submitSatisfiedManualBug("first report");

      expect(screen.getByText(/rpt_prior/)).not.toBeNull();
      const priorDraftId = useDesktopDialogStore.getState().reportIssueDraftId;

      act(() => {
        useDesktopDialogStore.getState().openReportIssue();
      });
      await flushDialogEffects();

      expect(vi.mocked(toast.info)).toHaveBeenCalledWith(
        "Your previous report is safe",
        { description: "Report ID rpt_prior" },
      );
      expect(useDesktopDialogStore.getState().reportIssueDraftId).not.toBe(
        priorDraftId,
      );
      // Replacement lands back on capture for a fresh draft.
      expect(
        screen.getByRole("heading", { name: "Report an issue" }),
      ).not.toBeNull();
    });

    it("does not toast when the confirmation is dismissed via Done before a later reopen", async () => {
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: () =>
          Promise.resolve({ status: "delivered", reportId: "rpt_done" }),
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();
      await submitSatisfiedManualBug("done path");

      fireEvent.click(screen.getByRole("button", { name: "Done" }));
      await waitFor(() => {
        expect(useDesktopDialogStore.getState().activeDialog).toBeNull();
      });
      expect(useDesktopDialogStore.getState().lastConfirmedReport).toBeNull();
      vi.mocked(toast.info).mockClear();

      act(() => {
        useDesktopDialogStore.getState().openReportIssue();
      });
      await flushDialogEffects();

      expect(vi.mocked(toast.info)).not.toHaveBeenCalled();
      expect(
        screen.getByRole("heading", { name: "Report an issue" }),
      ).not.toBeNull();
    });

    it("keeps the confirmation when buildPublicDraft rejects from Also post publicly, with a retryable toast", async () => {
      let buildCalls = 0;
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: () =>
          Promise.resolve({ status: "delivered", reportId: "rpt_keep" }),
        buildPublicDraft: () => {
          buildCalls += 1;
          return Promise.reject(new Error("draft build failed"));
        },
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();
      await submitSatisfiedManualBug("preview build failure must not wipe id");

      fireEvent.click(
        screen.getByRole("button", { name: "Also post publicly on GitHub" }),
      );

      await waitFor(() => {
        expect(vi.mocked(toast.error)).toHaveBeenCalledWith(
          "Could not load the GitHub preview",
          expect.anything(),
        );
      });
      const previewError = lastToastErrorOptions();
      expect(previewError.description).toBe(
        "Your report is safe - you can try again. draft build failed",
      );
      expect(previewError.actionLabel).toBe("Try again");
      expect(buildCalls).toBe(1);
      // Confirmation must still be showing with the report id.
      expect(
        screen.getByRole("heading", { name: "Report sent" }),
      ).not.toBeNull();
      expect(screen.getByText(/rpt_keep/)).not.toBeNull();
      expect(harness.openedLinks).toEqual([]);
    });
  });

  describe("preview flow", () => {
    async function reachConfirmedPreview(
      harness: SupportBridgeHarness,
      intent: string,
    ): Promise<void> {
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();
      await submitSatisfiedManualBug(intent);
      fireEvent.click(
        screen.getByRole("button", { name: "Also post publicly on GitHub" }),
      );
      expect(
        await screen.findByRole("heading", {
          name: "Preview the public issue",
        }),
      ).not.toBeNull();
    }

    it("shows the draft title, per-field body, GitHub-account notice, and Back without opening anything", async () => {
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: () =>
          Promise.resolve({ status: "delivered", reportId: "rpt_preview" }),
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      await reachConfirmedPreview(
        harness,
        "Preview body should list bug fields",
      );

      const titleInput = screen.getByLabelText("Title");
      if (!(titleInput instanceof HTMLInputElement)) {
        throw new Error("Expected the preview title input.");
      }
      expect(titleInput.value).toBe("Preview body should list bug fields");
      expect(screen.getByText("What happened")).not.toBeNull();
      expect(screen.getByText("Steps to reproduce")).not.toBeNull();
      expect(
        screen.getByText(/Publishing needs a GitHub account/),
      ).not.toBeNull();
      expect(harness.openedLinks).toEqual([]);

      fireEvent.click(screen.getByRole("button", { name: "Back" }));
      expect(
        await screen.findByRole("heading", { name: "Report sent" }),
      ).not.toBeNull();
      expect(screen.getByText(/rpt_preview/)).not.toBeNull();
      expect(harness.openedLinks).toEqual([]);
    });

    it("feeds the edited title into the opened URL title query param", async () => {
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: () =>
          Promise.resolve({ status: "delivered", reportId: "rpt_title" }),
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      await reachConfirmedPreview(harness, "Original draft title");

      const titleInput = screen.getByLabelText("Title");
      fireEvent.change(titleInput, {
        target: { value: "Edited public title" },
      });
      fireEvent.click(
        screen.getByRole("button", { name: "Open GitHub draft" }),
      );

      await waitFor(() => {
        expect(harness.openedLinks).toHaveLength(1);
      });
      const params = paramsOfOpenedLink(harness.openedLinks[0] ?? "");
      expect(params.get("title")).toBe("Edited public title");
      expect(params.get("template")).toBe("bug_report.yml");
      expect(
        await screen.findByRole("heading", { name: "Report sent" }),
      ).not.toBeNull();
    });

    it("keeps the preview when the final draft rebuild fails, with a retryable toast", async () => {
      // One of the two steps that can fail with the report still in hand: the
      // REBUILD that folds the edited title back through the scrubbing
      // pipeline (the other is the OS handoff, below).
      let builds = 0;
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: () =>
          Promise.resolve({ status: "delivered", reportId: "rpt_openfail" }),
        buildPublicDraft: (form) => {
          builds += 1;
          return builds === 1
            ? Promise.resolve(publicDraftForForm(form))
            : Promise.reject(new Error("no draft"));
        },
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      await reachConfirmedPreview(harness, "Rebuild failure stays on preview");

      fireEvent.click(
        screen.getByRole("button", { name: "Open GitHub draft" }),
      );

      await waitFor(() => {
        expect(vi.mocked(toast.error)).toHaveBeenCalledWith(
          "Could not open the GitHub draft",
          expect.anything(),
        );
      });
      const openError = lastToastErrorOptions();
      expect(openError.description).toBe(
        "Your report is safe - you can try opening it again. no draft",
      );
      expect(openError.actionLabel).toBe("Try again");
      expect(
        screen.getByRole("heading", { name: "Preview the public issue" }),
      ).not.toBeNull();
      expect(harness.openedLinks).toEqual([]);
    });

    it("keeps the preview when the OS handoff itself fails (L1)", async () => {
      // `openLink` is awaited, so a refused handoff rejects the mutation and
      // `onError` keeps the preview with its retry - never the confirmation.
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: () =>
          Promise.resolve({ status: "delivered", reportId: "rpt_handoff" }),
        buildPublicDraft: undefined,
        openExternalLink: () => Promise.reject(new Error("no browser")),
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      await reachConfirmedPreview(harness, "Handoff failure stays on preview");

      fireEvent.click(
        screen.getByRole("button", { name: "Open GitHub draft" }),
      );

      await waitFor(() => {
        expect(vi.mocked(toast.error)).toHaveBeenCalledWith(
          "Could not open the GitHub draft",
          expect.anything(),
        );
      });
      expect(lastToastErrorOptions().actionLabel).toBe("Try again");
      expect(
        screen.getByRole("heading", { name: "Preview the public issue" }),
      ).not.toBeNull();
    });

    it("routes an idea-type report through feature_request.yml fields and template param", async () => {
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: () =>
          Promise.resolve({ status: "delivered", reportId: "rpt_idea" }),
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      fireEvent.click(screen.getByRole("radio", { name: "Idea" }));
      fireEvent.change(ideaIntentField(), {
        target: { value: "Fork chats from the palette" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Send report" }));
      await screen.findByRole("heading", { name: "Report sent" });
      fireEvent.click(
        screen.getByRole("button", { name: "Also post publicly on GitHub" }),
      );
      await screen.findByRole("heading", { name: "Preview the public issue" });

      expect(screen.getByText("Problem / motivation")).not.toBeNull();
      expect(screen.getByText("Proposed solution")).not.toBeNull();
      expect(screen.getByText("Alternatives considered")).not.toBeNull();
      expect(screen.queryByText("What happened")).toBeNull();

      fireEvent.click(
        screen.getByRole("button", { name: "Open GitHub draft" }),
      );
      await waitFor(() => {
        expect(harness.openedLinks).toHaveLength(1);
      });
      const ideaParams = paramsOfOpenedLink(harness.openedLinks[0] ?? "");
      expect(ideaParams.get("template")).toBe("feature_request.yml");
      expect(ideaParams.get("title")).toBe("Fork chats from the palette");
    });

    it("routes an other-type report through general.yml fields and template param", async () => {
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: () =>
          Promise.resolve({ status: "delivered", reportId: "rpt_other" }),
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      fireEvent.click(screen.getByRole("radio", { name: "Something else" }));
      fireEvent.change(otherIntentField(), {
        target: { value: "General feedback about the dark theme" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Send report" }));
      await screen.findByRole("heading", { name: "Report sent" });
      fireEvent.click(
        screen.getByRole("button", { name: "Also post publicly on GitHub" }),
      );
      await screen.findByRole("heading", { name: "Preview the public issue" });

      expect(screen.getByText("Details")).not.toBeNull();
      expect(screen.queryByText("What happened")).toBeNull();
      expect(screen.queryByText("Problem / motivation")).toBeNull();

      fireEvent.click(
        screen.getByRole("button", { name: "Open GitHub draft" }),
      );
      await waitFor(() => {
        expect(harness.openedLinks).toHaveLength(1);
      });
      const otherParams = paramsOfOpenedLink(harness.openedLinks[0] ?? "");
      expect(otherParams.get("template")).toBe("general.yml");
    });
  });

  describe("image attachments (ticket 08 / T5)", () => {
    beforeEach(() => {
      URL.createObjectURL = vi.fn(() => "blob:mock/report-shot");
      URL.revokeObjectURL = vi.fn();
    });

    it("attaches a File via the hidden file input and shows a thumbnail", async () => {
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: undefined,
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      await attachPngAndWaitForThumbnail("from-input.png");

      expect(
        await screen.findByRole("img", { name: "from-input.png" }),
      ).not.toBeNull();
      expect(
        screen.getByRole("button", { name: "Remove from-input.png" }),
      ).not.toBeNull();
    });

    it("attaches via drop on the attachment target", async () => {
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: undefined,
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      const target = screen.getByRole("button", { name: "Attach screenshots" });
      fireEvent.drop(target, {
        dataTransfer: makeFileTransfer([makePngFile("dropped.png")]),
      });

      expect(
        await screen.findByRole("img", { name: "dropped.png" }),
      ).not.toBeNull();
    });

    it("ignores drops while report submission disables attachments", async () => {
      let finishSubmit!: (result: DesktopSubmitReportResult) => void;
      const submitPending = new Promise<DesktopSubmitReportResult>(
        (resolve) => {
          finishSubmit = resolve;
        },
      );
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: () => submitPending,
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();
      fireEvent.change(bugIntentField(), {
        target: { value: "Submitting while a screenshot is dropped" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Send report" }));

      const target = screen.getByRole("button", { name: "Attach screenshots" });
      await waitFor(() => {
        expect(target.getAttribute("aria-disabled")).toBe("true");
      });
      fireEvent.drop(target, {
        dataTransfer: makeFileTransfer([makePngFile("ignored.png")]),
      });
      expect(screen.queryByRole("img", { name: "ignored.png" })).toBeNull();

      finishSubmit({ status: "delivered", reportId: "rpt_test" });
      expect(
        await screen.findByRole("heading", { name: "Report sent" }),
      ).not.toBeNull();
    });

    it("attaches via paste on the attachment target", async () => {
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: undefined,
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      const target = screen.getByRole("button", { name: "Attach screenshots" });
      fireEvent.paste(target, {
        clipboardData: makeFileTransfer([makePngFile("pasted.png")]),
      });

      expect(
        await screen.findByRole("img", { name: "pasted.png" }),
      ).not.toBeNull();
    });

    it("surfaces an attach-time count rejection before any submit attempt", async () => {
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: undefined,
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      await attachPngAndWaitForThumbnail("one.png");
      await attachPngAndWaitForThumbnail("two.png");
      await attachPngAndWaitForThumbnail("three.png");
      await screen.findByRole("img", { name: "three.png" });

      // 4th attach must show the count rejection inline, before Send.
      await attachPngViaFileInput("four.png", { expectThumbnail: false });
      expect(
        await screen.findByText("You can attach up to 3 screenshots."),
      ).not.toBeNull();
      expect(harness.submittedForms).toEqual([]);
      expect(screen.queryByRole("img", { name: "four.png" })).toBeNull();
    });

    it("removes a thumbnail when its remove button is pressed", async () => {
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: undefined,
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      await attachPngAndWaitForThumbnail("removable.png");
      expect(
        await screen.findByRole("img", { name: "removable.png" }),
      ).not.toBeNull();

      fireEvent.click(
        screen.getByRole("button", { name: "Remove removable.png" }),
      );

      await waitFor(() => {
        expect(screen.queryByRole("img", { name: "removable.png" })).toBeNull();
      });
    });

    it("shows the review-warning copy only after the first thumbnail exists", async () => {
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: undefined,
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      const warning =
        "Check images for anything you would not share - screens often show code.";
      expect(screen.queryByText(warning)).toBeNull();

      await attachPngAndWaitForThumbnail("warned.png");
      expect(await screen.findByText(warning)).not.toBeNull();
    });

    it("includes attached image fileName/mimeType/bytes on the submitted form", async () => {
      const track = vi.spyOn(Analytics.getInstance(), "track");
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: undefined,
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      fireEvent.change(bugIntentField(), {
        target: { value: "Bug with a screenshot" },
      });
      await attachPngAndWaitForThumbnail("submit-me.png");
      await screen.findByRole("img", { name: "submit-me.png" });

      fireEvent.click(screen.getByRole("button", { name: "Send report" }));
      expect(
        await screen.findByRole("heading", { name: "Report sent" }),
      ).not.toBeNull();

      const form = lastSubmittedForm(harness);
      expect(form.images).toHaveLength(1);
      expect(form.images[0]?.fileName).toBe("submit-me.png");
      expect(form.images[0]?.mimeType).toBe("image/png");
      expect(form.images[0]?.bytes).toBeInstanceOf(ArrayBuffer);
      expect(form.images[0]?.bytes.byteLength).toBeGreaterThan(0);
      expect(track).toHaveBeenCalledWith(
        AnalyticsEvent.ReportIssuePrivateSubmit,
        {
          outcome: "confirmed",
          blocker: null,
          attachment_count: 1,
        },
      );
    });

    it("sends an image-only report end to end with no typed text (G15)", async () => {
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: undefined,
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      // The gate is satisfied by the image alone (T4/T5: text or image, either
      // satisfies) - Send must complete without ever typing
      // into the intent field.
      await attachPngAndWaitForThumbnail("image-only.png");
      await screen.findByRole("img", { name: "image-only.png" });
      const intentField = bugIntentField();
      if (!(intentField instanceof HTMLTextAreaElement)) {
        throw new Error("Expected the intent textarea.");
      }
      expect(intentField.value).toBe("");

      fireEvent.click(screen.getByRole("button", { name: "Send report" }));
      expect(
        await screen.findByRole("heading", { name: "Report sent" }),
      ).not.toBeNull();

      const form = lastSubmittedForm(harness);
      expect(form.intent).toBe("");
      expect(form.images).toHaveLength(1);
      expect(form.images[0]?.fileName).toBe("image-only.png");
    });

    it("disables Send while an image is mid-ingest so a just-pasted screenshot cannot be silently omitted", async () => {
      const harness = createSupportBridgeHarness({
        snapshot: undefined,
        submitReport: undefined,
        buildPublicDraft: undefined,
        openExternalLink: undefined,
        frozenDesktopLines: undefined,
        frozenHostLines: undefined,
      });
      openManualReport();
      renderReportIssueDialog(createRunnerHost(harness));
      await flushDialogEffects();

      fireEvent.change(bugIntentField(), {
        target: { value: "Send must wait for the ingest to finish" },
      });

      const target = screen.getByRole("button", { name: "Attach screenshots" });
      fireEvent.paste(target, {
        clipboardData: makeFileTransfer([makePngFile("mid-flight.png")]),
      });

      // The file read is still in flight - Send must stay disabled and say why.
      const sendButton = screen.getByRole("button", { name: "Send report" });
      if (!(sendButton instanceof HTMLButtonElement)) {
        throw new Error("Expected the Send report button.");
      }
      expect(sendButton.disabled).toBe(true);
      expect(
        screen.getByText("Adding image... Send is disabled until it finishes."),
      ).not.toBeNull();
      fireEvent.click(sendButton);
      expect(harness.submittedForms).toEqual([]);

      await screen.findByRole("img", { name: "mid-flight.png" });
      await waitFor(() => {
        expect(sendButton.disabled).toBe(false);
      });

      fireEvent.click(sendButton);
      await screen.findByRole("heading", { name: "Report sent" });
      expect(lastSubmittedForm(harness).images).toHaveLength(1);
    });
  });
});

describe("a persisted agent error row's Host identity", () => {
  const HOST_TIMESTAMP = 1_700_000_123_456;
  const CLICK_TIME = 1_700_000_999_000;
  const TURN_ID = "turn:5f0c9a1e-row-identity";

  beforeEach(() => {
    window.localStorage.clear();
    resetStores();
  });

  afterEach(() => {
    cleanup();
    resetStores();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("reaches the private cause and never the public prefill or public fields", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(CLICK_TIME);
    const draft = buildReportIssueDraftContext(
      createReportIssueContext({
        title: "Agent error",
        message: null,
        code: null,
        source: "Chat",
      }),
      capturePersistedAgentError({
        message: "Rate limited.",
        code: "rate_limit",
        recoverable: false,
        hostTimestamp: HOST_TIMESTAMP,
        turnId: TURN_ID,
      }),
    );
    vi.useRealTimers();
    useDesktopDialogStore.getState().openReportIssueDraft(draft);
    const harness = createSupportBridgeHarness({
      snapshot: undefined,
      submitReport: undefined,
      buildPublicDraft: undefined,
      openExternalLink: undefined,
      frozenDesktopLines: undefined,
      frozenHostLines: undefined,
    });
    renderReportIssueDialog(createRunnerHost(harness));
    await flushDialogEffects();
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    fireEvent.click(screen.getByRole("button", { name: "Send report" }));
    await screen.findByRole("heading", { name: "Report sent" });

    const form = lastSubmittedForm(harness);
    expect(form.privateDiagnostics?.cause).toEqual(
      expect.objectContaining({
        hostTimestamp: HOST_TIMESTAMP,
        turnId: TURN_ID,
        timestamp: CLICK_TIME,
      }),
    );

    const { privateDiagnostics: _private, ...publicFields } = form;
    const publicPart = JSON.stringify({
      prefill: draft.publicPrefill,
      fields: publicFields,
    });
    expect(publicPart).not.toContain(TURN_ID);
    expect(publicPart).not.toContain(String(HOST_TIMESTAMP));
  });
});

describe("evidence review shows the whole error message", () => {
  const SETTLED_NOTICE: RoutingSettledNotice = {
    title: "Routing stopped",
    message: "Every account and model that could take this turn said no.",
    details: [{ label: "Tried", value: "2 accounts" }],
    receipt: {
      causeLabel: "Rate limit reached",
      steps: [
        {
          kind: "switch",
          providerLabel: "Claude Code",
          modelLabel: "claude-sonnet-4",
          profileLabel: "Work",
          resumedAt: null,
          endedLabel: "rate limited",
        },
        {
          kind: "wait",
          providerLabel: "Claude Code",
          modelLabel: "claude-sonnet-4",
          profileLabel: "Personal 3",
          resumedAt: Date.UTC(2026, 5, 15, 1, 2, 0),
          endedLabel: "still rate limited",
        },
      ],
    },
  };

  beforeEach(() => {
    window.localStorage.clear();
    resetStores();
  });

  afterEach(() => {
    cleanup();
    resetStores();
    vi.restoreAllMocks();
  });

  // Built the way `ErrorSegment` builds it, with no stack, so the review DOM is
  // deterministic.
  function openAgentErrorReport(message: string): void {
    const draft = buildReportIssueDraftContext(
      createReportIssueContext({
        title: "Agent error",
        message: null,
        code: null,
        source: "Chat",
      }),
      capturePersistedAgentError({
        message,
        code: "rate_limit",
        recoverable: false,
        hostTimestamp: null,
        turnId: null,
      }),
    );
    useDesktopDialogStore.getState().openReportIssueDraft(draft);
  }

  async function openReview(message: string): Promise<SupportBridgeHarness> {
    const harness = createSupportBridgeHarness({
      snapshot: undefined,
      submitReport: undefined,
      buildPublicDraft: undefined,
      openExternalLink: undefined,
      frozenDesktopLines: undefined,
      frozenHostLines: undefined,
    });
    openAgentErrorReport(message);
    renderReportIssueDialog(createRunnerHost(harness));
    await flushDialogEffects();
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    return harness;
  }

  function reviewList(): HTMLElement {
    const list = screen.getByText("Error", { selector: "dt" }).closest("dl");
    if (list === null) throw new Error("no review list");
    return list;
  }

  function detailsDescription(): HTMLElement {
    const term = screen.getByText("Details", { selector: "dt" });
    const description = term.nextElementSibling;
    if (description === null || description.tagName !== "DD") {
      throw new Error("Details term has no description");
    }
    if (!(description instanceof HTMLElement)) {
      throw new Error("Details description is not an element");
    }
    return description;
  }

  it("shows the lines after the first, so a settled card's routing steps are visible before they are sent", async () => {
    const routing = routingSettledReportText(SETTLED_NOTICE);
    const harness = await openReview(`Rate limited.\n\n${routing}`);

    expect(detailsDescription().textContent).toBe(routing);
    const stepLines = routing
      .split("\n")
      .filter((line) => line.startsWith("Step "));
    expect(stepLines).toHaveLength(2);
    expect(stepLines[1]).toContain("resumed at ");
    for (const line of stepLines) {
      expect(detailsDescription().textContent).toContain(line);
    }

    // Shown = sent.
    fireEvent.click(screen.getByRole("button", { name: "Send report" }));
    await screen.findByRole("heading", { name: "Report sent" });
    const sent = lastSubmittedForm(harness).privateDiagnostics?.cause?.message;
    expect(sent).toContain(routing);
    for (const line of stepLines) {
      expect(sent).toContain(line);
    }
  });

  it("shows what is sent for the live-drive fixture, with exactly one Cause line", async () => {
    const routing = routingSettledReportText({
      title: "Routing couldn't recover this turn",
      message: "The rate limit on Claude Code · Surya stands.",
      details: [
        { label: "Code", value: "FALLBACK_EXHAUSTED" },
        { label: "Detail", value: "Routing tried 1 option and none worked." },
        { label: "Cause", value: "Every step was tried" },
        { label: "Reason", value: "Rate limit reached" },
        { label: "Failed on", value: "claude/opus (Surya)" },
        { label: "Tried", value: "claude/sonnet (Surya 2)" },
        {
          label: "Hop 1",
          value: "claude/opus (Surya) → claude/sonnet (Surya 2)",
        },
      ],
      receipt: {
        causeLabel: "Every step was tried",
        steps: [
          {
            kind: "switch",
            providerLabel: "Claude Code",
            modelLabel: "sonnet",
            profileLabel: "Surya 2",
            resumedAt: null,
            endedLabel: "Rate limit reached",
          },
        ],
      },
    });
    const harness = await openReview(`Rate limited.\n\n${routing}`);

    const shown = detailsDescription().textContent;
    fireEvent.click(screen.getByRole("button", { name: "Send report" }));
    await screen.findByRole("heading", { name: "Report sent" });
    const sent =
      lastSubmittedForm(harness).privateDiagnostics?.cause?.message ?? "";
    const remainder = sent.split("\n").slice(1).join("\n").trim();

    expect(shown).toBe(remainder);
    expect(
      shown.split("\n").filter((line) => line.startsWith("Cause:")),
    ).toHaveLength(1);
  });

  it("renders a single-line message exactly as before", async () => {
    await openReview("Rate limited.");

    expect(screen.queryByText("Details", { selector: "dt" })).toBeNull();
    // Recorded on the bytes before the Details row existed; a single-line
    // message must keep producing exactly this.
    expect(reviewList().textContent).toBe(
      "Errorrate_limit: Rate limited.Operationagent-turnVersionsapp 1.2.3 · host 0.4.0 · darwin arm64",
    );
  });

  it("wraps a long unbroken token instead of widening the dialog", async () => {
    const slug = "x".repeat(400);
    await openReview(`Rate limited.\n\nSlug: ${slug}`);

    const description = detailsDescription();
    expect(description.textContent).toContain(slug);
    expect(description.className).toContain("wrap-anywhere");
    expect(description.className).toContain("whitespace-pre-wrap");
    const list = description.closest("dl");
    expect(list?.className).toContain("grid-cols-1");
    const strip = list?.closest(".overflow-y-auto");
    expect(strip?.className).toContain("grid-cols-1");
  });
});

const OTHER_COMPUTER_HOST_ID = "other-mac";
const OTHER_COMPUTER_NAME = `label-${OTHER_COMPUTER_HOST_ID}`;
const OTHER_COMPUTER_B_HOST_ID = "other-mac-b";
const OTHER_COMPUTER_B_NAME = `label-${OTHER_COMPUTER_B_HOST_ID}`;
const OTHER_COMPUTER_LOG_SWITCH = "Include Other computers' log tails";

type OtherComputerTailHandler = NonNullable<
  MockHandlerMap<HostRpcRegistry>["diagnostics.logs.tail"]
>;

const disposeComputerFixtures: Array<() => void> = [];

type ComputerRunnerHost = MockRunnerHost & {
  support: DesktopSupportBridge;
};

const COMPUTER_STARTUP_TIMEOUT_MS = 5_000;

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

function holdLocalFreeze(
  runnerHost: ComputerRunnerHost,
  harness: SupportBridgeHarness,
): HeldSignInStorageProbe {
  let releaseFreeze: () => void = () => undefined;
  const held = new Promise<DesktopSupportFreezeEvidenceResult>((resolve) => {
    releaseFreeze = () => {
      resolve({
        reportId: "rpt_frozen",
        contactEmail: harness.snapshot.user.email,
      });
    };
  });
  const support = runnerHost.support;
  Object.assign(runnerHost, {
    support: {
      ...support,
      freezeEvidence: () => held,
    },
  });
  return { release: releaseFreeze };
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

async function mountComputerDialog(args: {
  readonly runnerHost: ComputerRunnerHost;
  readonly tail: OtherComputerTailHandler;
  readonly remoteFetcher: RemoteHostFetcher;
}): Promise<MountedComputerDialog> {
  const mounted = await openComputerDialog(args);
  await waitFor(
    () => {
      expect(getHostBindingSnapshot()).not.toBeNull();
    },
    { timeout: COMPUTER_STARTUP_TIMEOUT_MS },
  );
  return mounted;
}

async function waitUntilDiscoveryConcluded(): Promise<void> {
  await waitFor(
    () => {
      const binding = getHostBindingSnapshot();
      if (binding === null || !binding.directory.hasConcludedDiscovery()) {
        throw new Error("host directory has not concluded discovery");
      }
    },
    { timeout: COMPUTER_STARTUP_TIMEOUT_MS },
  );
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
  let fetches = 0;
  const mounted = await mountComputerDialog({
    runnerHost,
    tail,
    remoteFetcher: () => {
      fetches += 1;
      return pending;
    },
  });
  await waitFor(
    () => {
      const binding = getHostBindingSnapshot();
      if (
        binding === null ||
        fetches === 0 ||
        binding.directory.hasConcludedDiscovery()
      ) {
        throw new Error("registry fetch was not held");
      }
    },
    { timeout: COMPUTER_STARTUP_TIMEOUT_MS },
  );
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

interface HeldDirectoryListing {
  readonly release: (entries: readonly RemoteHostDirectoryEntry[]) => void;
}

interface RestartableComputerDialog extends MountedComputerDialog {
  readonly restart: (entries: readonly RemoteHostDirectoryEntry[]) => void;
  readonly restartHeld: () => HeldDirectoryListing;
}

async function renderRestartableComputers(
  runnerHost: ComputerRunnerHost,
  hostIds: readonly string[],
  tail: OtherComputerTailHandler,
): Promise<RestartableComputerDialog> {
  await signInComputerUser(runnerHost);
  const listing: {
    entries: readonly RemoteHostDirectoryEntry[];
    pending: Promise<RemoteHostFetchOutcome> | null;
  } = {
    entries: hostIds.map((hostId) => remoteEntry(hostId, null)),
    pending: null,
  };
  const remoteFetcher: RemoteHostFetcher = () => {
    if (listing.pending !== null) return listing.pending;
    return Promise.resolve({ kind: "hosts", entries: listing.entries });
  };
  const restartRef: {
    current: (entries: readonly RemoteHostDirectoryEntry[]) => void;
  } = {
    current: () => undefined,
  };
  const restartHeldRef: {
    current: () => HeldDirectoryListing;
  } = {
    current: () => ({
      release: () => undefined,
    }),
  };
  function RestartableHostRuntime(props: {
    readonly messengerFactory: MessengerFactory<HostRpcRegistry>;
  }): ReactNode {
    const [epoch, setEpoch] = useState(0);
    useEffect(() => {
      const bump = (): void => {
        setEpoch((value) => value + 1);
      };
      restartRef.current = (entries) => {
        listing.pending = null;
        listing.entries = entries;
        bump();
      };
      restartHeldRef.current = () => {
        let resolveOutcome: (outcome: RemoteHostFetchOutcome) => void = () =>
          undefined;
        listing.pending = new Promise((resolve) => {
          resolveOutcome = resolve;
        });
        bump();
        return {
          release: (entries) => {
            listing.entries = entries;
            listing.pending = null;
            resolveOutcome({ kind: "hosts", entries });
          },
        };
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
  await waitFor(
    () => {
      expect(getHostBindingSnapshot()).not.toBeNull();
    },
    { timeout: COMPUTER_STARTUP_TIMEOUT_MS },
  );
  await waitUntilDiscoveryConcluded();
  return {
    ...mounted,
    restart: (entries) => {
      restartRef.current(entries);
    },
    restartHeld: () => restartHeldRef.current(),
  };
}

function publishedAuth(): {
  applyExternalSession: (session: ExternalSession) => void;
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
  await waitFor(
    () => {
      const binding = getHostBindingSnapshot();
      if (
        binding === null ||
        binding === previous ||
        !binding.directory.hasConcludedDiscovery()
      ) {
        throw new Error("restarted host directory has not concluded discovery");
      }
    },
    { timeout: COMPUTER_STARTUP_TIMEOUT_MS },
  );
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
  const label = await screen.findByText("Other computers' log tails");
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
      { hostId: stalledHostId, version: "1.0.0", lines: null },
      { hostId: answeredHostId, version: "1.0.0", lines: [answeredLine] },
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
    await flushDialogEffects();

    expect(screen.queryByText("Other computers' log tails")).toBeNull();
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
    expect(actionDisabled("Open a GitHub issue")).toBe(false);
  });

  it("disables Save diagnostic bundle while a computer has not answered, and leaves Open a GitHub issue enabled", async () => {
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
    expect(actionDisabled("Open a GitHub issue")).toBe(false);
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
      screen.getByRole("button", { name: "Open a GitHub issue" }),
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
      { hostId: OTHER_COMPUTER_HOST_ID, version: "1.0.0", lines: null },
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
      screen.getByRole("button", { name: "Open a GitHub issue" }),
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
        version: "1.0.0",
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
        version: "1.0.0",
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
      { hostId: OTHER_COMPUTER_HOST_ID, version: "1.0.0", lines: null },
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

    startup.release();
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
      expect(screen.queryByText("Other computers' log tails")).toBeNull();
      expect(sendReportButton().hasAttribute("disabled")).toBe(false);
    });
    fireEvent.change(bugIntentField(), {
      target: { value: "This draft belongs to someone else now" },
    });
    fireEvent.click(sendReportButton());

    await screen.findByRole("heading", { name: "Report sent" });
    expect(lastSubmittedForm(harness).includeOtherHostLogs).toBe(false);
    expect(screen.queryByText("Other computers' log tails")).toBeNull();
  });

  it("keeps the row gone after the same person signs out and back in", async () => {
    const tailLine = "line frozen for user-1";
    const harness = manualBugHarness();
    let fetches = 0;
    const runnerHost = createComputerRunnerHost(harness);
    await mountComputerDialog({
      runnerHost,
      tail: hostTail([tailLine]),
      remoteFetcher: () => {
        fetches += 1;
        return Promise.resolve({
          kind: "hosts",
          entries: [remoteEntry(OTHER_COMPUTER_HOST_ID, null)],
        });
      },
    });
    await waitUntilDiscoveryConcluded();
    openManualReport();
    await openOtherComputerLogs();
    expect(await screen.findByText(tailLine)).not.toBeNull();
    const listedFetches = fetches;

    const auth = publishedAuth();
    auth.applyExternalSession({ status: "signed-out" });
    expect(useAuthStore.getState().contextMetadata).toBeNull();
    await waitFor(() => {
      expect(screen.queryByText("Other computers' log tails")).toBeNull();
      expect(sendReportButton().hasAttribute("disabled")).toBe(false);
    });

    auth.applyExternalSession(signedInSessionFor("user-1", "user-1-again"));
    expect(useAuthStore.getState().contextMetadata?.userId).toBe("user-1");
    await waitFor(() => {
      if (fetches <= listedFetches) {
        throw new Error("directory was not read again after signing back in");
      }
    });
    expect(screen.queryByText("Other computers' log tails")).toBeNull();
    await submitEnabledReport("The same person signed back in");
    expect(lastSubmittedForm(harness).includeOtherHostLogs).toBe(false);
    expect(screen.queryByText("Other computers' log tails")).toBeNull();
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

    expect(screen.queryByText("Other computers' log tails")).toBeNull();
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

    expect(screen.queryByText("Other computers' log tails")).toBeNull();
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

    expect(screen.getByText("Other computers' log tails")).not.toBeNull();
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
    await waitFor(
      () => {
        expect(getHostBindingSnapshot()).not.toBeNull();
      },
      { timeout: COMPUTER_STARTUP_TIMEOUT_MS },
    );
    await waitUntilDiscoveryConcluded();
    expect(await runnerHost.tokenStore.get()).toBeNull();
    expect(useAuthStore.getState().contextMetadata).toBeNull();
    openManualReport();
    await waitUntilReportPrepared();

    expect(screen.queryByText("Other computers' log tails")).toBeNull();
    expect(harness.freezeOtherHostLogCalls).toHaveLength(0);
    await submitEnabledReport("Nobody is signed in");
    expect(lastSubmittedForm(harness).includeOtherHostLogs).toBe(false);
  });

  it("reads computer A only after the replacement runtime finishes discovering", async () => {
    const tailLine = "line from computer A after the runtime restarted";
    let tailRequests = 0;
    const harness = manualBugHarness();
    const runnerHost = createComputerRunnerHost(harness);
    const localFreeze = holdLocalFreeze(runnerHost, harness);
    const mounted = await renderRestartableComputers(
      runnerHost,
      [OTHER_COMPUTER_HOST_ID],
      (params) => {
        tailRequests += 1;
        return hostTail([tailLine])(params);
      },
    );
    openManualReport();
    expect(
      await screen.findByText("Other computers' log tails"),
    ).not.toBeNull();
    expect(tailRequests).toBe(0);
    expect(harness.freezeOtherHostLogCalls).toHaveLength(0);

    const previous = getHostBindingSnapshot();
    if (previous === null) {
      throw new Error("host binding is not published");
    }
    let heldListing: HeldDirectoryListing = { release: () => undefined };
    act(() => {
      heldListing = mounted.restartHeld();
    });
    await waitFor(
      () => {
        const binding = getHostBindingSnapshot();
        if (
          binding === null ||
          binding === previous ||
          binding.directory.hasConcludedDiscovery()
        ) {
          throw new Error("replacement registry fetch was not held");
        }
      },
      { timeout: COMPUTER_STARTUP_TIMEOUT_MS },
    );

    localFreeze.release();
    expect(await screen.findByText(/Your email \(/)).not.toBeNull();
    expect(screen.getByText("Other computers' log tails")).not.toBeNull();
    expect(sendReportButton().hasAttribute("disabled")).toBe(true);
    expect(tailRequests).toBe(0);
    expect(harness.freezeOtherHostLogCalls).toHaveLength(0);
    const discovering = getHostBindingSnapshot();
    if (discovering === null || discovering.directory.hasConcludedDiscovery()) {
      throw new Error(
        "replacement discovery concluded before its registry was released",
      );
    }

    heldListing.release([remoteEntry(OTHER_COMPUTER_HOST_ID, null)]);
    await waitFor(() => {
      expect(harness.freezeOtherHostLogCalls).toHaveLength(1);
      expect(sendReportButton().hasAttribute("disabled")).toBe(false);
    });
    expect(tailRequests).toBe(1);
    expect(harness.freezeOtherHostLogCalls[0]?.logs).toEqual([
      {
        hostId: OTHER_COMPUTER_HOST_ID,
        version: "1.0.0",
        lines: [tailLine],
      },
    ]);
    await submitEnabledReport("The replacement runtime listed computer A");
    expect(lastSubmittedForm(harness).includeOtherHostLogs).toBe(true);
  });

  it("holds Send with the row shown while the replacement runtime has not started", async () => {
    const harness = manualBugHarness();
    const runnerHost = createComputerRunnerHost(harness);
    const localFreeze = holdLocalFreeze(runnerHost, harness);
    const mounted = await renderRestartableComputers(
      runnerHost,
      [OTHER_COMPUTER_HOST_ID],
      hostTail(["line nobody should freeze while startup is held"]),
    );
    openManualReport();
    expect(
      await screen.findByText("Other computers' log tails"),
    ).not.toBeNull();

    holdSignInStorageProbe(runnerHost);
    act(() => {
      mounted.restart([remoteEntry(OTHER_COMPUTER_HOST_ID, null)]);
    });
    await waitFor(
      () => {
        expect(getHostBindingSnapshot()).toBeNull();
      },
      { timeout: COMPUTER_STARTUP_TIMEOUT_MS },
    );

    vi.useFakeTimers({ shouldAdvanceTime: true });
    localFreeze.release();
    expect(await screen.findByText(/Your email \(/)).not.toBeNull();
    expect(screen.getByText("Other computers' log tails")).not.toBeNull();
    expect(getHostBindingSnapshot()).toBeNull();
    expect(sendReportButton().hasAttribute("disabled")).toBe(true);
    expect(harness.freezeOtherHostLogCalls).toHaveLength(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(REPORT_OTHER_HOST_LOGS_HOLD_MS);
    });
    await waitFor(() => {
      expect(sendReportButton().hasAttribute("disabled")).toBe(false);
    });
    expect(getHostBindingSnapshot()).toBeNull();
    expect(harness.freezeOtherHostLogCalls).toHaveLength(0);
    fireEvent.change(bugIntentField(), {
      target: { value: "The replacement runtime never started" },
    });
    fireEvent.click(sendReportButton());
    await screen.findByRole("heading", { name: "Report sent" });
    expect(lastSubmittedForm(harness).includeOtherHostLogs).toBe(false);
  });

  it("freezes the replacement runtime's lines when a tail read was in flight", async () => {
    const tailLine = "line read after the runtime restarted";
    let tailRequests = 0;
    const harness = manualBugHarness();
    const mounted = await renderRestartableComputers(
      createComputerRunnerHost(harness),
      [OTHER_COMPUTER_HOST_ID],
      (params) => {
        tailRequests += 1;
        if (tailRequests === 1) return new Promise<never>(() => undefined);
        return hostTail([tailLine])(params);
      },
    );
    openManualReport();
    await waitUntilReportPrepared();
    await waitFor(() => {
      expect(tailRequests).toBe(1);
    });
    expect(harness.freezeOtherHostLogCalls).toHaveLength(0);

    const previous = getHostBindingSnapshot();
    if (previous === null) {
      throw new Error("host binding is not published");
    }
    act(() => {
      mounted.restart([remoteEntry(OTHER_COMPUTER_HOST_ID, null)]);
    });
    await waitForRestartedDiscovery(previous);
    await waitFor(() => {
      expect(harness.freezeOtherHostLogCalls).toHaveLength(1);
    });
    expect(harness.freezeOtherHostLogCalls[0]?.logs).toEqual([
      {
        hostId: OTHER_COMPUTER_HOST_ID,
        version: "1.0.0",
        lines: [tailLine],
      },
    ]);
    const frozeNull = harness.freezeOtherHostLogCalls.some((call) =>
      call.logs.some((log) => log.lines === null),
    );
    expect(frozeNull).toBe(false);
    await submitEnabledReport(
      "The tail was read on the runtime that replaced it",
    );
    expect(lastSubmittedForm(harness).includeOtherHostLogs).toBe(true);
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

// --- image attachment helpers --------------------------------------------

function makePngFile(name: string): File {
  const bytes = new Uint8Array(32);
  bytes[0] = 0x89;
  bytes[1] = 0x50;
  bytes[2] = 0x4e;
  bytes[3] = 0x47;
  return new File([bytes], name, { type: "image/png" });
}

interface FileTransferLike {
  readonly files: ReadonlyArray<File>;
  readonly types: ReadonlyArray<string>;
  readonly items: ReadonlyArray<{
    readonly kind: string;
    readonly type: string;
    getAsFile: () => File | null;
  }>;
  getData: (type: string) => string;
}

function makeFileTransfer(files: ReadonlyArray<File>): FileTransferLike {
  return {
    files,
    types: files.length > 0 ? ["Files"] : [],
    items: files.map((file) => ({
      kind: "file",
      type: file.type,
      getAsFile: () => file,
    })),
    getData: () => "",
  };
}

async function attachPngViaFileInput(
  fileName: string,
  options: { readonly expectThumbnail: boolean },
): Promise<void> {
  const input = document.querySelector(
    'input[type="file"][accept*="image/png"]',
  );
  if (!(input instanceof HTMLInputElement)) {
    throw new Error("Expected hidden image file input in the dialog");
  }
  const file = makePngFile(fileName);
  // jsdom does not let tests assign to input.files directly; fire change
  // with a FileList-shaped value via Object.defineProperty.
  Object.defineProperty(input, "files", {
    configurable: true,
    value: {
      0: file,
      length: 1,
      item: (index: number) => (index === 0 ? file : null),
      [Symbol.iterator]: function* () {
        yield file;
      },
    },
  });
  fireEvent.change(input);
  if (options.expectThumbnail) {
    await waitFor(() => {
      expect(screen.getByRole("img", { name: fileName })).not.toBeNull();
    });
  } else {
    // Let the async ingest loop settle without requiring a thumbnail.
    await act(async () => {
      for (let i = 0; i < 10; i += 1) {
        await Promise.resolve();
      }
    });
  }
}

async function attachPngAndWaitForThumbnail(fileName: string): Promise<void> {
  await attachPngViaFileInput(fileName, { expectThumbnail: true });
}
