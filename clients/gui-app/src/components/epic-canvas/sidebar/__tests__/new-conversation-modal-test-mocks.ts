/**
 * The modules the in-Epic new-conversation modal reads, answered for a suite
 * that mounts the REAL `NewConversationModalBody`, `ComposerBody` and
 * `ComposerPromptEditor`: the modal's placement, its host, toolbar and
 * workspace surfaces, the renderer's file drop host, and the stream transport
 * of the early agent a typed message starts (none until a case installs one
 * with `installPrestartHost`). Imported first by each such suite, before
 * anything that loads the modal, so the mocks are in place when it loads.
 * What a case sets and reads is `testState`.
 */
import { IDLE_WAKE_GUARD } from "@/hooks/sandboxes/__tests__/sandbox-wake-guard-fixture";
import "@/lib/epics/__tests__/new-chat-prestart-host-mocks";
import type { ReactNode, RefObject } from "react";
import { vi } from "vitest";
import type { ModelOption } from "@/components/home/data/landing-options";
import type { ComposerBodyProps } from "@/components/home/composer/composer-body";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import type { FileAttachmentUploadClient } from "@/lib/composer/file-attachment-upload";
import type { CreateChatResponseV12 } from "@traycer/protocol/host/epic/unary-schemas";
import type { CreateChatMutationInput } from "@/hooks/epic/use-epic-chat-mutations";

export const testState = {
  /** Whether the staged send lets a Start go. */
  admitsStart: vi.fn(() => true),
  /** The host the modal's placement resolves to. */
  placementHostId: "host-a",
  /** This renderer's own host id, which the placement host is compared with. */
  localHostId: null as string | null,
  /** The placement host's client; the file route uploads through it. */
  client: null as FileAttachmentUploadClient | null,
  /** The `drafts.putBlob` request the placement client received. */
  putBlob: vi.fn<FileAttachmentUploadClient["requestWithOptions"]>(),
  /** What the renderer's file drop host resolves a dropped file to. */
  resolveDroppedFilePaths:
    vi.fn<(files: ReadonlyArray<File>) => Promise<string[]>>(),
  /** The editor the modal's body was given to mount. */
  editorRef: null as RefObject<ComposerPromptEditorHandle | null> | null,
  editorReady: null as (() => void) | null,
  handleEditorReady: null as (() => void) | null,
  /** The body's Send. */
  bodySubmit: null as (() => void) | null,
  submits: new WeakMap<
    RefObject<ComposerPromptEditorHandle | null>,
    () => void
  >(),
  /** Set to make the Send's pending-title write throw, after its ids are taken. */
  titleWriteError: null as Error | null,
  createChat: vi
    .fn<(input: CreateChatMutationInput) => Promise<CreateChatResponseV12>>()
    .mockResolvedValue({ chatId: "chat-created", initialTurnStarted: false }),
};

vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { hostOptionsFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  const options = hostOptionsFixture({ hosts: [] });
  return { useHostOptions: () => options };
});
// The picker stages nothing of its own here and the send is never intercepted:
// the stage is put straight into the store, where the modal reads it.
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
    admitsStart: () => testState.admitsStart(),
    startGuard: IDLE_WAKE_GUARD,
    intercept: () => false,
    line: null,
  }),
  useStagedSandboxHandoff: () => undefined,
}));
vi.mock("@/components/composer/pool-composer-actions", () => ({
  PoolComposerActions: () => {
    throw new Error("the modal fixture requires a reachable computer");
  },
}));

// The real body, so the real editor is mounted with the modal's own paste
// handlers; the shell's frame and the toolbar are not what this file is about.
vi.mock("@/components/home/composer/composer-body", async (importOriginal) => {
  const React = await import("react");
  const actual =
    await importOriginal<
      typeof import("@/components/home/composer/composer-body")
    >();
  return {
    ComposerBody: (props: ComposerBodyProps) => {
      testState.editorRef = props.editorRef;
      testState.handleEditorReady = props.onEditorReady ?? null;
      testState.bodySubmit = props.onSubmit;
      testState.submits.set(props.editorRef, props.onSubmit);
      const ready = testState.editorReady;
      return React.createElement(actual.ComposerBody, {
        ...props,
        onEditorReady: () => {
          props.onEditorReady?.();
          ready?.();
        },
      });
    },
  };
});
vi.mock("@/components/home/composer/composer-shell", () => ({
  ComposerShell: (props: { readonly editor: ReactNode }) => props.editor,
}));
vi.mock("@/components/home/toolbar/composer-toolbar", () => ({
  ComposerToolbar: () => {
    throw new Error("the modal fixture's shell renders only the editor");
  },
}));
vi.mock("@/components/home/mobile/composer-mobile-toolbar", () => ({
  ComposerMobileToolbar: () => {
    throw new Error("the modal fixture's shell renders only the editor");
  },
}));

vi.mock("@/hooks/host/use-composer-placement", () => ({
  useEpicConversationPlacement: () => {
    const target = {
      resolvedHostId: testState.placementHostId,
      client: testState.client,
      hostLabel: "Studio Mac",
      isPinned: false,
      namedHostDead: false,
    };
    return {
      pin: {
        selection: null,
        honoredSelection: null,
        setSelection: () => undefined,
        resolvedHostId: testState.placementHostId,
        isPinned: false,
        latchOnFirstUse: () => undefined,
      },
      target,
      submitTarget: target,
      hostLabelFor: () => target.hostLabel,
      followsEffective: true,
    };
  },
}));
const NO_MIRROR_LINE = vi.hoisted(() =>
  Object.freeze({ notice: null, markSeen: (): void => undefined }),
);
vi.mock("@/hooks/composer/use-composer-mirror-line", () => ({
  useComposerMirrorLine: () => NO_MIRROR_LINE,
}));
vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => "host-session",
}));
vi.mock("@/hooks/epic/use-epic-chat-mutations", () => ({
  useEpicCreateChatForHostClient: () => ({
    isPending: false,
    mutateAsync: testState.createChat,
  }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-agent-gate", () => ({
  useSandboxAgentGate: () => ({ blocked: false, hint: null, notice: null }),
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
  return { useComposerToolbarStore: () => store };
});
vi.mock("@/lib/epic-selectors", () => ({
  useEpicPermissionRole: () => "owner",
  useEpicConnectionStatus: () => "open",
  useEpicNodeOwnerKind: () => "chat",
  useEpicTitle: () => "Epic",
}));
const stubHostClient = {
  getActiveHostId: () => "host-a",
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
      resolveDroppedFilePaths: (files: ReadonlyArray<File>) =>
        testState.resolveDroppedFilePaths(files),
      copyDroppedFilePaths: (paths: readonly string[]) =>
        Promise.resolve(paths),
      readNativeClipboardFilePaths: () => Promise.resolve([]),
    },
  }),
}));
vi.mock("@/hooks/host/use-reactive-local-host-id", () => ({
  useReactiveLocalHostId: () => testState.localHostId,
}));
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
      markChatTitlePending: vi.fn(() => {
        if (testState.titleWriteError !== null) throw testState.titleWriteError;
      }),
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
