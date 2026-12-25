import { describe, expect, it, vi } from "vitest";
import { refusal } from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import type { UndeliveredSendsTestMain } from "@/lib/persist/__tests__/undelivered-sends-test-main";
import { tabSurfaceKey } from "@/stores/host/surface-host-selection-store";
import {
  openWindow,
  start,
  STAGES,
  TARGET,
  USER,
  SwitchableFs,
} from "./durable-undelivered-sends.fixture";

/** Main's disk keeps a write whose directory sync and rollback both fail: it answers undecided. */
class UnprovenSyncFs extends SwitchableFs {
  failNextCommitSync = false;

  override syncDirectory(path: string): void {
    if (this.failNextCommitSync) {
      this.failNextCommitSync = false;
      this.failWrites = true;
      throw Object.assign(new Error("EIO"), { code: "EIO" });
    }
    super.syncDirectory(path);
  }
}

/** Every value main holds in the staged-sandbox-sends store. */
function stagedValues(main: UndeliveredSendsTestMain): string[] {
  const answer = main.bridgeFor("reader").call({ kind: "list", name: STAGES });
  if (answer.kind !== "list") throw new Error(`answered ${answer.kind}`);
  return Object.values(answer.entries);
}

describe("a terminal create key on the desktop when main cannot prove a write", () => {
  it("keeps the key that may have been saved and replaces it with a proven one before any create", async () => {
    const fs = new UnprovenSyncFs();
    const main = await start(null, fs);
    const window = await openWindow(main, "window-1");
    const run = await import("@/lib/sandboxes/staged-sandbox-run");
    const scripted =
      await import("@/lib/sandboxes/__tests__/staged-sandbox-run-harness");
    const tab = tabSurfaceKey("new-terminal", "tab-unproven");
    const taskId = "task-unproven";
    const store = window.staged.useStagedSandboxStore;
    const press = (
      fresh: boolean,
      script: Parameters<typeof scripted.harness>[0],
    ) => {
      const built = scripted.harness(script, true, 1_000_000);
      store.getState().report(tab, { sendTaken: true });
      return {
        built,
        done: run.runStagedSandbox(
          tab,
          fresh,
          { taskId, resume: false },
          { ...built.deps, userId: USER },
        ),
      };
    };

    // The stage's first key was refused, so its next press needs a fresh key.
    store.getState().stage(tab, TARGET);
    const refused = press(false, {
      createSandbox: () => refusal(502, "provider_failed"),
    });
    await refused.done;
    const oldKey = refused.built.auth.requests[0]?.clientRequestId;
    if (!oldKey) throw new Error("expected the first key");
    expect(store.getState().bySurface[tab]?.failure?.kind).toBe("refused");
    await vi.waitFor(() =>
      expect(stagedValues(main).some((value) => value.includes(oldKey))).toBe(
        false,
      ),
    );

    // The next press mints a key whose write main cannot decide.
    fs.failNextCommitSync = true;
    const unproven = press(true, {
      createSandbox: () => ({ kind: "network-error", detail: "lost" }),
    });
    await unproven.done;
    fs.failWrites = false;
    expect(unproven.built.auth.requests).toEqual([]);
    const unprovenKey = store.getState().bySurface[tab]?.clientRequestId;
    expect(unprovenKey).not.toBe(oldKey);
    expect(unprovenKey).toBeTruthy();
    expect(
      stagedValues(main).some((value) => value.includes(unprovenKey ?? "")),
    ).toBe(true);

    // Pressing again replaces that key with a proven one, then creates once.
    const stageAfterUnproven = store.getState().bySurface[tab];
    if (stageAfterUnproven === undefined)
      throw new Error("expected stage after unproven write");
    const proven = press(
      window.staged.stagedCreateNeedsFreshKey(stageAfterUnproven),
      {
        createSandbox: () => ({ kind: "network-error", detail: "lost" }),
      },
    );
    await proven.done;

    const sent = proven.built.auth.requests.map(
      (request) => request.clientRequestId,
    );
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toBe(unprovenKey);
    expect(sent[0]).not.toBe(oldKey);
    expect(
      stagedValues(main).some((value) => value.includes(sent[0] ?? "")),
    ).toBe(true);
    expect(
      stagedValues(main).some((value) => value.includes(unprovenKey ?? "")),
    ).toBe(false);
  });

  it("marks a cancelled key spent after an undecided re-save and proves a fresh key before creating", async () => {
    const fs = new UnprovenSyncFs();
    const main = await start(null, fs);
    const window = await openWindow(main, "window-1");
    const run = await import("@/lib/sandboxes/staged-sandbox-run");
    const scripted =
      await import("@/lib/sandboxes/__tests__/staged-sandbox-run-harness");
    const tab = tabSurfaceKey("new-terminal", "tab-unproven-resave");
    const taskId = "task-unproven-resave";
    const store = window.staged.useStagedSandboxStore;
    const press = (
      fresh: boolean,
      script: Parameters<typeof scripted.harness>[0],
    ) => {
      const built = scripted.harness(script, true, 1_000_000);
      store.getState().report(tab, { sendTaken: true });
      return {
        built,
        done: run.runStagedSandbox(
          tab,
          fresh,
          { taskId, resume: false },
          { ...built.deps, userId: USER },
        ),
      };
    };

    // Press 1 installs K1, then Cancel tombstones K1 while keeping it on stage.
    store.getState().stage(tab, TARGET);
    const first = press(false, {
      createSandbox: () => ({ kind: "network-error", detail: "lost" }),
    });
    await first.done;
    const k1 = first.built.auth.requests[0]?.clientRequestId;
    if (!k1) throw new Error("expected first key");
    expect(stagedValues(main).some((value) => value.includes(k1))).toBe(true);

    store.getState().cancel(tab);
    await vi.waitFor(() =>
      expect(stagedValues(main).some((value) => value.includes(k1))).toBe(
        false,
      ),
    );
    const afterCancel = store.getState().bySurface[tab];
    if (afterCancel === undefined)
      throw new Error("expected stage after cancel");
    expect(afterCancel.clientRequestId).toBe(k1);
    expect(window.staged.stagedCreateNeedsFreshKey(afterCancel)).toBe(false);

    // Press 2 re-saves K1, but main cannot decide the write while keeping K1.
    fs.failNextCommitSync = true;
    const second = press(window.staged.stagedCreateNeedsFreshKey(afterCancel), {
      createSandbox: () => ({ kind: "network-error", detail: "lost" }),
    });
    await second.done;
    fs.failWrites = false;
    expect(second.built.auth.requests).toEqual([]);
    const afterUnproven = store.getState().bySurface[tab];
    if (afterUnproven === undefined)
      throw new Error("expected stage after undecided re-save");
    expect(afterUnproven.clientRequestId).toBe(k1);
    expect(stagedValues(main).some((value) => value.includes(k1))).toBe(true);
    expect(window.staged.stagedCreateNeedsFreshKey(afterUnproven)).toBe(true);

    // Press 3 mints K2 and proves K1 -> K2 in main before dispatching Create.
    const third = press(
      window.staged.stagedCreateNeedsFreshKey(afterUnproven),
      {
        createSandbox: () => ({ kind: "network-error", detail: "lost" }),
      },
    );
    await third.done;
    const sent = third.built.auth.requests.map(
      (request) => request.clientRequestId,
    );
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toBe(k1);
    expect(
      stagedValues(main).some((value) => value.includes(sent[0] ?? "")),
    ).toBe(true);
    expect(stagedValues(main).some((value) => value.includes(k1))).toBe(false);
  });
});
