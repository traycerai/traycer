/**
 * The composer of a chat whose sandbox rests, drawn by the published copy.
 *
 * That copy is bound to the tab's SERVING host (the person's own machine), not
 * to the sandbox, so every host read here answers for the serving host. The
 * send wakes the sandbox and runs there, so none of those answers may decide
 * it: the pick stays the chat's own and readiness comes from the destination.
 *
 * The real `ChatComposer`, toolbar store and run gates; only the host and
 * cloud reads are answered, and the submit hook records what the composer
 * hands it. One case is the same chat while its sandbox is awake and serves
 * it: nothing there holds the send.
 */
import { use, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
  type Mock,
} from "vitest";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type {
  GuiHarnessId,
  GuiHarnessOption,
  HostRpcRegistry,
} from "@traycer/protocol/host/index";
import type {
  ProviderCliState,
  ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import type { SandboxCatalogue } from "@traycer/protocol/host/sandbox-control";
import type { TileOpenIntent } from "@/lib/canvas/tile-open/intent";
import type { ComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";
import {
  harnessRow,
  providerRow,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import type {
  ChatBoxSandbox,
  RestingChatSandbox,
} from "@/lib/sandboxes/chat-sandbox-state";

import { useAuthStore } from "@/stores/auth/auth-store";
import { RunFolderContext } from "@/components/home/composer/run-folder-context-internal";

const answers = vi.hoisted(() => ({
  harnesses: [] as ReadonlyArray<GuiHarnessOption>,
  providers: [] as ReadonlyArray<ProviderCliState>,
  catalogue: undefined as SandboxCatalogue | undefined,
  catalogueFetching: false,
  refetchCatalogue: vi.fn(),
  /** Whether the tab host answers its model lists; a resting sandbox doesn't. */
  tabHostAnswersModels: true,
  /** The cloud catalog's Traycer models, `undefined` while unread. */
  cloudTraycerModels: undefined as ReadonlyArray<unknown> | undefined,
  openedTiles: [] as TileOpenIntent[],
  tabHostId: "serving-host",
  /** Whether the provider switch in the routing cards takes a press. */
  fallbackCanAct: null as boolean | null,
  /** The folder the box gives its model picker to name a model from. */
  runFolder: undefined as string | null | undefined,
  submit: null as {
    readonly sendDisabled: boolean;
    readonly sendDisabledHint: string | null;
    readonly toolbarStore: ComposerToolbarStore;
  } | null,
}));

function modelOption(harnessId: string, slug: string) {
  return {
    harnessId,
    slug,
    label: slug,
    description: null,
    isDefault: true,
    contextWindow: null,
    maxOutputTokens: null,
    defaultReasoningEffort: null,
    supportedReasoningEfforts: [],
    defaultServiceTier: null,
    supportedServiceTiers: [],
    metadata: {},
  };
}

// Stable references: a fresh list per render pushes a new catalog each time.
const MODELS: Readonly<Record<string, { readonly models: unknown[] }>> = {
  traycer: { models: [modelOption("traycer", "claude-sonnet-5.5")] },
  codex: { models: [modelOption("codex", "gpt-6.1-sol")] },
  claude: { models: [modelOption("claude", "sonnet")] },
};

// The serving host's own lists - the person's machine, not the sandbox.
vi.mock("@/hooks/harnesses/use-gui-harness-catalog", () => ({
  useGuiHarnessesQueryForClient: () => ({
    data: { harnesses: answers.harnesses },
  }),
  useGuiHarnessModelsQueryForClient: (_client: unknown, harnessId: string) => ({
    data: answers.tabHostAnswersModels ? MODELS[harnessId] : undefined,
  }),
}));
// The cloud catalog: the Traycer models every sandbox runs.
vi.mock("@/hooks/sandboxes/use-sandbox-traycer-models-query", () => ({
  useSandboxTraycerModels: () => ({ data: answers.cloudTraycerModels }),
}));
vi.mock("@/hooks/providers/use-providers-list-query", () => ({
  useProvidersListForClient: () => ({
    data: { providers: answers.providers },
  }),
}));
vi.mock("@/hooks/providers/use-tab-providers-list-query", () => ({
  useTabProvidersList: () => ({ data: { providers: answers.providers } }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-catalogue-query", () => ({
  useSandboxCatalogue: () => ({
    data: answers.catalogue,
    isFetching: answers.catalogueFetching,
    refetch: answers.refetchCatalogue,
  }),
}));
// The tile-open seam: the terminal the refusal opens is recorded, not drawn.
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({
    openTile: (intent: TileOpenIntent) => {
      answers.openedTiles.push(intent);
      return null;
    },
  }),
}));
vi.mock("@/hooks/environment/use-environment-reads", () => ({
  useEnvironmentStatusRead: () => ({
    supported: true,
    data: { principal: { kind: "personal" } },
    isError: false,
  }),
}));
vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({ data: { environments: [] } }),
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => null,
  useHostClient: () => null,
}));
vi.mock("@/hooks/command-palette/use-register-composer-controls", () => ({
  useRegisterFocusedComposerControls: () => undefined,
}));
vi.mock("@/hooks/providers/use-resolved-seeded-profile-id", () => ({
  useResolvedSeededProfileId: (_harnessId: string, profileId: string | null) =>
    profileId,
}));
vi.mock("@/hooks/providers/use-providers-set-profile-enabled-mutation", () => ({
  useProvidersSetProfileEnabledForClient: () => ({ mutate: () => undefined }),
  useProviderProfileEnablementPending: () => () => false,
}));

vi.mock("../use-chat-composer-submit", async () => {
  const { IDLE_HANDOVER } =
    await import("./chat-composer-submit-mock-fixtures");
  return {
    useChatComposerSubmit: (args: {
      readonly sendDisabled: boolean;
      readonly sendDisabledHint: string | null;
      readonly toolbarStore: ComposerToolbarStore;
    }) => {
      answers.submit = {
        sendDisabled: args.sendDisabled,
        sendDisabledHint: args.sendDisabledHint,
        toolbarStore: args.toolbarStore,
      };
      return {
        handover: IDLE_HANDOVER,
        submitDraft: () => undefined,
        steerConflict: {
          open: false,
          onOpenChange: () => undefined,
          onRestart: () => undefined,
          changed: null,
        },
        annotationPreparationPending: false,
      };
    },
  };
});
vi.mock("../provider-reauth-banner", () => ({
  ProviderReauthBanner: () => <div data-testid="provider-reauth-banner" />,
}));

// Incidental to the gates: the editor, the draft, the attachment pipeline and
// every surface beside the composer.
vi.mock("@/hooks/chats/use-chat-prestart-runtime", () => ({
  useChatPrestartRuntime: () => ({ mutate: () => undefined }),
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostMethodSupport: () => false,
  useHostMethodSchemaVersion: (hostId: string | null, method: string) => {
    if (hostId === null) return null;
    if (method === "epic.create" || method === "epic.createChat")
      return { major: 1, minor: 4 };
    if (method === "epic.updateChatRunSettings") return { major: 1, minor: 3 };
    return null;
  },
}));
vi.mock("../picker/use-composer-picker-items", () => ({
  useComposerPickerItems: () => undefined,
}));
vi.mock("@/lib/layout-overrides", () => ({
  useReadingWidthStyle: () => ({ className: "", maxWidth: "100%" }),
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({ fileDrops: {} }),
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => ({ getActiveHostId: () => answers.tabHostId }),
}));
vi.mock(
  import("@/components/epic-canvas/hooks/use-tab-host-id"),
  async (importOriginal) => ({
    ...(await importOriginal()),
    useTabHostId: () => answers.tabHostId,
  }),
);
vi.mock("@/hooks/composer/use-workspace-mention-roots", () => ({
  useWorkspaceMentionRoots: () => [],
}));
vi.mock("@/lib/attachments/use-attachment-blob-src", () => ({}));
vi.mock("@/hooks/use-epic-store", () => ({
  useMaybeEpicStore: () => null,
}));
vi.mock("@/lib/epic-selectors", () => ({
  useRegisteredEpicTitle: () => null,
}));
vi.mock("../use-chat-composer-draft", () => ({
  useChatComposerDraft: () => ({
    initialContent: null,
    initialSelection: null,
    draftContent: { type: "doc", content: [{ type: "paragraph" }] },
    draftHasText: true,
    draftHasImages: false,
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
vi.mock("../use-profile-rate-limit-switch-prompt", () => ({
  useProfileRateLimitSwitchPrompt: () => ({
    kind: "hidden",
    dismiss: () => undefined,
  }),
}));
vi.mock(
  "@/components/chat/fallback/use-settled-routing-card-offers-switch",
  () => ({ useComposerRateLimitAdvisory: () => null }),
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
vi.mock("@/components/chat/fallback/chat-composer-fallback-banners", () => ({
  ChatComposerFallbackBanners: (props: { readonly canAct: boolean }) => {
    answers.fallbackCanAct = props.canAct;
    return null;
  },
}));
vi.mock("../chat-composer-banner-portal", () => ({
  ChatComposerBannerPortal: () => null,
}));
vi.mock("@/components/onboarding/first-task-guide", () => ({
  FirstTaskChatGuide: () => null,
}));
vi.mock("../composer-attachment-drop-zone", () => ({
  ComposerAttachmentDropZone: (props: { readonly children: ReactNode }) =>
    props.children,
}));
vi.mock("@/components/home/composer/composer-shell", () => ({
  ComposerShell: () => {
    answers.runFolder = use(RunFolderContext);
    return null;
  },
}));
vi.mock("@/components/chat/segments/steer-settings-conflict-dialog", () => ({
  SteerSettingsConflictDialog: () => null,
}));

import { NO_PROVIDER_FALLBACK } from "@/components/chat/fallback/fallback-state";
import { registerChatCloneOpener } from "@/lib/chats/chat-clone-registry";
import { registerActiveModelPicker } from "@/lib/commands/active-model-picker-registry";
import { queryKeys } from "@/lib/query-keys";
import { sandboxSendRefusal } from "@/lib/sandboxes/chat-sandbox-state";
import {
  installHostDirectoryRows,
  resetHostDirectoryRows,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import {
  clearSandboxPageRequest,
  useSandboxPageRequestStore,
} from "@/stores/sandboxes/sandbox-page-request-store";
import { ChatComposer } from "../chat-composer";
import { epic1Chat } from "@/lib/drafts/__tests__/epic-1-chat";

const RESTING: RestingChatSandbox = {
  kind: "resting",
  sandbox: sandboxSummaryFixture({
    id: "sbx-p3",
    hostId: "p3-host",
    state: "suspended",
    displayName: "e2e-sbx-p3",
  }),
  configuration: { kind: "personal" },
};

const SEEDED_MODEL: Readonly<Record<string, string>> = {
  traycer: "claude-sonnet-5.5",
  codex: "gpt-6.1-sol",
  claude: "sonnet",
};

/** The chat's own settings, as its last turn left them. */
function seed(harnessId: ChatRunSettings["harnessId"]): ChatRunSettings {
  return {
    ultracode: false,
    harnessId,
    model: SEEDED_MODEL[harnessId],
    permissionMode: "supervised",
    reasoningEffort: null,
    serviceTier: null,
    agentMode: "regular",
    profileId: null,
  };
}

// Stable, like `MODELS`: the cloud lists a model the serving host does not.
const CLOUD_TRAYCER_MODELS: ReadonlyArray<unknown> = [
  {
    ...modelOption("traycer", "claude-sonnet-5.5"),
    label: "Claude Sonnet 5.5",
  },
  { ...modelOption("traycer", "gpt-6.1-sol"), isDefault: false },
];

const OFFERS_TRAYCER: SandboxCatalogue = {
  providers: [],
};

let queryClient = new QueryClient();

beforeEach(() => {
  queryClient = new QueryClient();
  answers.harnesses = [
    harnessRow("traycer", {}),
    harnessRow("claude", {}),
    harnessRow("codex", {}),
  ];
  answers.providers = [];
  answers.catalogue = OFFERS_TRAYCER;
  answers.catalogueFetching = false;
  answers.refetchCatalogue.mockClear();
  answers.tabHostAnswersModels = true;
  answers.cloudTraycerModels = CLOUD_TRAYCER_MODELS;
  answers.openedTiles = [];
  answers.tabHostId = "serving-host";
  answers.fallbackCanAct = null;
  answers.submit = null;
  useAuthStore.setState({ status: "signed-in", shareableTeams: [] });
  installHostDirectoryRows([sandboxHostEntry("p3-host", null)]);
});

afterEach(() => {
  cleanup();
  useAuthStore.getState().setSignedOut();
  clearSandboxPageRequest();
  useComposerDraftStore.getState().clearDraft(epic1Chat("chat-p3"));
  resetHostDirectoryRows();
});

const REFUSAL_LIST = [
  "Choose a model",
  "Open terminal instead",
  "Choose another host",
  "Cancel the message",
  "Details",
];

function noticeButtons(): ReadonlyArray<string | null> {
  return within(screen.getByTestId("composer-host-notice"))
    .getAllByRole("button")
    .filter((button) => button.getAttribute("aria-label") !== "Dismiss")
    .map((button) => button.textContent);
}

function clickNoticeButton(name: string): void {
  fireEvent.click(
    within(screen.getByTestId("composer-host-notice")).getByRole("button", {
      name,
    }),
  );
}

/** The chat's tile, which can open the chat's clone flow while it is mounted. */
function mountChatTileCloneFlow(): Mock<() => void> {
  const openClone = vi.fn<() => void>();
  const unregister = registerChatCloneOpener("chat-p3", openClone);
  onTestFinished(unregister);
  return openClone;
}

/** The focused composer's picker, which a refusal's Choose a model opens. */
function mountModelPicker(): Mock<(harnessId: GuiHarnessId) => void> {
  const openForHarness = vi.fn<(harnessId: GuiHarnessId) => void>();
  const unregister = registerActiveModelPicker({
    toggle: vi.fn(),
    openForHarness,
    getSelectionSummary: () => null,
  });
  onTestFinished(unregister);
  return openForHarness;
}

function mountComposer(settings: ChatRunSettings) {
  return mountComposerOn(settings, RESTING, () => true, false);
}

function mountComposerWith(
  settings: ChatRunSettings,
  onSubmitMessage: () => boolean,
) {
  return mountComposerOn(settings, RESTING, onSubmitMessage, false);
}

function mountComposerOn(
  settings: ChatRunSettings,
  restingSandbox: ChatBoxSandbox | null,
  onSubmitMessage: () => boolean,
  inertForHostChange: boolean,
) {
  const composer = (
    <ChatComposer
      taskId="chat-p3"
      isActive
      sendDisabled={false}
      sendDisabledHint={null}
      sendDisabledNotice="toast"
      inertForHostChange={inertForHostChange}
      mentionRoots={[]}
      runWorkingDirectory={null}
      fallbackToGlobalMentionRoots={false}
      currentEpicId="epic-1"
      viewTabId="tab-1"
      settingsSeed={settings}
      fallbackSettingsSeed={null}
      providerFallback={NO_PROVIDER_FALLBACK}
      onSubmitMessage={onSubmitMessage}
      onSideChat={null}
      onSettingsChange={null}
      activeTurnStatus={null}
      steerCapable={false}
      steerProtocolSupported
      autoPermissionModeProtocolSupported={null}
      ultracodeProtocolSupported={false}
      supplyFiles={() => null}
      getDraftBlobBridgeSupported={() => false}
      getActiveTurnForSteer={() => null}
      editingQueueItemId={null}
      onCancelQueueEdit={null}
      hasPendingApprovals={false}
      stopDisabled
      onStopTurn={null}
      workspaceControls={null}
      workspaceAvailability={{ status: "ready", disabledHint: null }}
      topSpacing="normal"
      topSlot={null}
      restingSandbox={restingSandbox}
      sandboxSendRefusal={sandboxSendRefusal(
        restingSandbox ?? undefined,
        "none",
      )}
    />
  );
  render(
    <QueryClientProvider client={queryClient}>{composer}</QueryClientProvider>,
  );
}

const TRAYCER_OFF_LINE = "Traycer Inference is off on this sandbox.";

/** A providers list with Traycer Inference switched off on that host. */
const TRAYCER_OFF_PROVIDERS: ReadonlyArray<ProviderCliState> = [
  { ...providerRow("traycer", null), enabled: false },
];

/** The resting sandbox's own `providers.list`, as this client last read it. */
const RESTING_PROVIDERS_KEY = queryKeys.hostMethod<
  HostRpcRegistry,
  "providers.list"
>("p3-host", "providers.list", { native: null });

function submitted() {
  if (answers.submit === null) throw new Error("the composer never rendered");
  return answers.submit;
}

describe("the composer of a resting sandbox's chat, served by another host", () => {
  it("keeps the chat's Traycer pick when the serving host has Traycer off", () => {
    answers.harnesses = [
      harnessRow("traycer", { available: false }),
      harnessRow("claude", {}),
      harnessRow("codex", {}),
    ];

    mountComposer(seed("traycer"));

    const selection = submitted().toolbarStore.getState().selection;
    expect(selection.harnessId).toBe("traycer");
    expect(selection.modelSlug).toBe("claude-sonnet-5.5");
    expect(submitted().sendDisabled).toBe(false);
  });

  it("gives its model picker no folder to name Claude's default from", () => {
    mountComposerOn(seed("claude"), null, () => true, false);
    expect(answers.runFolder).toBeNull();
    cleanup();

    mountComposer(seed("claude"));
    expect(answers.runFolder).toBeUndefined();
  });

  it("keeps a model the serving host does not list, and can send it", () => {
    mountComposer({ ...seed("claude"), model: "claude-from-the-sandbox" });

    expect(submitted().toolbarStore.getState().selection).toMatchObject({
      harnessId: "claude",
      modelSlug: "claude-from-the-sandbox",
    });
    expect(submitted().sendDisabled).toBe(false);
  });

  it("lets Codex send when the resting sandbox's Traycer provider is off", () => {
    queryClient.setQueryData(RESTING_PROVIDERS_KEY, {
      providers: TRAYCER_OFF_PROVIDERS,
    });

    mountComposer(seed("codex"));

    expect(screen.queryByTestId("composer-host-notice")).toBeNull();
    expect(submitted().sendDisabled).toBe(false);
  });

  // Off is refused before anything wakes, whatever the pick, with the full
  // list: Choose a model still opens on what sandboxes run.
  it("holds a Traycer send if its provider was switched off before the sandbox rested", () => {
    queryClient.setQueryData(RESTING_PROVIDERS_KEY, {
      providers: TRAYCER_OFF_PROVIDERS,
    });
    mountChatTileCloneFlow();
    const openForHarness = mountModelPicker();
    const sent = vi.fn(() => true);

    mountComposerWith(seed("traycer"), sent);

    expect(screen.getByText(TRAYCER_OFF_LINE)).toBeTruthy();
    expect(noticeButtons()).toEqual(REFUSAL_LIST);
    expect(submitted()).toMatchObject({
      sendDisabled: true,
      sendDisabledHint: TRAYCER_OFF_LINE,
    });
    clickNoticeButton("Choose a model");
    expect(openForHarness).toHaveBeenCalledWith("traycer");
    expect(sent).not.toHaveBeenCalled();
  });

  it("opens the resting sandbox's details and terminal from the refusal", () => {
    queryClient.setQueryData(RESTING_PROVIDERS_KEY, {
      providers: TRAYCER_OFF_PROVIDERS,
    });
    mountChatTileCloneFlow();
    mountComposer(seed("traycer"));

    clickNoticeButton("Details");
    expect(useSandboxPageRequestStore.getState().request).toEqual({
      sandboxId: "sbx-p3",
      created: null,
      returnTo: null,
    });
    clickNoticeButton("Open terminal instead");
    expect(answers.openedTiles[0]).toMatchObject({
      node: { type: "terminal", hostId: "p3-host" },
    });
  });

  it("lets Traycer send when nothing is known of the sandbox's switch, and asks the sandbox nothing", () => {
    mountComposer(seed("traycer"));

    expect(screen.queryByTestId("composer-host-notice")).toBeNull();
    expect(submitted().sendDisabled).toBe(false);
    const read = queryClient.getQueryState(RESTING_PROVIDERS_KEY);
    expect(read?.fetchStatus ?? "idle").toBe("idle");
    expect(read?.dataUpdatedAt ?? 0).toBe(0);
  });

  it("keeps the actual submit hook blocked during a host change", () => {
    mountComposerOn(seed("claude"), RESTING, () => true, true);

    expect(submitted().sendDisabled).toBe(true);
  });
});

// A tab opened while the sandbox was awake stays bound to it, so once it rests
// the tab's host is the resting sandbox itself, and it answers no model list.
describe("the composer of a resting sandbox's chat, on a tab bound to that sandbox", () => {
  beforeEach(() => {
    answers.tabHostId = "p3-host";
    answers.tabHostAnswersModels = false;
  });

  it.each(["claude", "codex"] as const)(
    "keeps the chat's own %s model while the sandbox answers no list, so Send is open",
    (harnessId) => {
      answers.harnesses = [];

      mountComposer({ ...seed(harnessId), reasoningEffort: "high" });

      expect(submitted().toolbarStore.getState().selection).toMatchObject({
        harnessId,
        modelSlug: SEEDED_MODEL[harnessId],
      });
      expect(submitted().sendDisabled).toBe(false);
    },
  );

  it("resolves a Traycer pick with no model to the cloud catalog's default, so Send is open", () => {
    mountComposer({ ...seed("traycer"), model: "" });

    const state = submitted().toolbarStore.getState();
    expect(state.selection).toMatchObject({
      harnessId: "traycer",
      modelSlug: "claude-sonnet-5.5",
    });
    expect(submitted().sendDisabled).toBe(false);
  });

  it("moves a Traycer model the cloud no longer offers to its default", () => {
    mountComposer({ ...seed("traycer"), model: "retired-model" });

    expect(submitted().toolbarStore.getState().selection.modelSlug).toBe(
      "claude-sonnet-5.5",
    );
    expect(submitted().sendDisabled).toBe(false);
  });

  it("keeps the chat's own Traycer model, labelled from the cloud catalog", () => {
    mountComposer({ ...seed("traycer"), model: "gpt-6.1-sol" });

    const state = submitted().toolbarStore.getState();
    expect(state.selection.modelSlug).toBe("gpt-6.1-sol");
    expect(state.selectedModel?.slug).toBe("gpt-6.1-sol");
    expect(state.sandboxRunTarget).toBe("resting");
  });
});

describe("the composer of an awake sandbox's chat, served by the sandbox", () => {
  it("sends while the sandbox still probes the agent, as on a computer", () => {
    answers.tabHostId = "sbx-awake-host";
    answers.harnesses = [harnessRow("codex", { availabilityPending: true })];
    answers.providers = [providerRow("codex", null)];
    installHostDirectoryRows([sandboxHostEntry("sbx-awake-host", null)]);

    mountComposerOn(seed("codex"), null, () => true, false);

    expect(screen.queryByTestId("composer-host-notice")).toBeNull();
    expect(submitted()).toMatchObject({
      sendDisabled: false,
      sendDisabledHint: null,
    });
  });
});

function accountProfile(input: {
  readonly profileId: string;
  readonly kind: "ambient" | "managed";
  readonly label: string;
  readonly authenticated: boolean;
}): ProviderProfile {
  return {
    profileId: input.profileId,
    enabled: true,
    kind: input.kind,
    authType: "oauth",
    label: input.label,
    auth: {
      status: input.authenticated ? "authenticated" : "unauthenticated",
      badgeText: null,
      label: null,
      detail: null,
    },
    identity: null,
    usageUpdatedAt: null,
    rateLimitStatus: "unknown",
    rateLimitLimitedScopes: null,
    duplicateOfProfileId: null,
    ambientDriftNotice: null,
    accentColor: null,
  };
}

describe("the composer of a chat whose sandbox is on its way", () => {
  const WAITING: ChatBoxSandbox = {
    kind: "waiting",
    sandbox: { ...RESTING.sandbox, state: "resuming" },
    configuration: RESTING.configuration,
    until: "awake",
  };

  it.each([
    ["resting", RESTING, true],
    ["resuming", WAITING, false],
  ] as const)(
    "lets the provider switch act over a %s sandbox only while it rests",
    (_state, box, canAct) => {
      mountComposerOn(seed("codex"), box, () => true, false);

      expect(answers.fallbackCanAct).toBe(canAct);
    },
  );

  it("turns Send off with the sandbox's reason while it wakes", () => {
    mountComposerOn(seed("codex"), WAITING, () => true, false);

    expect(submitted().sendDisabled).toBe(true);
    expect(submitted().sendDisabledHint).toBe(
      "You can send once e2e-sbx-p3 is awake.",
    );
  });
});

describe("an existing chat on the Terminal account", () => {
  it("stays on Terminal when exactly one profile is signed in", () => {
    answers.providers = [
      {
        ...providerRow("claude-code", null),
        auth: {
          status: "unauthenticated",
          badgeText: null,
          label: null,
          detail: null,
        },
        profiles: [
          accountProfile({
            profileId: "terminal-login",
            kind: "ambient",
            label: "Terminal",
            authenticated: false,
          }),
          accountProfile({
            profileId: "work-profile",
            kind: "managed",
            label: "Work",
            authenticated: true,
          }),
        ],
      },
    ];

    mountComposerOn(seed("claude"), null, () => true, false);

    expect(submitted().toolbarStore.getState().selection).toMatchObject({
      harnessId: "claude",
      profileId: null,
    });
  });
});
