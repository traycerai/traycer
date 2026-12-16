import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
} from "vitest";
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
import {
  PendingTask,
  clearTaskReservations,
  pendingTasks,
  taskReservationsSnapshot,
  type TaskLaunchIds,
} from "@/stores/home/pending-task";
import {
  SENDING_HOST_ID as HOST_ID,
  SENDING_USER_ID,
  sendingAttempt,
  sendingBeginInput as beginInput,
  textDocument as text,
} from "./sending-draft-fixture";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  __resetTabSyncCoordinatorForTesting,
  installTabSyncCoordinator,
} from "@/lib/tab-sync/tab-sync-coordinator";
import { getHeaderTabs } from "@/stores/tabs/use-header-tabs";

let draftId = "";
let restored: JsonContent[][] = [];
let pending: PendingTask;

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
    const draftAttempt = sendingAttempt(draftId, content);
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
    const scope = {
      hostId: HOST_ID,
      userId: SENDING_USER_ID,
      epicId: ids.epicId,
    };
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
    const draftAttempt = sendingAttempt(draftId, content);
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

  it("reuses its ids for an unchanged Retry after an upload failure, which made no create", () => {
    const content = text("hello");
    expect(pending.begin(beginInput(content))).toBe(true);
    const first = reservedIds();
    const draftAttempt = sendingAttempt(draftId, content);
    pending.attach(draftAttempt, HOST_ID);
    pending.missingImages(draftAttempt, ["hash-1"]);

    pending.finish(draftAttempt);

    expect(pending.view.getState()?.failed).toBe(true);
    expect(taskReservationsSnapshot().has(draftId)).toBe(false);
    expect(
      selectInitialChatHandoff(useInitialChatHandoffStore.getState(), {
        hostId: HOST_ID,
        userId: SENDING_USER_ID,
        epicId: first.epicId,
      }),
    ).toBeNull();

    expect(pending.begin(beginInput(content))).toBe(true);
    expect(reservedIds()).toEqual(first);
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
