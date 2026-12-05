import { expect, it, onTestFinished } from "vitest";
import type { DraftDocument } from "@traycer/protocol/host";
import type { DesktopPerWindowStatePatch } from "@/lib/windows/types";
import { landingDraftContentFingerprint } from "@traycer-clients/shared/landing-send-operations";
import { DesktopStateTestMain } from "./desktop-state-test-bridge";
import { launchDesktopDraftWindow } from "./desktop-draft-window";
import { LandingSendsTestMain } from "./landing-sends-test-main";
import { ManualSendsClock } from "./undelivered-sends-test-main";
import {
  realDraftImagesMain,
  type RealDraftImagesMain,
} from "@/lib/composer/__tests__/real-draft-images-main";
import { MESSAGE_CONTENT } from "@/lib/sandboxes/__tests__/pending-send-fixtures";

async function openLandingWindow(
  main: {
    readonly preferences: DesktopStateTestMain;
    readonly ledger: LandingSendsTestMain;
    readonly images: RealDraftImagesMain;
  },
  id: string,
  waitForWrite: (
    patch: DesktopPerWindowStatePatch,
  ) => Promise<void> | undefined,
) {
  await launchDesktopDraftWindow(main.preferences, id, main.images);
  const port = main.ledger.openWindow(id);
  const sends = await import("@/lib/persist/landing-sends-port");
  const store = await import("@/stores/home/landing-draft-store");
  const { createDesktopPerWindowProjectionBridge } =
    await import("@/lib/windows/per-window-projection-debounce");
  sends.installDesktopLandingSends(port.landingSends);
  const bridge = createDesktopPerWindowProjectionBridge({
    update: (patch) => {
      const waiting = waitForWrite(patch);
      return waiting === undefined
        ? port.updateWindowState(patch)
        : waiting.then(() => port.updateWindowState(patch));
    },
  });
  onTestFinished(() => bridge.dispose());
  store.setLandingDraftDesktopProjectionBridge(bridge);
  store.applyLandingDraftDesktopProjection(port.firstSnapshot());
  port.onSnapshot(store.applyLandingDraftDesktopProjection);
  return { bridge, port, sends, store };
}

it.each([
  ["retire", "save", "mirror"],
  ["retire", "mirror", "save"],
  ["save", "retire", "mirror"],
  ["save", "mirror", "retire"],
  ["mirror", "retire", "save"],
  ["mirror", "save", "retire"],
] as const)(
  "does not revive a home draft after %s, %s, %s",
  async (...order) => {
    const main = await DesktopStateTestMain.create();
    const ledger = await LandingSendsTestMain.attach(
      main.service,
      main.directory,
      new ManualSendsClock(),
    );
    onTestFinished(async () => {
      await ledger.close();
      await main.close();
    });
    const windows = {
      preferences: main,
      ledger,
      images: await realDraftImagesMain(main.directory, main.service),
    };
    const save = Promise.withResolvers<void>();
    const echo = Promise.withResolvers<void>();
    const parkedSave = Promise.withResolvers<void>();
    const parkedEcho = Promise.withResolvers<void>();
    let parkSave = false;
    const sender = await openLandingWindow(windows, "w1", (patch) => {
      if (!parkSave || patch.landingDraftEdits === undefined) return undefined;
      parkedSave.resolve();
      return save.promise;
    });
    const draftId = "landing-draft";
    const senderStore = sender.store.useLandingDraftStore.getState();
    senderStore.createDraftWithId(draftId, null);
    senderStore.setDraftContent(draftId, MESSAGE_CONTENT, null);
    await sender.bridge.flush();
    const row = sender.port
      .firstSnapshot()
      .landingDrafts.find(({ id }) => id === draftId);
    if (row === undefined)
      throw new Error("expected the saved draft before Send");
    const stamp = {
      epicId: "created-epic",
      hostId: "host-a",
      accountId: "user-1",
      sentAt: 1,
      fingerprint: landingDraftContentFingerprint(row.content),
    };
    expect(sender.sends.stampLandingSend(draftId, stamp)).toBe("stamped");

    parkSave = true;
    senderStore.setDraftContent(draftId, MESSAGE_CONTENT, { from: 1, to: 1 });
    await parkedSave.promise;

    const sibling = await openLandingWindow(windows, "w2", (patch) => {
      if (patch.landingDraftEdits === undefined) return undefined;
      parkedEcho.resolve();
      return echo.promise;
    });
    const offered: DraftDocument = {
      draftId,
      kind: "landing",
      target: { epicId: null, chatId: null, blockId: null },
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
        content: MESSAGE_CONTENT,
        selection: null,
        runSettings: null,
        composerMode: "chat",
        blobHashes: [],
        closed: false,
      },
    };
    expect(
      sibling.store.applyLandingHostDocument(offered, MESSAGE_CONTENT),
    ).toBe(true);
    await parkedEcho.promise;

    for (const step of order) {
      switch (step) {
        case "retire":
          expect(
            sender.sends.settleLandingSend({
              draftId,
              stamp,
              outcome: "landed",
            }),
          ).toBe("settled");
          break;
        case "save":
          save.resolve();
          await sender.bridge.flush();
          break;
        case "mirror":
          echo.resolve();
          await sibling.bridge.flush();
          break;
      }
      await ledger.disk.flush();
    }
    expect(ledger.store.retiredState(draftId)).toBe("retired");
    expect(ledger.draftIds("w1")).toEqual([]);
    expect(ledger.draftIds("w2")).toEqual([]);
  },
);
