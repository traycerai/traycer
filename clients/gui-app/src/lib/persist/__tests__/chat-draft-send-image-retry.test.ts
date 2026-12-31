import type { JsonContent } from "@traycer/protocol/common/registry";
import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  address,
  base,
  createMirroredDraftDeliveryHarness,
} from "./mirrored-draft-delivery-test-support";

import {
  confirmTaskMessage,
  restartImageLedger,
} from "./chat-draft-send-recovery.fixture";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";

const harness = createMirroredDraftDeliveryHarness();
const { openRenderer, start } = harness;

it("permits the same image bytes on an inline retry and refuses different bytes", async () => {
  const { main, renderer } = await start();
  const bytes = Uint8Array.of(1, 2, 3);
  const hash = createHash("sha256").update(bytes).digest("hex");
  const attrs = {
    id: "same-image",
    fileName: "paste.png",
    mimeType: "image/png",
    size: bytes.length,
  };
  const imagePrompt = (
    payload: { readonly hash: string } | { readonly b64content: string },
  ) => ({
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [{ type: "imageAttachment", attrs: { ...attrs, ...payload } }],
      },
    ],
  });
  const original = imagePrompt({ hash });
  renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, original, null);
  renderer.composer.recordComposerAuthoredEdit(address);
  await main.flush();
  const session = renderer.session.handle.store.getState();
  const send = {
    messageId: "image-message",
    clientActionId: "image-action",
    sender: { type: "user" as const, userId: "account-a" },
    settings: PICKED_SETTINGS,
    worktreeIntent: null,
    ...renderer.mirror.captureComposerDraftDeliveries(address, "host-a"),
  };
  expect(
    session.sendSeededUserMessage({ ...send, content: sendable(original) }),
  ).not.toBeNull();
  const inline = imagePrompt({
    b64content: Buffer.from(bytes).toString("base64"),
  });
  expect(
    session.sendSeededUserMessage({ ...send, content: sendable(inline) }),
  ).not.toBeNull();
  const changed = imagePrompt({
    b64content: Buffer.from([3, 2, 1]).toString("base64"),
  });
  expect(
    session.sendSeededUserMessage({ ...send, content: sendable(changed) }),
  ).toBeNull();
  expect(
    renderer.session.sent.filter((frame) => frame.kind === "send"),
  ).toMatchObject([{ content: original }, { content: inline }]);
});

async function startImageSend() {
  const { main, ledger, renderer } = await start();
  const bytes = Uint8Array.of(1, 2, 3);
  const hash = createHash("sha256").update(bytes).digest("hex");
  const content: JsonContent = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "imageAttachment",
            attrs: {
              id: "retry-image",
              hash,
              fileName: "paste.png",
              mimeType: "image/png",
              size: bytes.length,
            },
          },
        ],
      },
    ],
  };
  const reading = Promise.withResolvers<void>();
  const read = Promise.withResolvers<Uint8Array<ArrayBuffer>>();
  const images = await import("@/lib/composer/landing-image-store");
  const reader = vi.spyOn(images, "getImageBytes").mockImplementation(() => {
    reading.resolve();
    return read.promise;
  });
  harness.cleanup.push(() => {
    read.resolve(bytes);
    reader.mockRestore();
  });
  const composer = renderer.composer;
  composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, content, null);
  composer.recordComposerAuthoredEdit(address);
  await main.flush();
  const { draftId } = composer.readComposerDraftSnapshot(address);
  if (draftId === null) throw new Error("expected an image draft");
  const state = renderer.session.handle.store;
  const sent = state.getState().sendMessage({
    sender: { type: "user", userId: "account-a" },
    settings: PICKED_SETTINGS,
    attachments: [],
    deliveryPolicy: "auto",
    content: sendable(content),
    restore: {
      content,
      browserAnnotations: [],
      ...renderer.mirror.captureComposerDraftDeliveries(address, "host-a"),
    },
  });
  if (sent === null) throw new Error("expected the hash-only send");
  const rejectAttachment = (clientActionId: string): void => {
    renderer.session.callbacks().onActionAck({
      ...base,
      kind: "actionAck",
      action: "send",
      status: "rejected",
      clientActionId,
      code: "MISSING_ATTACHMENT_BYTES",
      cause: "not-on-host",
      reason: "Host does not hold this digest.",
      backgroundStopTaskIds: [],
      token: null,
    });
  };
  return {
    main,
    ledger,
    renderer,
    state,
    content,
    draftId,
    sent,
    rejectAttachment,
    frames: () =>
      renderer.session.sent.filter((frame) => frame.kind === "send"),
    reading: reading.promise,
    reader,
    supplyBytes: () => read.resolve(bytes),
  };
}

async function parkImageRetry() {
  const fixture = await startImageSend();
  fixture.rejectAttachment(fixture.sent.clientActionId);
  await fixture.reading;
  const emptied = { type: "doc", content: [{ type: "paragraph" }] };
  expect(
    fixture.renderer.composer.readComposerDraftSnapshot(address).content,
  ).toEqual(emptied);
  expect(fixture.frames()).toHaveLength(1);
  return { ...fixture, emptied };
}

it("hands back the draft without reading retry bytes when the first refusal cannot be saved", async () => {
  const {
    main,
    ledger,
    state,
    content,
    sent,
    rejectAttachment,
    frames,
    reader,
  } = await startImageSend();
  ledger.fs.failNext = "write";
  rejectAttachment(sent.clientActionId);
  expect(state.getState().hashOnlyRecoveries).toEqual({});
  const { restarted, reopened } = await restartImageLedger(
    harness,
    main,
    ledger,
  );
  const replacement = await openRenderer(restarted, reopened, "w2");
  expect(
    replacement.composer.readComposerDraftSnapshot(address).content,
  ).toEqual(content);
  expect(frames()).toHaveLength(1);
  expect(reader).not.toHaveBeenCalled();
});

it.each(["delivered", "refused", "closed"] as const)(
  "keeps the taken draft in custody until hash-only recovery is %s",
  async (outcome) => {
    const {
      main,
      ledger,
      content,
      draftId,
      renderer,
      sent,
      rejectAttachment,
      frames,
      emptied,
      supplyBytes,
    } = await parkImageRetry();
    const { composer } = renderer;
    if (outcome === "closed") renderer.session.handle.dispose();
    supplyBytes();
    if (outcome !== "closed") {
      await vi.waitFor(() => expect(frames()).toHaveLength(2));
      const retried = frames().at(1);
      if (retried === undefined) throw new Error("expected the inline frame");
      expect(retried.clientActionId).not.toBe(sent.clientActionId);
      expect(retried).toMatchObject({ messageId: sent.messageId });
      expect(JSON.stringify(retried.content)).toContain('"b64content":"AQID"');
      expect(composer.readComposerDraftSnapshot(address).content).toEqual(
        emptied,
      );
      if (outcome === "delivered") confirmTaskMessage(renderer, sent.messageId);
      else rejectAttachment(retried.clientActionId);
    }
    await main.flush();
    const reopened = await openRenderer(main, ledger, "w2");
    const after = reopened.composer.readComposerDraftSnapshot(address);
    if (outcome === "delivered") {
      expect(after.content).toEqual(emptied);
      expect(ledger.view().deliveries.map((row) => row.draftId)).toEqual([
        draftId,
      ]);
    } else {
      expect(after.content).toEqual(content);
      expect(after.draftId).not.toBe(draftId);
    }
    expect(frames()).toHaveLength(outcome === "closed" ? 1 : 2);
  },
);

it("hands back the draft when main cannot save the automatic retry attempt", async () => {
  const { main, ledger, content, frames, state, supplyBytes } =
    await parkImageRetry();
  ledger.fs.failNext = "write";
  supplyBytes();
  await vi.waitFor(() =>
    expect(state.getState().hashOnlyRecoveries).toEqual({}),
  );
  await main.flush();
  const reopened = await openRenderer(main, ledger, "w2");
  expect(reopened.composer.readComposerDraftSnapshot(address).content).toEqual(
    content,
  );
  expect(frames()).toHaveLength(1);
});
it("does not dispatch or restore an inline retry whose image read crosses Clear", async () => {
  const { main, state, frames, supplyBytes } = await parkImageRetry();
  await main.service.clear({ requestId: "clear-during-inline-recovery" });
  supplyBytes();
  await vi.waitFor(() =>
    expect(state.getState().hashOnlyRecoveries).toEqual({}),
  );
  expect(frames()).toHaveLength(1);
  expect(state.getState().failedSendRestoration).toBeNull();
  expect(state.getState().lastCopyPrompts).toEqual({});
});

it.each(["before dispatch", "after dispatch"] as const)(
  "recovers an inline refusal across restart %s according to what reached the wire",
  async (phase) => {
    const { main, ledger, content, frames, supplyBytes, emptied, sent } =
      await parkImageRetry();
    const attempted = phase === "after dispatch";
    if (attempted) {
      supplyBytes();
      await vi.waitFor(() => expect(frames()).toHaveLength(2));
    }
    const { restarted, reopened } = await restartImageLedger(
      harness,
      main,
      ledger,
    );
    harness.alignRendererLaunchTime(reopened.clock);
    const replacement = await openRenderer(restarted, reopened, "w2");
    expect(
      replacement.composer.readComposerDraftSnapshot(address).content,
    ).toEqual(attempted ? emptied : content);
    expect(frames()).toHaveLength(attempted ? 2 : 1);
    if (attempted) {
      expect(
        replacement.session.handle.store.getState().lastCopyPrompts,
      ).toEqual({});
      confirmTaskMessage(replacement, sent.messageId);
      expect(reopened.view().deliveries).toHaveLength(1);
    }
  },
);
