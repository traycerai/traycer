import { useRef, useState } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";

import type { ModelOption } from "@/components/home/data/landing-options";
import type { ComposerBodyProps } from "@/components/home/composer/composer-body";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import { createComposerEditorIncarnation } from "@/lib/composer/composer-editor-incarnation";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import { SurfacePresentationBoundary } from "@/components/layout/surface-presentation-boundary";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import {
  selectInitialChatHandoff,
  useInitialChatHandoffStore,
  type InitialChatHandoff,
} from "@/stores/epics/initial-chat-handoff-store";
import {
  HostRpcError,
  HostTransportFailureError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { markTargetAnswer } from "@traycer/protocol/host-transport/remote/rpc-types";
import { useAuthStore } from "@/stores/auth/auth-store";
import { createAppQueryClient } from "@/lib/query-client";
import { NewConversationModalBody } from "../new-conversation-modal";
import { NewConversationTransientContext } from "../new-conversation-transient-context";
import { useModelStandInStore } from "@/stores/composer/model-stand-in-store";

/**
 * The in-Epic new-agent modal's CREATE-REJECTED path.
 *
 * Submitting can unmount the modal before the host answers, so per-call
 * mutation callbacks can be lost. Handle the promise to fail the handoff
 * and close the eager tab on a confirmed refusal. An unknown outcome
 * leaves the tab open.
 *
 * So the assertions here are about the handoff reaching `failed` DESPITE the
 * unmount. The harness reproduces the unmount exactly as the real dialog does
 * it (`props.open ? <Body/> : null`), because a harness that keeps the body
 * mounted passes either way and proves nothing.
 */

const DIRTY_CONTENT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "dirty" }] }],
};

const EPIC_ID = "epic-1";
const HOST_ID = "host-a";
/**
 * Signed in for every case here, deliberately. `userId` is half the handoff
 * key, and it is also what decides whether the request carries an
 * `initialMessage` at all - which is the only way a host can answer
 * `initialTurnStarted: true`. A signed-out harness would let the success case
 * assert a response the system cannot actually produce.
 */
const USER_ID = "user-1";

/** What the host answers when `git worktree add` refused the branch name. */
function worktreeCreateRejection(): HostRpcError {
  return new HostRpcError({
    code: "RPC_ERROR",
    message:
      "git worktree add failed for traycer/tidy-badger: " +
      "fatal: a branch named 'traycer/tidy-badger' already exists",
    requestId: "req-1",
    method: "epic.createChat",
    fatalDetails: null,
  });
}

interface RejectionCreateChatRequest {
  readonly chatId: string;
  readonly hostId?: string | null;
  readonly initialMessage?: {
    readonly sentFromHostId?: string | null;
  } | null;
}

const testState = vi.hoisted(() => ({
  closeTiles:
    vi.fn<
      (epicId: string, chatId: string, hostId: string, identity: null) => void
    >(),
  /** Resolved per test - a rejection, or a deferred one for the race case. */
  createChat:
    vi.fn<(request: RejectionCreateChatRequest) => Promise<unknown>>(),
  /** Every request the modal sent, so a test can name the chat it submitted. */
  createRequests: [] as Array<RejectionCreateChatRequest>,
  bodySubmit: null as (() => void) | null,
  installEditor: null as (() => void) | null,
  /** Shows "sonnet" in place of the person's own pick, "opus". */
  showStandIn: null as (() => void) | null,
  resetToolbar: null as (() => void) | null,
  // The directory's LOCAL host id - the machine typing, deliberately
  // distinct from `PLACEMENT_TARGET`/`HOST_ID` (the target host the chat is
  // created on) below.
  getLocalHostId: vi.fn<() => string | null>(() => "host-local-typing"),
}));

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

vi.mock("@/components/home/composer/composer-body", async () => {
  const React = await import("react");
  return {
    ComposerBody: (props: ComposerBodyProps) => {
      testState.bodySubmit = props.onSubmit;
      testState.installEditor = () => {
        props.editorRef.current = editorHandle();
      };
      return React.createElement("div", null, props.topBanner);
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

const PLACEMENT_TARGET = {
  resolvedHostId: HOST_ID,
  client: { getActiveHostId: () => HOST_ID },
  hostLabel: "Studio Mac",
  isPinned: false,
  namedHostDead: false,
};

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
    mutateAsync: (request: RejectionCreateChatRequest) => {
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
    readonly selectionHealedForDisplay: boolean;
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
    selectionHealedForDisplay: false,
    selectedModel: null,
    permission: "supervised",
    reasoning: "medium",
    serviceTier: "",
    agentMode: "regular",
    catalog: { harnesses: [] },
  }));
  testState.showStandIn = () => {
    store.setState((state) => ({
      selectionHealedForDisplay: true,
      values: {
        ...state.values,
        permission: state.permission,
        reasoning: state.reasoning,
        serviceTier: "",
        ultracode: false,
        selection: { ...state.selection, modelSlug: "opus" },
      },
    }));
  };
  testState.resetToolbar = () => {
    store.setState(store.getInitialState(), true);
  };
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
  // The create stamps `sentFromHostId` from the directory's local host at
  // submit - see `testState.getLocalHostId` for the default and the
  // sender-host-placement case below for the assertion.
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
      closeConfirmedDeletedAgentTiles: testState.closeTiles,
    }),
  },
}));

/**
 * The real dialog renders its body behind `props.open`, so submitting UNMOUNTS
 * the component that owns the create mutation. That is the whole point of this
 * suite, so the harness reproduces it rather than keeping the body alive.
 */
function Harness() {
  const [open, setOpen] = useState(true);
  const [transient] = useState(() => ({
    pickerStore: createComposerPickerStore(),
  }));
  // The modal reads a `QueryClient` for the deferred create's binding-seed
  // release closure, so it needs a provider even though this suite asserts
  // only on handoff state. One client per mount, so nothing leaks between
  // cases.
  const [queryClient] = useState(() => createAppQueryClient());
  const dismissPickerRef = useRef<(() => boolean) | null>(null);
  return (
    <QueryClientProvider client={queryClient}>
      <SurfacePresentationBoundary visible focused>
        <Dialog open>
          <DialogContent>
            {open ? (
              <NewConversationTransientContext.Provider value={transient}>
                <NewConversationModalBody
                  epicId={EPIC_ID}
                  tabId="tab-1"
                  placement={null}
                  parentId={null}
                  hostId={null}
                  dismissPickerRef={dismissPickerRef}
                  inTile={false}
                  onSubmitted={() => setOpen(false)}
                />
              </NewConversationTransientContext.Provider>
            ) : null}
          </DialogContent>
        </Dialog>
      </SurfacePresentationBoundary>
    </QueryClientProvider>
  );
}

/**
 * The handoff for this epic, read by SCOPE - the modal mints its own chat id,
 * so the test cannot name it up front. `initialChatHandoffKey` is
 * {user, epic}, and the host segment is data on the record rather than part of
 * the key.
 */
function handoff(): InitialChatHandoff | null {
  return selectInitialChatHandoff(useInitialChatHandoffStore.getState(), {
    hostId: HOST_ID,
    userId: USER_ID,
    epicId: EPIC_ID,
  });
}

function renderModal(): void {
  render(<Harness />);
  act(() => {
    testState.installEditor?.();
  });
}

/**
 * Submit, then drain the microtasks the create's promise chain settles on.
 * `.then` and `.catch` are separate links, so an already-rejected `mutateAsync`
 * still needs more than one turn to reach the failure arm.
 */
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

beforeEach(() => {
  useAuthStore.setState({
    profile: { userId: USER_ID, userName: "Tester", email: "t@example.com" },
  });
  useNewConversationModalStore.getState().resetForTests();
  useNewConversationModalStore.getState().setContent(EPIC_ID, DIRTY_CONTENT);
  useInitialChatHandoffStore.getState().resetForTests();
  testState.createRequests.length = 0;
  testState.closeTiles.mockReset();
  testState.createChat.mockReset();
  testState.createChat.mockRejectedValue(worktreeCreateRejection());
  testState.getLocalHostId.mockReset();
  testState.getLocalHostId.mockReturnValue("host-local-typing");
});

afterEach(() => {
  cleanup();
  useAuthStore.setState({ profile: null });
  testState.bodySubmit = null;
  testState.installEditor = null;
  useNewConversationModalStore.getState().resetForTests();
  useInitialChatHandoffStore.getState().resetForTests();
  useModelStandInStore.setState({ byChatId: {} });
  testState.resetToolbar?.();
});

describe("new-conversation modal: a rejected create leaves no live pending tab", () => {
  it("registers a live handoff at submit - the eager tab's licence to exist", async () => {
    renderModal();
    // Pinned so the failure assertion below cannot pass vacuously: if nothing
    // were ever registered, "not pending" would be true for the wrong reason.
    testState.createChat.mockReturnValue(new Promise(() => undefined));
    await submitAndSettle();

    expect(handoff()?.status).toBe("pending");
  });

  it("notes the model that stands in for the person's own", async () => {
    renderModal();
    testState.createChat.mockReturnValue(new Promise(() => undefined));
    act(() => testState.showStandIn?.());
    await submitAndSettle();

    const { chatId } = testState.createRequests[0];
    expect(useModelStandInStore.getState().byChatId[chatId]).toMatchObject({
      chosenModel: "opus",
      usedModel: "sonnet",
    });
  });

  // `sentFromHostId` names the machine the user is TYPING on (the local
  // host), never the target `hostId` the chat is created on (`HOST_ID`,
  // "host-a"). The suite's default local id ("host-local-typing") already
  // diverges from that target, so a reader quietly replaced by the target
  // host would fail this alongside one replaced by a constant. Captured
  // regardless of the create's eventual rejection - the request the modal
  // sent is what this pins, not the response.
  it("stamps the initial message's sentFromHostId with the local host id, not the target host", async () => {
    renderModal();
    await submitAndSettle();

    expect(testState.createRequests).toHaveLength(1);
    const request = testState.createRequests[0];
    expect(request.hostId).toBe(HOST_ID);
    expect(request.initialMessage?.sentFromHostId).toBe("host-local-typing");
  });

  // The null path stays pinned: a shell with no local host sends no sender
  // host, rather than falling back to the target host.
  it("sends a null sentFromHostId when the directory has no local host", async () => {
    testState.getLocalHostId.mockReturnValue(null);
    renderModal();
    await submitAndSettle();

    expect(testState.createRequests).toHaveLength(1);
    const request = testState.createRequests[0];
    expect(request.initialMessage?.sentFromHostId ?? null).toBeNull();
  });

  it("marks the handoff failed when the host rejects the create, after the modal has closed", async () => {
    renderModal();
    await submitAndSettle();

    // The modal is gone - the create's own observer has no listeners left.
    expect(testState.createRequests).toHaveLength(1);
    const settled = handoff();
    expect(settled?.status).toBe("failed");
    expect(settled?.failureReason).toBe("Couldn't create the bot.");
  });

  it.each([
    {
      how: "rejects with the host's refusal",
      answer: () => {
        const refusal = worktreeCreateRejection();
        markTargetAnswer(refusal);
        testState.createChat.mockRejectedValue(refusal);
      },
    },
    {
      how: "resolves with a refusal",
      answer: () => {
        testState.createChat.mockResolvedValue({
          refusal: { kind: "worktree" },
        });
      },
    },
  ])("closes the chat's tab when the create $how", async ({ answer }) => {
    answer();
    renderModal();
    act(() => testState.showStandIn?.());
    await submitAndSettle();

    expect(useModelStandInStore.getState().byChatId).toEqual({});
    expect(handoff()?.status).toBe("failed");
    expect(testState.closeTiles.mock.calls).toEqual([
      [EPIC_ID, testState.createRequests[0].chatId, HOST_ID, null],
    ]);
  });

  it("keeps the chat's tab when the create's outcome is unknown", async () => {
    testState.createChat.mockRejectedValue(
      new HostTransportFailureError({
        code: "RPC_ERROR",
        message: "The host did not answer in time.",
        requestId: "req-1",
        method: "epic.createChat",
        fatalDetails: null,
      }),
    );
    renderModal();
    await submitAndSettle();

    expect(handoff()?.status).toBe("failed");
    expect(testState.closeTiles).not.toHaveBeenCalled();
  });

  // Record a turn the host already started even after unmount so the
  // handoff driver does not send the initial message twice.
  it("marks the initial turn started when the create resolves after the modal has closed", async () => {
    testState.createChat.mockResolvedValue({ initialTurnStarted: true });
    renderModal();
    await submitAndSettle();

    expect(testState.createRequests).toHaveLength(1);
    expect(handoff()?.status).toBe("sending");
  });

  // The other side of that arm: the host did NOT start the turn, so the driver
  // still owes the send and the handoff must not jump ahead of it.
  it("leaves the handoff pending when the host did not start the initial turn", async () => {
    testState.createChat.mockResolvedValue({ initialTurnStarted: false });
    renderModal();
    await submitAndSettle();

    expect(handoff()?.status).toBe("pending");
  });

  it("fails only the handoff that was actually rejected, never a later create's", async () => {
    // The handoff key is {user, epic}, so a second create in this epic REPLACES
    // the entry. Now that the rejection arm actually runs, an unguarded
    // `markFailed` would close the second agent's tab when the first one's
    // rejection landed - which is why the modal uses `markFailedByAction`.
    let rejectFirst: (error: HostRpcError) => void = () => undefined;
    testState.createChat.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        rejectFirst = reject;
      }),
    );
    testState.createChat.mockReturnValue(new Promise(() => undefined));

    renderModal();
    await submitAndSettle();
    const first = handoff();

    // A second submit, still in flight, replaces the scope's handoff.
    cleanup();
    useNewConversationModalStore.getState().setContent(EPIC_ID, DIRTY_CONTENT);
    renderModal();
    await submitAndSettle();
    const second = handoff();
    expect(second?.chatId).not.toBe(first?.chatId);

    await act(async () => {
      rejectFirst(worktreeCreateRejection());
      await flushMicrotasks();
    });

    expect(handoff()?.chatId).toBe(second?.chatId);
    expect(handoff()?.status).toBe("pending");
  });
});
