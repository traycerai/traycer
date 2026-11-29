import { useEffect, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type {
  SandboxCreateRequest,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import type { GuiAgentModelOption } from "@traycer/protocol/host/agent/gui/unary-schemas";
import { credentialsIdentityFromAuthenticatedUser } from "@traycer-clients/shared/auth/auth-validation";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import {
  createSandboxSetupBuildCalls,
  type SandboxSetupBuildCalls,
} from "@traycer-clients/shared/platform/sandbox-setup-builds";
import type { EnvironmentTransport } from "@traycer-clients/shared/environment/environment-cloud";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { ThemeProvider } from "@/providers/theme-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { LandingComposer } from "@/components/home/composer/landing-composer";
import { HostWorkspaceSelector } from "@/components/home/host-workspace-selector/host-workspace-selector";
import { PendingSandboxSendsDriver } from "@/components/sandboxes/pending-sandbox-sends";
import { useLandingDraftStore, emptyLandingDraftWorkspaceSnapshot, LANDING_DRAFT_PERSIST_KEY } from "@/stores/home/landing-draft-store";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { landingDraftOwnSurfaceKey } from "@/stores/host/surface-host-selection-store";
import { sandboxHostEntryFixture, sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { budgetCatalogue } from "@/lib/sandboxes/__tests__/sandbox-catalogue-fixture";
import { harnessRow, opencodeProviderRow, PICKED_SETTINGS, providerRow } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { environmentStatusResponseSchemaV13 } from "@traycer/protocol/host/environment-schemas";
import { sha256Hex } from "@/lib/composer/landing-image-store";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { readEffectiveHostIdSnapshot } from "@/stores/host/selection-authority-store";
import type { SandboxListFetchResult, SandboxCreateFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import type { EnvironmentDirectoryResult } from "@traycer-clients/shared/host-client/environment-directory";
import type { SandboxCatalogueFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import type { TraycerModelsFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import "@/lib/theme-applier";
import "@/index.css";

const HOST_A = "landing-start-host-a";
const HOST_B = "landing-start-host-b";
const SANDBOX_ID = "sbx_landing_setup_start";
const ENVIRONMENT_ID = "setup-environment";
const DRAFT_ID = "restored-sandbox-setup-start";
const FIX_NODE_ID = "setup-fix-log-node";
const VERSION_ID = "approved-version-17";
const BUILD_ID = "failed-build-23";
const TOKEN = "landing-start-fixture-token";
const API_ORIGIN = "http://127.0.0.1:9";
const TRAYCER_MODEL_SLUG = "traycer:landing-start-model";
const LOG_TEXT = "install step failed 🐙\nexpected toolchain version 4\n";
const FIX_MESSAGE = "The build of this environment's setup failed. Fix it.";
const FIX_SOURCE = {
  environmentId: ENVIRONMENT_ID,
  versionId: VERSION_ID,
  buildId: BUILD_ID,
  nodeId: FIX_NODE_ID,
};

interface RpcCall {
  readonly hostId: string;
  readonly method: string;
  readonly params: unknown;
}

interface FixtureProbe {
  readonly ready: boolean;
  readonly mode: "handoff" | "resubmit";
  readonly sandboxCreates: readonly SandboxCreateRequest[];
  readonly traycerModelReads: number;
  readonly calls: readonly RpcCall[];
  readonly restoredDraft: {
    readonly id: string;
    readonly settings: unknown;
    readonly sandboxSetupFixFile: typeof FIX_SOURCE | undefined;
  } | null;
  readonly currentHostId: string | null;
}

declare global {
  interface Window {
    __landingSandboxSetupStart?: {
      readonly snapshot: () => FixtureProbe;
    };
  }
}

const mode = new URLSearchParams(window.location.search).get("mode") === "resubmit"
  ? "resubmit"
  : "handoff";
const baseUser = createAuthenticatedUserFixture(undefined);
const user = createAuthenticatedUserFixture({
  user: { ...baseUser.user, id: "landing-start-user", name: "Fixture User" },
  userSubscription: {
    ...baseUser.userSubscription,
    totalPlanCredits: 100,
    consumedFromPlan: 0,
    bonusCredits: 0,
    consumedFromBonus: 0,
    bundleRemaining: 0,
  },
});
const token = TOKEN;
const fileBytes = new TextEncoder().encode(
  `${JSON.stringify({ versionId: VERSION_ID, buildId: BUILD_ID, log: "end" })}\n\n${LOG_TEXT}`,
);
const fileHash = await sha256Hex(fileBytes);
const draftContent: JsonContent = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: FIX_MESSAGE }] },
    {
      type: "paragraph",
      content: [
        {
          type: "fileAttachment",
          attrs: {
            id: FIX_NODE_ID,
            hash: fileHash,
            fileName: "build-log.txt",
            mediaType: "text/plain",
            size: fileBytes.length,
            uploadState: null,
          },
        },
      ],
    },
  ],
};

const environmentTransport: EnvironmentTransport = async ({ url }) => {
  if (new URL(url).pathname.endsWith("/log")) {
    return {
      status: 200,
      text: JSON.stringify({ text: LOG_TEXT, before: null, detail: null }),
    };
  }
  return { status: 404, text: JSON.stringify({ code: "ROUTE_NOT_FOUND" }) };
};
const buildCalls = createSandboxSetupBuildCalls(
  API_ORIGIN,
  async () => null,
  environmentTransport,
);
let sandbox: SandboxSummary | null = null;
let directoryEntries: readonly HostDirectoryEntry[] = [];
const sandboxCreates: SandboxCreateRequest[] = [];
let traycerModelReads = 0;
const messengers: Array<MockHostMessenger<HostRpcRegistry>> = [];
let requestCounter = 0;
const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: false, gcTime: 0 },
    mutations: { retry: false },
  },
});
const readyStatus = environmentStatusResponseSchemaV13.parse({
  principal: { kind: "personal" },
  reachability: "connected",
  bindingGeneration: 1,
  desiredRevision: 1,
  receivedRevision: 1,
  appliedRevision: 1,
  receiptAgeMs: 0,
  items: [],
  pendingUploads: [],
  setup: { stage: "done", state: "done" },
  remoteAccess: "off",
  sandboxSettingsOperationId: "setup-operation",
  consent: null,
  planes: { records: "moved", broker: "moved", room: "moved" },
  returnedFromTeam: null,
  stoppedAt: null,
});

const localHost = {
  hostId: HOST_A,
  websocketUrl: "ws://127.0.0.1:9/host-a",
  version: "1.2.3-fixture",
  pid: 17,
  systemHostName: "landing-start-host-a",
  displayName: "Landing start host A",
  availability: "available",
} as const;

class FixtureRunnerHost extends MockRunnerHost {
  override readonly environmentTransport = environmentTransport;
  override readonly readSandboxSetupBuildLog: SandboxSetupBuildCalls["readSandboxSetupBuildLog"] =
    buildCalls.readSandboxSetupBuildLog;

  override validateAuthTokenIdentity(bearer: string) {
    return Promise.resolve(
      bearer === token ? { kind: "valid" as const, user } : { kind: "rejected" as const },
    );
  }

  override listEnvironments(): Promise<EnvironmentDirectoryResult> {
    return Promise.resolve({
      kind: "ok",
      list: {
        environments: [
          {
            environmentId: ENVIRONMENT_ID,
            ownerKind: "user",
            ownerId: user.user.id,
            label: "Personal",
            roomId: "landing-start-room",
          },
        ],
      },
    });
  }

  override getSandboxCatalogue(): Promise<SandboxCatalogueFetchResult> {
    return Promise.resolve({ kind: "ok", catalogue: budgetCatalogue(480_000) });
  }

  override getTraycerModels(_bearer: string): Promise<TraycerModelsFetchResult> {
    traycerModelReads += 1;
    return Promise.resolve({ kind: "ok", models: [traycerModel] });
  }

  override listSandboxes(): Promise<SandboxListFetchResult> {
    return Promise.resolve({
      kind: "ok",
      response: { sandboxes: sandbox === null ? [] : [sandbox] },
    });
  }

  override createSandbox(
    _bearer: string,
    request: SandboxCreateRequest,
  ): Promise<SandboxCreateFetchResult> {
    sandboxCreates.push(request);
    const createdSandbox = sandboxSummaryFixture({
      id: SANDBOX_ID,
      hostId: HOST_B,
      state: "awake",
      environmentId: ENVIRONMENT_ID,
      os: "linux",
      guestConfigured: true,
    });
    sandbox = createdSandbox;
    directoryEntries = [sandboxHostEntryFixture(HOST_B, "awake", false)];
    this.setHosts(directoryEntries);
    return Promise.resolve({
      kind: "ok",
      accepted: {
        sandboxId: SANDBOX_ID,
        hostId: HOST_B,
        sandbox: { ...createdSandbox, state: "creating" },
      },
    });
  }
}

const runnerHost = new FixtureRunnerHost({
  signInUrl: API_ORIGIN,
  authnBaseUrl: API_ORIGIN,
  localHost: mode === "resubmit" ? null : localHost,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});

function hostStatus() {
  return {
    ready: true,
    hostVersion: "1.2.3-fixture",
    protocolVersion: { major: 1, minor: 2 },
    busy: false,
    busySessionCount: 0,
    updateProgress: null,
    busyBreakdown: null,
    updateOperation: null,
    updateTransaction: null,
    storeFormats: null,
    install: null,
    processMemory: null,
    crossHostMessaging: null,
    sessions: null,
    updatesExternallyManaged: null,
    previousExit: null,
  };
}

const model: GuiAgentModelOption = {
  harnessId: "codex",
  slug: "gpt-6.1-sol",
  label: "GPT-6.1-Sol",
  description: null,
  contextWindow: null,
  maxOutputTokens: null,
  defaultReasoningEffort: "medium",
  supportedReasoningEfforts: [
    { id: "low", label: "Low", description: null },
    { id: "medium", label: "Medium", description: null },
    { id: "high", label: "High", description: null },
  ],
  defaultServiceTier: null,
  supportedServiceTiers: [],
  metadata: {},
};

const traycerModel: GuiAgentModelOption = {
  ...model,
  harnessId: "traycer",
  slug: TRAYCER_MODEL_SLUG,
  label: "Landing fixture model",
};

const resubmitSettings = {
  ...PICKED_SETTINGS,
  harnessId: "traycer",
  model: TRAYCER_MODEL_SLUG,
} as const;

const handlers: MockHandlerMap<HostRpcRegistry> = {
  "host.status": hostStatus,
  "host.notifications.indicatorState": () => ({ epics: {}, chats: {}, complete: true }),
  "agent.gui.listHarnesses": () => ({
    harnesses: [harnessRow(mode === "resubmit" ? "traycer" : "codex", {})],
  }),
  "agent.gui.listModels": ({ harnessId }) => ({
    harnessId,
    models: [harnessId === "traycer" ? traycerModel : model],
  }),
  "agent.gui.listCommands": ({ harnessId }) => ({
    harnessId,
    commands: [],
  }),
  "providers.list": () => ({
    providers: mode === "resubmit" ? [
      providerRow("traycer", { status: "installed" }),
      opencodeProviderRow({ status: "installed" }, {}),
    ] : [providerRow("codex", { status: "installed" })],
    native: null,
  }),
  "environment.status": () => readyStatus,
  "drafts.putBlob": () => ({ ok: true }),
  "epic.create": (params) => ({
    roomInfo: null,
    initialTurnStarted: params.chat !== undefined && params.chat !== null,
  }),
  "epic.createChat": () => ({ chatId: "receiving-first-chat", initialTurnStarted: true }),
  "epic.getTaskContexts": () => ({ tasks: {} }),
};

const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) => {
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => `landing-start-${String(++requestCounter)}`,
    handlers,
  });
  messengers.push(messenger);
  return messenger;
};

async function installAndRehydrateDraft(): Promise<void> {
  window.localStorage.clear();
  const installed = useLandingDraftStore.getState().installLandingDraft({
    id: DRAFT_ID,
    content: draftContent,
    selection: null,
    lastTouchedAt: Date.now(),
    settings: mode === "resubmit" ? resubmitSettings : PICKED_SETTINGS,
    composerMode: "chat",
    workspace: emptyLandingDraftWorkspaceSnapshot(),
    closed: false,
    returnedSandbox: null,
    namedHostId: null,
    sandboxSetupFixFile: FIX_SOURCE,
    durability: "saved",
  });
  if (!installed) throw new Error("Fixture landing draft did not install");
  useLandingDraftStore.getState().setActiveDraft(DRAFT_ID);
  const savedDraft = window.localStorage.getItem(LANDING_DRAFT_PERSIST_KEY);
  if (savedDraft === null) throw new Error("Fixture landing draft was not persisted");
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null, resumeDraftId: null });
  window.localStorage.setItem(LANDING_DRAFT_PERSIST_KEY, savedDraft);
  await useLandingDraftStore.persist.rehydrate();
  const restored = useLandingDraftStore
    .getState()
    .drafts.find((draft) => draft.id === DRAFT_ID);
  if (restored === undefined || restored.sandboxSetupFixFile === undefined)
    throw new Error("Fixture landing draft did not rehydrate");
}

await installAndRehydrateDraft();
useStagedSandboxStore.getState().stage(landingDraftOwnSurfaceKey(DRAFT_ID), {
  kind: "new",
  configuration: { kind: "personal" },
  shape: {
    os: "linux",
    cpus: 2,
    memoryMb: 4096,
    diskMb: null,
    region: "us-east",
    idleMinutes: 30,
    destroyAfterRestingMinutes: null,
  },
  name: "",
  wakeString: null,
});

function LandingDraft(): ReactNode {
  const settings = useLandingDraftStore(
    (state) =>
      state.drafts.find((draft) => draft.id === DRAFT_ID)?.settings ?? null,
  );
  return (
    <LandingComposer
      draftId={DRAFT_ID}
      pendingCreateId={null}
      initialSettings={settings}
      workspaceControls={(disabled) => (
        <HostWorkspaceSelector surface={{ kind: "home", draftId: DRAFT_ID }} disabled={disabled} />
      )}
    />
  );
}

function callSnapshot(): RpcCall[] {
  return messengers.flatMap((messenger) =>
    messenger.calls.map((call) => ({
      hostId: call.authority.endpoint.hostId,
      method: call.method,
      params: call.params,
    })),
  );
}

function probeSnapshot(ready: boolean): FixtureProbe {
  const restored = useLandingDraftStore
    .getState()
    .drafts.find((draft) => draft.id === DRAFT_ID);
  return {
    ready,
    mode,
    sandboxCreates,
    traycerModelReads,
    calls: callSnapshot(),
    restoredDraft:
      restored === undefined
        ? null
        : {
            id: restored.id,
            settings: restored.settings,
            sandboxSetupFixFile: restored.sandboxSetupFixFile,
          },
    currentHostId: readEffectiveHostIdSnapshot(),
  };
}

const rootRoute = createRootRoute({
  component: () => (
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <HostRuntimeProvider
          registry={hostRpcRegistry}
          messengerFactory={messengerFactory}
          invalidator={null}
          requestId={null}
          remoteFetcher={() => Promise.resolve({ kind: "hosts", entries: directoryEntries })}
          fallback={null}
        >
          <ThemeProvider>
            <TooltipProvider>
              <TabHostContext value={mode === "handoff" ? HOST_A : null}>
                <main className="mx-auto flex max-w-prose flex-col gap-3 bg-background p-4 text-foreground">
                  <PendingSandboxSendsDriver />
                  <LandingDraft />
                </main>
              </TabHostContext>
            </TooltipProvider>
          </ThemeProvider>
        </HostRuntimeProvider>
      </RunnerHostProvider>
    </QueryClientProvider>
  ),
});
const router = createRouter({
  routeTree: rootRoute,
  history: createMemoryHistory({ initialEntries: ["/"] }),
});
const container = document.getElementById("root");
if (container === null) throw new Error("Fixture root is missing");
await runnerHost.tokenStore.signIn(
  { token, refreshToken: "landing-start-refresh" },
  credentialsIdentityFromAuthenticatedUser(user),
);
recordNegotiatedHostManifest(HOST_A, {
  "drafts.putBlob": { major: 1, minor: 2 },
  "epic.create": { major: 1, minor: 2 },
  "epic.createChat": { major: 1, minor: 2 },
});
recordNegotiatedHostManifest(HOST_B, {
  "drafts.putBlob": { major: 1, minor: 2 },
  "epic.create": { major: 1, minor: 2 },
  "epic.createChat": { major: 1, minor: 2 },
});

function FixtureApp(): ReactNode {
  useEffect(() => {
    window.__landingSandboxSetupStart = {
      snapshot: () => probeSnapshot(true),
    };
  }, []);
  return <RouterProvider router={router} />;
}

createRoot(container).render(<FixtureApp />);
