import {
  APP,
  lettersFor,
  press,
  restored,
  support,
} from "./restored-chat-keys-fixture";
import { act, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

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
