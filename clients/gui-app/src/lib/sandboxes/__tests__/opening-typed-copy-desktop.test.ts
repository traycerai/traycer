/**
 * The draft that keeps the text typed during a start, on desktop: the window's
 * real drivers over main's real drafts.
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
  onCleanUp,
  openWindow,
  paragraphs,
} from "./take-returned-draft.fixture";

const COPY_WAIT_MS = 300;
const EMPTY_BOX: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph" }],
};

afterEach(async () => {
  vi.useRealTimers();
  await cleanUp();
});

/** The held send's window with the driver of the copies, `TYPED` in its box. */
async function typing(overrides: Partial<PendingSandboxSend>) {
  const o = await opened(overrides, composerDoc(TYPED));
  const { followTypedCopies } =
    await import("@/lib/sandboxes/opening-typed-copy");
  onCleanUp(followTypedCopies());
  return o;
}

it.each([{ way: "the wait is over" }, { way: "the app quits before that" }])(
  "typed text is in the Drafts of the window after a reload once $way",
  async ({ way }) => {
    const o = await typing({});
    if (way === "the wait is over") {
      vi.advanceTimersByTime(COPY_WAIT_MS);
      // Main has not answered yet.
      expect(o.openings.openingsWithTypedText()).toHaveLength(1);
      await within(
        o.m,
        ROUND_MS,
        () => o.openings.openingsWithTypedText().length === 0,
      );
    } else {
      const { saveBeforeQuit } = await import("@/lib/windows/window-going");
      saveBeforeQuit();
      // As the quit does next.
      await during(o.m, o.landing.flushLandingDraftProjection());
    }
    vi.useRealTimers();
    o.m.ledger.closeWindow(o.w.windowId);

    const reloaded = await openWindow(o.m, o.w.windowId);

    expect(reloaded.startPageDrafts()).toMatchObject([
      { id: TYPED_DRAFT, content: composerDoc(TYPED), closed: true },
    ]);
  },
);

describe("a message given back while the typed text has its own draft", () => {
  it.each([
    {
      box: "still has the text",
      last: composerDoc(TYPED),
      together: paragraphs(FIRST, TYPED),
    },
    {
      box: "was emptied just before",
      last: EMPTY_BOX,
      together: composerDoc(FIRST),
    },
  ])(
    "takes it along to the New bot box, and that draft goes, when the box $box",
    async ({ last, together }) => {
      const o = await typing({});
      await pass(o.m, COPY_WAIT_MS + 10);
      expect(o.w.startPageIds()).toEqual([TYPED_DRAFT]);
      await giveMessageBack(o.m, o.w);
      o.openings.holdOpeningText(CHAT_ID, last);

      o.endSend();
      await within(o.m, ROUND_MS, o.over);

      expect(o.w.newBot()?.content).toEqual(together);
      await within(o.m, ROUND_MS, () => o.w.startPageIds().length === 0);
    },
  );

  it.each([
    {
      box: "still has the text",
      last: composerDoc(TYPED),
      together: paragraphs(FIRST, TYPED),
    },
    {
      box: "was emptied just before",
      last: EMPTY_BOX,
      together: composerDoc(FIRST),
    },
  ])(
    "takes it along to the message's Start-page draft, and its own goes, when the box $box",
    async ({ last, together }) => {
      const o = await typing({ epicConfirmed: false });
      await pass(o.m, COPY_WAIT_MS + 10);
      await giveMessageBack(o.m, o.w);
      expect([...o.w.startPageIds()].sort()).toEqual(
        [DRAFT, TYPED_DRAFT].sort(),
      );
      o.openings.holdOpeningText(CHAT_ID, last);

      o.endSend();
      await within(o.m, ROUND_MS, () => o.w.startPageIds().length === 1);

      expect(o.record()).toBeNull();
      expect(o.startPageDraft(DRAFT)?.content).toEqual(together);
    },
  );

  it("takes it along once, though the text got its own draft only while the message was on its way", async () => {
    const o = await typing({});
    o.endSend();
    await pass(o.m, COPY_WAIT_MS + 10);
    expect(o.record()?.ended).toBe("returning");
    expect(o.w.startPageIds()).toEqual([TYPED_DRAFT]);

    await giveMessageBack(o.m, o.w);
    await within(o.m, ROUND_MS, o.over);
    await pass(o.m, 1_000);

    expect(o.w.newBot()?.content).toEqual(paragraphs(FIRST, TYPED));
    expect(o.w.startPageIds()).toEqual([]);
  });

  it("leaves it in its own draft when the message's Start-page draft is being sent again", async () => {
    const o = await typing({ epicConfirmed: false });
    await giveMessageBack(o.m, o.w);
    o.w.beginWorkInStartPage();
    // With its tab closed the ending looks for the message's draft only once.
    const { useEpicCanvasStore } = await import("@/stores/epics/canvas/store");
    useEpicCanvasStore.setState({ tabsById: {} });

    o.endSend();
    await within(o.m, ROUND_MS + 1_000, () => o.record() === null);

    expect(o.startPageDraft(DRAFT)?.content).toEqual(composerDoc(FIRST));
    expect(o.startPageDraft(TYPED_DRAFT)).toMatchObject({
      content: composerDoc(TYPED),
      closed: true,
    });
    expect(o.w.startPageIds()).toHaveLength(2);
  });

  it("writes a fresh draft when the saved copy was deleted and the message's Start-page draft is being sent again", async () => {
    const o = await typing({ epicConfirmed: false });
    await pass(o.m, COPY_WAIT_MS + 10);
    expect(o.w.startPageIds()).toEqual([TYPED_DRAFT]);
    o.landing.useLandingDraftStore.getState().deleteDraft(TYPED_DRAFT);
    await o.m.main.flush();
    expect(o.w.startPageIds()).toEqual([]);

    await giveMessageBack(o.m, o.w);
    o.w.beginWorkInStartPage();
    const { useEpicCanvasStore } = await import("@/stores/epics/canvas/store");
    useEpicCanvasStore.setState({ tabsById: {} });

    o.endSend();
    await within(o.m, ROUND_MS + 1_000, () => o.record() === null);

    expect(o.startPageDraft(DRAFT)?.content).toEqual(composerDoc(FIRST));
    const fresh = o.w.startPageDrafts().filter((draft) => draft.id !== DRAFT);
    expect(fresh).toMatchObject([
      { content: composerDoc(TYPED), closed: true },
    ]);
    expect(fresh[0]?.id).not.toBe(TYPED_DRAFT);
  });
});
