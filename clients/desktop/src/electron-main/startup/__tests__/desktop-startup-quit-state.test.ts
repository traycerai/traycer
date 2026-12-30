import { readFile } from "node:fs/promises";
import { expect, it, vi } from "vitest";
import { GUEST_PROMPT_RELAYED_CHANNEL } from "../../../ipc-contracts/guest-prompt-channel";
import {
  RunnerHostInvoke,
  RunnerHostSync,
} from "../../../ipc-contracts/ipc-channels";
import type { FakeRenderer } from "./boot-fixtures";
import {
  bootOneWindow,
  bootTwoWindows,
  bootSandboxRoot,
  bootShell as shell,
  quitOutcome,
  signIn,
  useBootHarness,
  WORDS,
  writeDraft,
  UNTIL_SETTLED,
} from "./boot-harness";

useBootHarness();

/**
 * The app with one window, signed in, and the calls that end the copy of old
 * picks.
 */
async function boot(rows: Parameters<typeof bootOneWindow>[0]) {
  const { RunnerIpcBridge } = await import("../../ipc/runner-ipc-bridge");
  const endPicksCopy = vi.spyOn(
    RunnerIpcBridge.prototype,
    "endLegacyLandingPicks",
  );
  const renderer = await bootOneWindow(rows);
  await signIn(renderer);
  return { renderer, endPicksCopy };
}

/** The window file, which holds each account's landing drafts. */
function savedFile(): Promise<string> {
  return readFile(`${bootSandboxRoot()}/state.json`, "utf8");
}

/** The person cancels the question a Quit asks first. */
async function cancelQuestion(renderer: FakeRenderer): Promise<void> {
  renderer.answer = "userCancelled";
  shell.quit();
  expect(await quitOutcome()).toBe("app stayed open");
  await renderer.push([]);
}

/**
 * Restart to update takes the Quit over during its last captures, and then the
 * update fails.
 */
async function abandonBeforeCommit(): Promise<void> {
  const captures = Promise.withResolvers<void>();
  shell.profileCaptureHeld = captures.promise;
  shell.quit();
  await vi.waitFor(() => expect(shell.profileCaptures).toHaveLength(1));
  shell.installing = true;
  shell.quit();
  shell.installing = false;
  expect(await quitOutcome()).toBe("app stayed open");
  shell.profileCaptureHeld = null;
  captures.resolve();
}

it.each(["cancelled at its question", "taken over before it commits"])(
  "keeps saving drafts after a Quit %s, and ends the copy of old picks only at the one that goes ahead",
  async (abandoned) => {
    const atQuestion = abandoned === "cancelled at its question";
    const { renderer, endPicksCopy } = await boot(atQuestion ? [WORDS] : []);

    if (atQuestion) await cancelQuestion(renderer);
    else await abandonBeforeCommit();

    await writeDraft(renderer, "after-the-abandoned-quit");
    await vi.waitFor(
      async () =>
        expect(await savedFile()).toContain("after-the-abandoned-quit"),
      UNTIL_SETTLED,
    );
    expect(endPicksCopy).not.toHaveBeenCalled();
    expect(shell.quitCompleted).toBe(0);

    await writeDraft(renderer, "just-before-the-quit");
    shell.quit();
    await vi.waitFor(() => expect(shell.quitCompleted).toBe(1), UNTIL_SETTLED);
    expect(endPicksCopy).toHaveBeenCalledTimes(1);
    expect(await savedFile()).toContain("just-before-the-quit");
  },
  30_000,
);

it("answers synchronous calls from both closing windows until will-quit", async () => {
  const { a, b } = await bootTwoWindows([WORDS], []);
  const { listVolume } = await import("@traycer/protocol/common/list-volume");
  const header = () => listVolume.header("desktop-fleet:timer", true);
  expect(header()).toContain(";idle;");
  shell.focused = true;
  expect(header()).toContain(";active;");
  const owners = RunnerHostSync.connectorReturnOwners;
  const channels = new Map(shell.syncListeners);
  expect([...channels.keys()]).toEqual(
    expect.arrayContaining([
      owners,
      RunnerHostInvoke.menuExecuteItem,
      GUEST_PROMPT_RELAYED_CHANNEL,
    ]),
  );

  await cancelQuestion(a);
  expect(shell.syncListeners).toEqual(channels);
  const unrelated = vi.fn();
  shell.syncListeners.set("unrelated", unrelated);
  shell.quit();
  await vi.waitFor(() => expect(shell.quitCompleted).toBe(1), UNTIL_SETTLED);
  // A repeated authorized quit must leave the same replies in place.
  const replies = new Map(shell.syncListeners);
  shell.quit();
  expect(shell.syncListeners).toEqual(replies);
  // Electron now closes the windows. Each preload publishes its last
  // connector ownership change from pagehide, after the bridge is gone.
  for (const renderer of [a, b]) {
    for (const channel of new Set([owners, ...channels.keys()])) {
      const answers: unknown[] = [];
      const readSender = vi.fn(() => renderer.window.webContents);
      shell.syncListeners.get(channel)?.({
        get sender() {
          return readSender();
        },
        senderFrame: { parent: null },
        set returnValue(value: unknown) {
          answers.push(value);
        },
      });
      expect(answers, channel).toEqual([null]);
      expect(readSender).not.toHaveBeenCalled();
    }
    renderer.window.destroy();
  }
  expect(shell.ipcHandlers.size).toBe(0);
  for (const listener of shell.appListeners.get("will-quit") ?? []) listener();
  expect(header()).toBe("desktop-fleet:timer");
  expect(shell.syncListeners).toEqual(new Map([["unrelated", unrelated]]));
}, 30_000);
