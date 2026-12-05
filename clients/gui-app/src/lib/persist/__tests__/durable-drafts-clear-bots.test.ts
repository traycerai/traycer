import {
  ACCOUNT_A,
  BOT,
  ANCHOR,
  ADDRESS,
  doc,
  type DraftWindow,
  launchMain,
  openDraftWindow,
  openDraftWindowWithImages,
  relaunchAfterChromiumLoss,
  readAccountBoxes,
  typeInBoxAt,
  ANSWER,
  typedBeforeALateClear,
} from "./durable-drafts.fixture";
import "fake-indexeddb/auto";
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { BOT_BOX_DRAFTS_ROUTE_KEY } from "@traycer-clients/shared/bot-box-draft-operations";
import { realDraftImagesMain } from "@/lib/composer/__tests__/real-draft-images-main";

describe("Clear local app state", () => {
  it("empties every window's new-agent drafts, and a window's next edit brings none back", async () => {
    const main = await launchMain();
    const sibling = await openDraftWindow(main, "w2");
    const store = sibling.newConversations.useNewConversationModalStore;
    store.getState().setContent("epic-1", doc("before"));
    store.getState().setContent("epic-2", doc("other before"));
    await main.flush();

    await main.service.clear({ requestId: "clear" });
    expect(store.getState().draftPatchesByEpicId).toEqual({});
    store.getState().setContent("epic-1", doc("after"));
    await main.flush();

    const next = await relaunchAfterChromiumLoss(main, "w1");
    const patches =
      next.window.newConversations.useNewConversationModalStore.getState()
        .draftPatchesByEpicId;
    expect(Object.keys(patches)).toEqual(["epic-1"]);
    expect(patches["epic-1"]?.content).toEqual(doc("after"));
  });

  it("empties every window's interview drafts, and a window's next answer brings none back", async () => {
    const main = await launchMain();
    const sibling = await openDraftWindow(main, "w2");
    const interviews = sibling.interviews;
    interviews.useInterviewDraftStore
      .getState()
      .saveDraft(ADDRESS, "block-1", { pageIndex: 1, answers: [ANSWER] });
    await main.flush();

    await main.service.clear({ requestId: "clear" });
    expect(interviews.readInterviewDraftSnapshot(ADDRESS, "block-1")).toBe(
      null,
    );
    interviews.useInterviewDraftStore
      .getState()
      .saveDraft(ADDRESS, "block-2", { pageIndex: 0, answers: [ANSWER] });
    await main.flush();

    const next = await relaunchAfterChromiumLoss(main, "w1");
    expect(
      next.window.interviews.readInterviewDraftSnapshot(ADDRESS, "block-1"),
    ).toBe(null);
    expect(
      next.window.interviews.readInterviewDraftSnapshot(ADDRESS, "block-2")
        ?.answers,
    ).toEqual([ANSWER]);
  });

  it("empties every window's card answers, offered sends, moves and box notices", async () => {
    const main = await launchMain();
    const sibling = await openDraftWindow(main, "w2");
    await readAccountBoxes(sibling, ACCOUNT_A);
    const bots = sibling.bots.useBotDraftsStore.getState();
    const answer = {
      chosen: [],
      typed: "card answer",
      sent: null,
      unsureSince: null,
      heldForSettlement: null,
    };
    for (const card of ["card-1", "card-2", "card-3"])
      bots.setAnswer(BOT, card, answer);
    const move = () => ({ block: "moved answer", notice: "moved" });
    // One move the box takes into its draft, one still waiting for a box.
    bots.moveAnswers(BOT, ANCHOR, ["card-1"], move);
    bots.moveAnswers(BOT, "anchor-2", ["card-2"], move);
    const taken =
      sibling.bots.useBotDraftsStore.getState().boxCarries[BOT]?.[ANCHOR];
    bots.typeThreadBox(BOT, ANCHOR, {
      text: "holds a move",
      content: null,
      held: (taken ?? []).map(({ id }) => id),
    });
    bots.offerUnsent(BOT, ANCHOR, {
      text: "failed send",
      wire: "failed send",
      supersedes: null,
      content: doc("failed send"),
      held: [],
      replyTo: null,
    });
    // A send that fails after the clear offers back with what it had then.
    const { result: actions } = renderHook(() =>
      sibling.bots.useBotDraftActions(),
    );
    const beforeClear = actions.current;
    const before = sibling.bots.useBotDraftsStore.getState();
    expect([
      before.answers,
      before.unsentBoxes,
      before.boxCarries,
      before.draftMoves,
      before.boxNotices,
    ]).not.toContainEqual({});

    await main.service.clear({ requestId: "clear" });
    beforeClear.offerUnsent(BOT, ANCHOR, {
      text: "failed send",
      wire: "failed send",
      supersedes: null,
      content: doc("failed send"),
      held: [],
      replyTo: null,
    });
    const after = sibling.bots.useBotDraftsStore.getState();
    expect({
      answers: after.answers,
      threadBoxes: after.threadBoxes,
      unsentBoxes: after.unsentBoxes,
      boxCarries: after.boxCarries,
      draftMoves: after.draftMoves,
      boxNotices: after.boxNotices,
    }).toEqual({
      answers: {},
      threadBoxes: {},
      unsentBoxes: {},
      boxCarries: {},
      draftMoves: {},
      boxNotices: {},
    });
  });

  it("stores again an image a bot box held before the clear, pasted again with the same bytes into the box still open", async () => {
    const pasted = new TextEncoder().encode("pasted into the bot box");
    const b64content = btoa(String.fromCharCode(...pasted));
    const hash = Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", pasted)),
      (byte) => byte.toString(16).padStart(2, "0"),
    ).join("");
    const inline = (text: string): JsonContent => ({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text },
            { type: "imageAttachment", attrs: { b64content } },
          ],
        },
      ],
    });
    const typeInline = async (
      draftWindow: DraftWindow,
      text: string,
    ): Promise<void> => {
      draftWindow.bots.useBotDraftsStore
        .getState()
        .typeThreadBox(BOT, ANCHOR, { text, content: inline(text), held: [] });
      await vi.advanceTimersByTimeAsync(
        draftWindow.storage.BOT_BOX_DRAFT_WRITE_DEBOUNCE_MS,
      );
    };
    const main = await launchMain();
    const images = await realDraftImagesMain(main.directory, main.service);
    const open = await openDraftWindowWithImages(main, "w2", images);
    await readAccountBoxes(open, ACCOUNT_A);
    await typeInline(open, "before the clear");
    await vi.waitFor(async () => {
      expect((await images.store.get(hash)).bytes).not.toBeNull();
    });

    // Another window's Clear: this one only hears of it.
    await main.service.clear({ requestId: "clear" });
    await images.store.clearCompleted();
    expect((await images.store.get(hash)).bytes).toBeNull();
    await typeInline(open, "after the clear");
    const recordPath = join(main.directory, "bot-box-drafts-by-account.json");
    await vi.waitFor(async () => {
      await main.flush();
      const persisted = await readFile(recordPath, "utf8");
      expect(persisted).toContain(hash);
      expect(persisted).toContain("after the clear");
    });
    images.store.dispose();

    await main.quit();
    window.localStorage.clear();
    const next = await launchMain();
    const reopened = await realDraftImagesMain(next.directory, next.service);
    const record = await readFile(
      join(next.directory, "bot-box-drafts-by-account.json"),
      "utf8",
    );
    expect(record).toContain(hash);
    expect(record).toContain("after the clear");
    expect((await reopened.store.get(hash)).bytes).toEqual(Buffer.from(pasted));
    const shown = await openDraftWindowWithImages(next, "w1", reopened);
    await readAccountBoxes(shown, ACCOUNT_A);
    await vi.waitFor(() => {
      expect(shown.bots.useBotDraftsStore.getState().boxesReading).toEqual({});
    });
    expect(
      shown.bots.useBotDraftsStore.getState().threadBoxes[BOT]?.[ANCHOR]
        ?.content,
    ).toEqual(inline("after the clear"));
    reopened.store.dispose();
  });

  it("refuses a queued bot draft from before the clear when the notice arrives after a newer record", async () => {
    const { main, writer } = await typedBeforeALateClear(false, "waiting");
    await vi.advanceTimersByTimeAsync(
      writer.storage.BOT_BOX_DRAFT_WRITE_DEBOUNCE_MS,
    );
    await main.flush();

    const reopened = await relaunchAfterChromiumLoss(
      main,
      "late-clear-reopened",
    );
    const boxes = await readAccountBoxes(reopened.window, ACCOUNT_A);
    expect(boxes[BOT]?.after?.text).toBe("after Clear");
    expect(boxes[BOT]?.[ANCHOR]).toBeUndefined();
  });

  it("main refuses a bot storage timer carrying the revision it queued under", async () => {
    const main = await launchMain();
    vi.resetModules();
    const { preferenceStorage, openDesktopPreferences } =
      await import("@/lib/persist/preference-storage");
    await openDesktopPreferences(main.bridge);
    const storage = await import("@/lib/bots/bot-box-draft-storage");
    const before = preferenceStorage.editClearRevision();
    const name = `traycer-gui-app:bot-box-drafts:${ACCOUNT_A}`;
    const persist = storage.createBotBoxDraftStorage({
      textRead: () => undefined,
      boxRead: () => false,
    });
    storage.botBoxDraftsRead({
      name,
      version: 1,
      threadBoxes: {},
      changedDuringRead: false,
    });
    persist.setItem(name, {
      version: 1,
      state: {
        threadBoxes: {
          [BOT]: {
            [ANCHOR]: {
              text: "queued before Clear",
              content: null,
              seedId: 0,
              replyTo: null,
            },
          },
        },
      },
    });
    const setItem = vi.spyOn(main.bridge, "setItem");

    const { revision } = await main.service.clear({
      requestId: "clear-adapter-timer",
    });
    expect(preferenceStorage.editClearRevision()).toBe(revision);
    expect(revision).toBeGreaterThan(before);
    await vi.advanceTimersByTimeAsync(storage.BOT_BOX_DRAFT_WRITE_DEBOUNCE_MS);
    const request = setItem.mock.calls.find(
      ([request]) => request.id.key === BOT_BOX_DRAFTS_ROUTE_KEY,
    );
    await main.flush();

    const reopened = await relaunchAfterChromiumLoss(
      main,
      "after-adapter-timer",
    );
    const boxes = await readAccountBoxes(reopened.window, ACCOUNT_A);
    expect(boxes[BOT]?.[ANCHOR]).toBeUndefined();
    expect(request?.[0].clearRevision).toBe(before);
  });

  it.each(["refused-before-notice", "refused-after-notice"] as const)(
    "reads back only the post-Clear bot drafts when main's refusal of a stale timer is %s",
    async (timer) => {
      const { writer } = await typedBeforeALateClear(false, timer);
      const store = writer.bots.useBotDraftsStore;
      await vi.waitFor(() => {
        expect(store.getState().threadBoxes[BOT]?.after?.text).toBe(
          "after Clear",
        );
        expect(store.getState().threadBoxes[BOT]?.[ANCHOR]).toBeUndefined();
      });
    },
  );

  it("keeps showing the post-Clear bot box already hydrated before the Clear notice", async () => {
    const { writer } = await typedBeforeALateClear(true, "waiting");
    const store = writer.bots.useBotDraftsStore;
    await vi.waitFor(() => {
      expect(store.getState().threadBoxes[BOT]?.[ANCHOR]).toBeUndefined();
      expect(store.getState().threadBoxes[BOT]?.after?.text).toBe(
        "after Clear",
      );
    });
  });

  it("empties a window's bot boxes on a late clear notice, though a newer record reached it first", async () => {
    const { writer } = await typedBeforeALateClear(false, "waiting");

    expect(
      writer.bots.useBotDraftsStore.getState().threadBoxes[BOT]?.[ANCHOR],
    ).toBeUndefined();
  });

  it("empties every window's bot boxes, and a window's next keystroke brings none back", async () => {
    const main = await launchMain();
    const sibling = await openDraftWindow(main, "w2");
    await readAccountBoxes(sibling, ACCOUNT_A);
    await typeInBoxAt(sibling, ANCHOR, "sibling box");
    await typeInBoxAt(sibling, "anchor-2", "sibling's other box");
    await main.flush();

    await main.service.clear({ requestId: "clear" });
    expect(sibling.bots.useBotDraftsStore.getState().threadBoxes).toEqual({});
    await typeInBoxAt(sibling, ANCHOR, "typed after the clear");
    await main.flush();

    const next = await relaunchAfterChromiumLoss(main, "w1");
    const boxes = await readAccountBoxes(next.window, ACCOUNT_A);
    expect(Object.keys(boxes[BOT] ?? {})).toEqual([ANCHOR]);
    expect(boxes[BOT]?.[ANCHOR]?.text).toBe("typed after the clear");
  });
});
