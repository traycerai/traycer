/**
 * An unsent New bot or New thread follows the person from one computer of
 * theirs to another. Two devices, one shared computer; see `new-bot-sync-rig.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BOT,
  EPIC,
  FakeComputer,
  HOST,
  NEW_BOT,
  reloaded,
  device,
  doc,
  USER,
  until,
  type Device,
} from "./new-bot-sync-rig";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatDraft } from "@/stores/task-bots/chat-draft-store";

let computer: FakeComputer;

beforeEach(() => {
  computer = new FakeComputer();
});

afterEach(() => {
  localStorage.clear();
});

describe("two presses of +", () => {
  it("reads each device's own saved body until the computer's next frame arrives", async () => {
    const a = await device(computer);
    const b = await device(computer);
    const draft = await a.press(NEW_BOT);
    a.type(draft, "already mirrored");
    await a.settle();
    await until(() => b.listed().length === 1);

    const address = { epicId: draft.epicId, chatId: draft.chatId };
    b.pauseFrames();
    a.type(draft, "edited on A");
    await a.settle();
    expect(a.composer.refreshComposerRecoverySource(address)?.content).toEqual(
      doc("edited on A"),
    );
    expect(b.composer.refreshComposerRecoverySource(address)?.content).toEqual(
      doc("already mirrored"),
    );

    b.resumeFrames();
    await until(
      () => b.body(draft).content?.[0]?.content?.[0]?.text === "edited on A",
    );
    expect(b.composer.refreshComposerRecoverySource(address)?.content).toEqual(
      doc("edited on A"),
    );
  });

  it("make two New bot rows on the other device", async () => {
    const a = await device(computer);
    const b = await device(computer);

    const first = await a.press(NEW_BOT);
    a.type(first, "first idea");
    const second = await a.press(NEW_BOT);
    a.type(second, "second idea");
    await a.settle();
    await until(() => b.listed().length === 2);

    const rows = b.listed();
    expect(rows.map((row) => row.kind)).toEqual(["chat", "chat"]);
    for (const row of rows) {
      expect(row).toMatchObject({ chatTitle: "New bot" });
    }
    expect(
      rows.map((row) => (row.kind === "chat" ? row.chatId : null)).sort(),
    ).toEqual([first.chatId, second.chatId].sort());
    expect(b.body(first)).toEqual(doc("first idea"));
  });
});

/** Opens the row for `chatId` on `on` as its tab, the way the Drafts list does. */
async function openRow(on: Device, chatId: string): Promise<ChatDraft> {
  const row = on.listed().find((r) => r.kind === "chat" && r.chatId === chatId);
  if (row === undefined || row.kind !== "chat" || row.opening === null)
    throw new Error("the row is not listed here");
  on.actions.openOpeningDraftRow(vi.fn(), {
    accountId: row.accountId,
    chatId: row.chatId,
    epicId: row.epicId,
    epicTitle: row.epicTitle,
    chatTitle: row.chatTitle,
    ownerHostId: row.ownerHostId,
    opening: row.opening,
  });
  let opened: ChatDraft | undefined;
  await until(() => {
    opened = on.store.useChatDrafts.getState().get(`chat-draft:${chatId}`);
    return opened !== undefined;
  });
  if (opened === undefined) throw new Error("no tab was opened");
  await on.mount(opened);
  return opened;
}

describe("two devices' storage", () => {
  const PNG = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 5, 6, 7, 8,
  ]);

  it("keeps an image and a draft written after another device was built in the first device's own databases", async () => {
    const a = await device(computer);
    const b = await device(computer);

    const onA = await a.press(NEW_BOT);
    const write = a.images.startImageWrite();
    const hash = await write.put(PNG);
    write.end();
    await a.store.closeChatDraft(USER, onA.id);

    expect(await a.images.imageHashKeys()).toContain(hash);
    expect(await b.images.imageHashKeys()).toEqual([]);
    expect(await b.store.readChatDraft(USER, onA.id)).toBeUndefined();
    const namesOf = async (device: Device): Promise<string[]> =>
      (await device.storage.databases()).flatMap((db) =>
        db.name === undefined ? [] : [db.name],
      );
    expect(await namesOf(a)).toEqual(
      expect.arrayContaining([
        expect.stringContaining("landing-images"),
        "traycer-chat-drafts",
      ]),
    );
    expect(await namesOf(b)).not.toEqual(
      expect.arrayContaining([expect.stringContaining(hash)]),
    );
  });
});

describe("opening a row on the other device", () => {
  it("opens its tab, and Send there creates one bot with the first device's ids, whose row then goes from both", async () => {
    const a = await device(computer);
    const b = await device(computer);
    const onA = await a.press(NEW_BOT);
    a.type(onA, "start here");
    await a.settle();
    await until(() => b.listed().length === 1);

    const onB = await openRow(b, onA.chatId);
    expect(onB).toMatchObject({
      chatId: onA.chatId,
      messageId: onA.messageId,
      clientActionId: onA.clientActionId,
      thread: null,
      epicId: EPIC,
    });
    expect(b.body(onB)).toEqual(doc("start here"));
    await b.sendNow(onB);

    expect(computer.created).toHaveLength(1);
    expect(computer.created[0]).toMatchObject({
      chatId: onA.chatId,
      initialMessage: { messageId: onA.messageId },
    });
    await until(() => computer.rows.size === 0);
    await until(() => a.listed().length === 0 && b.listed().length === 0);
  });
});

describe("both devices press Send", () => {
  /** Both sends are frozen and held at the computer; `first` answers before `second`. */
  async function bothSent(
    first: Device,
    second: Device,
    onFirst: ChatDraft,
    onSecond: ChatDraft,
  ): Promise<void> {
    const releaseFirst = first.holdSends();
    const releaseSecond = second.holdSends();
    const firstSend = first.sendNow(onFirst);
    const secondSend = second.sendNow(onSecond);
    await first.sendFrozen(onFirst);
    await second.sendFrozen(onSecond);
    releaseFirst();
    await firstSend;
    releaseSecond();
    await secondSend;
  }

  async function twoWithSameText() {
    const a = await device(computer);
    const b = await device(computer);
    const onA = await a.press(NEW_BOT);
    a.type(onA, "same words");
    await a.settle();
    await until(() => b.listed().length === 1);
    const onB = await openRow(b, onA.chatId);
    return { a, b, onA, onB };
  }

  it.each([
    ["A first", true],
    ["B first", false],
  ] as const)(
    "with identical text makes one bot, whichever is answered first (%s)",
    async (_order, aFirst) => {
      const { a, b, onA, onB } = await twoWithSameText();

      if (aFirst) await bothSent(a, b, onA, onB);
      else await bothSent(b, a, onB, onA);

      expect(computer.created).toHaveLength(1);
      expect(computer.createAttempts).toHaveLength(2);
      for (const device of [a, b]) {
        const mine = device === a ? onA : onB;
        expect((await device.custody(mine))?.destination).toBe(onA.chatId);
        expect((await device.custody(mine))?.issue).toBeNull();
      }
    },
  );

  it.each([
    ["A first", true],
    ["B first", false],
  ] as const)(
    "with different text keeps the second one's words in the bot's box (%s)",
    async (_order, aFirst) => {
      const { a, b, onA, onB } = await twoWithSameText();
      // Neither has seen the other's later words yet.
      b.pauseFrames();
      a.pauseFrames();
      a.type(onA, "A's words");
      b.type(onB, "B's words");
      await a.settle();

      const releaseA = a.holdSends();
      const releaseB = b.holdSends();
      const sentA = a.sendNow(onA);
      const sentB = b.sendNow(onB);
      await a.sendFrozen(onA);
      await b.sendFrozen(onB);
      const [
        firstRelease,
        firstSent,
        secondRelease,
        secondSent,
        second,
        onSecond,
        words,
      ] = aFirst
        ? [releaseA, sentA, releaseB, sentB, b, onB, "B's words"]
        : [releaseB, sentB, releaseA, sentA, a, onA, "A's words"];
      firstRelease();
      await firstSent;
      secondRelease();
      await secondSent;

      expect(computer.created).toHaveLength(1);
      const later = await second.custody(onSecond);
      expect(later?.issue).toBeNull();
      expect(later?.destination).toBe(onA.chatId);
      expect(later?.transfer).toBeNull();
      const row = second.composer.readComposerDraftSnapshot({
        epicId: EPIC,
        chatId: onA.chatId,
      });
      expect(row.opening).toBeNull();
      expect(row.content).toEqual(doc(words));
      a.resumeFrames();
      b.resumeFrames();
      await second.settle();
      expect(second.body(onSecond)).toEqual(doc(words));
    },
  );

  it.each(["B's words", "B's words + more"])(
    "keeps %s when the winner's tombstone precedes the mismatch reply",
    async (words) => {
      const { a, b, onA, onB } = await twoWithSameText();
      b.pauseFrames();
      a.pauseFrames();
      a.type(onA, "A's words");
      await a.settle();
      b.type(onB, "B's words");
      await b.settle();
      b.resumeFrames();

      const address = { epicId: EPIC, chatId: onB.chatId };
      const snapshot = () => b.composer.readComposerDraftSnapshot(address);
      const openingDraftId = snapshot().draftId;
      expect(openingDraftId).toBeTruthy();
      expect(b.body(onB)).toEqual(doc("B's words"));
      const release = b.holdSends();
      const sending = b.sendNow(onB);
      await b.sendFrozen(onB);

      await a.sendNow(onA);
      await a.settle();
      await until(() => snapshot().draftId === null);
      expect(b.body(onB)).toEqual(b.composer.EMPTY_COMPOSER_DRAFT.content);

      if (words !== "B's words") b.type(onB, words);
      const typedId = snapshot().draftId;
      release();
      await sending;
      await b.settle();

      expect(await b.custody(onB)).toMatchObject({
        destination: onA.chatId,
        issue: null,
      });
      const recovered = snapshot();
      expect(recovered.draftId).toBeTruthy();
      expect(recovered.draftId).not.toBe(openingDraftId);
      if (words !== "B's words") expect(recovered.draftId).toBe(typedId);
      expect(recovered).toMatchObject({ content: doc(words), opening: null });
      expect([...computer.rows.values()]).toMatchObject([
        {
          kind: "chat-composer",
          draftId: recovered.draftId,
          opening: null,
          portable: { content: doc(words) },
        },
      ]);
    },
  );
});

describe("a later edit made while Send is frozen and the winner is still unheard", () => {
  async function typedAfterFreeze(afterTombstone: boolean) {
    const a = await device(computer);
    const b = await device(computer);
    const onA = await a.press(NEW_BOT);
    a.type(onA, "A's words");
    await a.settle();
    await until(() => b.listed().length === 1);
    const onB = await openRow(b, onA.chatId);

    b.pauseFrames();
    b.type(onB, "B's frozen words");
    await b.settle();
    const release = b.holdSends();
    const sending = b.sendNow(onB);
    await b.sendFrozen(onB);

    b.type(onB, "B's latest words");
    await b.settle();
    expect(b.body(onB)).toEqual(doc("B's latest words"));
    expect([...computer.rows.values()]).toMatchObject([
      {
        portable: { content: doc("B's latest words") },
        opening: { messageId: onA.messageId },
      },
    ]);

    await a.sendNow(onA);
    await a.settle();
    expect(computer.created).toHaveLength(1);
    expect(computer.rows.size).toBe(0);
    if (afterTombstone) {
      b.resumeFrames();
      await b.settle();
    }
    release();
    await sending;
    b.resumeFrames();
    await b.settle();
    return { a, b, onA, onB };
  }

  it.each([
    ["before the tombstone reaches it", false],
    ["after the tombstone reached it", true],
  ] as const)(
    "keeps the latest words as the bot's own draft when the mismatch reply comes %s",
    async (_when, afterTombstone) => {
      const { b, onA, onB } = await typedAfterFreeze(afterTombstone);

      expect(await b.custody(onB)).toMatchObject({
        destination: onA.chatId,
        issue: null,
      });
      expect(b.body(onB)).toEqual(doc("B's latest words"));
      expect(
        b.composer.readComposerDraftSnapshot({
          epicId: EPIC,
          chatId: onA.chatId,
        }).opening,
      ).toBeNull();
      expect([...computer.rows.values()]).toMatchObject([
        {
          kind: "chat-composer",
          opening: null,
          portable: { content: doc("B's latest words") },
        },
      ]);
    },
  );
});

describe("an anchored or forked thread", () => {
  it("reopens a plain anchored draft on another device and sends with the anchor title", async () => {
    const thread = {
      botChatId: BOT,
      anchorMessageId: "anchor-1",
      anchorAt: 1_700_000_000_000,
    };
    const anchorTitle = "The build stopped at setup";
    const a = await device(computer);
    const b = await device(computer);
    const onA = await a.press({ thread, fork: null, anchorTitle });
    a.type(onA, "Can we try this again?");
    await a.settle();
    await until(() => b.listed().length === 1);

    const onB = await openRow(b, onA.chatId);
    expect(onB.anchorTitle).toBe(anchorTitle);
    expect(b.listed()[0]).toMatchObject({
      opening: { thread, fork: null, anchorTitle },
    });
    await b.sendNow(onB);

    expect(computer.created).toHaveLength(1);
    expect(computer.created[0]).toMatchObject({
      chatId: onA.chatId,
      thread,
      title: anchorTitle,
      parentId: BOT,
      initialMessage: { content: doc("Can we try this again?") },
    });
  });

  it("is sent from the other device with exactly the thread and fork the first one opened", async () => {
    const thread = {
      botChatId: BOT,
      anchorMessageId: "anchor-1",
      anchorAt: 1_700_000_000_000,
    };
    const fork = {
      forkSource: {
        boundary: "assistantMessage" as const,
        sourceChatId: BOT,
        assistantMessageId: "assistant-1",
        interviewBlockId: "block-1",
        carriedInterviews: "settled" as const,
        sourceOwnerUserId: null,
      },
      worktreeIntent: null,
      titlePrefix: "Cross Question",
    };
    const a = await device(computer);
    const b = await device(computer);
    const onA = await a.press({ thread, fork, anchorTitle: "Anchor title" });
    a.type(onA, "forked words");
    await a.settle();
    await until(() => b.listed().length === 1);
    const row = b.listed()[0];
    expect(row).toMatchObject({ chatTitle: "New thread" });

    const onB = await openRow(b, onA.chatId);
    await b.sendNow(onB);

    expect(computer.created).toHaveLength(1);
    expect(computer.created[0]).toMatchObject({
      chatId: onA.chatId,
      thread,
      forkSource: fork.forkSource,
      parentId: BOT,
    });
    expect(computer.created[0].title).toBe("Cross Question - forked words");
  });
});

describe("closing a tab", () => {
  it("with text keeps the row on both devices, and opening it again restores the text", async () => {
    const a = await device(computer);
    const b = await device(computer);
    const onA = await a.press(NEW_BOT);
    a.type(onA, "keep me");
    await a.settle();
    await until(() => b.listed().length === 1);

    await a.store.closeChatDraft(USER, onA.id);

    expect(computer.rows.size).toBe(1);
    expect(a.listed()).toHaveLength(1);
    expect(b.listed()).toHaveLength(1);
    const reopened = await openRow(a, onA.chatId);
    expect(reopened.messageId).toBe(onA.messageId);
    expect(a.body(reopened)).toEqual(doc("keep me"));
  });

  it("unmounts before acknowledgement and still syncs via routeHostId, lists before ACK, and restores on reopen", async () => {
    const a = await device(computer);
    const b = await device(computer);
    const held = a.holdUpserts();
    const onA = await a.press(NEW_BOT);
    a.type(onA, "quick close");
    await a.unmount(onA);

    const beforeAck = a.composer.readComposerDraftSnapshot({
      epicId: EPIC,
      chatId: onA.chatId,
    });
    expect(beforeAck.ownerHostId).toBeNull();
    expect(beforeAck.routeHostId).toBe(HOST);
    expect(a.listed()).toHaveLength(1);
    expect(
      a.coordinator.composerBoundHostId({ epicId: EPIC, chatId: onA.chatId }),
    ).toBeNull();

    await held.started;
    held.release();
    await a.settle();

    expect(computer.rows.size).toBe(1);
    expect(a.listed()).toHaveLength(1);
    await until(() => b.listed().length === 1);

    const reopened = await openRow(a, onA.chatId);
    expect(reopened.messageId).toBe(onA.messageId);
    expect(reopened.clientActionId).toBe(onA.clientActionId);
    expect(a.body(reopened)).toEqual(doc("quick close"));
  });

  it("unmounts before acknowledgement on a host below drafts.upsert@2.1, stays listed locally, and restores on reopen", async () => {
    computer.upsertMinor = 0;
    const a = await device(computer);
    const onA = await a.press(NEW_BOT);
    a.type(onA, "quick close old host");
    await a.unmount(onA);
    await computer.waitForRefusals(1);

    expect(computer.rows.size).toBe(0);
    expect(a.listed()).toHaveLength(1);

    const reopened = await openRow(a, onA.chatId);
    expect(reopened.messageId).toBe(onA.messageId);
    expect(a.body(reopened)).toEqual(doc("quick close old host"));
  });

  it("deletes the published opening row when unmounted while Send is pending", async () => {
    const a = await device(computer);
    const b = await device(computer);
    const onA = await a.press(NEW_BOT);
    a.type(onA, "send then unmount");
    await a.settle();
    await until(() => b.listed().length === 1);

    const release = a.holdSends();
    const sending = a.sendNow(onA);
    await a.sendFrozen(onA);
    await a.unmount(onA);
    expect(
      a.coordinator.composerBoundHostId({ epicId: EPIC, chatId: onA.chatId }),
    ).toBeNull();

    release();
    await sending;
    await a.settle();

    expect(computer.created).toHaveLength(1);
    expect(computer.rows.size).toBe(0);
    expect(computer.tombstones.size).toBe(1);
    expect(a.listed()).toEqual([]);
    await until(() => b.listed().length === 0);
    expect(b.listed()).toEqual([]);
  });

  it("empty writes nothing and leaves no row", async () => {
    const a = await device(computer);
    const b = await device(computer);
    const onA = await a.press(NEW_BOT);

    await a.store.closeChatDraft(USER, onA.id);
    await a.settle();

    expect(computer.upserts).toEqual([]);
    expect(computer.rows.size).toBe(0);
    expect(a.listed()).toEqual([]);
    expect(b.listed()).toEqual([]);
    expect(
      a.composer.readComposerDraftSnapshot({
        epicId: EPIC,
        chatId: onA.chatId,
      }).opening,
    ).toBeNull();
  });
});

describe("an answer the first device never received", () => {
  it("leaves its retry and the other device's row, and Send on both gives one bot", async () => {
    const a = await device(computer);
    const b = await device(computer);
    const onA = await a.press(NEW_BOT);
    a.type(onA, "lost answer");
    await a.settle();
    await until(() => b.listed().length === 1);

    computer.fault.loseNextCreateAnswer = true;
    await a.sendNow(onA);

    const kept = await a.custody(onA);
    expect(kept?.issue).toMatchObject({ retryable: true });
    expect(kept?.submission).not.toBeNull();
    expect(computer.created).toHaveLength(1);
    expect(b.listed()).toHaveLength(1);

    const onB = await openRow(b, onA.chatId);
    await b.sendNow(onB);
    await a.sendNow(kept ?? onA);

    expect(computer.created).toHaveLength(1);
    expect(computer.createAttempts).toHaveLength(3);
    expect((await a.custody(onA))?.destination).toBe(onA.chatId);
    expect((await b.custody(onB))?.destination).toBe(onA.chatId);
  });
});

describe("a computer below drafts.upsert@2.1", () => {
  it("is sent no write with an opening, and the draft survives a reload", async () => {
    computer.upsertMinor = 0;
    const a = await device(computer);
    const onA = await a.press(NEW_BOT);
    a.type(onA, "stays here");
    await computer.waitForRefusals(1);

    expect(computer.refusals).toEqual(["drafts.upsert"]);
    expect(computer.upserts).toEqual([]);
    expect(computer.rows.size).toBe(0);

    const again = await reloaded(a);
    expect(again.body(onA)).toEqual(doc("stays here"));
    expect(await again.custody(onA)).toMatchObject({ chatId: onA.chatId });
    expect(computer.upserts).toEqual([]);
  });
});

describe("an edit made after Send and before its answer", () => {
  it("stays as the new bot's own draft with no transfer", async () => {
    const a = await device(computer);
    const onA = await a.press(NEW_BOT);
    a.type(onA, "sent words");
    await a.settle();

    const release = a.holdSends();
    const sending = a.sendNow(onA);
    await a.sendFrozen(onA);
    a.type(onA, "sent words, then more");
    release();
    await sending;
    await a.settle();

    expect(computer.created).toHaveLength(1);
    expect(computer.created[0].initialMessage?.content).toEqual(
      doc("sent words"),
    );
    const after = await a.custody(onA);
    expect(after?.transfer).toBeNull();
    expect(after?.destination).toBe(onA.chatId);
    expect(a.body(onA)).toEqual(doc("sent words, then more"));
    const rows = [...computer.rows.values()];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "chat-composer", opening: null });
  });

  it("reloading and mounting a confirmed draft before the chat row arrives keeps follow-up typing ordinary with null opening", async () => {
    const a = await device(computer);
    const onA = await a.press(NEW_BOT);
    a.type(onA, "first words");
    await a.settle();

    await a.sendNow(onA);
    await a.settle();
    expect(computer.rows.size).toBe(0);

    const afterReload = await reloaded(a);
    const confirmedCustody = await afterReload.custody(onA);
    expect(confirmedCustody).toMatchObject({
      destination: onA.chatId,
      issue: null,
    });
    if (confirmedCustody === undefined) {
      throw new Error("expected confirmed custody after reload");
    }

    await afterReload.mount(confirmedCustody);
    afterReload.type(confirmedCustody, "ordinary follow-up");
    await afterReload.settle();

    expect(
      afterReload.composer.readComposerDraftSnapshot({
        epicId: EPIC,
        chatId: onA.chatId,
      }).opening,
    ).toBeNull();
    const rows = [...computer.rows.values()];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "chat-composer", opening: null });
    expect(afterReload.body(confirmedCustody)).toEqual(
      doc("ordinary follow-up"),
    );
  });
});

describe("after an account switch", () => {
  it("keeps the other account's custody out of reach and writes none of its rows to the new account's computer", async () => {
    const a = await device(computer);
    const onA = await a.press(NEW_BOT);
    a.type(onA, "first account's words");
    await a.settle();
    const second = new FakeComputer();
    a.switchAccount("user-someone-else", second);
    await until(
      () => computer.requests.length > 0 && second.requests.length > 0,
    );
    await a.settle();

    expect(
      await a.store.readChatDraft("user-someone-else", onA.id),
    ).toBeUndefined();
    expect(await a.store.readChatDraft(USER, onA.id)).toMatchObject({
      chatId: onA.chatId,
    });
    expect(second.rows.size).toBe(0);
    expect(second.upserts).toEqual([]);
  });

  it("hides a settled opening across reload on the same host and restores it when switching back", async () => {
    const a = await device(computer);
    const onA = await a.press(NEW_BOT);
    a.type(onA, "first account's words");
    await a.settle();

    const stale = a
      .listed()
      .find((row) => row.kind === "chat" && row.chatId === onA.chatId);
    if (stale?.kind !== "chat" || stale.opening === null)
      throw new Error("missing first account opening");

    const second = new FakeComputer();
    a.switchAccount("user-someone-else", second);
    await until(() => second.requests.length > 0);
    await a.settle();

    expect(a.listed()).toEqual([]);
    expect(a.body(onA)).toEqual(a.composer.EMPTY_COMPOSER_DRAFT.content);
    expect(await a.custody(onA)).toBeUndefined();
    expect(a.store.useChatDrafts.getState().get(onA.id)).toBeUndefined();
    a.actions.openOpeningDraftRow(vi.fn(), {
      ...stale,
      accountId: stale.accountId,
      opening: stale.opening,
    });
    expect(
      await a.store.readChatDraft("user-someone-else", onA.id),
    ).toBeUndefined();
    await a.store.handOverChatDraftBody(onA);
    expect(a.body(onA)).toEqual(a.composer.EMPTY_COMPOSER_DRAFT.content);
    expect(
      a.composer.readComposerDraftSnapshot({
        epicId: EPIC,
        chatId: onA.chatId,
      }).opening,
    ).toBeNull();
    expect(second.upserts).toEqual([]);

    const reloadedB = await reloaded(a);
    await reloadedB.settle();
    expect(reloadedB.userId()).toBe("user-someone-else");
    expect(reloadedB.listed()).toEqual([]);
    expect(reloadedB.body(onA)).toEqual(
      reloadedB.composer.EMPTY_COMPOSER_DRAFT.content,
    );

    reloadedB.switchAccount(USER, computer);
    await reloadedB.settle();
    const restoredRows = reloadedB.listed();
    expect(restoredRows).toHaveLength(1);
    expect(restoredRows[0]).toMatchObject({
      kind: "chat",
      chatId: onA.chatId,
      opening: {
        messageId: onA.messageId,
        clientActionId: onA.clientActionId,
        thread: null,
        fork: null,
      },
    });
    expect(reloadedB.body(onA)).toEqual(doc("first account's words"));
  });

  it("isolates an unsynced dirty opening with an in-flight upsert across switch, reload, and same-address typing", async () => {
    const a = await device(computer);
    const held = a.holdUpserts();
    const onA = await a.press(NEW_BOT);
    a.type(onA, "unsynced first account");
    await held.started;

    const second = new FakeComputer();
    a.switchAccount("user-someone-else", second);
    held.release();
    await until(() => second.requests.length > 0);
    await a.settle();

    expect(a.listed()).toEqual([]);
    expect(second.upserts).toEqual([]);
    expect(computer.rows.size).toBe(0);

    const reloadedB = await reloaded(a);
    await reloadedB.settle();
    expect(reloadedB.listed()).toEqual([]);

    reloadedB.coordinator.bindComposerDraftHost(
      { epicId: EPIC, chatId: onA.chatId },
      HOST,
    );
    reloadedB.type(onA, "second account same address");
    await reloadedB.settle();
    expect(reloadedB.body(onA)).toEqual(doc("second account same address"));
    expect(second.rows.size).toBe(1);

    reloadedB.switchAccount(USER, computer);
    await reloadedB.settle();
    expect(reloadedB.body(onA)).toEqual(doc("unsynced first account"));
    expect(reloadedB.listed()).toHaveLength(1);
    expect(computer.rows.size).toBe(1);
  });

  it("keeps an unsynced dirty opening on a < 2.1 host isolated across immediate switch and same-address typing", async () => {
    computer.upsertMinor = 0;
    const a = await device(computer);
    const onA = await a.press(NEW_BOT);
    a.type(onA, "old host unsynced");

    const second = new FakeComputer();
    a.switchAccount("user-someone-else", second);
    await until(() => second.requests.length > 0);
    await a.settle();

    expect(a.listed()).toEqual([]);
    expect(second.upserts).toEqual([]);

    const reloadedB = await reloaded(a);
    await reloadedB.settle();
    expect(reloadedB.listed()).toEqual([]);

    reloadedB.coordinator.bindComposerDraftHost(
      { epicId: EPIC, chatId: onA.chatId },
      HOST,
    );
    reloadedB.type(onA, "second account text");
    await reloadedB.settle();
    expect(reloadedB.body(onA)).toEqual(doc("second account text"));
    expect(second.rows.size).toBe(1);

    reloadedB.switchAccount(USER, computer);
    await computer.waitForRefusals(1);
    expect(reloadedB.body(onA)).toEqual(doc("old host unsynced"));
    expect(computer.rows.size).toBe(0);
  });
});

describe("images and files", () => {
  const PNG = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4,
  ]);

  it("shows an image pasted on one device on the other, read from the computer by digest", async () => {
    const a = await device(computer);
    const b = await device(computer);
    const onA = await a.press(NEW_BOT);
    const write = a.images.startImageWrite();
    const hash = await write.put(PNG);
    a.composer.useComposerDraftStore.getState().setSnapshot(
      { epicId: EPIC, chatId: onA.chatId },
      {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "see this" }],
          },
          { type: "imageAttachment", attrs: { hash, fileName: "shot.png" } },
        ],
      },
      null,
    );
    write.end();
    // The composer's image ingest uploads the bytes by digest.
    await a.blobTransport.putDraftBlobs(HOST, a.client, [hash], USER);
    await a.settle();
    expect(computer.blobs.has(hash)).toBe(true);
    await until(() => b.listed().length === 1);

    const read = await b.blobTransport.readDraftBlobsIntoLocalStore(
      HOST,
      b.client,
      [hash],
    );

    expect(read.get(hash)?.bytes).toEqual(PNG);
    expect(computer.requests).toContain("drafts.readBlob");
  });

  it("sends from the other device a file the first one attached", async () => {
    const fileHash = "ab".repeat(32);
    const withFile: JsonContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "read this" },
            {
              type: "fileAttachment",
              attrs: {
                id: "file-node-1",
                hash: fileHash,
                fileName: "notes.txt",
                mediaType: "text/plain",
                size: 12,
                uploadState: null,
              },
            },
          ],
        },
      ],
    };
    computer.blobs.set(fileHash, "AAAA");
    const a = await device(computer);
    const b = await device(computer);
    const onA = await a.press(NEW_BOT);
    a.composer.useComposerDraftStore
      .getState()
      .setSnapshot({ epicId: EPIC, chatId: onA.chatId }, withFile, null);
    await a.settle();
    await until(() => b.listed().length === 1);

    const onB = await openRow(b, onA.chatId);
    await b.sendNow(onB);

    expect(computer.created).toHaveLength(1);
    expect(computer.created[0].initialMessage?.content).toEqual(withFile);
  });
});
