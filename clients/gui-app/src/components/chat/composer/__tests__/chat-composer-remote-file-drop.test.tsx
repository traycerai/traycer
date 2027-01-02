/**
 * What a dropped or pasted file becomes in the REAL `ChatComposer`, by where the
 * chat runs.
 *
 * A typed path only means something to a chat on this machine. The composer
 * compares the host its turns run on with this renderer's own host id: on this
 * machine the file is typed as a path, as it always was; on any other it goes
 * through the file route the attach button uses (`drafts.putBlob`, kind
 * `file`), and a renderer that knows no local host counts as "another machine".
 *
 * Nothing between the gesture and the document is stubbed: the composer wires
 * `useComposerHashPaste` into the real `ComposerPromptEditor`, whose document is
 * read back through the draft hook's change callback. The editor is seen through
 * a wrapper that forwards to the real one and keeps its handle, so the file can
 * wait for the editor's own `isReady()`. The two things that are answered are
 * the machine's own id and the host client, whose `drafts.putBlob` is the put
 * this file observes.
 */
import {
  emptyTransfer,
  fileTransfer,
  pdfFile,
  nodesOfType,
  typedPathSpans,
  uriOnlyTransfer,
} from "@/lib/composer/__tests__/file-drop-fixtures";
import { Editor } from "@tiptap/core";
import {
  forwardRef,
  useCallback,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { GuiHarnessOption } from "@traycer/protocol/host/index";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import type { SandboxCatalogue } from "@traycer/protocol/host/sandbox-control";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import type { ChatAccessWait } from "@/stores/chats/chat-access-wait";
import type { OpeningChatDraft } from "@/lib/composer/opening-chat-draft";
import {
  readFileAttachmentUploadStatus,
  type FileAttachmentUploadClient,
} from "@/lib/composer/file-attachment-upload";
import type { RestingChatSandbox } from "@/lib/sandboxes/chat-sandbox-state";
import {
  harnessRow,
  providerRow,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { UNUSED_REQUESTER } from "@/lib/composer/__tests__/file-attachment-fixtures";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import {
  installHostDirectoryRows,
  resetHostDirectoryRows,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import {
  containsFileAttachments,
  containsPendingFileAttachment,
} from "@/lib/composer/file-attachments";
import { buildComposerClipboardHtml } from "@/lib/composer/composer-clipboard";
import { imageHashKeys } from "@/lib/composer/landing-image-store";
import { resetLandingImageBudgetReservationsForTesting } from "@/lib/composer/landing-image-budget";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import { HostRuntimeContext } from "@/lib/host/runtime";
import { useAuthStore } from "@/stores/auth/auth-store";
import { typeInto } from "./composer-editor-dom-support";

const answers = vi.hoisted(() => ({
  harnesses: [] as ReadonlyArray<GuiHarnessOption>,
  providers: [] as ReadonlyArray<ProviderCliState>,
  catalogue: undefined as SandboxCatalogue | undefined,
  /** The host the chat's tab is bound to. */
  tabHostId: "host-local",
  /** This renderer's own host id; `null` where it knows no local host. */
  localHostId: null as string | null,
  /** The tab host's client, whose `drafts.putBlob` is observed. */
  client: null as FileAttachmentUploadClient | null,
  /** The last document the editor reported through the draft hook. */
  document: null as JsonContent | null,
  /** The mounted editor's handle, held by the forwarding wrapper below. */
  editorHandle: null as ComposerPromptEditorHandle | null,
  /** The pending restore's confirmation endpoint, installed by ChatComposer. */
  confirm: null as (() => void) | null,
  awaitsAccess: undefined as ChatAccessWait | undefined,
  openingDraft: undefined as OpeningChatDraft | undefined,
  attachFiles: null as ((files: ReadonlyArray<File>) => void) | null,
}));

const imageIngestToggle = vi.hoisted(() => ({ useReal: false }));

const host = vi.hoisted(() => ({
  requestWithOptions: vi.fn<FileAttachmentUploadClient["requestWithOptions"]>(),
}));

const fileDrops = vi.hoisted(() => ({
  resolveDroppedFilePaths:
    vi.fn<(files: ReadonlyArray<File>) => Promise<string[]>>(),
  copyDroppedFilePaths:
    vi.fn<(paths: ReadonlyArray<string>) => Promise<string[]>>(),
  readNativeClipboardFilePaths: vi.fn<() => Promise<string[]>>(),
}));

const toasts = vi.hoisted(() => ({ error: vi.fn() }));

vi.mock("@/lib/reportable-error-toast", () => ({
  reportableErrorToast: toasts.error,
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
};

vi.mock("@/hooks/harnesses/use-gui-harness-catalog", () => ({
  useGuiHarnessesQueryForClient: () => ({
    data: { harnesses: answers.harnesses },
  }),
  useGuiHarnessModelsQueryForClient: (_client: unknown, harnessId: string) => ({
    data: MODELS[harnessId],
  }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-traycer-models-query", () => ({
  useSandboxTraycerModels: () => ({ data: undefined }),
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
    isFetching: false,
    refetch: () => undefined,
  }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", () => ({
  useSandboxHostListed: () => false,
  useSandboxRow: () => undefined,
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: () => null }),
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
vi.mock("@/components/chat/composer/use-chat-composer-submit", async () => {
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
vi.mock("@/components/chat/composer/provider-reauth-banner", () => ({
  ProviderReauthBanner: () => null,
}));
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
vi.mock("@/components/chat/composer/picker/use-composer-picker-items", () => ({
  useComposerPickerItems: () => undefined,
}));
vi.mock("@/lib/layout-overrides", () => ({
  useReadingWidthStyle: () => ({ className: "", maxWidth: "100%" }),
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({ fileDrops }),
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => answers.client,
}));
vi.mock(
  import("@/components/epic-canvas/hooks/use-tab-host-id"),
  async (importOriginal) => ({
    ...(await importOriginal()),
    useTabHostId: () => answers.tabHostId,
  }),
);
vi.mock("@/hooks/host/use-reactive-local-host-id", () => ({
  useReactiveLocalHostId: () => answers.localHostId,
}));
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

const EMPTY_DOCUMENT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph" }],
};

// The document the editor reports is the one thing read back from the draft;
// the draft store, mirror and host are not what this file is about.
vi.mock("@/components/chat/composer/use-chat-composer-draft", () => ({
  useChatComposerDraft: () => {
    const [draftContent, setDraftContent] =
      useState<JsonContent>(EMPTY_DOCUMENT);
    return {
      heardClear: 0,
      initialContent: EMPTY_DOCUMENT,
      initialSelection: null,
      draftContent,
      draftHasText: true,
      draftHasImages: false,
      draftHasFiles: containsFileAttachments(draftContent),
      draftHasPendingFile: containsPendingFileAttachment(draftContent),
      handleDocumentChange: (content: JsonContent) => {
        answers.document = content;
        setDraftContent(content);
      },
      handleSelectionChange: () => undefined,
    };
  },
}));
vi.mock("@/hooks/drafts/use-chat-composer-draft-authority", () => ({
  useChatComposerDraftAuthority: () => ({ noteEdit: () => undefined }),
}));
// The real editor behind a wrapper that only keeps its handle: whether the
// editor has finished initializing is `isReady()`, which is what a path or file
// insertion asks, and the composer does not hand its ref out.
vi.mock(
  "@/components/chat/composer/composer-prompt-editor",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/chat/composer/composer-prompt-editor")
      >();
    const HandleKeepingEditor = forwardRef<
      ComposerPromptEditorHandle,
      ComponentProps<typeof actual.ComposerPromptEditor>
    >((props, ref) => {
      const keepHandle = useCallback(
        (handle: ComposerPromptEditorHandle | null): void => {
          answers.editorHandle = handle;
          if (typeof ref === "function") ref(handle);
          else if (ref !== null) ref.current = handle;
        },
        [ref],
      );
      return <actual.ComposerPromptEditor {...props} ref={keepHandle} />;
    });
    HandleKeepingEditor.displayName = "HandleKeepingEditor";
    return { ...actual, ComposerPromptEditor: HandleKeepingEditor };
  },
);
vi.mock("@/hooks/composer/use-composer-dictation", () => ({
  useComposerDictation: () => ({
    dictationControl: null,
    dictationPreparing: false,
  }),
}));
vi.mock(
  "@/hooks/composer/use-composer-pending-image-ingest",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/composer/use-composer-pending-image-ingest")
      >();
    return {
      ...actual,
      useComposerPendingImageIngest: (
        args: Parameters<typeof actual.useComposerPendingImageIngest>[0],
      ) =>
        imageIngestToggle.useReal
          ? actual.useComposerPendingImageIngest(args)
          : {
              ingestPastedComposerImages: () => undefined,
              reingestPendingImages: () => undefined,
              noteContentImages: () => undefined,
            },
    };
  },
);
vi.mock(
  "@/components/chat/composer/use-composer-reingest-on-replacement",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/chat/composer/use-composer-reingest-on-replacement")
      >();
    return {
      ...actual,
      useComposerReingestOnReplacement: (
        args: Parameters<typeof actual.useComposerReingestOnReplacement>[0],
      ) =>
        imageIngestToggle.useReal
          ? actual.useComposerReingestOnReplacement(args)
          : undefined,
    };
  },
);
vi.mock(
  "@/components/chat/composer/use-profile-rate-limit-switch-prompt",
  () => ({
    useProfileRateLimitSwitchPrompt: () => ({
      kind: "hidden",
      dismiss: () => undefined,
    }),
  }),
);
vi.mock(
  "@/components/chat/fallback/use-settled-routing-card-offers-switch",
  () => ({ useComposerRateLimitAdvisory: () => null }),
);
vi.mock("@/hooks/providers/use-refresh-providers-list-on-turn", () => ({
  useRefreshProvidersListOnTurn: () => undefined,
}));
vi.mock(
  "@/components/chat/composer/use-task-profile-rate-limit-switch",
  () => ({
    useTaskProfileRateLimitSwitch: () => ({
      affectedChatCount: 0,
      switchOtherTaskChats: () => undefined,
    }),
  }),
);
vi.mock("@/components/chat/fallback/chat-composer-fallback-banners", () => ({
  ChatComposerFallbackBanners: () => null,
}));
vi.mock("@/components/chat/composer/chat-composer-banner-portal", () => ({
  ChatComposerBannerPortal: () => null,
}));
vi.mock("@/components/onboarding/first-task-guide", () => ({
  FirstTaskChatGuide: () => null,
}));
vi.mock("@/components/chat/composer/composer-attachment-drop-zone", () => ({
  ComposerAttachmentDropZone: (props: { readonly children: ReactNode }) =>
    props.children,
}));
// The shell's frame and strip are not under test; its editor slot is, and so is
// what the toolbar is told: `attachmentPending` is the composer's own send hold
// (every ingest the paste hook runs, or a file node still unconfirmed), and the
// stand-in toolbar below shows it. The frame's own drop affordance is marked, so
// a test can see whether the composer drew one of its own.
vi.mock(
  "@/components/home/composer/composer-shell",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/home/composer/composer-shell")
    >()),
    ComposerShell: (props: {
      readonly editor: ReactNode;
      readonly toolbar: ReactNode;
      readonly dragOverlayVariant: string | null;
    }) => (
      <>
        {props.dragOverlayVariant === null ? null : (
          <span data-testid="composer-frame-overlay" />
        )}
        {props.editor}
        {props.toolbar}
      </>
    ),
  }),
);
vi.mock("@/components/chat/composer/chat-composer-toolbar-slot", () => ({
  ChatComposerToolbarSlot: (props: {
    readonly attachmentPending: boolean;
    readonly onAttachFiles: (files: ReadonlyArray<File>) => void;
  }) => {
    answers.attachFiles = props.onAttachFiles;
    return (
      <span
        data-testid="composer-attachment-pending"
        data-busy={String(props.attachmentPending)}
      />
    );
  },
}));
vi.mock("@/components/chat/segments/steer-settings-conflict-dialog", () => ({
  SteerSettingsConflictDialog: () => null,
}));

import { useComposerDropScope } from "@/components/chat/composer/composer-drop-scope";
import { FILE_DROP_OVERLAY_CONTENT } from "@/components/home/composer/composer-drop-overlay-content";
import { NO_PROVIDER_FALLBACK } from "@/components/chat/fallback/fallback-state";
import { ChatComposer } from "@/components/chat/composer/chat-composer";

const REPORT_PATH = "/Users/someone/report.pdf";

const RESTING: RestingChatSandbox = {
  kind: "resting",
  sandbox: sandboxSummaryFixture({
    id: "sbx-1",
    hostId: "sandbox-1",
    state: "suspended",
    displayName: "e2e-sbx",
  }),
  configuration: { kind: "personal" },
};

const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "traycer",
  model: "claude-sonnet-5.5",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

let queryClient = new QueryClient();
let signIn: RealSignInBinding | null = null;
let imagePartitionSequence = 0;

beforeEach(() => {
  installFreshIndexedDb();
  imagePartitionSequence += 1;
  vi.stubGlobal("runnerHost", {
    windows: { windowId: `remote-file-drop-test-${imagePartitionSequence}` },
  });
  queryClient = new QueryClient();
  answers.harnesses = [harnessRow("traycer", {})];
  answers.providers = [providerRow("traycer", null)];
  answers.tabHostId = "host-local";
  installHostDirectoryRows([sandboxHostEntry("host-local", null)]);
  answers.localHostId = null;
  answers.document = null;
  answers.editorHandle = null;
  answers.confirm = null;
  answers.openingDraft = undefined;
  answers.awaitsAccess = undefined;
  answers.attachFiles = null;
  imageIngestToggle.useReal = false;
  resetLandingImageBudgetReservationsForTesting();
  host.requestWithOptions.mockReset();
  host.requestWithOptions.mockResolvedValue({ ok: true });
  answers.client = {
    ...UNUSED_REQUESTER,
    getActiveHostId: () => answers.tabHostId,
    requestWithOptions: host.requestWithOptions,
  };
  toasts.error.mockClear();
  fileDrops.resolveDroppedFilePaths.mockReset();
  fileDrops.resolveDroppedFilePaths.mockResolvedValue([REPORT_PATH]);
  fileDrops.copyDroppedFilePaths.mockReset();
  fileDrops.copyDroppedFilePaths.mockImplementation((paths) =>
    Promise.resolve([...paths]),
  );
  fileDrops.readNativeClipboardFilePaths.mockReset();
  fileDrops.readNativeClipboardFilePaths.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  resetHostDirectoryRows();
  signIn?.dispose();
  signIn = null;
  useAuthStore.getState().setSignedOut();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function composerElement(
  restingSandbox: RestingChatSandbox | null,
  options: {
    readonly taskId?: string;
    readonly openingDraft?: OpeningChatDraft;
    readonly awaitsAccess?: ChatAccessWait | undefined;
  },
) {
  const taskId = options.taskId ?? "chat-remote-drop";
  const draft = Object.hasOwn(options, "openingDraft")
    ? options.openingDraft
    : answers.openingDraft;
  return (
    <ChatComposer
      taskId={taskId}
      isActive
      sendDisabled={false}
      sendDisabledHint={null}
      sendDisabledNotice="toast"
      mentionRoots={[]}
      runWorkingDirectory={null}
      fallbackToGlobalMentionRoots={false}
      currentEpicId="epic-1"
      viewTabId="tab-1"
      settingsSeed={SETTINGS}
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
      restingSandbox={restingSandbox}
      openingDraft={draft}
      awaitsAccess={
        Object.hasOwn(options, "awaitsAccess")
          ? options.awaitsAccess
          : answers.awaitsAccess
      }
    />
  );
}

async function mountComposer(
  restingSandbox: RestingChatSandbox | null,
): Promise<HTMLElement> {
  render(
    <QueryClientProvider client={queryClient}>
      {composerElement(restingSandbox, {})}
    </QueryClientProvider>,
  );
  const editor = await screen.findByTestId("composer-editor");
  await waitFor(() => expect(answers.editorHandle?.isReady()).toBe(true));
  return editor;
}

/** What the box waits for: its new task, or the yes of a chat on screen. */
type PendingFor = "openingDraft" | "awaitsAccess";

async function mountPendingComposer(pendingFor: PendingFor): Promise<{
  readonly editor: HTMLElement;
  readonly confirmAndResume: () => void;
  /** The chat's session takes the box over, and asks the same itself. */
  readonly waitOnThroughSession: () => void;
  readonly close: () => void;
  readonly addOrdinarySibling: () => void;
}> {
  const onConfirmation: ChatAccessWait["onConfirmation"] = (confirm) => {
    answers.confirm = confirm;
    return () => {
      answers.confirm = null;
    };
  };
  if (pendingFor === "awaitsAccess") answers.awaitsAccess = { onConfirmation };
  else
    answers.openingDraft = {
      unsent: {
        start: null,
        startSelection: null,
        hold: () => {},
        holdSelection: () => {},
        placeholder: null,
        sendOnly: false,
      },
      mayEdit: () => true,
      onConfirmation,
    };
  const view = render(
    <QueryClientProvider client={queryClient}>
      {composerElement(null, {})}
    </QueryClientProvider>,
  );
  const editor = await screen.findByTestId("composer-editor");
  await waitFor(() => expect(answers.editorHandle?.isReady()).toBe(true));
  return {
    editor,
    confirmAndResume: () => {
      act(() => answers.confirm?.());
      // The owner consumes the one-shot binding once the live chat is exact.
      answers.openingDraft = undefined;
      answers.awaitsAccess = undefined;
      view.rerender(
        <QueryClientProvider client={queryClient}>
          {composerElement(null, {})}
        </QueryClientProvider>,
      );
    },
    waitOnThroughSession: () => {
      answers.awaitsAccess = { onConfirmation };
      view.rerender(
        <QueryClientProvider client={queryClient}>
          {composerElement(null, {})}
        </QueryClientProvider>,
      );
    },
    close: view.unmount,
    addOrdinarySibling: () => {
      view.rerender(
        <QueryClientProvider client={queryClient}>
          <>
            {composerElement(null, {})}
            {composerElement(null, {
              taskId: "sentinel-chat",
              openingDraft: undefined,
              awaitsAccess: undefined,
            })}
          </>
        </QueryClientProvider>,
      );
    },
  };
}

function pasteRichImage(
  editor: HTMLElement,
  args: {
    readonly id: string;
    readonly fileName: string;
    readonly bytes: string;
  },
): void {
  const imageContent: JsonContent = {
    type: "doc",
    content: [
      {
        type: "imageAttachment",
        attrs: {
          id: args.id,
          fileName: args.fileName,
          b64content: btoa(args.bytes),
          mimeType: "image/png",
          size: args.bytes.length,
        },
      },
    ],
  };
  const html = buildComposerClipboardHtml(imageContent, "");
  fireEvent.paste(editor, {
    clipboardData: {
      files: [],
      items: [],
      types: ["text/html"],
      getData: (type: string) => (type === "text/html" ? html : ""),
    },
  });
}

/** A pane that is one drop zone for the composer inside it, with a transcript beside it. */
function DropPane(props: { readonly children: ReactNode }) {
  const scope = useComposerDropScope();
  return (
    <div data-testid="pane" className="relative" {...scope.zoneProps}>
      <div data-testid="transcript" />
      {scope.provide(props.children)}
      {scope.overlay}
    </div>
  );
}

function dropReport(editor: HTMLElement): void {
  fireEvent.drop(editor, {
    dataTransfer: fileTransfer([pdfFile("report.pdf")]),
  });
}

function pasteReport(editor: HTMLElement): void {
  fireEvent.paste(editor, {
    clipboardData: fileTransfer([pdfFile("report.pdf")]),
  });
}

function fileNameFromRequest(request: unknown): string | null {
  if (typeof request !== "object" || request === null) return null;
  if (!("fileName" in request)) return null;
  return typeof request.fileName === "string" ? request.fileName : null;
}

/**
 * Resolves once nothing a gesture started is still running, so that an
 * assertion that something did NOT happen is made when no job is left that
 * could still make it happen: the composer's send hold is released (path
 * resolution, file hashing and image ingest are over), and no file node in the
 * document is still `uploading` (an upload starts once its node is inserted,
 * which is after hashing, and outlives the hold).
 */
async function settled(): Promise<void> {
  await waitFor(() =>
    expect(
      screen
        .getByTestId("composer-attachment-pending")
        .getAttribute("data-busy"),
    ).toBe("false"),
  );
  await waitFor(() => {
    for (const node of nodesOfType(answers.document, "fileAttachment")) {
      const id = node.attrs?.id;
      expect(
        typeof id === "string" && readFileAttachmentUploadStatus(id),
      ).not.toBe("uploading");
    }
  });
}

async function expectUploaded(): Promise<void> {
  await waitFor(() => expect(host.requestWithOptions).toHaveBeenCalledTimes(1));
  const [method, request] = host.requestWithOptions.mock.calls[0];
  expect(method).toBe("drafts.putBlob");
  expect(request).toMatchObject({
    kind: "file",
    fileName: "report.pdf",
    mediaType: "application/pdf",
  });
  await waitFor(() =>
    expect(
      nodesOfType(answers.document, "fileAttachment").map(
        (node) => node.attrs?.fileName,
      ),
    ).toEqual(["report.pdf"]),
  );
  await settled();
  expect(typedPathSpans(answers.document)).toEqual([]);
  expect(toasts.error).not.toHaveBeenCalled();
}

describe("a file dropped or pasted into a regular chat's composer", () => {
  it.each([
    { pendingFor: "openingDraft", gesture: "drop" },
    { pendingFor: "openingDraft", gesture: "paste" },
    { pendingFor: "openingDraft", gesture: "picker" },
    { pendingFor: "awaitsAccess", gesture: "drop" },
    { pendingFor: "awaitsAccess", gesture: "paste" },
    { pendingFor: "awaitsAccess", gesture: "picker" },
  ] as const)(
    "keeps a $gesture file visible without uploading before confirmation: $pendingFor",
    async ({ pendingFor, gesture }) => {
      answers.localHostId = "host-elsewhere";
      const { editor, confirmAndResume, addOrdinarySibling } =
        await mountPendingComposer(pendingFor);
      const releasePendingPut = Promise.withResolvers<void>();
      let confirmed = false;
      let sentinelAttached = false;
      const sentFileNames: string[] = [];
      host.requestWithOptions.mockImplementation(async (method, request) => {
        if (method === "drafts.putBlob") {
          const fileName = fileNameFromRequest(request);
          if (fileName !== null) sentFileNames.push(fileName);
          if (fileName === "report.pdf") {
            await releasePendingPut.promise;
          }
        }
        return { ok: true };
      });
      if (gesture === "drop") dropReport(editor);
      else if (gesture === "paste") pasteReport(editor);
      else answers.attachFiles?.([pdfFile("report.pdf")]);

      // Hashing and inserting the pending chip are local. No attachment bytes
      // leave the window until this task is adopted.
      await screen.findByLabelText("Attached file report.pdf");
      expect(answers.confirm).toEqual(expect.any(Function));

      try {
        addOrdinarySibling();
        answers.attachFiles?.([pdfFile("sentinel.pdf")]);
        sentinelAttached = true;
        await waitFor(() => {
          expect(sentFileNames).toEqual(["sentinel.pdf"]);
        });

        // Confirmation admits the held upload after the ordinary file has
        // already completed its turn through the shared upload queue.
        confirmAndResume();
        confirmed = true;
        releasePendingPut.resolve();
        await waitFor(() => {
          expect(sentFileNames).toEqual(["sentinel.pdf", "report.pdf"]);
        });
        expect(host.requestWithOptions).toHaveBeenCalledTimes(2);
      } finally {
        if (!confirmed) confirmAndResume();
        releasePendingPut.resolve();
        if (sentinelAttached) {
          await waitFor(() =>
            expect(host.requestWithOptions).toHaveBeenCalledTimes(2),
          );
        }
      }
    },
  );

  it("uploads a file added before the chat arrived once its session hears the yes", async () => {
    answers.localHostId = "host-elsewhere";
    const { editor, confirmAndResume, waitOnThroughSession } =
      await mountPendingComposer("awaitsAccess");
    dropReport(editor);
    await screen.findByLabelText("Attached file report.pdf");

    waitOnThroughSession();
    expect(host.requestWithOptions).not.toHaveBeenCalled();
    confirmAndResume();

    await expectUploaded();
  });

  it("keeps typing responsive during a large pending file and uploads the same editor after confirmation", async () => {
    answers.localHostId = "host-elsewhere";
    const { editor, confirmAndResume, addOrdinarySibling } =
      await mountPendingComposer("openingDraft");
    const releasePendingPut = Promise.withResolvers<void>();
    let confirmed = false;
    let sentinelAttached = false;
    const sentFileNames: string[] = [];
    host.requestWithOptions.mockImplementation(async (method, request) => {
      if (method === "drafts.putBlob") {
        const fileName = fileNameFromRequest(request);
        if (fileName !== null) sentFileNames.push(fileName);
        if (fileName === "large-report.pdf") {
          await releasePendingPut.promise;
        }
      }
      return { ok: true };
    });
    const largeFile = new File(
      [new Uint8Array(2 * 1024 * 1024)],
      "large-report.pdf",
      { type: "application/pdf" },
    );
    answers.attachFiles?.([largeFile]);
    await screen.findByLabelText("Attached file large-report.pdf");

    typeInto(editor, "typed while the file is pending");
    expect(JSON.stringify(answers.editorHandle?.getJSON())).toContain(
      "typed while the file is pending",
    );

    try {
      addOrdinarySibling();
      await waitFor(() =>
        expect(screen.getAllByTestId("composer-editor")).toHaveLength(2),
      );
      answers.attachFiles?.([pdfFile("sentinel.pdf")]);
      sentinelAttached = true;
      await waitFor(() => {
        expect(sentFileNames).toEqual(["sentinel.pdf"]);
      });

      confirmAndResume();
      confirmed = true;
      releasePendingPut.resolve();
      await waitFor(() => {
        expect(sentFileNames).toEqual(["sentinel.pdf", "large-report.pdf"]);
      });
      expect(JSON.stringify(answers.editorHandle?.getJSON())).toContain(
        "typed while the file is pending",
      );
    } finally {
      if (!confirmed) confirmAndResume();
      releasePendingPut.resolve();
      if (sentinelAttached) {
        await waitFor(() =>
          expect(host.requestWithOptions).toHaveBeenCalledTimes(2),
        );
      }
    }
  });

  it("drops pending file bytes without uploading when task creation is abandoned", async () => {
    answers.localHostId = "host-elsewhere";
    const { editor, close } = await mountPendingComposer("openingDraft");
    dropReport(editor);
    await screen.findByLabelText("Attached file report.pdf");
    expect(host.requestWithOptions).not.toHaveBeenCalled();

    close();
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(host.requestWithOptions).not.toHaveBeenCalled();
  });

  it("ends the upload of a file whose chat is refused before it is sent", async () => {
    answers.localHostId = "host-elsewhere";
    const { editor, close } = await mountPendingComposer("awaitsAccess");
    dropReport(editor);
    await screen.findByLabelText("Attached file report.pdf");
    const id = nodesOfType(answers.document, "fileAttachment")[0]?.attrs?.id;
    if (typeof id !== "string") throw new Error("expected the file's node");

    close();

    await waitFor(() =>
      expect(readFileAttachmentUploadStatus(id)).toBe("cancelled"),
    );
    expect(host.requestWithOptions).not.toHaveBeenCalled();
  });

  it("does not persist a pasted image before confirmation, and routes it once after", async () => {
    imageIngestToggle.useReal = true;
    const { editor, confirmAndResume } =
      await mountPendingComposer("openingDraft");
    pasteRichImage(editor, {
      id: "clipboard-image",
      fileName: "clipboard.png",
      bytes: "pending-image-bytes",
    });

    await waitFor(() =>
      expect(
        nodesOfType(answers.editorHandle?.getJSON() ?? null, "imageAttachment"),
      ).toHaveLength(1),
    );
    // The inline representation remains usable in the editor while pending.
    // The durable image store and the host draft-blob route are both untouched.
    expect(
      nodesOfType(answers.editorHandle?.getJSON() ?? null, "imageAttachment")[0]
        ?.attrs,
    ).toMatchObject({ b64content: btoa("pending-image-bytes") });
    // Let the background image path drain. If it started before confirmation,
    // a byte write would now be observable even though the node still renders.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(await imageHashKeys()).toEqual([]);
    expect(host.requestWithOptions).not.toHaveBeenCalled();

    confirmAndResume();
    await waitFor(async () => {
      expect(await imageHashKeys()).toHaveLength(1);
    });
    expect(host.requestWithOptions).not.toHaveBeenCalled();
    const confirmedImage = nodesOfType(
      answers.editorHandle?.getJSON() ?? null,
      "imageAttachment",
    )[0];
    expect(typeof confirmedImage.attrs?.hash).toBe("string");
  });

  it("keeps a binary image paste in memory until the task is adopted", async () => {
    imageIngestToggle.useReal = true;
    const { editor, confirmAndResume } =
      await mountPendingComposer("openingDraft");
    const imageBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const imageFile = new File([imageBytes], "binary-paste.png", {
      type: "image/png",
    });
    fireEvent.paste(editor, { clipboardData: fileTransfer([imageFile]) });

    await waitFor(() =>
      expect(
        nodesOfType(answers.editorHandle?.getJSON() ?? null, "imageAttachment"),
      ).toHaveLength(1),
    );
    expect(
      nodesOfType(answers.editorHandle?.getJSON() ?? null, "imageAttachment")[0]
        ?.attrs,
    ).toMatchObject({ b64content: btoa(String.fromCharCode(...imageBytes)) });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(await imageHashKeys()).toEqual([]);
    expect(host.requestWithOptions).not.toHaveBeenCalled();

    confirmAndResume();
    await waitFor(async () => expect(await imageHashKeys()).toHaveLength(1));
    expect(host.requestWithOptions).not.toHaveBeenCalled();
    const confirmedImage = nodesOfType(
      answers.editorHandle?.getJSON() ?? null,
      "imageAttachment",
    )[0];
    expect(typeof confirmedImage.attrs?.hash).toBe("string");
  });

  it("keeps a pasted image only in the editor's memory when the tab closes before confirmation", async () => {
    imageIngestToggle.useReal = true;
    const { editor, close } = await mountPendingComposer("openingDraft");
    pasteRichImage(editor, {
      id: "closing-clipboard-image",
      fileName: "closing.png",
      bytes: "closing-image-bytes",
    });
    await waitFor(() =>
      expect(
        nodesOfType(answers.editorHandle?.getJSON() ?? null, "imageAttachment"),
      ).toHaveLength(1),
    );
    expect(
      nodesOfType(answers.editorHandle?.getJSON() ?? null, "imageAttachment")[0]
        ?.attrs,
    ).toMatchObject({ b64content: btoa("closing-image-bytes") });
    close();
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(await imageHashKeys()).toEqual([]);
    expect(host.requestWithOptions).not.toHaveBeenCalled();
  });

  it.each(["file", "native"] as const)(
    "inserts a resolved %s path while the original sign-in remains current",
    async (kind) => {
      const realSignIn = await createRealSignInBinding();
      signIn = realSignIn;
      answers.localHostId = "host-local";
      fileDrops.readNativeClipboardFilePaths.mockResolvedValue([REPORT_PATH]);
      render(
        <HostRuntimeContext.Provider value={realSignIn.binding}>
          <QueryClientProvider client={queryClient}>
            {composerElement(null, {})}
          </QueryClientProvider>
        </HostRuntimeContext.Provider>,
      );
      const editor = await screen.findByTestId("composer-editor");
      await waitFor(() => expect(answers.editorHandle?.isReady()).toBe(true));
      if (kind === "native") {
        fireEvent.paste(editor, { clipboardData: emptyTransfer() });
      } else {
        fireEvent.drop(editor, {
          dataTransfer: fileTransfer([pdfFile("report.pdf")]),
        });
      }
      await waitFor(() =>
        expect(typedPathSpans(answers.document)).toEqual([REPORT_PATH]),
      );
      await settled();
      expect(host.requestWithOptions).not.toHaveBeenCalled();
      expect(toasts.error).not.toHaveBeenCalled();
    },
  );

  it.each(["file", "uri", "native"] as const)(
    "releases a held %s path without inserting or notifying after re-entry",
    async (kind) => {
      const realSignIn = await createRealSignInBinding();
      signIn = realSignIn;
      answers.localHostId = "host-local";
      render(
        <HostRuntimeContext.Provider value={realSignIn.binding}>
          <QueryClientProvider client={queryClient}>
            {composerElement(null, {})}
          </QueryClientProvider>
        </HostRuntimeContext.Provider>,
      );
      const editor = await screen.findByTestId("composer-editor");
      await waitFor(() => expect(answers.editorHandle?.isReady()).toBe(true));
      const started = Promise.withResolvers<void>();
      const result = Promise.withResolvers<string[]>();
      const held = () => {
        started.resolve();
        return result.promise;
      };
      if (kind === "file")
        fileDrops.resolveDroppedFilePaths.mockImplementation(held);
      else if (kind === "uri")
        fileDrops.copyDroppedFilePaths.mockImplementation(held);
      else fileDrops.readNativeClipboardFilePaths.mockImplementation(held);
      const on = vi.spyOn(Editor.prototype, "on");
      const off = vi.spyOn(Editor.prototype, "off");
      if (kind === "native") {
        fireEvent.paste(editor, { clipboardData: emptyTransfer() });
      } else {
        fireEvent.drop(editor, {
          dataTransfer:
            kind === "file"
              ? fileTransfer([pdfFile("report.pdf")])
              : uriOnlyTransfer("file:///repo/report.pdf"),
        });
      }
      try {
        await started.promise;
        await act(async () => {
          await realSignIn.reenter();
        });
      } finally {
        result.resolve(kind === "uri" ? [] : [REPORT_PATH]);
      }
      await settled();
      expect(typedPathSpans(answers.document)).toEqual([]);
      expect(nodesOfType(answers.document, "fileAttachment")).toEqual([]);
      expect(host.requestWithOptions).not.toHaveBeenCalled();
      expect(toasts.error).not.toHaveBeenCalled();
      expect(
        on.mock.calls.filter(([event]) => event === "transaction"),
      ).toHaveLength(1);
      expect(
        off.mock.calls.filter(([event]) => event === "transaction"),
      ).toHaveLength(1);
    },
  );

  it("keeps an unconfirmed file removable after the same user signs in again", async () => {
    const realSignIn = await createRealSignInBinding();
    signIn = realSignIn;
    answers.localHostId = "host-elsewhere";
    render(
      <HostRuntimeContext.Provider value={realSignIn.binding}>
        <QueryClientProvider client={queryClient}>
          {composerElement(null, {})}
        </QueryClientProvider>
      </HostRuntimeContext.Provider>,
    );
    const editor = await screen.findByTestId("composer-editor");
    await waitFor(() => expect(answers.editorHandle?.isReady()).toBe(true));
    const file = pdfFile("report.pdf");
    const read = file.arrayBuffer.bind(file);
    const readingUpload = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let reads = 0;
    Object.defineProperty(file, "arrayBuffer", {
      value: async () => {
        reads += 1;
        if (reads === 2) {
          readingUpload.resolve();
          await release.promise;
        }
        return read();
      },
    });
    fireEvent.drop(editor, { dataTransfer: fileTransfer([file]) });
    try {
      await readingUpload.promise;
      await act(async () => {
        await realSignIn.reenter();
      });
    } finally {
      release.resolve();
    }
    await waitFor(() => {
      expect(
        document
          .querySelector('[data-composer-chip="file-attachment"]')
          ?.getAttribute("data-file-attachment-state"),
      ).toBe("unconfirmed");
    });
    expect(
      screen
        .getByTestId("composer-attachment-pending")
        .getAttribute("data-busy"),
    ).toBe("true");
    const remove = screen.getByRole("button", { name: "Remove report.pdf" });
    fireEvent.pointerMove(screen.getByLabelText("Attached file report.pdf"), {
      pointerType: "mouse",
    });
    expect(
      await screen.findByText(
        "This file hasn't finished uploading. Remove it and attach it again.",
      ),
    ).not.toBeNull();
    fireEvent.click(remove);
    await waitFor(() => {
      expect(
        screen
          .getByTestId("composer-attachment-pending")
          .getAttribute("data-busy"),
      ).toBe("false");
    });
    expect(host.requestWithOptions).not.toHaveBeenCalled();
    expect(toasts.error).not.toHaveBeenCalled();
  });

  it("is typed as a path when the chat's host is this machine, and nothing is uploaded", async () => {
    answers.localHostId = "host-local";
    const editor = await mountComposer(null);

    dropReport(editor);

    await waitFor(() =>
      expect(typedPathSpans(answers.document)).toEqual([REPORT_PATH]),
    );
    await settled();
    expect(nodesOfType(answers.document, "fileAttachment")).toEqual([]);
    expect(host.requestWithOptions).not.toHaveBeenCalled();
    expect(toasts.error).not.toHaveBeenCalled();
  });

  it("is uploaded as a file attachment when the chat's host is another machine, with no path typed", async () => {
    answers.localHostId = "host-elsewhere";
    const editor = await mountComposer(null);

    dropReport(editor);

    await expectUploaded();
  });

  it("is uploaded when this renderer knows no local host at all", async () => {
    const editor = await mountComposer(null);

    dropReport(editor);

    await expectUploaded();
  });

  it("is attached without an upload while the sandbox its turn runs on rests, though the chat's tab is on this machine", async () => {
    answers.localHostId = "host-local";
    const editor = await mountComposer(RESTING);

    dropReport(editor);

    await waitFor(() =>
      expect(
        nodesOfType(answers.document, "fileAttachment").map((node) => ({
          fileName: node.attrs?.fileName,
          uploadState: node.attrs?.uploadState,
        })),
      ).toEqual([{ fileName: "report.pdf", uploadState: null }]),
    );
    await settled();
    expect(host.requestWithOptions).not.toHaveBeenCalled();
    expect(typedPathSpans(answers.document)).toEqual([]);
    expect(toasts.error).not.toHaveBeenCalled();
  });

  it("is uploaded when it is pasted rather than dropped, on another machine", async () => {
    answers.localHostId = "host-elsewhere";
    const editor = await mountComposer(null);

    pasteReport(editor);

    await expectUploaded();
  });

  it("is typed as a path when it is pasted on this machine", async () => {
    answers.localHostId = "host-local";
    const editor = await mountComposer(null);

    pasteReport(editor);

    await waitFor(() =>
      expect(typedPathSpans(answers.document)).toEqual([REPORT_PATH]),
    );
    await settled();
    expect(nodesOfType(answers.document, "fileAttachment")).toEqual([]);
    expect(host.requestWithOptions).not.toHaveBeenCalled();
  });

  it("is uploaded when it is dropped on the pane's transcript, outside the composer, with only the pane drawing the affordance", async () => {
    answers.localHostId = "host-elsewhere";
    render(
      <QueryClientProvider client={queryClient}>
        <DropPane>{composerElement(null, {})}</DropPane>
      </QueryClientProvider>,
    );
    await screen.findByTestId("composer-editor");
    await waitFor(() => expect(answers.editorHandle?.isReady()).toBe(true));
    const transcript = screen.getByTestId("transcript");

    fireEvent.dragEnter(transcript, {
      dataTransfer: fileTransfer([pdfFile("report.pdf")]),
    });

    expect(
      screen.getAllByText(FILE_DROP_OVERLAY_CONTENT.files.title),
    ).toHaveLength(1);
    expect(screen.queryByTestId("composer-frame-overlay")).toBeNull();

    dropReport(transcript);

    await expectUploaded();
  });
});
