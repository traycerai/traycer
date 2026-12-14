import * as fixture from "./task-panel-bots-list-fixtures";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { closeBotSettings } from "../../bot-settings-dialog-store";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import { drawnByTestId } from "./bot-marks-queries";
import { taskPanelLayout } from "@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout";
import * as relativeTime from "@/lib/relative-time";
import * as taskThreadState from "../task-thread-state";

describe("virtual Bots rows", () => {
  it("publishes the focused row pin and releases it on list unmount", () => {
    taskPanelLayout.setViewport(240);
    fixture.mount(
      Array.from({ length: 100 }, (_, index) =>
        fixture.bot(`focus-${String(index).padStart(3, "0")}`, 100 - index),
      ),
    );
    taskPanelLayout.scrollTo(960);
    const row = screen.getAllByTestId("task-panel-bot-row").at(1);
    if (row === undefined) throw new Error("no interior focus row");
    const key = row.closest<HTMLElement>("[data-row-key]")?.dataset.rowKey;
    if (key === undefined) throw new Error("focus row has no virtual key");
    const store = fixture.testMocks.capturedPins.stores.at(-1);
    if (store === undefined)
      throw new Error("the list did not create its pin store");
    expect(store.getSnapshot().has(key)).toBe(false);
    const changes: boolean[] = [];
    const unsubscribe = store.subscribe(() =>
      changes.push(store.getSnapshot().has(key)),
    );
    try {
      const title = within(row).getByRole("button", { name: /Bot focus-/ });
      act(() => title.focus());
      expect(document.activeElement).toBe(title);
      expect(changes).toContain(true);
      expect(store.getSnapshot().has(key)).toBe(true);
      cleanup();
      expect(changes).toContain(false);
      expect(store.getSnapshot().has(key)).toBe(false);
    } finally {
      unsubscribe();
    }
  });
  it("retains Settings and pending Restore through Suspense, then releases pins when the list is removed", async () => {
    taskPanelLayout.setViewport(240);
    fixture.setShowArchived(true);
    let releaseRestore: () => void = () => undefined;
    const held = new Promise<unknown>((resolve) => {
      releaseRestore = () =>
        resolve([
          { status: "fulfilled", value: { updated: true, outcome: "applied" } },
        ]);
    });
    fixture.testMocks.archiveChats.mutateAsync.mockReturnValue(held);
    const { view, panelTree } = fixture.mount([
      ...fixture.settingsBots(),
      fixture.archived(fixture.bot("settings-archived", 1)),
    ]);
    const store = fixture.testMocks.capturedPins.stores.at(-1);
    if (store === undefined)
      throw new Error("the list did not create its pin store");
    const restoreKey = "archived:settings-archived";
    let sawRestorePin = false;
    let sawEmptySnapshot = false;
    const unsubscribe = store.subscribe(() => {
      const snapshot = store.getSnapshot();
      if (snapshot.has(restoreKey)) sawRestorePin = true;
      if (snapshot.size === 0) sawEmptySnapshot = true;
    });
    let cleanedUp = false;
    const cleanup = () => {
      if (cleanedUp) return;
      cleanedUp = true;
      unsubscribe();
      releaseRestore();
      closeBotSettings();
    };
    onTestFinished(cleanup);
    try {
      taskPanelLayout.scrollTo(6_000);
      const archivedRow = screen.getByTestId("task-panel-archived-bot-row");
      const user = userEvent.setup();
      const restoreButton = within(archivedRow).getByRole("button", {
        name: "Restore",
      });
      await user.click(restoreButton);
      expect(sawRestorePin).toBe(true);
      taskPanelLayout.scrollTo(960);
      const rows = screen.getAllByTestId("task-panel-bot-row");
      const row = rows.at(1);
      if (row === undefined) throw new Error("no interior settings row");
      const key = row.closest<HTMLElement>("[data-row-key]")?.dataset.rowKey;
      if (key === undefined) throw new Error("settings row has no virtual key");
      const trigger = within(row).getByRole("button", { name: "Bot settings" });
      const settingsFocus = fixture.listenForFocus(trigger);
      try {
        await user.click(trigger);
        await screen.findByRole("dialog");
        await settingsFocus.whenFocused;
        expect(document.activeElement).not.toBe(restoreButton);
        expect(store.getSnapshot().has(restoreKey)).toBe(true);
      } finally {
        settingsFocus.dispose();
      }
      taskPanelLayout.scrollTo(4_800);
      expect(row.isConnected).toBe(true);
      const focusReturn = fixture.listenForFocus(trigger);
      try {
        await user.click(screen.getByRole("button", { name: "Cancel" }));
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        await focusReturn.whenFocused;
      } finally {
        focusReturn.dispose();
      }
      expect(document.activeElement).toBe(trigger);
      await user.click(trigger);
      const dialog = await screen.findByRole("dialog");
      expect(store.getSnapshot().has(key)).toBe(true);
      view.rerender(panelTree("suspended"));
      await screen.findByTestId("bots-suspense-fallback");
      expect(screen.getByRole("dialog")).toBe(dialog);
      expect(store.getSnapshot().has(key)).toBe(true);
      expect(store.getSnapshot().has(restoreKey)).toBe(true);
      view.rerender(panelTree("visible"));
      await waitFor(() =>
        expect(screen.queryByTestId("bots-suspense-fallback")).toBeNull(),
      );
      expect(screen.getByRole("dialog")).toBe(dialog);
      expect(store.getSnapshot().has(key)).toBe(true);
      expect(store.getSnapshot().has(restoreKey)).toBe(true);
      sawEmptySnapshot = false;
      view.rerender(panelTree("unmounted"));
      expect(sawEmptySnapshot).toBe(true);
      expect(store.getSnapshot().size).toBe(0);
      expect(screen.getByRole("dialog")).toBe(dialog);
    } finally {
      cleanup();
    }
  });
  it("releases the Settings row after its pane loses focus and Settings closes", async () => {
    taskPanelLayout.setViewport(240);
    const { view, panelTree } = fixture.mount(fixture.settingsBots());
    view.rerender(
      <fixture.PaneActivity>{panelTree("visible")}</fixture.PaneActivity>,
    );
    taskPanelLayout.scrollTo(960);
    const row = screen.getAllByTestId("task-panel-bot-row").at(1);
    if (row === undefined) throw new Error("no interior settings row");
    const key = row.closest<HTMLElement>("[data-row-key]")?.dataset.rowKey;
    if (key === undefined) throw new Error("settings row has no virtual key");
    const user = userEvent.setup();
    await user.click(within(row).getByRole("button", { name: "Bot settings" }));
    await screen.findByRole("dialog");
    const store = fixture.testMocks.capturedPins.stores.at(-1);
    if (store === undefined)
      throw new Error("the list did not create its pin store");
    expect(store.getSnapshot().has(key)).toBe(true);
    taskPanelLayout.scrollTo(4_800);
    fireEvent.click(screen.getByTestId("pane-focus-toggle"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(
      screen.getByTestId("pane-focus-toggle"),
    );
    expect(row.isConnected).toBe(true);
    expect(store.getSnapshot().has(key)).toBe(true);
    fireEvent.click(screen.getByTestId("pane-focus-toggle"));
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByTestId("pane-focus-toggle"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    act(() => closeBotSettings());
    await waitFor(() => expect(row.isConnected).toBe(false));
    expect(store.getSnapshot().has(key)).toBe(false);
  });

  it("tabs past archived bot rows that cannot be restored", async () => {
    fixture.testMocks.archiveSupport.enabled = false;
    taskPanelLayout.setViewport(240);
    fixture.setShowArchived(true);
    fixture.mount(
      Array.from({ length: 240 }, (_, index) =>
        fixture.archived(
          fixture.bot(
            `archived-focus-${String(index).padStart(3, "0")}`,
            240 - index,
          ),
        ),
      ),
    );
    const region = screen.getByTestId("task-panel-bots");
    const parent = region.parentElement;
    if (parent === null) throw new Error("Bots region has no scroll parent");
    const outside = document.createElement("button");
    parent.insertBefore(outside, region.nextSibling);
    expect(screen.queryByRole("button", { name: "Restore" })).toBeNull();
    expect(
      screen.getAllByTestId("task-panel-archived-bot-row").length,
    ).toBeLessThan(240);
    const add = screen.getByRole("button", { name: "Add a bot" });
    add.focus();
    await userEvent.setup().tab();
    expect(document.activeElement).toBe(outside);
    expect(
      taskPanelLayout.scrollRequests().every((offset) => offset === 0),
    ).toBe(true);
  });

  it("subscribes the bot activity, but not its mounted thread rows, to the clock", () => {
    const clock = vi.spyOn(relativeTime, "useSampledNow");
    const activity = vi.spyOn(taskThreadState, "botActivityParts");
    try {
      fixture.mount([
        fixture.bot("clock", 100),
        ...Array.from({ length: 30 }, (_, index) => ({
          ...fixture.thread(`clock-${index}`, "clock", 100 + index),
          createdAt: [29, 30][index] ?? 30 - index,
        })),
      ]);
      const rows = screen.getAllByTestId("task-panel-thread-row");
      expect(rows).toHaveLength(30);
      const own = fixture.botRow("clock");
      expect(drawnByTestId(own, "bot-activity-word")[0]?.textContent).toBe(
        "Idle",
      );
      expect(clock.mock.calls.length).toBeGreaterThan(0);
      expect(clock.mock.calls.length).toBe(activity.mock.calls.length);
      clock.mockClear();
      activity.mockClear();
      act(() => {
        useThreadReadStore.setState((state) => ({
          byChatId: {
            ...state.byChatId,
            clock: { lastSeenAt: 1 },
            "clock-0": { lastSeenAt: 1_000 },
          },
        }));
      });
      const readCalls = clock.mock.calls.length;
      expect(readCalls).toBeGreaterThan(0);
      expect(readCalls).toBe(activity.mock.calls.length);
      expect(
        screen.getAllByTestId("task-panel-thread-row")[1]?.className,
      ).not.toContain("font-semibold");
      clock.mockClear();
      activity.mockClear();
      act(() => {
        useThreadReadStore.setState((state) => ({
          byChatId: {
            ...state.byChatId,
            clock: { lastSeenAt: 2 },
            "clock-0": { lastSeenAt: 1 },
          },
        }));
      });
      expect(clock.mock.calls.length).toBe(readCalls);
      expect(clock.mock.calls.length).toBe(activity.mock.calls.length);
      expect(drawnByTestId(own, "bot-activity-word")[0]?.textContent).toBe(
        "Replied",
      );
      const updated = screen.getAllByTestId("task-panel-thread-row");
      expect(updated[0]?.textContent).toContain("Thread clock-1");
      expect(updated[1]?.textContent).toContain("Thread clock-0");
      expect(updated[1]?.className).toContain("font-semibold");
    } finally {
      clock.mockRestore();
      activity.mockRestore();
    }
  });
  it("windows a large list and remounts a bot with its current activity", () => {
    const count = 3_594;
    taskPanelLayout.setViewport(240);
    fixture.mount(
      Array.from({ length: count }, (_, index) =>
        fixture.bot(`bulk-${String(index).padStart(4, "0")}`, count - index),
      ),
    );
    const initial = fixture.botRowIds();
    expect(initial.length).toBeGreaterThan(0);
    expect(initial.length).toBeLessThan(80);
    taskPanelLayout.scrollTo(11_000);
    const moved = fixture.botRowIds();
    expect(moved.length).toBeLessThan(80);
    expect(moved).not.toEqual(initial);
    const id = moved.find((candidate) => !initial.includes(candidate));
    if (id === undefined) throw new Error("no bot entered the viewport");
    const previous = fixture.botRow(id);
    taskPanelLayout.scrollTo(0);
    expect(previous.isConnected).toBe(false);
    fixture.setWorking([id]);
    expect(fixture.botRowIds()).not.toContain(id);
    taskPanelLayout.scrollTo(11_000);
    const remounted = fixture.botRow(id);
    expect(remounted).not.toBe(previous);
    expect(drawnByTestId(remounted, "bot-activity-word")[0]?.textContent).toBe(
      "Working",
    );
  });
});

describe("focus when a virtual bot row leaves the window", () => {
  it("returns focus to the gear of a row scrolled out of the window while Settings was open", async () => {
    taskPanelLayout.setViewport(240);
    fixture.mount(fixture.settingsBots());
    taskPanelLayout.scrollTo(960);
    const row = screen.getAllByTestId("task-panel-bot-row").at(1);
    if (row === undefined) throw new Error("no interior settings row");
    const gear = fixture.pressGearUnfocused(row);
    await screen.findByRole("dialog");
    taskPanelLayout.scrollTo(4_800);
    expect(row.isConnected).toBe(true);
    const focusReturn = fixture.listenForFocus(gear);
    try {
      await userEvent
        .setup()
        .click(screen.getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await focusReturn.whenFocused;
      expect(document.activeElement).toBe(gear);
    } finally {
      focusReturn.dispose();
    }
  });
});
