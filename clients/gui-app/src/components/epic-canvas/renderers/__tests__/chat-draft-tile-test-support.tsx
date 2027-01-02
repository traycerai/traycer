import { ThemeProvider } from "@/providers/theme-provider";
/**
 * The mounted-tile rig of the `chat-draft-tile*.test.tsx` suites: a real host
 * runtime, draft store, task store and canvas around `ChatDraftTile`, with the
 * composer's editor, picker items and dictation stubbed. Import it before
 * anything that imports what it stubs.
 */
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { vi } from "vitest";
import { create } from "zustand";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { CreateChatThread } from "@traycer/protocol/host/epic/unary-schemas";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import { resetHostConnectionRegistryForTest } from "@traycer-clients/shared/host-client/host-connection-registry";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { NO_SERVING_PEER_DECISION } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { HostRuntime } from "@traycer-clients/shared/host-client/host-runtime";
import { MINIMUM_HOST_VERSION } from "@traycer-clients/shared/host-client/minimum-host-version";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  MockHostMessenger,
  type MockHandlerMap,
} from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ComposerBodyProps } from "@/components/home/composer/composer-body";
import type { ComposerDictationControl } from "@/components/home/toolbar/composer-mic-button";

const seam = vi.hoisted(
  (): {
    latestProps: ComposerBodyProps | null;
    mounts: number;
    realEditor: boolean;
    /** Draws the real composer, editor and all, in place of the stub. */
    realBody: boolean;
  } => ({
    latestProps: null,
    mounts: 0,
    realEditor: false,
    realBody: false,
  }),
);

/**
 * What the stubbed `ComposerBody` was last given, and how often it mounted.
 * With `realEditor` it draws the message box itself and its attachments.
 */
export const bodySeam = seam;

/** The speech session the composer reads. */
export const useDictationSeam = create<{
  readonly dictationControl: ComposerDictationControl | null;
  readonly dictationSessionOpen: boolean;
}>(() => ({ dictationControl: null, dictationSessionOpen: false }));

vi.mock("@/components/home/composer/composer-body", async (importOriginal) => {
  const React = await import("react");
  const { ComposerPromptEditor } =
    await import("@/components/chat/composer/composer-prompt-editor");
  const actual =
    await importOriginal<
      typeof import("@/components/home/composer/composer-body")
    >();
  return {
    ComposerBody: (props: ComposerBodyProps) => {
      seam.latestProps = props;
      React.useEffect(() => {
        seam.mounts += 1;
      }, []);
      // The strip is given the text this copy's box holds.
      const strip = props.attachmentsStrip;
      const box = React.isValidElement<{ readonly content: JsonContent }>(strip)
        ? strip.props.content
        : null;
      if (seam.realBody) return React.createElement(actual.ComposerBody, props);
      return React.createElement(
        "div",
        null,
        React.createElement(
          "output",
          { "data-testid": "draft-box" },
          JSON.stringify(box),
        ),
        seam.realEditor
          ? React.createElement(ComposerPromptEditor, {
              ref: props.editorRef,
              pickerStore: props.pickerStore,
              initialContent: props.initialContent,
              initialSelection: props.initialSelection,
              slashProviderId: "claude",
              hasPastedImageBytes: null,
              ingestPastedComposerImages: null,
              isActive: props.chatEditorIsActive,
              disabled: false,
              placeholder: "Message",
              editorClassName: undefined,
              stabilizeImageAttachmentCaret: true,
              onDocumentChange: props.onDocumentChange,
              onSelectionChange: props.onSelectionChange,
              onSubmit: props.onSubmit,
              onPaste: props.paste.onPaste,
              onDragOver: props.paste.onDragOver,
              onDrop: props.paste.onDrop,
              onKeyDown: undefined,
              onFocus: () => undefined,
              onBlur: () => undefined,
              onEditorReady: props.onEditorReady,
            })
          : null,
        seam.realEditor ? strip : null,
        props.topBanner,
        props.workspaceControls,
        React.createElement(
          "button",
          {
            type: "button",
            disabled: !props.canSubmit,
            onClick: () => {
              props.onSubmit();
            },
          },
          "Send",
        ),
      );
    },
  };
});

const picker = vi.hoisted(() => ({
  agentSkills: undefined as object | null | undefined,
}));

/** Whose skills the stubbed picker was last asked to list. */
export const pickerSeam = picker;

vi.mock("@/components/chat/composer/picker/use-composer-picker-items", () => ({
  useComposerPickerItems: (params: { readonly agentSkills: object | null }) => {
    picker.agentSkills = params.agentSkills;
  },
}));

vi.mock("@/hooks/composer/use-composer-dictation", () => ({
  useComposerDictation: () => ({
    ...useDictationSeam(),
    dictationPreparing: null,
    cancelDictation: () => undefined,
  }),
}));

import { CanvasDraftTile } from "@/components/epic-canvas/renderers/__tests__/canvas-draft-tile";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { profileResponse } from "@/lib/auth/__tests__/profile-response";
import { AuthService } from "@/lib/auth/auth-service";
import { HostDirectoryService } from "@/lib/host/host-directory-service";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { HostRuntimeContext } from "@/lib/host/runtime";
import { EpicSessionHostClientContext } from "@/lib/registries/epic-session-registry";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import {
  installFakeWebLocks,
  type FakeWebLocks,
} from "@/lib/persist/test-support/fake-web-locks";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { clearEpicCreateSeedPending } from "@/lib/worktree/pending-epic-create-seeds";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { ChatDraftTileRef } from "@/stores/epics/canvas/types";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { useSurfaceHostSelectionStore } from "@/stores/host/surface-host-selection-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import {
  createChatDraft,
  readChatDraft,
  useChatDrafts,
  type ChatDraft,
} from "@/stores/task-bots/chat-draft-store";
import { useWorkspaceFoldersStore } from "@/stores/workspace/workspace-folders-store";
import { useSeededWorkspaceSnapshotStore } from "@/stores/worktree/seeded-workspace-snapshot-store";
import { useWorktreeIntentMemoryStore } from "@/stores/worktree/worktree-intent-memory-store";
import { useWorktreeIntentStagingStore } from "@/stores/worktree/worktree-intent-staging-store";

export const USER = "user-draft-tile";
export const EPIC = "epic-draft-tile";
export const HOST = "host-draft-tile";
export const BOT = "bot-draft-tile";

export const CLAUDE_SETTINGS: ChatRunSettings = {
  harnessId: "claude",
  model: "claude-sonnet",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
  ultracode: false,
};

const HOST_ENTRY: HostDirectoryEntry = {
  ...mockLocalHostEntry,
  hostId: HOST,
  version: MINIMUM_HOST_VERSION,
};

export function doc(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

/** Answers that list Claude, signed in, with `models` on offer. */
export function claudeCatalog(
  models: ReadonlyArray<string>,
  reasoningEfforts: ReadonlyArray<string>,
): MockHandlerMap<HostRpcRegistry> {
  return draftCatalog("claude", models, reasoningEfforts);
}

export const TRAYCER_SETTINGS: ChatRunSettings = {
  ...CLAUDE_SETTINGS,
  harnessId: "traycer",
  model: "traycer-model",
};
export function traycerCatalog(): MockHandlerMap<HostRpcRegistry> {
  return {
    ...draftCatalog("traycer", [TRAYCER_SETTINGS.model], []),
    "providers.list": () => ({
      providers: [],
      native: null,
      traycerProfileScope: "personal-and-seats",
    }),
  };
}

function draftCatalog(
  id: "claude" | "traycer",
  models: ReadonlyArray<string>,
  reasoningEfforts: ReadonlyArray<string>,
): MockHandlerMap<HostRpcRegistry> {
  return {
    "agent.gui.listHarnesses": () => ({
      harnesses: [
        {
          id,
          label: id === "claude" ? "Claude" : "Traycer",
          enabled: true,
          available: true,
          error: null,
          modes: ["gui"],
          requiresApiKey: false,
          supportedPermissionModes: ["supervised", "full_access"],
          nativeAutoJudge: false,
          availabilityPending: false,
        },
      ],
    }),
    "agent.gui.listModels": (params) => ({
      harnessId: params.harnessId,
      models:
        params.harnessId === id
          ? models.map((slug) => ({
              harnessId: id,
              slug,
              label: slug,
              description: null,
              contextWindow: null,
              maxOutputTokens: null,
              defaultReasoningEffort: null,
              supportedReasoningEfforts: reasoningEfforts.map((effort) => ({
                id: effort,
                label: effort,
                description: null,
              })),
              defaultServiceTier: null,
              supportedServiceTiers: [],
              metadata: {},
            }))
          : [],
    }),
  };
}

export interface DraftTileSetup {
  readonly windowServices?: React.ReactNode;
  /** `null` mounts a "New bot" draft. */
  readonly thread: CreateChatThread | null;
  /** Computers beside `HOST`, which serves the task. */
  readonly remoteHosts: ReadonlyArray<HostDirectoryEntry>;
  readonly rows: ReadonlyArray<ChatProjection>;
  readonly handlers: MockHandlerMap<HostRpcRegistry>;
  /** Runs signed in, so it can seed what is kept per account. */
  readonly prepareDraft: (created: ChatDraft) => Promise<unknown>;
}

export interface MountedTileRig {
  readonly directory: HostDirectoryService;
  readonly draft: ChatDraft;
  readonly tabId: string;
  readonly messenger: MockHostMessenger<HostRpcRegistry>;
  readonly queryClient: QueryClient;
  /** Mounts the draft once more, as a second tab of this window shows it. */
  readonly mountCopy: () => void;
  /** Publishes a changed host directory to mounted consumers. */
  readonly replaceRemoteHosts: (
    hosts: ReadonlyArray<HostDirectoryEntry>,
  ) => Promise<void>;
  /** Remounts the tile as a page reload would: only what is stored survives. */
  readonly reload: () => void;
  readonly dispose: () => void;
}

export let locks: FakeWebLocks | null = null;
let mountedRig: MountedTileRig | null = null;

function tileQueryClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

export function mountDraftTileRig(
  setup: DraftTileSetup,
): Promise<MountedTileRig> {
  return mountWithClient(tileQueryClient(), setup);
}

export function draftComputer(hostId: string, minor: 25 | 26) {
  recordNegotiatedHostManifest(hostId, {
    "epic.attachEnvironment": { major: 2, minor: 0, supportedMajors: [2] },
    "epic.createChat": { major: 1, minor: 9, supportedMajors: [1] },
    "drafts.putBlob": { major: 1, minor: 2, supportedMajors: [1] },
    "drafts.findFiles": { major: 1, minor: 0, supportedMajors: [1] },
    "providers.list": { major: 10, minor, supportedMajors: [10] },
  });
}

async function mountWithClient(
  queryClient: QueryClient,
  setup: DraftTileSetup,
): Promise<MountedTileRig> {
  let hosts = [HOST_ENTRY, ...setup.remoteHosts];
  vi.stubGlobal("fetch", () => Promise.resolve(profileResponse(USER)));
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.test.invalid/sign-in",
    authnBaseUrl: "https://authn.test.invalid",
    localHost: {
      hostId: HOST,
      websocketUrl: HOST_ENTRY.websocketUrl ?? "ws://127.0.0.1:4917/rpc",
      version: MINIMUM_HOST_VERSION,
      pid: 1234,
      systemHostName: "test-host",
      displayName: "Test Host",
      availability: "available",
    },
    hosts,
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: true,
    traycerCli: null,
    lastKnownLocalHostId: HOST,
  });
  await runnerHost.tokenStore.signIn(
    { token: "token-draft", refreshToken: "token-draft-refresh" },
    { id: USER, email: `${USER}@test.dev`, name: USER },
  );
  const auth = new AuthService({ runnerHost });
  await auth.start();
  const directory = new HostDirectoryService({
    runnerHost,
    remoteFetcher: () => Promise.resolve({ kind: "hosts", entries: hosts }),
    onRegistryPollTick: null,
    authContextId: () => auth.currentAuthEra().identity,
    credentialGeneration: () => auth.getCredentialGeneration(),
    localHostIdSeeder: () => Promise.resolve(HOST),
  });
  await directory.startSeeded();
  let requestCounter = 0;
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => {
      requestCounter += 1;
      return `draft-tile-req-${String(requestCounter)}`;
    },
    handlers: {
      "worktree.listBindingsForEpic": () => ({ rows: [], folderlessCwd: null }),
      "worktree.getBinding": () => ({
        binding: null,
        missingWorktreePaths: [],
      }),
      "epic.getChatRunSettings": () => ({ settings: CLAUDE_SETTINGS }),
      "providers.list": () => ({ providers: [], native: null }),
      "agent.gui.listHarnesses": () => ({ harnesses: [] }),
      "agent.gui.listModels": (params) => ({
        harnessId: params.harnessId,
        models: [],
      }),
      ...setup.handlers,
    },
  });
  const runtime = new HostRuntime<HostRpcRegistry>({
    runnerHost,
    onHostTokenRenewal: () => undefined,
    registry: hostRpcRegistry,
    messenger,
    singleAttemptMessenger: messenger,
    requestContextProvider: auth.getRequestContextProvider(),
    directory,
    invalidator: createHostQueryInvalidator(queryClient),
    schedulingPolicy: hostRpcSchedulingPolicy,
    authorityRegistry: null,
    requestCoordinator: null,
    selectedHostId: () => HOST,
    servingDecision: () => NO_SERVING_PEER_DECISION,
    connectionRegistry: {
      directory: {
        findById: (hostId) => directory.findById(hostId),
        onDirectoryChanged: (listener) => directory.onChange(listener),
      },
      leases: null,
    },
  });
  runtime.start();
  for (const host of hosts) {
    draftComputer(host.hostId, 25);
  }
  const binding: HostRuntimeBinding<HostRpcRegistry> = {
    runtime,
    hostClient: runtime.hostClient,
    directory,
    auth,
    hostId: null,
  };
  const epicSessionHostClient =
    runtime.hostClient.createRequesterForHostId(HOST);

  const created = await createChatDraft(
    {
      userId: USER,
      epicId: EPIC,
      hostId: HOST,
      thread: setup.thread,
      fork: null,
      anchorTitle: null,
      anchorText: null,
      startMessage: null,
    },
    null,
  );
  await setup.prepareDraft(created);
  const draft = await readChatDraft(USER, created.id);
  if (draft === undefined) {
    throw new Error("draft missing after setup");
  }

  warmEpic(EPIC, setup.rows);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC);
  if (handle === null) throw new Error("the task is not warm");
  handleHostIds.set(handle, HOST);
  const canvas = useEpicCanvasStore.getState();
  const tabId = canvas.openEpicTab(EPIC, "Task");
  const ref: ChatDraftTileRef = {
    type: "chat-draft",
    id: draft.id,
    instanceId: `instance-${draft.id}`,
    hostId: HOST,
    name: "New thread",
  };
  canvas.openTileInTab(tabId, ref);

  const mountTile = (): void => {
    // Its tab gets another instance once it shows another draft.
    const [instanceId = ref.instanceId] = Object.keys(
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId ??
        {},
    );
    const tile = (
      <CanvasDraftTile epicId={EPIC} tabId={tabId} instanceId={instanceId} />
    );
    render(
      <QueryClientProvider client={queryClient}>
        <RunnerHostContext.Provider value={runnerHost}>
          <HostRuntimeContext.Provider value={binding}>
            <EpicSessionContext value={handle}>
              <EpicSessionHostClientContext.Provider
                value={epicSessionHostClient}
              >
                {setup.windowServices ? (
                  <ThemeProvider>
                    {setup.windowServices}
                    {tile}
                  </ThemeProvider>
                ) : (
                  tile
                )}
              </EpicSessionHostClientContext.Provider>
            </EpicSessionContext>
          </HostRuntimeContext.Provider>
        </RunnerHostContext.Provider>
      </QueryClientProvider>,
    );
  };
  mountTile();

  const rig: MountedTileRig = {
    directory,
    draft,
    tabId,
    messenger,
    queryClient,
    mountCopy: mountTile,
    replaceRemoteHosts: async (remoteHosts) => {
      hosts = [HOST_ENTRY, ...remoteHosts];
      runnerHost.setHosts(hosts);
      await directory.refresh();
    },
    reload: () => {
      cleanup();
      queryClient.clear();
      useSeededWorkspaceSnapshotStore.getState().resetForTests();
      useChatDrafts.setState(new Map(), true);
      seam.latestProps = null;
      mountTile();
    },
    dispose: () => {
      runtime.dispose();
      runtime.hostClient.dispose();
      directory.dispose();
      auth.dispose();
      queryClient.clear();
    },
  };
  mountedRig = rig;
  return rig;
}

/** A fresh thread draft of `BOT`, on the computer that serves the task. */
export function mountDraftTile(
  prepareDraft: (created: ChatDraft) => Promise<unknown>,
  extraRows: ReadonlyArray<ChatProjection>,
  handlers: MockHandlerMap<HostRpcRegistry>,
): Promise<MountedTileRig> {
  return mountDraftTileWithClient(
    tileQueryClient(),
    prepareDraft,
    extraRows,
    handlers,
  );
}

export function mountDraftTileWithClient(
  queryClient: QueryClient,
  prepareDraft: (created: ChatDraft) => Promise<unknown>,
  extraRows: ReadonlyArray<ChatProjection>,
  handlers: MockHandlerMap<HostRpcRegistry>,
): Promise<MountedTileRig> {
  return mountWithClient(queryClient, {
    thread: { botChatId: BOT, anchorMessageId: null, anchorAt: null },
    remoteHosts: [],
    rows: [
      chatProjection(BOT, {
        hostId: HOST,
        userId: USER,
        ownedByViewer: true,
        chatKind: "bot",
        title: "Builder",
      }),
      ...extraRows,
    ],
    handlers,
    prepareDraft,
  });
}

export function startDraftTileCase(): void {
  globalThis.indexedDB = new IDBFactory();
  localStorage.clear();
  locks = installFakeWebLocks();
  seam.latestProps = null;
  seam.mounts = 0;
  seam.realBody = false;
  useDictationSeam.setState(useDictationSeam.getInitialState(), true);
}

export function endDraftTileCase(): void {
  cleanup();
  picker.agentSkills = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  if (mountedRig !== null) {
    // A confirmed send with a new worktree leaves a hold timer armed.
    clearEpicCreateSeedPending(EPIC, mountedRig.draft.chatId);
    mountedRig.dispose();
    mountedRig = null;
  }
  locks?.releaseAll();
  locks?.restore();
  locks = null;
  coolAllEpics();
  resetHostConnectionRegistryForTest();
  resetNegotiatedManifests();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useAccountContextStore.setState(
    useAccountContextStore.getInitialState(),
    true,
  );
  useChatDrafts.setState(new Map(), true);
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useComposerHarnessMemoryStore.getState().resetForTests();
  useComposerRunSettingsStore.getState().resetForTests();
  useSurfaceHostSelectionStore.getState().resetForTests();
  useWorkspaceFoldersStore.setState(
    useWorkspaceFoldersStore.getInitialState(),
    true,
  );
  useWorktreeIntentStagingStore.getState().resetForTests();
  useWorktreeIntentMemoryStore.getState().resetForTests();
  useSeededWorkspaceSnapshotStore.getState().resetForTests();
  useSettingsStore.setState(useSettingsStore.getInitialState(), true);
  localStorage.clear();
  seam.latestProps = null;
}
