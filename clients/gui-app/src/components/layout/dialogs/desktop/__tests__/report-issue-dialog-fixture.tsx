import { act, render, screen } from "@testing-library/react";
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
import { fetchEnvironmentTransport } from "@traycer-clients/shared/environment/environment-cloud";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import type {
  DesktopReportIssueForm,
  DesktopSubmitReportResult,
  DesktopSupportBridge,
  DesktopSupportBuildPublicDraftResult,
  DesktopSupportFreezeOtherHostLogsInput,
  DesktopSupportFreezeOtherHostLogsResult,
  DesktopSupportLogTarget,
  DesktopSupportSnapshot,
} from "@/lib/windows/types";
import { __resetSupportContextRegistryForTests } from "@/lib/support-context-registry";
import { ReportIssueDialogHost } from "@/components/layout/dialogs/report-issue-dialog-host";

export const baseSnapshot: DesktopSupportSnapshot = {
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

export function publicDraftForForm(
  form: DesktopReportIssueForm,
): DesktopSupportBuildPublicDraftResult {
  if (form.type === "idea") return ideaPublicDraft(form);
  if (form.type === "other") return otherPublicDraft(form);
  return bugPublicDraft(form);
}

export interface SupportBridgeHarness {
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

export function createSupportBridgeHarness(overrides: {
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
    hostPageView: null,
    selectionAuthority: createInertSelectionAuthorityClient(),
    refreshHostFleet: () => Promise.resolve({ kind: "published" as const }),
    fleetHoldsListing: () => false,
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
    listSandboxSetupBuilds: () => Promise.resolve({ kind: "route-missing" }),
    readSandboxSetupBuildLog: () => Promise.resolve({ kind: "route-missing" }),
    rebuildSandboxSetup: () => Promise.resolve({ kind: "route-missing" }),
    useSandboxSetupBuild: () => Promise.resolve({ kind: "route-missing" }),
    getTeamChatAutoArchive: () =>
      Promise.resolve({ kind: "unauthorized" as const }),
    setTeamChatAutoArchive: () =>
      Promise.resolve({ kind: "unauthorized" as const }),
    saveAutoPolicy: () => Promise.resolve({ kind: "unauthorized" as const }),
    attachTaskEnvironment: () =>
      Promise.resolve({ kind: "unauthorized" as const }),
    getSandboxCost: () => Promise.resolve({ kind: "unauthorized" as const }),
    getSandbox: () => Promise.resolve({ kind: "unauthorized" as const }),
    getSandboxCosts: () => Promise.resolve({ kind: "unauthorized" as const }),
    getSandboxCatalogue: () =>
      Promise.resolve({ kind: "unauthorized" as const }),
    getTraycerModels: () => Promise.resolve({ kind: "unauthorized" as const }),
    createSandbox: () => Promise.resolve({ kind: "unauthorized" as const }),
    destroySandbox: () => Promise.resolve({ kind: "unauthorized" as const }),
    patchSandbox: () => Promise.resolve({ kind: "unauthorized" as const }),
    updateSandboxVersionPolicy: () =>
      Promise.resolve({ kind: "unauthorized" as const }),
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
    accountCaches: null,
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
      deleteIfAccount: () => Promise.resolve({ kind: "absent" as const }),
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
    reportVisibleScreen: () => undefined,
    rememberShownCanvas: () => undefined,
    forgetShownCanvas: () => undefined,
    canvasBoardsBeforePageEnded: () => [],
    clearCanvasBoardsBeforePageEnded: () => undefined,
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

export function createRunnerHost(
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

export function renderReportIssueDialog(runnerHost: IRunnerHost) {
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

export async function flushDialogEffects(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 5; i += 1) {
      await Promise.resolve();
    }
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  });
}

export function resetStores(): void {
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

export function openManualReport(): void {
  useDesktopDialogStore.getState().openReportIssue();
}

export function bugIntentField() {
  return screen.getByRole("textbox", {
    name: "What were you trying to do, and what went wrong?",
  });
}

export function switchState(name: string): string | null {
  return screen.getByRole("switch", { name }).getAttribute("data-state");
}

export function lastSubmittedForm(
  harness: SupportBridgeHarness,
): DesktopReportIssueForm {
  const form = harness.submittedForms.at(-1);
  if (form === undefined) {
    throw new Error("Expected at least one submitted form.");
  }
  return form;
}
