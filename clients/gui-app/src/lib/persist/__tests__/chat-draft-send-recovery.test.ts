import { expect, it, vi } from "vitest";
import { nodeDesktopStateFs } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestMain,
} from "./desktop-state-test-bridge";
import { launchDesktopDraftWindow } from "./desktop-draft-window";
import {
  FaultyLandingSendsFs,
  LandingSendsTestMain,
} from "./landing-sends-test-main";
import { ManualSendsClock } from "./undelivered-sends-test-main";
import { MESSAGE_CONTENT } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  address,
  createMirroredDraftDeliveryHarness,
  dispatchCaptured,
} from "./mirrored-draft-delivery-test-support";

import { confirmTaskMessage } from "./chat-draft-send-recovery.fixture";

const harness = createMirroredDraftDeliveryHarness();
const { openRenderer, start } = harness;

it.each(["index read", "ledger read", "ledger write", "all writes"] as const)(
  "dispatches and clears a task composer during a failed %s",
  async (fault) => {
    let directoryReadOnly = false;
    const earlier = await DesktopStateTestMain.createWithSessionAndFs(
      new DesktopStateTestAuthSession(),
      {
        ...nodeDesktopStateFs,
        writeFile: (path, data) =>
          directoryReadOnly
            ? Promise.reject(
                Object.assign(new Error("unwritable"), { code: "EACCES" }),
              )
            : nodeDesktopStateFs.writeFile(path, data),
      },
    );
    harness.preferences = earlier;
    let indexReadable = false;
    if (fault === "index read") {
      await launchDesktopDraftWindow(earlier, "before", null);
      await earlier.quit();
      harness.preferences = await DesktopStateTestMain.createIn(
        earlier.directory,
        new DesktopStateTestAuthSession(),
        {
          ...nodeDesktopStateFs,
          readFile: (path) =>
            !indexReadable && path.endsWith("/import.json")
              ? Promise.reject(
                  Object.assign(new Error("unreadable"), { code: "EACCES" }),
                )
              : nodeDesktopStateFs.readFile(path),
        },
      );
      expect(harness.preferences.service.clearFence()).toBeNull();
    }
    const main = harness.preferences;
    const ledger = await LandingSendsTestMain.attach(
      main.service,
      main.directory,
      new ManualSendsClock(),
    );
    harness.retirements = ledger;
    const renderer = await openRenderer(main, ledger, "w1");
    renderer.composer.useComposerDraftStore
      .getState()
      .replaceDraft(address, MESSAGE_CONTENT, null);
    renderer.composer.recordComposerAuthoredEdit(address);
    const { draftId } = renderer.composer.readComposerDraftSnapshot(address);
    if (draftId === null) throw new Error("expected the draft before sending");
    if (fault !== "index read") await main.flush();

    const readFile = ledger.fs.readFile.bind(ledger.fs);
    const read = vi.spyOn(ledger.fs, "readFile").mockImplementation((path) => {
      if (fault === "ledger read" && path.endsWith("/landing-sends.json"))
        throw Object.assign(new Error("unreadable"), { code: "EACCES" });
      return readFile(path);
    });
    if (fault === "ledger read") ledger.store.load();
    const writeFile = ledger.fs.writeFile.bind(ledger.fs);
    const write = vi
      .spyOn(ledger.fs, "writeFile")
      .mockImplementation((path, data) => {
        if (
          fault === "all writes" ||
          (fault === "ledger write" && path.endsWith("/landing-sends.json.tmp"))
        )
          throw Object.assign(new Error("unwritable"), { code: "EACCES" });
        writeFile(path, data);
      });
    directoryReadOnly = fault === "all writes";
    const messageId = dispatchCaptured(renderer);
    expect(renderer.session.sent.filter(({ kind }) => kind === "send")).toEqual(
      [expect.objectContaining({ messageId, content: MESSAGE_CONTENT })],
    );
    renderer.composer.detachComposerDraftAfterDispatch(address);
    expect(
      renderer.composer.readComposerDraftSnapshot(address).draftId,
    ).toBeNull();
    confirmTaskMessage(renderer, messageId);
    if (directoryReadOnly) {
      await main.flush();
      expect(ledger.view().deliveries).toMatchObject([{ draftId }]);
    }

    read.mockRestore();
    write.mockRestore();
    directoryReadOnly = false;
    indexReadable = true;
    await main.flush();
    ledger.clock.advance(1_000);
    expect(ledger.store.retiredState(draftId)).toBe("retired");
  },
);

it.each([
  "before delivery",
  "after delivery",
  "after Clear and delivery",
  "when writes first recover at quit",
] as const)(
  "does not restore the taken draft when main quits %s during a ledger write fault",
  async (quit) => {
    const { main, ledger, renderer } = await start();
    renderer.composer.useComposerDraftStore
      .getState()
      .replaceDraft(address, MESSAGE_CONTENT, null);
    const { draftId } = renderer.composer.readComposerDraftSnapshot(address);
    if (draftId === null) throw new Error("expected the draft before sending");
    await main.flush();

    const writeFile = ledger.fs.writeFile.bind(ledger.fs);
    const write = vi
      .spyOn(ledger.fs, "writeFile")
      .mockImplementation((path, data) => {
        if (
          quit === "when writes first recover at quit" ||
          path.endsWith("/landing-sends.json.tmp")
        )
          throw new Error("unable to write the send ledger");
        writeFile(path, data);
      });
    const messageId = dispatchCaptured(renderer);
    renderer.composer.detachComposerDraftAfterDispatch(address);
    if (quit === "after Clear and delivery")
      await main.service.clear({ requestId: "clear-with-chat-send-owed" });
    if (quit !== "before delivery") confirmTaskMessage(renderer, messageId);
    renderer.session.handle.dispose();
    ledger.closeWindow("w1");
    if (quit === "when writes first recover at quit") write.mockRestore();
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
    expect(
      replacement.composer.readComposerDraftSnapshot(address).draftId,
    ).toBeNull();
    if (quit === "when writes first recover at quit") {
      expect(restartedLedger.store.retiredState(draftId)).toBe("retired");
    }
    await restartedMain.flush();
    const reopened = await openRenderer(restartedMain, restartedLedger, "w3");
    expect(
      reopened.composer.readComposerDraftSnapshot(address).draftId,
    ).toBeNull();
  },
);

it("replays one-time host delivery after the send ledger becomes readable", async () => {
  const { main, ledger, renderer } = await start();
  renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, MESSAGE_CONTENT, null);
  const { draftId } = renderer.composer.readComposerDraftSnapshot(address);
  if (draftId === null) throw new Error("expected the draft");
  await main.flush();
  const messageId = dispatchCaptured(renderer);
  renderer.composer.detachComposerDraftAfterDispatch(address);
  renderer.session.handle.dispose();
  ledger.closeWindow("w1");
  await ledger.close();
  await main.quit();

  const restartedMain = await DesktopStateTestMain.createIn(
    main.directory,
    new DesktopStateTestAuthSession(),
    nodeDesktopStateFs,
  );
  harness.preferences = restartedMain;
  const readFile = ledger.fs.readFile.bind(ledger.fs);
  const read = vi
    .spyOn(FaultyLandingSendsFs.prototype, "readFile")
    .mockImplementation((path) => {
      if (path.endsWith("/landing-sends.json")) {
        throw Object.assign(new Error("unreadable send ledger"), {
          code: "EACCES",
        });
      }
      return readFile(path);
    });
  const reopened = await LandingSendsTestMain.attach(
    restartedMain.service,
    main.directory,
    new ManualSendsClock(),
  );
  harness.retirements = reopened;
  try {
    const replacement = await openRenderer(restartedMain, reopened, "w2");
    expect(reopened.store.retirementReady()).toBe(false);
    confirmTaskMessage(replacement, messageId);
  } finally {
    read.mockRestore();
  }
  reopened.clock.advance(1_000);
  expect(reopened.store.retirementReady()).toBe(true);
  expect(reopened.store.retiredState(draftId)).toBe("retired");
});

it("keeps Send eligible for a restored draft that main served before a later send-ledger read fault", async () => {
  const { main, ledger, renderer } = await harness.start();
  renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, MESSAGE_CONTENT, null);
  renderer.composer.recordComposerAuthoredEdit(address);
  const { draftId } = renderer.composer.readComposerDraftSnapshot(address);
  if (draftId === null) throw new Error("expected original draft");
  await main.flush();
  renderer.session.handle.dispose();
  ledger.closeWindow("w1");
  await ledger.close();
  await main.quit();

  const restarted = await DesktopStateTestMain.createIn(
    main.directory,
    new DesktopStateTestAuthSession(),
    nodeDesktopStateFs,
  );
  harness.preferences = restarted;
  const sends = await LandingSendsTestMain.attach(
    restarted.service,
    main.directory,
    new ManualSendsClock(),
  );
  harness.retirements = sends;
  const replacement = await harness.openRenderer(restarted, sends, "w2");
  expect(replacement.composer.readComposerDraftSnapshot(address)).toMatchObject(
    { draftId, content: MESSAGE_CONTENT },
  );
  expect(sends.store.retiredState(draftId)).toBe("live");
  const readFile = sends.fs.readFile.bind(sends.fs);
  const read = vi.spyOn(sends.fs, "readFile").mockImplementation((path) => {
    if (path.endsWith("/landing-sends.json"))
      throw Object.assign(new Error("unreadable"), { code: "EACCES" });
    return readFile(path);
  });
  try {
    sends.store.load();
    expect(sends.store.retirementReady()).toBe(false);
    const messageId = dispatchCaptured(replacement);
    expect(replacement.session.sent).toContainEqual(
      expect.objectContaining({
        kind: "send",
        messageId,
        content: MESSAGE_CONTENT,
      }),
    );
  } finally {
    read.mockRestore();
  }
});
