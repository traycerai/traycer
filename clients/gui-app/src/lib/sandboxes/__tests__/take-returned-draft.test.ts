import { afterEach, describe, expect, it, vi } from "vitest";
import { nodeDesktopStateFs } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import { composerDoc } from "@/lib/persist/__tests__/mirrored-draft-delivery-test-support";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  DRAFT,
  EPIC,
  FIRST,
  MESSAGE,
  SEND,
  TARGET,
  USER,
  cleanUp,
  during,
  giveBack,
  giveBackSend,
  onDisk,
  openWindow,
  recordedSend,
  returned,
  startMain,
  type Window,
} from "./take-returned-draft.fixture";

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

describe("a returned message sent with no account chosen", () => {
  afterEach(async () => {
    vi.useRealTimers();
    await cleanUp();
  });

  it.each([
    { sent: { accountFollowsDefault: true as const }, followsDefault: true },
    { sent: {}, followsDefault: false },
  ])(
    "moves to the New bot box following the default: $followsDefault",
    async ({ sent, followsDefault }) => {
      const { m, w } = await returned(nodeDesktopStateFs, composerDoc(FIRST));
      fakeTimers();

      await expect(
        during(m, w.takeReturnedDraft({ ...MESSAGE, ...sent })),
      ).resolves.toBe("moved");

      expect(w.newBot()?.settings).toEqual(PICKED_SETTINGS);
      expect(w.newBot()?.accountFollowsDefault === true).toBe(followsDefault);
    },
  );
});
