import type { DraftDocument } from "@traycer/protocol/host";
import { expect, it, vi } from "vitest";
import { DesktopStateTestMain } from "./desktop-state-test-bridge";
import { LandingSendsTestMain } from "./landing-sends-test-main";
import { ManualSendsClock } from "./undelivered-sends-test-main";
import { MESSAGE_CONTENT } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  address,
  composerDoc,
  createMirroredDraftDeliveryHarness,
  dispatchCaptured,
} from "./mirrored-draft-delivery-test-support";

import { confirmTaskMessage } from "./chat-draft-send-recovery.fixture";

const harness = createMirroredDraftDeliveryHarness();
const { openRenderer } = harness;

function staleEcho(draftId: string): DraftDocument {
  return {
    draftId,
    kind: "chat-composer",
    target: { ...address, blockId: null },
    revision: 1,
    lastTouchedAt: 1,
    workspace: null,
    supersedes: null,
    ownerHostId: "host-a",
    origin: "own",
    adoption: { state: "adopted", hostId: "host-a" },
    publication: {
      status: "unpublished",
      lastPublishedAt: null,
      publishedRevision: null,
      halted: null,
    },
    portable: {
      content: composerDoc("old host echo"),
      selection: null,
      runSettings: null,
      composerMode: "chat",
      blobHashes: [],
      closed: false,
    },
  };
}

it("does not credit a stale host revision to an unsaved edit inherited from another window", async () => {
  const { main, ledger, renderer } = await harness.start();
  renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, MESSAGE_CONTENT, null);
  renderer.composer.recordComposerAuthoredEdit(address);
  const { draftId } = renderer.composer.readComposerDraftSnapshot(address);
  if (draftId === null) throw new Error("expected the authored draft");
  const sibling = await openRenderer(main, ledger, "w2");
  const before = sibling.composer.readComposerDraftSnapshot(address);
  expect(before.generation).toBeGreaterThan(before.syncedGeneration);
  expect(before).toMatchObject({
    draftId,
    content: MESSAGE_CONTENT,
    hostRevision: 0,
  });

  await sibling.mirror.applyIncomingDraftDocument(staleEcho(draftId));
  expect(sibling.composer.readComposerDraftSnapshot(address)).toMatchObject({
    draftId,
    content: MESSAGE_CONTENT,
    hostRevision: 0,
    generation: before.generation,
    syncedGeneration: before.syncedGeneration,
  });
});

it.each([
  ["retire", "save", "mirror"],
  ["retire", "mirror", "save"],
  ["save", "retire", "mirror"],
  ["save", "mirror", "retire"],
  ["mirror", "retire", "save"],
  ["mirror", "save", "retire"],
] as const)(
  "does not revive a task composer after %s, %s, %s",
  async (...order) => {
    const main = await DesktopStateTestMain.create();
    harness.preferences = main;
    const ledger = await LandingSendsTestMain.attach(
      main.service,
      main.directory,
      new ManualSendsClock(),
    );
    harness.retirements = ledger;
    const save = Promise.withResolvers<void>();
    const echo = Promise.withResolvers<void>();
    const gates = new Map([
      ["w1", save],
      ["w2", echo],
    ]);
    const parked = new Set<string>();
    const openWindow = main.openWindow.bind(main);
    vi.spyOn(main, "openWindow").mockImplementation((windowId) => {
      const bridge = openWindow(windowId);
      const setItem = bridge.setItem.bind(bridge);
      bridge.setItem = (request) => {
        const gate = gates.get(windowId);
        if (
          gate === undefined ||
          request.id.key !== "traycer-gui-app:composer-drafts-by-task"
        ) {
          return setItem(request);
        }
        parked.add(windowId);
        return gate.promise.then(() => setItem(request));
      };
      return bridge;
    });

    // A window opened after typing inherits the dirty draft and rejects
    // the stale echo. Start with a clean mirror so both writes can race.
    const sibling = await openRenderer(main, ledger, "w2");
    const sender = await openRenderer(main, ledger, "w1");
    const composing = sender.composer.useComposerDraftStore.getState();
    composing.replaceDraft(
      address,
      {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "earlier typing" }],
          },
        ],
      },
      null,
    );
    sender.composer.useComposerDraftStore
      .getState()
      .replaceDraft(address, MESSAGE_CONTENT, null);
    const { draftId } = sender.composer.readComposerDraftSnapshot(address);
    if (draftId === null) throw new Error("expected the submitted draft");
    sender.composer.recordComposerAuthoredEdit(address);
    await sibling.mirror.applyIncomingDraftDocument(staleEcho(draftId));
    expect([...parked]).toEqual(["w1", "w2"]);
    expect(sibling.composer.readComposerDraftSnapshot(address).content).toEqual(
      composerDoc("old host echo"),
    );
    const messageId = dispatchCaptured(sender);
    sender.composer.detachComposerDraftAfterDispatch(address);
    for (const step of order) {
      switch (step) {
        case "retire":
          confirmTaskMessage(sender, messageId);
          break;
        case "save":
          save.resolve();
          await save.promise;
          break;
        case "mirror":
          echo.resolve();
          await echo.promise;
          break;
      }
      await main.flush();
    }
    expect(ledger.store.retiredState(draftId)).toBe("retired");
    const reopened = await openRenderer(main, ledger, "w3");
    expect(
      reopened.composer.readComposerDraftSnapshot(address).draftId,
    ).toBeNull();
  },
);
