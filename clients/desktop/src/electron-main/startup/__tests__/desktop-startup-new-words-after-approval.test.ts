import { describe, expect, it, vi } from "vitest";
import {
  bootTwoWindows,
  closed,
  quitOutcome,
  bootShell as shell,
  useBootHarness,
  WORDS,
} from "./boot-harness";

// An approval to discard covers only the work it was given for. Window A holds
// words on Epic X and the person chooses to discard them; while the exit is
// still pending the approved edits sync, and the person types new words on the
// same Epic X. The exit must not go ahead on the earlier approval.

useBootHarness();

/** The same Epic X, with the words typed after the approval: a new revision. */
const NEW_WORDS = { ...WORDS, queueSize: 1, workRevision: "words-2" };

describe("new words on the same Epic after the person approved discarding", () => {
  it("a quit is not decided on the earlier approval: the person is not asked twice, and the one system box decides", async () => {
    const { a } = await bootTwoWindows([WORDS], []);
    a.answer = "userConfirmedDiscard";
    shell.quitMode = "ask";
    shell.hostRunning = true;
    shell.dialogDeferred = true;

    shell.quit();
    // A approved the discard; the host question is now open.
    await vi.waitFor(
      () => {
        expect(shell.pendingDialogs).toHaveLength(1);
      },
      { timeout: 3_000 },
    );
    expect(a.quitQuestions).toHaveLength(1);
    // The approved edits sync, then the person types new words on Epic X.
    await a.push([]);
    await a.push([NEW_WORDS]);
    shell.pendingDialogs[0].resolve({ response: 0 });

    await vi.waitFor(
      () => {
        expect(shell.pendingDialogs).toHaveLength(2);
      },
      { timeout: 3_000 },
    );
    expect(shell.dialogCalls.at(-1)).toMatchObject({
      message: "Traycer could not check for unsaved changes.",
      buttons: ["Quit anyway", "Cancel"],
    });
    expect(shell.quitCompleted).toBe(0);
    shell.pendingDialogs[1].resolve({ response: 1 });

    expect(await quitOutcome()).toBe("app stayed open");
    expect(a.quitQuestions).toHaveLength(1);
  });

  it("a window close is not decided on the earlier approval", async () => {
    const { a } = await bootTwoWindows([WORDS], []);
    a.answer = "hold";
    shell.nativeTabWindows.add(a.window.windowId);

    a.window.close();
    await vi.waitFor(
      () => {
        expect(a.heldCount).toBe(1);
      },
      { timeout: 3_000 },
    );
    // The person approves and, the instant after, types new words on Epic X:
    // every read from then on finds them.
    a.typeAfterAnswer = [NEW_WORDS];
    await a.answerHeld("userConfirmedDiscard");

    await vi.waitFor(
      () => {
        expect(a.quitQuestions.length > 1 || a.window.isDestroyed()).toBe(true);
      },
      { timeout: 3_000 },
    );
    // Teardown may only follow the last answer.
    expect(shell.captureStarted).toBe(0);
    expect(shell.profileCaptures).toEqual([]);
    expect(a.window.isDestroyed()).toBe(false);
    await vi.waitFor(
      () => {
        expect(a.heldCount).toBe(1);
      },
      { timeout: 3_000 },
    );
    await a.answerHeld("userCancelled");
    // A close made while the refused one is still finishing only joins it, so
    // the person's question reaching them again is the settle point.
    await vi.waitFor(
      () => {
        a.window.close();
        expect(a.heldCount).toBe(1);
      },
      { timeout: 3_000 },
    );

    expect(shell.captureStarted).toBe(0);
    expect(shell.profileCaptures).toEqual([]);
    expect(a.window.isDestroyed()).toBe(false);
    expect(a.quitQuestions).toHaveLength(3);
  });

  // GUARD: with no new words the one approval is enough and nothing is asked
  // twice.
  it("GUARD: a quit goes ahead on the one approval when no new words arrive", async () => {
    const { a } = await bootTwoWindows([WORDS], []);
    a.answer = "userConfirmedDiscard";
    shell.quitMode = "ask";
    shell.hostRunning = true;
    shell.dialogDeferred = true;

    shell.quit();
    await vi.waitFor(
      () => {
        expect(shell.pendingDialogs).toHaveLength(1);
      },
      { timeout: 3_000 },
    );
    await a.push([]);
    shell.pendingDialogs[0].resolve({ response: 0 });

    expect(await quitOutcome()).toBe("app quit");
    expect(a.quitQuestions).toHaveLength(1);
  });

  // GUARD: the same for a window close.
  it("GUARD: a window close goes ahead on the one approval when no new words arrive", async () => {
    const { a } = await bootTwoWindows([WORDS], []);
    a.answer = "userConfirmedDiscard";
    shell.nativeTabWindows.add(a.window.windowId);
    const capture = Promise.withResolvers<void>();
    shell.profileCaptureHeld = capture.promise;
    const gone = closed(a.window);

    a.window.close();
    await vi.waitFor(
      () => {
        expect(shell.profileCaptures).toEqual([a.window.windowId]);
      },
      { timeout: 3_000 },
    );
    await a.push([]);
    capture.resolve();
    await gone;

    expect(a.window.isDestroyed()).toBe(true);
    expect(shell.captureStarted).toBe(1);
    expect(a.quitQuestions).toHaveLength(1);
  });
});
