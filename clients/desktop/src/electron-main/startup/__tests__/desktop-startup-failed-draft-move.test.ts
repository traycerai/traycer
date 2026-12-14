import { expect, it, vi } from "vitest";
import { RunnerHostInvoke } from "../../../ipc-contracts/ipc-channels";
import { FakeRenderer } from "./boot-fixtures";
import {
  bootOneWindow,
  bootShell as shell,
  bootWindows,
  invoke,
  loadAccount,
  signIn,
  useBootHarness,
  writeAdmission,
  writeDraft,
  UNTIL_SETTLED,
} from "./boot-harness";

useBootHarness();

it("keeps the window of a failed draft move open, and usable, when a draft is saved in it during its close", async () => {
  const source = await bootOneWindow([]);
  await signIn(source);
  await writeDraft(source, "moved");
  const capture = Promise.withResolvers<void>();
  const opened = Promise.withResolvers<FakeRenderer>();
  shell.profileCaptureHeld = capture.promise;
  shell.pageLoad = async () => {
    const window = bootWindows()[1];
    const renderer = new FakeRenderer(window, invoke);
    renderer.fenceCapable = true;
    await renderer.push([]);
    await loadAccount(renderer);
    shell.nativeTabWindows.add(window.windowId);
    opened.resolve(renderer);
    throw new Error("the page did not load");
  };

  const move = invoke(
    RunnerHostInvoke.windowsRequestOpenDraftInNewWindow,
    source.window,
    "moved",
    await writeAdmission(source.window),
  );
  const destination = await opened.promise;
  await vi.waitFor(
    () => expect(shell.profileCaptures).toHaveLength(1),
    UNTIL_SETTLED,
  );
  await writeDraft(destination, "saved-during-the-close");
  capture.resolve();
  expect(await move).toMatchObject({ runnerHostFault: { name: "Error" } });

  expect(destination.window.isDestroyed()).toBe(false);
  expect(destination.heldFences.size).toBe(0);
  expect(shell.captureStarted).toBe(0);
  expect(
    await invoke(RunnerHostInvoke.perWindowStateGet, destination.window),
  ).toMatchObject({ landingDrafts: [{ id: "saved-during-the-close" }] });
  expect(
    await invoke(RunnerHostInvoke.perWindowStateGet, source.window),
  ).toMatchObject({ landingDrafts: [{ id: "moved" }] });
});
