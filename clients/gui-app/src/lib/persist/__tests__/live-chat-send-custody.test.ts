import { expect, it } from "vitest";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  address,
  target,
  createMirroredDraftDeliveryHarness,
} from "./mirrored-draft-delivery-test-support";
import { annotationRecord } from "./chat-draft-send-recovery.fixture";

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
});
