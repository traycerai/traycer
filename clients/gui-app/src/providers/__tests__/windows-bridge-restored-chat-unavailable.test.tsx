import {
  APP,
  keys,
  lettersFor,
  press,
  restored,
  support,
} from "./restored-chat-keys-fixture";
import { act, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

describe("letters typed while no chat is there to take them", () => {
  it("are dropped when main cannot keep tabs", async () => {
    const firstRead = Promise.withResolvers<void>();
    restored.start(
      {
        ...support.PROMPT_ANSWERS,
        firstRead: firstRead.promise,
        keepsTabs: false,
      },
      APP,
    );
    expect(press("h")).toBe(true);
    firstRead.resolve();
    await restored.firstLoadDone();
    expect(press("i")).toBe(false);
  });

  it("are dropped when the account's tasks cannot be read", async () => {
    const firstFailure = Promise.withResolvers<void>();
    const laterRead = vi.fn(() => {
      firstFailure.resolve();
      return Promise.reject(new Error("synthetic read failure"));
    });
    restored.start({ ...support.PROMPT_ANSWERS, laterRead }, APP);
    await restored.firstLoadDone();
    expect(press("h")).toBe(true);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      support.signIn();
      await firstFailure.promise;
      expect(press("i")).toBe(true);
      await act(() => vi.advanceTimersByTimeAsync(5_000));
    } finally {
      vi.useRealTimers();
    }
    expect(laterRead).toHaveBeenCalledTimes(4);
    expect(press("j")).toBe(false);
    expect(support.openTasks()).toEqual([]);
  });

  it("are dropped when the person opened something else before the tasks came", async () => {
    const { useTabsStore } = await import("@/stores/tabs/store");
    const { noteDesktopStartupNavigation } =
      await import("@/stores/tabs/desktop-tabs-persistence");
    const letRecordsThrough = restored.holdAccountRecords();
    restored.start(support.PROMPT_ANSWERS, APP);
    await restored.firstLoadDone();
    expect(press("h")).toBe(true);
    support.signIn();
    act(() => {
      useTabsStore.getState().openSystemTab({
        kind: "history",
        name: "History",
        lastPath: "/epics",
      });
      useTabsStore.getState().focusRef({ kind: "history", id: "history" });
      noteDesktopStartupNavigation();
    });
    expect(press("i")).toBe(false);

    letRecordsThrough();
    await waitFor(() => {
      expect(support.openTasks()).toEqual([restored.savedTile.viewTabId]);
    });
    expect(restored.boxDraft()).toBeNull();
  });
});

it.each(["absent", "failed"])(
  "does not hold the editor after a local host answer is %s",
  async (answer) => {
    const localHostId = Promise.withResolvers<string | null>();
    restored.start(
      { ...support.PROMPT_ANSWERS, localHostId: localHostId.promise },
      APP,
    );
    await restored.firstLoadDone();
    support.signIn();
    await waitFor(() =>
      expect(support.openTasks()).toContain(restored.savedTile.viewTabId),
    );
    expect(press("x")).toBe(true);
    expect(
      keys.startupEditorBlocked(restored.savedTile, support.RESTORED_HOST),
    ).toBe(true);
    if (answer === "absent") localHostId.resolve(null);
    else localHostId.reject(new Error("unavailable"));
    await waitFor(() =>
      expect(
        keys.startupEditorBlocked(restored.savedTile, support.RESTORED_HOST),
      ).toBe(false),
    );
    expect(lettersFor()).toBeNull();
  },
);
