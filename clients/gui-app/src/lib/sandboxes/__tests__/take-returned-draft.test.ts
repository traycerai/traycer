import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  nodeDesktopStateFs,
  type DesktopStateFs,
} from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import { composerDoc } from "@/lib/persist/__tests__/mirrored-draft-delivery-test-support";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  DRAFT,
  EPIC,
  FIRST,
  MESSAGE,
  SEND,
  SIGNED_IN_BINDING,
  TARGET,
  USER,
  beside,
  cleanUp,
  during,
  everyState,
  giveBack,
  giveBackSend,
  holdSave,
  onCleanUp,
  onDisk,
  openWindow,
  paragraphs,
  recordReturn,
  recordedSend,
  returned,
  startMain,
  survivors,
  until,
  type Main,
  type ReturnBinding,
  type Window,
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

describe("taking a returned message into its task's New bot draft", () => {
  afterEach(async () => {
    vi.useRealTimers();
    await cleanUp();
  });

  it("moves the message and deletes the Start-page draft", async () => {
    const { m, w } = await returned(nodeDesktopStateFs, composerDoc(FIRST));
    fakeTimers();

    await expect(during(m, w.takeReturnedDraft(MESSAGE))).resolves.toBe(
      "moved",
    );

    expect(w.newBot()).toMatchObject({
      content: composerDoc(FIRST),
      settings: PICKED_SETTINGS,
      returnedSandbox: { target: TARGET, userId: USER },
    });
    expect(w.startPageIds()).toEqual([]);
    await m.ledger.disk.flush();
    expect(m.ledger.draftIds(w.windowId)).toEqual([]);
    expect(onDisk(m.main.directory)).toEqual({
      newBot: true,
      startPage: false,
    });
    await expect(giveBack(m, w.windowId, composerDoc(FIRST))).resolves.toBe(
      false,
    );
  });

  it("keeps the settings picked in the empty New bot box, and takes the message's sandbox", async () => {
    const { m, w } = await returned(nodeDesktopStateFs, composerDoc(FIRST));
    const modal = await import("@/stores/epics/new-conversation-modal-store");
    const picked = { ...PICKED_SETTINGS, model: "gpt-6.1-mini" };
    modal.useNewConversationModalStore.getState().setSettings(EPIC, picked);
    await m.main.flush();
    fakeTimers();

    await expect(during(m, w.takeReturnedDraft(MESSAGE))).resolves.toBe(
      "moved",
    );

    expect(w.newBot()).toMatchObject({
      content: composerDoc(FIRST),
      settings: picked,
      returnedSandbox: { target: TARGET, userId: USER },
    });
  });

  it("keeps the sandbox or computer picked in the box since the Send, and takes the message's settings", async () => {
    const { m, w } = await returned(nodeDesktopStateFs, composerDoc(FIRST));
    const { supersedeReturnedSandbox } =
      await import("@/lib/sandboxes/returned-sandbox");
    const { newConversationSurfaceKey } =
      await import("@/stores/host/surface-host-selection-store");
    // What a pick in the box records. It is later than the message's Send.
    supersedeReturnedSandbox(newConversationSurfaceKey(EPIC));
    fakeTimers();

    await expect(during(m, w.takeReturnedDraft(MESSAGE))).resolves.toBe(
      "moved",
    );

    expect(w.newBot()).toMatchObject({
      content: composerDoc(FIRST),
      settings: PICKED_SETTINGS,
    });
    expect(w.newBot()?.returnedSandbox ?? null).toBeNull();
  });

  it("keeps the message's picture through later collections", async () => {
    const m = await startMain(nodeDesktopStateFs);
    const w = await openWindow(m, "w1");
    const images = await import("@/lib/composer/landing-image-store");
    const write = images.startImageWrite();
    const named = await write.put(new Uint8Array([1, 2, 3, 4]));
    const unnamed = await write.put(new Uint8Array([5, 6, 7, 8]));
    write.end();
    const content = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: FIRST },
            {
              type: "imageAttachment",
              attrs: {
                id: "image-1",
                hash: named,
                fileName: "a.png",
                mimeType: "image/png",
                size: 4,
              },
            },
          ],
        },
      ],
    };
    await giveBack(m, w.windowId, content);
    fakeTimers();
    await expect(during(m, w.takeReturnedDraft(MESSAGE))).resolves.toBe(
      "moved",
    );
    await m.ledger.disk.flush();

    for (let pass = 0; pass < 2; pass += 1) {
      await m.images.store.collect(() =>
        Promise.resolve({ rooted: new Set<string>(), current: () => true }),
      );
    }

    images.releaseSession(named);
    images.releaseSession(unnamed);
    await expect(images.getImageBytes(named)).resolves.toBeDefined();
    await expect(images.getImageBytes(unnamed)).resolves.toBeUndefined();
  });

  it("leaves both drafts alone when this window's New bot draft holds a message", async () => {
    const { m, w } = await returned(nodeDesktopStateFs, composerDoc(FIRST));
    w.typeInNewBot(composerDoc("mine"));
    await m.main.flush();
    const before = w.newBot();
    fakeTimers();

    await expect(during(m, w.takeReturnedDraft(MESSAGE))).resolves.toBe(
      "occupied",
    );

    expect(w.newBot()).toEqual(before);
    expect(w.startPageIds()).toEqual([DRAFT]);
  });

  it("leaves another window's newer New bot text that this window has not heard of", async () => {
    const m = await startMain(nodeDesktopStateFs);
    const other = await openWindow(m, "w2");
    const w = await openWindow(m, "w1");
    await giveBack(m, w.windowId, composerDoc(FIRST));
    other.typeInNewBot(composerDoc("typed in w2"));
    expect(w.newBot()).toBeUndefined();
    fakeTimers();

    await expect(during(m, w.takeReturnedDraft(MESSAGE))).resolves.toBe(
      "occupied",
    );

    expect(w.startPageIds()).toEqual([DRAFT]);
    await m.ledger.disk.flush();
    expect(onDisk(m.main.directory)).toEqual({
      newBot: false,
      startPage: true,
    });
    expect(other.newBot()?.content).toEqual(composerDoc("typed in w2"));
  });

  it("moves into a New bot draft whose text was erased", async () => {
    const { m, w } = await returned(nodeDesktopStateFs, composerDoc(FIRST));
    w.typeInNewBot(composerDoc("mine"));
    await m.main.flush();
    w.typeInNewBot({ type: "doc", content: [{ type: "paragraph" }] });
    await m.main.flush();
    fakeTimers();

    await expect(during(m, w.takeReturnedDraft(MESSAGE))).resolves.toBe(
      "moved",
    );

    expect(w.newBot()?.content).toEqual(composerDoc(FIRST));
    expect(w.startPageIds()).toEqual([]);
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

  it.each([
    {
      save: "fails",
      edit: "replaced in this window",
      typist: "this window",
      newer: composerDoc("newer"),
      move: "occupied",
      startPage: [DRAFT],
    },
    {
      save: "fails",
      edit: "replaced in another window",
      typist: "another window",
      newer: composerDoc("newer"),
      move: "occupied",
      startPage: [DRAFT],
    },
    {
      save: "fails",
      edit: "added below the message",
      typist: "this window",
      newer: paragraphs(FIRST, "newer"),
      move: "both",
      startPage: [DRAFT],
    },
    {
      save: "succeeds",
      edit: "replaced in another window",
      typist: "another window",
      newer: composerDoc("newer"),
      move: "occupied",
      startPage: [DRAFT],
    },
    {
      save: "succeeds",
      edit: "added below the message",
      typist: "this window",
      newer: paragraphs(FIRST, "newer"),
      move: "moved",
      startPage: [],
    },
  ])(
    "answers $move and keeps text $edit while a save that $save is out",
    async ({ save, typist, newer, move, startPage }) => {
      const m = await startMain(nodeDesktopStateFs);
      const other = await openWindow(m, "w2");
      const w = await openWindow(m, "w1");
      await giveBack(m, w.windowId, composerDoc(FIRST));
      const held = holdSave(w);
      fakeTimers();
      const took = w.takeReturnedDraft(MESSAGE);
      await until(m, held.out);
      if (typist === "this window") {
        w.typeInNewBot(newer);
      } else {
        await until(m, () => other.newBot() !== undefined);
        other.typeInNewBot(newer);
      }
      await until(m, () =>
        JSON.stringify(w.newBot()?.content).includes("newer"),
      );

      held.answer(save === "succeeds");

      await expect(during(m, took)).resolves.toBe(move);
      expect(w.newBot()?.content).toEqual(newer);
      expect(w.startPageIds()).toEqual(startPage);
    },
  );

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

  it("keeps a Start-page draft edited while the save is out", async () => {
    const { m, w } = await returned(nodeDesktopStateFs, composerDoc(FIRST));
    const save = holdSave(w);
    fakeTimers();
    const took = w.takeReturnedDraft(MESSAGE);
    await until(m, save.out);

    w.typeInStartPage(composerDoc("edited"));
    save.answer(true);

    await expect(during(m, took)).resolves.toBe("moved");
    expect(w.newBot()?.content).toEqual(composerDoc(FIRST));
    expectStartPageEdit(w);
  });

  it("keeps a Start-page draft with work on its way into it when the move is saved", async () => {
    const { m, w } = await returned(nodeDesktopStateFs, composerDoc(FIRST));
    const save = holdSave(w);
    fakeTimers();
    const took = w.takeReturnedDraft(MESSAGE);
    await until(m, save.out);

    w.beginWorkInStartPage();
    save.answer(true);

    await expect(during(m, took)).resolves.toBe("moved");
    expect(w.newBot()?.content).toEqual(composerDoc(FIRST));
    expect(w.startPageIds()).toEqual([DRAFT]);
  });

  it("keeps a Start-page draft edited before the deletion is tried again", async () => {
    const { m, w } = await returned(nodeDesktopStateFs, composerDoc(FIRST));
    m.ledger.fs.failNext = "write";
    fakeTimers();
    const took = w.takeReturnedDraft(MESSAGE);
    await untilDeletionFailed(m);

    w.typeInStartPage(composerDoc("edited"));

    await expect(during(m, took)).resolves.toBe("moved");
    expectStartPageEdit(w);
  });

  it("leaves a returned draft with a setup log where it is", async () => {
    const m = await startMain(nodeDesktopStateFs);
    const w = await openWindow(m, "w1");
    const log = {
      environmentId: "environment-1",
      versionId: "version-1",
      buildId: "build-1",
      nodeId: "node-1",
    };
    await giveBackSend(m, w.windowId, {
      ...recordedSend(composerDoc(FIRST)),
      sandboxSetupFixFile: log,
    });
    fakeTimers();

    await expect(during(m, w.takeReturnedDraft(MESSAGE))).resolves.toBe(
      "failed",
    );

    expect(w.newBot()).toBeUndefined();
    expect(w.startPageDrafts()).toMatchObject([
      { id: DRAFT, sandboxSetupFixFile: log },
    ]);
  });

  it("moves an edit the Start-page editor has not written yet", async () => {
    const { m, w } = await returned(nodeDesktopStateFs, composerDoc(FIRST));
    fakeTimers();
    w.typeInStartPage(composerDoc("edited"));

    await expect(during(m, w.takeReturnedDraft(MESSAGE))).resolves.toBe(
      "moved",
    );

    expect(w.newBot()?.content).toEqual(composerDoc("edited"));
    expect(w.startPageIds()).toEqual([]);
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

  it("moves a receipt written before the take to the task", async () => {
    const { m, w } = await returned(nodeDesktopStateFs, composerDoc(FIRST));
    const send = recordedSend(composerDoc(FIRST));
    w.receipts.recordCancelledSandboxSend(send, {
      kind: "landing-draft",
      draftId: DRAFT,
    });
    fakeTimers();

    await during(m, w.takeReturnedDraft(MESSAGE));

    expectReceiptOnNewBot(w);
  });

  it("writes a receipt recorded after the take against the task", async () => {
    const { m, w } = await returned(nodeDesktopStateFs, composerDoc(FIRST));
    fakeTimers();
    await during(m, w.takeReturnedDraft(MESSAGE));

    w.receipts.recordCancelledSandboxSend(recordedSend(composerDoc(FIRST)), {
      kind: "landing-draft",
      draftId: DRAFT,
    });

    expectReceiptOnNewBot(w);
  });
});

/** Advances until main has refused the take's first deletion. */
function untilDeletionFailed(m: Main): Promise<void> {
  return until(m, () => m.ledger.fs.failNext === null);
}

function expectStartPageEdit(w: Window): void {
  expect(w.startPageDrafts()).toMatchObject([
    { id: DRAFT, content: composerDoc("edited") },
  ]);
}

function expectReceiptOnNewBot(w: Window): void {
  expect(
    w.receipts.useStoppedSandboxSendReceiptStore.getState().receipts[SEND]
      ?.returned,
  ).toEqual({
    kind: "task",
    draftId: w.newBot()?.draftId,
    epicId: EPIC,
    parentId: null,
    placement: null,
  });
}
