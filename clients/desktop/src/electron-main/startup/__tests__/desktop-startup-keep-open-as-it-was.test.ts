import { describe, expect, it, vi } from "vitest";
import { RunnerHostInvoke } from "../../../ipc-contracts/ipc-channels";
import type { FakeRenderer } from "./boot-fixtures";
import { FakeHostQuitModal } from "./boot-fixtures";
import {
  bootTwoWindows,
  bootShell as shell,
  bootWindows,
  invoke,
  quitOutcome,
  useBootHarness,
  WORDS,
} from "./boot-harness";

// A refusal at the last check leaves the app as it was.
//
// The person answers once, and the quit (or the window's close) then goes
// ahead - until the last check finds words that were not there at the first
// answer, and the person answers Keep open. Whatever the exit did on the way
// to that check - told the host what to do, saved a policy, finished
// recordings, sent the browser profile, took the window's browser guests down
// - was done for an exit that does not happen.

useBootHarness();

/** Words on a second Epic, typed after the person's first answer. */
const OTHER_WORDS = {
  ...WORDS,
  epicId: "epic-other",
  title: "Words on another Epic",
};

type HostAnswer = "keep" | "keep and remember" | "stop and remember";
type Typist = "the window that agreed" | "another window";

interface Late {
  readonly a: FakeRenderer;
  readonly b: FakeRenderer;
  readonly late: FakeRenderer;
}

function held(renderer: FakeRenderer, count: number): Promise<void> {
  return vi.waitFor(
    () => {
      expect(renderer.heldCount).toBe(count);
    },
    { timeout: 3_000 },
  );
}

/** The one system box is on screen after `before` native questions: Cancel. */
async function cancelTheSystemBox(before: number): Promise<void> {
  await vi.waitFor(
    () => {
      expect(shell.pendingDialogs).toHaveLength(before + 1);
    },
    { timeout: 3_000 },
  );
  expect(shell.dialogCalls.at(-1)).toMatchObject({
    message: "Traycer could not check for unsaved changes.",
    buttons: ["Quit anyway", "Cancel"],
  });
  shell.pendingDialogs[before].resolve({ response: 1 });
}

/**
 * B holds words; the person agrees to discard them. While the host question
 * is on screen (a step that only reads) words are typed on another Epic - by
 * B, or by A, which held nothing when it was first asked - and the person
 * answers the host question. The last check finds those words, which nobody was
 * asked about, so the one system box shows and the person answers Cancel.
 */
async function quitRefusedAtTheLastCheck(
  answer: HostAnswer,
  typist: Typist,
  agreeingWindowHidden: boolean,
): Promise<Late> {
  const { a, b } = await bootTwoWindows([], [WORDS]);
  if (agreeingWindowHidden) {
    await invoke(
      RunnerHostInvoke.windowsRequestFocus,
      a.window,
      a.window.windowId,
    );
    b.window.hide();
  }
  const late = typist === "the window that agreed" ? b : a;
  a.answer = "hold";
  b.answer = "hold";
  shell.quitMode = "ask";
  shell.hostRunning = true;
  const modal = new FakeHostQuitModal(b.window, invoke);
  // The native questions stay open until the test answers them: the host
  // question when nothing listens for the modal, and the one system box.
  shell.dialogDeferred = true;
  if (answer !== "keep") await modal.listen();
  const hostQuestions = answer === "keep" ? 1 : 0;

  shell.quit();
  await held(b, 1);
  await b.answerHeld("userConfirmedDiscard");
  await vi.waitFor(
    () => {
      expect(shell.pendingDialogs.length + modal.requests.length).toBe(1);
    },
    { timeout: 3_000 },
  );
  await late.push(
    typist === "the window that agreed" ? [WORDS, OTHER_WORDS] : [OTHER_WORDS],
  );
  switch (answer) {
    case "keep":
      shell.pendingDialogs[0].resolve({ response: 0 });
      break;
    case "keep and remember":
      await modal.answer({ kind: "keep", remember: true });
      break;
    case "stop and remember":
      await modal.answer({ kind: "stop", force: false, remember: true });
      break;
  }
  await cancelTheSystemBox(hostQuestions);
  expect(await quitOutcome()).toBe("app stayed open");
  // The words nobody was asked about were seen by the check that found them: a
  // read taken under this attempt's fence carried that Epic.
  expect(
    late.freshReads.some(
      ({ fenced, epicIds }) => fenced && epicIds.includes("epic-other"),
    ),
  ).toBe(true);
  return { a, b, late };
}

interface Step {
  readonly title: string;
  readonly answer: HostAnswer;
  readonly typist: Typist;
  readonly read: () => unknown;
  readonly expected: unknown;
}

const NOTHING_DONE: readonly Step[] = [
  {
    title: "no keep verdict is written for the host",
    answer: "keep",
    typist: "the window that agreed",
    read: () => shell.verdicts,
    expected: [],
  },
  {
    title: "no keep verdict is written when another window refuses",
    answer: "keep",
    typist: "another window",
    read: () => shell.verdicts,
    expected: [],
  },
  {
    title: "the host is not asked to stop",
    answer: "stop and remember",
    typist: "the window that agreed",
    read: () => shell.stopRequests,
    expected: [],
  },
  {
    title: "no stop verdict is written for the host",
    answer: "stop and remember",
    typist: "the window that agreed",
    read: () => shell.verdicts,
    expected: [],
  },
  {
    title: "the host is not asked to stop when another window refuses",
    answer: "stop and remember",
    typist: "another window",
    read: () => shell.stopRequests,
    expected: [],
  },
  {
    title: "Remember is not saved after Stop",
    answer: "stop and remember",
    typist: "the window that agreed",
    read: () => shell.modeWrites,
    expected: [],
  },
  {
    title: "Remember is not saved after Keep",
    answer: "keep and remember",
    typist: "the window that agreed",
    read: () => shell.modeWrites,
    expected: [],
  },
  {
    title: "the service definition is not refreshed",
    answer: "stop and remember",
    typist: "the window that agreed",
    read: () => shell.serviceRefreshes,
    expected: 0,
  },
  {
    title: "the soundtrack recordings are not finished",
    answer: "keep",
    typist: "the window that agreed",
    read: () => shell.soundtrackFinishes,
    expected: 0,
  },
  {
    title:
      "the soundtrack recordings are not finished when another window refuses",
    answer: "keep",
    typist: "another window",
    read: () => shell.soundtrackFinishes,
    expected: 0,
  },
  {
    title: "no browser profile is sent to the host",
    answer: "keep",
    typist: "the window that agreed",
    read: () => shell.profileCaptures,
    expected: [],
  },
  {
    title: "no browser profile is sent to the host when another window refuses",
    answer: "keep",
    typist: "another window",
    read: () => shell.profileCaptures,
    expected: [],
  },
];

describe("a quit the person refuses at the last check", () => {
  it.each(NOTHING_DONE)(
    "Keep open leaves the app as it was: $title",
    async (step) => {
      await quitRefusedAtTheLastCheck(step.answer, step.typist, false);

      expect(step.read()).toEqual(step.expected);
    },
  );

  // GUARD (passes today): the refusal itself works - nothing quit, every
  // window is still there, and the quit flag went down (`quitOutcome` reads it
  // as the app staying open).
  it.each(["the window that agreed", "another window"] as const)(
    "GUARD: the app stays open with every window alive when %s refuses",
    async (typist) => {
      const { a, b } = await quitRefusedAtTheLastCheck("keep", typist, false);

      expect(shell.quitCompleted).toBe(0);
      expect(a.window.isDestroyed()).toBe(false);
      expect(b.window.isDestroyed()).toBe(false);
    },
  );

  // A window shown only to be asked is put back as it was.
  it("a window that was hidden only to be asked is hidden again, and the window that had the focus has it back", async () => {
    const { a, b } = await quitRefusedAtTheLastCheck(
      "keep",
      "the window that agreed",
      true,
    );

    expect(b.window.isVisible()).toBe(false);
    expect(b.window.isFocused()).toBe(false);
    expect(a.window.isVisible()).toBe(true);
    expect(a.window.isFocused()).toBe(true);
  });

  // GUARD (passes today): the attempt ended with the quit, so the next quit
  // asks the window about everything it holds, the words it had approved
  // included. (The refused quit asked the window once and showed the box.)
  it("GUARD: a later quit asks afresh", async () => {
    const { b } = await quitRefusedAtTheLastCheck(
      "keep",
      "the window that agreed",
      false,
    );
    const asked = b.quitEpicIds.length;
    const stayedOpen = shell.quitStayedOpen;
    shell.dialogDeferred = false;

    shell.quit();
    await held(b, 1);

    expect(b.quitEpicIds.at(asked)).toEqual(["epic-words", "epic-other"]);
    await b.answerHeld("userCancelled");
    await vi.waitFor(
      () => {
        expect(shell.quitStayedOpen).toBeGreaterThan(stayedOpen);
      },
      { timeout: 3_000 },
    );
  });
});

/**
 * B owns embedded browser guests and holds words. The person agrees to
 * discard them and, the instant after, types on another Epic: main's next
 * read of the window answers for the old rows, every read after it finds the
 * new words. The person then answers Keep open.
 */
async function closeRefusedAtTheLastCheck(
  windowHidden: boolean,
): Promise<{ readonly a: FakeRenderer; readonly b: FakeRenderer }> {
  const { a, b } = await bootTwoWindows([], [WORDS]);
  if (windowHidden) {
    await invoke(
      RunnerHostInvoke.windowsRequestFocus,
      a.window,
      a.window.windowId,
    );
    b.window.hide();
  }
  shell.nativeTabWindows.add(b.window.windowId);
  b.answer = "hold";
  const ask = (): Promise<unknown> =>
    windowHidden
      ? invoke(
          RunnerHostInvoke.windowsRequestClose,
          a.window,
          b.window.windowId,
        )
      : Promise.resolve(b.window.close());

  await ask();
  await held(b, 1);
  b.typeAfterFreshReply = [WORDS, OTHER_WORDS];
  await b.answerHeld("userConfirmedDiscard");
  // The question that finds the new words is on screen: the window has not
  // been touched.
  await held(b, 1);
  await b.answerHeld("userCancelled");
  // The next close is asked afresh once the refused one is over: a close
  // while it is still finishing only joins it, so the person's question
  // reaching them again is the settle point.
  await vi.waitFor(
    async () => {
      await ask();
      expect(b.heldCount).toBe(1);
    },
    { timeout: 3_000 },
  );
  await b.answerHeld("userCancelled");
  return { a, b };
}

const NOTHING_DONE_TO_THE_WINDOW: ReadonlyArray<{
  readonly title: string;
  readonly read: () => unknown;
  readonly expected: unknown;
}> = [
  {
    title: "the window's native browser sessions are not torn down",
    read: () => shell.captureStarted,
    expected: 0,
  },
  {
    title: "the window's browser profile is not sent to the host",
    read: () => shell.profileCaptures,
    expected: [],
  },
];

describe("a window close the person refuses at the last check", () => {
  it.each(NOTHING_DONE_TO_THE_WINDOW)(
    "Keep open leaves the window as it was: $title",
    async (step) => {
      await closeRefusedAtTheLastCheck(false);

      expect(step.read()).toEqual(step.expected);
    },
  );

  // GUARD (passes today): the window itself is kept, and a later close of it
  // is asked afresh (`closeRefusedAtTheLastCheck` ends on that second
  // question).
  it("GUARD: the window is kept, and a later close asks afresh", async () => {
    const { b } = await closeRefusedAtTheLastCheck(false);

    expect(b.window.isDestroyed()).toBe(false);
    expect(b.quitEpicIds.at(-1)).toEqual(["epic-words", "epic-other"]);
    expect(bootWindows()).toContain(b.window);
  });

  it("a window that was hidden only to be asked is hidden again, and the window that had the focus has it back", async () => {
    const { a, b } = await closeRefusedAtTheLastCheck(true);

    expect(b.window.isVisible()).toBe(false);
    expect(b.window.isFocused()).toBe(false);
    expect(a.window.isVisible()).toBe(true);
    expect(a.window.isFocused()).toBe(true);
  });
});

/** After the box's Cancel, the next Quit asks the window about everything it holds. */
async function nextQuitAsksAboutAll(b: FakeRenderer): Promise<void> {
  const asked = b.quitEpicIds.length;
  shell.dialogDeferred = false;
  shell.quit();
  await held(b, 1);
  expect(b.quitEpicIds.at(asked)).toEqual(["epic-words", "epic-other"]);
  await b.answerHeld("userCancelled");
  expect(await quitOutcome()).toBe("app stayed open");
}

// The fix must hold nothing back except between the last answer and the
// teardown: the person types in a window whose question is on screen, and
// after Keep open, and the words are counted.
describe("typing while the app asks, and after the person keeps it open", () => {
  // No fence while a question is on screen. Words typed meanwhile are not
  // asked about again: the final check shows the one system box.
  it("words typed while the quit question is on screen are admitted, and the final check shows the one system box instead of a second question", async () => {
    const { b } = await bootTwoWindows([], [WORDS]);
    b.answer = "hold";
    shell.dialogDeferred = true;

    shell.quit();
    await held(b, 1);
    await b.push([WORDS, OTHER_WORDS]);
    await b.answerHeld("userConfirmedDiscard");
    await cancelTheSystemBox(0);

    expect(await quitOutcome()).toBe("app stayed open");
    expect(b.quitEpicIds).toEqual([["epic-words"]]);
    expect(
      b.freshReads.some(
        ({ fenced, epicIds }) => fenced && epicIds.includes("epic-other"),
      ),
    ).toBe(true);
    await nextQuitAsksAboutAll(b);
  });

  // The same for words typed while the host question is on screen.
  it("words typed while the host question is on screen are admitted, and the final check shows the one system box instead of a second question", async () => {
    const { b } = await quitRefusedAtTheLastCheck(
      "keep",
      "the window that agreed",
      false,
    );

    expect(b.quitEpicIds).toEqual([["epic-words"]]);
    await nextQuitAsksAboutAll(b);
  });

  // GUARD (passes today): no fence after Keep open.
  it("GUARD: words typed after Keep open are admitted, and a later quit asks afresh counting them", async () => {
    const { b } = await bootTwoWindows([], [WORDS]);
    b.answer = "userCancelled";
    shell.quit();
    expect(await quitOutcome()).toBe("app stayed open");
    const stayedOpen = shell.quitStayedOpen;

    await b.push([WORDS, OTHER_WORDS]);
    b.answer = "hold";
    shell.quit();
    await held(b, 1);

    expect(b.quitEpicIds.at(-1)).toEqual(["epic-words", "epic-other"]);
    await b.answerHeld("userCancelled");
    await vi.waitFor(
      () => {
        expect(shell.quitStayedOpen).toBeGreaterThan(stayedOpen);
      },
      { timeout: 3_000 },
    );
  });
});
