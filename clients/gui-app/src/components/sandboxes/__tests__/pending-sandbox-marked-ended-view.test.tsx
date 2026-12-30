// The harness installs the desktop bridge before the stores load: keep it first.
import {
  CODEX_READY,
  MESSAGE_CONTENT,
  SANDBOX_HOST,
  answerHost,
  endLanding,
  main,
  mocks,
  mount,
  pendingSendSurfaceKey,
  publishAccountBinding,
  readStagedSandbox,
  receiptRecordedFor,
  recoveryDraftIdOf,
  reloadFromMain,
  seedMarkedClaim,
  seedRefusedMarkedRow,
  seedUnconfirmedMarked,
  servedPending,
  toast,
  usePendingSandboxSendStore,
  useStagedSandboxStore,
  type MarkedRow,
} from "./marked-pending-send-harness";
import { RUNNER_HOST } from "./pending-sandbox-send-fixture";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { pendingSandboxSendChatId } from "@traycer-clients/shared/sandboxes/pending-sandbox-send-ids";
import {
  editorOf,
  typeInto,
} from "@/components/chat/composer/__tests__/composer-editor-dom-support";
import { reportChatTileComposing } from "@/components/chat/composer/composer-composition";
import { NewConversationModalHost } from "@/components/epic-canvas/sidebar/new-conversation-modal";
import { EpicSurfaceActiveContext } from "@/components/epic-tabs/epic-surface-route-context";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import { ChatOpeningTile } from "@/components/epic-canvas/renderers/chat-opening-tile";
import { TooltipProvider } from "@/components/ui/tooltip";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { syncDraftOwnerFromAuth } from "@/lib/persist/draft-owner";
import { returnMarkedPendingSandboxSend } from "@/lib/sandboxes/pending-sandbox-send";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  SPEC_A,
  asPane,
  pane,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import { newConversationSurfaceKey } from "@/stores/host/surface-host-selection-store";
import { createDesktopPerWindowProjectionBridge } from "@/lib/windows/per-window-projection-debounce";
import {
  setLandingDraftDesktopProjectionBridge,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import {
  clearOpeningSends,
  holdOpeningText,
  readOpeningSend,
  recordOpeningSend,
} from "@/stores/sandboxes/opening-send-store";
import { pendingSandboxRecoveryDraftId } from "@traycer-clients/shared/sandboxes/pending-sandbox-recovery-id";

// Main's records of the New bot draft, which this harness does not serve: it
// takes each restore, and each durable write of one.
vi.mock("@/lib/persist/draft-take-source", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/persist/draft-take-source")>()),
  restoredDesktopDraft: () => ({
    kind: "restored",
    draftId: "new-bot-draft",
    editId: "restored-edit",
  }),
  desktopDraftTakeSource: () => ({ draftId: "new-bot-draft" }),
}));
vi.mock("@/lib/persist/restored-draft-save", () => ({
  saveRestoredDraft: () => Promise.resolve(true),
}));

// What the tile's boxes read that this harness does not answer.
vi.mock("@/components/chat/composer/picker/use-composer-picker-items", () => ({
  useComposerPickerItems: () => undefined,
}));
vi.mock(
  "@/hooks/host/use-host-negotiated-method-version",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/host/use-host-negotiated-method-version")
    >()),
    useHostNegotiatedMethodVersion: () => null,
  }),
);
vi.mock(
  "@/components/chat/composer/use-task-profile-rate-limit-switch",
  () => ({
    useTaskProfileRateLimitSwitch: () => ({
      affectedChatCount: 0,
      switchOtherTaskChats: () => undefined,
    }),
  }),
);
vi.mock("@/hooks/composer/use-composer-dictation", () => ({
  useComposerDictation: () => ({
    dictationControl: null,
    dictationPreparing: false,
  }),
}));
vi.mock("@/hooks/host/use-reactive-local-host-id", () => ({
  useReactiveLocalHostId: () => null,
}));
// A sheet an earlier case opened stays open in module state, with no catalog.
vi.mock("@/components/hosts/sandbox-shape-sheet", () => ({
  SandboxShapeSheet: () => <div data-testid="sandbox-shape-sheet" />,
}));
vi.mock("@/components/home/toolbar/composer-toolbar", () => ({
  ComposerToolbar: () => null,
}));
vi.mock("@/lib/epic-selectors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/epic-selectors")>()),
  useEpicPermissionRole: () => "owner",
  useEpicConnectionStatus: () => "open",
  useEpicNodeOwnerKind: () => "chat",
  useEpicTitle: () => "Sandbox task",
}));
vi.mock("@/hooks/use-epic-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/use-epic-store")>()),
  useEpicStore: () => ({ chats: { byId: {}, allIds: [] } }),
  useMaybeEpicStore: (_selector: unknown, fallback: unknown) => fallback,
}));
vi.mock("@/hooks/worktree/use-latest-conversation-workspace-seed", () => ({
  useLatestConversationWorkspaceSeed: () => ({ seed: null, pending: false }),
  latestCreatedConversationOwner: () => null,
}));
vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({ data: [] }),
}));
vi.mock(
  "@/hooks/environment/use-environment-status-lifecycle",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/environment/use-environment-status-lifecycle")
    >()),
    useEnvironmentStatusLifecycle: () => undefined,
  }),
);

const TYPED = "and then the tests";
const BOTH = `fix the login bug\n${TYPED}`;
const INSTANCE_ID = "opening-tile";
const TASK_KEY = newConversationSurfaceKey("epic-1");

function doc(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function textOf(content: JsonContent | null | undefined): string {
  return content === null || content === undefined
    ? ""
    : extractPlainTextFromComposerJSONContent(content);
}

function newBotText(): string {
  return textOf(
    useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
      ?.content,
  );
}

/** The Start-page draft of its own that what was typed goes to. */
function typedDraftId(row: MarkedRow): string {
  return pendingSandboxRecoveryDraftId(`${row.id}:typed`);
}

function startPageDraft(row: MarkedRow) {
  return useLandingDraftStore
    .getState()
    .drafts.find(({ id }) => id === recoveryDraftIdOf(row.id));
}

function tileIds(tabId: string): readonly string[] {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) throw new Error("expected the task's canvas");
  return asPane(canvas.root).tabInstanceIds;
}

/** The window of the Start page takes a draft as main inserts it. */
function showMainDraft(draftId: string, content: JsonContent): void {
  const landing = useLandingDraftStore.getState();
  landing.createDraftWithId(draftId, null);
  landing.setDraftContent(draftId, content, null);
}

/**
 * The opening tile of `row`'s held send, in `tabId`, with a second message
 * typed in it. The strip the harness mounts is the one of "tab-1".
 */
function openTile(row: MarkedRow, tabId: string): string {
  const chatId = pendingSandboxSendChatId(row.id);
  const tile: EpicCanvasTileRef = {
    type: "chat-opening",
    id: chatId,
    instanceId: INSTANCE_ID,
    name: "New chat",
    hostId: UNKNOWN_HOST_PLACEHOLDER,
  };
  useEpicCanvasStore.setState({
    canvasByTabId: {
      [tabId]: {
        root: pane("pane-1", [SPEC_A.instanceId, INSTANCE_ID]),
        activePaneId: "pane-1",
        tilesByInstanceId: {
          [SPEC_A.instanceId]: SPEC_A,
          [INSTANCE_ID]: tile,
        },
        sizesByGroupId: {},
      },
    },
  });
  recordOpeningSend({
    sendId: row.id,
    epicId: "epic-1",
    instanceId: INSTANCE_ID,
    content: MESSAGE_CONTENT,
    settings: PICKED_SETTINGS,
    createdAt: 1_000,
    typed: null,
    selection: null,
  });
  holdOpeningText(chatId, doc(TYPED));
  return chatId;
}

/**
 * A confirmed send whose create was refused, with its tile in another tab and
 * the refusal line in the strip of "tab-1".
 */
async function refused(): Promise<{ row: MarkedRow; chatId: string }> {
  const row = await seedRefusedMarkedRow();
  return { row, chatId: openTile(row, "tab-2") };
}

async function press(testId: string): Promise<void> {
  fireEvent.click(await screen.findByTestId(testId));
}

/** {@link refused}, then cancelled from its line. */
async function cancelled(): Promise<{ row: MarkedRow; chatId: string }> {
  const refusal = await refused();
  await press("sandbox-refusal-cancel");
  return refusal;
}

async function unconfirmed(): Promise<{ row: MarkedRow; chatId: string }> {
  const row = await seedUnconfirmedMarked();
  publishAccountBinding();
  endLanding(row);
  await reloadFromMain();
  const chatId = openTile(row, "tab-1");
  mount();
  return { row, chatId };
}

async function taskDeleted(): Promise<{ row: MarkedRow; chatId: string }> {
  publishAccountBinding();
  const row = await seedMarkedClaim("sending", false);
  const chatId = openTile(row, "tab-1");
  mount();
  const pending = servedPending(row);
  if (typeof pending?.userId !== "string" || typeof pending.epicId !== "string")
    throw new Error("main serves no claimed record");
  tabCommandCoordinator.handleEpicAccessLoss([pending.epicId], pending.userId);
  return { row, chatId };
}

/** As `cancelled`, for a confirmed send that carries a setup log to fix. */
async function cancelledWithSetupLog(): Promise<{
  row: MarkedRow;
  chatId: string;
}> {
  publishAccountBinding();
  const row = await seedMarkedClaim("sending", false);
  main.setRaw(
    row.pendingKey,
    JSON.stringify({
      ...servedPending(row),
      sandboxSetupFixFile: {
        environmentId: "env-1",
        versionId: "version-1",
        buildId: "build-1",
        nodeId: "node-1",
      },
    }),
  );
  await usePendingSandboxSendStore.persist.rehydrate();
  mocks.createChatRefusal = {
    kind: "local-store-unavailable",
    message: "The local store is busy.",
    remedy: "Try again after the other window closes.",
  };
  answerHost(SANDBOX_HOST, CODEX_READY);
  const chatId = openTile(row, "tab-2");
  mount();
  await press("sandbox-refusal-cancel");
  return { row, chatId };
}

/** Whether main's inserted draft reaches the window as soon as it is made. */
const insert = { shown: true };

beforeEach(() => {
  insert.shown = true;
  session = openStoreForTest({
    epicId: "epic-1",
    userId: null,
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  clearOpeningSends();
  useLandingDraftStore.setState({ drafts: [] });
  useNewConversationModalStore.setState({ draftPatchesByEpicId: {} });
  useEpicCanvasStore.setState({ tabsById: {}, canvasByTabId: {} });
  useNewConversationModalOpenStore.getState().close();
  useStagedSandboxStore.getState().clear(TASK_KEY);
  for (const tabId of ["tab-2", "tab-1"])
    useEpicCanvasStore
      .getState()
      .seedEpic("epic-1", { tabId, name: "Sandbox task" }, []);
  const set = main.drafts.set.bind(main.drafts);
  const spy = vi
    .spyOn(main.drafts, "set")
    .mockImplementation((draftId, draft) => {
      set(draftId, draft);
      if (insert.shown) showMainDraft(draftId, MESSAGE_CONTENT);
      return main.drafts;
    });
  onTestFinished(() => spy.mockRestore());
  const opened = session;
  onTestFinished(() => opened.dispose());
});

describe("a desktop send that ended with no chat", () => {
  it("moves the message of a confirmed task into its New bot draft, with the typed text below it", async () => {
    const { row, chatId } = await cancelled();

    await waitFor(() => {
      expect(readOpeningSend(chatId)?.ended).toMatchObject({ mount: 1 });
    });
    expect(newBotText()).toBe(BOTH);
    expect(startPageDraft(row)).toBeUndefined();
    expect(tileIds("tab-2")).toContain(INSTANCE_ID);
  });

  it.each([
    ["its task was never confirmed", unconfirmed, "tab-1"],
    ["its task was deleted", taskDeleted, "tab-1"],
    ["it carries a setup log to fix", cancelledWithSetupLog, "tab-2"],
  ])(
    "keeps both texts in the Start-page draft and closes the tile: %s",
    async (_name, end, tabId) => {
      const { row, chatId } = await end();

      await waitFor(() => {
        expect(readOpeningSend(chatId)).toBeNull();
      });
      expect(textOf(startPageDraft(row)?.content)).toBe(BOTH);
      expect(newBotText()).toBe("");
      expect(tileIds(tabId)).toEqual([SPEC_A.instanceId]);
    },
  );

  it("leaves another New bot message alone, and keeps both texts in the Start-page draft", async () => {
    useNewConversationModalStore.getState().setContent("epic-1", doc("mine"));
    const { row, chatId } = await cancelled();

    await waitFor(() => {
      expect(readOpeningSend(chatId)?.ended).toMatchObject({ mount: 1 });
    });
    expect(newBotText()).toBe("mine");
    expect(textOf(startPageDraft(row)?.content)).toBe(BOTH);
  });

  it("writes nothing for an account that signed in during the move", async () => {
    insert.shown = false;
    const { row, chatId } = await cancelled();
    await waitFor(() => {
      expect(main.commits).toBe(1);
    });
    await waitFor(() => {
      expect(readOpeningSend(chatId)?.ended).toBe("returning");
    });

    const before = useAuthStore.getState().contextMetadata;
    onTestFinished(() => {
      useAuthStore.setState({ contextMetadata: before });
      syncDraftOwnerFromAuth();
    });
    useAuthStore.setState({
      contextMetadata: { userId: "user-2", username: "b" },
    });
    syncDraftOwnerFromAuth();
    useLandingDraftStore.setState({ drafts: [] });
    showMainDraft(recoveryDraftIdOf(row.id), MESSAGE_CONTENT);
    await vi.dynamicImportSettled();

    expect(newBotText()).toBe("");
    expect(textOf(startPageDraft(row)?.content)).toBe("fix the login bug");
  });
});

describe("a button in another tab than the desktop send's tile", () => {
  /** The drafts the give-back asked the Start page to open. */
  function openedDrafts(): readonly string[] {
    const opened: string[] = [];
    const { openDraft } = useLandingDraftStore.getState();
    useLandingDraftStore.setState({
      openDraft: (id) => {
        opened.push(id);
        openDraft(id);
      },
    });
    onTestFinished(() => {
      useLandingDraftStore.setState({ openDraft });
    });
    return opened;
  }

  /** What the button leaves: the message in the task, and nothing on the Start page. */
  async function backInTask(
    chatId: string,
    opened: readonly string[],
  ): Promise<void> {
    await waitFor(() => {
      expect(readOpeningSend(chatId)?.ended).toMatchObject({ mount: 1 });
    });
    expect(newBotText()).toBe(BOTH);
    expect(useNewConversationModalOpenStore.getState().request).toMatchObject({
      epicId: "epic-1",
      tabId: "tab-1",
    });
    expect(opened).toEqual([]);
  }

  it("Change shape or region: the message back in the task, with its sandbox staged there", async () => {
    const opened = openedDrafts();
    const { row, chatId } = await refused();
    useStagedSandboxStore
      .getState()
      .report(pendingSendSurfaceKey(row.id), { failure: { kind: "shape" } });
    const target = readStagedSandbox(pendingSendSurfaceKey(row.id))?.target;
    expect(target).toBeDefined();

    await press("sandbox-refusal-change-shape");

    await backInTask(chatId, opened);
    expect(readStagedSandbox(TASK_KEY)?.target).toEqual(target);
  });

  it("Use another host: the message back in the task, with no sandbox staged", async () => {
    const opened = openedDrafts();
    const { chatId } = await refused();

    await press("sandbox-refusal-choose-another-host");

    await backInTask(chatId, opened);
    expect(readStagedSandbox(TASK_KEY)).toBeNull();
  });
});

/** The tile draws its ended box only in its task's session. */
let session: OpenedStoreForTest;

/** The opening tile of `chatId`, as its tab draws it. */
function showTile(chatId: string, tabId: string): void {
  render(
    <RunnerHostContext.Provider value={RUNNER_HOST}>
      <QueryClientProvider
        client={
          new QueryClient({
            defaultOptions: { queries: { retry: false, gcTime: 0 } },
          })
        }
      >
        <EpicSessionContext value={session}>
          <TooltipProvider delayDuration={0}>
            <ChatOpeningTile
              node={{
                type: "chat-opening",
                id: chatId,
                instanceId: INSTANCE_ID,
                name: "New chat",
                hostId: UNKNOWN_HOST_PLACEHOLDER,
              }}
              epicId="epic-1"
              viewTabId={tabId}
              paneId="pane-1"
              isActive
            />
          </TooltipProvider>
        </EpicSessionContext>
      </QueryClientProvider>
    </RunnerHostContext.Provider>,
  );
}

/** A refused send whose tile is on screen, cancelled from the tile's line. */
async function cancelledOnScreen(): Promise<{
  row: MarkedRow;
  chatId: string;
}> {
  const row = await seedRefusedMarkedRow();
  const chatId = openTile(row, "tab-1");
  showTile(chatId, "tab-1");
  await press("sandbox-refusal-cancel");
  await waitFor(() => {
    expect(readOpeningSend(chatId)?.ended).toBe("returning");
  });
  return { row, chatId };
}

describe("the desktop tile while its message is on the way back", () => {
  it("says the message is returning, with Cancel off, until its draft comes", async () => {
    insert.shown = false;
    const { row } = await cancelledOnScreen();

    expect(await screen.findByText("Returning your message…")).toBeDefined();
    expect(
      screen.getByRole("button", { name: "Cancel the message" }),
    ).toHaveProperty("disabled", true);

    act(() => showMainDraft(recoveryDraftIdOf(row.id), MESSAGE_CONTENT));

    await screen.findByTestId("chat-ended-view");
    expect(screen.queryByText("Returning your message…")).toBeNull();
  });

  it("has only the typed text in its box, and no line above it, when the draft was deleted first", async () => {
    insert.shown = false;
    const { row } = await cancelledOnScreen();
    await waitFor(() => {
      expect(receiptRecordedFor(row.id)).toBeDefined();
    });

    act(() => {
      const draftId = recoveryDraftIdOf(row.id);
      showMainDraft(draftId, MESSAGE_CONTENT);
      useLandingDraftStore.getState().deleteDraft(draftId);
    });

    // The returning tile draws a box too: the one asserted is the ended view's.
    const view = await screen.findByTestId("chat-ended-view");
    const box = await within(view).findByTestId("composer-editor");
    await waitFor(() => expect(editorOf(box).getText()).toBe(TYPED));
    expect(screen.queryByTestId("sandbox-stopped-line")).toBeNull();
  });
});

describe("a New bot dialog opened while the desktop message is on the way", () => {
  /** Opens New bot in the task's other tab, and answers its box. */
  async function openDialog(): Promise<HTMLElement> {
    render(
      <RunnerHostContext.Provider value={RUNNER_HOST}>
        <QueryClientProvider
          client={
            new QueryClient({
              defaultOptions: { queries: { retry: false, gcTime: 0 } },
            })
          }
        >
          <TooltipProvider delayDuration={0}>
            <EpicSurfaceActiveContext value>
              <NewConversationModalHost epicId="epic-1" tabId="tab-2" />
            </EpicSurfaceActiveContext>
          </TooltipProvider>
        </QueryClientProvider>
      </RunnerHostContext.Provider>,
    );
    act(() =>
      useNewConversationModalOpenStore.getState().open({
        epicId: "epic-1",
        tabId: "tab-2",
        placement: null,
        parentId: null,
        hostId: null,
      }),
    );
    return dialogBox();
  }

  async function dialogBox(): Promise<HTMLElement> {
    const dialog = await screen.findByRole("dialog");
    const box = await within(dialog).findByTestId("composer-editor");
    await waitFor(() => expect(editorOf(box).isInitialized).toBe(true));
    return box;
  }

  it("is closed as the message is written, so that no key of it replaces the message", async () => {
    insert.shown = false;
    const { row } = await cancelledOnScreen();
    await openDialog();
    // A word held in the tile's box keeps the tile from drawing its New bot box.
    reportChatTileComposing(INSTANCE_ID, true);
    onTestFinished(() => reportChatTileComposing(INSTANCE_ID, false));

    act(() => showMainDraft(recoveryDraftIdOf(row.id), MESSAGE_CONTENT));
    await waitFor(() => expect(newBotText()).toBe("fix the login bug"));
    // The person's next key, in whatever dialog is still open.
    for (const dialog of screen.queryAllByRole("dialog"))
      typeInto(within(dialog).getByTestId("composer-editor"), "x");

    expect(newBotText()).toBe("fix the login bug");
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => reportChatTileComposing(INSTANCE_ID, false));
    await screen.findByTestId("chat-ended-view");
    expect(newBotText()).toBe(BOTH);
  });

  it("is mounted again when only the typed text comes back, and its first key keeps that text", async () => {
    insert.shown = false;
    const { row } = await cancelledOnScreen();
    await waitFor(() => {
      expect(receiptRecordedFor(row.id)).toBeDefined();
    });
    await openDialog();

    act(() => {
      const draftId = recoveryDraftIdOf(row.id);
      showMainDraft(draftId, MESSAGE_CONTENT);
      useLandingDraftStore.getState().deleteDraft(draftId);
    });
    // Behind the modal dialog, and so hidden from role queries.
    await screen.findByTestId("chat-ended-view");
    typeInto(await dialogBox(), " x");

    await waitFor(() => expect(newBotText()).toBe(`${TYPED} x`));
  });
});

describe("a desktop return that main refuses", () => {
  it.each([
    ["sandbox-refusal-cancel", "Couldn't cancel this message."],
    ["sandbox-refusal-change-shape", "Couldn't give this message back."],
  ])(
    "keeps the row, says so, and leaves a later ending alone: %s",
    async (button, message) => {
      const error = vi.spyOn(toast, "error");
      onTestFinished(() => error.mockRestore());
      const { row, chatId } = await refused();
      useStagedSandboxStore
        .getState()
        .report(pendingSendSurfaceKey(row.id), { failure: { kind: "shape" } });
      main.script("return-driver", "held", false);

      await press(button);

      await waitFor(() => {
        expect(error).toHaveBeenCalledWith(message);
      });
      expect(screen.getByTestId(button)).toBeDefined();
      expect(servedPending(row)).not.toHaveProperty("returnRequested");
      expect(readOpeningSend(chatId)?.ended).toBeNull();

      // Main gives it back later with nobody at a button.
      await act(async () => {
        await expect(
          returnMarkedPendingSandboxSend(row.id, { ended: null }, () => true),
        ).resolves.toBe(true);
      });
      await waitFor(() => {
        expect(readOpeningSend(chatId)?.ended).toMatchObject({ mount: 1 });
      });
      expect(useNewConversationModalOpenStore.getState().request).toBeNull();
      expect(readStagedSandbox(TASK_KEY)).toBeNull();
    },
  );
});

describe("a desktop return that main records before this window reads it", () => {
  /**
   * The button pressed on a refused send's tile. Main saves the return and its
   * answer is lost, so the window's row asks for none until it reads main
   * again, which this waits to do.
   */
  async function pressRecorded(button: string) {
    const error = vi.spyOn(toast, "error");
    onTestFinished(() => error.mockRestore());
    mocks.sandboxCatalogue = { providers: [] };
    const row = await seedRefusedMarkedRow();
    const chatId = openTile(row, "tab-1");
    showTile(chatId, "tab-1");
    useStagedSandboxStore
      .getState()
      .report(pendingSendSurfaceKey(row.id), { failure: { kind: "shape" } });
    const target = readStagedSandbox(pendingSendSurfaceKey(row.id))?.target;
    main.script("return-driver", "uncertain", true);
    const heldRead = vi
      .spyOn(usePendingSandboxSendStore.persist, "rehydrate")
      .mockResolvedValue(undefined);
    onTestFinished(() => heldRead.mockRestore());

    await press(button);
    await main.whenAsked("return-driver", 1);
    // The button's own answer is heard before the window reads main.
    await act(async () => {});

    expect(servedPending(row)).toHaveProperty("returnRequested");
    expect(
      usePendingSandboxSendStore.getState().sends[row.id],
    ).not.toHaveProperty("returnRequested");
    const readMain = async (): Promise<void> => {
      heldRead.mockRestore();
      await act(async () => {
        await usePendingSandboxSendStore.persist.rehydrate();
      });
      await waitFor(() => {
        expect(readOpeningSend(chatId)?.ended).toMatchObject({ mount: 1 });
      });
    };
    return { error, target, readMain };
  }

  it("says nothing about a Cancel", async () => {
    const { error, readMain } = await pressRecorded("sandbox-refusal-cancel");

    await readMain();

    expect(newBotText()).toBe(BOTH);
    expect(error).not.toHaveBeenCalled();
  });

  it("keeps the press of Change shape, which opens its sheet once the message is back", async () => {
    const { error, target, readMain } = await pressRecorded(
      "sandbox-refusal-change-shape",
    );

    await readMain();

    expect(target).toBeDefined();
    expect(readStagedSandbox(TASK_KEY)?.target).toEqual(target);
    expect(await screen.findByTestId("sandbox-shape-sheet")).toBeDefined();
    expect(error).not.toHaveBeenCalled();
  });
});

describe("a desktop send whose text is elsewhere already", () => {
  it("closes the tile when a later send took its draft, and keeps the typed text in a draft of its own", async () => {
    const row = await seedUnconfirmedMarked();
    const later = await seedMarkedClaim("sending", false);
    main.retiredSources.add(later.id);
    publishAccountBinding();
    endLanding(row);
    await reloadFromMain();
    const chatId = openTile(row, "tab-1");
    mount();

    await waitFor(() => {
      expect(readOpeningSend(chatId)).toBeNull();
    });
    expect(tileIds("tab-1")).toEqual([SPEC_A.instanceId]);
    expect(startPageDraft(row)).toBeUndefined();
    const { drafts } = useLandingDraftStore.getState();
    expect(drafts.map(({ id }) => id)).toEqual([typedDraftId(row)]);
    expect(drafts.map(({ closed }) => closed)).toEqual([true]);
    expect(drafts.map((draft) => textOf(draft.content))).toEqual([TYPED]);
    expect(newBotText()).toBe("");
  });

  for (const pick of ["existing", "press", "early"] as const)
    it(`closes the tile when its own draft is still there and restores its ${pick} pick with one copy of each text`, async () => {
      const row = await seedUnconfirmedMarked();
      if (pick !== "existing") {
        useStagedSandboxStore.getState().report(pendingSendSurfaceKey(row.id), {
          phase: "staged",
          failure: null,
          createdSandboxId: null,
          createdHostId: null,
          createTaskId: null,
          clientRequestId: pick === "press" ? row.id : "start-once",
        });
      }
      publishAccountBinding();
      endLanding(row);
      await reloadFromMain();
      showMainDraft("draft-1", MESSAGE_CONTENT);
      // Proven present: this window's own draft, on drafts main projects to it.
      vi.stubGlobal("runnerHost", { windows: { windowId: "window-1" } });
      const projection = createDesktopPerWindowProjectionBridge({
        update: () => Promise.resolve(),
      });
      setLandingDraftDesktopProjectionBridge(projection);
      onTestFinished(() => {
        setLandingDraftDesktopProjectionBridge(null);
        projection.dispose();
        vi.unstubAllGlobals();
      });
      const chatId = openTile(row, "tab-1");
      mount();

      await waitFor(() => {
        expect(readOpeningSend(chatId)).toBeNull();
      });
      expect(tileIds("tab-1")).toEqual([SPEC_A.instanceId]);
      const { drafts } = useLandingDraftStore.getState();
      if (pick !== "existing")
        expect(drafts[0].returnedSandbox).toMatchObject({
          clientRequestId: pick === "press" ? null : "start-once",
        });
      expect(drafts.map(({ id }) => id)).toEqual([
        "draft-1",
        typedDraftId(row),
      ]);
      expect(drafts.map((draft) => textOf(draft.content))).toEqual([
        "fix the login bug",
        TYPED,
      ]);
      expect(drafts.map(({ closed }) => closed).at(-1)).toBe(true);
      expect(newBotText()).toBe("");
    });
});
