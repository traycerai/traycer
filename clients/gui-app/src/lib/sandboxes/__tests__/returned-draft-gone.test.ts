/**
 * Where a returned first message and the typed text below it go while the task
 * still has its chat tile, or once the person took the message first.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { composerDoc } from "@/lib/persist/__tests__/mirrored-draft-delivery-test-support";
import {
  ROUND_MS,
  TYPED,
  deleteReturned,
  giveMessageBack,
  opened,
  pass,
  within,
} from "./returned-draft-gone.fixture";
import {
  DRAFT,
  FIRST,
  cleanUp,
  during,
  paragraphs,
} from "./take-returned-draft.fixture";

describe("a returned message that is late to the Start page", () => {
  afterEach(async () => {
    vi.useRealTimers();
    await cleanUp();
  });

  it.each([{ tile: "stays open" }, { tile: "is closed during the wait" }])(
    "comes back into the New bot draft above the typed text when the chat tile $tile",
    async ({ tile }) => {
      const o = await opened({}, composerDoc(TYPED));
      o.endSend();
      await pass(o.m, ROUND_MS + 1_000);
      expect(o.record()?.ended).toBe("returning");
      if (tile === "is closed during the wait") o.closeTile();

      await giveMessageBack(o.m, o.w);
      await within(o.m, ROUND_MS, o.over);

      expect(o.w.newBot()?.content).toEqual(paragraphs(FIRST, TYPED));
      expect(o.w.startPageIds()).toEqual([]);
    },
  );
});

describe("a returned message the person takes elsewhere first", () => {
  afterEach(async () => {
    vi.useRealTimers();
    await cleanUp();
  });

  it.each(["main retires it", "it leaves the window"] as const)(
    "gives the New bot box the typed text alone when it is sent from the Start page and %s first",
    async (first) => {
      const o = await opened({}, composerDoc(TYPED));
      await giveMessageBack(o.m, o.w);
      o.w.beginWorkInStartPage();
      o.endSend();
      await pass(o.m, ROUND_MS + 1_000);
      expect(o.record()?.ended).toBe("returning");

      if (first === "main retires it") {
        o.deliverSentUnheard();
        await pass(o.m, ROUND_MS + 1_000);
        expect(o.record()?.ended).toBe("returning");
        expect(o.w.startPageIds()).toEqual([DRAFT]);
        o.m.ledger.deliver(o.w.windowId);
        await within(o.m, ROUND_MS, o.over);
      } else {
        o.consumeSent();
        await within(o.m, ROUND_MS, o.over);
        o.deliverSent();
        await pass(o.m, ROUND_MS + 1_000);
      }

      expect(o.newBotEverHeld(FIRST)).toBe(false);
      expect(o.w.newBot()?.content).toEqual(composerDoc(TYPED));
      expect(o.w.startPageIds()).toEqual([]);
    },
  );

  it.each([
    { typed: composerDoc(TYPED), box: "the typed text alone" },
    { typed: null, box: "an empty box" },
  ])(
    "leaves the New bot box $box when the Start-page draft is deleted",
    async ({ typed }) => {
      const o = await opened({}, typed);
      await giveMessageBack(o.m, o.w);
      await deleteReturned(o);

      o.endSend();
      await within(o.m, ROUND_MS, o.over);

      expect(o.record()?.ended).toMatchObject({ mount: 1 });
      expect(o.newBotEverHeld(FIRST)).toBe(false);
      expect(o.w.newBot()?.content ?? null).toEqual(typed);
      expect(o.w.startPageIds()).toEqual([]);
    },
  );

  it("gives the New bot box the typed text alone when the draft is moved to another window", async () => {
    const o = await opened({}, composerDoc(TYPED));
    await giveMessageBack(o.m, o.w);
    o.m.ledger.openWindow("w2");
    const move = o.m.ledger.windows.moveLandingDraft("w1", "w2", DRAFT);
    await during(o.m, Promise.resolve(move?.accepted));
    await o.m.ledger.disk.flush();
    expect(o.w.startPageIds()).toEqual([]);

    o.endSend();
    await within(o.m, ROUND_MS, o.over);

    expect(o.newBotEverHeld(FIRST)).toBe(false);
    expect(o.w.newBot()?.content).toEqual(composerDoc(TYPED));
    expect(o.m.ledger.disk.getWindowSnapshots().w2.landingDrafts).toMatchObject(
      [{ id: DRAFT, content: composerDoc(FIRST) }],
    );
  });

  it("stops waiting for a draft main retired before this window saw it", async () => {
    const o = await opened({}, composerDoc(TYPED));
    o.m.ledger.hold(o.w.windowId);
    await giveMessageBack(o.m, o.w);
    o.deliverSent();

    o.endSend();
    await within(o.m, ROUND_MS + 10, o.over);

    expect(o.w.newBot()?.content).toEqual(composerDoc(TYPED));
    expect(o.w.startPageIds()).toEqual([]);
  });
});
