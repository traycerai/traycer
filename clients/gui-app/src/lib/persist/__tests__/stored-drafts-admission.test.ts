import { expect, it, vi } from "vitest";
import { MESSAGE_CONTENT } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  address,
  createMirroredDraftDeliveryHarness,
  dispatchCaptured,
  target,
} from "./mirrored-draft-delivery-test-support";

const harness = createMirroredDraftDeliveryHarness();

async function startWithDraft() {
  const opened = await harness.start();
  opened.renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, MESSAGE_CONTENT, null);
  const { draftId } =
    opened.renderer.composer.readComposerDraftSnapshot(address);
  if (draftId === null) throw new Error("expected a draft ID");
  await opened.main.flush();
  return { ...opened, draftId };
}

it("notes a live row as served on every serve, including a serve of a row main has already read", async () => {
  const { main, ledger, draftId } = await startWithDraft();
  const noted = vi.spyOn(ledger.store, "noteServedMirroredDraft");

  await harness.openRenderer(main, ledger, "w2");
  const afterFirst = noted.mock.calls.filter(([id]) => id === draftId).length;
  await harness.openRenderer(main, ledger, "w3");
  const afterSecond = noted.mock.calls.filter(([id]) => id === draftId).length;

  expect(afterFirst).toBeGreaterThan(0);
  expect(afterSecond).toBeGreaterThan(afterFirst);
});

it("drops a row from the next serve once its draft is retired after main served it", async () => {
  const { main, ledger, draftId } = await startWithDraft();
  const served = await harness.openRenderer(main, ledger, "w2");
  expect(served.composer.readComposerDraftSnapshot(address).draftId).toBe(
    draftId,
  );

  ledger.openWindow("finisher").landingSends.call({
    kind: "retire-draft",
    draftId,
    clearRevision: 0,
    deleteTarget: target,
    hostDeleted: false,
    hostDelivered: true,
  });
  expect(ledger.store.retiredState(draftId)).toBe("retired");
  await main.flush();
  const reopened = await harness.openRenderer(main, ledger, "w3");

  expect(
    reopened.composer.readComposerDraftSnapshot(address).draftId,
  ).toBeNull();
});

it("retires a draft taken by a chat send as soon as the send is tracked, though admission was asked of it before", async () => {
  const { ledger, renderer, draftId } = await startWithDraft();
  expect(ledger.store.retiredState(draftId)).toBe("live");

  dispatchCaptured(renderer);

  expect(ledger.store.retiredState(draftId)).toBe("retired");
});
