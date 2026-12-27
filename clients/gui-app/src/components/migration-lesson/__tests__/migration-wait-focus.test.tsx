import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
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
  useWhatsNewStore.getState().close();
});

afterEach(() => {
  cleanup();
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
