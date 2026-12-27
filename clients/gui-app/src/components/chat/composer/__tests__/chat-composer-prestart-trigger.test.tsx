import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatPrestartRuntimeRequest } from "@traycer/protocol/host/agent/gui/prestart-runtime";

import { NO_PROVIDER_FALLBACK } from "@/components/chat/fallback/fallback-state";
import { KeptSurface } from "@/components/epic-tabs/__tests__/kept-surface-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import type { ChatAccessWait } from "@/stores/chats/chat-access-wait";
import type { OpeningChatDraft } from "@/lib/composer/opening-chat-draft";
import type {
  ChatBoxSandbox,
  RestingChatSandbox,
} from "@/lib/sandboxes/chat-sandbox-state";
import { ChatComposer } from "../chat-composer";

/**
 * The runtime pre-start trigger, through the REAL `ChatComposer` and a real
 * reactive toolbar store.
 *
 * `chat.prestartRuntime` fires on the person's input into the focused composer
 * when the draft was empty before it, and on a toolbar settings change made by
 * the person while the draft is non-empty. It never fires on focus alone, on a
 * restored draft, on settings the app applies, while a worktree is staged, or
 * against a host that does not serve the method.
 *
 * Stand-ins, all unrelated to the trigger: the host/tab/epic/draft/gate hooks
 * and every child surface. The editor slot is replaced by a probe that hands
 * the test the `onUserInput` the composer gave it; the prestart mutation is
 * replaced by a spy on `mutate`.
 */

const captured = vi.hoisted(() => ({
  /** What the resting sandbox's gate refuses the chat's send with. */
  agentNotice: null as {
    readonly kind: "refused";
    readonly message: string;
    readonly action: {
      readonly label: string;
      readonly onAction: () => void;
    } | null;
  } | null,
  /** The pack gate's hint; the pack gate's wait outranks the refusal. */
  packHint: null as string | null,
  onUserInput: null as ((wasEmpty: boolean) => void) | null,
  /** The editor's report of any change, and of one the person made. */
  onDocumentChange: null as
    | ((content: JsonContent, selection: { from: number; to: number }) => void)
    | null,
  onAuthoredDocumentChange: null as (() => void) | null,
  onStartSandbox: vi.fn<(cause: "send" | "use") => void>(),
  mutate: vi.fn<(request: ChatPrestartRuntimeRequest) => void>(),
  support: true as boolean | null,
  paneFocused: true,
  draftHasText: false,
  stagedWorktree: false,
  /** The sandbox this chat's next message wakes, while it rests. */
  resting: null as ChatBoxSandbox | null,
  /** Whether the chat's host still asks if the reader may open it. */
  awaitsAccess: undefined as ChatAccessWait | undefined,
  toolbarStore: null as {
    readonly setState: (next: { readonly pickDownloading: boolean }) => void;
    readonly getState: () => {
      readonly setSelection: (next: {
        readonly harnessId: "claude";
        readonly modelSlug: string;
        readonly profileId: string | null;
      }) => void;
      readonly applySeed: (
        seedKey: string,
        values: {
          readonly permission: "supervised";
          readonly selection: {
            readonly harnessId: "claude";
            readonly modelSlug: string;
            readonly profileId: string | null;
          };
          readonly reasoning: string;
          readonly serviceTier: string;
          readonly ultracode: boolean;
        },
      ) => void;
    };
  } | null,
}));

// A resting sandbox's chat refuses a send at this gate; the hook's own read is
// covered by `chat-composer-resting-sandbox.test.tsx`.
vi.mock("@/hooks/sandboxes/use-sandbox-agent-gate", () => ({
  useRestingSandboxAgentGate: (input: { readonly resting: boolean }) => {
    const notice = input.resting ? captured.agentNotice : null;
    return {
      blocked: notice !== null,
      hint: notice === null ? null : notice.message,
      notice,
    };
  },
}));
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", () => ({
  useSandboxHostListed: () => false,
  useSandboxRow: () => undefined,
}));

vi.mock("@/hooks/chats/use-chat-prestart-runtime", () => ({
  useChatPrestartRuntime: () => ({ mutate: captured.mutate }),
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostMethodSupport: () => captured.support,
  useHostSupportsMethod: () => false,
  useHostMethodSchemaVersion: (_hostId: string | null, method: string) =>
    method === "epic.updateChatRunSettings" ? { major: 1, minor: 3 } : null,
}));
vi.mock("@/stores/worktree/worktree-intent-staging-store", async (original) => {
  const actual =
    await original<
      typeof import("@/stores/worktree/worktree-intent-staging-store")
    >();
  return {
    ...actual,
    readStagedWorktreeIntent: (
      ...args: Parameters<typeof actual.readStagedWorktreeIntent>
    ) =>
      captured.stagedWorktree
        ? { kind: "new" as const }
        : actual.readStagedWorktreeIntent(...args),
  };
});
vi.mock("../picker/use-composer-picker-items", () => ({
  useComposerPickerItems: () => undefined,
}));

vi.mock("@/components/home/hooks/use-composer-toolbar-store", () => ({
  useComposerToolbarStore: () => captured.toolbarStore,
}));

async function createToolbarStore(modelSlug: string) {
  const { createComposerToolbarStore } =
    await import("@/stores/composer/composer-toolbar-store");
  return createComposerToolbarStore({
    purpose: "run",
    reasoningFallback: "model-default",
    seedKey: "default",
    values: {
      ultracode: false,
      permission: "supervised",
      selection: {
        harnessId: "claude",
        modelSlug,
        profileId: "profile-a",
      },
      reasoning: "medium",
      serviceTier: "",
    },
    onSettingsChange: null,
    chatLineCarriesAutoMode: null,
    ultracodeCarried: false,
    hostId: null,
  });
}

vi.mock("@/lib/layout-overrides", () => ({
  useReadingWidthStyle: () => ({ className: "", maxWidth: "100%" }),
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({ fileDrops: {} }),
  useRunnerHostOrNull: () => null,
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => ({}),
}));
vi.mock(
  import("@/components/epic-canvas/hooks/use-tab-host-id"),
  async (importOriginal) => ({
    ...(await importOriginal()),
    useTabHostId: () => "host-1",
  }),
);
vi.mock("@/hooks/composer/use-workspace-mention-roots", () => ({
  useWorkspaceMentionRoots: () => ["/repo"],
}));
vi.mock("@/lib/attachments/use-attachment-blob-src", () => ({}));
vi.mock(
  "@/components/epic-tabs/pane-visibility-context",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/epic-tabs/pane-visibility-context")
    >()),
    useHeldPaneFocused: () => captured.paneFocused,
  }),
);
vi.mock("@/components/epic-canvas/canvas/tab-body-selected-context", () => ({
  useTabBodySelected: () => true,
}));
vi.mock("@/hooks/use-epic-store", () => ({
  useMaybeEpicStore: () => null,
}));
vi.mock("@/lib/epic-selectors", () => ({
  useRegisteredEpicTitle: () => null,
}));
vi.mock("@/lib/composer/workspace-composer-availability", () => ({
  workspaceComposerCanStart: () => true,
}));
vi.mock("../use-chat-composer-draft", () => ({
  useChatComposerDraft: () => ({
    heardClear: 0,
    initialContent: null,
    initialSelection: null,
    draftHasText: captured.draftHasText,
    draftHasImages: false,
    draftHasFiles: false,
    draftHasPendingFile: false,
    handleDocumentChange: () => undefined,
    handleSelectionChange: () => undefined,
  }),
}));
vi.mock("@/hooks/drafts/use-chat-composer-draft-authority", () => ({
  useChatComposerDraftAuthority: () => ({ noteEdit: () => undefined }),
}));
vi.mock("@/hooks/composer/use-composer-dictation", () => ({
  useComposerDictation: () => ({
    dictationControl: null,
    dictationPreparing: false,
  }),
}));
vi.mock("@/hooks/composer/use-composer-paste", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/composer/use-composer-paste")
  >()),
  isAttachmentIngestPending: () => false,
  useComposerHashPaste: () => ({
    onPaste: () => undefined,
    onDrop: () => undefined,
    onDragOver: () => undefined,
    onDragEnter: () => undefined,
    onDragLeave: () => undefined,
    attachImageFiles: () => undefined,
    attachFiles: () => undefined,
    resumeFileUpload: null,
    dragOverlayVariant: null,
    isIngestingImages: false,
    isResolvingFilePaths: false,
    isAttachingFiles: false,
    runPendingImageJob: () => undefined,
  }),
}));
vi.mock("@/hooks/composer/use-composer-pending-image-ingest", () => ({
  useComposerPendingImageIngest: () => ({
    ingestPastedComposerImages: () => undefined,
    reingestPendingImages: () => undefined,
    noteContentImages: () => undefined,
  }),
}));
vi.mock("../use-composer-reingest-on-replacement", () => ({
  useComposerReingestOnReplacement: () => undefined,
}));
vi.mock("../use-provider-reauth-gate", () => ({
  useProviderReauthGate: () => ({
    signedOut: false,
    providerId: null,
    reason: null,
    state: null,
    profileId: null,
    profileLabel: null,
  }),
}));
vi.mock("../use-profile-eligibility-gate", () => ({
  useProfileEligibilityGate: () => ({
    disabled: false,
    profileLabel: null,
    enablePending: false,
    enableProfile: () => undefined,
  }),
}));
vi.mock("@/hooks/providers/use-provider-pack-gate", () => ({
  useProviderPackGateForClient: () => ({
    blocked: captured.packHint !== null,
    hint: captured.packHint,
    preparing: null,
  }),
}));
vi.mock("../use-profile-rate-limit-switch-prompt", () => ({
  useProfileRateLimitSwitchPrompt: () => ({
    kind: "hidden",
    dismiss: () => undefined,
  }),
}));
vi.mock(
  "@/components/chat/fallback/use-settled-routing-card-offers-switch",
  () => ({
    useComposerRateLimitAdvisory: () => null,
  }),
);
vi.mock("@/hooks/providers/use-refresh-providers-list-on-turn", () => ({
  useRefreshProvidersListOnTurn: () => undefined,
}));
vi.mock("../use-task-profile-rate-limit-switch", () => ({
  useTaskProfileRateLimitSwitch: () => ({
    affectedChatCount: 0,
    switchOtherTaskChats: () => undefined,
  }),
}));
vi.mock("../use-chat-composer-submit", async () => {
  const { IDLE_HANDOVER } =
    await import("./chat-composer-submit-mock-fixtures");
  return {
    useChatComposerSubmit: () => ({
      handover: IDLE_HANDOVER,
      submitDraft: () => undefined,
      steerConflict: {
        open: false,
        onOpenChange: () => undefined,
        onRestart: () => undefined,
        changed: null,
      },
      annotationPreparationPending: false,
    }),
  };
});

vi.mock("@/components/chat/fallback/chat-composer-fallback-banners", () => ({
  ChatComposerFallbackBanners: () => null,
}));
vi.mock("../chat-composer-banner-portal", () => ({
  ChatComposerBannerPortal: () => null,
}));
vi.mock("../profile-rate-limit-switch-banner", () => ({
  ProfileRateLimitSwitchBanner: () => null,
}));
vi.mock("../profile-disabled-banner", () => ({
  ProfileDisabledBanner: () => null,
}));
vi.mock("../provider-reauth-banner", () => ({
  ProviderReauthBanner: () => null,
}));
vi.mock("@/components/onboarding/first-task-guide", () => ({
  FirstTaskChatGuide: () => null,
}));
vi.mock("../composer-attachment-drop-zone", () => ({
  ComposerAttachmentDropZone: (props: { readonly children: ReactNode }) =>
    props.children,
}));
vi.mock("@/components/home/composer/composer-shell", () => ({
  ComposerShell: (props: { readonly editor: ReactNode }) => props.editor,
}));
vi.mock("@/components/home/composer/composer-workspace-mode-row", () => ({
  ComposerWorkspaceRow: () => null,
}));
vi.mock("../chat-composer-attachments-strip", () => ({
  ChatComposerAttachmentsStrip: () => null,
}));
vi.mock("../chat-composer-editor-slot", () => ({
  ChatComposerEditorSlot: (props: {
    readonly onUserInput?: (wasEmpty: boolean) => void;
    readonly onDocumentChange: (
      content: JsonContent,
      selection: { from: number; to: number },
    ) => void;
    readonly onAuthoredDocumentChange?: () => void;
  }) => {
    captured.onUserInput = props.onUserInput ?? null;
    captured.onDocumentChange = props.onDocumentChange;
    captured.onAuthoredDocumentChange = props.onAuthoredDocumentChange ?? null;
    return null;
  },
}));
vi.mock("../chat-composer-toolbar-slot", () => ({
  ChatComposerToolbarSlot: () => null,
}));
vi.mock("@/components/chat/segments/steer-settings-conflict-dialog", () => ({
  SteerSettingsConflictDialog: () => null,
}));

beforeEach(async () => {
  captured.toolbarStore = await createToolbarStore("claude-sonnet");
  captured.mutate.mockClear();
  captured.onUserInput = null;
  captured.onDocumentChange = null;
  captured.onAuthoredDocumentChange = null;
  captured.onStartSandbox.mockClear();
  captured.support = true;
  captured.paneFocused = true;
  captured.draftHasText = false;
  captured.stagedWorktree = false;
  captured.resting = null;
  captured.awaitsAccess = undefined;
  captured.agentNotice = null;
  captured.packHint = null;
});

afterEach(() => {
  cleanup();
});

// The composer's file put is a mutation, so it needs a query client; one per
// test, kept across a test's rerenders.
let queryClient = new QueryClient();
beforeEach(() => {
  queryClient = new QueryClient();
});

function mountComposer() {
  return render(composerElement());
}

function composerElement() {
  return composerElementWith(undefined);
}

function composerElementWith(openingDraft: OpeningChatDraft | undefined) {
  return (
    <QueryClientProvider client={queryClient}>
      <ChatComposer
        taskId="chat-1"
        isActive
        sendDisabled={false}
        sendDisabledHint={null}
        sendDisabledNotice="toast"
        mentionRoots={["/repo"]}
        runWorkingDirectory={null}
        fallbackToGlobalMentionRoots={false}
        currentEpicId="epic-1"
        viewTabId={null}
        settingsSeed={null}
        fallbackSettingsSeed={null}
        providerFallback={NO_PROVIDER_FALLBACK}
        onSubmitMessage={null}
        onSideChat={null}
        onSettingsChange={null}
        activeTurnStatus={null}
        steerCapable={false}
        steerProtocolSupported={false}
        autoPermissionModeProtocolSupported={null}
        ultracodeProtocolSupported={false}
        supplyFiles={() => null}
        getDraftBlobBridgeSupported={() => false}
        getActiveTurnForSteer={() => null}
        editingQueueItemId={null}
        onCancelQueueEdit={null}
        hasPendingApprovals={false}
        stopDisabled={false}
        onStopTurn={null}
        workspaceControls={null}
        workspaceAvailability={{ status: "ready", disabledHint: null }}
        topSpacing="normal"
        topSlot={null}
        restingSandbox={captured.resting}
        awaitsAccess={captured.awaitsAccess}
        onStartSandbox={captured.onStartSandbox}
        openingDraft={openingDraft}
      />
    </QueryClientProvider>
  );
}

const RESTING: RestingChatSandbox = {
  kind: "resting",
  sandbox: sandboxSummaryFixture({
    id: "sbx-rest",
    hostId: "host-rest",
    state: "suspended",
    displayName: "e2e-sbx-rest",
  }),
  configuration: { kind: "personal" },
};

const TYPED: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }],
};

/** A change to the box's document that the app made. */
function appPlacesText(): void {
  act(() => {
    if (captured.onDocumentChange === null) throw new Error("no editor slot");
    captured.onDocumentChange(TYPED, { from: 3, to: 3 });
  });
}

/** A change the person made: the editor reports the document, then the edit. */
function personEdits(): void {
  appPlacesText();
  act(() => {
    if (captured.onAuthoredDocumentChange === null)
      throw new Error("no editor slot");
    captured.onAuthoredDocumentChange();
  });
}

function userInput(wasEmpty: boolean): void {
  act(() => {
    if (captured.onUserInput === null) throw new Error("no editor slot");
    captured.onUserInput(wasEmpty);
  });
}

function pickModel(modelSlug: string): void {
  act(() => {
    captured.toolbarStore?.getState().setSelection({
      harnessId: "claude",
      modelSlug,
      profileId: "profile-a",
    });
  });
}

describe("ChatComposer fires chat.prestartRuntime", () => {
  it("on the first input into an empty draft, with the toolbar's settings", () => {
    mountComposer();

    userInput(true);

    expect(captured.mutate).toHaveBeenCalledTimes(1);
    const request = captured.mutate.mock.calls[0][0];
    expect(request.epicId).toBe("epic-1");
    expect(request.chatId).toBe("chat-1");
    expect(request.settings.harnessId).toBe("claude");
    expect(request.settings.model).toBe("claude-sonnet");
  });

  it("not while the model catalog has not resolved a model: an empty slug never reaches the host", async () => {
    captured.toolbarStore = await createToolbarStore("");
    mountComposer();

    userInput(true);

    expect(captured.mutate).not.toHaveBeenCalled();
  });

  it("not on input into a draft that already had content", () => {
    mountComposer();

    userInput(false);

    expect(captured.mutate).not.toHaveBeenCalled();
  });

  it("not before any input: mounting with a restored draft or a focused composer fires nothing", () => {
    captured.draftHasText = true;

    mountComposer();

    expect(captured.mutate).not.toHaveBeenCalled();
  });

  it("not when the composer is not focused", () => {
    captured.paneFocused = false;
    mountComposer();

    userInput(true);

    expect(captured.mutate).not.toHaveBeenCalled();
  });

  it("not against a host that does not serve the method, nor before support is known", () => {
    captured.support = false;
    const view = mountComposer();
    userInput(true);
    view.unmount();
    captured.support = null;
    mountComposer();
    userInput(true);

    expect(captured.mutate).not.toHaveBeenCalled();
  });

  it("not while a worktree is staged for this chat", () => {
    captured.stagedWorktree = true;
    mountComposer();

    userInput(true);

    expect(captured.mutate).not.toHaveBeenCalled();
  });

  it("not for a resting sandbox's chat: the tab's host only serves its copy, and the turn runs on the sandbox", () => {
    captured.resting = RESTING;
    mountComposer();

    userInput(true);

    expect(captured.mutate).not.toHaveBeenCalled();
  });

  it("not while the picked agent downloads, then once when it has and the text is still there", () => {
    captured.toolbarStore?.setState({ pickDownloading: true });
    const view = mountComposer();

    userInput(true);
    captured.draftHasText = true;
    view.rerender(composerElement());
    expect(captured.mutate).not.toHaveBeenCalled();

    act(() => {
      captured.toolbarStore?.setState({ pickDownloading: false });
    });

    expect(captured.mutate).toHaveBeenCalledTimes(1);
  });

  it("not while its task is behind the screen, then once when the task returns", () => {
    captured.toolbarStore?.setState({ pickDownloading: true });
    const box = composerElement();
    const task = (visible: boolean): ReactNode => (
      <KeptSurface visible={visible} focused={visible}>
        {box}
      </KeptSurface>
    );
    const view = render(task(true));
    userInput(true);
    captured.draftHasText = true;

    view.rerender(task(false));
    act(() => {
      captured.toolbarStore?.setState({ pickDownloading: false });
    });
    expect(captured.mutate).not.toHaveBeenCalled();

    view.rerender(task(true));
    expect(captured.mutate).toHaveBeenCalledTimes(1);

    view.rerender(task(false));
    view.rerender(task(true));
    expect(captured.mutate).toHaveBeenCalledTimes(1);
  });

  it("not while the chat's host still asks whether it may be opened, then once for the text that is there", () => {
    captured.awaitsAccess = { onConfirmation: () => () => undefined };
    const view = mountComposer();

    userInput(true);
    captured.draftHasText = true;
    view.rerender(composerElement());
    pickModel("claude-opus");
    expect(captured.mutate).not.toHaveBeenCalled();

    captured.awaitsAccess = undefined;
    view.rerender(composerElement());
    view.rerender(composerElement());

    expect(captured.mutate).toHaveBeenCalledTimes(1);
  });

  it("on a toolbar settings change by the person while the draft is non-empty", () => {
    captured.draftHasText = true;
    mountComposer();

    pickModel("claude-opus");

    expect(captured.mutate).toHaveBeenCalledTimes(1);
    expect(captured.mutate.mock.calls[0][0].settings.model).toBe("claude-opus");
  });

  it("not on a toolbar settings change while the draft is empty", () => {
    mountComposer();

    pickModel("claude-opus");

    expect(captured.mutate).not.toHaveBeenCalled();
  });

  it("not on settings the app applies (a new seed), even with a non-empty draft", () => {
    captured.draftHasText = true;
    mountComposer();

    act(() => {
      captured.toolbarStore?.getState().applySeed("another-seed", {
        ultracode: false,
        permission: "supervised",
        selection: {
          harnessId: "claude",
          modelSlug: "claude-opus",
          profileId: "profile-a",
        },
        reasoning: "medium",
        serviceTier: "",
      });
    });

    expect(captured.mutate).not.toHaveBeenCalled();
  });

  it("a test after the model-picking tests still starts from the default model", () => {
    expect(captured.toolbarStore?.getState()).toBeDefined();
    mountComposer();

    userInput(true);

    expect(captured.mutate.mock.calls[0][0].settings.model).toBe(
      "claude-sonnet",
    );
  });
});

describe("ChatComposer on a resting sandbox's chat whose send is refused", () => {
  const SENTENCE = "Traycer Inference is off on this sandbox.";

  function refusal(message: string, onAction: () => void) {
    return {
      kind: "refused" as const,
      message,
      action: { label: "Choose a model", onAction },
    };
  }

  beforeEach(() => {
    captured.resting = {
      kind: "resting",
      sandbox: sandboxSummaryFixture({
        id: "sbx-rest",
        hostId: "host-rest",
        state: "suspended",
        displayName: "e2e-sbx-rest",
      }),
      configuration: { kind: "personal" },
    };
  });

  it("leaves the pack gate's wait to speak alone while an install is running", () => {
    captured.agentNotice = refusal(SENTENCE, vi.fn());
    captured.packHint = "Installing Codex…";
    mountComposer();

    expect(screen.queryByTestId("composer-host-notice")).toBeNull();
  });

  it("stays dismissed for the same refusal and comes back when the refusal changes", () => {
    captured.agentNotice = refusal(SENTENCE, vi.fn());
    const view = mountComposer();

    fireEvent.click(screen.getByTestId("composer-host-notice-dismiss"));
    expect(screen.queryByTestId("composer-host-notice")).toBeNull();

    view.rerender(composerElement());
    expect(screen.queryByTestId("composer-host-notice")).toBeNull();

    captured.agentNotice = {
      kind: "refused",
      message: "Traycer Inference is off on api-refactor.",
      action: null,
    };
    view.rerender(composerElement());
    expect(screen.getByTestId("composer-host-notice").textContent).toContain(
      "Traycer Inference is off on api-refactor.",
    );
  });
});

describe("ChatComposer starts the sleeping sandbox under it", () => {
  it("for an edit of the person's, not for text the app puts in the box, nor for focus", () => {
    captured.resting = RESTING;
    mountComposer();

    appPlacesText();
    expect(captured.onStartSandbox).not.toHaveBeenCalled();

    personEdits();
    expect(captured.onStartSandbox.mock.calls).toEqual([["use"]]);
  });

  it("for the first edit of a restored draft", () => {
    captured.resting = RESTING;
    render(
      composerElementWith({
        mayEdit: () => true,
        unsent: {
          start: TYPED,
          startSelection: null,
          hold: () => undefined,
          holdSelection: () => undefined,
          placeholder: null,
          sendOnly: false,
        },
      }),
    );

    personEdits();

    expect(captured.onStartSandbox.mock.calls).toEqual([["use"]]);
  });

  it.each<readonly [string, ChatBoxSandbox | null]>([
    ["an awake sandbox's chat, or a computer's", null],
    [
      "a chat whose sandbox is on its way",
      {
        kind: "waiting",
        sandbox: { ...RESTING.sandbox, state: "resuming" },
        configuration: RESTING.configuration,
        until: "awake",
      },
    ],
  ])("starts nothing for an edit in %s", (_name, sandbox) => {
    captured.resting = sandbox;
    mountComposer();

    personEdits();

    expect(captured.onStartSandbox).not.toHaveBeenCalled();
  });

  it("warms the chat once the sandbox it was typed over is up, once", () => {
    captured.resting = RESTING;
    const view = mountComposer();
    userInput(true);
    captured.draftHasText = true;
    view.rerender(composerElement());
    expect(captured.mutate).not.toHaveBeenCalled();

    captured.resting = null;
    view.rerender(composerElement());
    view.rerender(composerElement());

    expect(captured.mutate).toHaveBeenCalledTimes(1);
  });
});
