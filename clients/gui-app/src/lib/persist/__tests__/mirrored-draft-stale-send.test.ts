import { expect, it } from "vitest";
import type { DraftDocument } from "@traycer/protocol/host/drafts/schemas";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import {
  CHECKED_DRAFT_MANIFEST,
  checkedComputerDrafts,
  mirrorComputer,
} from "@/lib/drafts/__tests__/listing-draft-host";
import { confirmTaskMessage } from "./chat-draft-send-recovery.fixture";
import type { ComputerDrafts } from "@/lib/drafts/__tests__/listing-draft-host";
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

async function connect(window: Renderer, computer: ComputerDrafts) {
  const { recordNegotiatedHostManifest } =
    await import("@traycer-clients/shared/host-transport/negotiated-manifest-registry");
  recordNegotiatedHostManifest(target.hostId, CHECKED_DRAFT_MANIFEST);
  const mirror = mirrorComputer(window.mirror, computer);
  await mirror.listed;
  window.mirror.bindComposerDraftHost(address, target.hostId);
  return mirror;
}

async function openPair(initialText: string) {
  installFreshIndexedDb();
  const { main, ledger, renderer: one } = await harness.start();
  const computer = checkedComputerDrafts(target.hostId, target.accountId);
  const first = await connect(one, computer);
  typeInWindow(one, initialText);
  await main.flush();
  await first.session.refresh();
  await first.session.flush(null);
  await main.flush();
  const projections = holdComposerProjections(main, "w2");
  const two = await harness.openRenderer(main, ledger, "w2");
  const second = await connect(two, computer);
  return { main, ledger, one, two, computer, projections, first, second };
}

async function sendVisible(window: Renderer) {
  const content = window.composer.readComposerDraftSnapshot(address).content;
  const deliveries = window.mirror.captureComposerDraftDeliveries(
    address,
    target.hostId,
  );
  const dispatched = window.session.handle.store.getState().sendMessage({
    content: sendable(content),
    sender: { type: "user", userId: target.accountId },
    settings: PICKED_SETTINGS,
    attachments: [],
    deliveryPolicy: "auto",
    restore: { content, browserAnnotations: [], ...deliveries },
  });
  if (dispatched === null) throw new Error("expected a chat send");
  const source = deliveries.draftDeliveries?.[0]?.source;
  window.composer.detachComposerDraftAfterDispatch(address);
  confirmTaskMessage(window, dispatched.messageId);
  for (const delivery of deliveries.draftDeliveries ?? []) {
    await window.mirror.deleteDeliveredLandingDraft(
      delivery.target,
      delivery.draftId,
      null,
    );
  }
  return source;
}

function hostReplacement(
  current: DraftDocument | undefined,
  revision: number,
  text: string,
): DraftDocument {
  if (current === undefined || current.kind !== "chat-composer") {
    throw new Error("expected chat-composer draft");
  }
  return {
    ...current,
    revision,
    portable: { ...current.portable, content: lines(text) },
  };
}

it.each(["host stream", "sibling edit"] as const)(
  "keeps a newer replacement when a stale window sends after a %s",
  async (replacementSource) => {
    const { main, one, two, computer, projections, first } =
      await openPair("old");
    const prior = [...computer.rows.values()][0];
    const originalEditId =
      one.composer.readComposerDraftSnapshot(address).draftEditId;
    projections.hold();
    if (replacementSource === "host stream") {
      const newer = hostReplacement(prior, 2, "other text");
      computer.rows.set(newer.draftId, newer);
      await first.session.refresh();
    } else {
      typeInWindow(one, "other text");
    }
    await main.flush();
    expect(textOf(one)).toBe("other text");
    expect(textOf(two)).toBe("old");
    const replacementEditId =
      one.composer.readComposerDraftSnapshot(address).draftEditId;
    if (replacementSource === "host stream") {
      expect(replacementEditId).toBe(originalEditId);
    } else {
      expect(replacementEditId).not.toBe(originalEditId);
    }

    await sendVisible(two);
    projections.release();
    await main.flush();

    expect(textOf(one)).toBe("other text");
    expect(textOf(two)).toBe("other text");
    expect(one.composer.readComposerDraftSnapshot(address).draftId).not.toBe(
      prior.draftId,
    );
  },
);

it("does not resurrect stale content when the sending window has a newer host revision before main flushes", async () => {
  const { main, one, two, computer, projections } = await openPair("old");
  const prior = [...computer.rows.values()][0];
  const newer = hostReplacement(prior, 2, "other text");
  computer.rows.set(newer.draftId, newer);
  await two.mirror.applyIncomingDraftDocument(newer);
  expect(textOf(two)).toBe("other text");

  projections.hold();
  await sendVisible(two);
  await main.flush();
  projections.release();
  await main.flush();

  expect(textOf(one)).not.toBe("old");
  expect(textOf(two)).not.toBe("old");
});

it("retires a host streamed row without a matching edit id and keeps the next edit", async () => {
  installFreshIndexedDb();
  const { main, ledger } = await harness.startMain();
  const holdOne = holdComposerProjections(main, "w1");
  const one = await harness.openRenderer(main, ledger, "w1");
  const computer = checkedComputerDrafts(target.hostId, target.accountId);
  await connect(one, computer);
  const two = await harness.openRenderer(main, ledger, "w2");
  const second = await connect(two, computer);
  holdOne.hold();
  typeInWindow(two, "d01");
  await main.flush();
  await second.session.flush(null);
  await main.flush();
  const hosted = [...computer.rows.values()][0];
  await one.mirror.applyIncomingDraftDocument(hosted);
  expect(textOf(one)).toBe("d01");
  const source = await sendVisible(one);
  expect(source?.observedEditId).toBeNull();
  holdOne.release();
  await main.flush();

  expect(textOf(one)).toBe("");
  expect(textOf(two)).toBe("");
  expect(computer.rows.has(hosted.draftId)).toBe(false);
  expect(ledger.store.retiredState(hosted.draftId)).toBe("retired");

  typeInWindow(two, "d02");
  await main.flush();
  await second.session.flush(null);
  await main.flush();
  expect(textOf(one)).toBe("d02");
  expect(textOf(two)).toBe("d02");
  const surviving = computer.rows.get(
    two.composer.readComposerDraftSnapshot(address).draftId ?? "",
  );
  expect(
    surviving?.kind === "chat-composer" ? surviving.portable.content : null,
  ).toEqual(lines("d02"));
});
