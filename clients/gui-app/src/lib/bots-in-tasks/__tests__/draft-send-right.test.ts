import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { untilClockless } from "@/__tests__/until-clockless";
import {
  BOT_TARGET,
  startFirstSendTest,
  USER,
} from "@/lib/bots-in-tasks/__tests__/first-send-test-support";
import { FakeBroadcastChannel } from "@/lib/cloud-epic-tasks-query/test-support/fake-broadcast-channel";
import {
  installFakeWebLocks,
  type FakeWebLocks,
} from "@/lib/persist/test-support/fake-web-locks";
import type { ChatDraft } from "@/stores/task-bots/chat-draft-store";

interface AppWindow {
  readonly right: typeof import("@/lib/bots-in-tasks/draft-send-right");
  readonly store: typeof import("@/stores/task-bots/chat-draft-store");
}

let locks: FakeWebLocks | null = null;

/** One more window of the app, over the same storage, locks and channel. */
async function openWindow(): Promise<AppWindow> {
  vi.resetModules();
  return {
    right: await import("@/lib/bots-in-tasks/draft-send-right"),
    store: await import("@/stores/task-bots/chat-draft-store"),
  };
}

async function shownIn(window: AppWindow, draft: ChatDraft) {
  const stop = window.right.keepSendRight(draft);
  await untilClockless(() => window.right.holdsSendRight(draft.id));
  return stop;
}

/** Settles once `window` may no longer send the draft at once. */
function letGoOf(window: AppWindow, draft: ChatDraft): Promise<void> {
  return untilClockless(() => !window.right.holdsSendRight(draft.id));
}

beforeEach(() => {
  startFirstSendTest();
  globalThis.indexedDB = new IDBFactory();
  FakeBroadcastChannel.reset();
  vi.stubGlobal("BroadcastChannel", FakeBroadcastChannel);
  locks = installFakeWebLocks();
});

afterEach(() => {
  locks?.releaseAll();
  locks?.restore();
  locks = null;
  vi.unstubAllGlobals();
});

describe("the right to send a draft", () => {
  it("is the first window's that shows the draft, and a second one asks for it before it sends", async () => {
    const [first, second] = [await openWindow(), await openWindow()];
    const draft = await first.store.createChatDraft(BOT_TARGET, null);
    await shownIn(first, draft);
    second.right.keepSendRight(draft);
    await untilClockless(() => (locks?.heldNames().length ?? 0) === 1);
    expect(second.right.holdsSendRight(draft.id)).toBe(false);

    await second.right.takeSendRight(draft.id);

    expect(first.right.holdsSendRight(draft.id)).toBe(false);
    expect(second.right.holdsSendRight(draft.id)).toBe(true);
  });

  it("stays until a message that has left is saved, however soon another window asks", async () => {
    const [first, second] = [await openWindow(), await openWindow()];
    const draft = await first.store.createChatDraft(BOT_TARGET, null);
    await shownIn(first, draft);
    const saved = Promise.withResolvers<void>();
    first.right.keepSendRightUntil(draft.id, saved.promise);
    const order: string[] = [];

    const taken = second.right.takeSendRight(draft.id).then(() => {
      order.push("taken");
    });
    await letGoOf(first, draft);
    order.push("saved");
    saved.resolve();
    await taken;

    expect(order).toEqual(["saved", "taken"]);
  });

  it("is had only by a window that has read what the last one did with the draft", async () => {
    const [first, second] = [await openWindow(), await openWindow()];
    const draft = await first.store.createChatDraft(BOT_TARGET, null);
    const stop = await shownIn(first, draft);
    await second.store.readChatDraft(USER, draft.id);
    await first.store.setChatDraftChatId(draft, "chat-named-elsewhere");
    stop();
    await untilClockless(() => locks?.heldNames().length === 0);

    await shownIn(second, draft);

    expect(second.store.useChatDrafts.getState().get(draft.id)?.chatId).toBe(
      "chat-named-elsewhere",
    );
  });

  it("stays with a window whose editor moves to another pane", async () => {
    const [first, second] = [await openWindow(), await openWindow()];
    const draft = await first.store.createChatDraft(BOT_TARGET, null);
    const stop = await shownIn(first, draft);

    stop();
    await shownIn(first, draft);
    second.right.keepSendRight(draft);
    await untilClockless(() => (locks?.heldNames().length ?? 0) === 1);

    expect(first.right.holdsSendRight(draft.id)).toBe(true);
    expect(second.right.holdsSendRight(draft.id)).toBe(false);
  });

  it("goes from one waiting window to the next", async () => {
    const [first, second, third] = [
      await openWindow(),
      await openWindow(),
      await openWindow(),
    ];
    const draft = await first.store.createChatDraft(BOT_TARGET, null);
    await shownIn(first, draft);
    const saved = Promise.withResolvers<void>();
    first.right.keepSendRightUntil(draft.id, saved.promise);
    const sent: string[] = [];
    const sends = [second, third].map(async ({ right }) => {
      const sending = right.takeSendRight(draft.id).then(() => {
        sent.push(draft.id);
      });
      right.keepSendRightUntil(draft.id, sending);
      await sending;
    });

    saved.resolve();
    await Promise.all(sends);

    expect(sent).toHaveLength(2);
  });

  it("is nobody's where windows cannot ask each other, and a send waits for nothing", async () => {
    vi.stubGlobal("BroadcastChannel", undefined);
    const only = await openWindow();
    const draft = await only.store.createChatDraft(BOT_TARGET, null);

    only.right.keepSendRight(draft);
    await only.right.takeSendRight(draft.id);

    expect(only.right.holdsSendRight(draft.id)).toBe(false);
  });

  it("is not had where the browser refuses the lock", async () => {
    const only = await openWindow();
    const draft = await only.store.createChatDraft(BOT_TARGET, null);
    locks?.refuseRequests();

    only.right.keepSendRight(draft);

    await expect(only.right.takeSendRight(draft.id)).rejects.toThrow();
    expect(only.right.holdsSendRight(draft.id)).toBe(false);
  });
});
