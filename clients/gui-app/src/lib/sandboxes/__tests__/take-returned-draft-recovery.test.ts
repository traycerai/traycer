import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  nodeDesktopStateFs,
  type DesktopStateFs,
} from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import { composerDoc } from "@/lib/persist/__tests__/mirrored-draft-delivery-test-support";
import {
  DRAFT,
  FIRST,
  MESSAGE,
  SIGNED_IN_BINDING,
  beside,
  cleanUp,
  during,
  everyState,
  giveBack,
  holdSave,
  onCleanUp,
  onDisk,
  openWindow,
  recordReturn,
  returned,
  startMain,
  survivors,
  until,
  type ReturnBinding,
} from "./take-returned-draft.fixture";

/** The host binding main's return reads; `null` for every other case. */
const host = vi.hoisted(() => ({
  binding: null as ReturnBinding | null,
}));
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  getHostBindingSnapshot: () => host.binding,
}));

/** Fakes the timers the take waits and retries on, once its window is open. */
function fakeTimers(): void {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
}

describe("taking a returned message into its task's New bot draft (recovery and account boundaries)", () => {
  afterEach(async () => {
    vi.useRealTimers();
    await cleanUp();
  });

  it("keeps the Start-page draft when the New bot draft cannot be saved, and moves it later", async () => {
    let diskFull = false;
    const fs: DesktopStateFs = {
      ...nodeDesktopStateFs,
      writeFile: (path, data) =>
        diskFull && path.includes("new-conversation-drafts")
          ? Promise.reject(new Error("disk full"))
          : nodeDesktopStateFs.writeFile(path, data),
    };
    const { m, w } = await returned(fs, composerDoc(FIRST));
    diskFull = true;
    fakeTimers();

    await expect(during(m, w.takeReturnedDraft(MESSAGE))).resolves.toBe(
      "failed",
    );

    expect(w.newBot()?.content ?? null).toBeNull();
    expect(w.startPageIds()).toEqual([DRAFT]);

    diskFull = false;
    await m.main.flush();
    await expect(during(m, w.takeReturnedDraft(MESSAGE))).resolves.toBe(
      "moved",
    );
    expect(w.newBot()?.content).toEqual(composerDoc(FIRST));
    expect(w.startPageIds()).toEqual([]);
  });

  it("deletes the Start-page draft on a later try when main cannot save the first deletion", async () => {
    const { m, w } = await returned(nodeDesktopStateFs, composerDoc(FIRST));
    m.ledger.fs.failNext = "write";
    fakeTimers();

    await expect(during(m, w.takeReturnedDraft(MESSAGE))).resolves.toBe(
      "moved",
    );

    expect(m.ledger.fs.failNext).toBeNull();
    expect(w.startPageIds()).toEqual([]);
    await m.ledger.disk.flush();
    expect(onDisk(m.main.directory)).toEqual({
      newBot: true,
      startPage: false,
    });
  });

  it("leaves the message in a draft wherever a stop falls", async () => {
    const { m, w } = await returned(nodeDesktopStateFs, composerDoc(FIRST));
    await m.main.flush();
    fakeTimers();

    const copies = await everyState(m, () => w.takeReturnedDraft(MESSAGE));
    const found: { newBot: boolean; startPage: boolean }[] = [];
    for (const copy of copies) found.push(await survivors(copy));

    expect(found.filter((at) => !at.newBot && !at.startPage)).toEqual([]);
    expect(found).toContainEqual({ newBot: true, startPage: true });
    expect(found).toContainEqual({ newBot: true, startPage: false });
  });

  it("gives up after 10 s without a draft, and moves one that comes late on the next call", async () => {
    const m = await startMain(nodeDesktopStateFs);
    const w = await openWindow(m, "w1");
    fakeTimers();
    let answer: string | null = null;
    const first = w.takeReturnedDraft(MESSAGE).then((move) => {
      answer = move;
    });

    await vi.advanceTimersByTimeAsync(9_999);
    expect(answer).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    await first;
    expect(answer).toBe("absent");

    await expect(
      during(m, giveBack(m, w.windowId, composerDoc(FIRST))),
    ).resolves.toBe(true);
    // Nothing is left waiting for it.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(w.startPageIds()).toEqual([DRAFT]);
    expect(w.newBot()).toBeUndefined();

    await expect(during(m, w.takeReturnedDraft(MESSAGE))).resolves.toBe(
      "moved",
    );
    expect(w.newBot()?.content).toEqual(composerDoc(FIRST));
    expect(w.startPageIds()).toEqual([]);
  });

  it("answers failed when a newer build's file keeps main from writing the New bot draft", async () => {
    const fs: DesktopStateFs = {
      ...nodeDesktopStateFs,
      readFile: (path) =>
        path.includes("new-conversation-drafts")
          ? Promise.resolve(JSON.stringify({ formatVersion: 999, body: {} }))
          : nodeDesktopStateFs.readFile(path),
    };
    const { m, w } = await returned(fs, composerDoc(FIRST));
    fakeTimers();

    await expect(during(m, w.takeReturnedDraft(MESSAGE))).resolves.toBe(
      "failed",
    );

    expect(w.newBot()).toBeUndefined();
    expect(w.startPageDrafts()).toMatchObject([
      { id: DRAFT, content: composerDoc(FIRST) },
    ]);
  });

  it("takes nothing when another account is signed in", async () => {
    const { m, w } = await returned(nodeDesktopStateFs, composerDoc(FIRST));
    w.signInAs("user-b");
    fakeTimers();

    await expect(during(m, w.takeReturnedDraft(MESSAGE))).resolves.toBe(
      "absent",
    );

    expect(w.newBot()).toBeUndefined();
    expect(w.startPageIds()).toEqual([DRAFT]);
  });

  it("takes nothing when the account changes while it waits for the draft", async () => {
    const m = await startMain(nodeDesktopStateFs);
    const w = await openWindow(m, "w1");
    fakeTimers();
    const took = w.takeReturnedDraft(MESSAGE);
    w.signInAs("user-b");

    await during(m, giveBack(m, w.windowId, composerDoc(FIRST)));

    await expect(during(m, took)).resolves.toBe("absent");
    expect(w.newBot()).toBeUndefined();
    expect(w.startPageIds()).toEqual([DRAFT]);
  });

  it("keeps the Start-page draft when the account changes while the save is out", async () => {
    const { m, w } = await returned(nodeDesktopStateFs, composerDoc(FIRST));
    const save = holdSave(w);
    fakeTimers();
    const took = w.takeReturnedDraft(MESSAGE);
    await until(m, save.out);

    w.signInAs("user-b");
    save.answer(true);

    await expect(during(m, took)).resolves.toBe("occupied");
    expect(w.startPageIds()).toEqual([DRAFT]);
  });

  describe("while main is returning it", () => {
    beforeEach(() => {
      const locks = Object.getOwnPropertyDescriptor(navigator, "locks");
      Object.defineProperty(navigator, "locks", {
        configurable: true,
        value: {
          request: (
            _name: string,
            _options: LockOptions,
            granted: () => Promise<void>,
          ) => Promise.resolve().then(granted),
        },
      });
      onCleanUp(() => {
        if (locks === undefined) Reflect.deleteProperty(navigator, "locks");
        else Object.defineProperty(navigator, "locks", locks);
      });
      onCleanUp(() => {
        host.binding = null;
      });
    });

    it("takes the message once when main's whole return runs beside it", async () => {
      const m = await startMain(nodeDesktopStateFs);
      const w = await openWindow(m, "w1");
      host.binding = SIGNED_IN_BINDING;
      const { key, finish } = await recordReturn(w);
      fakeTimers();

      const took = w.takeReturnedDraft(MESSAGE);
      await expect(beside(m, finish())).resolves.toBe("committed");
      await expect(during(m, took)).resolves.toBe("moved");

      expect(m.sends.read(key)).toBe("null");
      expect(w.pending.usePendingSandboxSendStore.getState().sends).toEqual({});
      expect(w.newBot()?.content).toEqual(composerDoc(FIRST));
      expect(w.startPageIds()).toEqual([]);
    });
  });
});
