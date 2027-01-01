import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import "fake-indexeddb/auto";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { toolCallBlockSchema } from "@traycer/protocol/persistence/epic/schemas";
import type { OpenMessage } from "@traycer/protocol/persistence/epic/open-harness-records";
import { ChatAttachmentScopeContext } from "@/components/chat/chat-attachment-scope-context";
import type {
  ChatSessionStoreHandle,
  LiveAssistantMessage,
} from "@/stores/chats/chat-session-store";
import { useChatTranscriptJumpStore } from "@/stores/chats/chat-transcript-jump-store";
import { openRequestSession } from "@/stores/chats/__tests__/request-test-support";
import { useContext, useEffect, type ReactNode } from "react";
import {
  defaultScheduler,
  notifyManager,
  QueryClient,
  QueryClientProvider,
  type RefetchQueryFilters,
} from "@tanstack/react-query";
import { sandboxSetupQueryKeys } from "@/lib/query-keys/sandbox-setup-query-keys";
import { ChatSendOffReasonContext } from "@/components/chat/chat-send-off-reason-context";
import { toast } from "sonner";
import { ChatFindHighlighter } from "@/components/chat/chat-find-highlighter";
import { ChatTimeline } from "@/components/chat/chat-timeline";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import {
  installLegendListTestClock,
  installLegendListViewportMetrics,
  restoreLegendListTestClock,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import {
  transcriptListRows,
  type TranscriptListRow,
} from "@/stores/chats/transcript-list-rows";
import { sandboxReplyProbe } from "@/hooks/sandboxes/__tests__/sandbox-list-reply";
import type { SandboxListFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { TestRouterProvider } from "@/__tests__/with-test-router";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import {
  sandboxSetupEnvironmentId,
  sandboxSetupEpicId,
  sandboxSetupOfferCards,
  sandboxSetupTaskFrames,
  sandboxSetupProposalStamp,
} from "@traycer/protocol/host/__tests__/__fixtures__/sandbox-setup";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type {
  SandboxSetupFailedRepository,
  SandboxSetupSubscribeServerFrame,
  SandboxSetupSubscribeServerFrameV10,
  SandboxSetupSubscribeServerFrameV11,
} from "@traycer/protocol/host/sandbox-setup";
import type { SandboxCatalogue } from "@traycer/protocol/host/sandbox-control";
import type {
  SandboxSetupApproval,
  SandboxSetupBuild,
  SandboxSetupBuildLogPage,
  SandboxSetupServerResult,
} from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { sha256Hex } from "@/lib/composer/landing-image-store";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import type {
  IHostStreamClient,
  ReconnectAllOptions,
} from "@traycer-clients/shared/host-transport/host-stream-client";
import type {
  IStreamSession,
  ServerFrameHandler,
  StatusChangeHandler,
  StreamFrameEnvelope,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import type { StreamParamsProvider } from "@traycer-clients/shared/host-transport/i-stream-client";
import type { AvailabilityRecoveryKind } from "@traycer-clients/shared/host-transport/availability-recovery-kind";
import type {
  ParamsOf,
  StreamMethodSupport,
} from "@traycer-clients/shared/host-transport/ws-stream-client";
import { budgetCatalogue } from "@/lib/sandboxes/__tests__/sandbox-catalogue-fixture";
import { useAuthStore } from "@/stores/auth/auth-store";
import { landingDraftKey } from "@/lib/persist";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { landingDraftOwnSurfaceKey } from "@/stores/host/surface-host-selection-store";
import {
  readStagedSandbox,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import { ChatTranscriptProvider } from "@/components/chat/chat-transcript-context";
import type { NextStepSend } from "@/components/chat/segments/next-steps-action-group";
import { SandboxSetupTranscriptContext } from "../sandbox-setup-transcript-context";
import { SandboxSetupTaskTranscript } from "../sandbox-setup-task-transcript";
import { SandboxSetupSettingsSection } from "../sandbox-setup-settings";
import { useSandboxSetupTab } from "@/hooks/sandbox-setup/use-sandbox-setup-tab";
import { StampedSandboxSetupProposal } from "../stamped-sandbox-setup-proposal";
import type {
  SandboxSetupProposalRead,
  SandboxSetupSettings,
} from "../sandbox-setup-account";

/** A frame as any released host sends it. */
type HostSetupFrame =
  | SandboxSetupSubscribeServerFrame
  | SandboxSetupSubscribeServerFrameV11
  | SandboxSetupSubscribeServerFrameV10;

type FakeSessionContract = IStreamSession & {
  emit(frame: HostSetupFrame): void;
  closed: boolean;
};

type FakeStreamClient = IHostStreamClient<HostStreamRpcRegistry>;

const state = vi.hoisted(() => ({
  streamClient: null as FakeStreamClient | null,
  sessions: [] as FakeSessionContract[],
  sessionWaiters: [] as Array<(session: FakeSessionContract) => void>,
  openRequests: [] as Array<{
    readonly method: string;
    readonly params: unknown;
  }>,
  setupAccountReads: [] as string[],
  setupAccountReadWaiters: [] as Array<{
    readonly operation: string;
    readonly resolve: () => void;
  }>,
  settingsStatus: 200,
  buildListReads: [] as string[],
  builds: [] as SandboxSetupBuild[],
  logPages: new Map<string | null, SandboxSetupBuildLogPage>(),
  logReads: [] as Array<string | null>,
  /** Non-null: a log read answers only once the returned promise resolves. */
  logReadGate: null as (() => Promise<void>) | null,
  approved: null as SandboxSetupSettings["approved"],
  windowsSettings: null as SandboxSetupSettings | null,
  running: null as SandboxSetupSettings["running"],
  history: [] as SandboxSetupSettings["history"],
  taskRows: new Map<
    string,
    { readonly epic: { readonly light: { readonly title: string } } }
  >(),
  viewerId: "viewer-creator",
  streamSupport: "supported" as StreamMethodSupport,
  chatTarget: { environmentId: "environment-1", os: "linux" as const } as {
    readonly environmentId: string;
    readonly os: "linux";
  } | null,
  // Non-null: `useChatSandboxTarget` is the real hook reading this list.
  listedSandboxes: null as SandboxSummary[] | null,
  visible: true,
  offerRenders: 0,
  sandboxState: "none" as "none" | "released",
  versionRead: null as SandboxSetupProposalRead | null,
  /** Answers for one version each, ahead of `versionRead`. */
  versionReads: new Map<unknown, SandboxSetupProposalRead>(),
  /** A version read that answers when, and as, the test says. */
  versionReplies: new Map<
    unknown,
    () => Promise<{ readonly status: number; readonly text: string }>
  >(),
  chatSession: null as ChatSessionStoreHandle | null,
  canEdit: true,
  originClient: {},
  /** The default host's client; the chat runs on another host. */
  hostClient: null as object | null,
  hostBinding: null as {
    readonly auth: {
      readonly environmentCloud: () => EnvironmentCloud;
      listSandboxSetupBuilds: (environmentId: string) => Promise<{
        kind: "ok";
        value: { builds: SandboxSetupBuild[] };
      }>;
    };
    readonly directory: {
      findById: (hostId: string) => object | null;
      getLocalEntry: () => null;
      onChange: () => { readonly dispose: () => void };
    };
    readonly hostClient: {
      createRequesterForHostId: (hostId: string) => object;
    };
  } | null,
  catalogue: null as SandboxCatalogue | null,
}));

class FakeSetupSession implements FakeSessionContract {
  private frameHandler: ServerFrameHandler = () => undefined;
  closed = false;

  sendClientFrame(
    _envelope: StreamFrameEnvelope,
    _binaryPayload: Uint8Array | null,
  ): void {}

  onServerFrame(handler: ServerFrameHandler): void {
    this.frameHandler = handler;
  }

  onStatusChange(_handler: StatusChangeHandler): void {}

  requestReconnect(): void {}

  hasSentOpenRequest(): boolean {
    return false;
  }

  getNegotiatedSchemaVersion(): SchemaVersion | null {
    return null;
  }

  close(): void {
    this.closed = true;
  }

  emit(frame: HostSetupFrame): void {
    const envelope: StreamFrameEnvelope = { ...frame };
    this.frameHandler(envelope, null);
  }
}

class FakeSetupStreamClient implements FakeStreamClient {
  readonly instanceId = "setup-task-transcript-test";

  subscribe<Method extends keyof HostStreamRpcRegistry & string>(
    method: Method,
    params: ParamsOf<HostStreamRpcRegistry, Method>,
  ): IStreamSession {
    if (method !== "sandboxSetup.subscribe")
      throw new Error(`unexpected stream method ${method}`);
    state.openRequests.push({ method, params });
    const session = new FakeSetupSession();
    state.sessions.push(session);
    state.sessionWaiters.shift()?.(session);
    return session;
  }

  subscribeWithParamsProvider<
    Method extends keyof HostStreamRpcRegistry & string,
  >(
    _method: Method,
    _paramsProvider: StreamParamsProvider<HostStreamRpcRegistry, Method>,
  ): IStreamSession {
    return new FakeSetupSession();
  }

  getMethodSchemaVersion<Method extends keyof HostStreamRpcRegistry & string>(
    _method: Method,
  ): SchemaVersion | null {
    return null;
  }

  getMethodSupport<Method extends keyof HostStreamRpcRegistry & string>(
    _method: Method,
  ): StreamMethodSupport {
    return "supported";
  }

  subscribeMethodSupport(_listener: () => void): () => void {
    return () => undefined;
  }

  subscribeAvailabilityRecovered(
    _listener: (kind: AvailabilityRecoveryKind) => void,
  ): () => void {
    return () => undefined;
  }

  close(_reason: string): void {}

  isClosed(): boolean {
    return false;
  }

  getClosedReason(): string | null {
    return null;
  }

  onClosed(_listener: () => void): () => void {
    return () => undefined;
  }

  notifyBearerRotated(): void {}

  notifyCloudVerdictChanged(): void {}

  reconnectAll(_reason: string, _options: ReconnectAllOptions): void {}

  isReady(): boolean {
    return true;
  }
}

vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: (hostId: string | null) =>
    hostId === null ? null : { hostId },
}));

vi.mock("@/hooks/host/use-host-stream-client-for", () => ({
  useHostStreamClientFor: () => state.streamClient,
}));

vi.mock("@/lib/host/stream-auth-revalidator", () => ({
  useStreamAuthRevalidator: () => null,
}));

vi.mock("@/lib/host/stream-runtime-context", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/host/stream-runtime-context")
  >()),
  useStreamMethodSupportFor: () => state.streamSupport,
}));

vi.mock("@/providers/use-open-epic-handle", () => ({
  // A task that holds no chat: a bubble reads its conversation's colour from
  // the store and falls back to the accent.
  useMaybeOpenEpicHandle: () => ({
    epicId: "task-epic",
    store: {
      getState: () => ({ chats: { byId: {} } }),
      subscribe: () => () => undefined,
    },
  }),
}));

vi.mock("@/hooks/sandboxes/use-chat-sandbox-state", () => ({
  useChatSandboxState: () => ({ kind: state.sandboxState }),
}));

vi.mock(
  "@/hooks/sandbox-setup/use-sandbox-setup-reads",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/sandbox-setup/use-sandbox-setup-reads")
      >();
    return {
      ...actual,
      useChatSandboxTarget: (
        ...args: Parameters<typeof actual.useChatSandboxTarget>
      ) =>
        state.listedSandboxes === null
          ? state.chatTarget
          : actual.useChatSandboxTarget(...args),
    };
  },
);

vi.mock("../sandbox-setup-offer", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../sandbox-setup-offer")>();
  function CountedSandboxSetupOffer(
    props: Parameters<typeof actual.SandboxSetupOffer>[0],
  ) {
    useEffect(() => {
      state.offerRenders += 1;
    });
    return <actual.SandboxSetupOffer {...props} />;
  }
  return { ...actual, SandboxSetupOffer: CountedSandboxSetupOffer };
});

vi.mock("@/hooks/sandbox-setup/use-sandbox-setup-actions", () => ({
  useDeclineSandboxSetup: () => ({
    mutate: () => undefined,
    isPending: false,
    isError: false,
  }),
  useSandboxSetupVersionAction: () => ({
    mutate: () => undefined,
    isPending: false,
    pendingAction: undefined,
    isError: false,
    data: undefined,
    refusal: null,
    lastAction: undefined,
  }),
}));

vi.mock("@/lib/registries/chat-session-registry", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/registries/chat-session-registry")
  >()),
  useExistingChatSessionHandle: () => state.chatSession,
}));

vi.mock("@/hooks/epic/use-epic-get-task-contexts-query", () => ({
  useEpicGetTaskContextsForClient: () => ({ tasksById: state.taskRows }),
}));

vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => ({ hostId: "task-host" }),
}));

vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({
    isSuccess: true,
    data: {
      environments: [
        {
          environmentId: "decoy-environment",
          ownerKind: "team",
          ownerId: "decoy-team",
          label: "Decoy team",
        },
        {
          environmentId: sandboxSetupEnvironmentId,
          ownerKind: "user",
          ownerId: state.viewerId,
          label: "Personal",
        },
      ],
    },
  }),
}));

vi.mock("@/hooks/sandboxes/use-sandbox-catalogue-query", () => ({
  useSandboxCatalogue: () => ({ data: state.catalogue }),
}));

vi.mock("@/hooks/sandboxes/use-sandbox-defaults", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/sandboxes/use-sandbox-defaults")
  >()),
  useSandboxDefaults: () => new Map(),
}));

vi.mock("@/hooks/host/use-host-client-for", () => ({
  buildDialableHostClient: () => state.originClient,
}));

vi.mock("@/lib/host", () => ({
  useHostBinding: () => state.hostBinding,
  useHostClient: () => state.hostClient,
}));

vi.mock("@/lib/host/runtime", () => ({
  useHostBinding: () => null,
  useOptionalHostClient: () => state.hostClient,
}));

vi.mock("@/hooks/host/use-host-query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/host/use-host-query")>()),
  useHostMutation: () => ({
    mutate: () => undefined,
  }),
}));

vi.mock("@/components/diff/diff-content-primitive", () => ({
  DiffContentPrimitive: (props: {
    readonly cacheScope: string;
    readonly patch: string;
  }) => <pre data-version-id={props.cacheScope}>{props.patch}</pre>,
}));

function setupSettingsReply() {
  return {
    setup: { enabled: true, turnOnCount: 4 },
    canEdit: state.canEdit,
    waiting: [],
    waitingRepositories: [],
    approved: state.approved,
    running: state.running,
    history: state.history,
  };
}

const listSandboxes = vi.fn<() => Promise<SandboxListFetchResult>>();
const cancelSandboxSetupBuild =
  vi.fn<
    (
      environmentId: string,
      approval: SandboxSetupApproval,
    ) => Promise<SandboxSetupServerResult<{ buildIds: string[] }>>
  >();
const rebuildSandboxSetup =
  vi.fn<
    (
      environmentId: string,
      approval: SandboxSetupApproval,
    ) => Promise<SandboxSetupServerResult<{ buildId: string }>>
  >();
const selectSandboxSetupBuild =
  vi.fn<
    (
      environmentId: string,
      buildId: string,
      turnOnCount: number,
    ) => Promise<
      SandboxSetupServerResult<SandboxSetupApproval & { versionId: string }>
    >
  >();
/** Every host's requests, which storing a build's log goes through. */
const hostRequest =
  vi.fn<
    (
      hostId: string,
      method: string,
      params: unknown,
    ) => Promise<{ ok: boolean }>
  >();

function hostRequester(hostId: string) {
  return {
    requestWithOptions: (method: string, params: unknown) =>
      hostRequest(hostId, method, params),
  };
}

/** The version read's answer; any other operation is a route not there. */
function answerOther(
  operation: string,
  body: unknown,
): Promise<{ readonly status: number; readonly text: string }> {
  const versionId =
    typeof body === "object" && body !== null && "versionId" in body
      ? body.versionId
      : undefined;
  const reply = state.versionReplies.get(versionId);
  if (operation === "version" && reply !== undefined) return reply();
  const versionRead = state.versionReads.get(versionId) ?? state.versionRead;
  if (operation === "version" && versionRead !== null)
    return Promise.resolve({ status: 200, text: JSON.stringify(versionRead) });
  return Promise.resolve({ status: 404, text: "{}" });
}

function makeSetupAuth() {
  listSandboxes.mockReset().mockImplementation(() =>
    Promise.resolve({
      kind: "ok",
      response: { sandboxes: state.listedSandboxes ?? [] },
    }),
  );
  cancelSandboxSetupBuild
    .mockReset()
    .mockResolvedValue({ kind: "ok", value: { buildIds: [] } });
  rebuildSandboxSetup
    .mockReset()
    .mockResolvedValue({ kind: "ok", value: { buildId: "rebuilt" } });
  selectSandboxSetupBuild.mockReset().mockResolvedValue({
    kind: "ok",
    value: {
      os: "linux",
      turnOnCount: 4,
      approvalNumber: 4,
      versionId: sandboxSetupProposalStamp.versionId,
    },
  });
  hostRequest.mockReset().mockResolvedValue({ ok: true });
  const cloud: EnvironmentCloud = {
    authnBaseUrl: "https://auth.example.test",
    bearer: { kind: "cloud", getBearerToken: () => "setup-test-token" },
    onOriginSignIn: () => true,
    transport: (request) => {
      const operation = new URL(request.url).pathname.split("/").at(-1) ?? "";
      state.setupAccountReads.push(operation);
      state.setupAccountReadWaiters = state.setupAccountReadWaiters.filter(
        (waiter) => {
          if (waiter.operation !== operation) return true;
          waiter.resolve();
          return false;
        },
      );
      if (operation === "settings") {
        const body = request.body;
        const windows =
          typeof body === "object" &&
          body !== null &&
          "os" in body &&
          body.os === "windows";
        const settings = windows
          ? (state.windowsSettings ?? {
              ...setupSettingsReply(),
              setup: { enabled: false, turnOnCount: 4 },
            })
          : setupSettingsReply();
        return Promise.resolve(
          state.settingsStatus === 200
            ? { status: 200, text: JSON.stringify(settings) }
            : {
                status: state.settingsStatus,
                text: JSON.stringify({ statusCode: state.settingsStatus }),
              },
        );
      }
      if (operation === "read-decline")
        return Promise.resolve({
          status: 200,
          text: JSON.stringify({
            setup: { enabled: true, turnOnCount: 4 },
            declined: false,
          }),
        });
      return answerOther(operation, request.body);
    },
  };
  return {
    environmentCloud: () => cloud,
    listSandboxes,
    cancelSandboxSetupBuild,
    rebuildSandboxSetup,
    selectSandboxSetupBuild,
    listSandboxSetupBuilds: (_environmentId: string) => {
      state.buildListReads.push(_environmentId);
      return Promise.resolve({
        kind: "ok" as const,
        value: { builds: state.builds },
      });
    },
    readSandboxSetupBuildLog: (
      _environmentId: string,
      _buildId: string,
      before: string | null,
    ) => {
      state.logReads.push(before);
      const value = state.logPages.get(before);
      const reply =
        value === undefined
          ? { kind: "unavailable" as const }
          : { kind: "ok" as const, value };
      return state.logReadGate === null
        ? Promise.resolve(reply)
        : state.logReadGate().then(() => reply);
    },
  };
}

import { useTaskLossRegister } from "@/stores/epics/task-loss-register-store";

const LANDING_DRAFT_PERSIST_KEY = landingDraftKey("viewer-creator");

function setViewer(viewerId: string): void {
  state.viewerId = viewerId;
  useAuthStore.getState().setSignedIn(
    {
      userId: viewerId,
      userName: viewerId,
      email: `${viewerId}@example.test`,
    },
    { userId: viewerId, username: viewerId },
    [],
  );
}

function transcriptTree(
  canAct: boolean,
  chatId: string,
  queryClient: QueryClient,
) {
  return transcriptTreeOf(canAct, chatId, queryClient, <TranscriptCards />);
}

function transcriptTreeOf(
  canAct: boolean,
  chatId: string,
  queryClient: QueryClient,
  children: ReactNode,
) {
  return (
    <TestRouterProvider>
      <QueryClientProvider client={queryClient}>
        <TabHostContext.Provider value="task-host">
          <PaneVisibilityContext value={state.visible}>
            <SandboxSetupTaskTranscript
              hostId="task-host"
              epicId={sandboxSetupEpicId}
              chatId={chatId}
              canAct={canAct}
              worktreeBinding={null}
            >
              {children}
            </SandboxSetupTaskTranscript>
          </PaneVisibilityContext>
        </TabHostContext.Provider>
      </QueryClientProvider>
    </TestRouterProvider>
  );
}

function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
}

function TranscriptCards() {
  const transcript = useContext(SandboxSetupTranscriptContext);
  return transcript?.cards(new Set()) ?? null;
}

function nextSetupAccountRead(operation: string): Promise<void> {
  return new Promise((resolve) =>
    state.setupAccountReadWaiters.push({ operation, resolve }),
  );
}

function nextActiveDraft(): Promise<void> {
  return new Promise((resolve) => {
    const unsubscribe = useLandingDraftStore.subscribe((draftState) => {
      if (draftState.activeDraftId === null) return;
      unsubscribe();
      resolve();
    });
    onTestFinished(unsubscribe);
  });
}

function nextSession(): Promise<FakeSessionContract> {
  return new Promise((resolve) => state.sessionWaiters.push(resolve));
}

beforeEach(() => {
  state.streamClient = new FakeSetupStreamClient();
  state.sessions.length = 0;
  state.sessionWaiters.length = 0;
  state.openRequests.length = 0;
  state.setupAccountReads.length = 0;
  state.setupAccountReadWaiters.length = 0;
  state.settingsStatus = 200;
  state.buildListReads.length = 0;
  state.builds = [];
  state.approved = null;
  state.windowsSettings = null;
  state.running = null;
  state.history = [];
  state.logPages.clear();
  state.logReads.length = 0;
  state.logReadGate = null;
  state.taskRows.clear();
  for (const [
    index,
    taskId,
  ] of sandboxSetupOfferCards.linked.setupEpicIds.entries()) {
    state.taskRows.set(taskId, {
      epic: { light: { title: `Setup task ${index + 1}` } },
    });
  }
  state.listedSandboxes = null;
  state.visible = true;
  state.offerRenders = 0;
  state.streamSupport = "supported";
  state.chatTarget = {
    environmentId: sandboxSetupEnvironmentId,
    os: "linux",
  };
  state.sandboxState = "none";
  state.versionRead = null;
  state.versionReads.clear();
  state.versionReplies.clear();
  state.chatSession?.dispose();
  state.chatSession = null;
  useChatTranscriptJumpStore.setState({ requestsByTileId: {} });
  state.canEdit = true;
  state.originClient = {};
  state.hostClient = hostRequester("default-host");
  state.catalogue = budgetCatalogue(480_000);
  state.hostBinding = {
    auth: makeSetupAuth(),
    directory: {
      findById: () => ({ hostId: "task-host" }),
      getLocalEntry: () => null,
      onChange: () => ({ dispose: () => undefined }),
    },
    hostClient: { createRequesterForHostId: hostRequester },
  };
  localStorage.removeItem(LANDING_DRAFT_PERSIST_KEY);
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  useStagedSandboxStore.setState({ bySurface: {} });
  useTaskLossRegister.setState({ byUserId: {} });
  setViewer("viewer-creator");
});

afterEach(() => {
  cleanup();
  localStorage.removeItem(LANDING_DRAFT_PERSIST_KEY);
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  useStagedSandboxStore.setState({ bySurface: {} });
  useTaskLossRegister.setState({ byUserId: {} });
  useAuthStore.getState().setSignedOut();
});

function SetupSettings(props: {
  readonly environmentId: string;
  readonly beforeFixOpen: (() => void) | null;
}) {
  const setup = useSandboxSetupTab(props.environmentId);
  return (
    <SandboxSetupSettingsSection
      environmentId={props.environmentId}
      setup={setup}
      onNewTask={{ linux: null, windows: null }}
      beforeFixOpen={props.beforeFixOpen}
    />
  );
}

type WorkingBuild = Exclude<SandboxSetupBuild, { state: "failed" }>;
type FailedBuild = Extract<SandboxSetupBuild, { state: "failed" }>;

/** A build of the stamped version's approval, queued as an older server reads. */
function savedBuild(overrides: Partial<WorkingBuild>): WorkingBuild {
  return {
    versionId: sandboxSetupProposalStamp.versionId,
    buildId: "saved-build",
    os: "linux",
    state: "queued",
    failureKind: null,
    failedStep: null,
    buildNumber: 1,
    reason: "approved",
    turnOnCount: 4,
    approvalNumber: 3,
    startedAt: null,
    endedAt: null,
    imageCreatedAt: null,
    costMillicredits: 0,
    payer: null,
    stage: null,
    ...overrides,
  };
}

function failedBuild(overrides: Partial<FailedBuild>): FailedBuild {
  return {
    ...savedBuild({ startedAt: 5, endedAt: 6 }),
    state: "failed",
    failureKind: "script",
    failedStep: "system",
    failedStage: null,
    failureMessage: null,
    ...overrides,
  };
}

function renderSettingsWithFailedApproval(
  failureKind: "script" | "platform" | "stopped",
  windowsFailureKind: "script" | "platform" | null,
  beforeFixOpen: (() => void) | null,
) {
  const { versionId, environmentId } = sandboxSetupProposalStamp;
  const repositories = [{ owner: "acme", repo: "widget" }];
  const previousVersionId = "55555555-5555-4555-8555-555555555555";
  const previousApproval = {
    versionId: previousVersionId,
    repositories,
    approvalNumber: 2,
    approvedAt: "2026-11-27T00:00:00Z",
    approver: null,
  };
  state.approved = {
    ...previousApproval,
    versionId,
    approvalNumber: 3,
    approvedAt: "2026-11-28T00:00:00Z",
    script: null,
  };
  state.running = {
    versionId: previousVersionId,
    approvalNumber: 2,
    buildNumber: 1,
    heldLock: null,
    repositories,
  };
  state.history = [state.approved, previousApproval];
  const approvedFailure = failedBuild({
    buildId: "approved-failure",
    failureKind,
    failedStep: failureKind === "platform" ? "create-sandbox" : "system",
  });
  state.builds = [
    approvedFailure,
    {
      ...approvedFailure,
      versionId: previousVersionId,
      buildId: "previous-platform-failure",
      failedStep: "create-sandbox",
      failureKind: "platform",
      buildNumber: 2,
      approvalNumber: 2,
      startedAt: 3,
      endedAt: 4,
    },
    {
      ...approvedFailure,
      versionId: previousVersionId,
      buildId: "image-in-use",
      state: "built",
      failureKind: null,
      failedStep: null,
      approvalNumber: 2,
      startedAt: 1,
      endedAt: 2,
      imageCreatedAt: 2,
    },
  ];
  if (windowsFailureKind !== null) {
    const windowsApproval = {
      ...state.approved,
      versionId: "66666666-6666-4666-8666-666666666666",
    };
    state.windowsSettings = {
      ...setupSettingsReply(),
      approved: windowsApproval,
      running: null,
      history: [windowsApproval],
    };
    state.builds.unshift({
      ...approvedFailure,
      os: "windows",
      versionId: windowsApproval.versionId,
      buildId: "windows-approved-failure",
      failureKind: windowsFailureKind,
      failedStep:
        windowsFailureKind === "platform" ? "create-sandbox" : "system",
      endedAt: 7,
    });
    const [linux] = budgetCatalogue(480_000).providers;
    state.catalogue = {
      providers: [
        linux,
        { ...linux, provider: "gce-windows", os: ["windows"] },
      ],
    };
  }
  const client = makeQueryClient();
  onTestFinished(() => client.clear());
  render(
    <TestRouterProvider>
      <QueryClientProvider client={client}>
        <SetupSettings
          environmentId={environmentId}
          beforeFixOpen={beforeFixOpen}
        />
      </QueryClientProvider>
    </TestRouterProvider>,
  );
  return { approvedFailure, environmentId, client };
}

function openMenu(trigger: HTMLElement): HTMLElement {
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
  return screen.getByRole("menu");
}

/** The Fix under the script of the platform shown. */
async function findScriptFix(): Promise<HTMLElement> {
  const box = await screen.findByRole("region", { name: "Setup script" });
  return within(box).findByRole("button", { name: "Fix with an agent" });
}

function showPlatform(os: "Linux" | "Windows"): void {
  fireEvent.mouseDown(screen.getByRole("tab", { name: os }), { button: 0 });
}

describe("sandbox setup build failure in Settings", () => {
  it("shows Fix for a failed approved script while the older image runs, closes Settings and opens the build draft", async () => {
    const log = "system step failed\n";
    state.logPages.set(null, { text: log, before: null, detail: null });
    const activeDraftsAtClose: Array<string | null> = [];
    const { approvedFailure, environmentId } = renderSettingsWithFailedApproval(
      "script",
      null,
      () => {
        activeDraftsAtClose.push(useLandingDraftStore.getState().activeDraftId);
      },
    );

    const repositories = await screen.findByRole("region", {
      name: "Repositories",
    });
    const repository = within(repositories).getByRole("listitem");
    await waitFor(() =>
      expect(repository.textContent).toBe("acme/widgetBuild failed"),
    );

    const fix = await findScriptFix();
    expect(screen.getByTestId("sandbox-setup-image-status").textContent).toBe(
      "Build failed",
    );
    const box = screen.getByRole("region", { name: "Setup script" });
    expect(
      within(box).getByText(/^New sandboxes still use the image from /),
    ).toBeTruthy();
    expect(within(box).getByRole("button", { name: "Log" })).toBeTruthy();

    const draftOpened = nextActiveDraft();
    fireEvent.click(fix);
    await draftOpened;
    expect(activeDraftsAtClose).toEqual([null]);
    const { activeDraftId, drafts } = useLandingDraftStore.getState();
    const draft = drafts.find(({ id }) => id === activeDraftId);
    const source = draft?.sandboxSetupFixFile;
    if (source === undefined) throw new Error("Missing Fix file source");
    const { versionId, buildId } = approvedFailure;
    expect(source).toEqual({
      environmentId,
      versionId,
      buildId,
      nodeId: source.nodeId,
    });
    const bytes = new TextEncoder().encode(
      `${JSON.stringify({ versionId, buildId, log: "end" })}\n\n${log}`,
    );
    expect(draft?.content.content).toEqual([
      {
        type: "paragraph",
        content: [
          {
            type: "text",
            text: "The build of this environment's setup failed. Fix it.",
          },
        ],
      },
      {
        type: "paragraph",
        content: [
          {
            type: "fileAttachment",
            attrs: {
              id: source.nodeId,
              hash: await sha256Hex(bytes),
              fileName: "build-log.txt",
              mediaType: "text/plain",
              size: bytes.length,
              uploadState: null,
            },
          },
        ],
      },
    ]);
    expect(draft?.sandboxSetupStage?.opened).toMatchObject({
      kind: "new",
      configuration: { kind: "personal" },
      shape: { os: "linux" },
    });
  });

  it("opens the fix draft when its button goes away before its log is read", async () => {
    state.logPages.set(null, {
      text: "system step failed\n",
      before: null,
      detail: null,
    });
    const readStarted = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<void>();
    state.logReadGate = () => {
      readStarted.resolve();
      return answer.promise;
    };
    const { approvedFailure, environmentId, client } =
      renderSettingsWithFailedApproval("script", null, null);
    const fix = await findScriptFix();
    fireEvent.click(fix);
    await readStarted.promise;

    state.builds = [
      ...[11, 10, 9, 8, 7].map((at) => ({
        ...approvedFailure,
        buildId: `newer-${at}`,
        failureKind: "platform" as const,
        failedStep: "create-sandbox" as const,
        startedAt: at,
        endedAt: at,
      })),
      ...state.builds,
    ];
    await refetchAndRender(client, {
      queryKey: sandboxSetupQueryKeys.environment(
        "viewer-creator",
        environmentId,
      ),
    });
    expect(fix.isConnected).toBe(false);

    const draftOpened = nextActiveDraft();
    answer.resolve();
    await draftOpened;
    expect(state.logReads).toEqual([null]);
    const { drafts } = useLandingDraftStore.getState();
    expect(drafts).toHaveLength(1);
    expect(drafts[0].sandboxSetupFixFile).toMatchObject({
      versionId: approvedFailure.versionId,
      buildId: approvedFailure.buildId,
    });
  });

  it("disables Fix on every build while one fix is being opened", async () => {
    state.logPages.set(null, {
      text: "system step failed\n",
      before: null,
      detail: null,
    });
    const readStarted = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<void>();
    state.logReadGate = () => {
      readStarted.resolve();
      return answer.promise;
    };
    const { approvedFailure } = renderSettingsWithFailedApproval(
      "script",
      "script",
      null,
    );
    const linuxFix = await findScriptFix();
    fireEvent.click(linuxFix);
    await readStarted.promise;
    await waitFor(() => {
      expect(linuxFix.getAttribute("aria-busy")).toBe("true");
    });

    showPlatform("Windows");
    const otherFix = await findScriptFix();
    expect(otherFix.hasAttribute("disabled")).toBe(true);
    fireEvent.click(otherFix);

    const draftOpened = nextActiveDraft();
    answer.resolve();
    await draftOpened;
    expect(state.logReads).toEqual([null]);
    const { drafts } = useLandingDraftStore.getState();
    expect(drafts).toHaveLength(1);
    expect(drafts[0].sandboxSetupFixFile).toMatchObject({
      buildId: approvedFailure.buildId,
    });
  });

  it.each([
    { from: "the repository's row menu", fromRow: true },
    { from: "the script box", fromRow: false },
  ])("runs one fix when it is opened from $from", async ({ fromRow }) => {
    state.logPages.set(null, {
      text: "system step failed\n",
      before: null,
      detail: null,
    });
    const readStarted = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<void>();
    state.logReadGate = () => {
      readStarted.resolve();
      return answer.promise;
    };
    const { approvedFailure } = renderSettingsWithFailedApproval(
      "script",
      null,
      null,
    );
    const boxFix = await findScriptFix();
    const repositoryMenu = await screen.findByRole("button", {
      name: "Actions for acme/widget",
    });
    if (fromRow) {
      fireEvent.click(
        within(openMenu(repositoryMenu)).getByRole("menuitem", {
          name: "Fix with an agent",
        }),
      );
      await readStarted.promise;
      await waitFor(() => expect(boxFix.hasAttribute("disabled")).toBe(true));
    } else {
      fireEvent.click(boxFix);
      await readStarted.promise;
      const menu = openMenu(repositoryMenu);
      const rowFix = within(menu).getByRole("menuitem", {
        name: "Fix with an agent",
      });
      await waitFor(() =>
        expect(rowFix.getAttribute("aria-disabled")).toBe("true"),
      );
      fireEvent.keyDown(menu, { key: "Escape" });
    }

    const draftOpened = nextActiveDraft();
    answer.resolve();
    await draftOpened;
    const { drafts } = useLandingDraftStore.getState();
    expect(drafts).toHaveLength(1);
    expect(drafts[0].sandboxSetupFixFile).toMatchObject({
      versionId: approvedFailure.versionId,
      buildId: approvedFailure.buildId,
    });
  });

  it.each([
    { windowsFailureKind: "platform", windowsFix: false },
    { windowsFailureKind: "script", windowsFix: true },
  ] as const)(
    "offers Fix on each platform's own failed script build, with a Windows $windowsFailureKind failure",
    async ({ windowsFailureKind, windowsFix }) => {
      state.logPages.set(null, {
        text: "build failed\n",
        before: null,
        detail: null,
      });
      const { approvedFailure } = renderSettingsWithFailedApproval(
        "script",
        windowsFailureKind,
        null,
      );

      await findScriptFix();
      showPlatform("Windows");
      // Log comes with the failure, so Fix has had its chance to be drawn.
      expect(await screen.findByRole("button", { name: "Log" })).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: "Fix with an agent" }) !== null,
      ).toBe(windowsFix);

      showPlatform("Linux");
      const draftOpened = nextActiveDraft();
      fireEvent.click(await findScriptFix());
      await draftOpened;
      const { activeDraftId, drafts } = useLandingDraftStore.getState();
      const draft = drafts.find(({ id }) => id === activeDraftId);
      expect(draft?.sandboxSetupFixFile).toMatchObject({
        versionId: approvedFailure.versionId,
        buildId: approvedFailure.buildId,
      });
    },
  );

  it.each([
    {
      failureKind: "platform",
      shows: "Build failed",
      repositoryState: "Build failed",
    },
    { failureKind: "stopped", shows: "no state", repositoryState: "" },
  ] as const)(
    "shows $shows without Fix for an approved $failureKind build while the older image runs",
    async ({ failureKind, repositoryState }) => {
      renderSettingsWithFailedApproval(failureKind, null, null);

      // The image's status is drawn only once the builds are read.
      await screen.findByTestId("sandbox-setup-image-status");
      const repositories = screen.getByRole("region", { name: "Repositories" });
      expect(within(repositories).getByRole("listitem").textContent).toBe(
        `acme/widget${repositoryState}`,
      );
      expect(
        screen.queryByRole("button", { name: "Fix with an agent" }),
      ).toBeNull();
    },
  );
});

describe("sandbox setup task transcript projection", () => {
  it.each([true, false])(
    "keeps setup quiet through equal replies (visible %s)",
    async (visible) => {
      state.visible = visible;
      state.listedSandboxes = [
        sandboxSummaryFixture({
          hostId: "task-host",
          environmentId: sandboxSetupEnvironmentId,
          os: "linux",
        }),
      ];
      const client = makeQueryClient();
      const probe = sandboxReplyProbe(listSandboxes, state.listedSandboxes);
      const transcript = transcriptTree(true, "creator-chat", client);
      if (!visible) {
        const hidden = render(transcript);
        expect(listSandboxes).not.toHaveBeenCalled();
        hidden.unmount();
      }
      const ready = visible ? nextSession() : null;
      render(
        <QueryClientProvider client={client}>
          {probe.measure(transcript)}
        </QueryClientProvider>,
      );
      const session = await ready;
      await probe.equalReply();
      await probe.changeRows([]);
      if (session) expect(session.closed).toBe(true);
      else expect(state.sessions).toHaveLength(0);
    },
  );

  it("restores the offer origin with its draft, then reloads the linked task for the same viewer and another eligible viewer", async () => {
    const firstSessionReady = nextSession();
    const firstQueryClient = makeQueryClient();
    const firstView = render(
      transcriptTree(true, "creator-chat", firstQueryClient),
    );
    const firstSession = await firstSessionReady;

    expect(state.openRequests).toEqual([
      {
        method: "sandboxSetup.subscribe",
        params: { kind: "task", epicId: sandboxSetupEpicId },
      },
    ]);
    act(() => firstSession.emit(sandboxSetupTaskFrames.offer));

    fireEvent.click(await screen.findByRole("button", { name: "Set up" }));
    const draftId = useLandingDraftStore.getState().activeDraftId;
    if (draftId === null) throw new Error("expected Set up to open a draft");
    const openedDraft = useLandingDraftStore
      .getState()
      .drafts.find((draft) => draft.id === draftId);
    if (openedDraft === undefined)
      throw new Error("expected the opened draft row");
    expect(openedDraft.content.content?.[0]).toEqual({
      type: "paragraph",
      content: [
        {
          type: "text",
          text: `Set up ${sandboxSetupOfferCards.unlinked.repository.owner}/${sandboxSetupOfferCards.unlinked.repository.repo} for this environment.`,
        },
      ],
    });
    expect(openedDraft.sandboxSetupOrigin).toEqual({
      hostId: "task-host",
      epicId: sandboxSetupEpicId,
      environmentId: sandboxSetupEnvironmentId,
      repository: sandboxSetupOfferCards.unlinked.repository,
    });
    expect(openedDraft.sandboxSetupOrigin).not.toHaveProperty("chatId");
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

    const persisted: unknown = JSON.parse(
      localStorage.getItem(LANDING_DRAFT_PERSIST_KEY) ?? "null",
    );
    expect(persisted).toHaveProperty("state.drafts[0].id", draftId);
    expect(persisted).toHaveProperty("state.drafts[0].content.content[0]", {
      type: "paragraph",
      content: [
        {
          type: "text",
          text: `Set up ${sandboxSetupOfferCards.unlinked.repository.owner}/${sandboxSetupOfferCards.unlinked.repository.repo} for this environment.`,
        },
      ],
    });
    expect(persisted).toHaveProperty(
      "state.drafts[0].sandboxSetupOrigin",
      openedDraft.sandboxSetupOrigin,
    );
    expect(persisted).toHaveProperty(
      "state.drafts[0].sandboxSetupStage.picked",
      null,
    );

    firstView.unmount();
    await useLandingDraftStore.persist.rehydrate();
    const restoredDraft = useLandingDraftStore
      .getState()
      .drafts.find((draft) => draft.id === draftId);
    if (restoredDraft === undefined)
      throw new Error("expected the opened draft to survive rehydration");
    expect(restoredDraft.sandboxSetupOrigin).toEqual(
      openedDraft.sandboxSetupOrigin,
    );
    expect(restoredDraft.sandboxSetupStage).toEqual(
      openedDraft.sandboxSetupStage,
    );

    const restoredSessionReady = nextSession();
    const restoredQueryClient = makeQueryClient();
    const restoredView = render(
      transcriptTree(true, "creator-chat", restoredQueryClient),
    );
    const restoredSession = await restoredSessionReady;
    act(() => restoredSession.emit(sandboxSetupTaskFrames.offer));
    expect(await screen.findByRole("button", { name: "Set up" })).toBeTruthy();

    act(() => restoredSession.emit(sandboxSetupTaskFrames.linkedOffer));
    expect(screen.getByText("Setting up traycerai/traycer")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open task" })).toBeTruthy();
    restoredView.unmount();

    const sameViewerSessionReady = nextSession();
    const sameViewerQueryClient = makeQueryClient();
    const sameViewerView = render(
      transcriptTree(true, "creator-chat", sameViewerQueryClient),
    );
    const sameViewerSession = await sameViewerSessionReady;
    act(() => sameViewerSession.emit(sandboxSetupTaskFrames.linkedOffer));
    await screen.findByText("Setting up traycerai/traycer");
    await screen.findByRole("button", { name: "Open task" });
    sameViewerView.unmount();

    setViewer("viewer-second");
    useTaskLossRegister.setState({ byUserId: {} });
    const secondSessionReady = nextSession();
    const secondQueryClient = makeQueryClient();
    const secondView = render(
      transcriptTree(false, "another-chat", secondQueryClient),
    );
    const secondSession = await secondSessionReady;
    act(() => secondSession.emit(sandboxSetupTaskFrames.linkedOffer));

    await screen.findByText("Setting up traycerai/traycer");
    await screen.findByRole("button", { name: "Open task" });
    expect(screen.queryByRole("button", { name: "Set up" })).toBeNull();
    expect(state.openRequests).toHaveLength(4);
    secondView.unmount();
    firstQueryClient.clear();
    restoredQueryClient.clear();
    sameViewerQueryClient.clear();
    secondQueryClient.clear();
  });

  it.each([
    ["an older host without a sandbox target", null, "supported"],
    [
      "a host that does not support setup subscriptions",
      { environmentId: sandboxSetupEnvironmentId, os: "linux" as const },
      "unsupported",
    ],
  ] as const)(
    "does not read setup data for %s",
    async (_label, target, support) => {
      state.chatTarget = target;
      state.streamSupport = support;
      const queryClient = makeQueryClient();
      const readWindowMs = 60_000;
      const routerStepMs = 10;
      // The clock is fake before mount, and the whole window runs after the
      // transcript mounts: the reads' longest wait is their 60 s backoff cap.
      vi.useFakeTimers();
      onTestFinished(() => {
        vi.useRealTimers();
      });

      render(
        transcriptTreeOf(
          true,
          "legacy-chat",
          queryClient,
          <div data-testid="routed-transcript" />,
        ),
      );
      let elapsedMs = 0;
      while (screen.queryByTestId("routed-transcript") === null) {
        if (elapsedMs >= readWindowMs)
          throw new Error("expected the router to mount the transcript");
        await act(() => vi.advanceTimersByTimeAsync(routerStepMs));
        elapsedMs += routerStepMs;
      }
      await act(() => vi.advanceTimersByTimeAsync(readWindowMs));

      expect(state.openRequests).toEqual([]);
      expect(state.setupAccountReads).toEqual([]);
      expect(state.buildListReads).toEqual([]);
      queryClient.clear();
    },
  );

  it("opens a released proposal Update through the real ordinary draft opener", async () => {
    state.sandboxState = "released";
    state.versionRead = outOfDateProposalRead();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const onSend = vi.fn(() => true);
    render(
      <TestRouterProvider>
        <QueryClientProvider client={queryClient}>
          <ChatTranscriptProvider
            value={{
              chatId: "proposal-chat",
              hostId: "task-host",
              payerHostId: null,
            }}
          >
            <StampedSandboxSetupProposal
              stamp={sandboxSetupProposalStamp}
              nextStepActions={{ canSend: true, onSend }}
              findUnitId="released-proposal"
            />
          </ChatTranscriptProvider>
        </QueryClientProvider>
      </TestRouterProvider>,
    );

    expect(await screen.findByText("Setup changed")).toBeTruthy();
    fireEvent.click(
      await screen.findByRole("button", { name: "Ask the bot to update" }),
    );

    const draftId = useLandingDraftStore.getState().activeDraftId;
    if (draftId === null) throw new Error("expected Update to open a draft");
    const draft = useLandingDraftStore
      .getState()
      .drafts.find((entry) => entry.id === draftId);
    if (draft === undefined)
      throw new Error("expected the opened Update draft");
    expect(draft.content.content?.[0]).toEqual({
      type: "paragraph",
      content: [
        { type: "text", text: "The setup changed. Update this proposal." },
      ],
    });
    expect(draft.sandboxSetupOrigin).toBeUndefined();
    expect(readStagedSandbox(landingDraftOwnSurfaceKey(draftId))).toMatchObject(
      {
        target: {
          kind: "new",
          configuration: { kind: "personal" },
          shape: { os: "linux" },
        },
      },
    );
    const persisted: unknown = JSON.parse(
      localStorage.getItem(LANDING_DRAFT_PERSIST_KEY) ?? "null",
    );
    expect(persisted).toHaveProperty("state.drafts[0].id", draftId);
    expect(persisted).toHaveProperty("state.drafts[0].content.content[0]", {
      type: "paragraph",
      content: [
        { type: "text", text: "The setup changed. Update this proposal." },
      ],
    });
    expect(persisted).not.toHaveProperty("state.drafts[0].sandboxSetupOrigin");
    expect(onSend).not.toHaveBeenCalled();
    queryClient.clear();
  });

  it("keeps transcript find off the stamped proposal card's visible title", async () => {
    state.sandboxState = "released";
    state.versionRead = outOfDateProposalRead();
    const queryClient = makeQueryClient();
    const activeRanges: Range[] = [];
    class RecordingHighlight {
      constructor(...ranges: readonly Range[]) {
        activeRanges.push(...ranges);
      }
    }
    vi.stubGlobal("CSS", {
      highlights: { set: () => undefined, delete: () => undefined },
    });
    vi.stubGlobal("Highlight", RecordingHighlight);
    const { container } = render(
      <TestRouterProvider>
        <QueryClientProvider client={queryClient}>
          <ChatTranscriptProvider
            value={{
              chatId: "proposal-chat",
              hostId: "task-host",
              payerHostId: null,
            }}
          >
            <StampedSandboxSetupProposal
              stamp={sandboxSetupProposalStamp}
              nextStepActions={{ canSend: true, onSend: () => true }}
              findUnitId="find-proposal"
            />
          </ChatTranscriptProvider>
        </QueryClientProvider>
      </TestRouterProvider>,
    );
    await screen.findByText("Setup changed");
    const title = screen.getByText(/^Setup for/);
    // Ordinary transcript text after the card, which find should reach.
    const control = document.createElement("p");
    control.textContent = "Setup for control";
    container.append(control);
    const highlighter = new ChatFindHighlighter();

    try {
      const painted = highlighter.paint({
        root: container,
        query: "Setup for",
        matchCase: false,
        activeMatchIndex: 0,
        scrollActiveIntoView: false,
      });

      expect(title.closest("[data-chat-find-unit]")).not.toBeNull();
      expect(painted).toBe(true);
      expect(activeRanges.map((range) => range.startContainer)).toEqual([
        control.firstChild,
      ]);
    } finally {
      highlighter.dispose();
      vi.unstubAllGlobals();
      queryClient.clear();
    }
  });

  it("asks a new chat to fix once its sandbox is gone, and restores its bounded log reference from the local draft", async () => {
    state.hostClient = null;
    state.sandboxState = "released";
    const { versionId, repositories } = sandboxSetupProposalStamp;
    const buildId = "failed-build";
    const prior = outOfDateProposalRead();
    state.versionRead = {
      ...prior,
      version: { ...prior.version, state: "approved" },
    };
    state.approved = {
      versionId,
      repositories: [...repositories],
      approvalNumber: 3,
      approvedAt: "2026-11-28T00:00:00Z",
      approver: {
        userId: "11111111-1111-4111-8111-111111111111",
        displayName: "Editor",
      },
      script: null,
    };
    state.builds = [failedBuild({ buildId, failedStep: "install" })];
    state.logPages.set(null, {
      text: "failure\n",
      before: "earlier",
      detail: null,
    });
    state.logPages.set("earlier", {
      text: "🐙".repeat(20_000),
      before: "unused",
      detail: null,
    });
    const client = makeQueryClient();
    render(
      <TestRouterProvider>
        <QueryClientProvider client={client}>
          <ChatTranscriptProvider
            value={{
              chatId: "creator-chat",
              hostId: "task-host",
              payerHostId: null,
            }}
          >
            <StampedSandboxSetupProposal
              stamp={sandboxSetupProposalStamp}
              nextStepActions={null}
              findUnitId="failed-proposal"
            />
          </ChatTranscriptProvider>
        </QueryClientProvider>
      </TestRouterProvider>,
    );

    // A failed current setup opens its line by itself.
    await screen.findByRole("button", { name: /Image did not build/ });
    const fixButton = await screen.findByRole("button", {
      name: "Ask the bot to fix",
    });
    const draftOpened = nextActiveDraft();
    fireEvent.click(fixButton);
    await draftOpened;
    const { drafts, activeDraftId } = useLandingDraftStore.getState();
    const draft = drafts.find(({ id }) => id === activeDraftId);
    const source = draft?.sandboxSetupFixFile;
    if (source === undefined) throw new Error("Missing Fix file source");
    expect(source).toMatchObject({
      environmentId: sandboxSetupProposalStamp.environmentId,
      versionId,
      buildId,
    });
    expect(state.logReads).toEqual([null, "earlier"]);
    const encoder = new TextEncoder();
    const header = `${JSON.stringify({ versionId, buildId, log: "end" })}\n\n`;
    const count = Math.floor(
      (64 * 1024 - encoder.encode(header + "failure\n").length) / 4,
    );
    const bytes = encoder.encode(header + "🐙".repeat(count) + "failure\n");
    const hash = await sha256Hex(bytes);
    await useLandingDraftStore.persist.rehydrate();
    const restored = useLandingDraftStore
      .getState()
      .drafts.find(({ id }) => id === activeDraftId);
    expect(restored?.sandboxSetupFixFile).toEqual(source);
    expect(restored?.content.content).toEqual([
      {
        type: "paragraph",
        content: [
          {
            type: "text",
            text: "This setup's image did not build. Its log is attached. Fix the setup and propose it again.",
          },
        ],
      },
      {
        type: "paragraph",
        content: [
          {
            type: "fileAttachment",
            attrs: {
              id: source.nodeId,
              hash,
              fileName: "build-log.txt",
              mediaType: "text/plain",
              size: bytes.length,
              uploadState: null,
            },
          },
        ],
      },
    ]);
    client.clear();
  });

  it("shows nothing for a setup check that fails before any answer, and keeps the card with the error once setup has answered on", async () => {
    state.settingsStatus = 500;
    const sessionReady = nextSession();
    const client = makeQueryClient();
    render(transcriptTree(true, "creator-chat", client));
    const session = await sessionReady;
    const settingsRequested = nextSetupAccountRead("settings");
    act(() => session.emit(sandboxSetupTaskFrames.offer));
    const environment = {
      queryKey: sandboxSetupQueryKeys.environment(
        "viewer-creator",
        sandboxSetupEnvironmentId,
      ),
      type: "active",
    } as const;
    await settingsRequested;
    await refetchAndRender(client, environment);

    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Set up" })).toBeNull();

    state.settingsStatus = 200;
    await refetchAndRender(client, environment);
    expect(await screen.findByRole("button", { name: "Set up" })).toBeTruthy();

    state.settingsStatus = 500;
    await refetchAndRender(client, environment);
    expect(screen.getByText("Could not load setup.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Set up" })).toBeTruthy();

    state.settingsStatus = 200;
    await refetchAndRender(client, environment);
    expect(screen.queryByText("Could not load setup.")).toBeNull();
    expect(screen.getByRole("button", { name: "Set up" })).toBeTruthy();
    client.clear();
  });

  it("draws no setup card, reading nothing, while the session is unverified, and draws it again once the session is verified", async () => {
    const sessionReady = nextSession();
    const client = makeQueryClient();
    render(transcriptTree(true, "creator-chat", client));
    const session = await sessionReady;
    act(() => session.emit(sandboxSetupTaskFrames.offer));
    expect(await screen.findByRole("button", { name: "Set up" })).toBeTruthy();

    act(() =>
      useAuthStore.getState().setUnverifiedSession(
        {
          userId: state.viewerId,
          userName: state.viewerId,
          email: `${state.viewerId}@example.test`,
        },
        { userId: state.viewerId, username: state.viewerId },
      ),
    );

    expect(screen.queryByRole("button", { name: "Set up" })).toBeNull();
    expect(screen.queryByText("Could not load setup.")).toBeNull();
    expect(client.isFetching({ queryKey: ["sandbox-setup"] })).toBe(0);

    act(() => setViewer(state.viewerId));
    expect(await screen.findByRole("button", { name: "Set up" })).toBeTruthy();
    client.clear();
  });

  it("draws an older host's cards and nothing for the tool switches its frame still carries", async () => {
    installLegendListViewportMetrics();
    installLegendListTestClock();
    onTestFinished(restoreLegendListTestClock);
    const rows = transcriptListRows({
      window: null,
      rendered: [makeMessageAt(1, "user", 10)],
      splitLongTurns: true,
      oldHistory: null,
    });
    const olderHostFrame: SandboxSetupSubscribeServerFrameV10 = {
      kind: "task",
      hasBinaryPayload: false,
      state: {
        cards: [sandboxSetupOfferCards.unlinked],
        toolSwitches: [
          {
            switchId: "switch-1",
            createdAt: 0,
            changes: [{ tool: "node", previous: "20.0.0", current: "22.0.0" }],
          },
        ],
      },
    };
    const toastsBefore = toast.getToasts().length;
    const sessionReady = nextSession();
    const client = makeQueryClient();
    render(
      transcriptTreeOf(
        true,
        "creator-chat",
        client,
        <div style={{ height: 700, width: 800 }}>
          <ChatTimeline
            oldHistory={null}
            rows={rows}
            taskTitle="Test transcript"
            backgroundToolBlockIds={new Set<string>()}
            getMessageActions={() => null}
            nextStepActions={null}
            listRef={{ current: null }}
            isTranscriptWindowInvalidated={false}
            className="h-full"
          />
        </div>,
      ),
    );
    const session = await sessionReady;

    act(() => session.emit(olderHostFrame));

    expect(await screen.findByRole("button", { name: "Set up" })).toBeTruthy();
    await settleLegendList();
    expect(screen.queryByText("Tools updated")).toBeNull();
    expect(toast.getToasts().slice(toastsBefore)).toEqual([]);
    client.clear();
  });

  it("leaves the cards and every unchanged timeline row unrendered when the tile re-renders for a streamed delta", async () => {
    // The list's fake clock would hold the query observers' timer-scheduled
    // notifications back; run them inline.
    notifyManager.setScheduler((callback) => callback());
    onTestFinished(() => {
      notifyManager.setScheduler(defaultScheduler);
    });
    installLegendListViewportMetrics();
    installLegendListTestClock();
    onTestFinished(restoreLegendListTestClock);
    state.listedSandboxes = [
      sandboxSummaryFixture({
        hostId: "task-host",
        environmentId: sandboxSetupEnvironmentId,
        os: "linux",
      }),
    ];
    const queryClient = makeQueryClient();
    const rowRenders = new Map<string, number>();
    const messageAt = (index: number, text: string) => ({
      ...makeMessageAt(index, "user", index * 10),
      content: text,
    });
    const rowsOf = (streamingText: string) =>
      transcriptListRows({
        window: null,
        rendered: [
          messageAt(1, "First row"),
          messageAt(2, "Second row"),
          messageAt(3, streamingText),
        ],
        splitLongTurns: true,
        oldHistory: null,
      });
    const backgroundToolBlockIds = new Set<string>();
    const listRef = { current: null };
    const getMessageActions = (message: { readonly id: string }) => {
      rowRenders.set(message.id, (rowRenders.get(message.id) ?? 0) + 1);
      return null;
    };
    // The tile hands the timeline a new element and a rebuilt row list per
    // delta; the rows before the streaming one keep their objects.
    const tile = (rows: readonly TranscriptListRow[]) =>
      transcriptTreeOf(
        true,
        "creator-chat",
        queryClient,
        <div style={{ height: 700, width: 800 }}>
          <ChatTimeline
            oldHistory={null}
            rows={rows}
            taskTitle="Test transcript"
            backgroundToolBlockIds={backgroundToolBlockIds}
            getMessageActions={getMessageActions}
            nextStepActions={null}
            listRef={listRef}
            isTranscriptWindowInvalidated={false}
            className="h-full"
          />
        </div>,
      );
    const before = rowsOf("Streaming");
    const sessionReady = nextSession();
    const view = render(tile(before));
    const session = await sessionReady;
    act(() => session.emit(sandboxSetupTaskFrames.offer));
    expect(await screen.findByRole("button", { name: "Set up" })).toBeTruthy();
    await settleLegendList();
    const cardsRendered = state.offerRenders;
    const rowsRendered = new Map(rowRenders);
    expect(cardsRendered).toBeGreaterThan(0);
    expect(rowsRendered.size).toBe(3);

    const after = [...before.slice(0, 2), ...rowsOf("Streaming more").slice(2)];
    act(() => {
      view.rerender(tile(after));
    });
    await settleLegendList();

    expect(screen.getByText("Streaming more")).toBeTruthy();
    expect(state.offerRenders).toBe(cardsRendered);
    expect(rowRenders.get("message-1")).toBe(rowsRendered.get("message-1"));
    expect(rowRenders.get("message-2")).toBe(rowsRendered.get("message-2"));
    queryClient.clear();
  });
});

describe("a saved setup's line in the chat", () => {
  const MINUTE = 60_000;
  const NOW = Date.parse("2026-11-28T01:00:00Z");
  const editor = {
    userId: "11111111-1111-4111-8111-111111111111",
    displayName: "Editor",
  };
  const otherVersionId = "55555555-5555-4555-8555-555555555555";
  const onSend = vi.fn(
    (_step: NextStepSend): boolean | Promise<boolean> => true,
  );
  /** Whether the chat takes a message, read when it renders. */
  let canSend = true;
  /** Why the chat's agent can't start, read when it renders. */
  let offReason: string | null = null;
  /** Renders the chat again, for a changed `canSend` or `offReason`. */
  let renderAgain: () => void = () => undefined;

  beforeEach(() => {
    onSend.mockClear();
    canSend = true;
    offReason = null;
  });

  /** The stamped proposal, saved by `approver`, with `builds` for it. */
  function save(
    approver: typeof editor | null,
    builds: SandboxSetupBuild[],
  ): void {
    const { versionId, repositories } = sandboxSetupProposalStamp;
    const read = outOfDateProposalRead();
    const { content } = read.version;
    state.versionRead = {
      ...read,
      version: {
        ...read.version,
        state: "approved",
        approver,
        content: {
          ...content,
          card: {
            ...content.card,
            installed: [{ tool: "node", version: "22", unpinned: false }],
          },
        },
      },
    };
    state.approved = {
      versionId,
      repositories: [...repositories],
      approvalNumber: 3,
      approvedAt: new Date(NOW - 30 * MINUTE).toISOString(),
      approver,
      script: null,
    };
    state.builds = builds;
  }

  /** Numbers the saved proposal, or leaves it from before versions had one. */
  function numberVersion(versionNumber: number | undefined): void {
    if (state.versionRead !== null)
      state.versionRead.version.versionNumber = versionNumber;
  }

  function running(versionId: string): SandboxSetupSettings["running"] {
    return {
      versionId,
      approvalNumber: 3,
      buildNumber: 1,
      heldLock: null,
      repositories: [...sandboxSetupProposalStamp.repositories],
    };
  }

  /** An earlier setup's image, which took `minutes` to build. */
  function earlier(minutes: number): WorkingBuild {
    return savedBuild({
      versionId: otherVersionId,
      buildId: `earlier-${minutes}`,
      state: "built",
      startedAt: NOW - 100 * MINUTE,
      endedAt: NOW - (100 - minutes) * MINUTE,
    });
  }

  const ready = savedBuild({
    state: "built",
    startedAt: NOW - 16 * MINUTE,
    endedAt: NOW - 10 * MINUTE,
  });

  function advance(ms: number) {
    return act(() => vi.advanceTimersByTimeAsync(ms));
  }

  /** Renders the chat on a fake clock and waits for the saved line. */
  async function renderSaved(): Promise<HTMLElement> {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const client = makeQueryClient();
    onTestFinished(() => {
      client.clear();
      vi.useRealTimers();
    });
    const tree = () =>
      transcriptTreeOf(
        true,
        "creator-chat",
        client,
        <ChatSendOffReasonContext value={offReason}>
          <ChatTranscriptProvider
            value={{
              chatId: "creator-chat",
              hostId: "task-host",
              payerHostId: null,
            }}
          >
            <StampedSandboxSetupProposal
              stamp={sandboxSetupProposalStamp}
              nextStepActions={{ canSend, onSend }}
              findUnitId="saved-proposal"
            />
          </ChatTranscriptProvider>
        </ChatSendOffReasonContext>,
      );
    const { rerender } = render(tree());
    renderAgain = () => rerender(tree());
    for (let step = 0; step < 20; step += 1) await advance(10);
    return screen.getByRole("button", { name: /^Setup (v4 · )?saved/ });
  }

  /** The builds read's next poll answers with `builds`. */
  async function poll(builds: SandboxSetupBuild[]): Promise<void> {
    state.builds = builds;
    await advance(5_000);
  }

  /** Lets the elapsed counter tick to `elapsed` ms after `startedAt`. */
  async function tickTo(startedAt: number, elapsed: number): Promise<void> {
    vi.setSystemTime(startedAt + elapsed - 1);
    await advance(1_000);
  }

  const card = () => screen.queryByRole("region", { name: /^Setup for / });

  it("walks one line through queued, installing tools, storing and ready", async () => {
    const history = [earlier(5), earlier(6), earlier(9)];
    save(editor, [savedBuild({}), ...history]);
    const line = await renderSaved();
    const says = (status: string) => {
      expect(screen.getByRole("button", { name: /^Setup saved/ })).toBe(line);
      expect(line.textContent).toBe(`Setup saved by Editor ${status}`);
    };
    says("Image: queued");

    const startedAt = NOW;
    const at = (stage: "installing-tools" | "storing") =>
      savedBuild({ state: "running", stage, startedAt });
    await poll([at("installing-tools"), ...history]);
    await tickTo(startedAt, 130_000);
    says("Image: installing tools · 2:10 of about 6 min");

    await poll([at("storing"), ...history]);
    await tickTo(startedAt, 300_000);
    says("Image: storing · 5:00 of about 6 min");

    await poll([ready, ...history]);
    says("Image ready");
    expect(onSend).not.toHaveBeenCalled();
  });

  it.each([
    {
      stage: "installing-tools" as const,
      history: [],
      status: "Image: installing tools · 2:10",
    },
    {
      stage: null,
      history: [earlier(6)],
      status: "Image: building · 2:10 of about 6 min",
    },
  ])("reads $status while it builds", async ({ stage, history, status }) => {
    const startedAt = NOW - 120_000;
    save(editor, [
      savedBuild({ state: "running", stage, startedAt }),
      ...history,
    ]);
    const line = await renderSaved();
    await tickTo(startedAt, 130_000);

    expect(line.textContent).toBe(`Setup saved by Editor ${status}`);
  });

  const HAS_TOOLS = "Image ready · this sandbox now has the tools";
  const SAVED = "New sandboxes start with this setup.";
  const CHANGES = [
    { tool: "node", previous: "26.14.0", current: "24.20.0" },
    ...["bun", "gh", "go", "jq", "rg", "uv"].map((tool) => ({
      tool,
      previous: null,
      current: "1",
    })),
  ];

  /** A host's report that it has `versionId` selected, five minutes ago. */
  function reports(
    versionId: string,
    changes: typeof CHANGES,
  ): SandboxSetupSubscribeServerFrameV11 {
    return {
      kind: "task",
      hasBinaryPayload: false,
      state: {
        cards: [],
        selected: { versionId, switchedAt: NOW - 5 * MINUTE, changes },
      },
    };
  }

  it.each<{
    when: string;
    frame: HostSetupFrame;
    saved: string | null;
    status: string;
    says: string | null;
  }>([
    {
      when: "this version is selected",
      frame: reports(sandboxSetupProposalStamp.versionId, CHANGES),
      saved: null,
      status: HAS_TOOLS,
      says: `${SAVED} This sandbox switched 5m ago: node 26.14.0 → 24.20.0, 6 tools added.`,
    },
    {
      when: "this version is selected and changed no tool",
      frame: reports(sandboxSetupProposalStamp.versionId, []),
      saved: null,
      status: HAS_TOOLS,
      says: `${SAVED} This sandbox now has its tools.`,
    },
    {
      when: "nothing is selected",
      frame: {
        kind: "task",
        hasBinaryPayload: false,
        state: { cards: [], selected: null },
      },
      saved: null,
      status: "Image ready",
      says: null,
    },
    {
      when: "another version is selected",
      frame: reports(otherVersionId, CHANGES),
      saved: null,
      status: "Image ready",
      says: null,
    },
    {
      when: "an older host reports a switch",
      frame: {
        kind: "task",
        hasBinaryPayload: false,
        state: {
          cards: [],
          toolSwitches: [
            {
              switchId: "switch",
              createdAt: NOW - 5 * MINUTE,
              changes: CHANGES,
            },
          ],
        },
      },
      saved: null,
      status: "Image ready",
      says: null,
    },
    {
      when: "a newer setup is saved",
      frame: reports(sandboxSetupProposalStamp.versionId, CHANGES),
      saved: otherVersionId,
      status: "traycer and traycer-website",
      says: null,
    },
  ])(
    "claims the tools only when it can: $when",
    async ({ frame, saved, status, says }) => {
      save(editor, [ready]);
      state.running = running(sandboxSetupProposalStamp.versionId);
      if (saved !== null && state.approved !== null)
        state.approved = { ...state.approved, versionId: saved };
      const line = await renderSaved();
      const session = state.sessions[0];
      act(() => session.emit(frame));
      await advance(10);

      expect(line.textContent).toBe(`Setup saved by Editor ${status}`);
      fireEvent.click(line);
      expect(screen.queryByText(/This sandbox/)?.textContent ?? null).toBe(
        says,
      );
    },
  );

  it("opens by itself when its image fails, and stays open with its log through the retry", async () => {
    const failure = failedBuild({
      failedStage: "installing-tools",
      failureMessage: "npm ci exited 1",
    });
    state.logPages.set(null, { text: "npm ci\n", before: null, detail: null });
    save(editor, [savedBuild({ state: "running", startedAt: NOW })]);
    const line = await renderSaved();
    expect(line.getAttribute("aria-expanded")).toBe("false");

    await poll([failure]);
    expect(screen.getByRole("button", { name: /^Setup saved/ })).toBe(line);
    expect(line.textContent).toBe(
      "Setup saved by Editor Image failed while installing tools",
    );
    expect(line.getAttribute("aria-expanded")).toBe("true");
    const shown = within(screen.getByRole("region", { name: /^Setup for / }));
    expect(shown.getByText("Image did not build")).toBeTruthy();
    expect(shown.getByText("Failed while installing tools")).toBeTruthy();
    expect(shown.getByText("npm ci exited 1")).toBeTruthy();

    fireEvent.click(shown.getByRole("button", { name: "Open log" }));
    await advance(10);
    const log = screen.getByRole("dialog", { name: "Open log" });
    expect(within(log).getByText("npm ci")).toBeTruthy();

    await poll([savedBuild({ buildId: "retry" }), failure]);
    expect(screen.getByRole("dialog", { name: "Open log" })).toBe(log);
    // The open log hides the chat behind it from role queries.
    expect(
      screen.getByRole("button", { name: /^Setup saved/, hidden: true }),
    ).toBe(line);
    expect(line.getAttribute("aria-expanded")).toBe("true");
    expect(line.textContent).toBe("Setup saved by Editor Image: queued");
  });

  it("keeps an opened row, and the focus on it, through a failed image and its retry", async () => {
    const failure = failedBuild({});
    save(editor, [savedBuild({ state: "running", startedAt: NOW })]);
    const line = await renderSaved();
    fireEvent.click(line);
    const installs = screen.getByRole("button", { name: /^Installs/ });
    fireEvent.click(installs);
    act(() => installs.focus());
    const kept = () => {
      expect(screen.getByRole("button", { name: /^Setup saved/ })).toBe(line);
      expect(line.getAttribute("aria-expanded")).toBe("true");
      expect(screen.getByRole("button", { name: /^Installs/ })).toBe(installs);
      expect(installs.getAttribute("aria-expanded")).toBe("true");
      expect(document.activeElement).toBe(installs);
    };

    await poll([failure]);
    kept();
    expect(line.textContent).toBe("Setup saved by Editor Image did not build");

    await poll([savedBuild({ buildId: "retry" }), failure]);
    kept();
    expect(line.textContent).toBe("Setup saved by Editor Image: queued");
  });

  it("draws a shut line's card only once opened, and keeps its rows from then", async () => {
    save(editor, [ready]);
    const line = await renderSaved();
    expect(card()).toBeNull();

    fireEvent.click(line);
    const installs = screen.getByRole("button", { name: /^Installs/ });
    fireEvent.click(installs);
    fireEvent.click(line);
    fireEvent.click(line);

    expect(screen.getByRole("button", { name: /^Installs/ })).toBe(installs);
    expect(installs.getAttribute("aria-expanded")).toBe("true");
  });

  it.each([
    {
      what: "replaced",
      saved: null,
      build: failedBuild({ failureKind: "replaced" }),
      text: "Setup saved by Editor",
    },
    {
      what: "superseded",
      saved: otherVersionId,
      build: failedBuild({}),
      text: "Setup saved by Editor traycer and traycer-website",
    },
  ])(
    "keeps a $what setup shut, with no image on its line",
    async ({ saved, build, text }) => {
      save(editor, [build]);
      if (saved !== null && state.approved !== null)
        state.approved = { ...state.approved, versionId: saved };
      const line = await renderSaved();

      expect(line.getAttribute("aria-expanded")).toBe("false");
      expect(line.textContent).toBe(text);
    },
  );

  const own = "22222222-2222-4222-8222-222222222222";

  it.each([
    {
      approver: { userId: own, displayName: "Me" },
      verdict: "Setup saved by you",
    },
    { approver: editor, verdict: "Setup saved by Editor" },
    { approver: null, verdict: "Setup saved" },
    {
      approver: { userId: own, displayName: "Me" },
      versionNumber: 4,
      verdict: "Setup v4 · saved by you",
    },
    {
      approver: editor,
      versionNumber: 4,
      verdict: "Setup v4 · saved by Editor",
    },
    { approver: null, versionNumber: 4, verdict: "Setup v4 · saved" },
  ])("says $verdict", async ({ approver, versionNumber, verdict }) => {
    // An approver's id is a uuid, so the viewer takes one to be them.
    setViewer(own);
    save(approver, [ready]);
    numberVersion(versionNumber);
    const line = await renderSaved();

    expect(line.textContent).toBe(`${verdict} Image ready`);
  });

  it("puts the image's status under the line on a narrow window", async () => {
    const media = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) => {
      const list = media(query);
      Object.defineProperty(list, "matches", {
        value: query === "(width < 768px)",
      });
      return list;
    });
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    save(editor, [ready]);
    const line = await renderSaved();

    expect(line.textContent).toBe("Setup saved by Editor");
    expect(line.contains(screen.getByText("Image ready"))).toBe(false);
  });

  describe("its buttons", () => {
    /** The image of the setup saved before this one: 6 min, 12 credits. */
    const previous = savedBuild({
      versionId: otherVersionId,
      buildId: "previous",
      state: "built",
      approvalNumber: 2,
      startedAt: NOW - 100 * MINUTE,
      endedAt: NOW - 94 * MINUTE,
      imageCreatedAt: NOW - 94 * MINUTE,
      costMillicredits: 12_000,
    });
    const building = savedBuild({ state: "running", startedAt: NOW });
    const failed = failedBuild({});
    const cancelled = failedBuild({
      failureKind: "cancelled",
      stage: null,
      failureMessage: "Cancelled",
    });
    const approval = { os: "linux", turnOnCount: 4, approvalNumber: 3 };

    /** Renders the saved line, with its card open. */
    async function openCard() {
      const line = await renderSaved();
      if (line.getAttribute("aria-expanded") === "false") fireEvent.click(line);
      const shown = within(screen.getByRole("region", { name: /^Setup for / }));
      return { line, shown };
    }

    async function press(button: HTMLElement): Promise<void> {
      fireEvent.click(button);
      await advance(10);
    }

    const button = (name: string) => screen.queryByRole("button", { name });

    it.each([
      {
        when: "building, with one to go back to",
        versionNumber: 4,
        builds: [building, previous],
        inUse: false,
        effect:
          "Cancel build keeps v4 saved but not in use. Going back to the previous setup also cancels it.",
        log: true,
        goBack: true,
      },
      {
        when: "still queued, with none",
        versionNumber: undefined,
        builds: [savedBuild({})],
        inUse: false,
        effect: "Cancel build keeps this setup saved but not in use.",
        log: false,
        goBack: false,
      },
      {
        when: "an image of it is in use",
        versionNumber: 4,
        builds: [building],
        inUse: true,
        effect: "Cancel build keeps the last image of v4 in use.",
        log: true,
        goBack: false,
      },
    ])(
      "offers to cancel, saying what that leaves, while $when",
      async ({ versionNumber, builds, inUse, effect, log, goBack }) => {
        save(editor, builds);
        numberVersion(versionNumber);
        if (inUse) state.running = running(sandboxSetupProposalStamp.versionId);
        const { shown } = await openCard();

        expect(shown.getByText(/^Cancel build keeps/).textContent).toBe(effect);
        expect(button("Cancel build")).not.toBeNull();
        expect(button("Open log") !== null).toBe(log);
        expect(button("Go back to the previous setup") !== null).toBe(goBack);
      },
    );

    it("cancels the build once, and then offers to build the image", async () => {
      save(editor, [building, previous]);
      cancelSandboxSetupBuild.mockImplementationOnce(() => {
        state.builds = [cancelled, previous];
        return Promise.resolve({ kind: "ok", value: { buildIds: [] } });
      });
      const { line, shown } = await openCard();

      await press(screen.getByRole("button", { name: "Cancel build" }));

      expect(cancelSandboxSetupBuild.mock.calls).toEqual([
        [sandboxSetupProposalStamp.environmentId, approval],
      ]);
      expect(line.textContent).toBe(
        "Setup saved by Editor Image: not built · nothing uses this setup yet",
      );
      expect(shown.getByText("Saved, not in use")).toBeTruthy();
      expect(shown.getByText("Not built")).toBeTruthy();
      expect(button("Build image")).not.toBeNull();
      expect(shown.getByText("about 6 min, 12 credits")).toBeTruthy();
      expect(button("Cancel build")).toBeNull();
    });

    it.each([
      {
        what: "a build nobody was making",
        running: null,
        status: "Image: not built · nothing uses this setup yet",
        pill: "Saved, not in use",
        effect: "Sandboxes stay as they are until an image is built.",
      },
      {
        what: "a rebuild of the setup in use",
        running: sandboxSetupProposalStamp.versionId,
        status: "Image: not built · the last one is still in use",
        pill: "Saved",
        effect: "The last image of this setup is still in use.",
      },
    ])(
      "keeps the line shut, and not marked failed, for $what that was cancelled",
      async ({ running: inUse, status, pill, effect }) => {
        save(editor, [cancelled]);
        if (inUse !== null) state.running = running(inUse);
        const line = await renderSaved();

        expect(line.getAttribute("aria-expanded")).toBe("false");
        expect(line.textContent).toBe(`Setup saved by Editor ${status}`);
        expect(line.querySelector(".lucide-check")).not.toBeNull();
        expect(line.querySelector(".lucide-triangle-alert")).toBeNull();
        fireEvent.click(line);
        const shown = within(
          screen.getByRole("region", { name: /^Setup for / }),
        );
        expect(shown.getByText(pill, { exact: true })).toBeTruthy();
        expect(
          shown.getByText(`The build was cancelled. ${effect}`),
        ).toBeTruthy();
      },
    );

    it.each([
      {
        answer: "a conflict",
        reply: { kind: "refused" as const, status: 409 },
        alert: null,
        reads: 1,
      },
      {
        answer: "no such route",
        reply: { kind: "route-missing" as const },
        alert: "Could not cancel the build.",
        reads: 0,
      },
    ])(
      "handles a cancel answered with $answer",
      async ({ reply, alert, reads }) => {
        save(editor, [building]);
        cancelSandboxSetupBuild.mockResolvedValueOnce(reply);
        const { line } = await openCard();
        const before = state.buildListReads.length;

        await press(screen.getByRole("button", { name: "Cancel build" }));

        expect(state.buildListReads.length - before).toBe(reads);
        expect(
          screen.queryAllByRole("alert").map((shown) => shown.textContent),
        ).toEqual(alert === null ? [] : [alert]);
        expect(line.textContent).toContain("Image: building");
      },
    );

    it.each([
      { label: "Build image", build: cancelled },
      { label: "Rebuild", build: failed },
    ])(
      "sends one rebuild for two presses of $label",
      async ({ label, build }) => {
        save(editor, [build]);
        await openCard();
        const start = screen.getByRole("button", { name: label });

        act(() => {
          fireEvent.click(start);
          fireEvent.click(start);
        });
        await advance(10);

        expect(rebuildSandboxSetup.mock.calls).toEqual([
          [sandboxSetupProposalStamp.environmentId, approval],
        ]);
      },
    );

    it("asks before going back, and goes to the newest earlier setup that built", async () => {
      const built = (buildId: string, overrides: Partial<WorkingBuild>) => ({
        ...previous,
        buildId,
        ...overrides,
      });
      save(editor, [
        failed,
        built("same-version", {
          versionId: sandboxSetupProposalStamp.versionId,
        }),
        built("not-earlier", { approvalNumber: 3 }),
        built("never-numbered", { buildNumber: null }),
        built("windows", { os: "windows" }),
        failedBuild({
          buildId: "failed-earlier",
          versionId: otherVersionId,
          approvalNumber: 2,
        }),
        previous,
        built("older", { approvalNumber: 1 }),
      ]);
      numberVersion(4);
      await openCard();

      await press(
        screen.getByRole("button", { name: "Go back to the previous setup" }),
      );
      expect(button("Go back to the previous setup")).toBeNull();
      expect(button("Ask the bot to fix")).toBeNull();
      expect(document.activeElement).not.toBe(document.body);

      await press(screen.getByRole("button", { name: "Keep v4" }));
      expect(button("Go back")).toBeNull();
      expect(button("Ask the bot to fix")).not.toBeNull();
      expect(selectSandboxSetupBuild).not.toHaveBeenCalled();

      await press(
        screen.getByRole("button", { name: "Go back to the previous setup" }),
      );
      await press(screen.getByRole("button", { name: "Go back" }));
      expect(selectSandboxSetupBuild.mock.calls).toEqual([
        [sandboxSetupProposalStamp.environmentId, "previous", 4],
      ]);
    });

    const FREE =
      "Its image already exists, so nothing is built and it costs nothing.";
    const REBUILT = "Its image is built again: about 6 min, 12 credits.";
    const LATER = "Running sandboxes switch back when it is ready.";

    it.each([
      {
        when: "the earlier image can be reused",
        reusable: true,
        inUse: sandboxSetupProposalStamp.versionId,
        here: false,
        node: "26.14.0",
        words: `${FREE} Running sandboxes switch back straight away.`,
      },
      {
        when: "it cannot",
        reusable: false,
        inUse: sandboxSetupProposalStamp.versionId,
        here: false,
        node: "26.14.0",
        words: `${REBUILT} ${LATER}`,
      },
      {
        when: "the server does not say",
        reusable: undefined,
        inUse: sandboxSetupProposalStamp.versionId,
        here: false,
        node: "26.14.0",
        words: `${REBUILT} ${LATER}`,
      },
      {
        when: "the earlier setup, edited in Settings, is still in use",
        reusable: true,
        inUse: otherVersionId,
        here: false,
        node: null,
        words: `${FREE} Running sandboxes keep the tools they have.`,
      },
      {
        when: "this chat's sandbox is running",
        reusable: true,
        inUse: sandboxSetupProposalStamp.versionId,
        here: true,
        node: "26.14.0",
        words: `${FREE} Running sandboxes switch back straight away, this one to node 26.14.0.`,
      },
      {
        when: "it installs what is in use",
        reusable: true,
        inUse: sandboxSetupProposalStamp.versionId,
        here: false,
        node: "22",
        words: `${FREE} Running sandboxes keep the tools they have.`,
      },
      {
        when: "what it installs is not known",
        reusable: true,
        inUse: sandboxSetupProposalStamp.versionId,
        here: true,
        node: null,
        words: `${FREE} Running sandboxes then use that setup's tools.`,
      },
    ])(
      "says what going back does and costs when $when",
      async ({ reusable, inUse, here, node, words }) => {
        save(editor, [failed, { ...previous, imageReusable: reusable }]);
        state.running = running(inUse);
        const { version } = outOfDateProposalRead();
        state.versionReads.set(otherVersionId, {
          setup: { enabled: true, turnOnCount: 4 },
          version: {
            ...version,
            versionId: otherVersionId,
            content: {
              ...version.content,
              card: {
                ...version.content.card,
                installed:
                  node === null
                    ? []
                    : [{ tool: "node", version: node, unpinned: false }],
              },
            },
          },
        });
        if (here)
          state.listedSandboxes = [
            sandboxSummaryFixture({
              hostId: "task-host",
              environmentId: sandboxSetupEnvironmentId,
              os: "linux",
            }),
          ];
        const { shown } = await openCard();

        await press(
          screen.getByRole("button", { name: "Go back to the previous setup" }),
        );

        expect(
          shown.getByText("Go back to the previous setup?").parentElement
            ?.textContent,
        ).toBe(`Go back to the previous setup? ${words}`);
      },
    );

    it("keeps the confirm, and says so, when going back fails", async () => {
      save(editor, [failed, previous]);
      selectSandboxSetupBuild.mockResolvedValueOnce({
        kind: "refused",
        status: 409,
      });
      await openCard();
      await press(
        screen.getByRole("button", { name: "Go back to the previous setup" }),
      );

      await press(screen.getByRole("button", { name: "Go back" }));

      expect(screen.getByRole("alert").textContent).toBe(
        "Could not go back to the previous setup.",
      );
      await press(screen.getByRole("button", { name: "Keep this setup" }));
      await press(
        screen.getByRole("button", { name: "Go back to the previous setup" }),
      );
      expect(button("Go back")).not.toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
    });

    const refused = { kind: "refused" as const, status: 500 };

    it.each([
      {
        what: "cancel",
        builds: [building],
        refuse: () => cancelSandboxSetupBuild.mockResolvedValueOnce(refused),
        presses: ["Cancel build"],
        says: "Could not cancel the build.",
        next: [{ ...building, buildId: "next" }],
      },
      {
        what: "rebuild",
        builds: [failed],
        refuse: () => rebuildSandboxSetup.mockResolvedValueOnce(refused),
        presses: ["Rebuild"],
        says: "Could not build the image.",
        next: [{ ...failed, buildId: "next" }],
      },
      {
        what: "go-back",
        builds: [failed, previous],
        refuse: () => selectSandboxSetupBuild.mockResolvedValueOnce(refused),
        presses: ["Go back to the previous setup", "Go back"],
        says: "Could not go back to the previous setup.",
        next: [failed, { ...previous, buildId: "next" }],
      },
    ])(
      "does not say of another build that a $what failed",
      async ({ builds, refuse, presses, says, next }) => {
        save(editor, builds);
        refuse();
        await openCard();
        for (const name of presses)
          await press(screen.getByRole("button", { name }));
        expect(screen.getByRole("alert").textContent).toBe(says);

        await poll(next);

        expect(screen.queryByRole("alert")).toBeNull();
        expect(button(presses[presses.length - 1])).not.toBeNull();
      },
    );

    it("does not open an Image row with nothing under it", async () => {
      save(editor, [failedBuild({ failureKind: "replaced", startedAt: null })]);
      const { shown } = await openCard();

      expect(
        shown.getByText("Not built: a newer build took its place"),
      ).toBeTruthy();
      expect(shown.queryByRole("button", { name: /^Image/ })).toBeNull();
    });

    it.each([
      { who: "a viewer who cannot edit setup", canEdit: false, saved: null },
      {
        who: "a setup with a newer one saved",
        canEdit: true,
        saved: otherVersionId,
      },
    ])("offers $who only the log", async ({ canEdit, saved }) => {
      state.canEdit = canEdit;
      save(editor, [failed, previous]);
      if (saved !== null && state.approved !== null)
        state.approved = { ...state.approved, versionId: saved };
      await openCard();

      expect(button("Open log")).not.toBeNull();
      expect(button("Rebuild")).toBeNull();
      expect(button("Ask the bot to fix")).toBeNull();
      expect(button("Go back to the previous setup")).toBeNull();
    });

    it.each([
      {
        when: "the platform failed, not the script",
        build: failedBuild({ failureKind: "platform" }),
        sends: true,
      },
      { when: "there is no chat to ask", build: failed, sends: false },
    ])("does not offer to ask the bot when $when", async ({ build, sends }) => {
      canSend = sends;
      save(editor, [build]);
      await openCard();

      expect(button("Rebuild")).not.toBeNull();
      expect(button("Ask the bot to fix")).toBeNull();
    });

    /** The attached log: a header naming the build, then what it printed. */
    function attachedLog(): Uint8Array<ArrayBuffer> {
      const { versionId } = sandboxSetupProposalStamp;
      const header = JSON.stringify({
        versionId,
        buildId: failed.buildId,
        log: "end",
      });
      return new TextEncoder().encode(`${header}\n\nnpm ci\n`);
    }

    /** Presses the button, for a log whose read waits for `read`. */
    async function askToFix(read: Promise<void>) {
      state.logReadGate = () => read;
      state.logPages.set(null, {
        text: "npm ci\n",
        before: null,
        detail: null,
      });
      save(editor, [failed, previous]);
      await openCard();
      const ask = screen.getByRole("button", { name: "Ask the bot to fix" });
      fireEvent.click(ask);
      await advance(10);
      return ask;
    }

    it("gives the chat the log once it is read, storing it on no host, and asks once", async () => {
      const read = Promise.withResolvers<void>();
      const ask = await askToFix(read.promise);
      expect(ask.hasAttribute("disabled")).toBe(true);
      const goBack = screen.getByRole("button", {
        name: "Go back to the previous setup",
      });
      expect(goBack.hasAttribute("disabled")).toBe(true);
      expect(onSend).not.toHaveBeenCalled();

      read.resolve();
      await act(() => vi.waitFor(() => expect(onSend).toHaveBeenCalled()));
      await advance(10);

      const bytes = attachedLog();
      expect(onSend).toHaveBeenCalledTimes(1);
      const [[step]] = onSend.mock.calls;
      expect(step.id).toBe(sandboxSetupProposalStamp.versionId);
      expect(step.prompt).toBe(
        "This setup's image did not build. Its log is attached. Fix the setup and propose it again.",
      );
      expect(step.file).toMatchObject({
        attrs: {
          hash: await sha256Hex(bytes),
          fileName: "build-log.txt",
          size: bytes.length,
        },
        bytes,
      });
      expect(hostRequest).not.toHaveBeenCalled();
      expect(ask.hasAttribute("disabled")).toBe(true);
      expect(goBack.hasAttribute("disabled")).toBe(false);
    });

    it.each([
      {
        when: "its chat refuses the message",
        answer: false,
        alerts: ["Could not ask the bot."],
      },
      {
        when: "the person turns down the chat's own question",
        answer: Promise.resolve(false),
        alerts: [],
      },
    ])("can ask the bot again when $when", async ({ answer, alerts }) => {
      onSend.mockReturnValueOnce(answer);
      const ask = await askToFix(Promise.resolve());
      await act(() => vi.waitFor(() => expect(onSend).toHaveBeenCalled()));
      await advance(10);

      expect(
        screen.queryAllByRole("alert").map((shown) => shown.textContent),
      ).toEqual(alerts);
      expect(ask.hasAttribute("disabled")).toBe(false);
    });

    it.each([
      { when: "for the build it was about", next: null, disabled: true },
      {
        when: "not for a build that took its place",
        next: failedBuild({ buildId: "rebuilt" }),
        disabled: false,
      },
    ])(
      "counts as asked once the person confirms in the chat, $when",
      async ({ next, disabled }) => {
        let confirm: (sent: boolean) => void = () => undefined;
        onSend.mockReturnValueOnce(
          new Promise((resolve) => {
            confirm = resolve;
          }),
        );
        const ask = await askToFix(Promise.resolve());
        await act(() => vi.waitFor(() => expect(onSend).toHaveBeenCalled()));
        await advance(10);
        expect(ask.hasAttribute("disabled")).toBe(true);

        if (next !== null) await poll([next, previous]);
        confirm(true);
        await advance(10);

        expect(ask.isConnected).toBe(true);
        expect(ask.hasAttribute("disabled")).toBe(disabled);
      },
    );

    it("sends nothing more on a second press before the answer, and can ask again after false", async () => {
      let confirm: (sent: boolean) => void = () => undefined;
      onSend.mockReturnValueOnce(
        new Promise((resolve) => {
          confirm = resolve;
        }),
      );
      const ask = await askToFix(Promise.resolve());
      await act(() => vi.waitFor(() => expect(onSend).toHaveBeenCalled()));
      await advance(10);
      expect(ask.hasAttribute("disabled")).toBe(true);

      fireEvent.click(ask);
      await advance(10);
      expect(state.logReads).toEqual([null]);
      expect(onSend).toHaveBeenCalledTimes(1);

      confirm(false);
      await advance(10);
      expect(ask.hasAttribute("disabled")).toBe(false);

      fireEvent.click(ask);
      await act(() =>
        vi.waitFor(() => expect(onSend).toHaveBeenCalledTimes(2)),
      );
    });

    it("says it could not ask when the chat stops taking messages meanwhile", async () => {
      const read = Promise.withResolvers<void>();
      await askToFix(read.promise);
      canSend = false;
      renderAgain();
      expect(button("Ask the bot to fix")).toBeNull();

      read.resolve();
      await act(() =>
        vi.waitFor(() =>
          expect(screen.getByRole("alert").textContent).toBe(
            "Could not ask the bot.",
          ),
        ),
      );

      expect(onSend).not.toHaveBeenCalled();
    });

    it("holds the ask, saying why, while the chat's agent is being installed", async () => {
      canSend = false;
      offReason = "Preparing Claude Code… 40%";
      save(editor, [failed, previous]);
      await openCard();
      const ask = screen.getByRole<HTMLButtonElement>("button", {
        name: "Ask the bot to fix",
      });
      const toastsBefore = toast.getToasts().length;

      expect(ask.disabled).toBe(false);
      expect(ask.getAttribute("aria-disabled")).toBe("true");
      fireEvent.click(ask);
      await advance(10);

      expect(toast.getToasts().slice(toastsBefore)).toEqual([
        expect.objectContaining({ title: "Preparing Claude Code… 40%" }),
      ]);
      expect(state.logReads).toEqual([]);
      expect(hostRequest).not.toHaveBeenCalled();
      expect(onSend).not.toHaveBeenCalled();
    });

    it("says why it could not ask when an install begins before the log is read", async () => {
      const read = Promise.withResolvers<void>();
      await askToFix(read.promise);
      canSend = false;
      offReason = "Preparing Claude Code… 40%";
      renderAgain();
      const toastsBefore = toast.getToasts().length;

      read.resolve();
      await act(() =>
        vi.waitFor(() =>
          expect(screen.getByRole("alert").textContent).toBe(
            "Could not ask the bot.",
          ),
        ),
      );

      expect(onSend).not.toHaveBeenCalled();
      expect(toast.getToasts().slice(toastsBefore)).toEqual([
        expect.objectContaining({ title: "Preparing Claude Code… 40%" }),
      ]);
      expect(
        screen
          .getByRole("button", { name: "Ask the bot to fix" })
          .getAttribute("aria-disabled"),
      ).toBe("true");
    });

    it("says it could not ask, and sends nothing, when the log cannot be read", async () => {
      const read = Promise.withResolvers<void>();
      await askToFix(read.promise);
      read.reject(new Error("offline"));
      await act(() =>
        vi.waitFor(() =>
          expect(screen.getByRole("alert").textContent).toBe(
            "Could not ask the bot.",
          ),
        ),
      );

      expect(onSend).not.toHaveBeenCalled();
    });
  });
});

/** Refetches with the observer notify inline, so the render is part of it. */
async function refetchAndRender(
  client: QueryClient,
  filters: RefetchQueryFilters,
): Promise<void> {
  notifyManager.setScheduler((callback) => callback());
  onTestFinished(() => {
    notifyManager.setScheduler(defaultScheduler);
  });
  await act(async () => {
    await client.refetchQueries(filters);
  });
}

function outOfDateProposalRead() {
  const repositories = sandboxSetupProposalStamp.repositories;
  return {
    setup: { enabled: true, turnOnCount: 4 },
    version: {
      versionId: sandboxSetupProposalStamp.versionId,
      os: "linux",
      state: "sent",
      current: false,
      replaced: false,
      sender: null,
      approver: null,
      discarder: null,
      baseVersionId: null,
      sourceHostId: null,
      author: null,
      proposalRepositories: repositories,
      baseScript: "#!/bin/sh\necho base\n",
      content: {
        script: "#!/bin/sh\necho proposed\n",
        needsSecrets: false,
        repositories,
        repositoryVersions: [],
        card: {
          summary: "Install tools",
          installed: [],
          checks: [],
          toCommit: [],
          updates: [],
          downloadUrls: [],
        },
      },
    },
  } satisfies SandboxSetupProposalRead;
}

describe("proposals of one chat, one replacing another", () => {
  const { environmentId, versionId: firstId } = sandboxSetupProposalStamp;
  const secondId = "77777777-7777-4777-8777-777777777777";
  const thirdId = "88888888-8888-4888-8888-888888888888";

  /** An open proposal numbered `versionNumber`, with what `status` changes. */
  function numberedRead(
    versionId: string,
    versionNumber: number,
    status: Partial<SandboxSetupProposalRead["version"]>,
  ): SandboxSetupProposalRead {
    const read = outOfDateProposalRead();
    return {
      ...read,
      version: {
        ...read.version,
        versionId,
        versionNumber,
        state: "ready",
        current: true,
        ...status,
      },
    };
  }

  function replacedRead(
    versionId: string,
    versionNumber: number,
    replacedById: string,
  ): SandboxSetupProposalRead {
    return numberedRead(versionId, versionNumber, {
      state: "discarded",
      current: false,
      replacedBy: {
        versionId: replacedById,
        versionNumber: versionNumber + 1,
      },
    });
  }

  function versionKey(versionId: string) {
    return sandboxSetupQueryKeys.version(
      state.hostBinding?.auth ?? null,
      "viewer-creator",
      environmentId,
      versionId,
    );
  }

  function proposalAt(versionId: string) {
    return (
      <StampedSandboxSetupProposal
        stamp={{ ...sandboxSetupProposalStamp, versionId }}
        nextStepActions={null}
        findUnitId={versionId}
      />
    );
  }

  async function cardNumbered(pill: string) {
    const card = (await screen.findByText(pill)).closest("section");
    if (card === null) throw new Error(`Missing the card of ${pill}`);
    return within(card);
  }

  it("turns the earlier proposal into its replaced line in place, and leaves the newer one to decide", async () => {
    state.versionReads.set(firstId, numberedRead(firstId, 3, {}));
    state.versionReads.set(secondId, numberedRead(secondId, 4, {}));
    const client = makeQueryClient();
    onTestFinished(() => client.clear());
    render(
      <TestRouterProvider>
        <QueryClientProvider client={client}>
          {proposalAt(firstId)}
          {proposalAt(secondId)}
        </QueryClientProvider>
      </TestRouterProvider>,
    );
    const older = await cardNumbered("v3");
    expect(await older.findByRole("button", { name: "Save" })).toBeTruthy();
    const newer = await cardNumbered("v4");
    await newer.findByRole("button", { name: "Save" });

    state.versionReads.set(firstId, replacedRead(firstId, 3, secondId));
    await refetchAndRender(client, {
      queryKey: versionKey(firstId),
      exact: true,
    });

    expect(screen.getByText("Setup v3 · replaced by v4")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Save" })).toEqual([
      newer.getByRole("button", { name: "Save" }),
    ]);
  });

  function chatHolding(versionId: string, where: "loaded" | "live"): void {
    const session = openRequestSession(true);
    state.chatSession = session.handle;
    const message: Extract<OpenMessage, { readonly role: "assistant" }> = {
      role: "assistant",
      messageId: "turn-1",
      sender: {
        type: "agent",
        harnessId: "claude",
        agentId: "agent-1",
        displayName: "Agent",
        reply: { expectsReply: false },
        inReplyTo: null,
      },
      blocks: [
        toolCallBlockSchema.parse({
          blockId: "card-block",
          timestamp: 5,
          type: "tool_call",
          status: "completed",
          toolName: "propose",
          error: null,
          sandboxSetupProposal: { ...sandboxSetupProposalStamp, versionId },
        }),
      ],
      startedAt: 5,
      timestamp: 10,
      turnId: "turn-1",
      usage: null,
      reasoningEffort: null,
      serviceTier: null,
      envCredentialVar: null,
      imageResolutions: [],
    };
    if (where === "loaded") {
      session.handle.store.setState({ messages: [message] });
      return;
    }
    const live: LiveAssistantMessage = {
      turnId: "turn-1",
      sender: message.sender,
      blocks: message.blocks,
      blocksVersion: 1,
      startedAt: 5,
      timestamp: 10,
      reasoningEffort: null,
      serviceTier: null,
      imageResolutions: [],
      imageResolutionsVersion: 0,
    };
    session.handle.store.setState({ liveAssistantMessage: live });
  }

  /** The replaced v2, in the chat whose jumps are recorded. */
  function renderScoped(client: QueryClient): void {
    render(
      <TestRouterProvider>
        <QueryClientProvider client={client}>
          <ChatAttachmentScopeContext
            value={{
              epicId: sandboxSetupEpicId,
              chatId: "creator-chat",
              transcriptJump: {
                tileInstanceId: "creator-chat-pane",
                publicId: null,
              },
              hostId: "task-host",
              servingHostId: "task-host",
              computerOutOfReach: false,
              imageWaitsFor: null,
              hostVersion: null,
              client: null,
            }}
          >
            {proposalAt(firstId)}
          </ChatAttachmentScopeContext>
        </QueryClientProvider>
      </TestRouterProvider>,
    );
  }

  /**
   * v2 was replaced by v3 and v3 by v4, the chat holds v3's card, and v2's
   * line is open while v3's read is out. Its answer is the test's to give.
   */
  async function openBeforeNextAnswers(): Promise<{
    readonly client: QueryClient;
    readonly answer: (status: number, body: object) => Promise<void>;
  }> {
    state.versionReads.set(firstId, replacedRead(firstId, 2, secondId));
    let reply: (value: { status: number; text: string }) => void = () => {};
    const held = new Promise<{ status: number; text: string }>((resolve) => {
      reply = resolve;
    });
    state.versionReplies.set(secondId, () => held);
    chatHolding(secondId, "loaded");
    const client = makeQueryClient();
    onTestFinished(() => client.clear());
    renderScoped(client);
    fireEvent.click(await screen.findByRole("button", { name: /^Setup v2/ }));
    expect(client.getQueryState(versionKey(secondId))?.fetchStatus).toBe(
      "fetching",
    );
    return {
      client,
      answer: async (status, body) => {
        await act(async () => {
          reply({ status, text: JSON.stringify(body) });
          await held;
        });
      },
    };
  }

  const goTo = () => screen.queryByRole("button", { name: /^Go to/ });

  it("offers no way on until the next version has said what replaced it", async () => {
    const { client, answer } = await openBeforeNextAnswers();
    expect(goTo()).toBeNull();

    await answer(200, replacedRead(secondId, 3, thirdId));

    // v4's own read is mounted only once v3's answer is drawn.
    await waitFor(() =>
      expect(client.getQueryState(versionKey(thirdId))?.status).toBe("success"),
    );
    expect(goTo()).toBeNull();
  });

  it("goes to the last version known where the next cannot be read, also while it is read again", async () => {
    const { client, answer } = await openBeforeNextAnswers();

    await answer(500, {});

    expect(
      (await screen.findByRole("button", { name: /^Go to/ })).textContent,
    ).toBe("Go to v3");
    state.versionReplies.set(secondId, () => new Promise(() => undefined));
    notifyManager.setScheduler((callback) => callback());
    onTestFinished(() => {
      notifyManager.setScheduler(defaultScheduler);
    });
    act(() => {
      void client.refetchQueries({
        queryKey: versionKey(secondId),
        exact: true,
      });
    });
    expect(client.getQueryState(versionKey(secondId))?.fetchStatus).toBe(
      "fetching",
    );
    expect(goTo()?.textContent).toBe("Go to v3");
  });

  it.each([
    {
      holds: "the newest card",
      heldId: thirdId,
      where: "loaded" as const,
      offered: ["Go to v4"],
    },
    {
      holds: "the newest card in the message being written",
      heldId: thirdId,
      where: "live" as const,
      offered: ["Go to v4"],
    },
    {
      holds: "no card of the newest",
      heldId: secondId,
      where: "loaded" as const,
      offered: [],
    },
  ])(
    "goes on from a replaced proposal where the chat holds $holds",
    async ({ heldId, where, offered }) => {
      state.versionReads.set(firstId, replacedRead(firstId, 2, secondId));
      state.versionReads.set(secondId, replacedRead(secondId, 3, thirdId));
      chatHolding(heldId, where);
      const client = makeQueryClient();
      onTestFinished(() => client.clear());
      renderScoped(client);
      const line = await screen.findByRole("button", { name: /^Setup v2/ });
      // A line never opened reads nothing about what replaced its replacement.
      expect(client.getQueryState(versionKey(secondId))).toBeUndefined();
      fireEvent.click(line);
      await refetchAndRender(client, {
        queryKey: versionKey(secondId),
        exact: true,
      });

      const buttons = screen.queryAllByRole("button", { name: /^Go to/ });
      expect(buttons.map((button) => button.textContent)).toEqual(offered);
      for (const button of buttons) fireEvent.click(button);
      expect(
        useChatTranscriptJumpStore.getState().requestsByTileId[
          "creator-chat-pane"
        ]?.target,
      ).toEqual(
        offered.length === 0
          ? undefined
          : { kind: "block", blockId: "card-block" },
      );
    },
  );
});

describe("a repository the sandbox could not download", () => {
  /** One new failure, as the host reports it. */
  function failed(
    repo: string,
    reason: SandboxSetupFailedRepository["reason"],
  ): SandboxSetupFailedRepository {
    return {
      failureId: crypto.randomUUID(),
      repository: { owner: "traycerai", repo },
      reason,
    };
  }

  function listing(
    ...failedRepositories: SandboxSetupFailedRepository[]
  ): SandboxSetupSubscribeServerFrame {
    return {
      kind: "task",
      hasBinaryPayload: false,
      state: { cards: [], selected: null, failedRepositories },
    };
  }

  /** The toasts raised from here on that are still open. */
  function toastsFromNow() {
    const before = new Set(toast.getToasts().map(({ id }) => id));
    return () => toast.getToasts().filter(({ id }) => !before.has(id));
  }

  /** A chat of the task, which shows its own id once it is up. */
  function chat(chatId: string, client: QueryClient) {
    return transcriptTreeOf(true, chatId, client, <p>{chatId}</p>);
  }

  async function openChat() {
    const client = makeQueryClient();
    onTestFinished(() => client.clear());
    const sessionReady = nextSession();
    const view = render(chat("creator-chat", client));
    return { client, view, session: await sessionReady };
  }

  it.each([
    [
      "reconnect-needed",
      "Couldn't download traycer-internal. Reconnect GitHub in Settings.",
    ],
    [
      "access-needed",
      "Couldn't download traycer-internal. Traycer doesn't have access to it on GitHub.",
    ],
    [
      "conflict",
      "Couldn't download traycer-internal. A different folder is already in its place.",
    ],
    ["interrupted", "Couldn't download traycer-internal from GitHub."],
  ] as const)("says what went wrong: %s", async (reason, text) => {
    const raised = toastsFromNow();
    const { session } = await openChat();

    act(() => session.emit(listing(failed("traycer-internal", reason))));

    // Several can come at once, so each stays until it is closed.
    expect(raised()).toEqual([
      expect.objectContaining({
        type: "error",
        title: text,
        duration: Infinity,
      }),
    ]);
  });

  it("does not bring back a closed toast for another chat, a reconnect or a reopened chat, but tells the next failure", async () => {
    const raised = toastsFromNow();
    const failure = failed("traycer-internal", "interrupted");
    const first = await openChat();
    act(() => first.session.emit(listing(failure)));
    expect(raised()).toHaveLength(1);
    act(() => {
      toast.dismiss(failure.failureId);
    });

    const second = render(chat("another-chat", first.client));
    await screen.findByText("another-chat");
    // A reconnected stream sends the same failure again.
    act(() => first.session.emit(listing(failure)));
    first.view.unmount();
    second.unmount();
    expect(first.session.closed).toBe(true);
    const reopened = await openChat();
    act(() => reopened.session.emit(listing(failure)));
    expect(raised()).toEqual([]);

    // A later start that fails again is a new failure.
    const next = failed("traycer-internal", "interrupted");
    act(() => reopened.session.emit(listing(next)));
    expect(raised()).toEqual([expect.objectContaining({ id: next.failureId })]);
  });

  it("closes a failure's toast once a frame no longer lists it, and no other", async () => {
    const raised = toastsFromNow();
    const openIds = () => raised().map(({ id }) => id);
    const mended = failed("traycer-internal", "reconnect-needed");
    const stillFailing = failed("traycer", "access-needed");
    const { session } = await openChat();

    act(() => session.emit(listing(mended, stillFailing)));
    act(() => session.emit(listing(mended, stillFailing)));
    expect(openIds()).toEqual([mended.failureId, stillFailing.failureId]);

    act(() => session.emit(listing(stillFailing)));
    expect(openIds()).toEqual([stillFailing.failureId]);
    act(() => session.emit(listing()));
    expect(openIds()).toEqual([]);
  });

  it("leaves an open toast on a null frame, and closes it once a frame lists other failures", async () => {
    const raised = toastsFromNow();
    const openIds = () => raised().map(({ id }) => id);
    const first = failed("traycer-internal", "conflict");
    const other = failed("traycer", "access-needed");
    const { session } = await openChat();
    act(() => session.emit(listing(first)));

    // A null frame can also mean that only this task is out of reach.
    act(() => session.emit(sandboxSetupTaskFrames.unavailable));
    expect(openIds()).toEqual([first.failureId]);

    act(() => session.emit(listing(other)));
    expect(openIds()).toEqual([other.failureId]);
  });

  it("shows no toast for a failure that is gone before its turn to be told", async () => {
    const waiting: Array<() => void> = [];
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: {
        request: (_name: string, run: () => void) => {
          waiting.push(run);
          return Promise.resolve();
        },
      },
    });
    onTestFinished(() => {
      Reflect.deleteProperty(navigator, "locks");
    });
    const raised = toastsFromNow();
    const { session } = await openChat();
    act(() => session.emit(listing(failed("traycer-internal", "interrupted"))));
    act(() => session.emit(listing()));

    expect(waiting).toHaveLength(1);
    act(() => waiting[0]?.());
    expect(raised()).toEqual([]);
  });

  it("leaves the toast open while its chat is hidden or closed, until a reopened chat no longer lists it", async () => {
    // The listed sandbox is what a hidden chat stops reading.
    state.listedSandboxes = [
      sandboxSummaryFixture({
        hostId: "task-host",
        environmentId: sandboxSetupEnvironmentId,
        os: "linux",
      }),
    ];
    const raised = toastsFromNow();
    const { client, view, session } = await openChat();
    act(() => session.emit(listing(failed("traycer-internal", "conflict"))));
    expect(raised()).toHaveLength(1);

    state.visible = false;
    view.rerender(chat("creator-chat", client));
    expect(session.closed).toBe(true);
    view.unmount();
    expect(raised()).toHaveLength(1);

    state.visible = true;
    const reopened = await openChat();
    act(() => reopened.session.emit(listing()));
    expect(raised()).toEqual([]);
  });
});
