/**
 * The account changes while Send's receipt is being made durable on a device.
 * Two accounts, one browser storage; see `new-bot-sync-rig.ts`.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ChatDraft } from "@/stores/task-bots/chat-draft-store";
import {
  FakeComputer,
  NEW_BOT,
  USER,
  device,
  doc,
  holdNextCustodyCommit,
  reloaded,
  until,
  type Device,
} from "./new-bot-sync-rig";

const OTHER = "user-someone-else";

let computer: FakeComputer;

beforeEach(() => {
  computer = new FakeComputer();
});

afterEach(() => {
  localStorage.clear();
});

function address(draft: ChatDraft) {
  return { epicId: draft.epicId, chatId: draft.chatId };
}

describe("an account switch while Send's receipt is being written", () => {
  it.each([
    ["in the same session", false],
    ["across a reload", true],
  ] as const)(
    "leaves the other account untouched and settles the claimed row, keeping the later words, when the first account returns (%s)",
    async (_session, reload) => {
      const first = await device(computer);
      const onFirst = await first.press(NEW_BOT);
      first.type(onFirst, "sent words");
      await first.settle();
      const claimedId = first.composer.readComposerDraftSnapshot(
        address(onFirst),
      ).draftId;
      expect(claimedId).toBeTruthy();
      expect(computer.rows.has(claimedId ?? "")).toBe(true);

      const releaseSend = first.holdSends();
      const sending = first.sendNow(onFirst);
      await first.sendFrozen(onFirst);
      first.type(onFirst, "later words");
      await first.settle();

      const commit = holdNextCustodyCommit();
      releaseSend();
      await commit.arrived;
      expect(computer.created).toHaveLength(1);
      expect(await first.custody(onFirst)).toMatchObject({
        destination: onFirst.chatId,
        issue: null,
      });

      const second = new FakeComputer();
      first.switchAccount(OTHER, second);
      await first.settle();
      let active: Device = first;
      if (reload) {
        active = await reloaded(first);
        await active.settle();
      }

      expect(active.userId()).toBe(OTHER);
      expect(
        await active.store.readChatDraft(OTHER, onFirst.id),
      ).toBeUndefined();
      expect(active.body(onFirst)).toEqual(
        active.composer.EMPTY_COMPOSER_DRAFT.content,
      );
      expect(active.listed()).toEqual([]);
      expect(second.rows.size).toBe(0);
      expect(second.upserts).toEqual([]);

      active.switchAccount(USER, computer);
      await active.settle();
      await until(() => !computer.rows.has(claimedId ?? ""));
      await active.settle();

      expect(computer.tombstones.has(claimedId ?? "")).toBe(true);
      expect([...computer.rows.values()]).toMatchObject([
        {
          kind: "chat-composer",
          opening: null,
          portable: { content: doc("later words") },
        },
      ]);
      expect(await active.custody(onFirst)).toMatchObject({
        destination: onFirst.chatId,
        issue: null,
      });
      expect(active.body(onFirst)).toEqual(doc("later words"));
      expect(second.rows.size).toBe(0);

      commit.release();
      await sending;
      await active.settle();
      expect([...computer.rows.values()]).toMatchObject([
        { opening: null, portable: { content: doc("later words") } },
      ]);
    },
  );
});
