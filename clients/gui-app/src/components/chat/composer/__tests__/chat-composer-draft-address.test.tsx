import { installDraftStorageLock } from "@/lib/persist/test-support/draft-storage-lock";
import { recordMapStorageKey } from "@/lib/persist/keys";
/**
 * Ordinary typing into the real `ChatComposer` saves one draft, under the
 * composer's own task and its chat: never under a missing or empty task. The
 * editor, the draft hook, the draft store and its persisted record are real;
 * only the host and cloud reads around the composer are answered, as in
 * `chat-composer-resting-sandbox.test.tsx`.
 */
import { z } from "zod";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GuiHarnessOption } from "@traycer/protocol/host/index";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import type { SandboxCatalogue } from "@traycer/protocol/host/sandbox-control";
import type { TileOpenIntent } from "@/lib/canvas/tile-open/intent";
import type { ComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";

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
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", () => ({
  useSandboxHostListed: () => false,
  useSandboxRow: () => undefined,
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
  ChatComposerFallbackBanners: () => null,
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
// The shell keeps only its editor slot: the toolbar and menus around it need a
// host runtime and say nothing about where a draft is saved.
vi.mock("@/components/home/composer/composer-shell", () => ({
  ComposerShell: (props: { readonly editor: ReactNode }) => props.editor,
}));
vi.mock("@/components/chat/segments/steer-settings-conflict-dialog", () => ({
  SteerSettingsConflictDialog: () => null,
}));

import { NO_PROVIDER_FALLBACK } from "@/components/chat/fallback/fallback-state";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { resetDraftMirrorCoordinatorForTests } from "@/lib/drafts/draft-mirror-coordinator";
import { harnessRow } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { stampDraftKey } from "@traycer-clients/shared/draft-entry-operations";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { ChatComposer } from "../chat-composer";

const BY_TASK_KEY = "traycer-gui-app:composer-drafts-by-task";
const TASK = "task-typing";
const CHAT = "chat-typing";
const USER = "user-typing";

beforeEach(installDraftStorageLock);

beforeEach(() => {
  window.localStorage.clear();
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: USER, username: USER },
  });
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
  answers.harnesses = [harnessRow("traycer", {})];
  answers.providers = [];
  answers.catalogue = undefined;
  answers.cloudTraycerModels = undefined;
});

afterEach(() => {
  cleanup();
  resetDraftMirrorCoordinatorForTests();
  useAuthStore.getState().setSignedOut();
  window.localStorage.clear();
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
});

function mountComposer() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <ChatComposer
        taskId={CHAT}
        isActive
        sendDisabled={false}
        sendDisabledHint={null}
        sendDisabledNotice="toast"
        mentionRoots={[]}
        runWorkingDirectory={null}
        fallbackToGlobalMentionRoots={false}
        currentEpicId={TASK}
        viewTabId="tab-1"
        settingsSeed={null}
        fallbackSettingsSeed={null}
        providerFallback={NO_PROVIDER_FALLBACK}
        onSubmitMessage={() => true}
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
        restingSandbox={null}
      />
    </QueryClientProvider>,
  );
}

describe("typing into a chat's composer", () => {
  it("saves one draft, under the composer's task and chat", async () => {
    mountComposer();

    await userEvent.type(await screen.findByRole("textbox"), "hello");

    const key = chatDraftKey({ epicId: TASK, chatId: CHAT });
    await waitFor(() => {
      expect(Object.keys(useComposerDraftStore.getState().drafts)).toEqual([
        key,
      ]);
    });
    expect(
      Object.keys(
        z
          .object({
            state: z.object({ drafts: z.record(z.string(), z.unknown()) }),
          })
          .parse(
            JSON.parse(
              window.localStorage.getItem(
                recordMapStorageKey(
                  recordMapStorageKey(BY_TASK_KEY, USER),
                  JSON.stringify(["drafts", stampDraftKey(USER, key)]),
                ),
              ) ?? "{}",
            ),
          ).state.drafts,
      ),
    ).toEqual([stampDraftKey(USER, key)]);
  });
});
