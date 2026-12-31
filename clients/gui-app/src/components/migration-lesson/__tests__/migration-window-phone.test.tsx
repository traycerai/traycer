import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ChatRecordSummaryV116 } from "@traycer/protocol/host/epic/chat-records";
import { listCloudChatsResponseV17Schema } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { cloudRowOwnedBy } from "@/lib/chats/__tests__/cloud-row-fixtures";
import {
  defaultTask,
  listOf,
  openTask,
  type CloudListResponse,
  type WindowTaskOptions,
} from "@/components/migration-lesson/test-support/lesson-task-rig";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { setPhoneLayoutOnly } from "@/lib/mobile-app";
import { parsed } from "@/stores/epics/open-epic/test-support/migration-lesson-stream-rig";

const viewport = vi.hoisted(() => ({ phone: false }));
vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>();
  const mobileApp = await import("@/lib/mobile-app");
  return {
    ...original,
    useIsMobileViewport: () => viewport.phone || mobileApp.isPhoneLayoutOnly(),
  };
});
vi.mock("@/components/chat-role-change/ask-what-can-change", () => ({
  AskWhatCanChange: () => null,
}));
vi.mock("@/components/task-bots/task-panel/use-not-updated-words", () => ({
  useNotUpdatedWords: () => ({
    line: "Not updated yet",
    notice: "",
    openThere: "Open this task there to update it.",
  }),
}));

const EPOCH = "lesson-epoch-1";
let nextMigration = 1_000;
let leaveTask: (() => void) | null = null;

function pressTab(tab: HTMLElement): void {
  fireEvent.mouseDown(tab);
}

function panelOf(tab: HTMLElement): HTMLElement {
  const id = tab.getAttribute("aria-controls");
  if (id === null) throw new Error("tab has no panel id");
  const panel = document.getElementById(id);
  if (panel === null) throw new Error("tab panel is missing");
  return panel;
}

function record(
  chatId: string,
  options: Partial<ChatRecordSummaryV116>,
): ChatRecordSummaryV116 {
  return {
    chatId,
    ownerUserId: "lesson-viewer",
    originHostId: "mock-local-host",
    title: chatId,
    isTitleEditedByUser: false,
    parentChatId: null,
    parentKind: "none",
    createdAt: 10,
    updatedAt: 11,
    archived: false,
    archivedAt: null,
    runSettingsSummary: null,
    revision: 1,
    visibility: "private",
    origin: "own",
    docResident: false,
    evicted: false,
    publicId: null,
    pendingMove: false,
    ownerEpoch: 0,
    ...options,
  };
}

const foldedWorker = record("worker", {
  chatKind: "agent",
  parentChatId: "bot",
  parentKind: "chat",
  oldHistory: {
    version: 1,
    state: "folded",
    messageId: "lesson-message",
    at: 10,
    parentBefore: null,
  },
});

async function openLesson(options: WindowTaskOptions) {
  const task = await openTask(options);
  leaveTask = task.leave;
  await task.waitForWholeList();
  await task.say(
    { state: "due", migratedAt: nextMigration, hideForOtherTasks: "off" },
    EPOCH,
  );
  nextMigration += 1;
  await waitFor(() => expect(task.windowNode()).not.toBeNull());
  return task;
}

async function openPhoneWait() {
  const task = await openTask({
    ...defaultTask(),
    firstFrameIsMigration: true,
  });
  leaveTask = task.leave;
  await task.waitForWholeList();
  await task.saySnapshot({ state: "expected" }, EPOCH, {
    state: "running",
    progress: { phase: "upload", chunksDone: 1, chunksTotal: 3 },
  });
  const windowNode = task.windowNode();
  if (windowNode === null) throw new Error("migration wait did not open");
  return { task, windowNode };
}

beforeEach(() => {
  window.localStorage.clear();
  useWhatsNewStore.getState().close();
});

afterEach(() => {
  leaveTask?.();
  leaveTask = null;
  cleanup();
  viewport.phone = false;
  setPhoneLayoutOnly(false);
  window.localStorage.clear();
  useWhatsNewStore.getState().close();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

describe("the migration window on a phone", () => {
  it.each([
    { name: "a narrow window", installed: false },
    { name: "the installed app at a wide width", installed: true },
  ])("shows one accessible tab at a time in $name", async ({ installed }) => {
    act(() => {
      viewport.phone = !installed;
      setPhoneLayoutOnly(installed);
    });
    const bot = record("bot", { chatKind: "bot" });
    const task = await openLesson({
      ...defaultTask(),
      listAnswer: () => Promise.resolve(listOf([bot])),
    });
    const windowNode = task.windowNode();
    if (windowNode === null) throw new Error("lesson window did not open");

    screen.getByRole("tablist");
    const before = screen.getByRole("tab", { name: /^Before/ });
    const now = screen.getByRole("tab", { name: /^Now/ });
    expect(before.textContent).toContain("1 chat");
    expect(now.textContent).toContain("1 bot");
    expect(now.getAttribute("aria-selected")).toBe("true");
    expect(before.getAttribute("aria-selected")).toBe("false");
    expect(screen.queryByRole("group", { name: "Before" })).toBeNull();
  });

  it("uses two desktop halves without tabs", async () => {
    viewport.phone = false;
    const bot = record("bot", { chatKind: "bot" });
    await openLesson({
      ...defaultTask(),
      listAnswer: () => Promise.resolve(listOf([bot, foldedWorker])),
    });
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(
      screen.getAllByRole("group", { name: "Before" }).length,
    ).toBeGreaterThan(0);
    expect(
      screen.getAllByRole("group", { name: "Now" }).length,
    ).toBeGreaterThan(0);
  });

  it.each([
    { name: "a narrow window", installed: false },
    { name: "the installed app at 1024 pixels", installed: true },
  ])(
    "opens and lights a folded worker under Now in $name",
    async ({ installed }) => {
      act(() => {
        viewport.phone = !installed;
        setPhoneLayoutOnly(installed);
      });
      const bot = record("bot", { chatKind: "bot" });
      const task = await openLesson({
        ...defaultTask(),
        listAnswer: () => Promise.resolve(listOf([bot, foldedWorker])),
      });
      const before = screen.getByRole("tab", { name: /Before/ });
      pressTab(before);
      await waitFor(() =>
        expect(before.getAttribute("aria-selected")).toBe("true"),
      );
      const beforePanel = within(panelOf(before));
      const beforeWorker = beforePanel.getByRole("button", { name: "worker" });
      fireEvent.click(beforeWorker);
      await waitFor(() =>
        expect(
          screen
            .getByRole("tab", { name: /Now/ })
            .getAttribute("aria-selected"),
        ).toBe("true"),
      );
      const now = screen.getByRole("tab", { name: /Now/ });
      expect(
        within(panelOf(now))
          .getByRole("button", { name: "worker" })
          .getAttribute("aria-pressed"),
      ).toBe("true");
      expect(task.windowNode()?.hasAttribute("data-fills-screen")).toBe(true);
    },
  );

  it("keeps the chosen tab and window from the wait through a failure and the lesson", async () => {
    act(() => {
      viewport.phone = true;
    });
    const { task, windowNode } = await openPhoneWait();
    const before = screen.getByRole("tab", { name: /^Before/ });
    const after = screen.getByRole("tab", { name: "After" });
    expect(after.textContent).toBe("After");
    pressTab(before);
    await waitFor(() =>
      expect(before.getAttribute("aria-selected")).toBe("true"),
    );
    fireEvent.keyDown(windowNode, { key: "Escape", code: "Escape" });
    expect(task.windowNode()).toBe(windowNode);
    screen.getByRole("button", { name: "Close" });

    await task.sendFrame(
      parsed({
        kind: "migrationFailed",
        authorityEpoch: EPOCH,
        epicId: task.epicId,
        reason: "SOURCE",
      }),
    );
    expect(task.windowNode()).toBe(windowNode);
    const failedBefore = screen.getByRole("tab", { name: /^Before/ });
    expect(failedBefore.getAttribute("aria-selected")).toBe("true");
    screen.getByRole("button", { name: "Retry" });
    screen.getByRole("button", { name: "Close" });
    fireEvent.keyDown(windowNode, { key: "Escape", code: "Escape" });
    expect(task.windowNode()).toBe(windowNode);

    await task.say(
      { state: "due", migratedAt: nextMigration, hideForOtherTasks: "off" },
      EPOCH,
    );
    nextMigration += 1;
    act(() => {
      task.rig.handle.store.setState({
        migration: {
          status: "idle",
          phase: null,
          chunksDone: 0,
          chunksTotal: 0,
        },
      });
    });
    await screen.findByRole("heading", { name: "What changed in this task" });
    expect(task.windowNode()).toBe(windowNode);
    const lessonBefore = screen.getByRole("tab", { name: /^Before/ });
    expect(lessonBefore.getAttribute("aria-selected")).toBe("true");
  });

  it("keeps the focused Before tab node when the first wait names arrive", async () => {
    act(() => {
      viewport.phone = true;
    });
    let resolveCloudList: (answer: CloudListResponse) => void = () => {
      throw new Error("cloud list answer was not initialized");
    };
    const pendingCloudList = new Promise<CloudListResponse>((resolve) => {
      resolveCloudList = resolve;
    });
    const task = await openTask({
      ...defaultTask(),
      firstFrameIsMigration: true,
      cloudListAnswer: () => pendingCloudList,
    });
    leaveTask = task.leave;
    await task.waitForWholeList();
    await task.saySnapshot({ state: "expected" }, EPOCH, {
      state: "running",
      progress: { phase: "upload", chunksDone: 1, chunksTotal: 3 },
    });
    const before = screen.getByRole("tab", { name: /^Before/ });
    before.focus();
    expect(document.activeElement).toBe(before);

    resolveCloudList(
      listCloudChatsResponseV17Schema.parse({
        chats: [
          {
            ...cloudRowOwnedBy({
              taskId: task.epicId,
              chatId: "first-arriving-chat",
              ownerUserId: "lesson-viewer",
              isOwnedByViewer: true,
              ownerHostId: "mock-local-host",
            }),
            title: "First arriving chat",
            parentChatId: null,
            createdAt: 1,
            publicId: null,
          },
        ],
      }),
    );
    await screen.findByRole("button", { name: "First arriving chat" });
    expect(screen.getByRole("tab", { name: /^Before/ })).toBe(before);
    expect(document.activeElement).toBe(before);
  });

  it("shows Close and no Retry for a final migration failure", async () => {
    act(() => {
      viewport.phone = true;
    });
    const finalFailure = await openPhoneWait();
    await finalFailure.task.sendFrame(
      parsed({
        kind: "migrationFailed",
        authorityEpoch: EPOCH,
        epicId: finalFailure.task.epicId,
        reason: "TOO_LARGE",
      }),
    );
    expect(finalFailure.task.windowNode()).toBe(finalFailure.windowNode);
    expect(finalFailure.windowNode.hasAttribute("data-fills-screen")).toBe(
      true,
    );
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    screen.getByRole("button", { name: "Close" });
  });

  it("keeps the lit worker and open group when the lesson changes width", async () => {
    act(() => {
      viewport.phone = true;
    });
    const bot = record("bot", { chatKind: "bot" });
    const task = await openLesson({
      ...defaultTask(),
      listAnswer: () => Promise.resolve(listOf([bot, foldedWorker])),
    });
    const windowNode = task.windowNode();
    if (windowNode === null) throw new Error("lesson window did not open");
    const beforeTab = screen.getByRole("tab", { name: /^Before/ });
    pressTab(beforeTab);
    await waitFor(() =>
      expect(beforeTab.getAttribute("aria-selected")).toBe("true"),
    );
    const beforePanel = within(panelOf(beforeTab));
    fireEvent.click(beforePanel.getByRole("button", { name: "worker" }));
    const now = screen.getByRole("tab", { name: /^Now/ });
    await waitFor(() => expect(now.getAttribute("aria-selected")).toBe("true"));
    const litWorker = within(panelOf(now)).getByRole("button", {
      name: "worker",
    });
    expect(litWorker.getAttribute("aria-pressed")).toBe("true");

    act(() => {
      viewport.phone = false;
      task.renderAgain({});
    });
    expect(task.windowNode()).toBe(windowNode);
    expect(windowNode.hasAttribute("data-fills-screen")).toBe(false);
    expect(
      within(windowNode)
        .getAllByRole("button", { name: "worker" })
        .map((row) => row.getAttribute("aria-pressed")),
    ).toEqual(["true", "true"]);

    act(() => {
      viewport.phone = true;
      task.renderAgain({});
    });
    expect(task.windowNode()).toBe(windowNode);
    expect(windowNode.hasAttribute("data-fills-screen")).toBe(true);
    expect(
      screen.getByRole("tab", { name: /^Now/ }).getAttribute("aria-selected"),
    ).toBe("true");
    expect(
      within(panelOf(screen.getByRole("tab", { name: /^Now/ })))
        .getByRole("button", { name: "worker" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });
});
