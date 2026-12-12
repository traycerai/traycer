import { useCallback, useRef, useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import type { RenameChatRequest } from "@traycer/protocol/host/epic/unary-schemas";
import type { ChatRecordSummaryV110 } from "@traycer/protocol/host/epic/chat-records";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

vi.mock("sonner", () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
    message: vi.fn(),
    warning: vi.fn(),
    dismiss: vi.fn(),
    getToasts: vi.fn(() => []),
  },
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => () => Promise.resolve(),
  useRouterState: (options: {
    readonly select: (state: {
      readonly location: { readonly pathname: string };
    }) => unknown;
  }) => options.select({ location: { pathname: "/epics" } }),
}));

const spineRef = vi.hoisted<{ value: HostClient<HostRpcRegistry> | null }>(
  () => ({ value: null }),
);

vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () =>
    spineRef.value === null
      ? null
      : { hostClient: spineRef.value, hostId: null },
  useHostRuntimeClient: () => spineRef.value,
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () =>
    spineRef.value === null
      ? null
      : { hostClient: spineRef.value, hostId: null },
  useHostRuntimeClient: () => spineRef.value,
}));

const TASK_ID = "task-greeting-choice";
const BOT_ID = "bot-greeting-choice";
const BOT_DRAFT = { epicId: TASK_ID, chatId: BOT_ID } as const;
const OWNER_ID = "viewer-greeting-choice";
const CHOICE = "Review the latest changes";
const MODEL = "claude-sonnet";

type RenameAnswer = "held" | "never";

interface Modules {
  readonly HostClient: typeof import("@traycer-clients/shared/host-client/host-client").HostClient;
  readonly MockHostMessenger: typeof import("@traycer-clients/shared/host-client/mock/mock-host-messenger").MockHostMessenger;
  readonly mockLocalHostEntry: typeof import("@traycer-clients/shared/host-client/mock/mock-host-directory").mockLocalHostEntry;
  readonly createRequestContextFixture: typeof import("@traycer-clients/shared/test-fixtures/request-context").createRequestContextFixture;
  readonly recordNegotiatedHostManifest: typeof import("@traycer-clients/shared/host-transport/negotiated-manifest-registry").recordNegotiatedHostManifest;
  readonly createHostQueryInvalidator: typeof import("@/lib/host/query-invalidator").createHostQueryInvalidator;
  readonly newEmptyEpicSession: typeof import("@/stores/epics/open-epic/test-support/empty-epic-session").newEmptyEpicSession;
  readonly epicRegistry: typeof import("@/lib/registries/epic-session-registry");
  readonly useEpicCanvasStore: typeof import("@/stores/epics/canvas/store").useEpicCanvasStore;
  readonly EpicViewTabContext: typeof import("@/components/epic-canvas/view-tab-context").EpicViewTabContext;
  readonly NewBotGreetingView: typeof import("../intro-conversation").NewBotGreetingView;
  readonly useIntroChoiceSubmit: typeof import("../intro-choices").useIntroChoiceSubmit;
  readonly ComposerPromptEditor: typeof import("@/components/chat/composer/composer-prompt-editor").ComposerPromptEditor;
  readonly useChatComposerDraft: typeof import("@/components/chat/composer/use-chat-composer-draft").useChatComposerDraft;
  readonly createComposerPickerStore: typeof import("@/components/chat/composer/picker/composer-picker-store").createComposerPickerStore;
  readonly createComposerToolbarStore: typeof import("@/stores/composer/composer-toolbar-store").createComposerToolbarStore;
  readonly useComposerDraftStore: typeof import("@/stores/composer/composer-draft-store").useComposerDraftStore;
  readonly composerDisplayPlainText: typeof import("@/lib/composer/composer-clipboard").composerDisplayPlainText;
  readonly composerModelUnresolved: typeof import("@/lib/chats/composer-send-gates").composerModelUnresolved;
  readonly recordChatGreeting: typeof import("@/stores/task-bots/chat-greeting-store").recordChatGreeting;
}

/** Every module of the greeting and its composer, evaluated fresh: a reload. */
async function loadModules(): Promise<Modules> {
  vi.resetModules();
  const [
    hostClient,
    messenger,
    hostDirectory,
    requestContext,
    manifests,
    invalidator,
    emptySession,
    epicRegistry,
    canvas,
    viewTab,
    conversation,
    choices,
    editor,
    draft,
    picker,
    toolbar,
    draftStore,
    clipboard,
    gates,
    greetings,
  ] = await Promise.all([
    import("@traycer-clients/shared/host-client/host-client"),
    import("@traycer-clients/shared/host-client/mock/mock-host-messenger"),
    import("@traycer-clients/shared/host-client/mock/mock-host-directory"),
    import("@traycer-clients/shared/test-fixtures/request-context"),
    import("@traycer-clients/shared/host-transport/negotiated-manifest-registry"),
    import("@/lib/host/query-invalidator"),
    import("@/stores/epics/open-epic/test-support/empty-epic-session"),
    import("@/lib/registries/epic-session-registry"),
    import("@/stores/epics/canvas/store"),
    import("@/components/epic-canvas/view-tab-context"),
    import("../intro-conversation"),
    import("../intro-choices"),
    import("@/components/chat/composer/composer-prompt-editor"),
    import("@/components/chat/composer/use-chat-composer-draft"),
    import("@/components/chat/composer/picker/composer-picker-store"),
    import("@/stores/composer/composer-toolbar-store"),
    import("@/stores/composer/composer-draft-store"),
    import("@/lib/composer/composer-clipboard"),
    import("@/lib/chats/composer-send-gates"),
    import("@/stores/task-bots/chat-greeting-store"),
  ]);
  return {
    HostClient: hostClient.HostClient,
    MockHostMessenger: messenger.MockHostMessenger,
    mockLocalHostEntry: hostDirectory.mockLocalHostEntry,
    createRequestContextFixture: requestContext.createRequestContextFixture,
    recordNegotiatedHostManifest: manifests.recordNegotiatedHostManifest,
    createHostQueryInvalidator: invalidator.createHostQueryInvalidator,
    newEmptyEpicSession: emptySession.newEmptyEpicSession,
    epicRegistry,
    useEpicCanvasStore: canvas.useEpicCanvasStore,
    EpicViewTabContext: viewTab.EpicViewTabContext,
    NewBotGreetingView: conversation.NewBotGreetingView,
    useIntroChoiceSubmit: choices.useIntroChoiceSubmit,
    ComposerPromptEditor: editor.ComposerPromptEditor,
    useChatComposerDraft: draft.useChatComposerDraft,
    createComposerPickerStore: picker.createComposerPickerStore,
    createComposerToolbarStore: toolbar.createComposerToolbarStore,
    useComposerDraftStore: draftStore.useComposerDraftStore,
    composerDisplayPlainText: clipboard.composerDisplayPlainText,
    composerModelUnresolved: gates.composerModelUnresolved,
    recordChatGreeting: greetings.recordChatGreeting,
  };
}

interface Greeting {
  /** What the message box shows. */
  readonly box: () => string;
  /** Every text the message box has shown, in order. */
  readonly boxHistory: () => readonly string[];
  /** The messages the box submitted, in order. */
  readonly sent: () => readonly string[];
  readonly renameRequests: () => readonly RenameChatRequest[];
  /** The host answers the first rename it holds. */
  readonly answerRename: () => Promise<void>;
  /** The host answers every rename it holds, if it holds any. */
  readonly answerHeldRenames: () => Promise<void>;
  readonly clickChoice: () => Promise<void>;
  /** The model catalog arrives, so the box may send. */
  readonly resolveModel: () => Promise<void>;
  readonly emptyBox: () => Promise<void>;
  readonly typeInBox: (text: string) => Promise<void>;
  readonly pressSend: () => Promise<void>;
  readonly unmount: () => void;
}

interface Options {
  readonly modules: Modules;
  readonly renameAnswer: RenameAnswer;
  readonly modelResolved: boolean;
}

function chatRow(
  hostId: string,
  overrides: Partial<ChatRecordSummaryV110>,
): ChatRecordSummaryV110 {
  return {
    chatId: BOT_ID,
    ownerUserId: OWNER_ID,
    originHostId: hostId,
    title: "",
    isTitleEditedByUser: false,
    parentChatId: null,
    createdAt: 1,
    updatedAt: 2,
    archived: false,
    archivedAt: null,
    runSettingsSummary: "claude",
    revision: 1,
    visibility: "private",
    origin: "own",
    docResident: false,
    evicted: false,
    pendingMove: false,
    publicId: null,
    ...overrides,
  };
}

async function settle(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

async function mountGreeting(options: Options): Promise<Greeting> {
  const { modules } = options;
  const hostId = modules.mockLocalHostEntry.hostId;
  const renameRequests: RenameChatRequest[] = [];
  const pendingRenames: Array<() => void> = [];
  const messenger = new modules.MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => `greeting-choice-${String(renameRequests.length)}`,
    handlers: {
      "epic.renameChat": (request: RenameChatRequest) => {
        renameRequests.push(request);
        return new Promise<{ readonly updated: boolean }>((resolve) => {
          if (options.renameAnswer === "held") {
            pendingRenames.push(() => {
              resolve({ updated: true });
            });
          }
        });
      },
      "epic.listChatRecords": () => ({
        kind: "snapshot" as const,
        publicationRedirectRevision: null,
        listStamp: null,
        chats: [],
      }),
    },
  });
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  const spine = new modules.HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: modules.createHostQueryInvalidator(queryClient),
    findHostById: (id) => (id === hostId ? modules.mockLocalHostEntry : null),
    messenger,
  });
  spine.setRequestContext(
    modules.createRequestContextFixture({
      origin: "renderer",
      bearerToken: "greeting-choice-token",
    }),
  );
  spineRef.value = spine;
  modules.recordNegotiatedHostManifest(hostId, {
    "epic.renameChat": { major: 1, minor: 1, supportedMajors: [1] },
  });
  const sessionClient = spine.createRequester(modules.mockLocalHostEntry);
  const epic: OpenedStoreForTest = modules.newEmptyEpicSession(TASK_ID, hostId);
  const viewTabId = modules.useEpicCanvasStore
    .getState()
    .openEpicTab(TASK_ID, "Task");
  modules.recordChatGreeting({
    chatId: BOT_ID,
    taskId: TASK_ID,
    script: "bot",
    mode: "fixed",
    at: Date.now(),
    opensInTabId: null,
  });
  const rows = epic.store.getState();
  rows.applyChatRecords([chatRow(hostId, {})], rows.peekChatIngestSeq());

  const toolbarStore = modules.createComposerToolbarStore({
    purpose: "run",
    reasoningFallback: "model-default",
    seedKey: "greeting-choice-test",
    values: {
      ultracode: false,
      permission: "supervised",
      selection: {
        harnessId: "claude",
        modelSlug: options.modelResolved ? MODEL : "",
        profileId: null,
      },
      reasoning: "medium",
      serviceTier: "",
    },
    onSettingsChange: null,
    chatLineCarriesAutoMode: null,
    ultracodeCarried: false,
    hostId,
  });
  const pickerStore = modules.createComposerPickerStore();
  const editorRef: { current: ComposerPromptEditorHandle | null } = {
    current: null,
  };
  const sent: string[] = [];
  const boxHistory: string[] = [];

  function MessageBox(): ReactNode {
    const [editorReadyTick, setEditorReadyTick] = useState(0);
    const draft = modules.useChatComposerDraft({
      address: BOT_DRAFT,
      hostId,
      editorRef,
      editorReadyTick,
      chatTitle: null,
      epicTitle: null,
    });
    const canSubmit = draft.draftHasText;
    const submit = useCallback((): void => {
      const editor = editorRef.current;
      if (editor === null || !editor.isReady()) return;
      if (
        modules.composerModelUnresolved(
          toolbarStore.getState().selection.modelSlug,
        )
      ) {
        return;
      }
      const text = modules.composerDisplayPlainText(editor.getJSON()).trim();
      if (text === "") return;
      sent.push(text);
      modules.useComposerDraftStore.getState().clearDraft(BOT_DRAFT);
      editor.clear();
    }, []);
    const sendGate = useRef({
      open: () =>
        !modules.composerModelUnresolved(
          toolbarStore.getState().selection.modelSlug,
        ),
      subscribe: (onChange: () => void) => toolbarStore.subscribe(onChange),
    });
    const placeholder = modules.useIntroChoiceSubmit({
      key: BOT_ID,
      editorRef,
      canSubmit,
      editorReadyTick,
      sendGate: sendGate.current,
      submit,
    });
    return (
      <div>
        <modules.ComposerPromptEditor
          ref={(instance) => {
            editorRef.current = instance;
          }}
          initialContent={draft.initialContent}
          initialSelection={draft.initialSelection}
          pickerStore={pickerStore}
          placeholder={placeholder ?? "Message the bot"}
          editorClassName={undefined}
          isActive={false}
          disabled={false}
          slashProviderId="claude"
          hasPastedImageBytes={null}
          ingestPastedComposerImages={null}
          stabilizeImageAttachmentCaret={false}
          onDocumentChange={draft.handleDocumentChange}
          onSelectionChange={draft.handleSelectionChange}
          onSubmit={submit}
          onPaste={() => undefined}
          onDragOver={() => undefined}
          onDrop={() => undefined}
          onKeyDown={undefined}
          onFocus={() => undefined}
          onBlur={() => undefined}
          onEditorReady={() => {
            setEditorReadyTick((tick) => tick + 1);
          }}
        />
        <button type="button" disabled={!canSubmit} onClick={submit}>
          Send
        </button>
      </div>
    );
  }

  const unsubscribeHistory = modules.useComposerDraftStore.subscribe(
    (state) => {
      const draft = state.drafts[BOT_ID];
      if (draft === undefined) return;
      const text = modules.composerDisplayPlainText(draft.content).trim();
      if (boxHistory.at(-1) !== text) boxHistory.push(text);
    },
  );

  const rendered = render(
    <QueryClientProvider client={queryClient}>
      <modules.epicRegistry.EpicSessionContext.Provider value={epic}>
        <modules.epicRegistry.EpicSessionHostClientContext.Provider
          value={sessionClient}
        >
          <modules.EpicViewTabContext.Provider value={viewTabId}>
            <modules.NewBotGreetingView
              greeting={{
                kind: "intro",
                composerKey: BOT_ID,
                at: Date.now(),
                liveGreetingFailed: false,
              }}
            />
            <MessageBox />
          </modules.EpicViewTabContext.Provider>
        </modules.epicRegistry.EpicSessionHostClientContext.Provider>
      </modules.epicRegistry.EpicSessionContext.Provider>
    </QueryClientProvider>,
  );
  await settle();
  await settle();

  const readEditor = (): ComposerPromptEditorHandle => {
    if (editorRef.current === null) throw new Error("the box never mounted");
    return editorRef.current;
  };
  return {
    box: () => {
      const textbox = screen.getByRole("textbox");
      return textbox.textContent.trim();
    },
    boxHistory: () => boxHistory,
    sent: () => sent,
    renameRequests: () => renameRequests,
    answerRename: async () => {
      const answer = pendingRenames.shift();
      if (answer === undefined) throw new Error("no rename is waiting");
      answer();
      await settle();
    },
    answerHeldRenames: async () => {
      for (const answer of pendingRenames.splice(0)) answer();
      await settle();
    },
    clickChoice: async () => {
      await act(async () => {
        screen.getByRole("button", { name: new RegExp(CHOICE) }).click();
        await vi.advanceTimersByTimeAsync(0);
      });
    },
    resolveModel: async () => {
      act(() => {
        toolbarStore.getState().setSelection({
          harnessId: "claude",
          modelSlug: MODEL,
          profileId: null,
        });
      });
      await settle();
    },
    emptyBox: async () => {
      act(() => {
        readEditor().clear();
      });
      await settle();
    },
    typeInBox: async (text) => {
      act(() => {
        readEditor().insertDictatedText(text);
      });
      await settle();
    },
    pressSend: async () => {
      await act(async () => {
        screen.getByRole("button", { name: "Send" }).click();
        await vi.advanceTimersByTimeAsync(0);
      });
    },
    unmount: () => {
      unsubscribeHistory();
      rendered.unmount();
      queryClient.clear();
      modules.epicRegistry.__getOpenEpicRegistryForTests().disposeAll();
      spineRef.value = null;
    },
  };
}

async function passTime(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function countOf(text: string, part: string): number {
  return text.split(part).length - 1;
}

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  spineRef.value = null;
  vi.useRealTimers();
});

describe("a new bot's greeting choice", () => {
  it("a second click on a held choice leaves it in the box once and it is sent once", async () => {
    const modules = await loadModules();
    const greeting = await mountGreeting({
      modules,
      renameAnswer: "held",
      modelResolved: false,
    });

    await greeting.clickChoice();
    await greeting.answerRename();
    expect(greeting.box()).toBe(CHOICE);
    expect(greeting.sent()).toEqual([]);

    await greeting.clickChoice();
    expect(greeting.box()).toBe(CHOICE);

    await greeting.resolveModel();
    await passTime(10_000);
    expect(greeting.sent()).toEqual([CHOICE]);
    greeting.unmount();
  });

  it("a choice whose rename answers after the person sent their own message is not sent", async () => {
    const modules = await loadModules();
    const greeting = await mountGreeting({
      modules,
      renameAnswer: "held",
      modelResolved: true,
    });

    await greeting.clickChoice();
    await greeting.emptyBox();
    await greeting.typeInBox("mine");
    expect(greeting.box()).toBe("mine");
    await greeting.pressSend();
    expect(greeting.sent()).toEqual(["mine"]);

    await greeting.answerRename();
    await passTime(10_000);
    expect(greeting.sent()).toEqual(["mine"]);
    greeting.unmount();
  });

  it("a choice is sent even when the rename never answers", async () => {
    const modules = await loadModules();
    const greeting = await mountGreeting({
      modules,
      renameAnswer: "never",
      modelResolved: true,
    });

    await greeting.clickChoice();
    await passTime(10_000);

    expect(greeting.renameRequests()).toHaveLength(1);
    expect(greeting.sent()).toEqual([CHOICE]);
    greeting.unmount();
  });

  it("a reload while the rename is out leaves the choice in the box, unsent, and clicking it again sends it once", async () => {
    const before = await mountGreeting({
      modules: await loadModules(),
      renameAnswer: "held",
      modelResolved: false,
    });
    await before.clickChoice();
    expect(before.sent()).toEqual([]);
    before.unmount();
    cleanup();

    const greeting = await mountGreeting({
      modules: await loadModules(),
      renameAnswer: "held",
      modelResolved: true,
    });
    expect(greeting.box()).toBe(CHOICE);
    expect(greeting.sent()).toEqual([]);

    await greeting.clickChoice();
    await greeting.answerHeldRenames();
    await passTime(10_000);
    expect(greeting.sent()).toEqual([CHOICE]);
    expect(
      greeting.boxHistory().filter((text) => countOf(text, CHOICE) > 1),
    ).toEqual([]);
    greeting.unmount();
  });
});
