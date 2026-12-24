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
  recoveryDraftIdOf,
  reloadFromMain,
  seedMarkedClaim,
  seedRefusedMarkedRow,
  seedUnconfirmedMarked,
  servedPending,
  usePendingSandboxSendStore,
  useStagedSandboxStore,
  type MarkedRow,
} from "./marked-pending-send-harness";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { pendingSandboxSendChatId } from "@traycer-clients/shared/sandboxes/pending-sandbox-send-ids";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import { syncDraftOwnerFromAuth } from "@/lib/persist/draft-owner";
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

describe("a desktop send whose text is elsewhere already", () => {
  it("closes the tile when a later send took its draft, and keeps no copy of the typed text", async () => {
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
    expect(newBotText()).toBe("");
  });

  it("closes the tile when its own draft is still there, and adds nothing to it", async () => {
    const row = await seedUnconfirmedMarked();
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
    expect(
      useLandingDraftStore
        .getState()
        .drafts.map((draft) => textOf(draft.content)),
    ).toEqual(["fix the login bug"]);
    expect(newBotText()).toBe("");
  });
});
