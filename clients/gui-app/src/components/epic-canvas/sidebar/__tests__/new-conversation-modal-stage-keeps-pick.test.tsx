import {
  clearPrestartHosts,
  installPrestartHost,
} from "@/lib/epics/__tests__/new-chat-prestart-host-mocks";
import { FakePrestartClient } from "@/lib/epics/__tests__/new-chat-prestart-fixtures";
import { useRef, useState, type ReactNode } from "react";
import type { ModelOption } from "@/components/home/data/landing-options";
import userEvent from "@testing-library/user-event";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
  type RenderResult,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { DraftDocument } from "@traycer/protocol/host";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { chatRunSettingsSchemaPreUltracode } from "@traycer/protocol/persistence/epic/foundation";

import type { ComposerBodyProps } from "@/components/home/composer/composer-body";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import type { SandboxStagingSurface } from "@/components/composer/use-sandbox-staging";
import { createComposerEditorIncarnation } from "@/lib/composer/composer-editor-incarnation";
import type { ComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";
import { withPool } from "@/hooks/account-settings/__tests__/account-settings-surface";
import { useAccountLastPickStore } from "@/stores/composer/account-last-pick-store";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";

// What the host can run: the person's Codex pick is not among it, so Claude
// is shown.
const host = vi.hoisted(() => ({
  harnesses: {
    harnesses: [
      { id: "claude", available: true },
      { id: "codex", available: false },
    ],
  },
  toolbar: null as ComposerToolbarStore | null,
  authored: undefined as ComposerBodyProps["onAuthoredDocumentChange"],
  bodySubmit: null as (() => void) | null,
  installEditor: null as (() => void) | null,
  sandboxStaging: null as SandboxStagingSurface | null,
  /** The sandbox's own Traycer list: `undefined` while it loads. */
  cloudModels: undefined as ReadonlyArray<string> | undefined,
  /** The host's Traycer list, by slug and chip label. */
  traycerHostModels: [{ slug: "traycer-default", label: "traycer-default" }],
  accountSpecificModels: false,
  workModelsLimited: false,
  /** The computer the dialog is on. */
  placementHostId: "host-a",
  /** The task's bots. */
  chats: {
    byId: {},
    allIds: [] as string[],
  },
  createChat: vi.fn((_input: unknown): Promise<unknown> => Promise.resolve({})),
  providers: undefined as
    | ReadonlyArray<{
        readonly providerId: string;
        readonly enabled?: boolean;
        readonly authPending?: boolean;
        readonly auth: { readonly status: string };
        readonly profiles: readonly {
          readonly profileId: string;
          readonly kind: string;
          readonly enabled: boolean;
          readonly label?: string;
          readonly auth: { readonly status: string };
        }[];
      }>
    | undefined,
  providersFetchStatus: "idle" as "idle" | "fetching" | "error",
}));

function modelOption(harnessId: GuiHarnessId, slug: string): ModelOption {
  return {
    harnessId,
    slug,
    label: slug,
    description: null,
    contextWindow: null,
    maxOutputTokens: null,
    defaultReasoningEffort: null,
    supportedReasoningEfforts: [
      { id: "low", label: "Low", description: null },
      { id: "high", label: "High", description: null },
    ],
    defaultServiceTier: null,
    supportedServiceTiers: [],
    metadata: {},
  };
}

// Stable references: a fresh list per render would push a new catalog on
// every render.
const CLAUDE_MODELS = { models: [modelOption("claude", "sonnet-5.5")] };
const WORK_MODELS = {
  models: [
    {
      ...modelOption("claude", "opus-4.8"),
      supportedServiceTiers: [
        { id: "standard", label: "Standard", description: null },
        { id: "fast", label: "Fast", description: null },
      ],
      defaultServiceTier: "standard",
    },
  ],
};
const LIMITED_MODELS = {
  models: [
    {
      ...modelOption("claude", "sonnet-5.5"),
      defaultReasoningEffort: "low",
      supportedReasoningEfforts: [
        { id: "low", label: "Low", description: null },
      ],
    },
  ],
};
const CODEX_MODELS = { models: [modelOption("codex", "gpt-6-astra")] };

// Stable per answer: a fresh array per render would push a new catalog on
// every render.
let hostListCache: {
  readonly from: typeof host.traycerHostModels;
  readonly list: {
    readonly models: ReadonlyArray<ModelOption>;
  };
} | null = null;
const traycerHostList = () => {
  if (hostListCache?.from !== host.traycerHostModels)
    hostListCache = {
      from: host.traycerHostModels,
      list: {
        models: host.traycerHostModels.map((m) => ({
          ...modelOption("traycer", m.slug),
          label: m.label,
        })),
      },
    };
  return hostListCache.list;
};
let cloudCache: {
  readonly from: ReadonlyArray<string>;
  readonly options: ReadonlyArray<ModelOption>;
} | null = null;
function cloudModelOptions() {
  const slugs = host.cloudModels;
  if (slugs === undefined) return undefined;
  if (cloudCache?.from !== slugs)
    cloudCache = {
      from: slugs,
      options: slugs.map((slug) => modelOption("traycer", slug)),
    };
  return cloudCache.options;
}

vi.mock(
  "@/hooks/sandboxes/use-task-sandbox-placement",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/sandboxes/use-task-sandbox-placement")
    >()),
    useTaskSandboxHost: () => null,
  }),
);

// The start pick runs for real. These are the reads it makes from the account
// and the computer, none of which holds anything here.
vi.mock("@/hooks/sandboxes/use-on-team-sandbox", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useSandboxHostPayer: () => undefined,
}));
vi.mock(
  "@/hooks/environment/use-addressed-environment",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    usePersonalEnvironment: () => ({ environmentId: null, resolved: false }),
  }),
);
vi.mock(
  "@/hooks/environment/use-provider-environment-items",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    useEnvironmentItemsByIdQuery: () => ({
      data: undefined,
      isFetching: false,
    }),
  }),
);
vi.mock(
  "@/components/settings/hosts/tabs/host-provider-standing",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    useHostProviderExistingAuth: () => ({
      fetchingFor: () => false,
      hasExistingAuth: () => false,
    }),
  }),
);
vi.mock("@/hooks/harnesses/use-gui-harness-catalog", () => ({
  useGuiHarnessesQueryForClient: () => ({ data: host.harnesses }),
  useGuiHarnessModelsQueryForClient: (
    _client: unknown,
    harnessId: string,
    _directory: unknown,
    activity: { profileId: string | null },
  ) => {
    if (harnessId === "claude") {
      if (!host.accountSpecificModels) return { data: CLAUDE_MODELS };
      return {
        data:
          activity.profileId === "profile-work" && !host.workModelsLimited
            ? WORK_MODELS
            : LIMITED_MODELS,
      };
    }
    return { data: harnessId === "traycer" ? traycerHostList() : CODEX_MODELS };
  },
}));
vi.mock("@/hooks/sandboxes/use-sandbox-traycer-models-query", () => ({
  // The query's own shape: a read that has not answered is pending.
  useSandboxTraycerModels: () => {
    const data = cloudModelOptions();
    return {
      data,
      isPending: data === undefined,
      isFetching: false,
      fetchStatus: "idle" as const,
      isError: false,
    };
  },
}));
vi.mock("@/hooks/sandboxes/use-sandbox-catalogue-query", () => ({
  useSandboxCatalogue: () => ({
    data: { providers: [] },
    isFetching: false,
    isError: false,
    refetch: vi.fn(),
  }),
}));
vi.mock("@/hooks/auth/use-auth-user-query", () => ({
  useAuthUser: () => ({
    data: null,
    refetch: () => Promise.resolve({ data: null, isError: false }),
  }),
}));
vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => vi.fn() }));
vi.mock("@/hooks/command-palette/use-register-composer-controls", () => ({
  useRegisterFocusedComposerControls: () => undefined,
}));
vi.mock("@/hooks/providers/use-resolved-seeded-profile-id", () => ({
  useResolvedSeededProfileId: (_harnessId: string, profileId: string | null) =>
    profileId,
}));
vi.mock("@/hooks/providers/use-providers-list-query", () => {
  const result = () => {
    const status = host.providersFetchStatus;
    const isError = status === "error";
    const hasData = host.providers !== undefined;
    return {
      status: isError ? "error" : "success",
      isStale: false,
      data: hasData ? { providers: host.providers } : undefined,
      isError,
      isPending: false,
      isSuccess: !isError,
      isFetching: status === "fetching",
      fetchStatus:
        status === "fetching" ? ("fetching" as const) : ("idle" as const),
    };
  };
  return {
    useProvidersList: result,
    useProvidersListForClient: result,
  };
});

// The editor and toolbar chrome are held by their own suites; the body hands
// back the real toolbar store the modal built.
vi.mock("@/components/home/composer/composer-body", () => ({
  ComposerBody: (props: ComposerBodyProps) => {
    host.toolbar = props.toolbarStore;
    host.authored = props.onAuthoredDocumentChange;
    host.bodySubmit = props.onSubmit;
    host.installEditor = () => {
      props.editorRef.current = editorHandle();
    };
    return (
      <>
        <button
          type="button"
          disabled={!props.canSubmit}
          onClick={props.onSubmit}
        >
          Send
        </button>
        {props.workspaceControls}
        {props.topBanner}
      </>
    );
  },
}));

const stubHostClient = {
  getActiveHostId: () => host.placementHostId,
  getRequestContext: () => null,
  getRequestContextUserId: () => null,
};
vi.mock("@/hooks/host/use-composer-placement", () => ({
  useEpicConversationPlacement: () => {
    const target = {
      resolvedHostId: host.placementHostId,
      client: stubHostClient,
      hostLabel: "Studio Mac",
      isPinned: false,
      namedHostDead: false,
    };
    return {
      pin: {
        selection: null,
        honoredSelection: null,
        setSelection: () => undefined,
        resolvedHostId: host.placementHostId,
        isPinned: false,
        latchOnFirstUse: () => undefined,
      },
      target,
      submitTarget: target,
      hostLabelFor: () => "Studio Mac",
      followsEffective: true,
      nothingCanTake: false,
      ownerPending: false,
      thisComputerAllowed: true,
    };
  },
}));
vi.mock("@/components/composer/use-staged-sandbox-send", () => ({
  useStagedSandboxSend: () => ({
    intercept: () => false,
    preparation: null,
    line: null,
  }),
  useStagedSandboxHandoff: () => undefined,
}));
vi.mock("@/hooks/composer/use-composer-mirror-line", () => ({
  useComposerMirrorLine: () => ({ notice: null, markSeen: () => undefined }),
}));
vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => "host-session",
}));
vi.mock("@/hooks/epic/use-epic-chat-mutations", () => ({
  useEpicCreateChatForHostClient: () => ({
    isPending: false,
    mutateAsync: host.createChat,
  }),
}));
vi.mock("@/lib/composer/repointed-staging-toast", () => ({
  toastRepointedStagingReset: () => undefined,
}));
vi.mock("@/lib/epic-selectors", () => ({
  useEpicPermissionRole: () => "owner",
  useEpicConnectionStatus: () => "open",
  useEpicNodeOwnerKind: () => "chat",
  useEpicTitle: () => "Epic",
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => stubHostClient,
}));
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostClient: () => stubHostClient,
}));
vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({ data: [] }),
}));
vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { hostOptionsFixture, hostScopeOptionFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  const options = hostOptionsFixture({
    hosts: [
      hostScopeOptionFixture({
        hostId: "host-a",
        name: "Laptop",
        isLocalMachine: false,
      }),
    ],
  });
  return { useHostOptions: () => options };
});
vi.mock(
  "@/hooks/worktree/use-latest-conversation-workspace-seed",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/worktree/use-latest-conversation-workspace-seed")
    >()),
    useLatestConversationWorkspaceSeed: () => ({ seed: null, pending: false }),
  }),
);
vi.mock("@/hooks/worktree/use-owner-workspace-inheritance-seed", () => ({
  useOwnerWorkspaceInheritanceSeed: () => ({ seed: null }),
}));
vi.mock("@/hooks/use-epic-store", () => ({
  useEpicStore: (
    select: (state: { readonly chats: typeof host.chats }) => unknown,
  ) => select({ chats: host.chats }),
  useMaybeEpicStore: (_selector: unknown, fallback: unknown) => fallback,
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => null,
  useRunnerHost: () => ({
    fileDrops: {
      resolveDroppedFilePaths: () => Promise.resolve([]),
      copyDroppedFilePaths: (paths: readonly string[]) =>
        Promise.resolve(paths),
    },
  }),
}));
vi.mock("@/hooks/composer/use-composer-paste", async () => {
  const actual = await vi.importActual<
    typeof import("@/hooks/composer/use-composer-paste")
  >("@/hooks/composer/use-composer-paste");
  const stubPasteResult = () => ({
    onPaste: vi.fn(),
    onDrop: vi.fn(),
    onDragOver: vi.fn(),
    onDragEnter: vi.fn(),
    onDragLeave: vi.fn(),
    attachImageFiles: vi.fn(),
    runPendingImageJob: vi.fn(),
    isDraggingFiles: false,
    dragOverlayVariant: null,
    isIngestingImages: false,
    isResolvingFilePaths: false,
  });
  return {
    ...actual,
    useComposerHashPaste: stubPasteResult,
  };
});
vi.mock("@/hooks/workspace/use-resolved-workspace-folders-query", () => ({
  useResolvedWorkspaceFolders: () => ({ folders: [], isLoading: false }),
}));
vi.mock("@/lib/composer/workspace-composer-availability", () => ({
  deriveFolderlessAllowedWorkspaceAvailability: () => ({ disabledHint: null }),
  workspaceComposerCanStart: () => true,
}));
vi.mock("@/components/chat/composer/picker/use-composer-picker-items", () => ({
  useComposerPickerItems: () => undefined,
}));
vi.mock("@/hooks/providers/use-provider-pack-gate", () => ({
  useProviderPackGateForClient: () => ({
    blocked: false,
    hint: null,
    preparing: null,
  }),
}));
vi.mock("@/hooks/composer/use-composer-dictation", () => ({
  useComposerDictation: () => ({
    dictationControl: null,
    dictationPreparing: null,
  }),
}));
vi.mock("@/hooks/composer/use-workspace-mention-roots", () => ({
  mentionRootsFromWorktreeIntent: () => [],
  useWorkspaceMentionRoots: () => [],
}));
vi.mock(
  "@/components/home/host-workspace-selector/host-workspace-selector",
  () => ({
    ActiveHostWorkspaceControls: (props: {
      readonly sandboxStaging: SandboxStagingSurface | null;
    }) => {
      host.sandboxStaging = props.sandboxStaging;
      return null;
    },
  }),
);
vi.mock("@/lib/attachments/use-attachment-blob-src", () => ({
  useEpicImageFetcher: () => vi.fn(),
}));
vi.mock("@/stores/epics/canvas/store", () => ({
  useEpicCanvasStore: {
    getState: () => ({
      markChatTitlePending: vi.fn(),
      clearChatTitlePending: vi.fn(),
    }),
  },
}));
vi.mock("@/stores/epics/initial-chat-handoff-store", () => ({
  // Saved, as the web always answers when the write does not throw.
  registerInitialChatHandoff: () => true,
  useInitialChatHandoffStore: {
    getState: () => ({
      register: vi.fn(),
      markInitialTurnStarted: vi.fn(),
      markFailedByAction: vi.fn(),
    }),
  },
}));

import { SurfacePresentationBoundary } from "@/components/layout/surface-presentation-boundary";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { createAppQueryClient } from "@/lib/query-client";
import { NewConversationModalBody } from "../new-conversation-modal";
import { NewConversationTransientContext } from "../new-conversation-transient-context";
import { pickedRunSettings } from "@/lib/sandboxes/pending-sandbox-send";
import {
  chipModelName,
  createComposerToolbarStore,
} from "@/stores/composer/composer-toolbar-store";
import { commitProfileSelection } from "@/stores/composer/commit-selection";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  applyNewChatHostDocument,
  newChatDraftRememberSynced,
  useNewConversationModalStore,
} from "@/stores/epics/new-conversation-modal-store";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import {
  useStagedSandboxStore,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import { newConversationSurfaceKey } from "@/stores/host/surface-host-selection-store";

const EPIC_ID = "epic-1";
const SURFACE = newConversationSurfaceKey(EPIC_ID);

// The person's own pick, as their last run left it.
const PICK: ChatRunSettings = {
  ultracode: false,
  harnessId: "codex",
  model: "gpt-6-astra",
  permissionMode: "supervised",
  reasoningEffort: "low",
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

const NEW_STAGE: StagedSandboxTarget = {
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
};

const DIRTY_CONTENT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "dirty" }] }],
};

function Harness() {
  const [transient] = useState(() => ({
    pickerStore: createComposerPickerStore(),
  }));
  const dismissPickerRef = useRef<(() => boolean) | null>(null);
  return (
    <SurfacePresentationBoundary visible focused>
      <Dialog open>
        <DialogContent>
          <NewConversationTransientContext.Provider value={transient}>
            <NewConversationModalBody
              epicId={EPIC_ID}
              tabId="tab-1"
              placement={null}
              parentId={null}
              hostId={null}
              dismissPickerRef={dismissPickerRef}
              inTile={false}
              onSubmitted={vi.fn()}
            />
          </NewConversationTransientContext.Provider>
        </DialogContent>
      </Dialog>
    </SurfacePresentationBoundary>
  );
}

function QueryWrapper({ children }: { readonly children: ReactNode }) {
  const [client] = useState(() => createAppQueryClient());
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

function renderModal(): RenderResult {
  return render(<Harness />, { wrapper: QueryWrapper });
}

function editorHandle(): ComposerPromptEditorHandle {
  const editorIncarnation = createComposerEditorIncarnation();
  return {
    isReady: () => true,
    getEditorIncarnation: () => editorIncarnation,
    hasFocus: () => false,
    focus: () => undefined,
    focusAtEnd: () => undefined,
    getJSON: () => DIRTY_CONTENT,
    isEmpty: () => false,
    clear: () => undefined,
    setContent: () => undefined,
    syncContent: () => undefined,
    projectHostDraft: () => true,
    resetContent: () => undefined,
    insertFileAttachment: () => false,
    settleFileAttachment: () => false,
    insertImageAttachments: () => undefined,
    insertMentionAttachment: () => false,
    beginPathInsertion: () => null,
    rewriteImageAttachmentHashById: () => false,
    removeImageAttachmentById: () => undefined,
    changeAttachments: () => undefined,
    insertDictatedText: () => undefined,
    insertPlainText: () => undefined,
    draftGeneration: () => 0,
    dismissActiveSuggestion: () => false,
  };
}

function toolbar(): ComposerToolbarStore {
  if (host.toolbar === null) throw new Error("the modal did not mount");
  return host.toolbar;
}

function draftSettings(): ChatRunSettings | null | undefined {
  return useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID]
    ?.settings;
}

beforeEach(() => {
  localStorage.clear();
  host.toolbar = null;
  host.authored = undefined;
  host.bodySubmit = null;
  host.installEditor = null;
  host.sandboxStaging = null;
  host.cloudModels = undefined;
  host.harnesses = {
    harnesses: [
      { id: "claude", available: true },
      { id: "codex", available: false },
    ],
  };
  host.traycerHostModels = [
    { slug: "traycer-default", label: "traycer-default" },
  ];
  host.accountSpecificModels = false;
  host.workModelsLimited = false;
  host.placementHostId = "host-a";
  host.chats = { byId: {}, allIds: [] };
  host.createChat.mockReset();
  host.providers = [];
  host.providersFetchStatus = "idle";
  useStagedSandboxStore.setState({ bySurface: {} });
  usePendingSandboxSendStore.setState({ sends: {} });
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-a", username: "user-a" },
    profile: {
      userId: "user-a",
      userName: "user-a",
      email: "user-a@example.com",
    },
  });
  useComposerHarnessMemoryStore.getState().resetForTests();
  useNewConversationModalStore.getState().resetForTests();
  useNewConversationModalStore.getState().setContent(EPIC_ID, DIRTY_CONTENT);
  useNewConversationModalStore.getState().setSettings(EPIC_ID, PICK);
});

afterEach(() => {
  cleanup();
  clearPrestartHosts();
  useAuthStore.setState({
    status: "signed-out",
    contextMetadata: null,
    profile: null,
  });
  useNewConversationModalStore.getState().resetForTests();
});

describe("a new-conversation modal whose computer remembers no agent", () => {
  it("starts on the account's last pick", async ({ onTestFinished }) => {
    useNewConversationModalStore.getState().resetForTests();
    useNewConversationModalStore.getState().setContent(EPIC_ID, DIRTY_CONTENT);
    onTestFinished(() => useAccountLastPickStore.setState({ pick: null }));
    useAccountLastPickStore.setState({
      pick: {
        harnessId: "claude",
        model: "sonnet-5.5",
        reasoningEffort: null,
        serviceTier: null,
      },
    });
    host.harnesses = {
      harnesses: [
        { id: "claude", available: true },
        { id: "codex", available: true },
      ],
    };
    renderModal();

    await waitFor(() =>
      expect(toolbar().getState().selection.harnessId).toBe("claude"),
    );
  });
});

describe("a new-conversation modal with a sandbox staged", () => {
  it("waits for an uncached source account before capturing a staged send", async () => {
    host.harnesses = {
      harnesses: [
        { id: "claude", available: true },
        { id: "codex", available: true },
      ],
    };
    host.cloudModels = ["gpt-6-astra"];
    host.providers = undefined;
    host.providersFetchStatus = "error";
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-a", username: "user-a" },
      profile: {
        userId: "user-a",
        userName: "user-a",
        email: "user-a@example.com",
      },
    });
    useNewConversationModalStore.getState().setSettings(EPIC_ID, {
      ...PICK,
      profileId: null,
    });
    useNewConversationModalStore
      .getState()
      .setAccountFollowsDefault(EPIC_ID, true);
    act(() => {
      useStagedSandboxStore.getState().stage(SURFACE, NEW_STAGE);
    });

    const view = renderModal();
    act(() => host.installEditor?.());
    const send = screen.getByRole<HTMLButtonElement>("button", {
      name: "Send",
    });
    expect(send.disabled).toBe(true);
    expect(host.createChat).not.toHaveBeenCalled();

    host.providers = codexListing();
    host.providersFetchStatus = "idle";
    view.rerender(<Harness />);
    await waitFor(() =>
      expect(toolbar().getState().selection.profileId).toBe("codex-one"),
    );
    await waitFor(() => expect(send.disabled).toBe(false));

    await userEvent.click(send);
    await waitFor(() => {
      const pending = Object.values(
        usePendingSandboxSendStore.getState().sends,
      ).at(0);
      expect(pending?.settings.profileId).toBe("codex-one");
    });
    expect(host.createChat).not.toHaveBeenCalled();
  });

  it("writes the kept pick to its draft and not to the harness memory, and shows it after a reload", async () => {
    const first = renderModal();
    await waitFor(() =>
      expect(toolbar().getState().selection.harnessId).toBe("claude"),
    );
    expect(draftSettings()?.harnessId).toBe("codex");

    act(() => {
      useStagedSandboxStore.getState().stage(SURFACE, NEW_STAGE);
    });

    await waitFor(() => expect(draftSettings()?.harnessId).toBe("claude"));
    expect(useComposerHarnessMemoryStore.getState().byHost).toEqual({});

    // The reload: a stage is in memory only, so the store starts empty and the
    // draft's give-back record restores it.
    first.unmount();
    host.toolbar = null;
    useStagedSandboxStore.setState({ bySurface: {} });
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-a", username: "user-a" },
    });
    useNewConversationModalStore.getState().setReturnedSandbox(EPIC_ID, {
      target: NEW_STAGE,
      clientRequestId: null,
    });
    renderModal();
    await waitFor(() =>
      expect(toolbar().getState().catalog.keepsUnavailablePick).toBe(true),
    );
    expect(toolbar().getState().selection.harnessId).toBe("claude");
    expect(pickedRunSettings(toolbar().getState()).harnessId).toBe("claude");
  });

  it("refuses a Traycer model the sandbox's list leaves out at Send, keeping the chip and draft and creating nothing", async () => {
    host.harnesses = {
      harnesses: [
        { id: "claude", available: true },
        { id: "codex", available: false },
        { id: "traycer", available: true },
      ],
    };
    host.traycerHostModels = [{ slug: "trc-a", label: "Traycer A" }];
    host.cloudModels = ["trc-s"];
    useNewConversationModalStore.getState().setSettings(EPIC_ID, {
      ...PICK,
      harnessId: "traycer",
      model: "trc-a",
      reasoningEffort: null,
    });
    renderModal();
    await waitFor(() =>
      expect(chipModelName(toolbar().getState())).toBe("Traycer A"),
    );
    act(() => {
      useStagedSandboxStore.getState().stage(SURFACE, NEW_STAGE);
    });
    await waitFor(() =>
      expect(toolbar().getState().catalog.keepsUnavailablePick).toBe(true),
    );
    // The stage never moves the chip off the model on screen.
    expect(chipModelName(toolbar().getState())).toBe("Traycer A");
    const draft = draftSettings();
    act(() => {
      host.installEditor?.();
    });

    act(() => {
      host.bodySubmit?.();
    });

    const notice = within(await screen.findByTestId("composer-host-notice"));
    expect(
      notice.getByText(
        "Traycer A doesn't run on this sandbox. Choose another Traycer model to run agents here.",
      ),
    ).toBeDefined();
    // The notice's icon-only dismiss button has no label; the actions do.
    expect(
      notice
        .getAllByRole("button")
        .map((b) => b.textContent)
        .filter((label) => label !== ""),
    ).toEqual(["Choose a model", "Open terminal instead", "Use Laptop"]);
    expect(host.createChat).not.toHaveBeenCalled();
    expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    expect(draftSettings()).toBe(draft);
    expect(chipModelName(toolbar().getState())).toBe("Traycer A");
    expect(pickedRunSettings(toolbar().getState()).model).toBe("trc-a");
  });
});

const EMPTY_TERMINAL_SEED: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "sonnet-5.5",
  permissionMode: "supervised",
  reasoningEffort: "low",
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

function claudeListing(profileIds: readonly string[]) {
  return [
    {
      providerId: "claude-code",
      auth: { status: "unauthenticated" },
      profiles: [
        {
          profileId: "ambient",
          kind: "ambient",
          enabled: true,
          auth: { status: "unauthenticated" },
        },
        ...profileIds.map((profileId) => ({
          profileId,
          kind: "managed",
          enabled: true,
          auth: { status: "authenticated" },
        })),
      ],
    },
  ];
}

function codexListing() {
  return [
    {
      providerId: "codex",
      auth: { status: "unauthenticated" },
      profiles: [
        {
          profileId: "terminal-login",
          kind: "ambient",
          enabled: true,
          label: "Terminal",
          auth: { status: "unauthenticated" },
        },
        ...["one", "two", "three", "four"].map((suffix) => ({
          profileId: `codex-${suffix}`,
          kind: "managed",
          enabled: true,
          label: `Codex ${suffix}`,
          auth: { status: "authenticated" },
        })),
      ],
    },
  ];
}

function payloadAt(root: unknown, path: readonly string[]): unknown {
  let current = root;
  for (const key of path) {
    if (
      typeof current !== "object" ||
      current === null ||
      Array.isArray(current)
    ) {
      throw new Error(`createChat payload is missing ${path.join(".")}`);
    }
    if (!Object.hasOwn(current, key)) {
      throw new Error(`createChat payload is missing ${path.join(".")}`);
    }
    current = Object.getOwnPropertyDescriptor(current, key)?.value;
  }
  return current;
}

function payloadProfileId(root: unknown, path: readonly string[]): string {
  const value = payloadAt(root, path);
  if (typeof value !== "string") {
    throw new Error(`createChat payload ${path.join(".")} is not a profile id`);
  }
  return value;
}

/** The mounted composer's target-host memory, with no cross-host pick. */
function rememberOnTarget(
  tier: "this host's" | "the legacy",
  profileId: string,
): void {
  if (tier === "the legacy") {
    useComposerHarnessMemoryStore.setState((state) => ({
      legacy: {
        ...state.legacy,
        lastProfileByHarness: { claude: profileId },
      },
    }));
    return;
  }
  const hostId = toolbar().getState().catalog.hostId;
  if (hostId === null) throw new Error("the modal has no target host");
  useComposerHarnessMemoryStore
    .getState()
    .recordProfileSelection(hostId, "claude", profileId);
}

/** A person's account pick made in another composer, on `hostId`. */
function pickProfileOnHost(hostId: string, profileId: string | null): void {
  const store = createComposerToolbarStore({
    purpose: "run",
    reasoningFallback: "model-default",
    seedKey: `pick-on-${hostId}`,
    values: {
      ultracode: false,
      permission: "supervised",
      selection: {
        harnessId: "claude",
        modelSlug: EMPTY_TERMINAL_SEED.model,
        profileId: null,
      },
      reasoning: "low",
      serviceTier: "",
    },
    onSettingsChange: null,
    chatLineCarriesAutoMode: null,
    ultracodeCarried: false,
    hostId,
  });
  commitProfileSelection(store, profileId);
}

describe("a new conversation following the default account", () => {
  beforeEach(() => {
    useNewConversationModalStore.getState().resetForTests();
    useComposerRunSettingsStore.getState().resetForTests();
    useComposerRunSettingsStore
      .getState()
      .setEpicRunSettings(EPIC_ID, "host-a", EMPTY_TERMINAL_SEED, 1);
    host.providers = claudeListing(["profile-work"]);
  });

  afterEach(() => {
    useComposerRunSettingsStore.getState().resetForTests();
    host.providers = [];
  });

  it("holds a new conversation until the first account check answers, including Enter", async () => {
    const client = new FakePrestartClient("new-conversation");
    installPrestartHost(host.placementHostId, client, { held: 0 });
    const [provider] = claudeListing(["profile-work"]);
    const auth = { status: "unknown" };
    host.providers = [
      {
        ...provider,
        auth,
        enabled: true,
        authPending: true,
        profiles: provider.profiles.map((profile) => ({ ...profile, auth })),
      },
    ];
    useNewConversationModalStore.getState().setContent(EPIC_ID, DIRTY_CONTENT);
    const view = renderModal();
    act(() => host.installEditor?.());
    const send = screen.getByRole<HTMLButtonElement>("button", {
      name: "Send",
    });
    expect(send.disabled).toBe(true);
    act(() => host.authored?.());
    expect(client.sessions).toHaveLength(0);
    act(() => host.bodySubmit?.());
    expect(host.createChat).not.toHaveBeenCalled();

    host.providers = [provider];
    view.rerender(<Harness />);
    await waitFor(() => expect(send.disabled).toBe(false));
    expect(
      client.sessions.map((session) => session.params.settings.profileId),
    ).toEqual(["profile-work"]);
    await userEvent.click(send);
    await waitFor(() => expect(host.createChat).toHaveBeenCalledTimes(1));
    expect(
      payloadAt(host.createChat.mock.calls[0]?.[0], [
        "initialMessage",
        "settings",
        "profileId",
      ]),
    ).toBe("profile-work");
  });

  const savedWork: ChatRunSettings = {
    ...EMPTY_TERMINAL_SEED,
    profileId: "profile-work",
    model: "opus-4.8",
    reasoningEffort: "high",
    serviceTier: "fast",
  };

  it.each([
    {
      scenario: "Terminal and Work are signed in",
      workSignedIn: true,
      workModelsLimited: false,
      sent: savedWork,
    },
    {
      scenario: "Work no longer offers the saved model",
      workSignedIn: true,
      workModelsLimited: true,
      sent: {
        ...savedWork,
        model: "sonnet-5.5",
        reasoningEffort: "low",
        serviceTier: null,
      },
    },
    {
      scenario: "only Home is signed in",
      workSignedIn: false,
      workModelsLimited: false,
      sent: { ...EMPTY_TERMINAL_SEED, profileId: "profile-home" },
    },
  ])(
    "sends the displayed settings and remembers Work's own options when $scenario",
    async ({ workSignedIn, workModelsLimited, sent }) => {
      useComposerRunSettingsStore
        .getState()
        .setEpicRunSettings(EPIC_ID, "host-a", savedWork, 2);
      host.accountSpecificModels = true;
      host.workModelsLimited = workModelsLimited;
      const auth = {
        status: workSignedIn ? "authenticated" : "unauthenticated",
      };
      const [provider] = claudeListing(["profile-home", "profile-work"]);
      host.providers = [
        {
          ...provider,
          auth,
          profiles: provider.profiles.map((profile) =>
            profile.profileId === "profile-home"
              ? profile
              : { ...profile, auth },
          ),
        },
      ];
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: "user-a", username: "user-a" },
        profile: {
          userId: "user-a",
          userName: "user-a",
          email: "user-a@example.com",
        },
      });
      useNewConversationModalStore
        .getState()
        .setContent(EPIC_ID, DIRTY_CONTENT);
      host.createChat.mockResolvedValue({});
      renderModal();
      await waitFor(() =>
        expect(toolbar().getState().selection).toMatchObject({
          profileId: sent.profileId,
          modelSlug: sent.model,
        }),
      );
      const installEditor = host.installEditor;
      const submit = host.bodySubmit;
      if (installEditor === null || submit === null)
        throw new Error("the modal did not mount");
      act(() => installEditor());
      act(() => submit());
      await waitFor(() => expect(host.createChat).toHaveBeenCalledTimes(1));
      const request = host.createChat.mock.calls[0]?.[0];
      expect(payloadAt(request, ["settings"])).toMatchObject(sent);
      expect(payloadAt(request, ["initialMessage", "settings"])).toMatchObject(
        sent,
      );
      const recorded = useComposerRunSettingsStore.getState();
      expect(recorded.getGlobalRunSettings("host-a")).toMatchObject(savedWork);
      expect(recorded.getEpicRunSettings(EPIC_ID, "host-a")).toMatchObject(
        savedWork,
      );
    },
  );

  it("selects the one signed-in profile", async () => {
    renderModal();
    await waitFor(() =>
      expect(toolbar().getState().selection.profileId).toBe("profile-work"),
    );
  });

  it("selects the first signed-in profile when two are signed in and none was picked", async () => {
    host.providers = claudeListing(["profile-work", "profile-home"]);
    renderModal();
    await waitFor(() =>
      expect(toolbar().getState().selection.profileId).toBe("profile-work"),
    );
    // An automatic account is not a pick.
    expect(toolbar().getState().accountChosen).toBe(false);
    expect(toolbar().getState().values.selection.profileId).toBeNull();
    expect(
      useComposerHarnessMemoryStore.getState().lastExplicitProfileByHarness,
    ).toEqual({});
  });

  it("selects the profile last picked for the harness on another host", async () => {
    host.providers = claudeListing(["profile-work", "profile-home"]);
    pickProfileOnHost("host-b", "profile-home");
    renderModal();
    await waitFor(() =>
      expect(toolbar().getState().selection.profileId).toBe("profile-home"),
    );
  });

  it("selects the first signed-in profile when the picked one is not on this host", async () => {
    host.providers = claudeListing(["profile-work", "profile-home"]);
    pickProfileOnHost("host-b", "profile-elsewhere");
    renderModal();
    await waitFor(() =>
      expect(toolbar().getState().selection.profileId).toBe("profile-work"),
    );
  });

  it.each(["this host's", "the legacy"] as const)(
    "moves to %s remembered profile when it arrives after the list, until an explicit Terminal pick replaces it",
    async (tier) => {
      host.providers = claudeListing(["profile-work", "profile-home"]);
      renderModal();
      await waitFor(() =>
        expect(toolbar().getState().selection.profileId).toBe("profile-work"),
      );

      act(() => {
        rememberOnTarget(tier, "profile-home");
      });
      await waitFor(() =>
        expect(toolbar().getState().selection.profileId).toBe("profile-home"),
      );
      expect(toolbar().getState().accountChosen).toBe(false);

      // A newer explicit Terminal pick: unusable here, so the first row.
      act(() => {
        pickProfileOnHost("host-b", null);
      });
      await waitFor(() =>
        expect(toolbar().getState().selection.profileId).toBe("profile-work"),
      );
    },
  );

  it.each(["this host's", "the legacy"] as const)(
    "keeps %s remembered profile through a settings edit",
    async (tier) => {
      host.providers = claudeListing(["profile-work", "profile-home"]);
      renderModal();
      await waitFor(() =>
        expect(toolbar().getState().selection.profileId).toBe("profile-work"),
      );
      act(() => {
        rememberOnTarget(tier, "profile-home");
      });
      await waitFor(() =>
        expect(toolbar().getState().selection.profileId).toBe("profile-home"),
      );

      act(() => {
        toolbar().getState().setReasoning("high");
      });

      expect(draftSettings()?.reasoningEffort).toBe("high");
      expect(toolbar().getState().selection.profileId).toBe("profile-home");
    },
  );

  it("keeps a Terminal login the person already chose", async () => {
    pickProfileOnHost("host-b", "profile-work");
    useNewConversationModalStore
      .getState()
      .setSettings(EPIC_ID, EMPTY_TERMINAL_SEED);
    renderModal();
    await waitFor(() =>
      expect(toolbar().getState().selection.harnessId).toBe("claude"),
    );
    expect(toolbar().getState().selection.profileId).toBeNull();
  });

  it("shows the signed-in profile when the patch follows the default account", async () => {
    useNewConversationModalStore
      .getState()
      .setSettings(EPIC_ID, EMPTY_TERMINAL_SEED);
    useNewConversationModalStore
      .getState()
      .setAccountFollowsDefault(EPIC_ID, true);
    renderModal();

    await waitFor(() =>
      expect(toolbar().getState().selection.profileId).toBe("profile-work"),
    );
  });

  it("creates the chat on the signed-in profile and leaves last-run on Terminal", async () => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-a", username: "user-a" },
      profile: {
        userId: "user-a",
        userName: "user-a",
        email: "user-a@example.com",
      },
    });
    useNewConversationModalStore.getState().setContent(EPIC_ID, DIRTY_CONTENT);
    host.createChat.mockResolvedValue({});
    renderModal();
    await waitFor(() =>
      expect(toolbar().getState().selection.profileId).toBe("profile-work"),
    );
    const installEditor = host.installEditor;
    const submit = host.bodySubmit;
    if (installEditor === null || submit === null) {
      throw new Error("the modal did not mount");
    }
    act(() => {
      installEditor();
    });
    act(() => {
      submit();
    });

    await waitFor(() => expect(host.createChat).toHaveBeenCalledTimes(1));
    const request = host.createChat.mock.calls[0]?.[0];
    expect(payloadProfileId(request, ["settings", "profileId"])).toBe(
      "profile-work",
    );
    expect(
      payloadProfileId(request, ["initialMessage", "settings", "profileId"]),
    ).toBe("profile-work");
    const recorded = useComposerRunSettingsStore.getState();
    const globalLastRun = recorded.getGlobalRunSettings("host-a");
    const epicLastRun = recorded.getEpicRunSettings(EPIC_ID, "host-a");
    if (globalLastRun === null || epicLastRun === null) {
      throw new Error("submit did not record last-run settings");
    }
    expect(globalLastRun.profileId).toBeNull();
    expect(epicLastRun.profileId).toBeNull();
  });

  it("sends the shown Codex account to create and the initial handoff during provider refetch", async () => {
    host.harnesses = {
      harnesses: [
        { id: "claude", available: true },
        { id: "codex", available: true },
      ],
    };
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-a", username: "user-a" },
      profile: {
        userId: "user-a",
        userName: "user-a",
        email: "user-a@example.com",
      },
    });
    host.providers = codexListing();
    useNewConversationModalStore.getState().setContent(EPIC_ID, DIRTY_CONTENT);
    useNewConversationModalStore
      .getState()
      .setSettings(EPIC_ID, { ...PICK, profileId: null });
    useNewConversationModalStore
      .getState()
      .setAccountFollowsDefault(EPIC_ID, true);
    host.createChat.mockResolvedValue({});
    const view = renderModal();
    await waitFor(() =>
      expect(toolbar().getState().selection.profileId).toBe("codex-one"),
    );

    host.providersFetchStatus = "fetching";
    view.rerender(<Harness />);
    const selectionAtSend = { ...toolbar().getState().selection };

    act(() => host.installEditor?.());
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(host.createChat).toHaveBeenCalledTimes(1));
    const request = host.createChat.mock.calls[0]?.[0];
    expect({
      selectedProfile: selectionAtSend.profileId,
      settings: {
        harnessId: payloadAt(request, ["settings", "harnessId"]),
        model: payloadAt(request, ["settings", "model"]),
        profileId: payloadAt(request, ["settings", "profileId"]),
      },
      initialMessageSettings: {
        harnessId: payloadAt(request, [
          "initialMessage",
          "settings",
          "harnessId",
        ]),
        model: payloadAt(request, ["initialMessage", "settings", "model"]),
        profileId: payloadAt(request, [
          "initialMessage",
          "settings",
          "profileId",
        ]),
      },
      initialMessageContent: payloadAt(request, ["initialMessage", "content"]),
    }).toEqual({
      selectedProfile: "codex-one",
      settings: {
        harnessId: "codex",
        model: "gpt-6-astra",
        profileId: "codex-one",
      },
      initialMessageSettings: {
        harnessId: "codex",
        model: "gpt-6-astra",
        profileId: "codex-one",
      },
      initialMessageContent: DIRTY_CONTENT,
    });
  });

  it("creates the chat on Terminal after another writer keeps the same Terminal account", async () => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-a", username: "user-a" },
      profile: {
        userId: "user-a",
        userName: "user-a",
        email: "user-a@example.com",
      },
    });
    useNewConversationModalStore.getState().setContent(EPIC_ID, DIRTY_CONTENT);
    useNewConversationModalStore
      .getState()
      .setSettings(EPIC_ID, EMPTY_TERMINAL_SEED);
    useNewConversationModalStore
      .getState()
      .setAccountFollowsDefault(EPIC_ID, true);
    const patch =
      useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID];
    if (patch === undefined || patch.draftId === null) {
      throw new Error("expected a draft id");
    }
    newChatDraftRememberSynced(patch.draftId, 2, patch.generation, undefined);
    expect(applyNewChatHostDocument(terminalEcho(patch.draftId, 3))).toBe(true);
    const after =
      useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID];
    if (after === undefined) throw new Error("the echo did not land");
    expect(Object.hasOwn(after, "accountFollowsDefault")).toBe(false);
    expect(after.settings?.profileId).toBeNull();

    host.createChat.mockResolvedValue({});
    renderModal();
    await waitFor(() =>
      expect(toolbar().getState().selection.harnessId).toBe("claude"),
    );
    expect(toolbar().getState().selection.profileId).toBeNull();
    await act(async () => {
      await Promise.resolve();
    });
    expect(toolbar().getState().selection.profileId).toBeNull();

    const installEditor = host.installEditor;
    const submit = host.bodySubmit;
    if (installEditor === null || submit === null) {
      throw new Error("the modal did not mount");
    }
    act(() => {
      installEditor();
    });
    act(() => {
      submit();
    });

    await waitFor(() => expect(host.createChat).toHaveBeenCalledTimes(1));
    const request = host.createChat.mock.calls[0]?.[0];
    expect(payloadAt(request, ["settings", "profileId"])).toBeNull();
    expect(
      payloadAt(request, ["initialMessage", "settings", "profileId"]),
    ).toBeNull();
  });

  it("creates the chat on Terminal when a foreign write arrived before this window's acknowledgement", async () => {
    const ownRevision = 4;
    const localContent: JsonContent = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "local" }] },
      ],
    };
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-a", username: "user-a" },
      profile: {
        userId: "user-a",
        userName: "user-a",
        email: "user-a@example.com",
      },
    });
    useNewConversationModalStore.getState().setContent(EPIC_ID, localContent);
    useNewConversationModalStore
      .getState()
      .setSettings(EPIC_ID, EMPTY_TERMINAL_SEED);
    useNewConversationModalStore
      .getState()
      .setAccountFollowsDefault(EPIC_ID, true);
    const patch =
      useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID];
    if (patch === undefined || patch.draftId === null) {
      throw new Error("expected a draft id");
    }
    expect(
      applyNewChatHostDocument(terminalEcho(patch.draftId, ownRevision + 1)),
    ).toBe(false);
    const held =
      useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID];
    if (held === undefined)
      throw new Error("the foreign document dropped the patch");
    expect(held.content).toEqual(localContent);
    expect(held.hostRevision).toBe(ownRevision + 1);
    newChatDraftRememberSynced(
      patch.draftId,
      ownRevision,
      held.generation,
      undefined,
    );
    expect(
      applyNewChatHostDocument(terminalEcho(patch.draftId, ownRevision + 1)),
    ).toBe(true);

    host.createChat.mockResolvedValue({});
    renderModal();
    await waitFor(() =>
      expect(toolbar().getState().selection.harnessId).toBe("claude"),
    );
    await act(async () => {
      await Promise.resolve();
    });

    const installEditor = host.installEditor;
    const submit = host.bodySubmit;
    if (installEditor === null || submit === null) {
      throw new Error("the modal did not mount");
    }
    act(() => {
      installEditor();
    });
    act(() => {
      submit();
    });

    await waitFor(() => expect(host.createChat).toHaveBeenCalledTimes(1));
    const request = host.createChat.mock.calls[0]?.[0];
    expect(payloadAt(request, ["settings", "profileId"])).toBeNull();
    expect(
      payloadAt(request, ["initialMessage", "settings", "profileId"]),
    ).toBeNull();
  });
});

function terminalEcho(draftId: string, revision: number): DraftDocument {
  return {
    draftId,
    kind: "new-chat",
    target: { epicId: EPIC_ID, chatId: null, blockId: null },
    revision,
    lastTouchedAt: 99,
    workspace: null,
    ownerHostId: "host-a",
    origin: "own",
    adoption: { state: "adopted", hostId: "host-a" },
    publication: {
      status: "unpublished",
      lastPublishedAt: null,
      publishedRevision: null,
      halted: null,
    },
    supersedes: null,
    portable: {
      content: DIRTY_CONTENT,
      selection: null,
      runSettings: chatRunSettingsSchemaPreUltracode.parse({
        harnessId: "claude",
        model: "sonnet-5.5",
        permissionMode: "supervised",
        reasoningEffort: "low",
        serviceTier: null,
        agentMode: "regular",
        profileId: null,
      }),
      composerMode: "chat",
      blobHashes: [],
      closed: false,
    },
  };
}

describe("the account's last pick after a send from the new-agent box", () => {
  afterEach(() => {
    useAccountLastPickStore.setState({ pick: null });
    vi.restoreAllMocks();
  });

  it.each([
    [
      "notes nothing when another agent ran in place of the person's",
      false,
      true,
    ],
    ["notes the person's own agent and model on an ordinary send", true, true],
    ["notes nothing when the first message is refused", true, false],
  ])("%s", async (_name, codexRuns, accepted) => {
    if (!accepted) host.createChat.mockRejectedValue(new Error("refused"));
    host.harnesses = {
      harnesses: [
        { id: "claude", available: true },
        { id: "codex", available: codexRuns },
      ],
    };
    const before = useAccountLastPickStore.getState().pick;
    renderModal();
    await waitFor(() =>
      expect(toolbar().getState().selection.harnessId).toBe(
        codexRuns ? "codex" : "claude",
      ),
    );
    act(() => host.installEditor?.());
    withPool(true);

    act(() => host.bodySubmit?.());

    // Noted with the computer's last run, so by now the pick is settled too.
    await waitFor(() =>
      expect(
        useComposerRunSettingsStore.getState().getGlobalRunSettings("host-a"),
      ).not.toBeNull(),
    );
    expect(host.createChat).toHaveBeenCalledTimes(1);
    expect(useAccountLastPickStore.getState().pick).toEqual(
      codexRuns && accepted
        ? expect.objectContaining({ harnessId: "codex", model: PICK.model })
        : before,
    );
  });
});

describe("a new-conversation modal on a computer with no last used agent", () => {
  const CLAUDE_RUN: ChatRunSettings = {
    ...PICK,
    harnessId: "claude",
    model: "sonnet-5.5",
  };

  beforeEach(() => {
    host.harnesses = {
      harnesses: [
        { id: "claude", available: true },
        { id: "codex", available: true },
      ],
    };
    useComposerRunSettingsStore.getState().resetForTests();
    // Nothing picked in the dialog: it shows what it is seeded with.
    useNewConversationModalStore.getState().resetForTests();
  });

  function latestBotUsed(settings: ChatRunSettings): void {
    host.chats = {
      byId: { "bot-latest": chatProjection("bot-latest", { settings }) },
      allIds: ["bot-latest"],
    };
  }

  function shownAgent() {
    const { harnessId, modelSlug } = toolbar().getState().selection;
    return { harnessId, modelSlug };
  }

  it.each([{ oldRecord: false }, { oldRecord: true }])(
    "keeps the agent it showed when it moves there, not the latest bot's (old record: $oldRecord)",
    ({ oldRecord }) => {
      useComposerRunSettingsStore
        .getState()
        .setEpicRunSettings(EPIC_ID, "host-a", CLAUDE_RUN, 1);
      if (oldRecord) {
        useComposerRunSettingsStore.setState({
          legacyEpicRunSettingsByEpicId: {
            [EPIC_ID]: { settings: PICK, updatedAt: 1 },
          },
        });
      }
      latestBotUsed(PICK);
      const view = renderModal();
      expect(shownAgent()).toEqual({
        harnessId: "claude",
        modelSlug: "sonnet-5.5",
      });

      host.placementHostId = "host-b";
      view.rerender(<Harness />);

      expect(toolbar().getState().catalog.hostId).toBe("host-b");
      expect(shownAgent()).toEqual({
        harnessId: "claude",
        modelSlug: "sonnet-5.5",
      });
    },
  );

  it("shows the latest bot's agent when it opens there, and keeps it when a newer bot is added", () => {
    latestBotUsed(CLAUDE_RUN);
    host.placementHostId = "host-b";

    const view = renderModal();

    expect(shownAgent()).toEqual({
      harnessId: "claude",
      modelSlug: "sonnet-5.5",
    });

    host.chats = {
      byId: {
        ...host.chats.byId,
        "bot-newer": chatProjection("bot-newer", {
          createdAt: 1,
          settings: PICK,
        }),
      },
      allIds: ["bot-latest", "bot-newer"],
    };
    view.rerender(<Harness />);

    expect(shownAgent()).toEqual({
      harnessId: "claude",
      modelSlug: "sonnet-5.5",
    });
  });
});
