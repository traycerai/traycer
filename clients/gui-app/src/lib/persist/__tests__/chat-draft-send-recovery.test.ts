import { expect, it, vi } from "vitest";
import { nodeDesktopStateFs } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestMain,
} from "./desktop-state-test-bridge";
import { launchDesktopDraftWindow } from "./desktop-draft-window";
import { LandingSendsTestMain } from "./landing-sends-test-main";
import { ManualSendsClock } from "./undelivered-sends-test-main";
import { MESSAGE_CONTENT } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  address,
  base,
  createMirroredDraftDeliveryHarness,
  dispatchCaptured,
  type Renderer,
} from "./mirrored-draft-delivery-test-support";

const harness = createMirroredDraftDeliveryHarness();
const { openRenderer, start } = harness;

function confirmTaskMessage(renderer: Renderer, messageId: string): void {
  renderer.session.callbacks().onMessageDeliveryChanged({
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
}

it.each(["index read", "ledger read", "ledger write", "all writes"] as const)(
  "dispatches and clears a task composer during a failed %s",
  async (fault) => {
    const earlier = await DesktopStateTestMain.create();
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
    const messageId = dispatchCaptured(renderer);
    expect(renderer.session.sent.filter(({ kind }) => kind === "send")).toEqual(
      [expect.objectContaining({ messageId, content: MESSAGE_CONTENT })],
    );
    renderer.composer.detachComposerDraftAfterDispatch(address);
    expect(
      renderer.composer.readComposerDraftSnapshot(address).draftId,
    ).toBeNull();
    confirmTaskMessage(renderer, messageId);

    read.mockRestore();
    write.mockRestore();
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
  "recovers the draft association when main quits %s during a ledger write fault",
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
    if (quit === "when writes first recover at quit") {
      write.mockRestore();
      ledger.store.flushChatSendRecovery();
    }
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
    if (quit === "before delivery") {
      expect(
        replacement.composer.readComposerDraftSnapshot(address).draftId,
      ).toBe(draftId);
      confirmTaskMessage(replacement, messageId);
    }
    expect(restartedLedger.store.retiredState(draftId)).toBe("retired");
    await restartedMain.flush();
    const reopened = await openRenderer(restartedMain, restartedLedger, "w3");
    expect(
      reopened.composer.readComposerDraftSnapshot(address).draftId,
    ).toBeNull();
  },
);
