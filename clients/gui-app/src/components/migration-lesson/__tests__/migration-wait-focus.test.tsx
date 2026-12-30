import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { useLocalUpdateCardDrawn } from "@/stores/host/drawn-door-cover-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import {
  lessonSnapshot,
  parsed,
} from "@/stores/epics/open-epic/test-support/migration-lesson-stream-rig";
import {
  defaultTask,
  openTask,
  runShortTimersForReal,
  type OpenedTask,
} from "@/components/migration-lesson/test-support/lesson-task-rig";

const EPOCH = "focus-epoch-1";
const NEXT_EPOCH = "focus-epoch-2";
const navigateMock = vi.hoisted(() => vi.fn());

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigateMock,
  useRouter: () => null,
}));

vi.mock("@/components/chat-role-change/ask-what-can-change", () => ({
  AskWhatCanChange: () => null,
}));

beforeEach(() => {
  useLocalUpdateCardDrawn.setState(false);
  useWhatsNewStore.getState().close();
});

afterEach(() => {
  cleanup();
  useLocalUpdateCardDrawn.setState(false);
  window.localStorage.clear();
  navigateMock.mockReset();
  vi.restoreAllMocks();
  vi.useRealTimers();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useWhatsNewStore.getState().close();
});

async function waitTask() {
  const task = await openTask({
    ...defaultTask(),
    firstFrameIsMigration: true,
  });
  await task.saySnapshot({ state: "expected" }, EPOCH, {
    state: "running",
    progress: { phase: "upload", chunksDone: 1, chunksTotal: 3 },
  });
  const window = task.windowNode();
  expect(window).not.toBeNull();
  expect(window?.getAttribute("data-layout")).toBe("banded");
  return { task, window };
}

const LOSS_TITLE = "Some items weren't fully recovered";

async function sayDueWithLoss(task: OpenedTask, migratedAt: number) {
  await task.sendFrame({
    ...lessonSnapshot(
      { state: "due", migratedAt, hideForOtherTasks: "off" },
      NEXT_EPOCH,
      null,
    ),
    conversionLoss: {
      items: [{ name: "Earlier document", kind: "document", why: "older" }],
      more: 0,
    },
  });
  await task.deliverStateSnapshot(NEXT_EPOCH, "cold", 1);
}

/** On a date whose distance to 1970 a browser cannot hold in a delay. */
function fakeTimersOfABrowser(): void {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 11, 27));
  runShortTimersForReal();
}

async function pass(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function listFails(task: OpenedTask): Promise<void> {
  await vi.waitFor(() =>
    expect(task.rig.handle.store.getState().chatRecordListFailed).toBe(true),
  );
}

async function failTask(task: OpenedTask) {
  await task.sendFrame(
    parsed({
      kind: "migrationFailed",
      authorityEpoch: EPOCH,
      epicId: task.epicId,
      reason: "SOURCE",
    }),
  );
}

describe("migration wait focus", () => {
  it.each([
    ["another task's chat keeps the focus", "other-task-chat-control", true],
    ["the covered task's chat loses it", "hosted-chat-control", false],
  ] as const)(
    "%s while the first-launch wait grows",
    async (_title, control, stays) => {
      act(() => useWhatsNewStore.setState({ phase: "launch" }));
      const task = await openTask({
        ...defaultTask(),
        firstFrameIsMigration: true,
      });
      await task.saySnapshot({ state: "expected" }, EPOCH, {
        state: "running",
        progress: { phase: "upload", chunksDone: 1, chunksTotal: 3 },
      });
      const waitWindow = task.windowNode();
      expect(waitWindow).not.toBeNull();
      expect(waitWindow?.getAttribute("data-layout")).toBeNull();
      const target = screen.getByTestId(control);
      act(() => target.focus());
      expect(document.activeElement).toBe(target);

      act(() => useWhatsNewStore.getState().close());
      task.renderAgain({});
      await waitFor(() =>
        expect(waitWindow?.getAttribute("data-layout")).toBe("banded"),
      );
      expect(document.activeElement === target).toBe(stays);
    },
  );

  it("returns to a due lesson after suppression and does not reopen a closed lesson", async () => {
    const { task } = await waitTask();
    act(() => useLocalUpdateCardDrawn.setState(true));
    expect(task.windowNode()).toBeNull();

    await sayDueWithLoss(task, 78);
    await task.refreshList();
    expect(task.windowNode()).toBeNull();
    act(() => useLocalUpdateCardDrawn.setState(false));
    expect(screen.getByRole("heading", { name: "Now" })).not.toBeNull();

    const outsideControl = screen.getByTestId("outside-app-control");
    outsideControl.focus();
    act(() => useLocalUpdateCardDrawn.setState(true));
    expect(task.windowNode()).toBeNull();
    expect(document.activeElement).toBe(outsideControl);
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.click(outsideControl);
    expect(document.activeElement).toBe(outsideControl);
    act(() => useLocalUpdateCardDrawn.setState(false));
    expect(screen.getByRole("heading", { name: "Now" })).not.toBeNull();

    const lessonWindow = task.windowNode();
    if (lessonWindow === null) throw new Error("lesson window was not open");
    fireEvent.keyDown(lessonWindow, { key: "Escape" });
    await waitFor(() => expect(task.windowNode()).toBeNull());

    act(() => useLocalUpdateCardDrawn.setState(true));
    act(() => useLocalUpdateCardDrawn.setState(false));
    expect(task.windowNode()).toBeNull();
  });

  it("ignores Escape and an outside press during the wait and after failure", async () => {
    const { task, window } = await waitTask();
    if (window === null) throw new Error("wait window was not open");

    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.pointerDown(screen.getByTestId("outside-app-control"));
    expect(task.windowNode()).toBe(window);

    await failTask(task);
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.pointerDown(screen.getByTestId("outside-app-control"));
    expect(task.windowNode()).toBe(window);
    expect(
      screen.getByRole("heading", { name: "Migration didn't finish" }),
    ).not.toBeNull();
  });

  it("returns focus to the window after failure, Retry, and the lesson", async () => {
    const { task, window } = await waitTask();
    if (window === null) throw new Error("wait window was not open");
    await waitFor(() => expect(document.activeElement).toBe(window));

    await failTask(task);
    await waitFor(() => expect(document.activeElement).toBe(window));

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await task.sendFrame(
      parsed({
        kind: "migrationStarted",
        authorityEpoch: EPOCH,
        epicId: task.epicId,
      }),
    );
    await waitFor(() => expect(document.activeElement).toBe(window));

    screen.getByRole("button", { name: "Close" }).focus();
    await task.say(
      { state: "due", migratedAt: 72, hideForOtherTasks: "off" },
      NEXT_EPOCH,
    );
    await task.deliverStateSnapshot(NEXT_EPOCH, "cold", 1);
    await task.refreshList();
    expect(task.windowNode()).toBe(window);
    await waitFor(() => expect(document.activeElement).toBe(window));
  });

  it("returns focus from hosted chat controls during pending and preserves outside focus", async () => {
    const { task, window } = await waitTask();
    if (window === null) throw new Error("wait window was not open");

    const hostedControl = screen.getByTestId("hosted-chat-control");
    hostedControl.focus();
    await task.say({ state: "pending" }, NEXT_EPOCH);
    await waitFor(() => expect(document.activeElement).toBe(window));

    const outsideControl = screen.getByTestId("outside-app-control");
    outsideControl.focus();
    await task.say({ state: "pending" }, NEXT_EPOCH);
    expect(document.activeElement).toBe(outsideControl);
    expect(task.windowNode()).toBe(window);
  });

  it("shows the lesson before lost items, then the items after Continue", async () => {
    const { task, window } = await waitTask();
    if (window === null) throw new Error("wait window was not open");

    await task.sendFrame({
      ...lessonSnapshot(
        { state: "due", migratedAt: 73, hideForOtherTasks: "off" },
        NEXT_EPOCH,
        null,
      ),
      conversionLoss: {
        items: [{ name: "Earlier document", kind: "document", why: "older" }],
        more: 0,
      },
    });
    await task.deliverStateSnapshot(NEXT_EPOCH, "cold", 1);
    await task.refreshList();
    expect(task.windowNode()).toBe(window);
    expect(screen.getByRole("heading", { name: "Now" })).not.toBeNull();
    expect(
      screen.queryByRole("heading", {
        name: "Some items weren't fully recovered",
      }),
    ).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() =>
      expect(
        screen.getByRole("heading", {
          name: "Some items weren't fully recovered",
        }),
      ).not.toBeNull(),
    );
    expect(task.windowNode()).toBeNull();
  });

  it("keeps pending lost items behind the wait after 31 seconds, then shows them when no lesson comes", async () => {
    const { task, window } = await waitTask();
    if (window === null) throw new Error("wait window was not open");
    const loss = {
      items: [{ name: "Earlier document", kind: "document", why: "older" }],
      more: 0,
    } as const;

    vi.useFakeTimers();
    runShortTimersForReal();
    await task.sendFrame({
      ...lessonSnapshot({ state: "pending" }, NEXT_EPOCH, null),
      conversionLoss: loss,
    });
    expect(task.rig.handle.store.getState().migration.status).toBe("idle");
    expect(task.rig.handle.store.getState().lesson).toEqual({
      state: "pending",
    });
    expect(task.windowNode()).toBe(window);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(31_000);
    });
    expect(task.windowNode()).toBe(window);
    expect(
      screen.queryByRole("heading", {
        name: "Some items weren't fully recovered",
      }),
    ).toBeNull();

    await task.sendFrame({
      ...lessonSnapshot(undefined, NEXT_EPOCH, null),
      conversionLoss: loss,
    });
    expect(task.windowNode()).toBeNull();
    expect(
      screen.getByRole("heading", {
        name: "Some items weren't fully recovered",
      }),
    ).not.toBeNull();
  });

  it("shows lost items at once when the wait ends on a list that cannot be read", async () => {
    fakeTimersOfABrowser();
    const { task, window } = await waitTask();
    // The list read before the migration is old by the time it ends.
    await pass(15_000);
    const refusal = Promise.withResolvers<void>();
    task.setListAnswer(async () => {
      await refusal.promise;
      throw new Error("The list is broken");
    });

    await sayDueWithLoss(task, 76);
    expect(task.windowNode()).toBe(window);
    refusal.resolve();
    await listFails(task);

    await vi.waitFor(() =>
      expect(screen.getByRole("heading", { name: LOSS_TITLE })).not.toBeNull(),
    );
    expect(task.windowNode()).toBeNull();
  });

  it("holds lost items for 30 seconds when the list fails and there was no wait", async () => {
    fakeTimersOfABrowser();
    act(() => useWhatsNewStore.setState({ phase: "launch" }));
    const task = await openTask({
      ...defaultTask(),
      firstFrameIsMigration: true,
      listAnswer: () => Promise.reject(new Error("The list is broken")),
    });
    await task.saySnapshot({ state: "expected" }, EPOCH, {
      state: "running",
      progress: { phase: "upload", chunksDone: 1, chunksTotal: 3 },
    });
    expect(task.windowNode()?.getAttribute("data-layout")).toBeNull();

    await sayDueWithLoss(task, 77);
    await listFails(task);
    expect(task.windowNode()).toBeNull();

    await pass(29_000);
    expect(screen.queryByRole("heading", { name: LOSS_TITLE })).toBeNull();
    await pass(2_000);
    expect(screen.getByRole("heading", { name: LOSS_TITLE })).not.toBeNull();
  });

  it("opens the big wait on the first running frame and keeps focus in it", async () => {
    const task = await openTask({
      ...defaultTask(),
      firstFrameIsMigration: true,
    });
    const running = {
      state: "running",
      progress: { phase: "upload", chunksDone: 1, chunksTotal: 3 },
    } as const;
    await task.saySnapshot(undefined, EPOCH, running);
    const window = task.windowNode();
    expect(window?.getAttribute("data-layout")).toBe("banded");
    const chatInput = screen.getByTestId("hosted-chat-control");
    act(() => chatInput.focus());
    expect(document.activeElement).toBe(window);

    await task.saySnapshot({ state: "expected" }, EPOCH, running);
    expect(task.windowNode()).toBe(window);
    expect(window?.getAttribute("data-layout")).toBe("banded");
    expect(document.activeElement).toBe(window);
  });

  it("shows lost items after Escape closes the lesson", async () => {
    const { task, window } = await waitTask();
    if (window === null) throw new Error("wait window was not open");

    await task.sendFrame({
      ...lessonSnapshot(
        { state: "due", migratedAt: 74, hideForOtherTasks: "off" },
        NEXT_EPOCH,
        null,
      ),
      conversionLoss: {
        items: [{ name: "Earlier document", kind: "document", why: "older" }],
        more: 0,
      },
    });
    await task.deliverStateSnapshot(NEXT_EPOCH, "cold", 1);
    await task.refreshList();
    expect(task.windowNode()).toBe(window);
    expect(screen.getByRole("heading", { name: "Now" })).not.toBeNull();

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() =>
      expect(
        screen.getByRole("heading", {
          name: "Some items weren't fully recovered",
        }),
      ).not.toBeNull(),
    );
    expect(task.windowNode()).toBeNull();
  });

  it("hides the shapes from screen readers and labels the wait After", async () => {
    const { task, window } = await waitTask();
    expect(window).not.toBeNull();
    const beforeHeading = screen.getByRole("heading", { name: "Before" });
    const afterHeading = screen.getByRole("heading", { name: "After" });
    expect(beforeHeading.parentElement?.textContent).toBe("Before");
    expect(afterHeading.parentElement?.textContent).toBe("After");
    const chatIcons = window?.querySelectorAll("svg.lucide-message-square");
    expect(chatIcons?.length).toBeGreaterThan(0);
    for (const icon of chatIcons ?? []) {
      expect(icon.parentElement?.closest("[aria-hidden]")).not.toBeNull();
    }
    expect(task.windowNode()).toBe(window);

    await task.say(
      { state: "due", migratedAt: 75, hideForOtherTasks: "off" },
      NEXT_EPOCH,
    );
    await task.deliverStateSnapshot(NEXT_EPOCH, "cold", 1);
    await task.refreshList();
    expect(task.windowNode()).toBe(window);
    expect(screen.getByRole("heading", { name: "Now" })).not.toBeNull();
  });
});
