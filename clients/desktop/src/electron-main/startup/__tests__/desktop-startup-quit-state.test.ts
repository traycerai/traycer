import { readFile } from "node:fs/promises";
import { expect, it, vi } from "vitest";
import { RunnerHostInvoke } from "../../../ipc-contracts/ipc-channels";
import type { FakeRenderer } from "./boot-fixtures";
import {
  bootOneWindow,
  bootSandboxRoot,
  bootShell as shell,
  invoke,
  quitOutcome,
  useBootHarness,
  WORDS,
} from "./boot-harness";

useBootHarness();

/** The app with one window, and the calls that end the copy of old picks. */
async function boot(rows: Parameters<typeof bootOneWindow>[0]) {
  const { RunnerIpcBridge } = await import("../../ipc/runner-ipc-bridge");
  const endPicksCopy = vi.spyOn(
    RunnerIpcBridge.prototype,
    "endLegacyLandingPicks",
  );
  return { renderer: await bootOneWindow(rows), endPicksCopy };
}

async function writeDraft(renderer: FakeRenderer, id: string): Promise<void> {
  await invoke(RunnerHostInvoke.perWindowStateUpdate, renderer.window, {
    landingDraftEdits: [
      {
        kind: "create",
        clearRevision: 0,
        draft: {
          id,
          content: { type: "doc" },
          selection: null,
          lastTouchedAt: 1,
          settings: null,
          workspace: null,
          closed: false,
        },
      },
    ],
  });
}

function savedFile(): Promise<string> {
  return readFile(`${bootSandboxRoot}/state.json`, "utf8");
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
      { timeout: 10_000 },
    );
    expect(endPicksCopy).not.toHaveBeenCalled();
    expect(shell.quitCompleted).toBe(0);

    await writeDraft(renderer, "just-before-the-quit");
    shell.quit();
    await vi.waitFor(() => expect(shell.quitCompleted).toBe(1), {
      timeout: 10_000,
    });
    expect(endPicksCopy).toHaveBeenCalledTimes(1);
    expect(await savedFile()).toContain("just-before-the-quit");
  },
  30_000,
);
