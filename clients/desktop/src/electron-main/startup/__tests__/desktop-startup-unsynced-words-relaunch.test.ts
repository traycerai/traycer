import { it, describe, expect, vi } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import {
  RunnerHostInvoke,
  RunnerHostEvent,
} from "../../../ipc-contracts/ipc-channels";
import {
  bootSandboxRoot,
  invoke,
  WORDS,
  UNSYNCABLE_WORDS,
  bootTwoWindows,
  quitOutcome,
  UNTIL_SETTLED,
  bootShell as shell,
  useBootHarness,
} from "./boot-harness";

useBootHarness();

describe("a relaunch", () => {
  /** What the macOS move-to-Applications prompt does once the person accepts. */
  async function acceptMoveToApplications(): Promise<void> {
    const resourcesPath = `${bootSandboxRoot()}/resources`;
    mkdirSync(resourcesPath, { recursive: true });
    writeFileSync(`${resourcesPath}/app-update.yml`, "");
    Object.defineProperty(process, "resourcesPath", {
      configurable: true,
      value: resourcesPath,
      writable: true,
    });
    Object.defineProperty(process, "platform", {
      configurable: true,
      value: "darwin",
    });
    const { maybePromptRelocateToApplications } =
      await import("../../app/relocate-to-applications");
    await maybePromptRelocateToApplications();
  }

  it("Move to Applications relaunches immediately when only syncable/journaled words exist", async () => {
    const { a, b } = await bootTwoWindows([WORDS], []);

    await acceptMoveToApplications();

    expect(shell.relocationMoves).toBe(1);
    expect(await quitOutcome()).toBe("app quit");
    expect(a.quitQuestions).toHaveLength(0);
    expect(b.quitQuestions).toHaveLength(0);
    // Only the initial "Move to Applications Folder" prompt showed.
    expect(shell.dialogCalls).toHaveLength(1);
  });

  it.each([
    { label: "Cancel", response: 0, moved: 0, quit: false },
    { label: "Move and discard", response: 1, moved: 1, quit: true },
  ])(
    "Move to Applications shows a relocation-specific native confirm for unsyncable work ($label)",
    async ({ response, moved, quit }) => {
      const { a } = await bootTwoWindows([UNSYNCABLE_WORDS], []);
      shell.dialogDeferred = true;

      const movePromise = acceptMoveToApplications();
      await vi.waitFor(() => {
        expect(shell.pendingDialogs).toHaveLength(1);
      }, UNTIL_SETTLED);
      // Accept the initial "Move to Applications Folder" dialog.
      shell.pendingDialogs[0].resolve({ response: 0 });

      await vi.waitFor(() => {
        expect(shell.pendingDialogs).toHaveLength(2);
      }, UNTIL_SETTLED);
      expect(shell.dialogCalls[1]).toMatchObject({
        type: "warning",
        message: "Move to Applications and discard unsaved work?",
        buttons: ["Cancel", "Move and discard"],
        defaultId: 0,
        cancelId: 0,
      });
      shell.pendingDialogs[1].resolve({ response });
      await movePromise;

      expect(shell.relocationMoves).toBe(moved);
      expect(a.quitQuestions).toHaveLength(0);
      if (quit) {
        expect(await quitOutcome()).toBe("app quit");
      } else {
        expect(shell.quitCompleted).toBe(0);
      }
    },
  );

  it("Move to Applications aborts when a concurrent Quit is already in flight on entry", async () => {
    await bootTwoWindows([], []);
    shell.quitMode = "ask";
    shell.hostRunning = true;
    shell.dialogDeferred = true;

    shell.quit();
    await vi.waitFor(() => {
      expect(shell.pendingDialogs).toHaveLength(1);
    }, UNTIL_SETTLED);

    const movePromise = acceptMoveToApplications();
    await vi.waitFor(() => {
      expect(shell.pendingDialogs).toHaveLength(2);
    }, UNTIL_SETTLED);
    // Accept "Move to Applications Folder" while Host Quit is still in flight.
    shell.pendingDialogs[1].resolve({ response: 0 });
    await movePromise;

    expect(shell.relocationMoves).toBe(0);
    // Cancel Host Quit so no background quit leaks after the test.
    shell.pendingDialogs[0].resolve({ response: 2 });
    expect(await quitOutcome()).toBe("app stayed open");
  });

  it("Move to Applications aborts when a concurrent relaunch Quit starts while the clean check is running", async () => {
    const { a } = await bootTwoWindows([], []);
    a.suppressFreshReply = true;
    shell.dialogDeferred = true;

    const movePromise = acceptMoveToApplications();
    await vi.waitFor(() => {
      expect(shell.pendingDialogs).toHaveLength(1);
    }, UNTIL_SETTLED);
    // Accept Move; the relocation gate enters readCrossWindowUnsyncableReport.
    shell.pendingDialogs[0].resolve({ response: 0 });
    await vi.waitFor(() => {
      expect(
        a.window.messagesOn(RunnerHostEvent.getFreshUnsyncedSnapshot),
      ).toHaveLength(1);
    }, UNTIL_SETTLED);

    // A concurrent relaunch Quit raises quitting state before the check completes.
    shell.installing = true;
    shell.quit();
    await movePromise;

    expect(shell.relocationMoves).toBe(0);
    expect(await quitOutcome()).toBe("app quit");
  });

  it("Move to Applications aborts when a concurrent relaunch Quit starts while the unsyncable confirm is open", async () => {
    await bootTwoWindows([UNSYNCABLE_WORDS], []);
    shell.dialogDeferred = true;

    const movePromise = acceptMoveToApplications();
    await vi.waitFor(() => {
      expect(shell.pendingDialogs).toHaveLength(1);
    }, UNTIL_SETTLED);
    shell.pendingDialogs[0].resolve({ response: 0 });
    await vi.waitFor(() => {
      expect(shell.pendingDialogs).toHaveLength(2);
    }, UNTIL_SETTLED);

    // Concurrent relaunch Quit starts while the native relocation confirm is open.
    shell.installing = true;
    shell.quit();
    shell.pendingDialogs[1].resolve({ response: 1 });
    await movePromise;

    expect(shell.relocationMoves).toBe(0);
    expect(await quitOutcome()).toBe("app quit");
  });

  it("a direct installUpdate request asks in the window that asked using reviewOnly polling, and installs nothing once the person cancels", async () => {
    const { a, b } = await bootTwoWindows([UNSYNCABLE_WORDS], []);
    b.installAnswer = "userCancelled";

    await invoke(RunnerHostInvoke.appUpdateInstall, b.window);

    // The update confirmation reaches the initiating window (B), carrying the
    // app-wide rows - A's retained Epic included - and nobody else is asked.
    expect(b.installPrompts).toEqual([{ epics: [UNSYNCABLE_WORDS] }]);
    expect(
      a.window.messagesOn(RunnerHostEvent.appUpdateInstallRequested),
    ).toHaveLength(0);
    expect(a.quitQuestions).toHaveLength(0);
    expect(a.freshReads.every((read) => read.reviewOnly)).toBe(true);
    expect(b.freshReads.every((read) => read.reviewOnly)).toBe(true);
    await vi.waitFor(() => {
      expect(b.answers).toEqual(["userCancelled"]);
    }, UNTIL_SETTLED);
    expect(
      await invoke(RunnerHostInvoke.unsyncableWorkAcrossWindows, b.window),
    ).toEqual({ epics: [UNSYNCABLE_WORDS] });
    expect(shell.installing).toBe(false);
    expect(shell.quitRequests).toBe(0);
    expect(shell.quitCompleted).toBe(0);
  });

  it("confirming installUpdate proceeds in one click with no re-confirm loop and drains the renderer once on relaunch", async () => {
    const { a, b } = await bootTwoWindows([UNSYNCABLE_WORDS], []);
    // Even if window A misses the 500ms review poll, ambient rows still catch
    // its unsyncable work and confirming installs immediately with zero loop.
    a.suppressFreshReply = true;
    b.installAnswer = "userConfirmedDiscard";

    await invoke(RunnerHostInvoke.appUpdateInstall, b.window);

    expect(await quitOutcome()).toBe("app quit");
    expect(shell.installing).toBe(true);
    expect(b.installPrompts).toEqual([{ epics: [UNSYNCABLE_WORDS] }]);
    expect(shell.dialogCalls).toEqual([]);
    // Exactly one teardown drain (reviewOnly: false) on relaunch, not two.
    const teardownDrains = b.freshReads.filter((read) => !read.reviewOnly);
    expect(teardownDrains).toHaveLength(1);
  });

  it("drains renderers once before native macOS quitAndInstall closes windows ahead of before-quit", async () => {
    Object.defineProperty(process, "platform", {
      configurable: true,
      value: "darwin",
    });
    const { a, b } = await bootTwoWindows([], []);
    shell.closeWindowsBeforeUpdateQuit = true;
    let aDestroyedAtDrain: boolean | null = null;
    let bDestroyedAtDrain: boolean | null = null;
    a.window.onSend((message) => {
      if (
        message.channel === RunnerHostEvent.getFreshUnsyncedSnapshot &&
        message.payload !== null &&
        typeof message.payload === "object" &&
        Reflect.get(message.payload, "reviewOnly") !== true
      ) {
        aDestroyedAtDrain = a.window.isDestroyed();
      }
    });
    b.window.onSend((message) => {
      if (
        message.channel === RunnerHostEvent.getFreshUnsyncedSnapshot &&
        message.payload !== null &&
        typeof message.payload === "object" &&
        Reflect.get(message.payload, "reviewOnly") !== true
      ) {
        bDestroyedAtDrain = b.window.isDestroyed();
      }
    });

    await invoke(RunnerHostInvoke.appUpdateInstall, b.window);

    expect(await quitOutcome()).toBe("app quit");
    expect(shell.installing).toBe(true);
    expect(a.window.isDestroyed()).toBe(true);
    expect(b.window.isDestroyed()).toBe(true);
    expect(aDestroyedAtDrain).toBe(false);
    expect(bDestroyedAtDrain).toBe(false);
    expect(a.freshReads.filter((read) => !read.reviewOnly)).toHaveLength(1);
    expect(b.freshReads.filter((read) => !read.reviewOnly)).toHaveLength(1);
  });

  it("on Linux/Windows, defers the single renderer drain to before-quit after installDownloadedUpdate starts", async () => {
    Object.defineProperty(process, "platform", {
      configurable: true,
      value: "linux",
    });
    const { a, b } = await bootTwoWindows([], []);
    let installingAtDrain: boolean | null = null;
    b.window.onSend((message) => {
      if (
        message.channel === RunnerHostEvent.getFreshUnsyncedSnapshot &&
        message.payload !== null &&
        typeof message.payload === "object" &&
        Reflect.get(message.payload, "reviewOnly") !== true
      ) {
        installingAtDrain = shell.installing;
      }
    });

    await invoke(RunnerHostInvoke.appUpdateInstall, b.window);

    expect(await quitOutcome()).toBe("app quit");
    expect(shell.installing).toBe(true);
    expect(installingAtDrain).toBe(true);
    expect(a.freshReads.filter((read) => !read.reviewOnly)).toHaveLength(1);
    expect(b.freshReads.filter((read) => !read.reviewOnly)).toHaveLength(1);
  });

  it("holds the exit gate across the macOS pre-install drain so an overlapping Restart request cannot start a second review or drain", async () => {
    Object.defineProperty(process, "platform", {
      configurable: true,
      value: "darwin",
    });
    const { a, b } = await bootTwoWindows([], []);
    let drainRequestId: string | null = null;
    a.window.onSend((message) => {
      if (
        message.channel === RunnerHostEvent.getFreshUnsyncedSnapshot &&
        message.payload !== null &&
        typeof message.payload === "object" &&
        Reflect.get(message.payload, "reviewOnly") !== true
      ) {
        const requestId: unknown = Reflect.get(message.payload, "requestId");
        if (typeof requestId === "string") drainRequestId = requestId;
      }
    });
    // Let the initial reviewOnly poll answer, then pause the teardown drain on A.
    const originalPush = a.window.sent.length;
    a.window.onSend((message) => {
      if (
        message.channel === RunnerHostEvent.getFreshUnsyncedSnapshot &&
        message.payload !== null &&
        typeof message.payload === "object" &&
        Reflect.get(message.payload, "reviewOnly") === true
      ) {
        a.suppressFreshReply = true;
      }
    });

    const firstInstall = invoke(RunnerHostInvoke.appUpdateInstall, b.window);
    await vi.waitFor(() => {
      expect(drainRequestId).not.toBeNull();
    }, UNTIL_SETTLED);
    expect(shell.installing).toBe(false);
    const reviewPollsBeforeOverlap = b.freshReads.filter(
      (read) => read.reviewOnly,
    ).length;

    // A second overlapping Restart while the pre-drain is held must be rejected
    // by the gate without running a second review or a second teardown drain.
    await invoke(RunnerHostInvoke.appUpdateInstall, a.window);
    expect(b.freshReads.filter((read) => read.reviewOnly).length).toBe(
      reviewPollsBeforeOverlap,
    );
    expect(b.freshReads.filter((read) => !read.reviewOnly).length).toBe(1);
    expect(a.window.sent.length).toBeGreaterThan(originalPush);

    // Finish the first pre-drain; the first install proceeds once.
    await invoke(RunnerHostInvoke.freshUnsyncedSnapshotResponse, a.window, {
      requestId: drainRequestId,
      snapshot: [],
    });
    await firstInstall;

    expect(await quitOutcome()).toBe("app quit");
    expect(shell.installing).toBe(true);
    expect(b.freshReads.filter((read) => !read.reviewOnly)).toHaveLength(1);
  });

  it("releases the exit gate when the window holding the update prompt becomes unresponsive so Quit can proceed", async () => {
    const { a, b } = await bootTwoWindows([UNSYNCABLE_WORDS], []);
    b.installAnswer = "hold";

    await invoke(RunnerHostInvoke.appUpdateInstall, b.window);
    await vi.waitFor(() => {
      expect(b.installPrompts).toHaveLength(1);
    }, UNTIL_SETTLED);
    expect(shell.installing).toBe(false);

    b.window.emitWebContents("unresponsive");
    expect(b.withdrawnRequestIds).toHaveLength(1);
    // Work in window A is untouched after the unresponsive update prompt aborts.
    expect(
      await invoke(RunnerHostInvoke.unsyncableWorkAcrossWindows, a.window),
    ).toEqual({ epics: [UNSYNCABLE_WORDS] });

    // With the update prompt withdrawn and the null-scope gate released, Quit
    // is no longer blocked and reaches window A cleanly.
    a.answer = "userConfirmedDiscard";
    shell.quit();
    expect(await quitOutcome()).toBe("app quit");
    expect(shell.installing).toBe(false);
    expect(a.quitQuestions).toHaveLength(1);
  });

  it("prompts on both Restart and Move when a post-flush review reply surfaces an unstored cut that was non-unsyncable in ambient cache", async () => {
    const { a, b } = await bootTwoWindows([WORDS], []);
    // Ambient cache holds only syncable WORDS (as during an in-flight stalled
    // IDB write); the post-flush review reply promotes it to UNSYNCABLE_WORDS.
    a.rows = [UNSYNCABLE_WORDS];
    b.installAnswer = "userCancelled";

    await invoke(RunnerHostInvoke.appUpdateInstall, b.window);
    expect(b.installPrompts).toEqual([{ epics: [UNSYNCABLE_WORDS] }]);
    expect(shell.installing).toBe(false);

    // Move to Applications sees the same post-flush unsyncable row and prompts.
    shell.dialogDeferred = true;
    const movePromise = acceptMoveToApplications();
    await vi.waitFor(() => {
      expect(shell.pendingDialogs).toHaveLength(1);
    }, UNTIL_SETTLED);
    shell.pendingDialogs[0].resolve({ response: 0 });
    await vi.waitFor(() => {
      expect(shell.pendingDialogs).toHaveLength(2);
    }, UNTIL_SETTLED);
    expect(shell.dialogCalls[1]).toMatchObject({
      message: "Move to Applications and discard unsaved work?",
    });
    shell.pendingDialogs[1].resolve({ response: 0 });
    await movePromise;
    expect(shell.relocationMoves).toBe(0);
  });

  it.each(["render-process-gone", "did-navigate"] as const)(
    "installUpdate ignores a dirty window that emitted %s and installs without prompting",
    async (event) => {
      const { a, b } = await bootTwoWindows([UNSYNCABLE_WORDS], []);
      a.window.emitWebContents(event);

      await invoke(RunnerHostInvoke.appUpdateInstall, b.window);

      expect(await quitOutcome()).toBe("app quit");
      expect(shell.installing).toBe(true);
      expect(b.installPrompts).toEqual([]);
      expect(shell.dialogCalls).toEqual([]);
    },
  );

  // GUARD: today's rule - the update door asks only for work that can never
  // sync; a dirty session that can still drain installs with no prompt.
  it("GUARD: a direct installUpdate request with only work that can still sync installs without asking", async () => {
    const { a, b } = await bootTwoWindows([WORDS], []);

    await invoke(RunnerHostInvoke.appUpdateInstall, b.window);

    expect(await quitOutcome()).toBe("app quit");
    expect(a.quitQuestions).toHaveLength(0);
    expect(b.installPrompts).toHaveLength(0);
  });

  // GUARD: nothing unconfirmed anywhere, so the move relaunches at once.
  it("GUARD: Move to Applications with no words anywhere relaunches without asking", async () => {
    const { a, b } = await bootTwoWindows([], []);

    await acceptMoveToApplications();

    expect(shell.relocationMoves).toBe(1);
    expect(await quitOutcome()).toBe("app quit");
    expect(a.quitQuestions).toHaveLength(0);
    expect(b.quitQuestions).toHaveLength(0);
  });
});
