import "fake-indexeddb/auto";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// Compiles the window's modules with the file, outside the first test's time.
import "@/providers/__tests__/restored-chat-test-support";
import type { RestoredChatWindow } from "@/providers/__tests__/restored-chat-test-support";
import { RESTORED_ACCOUNT } from "@/providers/__tests__/restored-window-test-support";

// The letter keeper is one per document and never starts twice, so each test
// loads the window's modules anew.
type Support =
  typeof import("@/providers/__tests__/restored-chat-test-support");
type Keys = typeof import("@/lib/composer/startup-keys");

const APP = <div data-testid="app" />;

let support: Support;
let keys: Keys;
let restored: RestoredChatWindow;

beforeEach(async () => {
  vi.resetModules();
  support = await import("@/providers/__tests__/restored-chat-test-support");
  keys = await import("@/lib/composer/startup-keys");
  restored = await support.createRestoredChatWindow();
  keys.keepStartupKeys(window);
});

afterEach(async () => {
  cleanup();
  keys.dropStartupKeys();
  await restored.close();
});

/** Presses `key` with nothing focused; answers whether it was kept. */
function press(key: string): boolean {
  const event = new KeyboardEvent("keydown", {
    key,
    code: key,
    bubbles: true,
    cancelable: true,
  });
  document.body.dispatchEvent(event);
  return event.defaultPrevented;
}

function lettersFor(): string | null {
  return keys.takeStartupKeys(restored.savedTile, RESTORED_ACCOUNT, undefined);
}

async function boxMayOpen(): Promise<void> {
  await waitFor(() => {
    expect(restored.boxDraft()?.tile).toEqual(restored.savedTile);
  });
  expect(restored.boxDraft()?.hostId).toBe(support.RESTORED_HOST);
  expect(restored.boxDraft()?.mayEdit()).toBe(true);
}

describe("the chat a window restores in front", () => {
  it("gets its message box and the letters typed before, once the account is agreed", async () => {
    restored.start(support.PROMPT_ANSWERS, APP);
    await restored.firstLoadDone();
    // Until the account is agreed the window shows no task.
    expect(support.openTasks()).toEqual([]);
    expect(press("h")).toBe(true);
    expect(press("i")).toBe(true);

    support.signIn();
    await boxMayOpen();
    expect(lettersFor()).toBe("hi");
  });

  it("gets them too when the account is agreed before the window's first load ends", async () => {
    const firstRead = Promise.withResolvers<void>();
    restored.start(
      { ...support.PROMPT_ANSWERS, firstRead: firstRead.promise },
      APP,
    );
    expect(press("h")).toBe(true);
    support.signIn();
    expect(press("i")).toBe(true);

    firstRead.resolve();
    await boxMayOpen();
    expect(lettersFor()).toBe("hi");
  });
});

describe("the chat a window restores, when its tasks come late", () => {
  it("still gets the letters after the window has shown without its tasks", async () => {
    const { ACCOUNT_LAUNCH_WAIT_MS } =
      await import("@/providers/account-preferences-gate");
    const letRecordsThrough = restored.holdAccountRecords();
    restored.start(support.PROMPT_ANSWERS, APP);
    await restored.firstLoadDone();
    expect(press("h")).toBe(true);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      support.signIn();
      expect(screen.queryByTestId("app")).toBeNull();
      act(() => {
        vi.advanceTimersByTime(ACCOUNT_LAUNCH_WAIT_MS);
      });
    } finally {
      vi.useRealTimers();
    }
    expect(screen.queryByTestId("app")).not.toBeNull();
    expect(press("i")).toBe(true);

    letRecordsThrough();
    await boxMayOpen();
    expect(lettersFor()).toBe("hi");
  });

  it("is not named by a load whose account goes away while it runs", async () => {
    const { focusedChatTile } =
      await import("@/lib/composer/focused-chat-tile");
    const { tabCommandCoordinator } =
      await import("@/stores/tabs/tab-command-coordinator");
    restored.start(support.PROMPT_ANSWERS, APP);
    await restored.firstLoadDone();
    expect(press("h")).toBe(true);
    const inFront = Promise.withResolvers<unknown>();
    const restoreLayout = tabCommandCoordinator.restoreHydratedLayout.bind(
      tabCommandCoordinator,
    );
    const load = vi
      .spyOn(tabCommandCoordinator, "restoreHydratedLayout")
      .mockImplementation((layout) => {
        restoreLayout(layout);
        // The window's empty layout can load again before the account's.
        const tile = focusedChatTile();
        if (tile === null) return;
        load.mockRestore();
        inFront.resolve(tile);
        support.signOut();
      });
    support.signIn();
    expect(await inFront.promise).toEqual(restored.savedTile);
    await waitFor(() => {
      expect(support.openTasks()).toEqual([]);
    });
    expect(lettersFor()).toBeNull();

    support.signIn();
    await boxMayOpen();
    expect(lettersFor()).toBe("h");
  });
});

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
