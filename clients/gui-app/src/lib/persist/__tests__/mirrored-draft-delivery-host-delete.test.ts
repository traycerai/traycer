import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { nodeDesktopStateFs } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { composerDocument } from "@/lib/drafts/__tests__/draft-listing-test-support";
import { MESSAGE_CONTENT } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestMain,
} from "./desktop-state-test-bridge";
import { LandingSendsTestMain } from "./landing-sends-test-main";
import { ManualSendsClock } from "./undelivered-sends-test-main";
import {
  editedContent,
  harness,
  openRenderer,
  start,
} from "./mirrored-draft-delivery.fixture";
import {
  address,
  base,
  dispatchCaptured,
  mountEchoHost,
  parkComposerProjection,
  target,
  type Renderer,
} from "./mirrored-draft-delivery-test-support";

const typedAfter = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

async function type(
  main: { flush: () => Promise<void> },
  renderer: Renderer,
  content: unknown,
) {
  renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, content as never, null);
  renderer.composer.recordComposerAuthoredEdit(address);
  await main.flush();
}

const draftIdOf = (renderer: Renderer) =>
  renderer.composer.readComposerDraftSnapshot(address).draftId;

/**
 * Typing synced to the host under `deleted`. After a send, the id is the one
 * the send leased; without one, the chat was never sent from.
 */
async function syncedChat(sendFirst: boolean) {
  const started = await start();
  const { main, renderer } = started;
  renderer.mirror.bindComposerDraftHost(address, target.hostId);
  const host = mountEchoHost(renderer, target.hostId);
  await host.subscribed;
  await type(main, renderer, MESSAGE_CONTENT);
  const messageId = sendFirst ? dispatchCaptured(renderer) : null;
  await main.flush();
  if (sendFirst) await type(main, renderer, editedContent);
  const deleted = draftIdOf(renderer);
  if (deleted === null) throw new Error("typing minted no draft id");
  await host.session.flush([deleted]);
  await main.flush();
  expect(host.upserts.map((write) => write.draftId)).toContain(deleted);
  return { ...started, host, deleted, messageId };
}

interface SavedComposerState {
  readonly drafts: Record<string, string | undefined>;
  readonly draftSlotsByAddress: Record<
    string,
    { draftId: string; used: boolean; released?: boolean } | undefined
  >;
}

/** The composer record state main has saved, once main has written what it holds. */
async function savedComposerState(main: {
  flush: () => Promise<void>;
  directory: string;
}): Promise<SavedComposerState> {
  await main.flush();
  const record = JSON.parse(
    await readFile(
      join(main.directory, "composer-drafts-by-task.json"),
      "utf8",
    ),
  ) as { body: { state: SavedComposerState } };
  return record.body.state;
}

/** The lease main's saved composer record holds for the test's chat. */
async function savedLease(main: Parameters<typeof savedComposerState>[0]) {
  return (await savedComposerState(main)).draftSlotsByAddress[
    chatDraftKey(address)
  ];
}

/** The test chat's row in main's saved composer record. */
async function savedRow(main: Parameters<typeof savedComposerState>[0]) {
  const raw = (await savedComposerState(main)).drafts[chatDraftKey(address)];
  return raw === undefined
    ? null
    : (JSON.parse(raw) as { draftId: string | null; content: unknown });
}

it("keeps a draft id a host delete removed from the row out of the next edits and of every upload", async () => {
  const { main, renderer, host, deleted } = await syncedChat(true);
  const uploaded = host.upserts.length;

  host.emitDelete(deleted, 5);
  expect(draftIdOf(renderer)).toBeNull();
  await type(main, renderer, typedAfter("typed after the delete"));
  const minted = draftIdOf(renderer);
  await main.flush();
  await type(main, renderer, typedAfter("typed after the delete, more"));
  await host.session.flush(minted === null ? [] : [minted]);
  await main.flush();

  expect(minted).not.toBeNull();
  expect(minted).not.toBe(deleted);
  expect(draftIdOf(renderer)).toBe(minted);
  const later = host.upserts.slice(uploaded).map((write) => write.draftId);
  expect(later).toContain(minted);
  expect(later).not.toContain(deleted);
});

it("leases a later send a fresh id that the release does not reach, and typing after that send uses it", async () => {
  const { main, renderer, host, deleted } = await syncedChat(true);
  host.emitDelete(deleted, 5);
  await type(main, renderer, typedAfter("typed after the delete"));
  const minted = draftIdOf(renderer);
  await main.flush();

  dispatchCaptured(renderer);
  const lease = await savedLease(main);
  await type(main, renderer, typedAfter("typed after the later send"));

  expect(lease?.released).toBeUndefined();
  expect(lease?.draftId).not.toBe(deleted);
  expect(lease?.draftId).not.toBe(minted);
  expect(draftIdOf(renderer)).toBe(lease?.draftId);
});

it.each(["a refused send", "a hand-back from the chat"] as const)(
  "does not restore the deleted id into the composer on %s, and typing after it mints a new id",
  async (route) => {
    const { main, renderer, host, deleted, messageId } = await syncedChat(true);
    const uploaded = host.upserts.length;
    host.emitDelete(deleted, 5);
    const action = renderer.session.sent.find(
      (sent) => sent.kind === "send" && sent.messageId === messageId,
    );
    if (action?.kind !== "send" || messageId === null)
      throw new Error("expected dispatch");
    if (route === "a refused send")
      renderer.session.callbacks().onActionAck({
        ...base,
        kind: "actionAck",
        clientActionId: action.clientActionId,
        action: "send",
        status: "rejected",
        reason: "host refused",
        code: "SEND_REFUSED",
        backgroundStopTaskIds: [],
        token: null,
      });
    else
      renderer.port.returnDesktopDraftTake(
        { ...target, ...address },
        messageId,
        {
          clientActionId: action.clientActionId,
          fromChat: true,
        },
      );
    await main.flush();
    expect(draftIdOf(renderer)).toBeNull();
    expect((await savedLease(main))?.draftId).toBe(deleted);

    await type(main, renderer, typedAfter("typed after the restore"));
    const minted = draftIdOf(renderer);
    await host.session.flush(minted === null ? [] : [minted]);
    await main.flush();

    expect(minted).not.toBeNull();
    expect(minted).not.toBe(deleted);
    const later = host.upserts.slice(uploaded).map((write) => write.draftId);
    expect(later).toContain(minted);
    expect(later).not.toContain(deleted);
  },
);

it("keeps a second window's edit off a deleted id the first window's renderer removed", async () => {
  const { main, ledger, renderer, host, deleted } = await syncedChat(true);
  const second = await openRenderer(main, ledger, "w2");

  host.emitDelete(deleted, 5);
  await main.flush();
  expect(draftIdOf(renderer)).toBeNull();
  expect(draftIdOf(second)).toBeNull();
  second.mirror.bindComposerDraftHost(address, target.hostId);
  const secondHost = mountEchoHost(second, target.hostId);
  await secondHost.subscribed;
  await type(main, second, typedAfter("typed in the second window"));
  const minted = draftIdOf(second);
  await main.flush();
  await secondHost.session.flush(minted === null ? [] : [minted]);
  await main.flush();

  expect(minted).not.toBeNull();
  expect(minted).not.toBe(deleted);
  expect(draftIdOf(second)).toBe(minted);
  const uploads = secondHost.upserts.map((write) => write.draftId);
  expect(uploads).toContain(minted);
  expect(uploads).not.toContain(deleted);
});

it("resolves a second window's edit onto the id a send leased when no host delete removed it", async () => {
  const { main, ledger, renderer } = await start();
  await type(main, renderer, MESSAGE_CONTENT);
  dispatchCaptured(renderer);
  const lease = await savedLease(main);
  const second = await openRenderer(main, ledger, "w2");
  expect(draftIdOf(second)).toBeNull();

  await type(main, second, typedAfter("typed in the second window"));

  expect(lease?.draftId).toBeDefined();
  expect(draftIdOf(second)).toBe(lease?.draftId);
});

it("keeps the deleted id off the next edit after main and the renderer reload from the same files", async () => {
  const { main, ledger, renderer, host, deleted } = await syncedChat(true);
  host.emitDelete(deleted, 5);
  await main.flush();
  await ledger.close();
  await main.quit();

  const restarted = await DesktopStateTestMain.createIn(
    main.directory,
    new DesktopStateTestAuthSession(),
    nodeDesktopStateFs,
  );
  harness.preferences = restarted;
  const reopened = await LandingSendsTestMain.attach(
    restarted.service,
    restarted.directory,
    new ManualSendsClock(),
  );
  harness.retirements = reopened;
  const fresh = await openRenderer(restarted, reopened, "after-reload");
  fresh.mirror.bindComposerDraftHost(address, target.hostId);
  const freshHost = mountEchoHost(fresh, target.hostId);
  await freshHost.subscribed;
  expect(draftIdOf(fresh)).toBeNull();
  expect(renderer).not.toBe(fresh);

  await type(restarted, fresh, typedAfter("typed after the reload"));
  const minted = draftIdOf(fresh);
  await restarted.flush();
  await freshHost.session.flush(minted === null ? [] : [minted]);
  await restarted.flush();

  expect(minted).not.toBeNull();
  expect(minted).not.toBe(deleted);
  expect(draftIdOf(fresh)).toBe(minted);
  const uploads = freshHost.upserts.map((write) => write.draftId);
  expect(uploads).toContain(minted);
  expect(uploads).not.toContain(deleted);
});

it("keeps a draft id a host delete removed from the new-conversation modal out of the next edits and of every upload", async () => {
  const { main, renderer } = await start();
  const modal = await import("@/stores/epics/new-conversation-modal-store");
  const patchId = () =>
    modal.useNewConversationModalStore.getState().draftPatchesByEpicId[
      address.epicId
    ]?.draftId ?? null;
  const typeInModal = async (content: unknown) => {
    modal.useNewConversationModalStore
      .getState()
      .setContent(address.epicId, content as never);
    modal.recordNewChatAuthoredEdit(address.epicId);
    await main.flush();
  };
  renderer.mirror.bindNewChatDraftHost(address.epicId, target.hostId);
  const host = mountEchoHost(renderer, target.hostId);
  await host.subscribed;
  await typeInModal(MESSAGE_CONTENT);
  const deleted = patchId();
  if (deleted === null) throw new Error("typing minted no draft id");
  await host.session.flush([deleted]);
  await main.flush();
  const uploaded = host.upserts.length;

  host.emitDelete(deleted, 5);
  expect(patchId()).toBeNull();
  await typeInModal(editedContent);
  const minted = patchId();
  if (minted !== null) await host.session.flush([minted]);
  await main.flush();

  expect(minted).not.toBeNull();
  expect(minted).not.toBe(deleted);
  expect(patchId()).toBe(minted);
  const later = host.upserts.slice(uploaded).map((write) => write.draftId);
  expect(later).toContain(minted);
  expect(later).not.toContain(deleted);
});

it("leaves the id a send leased as it was when a host delete clears a different id the row held", async () => {
  const { main, renderer } = await start();
  renderer.mirror.bindComposerDraftHost(address, target.hostId);
  const host = mountEchoHost(renderer, target.hostId);
  await host.subscribed;
  await type(main, renderer, MESSAGE_CONTENT);
  dispatchCaptured(renderer);
  const leased = (await savedLease(main))?.draftId;
  await renderer.mirror.applyIncomingDraftDocument(
    composerDocument("host-row", 3, address),
  );
  await main.flush();
  expect(draftIdOf(renderer)).toBe("host-row");

  host.emitDelete("host-row", 5);
  await main.flush();
  expect(draftIdOf(renderer)).toBeNull();
  expect(await savedLease(main)).toEqual({ draftId: leased, used: false });
  await type(main, renderer, typedAfter("typed after the delete"));

  expect(leased).toBeDefined();
  expect(draftIdOf(renderer)).toBe(leased);
});

it("keeps the row a window typed after a host delete when a second window applies the same delete late", async () => {
  const { main, ledger, renderer, host, deleted } = await syncedChat(true);
  const release = parkComposerProjection(main, "w2");
  const second = await openRenderer(main, ledger, "w2");
  second.mirror.bindComposerDraftHost(address, target.hostId);
  const secondHost = mountEchoHost(second, target.hostId);
  await secondHost.subscribed;
  await secondHost.session.flush([deleted]);
  await main.flush();

  host.emitDelete(deleted, 5);
  const content = typedAfter("typed in the first window after the delete");
  await type(main, renderer, content);
  expect(draftIdOf(second)).toBe(deleted);
  secondHost.emitDelete(deleted, 5);
  await main.flush();
  release();

  expect((await savedRow(main))?.content).toEqual(content);
  expect(() => dispatchCaptured(renderer)).not.toThrow();
});

it("saves a host document for another id that lands in a never-sent chat's composer when main handles the release after the cleared row", async () => {
  const { main, renderer, host, deleted } = await syncedChat(false);
  const held: Array<() => void> = [];
  const call = renderer.landingSends.call.bind(renderer.landingSends);
  renderer.landingSends.call = (request) => {
    if (request.kind !== "release-draft-slot") return call(request);
    held.push(() => {
      call(request);
    });
    return { kind: "chat-draft-send-settled" } as never;
  };

  host.emitDelete(deleted, 5);
  await main.flush();
  for (const run of held.splice(0)) run();
  await renderer.mirror.applyIncomingDraftDocument(
    composerDocument("host-row-2", 3, address),
  );

  expect(draftIdOf(renderer)).toBe("host-row-2");
  expect((await savedRow(main))?.draftId).toBe("host-row-2");
});
