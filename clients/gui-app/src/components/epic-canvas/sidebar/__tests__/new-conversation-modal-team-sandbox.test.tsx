import { EpicSurfaceActiveContext } from "@/components/epic-tabs/epic-surface-route-context";
import { installDraftStorageLock } from "@/lib/persist/test-support/draft-storage-lock";
import { NO_SERVING_PEER_DECISION } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { CHECKING_SANDBOX_MODELS } from "@/lib/sandboxes/sandbox-strings";
import type { ModelOption } from "@/components/home/data/landing-options";

import { useRef, useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  type RenderResult,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  created,
  deferredCreateHarness,
  SANDBOX_ID,
} from "@/lib/sandboxes/__tests__/staged-sandbox-run-harness";

import type { ComposerBodyProps } from "@/components/home/composer/composer-body";
import type { ComposerHostNoticeState } from "@/components/home/composer/composer-host-notice";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import type {
  useStagedSandboxHandoff,
  useStagedSandboxSend,
} from "@/components/composer/use-staged-sandbox-send";
import { HostRuntime } from "@traycer-clients/shared/host-client/host-runtime";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  TEAM_PLAN_REQUIRED_MESSAGE,
  type TaskEnvironmentAttachmentResult,
} from "@traycer-clients/shared/host-client/task-environment-attachment";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import { AuthService } from "@/lib/auth/auth-service";
import * as environmentArms from "@/hooks/environment/use-environment-arms";
import { HostDirectoryService } from "@/lib/host/host-directory-service";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { HostRuntimeContext } from "@/lib/host/runtime";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { createComposerEditorIncarnation } from "@/lib/composer/composer-editor-incarnation";
import {
  HostRequestAbortedError,
  HostRpcError,
  HostTransportFailureError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { HOST_OWNER_CHANGED_MESSAGE } from "@/lib/host/host-owner";
import {
  installHostDirectoryRows,
  resetHostDirectoryRows,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { HostBelowMinimumError } from "@/lib/host/host-below-minimum-error";
import { HOST_UPDATE_SKEW_COPY } from "@/lib/host/version-skew-copy";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import {
  chooseAcme,
  expectAcmeCreate,
} from "@/hooks/sandboxes/__tests__/sandbox-payer-fixture";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  readStagedSandbox,
  useStagedSandboxStore,
  type StagedChatLaunch,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import {
  pendingSendSurfaceKey,
  usePendingSandboxSendStore,
} from "@/stores/sandboxes/pending-sandbox-send-store";
import { SurfacePresentationBoundary } from "@/components/layout/surface-presentation-boundary";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { createAppQueryClient } from "@/lib/query-client";
import {
  NewConversationModalBody,
  NewConversationModalHost,
} from "../new-conversation-modal";
import type { BrowserAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import { attachedElement } from "@/components/canvas-artifact/__tests__/canvas-edit-test-support";
import {
  rememberAttachedCommentRevision,
  rememberAttachedCommentTid,
} from "@/stores/comments/attached-comment-revision-store";
import {
  readNewConversationAnnotations,
  setNewConversationAnnotations,
} from "@/stores/epics/new-conversation-modal-store";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import { expectFocusRingInset } from "@/components/ui/__tests__/dialog-scroll-layout-assertions";
import { newConversationSurfaceKey } from "@/stores/host/surface-host-selection-store";
import { NewConversationTransientContext } from "../new-conversation-transient-context";
import { EpicSessionHostClientContext } from "@/lib/registries/epic-session-registry";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  remoteEntry,
  sandboxFacts,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { resetHostConnectionRegistryForTest } from "@traycer-clients/shared/host-client/host-connection-registry";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { promptWithFileContent } from "@/lib/composer/file-attachments";
import { plainTextPromptContent } from "@traycer-clients/shared/epic/plain-text-content";
import {
  createAttachClientRig,
  type AttachClientRig,
} from "@/hooks/epic/__tests__/attach-environment-client-rig";

const DIRTY_CONTENT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "dirty" }] }],
};

// The image's bytes come from the composer's image store, read per test.
const imageStore = vi.hoisted(() => ({
  getImageBytes: vi.fn<(hash: string) => Promise<Uint8Array | undefined>>(() =>
    Promise.resolve(undefined),
  ),
}));
/** One toast the person was shown, in the order it was shown. */
interface ShownToast {
  readonly via: "toast" | "error" | "info" | "warning";
  readonly message: string;
}

const { toastLog } = vi.hoisted(() => ({ toastLog: [] as ShownToast[] }));

vi.mock("@/hooks/sandboxes/use-sandbox-default-agent", () => ({
  useSandboxDefaultAgent: () => null,
}));
vi.mock(
  "@/hooks/sandboxes/use-task-sandbox-placement",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/sandboxes/use-task-sandbox-placement")
    >()),
    useTaskSandboxHost: () => null,
  }),
);

vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { hostOptionsFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  const options = hostOptionsFixture({ hosts: [] });
  return { useHostOptions: () => options };
});
vi.mock("sonner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("sonner")>();
  return {
    ...actual,
    toast: Object.assign(
      (message: string): string => {
        toastLog.push({ via: "toast", message });
        return message;
      },
      actual.toast,
      {
        error: (message: string): string => {
          toastLog.push({ via: "error", message });
          return message;
        },
        info: (message: string): string => {
          toastLog.push({ via: "info", message });
          return message;
        },
        warning: (message: string): string => {
          toastLog.push({ via: "warning", message });
          return message;
        },
      },
    ),
  };
});

function attachRefusal(code: HostRpcError["code"]): HostRpcError {
  return new HostRpcError({
    code,
    message: "This task cannot be attached to that team.",
    requestId: "request-attach-refused",
    method: "epic.attachEnvironment",
    fatalDetails: null,
  });
}

function teamPlanRequiredRefusal(): HostRpcError {
  return new HostRpcError({
    code: "FORBIDDEN",
    message: TEAM_PLAN_REQUIRED_MESSAGE,
    requestId: "request-attach-plan-required",
    method: "epic.attachEnvironment",
    fatalDetails: null,
  });
}

vi.mock("@/lib/composer/landing-image-store", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/composer/landing-image-store")
  >()),
  getImageBytes: imageStore.getImageBytes,
}));

vi.mock("@/hooks/sandboxes/use-staged-send-sign-in-check", () => {
  // One object across renders, as the compiled hook returns on unchanged inputs.
  const signInCheck = {
    check: () => testState.stagedNotice,
    beforeSend: () => testState.beforeStagedSend(),
  };
  return {
    useStagedSendSignInCheck: (input: {
      readonly onOpenTerminalInstead: () => void;
    }) => {
      testState.openTerminalInstead = input.onOpenTerminalInstead;
      return signInCheck;
    },
  };
});

interface PlacementTargetShape {
  readonly resolvedHostId: string | null;
  readonly client: {
    readonly getActiveHostId: () => string | null;
    readonly request: (method: string, payload: unknown) => Promise<unknown>;
    readonly requestWithOptions?: (
      method: string,
      payload: unknown,
      options: { readonly signal: AbortSignal | undefined },
    ) => Promise<unknown>;
  } | null;
  readonly hostLabel: string;
  readonly isPinned: boolean;
  readonly namedHostDead: boolean;
}

function usablePlacement(): PlacementTargetShape {
  return {
    resolvedHostId: "host-a",
    client: {
      getActiveHostId: () => "host-a",
      request: (method, payload) => testState.hostRequest(method, payload),
      requestWithOptions: (method, payload) =>
        testState.hostRequest(method, payload),
    },
    hostLabel: "Studio Mac",
    isPinned: false,
    namedHostDead: false,
  };
}

type StagedSendInput = Parameters<typeof useStagedSandboxSend>[0];
type StagedHandoffInput = Parameters<typeof useStagedSandboxHandoff>[0];

const testState = vi.hoisted(() => ({
  /** What the modal hands its workspace controls to stage a sandbox with. */
  openTerminalInstead: null as (() => void) | null,
  /** What the staged send's catalogue check says: `null` lets it through. */
  stagedNotice: null as ComposerHostNoticeState | null,
  beforeStagedSend: vi.fn<() => Promise<ComposerHostNoticeState | null>>(),
  /** Whether a sandbox is staged: the staged send then takes the Start. */
  staged: false,
  /** How many sends or Starts reached the staged send's intercept. */
  intercepts: 0,
  /** Whether the current host's workspace can start a send. */
  workspaceReady: true,
  /** What the modal hands the staged send on its latest render. */
  stagedSendInput: null as StagedSendInput | null,
  stagedHandoffInput: null as StagedHandoffInput | null,
  /** The resolved host's catalog: `null` until it answers. */
  catalogHostId: null as string | null,
  /** The resolved host's `providers.list`, `undefined` until it answers. */
  providers: undefined as
    | ReadonlyArray<{ readonly providerId: string; readonly profiles: [] }>
    | undefined,
  toolbarStore: null as { readonly setState: (patch: object) => void } | null,
  createChat: vi.fn<
    (request: { readonly hostId: string }) => Promise<{
      readonly initialTurnStarted: boolean;
    }>
  >(() => Promise.resolve({ initialTurnStarted: false })),
  attachEnvironment: vi.fn<
    (input: unknown) => Promise<{ readonly attached: true }>
  >(() => Promise.resolve({ attached: true })),
  /** Every host request the real attach hook sends; only the attach is served. */
  hostRequest: (method: string, payload: unknown): Promise<unknown> =>
    method === "epic.attachEnvironment"
      ? testState.attachEnvironment(payload)
      : Promise.reject(new Error(`unexpected ${method}`)),
  onSubmitted: vi.fn(),
  /** The editor's @/slash menu dismissal. */
  dismissSuggestion: vi.fn(() => false),
  bodySubmit: null as (() => void) | null,
  /** Whether the surface shows the composer as submitting, on its latest render. */
  bodySubmitting: false,
  /** Whether SupplyingComposerBody shows Send as waiting on an attachment. */
  bodyAttachmentPending: false,
  /** Whether the composer would let Send go, and the hint it shows when not. */
  bodyCanSubmit: false,
  bodyDisabledHint: null as string | null,
  installEditor: null as (() => void) | null,
  /** How many composer bodies mounted: one per editor instance. */
  bodyMounts: 0,
  /** How many of them unmounted, letting their editor go. */
  bodyUnmounts: 0,
  /** What the editor holds. */
  editorContent: null as JsonContent | null,
  /** A toolbar popover the person left open in the composer. */
  toolbarPopoverOpen: false,
  placement: ((): { current: PlacementTargetShape } => ({
    current: {
      resolvedHostId: "host-a",
      client: {
        getActiveHostId: () => "host-a",
        request: (method: string, payload: unknown) =>
          testState.hostRequest(method, payload),
        requestWithOptions: (method: string, payload: unknown) =>
          testState.hostRequest(method, payload),
      },
      hostLabel: "Studio Mac",
      isPinned: false,
      namedHostDead: false,
    },
  }))(),
}));

vi.mock("@/components/home/composer/composer-body", async () => {
  const React = await import("react");
  const { Popover, PopoverAnchor, PopoverContent } =
    await import("@/components/ui/popover");
  return {
    ComposerBody: (props: ComposerBodyProps) => {
      testState.bodySubmit = props.onSubmit;
      testState.bodySubmitting = props.isSubmitting;
      testState.bodyAttachmentPending = props.attachmentPending;
      testState.bodyCanSubmit = props.canSubmit;
      testState.bodyDisabledHint = props.workspaceDisabledHint;
      testState.installEditor = () => {
        props.editorRef.current = editorHandle();
      };
      const { editorRef } = props;
      React.useEffect(() => {
        testState.bodyMounts += 1;
        return () => {
          // The editor's handle goes with it, as the real editor's does.
          testState.bodyUnmounts += 1;
          editorRef.current = null;
        };
      }, [editorRef]);
      return React.createElement(
        "div",
        { "data-testid": "composer-body-mock" },
        props.topBanner,
        props.workspaceControls,
        React.createElement(
          Popover,
          { open: testState.toolbarPopoverOpen },
          React.createElement(PopoverAnchor, null),
          React.createElement(
            PopoverContent,
            {},
            React.createElement(
              "span",
              { "data-testid": "toolbar-popover-mock" },
              "Models",
            ),
          ),
        ),
      );
    },
  };
});

function editorHandle(): ComposerPromptEditorHandle {
  const editorIncarnation = createComposerEditorIncarnation();
  return {
    isReady: () => true,
    getEditorIncarnation: () => editorIncarnation,
    hasFocus: () => false,
    focus: () => undefined,
    focusAtEnd: () => undefined,
    getJSON: () => testState.editorContent ?? DIRTY_CONTENT,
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
    dismissActiveSuggestion: () => testState.dismissSuggestion(),
    draftGeneration: () => 0,
  };
}

vi.mock("@/hooks/host/use-composer-placement", () => ({
  useEpicConversationPlacement: () => ({
    pin: {
      selection: null,
      honoredSelection: null,
      setSelection: () => undefined,
      resolvedHostId: "host-a",
      isPinned: false,
      latchOnFirstUse: () => undefined,
    },
    target: testState.placement.current,
    submitTarget: testState.placement.current,
    hostLabelFor: () => "Studio Mac",
    followsEffective: true,
    nothingCanTake: false,
    ownerPending: false,
    thisComputerAllowed: true,
  }),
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

vi.mock(
  "@/hooks/epic/use-epic-attach-environment-mutation",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/epic/use-epic-attach-environment-mutation")
      >();
    return {
      ...actual,
      // The real hook, on a client whose `epic.attachEnvironment` is the
      // test's: its refusal copy is what the person reads.
      useEpicAttachEnvironment: actual.useEpicAttachEnvironment,
    };
  },
);

vi.mock("@/lib/composer/repointed-staging-toast", () => ({
  toastRepointedStagingReset: () => undefined,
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
  const store = createStore<ToolbarMockState>((set, get) => {
    const replaceStatePreservingCatalog = (
      state: ToolbarMockState,
      nextState: ToolbarMockState,
    ): void => {
      const catalogDescriptor = Object.getOwnPropertyDescriptor(
        state,
        "catalog",
      );
      if (
        catalogDescriptor !== undefined &&
        (typeof catalogDescriptor.get === "function" ||
          typeof catalogDescriptor.set === "function")
      ) {
        Object.defineProperty(nextState, "catalog", catalogDescriptor);
      }
      set(nextState, true);
    };

    return {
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
        const nextState: ToolbarMockState = {
          ...state,
          accountChosen: chosen,
          selection: presentedSelection,
        };
        replaceStatePreservingCatalog(state, nextState);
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
        const nextState: ToolbarMockState = {
          ...state,
          defaultAccount: account,
          selection: presentedSelection,
        };
        replaceStatePreservingCatalog(state, nextState);
      },
      ultracode: false,
      selection: { harnessId: "claude", modelSlug: "sonnet", profileId: null },
      // The raw pick; `selection` above is what this host's catalog shows.
      values: {
        ultracode: false,
        selection: {
          harnessId: "codex",
          modelSlug: "gpt-6.1-sol",
          profileId: null,
        },
        permission: "supervised",
        reasoning: "high",
        serviceTier: "",
      },
      selectedModel: null,
      permission: "supervised",
      reasoning: "medium",
      serviceTier: "",
      agentMode: "regular",
      get catalog() {
        return testState.catalogHostId === null
          ? {
              hostId: null,
              harnesses: undefined,
              modelsHarnessId: "claude",
              modelsProfileId: null,
              models: [],
              modelsLoaded: false,
              modelsFailed: false,
            }
          : {
              hostId: testState.catalogHostId,
              harnesses: [],
              modelsHarnessId: "claude",
              modelsProfileId: null,
              models: [],
              modelsLoaded: true,
              modelsFailed: false,
            };
      },
    };
  });
  testState.toolbarStore = store;
  return { useComposerToolbarStore: () => store };
});

vi.mock(
  "@/hooks/providers/use-providers-list-query",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/providers/use-providers-list-query")
    >()),
    useProvidersListForClient: () => ({
      data:
        testState.providers === undefined
          ? undefined
          : { providers: testState.providers },
      isError: false,
    }),
  }),
);

vi.mock("@/lib/epic-selectors", () => ({
  useEpicPermissionRole: () => "owner",
  useEpicConnectionStatus: () => "open",
  useEpicNodeOwnerKind: () => "chat",
  useEpicTitle: () => "Epic",
}));

const stubHostClient = {
  request: (method: string, payload: unknown): Promise<unknown> =>
    testState.hostRequest(method, payload),
  requestWithOptions: (method: string, payload: unknown): Promise<unknown> =>
    testState.hostRequest(method, payload),
  getActiveHostId: () => "host-a",
  getRequestContext: () => null,
  getRequestContextUserId: () => null,
};
// The staged send itself has its own suite: here it takes a send only while
// `testState.staged` says a sandbox is staged.
vi.mock(
  "@/components/composer/use-staged-sandbox-send",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/composer/use-staged-sandbox-send")
      >();
    const { useStagedSandboxStore } =
      await import("@/stores/composer/staged-sandbox-store");
    return {
      // Phase 1 stands in for the run: the send is taken and the boot begins.
      useStagedSandboxSend: (input: StagedSendInput) => {
        testState.stagedSendInput = input;
        return {
          intercept: (chatLaunch: StagedChatLaunch | null): boolean => {
            testState.intercepts += 1;
            if (!testState.staged || input.surfaceKey === null) return false;
            const store = useStagedSandboxStore.getState();
            // On the new host the resubmit is the surface's own send.
            if (store.bySurface[input.surfaceKey]?.phase === "handoff") {
              return false;
            }
            store.report(input.surfaceKey, {
              ownerId: input.ownerId,
              chatLaunch,
              sendTaken: true,
            });
            store.begin(input.surfaceKey, false, Date.now(), false);
            return true;
          },
          preparation: null,
          line: null,
        };
      },
      // Phase 2 is the real one.
      useStagedSandboxHandoff: (input: StagedHandoffInput) => {
        testState.stagedHandoffInput = input;
        actual.useStagedSandboxHandoff(input);
      },
    };
  },
);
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
  workspaceComposerCanStart: () => testState.workspaceReady,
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
    ActiveHostWorkspaceControls: () => null,
  }),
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
              epicId="epic-1"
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
  );
}

function QueryWrapper({ children }: { readonly children: ReactNode }) {
  const [client] = useState(() => createAppQueryClient());
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

const MODAL_TEAM_ENVIRONMENT = {
  environmentId: "env-team-9",
  ownerKind: "organization" as const,
  ownerId: "team-9",
  roomId: "room-team-9",
  label: "Team",
  effectiveRole: "editor" as const,
  kind: "team" as const,
  hostCount: 1,
  providerHandle: "team-9",
};

interface AttachmentAuthFixture {
  readonly auth: AuthService;
  readonly runnerHost: MockRunnerHost;
  readonly binding: HostRuntimeBinding<HostRpcRegistry>;
  readonly authnCalls: Array<
    | { readonly kind: "list"; readonly bearer: string }
    | {
        readonly kind: "attach";
        readonly bearer: string;
        readonly request: {
          readonly taskId: string;
          readonly environmentId: string;
        };
      }
  >;
  readonly dispose: () => void;
}

const attachmentFixtureDisposers: Array<() => void> = [];

function signedInResponse(userId: string): Response {
  return new Response(
    JSON.stringify({
      user: {
        id: userId,
        name: userId,
        providerId: `gh-${userId}`,
        providerHandle: userId,
        providerType: "GITHUB",
        email: `${userId}@example.com`,
        avatarUrl: null,
        activatedAt: null,
        createdAt: "2024-01-01T00:00:00.000Z",
        updatedAt: "2024-01-01T00:00:00.000Z",
        lastSeenAt: null,
        privacyMode: false,
        isLearningEnabled: true,
      },
      userSubscription: {
        id: `sub-${userId}`,
        userID: userId,
        orgID: null,
        teamID: null,
        customerId: `cus-${userId}`,
        createdAt: "2024-01-01T00:00:00.000Z",
        updatedAt: "2024-01-01T00:00:00.000Z",
        subscriptionExpiry: null,
        trialEndsAt: null,
        subscriptionStatus: "FREE",
        hasPaymentMethod: false,
        isInTrial: false,
        rechargeRateSeconds: 0,
      },
      teamSubscriptions: [],
      payAsYouGoUsage: { allowPayAsYouGo: false },
    }),
    {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "x-traycer-user-record-version": "2.0",
      },
    },
  );
}

async function createAttachmentAuthBinding(
  heldPost: Promise<TaskEnvironmentAttachmentResult> | null,
  directoryEntries: ReadonlyArray<RemoteHostDirectoryEntry>,
): Promise<AttachmentAuthFixture> {
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "https://authn.traycer.invalid",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  vi.stubGlobal("fetch", () => Promise.resolve(signedInResponse("modal-user")));
  const auth = new AuthService({ runnerHost });
  await runnerHost.tokenStore.signIn(
    { token: "modal-token-a", refreshToken: "modal-token-a-refresh" },
    { id: "modal-user", email: "modal-user@example.com", name: "Modal User" },
  );
  await auth.start();
  const directory = new HostDirectoryService({
    runnerHost,
    remoteFetcher: () =>
      Promise.resolve({ kind: "hosts", entries: directoryEntries }),
    onRegistryPollTick: null,
    authContextId: () => auth.currentAuthEra().identity,
    credentialGeneration: () => auth.getCredentialGeneration(),
    localHostIdSeeder: () => Promise.resolve("host-modal"),
  });
  await directory.startSeeded();
  const queryClient = new QueryClient();
  const authnCalls: AttachmentAuthFixture["authnCalls"] = [];
  vi.spyOn(runnerHost, "listEnvironments").mockImplementation((bearer) => {
    authnCalls.push({ kind: "list", bearer });
    return Promise.resolve({
      kind: "ok",
      list: { environments: [MODAL_TEAM_ENVIRONMENT] },
    });
  });
  vi.spyOn(runnerHost, "attachTaskEnvironment").mockImplementation(
    (bearer, request) => {
      authnCalls.push({ kind: "attach", bearer, request });
      return heldPost ?? Promise.resolve({ kind: "ok" });
    },
  );
  let requestId = 0;
  const runtime = new HostRuntime<HostRpcRegistry>({
    runnerHost,
    onHostTokenRenewal: () => undefined,
    registry: hostRpcRegistry,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => `modal-auth-${++requestId}`,
      handlers: {},
    }),
    requestContextProvider: auth.getRequestContextProvider(),
    directory,
    invalidator: createHostQueryInvalidator(queryClient),
    schedulingPolicy: hostRpcSchedulingPolicy,
    authorityRegistry: null,
    requestCoordinator: null,
    connectionRegistry: {
      directory: {
        findById: (hostId) => directory.findById(hostId),
        onDirectoryChanged: (listener) => directory.onChange(listener),
      },
      leases: null,
    },
    selectedHostId: () => "host-modal",
    servingDecision: () => NO_SERVING_PEER_DECISION,
    singleAttemptMessenger: null,
  });
  runtime.start();
  const fixture: AttachmentAuthFixture = {
    auth,
    runnerHost,
    authnCalls,
    binding: {
      runtime,
      hostClient: runtime.hostClient,
      directory,
      auth,
      hostId: "host-modal",
    },
    dispose: () => {
      runtime.dispose();
      directory.dispose();
      auth.dispose();
      queryClient.clear();
    },
  };
  attachmentFixtureDisposers.push(fixture.dispose);
  return fixture;
}

async function signInAs(
  fixture: AttachmentAuthFixture,
  userId: string,
  token: string,
): Promise<void> {
  await fixture.auth.signIn();
  fixture.runnerHost.deviceFlow.emitResult({
    kind: "authorized",
    token,
    refreshToken: `${token}-refresh`,
  });
  await waitFor(() => {
    expect(fixture.auth.getCurrentSessionSnapshot().token).toBe(token);
  });
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: userId, email: `${userId}@example.com` },
      { userId, username: userId },
      [],
    );
}

function renderModal(
  binding: HostRuntimeBinding<HostRpcRegistry> | null,
): RenderResult {
  const body =
    binding === null ? (
      <Harness />
    ) : (
      <HostRuntimeContext.Provider value={binding}>
        <Harness />
      </HostRuntimeContext.Provider>
    );
  const view = render(body, { wrapper: QueryWrapper });
  act(() => {
    testState.installEditor?.();
  });
  return view;
}

async function renderSignedInModal(
  heldPost: Promise<TaskEnvironmentAttachmentResult> | null,
): Promise<AttachmentAuthFixture> {
  const fixture = await createAttachmentAuthBinding(heldPost, []);
  useAuthStore.getState().setSignedIn(
    {
      userId: "modal-user",
      userName: "Modal User",
      email: "modal-user@example.com",
    },
    { userId: "modal-user", username: "Modal User" },
    [],
  );
  renderModal(fixture.binding);
  return fixture;
}

function draftSurvived(): boolean {
  const patch =
    useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"];
  return patch?.content !== undefined && patch.content !== null;
}

beforeEach(installDraftStorageLock);
beforeEach(() => {
  testState.beforeStagedSend.mockReset();
  testState.beforeStagedSend.mockImplementation(() =>
    Promise.resolve(testState.stagedNotice),
  );
  useAuthStore.getState().setSignedIn(
    {
      userId: "modal-user",
      userName: "Modal User",
      email: "modal-user@example.com",
    },
    { userId: "modal-user", username: "Modal User" },
    [],
  );
  useNewConversationModalStore.getState().resetForTests();
  useNewConversationModalStore.getState().setContent("epic-1", DIRTY_CONTENT);
  testState.placement.current = usablePlacement();
});

afterEach(() => {
  cleanup();
  for (const dispose of attachmentFixtureDisposers.splice(0)) dispose();
  resetHostConnectionRegistryForTest();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  useAuthStore.getState().setSignedOut();
  testState.createChat.mockClear();
  testState.attachEnvironment.mockReset();
  testState.attachEnvironment.mockResolvedValue({ attached: true });
  testState.onSubmitted.mockClear();
  testState.dismissSuggestion.mockClear();
  testState.bodySubmit = null;
  testState.bodyCanSubmit = false;
  testState.bodyAttachmentPending = false;
  testState.bodyDisabledHint = null;
  testState.staged = false;
  testState.intercepts = 0;
  testState.workspaceReady = true;
  testState.stagedSendInput = null;
  testState.stagedHandoffInput = null;
  testState.stagedNotice = null;
  testState.openTerminalInstead = null;
  testState.bodyMounts = 0;
  testState.bodyUnmounts = 0;
  testState.editorContent = null;
  imageStore.getImageBytes.mockReset();
  imageStore.getImageBytes.mockResolvedValue(undefined);
  testState.toolbarPopoverOpen = false;
  useStagedSandboxStore.setState({ bySurface: {} });
  usePendingSandboxSendStore.setState({ sends: {} });
  useNewConversationModalOpenStore.getState().close();
  testState.catalogHostId = null;
  testState.providers = undefined;
  // A case's answer stays on the shared toolbar store until it is unset.
  testState.toolbarStore?.setState({
    catalog: { hostId: null, harnesses: undefined, modelsLoaded: false },
    selection: { harnessId: "claude", modelSlug: "sonnet", profileId: null },
    reasoning: "medium",
    values: {
      ultracode: false,
      selection: {
        harnessId: "codex",
        modelSlug: "gpt-6.1-sol",
        profileId: null,
      },
      permission: "supervised",
      reasoning: "high",
      serviceTier: "",
    },
  });
  useNewConversationModalStore.getState().resetForTests();
});

const SANDBOX_SURFACE = newConversationSurfaceKey("epic-1");

const NEW_SANDBOX: StagedSandboxTarget = {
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

const TEAM_SANDBOX: StagedSandboxTarget = {
  ...NEW_SANDBOX,
  configuration: { kind: "team", teamId: "team-9", teamName: "Acme" },
};

function onlyPendingSend() {
  const sends = Object.values(usePendingSandboxSendStore.getState().sends);
  expect(sends).toHaveLength(1);
  return sends[0];
}

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason: unknown) => void;
} {
  let resolve: (value: T) => void = () => undefined;
  let reject: (reason: unknown) => void = () => undefined;
  const promise = new Promise<T>((next, fail) => {
    resolve = next;
    reject = fail;
  });
  return { promise, resolve, reject };
}

describe("new-conversation modal send to a staged sandbox", () => {
  it("hands a staged send over with no refusal", async () => {
    renderModal(null);
    act(() => {
      useStagedSandboxStore.getState().stage(SANDBOX_SURFACE, NEW_SANDBOX);
    });

    act(() => {
      testState.bodySubmit?.();
    });

    expect(screen.queryByTestId("composer-host-notice")).toBeNull();
    await waitFor(() =>
      expect(
        Object.keys(usePendingSandboxSendStore.getState().sends),
      ).toHaveLength(1),
    );
  });
});

describe("new-conversation modal's send on a staged sandbox", () => {
  it("holds Send behind the staged Send check for a sandbox staged after the modal opened", () => {
    testState.stagedNotice = {
      kind: "mirror",
      pending: true,
      message: CHECKING_SANDBOX_MODELS,
      action: null,
    };
    renderModal(null);
    expect(testState.bodyDisabledHint).not.toBe(CHECKING_SANDBOX_MODELS);

    act(() => {
      useStagedSandboxStore.getState().stage(SANDBOX_SURFACE, NEW_SANDBOX);
    });

    expect(testState.bodyDisabledHint).toBe(CHECKING_SANDBOX_MODELS);
    expect(testState.bodyCanSubmit).toBe(false);
  });

  it.each(["allowed", "refused"])(
    "keeps the ready sandbox until the Send check is %s",
    async (result) => {
      const checked = deferred<ComposerHostNoticeState | null>();
      testState.beforeStagedSend.mockReturnValue(checked.promise);
      renderModal(null);
      const pending = deferredCreateHarness(Date.now(), "awake");
      const paused = Promise.withResolvers<void>();
      const resume = Promise.withResolvers<void>();
      onTestFinished(() => {
        resume.resolve();
        pending.directory.dispose();
      });
      const { runStagedSandbox: runActual } = await vi.importActual<
        typeof import("@/lib/sandboxes/staged-sandbox-run")
      >("@/lib/sandboxes/staged-sandbox-run");
      act(() => {
        const store = useStagedSandboxStore.getState();
        store.stage(SANDBOX_SURFACE, NEW_SANDBOX);
        store.report(SANDBOX_SURFACE, { ownerId: "tab-1", draftStart: true });
      });
      const running = runActual(
        SANDBOX_SURFACE,
        false,
        { taskId: "epic-1", resume: false },
        {
          ...pending.deps,
          userId: "modal-user",
          sleep: (ms) => {
            paused.resolve();
            return resume.promise.then(() => pending.deps.sleep(ms));
          },
        },
      );
      await pending.createDispatched;
      act(() => testState.bodySubmit?.());
      expect(testState.beforeStagedSend).toHaveBeenCalledOnce();
      await act(async () => {
        pending.resolveCreate(created);
        await Promise.race([paused.promise, running]);
      });
      await act(async () => {
        checked.resolve(
          result === "allowed"
            ? null
            : {
                kind: "refused",
                message: "Insufficient credits.",
                action: null,
              },
        );
        await checked.promise;
      });
      await act(async () => {
        resume.resolve();
        await running;
      });
      expect(pending.auth.requests).toHaveLength(1);
      if (result === "refused") {
        expect(usePendingSandboxSendStore.getState().sends).toEqual({});
        expect(readStagedSandbox(SANDBOX_SURFACE)?.phase).toBe("handoff");
        expect(draftSurvived()).toBe(true);
        return;
      }
      const send = onlyPendingSend();
      expect(send.epicId).toBe("epic-1");
      expect(
        readStagedSandbox(pendingSendSurfaceKey(send.id))?.createdSandboxId,
      ).toBe(SANDBOX_ID);
    },
  );

  it("uses the account shown at Send while the modal waits for sign-in", async () => {
    const checked = deferred<ComposerHostNoticeState | null>();
    testState.beforeStagedSend.mockReturnValue(checked.promise);
    await renderSignedInModal(null);
    act(() => {
      chooseAcme();
      useStagedSandboxStore.getState().stage(SANDBOX_SURFACE, NEW_SANDBOX);
    });
    act(() => testState.bodySubmit?.());
    expect(testState.beforeStagedSend).toHaveBeenCalledOnce();
    act(() => {
      useAccountContextStore.setState({ accountContext: { type: "PERSONAL" } });
    });
    await act(async () => {
      checked.resolve(null);
      await checked.promise;
    });
    await waitFor(() => expect(testState.onSubmitted).toHaveBeenCalledOnce());
    const send = onlyPendingSend();
    await act(async () =>
      expectAcmeCreate(pendingSendSurfaceKey(send.id), send.epicId),
    );
  });

  it("keeps a changed selection while the staged Send check is pending", async () => {
    const checked = deferred<ComposerHostNoticeState | null>();
    testState.beforeStagedSend.mockReturnValue(checked.promise);
    renderModal(null);
    act(() =>
      useStagedSandboxStore.getState().stage(SANDBOX_SURFACE, NEW_SANDBOX),
    );
    act(() => testState.bodySubmit?.());
    expect(testState.beforeStagedSend).toHaveBeenCalledOnce();
    act(() =>
      testState.toolbarStore?.setState({
        values: {
          ultracode: false,
          selection: {
            harnessId: "claude",
            modelSlug: "opus",
            profileId: null,
          },
          permission: "supervised",
          reasoning: "high",
          serviceTier: "",
        },
      }),
    );
    await act(async () => {
      checked.resolve(null);
      await checked.promise;
    });
    expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    expect(testState.onSubmitted).not.toHaveBeenCalled();
    expect(draftSurvived()).toBe(true);
  });

  it("attaches a team-staged chat before handing its draft to the sandbox", async () => {
    const attach = deferred<{ readonly attached: true }>();
    testState.attachEnvironment.mockReturnValue(attach.promise);
    const fixture = await renderSignedInModal(null);
    act(() => {
      useStagedSandboxStore.getState().stage(SANDBOX_SURFACE, TEAM_SANDBOX);
      testState.bodySubmit?.();
    });

    await waitFor(() => {
      expect(testState.attachEnvironment).toHaveBeenCalledWith({
        epicId: "epic-1",
      });
    });
    expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    expect(readStagedSandbox(SANDBOX_SURFACE)).toMatchObject({
      target: TEAM_SANDBOX,
    });
    expect(draftSurvived()).toBe(true);
    expect(testState.createChat).not.toHaveBeenCalled();
    expect(testState.onSubmitted).not.toHaveBeenCalled();

    await act(async () => {
      attach.resolve({ attached: true });
      await attach.promise;
    });
    await waitFor(() => {
      expect(fixture.authnCalls).toContainEqual({
        kind: "attach",
        bearer: "modal-token-a",
        request: {
          taskId: "epic-1",
          environmentId: MODAL_TEAM_ENVIRONMENT.environmentId,
        },
      });
    });
    await waitFor(() => {
      expect(
        Object.values(usePendingSandboxSendStore.getState().sends),
      ).toHaveLength(1);
    });
    expect(onlyPendingSend()).toMatchObject({
      epicId: "epic-1",
      request: { kind: "chat", parentId: null, placement: null },
    });
    expect(testState.onSubmitted).toHaveBeenCalledTimes(1);
  });

  it("attaches a team-staged terminal request before taking the stage", async () => {
    const attach = deferred<{ readonly attached: true }>();
    testState.attachEnvironment.mockReturnValue(attach.promise);
    const fixture = await renderSignedInModal(null);
    act(() => {
      useStagedSandboxStore.getState().stage(SANDBOX_SURFACE, TEAM_SANDBOX);
    });
    const openTerminalInstead = testState.openTerminalInstead;
    if (openTerminalInstead === null) {
      throw new Error("expected the modal to offer Open terminal instead");
    }

    act(() => {
      openTerminalInstead();
    });
    await waitFor(() => {
      expect(testState.attachEnvironment).toHaveBeenCalledWith({
        epicId: "epic-1",
      });
    });
    expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    expect(readStagedSandbox(SANDBOX_SURFACE)).toMatchObject({
      target: TEAM_SANDBOX,
    });

    await act(async () => {
      attach.resolve({ attached: true });
      await attach.promise;
    });
    await waitFor(() => {
      expect(fixture.authnCalls).toContainEqual({
        kind: "attach",
        bearer: "modal-token-a",
        request: {
          taskId: "epic-1",
          environmentId: MODAL_TEAM_ENVIRONMENT.environmentId,
        },
      });
    });
    await waitFor(() => {
      expect(
        Object.values(usePendingSandboxSendStore.getState().sends),
      ).toHaveLength(1);
    });
    expect(onlyPendingSend()).toMatchObject({
      epicId: "epic-1",
      request: { kind: "terminal" },
    });
    expect(testState.onSubmitted).toHaveBeenCalledTimes(1);
  });

  it("keeps the staged chat and draft when its team attachment is refused", async () => {
    const fixture = await renderSignedInModal(
      Promise.resolve({ kind: "forbidden" }),
    );
    act(() => {
      useStagedSandboxStore.getState().stage(SANDBOX_SURFACE, TEAM_SANDBOX);
      testState.bodySubmit?.();
    });

    await waitFor(() => {
      expect(fixture.authnCalls).toContainEqual({
        kind: "attach",
        bearer: "modal-token-a",
        request: {
          taskId: "epic-1",
          environmentId: MODAL_TEAM_ENVIRONMENT.environmentId,
        },
      });
    });
    await waitFor(() => expect(testState.bodySubmitting).toBe(false));

    expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    expect(readStagedSandbox(SANDBOX_SURFACE)).toMatchObject({
      target: TEAM_SANDBOX,
    });
    expect(draftSurvived()).toBe(true);
    expect(testState.createChat).not.toHaveBeenCalled();
    expect(testState.onSubmitted).not.toHaveBeenCalled();
  });

  it.each([
    [
      "a task still being set up",
      attachRefusal("E_SHARE_PENDING_BUSY"),
      [
        {
          via: "error",
          message: "This task is still being set up. Send again in a moment.",
        },
      ],
    ],
    [
      "a plain failure",
      attachRefusal("RPC_ERROR"),
      [{ via: "error", message: "Couldn't send your message." }],
    ],
    [
      "a host below the minimum version",
      new HostBelowMinimumError({
        requestId: "request-attach-floor",
        method: "epic.attachEnvironment",
      }),
      [{ via: "error", message: HOST_UPDATE_SKEW_COPY.title }],
    ],
    [
      "a task that could not be shared (offline)",
      attachRefusal("E_SHARE_PENDING_OFFLINE"),
      [{ via: "error", message: "Couldn't send your message." }],
    ],
    [
      "a refused permission",
      attachRefusal("FORBIDDEN"),
      [
        {
          via: "error",
          message:
            "This task can't use that team's computers. Choose another computer or sandbox.",
        },
      ],
    ],
    [
      "a team's missing plan",
      teamPlanRequiredRefusal(),
      [
        {
          via: "error",
          message: "This team needs the Sync plan before it can share tasks.",
        },
      ],
    ],
    [
      "a host out of disk space",
      attachRefusal("E_HOST_STORAGE_FULL"),
      [
        {
          via: "error",
          message:
            "The host computer is out of disk space. Free some space on it, then try again.",
        },
      ],
    ],
    [
      "a transport failure",
      new HostTransportFailureError({
        code: "RPC_ERROR",
        message: "Host is unreachable",
        requestId: "request-attach-transport",
        method: "epic.attachEnvironment",
        fatalDetails: null,
      }),
      [{ via: "toast", message: "Couldn't send your message." }],
    ],
    [
      "an aborted request",
      new HostRequestAbortedError({
        message: "authority replaced",
        requestId: "request-attach-abort",
        method: "epic.attachEnvironment",
        mayHaveDispatched: false,
      }),
      [],
    ],
  ] as const)(
    "tells exactly what a Send refused for %s says, and creates no chat",
    async (_label, error, expected) => {
      toastLog.length = 0;
      const attach = deferred<{ readonly attached: true }>();
      testState.attachEnvironment.mockReturnValue(attach.promise);
      await renderSignedInModal(null);
      act(() => {
        useStagedSandboxStore.getState().stage(SANDBOX_SURFACE, TEAM_SANDBOX);
        testState.bodySubmit?.();
      });
      await waitFor(() => {
        expect(testState.attachEnvironment).toHaveBeenCalledTimes(1);
      });
      await waitFor(() => {
        expect(testState.bodySubmitting).toBe(true);
      });

      await act(async () => {
        attach.reject(error);
        await attach.promise.catch(() => undefined);
      });

      // The attachment has settled once the surface is idle again, and its
      // refusal toast is shown before it is.
      await waitFor(() => {
        expect(testState.bodySubmitting).toBe(false);
      });
      expect(toastLog).toEqual(expected);
      expect(testState.createChat).not.toHaveBeenCalled();
      expect(testState.onSubmitted).not.toHaveBeenCalled();
      expect(draftSurvived()).toBe(true);
    },
  );

  it("keeps the staged chat and draft when the account changes during attachment", async () => {
    const post = deferred<TaskEnvironmentAttachmentResult>();
    const fixture = await renderSignedInModal(post.promise);
    act(() => {
      useStagedSandboxStore.getState().stage(SANDBOX_SURFACE, TEAM_SANDBOX);
      testState.bodySubmit?.();
    });

    await waitFor(() => {
      expect(fixture.authnCalls).toContainEqual({
        kind: "attach",
        bearer: "modal-token-a",
        request: {
          taskId: "epic-1",
          environmentId: MODAL_TEAM_ENVIRONMENT.environmentId,
        },
      });
    });
    await fixture.auth.signOut();
    useAuthStore.getState().setSignedOut();
    await signInAs(fixture, "other-user", "modal-token-b");
    await act(async () => {
      post.resolve({ kind: "ok" });
      await post.promise;
    });

    expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    expect(readStagedSandbox(SANDBOX_SURFACE)).toMatchObject({
      target: TEAM_SANDBOX,
    });
    expect(draftSurvived()).toBe(false);
    expect(testState.createChat).not.toHaveBeenCalled();
    expect(testState.onSubmitted).not.toHaveBeenCalled();
    await signInAs(fixture, "modal-user", "modal-token-a");
    expect(draftSurvived()).toBe(true);
  });

  it("does not continue or reopen the team arms when the same account signs in again while the attachment POST is out", async () => {
    toastLog.length = 0;
    const post = deferred<TaskEnvironmentAttachmentResult>();
    const fixture = await createAttachmentAuthBinding(post.promise, []);
    const reopenArms = vi.spyOn(environmentArms, "reopenEnvironmentArms");
    const pressedIdentityGeneration = fixture.auth.getIdentityGeneration();
    useAuthStore.getState().setSignedIn(
      {
        userId: "modal-user",
        userName: "Modal User",
        email: "modal-user@example.com",
      },
      { userId: "modal-user", username: "Modal User" },
      [],
    );
    renderModal(fixture.binding);
    act(() => {
      useStagedSandboxStore.getState().stage(SANDBOX_SURFACE, TEAM_SANDBOX);
      testState.bodySubmit?.();
    });

    await waitFor(() => {
      expect(fixture.authnCalls).toContainEqual({
        kind: "attach",
        bearer: "modal-token-a",
        request: {
          taskId: "epic-1",
          environmentId: MODAL_TEAM_ENVIRONMENT.environmentId,
        },
      });
    });
    await fixture.auth.signOut();
    useAuthStore.getState().setSignedOut();
    await signInAs(fixture, "modal-user", "modal-token-a-again");
    expect(fixture.auth.getIdentityGeneration()).not.toBe(
      pressedIdentityGeneration,
    );

    await act(async () => {
      post.resolve({ kind: "ok" });
      await post.promise;
    });
    await waitFor(() => expect(testState.bodySubmitting).toBe(false));

    expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    expect(readStagedSandbox(SANDBOX_SURFACE)).toMatchObject({
      target: TEAM_SANDBOX,
    });
    expect(draftSurvived()).toBe(true);
    expect(testState.createChat).not.toHaveBeenCalled();
    expect(testState.onSubmitted).not.toHaveBeenCalled();
    expect(toastLog).toEqual([]);
    expect(reopenArms).not.toHaveBeenCalled();
  });

  it("continues the staged modal handoff when the bearer rotates on the same sign-in during the attachment POST", async () => {
    toastLog.length = 0;
    const post = deferred<TaskEnvironmentAttachmentResult>();
    const fixture = await createAttachmentAuthBinding(post.promise, []);
    const reopenArms = vi.spyOn(environmentArms, "reopenEnvironmentArms");
    useAuthStore.getState().setSignedIn(
      {
        userId: "modal-user",
        userName: "Modal User",
        email: "modal-user@example.com",
      },
      { userId: "modal-user", username: "Modal User" },
      [],
    );
    renderModal(fixture.binding);
    act(() => {
      useStagedSandboxStore.getState().stage(SANDBOX_SURFACE, TEAM_SANDBOX);
      testState.bodySubmit?.();
    });

    await waitFor(() => {
      expect(fixture.authnCalls).toContainEqual({
        kind: "attach",
        bearer: "modal-token-a",
        request: {
          taskId: "epic-1",
          environmentId: MODAL_TEAM_ENVIRONMENT.environmentId,
        },
      });
    });
    const identityGeneration = fixture.auth.getIdentityGeneration();
    const session = fixture.auth.getCurrentSessionSnapshot();
    await fixture.auth.ingestProjectedSessionSnapshot({
      ...session,
      token: "modal-token-a-rotated",
    });
    expect(fixture.auth.getIdentityGeneration()).toBe(identityGeneration);

    await act(async () => {
      post.resolve({ kind: "ok" });
      await post.promise;
    });
    await waitFor(() => {
      expect(
        Object.values(usePendingSandboxSendStore.getState().sends),
      ).toHaveLength(1);
    });

    expect(onlyPendingSend()).toMatchObject({
      epicId: "epic-1",
      request: { kind: "chat", parentId: null, placement: null },
    });
    expect(testState.onSubmitted).toHaveBeenCalledTimes(1);
    expect(toastLog).toEqual([]);
    expect(reopenArms).toHaveBeenCalledOnce();
  });

  it("keeps a capture card in the queued first message for a new sandbox", async () => {
    const capture: BrowserAnnotationRecord = {
      kind: "browser-annotation",
      annotationId: "capture-1",
      source: {
        kind: "canvas",
        artifactId: "artifact-1",
        artifactTitle: "Wiring",
        boardPath: "start.html",
        canvasPage: null,
      },
      capturedAt: 1,
      comment: "Check this region",
      counts: { elements: 0, regions: 1, strokes: 0 },
      elements: [],
      imageFileName: null,
      imageHash: null,
      droppedElementCount: 0,
    };
    await renderSignedInModal(null);
    act(() => {
      setNewConversationAnnotations("epic-1", "modal-user", [capture]);
      useStagedSandboxStore.getState().stage(SANDBOX_SURFACE, NEW_SANDBOX);
    });
    act(() => {
      testState.bodySubmit?.();
    });

    await waitFor(() => expect(testState.onSubmitted).toHaveBeenCalledOnce());
    expect(onlyPendingSend().request).toMatchObject({
      kind: "chat",
      browserAnnotations: [capture],
    });
    expect(readNewConversationAnnotations("epic-1")).toEqual([]);
    expect(testState.createChat).not.toHaveBeenCalled();
  });

  it("queues a card for a new sandbox with the id its element got after it was attached", async () => {
    const capture: BrowserAnnotationRecord = {
      kind: "browser-annotation",
      annotationId: "capture-given-id",
      source: {
        kind: "canvas",
        artifactId: "artifact-1",
        artifactTitle: "Wiring",
        boardPath: "start.html",
        canvasPage: null,
      },
      capturedAt: 1,
      comment: "Check this element",
      counts: { elements: 1, regions: 0, strokes: 0 },
      elements: [attachedElement({})],
      imageFileName: null,
      imageHash: null,
      droppedElementCount: 0,
    };
    rememberAttachedCommentRevision(capture.annotationId, "sha-commented");
    rememberAttachedCommentTid(capture.annotationId, "tid-given");
    await renderSignedInModal(null);
    act(() => {
      setNewConversationAnnotations("epic-1", "modal-user", [capture]);
      useStagedSandboxStore.getState().stage(SANDBOX_SURFACE, NEW_SANDBOX);
    });
    act(() => testState.bodySubmit?.());

    await waitFor(() => expect(testState.onSubmitted).toHaveBeenCalledOnce());
    expect(onlyPendingSend().request).toMatchObject({
      browserAnnotations: [
        { ...capture, elements: [attachedElement({ tid: "tid-given" })] },
      ],
    });
    expect(readNewConversationAnnotations("epic-1")).toEqual([]);
  });

  it("keeps the typed command document beside the submitted chip on a staged send", async () => {
    const rawContent: JsonContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "/review this" }],
        },
      ],
    };
    testState.editorContent = rawContent;
    const canvas: BrowserAnnotationRecord = {
      kind: "browser-annotation",
      annotationId: "canvas-capture",
      source: {
        kind: "canvas",
        artifactId: "board-1",
        artifactTitle: "Board",
        boardPath: "board.html",
        canvasPage: null,
      },
      capturedAt: 2,
      comment: "Review this board",
      counts: { elements: 0, regions: 1, strokes: 0 },
      elements: [],
      imageFileName: null,
      imageHash: null,
      droppedElementCount: 0,
    };
    await renderSignedInModal(null);
    act(() => {
      setNewConversationAnnotations("epic-1", "modal-user", [canvas]);
      useStagedSandboxStore.getState().stage(SANDBOX_SURFACE, NEW_SANDBOX);
    });
    act(() => testState.bodySubmit?.());

    await waitFor(() => expect(testState.onSubmitted).toHaveBeenCalledOnce());
    const send = onlyPendingSend();
    expect(send.restoreContent).toEqual(rawContent);
    expect(send.content.content?.[0]?.content?.[0]?.type).toBe("slashCommand");
    expect(send.request).toMatchObject({ browserAnnotations: [canvas] });
  });

  it("hands the send to this task and closes, though this host's workspace folder is unresolved", async () => {
    // The sandbox starts empty, so the workspace controls are hidden.
    testState.workspaceReady = false;
    renderModal(null);
    act(() => {
      useStagedSandboxStore.getState().stage(SANDBOX_SURFACE, NEW_SANDBOX);
    });

    act(() => {
      testState.bodySubmit?.();
    });

    expect(testState.createChat).not.toHaveBeenCalled();
    expect(testState.intercepts).toBe(0);
    await waitFor(() => expect(testState.onSubmitted).toHaveBeenCalledTimes(1));
    expect(onlyPendingSend()).toMatchObject({
      epicId: "epic-1",
      request: { kind: "chat", parentId: null, placement: null },
    });
    // The stage went with it, under the send's own key.
    expect(readStagedSandbox(SANDBOX_SURFACE)).toBeNull();
    expect(
      readStagedSandbox(pendingSendSurfaceKey(onlyPendingSend().id)),
    ).not.toBeNull();
  });

  it.each([
    [
      "a suspended sandbox",
      {
        kind: "existing",
        hostId: "host-a",
        sandboxId: "sbx-1",
        name: "build-box",
        configuration: { kind: "personal" },
        verb: "resume",
      },
    ],
    [
      "a stopped sandbox",
      {
        kind: "existing",
        hostId: "host-a",
        sandboxId: "sbx-1",
        name: "build-box",
        configuration: { kind: "personal" },
        verb: "start",
      },
    ],
    ["a new sandbox", NEW_SANDBOX],
  ] as const)(
    "sends to %s on the displayed Codex model",
    async (_label, target) => {
      testState.toolbarStore?.setState({
        selection: {
          harnessId: "codex",
          modelSlug: "gpt-6.1-sol",
          profileId: null,
        },
        reasoning: "high",
      });
      renderModal(null);
      act(() => {
        useStagedSandboxStore.getState().stage(SANDBOX_SURFACE, target);
      });

      act(() => {
        testState.bodySubmit?.();
      });

      await waitFor(() =>
        expect(onlyPendingSend().settings).toMatchObject({
          harnessId: "codex",
          model: "gpt-6.1-sol",
          reasoningEffort: "high",
        }),
      );
    },
  );

  it("opens a terminal on the staged sandbox from Open terminal instead, with no agent sent", () => {
    renderModal(null);
    act(() => {
      useStagedSandboxStore.getState().stage(SANDBOX_SURFACE, NEW_SANDBOX);
    });
    const openTerminalInstead = testState.openTerminalInstead;
    if (openTerminalInstead === null) {
      throw new Error("expected the modal to offer Open terminal instead");
    }

    act(() => {
      openTerminalInstead();
    });

    expect(testState.createChat).not.toHaveBeenCalled();
    expect(onlyPendingSend()).toMatchObject({
      epicId: "epic-1",
      request: { kind: "terminal" },
    });
    expect(testState.onSubmitted).toHaveBeenCalledTimes(1);
    // The stage is the same one: its create key travels with it.
    expect(
      readStagedSandbox(pendingSendSurfaceKey(onlyPendingSend().id)),
    ).toMatchObject({ target: NEW_SANDBOX });
  });

  it("drops the folders picked on the old host before the resubmit on the new one", () => {
    const store = useNewConversationModalStore.getState();
    store.addResolvedFolders(
      "epic-1",
      { folders: [], folderInfoByPath: {}, primaryPath: null },
      [
        {
          path: "/Users/me/api",
          name: "api",
          repoIdentifier: null,
          hostId: "host-a",
        },
      ],
    );
    renderModal(null);
    const input = testState.stagedHandoffInput;
    if (input === null) throw new Error("expected the staged handoff");

    act(() => {
      input.prepareHandoff("sbx-host");
    });

    const patch =
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"];
    expect(patch?.workspace).toBeNull();
    expect(draftSurvived()).toBe(true);
  });
});

describe("new-conversation modal host while a staged sandbox boots", () => {
  const SURFACE = newConversationSurfaceKey("epic-1");

  function host(active: boolean) {
    return (
      <SurfacePresentationBoundary visible focused>
        <EpicSurfaceActiveContext value={active}>
          <NewConversationModalHost epicId="epic-1" tabId="tab-1" />
        </EpicSurfaceActiveContext>
      </SurfacePresentationBoundary>
    );
  }

  function renderHost(): RenderResult {
    return render(host(true), { wrapper: QueryWrapper });
  }

  function setOpen(open: boolean, parentId: string | null): void {
    act(() => {
      if (open) {
        useNewConversationModalOpenStore.getState().open({
          epicId: "epic-1",
          tabId: "tab-1",
          placement: null,
          parentId,
          hostId: null,
        });
      } else {
        useNewConversationModalOpenStore.getState().close();
      }
    });
  }

  /** Opens the modal, stages a sandbox and sends the chat: the boot begins. */
  function sendOnStagedSandbox(): void {
    setOpen(true, null);
    act(() => {
      testState.installEditor?.();
    });
    testState.staged = true;
    const surfaceKey = testState.stagedSendInput?.surfaceKey ?? null;
    expect(surfaceKey).toBe(SURFACE);
    act(() => {
      useStagedSandboxStore.getState().stage(SURFACE, {
        kind: "existing",
        hostId: "host-a",
        sandboxId: "sbx-1",
        name: "build-box",
        configuration: { kind: "personal" },
        verb: "resume",
      });
    });
    act(() => {
      testState.bodySubmit?.();
    });
    expect(testState.createChat).not.toHaveBeenCalled();
  }

  /** The stage hands off; the new host's catalog answers when `answer`. */
  function handOff(answer: boolean): void {
    if (!answer) {
      // An earlier case's answer stays on the shared toolbar store.
      testState.toolbarStore?.setState({
        catalog: { hostId: null, harnesses: undefined, modelsLoaded: false },
      });
    }
    act(() => {
      useStagedSandboxStore.getState().report(SURFACE, {
        createdHostId: "host-a",
        phase: "handoff",
      });
    });
    if (!answer) return;
    act(() => {
      testState.catalogHostId = "host-a";
      testState.providers = [{ providerId: "claude-code", profiles: [] }];
      testState.toolbarStore?.setState({
        catalog: {
          hostId: "host-a",
          harnesses: [{ id: "claude", available: true, modes: ["gui", "tui"] }],
          modelsHarnessId: "claude",
          modelsProfileId: null,
          models: [],
          modelsLoaded: true,
          modelsFailed: false,
        },
      });
    });
  }

  it("un-presents a toolbar popover left open when the modal hides without input, and shows it again on reopen", () => {
    testState.toolbarPopoverOpen = true;
    renderHost();
    sendOnStagedSandbox();
    expect(screen.getByTestId("toolbar-popover-mock")).toBeDefined();

    // A tab activated from outside the page (a notification): no click or
    // focus move dismissed the popover.
    setOpen(false, null);
    expect(screen.queryByTestId("toolbar-popover-mock")).toBeNull();

    setOpen(true, null);
    expect(screen.getByTestId("toolbar-popover-mock")).toBeDefined();
  });

  it("keeps the modal open for a click inside a toolbar popover, and closes it for one on the overlay", async () => {
    testState.toolbarPopoverOpen = true;
    renderHost();
    setOpen(true, null);
    const popoverContent = screen.getByTestId("toolbar-popover-mock");

    // Radix arms its document listener, and runs a deferred outside click, on
    // a zero-delay timer.
    const flushTimers = () =>
      act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    const clickAt = async (target: Element) => {
      fireEvent.pointerDown(target, {
        pointerType: "mouse",
        button: 0,
        bubbles: true,
      });
      fireEvent.click(target, { bubbles: true });
      await flushTimers();
    };

    await flushTimers();
    // The popover portals to document.body: outside the dialog's DOM, inside
    // the body's React tree.
    await clickAt(popoverContent);
    expect(useNewConversationModalOpenStore.getState().request).not.toBeNull();
    expect(
      screen.getByTestId("epic-sidebar-new-conversation-modal"),
    ).toBeDefined();

    const overlay = document.querySelector('[data-slot="dialog-overlay"]');
    if (overlay === null) throw new Error("expected the dialog overlay");
    await clickAt(overlay);
    expect(useNewConversationModalOpenStore.getState().request).toBeNull();
  });

  it("returns the staged shape with a fresh key when an overlay click dismisses its request", async () => {
    renderHost();
    setOpen(true, null);
    const pending = deferredCreateHarness(Date.now(), "awake");
    const settingsRequested = Promise.withResolvers<void>();
    const settingsAnswer = Promise.withResolvers<"unsupported">();
    const stop = vi.spyOn(pending.auth, "runSandboxVerb").mockResolvedValue({
      kind: "ok",
      settled: false,
      state: "stopped",
    });
    act(() => {
      const store = useStagedSandboxStore.getState();
      store.stage(SURFACE, NEW_SANDBOX);
      store.report(SURFACE, { ownerId: "tab-1" });
    });
    const { runStagedSandbox: runActual } = await vi.importActual<
      typeof import("@/lib/sandboxes/staged-sandbox-run")
    >("@/lib/sandboxes/staged-sandbox-run");
    const deps = {
      ...pending.deps,
      userId: "modal-user",
      readSettings: () => {
        settingsRequested.resolve();
        return settingsAnswer.promise;
      },
    };
    const running = runActual(
      SURFACE,
      false,
      { taskId: null, resume: false },
      deps,
    );
    await pending.createDispatched;
    pending.resolveCreate(created);
    await settingsRequested.promise;
    expect(readStagedSandbox(SURFACE)?.createdSandboxId).toBe(SANDBOX_ID);
    onTestFinished(() => settingsAnswer.resolve("unsupported"));
    const retainedTarget = readStagedSandbox(SURFACE)?.target;
    if (retainedTarget === undefined)
      throw new Error("expected the running stage");
    const overlay = document.querySelector('[data-slot="dialog-overlay"]');
    if (overlay === null) throw new Error("expected the dialog overlay");

    const flushTimers = () =>
      act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    await flushTimers();
    fireEvent.pointerDown(overlay, {
      pointerType: "mouse",
      button: 0,
      bubbles: true,
    });
    fireEvent.click(overlay, { bubbles: true });
    await flushTimers();

    await vi.waitFor(() => {
      expect(stop).toHaveBeenCalledExactlyOnceWith(
        SANDBOX_ID,
        "stop",
        null,
        expect.any(Number),
      );
    });
    settingsAnswer.resolve("unsupported");
    await running;

    expect(useNewConversationModalOpenStore.getState().request).toBeNull();
    expect(readStagedSandbox(SURFACE)).toBeNull();
    expect(
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
        ?.returnedSandbox,
    ).toMatchObject({ target: retainedTarget, clientRequestId: null });
  });

  it("holds a request filed while the Start is handed off, and keeps it open after the launch", () => {
    renderHost();
    sendOnStagedSandbox();
    setOpen(false, null);
    // Another trigger (a row's new child) while the sandbox boots.
    setOpen(true, "chat-parent");
    const filed = useNewConversationModalOpenStore.getState().request;

    handOff(true);

    expect(useNewConversationModalOpenStore.getState().request).toBe(filed);
    expect(
      screen.getByTestId("epic-sidebar-new-conversation-modal"),
    ).toBeDefined();
    const dialog = screen.getByTestId("epic-sidebar-new-conversation-modal");
    expect(dialog.classList.contains("overflow-visible")).toBe(true);
    expect(dialog.classList.contains("overflow-y-auto")).toBe(false);
    expect(dialog.classList.contains("overflow-x-hidden")).toBe(false);
    expectFocusRingInset(
      screen.getByTestId("epic-sidebar-new-conversation-modal-body"),
      ["-m-1", "p-1"],
    );
  });

  it("shows a request filed for a background tab once the tab comes to the front", () => {
    // Filed before the tab's session mounts in the background.
    setOpen(true, null);
    const view = render(host(false), { wrapper: QueryWrapper });
    expect(
      screen.queryByTestId("epic-sidebar-new-conversation-modal"),
    ).toBeNull();

    view.rerender(host(true));
    expect(
      screen.getByTestId("epic-sidebar-new-conversation-modal"),
    ).toBeDefined();
  });
});

describe("new-conversation modal's team send on the client that serves the task", () => {
  const ASK_OWNER =
    "This task can't use that team's computers. Choose another computer or sandbox.";
  let rig: AttachClientRig;

  beforeEach(() => {
    rig = createAttachClientRig(() => undefined);
  });

  afterEach(() => {
    rig.dispose();
  });

  async function openFrom(
    sessionClient: HostClient<HostRpcRegistry>,
    heldPost: Promise<TaskEnvironmentAttachmentResult>,
    beforeOpen: () => void,
  ): Promise<AttachmentAuthFixture> {
    const fixture = await createAttachmentAuthBinding(heldPost, []);
    useAuthStore.getState().setSignedIn(
      {
        userId: "modal-user",
        userName: "Modal User",
        email: "modal-user@example.com",
      },
      { userId: "modal-user", username: "Modal User" },
      [],
    );
    beforeOpen();
    render(
      <EpicSessionHostClientContext.Provider value={sessionClient}>
        <HostRuntimeContext.Provider value={fixture.binding}>
          <Harness />
        </HostRuntimeContext.Provider>
      </EpicSessionHostClientContext.Provider>,
      { wrapper: QueryWrapper },
    );
    act(() => testState.installEditor?.());
    return fixture;
  }

  async function sendFrom(
    sessionClient: HostClient<HostRpcRegistry>,
    heldPost: Promise<TaskEnvironmentAttachmentResult>,
  ): Promise<AttachmentAuthFixture> {
    const fixture = await openFrom(sessionClient, heldPost, () => undefined);
    act(() => {
      useStagedSandboxStore.getState().stage(SANDBOX_SURFACE, TEAM_SANDBOX);
      testState.bodySubmit?.();
    });
    return fixture;
  }

  it.each([
    { to: "the team's computer", hostId: "host-a", staged: false },
    { to: "its sandbox, already made,", hostId: "made-host", staged: true },
  ])(
    "keeps the message and says why when $to changes owner during the attachment",
    async ({ hostId, staged }) => {
      const ownedBy = (id: string, name: string): void =>
        installHostDirectoryRows([sandboxHostEntry(hostId, { id, name })]);
      onTestFinished(resetHostDirectoryRows);
      toastLog.length = 0;
      rig.prepareAnswer.current = () => {
        ownedBy("team-next", "Next");
        return Promise.resolve({ prepared: true });
      };
      const fixture = await openFrom(
        rig.computerClient,
        Promise.resolve({ kind: "ok" }),
        () => ownedBy("team-9", "Acme"),
      );
      act(() => {
        if (staged) {
          const stages = useStagedSandboxStore.getState();
          stages.stage(SANDBOX_SURFACE, TEAM_SANDBOX);
          stages.report(SANDBOX_SURFACE, { createdHostId: hostId });
        }
        testState.bodySubmit?.();
      });
      await waitFor(() => expect(toastLog).toHaveLength(1));
      await waitFor(() => expect(testState.bodySubmitting).toBe(false));

      expect(toastLog).toEqual([
        { via: "warning", message: HOST_OWNER_CHANGED_MESSAGE },
      ]);
      expect(rig.frames).toEqual(["epic.attachEnvironment"]);
      expect(
        fixture.authnCalls.filter(({ kind }) => kind === "attach"),
      ).toEqual([]);
      expect(draftSurvived()).toBe(true);
      expect(usePendingSandboxSendStore.getState().sends).toEqual({});
      expect(testState.createChat).not.toHaveBeenCalled();
      expect(testState.onSubmitted).not.toHaveBeenCalled();
    },
  );

  const ATTACH_CALL = {
    kind: "attach",
    bearer: "modal-token-a",
    request: {
      taskId: "epic-1",
      environmentId: MODAL_TEAM_ENVIRONMENT.environmentId,
    },
  } as const;

  it("still opens a terminal, which sends no message, when its sandbox changes owner during the attachment", async () => {
    onTestFinished(resetHostDirectoryRows);
    toastLog.length = 0;
    rig.prepareAnswer.current = () => {
      installHostDirectoryRows([
        sandboxHostEntry("made-host", { id: "team-next", name: "Next" }),
      ]);
      return Promise.resolve({ prepared: true });
    };
    const fixture = await openFrom(
      rig.computerClient,
      Promise.resolve({ kind: "ok" }),
      () => undefined,
    );
    act(() => {
      const stages = useStagedSandboxStore.getState();
      stages.stage(SANDBOX_SURFACE, TEAM_SANDBOX);
      stages.report(SANDBOX_SURFACE, { createdHostId: "made-host" });
    });
    act(() => testState.openTerminalInstead?.());

    await waitFor(() => {
      expect(onlyPendingSend()).toMatchObject({
        request: { kind: "terminal" },
      });
    });
    expect(fixture.authnCalls).toContainEqual(ATTACH_CALL);
    expect(toastLog).toEqual([]);
  });

  it("attaches the owner's task on their sign-in, then hands the draft to the sandbox", async () => {
    const held = deferred<TaskEnvironmentAttachmentResult>();
    const fixture = await sendFrom(rig.poolClient, held.promise);

    await waitFor(() => {
      expect(fixture.authnCalls).toContainEqual(ATTACH_CALL);
    });
    expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    expect(testState.onSubmitted).not.toHaveBeenCalled();

    await act(async () => {
      held.resolve({ kind: "ok" });
      await held.promise;
    });
    await waitFor(() => {
      expect(onlyPendingSend()).toMatchObject({
        epicId: "epic-1",
        request: { kind: "chat", parentId: null, placement: null },
      });
    });
    expect(testState.onSubmitted).toHaveBeenCalledTimes(1);
    expect(rig.frames).toEqual([]);
  });

  it("tells a person who is not the task's owner to ask the owner, and keeps the draft", async () => {
    toastLog.length = 0;
    const fixture = await sendFrom(
      rig.poolClient,
      Promise.resolve({ kind: "forbidden" }),
    );

    await waitFor(() => {
      expect(fixture.authnCalls).toContainEqual(ATTACH_CALL);
    });
    await waitFor(() => expect(testState.bodySubmitting).toBe(false));

    expect(toastLog).toEqual([{ via: "error", message: ASK_OWNER }]);
    expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    expect(draftSurvived()).toBe(true);
    expect(testState.onSubmitted).not.toHaveBeenCalled();
    expect(rig.frames).toEqual([]);
  });

  it("prepares the task on the computer that serves it, then attaches it on the sign-in", async () => {
    const fixture = await sendFrom(
      rig.computerClient,
      Promise.resolve({ kind: "ok" }),
    );

    await waitFor(() => {
      expect(fixture.authnCalls).toContainEqual(ATTACH_CALL);
    });
    await waitFor(() => {
      expect(onlyPendingSend()).toMatchObject({ epicId: "epic-1" });
    });
    expect(rig.frames).toEqual(["epic.attachEnvironment"]);
    expect(testState.onSubmitted).toHaveBeenCalledTimes(1);
  });

  it("hands the draft on when the computer predates the attach, with no sign-in attach", async () => {
    rig.prepareAnswer.current = () =>
      Promise.reject(attachRefusal("E_HOST_UNSUPPORTED"));
    const fixture = await sendFrom(
      rig.computerClient,
      Promise.resolve({ kind: "ok" }),
    );

    await waitFor(() => {
      expect(onlyPendingSend()).toMatchObject({ epicId: "epic-1" });
    });
    expect(rig.frames).toEqual(["epic.attachEnvironment"]);
    expect(fixture.authnCalls).toEqual([]);
    expect(testState.onSubmitted).toHaveBeenCalledTimes(1);
  });

  it("does not hand the draft on when the cloud refuses the computer-only prepare", async () => {
    toastLog.length = 0;
    const fixture = await sendFrom(
      rig.cloudAliasClient,
      Promise.resolve({ kind: "ok" }),
    );

    // The refusal is told once the attachment has settled.
    await waitFor(() => {
      expect(toastLog).toEqual([
        { via: "error", message: "Couldn't send your message." },
      ]);
    });
    await waitFor(() => expect(testState.bodySubmitting).toBe(false));

    expect(usePendingSandboxSendStore.getState().sends).toEqual({});
    expect(draftSurvived()).toBe(true);
    expect(testState.onSubmitted).not.toHaveBeenCalled();
    expect(fixture.authnCalls).toEqual([]);
    expect(rig.frames).toEqual([]);
  });

  it.each([
    {
      label: "plain text",
      content: plainTextPromptContent("Keep this message"),
    },
    {
      label: "text and files",
      content: promptWithFileContent("Keep this message", {
        id: "draft-file-1",
        hash: "a".repeat(64),
        fileName: "notes.txt",
        mediaType: "text/plain",
        size: 12,
        uploadState: null,
      }),
    },
  ])(
    "attaches an existing team target before supplying $label, and keeps it when refused",
    async ({ content }) => {
      toastLog.length = 0;
      const targetHostId = "host-existing-team-target";
      const fileCalls: string[] = [];
      const target = {
        resolvedHostId: targetHostId,
        client: {
          getActiveHostId: () => targetHostId,
          request: (method: string) => {
            fileCalls.push(method);
            return Promise.resolve({ ok: true });
          },
          requestWithOptions: (method: string) => {
            fileCalls.push(method);
            return Promise.resolve({ missing: [], unread: [] });
          },
        },
        hostLabel: "Team computer",
        isPinned: false,
        namedHostDead: false,
      } satisfies PlacementTargetShape;
      testState.placement.current = target;
      testState.editorContent = content;
      const heldPost = deferred<TaskEnvironmentAttachmentResult>();
      const fixture = await createAttachmentAuthBinding(heldPost.promise, [
        remoteEntry(targetHostId, sandboxFacts("team-9")),
      ]);
      useAuthStore.getState().setSignedIn(
        {
          userId: "modal-user",
          userName: "Modal User",
          email: "modal-user@example.com",
        },
        { userId: "modal-user", username: "Modal User" },
        [],
      );
      render(
        <EpicSessionHostClientContext.Provider value={rig.computerClient}>
          <HostRuntimeContext.Provider value={fixture.binding}>
            <Harness />
          </HostRuntimeContext.Provider>
        </EpicSessionHostClientContext.Provider>,
        { wrapper: QueryWrapper },
      );
      act(() => {
        testState.installEditor?.();
        testState.bodySubmit?.();
      });

      await waitFor(() => {
        expect(fixture.authnCalls).toContainEqual(ATTACH_CALL);
        expect(testState.bodyCanSubmit).toBe(false);
        expect(testState.bodyAttachmentPending).toBe(true);
      });

      await act(async () => {
        heldPost.resolve({ kind: "forbidden" });
        await heldPost.promise;
      });
      await waitFor(() => {
        expect(testState.bodySubmitting).toBe(false);
        expect(testState.bodyCanSubmit).toBe(true);
        expect(testState.bodyAttachmentPending).toBe(false);
      });
      expect(rig.frames).toEqual(["epic.attachEnvironment"]);
      expect(fileCalls).toEqual([]);
      expect(testState.createChat).not.toHaveBeenCalled();
      expect(draftSurvived()).toBe(true);
    },
  );
});
