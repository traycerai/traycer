import { expect, it, vi } from "vitest";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  address,
  target,
  createMirroredDraftDeliveryHarness,
  dispatchCaptured,
} from "./mirrored-draft-delivery-test-support";
import {
  annotationRecord,
  confirmTaskMessage,
} from "./chat-draft-send-recovery.fixture";

// Load the session modules during collection. Each window still gets fresh stores.
await import("@/stores/chats/__tests__/chat-session-test-support");
const harness = createMirroredDraftDeliveryHarness();

it("keeps the annotation crop on the wire and the original editable document after reload", async () => {
  const { main, ledger } = await harness.startMain();
  harness.alignRendererLaunchTime(ledger.clock);
  const renderer = await harness.openRenderer(main, ledger, "w1");
  renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, MESSAGE_CONTENT, null);
  renderer.composer.recordComposerAuthoredEdit(address);
  const annotation = annotationRecord("a".repeat(64));
  const crop = {
    type: "imageAttachment",
    attrs: {
      id: "crop",
      fileName: "crop.png",
      mimeType: "image/png",
      size: 3,
      b64content: "AQID",
    },
  };
  const content = sendable({
    type: "doc",
    content: [
      ...(MESSAGE_CONTENT.content ?? []),
      { type: "paragraph", content: [crop] },
    ],
  });
  renderer.session.handle.store.getState().sendMessage({
    sender: { type: "user", userId: target.accountId },
    content,
    settings: PICKED_SETTINGS,
    attachments: [annotation],
    deliveryPolicy: "after_turn",
    restore: {
      content: MESSAGE_CONTENT,
      browserAnnotations: [annotation],
      ...renderer.mirror.captureComposerDraftDeliveries(address, target.hostId),
    },
  });
  const wire = renderer.session.sent.find((f) => f.kind === "send");
  if (!wire) throw new Error("Expected the original message to go out");
  expect(wire.content).toEqual(content);
  ledger.loseRenderer("w1");
  const next = await harness.openRenderer(main, ledger, "w1");
  const pending =
    next.session.handle.store.getState().pendingActions[wire.clientActionId];
  expect(pending.restore?.content).toEqual(MESSAGE_CONTENT);
  expect(pending.wireContent).toEqual(wire.content);
  expect(pending.restore?.browserAnnotations).toEqual([annotation]);
  expect(pending.settings).toEqual(wire.settings);
  expect(pending.deliveryPolicy).toEqual(wire.deliveryPolicy);
  expect(next.session.sent.filter((f) => f.kind === "send")).toHaveLength(0);
  const retried = await next.session.handle.store
    .getState()
    .recoverUnsentMessage(wire.messageId, {
      kind: "retry",
      prepare: (dispatch, offer) => dispatch(sendable(offer.content)),
    });
  expect(retried).toBe(true);
  expect(next.session.sent.filter((f) => f.kind === "send")).toMatchObject([
    wire,
  ]);
});

it("shows a send held in memory in an already open sibling until the host confirms it", async () => {
  const { main, ledger } = await harness.startMain();
  harness.alignRendererLaunchTime(ledger.clock);
  const first = await harness.openRenderer(main, ledger, "w1");
  const other = await harness.openRenderer(main, ledger, "w2");
  first.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, MESSAGE_CONTENT, null);
  first.composer.recordComposerAuthoredEdit(address);
  await main.flush();
  ledger.fs.refusesSave = () => true;
  const messageId = dispatchCaptured(first);
  const sent = first.session.sent.find((frame) => frame.kind === "send");
  if (!sent) throw new Error("Expected Send to proceed with a full disk");
  const state = other.session.handle.store.getState;
  expect(state().pendingUserMessages).toHaveLength(0);
  ledger.loseRenderer("w1");
  await vi.waitFor(() =>
    expect(state().unconfirmedSendActionIds.has(sent.clientActionId)).toBe(
      true,
    ),
  );
  expect(state().pendingUserMessages.map((row) => row.messageId)).toEqual([
    messageId,
  ]);
  ledger.fs.refusesSave = () => false;
  ledger.store.flushHeldChatSends();
  await main.flush();
  expect(state().pendingUserMessages.map((row) => row.messageId)).toEqual([
    messageId,
  ]);
  expect(
    other.session.sent.filter((frame) => frame.kind === "send"),
  ).toHaveLength(0);
  confirmTaskMessage(other, messageId);
  await vi.waitFor(() =>
    expect(other.port.readDesktopChatDraftTakes(target.accountId)).toEqual([]),
  );
});
