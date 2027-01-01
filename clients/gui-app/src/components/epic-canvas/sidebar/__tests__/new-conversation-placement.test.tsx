import { listedComputerEntry } from "@/lib/host/test-support/listed-computer-entries";
import { EpicSurfaceActiveContext } from "@/components/epic-tabs/epic-surface-route-context";
import { installDraftStorageLock } from "@/lib/persist/test-support/draft-storage-lock";
import { recordMapStorageKey } from "@/lib/persist/keys";
import { stampDraftKey } from "@traycer-clients/shared/draft-entry-operations";
import type { HostWorkspaceControlsHostScope } from "@/components/home/host-workspace-selector/host-workspace-controls-scope";
import {
  mountTestSelectionAuthority,
  type SelectionAuthorityFixture,
} from "@/lib/host/test-support/selection-authority-fixture";
import type { ModelOption } from "@/components/home/data/landing-options";
import { isValidElement, useRef, useState, type ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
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
import type { SandboxCreateRequest } from "@traycer/protocol/host/sandbox-control";
import type { SandboxCreateFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import {
  type PendingSandboxSend,
  pendingSendSurfaceKey,
  usePendingSandboxSendStore,
} from "@/stores/sandboxes/pending-sandbox-send-store";
import { ownsPendingSandboxSendExclusively } from "@/lib/sandboxes/pending-sandbox-send-ownership";
import { endPendingSandboxSend } from "@/lib/sandboxes/pending-sandbox-send";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import type { SandboxCatalogue } from "@traycer/protocol/host/sandbox-control";
import type { TaskSandboxScope } from "@/lib/sandboxes/task-sandbox-scope";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { STAGED_NEW_TARGET } from "@/stores/composer/__tests__/staged-sandbox-fixtures";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useAuthStore } from "@/stores/auth/auth-store";

import type { ComposerBodyProps } from "@/components/home/composer/composer-body";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import { createComposerEditorIncarnation } from "@/lib/composer/composer-editor-incarnation";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import { emptyLandingDraftWorkspaceSnapshot } from "@/stores/home/landing-draft-store";
import type { WorkspaceFolderInfo } from "@/stores/workspace/workspace-folders-store";
import type { ComposerPlacement } from "@/hooks/host/use-composer-placement";
import type { SurfaceHostPinWithDefault } from "@/hooks/host/use-surface-host-pin";
import { persistKey, STORE_KEYS } from "@/lib/persist";
import {
  newConversationModalStagingKey,
  useWorktreeIntentStagingStore,
  worktreeStagingKeyString,
} from "@/stores/worktree/worktree-intent-staging-store";
import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";
import {
  composerSurfaceKey,
  newBotSurfaceKey,
  newConversationSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import { SurfacePresentationBoundary } from "@/components/layout/surface-presentation-boundary";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { createAppQueryClient } from "@/lib/query-client";
import {
  teamSubscription,
  userSubscription,
  userWith,
} from "@/lib/sandboxes/__tests__/auth-user-fixture";
import { readinessCatalogue } from "@/lib/sandboxes/__tests__/sandbox-catalogue-fixture";
import { sandboxHostEntry } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import {
  readStagedSandbox,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import {
  NewConversationModalBody,
  NewConversationModalHost,
} from "../new-conversation-modal";
import { NewConversationTransientContext } from "../new-conversation-transient-context";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import { useAddHostDialogStore } from "@/stores/settings/add-host-dialog-store";
import { appendTerminalQuoteToNewConversationDraft } from "@/components/chat/quote/append-terminal-quote-to-draft";
import { readPoolComputerUnavailable } from "@/hooks/host/use-pool-computer-unavailable";

/**
 * The in-Epic new-conversation modal shares the landing composer's
 * placement SEMANTICS (one chip, one frozen submit client, one refusal),
 * resolved for its EPIC (`useEpicConversationPlacement`: per-Epic pin - the
 * Epic's last created chat's host - ?? the session's host ?? effective).
 *
 * These target the CALLER, not `resolveLandingPlacement` (already unit-tested):
 * the class of bug here is a caller that never asks, which no test of the
 * resolver can catch. The ordering assertions are the load-bearing ones —
 * `cleanupAfterSubmit` clears the draft, the staged workspace and the modal
 * SYNCHRONOUSLY, long before an async create could report failure, so a
 * refusal that arrives after it has run has already destroyed the user's work.
 */

const DIRTY_CONTENT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "dirty" }] }],
};

const NEW_CHAT_DRAFT_STORAGE_KEY = recordMapStorageKey(
  recordMapStorageKey(persistKey(STORE_KEYS.newConversationDraft), "user-1"),
  JSON.stringify(["draftPatchesByEpicId", stampDraftKey("user-1", "epic-1")]),
);

const STAGING_KEY = newConversationModalStagingKey("host-a", "epic-1", null);
const STAGING_KEY_ID = worktreeStagingKeyString(STAGING_KEY);

/** A per-machine choice: exactly the state G4 must not carry across hosts. */
const STAGED_INTENT: WorktreeIntent = {
  entries: [
    {
      kind: "local",
      workspacePath: "/repo",
      repoIdentifier: null,
      isPrimary: true,
    },
  ],
};

function stagedIntent(): WorktreeIntent | undefined {
  return useWorktreeIntentStagingStore.getState().intentByKey[STAGING_KEY_ID];
}

// Mock the toast to check its label. Keep staging real to exercise
// reading the intent and clearing it across hosts.
const toastMocks = vi.hoisted(() => ({
  toastRepointedStagingReset: vi.fn<(hostLabel: string) => void>(),
}));
// Sandbox staging has its own suites (`composer/__tests__`): here the picker
// stages nothing and the send is never intercepted.
vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { hostOptionsFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  return {
    useHostOptions: () => hostOptionsFixture({ hosts: testState.pickerHosts }),
  };
});
// The account's sandbox list: answered, with the rows a test lists.
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/sandboxes/use-sandbox-list-query")
  >()),
  useSandboxRows: () => ({
    data: testState.pickerHosts.flatMap((host) =>
      host.sandbox === null ? [] : [host.sandbox.summary],
    ),
    isError: false,
    isLoading: false,
  }),
}));

vi.mock(
  "@/components/composer/use-sandbox-staging",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/composer/use-sandbox-staging")
    >()),
    useInTaskSandboxStagingSurface: (
      _epicId: string,
      surfaceKey: string,
      hostId: string | null,
    ) => (hostId === null ? { surfaceKey } : null),
    useSandboxStagingTask: () => ({
      hosts: null,
      groups: [],
      collaborators: null,
    }),
    useSandboxStaging: () => null,
  }),
);
vi.mock("@/hooks/sandboxes/use-task-sandbox-scope", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/sandboxes/use-task-sandbox-scope")
    >();
  return {
    useTaskSandboxScope: (epicId: string | null) => {
      const read = actual.useTaskSandboxScope(epicId);
      return testState.taskScope ?? read;
    },
  };
});
vi.mock("@/components/composer/use-staged-sandbox-send", () => ({
  useStagedSandboxSend: () => ({
    intercept: () => false,
    line: null,
    preparation: testState.preparation,
  }),
  useStagedSandboxHandoff: () => undefined,
}));

vi.mock("@/lib/composer/repointed-staging-toast", () => ({
  toastRepointedStagingReset: toastMocks.toastRepointedStagingReset,
}));

interface PlacementTargetShape {
  readonly resolvedHostId: string | null;
  readonly client: {
    readonly getActiveHostId: () => string | null;
  } | null;
  readonly hostLabel: string;
  readonly isPinned: boolean;
  readonly namedHostDead: boolean;
}

/**
 * Annotated rather than asserted: the holder must be WIDE enough for a test to
 * present a null client or a different host, which an inferred literal type
 * would refuse.
 */
function placementHolder(): { current: PlacementTargetShape } {
  return {
    current: {
      resolvedHostId: "host-a",
      client: {
        getActiveHostId: () => "host-a",
      },
      hostLabel: "Studio Mac",
      isPinned: false,
      namedHostDead: false,
    },
  };
}

function hasDefaultTier(
  pin: ComposerPlacement["pin"],
): pin is SurfaceHostPinWithDefault {
  return "resolvedFrom" in pin;
}

const testState = vi.hoisted(() => ({
  taskScope: null as TaskSandboxScope | null,
  /** Whose skills the stubbed picker was last asked to list. */
  agentSkills: undefined as object | null | undefined,
  createChat: vi.fn<
    (request: {
      readonly hostId: string;
      readonly initialMessage: unknown;
    }) => Promise<{
      readonly initialTurnStarted: boolean;
    }>
  >(() => Promise.resolve({ initialTurnStarted: false })),
  createChatClientHostIds: [] as Array<string | null>,
  onSubmitted: vi.fn(),
  bodySubmit: null as (() => void) | null,
  bodySnapshots: [] as Array<{
    readonly initialContent: ComposerBodyProps["initialContent"];
  }>,
  installEditor: null as (() => void) | null,
  /** The editor's first authored edit, as the modal wired it. */
  authored: (() => undefined) as () => void,
  /** What a staged New sandbox's send hook offers, in place of the real runner. */
  preparation: {
    run: vi.fn<(fresh: boolean) => void>(),
    costLine: "$0.12 an hour while awake",
  },
  /** Drives what the modal's placement resolves to, per test. */
  placement: placementHolder(),
  pinIsPinned: { current: false },
  /** The host the person picked for the task's next bot, if any. */
  pinSelection: { current: null as string | null },
  /** Session-host placement can be unpinned without following effective. */
  followsEffective: { current: true },
  ownerPending: { current: false },
  /** The Epic's placement memory write - what a create RECORDS. */
  recordPlacement: vi.fn<(hostId: string | null) => void>(),
  /** The durable handoff write can refuse before chat creation starts. */
  handoffWriteSucceeds: true,
  /** What `useEpicConversationPlacement` was asked to resolve. */
  placementInputs: [] as Array<{
    readonly epicId: string;
    readonly overrideHostId: string | null;
  }>,
  realPlacementResults: [] as Array<{
    readonly resolvedHostId: string | null;
    readonly resolvedFrom: SurfaceHostPinWithDefault["resolvedFrom"] | null;
    readonly namedHostDead: ComposerPlacement["target"]["namedHostDead"];
    readonly hasClient: boolean;
    readonly pinSelection: string | null;
    readonly pinResolvedHostId: string | null;
    readonly followingHostId: string | null;
  }>,
  overrideHostId: null as string | null,
  taskSessionHostId: "host-session",
  /** The sandbox the task's only agents run on. */
  pickerHosts: [] as HostScopeOption[],
  /**
   * The workspace-controls element the body was handed. The
   * ComposerBody mock renders only the banner, so the picker's `hostScope`
   * is read off the element's props rather than through a render.
   */
  workspaceControlsElements: [] as unknown[],
  /** What a refusal's "Use another host" does. */
  chooseAnotherHost: null as (() => void) | null,
  /** The pin the latest-conversation seed was read for. */
  latestSeedPins: [] as unknown[],
  /** The `pathsReachTarget` the modal handed `useComposerHashPaste`. */
  pastePathsReachTarget: null as boolean | null,
  poolActionsEnabled: false,
  poolEntry: null as HostDirectoryEntry | null,
  poolDirectoryListeners: new Set<() => void>(),
  poolEvents: [] as string[],
  poolUser: null as AuthenticatedUser | null,
  poolCatalogue: null as SandboxCatalogue | null,
  poolCreateSandbox:
    vi.fn<(input: SandboxCreateRequest) => Promise<SandboxCreateFetchResult>>(),
  poolAttach:
    vi.fn<
      (input: {
        readonly epicId: string;
        readonly teamId: string;
        readonly operation: EnvironmentCloud;
      }) => Promise<{ readonly environmentId: string }>
    >(),
  poolOpenTransport: vi.fn<
    (hostId: string) => {
      readonly close: () => void;
      readonly closeWithReason: (reason: string) => void;
    }
  >(),
  useRealEpicPlacement: false,
}));

/** This renderer's own host id, which the modal compares its placement host with. */
const localHost = vi.hoisted(() => ({ id: null as string | null }));

vi.mock("@/components/home/composer/composer-body", async () => {
  const React = await import("react");
  return {
    ComposerBody: (props: ComposerBodyProps) => {
      testState.bodySubmit = props.onSubmit;
      testState.authored = props.onAuthoredDocumentChange ?? (() => undefined);
      testState.bodySnapshots.push({ initialContent: props.initialContent });
      testState.workspaceControlsElements.push(props.workspaceControls);
      testState.installEditor = () => {
        props.editorRef.current = editorHandle();
      };
      return React.createElement(
        "div",
        null,
        props.topBanner,
        testState.poolActionsEnabled
          ? React.createElement(
              "button",
              {
                type: "button",
                disabled: !props.canSubmit,
                onClick: props.onSubmit,
              },
              "Send",
            )
          : null,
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

// Existing cases control the placement input for refusal branches. The added
// pool integration cases delegate to the real Epic hook and authority fixture.
vi.mock("@/hooks/host/use-composer-placement", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/host/use-composer-placement")
    >();
  return {
    ...actual,
    useEpicConversationPlacement: (
      input: Parameters<typeof actual.useEpicConversationPlacement>[0],
    ) => {
      if (testState.useRealEpicPlacement) {
        const placement = actual.useEpicConversationPlacement(input);
        testState.realPlacementResults.push({
          resolvedHostId: placement.target.resolvedHostId,
          resolvedFrom: hasDefaultTier(placement.pin)
            ? placement.pin.resolvedFrom
            : null,
          namedHostDead: placement.target.namedHostDead,
          hasClient: placement.target.client !== null,
          pinSelection: placement.pin.selection,
          pinResolvedHostId: placement.pin.resolvedHostId,
          followingHostId: placement.pin.followingHostId,
        });
        return placement;
      }
      testState.placementInputs.push(input);
      const target =
        input.overrideHostId === null
          ? testState.placement.current
          : {
              ...testState.placement.current,
              resolvedHostId: input.overrideHostId,
              client: {
                getActiveHostId: () => input.overrideHostId,
              },
              hostLabel: "Row computer",
            };
      return {
        pin: {
          selection: testState.pinSelection.current,
          honoredSelection: testState.pinSelection.current,
          setSelection: testState.recordPlacement,
          resolvedHostId: target.resolvedHostId,
          isPinned: testState.pinIsPinned.current,
          latchOnFirstUse: () => undefined,
        },
        target,
        submitTarget: target,
        hostLabelFor: () => target.hostLabel,
        followsEffective: testState.followsEffective.current,
        nothingCanTake: false,
        ownerPending: testState.ownerPending.current,
        thisComputerAllowed: true,
      };
    },
  };
});

vi.mock(
  "@/components/composer/pool-composer-actions",
  async (importOriginal) => {
    const React = await import("react");
    const actual =
      await importOriginal<
        typeof import("@/components/composer/pool-composer-actions")
      >();
    return {
      ...actual,
      PoolComposerActions: (
        props: Parameters<typeof actual.PoolComposerActions>[0],
      ) =>
        testState.poolActionsEnabled
          ? React.createElement(actual.PoolComposerActions, props)
          : React.createElement(
              "button",
              { type: "button" },
              "Connect a computer",
            ),
    };
  },
);

// The Epic session's host, the modal's DEFAULT placement tier - handed to the
// (mocked) placement above, so this suite pins that the modal asks for the
// session's host and not the app-wide one.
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
  useEpicSessionHostId: () => testState.taskSessionHostId,
}));

vi.mock("@/hooks/epic/use-epic-chat-mutations", () => ({
  useEpicCreateChatForHostClient: (
    client: { readonly getActiveHostId: () => string | null } | null,
  ) => ({
    isPending: false,
    // `mutateAsync`, matching the modal: it closes itself on submit, so its
    // completion handling rides a promise chain rather than the per-call
    // callbacks TanStack drops with the observer.
    mutateAsync: (request: {
      readonly hostId: string;
      readonly initialMessage: unknown;
    }) => {
      testState.createChatClientHostIds.push(client?.getActiveHostId() ?? null);
      return testState.createChat(request);
    },
  }),
}));

vi.mock("@/hooks/sandboxes/use-staged-send-sign-in-check", () => ({
  useStagedSendSignInCheck: (input: {
    readonly onChooseAnotherHost: () => void;
  }) => {
    testState.chooseAnotherHost = input.onChooseAnotherHost;
    return {
      check: () => null,
      beforeSend: () => Promise.resolve(null),
    };
  },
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
  getActiveHostId: () => useSelectionAuthorityStore.getState().effectiveHostId,
  getRequestContext: () => null,
  getRequestContextUserId: () => null,
  resolveHostById: (): HostDirectoryEntry | null => null,
  createRequesterForHostId: (hostId: string | null) => ({
    getActiveHostId: () => hostId,
    getRequestContext: () => null,
    getRequestContextUserId: () => null,
  }),
};
interface PoolTestHostBinding {
  readonly auth: {
    readonly environmentCloud: () => {
      readonly onOriginSignIn: () => boolean;
    };
    readonly createSandbox: typeof testState.poolCreateSandbox;
    // A Send takes its sign-in at the press (`useWritePress`); no account
    // changes in these tests, so the one taken stays current.
    readonly chosenSignIn: () => {
      readonly identityGeneration: number;
      readonly accountGeneration: number;
      readonly sessionFamily: null;
      readonly userId: string;
    };
    readonly signInCurrent: () => boolean;
  };
  readonly directory: {
    readonly knownHostIds: () => ReadonlyArray<string>;
    readonly getLocalHostId: () => string | null;
    readonly refresh: () => Promise<void>;
    readonly findById: (hostId: string) => HostDirectoryEntry | null;
    readonly onChange: (listener: () => void) => {
      readonly dispose: () => void;
    };
  };
  readonly hostClient: typeof stubHostClient;
}
function createPoolHostBinding(): PoolTestHostBinding {
  const auth = {
    environmentCloud: () => ({ onOriginSignIn: () => true }),
    createSandbox: testState.poolCreateSandbox,
    chosenSignIn: () => ({
      identityGeneration: 0,
      accountGeneration: 0,
      sessionFamily: null,
      userId: "fake-user",
    }),
    signInCurrent: () => true,
  };
  const directory = {
    awaitsFirstListing: () => false,
    knownHostIds: () => [],
    getLocalHostId: () => null,
    refresh: () => Promise.resolve(),
    findById: (hostId: string) =>
      testState.poolEntry?.hostId === hostId ? testState.poolEntry : null,
    onChange: (listener: () => void) => {
      testState.poolDirectoryListeners.add(listener);
      return {
        dispose: () => testState.poolDirectoryListeners.delete(listener),
      };
    },
  };
  return { auth, directory, hostClient: stubHostClient };
}
let poolHostBinding: PoolTestHostBinding | null = null;
function getPoolHostBinding(): PoolTestHostBinding {
  if (poolHostBinding === null) poolHostBinding = createPoolHostBinding();
  return poolHostBinding;
}
vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostClient: () => stubHostClient,
    useHostBinding: () =>
      testState.poolActionsEnabled
        ? getPoolHostBinding()
        : actual.useHostBinding(),
  };
});
vi.mock("@/lib/host/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host/runtime")>();
  return {
    ...actual,
    useHostClient: () => stubHostClient,
    useHostBinding: () =>
      testState.poolActionsEnabled
        ? getPoolHostBinding()
        : actual.useHostBinding(),
  };
});

vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({
    data: testState.poolEntry ? [testState.poolEntry] : [],
  }),
}));
vi.mock("@/hooks/auth/use-auth-user-query", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/auth/use-auth-user-query")>();
  return {
    ...actual,
    useAuthUser: (...args: Parameters<typeof actual.useAuthUser>) =>
      testState.poolActionsEnabled
        ? { data: testState.poolUser }
        : actual.useAuthUser(...args),
  };
});
vi.mock(
  "@/hooks/sandboxes/use-sandbox-catalogue-query",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/sandboxes/use-sandbox-catalogue-query")
      >();
    return {
      ...actual,
      useSandboxCatalogue: (
        ...args: Parameters<typeof actual.useSandboxCatalogue>
      ) =>
        testState.poolActionsEnabled
          ? { data: testState.poolCatalogue, isError: false }
          : actual.useSandboxCatalogue(...args),
    };
  },
);
vi.mock("@/hooks/sandboxes/use-sandbox-defaults", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/sandboxes/use-sandbox-defaults")
    >();
  return {
    ...actual,
    useSandboxDefaultsLookup: (
      ...args: Parameters<typeof actual.useSandboxDefaultsLookup>
    ) =>
      testState.poolActionsEnabled
        ? () => null
        : actual.useSandboxDefaultsLookup(...args),
  };
});
vi.mock(
  "@/hooks/sandboxes/use-team-bundle-balances",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/sandboxes/use-team-bundle-balances")
      >();
    return {
      ...actual,
      useTeamBundleBalances: (
        ...args: Parameters<typeof actual.useTeamBundleBalances>
      ) =>
        testState.poolActionsEnabled
          ? () => 0
          : actual.useTeamBundleBalances(...args),
    };
  },
);
vi.mock(
  "@/hooks/epic/use-epic-attach-environment-mutation",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/epic/use-epic-attach-environment-mutation")
      >();
    return {
      ...actual,
      useEpicAttachEnvironment: (
        ...args: Parameters<typeof actual.useEpicAttachEnvironment>
      ) =>
        testState.poolActionsEnabled
          ? { mutateAsync: testState.poolAttach, isPending: false }
          : actual.useEpicAttachEnvironment(...args),
    };
  },
);
vi.mock("@/lib/host/use-durable-stream-transport", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/lib/host/use-durable-stream-transport")
    >();
  return {
    ...actual,
    useDurableStreamTransportFactory: (
      ...args: Parameters<typeof actual.useDurableStreamTransportFactory>
    ) =>
      testState.poolActionsEnabled
        ? testState.poolOpenTransport
        : actual.useDurableStreamTransportFactory(...args),
  };
});
vi.mock("@/stores/tabs/use-system-tab-modal", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/stores/tabs/use-system-tab-modal")>();
  return {
    ...actual,
    useSystemTabModalActions: (
      ...args: Parameters<typeof actual.useSystemTabModalActions>
    ) =>
      testState.poolActionsEnabled
        ? { openSettings: vi.fn() }
        : actual.useSystemTabModalActions(...args),
  };
});
vi.mock("@/hooks/worktree/use-latest-conversation-workspace-seed", () => ({
  useLatestConversationWorkspaceSeed: (_epicId: unknown, pin: unknown) => {
    testState.latestSeedPins.push(pin);
    return { seed: null, pending: false };
  },
  latestCreatedConversationOwner: () => null,
}));
vi.mock("@/hooks/worktree/use-owner-workspace-inheritance-seed", () => ({
  useOwnerWorkspaceInheritanceSeed: () => ({ seed: null }),
}));
vi.mock("@/hooks/use-epic-store", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/use-epic-store")>();
  return {
    ...actual,
    useEpicStore: () => ({
      chats: { byId: {}, allIds: [] },
    }),
  };
});
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({
    fileDrops: {
      resolveDroppedFilePaths: () => Promise.resolve([]),
      copyDroppedFilePaths: (paths: readonly string[]) =>
        Promise.resolve(paths),
    },
  }),
}));
vi.mock("@/hooks/host/use-reactive-local-host-id", () => ({
  useReactiveLocalHostId: () => localHost.id,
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
    // The modal's paste hook, stubbed so no real ingest runs underneath.
    useComposerHashPaste: (
      _editorRef: unknown,
      options: { readonly pathsReachTarget: boolean },
    ) => {
      testState.pastePathsReachTarget = options.pathsReachTarget;
      return stubPasteResult();
    },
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
  useComposerPickerItems: (params: { readonly agentSkills: object | null }) => {
    testState.agentSkills = params.agentSkills;
  },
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
vi.mock(
  "@/hooks/host/use-surface-host-stream-binding",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/host/use-surface-host-stream-binding")
      >();
    return { ...actual, useSurfaceHostStreamBinding: () => null };
  },
);
vi.mock("@/lib/attachments/use-attachment-blob-src", () => ({
  useEpicImageFetcher: () => vi.fn(),
}));
vi.mock("@/stores/epics/canvas/store", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/stores/epics/canvas/store")>();
  return {
    ...actual,
    useEpicCanvasStore: Object.assign(
      (selector: Parameters<typeof actual.useEpicCanvasStore>[0]) =>
        actual.useEpicCanvasStore(selector),
      actual.useEpicCanvasStore,
      {
        getState: () => ({
          ...actual.useEpicCanvasStore.getState(),
          openTabOrder: ["tab-1"],
          tabsById: { "tab-1": { epicId: "epic-1" } },
          markChatTitlePending: vi.fn(),
          clearChatTitlePending: vi.fn(),
        }),
      },
    ),
  };
});
vi.mock("@/stores/epics/initial-chat-handoff-store", () => ({
  // Saved, as the web always answers when the write does not throw.
  registerInitialChatHandoff: () => testState.handoffWriteSucceeds,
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
              hostId={testState.overrideHostId}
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

function ModalHostHarness() {
  return (
    <SurfacePresentationBoundary visible focused>
      <EpicSurfaceActiveContext value>
        <NewConversationModalHost epicId="epic-1" tabId="tab-1" />
      </EpicSurfaceActiveContext>
    </SurfacePresentationBoundary>
  );
}

/**
 * The `hostScope` prop of the `<ActiveHostWorkspaceControls>` element the
 * body was handed. `null` when the element is not that component (the arm
 * then fails on the shape assertion rather than on a thrown read).
 */
function workspaceControlsHostScope(
  element: unknown,
): HostWorkspaceControlsHostScope | null {
  if (
    !isValidElement<{ readonly hostScope: HostWorkspaceControlsHostScope }>(
      element,
    )
  )
    return null;
  return element.props.hostScope;
}

function workspaceControlsSeed(element: unknown): unknown {
  if (!isValidElement<{ readonly workspaceSeed: unknown }>(element))
    return null;
  return element.props.workspaceSeed;
}

/**
 * `NewConversationModalBody` reads a `QueryClient` (the deferred create's
 * binding-seed release closure), and in the app it always renders under the
 * app-wide provider. One client per render so nothing leaks between cases.
 */
function QueryWrapper({ children }: { readonly children: ReactNode }) {
  const [client] = useState(() => createAppQueryClient());
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

/** The placement resolves to another host, as the rule does when its answer changes. */
function moveResolvedHost(
  view: RenderResult,
  hostId: string,
  hostLabel: string,
): void {
  testState.placement.current = {
    ...testState.placement.current,
    resolvedHostId: hostId,
    client: { getActiveHostId: () => hostId },
    hostLabel,
  };
  act(() => {
    view.rerender(<Harness />);
  });
}

function renderModal(): RenderResult {
  const view = render(<Harness />, { wrapper: QueryWrapper });
  act(() => {
    testState.installEditor?.();
  });
  return view;
}

function renderModalHost(request: {
  readonly hostId: string | null;
  readonly parentId?: string | null;
  readonly requiresNamedHost?: boolean;
}): RenderResult {
  const view = render(<ModalHostHarness />, { wrapper: QueryWrapper });
  act(() => {
    useNewConversationModalOpenStore.getState().open({
      epicId: "epic-1",
      tabId: "tab-1",
      placement: null,
      parentId: request.parentId ?? null,
      hostId: request.hostId,
      ...(request.requiresNamedHost === undefined
        ? {}
        : { requiresNamedHost: request.requiresNamedHost }),
    });
  });
  return view;
}

function prepareRealPoolPlacement(options: {
  readonly hosts: ReadonlyArray<{
    readonly hostId: string;
    readonly kind: "remote" | "sandbox";
    readonly teamOwned: boolean;
  }>;
  readonly sessionHostId: string;
  readonly hasTeam: boolean;
  readonly pool?: "ready" | "offline";
  readonly readyComputers?: ReadonlyArray<string>;
  readonly deadComputers?: ReadonlyArray<string>;
}): SelectionAuthorityFixture {
  testState.useRealEpicPlacement = true;
  testState.poolActionsEnabled = true;
  testState.poolUser = userWith(
    userSubscription({
      totalPlanCredits: 100,
      consumedFromPlan: 0,
      bonusCredits: 0,
      consumedFromBonus: 0,
      bundleRemaining: 100,
    }),
    options.hasTeam ? [teamSubscription(100)] : [],
  );
  testState.poolCatalogue = readinessCatalogue({
    warm: 0,
    coldCreateMeasuredMs: 60_000,
  });
  testState.poolAttach.mockResolvedValue({ environmentId: "team-environment" });
  testState.poolOpenTransport.mockReturnValue({
    close: vi.fn(),
    closeWithReason: vi.fn(),
  });
  testState.taskSessionHostId = options.sessionHostId;
  useAuthStore.setState({
    profile: {
      userId: "fake-user",
      userName: "Test User",
      email: "test@example.invalid",
    },
  });
  const authority = mountTestSelectionAuthority({
    accountId: "fake-user",
    hosts: options.hosts.map((host) => ({ ...host, route: "relay" })),
    pool: options.pool ?? "ready",
    readyComputers: options.readyComputers,
  });
  if (options.pool !== "offline") authority.openPool();
  for (const hostId of options.deadComputers ?? []) {
    authority.goCold(hostId);
  }
  return authority;
}

function listedSandbox(
  hostId: string,
  id: string,
  state: "awake" | "stopped",
): HostScopeOption {
  return hostScopeOptionFixture({
    hostId,
    kind: "sandbox",
    isLocalMachine: false,
    connectable: state === "awake",
    sandbox: {
      state,
      registryState: state,
      frozen: false,
      teamOwned: false,
      ownerKind: "user",
      summary: sandboxSummaryFixture({ hostId, id, state }),
    },
  });
}

/** The host chosen for the task's next bot: the draft's own, else the task's pin. */
function newBotChoice(): string | undefined {
  return (
    useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
      ?.placedHost?.hostId ??
    useSurfaceHostSelectionStore.getState().selections[
      newBotSurfaceKey("epic-1")
    ]
  );
}

function pickTaskHost(hostId: string): void {
  const scope = workspaceControlsHostScope(
    testState.workspaceControlsElements.at(-1),
  );
  if (scope?.kind !== "selected")
    throw new Error("Task picker must own the selection");
  act(() => {
    void useStagedSandboxStore
      .getState()
      .pick(newConversationSurfaceKey("epic-1"), null, hostId);
    scope.onSelect(hostId);
  });
}

function deferSandboxLock(): PromiseWithResolvers<void> {
  const original = Object.getOwnPropertyDescriptor(navigator, "locks");
  const grant = Promise.withResolvers<void>();
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      request: (
        _name: string,
        _options: LockOptions,
        held: () => Promise<void>,
      ) => grant.promise.then(held),
    },
  });
  onTestFinished(() => {
    grant.resolve();
    if (original === undefined) Reflect.deleteProperty(navigator, "locks");
    else Object.defineProperty(navigator, "locks", original);
  });
  return grant;
}

async function handCloudDraft(): Promise<{
  readonly pending: PendingSandboxSend;
  readonly surfaceKey: string;
  readonly authority: SelectionAuthorityFixture;
}> {
  const other = "other-task-host";
  const authority = prepareRealPoolPlacement({
    hosts: [
      { hostId: other, kind: "remote", teamOwned: false },
      { hostId: "manual", kind: "sandbox", teamOwned: false },
    ],
    sessionHostId: other,
    deadComputers: [other],
    hasTeam: false,
  });
  authority.publishRegistry([]);
  const surfaceKey = newConversationSurfaceKey("epic-1");
  useSurfaceHostSelectionStore
    .getState()
    .setSelection(newBotSurfaceKey("epic-1"), other);
  const first = renderModalHost({ hostId: null });
  act(() => testState.installEditor?.());
  // The dead computer stays the draft's host and Send waits for it, so the
  // person starts the sandbox themselves.
  expect(readStagedSandbox(surfaceKey)).toBeNull();
  act(() =>
    useStagedSandboxStore.getState().stage(surfaceKey, STAGED_NEW_TARGET),
  );
  const send = screen.getByRole("button", { name: "Send" });
  expect(readStagedSandbox(surfaceKey)).toMatchObject({
    phase: "staged",
    clientRequestId: null,
    target: { kind: "new", configuration: { kind: "personal" } },
  });
  expect(testState.poolCreateSandbox).not.toHaveBeenCalled();
  expect(testState.poolAttach).not.toHaveBeenCalled();
  expect(send.matches(":disabled")).toBe(false);
  fireEvent.click(send);
  await waitFor(() =>
    expect(useNewConversationModalOpenStore.getState().request).toBeNull(),
  );
  expect(Object.keys(usePendingSandboxSendStore.getState().sends)).toHaveLength(
    1,
  );
  const [pending] = Object.values(usePendingSandboxSendStore.getState().sends);
  const pendingKey = pendingSendSurfaceKey(pending.id);
  expect(pending).toMatchObject({
    epicId: "epic-1",
    content: DIRTY_CONTENT,
  });
  expect(readStagedSandbox(pendingKey)).toMatchObject({
    clientRequestId: pending.id,
    sendTaken: true,
    target: { kind: "new", configuration: { kind: "personal" } },
  });
  expect(testState.createChat).not.toHaveBeenCalled();
  expect(readStagedSandbox(surfaceKey)).toBeNull();
  first.unmount();

  return { pending, surfaceKey, authority };
}

const CREATED_HOST = "created-box";
const CREATED_ID = "created-id";

/** `finished`: awake with its settings delivered, which is when it is an answer. */
function reportCreatedSandbox(
  authority: SelectionAuthorityFixture,
  id: string,
  finished: boolean,
): void {
  act(() => {
    useStagedSandboxStore.getState().report(pendingSendSurfaceKey(id), {
      createdHostId: CREATED_HOST,
      createdSandboxId: CREATED_ID,
      handedOffSandboxId: finished ? CREATED_ID : null,
    });
    authority.publishFleet(
      [
        ...authority.fleetComputers(),
        {
          hostId: CREATED_HOST,
          kind: "sandbox",
          teamOwned: false,
          route: "relay",
        },
      ],
      null,
    );
    authority.publishRegistry([]);
  });
}

function acceptedSandbox(
  hostId: string,
  sandboxId: string,
  environmentId: string | null,
): SandboxCreateFetchResult {
  return {
    kind: "ok",
    accepted: {
      sandboxId,
      hostId,
      sandbox: sandboxSummaryFixture({
        id: sandboxId,
        hostId,
        state: "creating",
        wakeBudgetMs: 60_000,
        environmentId,
      }),
    },
  };
}

function serveSandbox(
  authority: SelectionAuthorityFixture,
  hostId: string,
): void {
  act(() => {
    authority.publishFleet(
      [
        ...authority.fleetComputers(),
        { hostId, kind: "sandbox", teamOwned: false, route: "relay" },
      ],
      null,
    );
    authority.connectComputer(hostId);
    authority.succeedDial(hostId);
  });
}

function noticeText(): string {
  return screen.getByTestId("composer-host-notice").textContent;
}

function draftSurvived(): boolean {
  const patch =
    useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"];
  return patch?.content !== undefined && patch.content !== null;
}

beforeEach(installDraftStorageLock);

beforeEach(() => {
  poolHostBinding = null;
  testState.createChatClientHostIds.length = 0;
  useNewConversationModalOpenStore.getState().close();
  useNewConversationModalStore.getState().resetForTests();
  useNewConversationModalStore.getState().setContent("epic-1", DIRTY_CONTENT);
  useWorktreeIntentStagingStore.getState().clear(STAGING_KEY);
  testState.placement.current = {
    resolvedHostId: "host-a",
    client: {
      getActiveHostId: () => "host-a",
    },
    hostLabel: "Studio Mac",
    isPinned: false,
    namedHostDead: false,
  };
  testState.pinIsPinned.current = false;
  testState.pinSelection.current = null;
  testState.followsEffective.current = true;
  testState.ownerPending.current = false;
  testState.workspaceControlsElements = [];
  testState.chooseAnotherHost = null;
  testState.bodySnapshots = [];
  testState.latestSeedPins = [];
  testState.pastePathsReachTarget = null;
  localHost.id = null;
  testState.recordPlacement.mockClear();
  testState.handoffWriteSucceeds = true;
  testState.poolActionsEnabled = false;
  testState.poolEntry = null;
  testState.poolDirectoryListeners.clear();
  testState.poolEvents.length = 0;
  testState.poolUser = null;
  testState.poolCatalogue = null;
  testState.poolCreateSandbox.mockReset();
  testState.taskScope = null;
  testState.poolAttach.mockReset();
  testState.poolOpenTransport.mockReset();
  testState.placementInputs.length = 0;
  testState.realPlacementResults.length = 0;
  testState.overrideHostId = null;
  testState.taskSessionHostId = "host-session";
  testState.pickerHosts = [];
  useStagedSandboxStore.setState({ bySurface: {} });
  usePendingSandboxSendStore.setState({ sends: {} });
  testState.useRealEpicPlacement = false;
  useSurfaceHostSelectionStore
    .getState()
    .setSelection(newBotSurfaceKey("epic-1"), null);
  useAuthStore.setState({ profile: null, contextMetadata: null });
});

afterEach(() => {
  cleanup();
  for (const id of Object.keys(usePendingSandboxSendStore.getState().sends))
    endPendingSandboxSend(id);
  usePendingSandboxSendStore.setState({ sends: {} });
  useStagedSandboxStore.setState({ bySurface: {} });
  testState.createChatClientHostIds.length = 0;
  useSelectionAuthorityStore.getState().reset();
  useSurfaceHostSelectionStore
    .getState()
    .setSelection(newBotSurfaceKey("epic-1"), null);
  testState.createChat.mockClear();
  testState.createChat.mockResolvedValue({ initialTurnStarted: false });
  testState.onSubmitted.mockClear();
  testState.bodySubmit = null;
  testState.installEditor = null;
  testState.authored = () => undefined;
  testState.preparation.run.mockClear();
  testState.poolActionsEnabled = false;
  testState.poolEntry = null;
  testState.poolDirectoryListeners.clear();
  useAuthStore.setState({
    status: "signed-out",
    profile: null,
    contextMetadata: null,
  });
  useNewConversationModalStore.getState().resetForTests();
  useNewConversationModalOpenStore.getState().close();
  useAddHostDialogStore.getState().closeDialog();
  toastMocks.toastRepointedStagingReset.mockReset();
});

describe("new-conversation modal shares the composer's placement semantics", () => {
  it.each([
    {
      box: "a new bot's",
      parentId: null,
      chat: { kind: "new", botChatId: null },
    },
    {
      box: "a child's",
      parentId: "parent-chat",
      chat: { kind: "existing", chatId: "parent-chat" },
    },
  ])("lists the skills of its agent in $box box", ({ parentId, chat }) => {
    renderModalHost({ hostId: null, parentId });

    expect(testState.agentSkills).toEqual({ epicId: "epic-1", chat });
  });

  it("keeps the picked computer when it dies, stages no sandbox, holds Send, and frees it when the computer returns", async () => {
    const old = "last-computer";
    const key = newConversationSurfaceKey("epic-1");
    const authority = prepareRealPoolPlacement({
      hosts: [{ hostId: old, kind: "remote", teamOwned: false }],
      sessionHostId: POOL_HOST_ID,
      hasTeam: false,
      readyComputers: [old],
    });
    useSurfaceHostSelectionStore
      .getState()
      .setSelection(newBotSurfaceKey("epic-1"), old);
    authority.publishRegistry([old]);
    renderModalHost({ hostId: null });
    act(() => testState.installEditor?.());
    expect(testState.realPlacementResults.at(-1)?.resolvedHostId).toBe(old);
    act(() => {
      authority.goCold(old);
    });

    expect(readStagedSandbox(key)).toBeNull();
    expect(newBotChoice()).toBe(old);
    expect(
      screen.getByRole("button", { name: "Send" }).matches(":disabled"),
    ).toBe(true);

    act(() => {
      authority.connectComputer(old);
      authority.succeedDial(old);
    });
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Send" }).matches(":disabled"),
      ).toBe(false),
    );
    expect(newBotChoice()).toBe(old);
  });

  it.each([
    { draft: "with a typed message", typed: true, movesTo: "first" },
    { draft: "that is empty and has no pick", typed: false, movesTo: "second" },
  ])(
    "a computer that goes offline while another is ready: a draft $draft stays on $movesTo",
    ({ typed, movesTo }) => {
      const first = "first-computer";
      const second = "second-computer";
      const authority = prepareRealPoolPlacement({
        hosts: [
          { hostId: first, kind: "remote", teamOwned: false },
          { hostId: second, kind: "remote", teamOwned: false },
        ],
        sessionHostId: first,
        hasTeam: false,
        readyComputers: [first, second],
      });
      authority.publishRegistry([first, second]);
      if (typed) {
        useSurfaceHostSelectionStore
          .getState()
          .setSelection(newBotSurfaceKey("epic-1"), first);
        useNewConversationModalStore
          .getState()
          .setContent("epic-1", DIRTY_CONTENT);
      }
      renderModalHost({ hostId: null });
      expect(testState.realPlacementResults.at(-1)?.resolvedHostId).toBe(first);

      act(() => {
        authority.goCold(first);
      });

      expect(testState.realPlacementResults.at(-1)?.resolvedHostId).toBe(
        movesTo === "first" ? first : second,
      );
    },
  );

  it("holds Send while this computer's owner is still being read, and frees it once read", () => {
    testState.poolActionsEnabled = true;
    const view = renderModal();
    act(() => testState.installEditor?.());
    const send = () => screen.getByRole("button", { name: "Send" });
    expect(send().matches(":disabled")).toBe(false);

    testState.ownerPending.current = true;
    view.rerender(<Harness />);
    expect(send().matches(":disabled")).toBe(true);

    testState.ownerPending.current = false;
    view.rerender(<Harness />);
    expect(send().matches(":disabled")).toBe(false);
  });

  it("selects an awake sandbox when no computer is online, stages no New sandbox and leaves the landing pin", () => {
    const box = "awake-sandbox";
    const landing = composerSurfaceKey(null);
    const key = newConversationSurfaceKey("epic-1");
    const authority = prepareRealPoolPlacement({
      hosts: [
        { hostId: box, kind: "sandbox", teamOwned: false },
        { hostId: "landing", kind: "remote", teamOwned: false },
      ],
      sessionHostId: POOL_HOST_ID,
      hasTeam: false,
    });
    authority.publishRegistry([]);
    testState.pickerHosts = [listedSandbox(box, "awake-id", "awake")];
    const pins = useSurfaceHostSelectionStore.getState();
    pins.setSelection(landing, "landing");
    try {
      renderModalHost({ hostId: null });
      expect(
        workspaceControlsHostScope(testState.workspaceControlsElements.at(-1)),
      ).toMatchObject({ kind: "selected", hostId: box });
      expect(readStagedSandbox(key)).toBeNull();
      expect(useSurfaceHostSelectionStore.getState().selections[landing]).toBe(
        "landing",
      );
      expect(testState.realPlacementResults.at(-1)?.resolvedHostId).toBe(box);
      expect(
        screen.getByRole("button", { name: "Send" }).matches(":disabled"),
      ).toBe(false);
    } finally {
      pins.setSelection(landing, null);
    }
  });

  it.each([
    { how: "picked by hand", picked: true },
    { how: "held for the typed message", picked: false },
  ])(
    "stages a sandbox $how that falls asleep as that same sandbox, not a new one",
    ({ picked }) => {
      const box = "only-sandbox";
      const key = newConversationSurfaceKey("epic-1");
      const authority = prepareRealPoolPlacement({
        hosts: [{ hostId: box, kind: "sandbox", teamOwned: false }],
        sessionHostId: POOL_HOST_ID,
        hasTeam: false,
        readyComputers: [box],
      });
      authority.publishRegistry([box]);
      testState.pickerHosts = [listedSandbox(box, "box-id", "awake")];
      useNewConversationModalStore
        .getState()
        .setContent("epic-1", DIRTY_CONTENT);
      const view = renderModalHost({ hostId: null });
      act(() => testState.installEditor?.());
      if (picked) pickTaskHost(box);
      expect(newBotChoice()).toBe(box);
      expect(readStagedSandbox(key)).toBeNull();

      testState.pickerHosts = [listedSandbox(box, "box-id", "stopped")];
      act(() => {
        authority.goCold(box);
      });
      view.rerender(<ModalHostHarness />);

      expect(newBotChoice()).toBe(box);
      expect(readStagedSandbox(key)?.target).toMatchObject({
        kind: "existing",
        hostId: box,
      });
    },
  );

  it("leaves a sleeping sandbox for the computer when another host is chosen", () => {
    const box = "sleeping-sandbox";
    const laptop = "my-computer";
    const key = newConversationSurfaceKey("epic-1");
    const authority = prepareRealPoolPlacement({
      hosts: [
        { hostId: box, kind: "sandbox", teamOwned: false },
        { hostId: laptop, kind: "remote", teamOwned: false },
      ],
      sessionHostId: POOL_HOST_ID,
      hasTeam: false,
      readyComputers: [box, laptop],
    });
    authority.publishRegistry([box, laptop]);
    const computer = hostScopeOptionFixture({ hostId: laptop });
    testState.pickerHosts = [listedSandbox(box, "box-id", "awake"), computer];
    useNewConversationModalStore.getState().setContent("epic-1", DIRTY_CONTENT);
    const view = renderModalHost({ hostId: null });
    act(() => testState.installEditor?.());
    pickTaskHost(box);
    testState.pickerHosts = [listedSandbox(box, "box-id", "stopped"), computer];
    act(() => {
      authority.goCold(box);
    });
    view.rerender(<ModalHostHarness />);
    expect(readStagedSandbox(key)?.target).toMatchObject({ hostId: box });

    act(() => testState.chooseAnotherHost?.());

    expect(readStagedSandbox(key)).toBeNull();
    expect(testState.realPlacementResults.at(-1)?.resolvedHostId).toBe(laptop);
  });

  it("blocks a second New sandbox by button or shortcut while the first create is unlisted", async () => {
    const { pending, surfaceKey, authority } = await handCloudDraft();
    const reopened = renderModalHost({ hostId: null });
    expect(readStagedSandbox(surfaceKey)).toBeNull();
    act(() => {
      testState.installEditor?.();
      useNewConversationModalStore
        .getState()
        .setContent("epic-1", DIRTY_CONTENT);
    });
    const earlySend = screen.getByRole("button", { name: "Send" });
    expect(earlySend.matches(":disabled")).toBe(true);
    fireEvent.click(earlySend);
    // The keyboard shortcut reaches the submit handler even while disabled.
    act(() => {
      testState.bodySubmit?.();
    });
    expect(readStagedSandbox(surfaceKey)).toBeNull();
    expect(Object.keys(usePendingSandboxSendStore.getState().sends)).toEqual([
      pending.id,
    ]);
    expect(
      Object.values(useStagedSandboxStore.getState().bySurface).flatMap(
        (stage) =>
          stage?.target.kind === "new" ? [stage.clientRequestId] : [],
      ),
    ).toEqual([pending.id]);
    expect(draftSurvived()).toBe(true);
    reportCreatedSandbox(authority, pending.id, false);
    testState.pickerHosts = [listedSandbox(CREATED_HOST, CREATED_ID, "awake")];
    reopened.rerender(<ModalHostHarness />);
    expect(newBotChoice()).toBeUndefined();
    expect(readStagedSandbox(surfaceKey)).toBeNull();
    pickTaskHost(CREATED_HOST);
    expect(
      screen.getByRole("button", { name: "Send" }).matches(":disabled"),
    ).toBe(false);
  });

  it("keeps a manual pick that went cold before the created row appeared", async () => {
    const { pending, authority } = await handCloudDraft();
    const manual = listedSandbox("manual", "manual-id", "awake");
    testState.pickerHosts = [manual];
    const view = renderModalHost({ hostId: null });
    pickTaskHost("manual");
    expect(testState.realPlacementResults.at(-1)?.resolvedHostId).toBe(
      "manual",
    );
    act(() => {
      authority.goCold("manual");
    });
    expect(newBotChoice()).toBe("manual");
    expect(testState.realPlacementResults.at(-1)?.resolvedHostId).toBe(
      "manual",
    );
    reportCreatedSandbox(authority, pending.id, false);
    testState.pickerHosts = [
      manual,
      listedSandbox(CREATED_HOST, CREATED_ID, "awake"),
    ];
    view.rerender(<ModalHostHarness />);
    expect(newBotChoice()).toBe("manual");
  });

  it("drops a pick made in an empty dialog when the dialog closes, and the rule answers again", async () => {
    const { authority } = await handCloudDraft();
    const manual = listedSandbox("manual", "manual-id", "awake");
    testState.pickerHosts = [manual];
    const view = renderModalHost({ hostId: null });
    pickTaskHost("manual");
    act(() => {
      authority.goCold("manual");
    });
    expect(newBotChoice()).toBe("manual");

    view.unmount();
    renderModalHost({ hostId: null });

    expect(newBotChoice()).toBeUndefined();
  });

  it.each([
    "untouched",
    "manual pick",
    "lock grant",
    "account return",
    "tab reopen",
  ] as const)(
    "follows the exact listed sandbox after the real task handoff and %s",
    async (scenario) => {
      const lock = scenario === "lock grant" ? deferSandboxLock() : null;
      const { pending, surfaceKey, authority } = await handCloudDraft();
      const pendingKey = pendingSendSurfaceKey(pending.id);
      let reopened = renderModalHost({ hostId: null });
      expect(readStagedSandbox(surfaceKey)).toBeNull();
      if (lock !== null) {
        const target = readStagedSandbox(pendingKey)?.target;
        act(() => lock.resolve());
        await waitFor(() =>
          expect(ownsPendingSandboxSendExclusively(pending.id)).toBe(true),
        );
        const rehydrated = readStagedSandbox(pendingKey)?.target;
        expect(rehydrated).toEqual(target);
        expect(rehydrated).not.toBe(target);
      }
      if (scenario === "account return") {
        reopened.unmount();
        const { profile } = useAuthStore.getState();
        useAuthStore.setState({ profile: null });
        useStagedSandboxStore.getState().clearAll();
        usePendingSandboxSendStore.getState().clearDelivered();
        useAuthStore.setState({ profile });
        reopened = renderModalHost({ hostId: null });
      }
      const manual = listedSandbox("manual", "manual-id", "awake");
      testState.pickerHosts = [
        manual,
        listedSandbox(CREATED_HOST, "wrong", "awake"),
        listedSandbox("wrong", CREATED_ID, "awake"),
      ];
      if (scenario === "tab reopen") reopened.unmount();
      reportCreatedSandbox(authority, pending.id, true);
      if (scenario === "tab reopen")
        reopened = renderModalHost({ hostId: null });
      expect(readStagedSandbox(surfaceKey)).toBeNull();
      const selected = () => newBotChoice();
      expect(selected()).toBeUndefined();
      if (scenario === "manual pick") pickTaskHost("manual");
      const rows = [manual, listedSandbox(CREATED_HOST, CREATED_ID, "awake")];
      testState.pickerHosts = rows;
      reopened.rerender(<ModalHostHarness />);
      const expectedHost = scenario === "manual pick" ? "manual" : CREATED_HOST;
      expect(selected()).toBe(expectedHost);
      expect(testState.realPlacementResults.at(-1)?.resolvedHostId).toBe(
        expectedHost,
      );
      expect(readStagedSandbox(surfaceKey)).toBeNull();
      if (scenario === "untouched") {
        pickTaskHost("manual");
        testState.pickerHosts = [manual];
        reopened.rerender(<ModalHostHarness />);
        testState.pickerHosts = rows;
        reopened.rerender(<ModalHostHarness />);
        expect(selected()).toBe("manual");
      }
      expect(readStagedSandbox(pendingKey)).toMatchObject({
        sendTaken: true,
        clientRequestId: pending.id,
        createdHostId: CREATED_HOST,
        createdSandboxId: CREATED_ID,
      });
    },
  );

  it.each([
    "failed",
    "delivered",
    "withdrawn",
    "other user",
    "other task",
  ] as const)(
    "releases the default and ignores the exact row for a %s send",
    async (scenario) => {
      const { pending, surfaceKey, authority } = await handCloudDraft();
      const reopened = renderModalHost({ hostId: null });
      reportCreatedSandbox(authority, pending.id, false);
      expect(readStagedSandbox(surfaceKey)).toBeNull();
      act(() => {
        if (scenario === "failed") {
          useStagedSandboxStore
            .getState()
            .report(pendingSendSurfaceKey(pending.id), {
              failure: { kind: "failed", code: "gone", step: "booting" },
            });
          return;
        }
        const changes: Record<
          Exclude<typeof scenario, "failed">,
          Partial<PendingSandboxSend>
        > = {
          delivered: {
            delivery: {
              chatId: "chat-1",
              hostId: CREATED_HOST,
              sandboxId: CREATED_ID,
              readySeconds: 1,
            },
          },
          withdrawn: { returnRequested: { saveInDrafts: true } },
          "other user": { userId: "different-account" },
          "other task": { epicId: "different-task" },
        };
        usePendingSandboxSendStore.setState({
          sends: { [pending.id]: { ...pending, ...changes[scenario] } },
        });
      });
      testState.pickerHosts = [
        listedSandbox(CREATED_HOST, CREATED_ID, "awake"),
      ];
      reopened.rerender(<ModalHostHarness />);
      expect(newBotChoice()).toBeUndefined();
      expect(readStagedSandbox(surfaceKey)).toMatchObject({
        target: { kind: "new" },
        clientRequestId: null,
        sendTaken: false,
      });
    },
  );

  it("uses real Epic placement for Team Start and sends through the ready sandbox requester", async () => {
    testState.taskScope = { kind: "known", teamId: "team-1" };
    const namedHostId = "computer-row";
    const teamHostId = "team-sandbox";
    const authority = prepareRealPoolPlacement({
      hosts: [{ hostId: namedHostId, kind: "remote", teamOwned: false }],
      sessionHostId: POOL_HOST_ID,
      hasTeam: true,
      deadComputers: [namedHostId],
    });
    expect(authority.snapshot().servingPeer).toEqual({ kind: "pool" });
    expect(readPoolComputerUnavailable(namedHostId)).toBe(true);
    testState.poolAttach.mockImplementation(() => {
      testState.poolEvents.push("attach");
      return Promise.resolve({ environmentId: "team-environment" });
    });
    testState.poolCreateSandbox.mockImplementation((input) => {
      testState.poolEvents.push("create");
      expect(input.environmentId).toBe("team-environment");
      return Promise.resolve(
        acceptedSandbox(teamHostId, "sandbox-team", "team-environment"),
      );
    });

    const view = renderModalHost({ hostId: namedHostId });
    expect(useNewConversationModalOpenStore.getState().request).toMatchObject({
      parentId: null,
      hostId: namedHostId,
    });
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Host: none selected" }),
      { button: 0 },
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: /New acme sandbox/i }),
    );

    await waitFor(() =>
      expect(testState.poolEvents).toEqual(["attach", "create"]),
    );
    expect(useNewConversationModalOpenStore.getState().request).toMatchObject({
      parentId: null,
      hostId: null,
    });
    expect(testState.poolCreateSandbox).toHaveBeenCalledTimes(1);

    act(() => {
      testState.poolEntry = sandboxHostEntry(teamHostId, {
        id: "team-1",
        name: "Acme",
      });
      for (const listener of testState.poolDirectoryListeners) listener();
    });
    await waitFor(() =>
      expect(testState.poolOpenTransport).toHaveBeenCalledExactlyOnceWith(
        teamHostId,
      ),
    );
    act(() => {
      authority.publishFleet(
        [
          ...authority.fleetComputers(),
          {
            hostId: teamHostId,
            kind: "sandbox",
            teamOwned: true,
            route: "relay",
          },
        ],
        null,
      );
      authority.connectComputer(teamHostId);
      authority.succeedDial(teamHostId);
    });
    await waitFor(() =>
      expect(
        authority
          .snapshot()
          .leases.some(
            (lease) => lease.hostId === teamHostId && lease.status === "ready",
          ),
      ).toBe(true),
    );
    await screen.findByRole("button", { name: "Send" });
    await waitFor(() => expect(newBotChoice()).toBe(teamHostId));
    expect(
      screen.queryByRole("button", { name: "Start a sandbox" }),
    ).toBeNull();

    act(() => testState.installEditor?.());
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(testState.createChat).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ hostId: teamHostId }),
      ),
    );
    expect(testState.createChatClientHostIds).toEqual([teamHostId]);
    expect(testState.createChat.mock.calls[0]?.[0].initialMessage).toEqual(
      expect.objectContaining({ content: DIRTY_CONTENT }),
    );
    // The accepted bot answers the next one: the draft and the pin are spent.
    expect(newBotChoice()).toBeUndefined();
    view.unmount();
  });

  it("rehydrates text and workspace under the pool and keeps both on computer return", async () => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-1", username: "user-1" },
      profile: {
        userId: "user-1",
        userName: "user-1",
        email: "user-1@example.test",
      },
    });
    const folder: WorkspaceFolderInfo = {
      path: "/repo",
      name: "repo",
      repoIdentifier: null,
      hostId: "host-a",
    };
    useNewConversationModalStore.getState().setContent("epic-1", DIRTY_CONTENT);
    useNewConversationModalStore
      .getState()
      .addResolvedFolders("epic-1", emptyLandingDraftWorkspaceSnapshot(), [
        folder,
      ]);
    const persistedBytes = window.localStorage.getItem(
      NEW_CHAT_DRAFT_STORAGE_KEY,
    );
    if (persistedBytes === null)
      throw new Error("new-chat draft was not persisted");

    const authority = mountTestSelectionAuthority({
      hosts: [
        { hostId: "host-a", kind: "remote", teamOwned: false, route: "relay" },
      ],
      readyComputers: ["host-a"],
    });
    authority.goCold("host-a");

    testState.taskSessionHostId = POOL_HOST_ID;
    const view = renderModal();
    expect(testState.bodySnapshots.at(-1)?.initialContent).toEqual(
      DIRTY_CONTENT,
    );

    useNewConversationModalStore.setState({ draftPatchesByEpicId: {} });
    window.localStorage.setItem(NEW_CHAT_DRAFT_STORAGE_KEY, persistedBytes);
    vi.resetModules();
    const { useAuthStore: freshAuthStore } =
      await import("@/stores/auth/auth-store");
    freshAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-1", username: "user-1" },
      profile: {
        userId: "user-1",
        userName: "user-1",
        email: "user-1@example.test",
      },
    });
    const freshNewChatStoreModule =
      await import("@/stores/epics/new-conversation-modal-store");
    expect(freshNewChatStoreModule.useNewConversationModalStore).not.toBe(
      useNewConversationModalStore,
    );
    const freshRestored =
      freshNewChatStoreModule.useNewConversationModalStore.getState()
        .draftPatchesByEpicId["epic-1"];
    if (freshRestored === undefined)
      throw new Error("new-chat draft did not reload into a fresh store");
    expect(freshRestored.content).toEqual(DIRTY_CONTENT);
    expect(freshRestored.workspace?.folders).toEqual(["/repo"]);

    await act(async () => {
      await useNewConversationModalStore.persist.rehydrate();
    });
    expect(testState.bodySnapshots.at(-1)?.initialContent).toEqual(
      DIRTY_CONTENT,
    );

    const restored =
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"];
    if (restored === undefined)
      throw new Error("new-chat draft did not reload");
    expect(restored.content).toEqual(DIRTY_CONTENT);
    expect(restored.workspace?.folders).toEqual(["/repo"]);

    act(() => {
      authority.connectComputer("host-a");
      authority.finishReturnDamping();
    });
    act(() => view.rerender(<Harness />));

    expect(
      screen.queryByRole("button", { name: "Connect a computer" }),
    ).toBeNull();
    expect(testState.bodySnapshots.at(-1)).toEqual({
      initialContent: DIRTY_CONTENT,
    });
    expect(
      workspaceControlsSeed(testState.workspaceControlsElements.at(-1)),
    ).toEqual(restored.workspace);
  });

  it("holds no host and does not loop while a named host is missing from a complete fleet, and takes it once the fleet lists it", async () => {
    const present = "present-computer";
    const named = "named-computer";
    const authority = prepareRealPoolPlacement({
      hosts: [{ hostId: present, kind: "remote", teamOwned: false }],
      sessionHostId: present,
      hasTeam: false,
      readyComputers: [present],
    });
    act(() => {
      authority.publishRegistry([present]);
    });
    useNewConversationModalStore.getState().setContent("epic-1", DIRTY_CONTENT);

    const view = renderModalHost({ hostId: named });
    await waitFor(() =>
      expect(testState.realPlacementResults.length).toBeGreaterThan(0),
    );
    expect(newBotChoice()).toBeUndefined();

    act(() => {
      authority.publishFleet(
        [
          { hostId: present, kind: "remote", teamOwned: false, route: "relay" },
          { hostId: named, kind: "remote", teamOwned: false, route: "relay" },
        ],
        null,
      );
      authority.publishRegistry([present, named]);
    });
    await waitFor(() => expect(newBotChoice()).toBe(named));
    view.unmount();
  });

  it("restores the named modal box when its computer becomes ready before a press", async () => {
    const namedHostId = "computer-row";
    const authority = prepareRealPoolPlacement({
      hosts: [{ hostId: namedHostId, kind: "remote", teamOwned: false }],
      sessionHostId: POOL_HOST_ID,
      hasTeam: false,
      deadComputers: [namedHostId],
    });

    const view = renderModalHost({ hostId: namedHostId });
    expect(readPoolComputerUnavailable(namedHostId)).toBe(true);
    act(() => {
      authority.connectComputer(namedHostId);
      authority.succeedDial(namedHostId);
    });
    await waitFor(() =>
      expect(readPoolComputerUnavailable(namedHostId)).toBe(false),
    );
    expect(testState.realPlacementResults.at(-1)).toMatchObject({
      resolvedHostId: namedHostId,
      namedHostDead: false,
      hasClient: true,
    });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Send" })).toBeTruthy(),
    );
    expect(
      screen.queryByRole("button", { name: "Start a sandbox" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Connect a computer" }),
    ).toBeNull();
    expect(useNewConversationModalOpenStore.getState().request).toMatchObject({
      hostId: namedHostId,
      parentId: null,
    });
    // A host the caller named is the person's choice for the draft in it.
    expect(newBotChoice()).toBe(namedHostId);
    expect(testState.bodySnapshots.at(-1)?.initialContent).toEqual(
      DIRTY_CONTENT,
    );
    expect(testState.createChat).not.toHaveBeenCalled();
    view.unmount();
  });

  it.each(["submit", "new parent"] as const)(
    "keeps the later %s when a named Personal start finishes",
    async (intervening) => {
      const defaultHostId = "task-computer";
      const previous = "previous-computer";
      const box = "personal-sandbox";
      const authority = prepareRealPoolPlacement({
        hosts: [
          { hostId: previous, kind: "remote", teamOwned: false },
          { hostId: "fallback", kind: "remote", teamOwned: false },
        ],
        sessionHostId: defaultHostId,
        hasTeam: false,
        readyComputers: [previous],
        deadComputers: [previous],
      });
      const closed = vi.fn();
      testState.poolOpenTransport.mockReturnValue({
        close: closed,
        closeWithReason: vi.fn(),
      });
      testState.poolCreateSandbox.mockImplementation(() => {
        testState.poolEntry = sandboxHostEntry(box, null);
        return Promise.resolve(acceptedSandbox(box, "sandbox-personal", null));
      });
      renderModalHost({ hostId: defaultHostId });
      fireEvent.click(screen.getByRole("button", { name: "Start a sandbox" }));
      await waitFor(() =>
        expect(testState.poolOpenTransport).toHaveBeenCalledExactlyOnceWith(
          box,
        ),
      );
      expect(useNewConversationModalOpenStore.getState().request).toMatchObject(
        { parentId: null, hostId: null },
      );
      if (intervening === "submit") {
        testState.pickerHosts = [
          hostScopeOptionFixture({
            hostId: defaultHostId,
            kind: "personal",
            isLocalMachine: false,
          }),
        ];
        act(() => {
          authority.publishFleet(
            [
              ...authority.fleetComputers(),
              {
                hostId: defaultHostId,
                kind: "remote",
                teamOwned: false,
                route: "relay",
              },
            ],
            null,
          );
          authority.connectComputer(defaultHostId);
          authority.succeedDial(defaultHostId);
        });
        expect(authority.snapshot().servingPeer?.kind).toBe("pool");
        expect(authority.snapshot().effectiveHostId).not.toBe(defaultHostId);
        expect(authority.snapshot().leases).toContainEqual(
          expect.objectContaining({ hostId: defaultHostId, status: "ready" }),
        );
        expect(testState.realPlacementResults.at(-1)).toMatchObject({
          resolvedHostId: defaultHostId,
          resolvedFrom: "computer",
          pinSelection: null,
        });
        act(() => testState.installEditor?.());
        fireEvent.click(screen.getByRole("button", { name: "Send" }));
        await waitFor(() =>
          expect(testState.createChat).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ hostId: defaultHostId }),
          ),
        );
        expect(testState.createChatClientHostIds).toEqual([defaultHostId]);
        expect(authority.snapshot().servingPeer?.kind).toBe("pool");
      } else {
        act(() =>
          useNewConversationModalOpenStore.getState().open({
            epicId: "epic-1",
            tabId: "tab-1",
            placement: null,
            parentId: "parent-chat",
            hostId: null,
          }),
        );
      }
      expect(closed).not.toHaveBeenCalled();
      serveSandbox(authority, box);
      await waitFor(() => expect(closed).toHaveBeenCalledOnce());
      expect(testState.poolCreateSandbox).toHaveBeenCalledOnce();
      // The sandbox the press started takes neither the bot sent meanwhile nor
      // the later request.
      expect(newBotChoice()).toBeUndefined();
      if (intervening === "new parent") {
        expect(
          useNewConversationModalOpenStore.getState().request,
        ).toMatchObject({ parentId: "parent-chat", hostId: null });
      }
    },
  );

  it("releases a cold named modal synchronously and pins the ready personal sandbox with its quoted draft", async () => {
    const namedHostId = "computer-row";
    const sandboxHostId = "personal-sandbox";
    const authority = prepareRealPoolPlacement({
      hosts: [{ hostId: namedHostId, kind: "remote", teamOwned: false }],
      sessionHostId: POOL_HOST_ID,
      hasTeam: false,
      deadComputers: [namedHostId],
    });
    testState.poolCreateSandbox.mockImplementation(() => {
      testState.poolEntry = sandboxHostEntry(sandboxHostId, null);
      return Promise.resolve({
        kind: "ok",
        accepted: {
          sandboxId: "sandbox-personal",
          hostId: sandboxHostId,
          sandbox: sandboxSummaryFixture({
            id: "sandbox-personal",
            hostId: sandboxHostId,
            state: "creating",
            wakeBudgetMs: 60_000,
            environmentId: null,
          }),
        },
      });
    });
    const folder: WorkspaceFolderInfo = {
      path: "/parent-project",
      name: "parent-project",
      repoIdentifier: null,
      hostId: namedHostId,
    };
    useNewConversationModalStore
      .getState()
      .addResolvedFolders("epic-1", emptyLandingDraftWorkspaceSnapshot(), [
        folder,
      ]);
    appendTerminalQuoteToNewConversationDraft({
      epicId: "epic-1",
      terminalId: "terminal-1",
      terminalTitle: "Test shell",
      terminalCwd: "/repo",
      text: "quoted output\nwith indentation",
    });
    const quotedContent =
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
        ?.content;
    if (quotedContent === undefined || quotedContent === null) {
      throw new Error("terminal quote was not added to the modal draft");
    }
    const restoredPatch =
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"];
    if (restoredPatch === undefined || restoredPatch.workspace === null) {
      throw new Error("new-chat folder was not kept in the modal draft");
    }

    const view = renderModalHost({ hostId: namedHostId });
    expect(
      screen.getByRole("button", { name: "Start a sandbox" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Connect a computer" }),
    ).toBeTruthy();
    expect(testState.bodySnapshots).toHaveLength(0);
    expect(useNewConversationModalOpenStore.getState().request).toEqual({
      epicId: "epic-1",
      tabId: "tab-1",
      placement: null,
      parentId: null,
      hostId: namedHostId,
    });

    fireEvent.click(screen.getByRole("button", { name: "Start a sandbox" }));
    expect(useNewConversationModalOpenStore.getState().request).toEqual({
      epicId: "epic-1",
      tabId: "tab-1",
      placement: null,
      parentId: null,
      hostId: null,
    });
    await waitFor(() =>
      expect(testState.poolCreateSandbox).toHaveBeenCalledTimes(1),
    );
    expect(testState.poolCreateSandbox.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ createdByHostId: null, createdByTaskId: null }),
    );
    await waitFor(() =>
      expect(testState.poolOpenTransport).toHaveBeenCalledExactlyOnceWith(
        sandboxHostId,
      ),
    );
    serveSandbox(authority, sandboxHostId);
    await waitFor(() => expect(newBotChoice()).toBe(sandboxHostId));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Send" })).toBeTruthy(),
    );
    expect(
      screen.queryByRole("button", { name: "Start a sandbox" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Connect a computer" }),
    ).toBeNull();
    expect(testState.bodySnapshots.at(-1)).toEqual({
      initialContent: quotedContent,
    });
    expect(restoredPatch.workspace.folders).toEqual([folder.path]);
    expect(
      workspaceControlsSeed(testState.workspaceControlsElements.at(-1)),
    ).toEqual(restoredPatch.workspace);
    expect(testState.createChat).not.toHaveBeenCalled();
    view.unmount();
  });

  it("offers Start once at the first authored edit of the pool's New sandbox, and starts the staged runner from it", async () => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "fake-user", username: "fake-user" },
    });
    useNewConversationModalStore.getState().setContent("epic-1", DIRTY_CONTENT);
    const authority = prepareRealPoolPlacement({
      hosts: [],
      sessionHostId: POOL_HOST_ID,
      hasTeam: false,
    });
    authority.publishRegistry([]);
    const key = newConversationSurfaceKey("epic-1");
    renderModalHost({ hostId: null });
    expect(readStagedSandbox(key)?.target.kind).toBe("new");
    expect(testState.bodySnapshots.at(-1)?.initialContent).toEqual(
      DIRTY_CONTENT,
    );
    expect(screen.queryByRole("button", { name: "Start once" })).toBeNull();
    expect(testState.preparation.run).not.toHaveBeenCalled();

    act(() => testState.authored());
    fireEvent.click(screen.getByRole("button", { name: "Start once" }));

    await waitFor(() =>
      expect(testState.preparation.run).toHaveBeenCalledExactlyOnceWith(false),
    );
    expect(testState.createChat).not.toHaveBeenCalled();
    expect(readStagedSandbox(key)).toMatchObject({
      ownerId: "tab-1",
      sendTaken: false,
      openTerminal: false,
    });
  });

  it("names Acme credits on a New bot draft staged for a team sandbox", async () => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "fake-user", username: "fake-user" },
    });
    useNewConversationModalStore.getState().setContent("epic-1", DIRTY_CONTENT);
    const authority = prepareRealPoolPlacement({
      hosts: [],
      sessionHostId: POOL_HOST_ID,
      hasTeam: true,
    });
    authority.publishRegistry([]);
    const key = newConversationSurfaceKey("epic-1");
    renderModalHost({ hostId: null });
    act(() =>
      useStagedSandboxStore.getState().stage(key, {
        ...STAGED_NEW_TARGET,
        configuration: { kind: "team", teamId: "team-1", teamName: "Acme" },
      }),
    );

    expect(readStagedSandbox(key)?.target).toMatchObject({
      kind: "new",
      configuration: { kind: "team", teamName: "Acme" },
    });
    expect(testState.bodySnapshots.at(-1)?.initialContent).toEqual(
      DIRTY_CONTENT,
    );

    act(() => testState.authored());
    const offer = screen.getByRole("button", { name: "Start once" });
    expect(offer.parentElement?.textContent).toMatch(/acme/i);
    expect(offer.parentElement?.textContent).toMatch(/credits/i);
    fireEvent.click(offer);
    await waitFor(() =>
      expect(testState.preparation.run).toHaveBeenCalledExactlyOnceWith(false),
    );
    expect(testState.poolAttach).not.toHaveBeenCalled();
    expect(testState.poolCreateSandbox).not.toHaveBeenCalled();
  });

  it.each([
    { frozen: false, why: "asleep" },
    { frozen: true, why: "frozen" },
  ])(
    "suggests a New sandbox and wakes nothing when the only sandbox is $why",
    ({ frozen }) => {
      const sandboxHostId = "task-sandbox";
      const authority = prepareRealPoolPlacement({
        hosts: [{ hostId: sandboxHostId, kind: "sandbox", teamOwned: false }],
        sessionHostId: POOL_HOST_ID,
        hasTeam: false,
        deadComputers: [sandboxHostId],
      });
      authority.publishRegistry([]);
      const resting = listedSandbox(sandboxHostId, "task-id", "stopped");
      testState.pickerHosts = [
        hostScopeOptionFixture({
          ...resting,
          sandbox: resting.sandbox && { ...resting.sandbox, frozen },
        }),
      ];

      renderModalHost({ hostId: null });

      expect(
        screen.queryByRole("button", { name: "Start a sandbox" }),
      ).toBeNull();
      expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
      expect(
        readStagedSandbox(newConversationSurfaceKey("epic-1"))?.target,
      ).toMatchObject({ kind: "new", configuration: { kind: "personal" } });
      expect(testState.realPlacementResults.at(-1)?.resolvedHostId).toBeNull();
    },
  );

  it("releases a named modal before opening the usual computer chooser", () => {
    const namedHostId = "computer-row";
    prepareRealPoolPlacement({
      hosts: [{ hostId: namedHostId, kind: "remote", teamOwned: false }],
      sessionHostId: POOL_HOST_ID,
      hasTeam: false,
      deadComputers: [namedHostId],
    });

    renderModalHost({ hostId: namedHostId });
    expect(readPoolComputerUnavailable(namedHostId)).toBe(true);
    expect(testState.realPlacementResults.at(-1)).toMatchObject({
      resolvedHostId: namedHostId,
      namedHostDead: true,
      hasClient: true,
    });
    fireEvent.click(screen.getByRole("button", { name: "Connect a computer" }));

    expect(useNewConversationModalOpenStore.getState().request).toEqual({
      epicId: "epic-1",
      tabId: "tab-1",
      placement: null,
      parentId: null,
      hostId: null,
    });
    expect(useAddHostDialogStore.getState()).toMatchObject({ open: true });
    expect(testState.poolCreateSandbox).not.toHaveBeenCalled();
    expect(draftSurvived()).toBe(true);
    expect(testState.realPlacementResults.at(-1)).toMatchObject({
      resolvedHostId: null,
      namedHostDead: false,
      hasClient: false,
    });
    expect(newBotChoice()).toBeUndefined();
  });

  it("keeps the fixed-host refusal from the press until the next Send", async () => {
    const namedHostId = "computer-row";
    prepareRealPoolPlacement({
      hosts: [{ hostId: namedHostId, kind: "remote", teamOwned: false }],
      sessionHostId: POOL_HOST_ID,
      hasTeam: false,
      deadComputers: [namedHostId],
    });

    testState.poolEntry = listedComputerEntry(
      namedHostId,
      "Studio Mac",
      "connectable",
    );
    renderModalHost({ hostId: namedHostId, requiresNamedHost: true });
    expect(useNewConversationModalOpenStore.getState().request).toMatchObject({
      parentId: null,
      hostId: namedHostId,
    });
    expect(readPoolComputerUnavailable(namedHostId)).toBe(true);
    expect(testState.realPlacementResults.at(-1)).toMatchObject({
      resolvedHostId: namedHostId,
      namedHostDead: true,
      hasClient: true,
    });
    expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Start a sandbox" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Connect a computer" }),
    ).toBeNull();
    act(() => testState.installEditor?.());
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    const refused = `Message not sent. Can't reach "Studio Mac". It may be asleep, or this network may be blocking the connection. Start this from another device, or try again once it's back.`;
    await waitFor(() => expect(noticeText()).toBe(refused));
    act(() => {
      testState.poolEntry = listedComputerEntry(
        namedHostId,
        "Studio Mac",
        "offline",
      );
      for (const listener of testState.poolDirectoryListeners) listener();
    });
    expect(noticeText()).toBe(refused);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(noticeText()).toBe(
        "Studio Mac is offline. Start this from another device, or try again once it's back.",
      ),
    );
    expect(testState.createChat).not.toHaveBeenCalled();
    expect(useNewConversationModalOpenStore.getState().request).toMatchObject({
      hostId: namedHostId,
      requiresNamedHost: true,
    });
  });

  it("keeps the fixed-host composer and its offline refusal when a computer serves the app", async () => {
    const namedHostId = "computer-row";
    const servingHostId = "serving-computer";
    const authority = prepareRealPoolPlacement({
      hosts: [
        { hostId: namedHostId, kind: "remote", teamOwned: false },
        { hostId: servingHostId, kind: "remote", teamOwned: false },
      ],
      sessionHostId: servingHostId,
      hasTeam: false,
      pool: "offline",
      readyComputers: [servingHostId],
      deadComputers: [namedHostId],
    });
    expect(authority.snapshot().servingPeer).toEqual({
      kind: "computer",
      hostId: servingHostId,
    });
    expect(readPoolComputerUnavailable(namedHostId)).toBe(false);

    const view = renderModalHost({ hostId: namedHostId });
    expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Start a sandbox" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Connect a computer" }),
    ).toBeNull();
    expect(testState.realPlacementResults.at(-1)).toMatchObject({
      resolvedHostId: namedHostId,
      namedHostDead: true,
      hasClient: true,
    });
    act(() => testState.installEditor?.());
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() =>
      expect(noticeText()).toBe(
        "The selected device is offline. Start this from another device, or try again once it's back.",
      ),
    );
    expect(testState.createChat).not.toHaveBeenCalled();
    expect(useNewConversationModalOpenStore.getState().request?.hostId).toBe(
      namedHostId,
    );
    view.unmount();
  });

  it.each(["connecting", "pool-session"] as const)(
    "keeps the same draft in the message box through %s",
    (placement) => {
      const authority = mountTestSelectionAuthority({
        hosts: [
          {
            hostId: "host-a",
            kind: "remote",
            teamOwned: false,
            route: "relay",
          },
        ],
        readyComputers: placement === "connecting" ? [] : ["host-a"],
        pool: "offline",
      });
      const readyTarget = testState.placement.current;
      const view = renderModal();
      const message =
        useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"];
      expect(
        screen.queryByRole("button", { name: "Connect a computer" }),
      ).toBeNull();
      expect(message?.content).toEqual(DIRTY_CONTENT);

      if (placement === "pool-session") {
        testState.taskSessionHostId = POOL_HOST_ID;
        testState.placement.current = {
          ...readyTarget,
          resolvedHostId: POOL_HOST_ID,
        };
      }
      act(() => {
        authority.openPool();
        if (placement === "pool-session") authority.goCold("host-a");
      });
      view.rerender(<Harness />);
      expect(testState.bodySnapshots.at(-1)?.initialContent).toEqual(
        DIRTY_CONTENT,
      );
      expect(
        useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
      ).toBe(message);

      testState.placement.current = readyTarget;
      act(() => {
        authority.connectComputer("host-a");
        authority.finishReturnDamping();
      });
      view.rerender(<Harness />);
      expect(
        screen.queryByRole("button", { name: "Connect a computer" }),
      ).toBeNull();
      expect(
        useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"],
      ).toEqual(message);
    },
  );

  it("creates on the resolved host when the placement is usable", () => {
    renderModal();
    act(() => {
      testState.bodySubmit?.();
    });

    expect(testState.createChat).toHaveBeenCalledTimes(1);
    expect(testState.createChat).toHaveBeenCalledWith(
      expect.objectContaining({ hostId: "host-a" }),
    );
  });

  // A pin never sets `namedHostDead`: by the time `useComposerPlacement`
  // resolves, a pinned host that died has already auto-followed to the
  // effective host - `resolvedHostId` names the LIVE host, and the create
  // must land there instead of being refused.
  it("creates on the effective host once a pinned host has auto-followed through death", () => {
    testState.pinIsPinned.current = true;
    testState.placement.current = {
      resolvedHostId: "host-effective",
      client: {
        getActiveHostId: () => "host-effective",
      },
      hostLabel: "Home Mac",
      isPinned: true,
      namedHostDead: false,
    };
    renderModal();
    act(() => {
      testState.bodySubmit?.();
    });

    expect(testState.createChat).toHaveBeenCalledTimes(1);
    expect(testState.createChat).toHaveBeenCalledWith(
      expect.objectContaining({ hostId: "host-effective" }),
    );
  });

  // The ordering finding: a refusal that lands after `cleanupAfterSubmit` has
  // already run has destroyed the draft, the staged workspace and the modal.
  it("leaves the draft, the staged intent and the modal intact on refusal", () => {
    useWorktreeIntentStagingStore
      .getState()
      .setIntent(STAGING_KEY, STAGED_INTENT);
    testState.placement.current = {
      resolvedHostId: "host-b",
      client: null,
      hostLabel: "Build Box",
      isPinned: false,
      namedHostDead: false,
    };
    renderModal();
    act(() => {
      testState.bodySubmit?.();
    });

    expect(testState.createChat).not.toHaveBeenCalled();
    expect(draftSurvived()).toBe(true);
    expect(stagedIntent()).toBeDefined();
    expect(testState.onSubmitted).not.toHaveBeenCalled();
  });

  it("refuses when the client no longer addresses the rendered host", () => {
    testState.placement.current = {
      resolvedHostId: "host-b",
      // The chip renders host-b; this client would send to host-a.
      client: {
        getActiveHostId: () => "host-a",
      },
      hostLabel: "Build Box",
      isPinned: false,
      namedHostDead: false,
    };
    renderModal();
    act(() => {
      testState.bodySubmit?.();
    });

    expect(testState.createChat).not.toHaveBeenCalled();
    expect(noticeText()).toContain("Build Box");
  });

  // A placement refusal names the placement it refused, so
  // ANY change of the RESOLVED host retires it - a derivation move or the
  // picker writing a new pin. A surviving alert would keep naming a placement
  // this modal has already left.
  it("clears a refused notice when the resolved host changes", () => {
    testState.placement.current = {
      resolvedHostId: "host-b",
      // The chip renders host-b; this client would send to host-a - refused.
      client: {
        getActiveHostId: () => "host-a",
      },
      hostLabel: "Build Box",
      isPinned: false,
      namedHostDead: false,
    };
    const view = renderModal();
    act(() => {
      testState.bodySubmit?.();
    });

    expect(noticeText()).toContain("Build Box");

    // The resolved host moves - to a placement that would itself be usable,
    // which is the point: the notice must clear on the move alone, not on
    // whether the new placement also refuses.
    testState.placement.current = {
      resolvedHostId: "host-c",
      client: {
        getActiveHostId: () => "host-c",
      },
      hostLabel: "Home Mac",
      isPinned: false,
      namedHostDead: false,
    };
    act(() => {
      view.rerender(<Harness />);
    });

    expect(screen.queryByTestId("composer-host-notice")).toBeNull();
  });

  it("P2 FIX - and keeps it retired across a round trip back to the refused host", () => {
    // The per-Epic pin is as sticky as the landing composer's, so B -> C -> B
    // happens on its own. Retiring the refusal on the FIRST move is what makes
    // the return quiet; comparing it against the host it was raised for would
    // bring the alert back with no submit behind it.
    const resolveTo = (hostId: string, hostLabel: string): void => {
      testState.placement.current = {
        resolvedHostId: hostId,
        client: {
          getActiveHostId: () => hostId,
        },
        hostLabel,
        isPinned: true,
        namedHostDead: false,
      };
    };
    testState.placement.current = {
      resolvedHostId: "host-b",
      client: {
        getActiveHostId: () => "host-a",
      },
      hostLabel: "Build Box",
      isPinned: true,
      namedHostDead: false,
    };
    const view = renderModal();
    act(() => {
      testState.bodySubmit?.();
    });
    expect(noticeText()).toContain("Build Box");

    resolveTo("host-c", "Home Mac");
    act(() => {
      view.rerender(<Harness />);
    });
    expect(screen.queryByTestId("composer-host-notice")).toBeNull();

    resolveTo("host-b", "Build Box");
    act(() => {
      view.rerender(<Harness />);
    });
    expect(screen.queryByTestId("composer-host-notice")).toBeNull();
  });

  it.each([
    { tier: "the rule", followsEffective: false },
    { tier: "the serving computer", followsEffective: true },
  ])(
    "clears a staged branch and says so when $tier moves the host by itself",
    ({ followsEffective }) => {
      testState.followsEffective.current = followsEffective;
      useWorktreeIntentStagingStore
        .getState()
        .setIntent(STAGING_KEY, STAGED_INTENT);
      const view = renderModal();

      moveResolvedHost(view, "host-b", "Build Box");

      expect(stagedIntent()).toBeUndefined();
      expect(toastMocks.toastRepointedStagingReset).toHaveBeenCalledTimes(1);
      expect(toastMocks.toastRepointedStagingReset).toHaveBeenCalledWith(
        "Build Box",
      );
      // The inline notice slot is `refused`-only now; a re-point is a toast.
      expect(screen.queryByTestId("composer-host-notice")).toBeNull();
    },
  );

  it("says nothing when no branch was staged on the host it moves off", () => {
    const view = renderModal();

    moveResolvedHost(view, "host-b", "Build Box");

    expect(toastMocks.toastRepointedStagingReset).not.toHaveBeenCalled();
    expect(screen.queryByTestId("composer-host-notice")).toBeNull();
  });

  it("keeps a staged branch when the person picks the host it moves to", () => {
    useWorktreeIntentStagingStore
      .getState()
      .setIntent(STAGING_KEY, STAGED_INTENT);
    const view = renderModal();

    testState.pinSelection.current = "host-b";
    moveResolvedHost(view, "host-b", "Build Box");

    expect(stagedIntent()).toBeDefined();
    expect(toastMocks.toastRepointedStagingReset).not.toHaveBeenCalled();
  });

  it("asks the placement for THIS epic and names no host of its own", () => {
    // The modal resolves per Epic, so a new agent in an Epic served from B
    // never lands on wherever the window's landing chip pointed.
    renderModal();
    expect(testState.placementInputs.length).toBeGreaterThan(0);
    for (const input of testState.placementInputs) {
      expect(input).toEqual({
        epicId: "epic-1",
        overrideHostId: null,
      });
    }
  });

  it("keeps the workspace picker selectable on the RESOLVED host and seeds from it", () => {
    // This unnamed request resolves to the session host. Browse and seed
    // there and expose the placement callback for switching before submit.
    testState.placement.current = {
      resolvedHostId: "host-session",
      client: {
        getActiveHostId: () => "host-session",
      },
      hostLabel: "Studio Mac",
      isPinned: false,
      namedHostDead: false,
    };
    testState.followsEffective.current = false;
    renderModal();

    const scopes = testState.workspaceControlsElements.map(
      workspaceControlsHostScope,
    );
    expect(scopes.length).toBeGreaterThan(0);
    for (const scope of scopes) {
      expect(scope).toMatchObject({
        kind: "selected",
        hostId: "host-session",
        onSelect: testState.recordPlacement,
        unselectableExceptHostId: null,
        onlyHostIds: null,
      });
    }
    expect(testState.latestSeedPins.length).toBeGreaterThan(0);
    for (const pin of testState.latestSeedPins) {
      expect(pin).toMatchObject({ hostId: "host-session" });
    }
  });

  it.each([
    { registration: "refused", saves: false },
    { registration: "saved", saves: true },
  ] as const)(
    "keeps the task's host-a pin for its next bot when the terminal-quoted host-b draft is $registration",
    async ({ saves }) => {
      const hostA = "host-a";
      const hostB = "host-b";
      const authority = prepareRealPoolPlacement({
        hosts: [
          { hostId: hostA, kind: "remote", teamOwned: false },
          { hostId: hostB, kind: "remote", teamOwned: false },
        ],
        sessionHostId: hostA,
        hasTeam: false,
        readyComputers: [hostA, hostB],
      });
      useSurfaceHostSelectionStore
        .getState()
        .setSelection(newBotSurfaceKey("epic-1"), hostA);
      testState.handoffWriteSucceeds = saves;
      appendTerminalQuoteToNewConversationDraft({
        epicId: "epic-1",
        terminalId: "terminal-on-host-b",
        terminalTitle: "Host B shell",
        terminalCwd: "/repo",
        text: "quoted output from host B",
      });

      const view = renderModalHost({ hostId: hostB });
      await screen.findByRole("button", { name: "Send" });
      await waitFor(() =>
        expect(testState.realPlacementResults.at(-1)).toMatchObject({
          resolvedHostId: hostB,
          namedHostDead: false,
          hasClient: true,
        }),
      );
      expect(
        authority
          .snapshot()
          .leases.some(
            (lease) => lease.hostId === hostB && lease.status === "ready",
          ),
      ).toBe(true);

      act(() => testState.installEditor?.());
      fireEvent.click(screen.getByRole("button", { name: "Send" }));

      if (saves) {
        await waitFor(() =>
          expect(testState.createChat).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ hostId: hostB }),
          ),
        );
      } else {
        await screen.findByText("Your message couldn't be saved. Try again.");
        expect(testState.createChat).not.toHaveBeenCalled();
      }
      expect(
        useSurfaceHostSelectionStore.getState().selections[
          newBotSurfaceKey("epic-1")
        ],
      ).toBe(hostA);
      view.unmount();
    },
  );

  // `clearForAllHosts` reaches every host's copy of the
  // slot, so the "was anything staged" check that decides whether to toast
  // must reach just as far. The narrower `readStagedWorktreeIntent` (scoped to
  // the RESOLVED bucket) reported "nothing staged" here even though the clear
  // below deleted the host-b copy - silently dropping the toast.
  it("toasts when the staged intent lives under a DIFFERENT host bucket than the resolved one", () => {
    const otherHostKey = newConversationModalStagingKey(
      "host-b",
      "epic-1",
      null,
    );
    useWorktreeIntentStagingStore
      .getState()
      .setIntent(otherHostKey, STAGED_INTENT);
    const view = renderModal();

    moveResolvedHost(view, "host-b", "Build Box");

    expect(toastMocks.toastRepointedStagingReset).toHaveBeenCalledTimes(1);
    expect(toastMocks.toastRepointedStagingReset).toHaveBeenCalledWith(
      "Build Box",
    );
    expect(
      useWorktreeIntentStagingStore.getState().intentByKey[
        worktreeStagingKeyString(otherHostKey)
      ],
    ).toBeUndefined();
  });

  it("creates nothing when the client no longer addresses the resolved host", () => {
    testState.placement.current = {
      ...testState.placement.current,
      client: {
        getActiveHostId: () => "host-moved",
      },
    };
    renderModal();
    act(() => {
      testState.bodySubmit?.();
    });
    expect(testState.createChat).not.toHaveBeenCalled();
  });
});

// A typed path means something only where the placement host's files are the
// ones the path names. The paste hook decides from this one flag; what it does
// with each answer is pinned in `use-composer-file-attach`.
describe("new-conversation modal: do typed paths reach the placement host", () => {
  it.each([
    { local: "host-a", reaches: true, machine: "this machine" },
    { local: "host-elsewhere", reaches: false, machine: "another machine" },
    { local: null, reaches: false, machine: "no local host known" },
  ])(
    "hands its paste $reaches when the placement host is host-a and this renderer is on $machine",
    ({ local, reaches }) => {
      localHost.id = local;

      renderModal();

      expect(testState.pastePathsReachTarget).toBe(reaches);
    },
  );

  it("hands its paste false when the placement has no host, even where this renderer knows none either", () => {
    localHost.id = null;
    testState.placement.current = {
      resolvedHostId: null,
      client: null,
      hostLabel: "No host",
      isPinned: false,
      namedHostDead: false,
    };

    renderModal();

    expect(testState.pastePathsReachTarget).toBe(false);
  });
});
