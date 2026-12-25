/**
 * A first Send whose request left before the draft was saved: what the draft
 * says of it afterwards. Over the rig in `first-send-test-support.ts`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatDraft } from "@/stores/task-bots/chat-draft-store";
import {
  BOT_TARGET,
  type Dispatch,
  type Rig,
  SETTINGS,
  THREAD_TARGET,
  created,
  doc,
  restart,
  rig,
  startFirstSendTest,
  stored,
  typed,
} from "./first-send-test-support";

beforeEach(startFirstSendTest);

const HANDS_NOTHING_ON = {
  flushLocalDraft: null,
  readPendingEdit: null,
  onFlushError: null,
} as const;

/** The first message of `draft`, as a press of its window sends it. */
function leaves(r: Rig, draft: ChatDraft) {
  return r.send.draftSubmission(draft, {
    settings: SETTINGS,
    showsAnotherPick: false,
    threadIsAway: false,
    workspaceMode: "folderless",
  });
}

describe("a first message that left before its draft was saved", () => {
  it("is in the draft as it was sent, and its answer ends the send", async () => {
    const r = await rig();
    const draft = await typed(r, BOT_TARGET, "hello");
    const sent = leaves(r, draft);

    const marked = await r.send.markDraftSent(draft, sent, true);
    if (marked === undefined) throw new Error("the draft is gone");
    expect(marked.submission?.request).toEqual(sent.request);
    expect(marked.issue).toMatchObject({ retryable: true });
    await r.send.settleDraftSend(
      marked,
      marked.revision,
      HANDS_NOTHING_ON,
      () => created(draft)(sent.request),
    );

    expect(await stored(r, draft)).toMatchObject({
      destination: draft.chatId,
      issue: null,
    });
  });

  it("leaves text another window saved meanwhile as an edit of its own", async () => {
    const r = await rig();
    const draft = await typed(r, BOT_TARGET, "hello");
    const sent = leaves(r, draft);
    await r.store.editChatDraft(draft, { content: doc("typed elsewhere") });

    const marked = await r.send.markDraftSent(draft, sent, true);
    if (marked === undefined) throw new Error("the draft is gone");
    await r.send.settleDraftSend(
      marked,
      marked.revision,
      HANDS_NOTHING_ON,
      () => created(draft)(sent.request),
    );

    const after = await stored(r, draft);
    expect(after.content).toEqual(doc("typed elsewhere"));
    expect(after.destination).toBe(draft.chatId);
    expect(after.issue).toMatchObject({ code: "unsent", retryable: false });
  });

  it("puts the sent text over an older one when the box itself could not be saved", async () => {
    const r = await rig();
    const draft = await typed(r, BOT_TARGET, "hel");
    const sent = leaves(r, { ...draft, content: doc("hello") });

    const marked = await r.send.markDraftSent(draft, sent, false);

    expect(marked?.content).toEqual(doc("hello"));
    expect(marked?.submission?.typed).toEqual(doc("hello"));
  });

  it("brings a draft that another window moved back to the chat and computer it was sent to", async () => {
    const r = await rig();
    const draft = await typed(r, BOT_TARGET, "hello");
    const sent = leaves(r, draft);
    await r.store.setChatDraftChatId(draft, "another-chat");
    await r.store.setChatDraftHost(draft, "another-computer", "person");

    await r.send.markDraftSent(draft, sent, true);

    expect(await stored(r, draft)).toMatchObject({
      chatId: draft.chatId,
      hostId: draft.hostId,
    });
  });

  it("makes no draft again where another window discarded it", async () => {
    const r = await rig();
    const draft = await typed(r, BOT_TARGET, "hello");
    const sent = leaves(r, draft);
    await r.store.changeChatDraft(draft, () => null);

    expect(await r.send.markDraftSent(draft, sent, true)).toBeUndefined();
    expect(r.store.useChatDrafts.getState().get(draft.id)).toBeUndefined();
  });

  it("is sent again word for word, to the same chat, after a restart that lost it", async () => {
    const r = await rig();
    const draft = await typed(r, BOT_TARGET, "hello");
    const sent = leaves(r, draft);

    const after = await restart();
    const again = vi.fn<Dispatch>(created(draft));
    await after.send.sendChatDraft(await stored(after, draft), {
      settings: SETTINGS,
      showsAnotherPick: false,
      threadIsAway: false,
      workspaceMode: "folderless",
      ...HANDS_NOTHING_ON,
      dispatch: again,
    });

    expect(again).toHaveBeenCalledExactlyOnceWith(sent.request);
  });
});

describe("a sent draft the device cannot save", () => {
  it("stays sent in this window, and the next save that works keeps it", async () => {
    const r = await rig();
    const draft = await typed(r, BOT_TARGET, "hello");
    const sent = leaves(r, draft);
    vi.spyOn(IDBObjectStore.prototype, "put").mockImplementationOnce(() => {
      throw new DOMException("no room", "QuotaExceededError");
    });

    await r.send.markDraftSent(draft, sent, true);

    expect((await stored(r, draft)).submission?.request).toEqual(sent.request);
    await r.store.editChatDraft(draft, { content: doc("typed on") });
    const after = await restart();
    expect(await stored(after, draft)).toMatchObject({
      content: doc("typed on"),
      submission: { request: sent.request },
    });
  });
});

describe("sendsBeforeSaving", () => {
  const unsent = async (r: Rig) => ({
    ...(await typed(r, BOT_TARGET, "hello")),
    hostChosenBy: "hold" as const,
  });

  it("lets only a new chat's untouched first message with nothing but text leave first", async () => {
    const r = await rig();
    const { sendsBeforeSaving } =
      await import("@/lib/bots-in-tasks/sends-before-saving");
    const draft = await unsent(r);
    const leavesFirst = (change: Partial<ChatDraft>): boolean =>
      sendsBeforeSaving({ ...draft, ...change }, draft.content);

    expect(leavesFirst({})).toBe(true);
    expect(leavesFirst({ hostChosenBy: "person" })).toBe(true);
    expect(leavesFirst({ hostChosenBy: "rule" })).toBe(false);
    expect(leavesFirst({ thread: THREAD_TARGET.thread })).toBe(false);
    expect(leavesFirst({ submission: leaves(r, draft) })).toBe(false);
    expect(leavesFirst({ destination: draft.chatId })).toBe(false);
    expect(
      leavesFirst({ issue: { message: "Refused.", retryable: true } }),
    ).toBe(false);
  });

  it("keeps a message with a file or a picture in its text for after the save", async () => {
    const r = await rig();
    const { sendsBeforeSaving } =
      await import("@/lib/bots-in-tasks/sends-before-saving");
    const draft = await unsent(r);

    for (const type of ["fileAttachment", "imageAttachment"]) {
      const holding = {
        type: "doc",
        content: [
          ...(doc("look").content ?? []),
          { type: "paragraph", content: [{ type, attrs: { id: "one" } }] },
        ],
      };
      expect(sendsBeforeSaving(draft, holding)).toBe(false);
    }
  });
});
