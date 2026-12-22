import "fake-indexeddb/auto";
import { File as NodeFile } from "node:buffer";
import { IDBFactory } from "fake-indexeddb";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type {
  CreateChatRequestV18,
  CreateChatResponseV18,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { DraftsPutBlobResponseV12 } from "@traycer/protocol/host/drafts/schemas";
import type {
  GuiAgentModelOption,
  GuiHarnessOption,
  HostRpcRegistry,
} from "@traycer/protocol/host/index";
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

const bodySeam = vi.hoisted(() => ({
  latestProps: null as ComposerBodyProps | null,
}));

vi.mock("@/components/home/composer/composer-body", async () => {
  const React = await import("react");
  return {
    ComposerBody: (props: ComposerBodyProps) => {
      bodySeam.latestProps = props;
      return React.createElement(
        "div",
        null,
        props.topBanner,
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
        props.workspaceControls,
      );
    },
  };
});

vi.mock("@/components/chat/composer/picker/use-composer-picker-items", () => ({
  useComposerPickerItems: () => undefined,
}));

vi.mock("@/hooks/composer/use-composer-dictation", () => ({
  useComposerDictation: () => ({
    dictationControl: null,
    dictationPreparing: null,
  }),
}));

import { untilClockless } from "@/__tests__/until-clockless";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { ChatDraftTile } from "@/components/epic-canvas/renderers/chat-draft-tile";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { profileResponse } from "@/components/settings/environment/__tests__/team-chat-auto-archive-test-support";
import { AuthService } from "@/lib/auth/auth-service";
import { invalidateChatRunSettings } from "@/hooks/chats/use-chat-run-settings-query";
import { buildChatRunSettings } from "@/lib/composer/chat-run-settings";
import { sha256Hex } from "@/lib/composer/landing-image-store";
import { HostDirectoryService } from "@/lib/host/host-directory-service";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { HostRuntimeContext } from "@/lib/host/runtime";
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
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { commitSelection } from "@/stores/composer/commit-selection";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { ChatDraftTileRef } from "@/stores/epics/canvas/types";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useRemoteFolderPickerStore } from "@/stores/workspace/remote-folder-picker-store";
import {
  changeChatDraft,
  createChatDraft,
  editChatDraft,
  readChatDraft,
  sweepClosedChatDrafts,
  useChatDrafts,
  type ChatDraft,
} from "@/stores/task-bots/chat-draft-store";

const USER = "user-draft-tile";
const EPIC = "epic-draft-tile";
const HOST = "host-draft-tile";
const BOT = "bot-draft-tile";

const CLAUDE_SETTINGS: ChatRunSettings = {
  harnessId: "claude",
  model: "claude-sonnet",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
  ultracode: false,
};

const CLAUDE_HARNESS: GuiHarnessOption = {
  id: "claude",
  label: "Claude",
  enabled: true,
  available: true,
  error: null,
  modes: ["gui"],
  requiresApiKey: false,
  supportedPermissionModes: ["supervised", "full_access"],
  nativeAutoJudge: false,
  availabilityPending: false,
};

function modelOption(slug: string): GuiAgentModelOption {
  return {
    harnessId: "claude",
    slug,
    label: slug,
    description: null,
    contextWindow: null,
    maxOutputTokens: null,
    defaultReasoningEffort: null,
    supportedReasoningEfforts: [],
    defaultServiceTier: null,
    supportedServiceTiers: [],
    metadata: {},
  };
}

const HOST_ENTRY: HostDirectoryEntry = {
  ...mockLocalHostEntry,
  hostId: HOST,
  version: MINIMUM_HOST_VERSION,
};

const OTHER_HOST = "host-other";
const OTHER_ENTRY: HostDirectoryEntry = {
  ...HOST_ENTRY,
  hostId: OTHER_HOST,
  label: "Other computer",
  kind: "remote",
};

function doc(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function withAttachmentDoc(
  text: string,
  hash: string,
  size: number,
): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "text", text },
          {
            type: "fileAttachment",
            attrs: {
              id: "file-1",
              hash,
              fileName: "notes.txt",
              mediaType: "text/plain",
              size,
              uploadState: null,
            },
          },
        ],
      },
    ],
  };
}

interface MountedTileRig {
  readonly draft: ChatDraft;
  readonly messenger: MockHostMessenger<HostRpcRegistry>;
  readonly queryClient: QueryClient;
  readonly dispose: () => void;
}

let locks: FakeWebLocks | null = null;
let mountedRig: MountedTileRig | null = null;

async function mountDraftTile(
  prepareDraft: (created: ChatDraft) => Promise<void>,
  extraRows: ReadonlyArray<ChatProjection>,
  handlers: MockHandlerMap<HostRpcRegistry>,
): Promise<MountedTileRig> {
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
    hosts: [HOST_ENTRY, OTHER_ENTRY],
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
    remoteFetcher: () =>
      Promise.resolve({ kind: "hosts", entries: [HOST_ENTRY, OTHER_ENTRY] }),
    onRegistryPollTick: null,
    authContextId: () => auth.currentAuthEra().identity,
    credentialGeneration: () => auth.getCredentialGeneration(),
    localHostIdSeeder: () => Promise.resolve(HOST),
  });
  await directory.startSeeded();
  await untilClockless(() => directory.findById(OTHER_HOST) !== null);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  let requestCounter = 0;
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => {
      requestCounter += 1;
      return `draft-tile-req-${String(requestCounter)}`;
    },
    handlers: {
      "worktree.listBindingsForEpic": () => ({ rows: [], folderlessCwd: null }),
      "epic.getChatRunSettings": () => ({ settings: CLAUDE_SETTINGS }),
      "providers.list": () => ({ providers: [], native: null }),
      "agent.gui.listHarnesses": () => ({ harnesses: [] }),
      "agent.gui.listModels": (params) => ({
        harnessId: params.harnessId,
        models: [],
      }),
      ...handlers,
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
  for (const hostId of [HOST, OTHER_HOST])
    recordNegotiatedHostManifest(hostId, {
      "epic.createChat": { major: 1, minor: 8, supportedMajors: [1] },
      "drafts.putBlob": { major: 1, minor: 2, supportedMajors: [1] },
    });
  const binding: HostRuntimeBinding<HostRpcRegistry> = {
    runtime,
    hostClient: runtime.hostClient,
    directory,
    auth,
    hostId: null,
  };

  const created = await createChatDraft(
    {
      userId: USER,
      epicId: EPIC,
      hostId: HOST,
      thread: { botChatId: BOT, anchorMessageId: null, anchorAt: null },
      fork: null,
      anchorTitle: null,
    },
    null,
  );
  await prepareDraft(created);
  const draft = await readChatDraft(USER, created.id);
  if (draft === undefined) {
    throw new Error("draft missing after setup");
  }

  warmEpic(EPIC, [
    chatProjection(BOT, {
      hostId: HOST,
      userId: USER,
      ownedByViewer: true,
      chatKind: "bot",
      title: "Builder",
    }),
    ...extraRows,
  ]);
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

  render(
    <QueryClientProvider client={queryClient}>
      <RunnerHostContext.Provider value={runnerHost}>
        <HostRuntimeContext.Provider value={binding}>
          <EpicSessionContext value={handle}>
            <TabHostContext value={HOST}>
              <ChatDraftTile node={ref} epicId={EPIC} isActive />
            </TabHostContext>
          </EpicSessionContext>
        </HostRuntimeContext.Provider>
      </RunnerHostContext.Provider>
    </QueryClientProvider>,
  );

  const rig: MountedTileRig = {
    draft,
    messenger,
    queryClient,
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

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  localStorage.clear();
  locks = installFakeWebLocks();
  bodySeam.latestProps = null;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  mountedRig?.dispose();
  mountedRig = null;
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
  useSettingsStore.setState(useSettingsStore.getInitialState(), true);
  localStorage.clear();
  bodySeam.latestProps = null;
});

describe("ChatDraftTile DraftEditor sending", () => {
  it("flushes a debounced edit made while epic.createChat is in flight before recording the receipt outcome", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const createStarted = Promise.withResolvers<CreateChatRequestV18>();
    const createAnswer = Promise.withResolvers<CreateChatResponseV18>();

    const { draft } = await mountDraftTile(
      (created) => editChatDraft(created, { content: doc("sent words") }),
      [],
      {
        "epic.createChat": (request) => {
          createStarted.resolve(request);
          return createAnswer.promise;
        },
      },
    );

    const sendButton = screen.getByRole("button", { name: "Send" });
    expect(sendButton.hasAttribute("disabled")).toBe(false);
    fireEvent.click(sendButton);

    const dispatchedRequest = await createStarted.promise;
    expect(dispatchedRequest.initialMessage?.content).toEqual(
      doc("sent words"),
    );
    expect(locks?.heldNames()).toContain(draft.id);

    act(() => {
      bodySeam.latestProps?.onDocumentChange(doc("sent words, then more"), {
        from: 1,
        to: 1,
      });
    });
    expect((await readChatDraft(USER, draft.id))?.content).toEqual(
      doc("sent words"),
    );

    const outcomeSettled = new Promise<void>((resolve) => {
      const check = () => {
        if (
          useChatDrafts.getState().get(draft.id)?.destination === draft.chatId
        ) {
          unsubscribe();
          resolve();
        }
      };
      const unsubscribe = useChatDrafts.subscribe(check);
      check();
    });

    await act(async () => {
      createAnswer.resolve({ chatId: draft.chatId, resolution: "created" });
      await outcomeSettled;
      await untilClockless(() => (locks?.heldNames().length ?? 0) === 0);
    });

    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(
      screen.getByText("Message sent. Your later edit is unsent."),
    ).toBeDefined();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });

    const stored = await readChatDraft(USER, draft.id);
    if (stored === undefined) throw new Error("expected draft to remain");
    expect(stored.destination).toBe(draft.chatId);
    expect(stored.content).toEqual(doc("sent words, then more"));
    expect(stored.issue).toMatchObject({ code: "unsent", retryable: false });

    await sweepClosedChatDrafts(USER, new Set());
    expect(await readChatDraft(USER, draft.id)).toEqual(stored);
  });

  it("surfaces FirstSendValidationError directly in the alert banner without dispatching epic.createChat", async () => {
    const { draft, messenger } = await mountDraftTile(
      (created) =>
        editChatDraft(created, {
          content: doc("hello"),
          overrides: { harnessId: "codex", model: "" },
          overrideMask: {
            ...created.overrideMask,
            harnessId: true,
            model: true,
          },
        }),
      [],
      {},
    );

    await untilClockless(
      () =>
        bodySeam.latestProps?.settingsPending === false &&
        messenger.phases.some(
          (phase) =>
            phase.kind === "response" &&
            phase.method === "agent.gui.listModels",
        ),
    );

    const sendButton = screen.getByRole("button", { name: "Send" });
    expect(sendButton.hasAttribute("disabled")).toBe(false);
    fireEvent.click(sendButton);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Choose a model before sending.");
    expect(alert.textContent).not.toContain(
      "Couldn't confirm the send. Try again.",
    );

    await untilClockless(() => (locks?.heldNames().length ?? 0) === 0);
    expect(
      messenger.calls.filter((call) => call.method === "epic.createChat"),
    ).toHaveLength(0);
    expect((await readChatDraft(USER, draft.id))?.submission).toBeNull();
  });

  it("preserves a post-mount explicit model pick when the bot's settings refresh updates unmasked fields", async () => {
    let currentBotSettings: ChatRunSettings = CLAUDE_SETTINGS;

    const { draft, messenger, queryClient } = await mountDraftTile(
      (created) => editChatDraft(created, { content: doc("hello") }),
      [],
      {
        "epic.getChatRunSettings": () => ({ settings: currentBotSettings }),
        "agent.gui.listHarnesses": () => ({ harnesses: [CLAUDE_HARNESS] }),
        "agent.gui.listModels": (params) => ({
          harnessId: params.harnessId,
          models:
            params.harnessId === "claude"
              ? [modelOption("claude-sonnet"), modelOption("claude-opus")]
              : [],
        }),
      },
    );

    await untilClockless(
      () =>
        bodySeam.latestProps?.settingsPending === false &&
        messenger.phases.some(
          (phase) =>
            phase.kind === "response" &&
            phase.method === "agent.gui.listHarnesses",
        ) &&
        messenger.phases.some(
          (phase) =>
            phase.kind === "response" &&
            phase.method === "agent.gui.listModels",
        ),
    );

    const toolbarStore = bodySeam.latestProps?.toolbarStore;
    if (toolbarStore === undefined) {
      throw new Error("toolbarStore missing on ComposerBodyProps");
    }
    act(() => {
      commitSelection(toolbarStore, "claude", "claude-opus", null);
    });
    await untilClockless(
      () =>
        useChatDrafts.getState().get(draft.id)?.overrides.model ===
        "claude-opus",
    );
    expect(buildChatRunSettings(toolbarStore.getState())).toMatchObject({
      model: "claude-opus",
      permissionMode: "supervised",
    });

    currentBotSettings = {
      ...CLAUDE_SETTINGS,
      permissionMode: "full_access",
      model: "claude-sonnet",
    };
    act(() => {
      invalidateChatRunSettings(queryClient, HOST);
    });

    await untilClockless(
      () => toolbarStore.getState().permission === "full_access",
    );

    expect(buildChatRunSettings(toolbarStore.getState())).toMatchObject({
      permissionMode: "full_access",
      model: "claude-opus",
    });
  });

  it("disables Retry moving edit with inline AgentSpinningDots and unchanged label while recovery uploads files", async () => {
    vi.stubGlobal("File", NodeFile);
    const WINNER = "winner-thread";
    const bytes = new Uint8Array([1, 2, 3]);
    const hash = await sha256Hex(bytes);
    const file = new File([bytes], "notes.txt", { type: "text/plain" });
    const putStarted = Promise.withResolvers<void>();
    const putAnswer = Promise.withResolvers<DraftsPutBlobResponseV12>();

    const { draft } = await mountDraftTile(
      async (created) => {
        await changeChatDraft(created, (current) => ({
          ...current,
          destination: WINNER,
          issue: {
            code: "unsent",
            message: "Message sent. Your later edit is unsent.",
            retryable: false,
          },
          files: [
            {
              hash,
              fileName: "notes.txt",
              mediaType: "text/plain",
              file,
            },
          ],
          content: {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [
                  { type: "text", text: "sent words, then more" },
                  {
                    type: "fileAttachment",
                    attrs: {
                      id: "file-1",
                      hash,
                      fileName: "notes.txt",
                      mediaType: "text/plain",
                      size: bytes.byteLength,
                      uploadState: null,
                    },
                  },
                ],
              },
            ],
          },
        }));
      },
      [
        chatProjection(WINNER, {
          hostId: HOST,
          userId: USER,
          ownedByViewer: true,
          chatKind: "thread",
          threadOf: BOT,
          parentId: BOT,
          title: "Recovery",
        }),
      ],
      {
        "drafts.putBlob": () => {
          putStarted.resolve();
          return putAnswer.promise;
        },
      },
    );

    await putStarted.promise;

    const retryButton = screen.getByRole("button", {
      name: "Retry moving edit",
    });
    expect(retryButton.hasAttribute("disabled")).toBe(true);
    expect(retryButton.textContent).toContain("Retry moving edit");
    expect(retryButton.querySelector('[aria-hidden="true"]')).not.toBeNull();

    await act(async () => {
      putAnswer.resolve({ ok: true });
      await untilClockless(
        () => useChatDrafts.getState().get(draft.id) === undefined,
      );
    });
  });

  it("drains an edit typed mid-flush before recording the receipt outcome", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const createStarted = Promise.withResolvers<CreateChatRequestV18>();
    const createAnswer = Promise.withResolvers<CreateChatResponseV18>();

    const { draft } = await mountDraftTile(
      (created) => editChatDraft(created, { content: doc("sent words") }),
      [],
      {
        "epic.createChat": (request) => {
          createStarted.resolve(request);
          return createAnswer.promise;
        },
      },
    );

    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await createStarted.promise;

    act(() => {
      bodySeam.latestProps?.onDocumentChange(doc("sent words, then edit 1"), {
        from: 1,
        to: 1,
      });
    });

    let midFlushTyped = false;
    const unsubscribeMidFlush = useChatDrafts.subscribe((state) => {
      const current = state.get(draft.id);
      if (
        !midFlushTyped &&
        current !== undefined &&
        current.destination === null &&
        JSON.stringify(current.content) ===
          JSON.stringify(doc("sent words, then edit 1"))
      ) {
        midFlushTyped = true;
        bodySeam.latestProps?.onDocumentChange(
          doc("sent words, then mid-flush edit 2"),
          { from: 1, to: 1 },
        );
      }
    });

    const outcomeSettled = new Promise<void>((resolve) => {
      const check = () => {
        if (
          useChatDrafts.getState().get(draft.id)?.destination === draft.chatId
        ) {
          unsubscribeOutcome();
          resolve();
        }
      };
      const unsubscribeOutcome = useChatDrafts.subscribe(check);
      check();
    });

    try {
      await act(async () => {
        createAnswer.resolve({ chatId: draft.chatId, resolution: "created" });
        await outcomeSettled;
        await untilClockless(() => (locks?.heldNames().length ?? 0) === 0);
      });
    } finally {
      unsubscribeMidFlush();
    }

    expect(midFlushTyped).toBe(true);
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(
      screen.getByText("Message sent. Your later edit is unsent."),
    ).toBeDefined();

    const stored = await readChatDraft(USER, draft.id);
    if (stored === undefined) throw new Error("expected draft to remain");
    expect(stored.destination).toBe(draft.chatId);
    expect(stored.content).toEqual(doc("sent words, then mid-flush edit 2"));
    expect(stored.issue).toMatchObject({ code: "unsent", retryable: false });
  });

  it("holds auto-upload across keystrokes while destination is occupied, exposes Retry moving edit, and resumes when cleared", async () => {
    vi.stubGlobal("File", NodeFile);
    const WINNER = "winner-thread";
    const bytes = new Uint8Array([1, 2, 3]);
    const hash = await sha256Hex(bytes);
    const file = new File([bytes], "notes.txt", { type: "text/plain" });
    let putCalls = 0;

    const { draft } = await mountDraftTile(
      async (created) => {
        // Seed the occupied destination once signed in: composer drafts are kept per account.
        useComposerDraftStore
          .getState()
          .setSnapshot({ epicId: EPIC, chatId: WINNER }, doc("occupied"), null);
        await changeChatDraft(created, (current) => ({
          ...current,
          destination: null,
          transfer: { epicId: EPIC, chatId: WINNER },
          issue: {
            code: "mismatch",
            message:
              "This edit wasn't sent. The original message is unchanged.",
            retryable: false,
          },
          files: [
            {
              hash,
              fileName: "notes.txt",
              mediaType: "text/plain",
              file,
            },
          ],
          content: withAttachmentDoc("edited offline", hash, bytes.byteLength),
        }));
      },
      [
        chatProjection(WINNER, {
          hostId: HOST,
          userId: USER,
          ownedByViewer: true,
          chatKind: "thread",
          threadOf: BOT,
          parentId: BOT,
          title: "Winner",
        }),
      ],
      {
        "drafts.putBlob": () => {
          putCalls += 1;
          return { ok: true };
        },
      },
    );

    await untilClockless(() => bodySeam.latestProps !== null);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Retry moving edit");
    expect(
      screen.getByRole("button", { name: "Retry moving edit" }),
    ).toBeDefined();
    expect(putCalls).toBe(0);

    const currentWhileOccupied = await readChatDraft(USER, draft.id);
    if (currentWhileOccupied === undefined) {
      throw new Error("expected draft to exist");
    }
    await act(async () => {
      await editChatDraft(currentWhileOccupied, {
        content: withAttachmentDoc(
          "edited offline twice",
          hash,
          bytes.byteLength,
        ),
      });
    });
    expect(putCalls).toBe(0);

    const occupiedDraftId = readComposerDraftSnapshot({
      epicId: EPIC,
      chatId: WINNER,
    }).draftId;
    await act(async () => {
      useComposerDraftStore
        .getState()
        .clearDraft({ epicId: EPIC, chatId: WINNER });
      if (occupiedDraftId !== null) {
        useComposerDraftStore
          .getState()
          .fenceAndDetachSubmittedDraft(
            { epicId: EPIC, chatId: WINNER },
            occupiedDraftId,
            null,
          );
      }
      await untilClockless(
        () => useChatDrafts.getState().get(draft.id) === undefined,
      );
    });

    expect(putCalls).toBe(1);
    expect(
      readComposerDraftSnapshot({ epicId: EPIC, chatId: WINNER }).content,
    ).toEqual(
      withAttachmentDoc("edited offline twice", hash, bytes.byteLength),
    );
    const tabCanvas = Object.values(
      useEpicCanvasStore.getState().canvasByTabId,
    )[0];
    expect(
      Object.values(tabCanvas?.tilesByInstanceId ?? {}).some(
        (tile) => tile?.type === "chat" && tile.id === WINNER,
      ),
    ).toBe(true);
  });

  it("auto-resumes a pending cross-task transfer once the other task warms with an owned row", async () => {
    const OTHER_EPIC = "other-epic";
    const CROSS = "cross-thread";

    const { draft } = await mountDraftTile(
      async (created) => {
        await changeChatDraft(created, (current) => ({
          ...current,
          destination: null,
          transfer: { epicId: OTHER_EPIC, chatId: CROSS },
          issue: {
            code: "mismatch",
            message:
              "This edit wasn't sent. The original message is unchanged.",
            retryable: false,
          },
          content: doc("cross edit"),
        }));
      },
      [],
      {},
    );

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Retry moving edit");
    expect(
      readComposerDraftSnapshot({ epicId: OTHER_EPIC, chatId: CROSS }).content,
    ).not.toEqual(doc("cross edit"));
    expect((await readChatDraft(USER, draft.id))?.transfer).toEqual({
      epicId: OTHER_EPIC,
      chatId: CROSS,
    });

    warmEpic(OTHER_EPIC, [
      chatProjection(CROSS, {
        hostId: HOST,
        userId: USER,
        ownedByViewer: true,
        chatKind: "thread",
        threadOf: BOT,
        parentId: BOT,
        title: "Cross",
      }),
    ]);
    const otherHandle = __getOpenEpicRegistryForTests().peek(OTHER_EPIC);
    if (otherHandle === null) throw new Error("other epic not warm");
    handleHostIds.set(otherHandle, HOST);

    await act(async () => {
      await untilClockless(
        () => useChatDrafts.getState().get(draft.id)?.transfer === null,
      );
    });

    expect(
      readComposerDraftSnapshot({ epicId: OTHER_EPIC, chatId: CROSS }).content,
    ).toEqual(doc("cross edit"));
    const after = await readChatDraft(USER, draft.id);
    expect(after?.destination).toBeNull();
    expect(after?.transfer).toBeNull();
  });

  it("re-runs recovery once with latest edit B when edited mid-transfer-upload without committing stale A", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.stubGlobal("File", NodeFile);
    const WINNER = "winner-thread";
    const bytes = new Uint8Array([1, 2, 3]);
    const hash = await sha256Hex(bytes);
    const file = new File([bytes], "notes.txt", { type: "text/plain" });
    const put1Started = Promise.withResolvers<void>();
    const put1Answer = Promise.withResolvers<DraftsPutBlobResponseV12>();
    const put2Started = Promise.withResolvers<void>();
    const put2Answer = Promise.withResolvers<DraftsPutBlobResponseV12>();
    let putCount = 0;

    const observedWinnerContents: JsonContent[] = [];
    const unsubscribeComposer = useComposerDraftStore.subscribe(() => {
      const snap = readComposerDraftSnapshot({ epicId: EPIC, chatId: WINNER });
      if (snap.content.content && snap.content.content.length > 0) {
        observedWinnerContents.push(snap.content);
      }
    });

    try {
      const { draft } = await mountDraftTile(
        async (created) => {
          await changeChatDraft(created, (current) => ({
            ...current,
            destination: null,
            transfer: { epicId: EPIC, chatId: WINNER },
            issue: {
              code: "mismatch",
              message:
                "This edit wasn't sent. The original message is unchanged.",
              retryable: false,
            },
            files: [
              {
                hash,
                fileName: "notes.txt",
                mediaType: "text/plain",
                file,
              },
            ],
            content: withAttachmentDoc("A", hash, bytes.byteLength),
          }));
        },
        [
          chatProjection(WINNER, {
            hostId: HOST,
            userId: USER,
            ownedByViewer: true,
            chatKind: "thread",
            threadOf: BOT,
            parentId: BOT,
            title: "Winner",
          }),
        ],
        {
          "drafts.putBlob": () => {
            putCount += 1;
            if (putCount === 1) {
              put1Started.resolve();
              return put1Answer.promise;
            }
            put2Started.resolve();
            return put2Answer.promise;
          },
        },
      );

      await put1Started.promise;

      act(() => {
        bodySeam.latestProps?.onDocumentChange(
          withAttachmentDoc("B", hash, bytes.byteLength),
          { from: 1, to: 1 },
        );
      });

      await act(async () => {
        put1Answer.resolve({ ok: true });
        await put2Started.promise;
      });

      expect(
        observedWinnerContents.some(
          (entry) =>
            JSON.stringify(entry) ===
            JSON.stringify(withAttachmentDoc("A", hash, bytes.byteLength)),
        ),
      ).toBe(false);

      await act(async () => {
        put2Answer.resolve({ ok: true });
        await untilClockless(
          () => useChatDrafts.getState().get(draft.id) === undefined,
        );
      });

      expect(putCount).toBe(2);
      expect(
        readComposerDraftSnapshot({ epicId: EPIC, chatId: WINNER }).content,
      ).toEqual(withAttachmentDoc("B", hash, bytes.byteLength));
      const tabCanvas = Object.values(
        useEpicCanvasStore.getState().canvasByTabId,
      )[0];
      expect(
        Object.values(tabCanvas?.tilesByInstanceId ?? {}).some(
          (tile) => tile?.type === "chat" && tile.id === WINNER,
        ),
      ).toBe(true);
    } finally {
      unsubscribeComposer();
    }
  });

  it("clears saving.current on settlement so Retry succeeds after a failed flush whose edit was folded into an unconfirmed outcome", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const create1Started = Promise.withResolvers<CreateChatRequestV18>();
    const create1Answer = Promise.withResolvers<CreateChatResponseV18>();
    let createCalls = 0;

    const { draft } = await mountDraftTile(
      (created) => editChatDraft(created, { content: doc("sent words") }),
      [],
      {
        "epic.createChat": (request) => {
          createCalls += 1;
          if (createCalls === 1) {
            create1Started.resolve(request);
            return create1Answer.promise;
          }
          return Promise.resolve({
            chatId: request.chatId,
            resolution: "created",
          });
        },
      },
    );

    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await create1Started.promise;

    act(() => {
      bodySeam.latestProps?.onDocumentChange(doc("sent words, then more"), {
        from: 1,
        to: 1,
      });
    });

    const putSpy = vi
      .spyOn(IDBObjectStore.prototype, "put")
      .mockImplementationOnce(() => {
        throw new Error("idb put failed");
      });

    try {
      await act(async () => {
        create1Answer.resolve({
          chatId: draft.chatId,
          refusal: {
            kind: "local-store-unavailable",
            message: "The store is closed.",
            remedy: "Reopen it.",
          },
        });
        await untilClockless(
          () =>
            useChatDrafts.getState().get(draft.id)?.issue?.retryable === true &&
            (locks?.heldNames().length ?? 0) === 0,
        );
      });
    } finally {
      putSpy.mockRestore();
    }

    const foldedAfterRefusal = await readChatDraft(USER, draft.id);
    expect(foldedAfterRefusal?.content).toEqual(doc("sent words, then more"));
    expect(foldedAfterRefusal?.issue?.retryable).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    await act(async () => {
      await untilClockless(
        () =>
          useChatDrafts.getState().get(draft.id)?.destination ===
            draft.chatId && (locks?.heldNames().length ?? 0) === 0,
      );
    });

    expect(createCalls).toBe(2);
    expect(
      screen.getByText("Message sent. Your later edit is unsent."),
    ).toBeDefined();
    const afterRetry = await readChatDraft(USER, draft.id);
    expect(afterRetry?.destination).toBe(draft.chatId);
    expect(afterRetry?.content).toEqual(doc("sent words, then more"));
    expect(afterRetry?.issue).toMatchObject({
      code: "unsent",
      retryable: false,
    });
  });
});

describe("ChatDraftTile new bot computer and folders", () => {
  async function mountNewBot(
    createChat: (request: CreateChatRequestV18) => void,
  ): Promise<ChatDraft> {
    vi.spyOn(
      useRemoteFolderPickerStore.getState(),
      "requestPick",
    ).mockResolvedValue({ kind: "prepare", folderPaths: ["/repo/app"] });
    const { draft } = await mountDraftTile(
      async (created) => {
        await changeChatDraft(created, (current) => ({
          ...current,
          thread: null,
          settings: CLAUDE_SETTINGS,
          content: doc("build it"),
        }));
      },
      [],
      {
        "agent.gui.listHarnesses": () => ({ harnesses: [CLAUDE_HARNESS] }),
        "agent.gui.listModels": (params) => ({
          harnessId: params.harnessId,
          models: [modelOption(CLAUDE_SETTINGS.model)],
        }),
        "workspace.prepareFolders": (request) => ({
          operation: request.operation,
          homeDir: null,
          validation: null,
          recentWorkspaces: null,
          folders: [
            {
              workspacePath: "/repo/app",
              workspaceName: "app",
              repoUrl: null,
              repoIdentifier: null,
            },
          ],
          repoIdentifiers: [],
        }),
        "epic.createChat": (request) => {
          createChat(request);
          return { chatId: request.chatId, resolution: "created" };
        },
      },
    );
    return draft;
  }

  const modelIsRead = () =>
    untilClockless(() => {
      const toolbar = bodySeam.latestProps?.toolbarStore.getState();
      return (
        toolbar !== undefined &&
        buildChatRunSettings(toolbar).model === CLAUDE_SETTINGS.model
      );
    });

  it("creates the bot on the computer and in the folder picked before the first Send", async () => {
    const createStarted = Promise.withResolvers<CreateChatRequestV18>();
    const draft = await mountNewBot(createStarted.resolve);

    fireEvent.click(await screen.findByTestId("settings-host-switcher"));
    fireEvent.click(await screen.findByText("Browse all hosts"));
    fireEvent.click(await screen.findByText("Other computer"));
    await untilClockless(
      () => useChatDrafts.getState().get(draft.id)?.hostId === OTHER_HOST,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Add folder" }));
    await untilClockless(
      () =>
        useChatDrafts.getState().get(draft.id)?.foldersByHost?.[OTHER_HOST]
          ?.workspace.folders.length === 1,
    );

    await modelIsRead();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await createStarted.promise).toMatchObject({
      hostId: OTHER_HOST,
      workspaceMode: "inherit",
      worktreeIntent: {
        entries: [
          { kind: "local", workspacePath: "/repo/app", isPrimary: true },
        ],
      },
    });
  });

  it("does not send a press made before the computer changed", async () => {
    const createChat = vi.fn<(request: CreateChatRequestV18) => void>();
    const draft = await mountNewBot(createChat);
    await modelIsRead();

    fireEvent.click(await screen.findByRole("button", { name: "Add folder" }));
    await untilClockless(
      () =>
        useChatDrafts.getState().get(draft.id)?.foldersByHost?.[HOST]?.workspace
          .folders.length === 1,
    );

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      expect(locks?.heldNames()).toContain(draft.id);
      await changeChatDraft(draft, (current) => ({
        ...current,
        hostId: OTHER_HOST,
      }));
      await untilClockless(() => locks?.heldNames().length === 0);
    });

    expect(createChat).not.toHaveBeenCalled();
    expect(await readChatDraft(USER, draft.id)).toMatchObject({
      hostId: OTHER_HOST,
      submission: null,
      issue: null,
    });
  });

  it("saves the picked folder on Try again after its save failed", async () => {
    const draft = await mountNewBot(() => undefined);
    await modelIsRead();
    const putSpy = vi.spyOn(IDBObjectStore.prototype, "put");
    putSpy.mockImplementationOnce(() => {
      throw new Error("idb put failed");
    });

    fireEvent.click(await screen.findByRole("button", { name: "Add folder" }));
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    // Until that save lands, the error stays up and holds Send.
    const send = screen.getByRole("button", { name: "Send" });
    expect(screen.queryByRole("alert")).not.toBeNull();
    expect(send.hasAttribute("disabled")).toBe(true);
    await untilClockless(
      () =>
        useChatDrafts.getState().get(draft.id)?.foldersByHost?.[HOST]?.workspace
          .folders.length === 1,
    );

    expect(
      (await readChatDraft(USER, draft.id))?.foldersByHost?.[HOST]?.workspace
        .folders,
    ).toEqual(["/repo/app"]);
    await untilClockless(() => screen.queryByRole("alert") === null);
    expect(send.hasAttribute("disabled")).toBe(false);
  });
});
