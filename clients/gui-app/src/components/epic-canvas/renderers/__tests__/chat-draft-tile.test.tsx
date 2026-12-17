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
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { ChatDraftTileRef } from "@/stores/epics/canvas/types";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { useSettingsStore } from "@/stores/settings/settings-store";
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

const HOST_ENTRY: HostDirectoryEntry = {
  ...mockLocalHostEntry,
  hostId: HOST,
  version: MINIMUM_HOST_VERSION,
};

function doc(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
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
    hosts: [HOST_ENTRY],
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
      Promise.resolve({ kind: "hosts", entries: [HOST_ENTRY] }),
    onRegistryPollTick: null,
    authContextId: () => auth.currentAuthEra().identity,
    credentialGeneration: () => auth.getCredentialGeneration(),
    localHostIdSeeder: () => Promise.resolve(HOST),
  });
  await directory.startSeeded();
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
  recordNegotiatedHostManifest(HOST, {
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
    const claudeHarness: GuiHarnessOption = {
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
    const modelOption = (slug: string): GuiAgentModelOption => ({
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
    });
    let currentBotSettings: ChatRunSettings = CLAUDE_SETTINGS;

    const { draft, messenger, queryClient } = await mountDraftTile(
      (created) => editChatDraft(created, { content: doc("hello") }),
      [],
      {
        "epic.getChatRunSettings": () => ({ settings: currentBotSettings }),
        "agent.gui.listHarnesses": () => ({ harnesses: [claudeHarness] }),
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
});
