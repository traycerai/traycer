import { EpicSurfaceActiveContext } from "@/components/epic-tabs/epic-surface-route-context";
import type { ModelOption } from "@/components/home/data/landing-options";
import { useRef, useState } from "react";
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  fireEvent,
  act,
  cleanup,
  render,
  screen,
  waitFor,
  type RenderResult,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { BrowserAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import {
  readNewConversationAnnotations,
  setNewConversationAnnotations,
} from "@/stores/epics/new-conversation-modal-store";

import type { ComposerBodyProps } from "@/components/home/composer/composer-body";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import { createComposerEditorIncarnation } from "@/lib/composer/composer-editor-incarnation";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import { SurfacePresentationBoundary } from "@/components/layout/surface-presentation-boundary";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { useInitialChatHandoffStore } from "@/stores/epics/initial-chat-handoff-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import * as writePressModule from "@/hooks/use-write-press";
import type { WritePress } from "@/hooks/use-write-press";
import { createAppQueryClient } from "@/lib/query-client";
import * as annotationImageAtoms from "@/lib/composer/annotation-image-atoms";
import type { AnnotationImageAtom } from "@/lib/composer/annotation-image-atoms";
import { HostRuntimeContext } from "@/lib/host/runtime";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import type { HostRpcRegistry } from "@/lib/host";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import { collectImageAtoms } from "@/lib/composer/image-atoms";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { resetDraftBlobTransportForTests } from "@/lib/drafts/draft-blob-transport";
import { useWorktreeIntentStagingStore } from "@/stores/worktree/worktree-intent-staging-store";
import { clearEpicCreateSeedPending } from "@/lib/worktree/pending-epic-create-seeds";
import {
  NewConversationModalBody,
  NewConversationModalHost,
} from "../new-conversation-modal";
import { NewConversationTransientContext } from "../new-conversation-transient-context";
import { Toaster } from "@/components/ui/sonner";
import { sha256Hex } from "@/lib/composer/landing-image-store";
import { attachedElement } from "@/components/canvas-artifact/__tests__/canvas-edit-test-support";
import {
  rememberAttachedCommentRevision,
  rememberAttachedCommentTid,
} from "@/stores/comments/attached-comment-revision-store";

vi.mock("@/hooks/sandboxes/use-sandbox-default-agent", () => ({
  useSandboxDefaultAgent: () => null,
}));
// Sandbox staging has its own suites (`composer/__tests__`): here the picker
// stages nothing and the send is never intercepted.
vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { hostOptionsFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  const options = hostOptionsFixture({ hosts: [] });
  return { useHostOptions: () => options };
});
vi.mock(
  "@/hooks/sandboxes/use-task-sandbox-placement",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/sandboxes/use-task-sandbox-placement")
    >()),
    useTaskSandboxHost: () => null,
  }),
);

vi.mock(
  "@/components/composer/use-sandbox-staging",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/composer/use-sandbox-staging")
    >()),
    useInTaskSandboxStagingSurface: () => null,
    useSandboxStagingTask: () => ({
      hosts: null,
      groups: [],
      collaborators: null,
    }),
    useSandboxStaging: () => null,
  }),
);
vi.mock("@/components/composer/use-staged-sandbox-send", () => ({
  useStagedSandboxSend: () => ({ intercept: () => false, line: null }),
  useStagedSandboxHandoff: () => undefined,
}));

vi.mock("sonner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("sonner")>();
  const error = vi.fn((...args: Parameters<typeof actual.toast.error>) =>
    actual.toast.error(...args),
  );
  const info = vi.fn((...args: Parameters<typeof actual.toast.info>) =>
    actual.toast.info(...args),
  );
  const toastWithSpies = Object.assign(
    (...args: Parameters<typeof actual.toast>) => actual.toast(...args),
    actual.toast,
    { error, info },
  );
  return { ...actual, toast: toastWithSpies };
});

/**
 * The new-conversation modal's browser-annotation sidecar: the cards a
 * selection sent to "New chat" brought along, the strip that shows them, and
 * the create that carries them.
 */

const DIRTY_CONTENT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "dirty" }] }],
};

const EPIC_ID = "epic-byhash";
const HOST_ID = "host-byhash";
const USER_ID = "user-byhash";

/** The slice of the `epic.createChat` request this suite reads back. */
interface RecordedInitialMessage {
  readonly content: JsonContent;
  readonly attachmentsByHash?: boolean;
  readonly browserAnnotations?: ReadonlyArray<BrowserAnnotationRecord>;
  readonly sentFromHostId?: string | null;
}

interface RecordedCreateChatRequest {
  readonly chatId: string;
  readonly hostId: string;
  readonly deferWorktreeProvisioning?: boolean;
  readonly initialMessage?: RecordedInitialMessage | null;
}

function sentInitialMessage(
  request: RecordedCreateChatRequest,
): RecordedInitialMessage {
  const message = request.initialMessage;
  if (message === null || message === undefined) {
    throw new Error("the modal dispatched a create with no initial message");
  }
  return message;
}

const testState = vi.hoisted(() => ({
  createChat: vi.fn<(request: RecordedCreateChatRequest) => Promise<unknown>>(),
  createRequests: [] as RecordedCreateChatRequest[],
  putBlobRequests: [] as Array<{ readonly method: string }>,
  bodySubmit: null as (() => void) | null,
  installEditor: null as ((content: JsonContent) => void) | null,
  onSubmitted: vi.fn<() => void>(),
  // The directory's LOCAL host id - the machine typing, distinct from
  // `HOST_ID` (the target host the chat is created on).
  getLocalHostId: vi.fn<() => string | null>(() => "host-local-typing"),
}));

vi.mock("@/components/home/composer/composer-body", async () => {
  const React = await import("react");
  return {
    ComposerBody: (props: ComposerBodyProps) => {
      testState.bodySubmit = props.onSubmit;
      testState.installEditor = (content) => {
        props.editorRef.current = editorHandle(content);
      };
      return React.createElement(
        "div",
        null,
        props.topBanner,
        props.attachmentsStrip,
        React.createElement(
          "button",
          {
            type: "button",
            disabled: !props.canSubmit,
            onClick: props.onSubmit,
          },
          "Send",
        ),
      );
    },
  };
});

function editorHandle(content: JsonContent): ComposerPromptEditorHandle {
  const editorIncarnation = createComposerEditorIncarnation();
  let current = content;
  return {
    isReady: () => true,
    getEditorIncarnation: () => editorIncarnation,
    hasFocus: () => false,
    focus: () => undefined,
    focusAtEnd: () => undefined,
    getJSON: () => current,
    isEmpty: () => false,
    clear: () => undefined,
    setContent: (next: JsonContent) => {
      current = next;
    },
    syncContent: () => undefined,
    projectHostDraft: (nextContent) => {
      current = nextContent;
      return true;
    },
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

type HostRequest = (
  method: string,
  params: RecordedCreateChatRequest,
) => Promise<unknown>;

/** The host's side of `epic.createChat`; these cases send it nothing else. */
const hostRequest: HostRequest = (method, params) => {
  if (method !== "epic.createChat") {
    return Promise.reject(new Error(`unexpected request: ${method}`));
  }
  testState.createRequests.push(params);
  return testState.createChat(params);
};

type PlacementTarget = {
  readonly resolvedHostId: string;
  readonly client: {
    readonly getActiveHostId: () => string;
    readonly request: HostRequest;
    readonly requestWithOptions: (
      method: string,
      params: unknown,
    ) => Promise<unknown>;
    readonly requestWithSignalRequiringHostMethodVersion: HostRequest;
  };
  readonly hostLabel: string;
  readonly isPinned: boolean;
  readonly namedHostDead: boolean;
};

/**
 * A placement target bound to `hostId`; its client answers only the create,
 * since these cases send the crop inline and upload nothing.
 */
function makePlacementTarget(
  hostId: string,
  hostLabel: string,
): PlacementTarget {
  return {
    resolvedHostId: hostId,
    client: {
      getActiveHostId: () => hostId,
      request: hostRequest,
      requestWithOptions: (method) => {
        if (method !== "drafts.putBlob")
          return Promise.reject(new Error(`unexpected request: ${method}`));
        testState.putBlobRequests.push({ method });
        return Promise.resolve({ ok: true });
      },
      // A create carrying a capture names the host line it needs.
      requestWithSignalRequiringHostMethodVersion: hostRequest,
    },
    hostLabel,
    isPinned: false,
    namedHostDead: false,
  };
}

let PLACEMENT_TARGET: PlacementTarget = makePlacementTarget(
  HOST_ID,
  "Byhash Host",
);

vi.mock("@/hooks/host/use-composer-placement", () => ({
  useEpicConversationPlacement: () => ({
    pin: {
      selection: null,
      honoredSelection: null,
      setSelection: () => undefined,
      resolvedHostId: PLACEMENT_TARGET.resolvedHostId,
      isPinned: false,
      latchOnFirstUse: () => undefined,
    },
    target: PLACEMENT_TARGET,
    submitTarget: PLACEMENT_TARGET,
    hostLabelFor: () => PLACEMENT_TARGET.hostLabel,
    followsEffective: true,
    nothingCanTake: false,
    ownerPending: false,
    thisComputerAllowed: true,
  }),
}));

// The mirror line reads the task's hosts and the host registry, which this
// suite's `@/lib/host` mock does not carry; it has its own suite
// (`composer-mirror-line.test.tsx`), so here it shows nothing.
const NO_MIRROR_LINE = vi.hoisted(() =>
  Object.freeze({ notice: null, markSeen: (): void => undefined }),
);
vi.mock("@/hooks/composer/use-composer-mirror-line", () => ({
  useComposerMirrorLine: () => NO_MIRROR_LINE,
}));

vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => HOST_ID,
}));

vi.mock("@/hooks/sandboxes/use-staged-send-sign-in-check", () => ({
  useStagedSendSignInCheck: () => ({
    check: () => null,
    beforeSend: () => Promise.resolve(null),
  }),
}));

vi.mock("@/hooks/providers/use-providers-list-query", () => ({
  useProvidersListForClient: () => ({
    status: "pending",
    data: undefined,
    isStale: true,
    fetchStatus: "idle",
  }),
}));

const packGate = vi.hoisted(() => ({ waiting: false }));
vi.mock("@/components/home/hooks/use-composer-toolbar-store", async () => {
  const { createStore } = await import("zustand/vanilla");
  type ToolbarAccount = {
    readonly harnessId: string;
    readonly profileId: string;
  };
  type ToolbarSelection = {
    readonly harnessId: string;
    readonly modelSlug: string;
    readonly profileId: string | null;
  };
  type ToolbarMockState = {
    readonly accountChosen: boolean;
    readonly defaultAccount: ToolbarAccount | null;
    readonly setAccountChosen: (chosen: boolean) => void;
    readonly setDefaultAccount: (account: ToolbarAccount | null) => void;
    readonly ultracode: boolean;
    readonly selection: ToolbarSelection;
    readonly values: {
      readonly selection: ToolbarSelection;
      readonly ultracode?: boolean;
      readonly permission?: string;
      readonly reasoning?: string;
      readonly serviceTier?: string;
    };
    readonly selectedModel: ModelOption | null;
    readonly permission: string;
    readonly reasoning: string;
    readonly serviceTier: string;
    readonly agentMode: string;
    readonly catalog: {
      readonly waitingForPack?: boolean;
      readonly hostId?: string | null;
      readonly harnesses: ReadonlyArray<string> | undefined;
      readonly modelsLoaded?: boolean;
      readonly modelsHarnessId?: string;
      readonly modelsProfileId?: string | null;
      readonly models?: ReadonlyArray<never>;
      readonly modelsFailed?: boolean;
    };
  };
  const emptyDefaultAccount: ToolbarAccount | null = null;
  const store = createStore<ToolbarMockState>((set, get) => ({
    accountChosen: false,
    defaultAccount: emptyDefaultAccount,
    setAccountChosen: (chosen: boolean) => {
      const state = get();
      const rawSelection = state.values.selection;
      const defaultAccount = state.defaultAccount;
      const defaultApplies =
        !chosen &&
        defaultAccount !== null &&
        rawSelection.profileId === null &&
        rawSelection.harnessId === defaultAccount.harnessId &&
        state.selection.harnessId === defaultAccount.harnessId;
      let presentedSelection = state.selection;
      if (defaultApplies) {
        presentedSelection = {
          ...state.selection,
          profileId: defaultAccount.profileId,
        };
      } else if (
        defaultAccount !== null &&
        state.selection.profileId === defaultAccount.profileId
      ) {
        presentedSelection = {
          ...state.selection,
          profileId: rawSelection.profileId,
        };
      }
      set({
        accountChosen: chosen,
        selection: presentedSelection,
      });
    },
    setDefaultAccount: (
      account: {
        readonly harnessId: string;
        readonly profileId: string;
      } | null,
    ) => {
      const state = get();
      const rawSelection = state.values.selection;
      const defaultApplies =
        !state.accountChosen &&
        account !== null &&
        rawSelection.profileId === null &&
        rawSelection.harnessId === account.harnessId &&
        state.selection.harnessId === account.harnessId;
      let presentedSelection = state.selection;
      if (defaultApplies) {
        presentedSelection = {
          ...state.selection,
          profileId: account.profileId,
        };
      } else if (
        state.defaultAccount !== null &&
        state.selection.profileId === state.defaultAccount.profileId
      ) {
        presentedSelection = {
          ...state.selection,
          profileId: rawSelection.profileId,
        };
      }
      set({
        defaultAccount: account,
        selection: presentedSelection,
      });
    },
    ultracode: false,
    selection: { harnessId: "claude", modelSlug: "sonnet", profileId: null },
    values: {
      selection: { harnessId: "claude", modelSlug: "sonnet", profileId: null },
    },
    selectedModel: null,
    permission: "supervised",
    reasoning: "medium",
    serviceTier: "",
    agentMode: "regular",
    catalog: {
      harnesses: [],
      get waitingForPack() {
        return packGate.waiting;
      },
    },
  }));
  return { useComposerToolbarStore: () => store };
});

vi.mock("@/lib/epic-selectors", () => ({
  useEpicPermissionRole: () => "owner",
  useEpicConnectionStatus: () => "open",
  useEpicNodeOwnerKind: () => "chat",
  useEpicTitle: () => "Epic",
}));

const stubHostClient = {
  getActiveHostId: () => HOST_ID,
  getRequestContext: () => null,
  getRequestContextUserId: () => null,
};
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => stubHostClient,
}));
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostClient: () => stubHostClient,
  // The create stamps `sentFromHostId` from the directory's local host.
  getHostBindingSnapshot: () => ({
    hostClient: stubHostClient,
    directory: { getLocalHostId: testState.getLocalHostId },
  }),
}));

vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({ data: [] }),
}));
vi.mock("@/hooks/worktree/use-latest-conversation-workspace-seed", () => ({
  useLatestConversationWorkspaceSeed: () => ({ seed: null, pending: false }),
  latestCreatedConversationOwner: () => null,
}));
vi.mock("@/hooks/worktree/use-owner-workspace-inheritance-seed", () => ({
  useOwnerWorkspaceInheritanceSeed: () => ({ seed: null }),
}));
vi.mock("@/hooks/use-epic-store", () => ({
  useEpicStore: () => ({
    chats: { byId: {}, allIds: [] },
  }),
  useMaybeEpicStore: (_selector: unknown, fallback: unknown) => fallback,
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({
    fileDrops: {
      resolveDroppedFilePaths: () => Promise.resolve([]),
      copyDroppedFilePaths: (paths: readonly string[]) =>
        Promise.resolve(paths),
    },
  }),
}));
// The paste seam, mocked so this suite's cases never run a real ingest. The
// modal's paste hook is `useComposerHashPaste`, and `runPendingImageJob` is on
// the RESULT here, not on a separate ingest hook:
// `useComposerPendingImageIngest` is fed from it, so a stub missing that member
// leaves the modal wiring an undefined runner.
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
  () => ({ ActiveHostWorkspaceControls: () => null }),
);
vi.mock("@/lib/attachments/use-attachment-blob-src", () => ({
  useEpicImageFetcher: () => vi.fn(),
}));
vi.mock("@/stores/epics/canvas/store", () => {
  const canvas = {
    canvasByTabId: {},
    markChatTitlePending: vi.fn(),
    clearChatTitlePending: vi.fn(),
  };
  return {
    useEpicCanvasStore: Object.assign(
      (selector: (state: typeof canvas) => unknown) => selector(canvas),
      { getState: () => canvas },
    ),
  };
});

// Local crop bytes are read through the `landing-image-store` the composers use.
const imageStoreMocks = vi.hoisted(() => ({
  getImageBytes: vi.fn<(hash: string) => Promise<Uint8Array | undefined>>(() =>
    Promise.resolve(undefined),
  ),
  // The crop a selection captured this session; the sidecar's create reads it
  // synchronously from here.
  sessionImageBytes: vi.fn<(hash: string) => Uint8Array | null>(() => null),
}));
vi.mock("@/lib/composer/landing-image-store", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/composer/landing-image-store")>();
  return {
    ...actual,
    getImageBytes: imageStoreMocks.getImageBytes,
    sessionImageBytes: imageStoreMocks.sessionImageBytes,
  };
});

const CROP_HASH = "c".repeat(64);
const CROP_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3,
]);

let realSignIn: RealSignInBinding | null = null;

function holdAfterCapturePreparation(): {
  readonly prepared: Promise<void>;
  readonly release: () => void;
} {
  const prepared = Promise.withResolvers<void>();
  const continuation = Promise.withResolvers<void>();
  const resolveImages = annotationImageAtoms.resolveAnnotationImageAtoms;
  class HeldCapturePromise extends Promise<
    ReadonlyArray<AnnotationImageAtom> | null | "timed-out"
  > {
    override finally(
      ...args: Parameters<
        Promise<
          ReadonlyArray<AnnotationImageAtom> | null | "timed-out"
        >["finally"]
      >
    ): Promise<ReadonlyArray<AnnotationImageAtom> | null | "timed-out"> {
      return super.finally(...args).then((value) => {
        prepared.resolve();
        return continuation.promise.then(() => value);
      });
    }
  }
  vi.spyOn(
    annotationImageAtoms,
    "resolveAnnotationImageAtoms",
  ).mockImplementation(
    (records) =>
      new HeldCapturePromise((resolve, reject) => {
        void resolveImages(records).then(resolve, reject);
      }),
  );
  return {
    prepared: prepared.promise,
    release: () => continuation.resolve(),
  };
}

function captureWritePresses(): WritePress[] {
  const presses: WritePress[] = [];
  const takeWritePress = writePressModule.useWritePress;
  vi.spyOn(writePressModule, "useWritePress").mockImplementation(() => {
    const take = takeWritePress();
    return () => {
      const press = take();
      presses.push(press);
      return press;
    };
  });
  return presses;
}

function annotationRecord(): BrowserAnnotationRecord {
  return {
    kind: "browser-annotation",
    annotationId: "annotation-1",
    source: {
      kind: "canvas",
      artifactId: "canvas-1",
      artifactTitle: "Wiring",
      boardPath: "boards/home.html",
      canvasPage: null,
    },
    capturedAt: 1,
    comment: "",
    counts: { elements: 1, regions: 0, strokes: 0 },
    elements: [],
    imageFileName: "crop.png",
    imageHash: CROP_HASH,
    droppedElementCount: 0,
  };
}

/** The client the modal's own `useQueryClient()` resolves to, fresh per test. */
let QUERY_CLIENT: QueryClient = createAppQueryClient();

function Harness() {
  const [transient] = useState(() => ({
    pickerStore: createComposerPickerStore(),
  }));
  const queryClient = QUERY_CLIENT;
  const dismissPickerRef = useRef<(() => boolean) | null>(null);
  return (
    <QueryClientProvider client={queryClient}>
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
                onSubmitted={testState.onSubmitted}
              />
            </NewConversationTransientContext.Provider>
          </DialogContent>
        </Dialog>
      </SurfacePresentationBoundary>
    </QueryClientProvider>
  );
}

function renderModal(content: JsonContent): RenderResult {
  const view = render(<Harness />);
  act(() => {
    testState.installEditor?.(content);
  });
  return view;
}

function renderModalWithBinding(
  content: JsonContent,
  binding: HostRuntimeBinding<HostRpcRegistry>,
): RenderResult {
  const view = render(
    <HostRuntimeContext.Provider value={binding}>
      <Harness />
    </HostRuntimeContext.Provider>,
  );
  act(() => {
    testState.installEditor?.(content);
  });
  return view;
}

function renderOpenedModalWithBinding(
  content: JsonContent,
  binding: HostRuntimeBinding<HostRpcRegistry>,
): RenderResult {
  useNewConversationModalOpenStore.getState().open({
    epicId: EPIC_ID,
    tabId: "tab-1",
    placement: null,
    parentId: null,
    hostId: null,
  });
  const view = render(
    <HostRuntimeContext.Provider value={binding}>
      <QueryClientProvider client={QUERY_CLIENT}>
        <SurfacePresentationBoundary visible focused>
          <EpicSurfaceActiveContext value>
            <NewConversationModalHost epicId={EPIC_ID} tabId="tab-1" />
          </EpicSurfaceActiveContext>
          <Toaster />
        </SurfacePresentationBoundary>
      </QueryClientProvider>
    </HostRuntimeContext.Provider>,
  );
  act(() => {
    testState.installEditor?.(content);
  });
  return view;
}

function submit(): void {
  act(() => {
    testState.bodySubmit?.();
  });
}

beforeEach(() => {
  QUERY_CLIENT = createAppQueryClient();
  PLACEMENT_TARGET = makePlacementTarget(HOST_ID, "Byhash Host");
  useAuthStore.setState({
    profile: { userId: USER_ID, userName: "Tester", email: "t@example.com" },
    // The draft-blob owner id is read from `contextMetadata`, not `profile`.
    contextMetadata: { userId: USER_ID, username: USER_ID },
  });
  useNewConversationModalStore.getState().resetForTests();
  useNewConversationModalOpenStore.getState().close();
  useNewConversationModalStore.getState().setContent(EPIC_ID, DIRTY_CONTENT);
  useInitialChatHandoffStore.getState().resetForTests();
  testState.createRequests.length = 0;
  testState.putBlobRequests.length = 0;
  testState.createChat.mockReset();
  testState.createChat.mockImplementation((request) =>
    Promise.resolve({ chatId: request.chatId, initialTurnStarted: false }),
  );
  testState.onSubmitted.mockClear();
  testState.getLocalHostId.mockReset();
  testState.getLocalHostId.mockReturnValue("host-local-typing");
  imageStoreMocks.getImageBytes.mockReset();
  imageStoreMocks.getImageBytes.mockResolvedValue(undefined);
  imageStoreMocks.sessionImageBytes.mockReset();
  imageStoreMocks.sessionImageBytes.mockImplementation((hash) =>
    hash === CROP_HASH ? CROP_BYTES : null,
  );
  resetDraftBlobTransportForTests();
  vi.mocked(toast.error).mockClear();
  toast.dismiss();
});

afterEach(() => {
  cleanup();
  realSignIn?.dispose();
  realSignIn = null;
  useAuthStore.setState({ profile: null, contextMetadata: null });
  testState.bodySubmit = null;
  testState.installEditor = null;
  useNewConversationModalStore.getState().resetForTests();
  useNewConversationModalOpenStore.getState().close();
  useInitialChatHandoffStore.getState().resetForTests();
  resetNegotiatedManifests();
  resetDraftBlobTransportForTests();
  vi.restoreAllMocks();
  toast.dismiss();
  useWorktreeIntentStagingStore.getState().resetForTests();
  // `pending-epic-create-seeds` has no bulk reset: clear the pairs this run minted.
  for (const request of testState.createRequests) {
    clearEpicCreateSeedPending(EPIC_ID, request.chatId);
  }
});

describe("new-conversation modal: browser-annotation sidecar", () => {
  const TEXT: JsonContent = {
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "look at this" }] },
    ],
  };

  async function submitToHeldSecondRefusal() {
    recordNegotiatedHostManifest(HOST_ID, {
      "epic.createChat": { major: 1, minor: 5 },
    });
    realSignIn = await createRealSignInBinding();
    useNewConversationModalStore.getState().setContent(EPIC_ID, DIRTY_CONTENT);
    const hash = await sha256Hex(CROP_BYTES);
    const imageContent: JsonContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "inspect this" },
            {
              type: "imageAttachment",
              attrs: {
                id: "terminal-refusal-image",
                fileName: "capture.png",
                hash,
                mimeType: "image/png",
                size: CROP_BYTES.byteLength,
                byHashEligible: true,
              },
            },
          ],
        },
      ],
    };
    imageStoreMocks.sessionImageBytes.mockReturnValue(null);
    imageStoreMocks.getImageBytes.mockResolvedValue(CROP_BYTES);
    const terminalResponse = Promise.withResolvers<unknown>();
    let createCount = 0;
    testState.createChat.mockImplementation((request) => {
      createCount += 1;
      if (createCount === 1) {
        return Promise.resolve({
          chatId: request.chatId,
          refusal: {
            kind: "missing-attachment-bytes",
            message: "The host could not read an image.",
            remedy: "Send it again.",
          },
        });
      }
      return terminalResponse.promise;
    });
    renderOpenedModalWithBinding(imageContent, realSignIn.binding);
    submit();
    await waitFor(() => expect(testState.createRequests).toHaveLength(2));
    expect(useNewConversationModalOpenStore.getState().request).toBeNull();
    expect(testState.putBlobRequests.length).toBeGreaterThan(0);
    return {
      terminalResponse,
      signIn: realSignIn,
      chatId: testState.createRequests.at(-1)?.chatId,
    };
  }

  it("shows the card in the strip", async () => {
    recordNegotiatedHostManifest(HOST_ID, {
      "epic.createChat": { major: 1, minor: 5 },
    });
    setNewConversationAnnotations(EPIC_ID, USER_ID, [annotationRecord()]);
    renderModal(TEXT);

    expect(await screen.findByTestId("browser-annotation-cards")).toBeDefined();
  });

  it("closes only the open list of attachments on Escape", async () => {
    recordNegotiatedHostManifest(HOST_ID, {
      "epic.createChat": { major: 1, minor: 5 },
    });
    realSignIn = await createRealSignInBinding();
    setNewConversationAnnotations(EPIC_ID, "user-a", [
      annotationRecord(),
      { ...annotationRecord(), annotationId: "second-note" },
    ]);
    renderOpenedModalWithBinding(TEXT, realSignIn.binding);
    fireEvent.click(await screen.findByTestId("comment-group-card"));
    const list = await screen.findByRole("group", { name: "Attachments" });

    fireEvent.keyDown(list, { key: "Escape" });

    expect(screen.queryByRole("group", { name: "Attachments" })).toBeNull();
    expect(useNewConversationModalOpenStore.getState().request).not.toBeNull();
    expect(screen.getByTestId("comment-group-card")).toBeDefined();
  });

  it("shows A's terminal retry refusal once after close, then clears it on switch", async () => {
    const pending = await submitToHeldSecondRefusal();
    if (pending.chatId === undefined)
      throw new Error("terminal retry create was not recorded");

    act(() => {
      pending.terminalResponse.resolve({
        chatId: pending.chatId,
        refusal: {
          kind: "missing-attachment-bytes",
          message: "The host could not read an image.",
          remedy: "Send it again.",
        },
      });
    });
    expect(
      await screen.findByText("The host could not read an image."),
    ).toBeTruthy();
    expect(screen.getByText("Send it again.")).toBeTruthy();
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith(
      "The host could not read an image.",
      { description: "Send it again." },
    );
    expect(
      toast
        .getToasts()
        .filter(
          (entry) =>
            "title" in entry &&
            entry.title === "The host could not read an image.",
        ),
    ).toHaveLength(1);

    await act(async () => {
      await pending.signIn.switchTo("user-b");
    });
    expect(screen.queryByText("The host could not read an image.")).toBeNull();
    expect(screen.queryByText("Send it again.")).toBeNull();
  });

  it("keeps the terminal retry refusal silent when B is current first", async () => {
    const pending = await submitToHeldSecondRefusal();
    if (pending.chatId === undefined)
      throw new Error("terminal retry create was not recorded");

    await act(async () => {
      await pending.signIn.switchTo("user-b");
      pending.terminalResponse.resolve({
        chatId: pending.chatId,
        refusal: {
          kind: "missing-attachment-bytes",
          message: "The host could not read an image.",
          remedy: "Send it again.",
        },
      });
      await waitFor(() => expect(QUERY_CLIENT.isMutating()).toBe(0));
    });

    expect(toast.error).not.toHaveBeenCalled();
    expect(screen.queryByText("The host could not read an image.")).toBeNull();
    expect(screen.queryByText("Send it again.")).toBeNull();
  });

  it.each(["session", "persisted"] as const)(
    "sends the record with its %s crop as the last inline image",
    async (source) => {
      recordNegotiatedHostManifest(HOST_ID, {
        "epic.createChat": { major: 1, minor: 5 },
      });
      const record = annotationRecord();
      if (source === "persisted") {
        imageStoreMocks.sessionImageBytes.mockReturnValue(null);
        imageStoreMocks.getImageBytes.mockResolvedValue(CROP_BYTES);
      }
      setNewConversationAnnotations(EPIC_ID, USER_ID, [record]);
      renderModal(TEXT);

      submit();
      await waitFor(() => expect(testState.createRequests).toHaveLength(1));
      expect(testState.onSubmitted).toHaveBeenCalledTimes(1);
      const message = sentInitialMessage(testState.createRequests[0]);
      expect(message.browserAnnotations).toEqual([record]);
      const atoms = collectImageAtoms(message.content);
      // Exactly once: the submit plans over a document with the crop appended
      // and the create appends it again, so a crop sent twice is the regression.
      expect(atoms.filter((atom) => atom.hash === CROP_HASH)).toHaveLength(1);
      expect(atoms.at(-1)?.hash).toBe(CROP_HASH);
      expect(atoms.at(-1)?.b64content).not.toBeNull();
      await waitFor(() =>
        expect(readNewConversationAnnotations(EPIC_ID)).toEqual([]),
      );
    },
  );

  /** A card on an element that had no id when it was attached. */
  function attachElementComment(annotationId: string) {
    recordNegotiatedHostManifest(HOST_ID, {
      "epic.createChat": { major: 1, minor: 5 },
    });
    const record = {
      ...annotationRecord(),
      annotationId,
      elements: [attachedElement({})],
    };
    rememberAttachedCommentRevision(annotationId, "sha-commented");
    setNewConversationAnnotations(EPIC_ID, USER_ID, [record]);
    return record;
  }

  async function sentAnnotations() {
    submit();
    await waitFor(() => expect(testState.createRequests).toHaveLength(1));
    await waitFor(() =>
      expect(readNewConversationAnnotations(EPIC_ID)).toEqual([]),
    );
    return sentInitialMessage(testState.createRequests[0]).browserAnnotations;
  }

  it("sends the id a card's element got after it was attached", async () => {
    const record = attachElementComment("card-given-id");
    rememberAttachedCommentTid(record.annotationId, "tid-given");
    renderModal(TEXT);

    expect(await sentAnnotations()).toEqual([
      { ...record, elements: [attachedElement({ tid: "tid-given" })] },
    ]);
  });

  it("sends a card without waiting for its element's id", async () => {
    const record = attachElementComment("card-no-id-yet");
    renderModal(TEXT);

    expect(await sentAnnotations()).toEqual([record]);
  });

  it("says a crop read ran out of time, creating nothing and keeping the card", async () => {
    recordNegotiatedHostManifest(HOST_ID, {
      "epic.createChat": { major: 1, minor: 5 },
    });
    const held = Promise.withResolvers<Uint8Array | undefined>();
    imageStoreMocks.sessionImageBytes.mockReturnValue(null);
    imageStoreMocks.getImageBytes.mockReturnValue(held.promise);
    const record = annotationRecord();
    setNewConversationAnnotations(EPIC_ID, USER_ID, [record]);
    renderModal(TEXT);

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await act(async () => {
      testState.bodySubmit?.();
      await vi.advanceTimersByTimeAsync(5_000);
    });
    vi.useRealTimers();

    expect(
      screen.getByText(
        "The capture's image didn't load in time. The capture is kept. Try sending again.",
      ),
    ).toBeDefined();
    expect(testState.createRequests).toEqual([]);
    expect(testState.onSubmitted).not.toHaveBeenCalled();
    expect(readNewConversationAnnotations(EPIC_ID)).toEqual([record]);
  });

  it("keeps the draft when the named host goes offline during a crop read", async () => {
    recordNegotiatedHostManifest(HOST_ID, {
      "epic.createChat": { major: 1, minor: 5 },
    });
    const crop = Promise.withResolvers<Uint8Array>();
    imageStoreMocks.sessionImageBytes.mockReturnValue(null);
    imageStoreMocks.getImageBytes.mockReturnValue(crop.promise);
    const record = annotationRecord();
    setNewConversationAnnotations(EPIC_ID, USER_ID, [record]);
    const view = renderModal(TEXT);

    submit();
    expect(imageStoreMocks.getImageBytes).toHaveBeenCalledWith(CROP_HASH);
    PLACEMENT_TARGET = { ...PLACEMENT_TARGET, namedHostDead: true };
    view.rerender(<Harness />);
    act(() => {
      crop.resolve(CROP_BYTES);
    });

    expect(await screen.findByText(/Byhash Host is offline/)).toBeDefined();
    expect(testState.createRequests).toEqual([]);
    expect(testState.onSubmitted).not.toHaveBeenCalled();
    expect(readNewConversationAnnotations(EPIC_ID)).toEqual([record]);
  });

  it("refuses inline on a host below the minor, creating nothing and keeping the card", async () => {
    recordNegotiatedHostManifest(HOST_ID, {
      "epic.createChat": { major: 1, minor: 4 },
    });
    const record = annotationRecord();
    setNewConversationAnnotations(EPIC_ID, USER_ID, [record]);
    renderModal(TEXT);

    submit();
    expect(
      await screen.findByText(
        "Update the host to start a bot with this capture.",
      ),
    ).toBeDefined();

    expect(testState.createRequests).toHaveLength(0);
    expect(readNewConversationAnnotations(EPIC_ID)).toEqual([record]);
  });

  it.each(["rejects", "refuses"] as const)(
    "holds a reopened modal's Send until the host %s the create in flight",
    async (outcome) => {
      recordNegotiatedHostManifest(HOST_ID, {
        "epic.createChat": { major: 1, minor: 5 },
      });
      const answer = Promise.withResolvers<unknown>();
      testState.createChat.mockReturnValueOnce(answer.promise);
      const record = annotationRecord();
      setNewConversationAnnotations(EPIC_ID, USER_ID, [record]);
      const first = renderModal(TEXT);

      submit();
      await waitFor(() => expect(testState.createRequests).toHaveLength(1));
      expect(testState.onSubmitted).toHaveBeenCalledTimes(1);
      first.unmount();
      renderModal(TEXT);

      const send = screen.getByRole("button", { name: "Send" });
      expect(send).toHaveProperty("disabled", true);
      // The button, and the editor's Enter, which is not behind it.
      act(() => {
        send.click();
      });
      submit();
      expect(testState.onSubmitted).toHaveBeenCalledTimes(1);

      act(() => {
        if (outcome === "rejects") {
          answer.reject(new Error("the host did not create it"));
          return;
        }
        answer.resolve({
          chatId: testState.createRequests[0].chatId,
          refusal: {
            kind: "missing-attachment-bytes",
            message: "The host could not read an image.",
            remedy: "Send it again.",
          },
        });
      });
      await waitFor(() => expect(send).toHaveProperty("disabled", false));
      // Nothing the held presses started reached the host.
      expect(testState.createRequests).toHaveLength(1);
      expect(readNewConversationAnnotations(EPIC_ID)).toEqual([record]);

      act(() => {
        send.click();
      });
      await waitFor(() => expect(testState.createRequests).toHaveLength(2));
      expect(
        sentInitialMessage(testState.createRequests[1]).browserAnnotations,
      ).toEqual([record]);
      expect(testState.onSubmitted).toHaveBeenCalledTimes(2);
    },
  );

  describe("an ordinary draft with no capture", () => {
    async function submitAndRemount() {
      recordNegotiatedHostManifest(HOST_ID, {
        "epic.createChat": { major: 1, minor: 5 },
      });
      const answer = Promise.withResolvers<unknown>();
      testState.createChat.mockReturnValueOnce(answer.promise);
      const first = renderModal(TEXT);
      submit();
      await waitFor(() => expect(testState.createRequests).toHaveLength(1));
      first.unmount();
      renderModal(TEXT);
      return { answer, send: screen.getByRole("button", { name: "Send" }) };
    }

    it("holds a reopened modal's Send, by button and by Enter, until the create in flight answers", async () => {
      const { answer, send } = await submitAndRemount();

      expect(send).toHaveProperty("disabled", true);
      act(() => {
        send.click();
      });
      submit();
      expect(testState.createRequests).toHaveLength(1);

      act(() => {
        answer.reject(new Error("the host did not create it"));
      });
      await waitFor(() => expect(send).toHaveProperty("disabled", false));
      expect(testState.createRequests).toHaveLength(1);
    });

    it("does not hold another signed-in person's Send", async () => {
      const { send, answer } = await submitAndRemount();
      expect(send).toHaveProperty("disabled", true);

      act(() => {
        useAuthStore.setState({
          profile: {
            userId: "someone-else",
            userName: "Other",
            email: "o@example.com",
          },
          contextMetadata: { userId: "someone-else", username: "someone-else" },
        });
        useNewConversationModalStore.getState().setContent(EPIC_ID, TEXT);
      });

      await waitFor(() => expect(send).toHaveProperty("disabled", false));
      await act(async () => {
        answer.resolve({ initialTurnStarted: false });
        await answer.promise;
      });
    });
  });

  it("does not create or clear A's capture when sign-in changes after preparation", async () => {
    recordNegotiatedHostManifest(HOST_ID, {
      "epic.createChat": { major: 1, minor: 5 },
    });
    realSignIn = await createRealSignInBinding();
    useNewConversationModalStore.getState().setContent(EPIC_ID, DIRTY_CONTENT);
    const record = annotationRecord();
    setNewConversationAnnotations(EPIC_ID, "user-a", [record]);
    imageStoreMocks.sessionImageBytes.mockReturnValue(null);
    imageStoreMocks.getImageBytes.mockResolvedValue(CROP_BYTES);

    const presses = captureWritePresses();
    const continuationOutcome = Promise.withResolvers<
      "press-check" | "create-sent"
    >();
    let allowContinuationCheck = false;
    let originalPress: WritePress | null = null;
    const writePressEnded = writePressModule.writePressEnded;
    testState.createChat.mockImplementation((request) => {
      continuationOutcome.resolve("create-sent");
      return Promise.resolve({
        chatId: request.chatId,
        initialTurnStarted: false,
      });
    });
    vi.spyOn(writePressModule, "writePressEnded").mockImplementation(
      (press) => {
        const ended = writePressEnded(press);
        if (allowContinuationCheck && press === originalPress)
          continuationOutcome.resolve("press-check");
        return ended;
      },
    );
    const capture = holdAfterCapturePreparation();
    renderModalWithBinding(TEXT, realSignIn.binding);
    submit();
    await capture.prepared;
    const draftAtBoundary =
      useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID];
    if (draftAtBoundary === undefined)
      throw new Error("modal draft is missing after capture preparation");
    expect(draftAtBoundary.captures).toEqual({
      userId: "user-a",
      records: [record],
    });
    expect(draftAtBoundary.content).toEqual(DIRTY_CONTENT);
    originalPress = presses.at(0) ?? null;
    if (originalPress === null) throw new Error("Send press was not captured");
    expect(originalPress.signIn).not.toBeNull();
    expect(imageStoreMocks.getImageBytes).toHaveBeenCalledWith(CROP_HASH);
    expect(writePressEnded(originalPress)).toBe(false);
    expect(testState.createRequests).toEqual([]);

    await act(async () => {
      if (realSignIn === null) throw new Error("real sign-in is missing");
      await realSignIn.switchTo("user-b");
    });
    expect(writePressEnded(originalPress)).toBe(true);
    allowContinuationCheck = true;
    capture.release();
    await continuationOutcome.promise;

    expect(testState.createRequests).toEqual([]);
    expect(testState.onSubmitted).not.toHaveBeenCalled();
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID],
    ).toBeUndefined();
    await act(async () => {
      if (realSignIn === null) throw new Error("real sign-in is missing");
      await realSignIn.switchTo("user-a");
    });
    const draftAfter =
      useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID];
    if (draftAfter === undefined)
      throw new Error("modal draft disappeared after the ended press");
    expect(draftAfter.content).toEqual(draftAtBoundary.content);
    expect(draftAfter.captures).toEqual(draftAtBoundary.captures);
    expect(useInitialChatHandoffStore.getState().handoffs).toEqual({});
  });

  it.each([false, true])(
    "rechecks the computer after capture preparation (reconnecting %s)",
    async (reconnecting) => {
      recordNegotiatedHostManifest(HOST_ID, {
        "epic.createChat": { major: 1, minor: 5 },
      });
      realSignIn = await createRealSignInBinding();
      useNewConversationModalStore
        .getState()
        .setContent(EPIC_ID, DIRTY_CONTENT);
      const record = annotationRecord();
      setNewConversationAnnotations(EPIC_ID, "user-a", [record]);
      imageStoreMocks.sessionImageBytes.mockReturnValue(null);
      imageStoreMocks.getImageBytes.mockResolvedValue(CROP_BYTES);

      const presses = captureWritePresses();
      const continuationChecked = Promise.withResolvers<void>();
      let allowContinuationCheck = false;
      let originalPress: WritePress | null = null;
      const writePressEnded = writePressModule.writePressEnded;
      vi.spyOn(writePressModule, "writePressEnded").mockImplementation(
        (press) => {
          const ended = writePressEnded(press);
          if (allowContinuationCheck && press === originalPress)
            continuationChecked.resolve();
          return ended;
        },
      );
      const capture = holdAfterCapturePreparation();
      renderModalWithBinding(TEXT, realSignIn.binding);
      submit();
      await capture.prepared;
      originalPress = presses.at(0) ?? null;
      if (originalPress === null)
        throw new Error("Send press was not captured");
      expect(originalPress.signIn).not.toBeNull();
      expect(writePressEnded(originalPress)).toBe(false);
      expect(imageStoreMocks.getImageBytes).toHaveBeenCalledWith(CROP_HASH);
      expect(testState.createRequests).toEqual([]);

      allowContinuationCheck = true;
      packGate.waiting = reconnecting;
      try {
        capture.release();
        await continuationChecked.promise;
        if (reconnecting) {
          expect(testState.createRequests).toEqual([]);
          expect(testState.onSubmitted).not.toHaveBeenCalled();
          expect(useInitialChatHandoffStore.getState().handoffs).toEqual({});
          expect(
            useNewConversationModalStore.getState().draftPatchesByEpicId[
              EPIC_ID
            ]?.content,
          ).toEqual(DIRTY_CONTENT);
          return;
        }
      } finally {
        packGate.waiting = false;
      }
      await waitFor(() => expect(testState.createRequests).toHaveLength(1));
      expect(
        sentInitialMessage(testState.createRequests[0]).browserAnnotations,
      ).toEqual([record]);
    },
  );
});
