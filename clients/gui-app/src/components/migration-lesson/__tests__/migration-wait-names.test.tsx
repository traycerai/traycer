import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { listCloudChatsResponseV17Schema } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { ChatRecordSummaryV116 } from "@traycer/protocol/host/epic/chat-records";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { CloudChatSummaryV17 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import {
  defaultTask,
  HOST_ID,
  listOf,
  openTask,
} from "@/components/migration-lesson/test-support/lesson-task-rig";
import type {
  CloudListResponse,
  OpenedTask,
} from "@/components/migration-lesson/test-support/lesson-task-rig";
import {
  lessonSnapshot,
  openRigWithoutRecordsOfTask,
  parsed,
} from "@/stores/epics/open-epic/test-support/migration-lesson-stream-rig";
import { cloudRowOwnedBy } from "@/lib/chats/__tests__/cloud-row-fixtures";
import type { CachedCloudChatList } from "@/lib/chats/cloud-chat-list-cache";
import { cloudChatListQueryKey } from "@/lib/chats/cloud-chat-list-cache";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import {
  beginCloudChatDeletion,
  settleCloudChatDeletion,
  useCloudChatDeletions,
} from "@/lib/chats/cloud-chat-deletions";
import { reconcileCloudChatSummary } from "@/lib/chats/cloud-chat-visibility-cache";
import { patchCachedCloudChatOwnerHost } from "@/lib/chats/chat-tab-ownership";

const FIRST_EPOCH = "wait-names-epoch-1";
const NEXT_EPOCH = "wait-names-epoch-2";
const TASK_ID = "migration-wait-names-task";
const activeObservers = new Set<MutationObserver>();
const environmentArm = vi.hoisted(() => ({
  chats: [] as readonly CloudChatSummaryV17[],
}));
const viewport = vi.hoisted(() => ({ phone: false }));

vi.mock("@/hooks/environment/use-environment-arms", () => ({
  useEnvironmentArmChats: () => environmentArm.chats,
}));

vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>()),
  useIsMobileViewport: () => viewport.phone,
}));

vi.mock("@/components/chat-role-change/ask-what-can-change", () => ({
  AskWhatCanChange: () => null,
}));

function deferredCloudList() {
  let resolve: (response: CloudListResponse) => void = () => {
    throw new Error("cloud list answer was not initialized");
  };
  let reject: (error: HostRpcError) => void = () => {
    throw new Error("cloud list rejection was not initialized");
  };
  const promise = new Promise<CloudListResponse>((complete, fail) => {
    resolve = complete;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function observeAddedName(name: string) {
  let observed = false;
  let tracking = false;
  const includesName = (node: Node): boolean =>
    node.textContent?.includes(name) ?? false;
  const observer = new MutationObserver((records) => {
    if (!tracking) return;
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (includesName(node)) observed = true;
      }
    }
    if (document.body.textContent.includes(name)) observed = true;
  });
  observer.observe(document.body, {
    characterData: true,
    childList: true,
    subtree: true,
  });
  activeObservers.add(observer);
  return {
    start: () => {
      tracking = true;
    },
    stop: () => {
      const records = observer.takeRecords();
      records.forEach((record) => {
        for (const node of record.addedNodes) {
          if (includesName(node)) observed = true;
        }
      });
      if (tracking && document.body.textContent.includes(name)) observed = true;
      observer.disconnect();
      activeObservers.delete(observer);
      return observed;
    },
  };
}

async function replaceWithExpectedSession(task: OpenedTask): Promise<void> {
  const replacement = await openRigWithoutRecordsOfTask(6, task.epicId);
  await act(async () => {
    replacement.transport.send({
      ...lessonSnapshot({ state: "expected" }, NEXT_EPOCH, null),
      migration: {
        state: "running",
        progress: { phase: "upload", chunksDone: 1, chunksTotal: 3 },
      },
    });
    await replacement.rig.handle.flush();
  });
  task.renderAgain({
    sessionHandle: replacement.rig.handle,
    sessionPresentation: null,
  });
  await waitFor(() => {
    expect(task.windowNode()?.getAttribute("data-layout")).toBe("banded");
  });
}

function ownChat(input: {
  readonly chatId: string;
  readonly createdAt: number;
  readonly parentChatId: string | null;
  readonly title: string;
  readonly taskId: string;
  readonly ownerUserId: string;
  readonly isOwnedByViewer: boolean;
}): CloudChatSummaryV17 {
  return {
    ...cloudRowOwnedBy({
      taskId: input.taskId,
      chatId: input.chatId,
      ownerUserId: input.ownerUserId,
      isOwnedByViewer: input.isOwnedByViewer,
      ownerHostId: "lesson-host",
    }),
    createdAt: input.createdAt,
    parentChatId: input.parentChatId,
    title: input.title,
    publicId: null,
  };
}

function ownNineForTask(taskId: string): CloudChatSummaryV17[] {
  const rows: CloudChatSummaryV17[] = [];
  for (let index = 0; index < 9; index += 1) {
    let parentChatId: string | null = null;
    if (index > 0 && index < 4) parentChatId = "chat-0";
    rows.push(
      ownChat({
        chatId: `chat-${String(index)}`,
        createdAt: index,
        parentChatId,
        title: `Conversation ${String(index)}`,
        taskId,
        ownerUserId: "lesson-viewer",
        isOwnedByViewer: true,
      }),
    );
  }
  return rows;
}

function parsedCloudList(chats: readonly CloudChatSummaryV17[]) {
  return listCloudChatsResponseV17Schema.parse({ chats: [...chats] });
}

function recordFor(row: CloudChatSummaryV17): ChatRecordSummaryV116 {
  return {
    chatId: row.identity.chatId,
    ownerUserId: row.identity.ownerUserId,
    originHostId: row.ownerHostId,
    title: row.title ?? "Untitled agent",
    isTitleEditedByUser: false,
    parentChatId: row.parentChatId,
    parentKind: row.parentChatId === null ? "none" : "chat",
    createdAt: row.createdAt,
    updatedAt: row.createdAt,
    archived: row.isArchived,
    archivedAt: row.isArchived ? row.createdAt : null,
    runSettingsSummary: null,
    revision: 1,
    visibility: "private",
    origin: "own",
    docResident: false,
    evicted: false,
    publicId: null,
    pendingMove: false,
    ownerEpoch: 0,
  };
}

async function handOverToLesson(
  task: OpenedTask,
  recordRows: readonly ChatRecordSummaryV116[],
): Promise<HTMLElement | null> {
  const window = task.windowNode();
  task.setListAnswer(() => Promise.resolve(listOf(recordRows)));
  await task.say(
    { state: "due", migratedAt: 87, hideForOtherTasks: "off" },
    "wait-names-epoch-due",
  );
  await task.deliverStateSnapshot("wait-names-epoch-due", "cold", 1);
  await task.refreshList();
  await waitFor(() => {
    expect(
      screen.queryByRole("heading", { name: "Now" }) ??
        screen.queryByRole("tab", { name: "Now" }),
    ).not.toBeNull();
  });
  return window;
}

function rpcError(
  code: "RPC_ERROR" | "FORBIDDEN" | "UNAUTHORIZED" | "E_HOST_UNSUPPORTED",
): HostRpcError {
  return new HostRpcError({
    code,
    message: `test ${code}`,
    requestId: `request-${code}`,
    method: "epic.listCloudChats",
    fatalDetails: null,
  });
}

async function waitForRows(expectedRows: number) {
  await waitFor(() => {
    expect(sideRows("Before")).toHaveLength(expectedRows);
  });
}

function sideRows(side: "Before" | "After" | "Now"): HTMLElement[] {
  return screen
    .queryAllByRole("group", { name: side })
    .flatMap((group) => within(group).getAllByRole("button"));
}

async function openWait(
  rows: readonly CloudChatSummaryV17[],
): Promise<OpenedTask> {
  const task = await openTask({
    ...defaultTask(),
    epicId: TASK_ID,
    firstFrameIsMigration: true,
    cloudListAnswer: () => Promise.resolve(parsedCloudList(rows)),
  });
  await task.saySnapshot(undefined, FIRST_EPOCH, {
    state: "running",
    progress: { phase: "upload", chunksDone: 1, chunksTotal: 3 },
  });
  await task.saySnapshot({ state: "expected" }, NEXT_EPOCH, {
    state: "running",
    progress: { phase: "upload", chunksDone: 1, chunksTotal: 3 },
  });
  await waitFor(() => {
    expect(task.windowNode()?.getAttribute("data-layout")).toBe("banded");
  });
  return task;
}

async function openSmallMigrationTask(
  cloudListAnswer: () => Promise<CloudListResponse>,
): Promise<OpenedTask> {
  const task = await openTask({
    ...defaultTask(),
    epicId: TASK_ID,
    firstFrameIsMigration: true,
    cloudListAnswer,
  });
  await task.saySnapshot(undefined, FIRST_EPOCH, {
    state: "running",
    progress: { phase: "upload", chunksDone: 1, chunksTotal: 3 },
  });
  await waitFor(() => expect(task.windowNode()).not.toBeNull());
  return task;
}

async function waitForCachedCloudRows(
  task: OpenedTask,
  expectedRows: number,
): Promise<void> {
  const key = cloudChatListQueryKey({
    hostId: HOST_ID,
    viewerUserId: "lesson-viewer",
    taskId: TASK_ID,
  });
  await waitFor(() => {
    expect(task.queryClient.getQueryState(key)?.status).toBe("success");
    expect(
      task.queryClient.getQueryData<CachedCloudChatList>(key)?.chats,
    ).toHaveLength(expectedRows);
  });
}

beforeEach(() => {
  useWhatsNewStore.getState().close();
  environmentArm.chats = [];
  viewport.phone = false;
});

afterEach(() => {
  for (const observer of activeObservers) observer.disconnect();
  activeObservers.clear();
  vi.useRealTimers();
  cleanup();
  useWhatsNewStore.getState().close();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useCloudChatDeletions.setState(useCloudChatDeletions.getInitialState(), true);
  environmentArm.chats = [];
  viewport.phone = false;
});

describe("migration wait names", () => {
  it("shows nine own chat names in their old tree and level with grey squares after", async () => {
    const rows = ownNineForTask(TASK_ID);
    await openWait(rows);
    await waitForRows(9);
    const before = sideRows("Before");
    const after = sideRows("After");
    expect(before.map((row) => row.textContent)).toEqual(
      rows.map(({ title }) => title),
    );
    expect(after.map((row) => row.textContent)).toEqual(
      rows.map(({ title }) => title),
    );
    for (const row of after) {
      expect(row.querySelector('[aria-hidden="true"]')?.className).toContain(
        "bg-foreground/15",
      );
    }
  });

  it("shows phone names under both tabs, lights a Before tap under After, and keeps the tab and light through the lesson", async () => {
    viewport.phone = true;
    const rows = ownNineForTask(TASK_ID);
    const task = await openWait(rows);
    const rowsUnderTab = (title: "Before" | "After" | "Now"): HTMLElement[] => {
      const tab = screen.getByRole("tab", { name: title });
      const panelId = tab.getAttribute("aria-controls");
      if (panelId === null) throw new Error(`${title} tab has no panel id`);
      const panel = document.getElementById(panelId);
      if (panel === null) throw new Error(`${title} tab panel is missing`);
      return within(panel).getAllByRole("button");
    };

    const after = screen.getByRole("tab", { name: "After" });
    fireEvent.mouseDown(after);
    await waitFor(() =>
      expect(after.getAttribute("aria-selected")).toBe("true"),
    );
    await waitFor(() =>
      expect(rowsUnderTab("After")).toHaveLength(rows.length),
    );
    const namesAfter = rowsUnderTab("After").map((row) => row.textContent);
    expect(namesAfter).toEqual(rows.map(({ title }) => title));

    const before = screen.getByRole("tab", { name: "Before" });
    fireEvent.mouseDown(before);
    await waitFor(() =>
      expect(before.getAttribute("aria-selected")).toBe("true"),
    );
    const namesBefore = rowsUnderTab("Before").map((row) => row.textContent);
    expect(namesBefore).toEqual(namesAfter);
    const selected = rowsUnderTab("Before").find((row) =>
      row.textContent.includes("Conversation 2"),
    );
    if (selected === undefined) throw new Error("the Before row was not found");
    fireEvent.click(selected);

    await waitFor(() =>
      expect(after.getAttribute("aria-selected")).toBe("true"),
    );
    const litAfter = rowsUnderTab("After").find((row) =>
      row.textContent.includes("Conversation 2"),
    );
    expect(litAfter?.getAttribute("aria-pressed")).toBe("true");

    const window = await handOverToLesson(task, rows.map(recordFor));
    expect(task.windowNode()).toBe(window);
    const now = screen.getByRole("tab", { name: "Now" });
    expect(now.getAttribute("aria-selected")).toBe("true");
    const litNow = rowsUnderTab("Now").find((row) =>
      row.textContent.includes("Conversation 2"),
    );
    expect(litNow?.getAttribute("aria-pressed")).toBe("true");
  });

  it("uses a successful answer that arrived before expected", async () => {
    const rows = ownNineForTask(TASK_ID);
    const task = await openTask({
      ...defaultTask(),
      epicId: TASK_ID,
      firstFrameIsMigration: true,
      cloudListAnswer: () => Promise.resolve(parsedCloudList(rows)),
    });
    expect(task.cloudListCalls()).toBe(1);
    await task.saySnapshot(undefined, FIRST_EPOCH, {
      state: "running",
      progress: { phase: "upload", chunksDone: 1, chunksTotal: 3 },
    });
    await task.saySnapshot({ state: "expected" }, NEXT_EPOCH, {
      state: "running",
      progress: { phase: "upload", chunksDone: 1, chunksTotal: 3 },
    });
    await waitFor(() => expect(sideRows("Before")).toHaveLength(9));
    expect(sideRows("After")).toHaveLength(9);
  });

  it("filters shared, environment, and same-id teammate rows by owner and task", async () => {
    const mine = ownNineForTask(TASK_ID);
    const rows = [
      ...mine,
      ownChat({
        chatId: "shared",
        createdAt: 20,
        parentChatId: null,
        title: "Shared",
        taskId: TASK_ID,
        ownerUserId: "teammate",
        isOwnedByViewer: false,
      }),
      ownChat({
        chatId: "environment",
        createdAt: 21,
        parentChatId: null,
        title: "Environment",
        taskId: TASK_ID,
        ownerUserId: "environment-owner",
        isOwnedByViewer: true,
      }),
      ownChat({
        chatId: "chat-0",
        createdAt: 22,
        parentChatId: null,
        title: "Same id teammate",
        taskId: TASK_ID,
        ownerUserId: "teammate",
        isOwnedByViewer: false,
      }),
      ownChat({
        chatId: "other-task",
        createdAt: 23,
        parentChatId: null,
        title: "Other task",
        taskId: "other-task",
        ownerUserId: "lesson-viewer",
        isOwnedByViewer: true,
      }),
    ];
    await openWait(rows);
    await waitForRows(9);
    expect(sideRows("Before")).toHaveLength(9);
    expect(screen.queryByText("Shared")).toBeNull();
    expect(screen.queryByText("Environment")).toBeNull();
    expect(screen.queryByText("Same id teammate")).toBeNull();
  });

  it("keeps an earlier-session cache grey until the new session answers", async () => {
    const rows = ownNineForTask(TASK_ID);
    const task = await openSmallMigrationTask(() =>
      Promise.resolve(parsedCloudList(rows)),
    );
    await waitForCachedCloudRows(task, 9);
    const callsBeforeReplacement = task.cloudListCalls();
    const nextAnswer = deferredCloudList();
    task.setCloudListAnswer(() => nextAnswer.promise);
    const observed = observeAddedName("Conversation 0");

    observed.start();
    await replaceWithExpectedSession(task);
    await waitFor(() =>
      expect(task.cloudListCalls()).toBe(callsBeforeReplacement + 1),
    );
    await waitForRows(0);
    expect(observed.stop()).toBe(false);
    nextAnswer.resolve(parsedCloudList(rows));
    await waitForCachedCloudRows(task, 9);
    await waitForRows(9);
    expect(task.cloudListCalls()).toBe(callsBeforeReplacement + 1);
  });

  it("does not show an earlier-session cache when the task is made again with the same id", async () => {
    const rows = ownNineForTask(TASK_ID);
    const task = await openWait(rows);
    await waitForCachedCloudRows(task, 9);
    await waitForRows(9);
    await task.changeAccess(null, 1, "wait-names-task-gone");
    await waitFor(() => expect(task.windowNode()).toBeNull());
    const replacementRows = [
      ownChat({
        chatId: "replacement-only-chat",
        createdAt: 1,
        parentChatId: null,
        title: "Replacement answer",
        taskId: TASK_ID,
        ownerUserId: "lesson-viewer",
        isOwnedByViewer: true,
      }),
    ];
    const callsBeforeReplacement = task.cloudListCalls();
    task.setCloudListAnswer(() =>
      Promise.resolve(parsedCloudList(replacementRows)),
    );
    const observed = observeAddedName("Conversation 0");

    observed.start();
    await replaceWithExpectedSession(task);
    await waitForCachedCloudRows(task, 1);
    await waitForRows(1);
    expect(observed.stop()).toBe(false);
    expect(sideRows("After").map((row) => row.textContent)).toEqual([
      "Replacement answer",
    ]);
    expect(task.cloudListCalls()).toBe(callsBeforeReplacement + 1);
  });

  it("ignores an earlier-session cloud answer that arrives after replacement", async () => {
    const rows = ownNineForTask(TASK_ID);
    const held = deferredCloudList();
    const following = deferredCloudList();
    const task = await openSmallMigrationTask(() => held.promise);
    await waitFor(() => expect(task.cloudListCalls()).toBe(1));
    const observed = observeAddedName("Conversation 0");

    observed.start();
    await replaceWithExpectedSession(task);
    task.setCloudListAnswer(() => following.promise);
    held.resolve(parsedCloudList(rows));
    await waitForCachedCloudRows(task, 9);
    await waitForRows(0);
    await waitFor(() => expect(task.cloudListCalls()).toBe(2));
    expect(observed.stop()).toBe(false);
    following.resolve(parsedCloudList(rows));
    await waitForRows(9);
    expect(task.cloudListCalls()).toBe(2);
  });

  it("reads the list again when a read of the earlier session ends during the wait", async () => {
    const rows = ownNineForTask(TASK_ID);
    const task = await openSmallMigrationTask(() =>
      Promise.resolve(parsedCloudList(rows)),
    );
    await waitForCachedCloudRows(task, 9);
    const queryKey = cloudChatListQueryKey({
      hostId: HOST_ID,
      viewerUserId: "lesson-viewer",
      taskId: TASK_ID,
    });
    const callsBeforeOldRead = task.cloudListCalls();
    const oldAnswer = deferredCloudList();
    const currentAnswer = deferredCloudList();
    task.setCloudListAnswer(() => oldAnswer.promise);
    const oldRead = task.queryClient.invalidateQueries({ queryKey });
    await waitFor(() =>
      expect(task.cloudListCalls()).toBe(callsBeforeOldRead + 1),
    );

    const observed = observeAddedName("Conversation 0");
    observed.start();
    await replaceWithExpectedSession(task);
    await waitForRows(0);
    expect(task.cloudListCalls()).toBe(callsBeforeOldRead + 1);

    task.setCloudListAnswer(() => currentAnswer.promise);
    oldAnswer.resolve(parsedCloudList(rows));
    await oldRead;
    await waitFor(() =>
      expect(task.cloudListCalls()).toBe(callsBeforeOldRead + 2),
    );
    await waitForRows(0);
    expect(observed.stop()).toBe(false);

    currentAnswer.resolve(parsedCloudList(rows));
    await waitForCachedCloudRows(task, 9);
    await waitForRows(9);
    expect(task.cloudListCalls()).toBe(callsBeforeOldRead + 2);
  });

  it("asks for nothing more when this session's own read is on its way", async () => {
    const rows = ownNineForTask(TASK_ID);
    const task = await openSmallMigrationTask(() =>
      Promise.resolve(parsedCloudList(rows)),
    );
    await waitForCachedCloudRows(task, 9);
    const callsBeforeReplacement = task.cloudListCalls();
    const currentAnswer = deferredCloudList();
    task.setCloudListAnswer(() => currentAnswer.promise);

    const replacement = await openRigWithoutRecordsOfTask(6, task.epicId);
    await act(async () => {
      replacement.transport.send({
        ...lessonSnapshot(undefined, NEXT_EPOCH, null),
        migration: {
          state: "running",
          progress: { phase: "upload", chunksDone: 1, chunksTotal: 3 },
        },
      });
      await replacement.rig.handle.flush();
    });
    task.renderAgain({
      sessionHandle: replacement.rig.handle,
      sessionPresentation: null,
    });
    await waitFor(() => expect(task.windowNode()).not.toBeNull());
    const queryKey = cloudChatListQueryKey({
      hostId: HOST_ID,
      viewerUserId: "lesson-viewer",
      taskId: TASK_ID,
    });
    const currentRead = task.queryClient.invalidateQueries({ queryKey });
    await waitFor(() =>
      expect(task.cloudListCalls()).toBe(callsBeforeReplacement + 1),
    );
    expect(task.windowNode()?.getAttribute("data-layout")).not.toBe("banded");

    await act(async () => {
      replacement.transport.send({
        ...lessonSnapshot({ state: "expected" }, NEXT_EPOCH, null),
        migration: {
          state: "running",
          progress: { phase: "upload", chunksDone: 1, chunksTotal: 3 },
        },
      });
      await replacement.rig.handle.flush();
    });
    await waitFor(() =>
      expect(task.windowNode()?.getAttribute("data-layout")).toBe("banded"),
    );
    await waitForRows(0);
    expect(task.cloudListCalls()).toBe(callsBeforeReplacement + 1);

    currentAnswer.resolve(parsedCloudList(rows));
    await currentRead;
    await waitForCachedCloudRows(task, 9);
    await waitForRows(9);
    expect(task.cloudListCalls()).toBe(callsBeforeReplacement + 1);
  });

  it.each([
    "held",
    "empty",
    "rpc-error",
    "unsupported",
    "environment-arm",
  ] as const)(
    "keeps progress and grey rows when the cloud list is %s",
    async (outcome) => {
      const held = deferredCloudList();
      let cloudListAnswer: () => Promise<CloudListResponse> = () =>
        Promise.resolve(parsedCloudList([]));
      if (outcome === "held") cloudListAnswer = () => held.promise;
      if (outcome === "rpc-error" || outcome === "environment-arm") {
        cloudListAnswer = () => Promise.reject(rpcError("RPC_ERROR"));
      }
      if (outcome === "unsupported") {
        cloudListAnswer = () => Promise.reject(rpcError("E_HOST_UNSUPPORTED"));
      }
      if (outcome === "environment-arm") {
        environmentArm.chats = [
          ownChat({
            chatId: "arm-only",
            createdAt: 1,
            parentChatId: null,
            title: "Environment arm chat",
            taskId: TASK_ID,
            ownerUserId: "environment-owner",
            isOwnedByViewer: true,
          }),
        ];
      }

      const task = await openTask({
        ...defaultTask(),
        epicId: TASK_ID,
        firstFrameIsMigration: true,
        cloudListAnswer,
      });
      await task.saySnapshot(undefined, FIRST_EPOCH, {
        state: "running",
        progress: { phase: "upload", chunksDone: 1, chunksTotal: 3 },
      });
      await task.saySnapshot({ state: "expected" }, NEXT_EPOCH, {
        state: "running",
        progress: { phase: "upload", chunksDone: 1, chunksTotal: 3 },
      });
      await waitFor(() => {
        expect(task.windowNode()?.getAttribute("data-layout")).toBe("banded");
      });
      await waitForRows(0);
      if (outcome === "held") {
        await waitFor(() => {
          expect(
            task.queryClient.getQueryState(
              cloudChatListQueryKey({
                hostId: HOST_ID,
                viewerUserId: "lesson-viewer",
                taskId: TASK_ID,
              }),
            )?.status,
          ).toBe("pending");
        });
      } else {
        const expectedStatus = outcome === "empty" ? "success" : "error";
        await waitFor(() => {
          expect(
            task.queryClient.getQueryState(
              cloudChatListQueryKey({
                hostId: HOST_ID,
                viewerUserId: "lesson-viewer",
                taskId: TASK_ID,
              }),
            )?.status,
          ).toBe(expectedStatus);
        });
      }
      expect(
        screen.queryByText(/test (RPC_ERROR|E_HOST_UNSUPPORTED)/),
      ).toBeNull();
      await task.sendFrame(
        parsed({
          kind: "migrationProgress",
          authorityEpoch: NEXT_EPOCH,
          epicId: task.epicId,
          phase: "upload",
          chunksDone: 2,
          chunksTotal: 3,
        }),
      );
      expect(
        screen.getByRole("progressbar").getAttribute("aria-valuetext"),
      ).toBe("Upload data 67%");
    },
  );

  it("lights the same name on both sides and toggles it off", async () => {
    const rows = ownNineForTask(TASK_ID);
    await openWait(rows);
    await waitForRows(9);
    const before = sideRows("Before").find((row) =>
      row.textContent.includes("Conversation 2"),
    );
    const after = sideRows("After").find((row) =>
      row.textContent.includes("Conversation 2"),
    );
    if (before === undefined || after === undefined)
      throw new Error("the chat row was not rendered on both sides");
    fireEvent.click(before);
    expect(before.getAttribute("aria-pressed")).toBe("true");
    expect(after.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(after);
    expect(before.getAttribute("aria-pressed")).toBe("false");
    expect(after.getAttribute("aria-pressed")).toBe("false");
  });

  it("lights and toggles a name in the failure window", async () => {
    const rows = ownNineForTask(TASK_ID);
    const task = await openWait(rows);
    await waitForRows(9);
    const before = sideRows("Before").find((row) =>
      row.textContent.includes("Conversation 2"),
    );
    const after = sideRows("After").find((row) =>
      row.textContent.includes("Conversation 2"),
    );
    if (before === undefined || after === undefined)
      throw new Error("the chat row was not rendered on both sides");
    await task.sendFrame(
      parsed({
        kind: "migrationFailed",
        authorityEpoch: NEXT_EPOCH,
        epicId: task.epicId,
        reason: "SOURCE",
      }),
    );
    expect(
      screen.getByRole("heading", { name: "Migration didn't finish" }),
    ).not.toBeNull();
    fireEvent.click(before);
    expect(before.getAttribute("aria-pressed")).toBe("true");
    expect(after.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(after);
    expect(before.getAttribute("aria-pressed")).toBe("false");
    expect(after.getAttribute("aria-pressed")).toBe("false");
  });

  it.each(["RPC_ERROR", "FORBIDDEN", "UNAUTHORIZED"] as const)(
    "shows grey shapes after a %s read failure until the next good answer",
    async (code) => {
      const rows = ownNineForTask(TASK_ID);
      const task = await openWait(rows);
      await waitForRows(9);
      const queryKey = cloudChatListQueryKey({
        hostId: HOST_ID,
        viewerUserId: "lesson-viewer",
        taskId: TASK_ID,
      });

      task.setCloudListAnswer(() => Promise.reject(rpcError(code)));
      await task.queryClient.invalidateQueries({ queryKey });
      await waitFor(() =>
        expect(task.queryClient.getQueryState(queryKey)?.status).toBe("error"),
      );
      await waitForRows(0);

      if (code === "FORBIDDEN") {
        task.setCloudListAnswer(() => Promise.reject(rpcError("RPC_ERROR")));
        await task.queryClient.invalidateQueries({ queryKey });
        await waitFor(() =>
          expect(
            task.queryClient.getQueryState(queryKey)?.errorUpdateCount,
          ).toBe(2),
        );
        await waitForRows(0);
      }

      task.setCloudListAnswer(() => Promise.resolve(parsedCloudList(rows)));
      await task.queryClient.invalidateQueries({ queryKey });
      await waitForRows(9);
    },
  );

  it("shows no names after an empty answer and a failed read while the task is away", async () => {
    const rows = ownNineForTask(TASK_ID);
    const task = await openWait(rows);
    await waitForRows(9);
    const queryKey = cloudChatListQueryKey({
      hostId: HOST_ID,
      viewerUserId: "lesson-viewer",
      taskId: TASK_ID,
    });

    const readsBeforeLeave = task.cloudListCalls();
    task.leave();
    task.setCloudListAnswer(() => Promise.resolve(parsedCloudList([])));
    await task.queryClient.invalidateQueries({ queryKey, refetchType: "all" });
    await waitFor(() => {
      expect(task.cloudListCalls()).toBe(readsBeforeLeave + 1);
      expect(task.queryClient.getQueryState(queryKey)?.status).toBe("success");
      expect(
        task.queryClient.getQueryData<CachedCloudChatList>(queryKey)?.lastRead
          ?.chats,
      ).toHaveLength(0);
    });

    task.setCloudListAnswer(() => Promise.reject(rpcError("RPC_ERROR")));
    await task.queryClient.invalidateQueries({ queryKey, refetchType: "all" });
    await waitFor(() =>
      expect(task.cloudListCalls()).toBe(readsBeforeLeave + 2),
    );
    await waitFor(() =>
      expect(task.queryClient.getQueryState(queryKey)?.status).toBe("error"),
    );
    task.comeBack();
    await waitFor(() =>
      expect(task.windowNode()?.getAttribute("data-layout")).toBe("banded"),
    );
    await waitForRows(0);

    task.setCloudListAnswer(() => Promise.resolve(parsedCloudList(rows)));
    await task.queryClient.invalidateQueries({ queryKey });
    await waitForRows(9);
  });

  it.each(["late sharing reply", "chat move"] as const)(
    "does not revive refused names after a %s update",
    async (update) => {
      const rows = ownNineForTask(TASK_ID);
      const task = await openWait(rows);
      await waitForCachedCloudRows(task, 9);
      await waitForRows(9);
      const chat = rows.at(0);
      if (chat === undefined)
        throw new Error("the expected test row is missing");
      const queryKey = cloudChatListQueryKey({
        hostId: HOST_ID,
        viewerUserId: "lesson-viewer",
        taskId: TASK_ID,
      });
      const observed = observeAddedName("Conversation 0");
      observed.start();

      task.setCloudListAnswer(() => Promise.reject(rpcError("FORBIDDEN")));
      await task.queryClient.invalidateQueries({ queryKey });
      await waitFor(() =>
        expect(task.queryClient.getQueryState(queryKey)?.status).toBe("error"),
      );
      await waitForRows(0);

      if (update === "late sharing reply") {
        act(() => {
          reconcileCloudChatSummary(task.queryClient, {
            hostId: HOST_ID,
            viewerUserId: "lesson-viewer",
            taskId: TASK_ID,
            chats: [{ ...chat, visibility: "private" }],
          });
        });
      } else {
        act(() => {
          patchCachedCloudChatOwnerHost({
            queryClient: task.queryClient,
            epicId: TASK_ID,
            chatId: chat.identity.chatId,
            sourceHostId: chat.ownerHostId,
            ownerHostId: "move-destination-host",
          });
        });
      }

      await waitForCachedCloudRows(task, 9);
      expect(observed.stop()).toBe(false);
      expect(sideRows("Before")).toHaveLength(0);

      task.setCloudListAnswer(() => Promise.resolve(parsedCloudList(rows)));
      await task.queryClient.invalidateQueries({ queryKey });
      await waitForCachedCloudRows(task, 9);
      await waitForRows(9);
    },
  );

  it("does not show a chat only a late sharing reply knows", async () => {
    const rows = ownNineForTask(TASK_ID);
    const task = await openWait(rows);
    await waitForCachedCloudRows(task, 9);
    await waitForRows(9);
    const lateChat = ownChat({
      chatId: "late-shared-chat",
      createdAt: 9,
      parentChatId: null,
      title: "Late shared chat",
      taskId: TASK_ID,
      ownerUserId: "lesson-viewer",
      isOwnedByViewer: true,
    });
    const queryKey = cloudChatListQueryKey({
      hostId: HOST_ID,
      viewerUserId: "lesson-viewer",
      taskId: TASK_ID,
    });
    const observed = observeAddedName("Late shared chat");
    observed.start();

    act(() => {
      reconcileCloudChatSummary(task.queryClient, {
        hostId: HOST_ID,
        viewerUserId: "lesson-viewer",
        taskId: TASK_ID,
        chats: [lateChat],
      });
    });
    await waitForCachedCloudRows(task, 10);
    expect(sideRows("Before")).toHaveLength(9);
    expect(observed.stop()).toBe(false);
    expect(screen.queryByText("Late shared chat")).toBeNull();

    const answeredRows = [...rows, lateChat];
    task.setCloudListAnswer(() =>
      Promise.resolve(parsedCloudList(answeredRows)),
    );
    await task.queryClient.invalidateQueries({ queryKey });
    await waitForCachedCloudRows(task, 10);
    await waitForRows(10);
    expect(
      sideRows("Before").some((row) =>
        row.textContent.includes("Late shared chat"),
      ),
    ).toBe(true);
  });

  it("keeps migration progress when only archived chats are listed", async () => {
    const archived = ownNineForTask(TASK_ID).map((row) => ({
      ...row,
      isArchived: true,
    }));
    const task = await openWait(archived);
    await waitForCachedCloudRows(task, 9);
    await waitForRows(0);
    expect(screen.getByRole("progressbar")).not.toBeNull();
  });

  it("brings a chat back on both sides when its pending delete is cancelled", async () => {
    const rows = ownNineForTask(TASK_ID);
    const task = await openWait(rows);
    await waitForRows(9);
    const requests = task.cloudListCalls();
    const deleted = rows.at(4);
    if (deleted === undefined)
      throw new Error("the expected test row is missing");
    let token = "";
    act(() => {
      token = beginCloudChatDeletion({
        taskId: task.epicId,
        ownerUserId: "lesson-viewer",
        ownerHostId: deleted.ownerHostId,
        chatId: deleted.identity.chatId,
      });
    });
    await waitFor(() => {
      expect(sideRows("Before")).toHaveLength(8);
      expect(sideRows("After")).toHaveLength(8);
    });
    act(() => settleCloudChatDeletion(token, false));
    await waitFor(() => {
      expect(sideRows("Before")).toHaveLength(9);
      expect(sideRows("After")).toHaveLength(9);
    });
    expect(task.cloudListCalls()).toBe(requests);
  });

  it("shows added, renamed, and removed chats from the next list answer", async () => {
    const rows = ownNineForTask(TASK_ID);
    const task = await openWait(rows);
    await waitForRows(9);
    const updated = [
      ...rows
        .filter(({ identity }) => identity.chatId !== "chat-3")
        .map((row) =>
          row.identity.chatId === "chat-4"
            ? { ...row, title: "Renamed conversation" }
            : row,
        ),
      ownChat({
        chatId: "inserted",
        createdAt: 3.5,
        parentChatId: null,
        title: "Inserted conversation",
        taskId: TASK_ID,
        ownerUserId: "lesson-viewer",
        isOwnedByViewer: true,
      }),
    ];
    task.setCloudListAnswer(() => Promise.resolve(parsedCloudList(updated)));
    await task.queryClient.invalidateQueries();
    await waitFor(() => {
      expect(sideRows("Before")).toHaveLength(9);
      expect(screen.getAllByText("Renamed conversation")).toHaveLength(2);
      expect(screen.queryByText("Conversation 3")).toBeNull();
    });
    const names = [
      "Conversation 0",
      "Conversation 1",
      "Conversation 2",
      "Inserted conversation",
      "Renamed conversation",
      "Conversation 5",
      "Conversation 6",
      "Conversation 7",
      "Conversation 8",
    ];
    expect(sideRows("Before").map((row) => row.textContent)).toEqual(names);
    expect(sideRows("After").map((row) => row.textContent)).toEqual(names);
  });

  it("keeps names when Retry opens a new connection", async () => {
    const rows = ownNineForTask(TASK_ID);
    const task = await openWait(rows);
    await waitForRows(9);
    await task.sendFrame(
      parsed({
        kind: "migrationFailed",
        authorityEpoch: NEXT_EPOCH,
        epicId: task.epicId,
        reason: "SOURCE",
      }),
    );
    expect(
      screen.getByRole("heading", { name: "Migration didn't finish" }),
    ).not.toBeNull();
    await waitForRows(9);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(task.retries()).toHaveLength(1));
    await act(async () => {
      task.retries()[0].accept();
      await task.rig.handle.flush();
    });
    await replaceWithExpectedSession(task);
    await waitForCachedCloudRows(task, 9);
    await waitFor(() => expect(sideRows("Before")).toHaveLength(9));
  });

  it("keeps names when Retry continues on the same connection", async () => {
    const rows = ownNineForTask(TASK_ID);
    const task = await openWait(rows);
    const window = task.windowNode();
    await task.sendFrame(
      parsed({
        kind: "migrationFailed",
        authorityEpoch: NEXT_EPOCH,
        epicId: task.epicId,
        reason: "SOURCE",
      }),
    );
    expect(
      screen.getByRole("heading", { name: "Migration didn't finish" }),
    ).not.toBeNull();
    await waitForRows(9);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(task.retries()).toHaveLength(1));
    expect(sideRows("Before")).toHaveLength(9);
    await act(async () => {
      task.retries()[0].accept();
      await task.rig.handle.flush();
    });
    await task.sendFrame(
      parsed({
        kind: "migrationStarted",
        authorityEpoch: NEXT_EPOCH,
        epicId: task.epicId,
      }),
    );
    expect(task.windowNode()).toBe(window);
    expect(sideRows("Before")).toHaveLength(9);
    await task.sendFrame(
      parsed({
        kind: "migrationProgress",
        authorityEpoch: NEXT_EPOCH,
        epicId: task.epicId,
        phase: "finalize",
        chunksDone: 3,
        chunksTotal: 3,
      }),
    );
    expect(screen.getByText("Finalize")).not.toBeNull();
    expect(sideRows("Before")).toHaveLength(9);
  });

  it("removes the previous person's names when another person signs in", async () => {
    const rows = ownNineForTask(TASK_ID);
    await openWait(rows);
    await waitForRows(9);
    const observed = observeAddedName("Conversation 0");
    observed.start();
    act(() => {
      useAuthStore.setState({
        contextMetadata: { userId: "viewer-2", username: "viewer-2" },
      });
    });
    await waitFor(() => expect(sideRows("Before")).toHaveLength(0));
    expect(observed.stop()).toBe(false);
    expect(screen.queryByText("Conversation 0")).toBeNull();
  });

  it("removes names as soon as cloud authorization is lost", async () => {
    const rows = ownNineForTask(TASK_ID);
    await openWait(rows);
    await waitForRows(9);
    act(() => useAuthStore.setState({ status: "unverified" }));
    await waitFor(() => expect(sideRows("Before")).toHaveLength(0));
  });

  it("does not add cloud-list requests during a long wait with expected", async () => {
    const task = await openTask({
      ...defaultTask(),
      firstFrameIsMigration: true,
    });
    await task.saySnapshot(undefined, FIRST_EPOCH, {
      state: "running",
      progress: { phase: "upload", chunksDone: 1, chunksTotal: 3 },
    });
    await waitFor(() => expect(task.cloudListCalls()).toBeGreaterThan(0));
    const requests = task.cloudListCalls();
    await task.saySnapshot({ state: "expected" }, NEXT_EPOCH, {
      state: "running",
      progress: { phase: "upload", chunksDone: 1, chunksTotal: 3 },
    });
    await waitFor(() =>
      expect(task.windowNode()?.getAttribute("data-layout")).toBe("banded"),
    );
    expect(task.cloudListCalls()).toBe(requests);
    task.leave();
    vi.useFakeTimers();
    task.comeBack();
    expect(task.windowNode()?.getAttribute("data-layout")).toBe("banded");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(90_000);
    });
    expect(task.cloudListCalls()).toBe(requests);
  });

  it("reads an older list once and stays grey when that read fails", async () => {
    const rows = ownNineForTask(TASK_ID);
    const task = await openSmallMigrationTask(() =>
      Promise.resolve(parsedCloudList(rows)),
    );
    await waitForCachedCloudRows(task, 9);
    const held = deferredCloudList();
    task.setCloudListAnswer(() => held.promise);
    await replaceWithExpectedSession(task);
    await waitFor(() => expect(task.cloudListCalls()).toBe(2));

    task.leave();
    vi.useFakeTimers();
    task.comeBack();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(task.windowNode()?.getAttribute("data-layout")).toBe("banded");
    const requests = task.cloudListCalls();

    held.reject(rpcError("RPC_ERROR"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const queryKey = cloudChatListQueryKey({
      hostId: HOST_ID,
      viewerUserId: "lesson-viewer",
      taskId: TASK_ID,
    });
    expect(task.queryClient.getQueryState(queryKey)?.status).toBe("error");
    expect(sideRows("Before")).toHaveLength(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(90_000);
    });
    expect(task.cloudListCalls()).toBe(requests);
    expect(sideRows("Before")).toHaveLength(0);
  });

  it("does not add cloud-list requests during a long wait without expected", async () => {
    const task = await openTask({
      ...defaultTask(),
      firstFrameIsMigration: true,
    });
    await task.saySnapshot(undefined, FIRST_EPOCH, {
      state: "running",
      progress: { phase: "upload", chunksDone: 1, chunksTotal: 3 },
    });
    await waitFor(() => expect(task.cloudListCalls()).toBeGreaterThan(0));
    const requests = task.cloudListCalls();
    task.leave();
    vi.useFakeTimers();
    task.comeBack();
    expect(task.windowNode()).not.toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(90_000);
    });
    expect(task.cloudListCalls()).toBe(requests);
  });

  it("restores names and the selected row after leaving and returning", async () => {
    const rows = ownNineForTask(TASK_ID);
    const task = await openWait(rows);
    await waitForRows(9);
    const selected = sideRows("Before").find((row) =>
      row.textContent.includes("Conversation 2"),
    );
    if (selected === undefined)
      throw new Error("the selected row was not rendered");
    fireEvent.click(selected);
    task.leave();
    task.comeBack();
    await waitFor(() => {
      expect(sideRows("Before")).toHaveLength(9);
      expect(
        sideRows("Before")
          .find((row) => row.textContent.includes("Conversation 2"))
          ?.getAttribute("aria-pressed"),
      ).toBe("true");
    });
  });

  it("keeps a selected chat lit through handover and ignores a later cloud answer", async () => {
    const rows = ownNineForTask(TASK_ID);
    const task = await openWait(rows);
    const selected = sideRows("Before").find((row) =>
      row.textContent.includes("Conversation 2"),
    );
    if (selected === undefined)
      throw new Error("the selected row was not rendered");
    fireEvent.click(selected);
    expect(selected.getAttribute("aria-pressed")).toBe("true");

    const recordRows = [
      ...rows,
      ownChat({
        chatId: "record-added-at-handover",
        createdAt: 9,
        parentChatId: null,
        title: "Added at handover",
        taskId: TASK_ID,
        ownerUserId: "lesson-viewer",
        isOwnedByViewer: true,
      }),
    ];
    const window = await handOverToLesson(task, recordRows.map(recordFor));
    expect(task.windowNode()).toBe(window);
    expect(
      sideRows("Now")
        .find((row) => row.textContent.includes("Conversation 2"))
        ?.getAttribute("aria-pressed"),
    ).toBe("true");
    expect(sideRows("Now")).toHaveLength(recordRows.length);

    const callsBefore = task.cloudListCalls();
    task.setCloudListAnswer(() =>
      Promise.resolve(
        parsedCloudList([
          ...rows,
          ownChat({
            chatId: "cloud-added-after-lesson",
            createdAt: 10,
            parentChatId: null,
            title: "Cloud answer after lesson",
            taskId: TASK_ID,
            ownerUserId: "lesson-viewer",
            isOwnedByViewer: true,
          }),
        ]),
      ),
    );
    await task.queryClient.invalidateQueries({
      queryKey: cloudChatListQueryKey({
        hostId: HOST_ID,
        viewerUserId: "lesson-viewer",
        taskId: TASK_ID,
      }),
    });
    await waitFor(() =>
      expect(task.cloudListCalls()).toBeGreaterThan(callsBefore),
    );
    expect(screen.queryByText("Cloud answer after lesson")).toBeNull();
    expect(task.windowNode()).toBe(window);
    expect(
      sideRows("Now")
        .find((row) => row.textContent.includes("Conversation 2"))
        ?.getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("keeps a lit worker visible under its open bot after handover", async () => {
    const rows = ownNineForTask(TASK_ID);
    const task = await openWait(rows);
    const selected = sideRows("Before").find((row) =>
      row.textContent.includes("Conversation 2"),
    );
    if (selected === undefined)
      throw new Error("the selected row was not rendered");
    fireEvent.click(selected);
    expect(selected.getAttribute("aria-pressed")).toBe("true");

    const selectedChat = rows.find((row) => row.identity.chatId === "chat-2");
    if (selectedChat === undefined)
      throw new Error("the selected chat was not in the list");
    const workerBot = ownChat({
      chatId: "lesson-worker-bot",
      createdAt: 1,
      parentChatId: null,
      title: "Worker bot",
      taskId: TASK_ID,
      ownerUserId: "lesson-viewer",
      isOwnedByViewer: true,
    });
    const closedBot = ownChat({
      chatId: "lesson-closed-bot",
      createdAt: 10,
      parentChatId: null,
      title: "Closed bot",
      taskId: TASK_ID,
      ownerUserId: "lesson-viewer",
      isOwnedByViewer: true,
    });
    const otherWorker = ownChat({
      chatId: "lesson-other-worker",
      createdAt: 11,
      parentChatId: closedBot.identity.chatId,
      title: "Other worker",
      taskId: TASK_ID,
      ownerUserId: "lesson-viewer",
      isOwnedByViewer: true,
    });
    const recordRows = [
      ...rows
        .filter((row) => row.identity.chatId !== selectedChat.identity.chatId)
        .map(recordFor),
      { ...recordFor(workerBot), chatKind: "bot" as const },
      {
        ...recordFor(selectedChat),
        parentChatId: workerBot.identity.chatId,
        parentKind: "chat" as const,
        chatKind: "agent" as const,
      },
      { ...recordFor(closedBot), chatKind: "bot" as const },
      {
        ...recordFor(otherWorker),
        parentKind: "chat" as const,
        chatKind: "agent" as const,
      },
    ];
    const window = await handOverToLesson(task, recordRows);
    expect(task.windowNode()).toBe(window);
    expect(
      sideRows("Now")
        .find((row) => row.textContent.includes("Conversation 2"))
        ?.getAttribute("aria-pressed"),
    ).toBe("true");
    const nowRows = sideRows("Now");
    const workerBotIndex = nowRows.findIndex((row) =>
      row.textContent.includes("Worker bot"),
    );
    const closedBotIndex = nowRows.findIndex((row) =>
      row.textContent.includes("Closed bot"),
    );
    expect(nowRows[workerBotIndex + 1]?.getAttribute("aria-expanded")).toBe(
      "true",
    );
    expect(nowRows[closedBotIndex + 1]?.getAttribute("aria-expanded")).toBe(
      "false",
    );
  });

  it("keeps the small migration window when expected is absent", async () => {
    const task = await openTask({
      ...defaultTask(),
      firstFrameIsMigration: true,
    });
    await task.saySnapshot(undefined, FIRST_EPOCH, {
      state: "running",
      progress: { phase: "upload", chunksDone: 1, chunksTotal: 3 },
    });
    expect(task.windowNode()?.getAttribute("data-layout")).toBeNull();
    expect(screen.queryByText("Conversation 0")).toBeNull();
  });

  it.each(["pending", "failure", "success"] as const)(
    "keeps the migration steps and lesson handover identical with a %s cloud list",
    async (listState) => {
      const rows = ownNineForTask(TASK_ID);
      const held = deferredCloudList();
      let cloudListAnswer: () => Promise<CloudListResponse> = () =>
        Promise.resolve(parsedCloudList(rows));
      if (listState === "pending") cloudListAnswer = () => held.promise;
      if (listState === "failure") {
        cloudListAnswer = () => Promise.reject(rpcError("RPC_ERROR"));
      }
      const task = await openTask({
        ...defaultTask(),
        epicId: TASK_ID,
        firstFrameIsMigration: true,
        cloudListAnswer,
      });
      await task.saySnapshot(undefined, FIRST_EPOCH, {
        state: "running",
        progress: { phase: "upload", chunksDone: 1, chunksTotal: 3 },
      });
      await task.saySnapshot({ state: "expected" }, NEXT_EPOCH, {
        state: "running",
        progress: { phase: "upload", chunksDone: 1, chunksTotal: 3 },
      });
      const window = task.windowNode();
      expect(window?.getAttribute("data-layout")).toBe("banded");
      await task.sendFrame(
        parsed({
          kind: "migrationProgress",
          authorityEpoch: NEXT_EPOCH,
          epicId: task.epicId,
          phase: "finalize",
          chunksDone: 3,
          chunksTotal: 3,
        }),
      );
      expect(screen.getByText("Finalize")).not.toBeNull();
      if (listState === "success") await waitForRows(9);
      else await waitForRows(0);

      await task.saySnapshot(
        { state: "due", migratedAt: 89, hideForOtherTasks: "off" },
        "wait-names-epoch-m10-due",
        null,
      );
      await task.deliverStateSnapshot("wait-names-epoch-m10-due", "cold", 1);
      await task.refreshList();
      await waitFor(() =>
        expect(screen.getByRole("heading", { name: "Now" })).not.toBeNull(),
      );
      expect(task.windowNode()).toBe(window);
      expect(screen.getByRole("button", { name: "Continue" })).not.toBeNull();
    },
  );
});
