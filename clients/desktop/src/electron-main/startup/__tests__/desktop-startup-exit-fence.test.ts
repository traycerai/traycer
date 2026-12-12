import { describe, expect, it, vi } from "vitest";
import { RunnerHostInvoke } from "../../../ipc-contracts/ipc-channels";
import type { FakeRenderer } from "./boot-fixtures";
import {
  bootOneWindow,
  bootTwoWindows,
  bootUnreadyWindow,
  bootShell as shell,
  invoke,
  quitOutcome,
  useBootHarness,
  WORDS,
  type Rig,
} from "./boot-harness";

// The exit fence: a window that takes part in it seals its work for main, and
// nothing new may be admitted between that seal and the exit's last step.
// These cases hold the exits to what the person was asked: a late update never
// goes through unseen, a window that cannot answer is not a reason to lose an
// explicit "Close anyway", and an exit nobody changed asks once.

useBootHarness();

/** Words on a second Epic, typed after the person's first answer. */
const OTHER_WORDS = {
  ...WORDS,
  epicId: "epic-other",
  title: "Words on another Epic",
};

type Exit = "quit" | "window close";

function held(renderer: FakeRenderer, count: number): Promise<void> {
  return vi.waitFor(
    () => {
      expect(renderer.heldCount).toBe(count);
    },
    { timeout: 3_000 },
  );
}

/** Two windows that take part in the fence; the exit is up to the caller. */
async function bootFenced(
  rowsA: Parameters<typeof bootTwoWindows>[0],
  rowsB: Parameters<typeof bootTwoWindows>[1],
): Promise<Rig> {
  const rig = await bootTwoWindows(rowsA, rowsB);
  rig.a.fenceCapable = true;
  rig.b.fenceCapable = true;
  return rig;
}

/** Starts the exit; a window close is of B, which owns embedded browser guests. */
function startExit(exit: Exit, rig: Rig): void {
  if (exit === "quit") {
    shell.quit();
    return;
  }
  shell.nativeTabWindows.add(rig.b.window.windowId);
  rig.b.window.close();
}

/**
 * Settles a refused exit: a close made while the refused one is still finishing
 * only joins it, so the person's question reaching them again is the settle
 * point, and the exit is asked afresh.
 */
async function askedAgain(exit: Exit, rig: Rig): Promise<void> {
  if (exit === "quit") {
    const stayedOpen = shell.quitStayedOpen;
    shell.quit();
    await held(rig.b, 1);
    expect(shell.quitStayedOpen).toBe(stayedOpen);
    return;
  }
  await vi.waitFor(
    () => {
      rig.b.window.close();
      expect(rig.b.heldCount).toBe(1);
    },
    { timeout: 3_000 },
  );
}

type Outcome = "app quit" | "app stayed open" | "window closed" | "window kept";

/** The person answers the question on screen; what the exit then comes to. */
async function outcomeOfAnswer(
  exit: Exit,
  rig: Rig,
  answer: "userConfirmedDiscard" | "userCancelled",
): Promise<Outcome> {
  const gone = new Promise<void>((resolve) => {
    rig.b.window.once("closed", () => {
      resolve();
    });
  });
  await rig.b.answerHeld(answer);
  if (exit === "quit") return quitOutcome();
  if (answer === "userConfirmedDiscard") {
    await gone;
    return "window closed";
  }
  await askedAgain(exit, rig);
  return rig.b.window.isDestroyed() ? "window closed" : "window kept";
}

describe("an update that is on its way when the exit is sealed", () => {
  // The window reads as clean and holds its fence. An update that no input
  // fence stops (an active composition, an async editor action) is delivered
  // the instant after the sealing answer, and the window's body-edit admission
  // refuses it: it is not applied, so the exit goes ahead on what was sealed
  // and nothing the person has is lost unseen. (The fence is not asserted
  // released here: the window, or the app, is gone.)
  it.each(["quit", "window close"] as const)(
    "GUARD: a %s goes ahead on the sealed answer when an update delivered after the seal is refused",
    async (exit) => {
      const rig = await bootFenced([], []);
      rig.b.refuseEditsWhileFenced = true;
      rig.b.answer = "userCancelled";
      rig.b.typeAfterSealReply = [WORDS];
      const gone = new Promise<void>((resolve) => {
        rig.b.window.once("closed", () => {
          resolve();
        });
      });

      startExit(exit, rig);

      if (exit === "quit") {
        expect(await quitOutcome()).toBe("app quit");
      } else {
        await gone;
        expect(rig.b.window.isDestroyed()).toBe(true);
      }
      expect(rig.b.quitQuestions).toHaveLength(0);
      expect(rig.b.refusedEdits).toEqual([[WORDS]]);
      expect(rig.b.holdsWords()).toBe(false);
    },
  );

  // An update delivered before the sealing answer is in that answer. A window
  // close asks about it; a Quit asked nobody about words the final read finds,
  // so it shows the one system box, and the person's choice decides.
  it("GUARD: a window close is asked about an update delivered before the seal answer", async () => {
    const rig = await bootFenced([], []);
    rig.b.refuseEditsWhileFenced = true;
    rig.b.answer = "hold";
    // The window reads as clean, and the update lands before the seal.
    rig.b.typeAfterFreshReply = [WORDS];

    startExit("window close", rig);
    await held(rig.b, 1);

    expect(rig.b.quitEpicIds).toEqual([["epic-words"]]);
    expect(await outcomeOfAnswer("window close", rig, "userCancelled")).toBe(
      "window kept",
    );
    expect(shell.captureStarted).toBe(0);
    expect(rig.b.heldFences.size).toBe(0);
  });

  it("a quit finds an update delivered before the seal answer, shows the one system box, and Quit anyway quits", async () => {
    const rig = await bootFenced([], []);
    rig.b.refuseEditsWhileFenced = true;
    rig.b.typeAfterFreshReply = [WORDS];
    shell.dialogResponse = 0;

    shell.quit();

    expect(await quitOutcome()).toBe("app quit");
    expect(shell.dialogCalls).toEqual([
      expect.objectContaining({
        message: "Traycer could not check for unsaved changes.",
        buttons: ["Quit anyway", "Cancel"],
      }),
    ]);
    expect(rig.b.quitQuestions).toHaveLength(0);
  });

  it("a quit finds an update delivered before the seal answer, and Cancel at the one system box leaves no fence, no teardown, and a next Quit that asks", async () => {
    const rig = await bootFenced([], []);
    rig.b.refuseEditsWhileFenced = true;
    rig.b.typeAfterFreshReply = [WORDS];
    shell.dialogResponse = 1;

    shell.quit();

    expect(await quitOutcome()).toBe("app stayed open");
    expect(shell.dialogCalls).toEqual([
      expect.objectContaining({
        message: "Traycer could not check for unsaved changes.",
        buttons: ["Quit anyway", "Cancel"],
      }),
    ]);
    expect(rig.b.quitQuestions).toHaveLength(0);
    // The late words were seen by a read under the fence, not inferred.
    expect(
      rig.b.freshReads.some(
        ({ fenced, epicIds }) => fenced && epicIds.includes("epic-words"),
      ),
    ).toBe(true);
    expect(shell.captureStarted).toBe(0);
    expect(rig.b.heldFences.size).toBe(0);

    rig.b.answer = "hold";
    await askedAgain("quit", rig);
    expect(rig.b.quitEpicIds.at(-1)).toEqual(["epic-words"]);
  });
});

describe("a window that can no longer answer", () => {
  /**
   * B answered the protocol once, as a window that takes part in the fence,
   * and then stops answering. A is healthy and holds words of its own.
   */
  async function wedgedWindow(): Promise<Rig> {
    const rig = await bootFenced([WORDS], [WORDS]);
    rig.a.answer = "userCancelled";
    // The app-wide read is the real channel that reaches every window.
    await invoke(RunnerHostInvoke.unsyncableWorkAcrossWindows, rig.a.window);
    rig.b.wedged = true;
    return rig;
  }

  it("still closes once the person chooses Close anyway in the native question", async () => {
    const rig = await wedgedWindow();
    shell.dialogResponse = 0;

    rig.b.window.close();

    await vi.waitFor(
      () => {
        expect(rig.b.window.isDestroyed()).toBe(true);
      },
      { timeout: 6_000 },
    );
    expect(shell.dialogCalls).toHaveLength(1);
    // The healthy window is no part of it: it is not asked, and keeps its words.
    expect(rig.a.quitQuestions).toHaveLength(0);
    expect(rig.a.window.isDestroyed()).toBe(false);
    expect(rig.a.holdsWords()).toBe(true);
  }, 15_000);

  // GUARD (passes today): Keep open in the native question keeps the window
  // and its words.
  it("GUARD: stays open with its words once the person chooses Keep open in the native question", async () => {
    const rig = await wedgedWindow();
    shell.dialogResponse = 1;

    rig.b.window.close();
    await vi.waitFor(
      () => {
        expect(shell.dialogCalls).toHaveLength(1);
      },
      { timeout: 6_000 },
    );
    // A close made while the refused one is still finishing only joins it, so
    // a second native question is the settle point.
    await vi.waitFor(
      () => {
        rig.b.window.close();
        expect(shell.dialogCalls).toHaveLength(2);
      },
      { timeout: 6_000 },
    );

    expect(rig.b.window.isDestroyed()).toBe(false);
    expect(rig.b.holdsWords()).toBe(true);
    expect(rig.b.answers).toEqual([]);
    expect(rig.a.quitQuestions).toHaveLength(0);
    expect(rig.a.holdsWords()).toBe(true);
  }, 15_000);

  // GUARD (passes today): a window that cannot answer is never a way past a
  // healthy window's Keep open. Whatever the person is asked about the
  // wedged window, the quit stays open and nothing of A's is dropped.
  it.each([0, 1])(
    "GUARD: a quit stays open on a healthy window's Keep open, whatever the person answers for the wedged one (native choice %i)",
    async (choice) => {
      const rig = await wedgedWindow();
      shell.dialogResponse = choice;

      shell.quit();

      expect(await quitOutcome()).toBe("app stayed open");
      expect(rig.a.window.isDestroyed()).toBe(false);
      expect(rig.a.holdsWords()).toBe(true);
      expect(rig.b.window.isDestroyed()).toBe(false);
    },
    15_000,
  );
});

describe("an exit in which the person is asked", () => {
  it.each(["quit", "window close"] as const)(
    "GUARD: a %s where nothing changes after the first answer asks once and proceeds",
    async (exit) => {
      const rig = await bootFenced([], [WORDS]);
      rig.b.answer = "hold";

      startExit(exit, rig);
      await held(rig.b, 1);

      expect(await outcomeOfAnswer(exit, rig, "userConfirmedDiscard")).toBe(
        exit === "quit" ? "app quit" : "window closed",
      );
      expect(rig.b.quitQuestions).toHaveLength(1);
    },
  );

  // A window close asks again: the words that appeared are asked about, and
  // whatever the person says to them is what happens.
  it.each([
    ["userConfirmedDiscard", "window closed"],
    ["userCancelled", "window kept"],
  ] as const)(
    "GUARD: a window close where new words appear asks again, and the answer %s decides: %s",
    async (secondAnswer, outcome) => {
      const rig = await bootFenced([], [WORDS]);
      rig.b.answer = "hold";
      startExit("window close", rig);
      await held(rig.b, 1);
      rig.b.typeAfterAnswer = [WORDS, OTHER_WORDS];
      await rig.b.answerHeld("userConfirmedDiscard");
      await held(rig.b, 1);

      expect(rig.b.quitEpicIds).toHaveLength(2);
      expect(rig.b.quitEpicIds[1]).toContain("epic-other");
      expect(await outcomeOfAnswer("window close", rig, secondAnswer)).toBe(
        outcome,
      );
    },
  );

  // A Quit asks each window once. Words that appear after its answer are not
  // asked about again: the one system box shows, and its choice decides.
  it.each([
    [0, "app quit"],
    [1, "app stayed open"],
  ] as const)(
    "a quit where new words appear after the first answer shows the one system box: native choice %i is %s",
    async (choice, outcome) => {
      const rig = await bootFenced([], [WORDS]);
      rig.b.answer = "hold";
      shell.quit();
      await held(rig.b, 1);
      rig.b.typeAfterAnswer = [WORDS, OTHER_WORDS];
      shell.dialogResponse = choice;
      await rig.b.answerHeld("userConfirmedDiscard");

      expect(await quitOutcome()).toBe(outcome);
      expect(rig.b.quitEpicIds).toHaveLength(1);
      expect(shell.dialogCalls).toEqual([
        expect.objectContaining({
          message: "Traycer could not check for unsaved changes.",
        }),
      ]);
    },
  );

  // Keep open at any point ends the attempt: no fence is left held, and a
  // later exit asks afresh. A Quit has one question, then the system box.
  it.each([
    ["quit", "the first question"],
    ["quit", "the system box"],
    ["window close", "the first question"],
    ["window close", "the second question"],
  ] as const)(
    "GUARD: Keep open on %s's %s ends the attempt, and a later exit asks afresh",
    async (exit, point) => {
      const rig = await bootFenced([], [WORDS]);
      rig.b.answer = "hold";
      startExit(exit, rig);
      await held(rig.b, 1);
      if (point === "the system box") {
        rig.b.typeAfterAnswer = [WORDS, OTHER_WORDS];
        shell.dialogResponse = 1;
        await rig.b.answerHeld("userConfirmedDiscard");
      } else {
        if (point === "the second question") {
          rig.b.typeAfterAnswer = [WORDS, OTHER_WORDS];
          await rig.b.answerHeld("userConfirmedDiscard");
          await held(rig.b, 1);
        }
        await rig.b.answerHeld("userCancelled");
      }
      if (exit === "quit") {
        expect(await quitOutcome()).toBe("app stayed open");
      }

      await askedAgain(exit, rig);

      expect(rig.b.heldFences.size).toBe(0);
      expect(rig.b.quitEpicIds.at(-1)).toContain("epic-words");
    },
  );
});

describe("a window with no work to report", () => {
  // The renderer of a signed-out or onboarding window answers the fresh read
  // from its live registry and holds the fence it is given.
  it("quits with no system box when the window answers clean and holds the fence", async () => {
    const renderer = await bootOneWindow([]);

    shell.quit();

    expect(await quitOutcome()).toBe("app quit");
    expect(shell.dialogCalls).toEqual([]);
    expect(renderer.freshReads.some(({ fenced }) => fenced)).toBe(true);
  });

  it("shows exactly one system box when the window never reports ready, and Cancel keeps the app open", async () => {
    await bootUnreadyWindow();
    shell.dialogResponse = 1;

    shell.quit();

    expect(await quitOutcome()).toBe("app stayed open");
    expect(shell.dialogCalls).toEqual([
      expect.objectContaining({
        message: "Traycer could not check for unsaved changes.",
        buttons: ["Quit anyway", "Cancel"],
      }),
    ]);
  });
});
