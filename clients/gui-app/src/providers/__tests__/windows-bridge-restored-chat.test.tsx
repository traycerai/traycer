import "fake-indexeddb/auto";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// Compiles the window's modules with the file, outside the first test's time.
import "@/providers/__tests__/restored-window-test-support";
import type { RestoredWindow } from "@/providers/__tests__/restored-window-test-support";

// The letter keeper is one per document and never starts twice, so each test
// loads the window's modules anew.
type Support =
  typeof import("@/providers/__tests__/restored-window-test-support");
type Keys = typeof import("@/lib/composer/startup-keys");

const APP = <div data-testid="app" />;

let support: Support;
let keys: Keys;
let restored: RestoredWindow;

beforeEach(async () => {
  vi.resetModules();
  support = await import("@/providers/__tests__/restored-window-test-support");
  keys = await import("@/lib/composer/startup-keys");
  restored = await support.createRestoredWindow();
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
  return keys.takeStartupKeys(restored.savedTile, support.RESTORED_ACCOUNT);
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
    await screen.findByTestId("app");
    expect(press("i")).toBe(true);

    firstRead.resolve();
    await boxMayOpen();
    expect(lettersFor()).toBe("hi");
  });
});

describe("letters typed while no chat is there to take them", () => {
  it("are dropped when the window shows without its tasks, also if those come later", async () => {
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
    expect(press("i")).toBe(false);

    letRecordsThrough();
    await boxMayOpen();
    expect(lettersFor()).toBeNull();
  });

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
    restored.start({ ...support.PROMPT_ANSWERS, laterReadsFail: true }, APP);
    await restored.firstLoadDone();
    expect(press("h")).toBe(true);
    support.signIn();
    await waitFor(
      () => {
        expect(press("i")).toBe(false);
      },
      { timeout: 4_000 },
    );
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

    letRecordsThrough();
    await waitFor(() => {
      expect(support.openTasks()).toEqual([restored.savedTile.viewTabId]);
    });
    expect(press("i")).toBe(false);
    expect(restored.boxDraft()).toBeNull();
  });
});
