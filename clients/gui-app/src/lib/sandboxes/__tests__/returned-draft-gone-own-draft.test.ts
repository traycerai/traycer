/**
 * Typed text that gets a Start-page draft of its own, because the returned
 * message is gone and its task cannot take the text.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { composerDoc } from "@/lib/persist/__tests__/mirrored-draft-delivery-test-support";
import type { PendingSandboxSend } from "@/stores/sandboxes/pending-sandbox-send-store";
import {
  CHAT_ID,
  ROUND_MS,
  TYPED,
  TYPED_DRAFT,
  deleteReturned,
  giveMessageBack,
  opened,
  pass,
  within,
} from "./returned-draft-gone.fixture";
import { SEND, cleanUp } from "./take-returned-draft.fixture";

describe.each([
  "its task was never confirmed",
  "its task was deleted",
] as const)("when the message goes to the Start page because %s", (why) => {
  afterEach(async () => {
    vi.useRealTimers();
    await cleanUp();
  });

  it.each([
    { typed: composerDoc(TYPED), left: [TYPED_DRAFT] },
    { typed: null, left: [] },
  ])(
    "keeps the typed text in one Start-page draft of its own once the message's draft is deleted: $left",
    async ({ typed, left }) => {
      const o = await opened(
        { epicConfirmed: why !== "its task was never confirmed" },
        typed,
      );
      const noteLoss = (): void => {
        if (why === "its task was deleted")
          o.openings.noteOpeningLeavesTask(SEND, "task-deleted");
      };
      noteLoss();
      await giveMessageBack(o.m, o.w);
      await deleteReturned(o);

      o.endSend();
      await within(o.m, ROUND_MS, () => o.record() === null);
      // The same ending a second time.
      o.recordOpening();
      noteLoss();
      o.ending.endOpeningSend(CHAT_ID, o.send);
      await within(o.m, ROUND_MS, () => o.record() === null);

      expect(o.w.startPageIds()).toEqual(left);
      if (typed !== null)
        expect(o.startPageDraft(TYPED_DRAFT)).toMatchObject({
          content: typed,
          closed: true,
        });
      expect(o.w.newBot()).toBeUndefined();
    },
  );
});

describe("typed text whose own Start-page draft main refuses", () => {
  afterEach(async () => {
    vi.useRealTimers();
    await cleanUp();
  });

  /** The start ended, and main refused the typed text's draft once. */
  async function refusedInstall(
    overrides: Partial<PendingSandboxSend>,
    newBot: JsonContent | null,
  ) {
    const o = await opened(overrides, composerDoc(TYPED));
    if (newBot !== null) o.w.typeInNewBot(newBot);
    await giveMessageBack(o.m, o.w);
    await deleteReturned(o);
    const tries = o.countTypedInstalls();
    const readLedger = o.loseLedger();
    o.endSend();
    await pass(o.m, 3 * ROUND_MS);

    expect(o.record()).toMatchObject({
      ended: "returning",
      typed: composerDoc(TYPED),
    });
    // Nothing was announced, so nothing was tried again.
    expect(tries.count).toBe(1);
    expect(o.w.startPageIds()).toEqual([]);
    return { o, tries, readLedger };
  }

  it.each([
    {
      why: "its task was never confirmed",
      overrides: { epicConfirmed: false },
      newBot: null,
      ended: null,
    },
    {
      why: "the New bot box holds other text",
      overrides: {},
      newBot: composerDoc("mine"),
      ended: { ended: { mount: 1 } },
    },
  ])(
    "keeps it until main reads its ledger again: $why",
    async ({ overrides, newBot, ended }) => {
      const { o, tries, readLedger } = await refusedInstall(overrides, newBot);

      readLedger();
      await within(o.m, ROUND_MS, o.over);

      if (ended === null) expect(o.record()).toBeNull();
      else expect(o.record()).toMatchObject(ended);
      expect(tries.count).toBe(2);
      expect(o.w.startPageIds()).toEqual([TYPED_DRAFT]);
      expect(o.startPageDraft(TYPED_DRAFT)).toMatchObject({
        content: composerDoc(TYPED),
        closed: true,
      });
      expect(o.w.newBot()?.content ?? null).toEqual(newBot);
    },
  );

  it.each(["another account signs in", "the openings are cleared"] as const)(
    "writes nothing once %s during the wait",
    async (end) => {
      const { o, tries, readLedger } = await refusedInstall(
        { epicConfirmed: false },
        null,
      );

      if (end === "another account signs in") o.w.signInAs("user-b");
      else o.openings.clearOpeningSends();
      expect(o.record()).toBeNull();
      readLedger();
      await pass(o.m, 2 * ROUND_MS);

      expect(tries.count).toBe(1);
      expect(o.w.startPageIds()).toEqual([]);
    },
  );
});
