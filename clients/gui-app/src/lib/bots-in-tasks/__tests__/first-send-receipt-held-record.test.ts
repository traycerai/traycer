/**
 * First Send claims and recorded receipts wait for the desktop composer
 * record while main holds the preferences open (`durable-drafts.fixture.ts`).
 */
import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it, vi } from "vitest";
import {
  canvasAnnotation,
  launchMain,
  openDraftWindow,
  openDraftWindowLateAttach,
} from "@/lib/persist/__tests__/durable-drafts.fixture";
import { LandingSendsTestMain } from "@/lib/persist/__tests__/landing-sends-test-main";
import { ManualSendsClock } from "@/lib/persist/__tests__/undelivered-sends-test-main";
import {
  type Dispatch,
  THREAD_TARGET,
  USER,
  bodyAddress,
  bodyText,
  created,
  currentGraph,
  doc,
  editBody,
  held,
  opened,
  publication,
  rpcError,
  sendOf,
  signIn,
  stored,
  typed,
} from "./first-send-test-support";

const EMPTY_BODY = { type: "doc", content: [{ type: "paragraph" }] };

const COMPOSER_KEY = "traycer-gui-app:composer-drafts-by-task";

async function launchLateSendWindow() {
  globalThis.indexedDB = new IDBFactory();
  const main = await launchMain();
  main.setSignedIn(USER, `${USER}@test.dev`);
  const ledger = await LandingSendsTestMain.attach(
    main.service,
    main.directory,
    new ManualSendsClock(),
  );
  const late = await openDraftWindowLateAttach(main, "w1", () => undefined);
  const port = await import("@/lib/persist/landing-sends-port");
  port.installDesktopLandingSends(ledger.openWindow("w1").landingSends);
  const renderer = await currentGraph();
  signIn(renderer);
  return { main, late, ledger, renderer };
}

describe("claiming a Send before desktop preferences attach", () => {
  it.each(["attach", "clear before attach"] as const)(
    "keeps the pressed body until %s",
    async (ending) => {
      const { main, late, ledger, renderer } = await launchLateSendWindow();
      try {
        const writes = vi.spyOn(late.bridge, "setItem");
        const draft = await opened(renderer, THREAD_TARGET);
        editBody(renderer, draft, "words at the press");
        const dispatch = vi.fn<Dispatch>(created(draft));
        const sending = sendOf(renderer, draft, dispatch);
        expect((await stored(renderer, draft)).submission).toBeNull();
        expect(dispatch).not.toHaveBeenCalled();
        expect(writes).not.toHaveBeenCalled();

        editBody(renderer, draft, "words at the press plus later typing");
        if (ending === "clear before attach")
          await main.service.clear({ requestId: "clear-before-send-claim" });
        await late.attach();
        await sending;
        await main.flush();

        if (ending === "clear before attach") {
          expect(dispatch).not.toHaveBeenCalled();
          expect(bodyText(renderer, draft)).toEqual(EMPTY_BODY);
        } else {
          expect(dispatch).toHaveBeenCalledTimes(1);
          expect(dispatch.mock.calls[0][0].initialMessage?.content).toEqual(
            doc("words at the press"),
          );
          expect(bodyText(renderer, draft)).toEqual(
            doc("words at the press plus later typing"),
          );
          expect((await stored(renderer, draft)).destination).toBe(
            draft.chatId,
          );
        }
      } finally {
        await ledger.close();
      }
    },
  );

  it("retries the recorded request after a real composer write drains, preserving the replacement row", async () => {
    const { main, late, ledger, renderer } = await launchLateSendWindow();
    const release = Promise.withResolvers<void>();
    try {
      await late.attach();
      const { pendingDesktopPreferenceWrites } =
        await import("@/lib/persist/preference-storage");
      const draft = await typed(renderer, THREAD_TARGET, "first request");
      const first = vi.fn<Dispatch>(() =>
        Promise.reject(rpcError(renderer, "RPC_ERROR")),
      );
      await sendOf(renderer, draft, first);
      const recorded = await stored(renderer, draft);
      if (recorded.submission === null)
        throw new Error("expected the recorded request");
      const request = recorded.submission.request;
      expect(first.mock.calls[0][0]).toEqual(request);
      await pendingDesktopPreferenceWrites(COMPOSER_KEY);

      const address = bodyAddress(draft);
      const initial = renderer.composer.readComposerDraftSnapshot(address);
      if (initial.draftId === null)
        throw new Error("expected a claimed opening");
      const { deleteComposerDraftRow } =
        await import("@/lib/drafts/draft-inventory-actions");
      const removed = deleteComposerDraftRow(
        {
          ...address,
          draftId: initial.draftId,
          ownerHostId: null,
          foreign: false,
        },
        null,
      );
      expect(removed.deleted).toBe(true);
      editBody(renderer, draft, "replacement text");
      await pendingDesktopPreferenceWrites(COMPOSER_KEY);
      const replacement = renderer.composer.readComposerDraftSnapshot(address);
      expect(replacement.draftId).not.toBeNull();
      expect(replacement.draftId).not.toBe(initial.draftId);

      const wrote = Promise.withResolvers<void>();
      const setItem = late.bridge.setItem;
      vi.spyOn(late.bridge, "setItem").mockImplementationOnce(
        async (request) => {
          const result = await setItem(request);
          wrote.resolve();
          await release.promise;
          return result;
        },
      );
      renderer.composer.useComposerDraftStore
        .getState()
        .setSnapshot(
          { epicId: draft.epicId, chatId: "unrelated-composer" },
          doc("unrelated text"),
          null,
        );
      await wrote.promise;
      expect(pendingDesktopPreferenceWrites(COMPOSER_KEY)).toBeDefined();

      const retry = vi.fn<Dispatch>(created(draft));
      const sending = sendOf(renderer, recorded, retry);
      expect((await stored(renderer, draft)).attempt).toBe(recorded.attempt);
      expect(retry).not.toHaveBeenCalled();
      release.resolve();
      await sending;
      await main.flush();

      expect(retry).toHaveBeenCalledTimes(1);
      expect(retry.mock.calls[0][0]).toEqual(request);
      expect(
        renderer.composer.readComposerDraftSnapshot(address),
      ).toMatchObject({
        draftId: replacement.draftId,
        content: doc("replacement text"),
        opening: null,
      });
    } finally {
      release.resolve();
      await ledger.close();
    }
  });
});

describe("a recorded receipt in a window whose composer record is not served yet", () => {
  it.each([
    ["w1", true],
    ["w2", false],
  ] as const)(
    "recovers a competing tombstone after serving composer data in %s",
    async (windowId, sameWindow) => {
      globalThis.indexedDB = new IDBFactory();
      const main = await launchMain();
      main.setSignedIn(USER, `${USER}@test.dev`);
      // The first window has its record. Its Send is out when a competing
      // send's delete tombstones the claimed row, which holds newer words.
      await openDraftWindow(main, "w1");
      const first = await currentGraph();
      signIn(first);
      const draft = await typed(first, THREAD_TARGET, "sent words");
      const address = bodyAddress(draft);
      const claimedId =
        first.composer.readComposerDraftSnapshot(address).draftId;
      if (claimedId === null) throw new Error("the opening has no draft ID");
      const { dispatch, started, answer } = held();
      const sending = sendOf(first, draft, dispatch);
      await started;
      editBody(first, draft, "sent words, then newer words");
      const capture = canvasAnnotation("later-canvas", null);
      first.composer.useComposerDraftStore
        .getState()
        .addBrowserAnnotation(address, capture);
      expect(
        first.composer.applyComposerHostDeleteAtAddress(address, claimedId),
      ).toBe(true);
      await main.flush();
      // The owner signs out before the answer: the receipt is recorded and its
      // settlement is left pending.
      first.auth.useAuthStore.getState().setSignedOut();
      answer({ chatId: draft.chatId, resolution: "created" });
      await sending;
      await main.flush();

      // The next window has not been served its composer record.
      const late = await openDraftWindowLateAttach(
        main,
        windowId,
        () => undefined,
      );
      const next = await currentGraph();
      signIn(next);
      const receipt = await stored(next, draft);
      expect(receipt.pendingBodySettlement).toBeDefined();
      expect(bodyText(next, draft)).toEqual(EMPTY_BODY);
      const settled = publication(
        next,
        draft,
        (published) => published.pendingBodySettlement === undefined,
      );
      const finishing = next.send.finishRecordedReceipt(receipt);

      // Without the readiness gate, finish has already queued its write ahead
      // of this read on the same IndexedDB store.
      expect((await stored(next, draft)).pendingBodySettlement).toBeDefined();
      await late.attach();
      await finishing;
      await settled;

      expect((await stored(next, draft)).pendingBodySettlement).toBeUndefined();
      expect(bodyText(next, draft)).toEqual(
        doc("sent words, then newer words"),
      );
      expect(next.composer.readComposerDraftSnapshot(address)).toMatchObject({
        opening: null,
        browserAnnotations: sameWindow ? [capture] : [],
      });
      expect(dispatch).toHaveBeenCalledTimes(1);
    },
  );
});
