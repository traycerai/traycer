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
      await ledger.store.flushChatDraftsAtQuit((drafts) =>
        main.service.removeSubmittedDraftVersions(drafts),
      );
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

it.each([
  "submitted version",
  "submitted before admission",
  "newer sibling edit",
  "newer sibling edit with matching text",
] as const)(
  "keeps only unsent content at Quit with both association writes refused ($0)",
  async (scenario) => {
    const { main, ledger, renderer } = await start();
    renderer.composer.useComposerDraftStore
      .getState()
      .replaceDraft(address, MESSAGE_CONTENT, null);
    const { draftId } = renderer.composer.readComposerDraftSnapshot(address);
    const matchingEdit = scenario === "newer sibling edit with matching text";
    const siblingEdit = matchingEdit || scenario === "newer sibling edit";
    if (matchingEdit || scenario === "submitted before admission") {
      expect(
        renderer.mirror.captureComposerDraftDeliveries(address, "host-a")
          .draftDeliveries?.[0],
      ).toMatchObject({ sentRevision: 0 });
    } else {
      await main.flush();
    }
    vi.spyOn(ledger.fs, "writeFile").mockImplementation(() => {
      throw new Error("both association files refuse writes");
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
      expect(sibling.composer.readComposerDraftSnapshot(address).draftId).toBe(
        draftId,
      );
      if (matchingEdit) {
        await main.flush();
        sibling.composer.useComposerDraftStore
          .getState()
          .replaceDraft(address, MESSAGE_CONTENT, null);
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
      expect(reopened).toMatchObject({
        draftId,
        content: matchingEdit ? MESSAGE_CONTENT : newer,
      });
    } else {
      expect(reopened.draftId).toBeNull();
    }
  },
);

it("replays one-time host delivery after an unread recovery file becomes readable", async () => {
  const { main, ledger, renderer } = await start();
  renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, MESSAGE_CONTENT, null);
  const { draftId } = renderer.composer.readComposerDraftSnapshot(address);
  if (draftId === null) throw new Error("expected the draft");
  await main.flush();
  ledger.fs.failNext = "write";
  const messageId = dispatchCaptured(renderer);
  renderer.composer.detachComposerDraftAfterDispatch(address);
  expect(
    ledger.fs
      .readdir(main.directory)
      .filter((name) => /^chat-draft-send-.*\.json$/u.test(name)),
  ).toHaveLength(1);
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
      if (path.includes("/chat-draft-send-")) {
        throw Object.assign(new Error("unreadable recovery record"), {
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
    const messageId = dispatchCaptured(sender);
    sender.composer.detachComposerDraftAfterDispatch(address);

    const sibling = await openRenderer(main, ledger, "w2");
    await sibling.mirror.applyIncomingDraftDocument({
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
        content: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "old host echo" }],
            },
          ],
        },
        selection: null,
        runSettings: null,
        composerMode: "chat",
        blobHashes: [],
        closed: false,
      },
    });
    expect([...parked]).toEqual(["w1", "w2"]);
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
