import { expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import {
  CHECKED_DRAFT_MANIFEST,
  checkedComputerDrafts,
  mirrorComputer,
} from "@/lib/drafts/__tests__/listing-draft-host";
import { confirmTaskMessage } from "./chat-draft-send-recovery.fixture";
import {
  address,
  createMirroredDraftDeliveryHarness,
  holdComposerProjections,
  target,
  type Renderer,
} from "./mirrored-draft-delivery-test-support";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";

const harness = createMirroredDraftDeliveryHarness();

function lines(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function textOf(window: Renderer): string {
  return (
    window.composer.readComposerDraftSnapshot(address).content.content?.[0]
      ?.content?.[0]?.text ?? ""
  );
}

function typeInWindow(window: Renderer, text: string): void {
  window.composer.useComposerDraftStore
    .getState()
    .setSnapshot(address, lines(text), null);
  window.composer.recordComposerAuthoredEdit(address);
}

it("refuses a stale draft id and keeps the newer unsent draft across windows", async () => {
  installFreshIndexedDb();
  const { main, ledger, renderer: one } = await harness.start();
  const computer = checkedComputerDrafts(target.hostId, target.accountId);
  const attach = async (window: Renderer) => {
    const { recordNegotiatedHostManifest } =
      await import("@traycer-clients/shared/host-transport/negotiated-manifest-registry");
    recordNegotiatedHostManifest(target.hostId, CHECKED_DRAFT_MANIFEST);
    const mirror = mirrorComputer(window.mirror, computer);
    await mirror.listed;
    window.mirror.bindComposerDraftHost(address, target.hostId);
    return mirror;
  };
  const first = await attach(one);
  typeInWindow(one, "d01");
  await main.flush();
  await first.session.flush(null);
  await main.flush();
  const projections = holdComposerProjections(main, "w2");
  const two = await harness.openRenderer(main, ledger, "w2");
  const second = await attach(two);
  const oldDraftId = two.composer.readComposerDraftSnapshot(address).draftId;
  projections.hold();

  const firstContent = one.composer.readComposerDraftSnapshot(address).content;
  const firstDeliveries = one.mirror.captureComposerDraftDeliveries(
    address,
    target.hostId,
  );
  const accepted = one.session.handle.store.getState().sendMessage({
    content: sendable(firstContent),
    sender: { type: "user", userId: target.accountId },
    settings: PICKED_SETTINGS,
    attachments: [],
    deliveryPolicy: "auto",
    restore: {
      content: firstContent,
      browserAnnotations: [],
      ...firstDeliveries,
    },
  });
  if (accepted === null) throw new Error("expected the first send");
  one.composer.detachComposerDraftAfterDispatch(address);
  confirmTaskMessage(one, accepted.messageId);
  for (const delivery of firstDeliveries.draftDeliveries ?? []) {
    await one.mirror.deleteDeliveredLandingDraft(
      delivery.target,
      delivery.draftId,
      null,
    );
  }
  await main.flush();

  typeInWindow(one, "d02");
  await main.flush();
  const freshDraftId = one.composer.readComposerDraftSnapshot(address).draftId;
  expect(freshDraftId).not.toBe(oldDraftId);
  expect(textOf(one)).toBe("d02");
  expect(textOf(two)).toBe("d01");

  const staleContent = two.composer.readComposerDraftSnapshot(address).content;
  const staleDeliveries = two.mirror.captureComposerDraftDeliveries(
    address,
    target.hostId,
  );
  const refused = two.session.handle.store.getState().sendMessage({
    content: sendable(staleContent),
    sender: { type: "user", userId: target.accountId },
    settings: PICKED_SETTINGS,
    attachments: [],
    deliveryPolicy: "auto",
    restore: {
      content: staleContent,
      browserAnnotations: [],
      ...staleDeliveries,
    },
  });
  expect(refused).toBeNull();
  projections.release();
  await main.flush();

  expect(one.composer.readComposerDraftSnapshot(address).draftId).toBe(
    freshDraftId,
  );
  expect(two.composer.readComposerDraftSnapshot(address).draftId).toBe(
    freshDraftId,
  );
  expect(textOf(one)).toBe("d02");
  expect(textOf(two)).toBe("d02");

  await first.session.flush(null);
  await second.session.flush(null);
  await main.flush();
  const saved = computer.rows.get(freshDraftId ?? "");
  expect(
    saved?.kind === "chat-composer" ? saved.portable.content : null,
  ).toEqual(lines("d02"));
  expect(computer.rows.has(oldDraftId ?? "")).toBe(false);
});
