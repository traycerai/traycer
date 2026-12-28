import { expect, it } from "vitest";
import type { DraftDocument } from "@traycer/protocol/host";
import { composerDocument } from "@/lib/drafts/__tests__/draft-listing-test-support";
import { listDraftInventory } from "@/lib/drafts/draft-inventory";
import {
  address,
  composerDoc,
  createMirroredDraftDeliveryHarness,
  holdComposerProjections,
  mountEchoHost,
  type Renderer,
  target,
} from "./mirrored-draft-delivery-test-support";

const harness = createMirroredDraftDeliveryHarness();
const clone = { ...address, chatId: "clone" };
const otherHost = "host-b";

async function connect(renderer: Renderer, hostId: string) {
  const host = mountEchoHost(renderer, hostId);
  harness.cleanup.push(() => renderer.mirror.releaseDraftMirrorSession(hostId));
  await host.subscribed;
  await host.session.refresh();
  return host;
}

function inventory(renderer: Renderer, poolDrafts: readonly DraftDocument[]) {
  return listDraftInventory({
    scope: { surface: "landing", activeDraftId: null },
    filter: "all",
    composer: renderer.composer.useComposerDraftStore.getState().drafts,
    newChat: {},
    landing: [],
    openChatDraftKeys: new Set(),
    liveSessionHostIds: new Set(
      [target.hostId, otherHost].filter(renderer.mirror.hasDraftMirrorSession),
    ),
    poolDrafts,
  });
}

async function syncedSource() {
  const started = await harness.start();
  const { main, renderer } = started;
  const { carryComposerDraft } =
    await import("@/lib/drafts/carry-composer-draft");
  renderer.mirror.bindComposerDraftHost(address, target.hostId);
  const host = await connect(renderer, target.hostId);
  renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, composerDoc("refused"), { from: 2, to: 2 });
  renderer.composer.recordComposerAuthoredEdit(address);
  await main.flush();
  const id = renderer.composer.readComposerDraftSnapshot(address).draftId;
  if (id === null) throw new Error("missing source draft");
  await host.session.flush([id]);
  await main.flush();
  expect(inventory(renderer, [])).toMatchObject([{ id, preview: "refused" }]);
  return { ...started, host, id, carryComposerDraft };
}

it("lists the original and its independent unsent copy through saving and reopening", async () => {
  const { main, renderer, ledger, host, id, carryComposerDraft } =
    await syncedSource();
  const before = renderer.composer.readComposerDraftSnapshot(address);
  carryComposerDraft(address, clone);
  await main.flush();
  expect(host.deletes).toEqual([]);
  expect(renderer.composer.readComposerDraftSnapshot(address)).toEqual(before);
  const copy = renderer.composer.readComposerDraftSnapshot(clone);
  expect(copy).toMatchObject({
    content: before.content,
    selection: before.selection,
    supersedes: null,
  });
  if (copy.draftId === null) throw new Error("missing destination draft");
  expect(copy.draftId).not.toBe(id);
  expect(inventory(renderer, [])).toMatchObject([{ id }]);

  renderer.mirror.bindComposerDraftHost(clone, otherHost);
  const destination = await connect(renderer, otherHost);
  await destination.session.flush([copy.draftId]);
  await main.flush();
  expect(destination.upserts).toContainEqual(
    expect.objectContaining({ draftId: copy.draftId, supersedes: null }),
  );
  const both = inventory(renderer, []);
  expect(both).toHaveLength(2);
  expect(both).toContainEqual(
    expect.objectContaining({ id, chatId: address.chatId, preview: "refused" }),
  );
  expect(both).toContainEqual(
    expect.objectContaining({
      id: copy.draftId,
      chatId: clone.chatId,
      preview: "refused",
    }),
  );

  const reopened = await harness.openRenderer(main, ledger, "w2");
  expect(reopened.composer.readComposerDraftSnapshot(address)).toMatchObject({
    draftId: id,
    content: before.content,
  });
  expect(reopened.composer.readComposerDraftSnapshot(clone)).toMatchObject({
    draftId: copy.draftId,
    content: before.content,
  });
  expect(inventory(reopened, [])).toEqual([]);
  const published = composerDocument(id, 1, address);
  if (published.kind !== "chat-composer")
    throw new Error("expected a chat draft");
  const pool = {
    ...published,
    ownerHostId: target.hostId,
    adoption: { state: "adopted" as const, hostId: target.hostId },
    portable: { ...published.portable, content: before.content },
  };
  expect(inventory(reopened, [pool])).toMatchObject([
    { id, preview: "refused", foreign: true },
  ]);
  await connect(reopened, target.hostId);
  expect(inventory(reopened, [pool])).toMatchObject([
    { id, preview: "refused", foreign: false },
  ]);
  await connect(reopened, otherHost);
  expect(inventory(reopened, [pool])).toHaveLength(2);
  reopened.mirror.bindComposerDraftHost(clone, otherHost);
  reopened.composer.useComposerDraftStore
    .getState()
    .replaceDraft(clone, composerDoc("new typing"), null);
  reopened.composer.recordComposerAuthoredEdit(clone);
  await reopened.mirror.submitComposerDraft(clone);
  await main.flush();
  expect(inventory(reopened, [])).toMatchObject([{ id, preview: "refused" }]);
});

it.each([true, false])(
  "leaves a sibling's later quote intact without a delete or queued removal (connected %s)",
  async (connected) => {
    const { main, renderer, ledger, id, host } = await syncedSource();
    // Keep the editing window on the refused text while the sibling saves its quote.
    const delayed = holdComposerProjections(main, "w2");
    harness.cleanup.push(() => delayed.release());
    const editor = await harness.openRenderer(main, ledger, "w2");
    const { carryComposerDraft } =
      await import("@/lib/drafts/carry-composer-draft");
    editor.mirror.bindComposerDraftHost(address, target.hostId);
    const editorHost = connected ? await connect(editor, target.hostId) : null;
    delayed.hold();
    const quoted = composerDoc("refused with a quote");
    renderer.composer.useComposerDraftStore
      .getState()
      .replaceDraft(address, quoted, null);
    renderer.composer.recordComposerAuthoredEdit(address);
    await main.flush();
    await host.session.flush([id]);
    await main.flush();
    expect(host.upserts.at(-1)).toMatchObject({
      draftId: id,
      kind: "chat-composer",
      portable: { content: quoted },
    });
    expect(editor.composer.readComposerDraftSnapshot(address).content).toEqual(
      composerDoc("refused"),
    );
    carryComposerDraft(address, clone);
    await main.flush();
    delayed.release();
    const reopened = await harness.openRenderer(main, ledger, "w3");
    if (editorHost !== null) expect(editorHost.deletes).toEqual([]);
    expect(reopened.composer.composerSubmittedDraftDeleteIsPending(id)).toBe(
      false,
    );
    expect(reopened.composer.readComposerDraftSnapshot(address)).toMatchObject({
      draftId: id,
      content: quoted,
    });
    expect(reopened.composer.readComposerDraftSnapshot(clone).content).toEqual(
      composerDoc("refused"),
    );
  },
);

it("keeps a sibling's new text when the clone reply beats the target projection", async () => {
  const { main, ledger, renderer: sibling } = await syncedSource();
  const delayed = holdComposerProjections(main, "w2");
  harness.cleanup.push(() => delayed.release());
  const renderer = await harness.openRenderer(main, ledger, "w2");
  const { carryComposerDraft } =
    await import("@/lib/drafts/carry-composer-draft");
  delayed.hold();
  const typed = composerDoc("started in the other window");
  sibling.composer.useComposerDraftStore
    .getState()
    .replaceDraft(clone, typed, null);
  sibling.composer.recordComposerAuthoredEdit(clone);
  await main.flush();
  expect(renderer.composer.readComposerDraftSnapshot(clone).draftId).toBeNull();
  carryComposerDraft(address, clone);
  await main.flush();
  delayed.release();
  const reopened = await harness.openRenderer(main, ledger, "w3");
  expect(reopened.composer.readComposerDraftSnapshot(clone).content).toEqual(
    typed,
  );
  expect(reopened.composer.readComposerDraftSnapshot(address).content).toEqual(
    composerDoc("refused"),
  );
});
