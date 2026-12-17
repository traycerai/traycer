// First: the stores below load with the desktop channel installed.
import { sendsMain } from "@/lib/persist/__tests__/undelivered-sends-desktop-window";
import { renderHook } from "@testing-library/react";
import { afterAll, describe, expect, it, onTestFinished } from "vitest";
import { tabSurfaceKey } from "@/stores/host/surface-host-selection-store";
import {
  openWindow,
  STAGES,
  TARGET,
  USER,
} from "./durable-undelivered-sends.fixture";

afterAll(async () => {
  await sendsMain.remove();
});

/** Every value main holds in the staged-sandbox-sends store. */
function stagedValues(): string[] {
  const answer = sendsMain
    .bridgeFor("reader")
    .call({ kind: "list", name: STAGES });
  if (answer.kind !== "list") throw new Error(`answered ${answer.kind}`);
  return Object.values(answer.entries);
}

/** One window's graph: its run and the scripted control plane it drives. */
async function runnerOf(windowId: string) {
  const window = await openWindow(sendsMain, windowId);
  const run = await import("@/lib/sandboxes/staged-sandbox-run");
  const scripted =
    await import("@/lib/sandboxes/__tests__/staged-sandbox-run-harness");
  return { window, run, scripted };
}

describe("a terminal create key on the desktop", () => {
  it("survives another window that saved its older copy of the same tab and wrote again", async () => {
    const tab = tabSurfaceKey("new-terminal", "tab-two-windows");
    const first = await runnerOf("window-1");
    const second = await openWindow(sendsMain, "window-2");
    // Window 2 holds its own, unsubmitted pick on the tab.
    second.staged.useStagedSandboxStore.getState().stage(tab, TARGET);

    // Window 1 presses on the tab; the create's answer is lost.
    const lost = first.scripted.harness(
      { createSandbox: () => ({ kind: "network-error", detail: "lost" }) },
      true,
      1_000_000,
    );
    first.window.staged.useStagedSandboxStore.getState().stage(tab, TARGET);
    first.window.staged.useStagedSandboxStore
      .getState()
      .report(tab, { sendTaken: true });
    await first.run.runStagedSandbox(
      tab,
      false,
      { taskId: "task-two-windows", resume: false },
      { ...lost.deps, userId: USER },
    );
    const key = lost.auth.requests[0]?.clientRequestId;
    if (!key) throw new Error("expected a terminal create key");
    expect(stagedValues().some((value) => value.includes(key))).toBe(true);

    // Window 2 reloads its stage map and writes a persisted pending-send stage.
    const otherSend = second.pending.pendingSendSurfaceKey("window-2-other");
    await second.staged.useStagedSandboxStore.persist.rehydrate();
    second.staged.useStagedSandboxStore
      .getState()
      .stage(otherSend, { ...TARGET, name: "window-2-other" });

    expect(
      stagedValues().some((value) => value.includes("window-2-other")),
    ).toBe(true);
    expect(stagedValues().some((value) => value.includes(key))).toBe(true);

    // A window opened later restores the tab and its Open sends the same key.
    const third = await runnerOf("window-3");
    const { useTaskTerminalRequest } =
      await import("@/hooks/sandboxes/use-returned-sandbox-stage");
    const picker = renderHook(() => useTaskTerminalRequest(tab));
    onTestFinished(() => {
      picker.unmount();
    });
    const reopened = third.scripted.harness(
      { createSandbox: () => ({ kind: "network-error", detail: "lost" }) },
      true,
      1_000_000,
    );
    third.window.staged.useStagedSandboxStore
      .getState()
      .report(tab, { sendTaken: true });
    await third.run.runStagedSandbox(
      tab,
      false,
      { taskId: "task-two-windows", resume: false },
      { ...reopened.deps, userId: USER },
    );

    expect(reopened.auth.requests.map((r) => r.clientRequestId)).toEqual([key]);
  });
});
