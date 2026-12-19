/**
 * Delete and Undo of a closed New bot row that the computer already holds.
 * Two devices, one shared computer; see `new-bot-sync-rig.ts`.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ChatDraft } from "@/stores/task-bots/chat-draft-store";
import {
  FakeComputer,
  HOST,
  NEW_BOT,
  device,
  doc,
  until,
  type Device,
} from "./new-bot-sync-rig";
import { draftTestWritePress } from "./draft-test-request-methods";

let computer: FakeComputer;

beforeEach(() => {
  computer = new FakeComputer();
});

afterEach(() => {
  localStorage.clear();
});

/** A New bot with `text` that both devices list and no tab holds open. */
async function closedSyncedOpening(text: string) {
  const a = await device(computer);
  const b = await device(computer);
  const onA = await a.press(NEW_BOT);
  a.type(onA, text);
  await a.settle();
  await until(() => b.listed().length === 1);
  await a.unmount(onA);
  return { a, b, onA };
}

function address(draft: ChatDraft) {
  return { epicId: draft.epicId, chatId: draft.chatId };
}

function deleteRow(on: Device, draft: ChatDraft) {
  const snapshot = on.composer.readComposerDraftSnapshot(address(draft));
  if (snapshot.draftId === null) throw new Error("the row has no draft id");
  const outcome = on.actions.deleteComposerDraftRow(
    {
      ...address(draft),
      draftId: snapshot.draftId,
      ownerHostId: HOST,
      foreign: false,
    },
    on.client,
  );
  if (!outcome.deleted || outcome.undo === null) {
    throw new Error("expected an undoable delete");
  }
  return { undo: outcome.undo, originalDraftId: snapshot.draftId };
}

describe("Delete then Undo of a closed synced opening", () => {
  it("restores the opening, the route and a fresh draft id in one step, and publishes it again", async () => {
    const { a, b, onA } = await closedSyncedOpening("words to keep");
    const { undo, originalDraftId } = deleteRow(a, onA);
    await a.settle();
    expect(computer.rows.size).toBe(0);
    await until(() => b.listed().length === 0);

    expect(undo(draftTestWritePress())).toBe(true);

    const restored = a.composer.readComposerDraftSnapshot(address(onA));
    expect(restored).toMatchObject({
      content: doc("words to keep"),
      opening: {
        messageId: onA.messageId,
        clientActionId: onA.clientActionId,
        thread: null,
        fork: null,
      },
      routeHostId: HOST,
    });
    expect(restored.draftId).toBeTruthy();
    expect(restored.draftId).not.toBe(originalDraftId);

    await a.settle();
    expect([...computer.rows.values()]).toMatchObject([
      {
        draftId: restored.draftId,
        kind: "chat-composer",
        opening: { messageId: onA.messageId },
        portable: { content: doc("words to keep") },
      },
    ]);
    await until(() => b.listed().length === 1);
    expect(a.listed()).toHaveLength(1);
  });

  it("restores nothing over a later ordinary draft at the same address, and keeps that draft", async () => {
    const { a, b, onA } = await closedSyncedOpening("deleted words");
    const { undo } = deleteRow(a, onA);
    await a.settle();

    a.coordinator.bindComposerDraftHost(address(onA), HOST);
    a.type(onA, "ordinary successor");
    await a.settle();
    const successor = a.composer.readComposerDraftSnapshot(address(onA));
    expect(successor.opening).toBeNull();

    expect(undo(draftTestWritePress())).toBe(false);

    expect(a.composer.readComposerDraftSnapshot(address(onA))).toEqual(
      successor,
    );
    expect([...computer.rows.values()]).toMatchObject([
      {
        draftId: successor.draftId,
        opening: null,
        portable: { content: doc("ordinary successor") },
      },
    ]);
    await until(() => b.listed().length === 1);
    expect(b.listed()[0]).toMatchObject({ opening: null });
  });

  it("leaves a local dirty draft with its opening when the direct restore write fails", async () => {
    const { a, onA } = await closedSyncedOpening("kept locally");
    a.coordinator.releaseDraftMirrorSession(HOST);
    expect(a.coordinator.hasDraftMirrorSession(HOST)).toBe(false);
    const { undo } = deleteRow(a, onA);
    await until(() => computer.rows.size === 0);

    computer.fault.failNextUpsert = true;
    expect(undo(draftTestWritePress())).toBe(true);
    await until(() => !computer.fault.failNextUpsert);

    const restored = a.composer.readComposerDraftSnapshot(address(onA));
    expect(restored).toMatchObject({
      content: doc("kept locally"),
      opening: { messageId: onA.messageId },
      routeHostId: HOST,
    });
    expect(computer.rows.size).toBe(0);
    const dirty = a.coordinator.collectDraftMirrorDirtyWrites(HOST);
    expect(dirty).toMatchObject([
      {
        write: {
          draftId: restored.draftId,
          kind: "chat-composer",
          opening: { messageId: onA.messageId },
        },
      },
    ]);
  });
});
