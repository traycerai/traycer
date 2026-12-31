import { it, describe, expect, vi } from "vitest";
import { RunnerHostInvoke } from "../../../ipc-contracts/ipc-channels";
import type { BootWindow } from "./boot-fixtures";
import {
  invoke,
  WORDS,
  OTHER_WORDS,
  UNSYNCABLE_WORDS,
  bootTwoWindows,
  closed,
  UNTIL_SETTLED,
  bootShell as shell,
  useBootHarness,
} from "./boot-harness";

useBootHarness();

type CloseTrigger =
  | "the window's own close (red button, window.close())"
  | "Window > Close";

const CLOSE_TRIGGERS: readonly CloseTrigger[] = [
  "the window's own close (red button, window.close())",
  "Window > Close",
];

function closeWindow(
  trigger: CloseTrigger,
  window: BootWindow,
): Promise<unknown> {
  if (trigger === "Window > Close") {
    return invoke(
      RunnerHostInvoke.windowsRequestClose,
      window,
      window.windowId,
    );
  }
  window.close();
  return Promise.resolve();
}

describe("closing a window", () => {
  it.each(CLOSE_TRIGGERS)(
    "holds the close of a window that holds words, via %s",
    async (trigger) => {
      const { a, b } = await bootTwoWindows([UNSYNCABLE_WORDS], []);

      await closeWindow(trigger, a.window);

      expect(a.window.isDestroyed()).toBe(false);
      // Its words are still there for the rest of the app to see.
      expect(
        await invoke(RunnerHostInvoke.unsyncableWorkAcrossWindows, b.window),
      ).toEqual({ epics: [UNSYNCABLE_WORDS] });
    },
  );

  // GUARD: a window with no unconfirmed words closes as it always did. A
  // correct close may ask the window's renderer first, so this waits for the
  // window to actually go away.
  it.each(CLOSE_TRIGGERS)(
    "GUARD: closes a window that holds no words, via %s",
    async (trigger) => {
      const { b } = await bootTwoWindows([WORDS], []);
      const gone = closed(b.window);

      await closeWindow(trigger, b.window);
      await gone;

      expect(b.window.isDestroyed()).toBe(true);
      expect(b.quitQuestions).toHaveLength(0);
    },
  );

  describe("when the window's renderer never answers the fresh query", () => {
    it("a window whose last push held words stays alive and is asked", async () => {
      const { a } = await bootTwoWindows([UNSYNCABLE_WORDS], []);
      a.suppressFreshReply = true;
      a.answer = "userCancelled";

      a.window.close();

      expect(a.window.isDestroyed()).toBe(false);
      await vi.waitFor(() => {
        expect(a.quitQuestions).toHaveLength(1);
      }, UNTIL_SETTLED);
      expect(a.window.isDestroyed()).toBe(false);
    });

    // GUARD: the same silence from a window whose last push held nothing is
    // not a reason to ask.
    it("GUARD: a window whose last push held nothing reaches closed with no question", async () => {
      const { b } = await bootTwoWindows([WORDS], []);
      b.suppressFreshReply = true;
      const gone = closed(b.window);

      b.window.close();
      await gone;

      expect(b.window.isDestroyed()).toBe(true);
      expect(b.quitQuestions).toHaveLength(0);
    });
  });

  it.each([
    { label: "Close anyway", response: 0, destroyed: true },
    { label: "Keep open", response: 1, destroyed: false },
  ])(
    "wedged dirty window falls back to one native prompt ($label) without touching sibling windows",
    async ({ response, destroyed }) => {
      const { a, b } = await bootTwoWindows([UNSYNCABLE_WORDS], []);
      a.wedged = true;
      shell.dialogResponse = response;
      const gone = closed(a.window);

      a.window.close();

      await vi.waitFor(() => {
        expect(shell.dialogCalls).toHaveLength(1);
      }, UNTIL_SETTLED);
      if (destroyed) {
        await gone;
      } else {
        await vi.waitFor(() => {
          expect(a.window.isDestroyed()).toBe(false);
        }, UNTIL_SETTLED);
      }
      expect(a.window.isDestroyed()).toBe(destroyed);
      expect(b.window.isDestroyed()).toBe(false);
      expect(shell.dialogCalls).toHaveLength(1);
    },
  );

  it.each(["render-process-gone", "did-navigate"] as const)(
    "closes without a native box when the renderer emits %s while the close prompt is open",
    async (event) => {
      const { a } = await bootTwoWindows([UNSYNCABLE_WORDS], []);
      a.answer = "hold";
      const gone = closed(a.window);

      a.window.close();
      await vi.waitFor(() => {
        expect(a.heldCount).toBe(1);
      }, UNTIL_SETTLED);

      a.window.emitWebContents(event);
      await gone;

      expect(a.window.isDestroyed()).toBe(true);
      expect(shell.dialogCalls).toEqual([]);
    },
  );

  it("cancelling a hidden window's close restores visibility and focus, keeps browser guests alive, and a later close asks afresh", async () => {
    const { a, b } = await bootTwoWindows([], [WORDS]);
    await invoke(
      RunnerHostInvoke.windowsRequestFocus,
      a.window,
      a.window.windowId,
    );
    b.window.hide();
    shell.nativeTabWindows.add(b.window.windowId);
    b.answer = "userCancelled";

    await invoke(
      RunnerHostInvoke.windowsRequestClose,
      a.window,
      b.window.windowId,
    );
    await vi.waitFor(() => {
      expect(b.answers).toEqual(["userCancelled"]);
      expect(b.window.isVisible()).toBe(false);
      expect(a.window.isFocused()).toBe(true);
    }, UNTIL_SETTLED);

    expect(b.window.isDestroyed()).toBe(false);
    expect(b.window.isVisible()).toBe(false);
    expect(b.window.isFocused()).toBe(false);
    expect(a.window.isVisible()).toBe(true);
    expect(a.window.isFocused()).toBe(true);
    expect(shell.captureStarted).toBe(0);

    await b.push([WORDS, OTHER_WORDS]);
    const gone = closed(b.window);
    b.answer = "userConfirmedDiscard";
    await vi.waitFor(async () => {
      await invoke(
        RunnerHostInvoke.windowsRequestClose,
        a.window,
        b.window.windowId,
      );
      expect(b.quitEpicIds.length).toBeGreaterThanOrEqual(2);
    }, UNTIL_SETTLED);
    await gone;
    expect(b.quitEpicIds.at(-1)).toEqual(["epic-words", "epic-other"]);
  });
});

describe("a renderer that acknowledges the close question and then wedges", () => {
  it("does not pop a second native prompt while a responsive user reads past 30s", async () => {
    const { a } = await bootTwoWindows([UNSYNCABLE_WORDS], []);
    a.answer = "hold";
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    a.window.close();
    await vi.waitFor(() => {
      expect(a.heldCount).toBe(1);
    }, UNTIL_SETTLED);

    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(shell.dialogCalls).toEqual([]);
    expect(a.heldCount).toBe(1);
    expect(a.window.isDestroyed()).toBe(false);

    await a.answerHeld("userCancelled");
    expect(shell.dialogCalls).toEqual([]);
    expect(a.window.isDestroyed()).toBe(false);
  });

  it("falls back to one native prompt if the window becomes unresponsive after acknowledging Close", async () => {
    const { a } = await bootTwoWindows([UNSYNCABLE_WORDS], []);
    a.answer = "hold";
    shell.dialogResponse = 1;

    a.window.close();
    await vi.waitFor(() => {
      expect(a.heldCount).toBe(1);
    }, UNTIL_SETTLED);

    a.window.emitWebContents("unresponsive");
    await vi.waitFor(() => {
      expect(shell.dialogCalls).toHaveLength(1);
    }, UNTIL_SETTLED);
    expect(a.window.isDestroyed()).toBe(false);
  });

  it("does not leave the close stuck: a repeat close still reaches the person, and the window is never closed silently", async () => {
    const { a } = await bootTwoWindows([UNSYNCABLE_WORDS], []);
    a.answer = "hold";
    // A native question, if main falls back to one, is answered "Keep open".
    shell.dialogResponse = 1;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    a.window.close();
    await vi.waitFor(() => {
      expect(a.heldCount).toBe(1);
    }, UNTIL_SETTLED);
    // The renderer is alive but never answers. Give main five minutes; no
    // unprompted native box fires while waiting.
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(shell.dialogCalls).toEqual([]);
    const askedBefore = a.quitQuestions.length + shell.dialogCalls.length;

    a.window.close();

    await vi.waitFor(() => {
      expect(a.quitQuestions.length + shell.dialogCalls.length).toBeGreaterThan(
        askedBefore,
      );
    }, UNTIL_SETTLED);
    expect(shell.dialogCalls).toHaveLength(1);
    expect(a.window.isDestroyed()).toBe(false);
  });
});
