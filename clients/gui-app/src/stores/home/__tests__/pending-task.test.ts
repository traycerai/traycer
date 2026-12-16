import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
} from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { NEW_TASK_PRESTART_TARGET } from "@/lib/epics/new-chat-prestart";
import { UNTITLED_EPIC_TITLE } from "@/lib/display-title";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  selectInitialChatHandoff,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import type { DraftSubmissionAttempt } from "@/stores/home/draft-runtime-registry";
import {
  PendingTask,
  clearTaskReservations,
  pendingTasks,
  taskReservationsSnapshot,
  type TaskBeginInput,
  type TaskLaunchIds,
} from "@/stores/home/pending-task";
import { pendingTaskStores } from "@/stores/home/pending-task-stores";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  __resetTabSyncCoordinatorForTesting,
  installTabSyncCoordinator,
} from "@/lib/tab-sync/tab-sync-coordinator";
import { getHeaderTabs } from "@/stores/tabs/use-header-tabs";

const HOST_ID = "host-1";
const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "codex",
  model: "gpt-5-codex",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

function text(value: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: value }] }],
  };
}

let draftId = "";
let restored: JsonContent[][] = [];
let pending: PendingTask;

function beginInput(content: JsonContent): TaskBeginInput {
  return {
    content,
    hostId: HOST_ID,
    account: { type: "PERSONAL" },
    userId: "user-1",
    launch: {
      target: NEW_TASK_PRESTART_TARGET,
      settings: SETTINGS,
      workspaceMode: "inherit",
      worktreeIntent: null,
      workspaceFolders: [],
    },
    takeLaunchIds: () => ({
      epicId: crypto.randomUUID(),
      chatId: crypto.randomUUID(),
      close: () => undefined,
    }),
    saveHandoff: (ids: TaskLaunchIds) => {
      useInitialChatHandoffStore.getState().register({
        hostId: HOST_ID,
        userId: "user-1",
        epicId: ids.epicId,
        chatId: ids.chatId,
        content,
        settings: SETTINGS,
        worktreeIntent: null,
        placement: null,
        opensNewTask: true,
        messageId: ids.messageId,
        clientActionId: ids.clientActionId,
        createdAt: 1,
      });
      return true;
    },
    stores: pendingTaskStores,
  };
}

function attempt(content: JsonContent): DraftSubmissionAttempt {
  return {
    id: "attempt-1",
    draftId,
    content,
    contentRevision: 1,
    placement: {
      refKey: `draft:${draftId}`,
      activeItemId: null,
      focusedRefKey: null,
      layoutRevision: "test",
    },
    attachmentRoots: new Set(),
    abortController: new AbortController(),
    settlementGeneration: 0,
    onSettled: null,
    createStarted: false,
  };
}

function reservedIds(): TaskLaunchIds {
  const reservation = taskReservationsSnapshot().get(draftId);
  if (reservation === undefined) throw new Error("expected a reservation");
  return reservation;
}

beforeEach(() => {
  useInitialChatHandoffStore.getState().resetForTests();
  draftId = `pending-task-draft-${crypto.randomUUID()}`;
  restored = [];
  pending = new PendingTask(draftId, (paragraphs) => {
    restored.push(paragraphs);
  });
});

afterEach(() => {
  clearTaskReservations();
  pendingTasks.setState(new Map(), true);
});

describe("PendingTask's reserved task", () => {
  it("gives its attempt the ids fixed at the press, and a new message new ones", () => {
    const content = text("hello");
    expect(pending.begin(beginInput(content))).toBe(true);
    const first = reservedIds();
    const draftAttempt = attempt(content);
    pending.attach(draftAttempt, HOST_ID);

    const launch = pending.launch(draftAttempt, () => {
      throw new Error("the attempt must take the press's ids");
    });
    expect(launch).toMatchObject({
      epicId: first.epicId,
      chatId: first.chatId,
      tabId: first.tabId,
      messageId: first.messageId,
      clientActionId: first.clientActionId,
    });

    pending.edit();
    expect(taskReservationsSnapshot().has(draftId)).toBe(false);
    expect(pending.begin(beginInput(text("another")))).toBe(true);
    expect(reservedIds()).not.toMatchObject({ epicId: first.epicId });
    expect(reservedIds().tabId).not.toBe(first.tabId);
  });

  it("releases the reservation and the canvas record when the send fails, handing back what was typed in the task", () => {
    const content = text("hello");
    expect(pending.begin(beginInput(content))).toBe(true);
    const ids = reservedIds();
    expect(useEpicCanvasStore.getState().tabsById[ids.tabId]).toBeDefined();
    const scope = { hostId: HOST_ID, userId: "user-1", epicId: ids.epicId };
    useInitialChatHandoffStore
      .getState()
      .attachFollowUps(scope, ids.chatId, ids.messageId, [
        { text: "queued", messageId: "f-1", clientActionId: "fc-1" },
      ]);
    useComposerDraftStore
      .getState()
      .setSnapshot(
        { epicId: ids.epicId, chatId: ids.chatId },
        text("unfinished"),
        null,
      );
    const draftAttempt = attempt(content);
    pending.attach(draftAttempt, HOST_ID);

    pending.finish(draftAttempt);

    expect(taskReservationsSnapshot().has(draftId)).toBe(false);
    const canvas = useEpicCanvasStore.getState();
    expect(canvas.tabsById[ids.tabId]).toBeUndefined();
    expect(canvas.canvasByTabId[ids.tabId]).toBeUndefined();
    expect(
      selectInitialChatHandoff(useInitialChatHandoffStore.getState(), scope),
    ).toBeNull();
    expect(
      readComposerDraftSnapshot({ epicId: ids.epicId, chatId: ids.chatId })
        .content,
    ).not.toEqual(text("unfinished"));
    expect(restored).toEqual([
      [
        { type: "paragraph", content: [{ type: "text", text: "queued" }] },
        { type: "paragraph", content: [{ type: "text", text: "unfinished" }] },
      ],
    ]);
    expect(pending.view.getState()?.failed).toBe(true);
  });

  it("names a sending draft's header tab as the untitled task", async () => {
    installTabSyncCoordinator({ readyPromise: Promise.resolve() });
    onTestFinished(__resetTabSyncCoordinatorForTesting);
    await Promise.resolve();
    await Promise.resolve();
    const id = useLandingDraftStore.getState().createDraft(null);
    draftId = id;
    pending = new PendingTask(id, () => undefined);
    const nameOf = (): string | undefined =>
      getHeaderTabs().find((tab) => tab.kind === "draft" && tab.id === id)
        ?.name;
    const before = nameOf();
    expect(before).not.toBe(UNTITLED_EPIC_TITLE);

    pending.begin(beginInput(text("hello")));

    expect(nameOf()).toBe(UNTITLED_EPIC_TITLE);
  });
});
