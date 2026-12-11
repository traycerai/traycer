import { expect, it, vi } from "vitest";
import { nodeDesktopStateFs } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestMain,
} from "./desktop-state-test-bridge";
import { LandingSendsTestMain } from "./landing-sends-test-main";
import { ManualSendsClock } from "./undelivered-sends-test-main";
import { MESSAGE_CONTENT } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  address,
  createMirroredDraftDeliveryHarness,
  dispatchCaptured,
  parkComposerProjection,
} from "./mirrored-draft-delivery-test-support";

import { confirmTaskMessage } from "./chat-draft-send-recovery.fixture";

const harness = createMirroredDraftDeliveryHarness();
const { openRenderer, start } = harness;

it.each([
  "submitted version",
  "submitted before admission",
  "newer sibling edit",
  "newer sibling edit with matching text",
] as const)(
  "keeps only unsent content at Quit with the send ledger unwritable ($0)",
  async (scenario) => {
    const { main, ledger, renderer } = await start();
    renderer.composer.useComposerDraftStore
      .getState()
      .replaceDraft(address, MESSAGE_CONTENT, null);
    const { draftId } = renderer.composer.readComposerDraftSnapshot(address);
    const matchingEdit = scenario === "newer sibling edit with matching text";
    const siblingEdit = matchingEdit || scenario === "newer sibling edit";
    if (scenario !== "submitted before admission") await main.flush();
    vi.spyOn(ledger.fs, "writeFile").mockImplementation(() => {
      throw new Error("send ledger write refused");
    });
    const messageId = dispatchCaptured(renderer);
    renderer.composer.detachComposerDraftAfterDispatch(address);
    const newer = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "newer sibling edit" }],
        },
      ],
    };
    if (siblingEdit) {
      await main.flush();
      const sibling = await openRenderer(main, ledger, "sibling");
      sibling.composer.useComposerDraftStore
        .getState()
        .replaceDraft(address, newer, null);
      sibling.composer.recordComposerAuthoredEdit(address);
      expect(
        sibling.composer.readComposerDraftSnapshot(address).draftId,
      ).not.toBe(draftId);
      if (matchingEdit) {
        await main.flush();
        sibling.composer.useComposerDraftStore
          .getState()
          .replaceDraft(address, MESSAGE_CONTENT, null);
        sibling.composer.recordComposerAuthoredEdit(address);
      }
    }
    await main.flush();
    await ledger.store.flushChatDraftsAtQuit((drafts) =>
      main.service.removeSubmittedDraftVersions(drafts),
    );
    await ledger.close();
    await main.quit();

    const restartedMain = await DesktopStateTestMain.createIn(
      main.directory,
      new DesktopStateTestAuthSession(),
      nodeDesktopStateFs,
    );
    harness.preferences = restartedMain;
    const restartedLedger = await LandingSendsTestMain.attach(
      restartedMain.service,
      main.directory,
      new ManualSendsClock(),
    );
    harness.retirements = restartedLedger;
    const replacement = await openRenderer(
      restartedMain,
      restartedLedger,
      "w2",
    );
    confirmTaskMessage(replacement, messageId);
    const reopened = replacement.composer.readComposerDraftSnapshot(address);
    if (siblingEdit) {
      expect(reopened.draftId).not.toBe(draftId);
      expect(reopened.content).toEqual(matchingEdit ? MESSAGE_CONTENT : newer);
    } else {
      expect(reopened.draftId).toBeNull();
    }
  },
);

it("writes the send association when only the primary ledger becomes writable at quit", async () => {
  const { main, ledger, renderer } = await start();
  renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, MESSAGE_CONTENT, null);
  const { draftId } = renderer.composer.readComposerDraftSnapshot(address);
  await main.flush();
  if (draftId === null) throw new Error("expected a draft");
  let primaryWritable = false;
  let primaryWritesAfterRecovery = 0;
  const writeFile = ledger.fs.writeFile.bind(ledger.fs);
  vi.spyOn(ledger.fs, "writeFile").mockImplementation((path, data) => {
    if (primaryWritable && path.endsWith("/landing-sends.json.tmp")) {
      primaryWritesAfterRecovery++;
      return writeFile(path, data);
    }
    throw new Error("association write refused");
  });
  const messageId = dispatchCaptured(renderer);
  renderer.composer.detachComposerDraftAfterDispatch(address);
  await main.flush();
  primaryWritable = true;
  await ledger.store.flushChatDraftsAtQuit((drafts) =>
    main.service.removeSubmittedDraftVersions(drafts),
  );
  await ledger.close();
  await main.quit();

  const restartedMain = await DesktopStateTestMain.createIn(
    main.directory,
    new DesktopStateTestAuthSession(),
    nodeDesktopStateFs,
  );
  harness.preferences = restartedMain;
  const restartedLedger = await LandingSendsTestMain.attach(
    restartedMain.service,
    main.directory,
    new ManualSendsClock(),
  );
  harness.retirements = restartedLedger;
  const replacement = await openRenderer(restartedMain, restartedLedger, "w2");
  confirmTaskMessage(replacement, messageId);
  expect(restartedLedger.store.retiredState(draftId)).toBe("retired");
  expect(primaryWritesAfterRecovery).toBeGreaterThan(0);
});

it("saves an unseen sibling edit and removes the taken ID in the Quit fallback", async () => {
  const { main, ledger, renderer: sibling } = await start();
  sibling.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, MESSAGE_CONTENT, null);
  sibling.composer.recordComposerAuthoredEdit(address);
  await main.flush();
  const { draftId } = sibling.composer.readComposerDraftSnapshot(address);
  const release = parkComposerProjection(main, "w2");
  const sender = await openRenderer(main, ledger, "w2");
  const newer = {
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "still unsent" }] },
    ],
  };
  sibling.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, newer, null);
  sibling.composer.recordComposerAuthoredEdit(address);
  await main.flush();
  expect(sender.composer.readComposerDraftSnapshot(address).content).toEqual(
    MESSAGE_CONTENT,
  );
  expect(sibling.composer.readComposerDraftSnapshot(address).draftId).toBe(
    draftId,
  );

  vi.spyOn(ledger.fs, "writeFile").mockImplementation(() => {
    throw Object.assign(new Error("send ledger write refused"), {
      code: "EACCES",
    });
  });
  dispatchCaptured(sender);
  release();
  await ledger.store.flushChatDraftsAtQuit((drafts) =>
    main.service.removeSubmittedDraftVersions(drafts),
  );
  await ledger.close();
  await main.quit();
  const restarted = await DesktopStateTestMain.createIn(
    main.directory,
    new DesktopStateTestAuthSession(),
    nodeDesktopStateFs,
  );
  harness.preferences = restarted;
  const active = await LandingSendsTestMain.attach(
    restarted.service,
    restarted.directory,
    new ManualSendsClock(),
  );
  harness.retirements = active;
  const reopened = await openRenderer(restarted, active, "w3");
  const row = reopened.composer.readComposerDraftSnapshot(address);
  expect(row.content).toEqual(newer);
  expect(row.draftId).not.toBe(draftId);
});
