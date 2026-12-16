import { expect, it, vi } from "vitest";
import { HELD_LANDING_SEND_DEADLINE_MS } from "@traycer-clients/shared/landing-send-operations";
import { MESSAGE_CONTENT } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  harness,
  mirroredDraft,
  windowedProofSnapshot,
  unrelatedTailMessage,
  cleanup,
} from "./mirrored-draft-delivery.fixture";
import {
  address,
  base,
  dispatchCaptured,
  target,
} from "./mirrored-draft-delivery-test-support";

/**
 * Two live windows on one main: the window that dispatched a send closes while
 * the other stays open. Nothing in the closed document can settle the take, so
 * the open window recovers it from the custody revision main publishes, after
 * the grace the host is owed, with no new snapshot.
 */
it("recovers a closed sibling's take in the window still open, after the grace and without a new snapshot", async () => {
  const { main, ledger, renderer } = await harness.start();
  await renderer.mirror.applyIncomingDraftDocument(
    mirroredDraft({
      draftId: "sibling-send",
      kind: "chat-composer",
      chatId: address.chatId,
      content: MESSAGE_CONTENT,
    }),
  );
  await main.flush();
  const survivor = await harness.openRenderer(main, ledger, "w2");
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  cleanup.push(() => vi.useRealTimers());
  vi.setSystemTime(ledger.clock.now());
  const { store } = survivor.session.handle;
  store.getState().bindComposerRestoreTarget(() => address);
  const callbacks = survivor.session.callbacks();
  callbacks.onConnectionStatus("open", null, null, null);
  callbacks.onWindowedSnapshot(
    windowedProofSnapshot({
      rowCount: 1,
      tailFromOrdinal: 0,
      tailMessages: [unrelatedTailMessage],
      queue: { status: "idle", items: [] },
    }),
  );
  callbacks.onSkeletonChunk({
    ...base,
    kind: "skeletonChunk",
    chunk: {
      epoch: 1,
      fromOrdinal: 0,
      isFinal: true,
      entries: [
        {
          rowId: unrelatedTailMessage.messageId,
          createdAt: unrelatedTailMessage.timestamp,
          role: "user",
          byteLength: 64,
          bodyDigest: "1",
        },
      ],
    },
  });
  const messageId = dispatchCaptured(renderer);
  await main.flush();
  expect(
    survivor.port.readDesktopChatDraftTakes(target.accountId),
  ).toMatchObject([{ messageId, resumed: false }]);

  ledger.closeWindow("w1");
  await main.flush();
  expect(
    survivor.port.readDesktopChatDraftTakes(target.accountId),
  ).toMatchObject([{ messageId, resumed: true }]);
  expect(
    survivor.composer.readComposerDraftSnapshot(address).content,
  ).not.toEqual(MESSAGE_CONTENT);

  ledger.clock.advance(HELD_LANDING_SEND_DEADLINE_MS + 1_000);
  await vi.advanceTimersByTimeAsync(HELD_LANDING_SEND_DEADLINE_MS + 1_000);
  await main.flush();

  expect(survivor.composer.readComposerDraftSnapshot(address).content).toEqual(
    MESSAGE_CONTENT,
  );
  expect(store.getState().errorNotices).toMatchObject([
    { code: "SEND_RESTORED" },
  ]);
});
