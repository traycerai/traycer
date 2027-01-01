import { hostDispatchIsCurrent } from "@traycer/protocol/host-transport/dispatch-lifetime";
import { HOST_OWNER_CHANGED_MESSAGE } from "@/lib/host/host-owner";
import type { ModelOption } from "@/components/home/data/landing-options";
import { useRef, useState } from "react";
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  type RenderResult,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { CanvasAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";

import type { ComposerBodyProps } from "@/components/home/composer/composer-body";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import {
  readStagedSandbox,
  useStagedSandboxStore,
  type StagedChatLaunch,
} from "@/stores/composer/staged-sandbox-store";
import { STAGED_NEW_TARGET } from "@/stores/composer/__tests__/staged-sandbox-fixtures";
import { createComposerEditorIncarnation } from "@/lib/composer/composer-editor-incarnation";
import {
  applyNewChatHostDelete,
  createEmptyNewConversationContent,
  readNewConversationAnnotations,
  setNewConversationAnnotations,
  useNewConversationModalStore,
} from "@/stores/epics/new-conversation-modal-store";
import { SurfacePresentationBoundary } from "@/components/layout/surface-presentation-boundary";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { useInitialChatHandoffStore } from "@/stores/epics/initial-chat-handoff-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { createAppQueryClient } from "@/lib/query-client";
import { collectImageAtoms } from "@/lib/composer/image-atoms";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { resetDraftBlobTransportForTests } from "@/lib/drafts/draft-blob-transport";
import {
  newConversationModalStagingKey,
  useWorktreeIntentStagingStore,
} from "@/stores/worktree/worktree-intent-staging-store";
import {
  clearEpicCreateSeedPending,
  type EpicCreateSeedEntry,
  isEpicCreateHeld,
  isEpicCreateSeedPending,
  readEpicCreateSeed,
  releaseEpicCreateSeed,
} from "@/lib/worktree/pending-epic-create-seeds";
import { hostQueryKeys } from "@/lib/query-keys";
import { newConversationSurfaceKey } from "@/stores/host/surface-host-selection-store";
import {
  pendingSendSurfaceKey,
  usePendingSandboxSendStore,
} from "@/stores/sandboxes/pending-sandbox-send-store";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { HostRuntimeContext } from "@/lib/host/runtime";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import {
  createAccountHost,
  type AccountHost,
} from "@/lib/host/__tests__/account-host-fixtures";
import {
  deviceFile,
  docOfDeviceFiles,
  type DeviceFile,
} from "@/lib/composer/__tests__/file-computer-fixtures";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { putAndEnd } from "@/lib/composer/__tests__/ended-image-writes";
import { startImageWrite } from "@/lib/composer/landing-image-store";
import { messageFiles } from "@/lib/composer/message-files";
import {
  installHostDirectoryRows,
  resetHostDirectoryRows,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { resetHostConnectionRegistryForTest } from "@traycer-clients/shared/host-client/host-connection-registry";
import { NewConversationModalBody } from "../new-conversation-modal";
import { NewConversationTransientContext } from "../new-conversation-transient-context";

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
    useInTaskSandboxStagingSurface: (_epicId: string, surfaceKey: string) =>
      testState.sandboxStagingEnabled
        ? { surfaceKey, task: null, stageAction: "send" }
        : null,
    useSandboxStagingTask: () => ({
      hosts: null,
      groups: [],
      collaborators: null,
    }),
    useSandboxStaging: () => null,
  }),
);
vi.mock("@/components/composer/use-staged-sandbox-send", () => ({
  useStagedSandboxSend: () => ({
    intercept: (_chatLaunch: StagedChatLaunch | null) => false,
    preparation: null,
    line: null,
  }),
  useStagedSandboxHandoff: () => undefined,
}));

vi.mock("sonner", () => ({
  toast: {
    error: vi.fn(),
    info: vi.fn(),
  },
}));

/**
 * Exercise the upload path with `epic.createChat` major 1 and minor >= 2.
 * Have the placement client answer `drafts.putBlob` through
 * `requestWithOptions` so the test can confirm the upload.
 */

const DIRTY_CONTENT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "dirty" }] }],
};

const EPIC_ID = "epic-byhash";
const HOST_ID = "host-byhash";
// Pin 3's destination-race case: the picker stays live through the upload
// await, and this is the OTHER host it may have moved to by the time that
// upload settles.
const HOST_ID_B = "host-byhash-b";
const USER_ID = "user-byhash";

// A real-looking sha256 hex digest - `putDraftBlobs` keys the upload's
// idempotency on the hash itself.
const BY_HASH_SHA256 =
  "1122334455667788990011223344556677889900112233445566778899aabbcc";

function byHashImageDoc(text: string): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "imageAttachment",
            attrs: {
              id: "img-1",
              fileName: "shot.png",
              mimeType: "image/png",
              size: 4,
              byHashEligible: true,
              hash: BY_HASH_SHA256,
            },
          },
          { type: "text", text },
        ],
      },
    ],
  };
}

function imageDocWithHash(text: string, hash: string): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "imageAttachment",
            attrs: {
              id: "img-1",
              fileName: "shot.png",
              mimeType: "image/png",
              size: 4,
              byHashEligible: true,
              hash,
            },
          },
          { type: "text", text },
        ],
      },
    ],
  };
}

function byHashManyImagesDoc(count: number): JsonContent {
  const imageNodes: JsonContent[] = [];
  for (let i = 0; i < count; i++) {
    imageNodes.push({
      type: "imageAttachment",
      attrs: {
        id: `img-${String(i)}`,
        fileName: `shot-${String(i)}.png`,
        mimeType: "image/png",
        size: 4,
        byHashEligible: true,
        hash: `${BY_HASH_SHA256.slice(0, 62)}${String(i).padStart(2, "0")}`,
      },
    });
  }
  return { type: "doc", content: [{ type: "paragraph", content: imageNodes }] };
}

/**
 * One by-hash-eligible node this window holds bytes for, plus 32 hash-only
 * nodes that are NOT eligible and have no local bytes - the shape that clears
 * the pre-upload cap check (:246, which sees only the 1-hash eligible set) and
 * must be caught by the post-inlining check (:260) instead, since inlining
 * cannot clear a hash this window never held bytes for.
 */
function mixedCapDoc(): JsonContent {
  const nodes: JsonContent[] = [
    {
      type: "imageAttachment",
      attrs: {
        id: "img-eligible",
        fileName: "shot.png",
        mimeType: "image/png",
        size: 4,
        byHashEligible: true,
        hash: BY_HASH_SHA256,
      },
    },
  ];
  for (let i = 0; i < 32; i++) {
    nodes.push({
      type: "imageAttachment",
      attrs: {
        id: `img-epic-${String(i)}`,
        fileName: `epic-${String(i)}.png`,
        mimeType: "image/png",
        size: 4,
        byHashEligible: false,
        hash: `${BY_HASH_SHA256.slice(0, 62)}${String(i).padStart(2, "0")}`,
      },
    });
  }
  return { type: "doc", content: [{ type: "paragraph", content: nodes }] };
}

/**
 * The slice of the `epic.createChat` request this suite reads back.
 *
 * Declared once, at the recorder, rather than asserted at each read site: the
 * repo bans `as unknown` casts outright, and a per-site cast would also let two
 * cases disagree about the shape they believe the modal sent.
 *
 * `initialMessage` is `.nullable().optional()` on the wire, so it is spelled
 * that way here and narrowed by `sentInitialMessage` below. Declaring it
 * required would have been the shorter lie - TS would stop asking, and a modal
 * that shipped a null message would fail as a bare TypeError inside an
 * assertion instead of as the sentence that says what went wrong.
 */
interface RecordedInitialMessage {
  readonly messageId?: string;
  readonly clientActionId?: string;
  readonly settings?: { readonly model?: string };
  readonly content: JsonContent;
  readonly attachmentsByHash?: boolean;
  readonly sentFromHostId?: string | null;
}

interface RecordedCreateChatRequest {
  readonly chatId: string;
  readonly hostId: string;
  readonly deferWorktreeProvisioning?: boolean;
  readonly initialMessage?: RecordedInitialMessage | null;
}

interface TestToolbarSelection {
  readonly harnessId: string;
  readonly modelSlug: string;
  readonly profileId: string | null;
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
  writePressBinding: null as HostRuntimeBinding<HostRpcRegistry> | null,
  createChat: vi.fn<(request: RecordedCreateChatRequest) => Promise<unknown>>(),
  createRequests: [] as RecordedCreateChatRequest[],
  bodySubmit: null as (() => void) | null,
  /** What the Send button is given. */
  bodySend: null as Pick<
    ComposerBodyProps,
    "canSubmit" | "attachmentPending"
  > | null,
  installEditor: null as ((content: JsonContent) => void) | null,
  editor: null as ComposerPromptEditorHandle | null,
  selectionAtSend: null as TestToolbarSelection | null,
  readToolbarSelection: null as (() => TestToolbarSelection) | null,
  resetToolbar: null as (() => void) | null,
  setNamedSelection: null as ((profileId: string) => void) | null,
  setModel: null as ((modelSlug: string) => void) | null,
  preparationSettled: null as (() => void) | null,
  sandboxStagingEnabled: false as boolean,
  // Held open by `putBlobResponse` below so a test can drive exactly when the
  // upload settles relative to a mid-await edit.
  putBlobCalls: [] as Array<{
    readonly sha256: string;
    readonly hostId: string;
  }>,
  putBlobResponse: null as
    | ((response: { readonly ok: boolean }) => void)[]
    | null,
  onSubmitted: vi.fn<() => void>(),
  // The directory's LOCAL host id - the machine typing, deliberately
  // distinct from `HOST_ID`/`PLACEMENT_TARGET` (the target host the chat is
  // created on).
  getLocalHostId: vi.fn<() => string | null>(() => "host-local-typing"),
}));

vi.mock("@/components/home/composer/composer-body", async () => {
  const React = await import("react");
  return {
    ComposerBody: (props: ComposerBodyProps) => {
      testState.bodySend = {
        canSubmit: props.canSubmit,
        attachmentPending: props.attachmentPending,
      };
      testState.bodySubmit = () => {
        const selection = testState.readToolbarSelection?.();
        testState.selectionAtSend =
          selection === undefined ? null : { ...selection };
        props.onSubmit();
      };
      testState.installEditor = (content) => {
        const handle = editorHandle(content);
        testState.editor = handle;
        props.editorRef.current = handle;
      };
      return React.createElement("div", null, props.topBanner);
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
    resetContent: (next) => {
      current = next;
    },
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

type FakePlacementClient = {
  readonly getActiveHostId: () => string;
  readonly request: (method: string, params: unknown) => Promise<unknown>;
  readonly requestWithOptions: (
    method: string,
    params: { readonly sha256: string },
    options: {
      readonly signal: AbortSignal | undefined;
      readonly dispatchSignal?: AbortSignal | null;
    },
  ) => Promise<unknown>;
};

type PlacementTarget = {
  readonly resolvedHostId: string;
  /** A real client for the account cases, which are about whom it sends as. */
  readonly client: FakePlacementClient | HostClient<HostRpcRegistry>;
  readonly hostLabel: string;
  readonly isPinned: boolean;
  readonly namedHostDead: boolean;
};

/**
 * A placement target bound to `hostId`: `getActiveHostId` for the gate's
 * plumbing, plus a `request`/`requestWithOptions` pair standing in for
 * `DraftBlobClient` - a bare mock, not a real `HostClient`, since
 * `putDraftBlobs` calls these two directly and needs neither the class' own
 * idempotency-key validation nor a scheduling policy to exercise the gate.
 *
 * Give each host its own requestWithOptions mock so a destination switch
 * during upload cannot hide which host received the bytes.
 */
function makePlacementTarget(
  hostId: string,
  hostLabel: string,
): PlacementTarget {
  return {
    resolvedHostId: hostId,
    client: {
      getActiveHostId: () => hostId,
      request: vi.fn<(method: string, params: unknown) => Promise<unknown>>(),
      requestWithOptions: vi.fn(
        (
          method: string,
          params: { readonly sha256: string },
          options: {
            readonly signal: AbortSignal | undefined;
            readonly dispatchSignal?: AbortSignal | null;
          },
        ) => {
          if (method !== "drafts.putBlob") return Promise.resolve({});
          if (!hostDispatchIsCurrent(options.dispatchSignal ?? null))
            return Promise.reject(new Error("not sent"));
          testState.putBlobCalls.push({ sha256: params.sha256, hostId });
          return new Promise<{ readonly ok: boolean }>((resolve) => {
            (testState.putBlobResponse ??= []).push(resolve);
          });
        },
      ),
    },
    hostLabel,
    isPinned: false,
    namedHostDead: false,
  };
}

// Read on each render so a test can switch hosts mid-upload.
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

vi.mock("@/hooks/epic/use-epic-chat-mutations", () => ({
  useEpicCreateChatForHostClient: () => ({
    isPending: false,
    mutateAsync: (request: RecordedCreateChatRequest) => {
      testState.createRequests.push(request);
      return testState.createChat(request);
    },
  }),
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
    catalog: { harnesses: [] },
  }));
  testState.readToolbarSelection = () => store.getState().selection;
  testState.resetToolbar = () => {
    const state = store.getState();
    const selection = {
      harnessId: "claude",
      modelSlug: "sonnet",
      profileId: null,
    };
    store.setState({
      accountChosen: false,
      defaultAccount: null,
      selection,
      values: { ...state.values, selection },
    });
  };
  testState.setModel = (modelSlug) => {
    const state = store.getState();
    const selection = { harnessId: "claude", modelSlug, profileId: null };
    store.setState({ selection, values: { ...state.values, selection } });
  };
  testState.setNamedSelection = (profileId) => {
    const state = store.getState();
    const selection = {
      harnessId: "codex",
      modelSlug: "shared-model",
      profileId,
    };
    store.setState({
      accountChosen: true,
      defaultAccount: null,
      selection,
      values: { ...state.values, selection },
    });
  };
  return { useComposerToolbarStore: () => store };
});

vi.mock(
  "@/lib/composer/composer-content-image-roots",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/lib/composer/composer-content-image-roots")
      >();
    return {
      ...actual,
      withHeldComposerContentImageRoots: (
        ...args: Parameters<typeof actual.withHeldComposerContentImageRoots>
      ) => {
        const [label, content, run, onSettled] = args;
        return actual.withHeldComposerContentImageRoots(
          label,
          content,
          run,
          () => {
            onSettled();
            testState.preparationSettled?.();
          },
        );
      },
    };
  },
);

// This full replacement must supply every selector the modal reads.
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
  useHostBinding: () => testState.writePressBinding,
  // The create stamps `sentFromHostId` from the directory's local host at
  // submit - see `testState.getLocalHostId` for the default and the
  // sender-host-placement cases below for the assertions.
  getHostBindingSnapshot: () => ({
    hostClient: stubHostClient,
    directory: { getLocalHostId: testState.getLocalHostId },
  }),
}));

let signInBinding: RealSignInBinding | null = null;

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
vi.mock("@/stores/epics/canvas/store", () => ({
  useEpicCanvasStore: {
    getState: () => ({
      markChatTitlePending: vi.fn(),
      clearChatTitlePending: vi.fn(),
    }),
  },
}));

// The by-hash upload path reads local bytes through the SAME
// `landing-image-store` the landing/chat composers do -
// `draft-blob-transport`'s `localBytesForHash` calls `getImageBytes`.
const imageStoreMocks = vi.hoisted(() => ({
  getImageBytes: vi.fn<(hash: string) => Promise<Uint8Array | undefined>>(() =>
    Promise.resolve(undefined),
  ),
}));
vi.mock("@/lib/composer/landing-image-store", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/composer/landing-image-store")>();
  return {
    ...actual,
    getImageBytes: imageStoreMocks.getImageBytes,
  };
});

const IMAGE_BYTES = new Uint8Array([9, 8, 7, 6]);

/**
 * The client the modal's own `useQueryClient()` resolves to, minted fresh per
 * test in `beforeEach`.
 *
 * Hoisted out of `Harness` (it was a `useState` initializer) so the seed-mark
 * cases can spy `invalidateQueries` on the SAME instance the registered
 * `release` closure captured. A closure that invalidates is only half the
 * claim; which key it invalidates is the other half, and a client the test
 * cannot reach makes that half unobservable.
 */
let QUERY_CLIENT: QueryClient = createAppQueryClient();

function Harness() {
  const [transient] = useState(() => ({
    pickerStore: createComposerPickerStore(),
  }));
  const queryClient = QUERY_CLIENT;
  const dismissPickerRef = useRef<(() => boolean) | null>(null);
  return (
    <HostRuntimeContext.Provider value={testState.writePressBinding}>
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
    </HostRuntimeContext.Provider>
  );
}

function renderModal(content: JsonContent): RenderResult {
  const view = render(<Harness />);
  act(() => {
    testState.installEditor?.(content);
  });
  return view;
}

async function submitAndSettle(): Promise<void> {
  await act(async () => {
    testState.bodySubmit?.();
    await flushMicrotasks();
  });
}

async function flushMicrotasks(): Promise<void> {
  for (let turn = 0; turn < 4; turn += 1) {
    await Promise.resolve();
  }
}

/** Resolve the OLDEST still-pending `drafts.putBlob` call. */
function releaseOldestPutBlob(ok: boolean): void {
  const resolve = testState.putBlobResponse?.shift();
  if (resolve === undefined)
    throw new Error("no drafts.putBlob call in flight");
  resolve({ ok });
}

const DRAFT_CHANGED_NOTICE = "The draft changed. Review it and send again.";
const ACCOUNT_CHANGED_NOTICE =
  "Your account changed while images were being prepared. Review it, then press Send again. The draft is kept.";

beforeEach(() => {
  // Drafts are stored per account: no case may inherit another case's rows.
  window.localStorage.clear();
  QUERY_CLIENT = createAppQueryClient();
  useAuthStore.setState({
    profile: { userId: USER_ID, userName: "Tester", email: "t@example.com" },
    // `currentDraftBlobOwnerId()` reads `contextMetadata.userId`, NOT
    // `profile.userId` - and a null owner CONFIRMS NOTHING, so without this the
    // upload below records no confirmation, the host-held set stays empty, the
    // modal silently falls to the inline path and every by-hash assertion in
    // this suite either reds or passes for the wrong reason.
    contextMetadata: { userId: USER_ID, username: USER_ID },
  });
  useNewConversationModalStore.getState().resetForTests();
  useNewConversationModalStore.getState().setContent(EPIC_ID, DIRTY_CONTENT);
  testState.resetToolbar?.();
  useInitialChatHandoffStore.getState().resetForTests();
  testState.sandboxStagingEnabled = false;
  useStagedSandboxStore.setState({ bySurface: {} });
  usePendingSandboxSendStore.setState({ sends: {} });
  testState.createRequests.length = 0;
  testState.createChat.mockReset();
  testState.createChat.mockResolvedValue({ initialTurnStarted: false });
  testState.putBlobCalls.length = 0;
  testState.putBlobResponse = null;
  PLACEMENT_TARGET = makePlacementTarget(HOST_ID, "Byhash Host");
  testState.onSubmitted.mockClear();
  testState.getLocalHostId.mockReset();
  testState.getLocalHostId.mockReturnValue("host-local-typing");
  imageStoreMocks.getImageBytes.mockReset();
  imageStoreMocks.getImageBytes.mockResolvedValue(undefined);
  resetDraftBlobTransportForTests();
  vi.mocked(toast.error).mockClear();
});

afterEach(() => {
  cleanup();
  signInBinding?.dispose();
  signInBinding = null;
  testState.writePressBinding = null;
  useAuthStore.setState({ profile: null, contextMetadata: null });
  testState.bodySubmit = null;
  testState.bodySend = null;
  testState.installEditor = null;
  testState.editor = null;
  testState.selectionAtSend = null;
  testState.preparationSettled = null;
  useNewConversationModalStore.getState().resetForTests();
  useInitialChatHandoffStore.getState().resetForTests();
  testState.sandboxStagingEnabled = false;
  useStagedSandboxStore.setState({ bySurface: {} });
  usePendingSandboxSendStore.setState({ sends: {} });
  resetNegotiatedManifests();
  resetDraftBlobTransportForTests();
  useWorktreeIntentStagingStore.getState().resetForTests();
  // `pending-epic-create-seeds` keeps module-level state with no bulk reset -
  // clear every pair this run's requests minted, or a leftover mark answers
  // for the NEXT test's `readEpicCreateSeed`/`isEpicCreateHeld` reads (the
  // same class of gap `dispatchOptions` had in the landing composer suite).
  for (const request of testState.createRequests) {
    clearEpicCreateSeedPending(EPIC_ID, request.chatId);
  }
});

describe("new-conversation modal: attachments-by-hash submit gate", () => {
  it("uploads an eligible hash then ships a hash-only create on a @1.2 host", async () => {
    recordNegotiatedHostManifest(HOST_ID, {
      "epic.createChat": { major: 1, minor: 2 },
    });
    imageStoreMocks.getImageBytes.mockResolvedValue(IMAGE_BYTES);
    renderModal(byHashImageDoc("by hash"));

    act(() => {
      testState.bodySubmit?.();
    });
    await waitFor(() => {
      expect(testState.putBlobCalls).toHaveLength(1);
    });
    expect(testState.putBlobCalls[0]?.sha256).toBe(BY_HASH_SHA256);

    await act(async () => {
      releaseOldestPutBlob(true);
      await flushMicrotasks();
    });

    expect(testState.createRequests).toHaveLength(1);
    const message = sentInitialMessage(testState.createRequests[0]);
    expect(message.attachmentsByHash).toBe(true);
    const atoms = collectImageAtoms(message.content);
    expect(atoms[0]?.hash).toBe(BY_HASH_SHA256);
    expect(atoms[0]?.b64content).toBeNull();
  });

  it("sends a restored inline crop alongside a confirmed hash-only attachment", async () => {
    recordNegotiatedHostManifest(HOST_ID, {
      "epic.createChat": { major: 1, minor: 5 },
    });
    const cropBytes = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);
    const crop: CanvasAnnotationRecord = {
      kind: "browser-annotation",
      annotationId: "restored-crop",
      source: {
        kind: "canvas",
        artifactId: "canvas",
        artifactTitle: "Board",
        boardPath: "board.html",
        canvasPage: null,
      },
      capturedAt: 1,
      comment: "",
      counts: { elements: 1, regions: 0, strokes: 0 },
      elements: [],
      imageFileName: "crop.png",
      imageHash: "c".repeat(64),
      droppedElementCount: 0,
    };
    imageStoreMocks.getImageBytes.mockImplementation((hash) =>
      Promise.resolve(hash === crop.imageHash ? cropBytes : IMAGE_BYTES),
    );
    setNewConversationAnnotations(EPIC_ID, USER_ID, [crop]);
    renderModal(byHashImageDoc("ordinary image and restored crop"));

    act(() => testState.bodySubmit?.());
    await waitFor(() =>
      expect(testState.putBlobCalls).toEqual([
        { sha256: BY_HASH_SHA256, hostId: HOST_ID },
      ]),
    );
    act(() => {
      releaseOldestPutBlob(true);
    });
    await waitFor(() => expect(testState.createRequests).toHaveLength(1));

    const message = sentInitialMessage(testState.createRequests[0]);
    expect(message).toMatchObject({
      attachmentsByHash: true,
      browserAnnotations: [crop],
    });
    expect(
      collectImageAtoms(message.content).map(({ hash, b64content }) => ({
        hash,
        b64content,
      })),
    ).toEqual([
      { hash: BY_HASH_SHA256, b64content: null },
      { hash: null, b64content: Buffer.from(cropBytes).toString("base64") },
    ]);
  });

  it("stays on the inline path when the host has not negotiated epic.createChat@1.2", async () => {
    imageStoreMocks.getImageBytes.mockResolvedValue(IMAGE_BYTES);
    renderModal(byHashImageDoc("inline please"));

    await submitAndSettle();

    expect(testState.putBlobCalls).toHaveLength(0);
    expect(testState.createRequests).toHaveLength(1);
    const message = sentInitialMessage(testState.createRequests[0]);
    expect(message.attachmentsByHash ?? false).toBe(false);
    const atoms = collectImageAtoms(message.content);
    expect(atoms[0]?.b64content).not.toBeNull();
  });

  // `sentFromHostId` names the machine the user is TYPING on (the local
  // host), never the target `hostId` the chat is created on (`HOST_ID`,
  // "host-byhash"). The suite's default local id ("host-local-typing")
  // already diverges from that target, so a reader quietly replaced by the
  // target host would fail this alongside one replaced by a constant.
  it("stamps the initial message's sentFromHostId with the local host id, not the target host", async () => {
    imageStoreMocks.getImageBytes.mockResolvedValue(IMAGE_BYTES);
    renderModal(byHashImageDoc("inline please"));

    await submitAndSettle();

    expect(testState.createRequests).toHaveLength(1);
    const request = testState.createRequests[0];
    expect(request.hostId).toBe(HOST_ID);
    const message = sentInitialMessage(request);
    expect(message.sentFromHostId).toBe("host-local-typing");
  });

  // The null path stays pinned: a shell with no local host sends no sender
  // host, rather than falling back to the target host.
  it("sends a null sentFromHostId when the directory has no local host", async () => {
    testState.getLocalHostId.mockReturnValue(null);
    imageStoreMocks.getImageBytes.mockResolvedValue(IMAGE_BYTES);
    renderModal(byHashImageDoc("inline please"));

    await submitAndSettle();

    expect(testState.createRequests).toHaveLength(1);
    const message = sentInitialMessage(testState.createRequests[0]);
    expect(message.sentFromHostId ?? null).toBeNull();
  });

  // Typing while the upload is in flight re-enters the submit once the
  // preparation ends, and the create carries the text then on screen.
  it("typing during the by-hash upload sends the newer text once, with the image, clears the draft, and says nothing", async () => {
    recordNegotiatedHostManifest(HOST_ID, {
      "epic.createChat": { major: 1, minor: 2 },
    });
    imageStoreMocks.getImageBytes.mockResolvedValue(IMAGE_BYTES);
    renderModal(byHashImageDoc("first"));

    act(() => {
      testState.bodySubmit?.();
    });
    await waitFor(() => {
      expect(testState.putBlobCalls).toHaveLength(1);
    });

    const typed = byHashImageDoc("first and then more");
    act(() => {
      useNewConversationModalStore.getState().setContent(EPIC_ID, typed);
      testState.installEditor?.(typed);
    });

    act(() => {
      releaseOldestPutBlob(true);
    });
    await waitFor(() => {
      expect(testState.createRequests).toHaveLength(1);
    });
    await submitAndSettle();

    expect(testState.createRequests).toHaveLength(1);
    expect(screen.queryByText(DRAFT_CHANGED_NOTICE)).toBeNull();
    const request = testState.createRequests[0];
    const message = sentInitialMessage(request);
    expect(JSON.stringify(message.content)).toContain("and then more");
    expect(collectImageAtoms(message.content)).toHaveLength(1);
    expect(message.messageId).toBeTruthy();
    expect(message.clientActionId).toBeTruthy();
    expect(testState.putBlobCalls).toHaveLength(1);
    expect(testState.onSubmitted).toHaveBeenCalledTimes(1);
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID]
        ?.content,
    ).not.toEqual(typed);
  });

  describe("when its computer changes owner during the upload", () => {
    const PERSONAL = sandboxHostEntry(HOST_ID, null);
    const TEAM = sandboxHostEntry(HOST_ID, { id: "team-1", name: "Team" });
    afterEach(() => resetHostDirectoryRows());

    async function sendAcross(row: typeof PERSONAL): Promise<void> {
      installHostDirectoryRows([PERSONAL]);
      recordNegotiatedHostManifest(HOST_ID, {
        "epic.createChat": { major: 1, minor: 2 },
      });
      imageStoreMocks.getImageBytes.mockResolvedValue(IMAGE_BYTES);
      renderModal(byHashImageDoc("first"));
      act(() => {
        testState.bodySubmit?.();
      });
      await waitFor(() => {
        expect(testState.putBlobCalls).toHaveLength(1);
      });
      installHostDirectoryRows([row]);
      await act(async () => {
        releaseOldestPutBlob(true);
        await flushMicrotasks();
      });
    }

    it("creates nothing, keeps the draft with its image, and says why", async () => {
      await sendAcross(TEAM);
      expect(
        await screen.findAllByText(HOST_OWNER_CHANGED_MESSAGE),
      ).toHaveLength(1);
      expect(testState.createRequests).toEqual([]);
      expect(testState.onSubmitted).not.toHaveBeenCalled();
      expect(testState.editor?.getJSON()).toEqual(byHashImageDoc("first"));

      // Sending again is the person's own press, for the owner now.
      await submitAndSettle();
      expect(testState.createRequests).toHaveLength(1);
    });

    it.each([TEAM, PERSONAL])(
      "uploads an image still being read only to the same owner",
      async (row) => {
        installHostDirectoryRows([PERSONAL]);
        recordNegotiatedHostManifest(HOST_ID, {
          "epic.createChat": { major: 1, minor: 2 },
        });
        const reading = Promise.withResolvers<void>();
        const read = Promise.withResolvers<Uint8Array>();
        imageStoreMocks.getImageBytes.mockImplementation(() => {
          reading.resolve();
          return read.promise;
        });
        renderModal(byHashImageDoc("first"));
        act(() => {
          testState.bodySubmit?.();
        });
        await reading.promise;
        installHostDirectoryRows([row]);
        await act(async () => {
          read.resolve(IMAGE_BYTES);
          await flushMicrotasks();
        });
        if (row === TEAM)
          await screen.findAllByText(HOST_OWNER_CHANGED_MESSAGE);
        else
          await waitFor(() => expect(testState.putBlobCalls).toHaveLength(1));
        expect(testState.putBlobCalls).toHaveLength(row === TEAM ? 0 : 1);
        expect(testState.createRequests).toEqual([]);
      },
    );

    it("creates the chat when the owner is the same", async () => {
      await sendAcross(PERSONAL);
      expect(testState.createRequests).toHaveLength(1);
    });
  });

  it("leaves a replacement draft unsent when the host deletes the pressed draft during preparation", async () => {
    recordNegotiatedHostManifest(HOST_ID, {
      "epic.createChat": { major: 1, minor: 2 },
    });
    imageStoreMocks.getImageBytes.mockResolvedValue(IMAGE_BYTES);
    renderModal(byHashImageDoc("original"));
    const store = useNewConversationModalStore;
    const pressedId = store.getState().draftPatchesByEpicId[EPIC_ID]?.draftId;
    if (pressedId === null || pressedId === undefined)
      throw new Error("Expected a draft identity");

    act(() => {
      testState.bodySubmit?.();
    });
    await waitFor(() => expect(testState.putBlobCalls).toHaveLength(1));

    const replacement = byHashImageDoc("replacement");
    act(() => {
      applyNewChatHostDelete(pressedId);
      store.getState().setContent(EPIC_ID, replacement);
      testState.installEditor?.(replacement);
      releaseOldestPutBlob(true);
    });

    expect(await screen.findByText(DRAFT_CHANGED_NOTICE)).not.toBeNull();
    expect(testState.createRequests).toHaveLength(0);
    const kept = store.getState().draftPatchesByEpicId[EPIC_ID];
    expect(kept?.draftId).not.toBe(pressedId);
    expect(kept?.content).toEqual(replacement);
  });

  it("a model change during the by-hash upload rides along: one create with the new model", async () => {
    recordNegotiatedHostManifest(HOST_ID, {
      "epic.createChat": { major: 1, minor: 2 },
    });
    imageStoreMocks.getImageBytes.mockResolvedValue(IMAGE_BYTES);
    renderModal(byHashImageDoc("pick another model"));

    act(() => {
      testState.bodySubmit?.();
    });
    await waitFor(() => {
      expect(testState.putBlobCalls).toHaveLength(1);
    });
    act(() => {
      testState.setModel?.("opus");
    });

    act(() => {
      releaseOldestPutBlob(true);
    });
    await waitFor(() => {
      expect(testState.createRequests).toHaveLength(1);
    });
    await submitAndSettle();

    expect(testState.createRequests).toHaveLength(1);
    expect(screen.queryByText(DRAFT_CHANGED_NOTICE)).toBeNull();
    expect(
      sentInitialMessage(testState.createRequests[0]).settings?.model,
    ).toBe("opus");
  });

  it("keeps the draft and shows a notice when the named account changes without an edit", async () => {
    recordNegotiatedHostManifest(HOST_ID, {
      "epic.createChat": { major: 1, minor: 2 },
    });
    testState.setNamedSelection?.("profile-work");
    imageStoreMocks.getImageBytes.mockResolvedValue(IMAGE_BYTES);
    const draft = byHashImageDoc("keep this on account change");
    useNewConversationModalStore.getState().setContent(EPIC_ID, draft);
    renderModal(draft);

    act(() => {
      testState.bodySubmit?.();
    });
    await waitFor(() => expect(testState.putBlobCalls).toHaveLength(1));
    act(() => {
      testState.setNamedSelection?.("profile-home");
      releaseOldestPutBlob(true);
    });

    expect(await screen.findByText(ACCOUNT_CHANGED_NOTICE)).not.toBeNull();
    expect(testState.createRequests).toHaveLength(0);
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID]
        ?.content,
    ).toEqual(draft);
  });

  it("keeps the edited draft when its named account changes during staged by-hash preparation", async () => {
    recordNegotiatedHostManifest(HOST_ID, {
      "epic.createChat": { major: 1, minor: 2 },
    });
    const surfaceKey = newConversationSurfaceKey(EPIC_ID);
    testState.setNamedSelection?.("profile-work");
    imageStoreMocks.getImageBytes.mockResolvedValue(IMAGE_BYTES);
    const view = renderModal(byHashImageDoc("send on work"));

    act(() => {
      testState.bodySubmit?.();
    });
    await waitFor(() => {
      expect(testState.putBlobCalls).toHaveLength(1);
    });
    expect(testState.selectionAtSend).toEqual({
      harnessId: "codex",
      modelSlug: "shared-model",
      profileId: "profile-work",
    });
    expect(testState.createRequests).toHaveLength(0);
    expect(
      Object.values(usePendingSandboxSendStore.getState().sends),
    ).toHaveLength(0);

    const updatedDraft = byHashImageDoc("keep this after the account changes");
    act(() => {
      testState.sandboxStagingEnabled = true;
      useStagedSandboxStore.getState().stage(surfaceKey, STAGED_NEW_TARGET);
      view.rerender(<Harness />);
      testState.setNamedSelection?.("profile-home");
      useNewConversationModalStore.getState().setContent(EPIC_ID, updatedDraft);
      testState.installEditor?.(updatedDraft);
    });

    const preparationSettled = new Promise<void>((resolve) => {
      testState.preparationSettled = () => resolve();
    });
    await act(async () => {
      releaseOldestPutBlob(true);
      await preparationSettled;
    });

    expect(screen.getByText(ACCOUNT_CHANGED_NOTICE)).not.toBeNull();
    expect(testState.createRequests).toHaveLength(0);
    expect(testState.putBlobCalls).toHaveLength(1);
    expect(testState.onSubmitted).not.toHaveBeenCalled();
    expect(
      Object.values(usePendingSandboxSendStore.getState().sends),
    ).toHaveLength(0);
    expect(readStagedSandbox(surfaceKey)).toMatchObject({
      phase: "staged",
      target: STAGED_NEW_TARGET,
      sendTaken: false,
    });
    expect(testState.readToolbarSelection?.().profileId).toBe("profile-home");
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID]
        ?.content,
    ).toEqual(updatedDraft);

    act(() => {
      testState.bodySubmit?.();
    });
    await waitFor(() => expect(testState.onSubmitted).toHaveBeenCalledTimes(1));

    expect(testState.createRequests).toHaveLength(0);
    const sends = Object.values(usePendingSandboxSendStore.getState().sends);
    expect(sends).toHaveLength(1);
    const handedSend = sends[0];
    expect(handedSend.request.kind).toBe("chat");
    expect(handedSend.settings).toMatchObject({
      harnessId: "codex",
      model: "shared-model",
      profileId: "profile-home",
    });
    expect(readStagedSandbox(surfaceKey)).toBeNull();
    expect(
      readStagedSandbox(pendingSendSurfaceKey(handedSend.id)),
    ).toMatchObject({
      target: STAGED_NEW_TARGET,
      sendTaken: true,
    });
  });

  it("a second submit during the by-hash upload await is a no-op", async () => {
    recordNegotiatedHostManifest(HOST_ID, {
      "epic.createChat": { major: 1, minor: 2 },
    });
    imageStoreMocks.getImageBytes.mockResolvedValue(IMAGE_BYTES);
    renderModal(byHashImageDoc("look"));

    act(() => {
      testState.bodySubmit?.();
    });
    await waitFor(() => {
      expect(testState.putBlobCalls).toHaveLength(1);
    });

    act(() => {
      testState.bodySubmit?.();
    });
    expect(testState.createRequests).toHaveLength(0);

    await act(async () => {
      releaseOldestPutBlob(true);
      await flushMicrotasks();
    });

    expect(testState.createRequests).toHaveLength(1);
    // The second submit never started an upload of its own either.
    expect(testState.putBlobCalls).toHaveLength(1);
  });

  // Item 39: the host refuses more than 32 distinct hashes with an
  // `InvalidArgumentError` no surface renders, so this is checked on the
  // PLAN, before any upload, and toasted instead.
  it("refuses over the per-message hash cap with a toast, before uploading anything", async () => {
    recordNegotiatedHostManifest(HOST_ID, {
      "epic.createChat": { major: 1, minor: 2 },
    });
    imageStoreMocks.getImageBytes.mockResolvedValue(IMAGE_BYTES);
    renderModal(byHashManyImagesDoc(33));

    await submitAndSettle();
    // Drain every upload the cap check should have prevented from ever being
    // dispatched: with the cap enforced there is nothing pending here, so this
    // is a no-op on the real path - but it is what makes `createRequests`
    // below a genuine proof rather than a race that happens to read 0 because
    // the promise chain has not settled yet.
    while ((testState.putBlobResponse?.length ?? 0) > 0) {
      await act(async () => {
        releaseOldestPutBlob(true);
        await flushMicrotasks();
      });
    }

    expect(toast.error).toHaveBeenCalledWith("Too many images to attach.", {
      description:
        "A single message can carry at most 32 images. Remove some and try again.",
    });
    expect(testState.putBlobCalls).toHaveLength(0);
    expect(testState.createRequests).toHaveLength(0);
  });

  // One eligible image passes the upload cap, but after inlining the
  // 32 other hashes bring the wire count to 33, over the limit of 32.
  it("refuses a mixed document at 33 wire hashes even though only 1 hash is eligible", async () => {
    recordNegotiatedHostManifest(HOST_ID, {
      "epic.createChat": { major: 1, minor: 2 },
    });
    imageStoreMocks.getImageBytes.mockImplementation((hash) =>
      Promise.resolve(hash === BY_HASH_SHA256 ? IMAGE_BYTES : undefined),
    );
    renderModal(mixedCapDoc());

    act(() => {
      testState.bodySubmit?.();
    });
    await waitFor(() => {
      expect(testState.putBlobCalls).toHaveLength(1);
    });
    // The pre-upload check saw only the eligible set (1 hash) and let this
    // through - the eligible node is the ONLY one that ever uploads.
    expect(testState.putBlobCalls[0]?.sha256).toBe(BY_HASH_SHA256);

    await act(async () => {
      releaseOldestPutBlob(true);
      await flushMicrotasks();
    });
    // Drain anything else still pending so a red here is never a race that
    // happens to read the right numbers before the promise chain settles.
    while ((testState.putBlobResponse?.length ?? 0) > 0) {
      await act(async () => {
        releaseOldestPutBlob(true);
        await flushMicrotasks();
      });
    }

    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith("Too many images to attach.", {
      description:
        "A single message can carry at most 32 images. Remove some and try again.",
    });
    expect(testState.putBlobCalls).toHaveLength(1);
    expect(testState.createRequests).toHaveLength(0);
    // The modal did not close: the draft it started with is untouched and
    // `onSubmitted` never fired.
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID],
    ).not.toBeUndefined();
    expect(testState.onSubmitted).not.toHaveBeenCalled();
  });
});

describe("new-conversation modal: an account change during the image read", () => {
  /** The dialog placed on a real host client, its first image read held. */
  async function placeOnRealHost(): Promise<{
    readonly host: AccountHost;
    readonly signIn: RealSignInBinding;
    readonly createdAs: Array<string | null>;
    readonly reading: Promise<void>;
    readonly releaseInitialRead: () => void;
    /** Releases the read and waits for its preparation to end. */
    readonly finishRead: () => Promise<void>;
  }> {
    signInBinding = await createRealSignInBinding();
    useNewConversationModalStore.getState().setContent(EPIC_ID, DIRTY_CONTENT);
    testState.writePressBinding = signInBinding.binding;
    const host = createAccountHost({ "drafts.putBlob": () => ({ ok: true }) });
    host.signIn("user-a");
    PLACEMENT_TARGET = {
      resolvedHostId: host.hostId,
      client: host.client,
      hostLabel: "Account Host",
      isPinned: false,
      namedHostDead: false,
    };
    recordNegotiatedHostManifest(host.hostId, {
      "epic.createChat": { major: 1, minor: 2 },
    });
    const reading = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    imageStoreMocks.getImageBytes.mockResolvedValue(IMAGE_BYTES);
    imageStoreMocks.getImageBytes.mockImplementationOnce(async () => {
      reading.resolve();
      await release.promise;
      return IMAGE_BYTES;
    });
    const createdAs: Array<string | null> = [];
    testState.createChat.mockImplementation(() => {
      createdAs.push(host.client.getRequestContextUserId());
      return Promise.resolve({ initialTurnStarted: false });
    });
    // Listening before any press: an account change can end the preparation
    // before the held read is released.
    const settled = new Promise<void>((resolve) => {
      testState.preparationSettled = resolve;
    });
    return {
      host,
      signIn: signInBinding,
      createdAs,
      reading: reading.promise,
      releaseInitialRead: () => release.resolve(),
      finishRead: async () => {
        await act(async () => {
          release.resolve();
          await settled;
        });
      },
    };
  }

  async function submitMixedCapToHeldInliningRead() {
    const placed = await placeOnRealHost();
    const lateHash = `${BY_HASH_SHA256.slice(0, 62)}00`;
    const inliningStarted = Promise.withResolvers<void>();
    const releaseInlining = Promise.withResolvers<
      Uint8Array<ArrayBuffer> | undefined
    >();
    imageStoreMocks.getImageBytes.mockImplementation(async (hash) => {
      if (hash === lateHash) {
        inliningStarted.resolve();
        return releaseInlining.promise;
      }
      return hash === BY_HASH_SHA256 ? IMAGE_BYTES : undefined;
    });
    renderModal(mixedCapDoc());
    try {
      act(() => testState.bodySubmit?.());
      await placed.reading;
      placed.releaseInitialRead();
      await waitFor(() => {
        expect(placed.host.sent()).toEqual([
          { method: "drafts.putBlob", account: "user-a" },
        ]);
      });
      await inliningStarted.promise;
      return { placed, releaseInlining };
    } catch (error) {
      placed.releaseInitialRead();
      releaseInlining.resolve(undefined);
      throw error;
    }
  }

  it("does not show the late 33-hash refusal after the original press ends", async () => {
    const { placed, releaseInlining } =
      await submitMixedCapToHeldInliningRead();
    const contentBefore =
      useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID]
        ?.content;
    const preparationSettled = new Promise<void>((resolve) => {
      testState.preparationSettled = resolve;
    });
    try {
      if (contentBefore === undefined)
        throw new Error("expected the modal draft to remain installed");
      await act(async () => {
        await placed.signIn.switchTo("user-b");
        placed.host.signIn("user-b");
        releaseInlining.resolve(undefined);
        await preparationSettled;
      });

      expect(toast.error).not.toHaveBeenCalledWith(
        "Too many images to attach.",
        expect.anything(),
      );
      expect(placed.host.sent()).toEqual([
        { method: "drafts.putBlob", account: "user-a" },
      ]);
      expect(testState.createRequests).toHaveLength(0);
      expect(testState.onSubmitted).not.toHaveBeenCalled();
      expect(
        Object.values(useInitialChatHandoffStore.getState().handoffs),
      ).toHaveLength(0);
      expect(
        useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID],
      ).toBeUndefined();
      await act(async () => {
        await placed.signIn.switchTo("user-a");
      });
      expect(
        useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID]
          ?.content,
      ).toEqual(contentBefore);
    } finally {
      placed.releaseInitialRead();
      releaseInlining.resolve(undefined);
    }
  });

  it("shows the late 33-hash refusal when the original sign-in is still current", async () => {
    const { placed, releaseInlining } =
      await submitMixedCapToHeldInliningRead();
    const preparationSettled = new Promise<void>((resolve) => {
      testState.preparationSettled = resolve;
    });
    try {
      await act(async () => {
        releaseInlining.resolve(undefined);
        await preparationSettled;
      });

      expect(toast.error).toHaveBeenCalledTimes(1);
      expect(toast.error).toHaveBeenCalledWith("Too many images to attach.", {
        description:
          "A single message can carry at most 32 images. Remove some and try again.",
      });
      expect(placed.host.sent()).toEqual([
        { method: "drafts.putBlob", account: "user-a" },
      ]);
      expect(testState.createRequests).toHaveLength(0);
      expect(testState.onSubmitted).not.toHaveBeenCalled();
    } finally {
      placed.releaseInitialRead();
      releaseInlining.resolve(undefined);
    }
  });

  /** Gives B a stored draft for the epic, then returns the session to A. */
  async function storeDraftForB(
    placed: {
      readonly host: AccountHost;
      readonly signIn: RealSignInBinding;
    },
    draft: JsonContent,
  ): Promise<void> {
    await act(async () => {
      await placed.signIn.switchTo("user-b");
      placed.host.signIn("user-b");
    });
    act(() => {
      useNewConversationModalStore.getState().setContent(EPIC_ID, draft);
    });
    await act(async () => {
      await placed.signIn.switchTo("user-a");
      placed.host.signIn("user-a");
    });
  }

  /** A's edit as the real dialog records it: every change reaches the store. */
  function editAsA(draft: JsonContent): void {
    act(() => {
      useNewConversationModalStore.getState().setContent(EPIC_ID, draft);
    });
  }

  function editorContent(): JsonContent {
    const editor = testState.editor;
    if (editor === null) throw new Error("the dialog has no editor");
    return editor.getJSON();
  }

  function plainDoc(text: string): JsonContent {
    return {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text }] }],
    };
  }

  /** A presses with the image read held, then B signs in and the read ends. */
  async function pressAsAThenSwitchToB(aDoc: JsonContent, bDoc: JsonContent) {
    const placed = await placeOnRealHost();
    await storeDraftForB(placed, bDoc);
    editAsA(aDoc);
    renderModal(aDoc);
    act(() => {
      testState.bodySubmit?.();
    });
    await act(async () => {
      await placed.reading;
    });
    await act(async () => {
      await placed.signIn.switchTo("user-b");
      placed.host.signIn("user-b");
    });
    await placed.finishRead();
    return placed;
  }

  it("shows B's own draft after A to B, and the next press sends nothing of A's text or image as B", async () => {
    const aDoc = byHashImageDoc("pressed as A");
    const bDoc = plainDoc("B draft only");
    const placed = await pressAsAThenSwitchToB(aDoc, bDoc);

    expect(editorContent()).toEqual(bDoc);
    expect(testState.createRequests).toHaveLength(0);

    act(() => {
      testState.bodySubmit?.();
    });
    await waitFor(() => {
      expect(testState.createRequests).toHaveLength(1);
    });
    expect(placed.createdAs).toEqual(["user-b"]);
    const content = sentInitialMessage(testState.createRequests[0]).content;
    expect(JSON.stringify(content)).toContain("B draft only");
    expect(JSON.stringify(content)).not.toContain("pressed as A");
    expect(collectImageAtoms(content)).toHaveLength(0);
    expect(placed.host.sent()).toEqual([]);
  });

  it("shows A's text and image again when A returns", async () => {
    const aDoc = byHashImageDoc("pressed as A");
    const placed = await pressAsAThenSwitchToB(aDoc, plainDoc("B draft only"));
    expect(editorContent()).toEqual(plainDoc("B draft only"));

    await act(async () => {
      await placed.signIn.switchTo("user-a");
      placed.host.signIn("user-a");
    });

    expect(editorContent()).toEqual(aDoc);
    expect(JSON.stringify(editorContent())).toContain("pressed as A");
    expect(collectImageAtoms(editorContent())).toHaveLength(1);
    expect(testState.createRequests).toHaveLength(0);
  });

  it("empties the dialog after A to B when B has no stored draft, and a press sends nothing of A's", async () => {
    const placed = await placeOnRealHost();
    const aDoc = byHashImageDoc("pressed as A");
    editAsA(aDoc);
    renderModal(aDoc);
    act(() => {
      testState.bodySubmit?.();
    });
    await act(async () => {
      await placed.reading;
    });
    await act(async () => {
      await placed.signIn.switchTo("user-b");
      placed.host.signIn("user-b");
    });
    await placed.finishRead();

    // B, a fresh account, has nothing stored: the dialog shows an empty draft.
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID],
    ).toBeUndefined();
    expect(editorContent()).toEqual(createEmptyNewConversationContent());
    expect(testState.createRequests).toHaveLength(0);

    // A press as B sends nothing of A's text or image.
    await submitAndSettle();
    const sentAsB = testState.createRequests.map(
      (request) => sentInitialMessage(request).content,
    );
    expect(
      sentAsB.filter((content) =>
        JSON.stringify(content).includes("pressed as A"),
      ),
    ).toEqual([]);
    expect(sentAsB.flatMap((content) => collectImageAtoms(content))).toEqual(
      [],
    );
    expect(placed.host.sent()).toEqual([]);

    // A's text and image are still A's when A returns.
    await act(async () => {
      await placed.signIn.switchTo("user-a");
      placed.host.signIn("user-a");
    });
    expect(editorContent()).toEqual(aDoc);
    expect(collectImageAtoms(editorContent())).toHaveLength(1);
  });

  it("ends the preparation as soon as the account changes during the image read, uploading and creating nothing, and keeps the draft and its image with its account", async () => {
    const placed = await placeOnRealHost();
    const aDoc = byHashImageDoc("kept across the switch");
    const bDoc = plainDoc("B draft only");
    await storeDraftForB(placed, bDoc);
    editAsA(aDoc);
    let settled = false;
    const settledOnce = new Promise<void>((resolve) => {
      testState.preparationSettled = () => {
        settled = true;
        resolve();
      };
    });
    renderModal(aDoc);
    act(() => {
      testState.bodySubmit?.();
    });
    await act(async () => {
      await placed.reading;
    });

    try {
      await act(async () => {
        await placed.signIn.switchTo("user-b");
        placed.host.signIn("user-b");
      });

      await waitFor(() => {
        expect(settled).toBe(true);
      });
      expect(placed.host.sent()).toEqual([]);
      expect(testState.createRequests).toHaveLength(0);
      expect(testState.onSubmitted).not.toHaveBeenCalled();

      // The dialog shows B's own draft while B is signed in.
      expect(editorContent()).toEqual(bDoc);
      expect(collectImageAtoms(editorContent())).toHaveLength(0);

      // A's text and image stay with A and come back with A.
      await act(async () => {
        await placed.signIn.switchTo("user-a");
        placed.host.signIn("user-a");
      });
      expect(editorContent()).toEqual(aDoc);
      expect(collectImageAtoms(editorContent())).toHaveLength(1);
      expect(placed.host.sent()).toEqual([]);
      expect(testState.createRequests).toHaveLength(0);
    } finally {
      // Its own settle ends the case, so no late one reaches the next case.
      await act(async () => {
        placed.releaseInitialRead();
        await settledOnce;
      });
    }
  });

  it("creates nothing as B, shows B's stored draft, and the next press goes out as B once", async () => {
    // A and B hold different images: distinct bytes, distinct hashes.
    const hashA = BY_HASH_SHA256;
    const hashB = `${BY_HASH_SHA256.slice(0, 62)}ff`;
    const bytesB = new Uint8Array([1, 2, 3, 4]);
    const aDoc = imageDocWithHash("pressed as A", hashA);
    const bDoc = imageDocWithHash("pressed as B", hashB);
    const placed = await pressAsAThenSwitchToB(aDoc, bDoc);
    const bytesByHash = new Map([
      [hashA, IMAGE_BYTES],
      [hashB, bytesB],
    ]);
    imageStoreMocks.getImageBytes.mockImplementation((hash) =>
      Promise.resolve(bytesByHash.get(hash)),
    );

    expect(testState.createRequests).toHaveLength(0);
    expect(placed.host.sent()).toEqual([]);
    expect(testState.onSubmitted).not.toHaveBeenCalled();
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID]
        ?.content,
    ).toEqual(bDoc);
    expect(editorContent()).toEqual(bDoc);

    act(() => {
      testState.bodySubmit?.();
    });
    await waitFor(() => {
      expect(testState.createRequests).toHaveLength(1);
    });
    expect(placed.createdAs).toEqual(["user-b"]);
    expect(placed.host.sent()).toEqual([
      { method: "drafts.putBlob", account: "user-b" },
    ]);
    const content = sentInitialMessage(testState.createRequests[0]).content;
    expect(JSON.stringify(content)).toContain("pressed as B");
    expect(JSON.stringify(content)).not.toContain("pressed as A");
    const atoms = collectImageAtoms(content);
    expect(atoms).toHaveLength(1);
    expect(atoms[0]?.hash).toBe(hashB);
    expect(JSON.stringify(content)).not.toContain(hashA);
    const uploadedHashes = placed.host.messenger.calls
      .filter((call) => call.method === "drafts.putBlob")
      .map((call) => JSON.stringify(call.params));
    expect(uploadedHashes).toHaveLength(1);
    expect(uploadedHashes[0]).toContain(hashB);
    expect(uploadedHashes[0]).not.toContain(hashA);
    await act(async () => {
      await placed.signIn.switchTo("user-a");
    });
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID]
        ?.content,
    ).toEqual(aDoc);
  });

  it("sends nothing as B from the re-entry after typing during the read", async () => {
    const placed = await placeOnRealHost();
    renderModal(byHashImageDoc("first"));
    act(() => {
      testState.bodySubmit?.();
    });
    await act(async () => {
      await placed.reading;
    });

    // Typed over the image, so the re-entry would create at once.
    await act(async () => {
      useNewConversationModalStore
        .getState()
        .setContent(EPIC_ID, DIRTY_CONTENT);
      testState.installEditor?.(DIRTY_CONTENT);
      await placed.signIn.switchTo("user-b");
      placed.host.signIn("user-b");
    });
    await placed.finishRead();

    expect(testState.createRequests).toHaveLength(0);
    expect(placed.host.sent()).toEqual([]);
    expect(testState.onSubmitted).not.toHaveBeenCalled();
  });

  it("ends the press at the annotation capture read after attachment preparation", async () => {
    const placed = await placeOnRealHost();
    recordNegotiatedHostManifest(placed.host.hostId, {
      "epic.createChat": { major: 1, minor: 5 },
    });
    const crop: CanvasAnnotationRecord = {
      kind: "browser-annotation",
      annotationId: "held-capture",
      source: {
        kind: "canvas",
        artifactId: "canvas",
        artifactTitle: "Board",
        boardPath: "board.html",
        canvasPage: null,
      },
      capturedAt: 1,
      comment: "",
      counts: { elements: 1, regions: 0, strokes: 0 },
      elements: [],
      imageFileName: "crop.png",
      imageHash: "c".repeat(64),
      droppedElementCount: 0,
    };
    setNewConversationAnnotations(EPIC_ID, "user-a", [crop]);
    expect(readNewConversationAnnotations(EPIC_ID)).toEqual([crop]);
    const captureStarted = Promise.withResolvers<void>();
    const releaseCapture = Promise.withResolvers<void>();
    renderModal(byHashImageDoc("held annotation capture"));
    act(() => testState.bodySubmit?.());
    await placed.reading;
    imageStoreMocks.getImageBytes.mockImplementationOnce(async () => {
      captureStarted.resolve();
      await releaseCapture.promise;
      return IMAGE_BYTES;
    });
    await placed.finishRead();
    await captureStarted.promise;
    await waitFor(() => {
      expect(placed.host.sent()).toEqual([
        { method: "drafts.putBlob", account: "user-a" },
      ]);
    });

    await act(async () => {
      await placed.signIn.switchTo("user-b");
      placed.host.signIn("user-b");
      releaseCapture.resolve();
      await placed.signIn.switchTo("user-a");
      placed.host.signIn("user-a");
    });

    act(() => testState.bodySubmit?.());
    await waitFor(() => expect(testState.createRequests).toHaveLength(1));
    expect(placed.createdAs).toEqual(["user-a"]);
    expect(placed.host.sent()).toEqual([
      { method: "drafts.putBlob", account: "user-a" },
    ]);
  });
});

// A blob confirmation belongs to one host. On a switch, liveHostHeld
// retracts it so the next reconciliation pass reads the bytes and inlines
// them for the new host. Bare hashes would leave the image unresolved.
describe("new-conversation modal: destination race during the by-hash upload", () => {
  it("a destination switch mid-upload rides along: one create on the new host, inline, with no notice", async () => {
    recordNegotiatedHostManifest(HOST_ID, {
      "epic.createChat": { major: 1, minor: 2 },
    });
    // Host B has not negotiated the by-hash minor, so the press that goes to
    // it must carry bytes and not A's hash-only node.
    recordNegotiatedHostManifest(HOST_ID_B, {
      "epic.createChat": { major: 1, minor: 1 },
    });
    imageStoreMocks.getImageBytes.mockResolvedValue(IMAGE_BYTES);
    const view = renderModal(byHashImageDoc("switch"));

    act(() => {
      testState.bodySubmit?.();
    });
    await waitFor(() => {
      expect(testState.putBlobCalls).toHaveLength(1);
    });
    expect(testState.putBlobCalls[0]).toEqual({
      sha256: BY_HASH_SHA256,
      hostId: HOST_ID,
    });

    PLACEMENT_TARGET = makePlacementTarget(HOST_ID_B, "Other Host");
    act(() => {
      view.rerender(<Harness />);
    });

    act(() => {
      releaseOldestPutBlob(true);
    });
    await waitFor(() => {
      expect(testState.createRequests).toHaveLength(1);
    });
    await submitAndSettle();

    expect(testState.createRequests).toHaveLength(1);
    expect(screen.queryByText(DRAFT_CHANGED_NOTICE)).toBeNull();
    expect(testState.createRequests[0]?.hostId).toBe(HOST_ID_B);
    expect(testState.putBlobCalls).toHaveLength(1);
    const message = sentInitialMessage(testState.createRequests[0]);
    expect(message.attachmentsByHash ?? false).toBe(false);
    const atoms = collectImageAtoms(message.content);
    expect(atoms[0]?.b64content).not.toBeNull();
    expect(atoms[0]?.hash ?? null).toBeNull();
  });
});

describe("new-conversation modal: the first message's files", () => {
  afterEach(() => {
    resetHostConnectionRegistryForTest();
  });

  /** A computer that lacks `file` until it is put to it. */
  function fileTarget(hostId: string, file: DeviceFile) {
    let stored = false;
    const asked = vi.fn();
    const requestWithOptions = vi.fn(
      (
        method: string,
        _params: { readonly sha256: string },
        _options: { readonly signal: AbortSignal | undefined },
      ): Promise<unknown> => {
        if (method === "drafts.findFiles") {
          asked();
          return Promise.resolve({
            missing: stored ? [] : [file.hash],
            unread: [],
          });
        }
        if (method === "drafts.readFile")
          return Promise.resolve({ ok: false, reason: "missing" });
        stored = true;
        return Promise.resolve({ ok: true });
      },
    );
    const target: PlacementTarget = {
      ...makePlacementTarget(hostId, "Files Host"),
      client: {
        getActiveHostId: () => hostId,
        request: vi.fn<(method: string, params: unknown) => Promise<unknown>>(),
        requestWithOptions,
      },
    };
    return { target, asked, requestWithOptions };
  }

  async function deviceHolds(file: DeviceFile): Promise<void> {
    installFreshIndexedDb();
    await putAndEnd(startImageWrite(), file.bytes);
    imageStoreMocks.getImageBytes.mockResolvedValue(file.bytes);
  }

  it("uploads what the computer lacks before the chat is created", async () => {
    const file = await deviceFile("a.csv");
    await deviceHolds(file);
    const computer = fileTarget(HOST_ID, file);
    PLACEMENT_TARGET = computer.target;
    renderModal(docOfDeviceFiles([file]));

    act(() => {
      testState.bodySubmit?.();
    });
    await waitFor(() => expect(testState.createRequests).toHaveLength(1));

    expect(
      computer.requestWithOptions.mock.calls.map(([method]) => method),
    ).toEqual(["drafts.findFiles", "drafts.putBlob", "drafts.findFiles"]);
    const message = sentInitialMessage(testState.createRequests[0]);
    expect(messageFiles(message.content).map(({ hash }) => hash)).toEqual([
      file.hash,
    ]);
  });

  it("uploads no file while no model is picked", async () => {
    const file = await deviceFile("a.csv");
    await deviceHolds(file);
    const computer = fileTarget(HOST_ID, file);
    PLACEMENT_TARGET = computer.target;
    renderModal(docOfDeviceFiles([file]));
    act(() => {
      testState.setModel?.("");
    });

    await submitAndSettle();
    expect(computer.requestWithOptions).not.toHaveBeenCalled();

    act(() => {
      testState.setModel?.("opus");
    });
    act(() => {
      testState.bodySubmit?.();
    });
    await waitFor(() => expect(testState.createRequests).toHaveLength(1));
  });

  it("shows Send as busy while files are on their way, and as ready again once the computer refuses one", async () => {
    const file = await deviceFile("a.csv");
    await deviceHolds(file);
    const computer = fileTarget(HOST_ID, file);
    const asked = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<never>();
    computer.requestWithOptions.mockImplementation(() => {
      asked.resolve();
      return answer.promise;
    });
    PLACEMENT_TARGET = computer.target;
    renderModal(docOfDeviceFiles([file]));
    const ready = { canSubmit: true, attachmentPending: false };
    expect(testState.bodySend).toEqual(ready);
    const settled = new Promise<void>((resolve) => {
      testState.preparationSettled = resolve;
    });

    act(() => {
      testState.bodySubmit?.();
    });
    await asked.promise;
    expect(testState.bodySend).toEqual({
      canSubmit: false,
      attachmentPending: true,
    });

    await act(async () => {
      answer.reject(new Error("the computer went away"));
      await settled;
    });
    expect(testState.bodySend).toEqual(ready);
    expect(testState.createRequests).toEqual([]);
  });

  it("stays open and names a file a team's computer cannot be given", async () => {
    installHostDirectoryRows([
      sandboxHostEntry(HOST_ID, { id: "team-1", name: "Team" }),
    ]);
    const file = await deviceFile("a.csv");
    PLACEMENT_TARGET = fileTarget(HOST_ID, file).target;
    const typed = docOfDeviceFiles([file]);
    renderModal(typed);

    act(() => {
      testState.bodySubmit?.();
    });
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));

    expect(vi.mocked(toast.error).mock.calls[0][0]).toBe(
      "a.csv isn't available.",
    );
    expect(testState.createRequests).toEqual([]);
    expect(testState.onSubmitted).not.toHaveBeenCalled();
    expect(testState.editor?.getJSON()).toEqual(typed);
  });

  it("asks the newly picked computer when the pick changes during the question", async () => {
    const file = await deviceFile("a.csv");
    await deviceHolds(file);
    let answer: () => void = () => undefined;
    const first = fileTarget(HOST_ID, file);
    first.requestWithOptions.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = () => resolve({ missing: [], unread: [] });
        }),
    );
    const second = fileTarget(HOST_ID_B, file);
    PLACEMENT_TARGET = first.target;
    const view = renderModal(docOfDeviceFiles([file]));

    act(() => {
      testState.bodySubmit?.();
    });
    await waitFor(() =>
      expect(first.requestWithOptions).toHaveBeenCalledTimes(1),
    );
    PLACEMENT_TARGET = second.target;
    act(() => {
      view.rerender(<Harness />);
    });
    act(() => {
      answer();
    });
    await waitFor(() => expect(testState.createRequests).toHaveLength(1));

    expect(second.asked).toHaveBeenCalled();
    expect(testState.createRequests[0]?.hostId).toBe(HOST_ID_B);
  });

  it("shows the placement notice and uploads no file when placement refuses", async () => {
    const file = await deviceFile("a.csv");
    await deviceHolds(file);
    const computer = fileTarget(HOST_ID, file);
    PLACEMENT_TARGET = { ...computer.target, namedHostDead: true };
    renderModal(docOfDeviceFiles([file]));
    const settled = new Promise<void>((resolve) => {
      testState.preparationSettled = resolve;
    });

    act(() => {
      testState.bodySubmit?.();
    });
    await settled;

    expect(screen.getByText(/Files Host is offline\./)).toBeTruthy();
    expect(computer.requestWithOptions).not.toHaveBeenCalled();
    expect(testState.createRequests).toEqual([]);
  });

  it("refuses over the create image limit with a file without asking or uploading to the computer", async () => {
    recordNegotiatedHostManifest(HOST_ID, {
      "epic.createChat": { major: 1, minor: 2 },
    });
    const file = await deviceFile("a.csv");
    await deviceHolds(file);
    const computer = fileTarget(HOST_ID, file);
    PLACEMENT_TARGET = computer.target;
    const content: JsonContent = {
      type: "doc",
      content: [
        ...(byHashManyImagesDoc(33).content ?? []),
        ...(docOfDeviceFiles([file]).content ?? []),
      ],
    };
    renderModal(content);
    const settled = new Promise<void>((resolve) => {
      testState.preparationSettled = resolve;
    });

    act(() => {
      testState.bodySubmit?.();
    });
    await settled;

    expect(toast.error).toHaveBeenCalledWith(
      "Too many images to attach.",
      expect.anything(),
    );
    expect(computer.requestWithOptions).not.toHaveBeenCalled();
    expect(testState.createRequests).toEqual([]);
  });

  it("aborts the file upload signal without creating a chat or toasting when the modal closes", async () => {
    const file = await deviceFile("a.csv");
    await deviceHolds(file);
    const computer = fileTarget(HOST_ID, file);
    const putStarted = Promise.withResolvers<void>();
    let putSignal: AbortSignal | undefined;
    computer.requestWithOptions.mockImplementation(
      (method, _params, options) => {
        if (method === "drafts.findFiles") {
          computer.asked();
          return Promise.resolve({ missing: [file.hash], unread: [] });
        }
        putSignal = options.signal;
        putStarted.resolve();
        return new Promise((_resolve, reject) => {
          options.signal?.addEventListener(
            "abort",
            () => reject(new DOMException("Aborted", "AbortError")),
            { once: true },
          );
        });
      },
    );
    PLACEMENT_TARGET = computer.target;
    const view = renderModal(docOfDeviceFiles([file]));

    act(() => {
      testState.bodySubmit?.();
    });
    await putStarted.promise;

    const settled = new Promise<void>((resolve) => {
      testState.preparationSettled = resolve;
    });
    view.unmount();
    await settled;

    expect(putSignal?.aborted).toBe(true);
    expect(testState.createRequests).toEqual([]);
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.info).not.toHaveBeenCalled();
  });
});

const WORKTREE_WORKSPACE_PATH = "/tmp/traycer-byhash";

function stageWorktreeIntent(): void {
  useNewConversationModalStore
    .getState()
    .addResolvedFolders(
      EPIC_ID,
      { folders: [], folderInfoByPath: {}, primaryPath: null },
      [
        {
          path: WORKTREE_WORKSPACE_PATH,
          name: "traycer",
          repoIdentifier: { owner: "traycerai", repo: "traycer" },
          hostId: HOST_ID,
        },
      ],
    );
  useWorktreeIntentStagingStore
    .getState()
    .setIntent(newConversationModalStagingKey(HOST_ID, EPIC_ID, null), {
      entries: [
        {
          kind: "worktree",
          scripts: null,
          workspacePath: WORKTREE_WORKSPACE_PATH,
          repoIdentifier: null,
          isPrimary: true,
          branch: {
            type: "new",
            name: "feat-defer-byhash",
            source: "main",
            carryUncommittedChanges: false,
          },
        },
      ],
    });
}

// `deferWorktreeProvisioning` shares its negotiated minor
// (`@1.2`) with the by-hash gate, and the modal's own hold/seed bookkeeping -
// this suite already carries every OTHER fact the predicate needs
// (`hasInitialMessage`, a non-folderless workspace via `stageWorktreeIntent`
// above), so no third fixture file is needed for it.
describe("new-conversation modal: deferWorktreeProvisioning opt-in", () => {
  it("a worktree-intent create on a @1.2 host ships true and holds neither seed rows nor the binding listing", async () => {
    recordNegotiatedHostManifest(HOST_ID, {
      "epic.createChat": { major: 1, minor: 2 },
    });
    stageWorktreeIntent();
    renderModal(byHashImageDoc("defer please"));

    await submitAndSettle();

    expect(testState.createRequests).toHaveLength(1);
    const request = testState.createRequests[0];
    expect(request.deferWorktreeProvisioning).toBe(true);
    const seed = readEpicCreateSeed(EPIC_ID, request.chatId);
    expect(seed).not.toBeNull();
    // The CONSEQUENCE, not the literal field: neither reader treats this
    // create as authoritative for the epic's binding listing or as holding it
    // against the create-path refetch.
    expect(isEpicCreateSeedPending(HOST_ID, EPIC_ID)).toBe(false);
    expect(isEpicCreateHeld(HOST_ID, EPIC_ID)).toBe(false);
  });

  it("the same worktree intent on a @1.1 host ships no key and marks nothing", async () => {
    recordNegotiatedHostManifest(HOST_ID, {
      "epic.createChat": { major: 1, minor: 1 },
    });
    stageWorktreeIntent();
    renderModal(byHashImageDoc("no defer"));

    await submitAndSettle();

    expect(testState.createRequests).toHaveLength(1);
    const request = testState.createRequests[0];
    expect(request.deferWorktreeProvisioning).toBeUndefined();
    expect(readEpicCreateSeed(EPIC_ID, request.chatId)).toBeNull();
  });
});

/**
 * The modal unheld mark, pinned in the modal's own suite.
 *
 * The opt-in describe above pins the WIRE field and the entry's two
 * consumer-facing predicates. What it cannot see is the entry ITSELF: which
 * pair it is filed under, what its `release` closure actually invalidates, and
 * whether it exists by the time the create is dispatched. All three are
 * reachable only from a surface that owns the `queryClient` the closure
 * captured, which is why `QUERY_CLIENT` is hoisted above.
 *
 * The chatId is minted in the modal's own submit block (`uuidv4()`), not by the
 * host - the entry is keyed by the id this create CARRIES, and the assertion is
 * written against `request.chatId` for that reason rather than against any
 * value the response supplies.
 */
describe("new-conversation modal: the unheld seed mark", () => {
  const BINDINGS_KEY = hostQueryKeys.method<
    HostRpcRegistry,
    "worktree.listBindingsForEpic"
  >(HOST_ID, "worktree.listBindingsForEpic", { epicId: EPIC_ID });

  it("registers one unheld entry under the create's own chatId, and its release invalidates that epic's binding listing on that host", async () => {
    recordNegotiatedHostManifest(HOST_ID, {
      "epic.createChat": { major: 1, minor: 2 },
    });
    stageWorktreeIntent();
    renderModal(byHashImageDoc("defer and release"));

    await submitAndSettle();

    expect(testState.createRequests).toHaveLength(1);
    const request = testState.createRequests[0];
    const seed = readEpicCreateSeed(EPIC_ID, request.chatId);
    expect(seed).not.toBeNull();
    // The entry's facts spelled out, not read back through the two predicates
    // the opt-in describe uses: those answer `false` for an ABSENT entry too,
    // so on their own they cannot tell "registered unheld" from "not
    // registered at all".
    expect(seed?.hostId).toBe(HOST_ID);
    expect(seed?.seedRows).toBe(false);
    expect(seed?.heldForDeferredCreate).toBe(false);
    expect(seed?.seededMessageId).not.toBeNull();
    // Filed under the chat this create is FOR. A create with no chat files
    // under the null key, and this modal create must not.
    expect(readEpicCreateSeed(EPIC_ID, null)).toBeNull();

    // A closure that invalidates SOMETHING is half the claim; the key is the
    // other half. Exact-object equality rather than a `queryKey` field read, so
    // a widened call (an added `refetchType`, a dropped predicate) is a red
    // here and not a silent scope change.
    const invalidate = vi.spyOn(QUERY_CLIENT, "invalidateQueries");
    releaseEpicCreateSeed(EPIC_ID, request.chatId);
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(invalidate.mock.calls[0]?.[0]).toEqual({ queryKey: BINDINGS_KEY });
    expect(readEpicCreateSeed(EPIC_ID, request.chatId)).toBeNull();
  });

  // The opt-in describe's negative turns on the NEGOTIATED MINOR. This one
  // turns on a different fact of the four (no `kind: "worktree"` intent, and
  // hence a folderless mode), so a mark hoisted above `shouldDefer...` - which
  // a version-only negative still accepts on a @1.1 host - reddens here.
  it("a create with no staged worktree intent on the same @1.2 host ships no key and marks nothing", async () => {
    recordNegotiatedHostManifest(HOST_ID, {
      "epic.createChat": { major: 1, minor: 2 },
    });
    renderModal(byHashImageDoc("no intent"));

    await submitAndSettle();

    expect(testState.createRequests).toHaveLength(1);
    const request = testState.createRequests[0];
    expect(request.deferWorktreeProvisioning).toBeUndefined();
    expect(readEpicCreateSeed(EPIC_ID, request.chatId)).toBeNull();
  });

  it("registers the entry BEFORE the create is dispatched", async () => {
    recordNegotiatedHostManifest(HOST_ID, {
      "epic.createChat": { major: 1, minor: 2 },
    });
    stageWorktreeIntent();
    // Sampled INSIDE the dispatch. The entry is still registered when the
    // submit block returns either way, so a read taken after `submitAndSettle`
    // cannot tell a mark that PRECEDED `mutateAsync` from one that followed it
    // - which is the whole ordering claim, since the handoff opens a tab
    // eagerly off this same block and the driver reads the entry.
    //
    // A holder rather than a bare `let`: TS's flow analysis narrows a `let`
    // assigned only inside a callback to `null` at the assertion below.
    const dispatch: { seed: EpicCreateSeedEntry | null } = { seed: null };
    testState.createChat.mockImplementation((request) => {
      dispatch.seed = readEpicCreateSeed(EPIC_ID, request.chatId);
      return Promise.resolve({ initialTurnStarted: false });
    });
    renderModal(byHashImageDoc("ordered"));

    await submitAndSettle();

    expect(testState.createChat).toHaveBeenCalledTimes(1);
    expect(dispatch.seed).not.toBeNull();
    expect(dispatch.seed?.heldForDeferredCreate).toBe(false);
  });
});
