import { it, describe, expect, vi } from "vitest";
import { RunnerHostInvoke } from "../../../ipc-contracts/ipc-channels";
import { FakeRenderer } from "./boot-fixtures";
import {
  bootWindows,
  invoke,
  WORDS,
  OTHER_WORDS,
  UNSYNCABLE_WORDS,
  bootOneWindow,
  bootTwoWindows,
  quitOutcome,
  UNTIL_SETTLED,
  bootShell as shell,
  useBootHarness,
} from "./boot-harness";

useBootHarness();

describe("quit with several windows", () => {
  it("asks the window that holds the words, and does not quit on a clean window's say-so", async () => {
    const { a } = await bootTwoWindows([WORDS], []);
    a.answer = "userCancelled";

    shell.quit();

    expect(await quitOutcome()).toBe("app stayed open");
    expect(a.quitQuestions).toHaveLength(1);
  });

  it("quits once the window that holds the words agrees to discard them", async () => {
    const { a } = await bootTwoWindows([WORDS], []);
    a.answer = "userConfirmedDiscard";

    shell.quit();

    expect(await quitOutcome()).toBe("app quit");
    expect(a.quitQuestions).toHaveLength(1);
  });

  it("a window with none never answers for the window that still holds words", async () => {
    const { a, b } = await bootTwoWindows([WORDS], []);
    a.answer = "hold";

    shell.quit();
    // B is the most recently used window; it is asked and answers `proceed`
    // from its own empty registry. A's question is the only thing that may
    // decide the quit: wait until either A is asked or the quit has gone ahead.
    await vi.waitFor(() => {
      expect(a.quitQuestions.length + shell.quitCompleted).toBeGreaterThan(0);
    }, UNTIL_SETTLED);
    expect(shell.quitCompleted).toBe(0);
    expect(a.quitQuestions).toHaveLength(1);

    await a.answerHeld("userCancelled");
    expect(await quitOutcome()).toBe("app stayed open");
    expect(b.holdsWords()).toBe(false);
  });

  // GUARD: one window holding words that is also the most recently used one
  // already gets the quit question today.
  it("GUARD: a single window holding words, the most recently used, is asked and can cancel the quit", async () => {
    const a = await bootOneWindow([WORDS]);
    a.answer = "userCancelled";

    shell.quit();

    expect(await quitOutcome()).toBe("app stayed open");
    expect(a.quitQuestions).toHaveLength(1);
  });

  // GUARD: no window holds words, so nothing is asked.
  it("GUARD: no window holds words, so the app quits without asking", async () => {
    const { a, b } = await bootTwoWindows([], []);

    shell.quit();

    expect(await quitOutcome()).toBe("app quit");
    expect(a.quitQuestions).toHaveLength(0);
    expect(b.quitQuestions).toHaveLength(0);
  });

  it("shows one aggregated modal in the MRU dirty window when two windows hold words", async () => {
    const { a, b } = await bootTwoWindows([WORDS], [OTHER_WORDS]);
    b.answer = "userConfirmedDiscard";

    shell.quit();

    expect(await quitOutcome()).toBe("app quit");
    expect(a.quitQuestions).toHaveLength(0);
    expect(b.quitQuestions).toHaveLength(1);
    expect(b.quitAggregated).toEqual([true]);
    expect(b.quitEpicIds[0]).toEqual(["epic-words", "epic-other"]);
    expect(shell.dialogCalls).toEqual([]);
  });

  it("picks the most recently focused dirty window when a third clean window was focused last", async () => {
    const { a, b } = await bootTwoWindows([WORDS], [OTHER_WORDS]);
    // Open a third clean window C and focus A -> B -> C so B is the MRU dirty window.
    await invoke(RunnerHostInvoke.windowsRequestNew, b.window, null);
    const windowC = bootWindows()[2];
    const c = new FakeRenderer(windowC, invoke);
    await c.push([]);
    await invoke(
      RunnerHostInvoke.windowsRequestFocus,
      a.window,
      a.window.windowId,
    );
    await invoke(
      RunnerHostInvoke.windowsRequestFocus,
      b.window,
      b.window.windowId,
    );
    await invoke(
      RunnerHostInvoke.windowsRequestFocus,
      c.window,
      c.window.windowId,
    );
    b.answer = "userConfirmedDiscard";

    shell.quit();

    expect(await quitOutcome()).toBe("app quit");
    expect(a.quitQuestions).toHaveLength(0);
    expect(c.quitQuestions).toHaveLength(0);
    expect(b.quitQuestions).toHaveLength(1);
    expect(b.quitAggregated).toEqual([true]);
    expect(b.quitEpicIds[0]).toEqual(["epic-words", "epic-other"]);
  });

  it.each(["clears", "closes", "crashes"] as const)(
    "aggregated quit modal stays open when MRU clears locally, then withdraws and quits once the other dirty window %s",
    async (otherResolution) => {
      const { a, b } = await bootTwoWindows([WORDS], [OTHER_WORDS]);
      b.answer = "hold";

      shell.quit();
      await vi.waitFor(() => {
        expect(b.heldCount).toBe(1);
      }, UNTIL_SETTLED);
      expect(a.quitQuestions).toHaveLength(0);

      // Clearing MRU window B locally must not auto-proceed while A still holds words.
      await b.push([]);
      expect(shell.quitCompleted).toBe(0);
      expect(b.withdrawnRequestIds).toEqual([]);

      if (otherResolution === "clears") {
        await a.push([]);
      } else if (otherResolution === "closes") {
        a.window.destroy();
      } else {
        a.window.emitWebContents("render-process-gone");
      }

      expect(await quitOutcome()).toBe("app quit");
      expect(b.withdrawnRequestIds).toHaveLength(1);
      expect(shell.dialogCalls).toEqual([]);
    },
  );

  it("refreshes an open Quit modal in place when sibling B later reports a distinct unsyncable task Y and A drains", async () => {
    const siblingTaskY = {
      ...UNSYNCABLE_WORDS,
      epicId: "epic-sibling-y",
      title: "Sibling task Y",
    };
    const { a, b } = await bootTwoWindows([WORDS], []);
    a.answer = "hold";

    shell.quit();
    await vi.waitFor(() => {
      expect(a.heldCount).toBe(1);
    }, UNTIL_SETTLED);
    expect(a.quitAggregated).toEqual([true]);
    expect(a.quitEpicIds).toEqual([[WORDS.epicId]]);

    // While A's Quit modal is open, sibling B reports distinct unsyncable task Y.
    await b.push([siblingTaskY]);
    expect(a.quitQuestions).toHaveLength(1);
    expect(a.quitEpicIds).toEqual([[WORDS.epicId, siblingTaskY.epicId]]);

    // Window A drains cleanly: Quit must NOT auto-proceed while B holds Y, and
    // the open modal refreshes in place to name Y rather than stale X.
    await a.push([]);
    expect(shell.quitCompleted).toBe(0);
    expect(a.withdrawnRequestIds).toEqual([]);
    expect(a.quitQuestions).toHaveLength(1);
    expect(a.quitEpicIds).toEqual([[siblingTaskY.epicId]]);

    // Confirming "Quit and discard" after seeing Y proceeds cleanly.
    await a.answerHeld("userConfirmedDiscard");
    expect(await quitOutcome()).toBe("app quit");
    expect(shell.dialogCalls).toEqual([]);
  });

  it("cancels Quit when a stale discard click crosses an in-flight refresh introducing unseen sibling task Y", async () => {
    const siblingTaskY = {
      ...UNSYNCABLE_WORDS,
      epicId: "epic-sibling-unseen",
      title: "Unseen sibling task Y",
    };
    const { a, b } = await bootTwoWindows([WORDS], []);
    a.answer = "hold";

    shell.quit();
    await vi.waitFor(() => {
      expect(a.heldCount).toBe(1);
    }, UNTIL_SETTLED);
    expect(a.quitEpicIds).toEqual([[WORDS.epicId]]);

    // Drop the incoming refresh at A so A still displays only X (revision 0)
    // when sibling B reports unseen task Y.
    a.dropRefreshes = true;
    await b.push([siblingTaskY]);
    expect(a.quitEpicIds).toEqual([[WORDS.epicId]]);

    // Submitting discard from the stale X-only prompt must NOT discard Y unseen.
    await a.answerHeld("userConfirmedDiscard");
    expect(await quitOutcome()).toBe("app stayed open");
    expect(shell.quitCompleted).toBe(0);
    expect(shell.dialogCalls).toEqual([]);
  });

  it("cancels Quit when task Y drains, refreshes A to [X], then Y re-dirties while the final refresh is dropped", async () => {
    const { b } = await bootTwoWindows([WORDS], [OTHER_WORDS]);
    b.answer = "hold";

    shell.quit();
    await vi.waitFor(() => {
      expect(b.heldCount).toBe(1);
    }, UNTIL_SETTLED);
    expect(b.quitEpicIds).toEqual([[WORDS.epicId, OTHER_WORDS.epicId]]);

    // Task Y (OTHER_WORDS) drains -> refresh revision 1 delivers [WORDS] to B.
    await b.push([]);
    expect(b.quitEpicIds).toEqual([[WORDS.epicId]]);

    // Now drop the final refresh while Y acquires fresh unsaved work (revision 2).
    b.dropRefreshes = true;
    await b.push([OTHER_WORDS]);
    expect(b.quitEpicIds).toEqual([[WORDS.epicId]]);

    // Clicking Discard on the revision-1 [WORDS]-only prompt must NOT discard Y.
    await b.answerHeld("userConfirmedDiscard");
    expect(await quitOutcome()).toBe("app stayed open");
    expect(shell.quitCompleted).toBe(0);
    expect(shell.dialogCalls).toEqual([]);
  });

  it("falls back to ambient snapshots on timeout with zero 'could not check' boxes", async () => {
    const { a, b } = await bootTwoWindows([WORDS], []);
    a.suppressFreshReply = true;
    b.suppressFreshReply = true;
    a.answer = "userConfirmedDiscard";

    shell.quit();

    expect(await quitOutcome()).toBe("app quit");
    expect(a.quitQuestions).toHaveLength(1);
    expect(b.quitQuestions).toHaveLength(0);
    expect(shell.dialogCalls).toEqual([]);
  });

  it("skips a window that never mounted the lifecycle bridge and quits without a system box", async () => {
    const { runDesktopStartup } = await import("../desktop-startup");
    await runDesktopStartup();
    expect(bootWindows()).toHaveLength(1);

    shell.quit();

    expect(await quitOutcome()).toBe("app quit");
    expect(shell.dialogCalls).toEqual([]);
  });

  it("cancelling Quit restores hidden window visibility and focus, keeps browser guests alive, and later Quit asks afresh", async () => {
    const { a, b } = await bootTwoWindows([], [WORDS]);
    await invoke(
      RunnerHostInvoke.windowsRequestFocus,
      a.window,
      a.window.windowId,
    );
    b.window.hide();
    shell.nativeTabWindows.add(b.window.windowId);
    b.answer = "userCancelled";

    shell.quit();

    expect(await quitOutcome()).toBe("app stayed open");
    expect(b.window.isVisible()).toBe(false);
    expect(b.window.isFocused()).toBe(false);
    expect(a.window.isVisible()).toBe(true);
    expect(a.window.isFocused()).toBe(true);
    expect(shell.captureStarted).toBe(0);

    shell.quitStayedOpen = 0;
    await b.push([WORDS, OTHER_WORDS]);
    b.answer = "userConfirmedDiscard";
    shell.quit();

    expect(await quitOutcome()).toBe("app quit");
    expect(b.quitEpicIds.at(-1)).toEqual(["epic-words", "epic-other"]);
  });
});
