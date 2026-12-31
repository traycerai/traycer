import { it, describe, expect, vi } from "vitest";
import { RunnerHostInvoke } from "../../../ipc-contracts/ipc-channels";
import type { UnsyncedEditsSnapshotEntry } from "../../../ipc-contracts/app-lifecycle-types";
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

describe("single-pass Host Quit commit", () => {
  it("approving Host Quit exits immediately with no post-approval system box", async () => {
    const { a, b } = await bootTwoWindows([], []);
    shell.quitMode = "ask";
    shell.hostRunning = true;
    shell.dialogDeferred = true;

    shell.quit();
    await vi.waitFor(() => {
      expect(shell.pendingDialogs).toHaveLength(1);
    }, UNTIL_SETTLED);
    await b.push([WORDS]);
    // Approve the Host Quit prompt: keep the host running and quit.
    shell.pendingDialogs[0].resolve({ response: 0 });

    expect(await quitOutcome()).toBe("app quit");
    expect(shell.dialogCalls).toHaveLength(1);
    expect(a.quitQuestions).toHaveLength(0);
    expect(b.quitQuestions).toHaveLength(0);
  });
});

describe("words that change while the host question is open", () => {
  /** Quits, discards the words there are, and stops at the host question. */
  async function quitUpToHostQuestion(
    rows: readonly UnsyncedEditsSnapshotEntry[],
  ): Promise<FakeRenderer> {
    const a = await bootOneWindow(rows);
    a.answer = "userConfirmedDiscard";
    shell.quitMode = "ask";
    shell.hostRunning = true;
    shell.dialogDeferred = true;
    shell.quit();
    await vi.waitFor(() => {
      expect(shell.pendingDialogs).toHaveLength(1);
    }, UNTIL_SETTLED);
    return a;
  }

  /** The app stayed open, and the next quit asks about these tasks. */
  async function expectNextQuitAsks(
    asked: FakeRenderer,
    epicIds: readonly string[],
  ): Promise<void> {
    expect(await quitOutcome()).toBe("app stayed open");
    expect(shell.quitCompleted).toBe(0);
    asked.answer = "userCancelled";
    shell.quitStayedOpen = 0;
    shell.quit();
    expect(await quitOutcome()).toBe("app stayed open");
    expect(asked.quitEpicIds.at(-1)).toEqual(epicIds);
    expect(asked.answers.at(-1)).toBe("userCancelled");
  }

  it.each([
    {
      change: "fewer edits wait",
      rows: [{ ...UNSYNCABLE_WORDS, queueSize: 2 }],
    },
    {
      change: "more edits wait",
      rows: [{ ...UNSYNCABLE_WORDS, queueSize: 4 }],
    },
    {
      change: "the title changes",
      rows: [{ ...UNSYNCABLE_WORDS, title: "Renamed" }],
    },
    {
      change: "another task has unsaved words",
      rows: [UNSYNCABLE_WORDS, { ...OTHER_WORDS, unsyncable: true }],
    },
  ])(
    '"Quit anyway" still quits when $change in an open window',
    async ({ rows }) => {
      const a = await quitUpToHostQuestion([UNSYNCABLE_WORDS]);
      expect(a.answers).toEqual(["userConfirmedDiscard"]);
      await a.push(rows);
      shell.pendingDialogs[0].resolve({ response: 0 });
      expect(await quitOutcome()).toBe("app quit");
      expect(a.quitQuestions).toHaveLength(1);
    },
  );

  it('"Quit anyway" does not cover the words of a window opened since', async () => {
    const a = await quitUpToHostQuestion([UNSYNCABLE_WORDS]);
    expect(a.answers).toEqual(["userConfirmedDiscard"]);
    await invoke(RunnerHostInvoke.windowsRequestNew, a.window, null);
    const opened = new FakeRenderer(bootWindows()[1], invoke);
    await opened.push([{ ...OTHER_WORDS, unsyncable: true }]);
    await invoke(
      RunnerHostInvoke.windowsRequestFocus,
      a.window,
      a.window.windowId,
    );
    shell.pendingDialogs[0].resolve({ response: 0 });
    await expectNextQuitAsks(a, [WORDS.epicId, OTHER_WORDS.epicId]);
  });

  it("does not quit over the first words, typed when there was nothing to ask about", async () => {
    const a = await quitUpToHostQuestion([]);
    expect(a.quitQuestions).toHaveLength(0);
    await a.push([UNSYNCABLE_WORDS]);
    shell.pendingDialogs[0].resolve({ response: 0 });
    await expectNextQuitAsks(a, [WORDS.epicId]);
  });

  it("does not quit over words typed after the question closed because all was saved", async () => {
    const a = await bootOneWindow([UNSYNCABLE_WORDS]);
    a.answer = "hold";
    shell.quitMode = "ask";
    shell.hostRunning = true;
    shell.dialogDeferred = true;
    shell.quit();
    await vi.waitFor(() => {
      expect(a.quitQuestions).toHaveLength(1);
    }, UNTIL_SETTLED);
    await a.push([]);
    await vi.waitFor(() => {
      expect(shell.pendingDialogs).toHaveLength(1);
    }, UNTIL_SETTLED);
    await a.push([UNSYNCABLE_WORDS]);
    shell.pendingDialogs[0].resolve({ response: 0 });
    await expectNextQuitAsks(a, [WORDS.epicId]);
  });
});
