import { expect, it, vi } from "vitest";
import { MESSAGE_CONTENT } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  editedContent,
  harness,
  openRenderer,
  start,
} from "./mirrored-draft-delivery.fixture";
import {
  address,
  base,
  composerDoc,
  dispatchCaptured,
  holdComposerProjections,
  mountEchoHost,
  target,
  type Renderer,
} from "./mirrored-draft-delivery-test-support";

async function connect(renderer: Renderer) {
  renderer.mirror.bindComposerDraftHost(address, target.hostId);
  const host = mountEchoHost(renderer, target.hostId);
  harness.cleanup.push(() =>
    renderer.mirror.releaseDraftMirrorSession(target.hostId),
  );
  await host.subscribed;
  await host.session.refresh();
  return host;
}

function type(renderer: Renderer, text: string): void {
  renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, composerDoc(text), null);
  renderer.composer.recordComposerAuthoredEdit(address);
}

function draftChecks(renderer: Renderer) {
  const call = vi.spyOn(renderer.landingSends, "call");
  return () =>
    call.mock.calls
      .map(([request]) => request)
      .filter((request) => request.kind === "check-draft");
}

it("asks main nothing while a chat draft is typed, and asks when it writes", async () => {
  const { renderer } = await start();
  const host = await connect(renderer);
  vi.useFakeTimers();
  type(renderer, "h");
  const { draftId } = renderer.composer.readComposerDraftSnapshot(address);
  if (draftId === null) throw new Error("typing minted no draft id");
  const checks = draftChecks(renderer);

  type(renderer, "he");
  type(renderer, "hel");
  type(renderer, "hello");
  expect(checks()).toEqual([]);

  await vi.advanceTimersByTimeAsync(0);

  expect(checks()).toContainEqual(
    expect.objectContaining({ kind: "check-draft", draftId }),
  );
  expect(host.upserts).toMatchObject([
    { draftId, portable: { content: composerDoc("hello") } },
  ]);
});

it("saves a stale edit only under the successor after another window sends", async () => {
  const projections = { hold: () => {}, release: () => {} };
  const { main, ledger, renderer: seed } = await start();
  const held = holdComposerProjections(main, "stale");
  Object.assign(projections, held);
  harness.cleanup.push(() => projections.release());
  const stale = await openRenderer(main, ledger, "stale");
  const host = await connect(stale);
  type(stale, "typed here");
  const { draftId } = stale.composer.readComposerDraftSnapshot(address);
  if (draftId === null) throw new Error("typing minted no draft id");
  await main.flush();
  await host.session.flush([draftId]);
  await main.flush();
  expect(host.upserts.map((write) => write.draftId)).toEqual([draftId]);
  projections.hold();

  seed.composer.useComposerDraftStore
    .getState()
    .setSnapshot(address, MESSAGE_CONTENT, null);
  await main.flush();
  const messageId = dispatchCaptured(seed);
  seed.session.callbacks().onMessageDeliveryChanged({
    ...base,
    kind: "messageDeliveryChanged",
    delivery: {
      messageId,
      revision: 1,
      state: {
        phase: "started",
        turnId: "turn",
        assistantMessageId: "assistant-message",
      },
      worktreeIntent: null,
    },
  });
  await main.flush();
  expect(ledger.store.retiredState(draftId)).toBe("retired");
  expect(stale.composer.readComposerDraftSnapshot(address).draftId).toBe(
    draftId,
  );

  vi.useFakeTimers();
  const checks = draftChecks(stale);
  stale.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, editedContent, null);
  stale.composer.recordComposerAuthoredEdit(address);
  const successorId = stale.composer.readComposerDraftSnapshot(address).draftId;
  expect(successorId).not.toBeNull();
  expect(successorId).not.toBe(draftId);
  await vi.advanceTimersByTimeAsync(0);
  expect(checks()).toContainEqual(
    expect.objectContaining({ kind: "check-draft", draftId: successorId }),
  );
  expect(host.upserts).toMatchObject([
    { draftId },
    { draftId: successorId, portable: { content: editedContent } },
  ]);
});
