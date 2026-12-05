import type { DraftRuntime } from "@/stores/home/draft-runtime-registry";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ImageBytes } from "@/lib/attachments/image-bytes";
import { createHash } from "node:crypto";
import type { BrowserAnnotationRecord } from "@/lib/browser-view/annotation/browser-annotation-record";
import type { DesktopPerWindowProjectionBridge } from "@/lib/windows/per-window-projection-debounce";
import type { DesktopPerWindowSnapshot } from "@/lib/windows/types";
import { fileNodeAttrs } from "@/lib/composer/__tests__/file-attachment-fixtures";
import { mkdir, readFile, rename, rmdir } from "node:fs/promises";
import { join } from "node:path";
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
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  address,
  base,
  createMirroredDraftDeliveryHarness,
  dispatchCaptured,
  parkComposerProjection,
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
    sender.composer.recordComposerAuthoredEdit(address);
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

const refusedAttachmentHash = "a".repeat(64);

it.each([
  { outcome: "after a shown notice gets durable custody", attachment: null },
  {
    outcome: "after a displaced image is cleared",
    attachment: {
      type: "imageAttachment",
      attrs: {
        id: "image-1",
        hash: refusedAttachmentHash,
        fileName: "example.png",
        size: 5,
        mimeType: "image/png",
      },
    },
  },
  {
    outcome: "after a displaced file is saved",
    attachment: {
      type: "fileAttachment",
      attrs: { ...fileNodeAttrs({ hash: refusedAttachmentHash }) },
    },
  },
  { outcome: "after Clear", attachment: null },
  { outcome: "cleared while displaced", attachment: null },
] satisfies { outcome: string; attachment: JsonContent | null }[])(
  "removes the refused prompt from the persisted send ledger $outcome",
  async ({ outcome, attachment }) => {
    const { main, ledger, renderer } = await start();
    const path = join(main.directory, "landing-sends.json");
    const store = renderer.session.handle.store;
    const content =
      attachment === null
        ? MESSAGE_CONTENT
        : {
            type: "doc",
            content: [
              { type: "paragraph", content: [attachment] },
              ...(MESSAGE_CONTENT.content ?? []),
            ],
          };
    renderer.composer.useComposerDraftStore
      .getState()
      .replaceDraft(address, content, null);
    await main.flush();
    const { draftId } = renderer.composer.readComposerDraftSnapshot(address);
    if (draftId === null) throw new Error("expected a draft");
    const sent = store.getState().sendMessage({
      content,
      settings: PICKED_SETTINGS,
      sender: { type: "user", userId: "account-a" },
      attachments: [],
      deliveryPolicy: "auto",
      restore: {
        content,
        browserAnnotations: [],
        ...renderer.mirror.captureComposerDraftDeliveries(address, "host-a"),
      },
    });
    if (sent === null) throw new Error("expected Send");
    const { messageId } = sent;
    const action = Object.values(store.getState().pendingActions).find(
      (pending) => pending.messageId === messageId,
    );
    if (action === undefined) throw new Error("expected a pending send");
    await main.flush();

    const newer = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "another task" }],
        },
      ],
    };
    if (outcome !== "after Clear") {
      renderer.composer.useComposerDraftStore
        .getState()
        .replaceDraft(address, newer, null);
      renderer.composer.recordComposerAuthoredEdit(address);
      await main.flush();
    } else {
      await main.service.clear({ requestId: "clear-before-refusal" });
      expect(await readFile(path, "utf8")).toContain(messageId);
    }
    renderer.session.callbacks().onActionAck({
      ...base,
      kind: "actionAck",
      clientActionId: action.clientActionId,
      action: "send",
      status: "rejected",
      reason: "host refused the message",
      code: "SEND_REFUSED",
      backgroundStopTaskIds: [],
      token: null,
    });
    if (
      outcome === "after a shown notice gets durable custody" ||
      attachment !== null
    ) {
      expect(await readFile(path, "utf8")).toContain(messageId);
      store.getState().stateFailedSendRestoration(action.clientActionId);
      const notice = store
        .getState()
        .errorNotices.find(
          (notice) =>
            notice.clientActionId === action.clientActionId &&
            notice.message.includes("fix the login bug"),
        );
      if (notice === undefined)
        throw new Error("expected the displaced prompt notice");
      store.getState().markNoticeDelivered(notice);
      if (attachment === null) {
        expect(await readFile(path, "utf8")).toContain(messageId);
        await payDisplacedInSibling({
          main,
          ledger,
          renderer,
          actionId: action.clientActionId,
          windowId: "w1",
          holdNotice: false,
        });
      } else {
        expect(
          store.getState().lastCopyPrompts[action.clientActionId]?.content,
        ).toEqual(content);
        expect(
          ledger.store.chatDraftRootHashes().has(refusedAttachmentHash),
        ).toBe(true);
        expect(await readFile(path, "utf8")).toContain(refusedAttachmentHash);
        expect(ledger.view().deliveries).toEqual([]);
        if (outcome === "after a displaced file is saved") {
          const landing = await import("@/stores/home/landing-draft-store");
          const { createDesktopPerWindowProjectionBridge } =
            await import("@/lib/windows/per-window-projection-debounce");
          const window = ledger.openWindow("recovery");
          const bridge = createDesktopPerWindowProjectionBridge({
            update: window.updateWindowState,
          });
          landing.setLandingDraftDesktopProjectionBridge(bridge);
          landing.applyLandingDraftDesktopProjection(window.firstSnapshot());
          const saved = Promise.withResolvers<void>();
          const notice = window.landingSends.onChange((view) => {
            if (view?.deliveries.some((row) => row.draftId === draftId))
              saved.resolve();
          });
          harness.cleanup.push(() => {
            notice.dispose();
            bridge.dispose();
          });
          renderer.session.handle.dispose();
          await saved.promise;
          expect(
            JSON.stringify(window.firstSnapshot().landingDrafts),
          ).toContain(refusedAttachmentHash);
        } else {
          await main.service.clear({
            requestId: "clear-after-attachment-refusal",
          });
        }
        expect(
          ledger.store.chatDraftRootHashes().has(refusedAttachmentHash),
        ).toBe(false);
      }
    } else if (outcome === "cleared while displaced") {
      expect(await readFile(path, "utf8")).toContain(messageId);
      await main.service.clear({ requestId: "clear-after-refusal" });
    }
    await main.flush();
    await ledger.close();
    const reopened = await LandingSendsTestMain.attach(
      main.service,
      main.directory,
      new ManualSendsClock(),
    );
    harness.retirements = reopened;
    expect(reopened.store.retiredState(draftId)).toBe("retired");
    expect(reopened.view().deliveries).toMatchObject([{ draftId }]);
    const file = await readFile(path, "utf8");
    expect(file).not.toContain(messageId);
    expect(file).not.toContain("fix the login bug");
    const fresh = await openRenderer(main, reopened, "w2");
    const draft = fresh.composer.readComposerDraftSnapshot(address);
    if (
      outcome === "after a shown notice gets durable custody" ||
      outcome === "after a displaced file is saved"
    ) {
      expect(draft.content).toEqual(newer);
    } else {
      expect(draft.draftId).toBeNull();
    }
  },
);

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

it("preserves the independently authored row when a refused take has separate saved hand-back", async () => {
  let composerWritesRefused = false;
  const main = await DesktopStateTestMain.createWithSessionAndFs(
    new DesktopStateTestAuthSession(),
    {
      ...nodeDesktopStateFs,
      writeFile: (path, data) =>
        composerWritesRefused && path.includes("/composer-drafts-by-task.")
          ? Promise.reject(
              Object.assign(new Error("composer file write refused"), {
                code: "EACCES",
              }),
            )
          : nodeDesktopStateFs.writeFile(path, data),
    },
  );
  harness.preferences = main;
  const sends = await LandingSendsTestMain.attach(
    main.service,
    main.directory,
    new ManualSendsClock(),
  );
  harness.retirements = sends;
  const sender = await harness.openRenderer(main, sends, "w1");
  sender.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, MESSAGE_CONTENT, null);
  sender.composer.recordComposerAuthoredEdit(address);
  await main.flush();
  const { draftId } = sender.composer.readComposerDraftSnapshot(address);
  if (draftId === null) throw new Error("expected a sent draft");
  const submitted = sender.mirror.captureComposerDraftDeliveries(
    address,
    "host-a",
  ).draftDeliveries;
  expect(submitted?.[0]?.source).toBeDefined();
  const messageId = "sandbox-take-with-sibling-edit";
  const scope = {
    epicId: address.epicId,
    chatId: messageId,
    accountId: "account-a",
    hostId: "host-a",
  };
  const sibling = await harness.openRenderer(main, sends, "w2");
  composerWritesRefused = true;
  const later = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: "unsent sibling typing" }],
      },
    ],
  };
  sibling.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, later, null);
  sibling.composer.recordComposerAuthoredEdit(address);
  await main.flush();
  const bridge = sends.openWindow("w1").landingSends;
  expect(
    bridge.call({
      kind: "track-chat-draft-send",
      send: {
        ...scope,
        messageId,
        sandboxReservation: messageId,
        drafts: [...(submitted ?? [])],
      },
    }),
  ).toMatchObject({ kind: "chat-draft-send-tracked" });
  await main.flush();
  const before = await harness.openRenderer(main, sends, "w3");
  expect(before.composer.readComposerDraftSnapshot(address)).toMatchObject({
    content: later,
  });
  expect(before.composer.readComposerDraftSnapshot(address).draftId).not.toBe(
    draftId,
  );
  expect(
    bridge.call({
      kind: "finish-sandbox-draft-return",
      sandboxSendId: messageId,
      accountId: scope.accountId,
    }),
  ).toMatchObject({ kind: "chat-draft-send-settled", returned: "saved" });
  await sends.close();
  await main.quit();

  const restarted = await DesktopStateTestMain.createIn(
    main.directory,
    new DesktopStateTestAuthSession(),
    nodeDesktopStateFs,
  );
  harness.preferences = restarted;
  const active = await LandingSendsTestMain.attach(
    restarted.service,
    main.directory,
    new ManualSendsClock(),
  );
  harness.retirements = active;
  const reopened = await harness.openRenderer(restarted, active, "w4");
  expect(reopened.composer.readComposerDraftSnapshot(address).content).toEqual(
    later,
  );
});

async function openChatWithMainAuth() {
  window.localStorage.clear();
  const session = new DesktopStateTestAuthSession();
  const main = await DesktopStateTestMain.createWithSession(session);
  harness.preferences = main;
  const ledger = await LandingSendsTestMain.attachWithDraftAccount(
    main.service,
    main.directory,
    new ManualSendsClock(),
    session,
  );
  harness.retirements = ledger;
  main.setSignedIn("account-a", "a@example.test");
  const renderer = await openRenderer(main, ledger, "w1");
  return { main, ledger, renderer, session };
}

it("admits an edit and sends once while the same account is unverified, then restores on refusal", async () => {
  const { main, ledger, renderer, session } = await openChatWithMainAuth();
  session.set({ ...session.get(), status: "unverified" });
  const { useAuthStore } = await import("@/stores/auth/auth-store");
  useAuthStore.setState({ status: "unverified" });

  renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, MESSAGE_CONTENT, null);
  renderer.composer.recordComposerAuthoredEdit(address);
  const original = renderer.composer.readComposerDraftSnapshot(address);
  expect(original.draftEditId).toEqual(expect.any(String));
  await main.flush();

  const messageId = dispatchCaptured(renderer);
  const sends = renderer.session.sent.filter((frame) => frame.kind === "send");
  expect(sends).toMatchObject([{ messageId, content: MESSAGE_CONTENT }]);
  const [wire] = sends;
  renderer.session.callbacks().onActionAck({
    ...base,
    kind: "actionAck",
    action: "send",
    status: "rejected",
    clientActionId: wire.clientActionId,
    code: "SEND_REFUSED",
    reason: "Refused",
    backgroundStopTaskIds: [],
    token: null,
  });
  await main.flush();
  const replacement = await openRenderer(main, ledger, "w2");
  const returned = replacement.composer.readComposerDraftSnapshot(address);
  expect(returned.content).toEqual(MESSAGE_CONTENT);
  expect(returned.draftId).toEqual(expect.any(String));
  expect(returned.draftId).not.toBe(original.draftId);
});

it.each(["signed-in", "unverified", "signing-in", "signed-out"])(
  "refuses stale composer edits and sends when main is %s without the editor's account",
  async (status) => {
    const { main, renderer, session } = await openChatWithMainAuth();
    const source = renderer.composer.useComposerDraftStore;
    source.getState().replaceDraft(address, MESSAGE_CONTENT, null);
    await main.flush();

    switch (status) {
      case "signed-in":
        main.setSignedIn("account-b", "b@example.test");
        break;
      case "unverified":
        main.setSignedIn("account-b", "b@example.test");
        session.set({ ...session.get(), status: "unverified" });
        break;
      case "signing-in":
        main.setSigningIn();
        break;
      case "signed-out":
        main.setSignedOut();
        break;
    }
    renderer.composer.recordComposerAuthoredEdit(address);
    expect(
      renderer.composer.readComposerDraftSnapshot(address).draftEditId,
    ).toBeUndefined();
    const result = renderer.session.handle.store
      .getState()
      .sendSeededUserMessage({
        messageId: "stale-session-message",
        clientActionId: "stale-session-action",
        sender: { type: "user", userId: "account-a" },
        content: MESSAGE_CONTENT,
        settings: PICKED_SETTINGS,
        worktreeIntent: null,
        ...renderer.mirror.captureComposerDraftDeliveries(address, "host-a"),
      });
    expect(result).toBeNull();
    expect(
      renderer.session.sent.filter((frame) => frame.kind === "send"),
    ).toEqual([]);
  },
);

async function payDisplacedInSibling({
  main,
  ledger,
  renderer,
  actionId,
  windowId,
  holdNotice,
}: {
  readonly main: DesktopStateTestMain;
  readonly ledger: LandingSendsTestMain;
  readonly renderer: Renderer;
  readonly actionId: string;
  readonly windowId: string;
  readonly holdNotice: boolean;
}): Promise<void> {
  if (holdNotice) ledger.hold(windowId);
  const sibling = await openRenderer(main, ledger, "w4");
  const state = sibling.session.handle.store.getState();
  const notice = state.errorNotices.find(
    (entry) => entry.clientActionId === actionId,
  );
  if (notice === undefined)
    throw new Error("expected sibling's recovery notice");
  expect(state.lastCopyPrompts[actionId]?.content).toEqual(MESSAGE_CONTENT);
  state.markNoticeDelivered(notice);
  expect(ledger.view().deliveries).toEqual([]);
  const window = ledger.openWindow("recovery-sibling");
  sibling.port.installDesktopLandingSends(window.landingSends);
  const landing = await import("@/stores/home/landing-draft-store");
  const { createDesktopPerWindowProjectionBridge } =
    await import("@/lib/windows/per-window-projection-debounce");
  const { startHeldChatDraftTakes } =
    await import("@/lib/epics/held-chat-draft-takes");
  const bridge = createDesktopPerWindowProjectionBridge({
    update: window.updateWindowState,
  });
  landing.setLandingDraftDesktopProjectionBridge(bridge);
  landing.applyLandingDraftDesktopProjection(window.firstSnapshot());
  const stop = startHeldChatDraftTakes({ clientFor: () => null });
  try {
    await vi.waitFor(() => {
      expect(window.firstSnapshot().landingDrafts).toHaveLength(1);
      expect(ledger.view().deliveries).toHaveLength(1);
    });
    await bridge.flush();
  } finally {
    stop();
    bridge.dispose();
  }
  const first = renderer.session.handle.store;
  if (!holdNotice) {
    await vi.waitFor(() =>
      expect(first.getState().lastCopyPrompts[actionId]).toBeUndefined(),
    );
  } else {
    expect(first.getState().lastCopyPrompts[actionId]?.content).toEqual(
      MESSAGE_CONTENT,
    );
  }
  Reflect.set(globalThis, "runnerHost", { windows: { windowId } });
}

const recoveryRestartScenarios = [
  "restart after recovery save",
  "restart after recovery edit",
  "restart after recovery delete",
] as const;

type RecoveryRestartScenario = (typeof recoveryRestartScenarios)[number];

function isRecoveryRestartScenario(
  value: string,
): value is RecoveryRestartScenario {
  return recoveryRestartScenarios.some((scenario) => scenario === value);
}

const recoveryProjectionRaces = [
  "sibling pays during projection",
  "account changes during projection",
  "clear during projection",
  "claim write fails",
  ...recoveryRestartScenarios,
] as const;

type RecoveryProjectionRace = (typeof recoveryProjectionRaces)[number];

function isRecoveryProjectionRace(
  value: string,
): value is RecoveryProjectionRace {
  return recoveryProjectionRaces.some((race) => race === value);
}

async function changeRecoveryWriteAuthority({
  scenario,
  main,
  ledger,
  renderer,
  actionId,
  windowId,
}: {
  readonly scenario: RecoveryProjectionRace;
  readonly main: DesktopStateTestMain;
  readonly ledger: LandingSendsTestMain;
  readonly renderer: Renderer;
  readonly actionId: string;
  readonly windowId: string;
}): Promise<void> {
  switch (scenario) {
    case "sibling pays during projection":
      await payDisplacedInSibling({
        main,
        ledger,
        renderer,
        actionId,
        windowId,
        holdNotice: true,
      });
      return;
    case "account changes during projection":
      main.setSignedIn("account-b", "b@example.test");
      expect(
        renderer.port.readDesktopDisplacedChatDrafts({
          accountId: "account-a",
          hostId: "host-a",
          ...address,
        }),
      ).toEqual([]);
      return;
    case "clear during projection":
      await main.service.clear({
        requestId: "clear-during-recovery-projection",
      });
      return;
    case "claim write fails":
      ledger.fs.failNext = "write";
      return;
    case "restart after recovery save":
    case "restart after recovery edit":
    case "restart after recovery delete":
      return;
  }
}

async function checkParkedRecoveryProjection({
  scenario,
  main,
  ledger,
  renderer,
  actionId,
  windowId,
  firstSnapshot,
  bridge,
  release,
}: {
  readonly scenario: RecoveryProjectionRace;
  readonly main: DesktopStateTestMain;
  readonly ledger: LandingSendsTestMain;
  readonly renderer: Renderer;
  readonly actionId: string;
  readonly windowId: string;
  readonly firstSnapshot: () => DesktopPerWindowSnapshot;
  readonly bridge: DesktopPerWindowProjectionBridge;
  readonly release: () => void;
}): Promise<void> {
  expect(firstSnapshot().landingDrafts).toEqual([]);
  expect(ledger.view().deliveries).toEqual([]);
  await changeRecoveryWriteAuthority({
    scenario,
    main,
    ledger,
    renderer,
    actionId,
    windowId,
  });
  release();
  await bridge.flush();
  if (isRecoveryRestartScenario(scenario)) {
    await checkRecoveryRestart({
      scenario,
      main,
      ledger,
      actionId,
      windowId,
      firstSnapshot,
      bridge,
    });
  } else {
    expect(firstSnapshot().landingDrafts).toEqual([]);
    if (scenario === "account changes during projection") {
      const replacement = await openRenderer(main, ledger, windowId);
      const incoming = await import("@/stores/home/landing-draft-store");
      incoming.applyLandingDraftDesktopProjection(firstSnapshot());
      expect(incoming.useLandingDraftStore.getState().drafts).toEqual([]);
      expect(
        replacement.port.readDesktopDisplacedChatDrafts({
          accountId: "account-a",
          hostId: "host-a",
          ...address,
        }),
      ).toEqual([]);
    }
    if (scenario === "claim write fails")
      expect(
        renderer.port.readDesktopDisplacedChatDrafts({
          accountId: "account-a",
          hostId: "host-a",
          ...address,
        }),
      ).toMatchObject([{ actionId }]);
  }
}

async function checkRecoveryRestart({
  scenario,
  main,
  ledger,
  actionId,
  windowId,
  firstSnapshot,
  bridge,
}: {
  readonly scenario: RecoveryRestartScenario;
  readonly main: DesktopStateTestMain;
  readonly ledger: LandingSendsTestMain;
  readonly actionId: string;
  readonly windowId: string;
  readonly firstSnapshot: () => DesktopPerWindowSnapshot;
  readonly bridge: DesktopPerWindowProjectionBridge;
}): Promise<void> {
  const saved = firstSnapshot().landingDrafts.at(0);
  if (saved === undefined) throw new Error("expected the saved recovery");
  expect(JSON.stringify(saved.content)).toContain("fix the login bug");
  expect(ledger.view().deliveries).toEqual([]);
  const originalFile = join(main.directory, "landing-sends.json");
  expect(await readFile(originalFile, "utf8")).toContain('"recoveryWrite"');
  const write = ledger.fs.writeFile.bind(ledger.fs);
  const refuseSettlement = vi
    .spyOn(ledger.fs, "writeFile")
    .mockImplementation((path, data) => {
      if (data.includes('"returned":"saved"'))
        throw Object.assign(new Error("cannot persist recovery settlement"), {
          code: "EACCES",
        });
      write(path, data);
    });
  harness.cleanup.push(() => refuseSettlement.mockRestore());

  const landing = await import("@/stores/home/landing-draft-store");
  landing.applyLandingDraftDesktopProjection(firstSnapshot());
  const newer = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: "edited recovery" }],
      },
    ],
  };
  if (scenario === "restart after recovery edit")
    landing.useLandingDraftStore
      .getState()
      .setDraftContent(saved.id, newer, null);
  if (scenario === "restart after recovery delete")
    landing.useLandingDraftStore.getState().deleteDraft(saved.id);
  await bridge.flush();
  expect(await readFile(originalFile, "utf8")).toContain('"recoveryWrite"');

  const { restarted, reopened } = await restartImageLedger(main, ledger);
  const replacement = await openRenderer(restarted, reopened, "w5");
  const rows = reopened.openWindow(windowId).firstSnapshot().landingDrafts;
  if (scenario === "restart after recovery delete") {
    expect(rows).toEqual([]);
    expect(reopened.store.retiredState(saved.id)).toBe("retired");
  } else {
    expect(rows.map(({ id, content }) => ({ id, content }))).toEqual([
      {
        id: saved.id,
        content:
          scenario === "restart after recovery edit" ? newer : saved.content,
      },
    ]);
  }
  expect(
    replacement.session.handle.store.getState().lastCopyPrompts[actionId],
  ).toBeUndefined();
  expect(reopened.view().deliveries.filter(({ taken }) => taken)).toHaveLength(
    1,
  );
}

const appliedRecoveryMutations = [
  "edit applied recovery",
  "delete applied recovery",
  "edit applied recovery while ledger is held",
  "delete applied recovery while ledger is held",
] as const;
type AppliedRecoveryMutation = (typeof appliedRecoveryMutations)[number];
function isAppliedRecoveryMutation(
  value: string,
): value is AppliedRecoveryMutation {
  return appliedRecoveryMutations.some((mutation) => mutation === value);
}

const lostRecoveryTransitions = [
  "move after lost recovery confirmation",
  "send after lost recovery confirmation",
  "move while recovery ledger is held",
  "send while recovery ledger is held",
] as const;
type LostRecoveryTransition = (typeof lostRecoveryTransitions)[number];
function isLostRecoveryTransition(
  value: string,
): value is LostRecoveryTransition {
  return lostRecoveryTransitions.some((transition) => transition === value);
}

const partialRecoveryScenarios = [
  ...appliedRecoveryMutations,
  ...lostRecoveryTransitions,
  "clear with unwritten recovery confirmation",
  "sidecar",
  "recover image",
  "recover image after edit",
  "recover image with pending edit",
  "recover image with coalesced edit",
] as const;
type PartialRecoveryScenario = (typeof partialRecoveryScenarios)[number];

function isPartialRecoveryScenario(
  value: string,
): value is PartialRecoveryScenario {
  return partialRecoveryScenarios.some((scenario) => scenario === value);
}

const recoveryPng = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1]);
const recoveryImageHash = createHash("sha256")
  .update(recoveryPng)
  .digest("hex");
const recoveryWithImage: JsonContent = {
  ...MESSAGE_CONTENT,
  content: [
    ...(MESSAGE_CONTENT.content ?? []),
    {
      type: "paragraph",
      content: [
        {
          type: "imageAttachment",
          attrs: {
            id: "recoverable-attachment",
            hash: recoveryImageHash,
            fileName: "recovery.png",
            mimeType: "image/png",
            size: recoveryPng.length,
          },
        },
      ],
    },
  ],
};

async function mockRecoveryImage(bytes: ImageBytes | null): Promise<void> {
  const resolver = await import("@/lib/drafts/resolve-draft-image-bytes");
  const mocked = vi
    .spyOn(resolver, "resolveDraftImageBytes")
    .mockResolvedValue(bytes);
  harness.cleanup.push(() => mocked.mockRestore());
}

const heldOwnerEdit = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "owner text kept" }] },
  ],
};

async function confirmWithUnreadSendLedger({
  main,
  ledger,
  apply,
  token,
}: {
  readonly main: DesktopStateTestMain;
  readonly ledger: LandingSendsTestMain;
  readonly apply: () => Promise<unknown>;
  readonly token: string;
}): Promise<unknown> {
  const read = ledger.fs.readFile.bind(ledger.fs);
  const unavailable = vi
    .spyOn(ledger.fs, "readFile")
    .mockImplementation((path) => {
      if (path === join(main.directory, "landing-sends.json"))
        throw Object.assign(new Error("send ledger is unreadable"), {
          code: "EACCES",
        });
      return read(path);
    });
  try {
    ledger.store.load();
    expect(ledger.store.retirementReady()).toBe(false);
    try {
      return await apply();
    } catch (error) {
      const disk = await readFile(
        join(main.directory, "desktop-windows.json"),
        "utf8",
      );
      expect(disk).toContain(JSON.stringify(token));
      expect(ledger.view().deliveries).toEqual([]);
      throw error;
    }
  } finally {
    unavailable.mockRestore();
    ledger.store.load();
    expect(ledger.store.retirementReady()).toBe(true);
    expect(ledger.view().deliveries.filter(({ taken }) => taken)).toHaveLength(
      1,
    );
  }
}

interface MountedRecoveryOwner {
  readonly window: { readonly firstSnapshot: () => DesktopPerWindowSnapshot };
  readonly runtime: DraftRuntime;
  readonly bridge: DesktopPerWindowProjectionBridge;
  readonly deleteDraft: (id: string) => void;
  readonly release: () => void;
  readonly confirmationSent: Promise<void>;
  readonly releaseConfirmation: () => void;
  readonly mutationSaved: Promise<void>;
  readonly clearLocal: () => Promise<void>;
  readonly flushBeforeMove: () => Promise<void>;
  readonly flushBeforeSend: () => Promise<void>;
  readonly beginLandingSend: typeof import("@/lib/epics/held-landing-sends").beginLandingSend;
}

async function mountRecoveryOwner({
  restarted,
  reopened,
  windowId,
  cropHash,
  scenario,
}: {
  readonly restarted: DesktopStateTestMain;
  readonly reopened: LandingSendsTestMain;
  readonly windowId: string;
  readonly cropHash: string;
  readonly scenario: PartialRecoveryScenario;
}): Promise<MountedRecoveryOwner> {
  await openRenderer(restarted, reopened, windowId);
  const landing = await import("@/stores/home/landing-draft-store");
  const {
    createDesktopPerWindowProjectionBridge,
    setActiveDesktopPerWindowProjectionBridge,
    flushActiveDesktopPerWindowProjection,
  } = await import("@/lib/windows/per-window-projection-debounce");
  const { clearAllPersistedStores } = await import("@/lib/persist/wipe");
  const { beginLandingSend } = await import("@/lib/epics/held-landing-sends");
  const { draftRuntimeRegistry } =
    await import("@/stores/home/draft-runtime-registry");
  const window = reopened.openWindow(windowId);
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const confirmationSent = Promise.withResolvers<void>();
  const releaseConfirmation = Promise.withResolvers<void>();
  const mutationSaved = Promise.withResolvers<void>();
  let loseConfirmation = isLostRecoveryTransition(scenario);
  const holdLedgerForConfirmation =
    scenario === "move while recovery ledger is held" ||
    scenario === "send while recovery ledger is held";
  const holdLedgerForMutation =
    scenario === "edit applied recovery while ledger is held" ||
    scenario === "delete applied recovery while ledger is held";
  const parkConfirmation = isAppliedRecoveryMutation(scenario);
  harness.cleanup.push(() => {
    release.resolve();
    releaseConfirmation.resolve();
  });
  const bridge = createDesktopPerWindowProjectionBridge({
    update: async (patch) => {
      const edits = patch.landingDraftEdits ?? [];
      if (edits.some(({ kind }) => kind === "set")) {
        entered.resolve();
        await release.promise;
      }
      const recovery = edits.find(({ kind }) => kind === "confirm-recovery");
      const token: unknown =
        recovery !== undefined && "token" in recovery ? recovery.token : null;
      const appliedMutation =
        parkConfirmation &&
        edits.some(({ kind }) => kind === "set" || kind === "remove");
      if (edits.length === 1 && typeof token === "string") {
        confirmationSent.resolve();
        if (loseConfirmation) {
          loseConfirmation = false;
          if (holdLedgerForConfirmation)
            return confirmWithUnreadSendLedger({
              main: restarted,
              ledger: reopened,
              token,
              apply: () => window.updateWindowState(patch),
            });
          throw new Error("recovery confirmation did not reach main");
        }
        if (parkConfirmation) await releaseConfirmation.promise;
      }
      try {
        if (appliedMutation && holdLedgerForMutation) {
          if (typeof token !== "string")
            throw new Error("expected the owner's recovery confirmation");
          return await confirmWithUnreadSendLedger({
            main: restarted,
            ledger: reopened,
            token,
            apply: () => window.updateWindowState(patch),
          });
        }
        return await window.updateWindowState(patch);
      } finally {
        if (appliedMutation) mutationSaved.resolve();
      }
    },
  });
  setActiveDesktopPerWindowProjectionBridge(bridge);
  harness.cleanup.push(() => {
    setActiveDesktopPerWindowProjectionBridge(null);
    bridge.dispose();
  });
  landing.setLandingDraftDesktopProjectionBridge(bridge);
  landing.applyLandingDraftDesktopProjection(window.firstSnapshot());
  window.onSnapshot((snapshot) =>
    landing.applyLandingDraftDesktopProjection(snapshot),
  );
  const draft = window.firstSnapshot().landingDrafts.at(0);
  if (draft === undefined) throw new Error("expected the owner draft");
  const runtime = draftRuntimeRegistry.attach(draft.id);
  if (runtime === null) throw new Error("expected the owner runtime");
  if (
    scenario === "recover image with pending edit" ||
    scenario === "recover image with coalesced edit"
  ) {
    runtime.setSnapshot(heldOwnerEdit, null);
    runtime.flush();
    await entered.promise;
  }
  if (scenario === "recover image with coalesced edit") {
    const set = reopened.disk.setWindowSnapshots.bind(reopened.disk);
    const observe = vi
      .spyOn(reopened.disk, "setWindowSnapshots")
      .mockImplementation((entries, lineage, publication) => {
        const write = set(entries, lineage, publication);
        if (JSON.stringify(entries[windowId]?.landingDrafts).includes(cropHash))
          release.resolve();
        return write;
      });
    harness.cleanup.push(() => observe.mockRestore());
  }
  return {
    window,
    runtime,
    bridge,
    deleteDraft: (id) =>
      landing.useLandingDraftStore.getState().deleteDraft(id),
    release: release.resolve,
    confirmationSent: confirmationSent.promise,
    releaseConfirmation: releaseConfirmation.resolve,
    mutationSaved: mutationSaved.promise,
    clearLocal: () => clearAllPersistedStores({ hostClear: null }),
    flushBeforeMove: flushActiveDesktopPerWindowProjection,
    flushBeforeSend: landing.flushLandingDraftProjection,
    beginLandingSend,
  };
}

async function checkAppliedRecoveryMutation({
  scenario,
  owner,
  main,
  ledger,
  windowId,
  actionId,
  cropHash,
}: {
  readonly scenario: AppliedRecoveryMutation;
  readonly owner: MountedRecoveryOwner;
  readonly main: DesktopStateTestMain;
  readonly ledger: LandingSendsTestMain;
  readonly windowId: string;
  readonly actionId: string;
  readonly cropHash: string;
}): Promise<void> {
  const upgraded = owner.window.firstSnapshot().landingDrafts.at(0);
  if (upgraded === undefined) throw new Error("expected the upgraded draft");
  expect(JSON.stringify(owner.runtime.store.getState().content)).toContain(
    cropHash,
  );
  expect(ledger.view().deliveries).toEqual([]);
  owner.runtime.confirmRecoveryUpgrade(
    owner.runtime.store.getState().contentRevision,
  );
  await owner.confirmationSent;
  Reflect.set(globalThis, "runnerHost", { windows: { windowId } });
  const deleting =
    scenario === "delete applied recovery" ||
    scenario === "delete applied recovery while ledger is held";
  if (deleting) {
    owner.deleteDraft(upgraded.id);
  } else {
    owner.runtime.setSnapshot(heldOwnerEdit, null);
    owner.runtime.flush();
  }
  await owner.mutationSaved;
  expect(ledger.view().deliveries.filter(({ taken }) => taken)).toHaveLength(1);
  owner.releaseConfirmation();
  await owner.bridge.flush();

  const next = await restartImageLedger(main, ledger);
  const saved = next.reopened
    .openWindow(windowId)
    .firstSnapshot().landingDrafts;
  if (deleting) {
    expect(saved).toEqual([]);
    expect(next.reopened.store.retiredState(upgraded.id)).toBe("retired");
  } else {
    expect(saved.map(({ content }) => content)).toEqual([heldOwnerEdit]);
  }
  const original = await openRenderer(next.restarted, next.reopened, "w5");
  expect(
    original.session.handle.store.getState().lastCopyPrompts[actionId],
  ).toBeUndefined();
  expect(
    next.reopened.view().deliveries.filter(({ taken }) => taken),
  ).toHaveLength(1);
}

async function checkLostRecoveryTransition({
  scenario,
  owner,
  main,
  ledger,
  windowId,
  actionId,
  cropHash,
}: {
  readonly scenario: LostRecoveryTransition;
  readonly owner: MountedRecoveryOwner;
  readonly main: DesktopStateTestMain;
  readonly ledger: LandingSendsTestMain;
  readonly windowId: string;
  readonly actionId: string;
  readonly cropHash: string;
}): Promise<void> {
  const recovered = owner.window.firstSnapshot().landingDrafts.at(0);
  if (recovered === undefined) throw new Error("expected the recovered draft");
  expect(JSON.stringify(owner.runtime.store.getState().content)).toContain(
    cropHash,
  );
  expect(ledger.view().deliveries).toEqual([]);
  owner.runtime.confirmRecoveryUpgrade(
    owner.runtime.store.getState().contentRevision,
  );
  await owner.confirmationSent;
  Reflect.set(globalThis, "runnerHost", { windows: { windowId } });

  const moving =
    scenario === "move after lost recovery confirmation" ||
    scenario === "move while recovery ledger is held";
  if (moving) {
    await owner.flushBeforeMove();
    ledger.openWindow("w6");
    const transfer = ledger.windows.moveLandingDraft(
      windowId,
      "w6",
      recovered.id,
    );
    if (transfer === null)
      throw new Error("expected the recovered draft to move");
    await transfer.accepted;
  } else {
    await owner.flushBeforeSend();
    const sending = owner.beginLandingSend({
      draftId: recovered.id,
      epicId: "delivered-recovery",
      accountId: "account-a",
      hostId: "host-a",
      sentAt: Date.now(),
    });
    if (sending.kind !== "send")
      throw new Error("expected the recovered draft to send");
    await sending.send.land(() => {});
  }
  await ledger.disk.flush();
  expect(owner.window.firstSnapshot().landingDrafts).toEqual([]);
  const next = await restartImageLedger(main, ledger);
  if (moving) {
    const moved = next.reopened.openWindow("w6").firstSnapshot().landingDrafts;
    expect(moved.map(({ id }) => id)).toEqual([recovered.id]);
    expect(JSON.stringify(moved)).toContain(cropHash);
  } else {
    expect(next.reopened.view().deliveries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          draftId: recovered.id,
          deleteTarget: null,
        }),
      ]),
    );
  }
  const original = await openRenderer(next.restarted, next.reopened, "w5");
  expect(
    original.session.handle.store.getState().lastCopyPrompts[actionId],
  ).toBeUndefined();
  if (!moving) {
    expect(next.reopened.store.retiredState(recovered.id)).toBe("retired");
    await original.mirror.applyIncomingDraftDocument({
      draftId: recovered.id,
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
        closed: true,
      },
    });
    expect(next.reopened.draftIds("w5")).not.toContain(recovered.id);
    expect(next.reopened.view().deliveries).toContainEqual(
      expect.objectContaining({
        draftId: recovered.id,
        deleteTarget: { hostId: "host-a", accountId: "account-a" },
      }),
    );
  }
  expect(
    next.reopened.view().deliveries.filter(({ taken }) => taken),
  ).toHaveLength(1);
}

async function checkClearWithUnwrittenConfirmation(
  owner: MountedRecoveryOwner,
  main: DesktopStateTestMain,
): Promise<void> {
  const disk = join(main.directory, "desktop-windows.json");
  const parked = join(main.directory, "desktop-windows-before-clear.json");
  await rename(disk, parked);
  await mkdir(disk);
  let parkedOnDisk = true;
  const restoreDisk = async (): Promise<void> => {
    await rmdir(disk);
    await rename(parked, disk);
  };
  try {
    owner.runtime.confirmRecoveryUpgrade(
      owner.runtime.store.getState().contentRevision,
    );
    await expect(owner.flushBeforeMove()).rejects.toThrow(/rename/);
    const generation = main.service.clearFence()?.generation ?? 0;
    const diskRestored = Promise.withResolvers<void>();
    const stop = main.service.onChange((change) => {
      if (change.kind !== "cleared") return;
      diskRestored.resolve();
    });
    try {
      const clear = owner.clearLocal();
      // The main Clear is already accepted when it emits this notice, even
      // if the failed window write still needs the next drain.
      const accepted = await Promise.race([
        diskRestored.promise.then(() => true),
        clear.then(() => false),
      ]);
      expect(accepted).toBe(true);
      await restoreDisk();
      parkedOnDisk = false;
      await clear;
      expect(main.service.clearFence()?.generation).toBeGreaterThan(generation);
    } finally {
      stop();
    }
  } finally {
    if (parkedOnDisk) await restoreDisk();
  }
}

async function checkSiblingPartialRecovery({
  scenario,
  main,
  ledger,
  windowId,
  actionId,
  cropHash,
}: {
  readonly scenario: PartialRecoveryScenario;
  readonly main: DesktopStateTestMain;
  readonly ledger: LandingSendsTestMain;
  readonly windowId: string;
  readonly actionId: string;
  readonly cropHash: string;
}): Promise<void> {
  const rows = ledger.openWindow(windowId).firstSnapshot().landingDrafts;
  expect(rows).toHaveLength(1);
  const { restarted, reopened } = await restartImageLedger(main, ledger);
  const owner = await mountRecoveryOwner({
    restarted,
    reopened,
    windowId,
    cropHash,
    scenario,
  });
  const sibling = await openRenderer(restarted, reopened, "w4");
  const source =
    sibling.session.handle.store.getState().lastCopyPrompts[actionId];
  if (scenario === "sidecar") {
    expect(source.browserAnnotations).toEqual([annotationRecord(cropHash)]);
  } else {
    expect(source.content).toEqual(recoveryWithImage);
    const { installFreshIndexedDb } =
      await import("@/lib/composer/__tests__/fake-idb");
    installFreshIndexedDb();
    await mockRecoveryImage(recoveryPng);
  }
  const landing = await import("@/stores/home/landing-draft-store");
  const { createDesktopPerWindowProjectionBridge } =
    await import("@/lib/windows/per-window-projection-debounce");
  const window = reopened.openWindow("w4");
  let offeredComplete = false;
  const bridge = createDesktopPerWindowProjectionBridge({
    update: (patch) => {
      offeredComplete ||=
        patch.landingDraftEdits?.some(
          (edit) =>
            edit.kind === "create" &&
            edit.recovery?.complete === true &&
            JSON.stringify(edit.draft.content).includes(cropHash),
        ) === true;
      return window.updateWindowState(patch);
    },
  });
  harness.cleanup.push(() => bridge.dispose());
  landing.setLandingDraftDesktopProjectionBridge(bridge);
  landing.applyLandingDraftDesktopProjection(window.firstSnapshot());
  const handoff = await import("@/lib/drafts/unrecorded-prompt-handoff");
  const build = vi.spyOn(handoff, "buildUnrecordedPromptHandoff");
  harness.cleanup.push(() => build.mockRestore());
  sibling.session.handle.dispose();
  expect(build).toHaveBeenCalledTimes(1);
  await Promise.all(
    build.mock.results.flatMap(({ type, value }) =>
      type === "return" ? [value] : [],
    ),
  );
  await bridge.flush();
  expect(offeredComplete).toBe(scenario !== "sidecar");
  expect(window.firstSnapshot().landingDrafts).toEqual([]);
  const disk = join(restarted.directory, "desktop-windows.json");
  if (scenario === "recover image with pending edit") {
    expect(await readFile(disk, "utf8")).toContain(cropHash);
    expect(reopened.view().deliveries).toEqual([]);
  }
  if (scenario === "recover image with coalesced edit")
    expect(await readFile(disk, "utf8")).not.toContain(cropHash);
  owner.release();
  await owner.bridge.flush();
  if (scenario === "clear with unwritten recovery confirmation") {
    Reflect.set(globalThis, "runnerHost", { windows: { windowId } });
    await checkClearWithUnwrittenConfirmation(owner, restarted);
    return;
  }
  if (isLostRecoveryTransition(scenario)) {
    await checkLostRecoveryTransition({
      scenario,
      owner,
      main: restarted,
      ledger: reopened,
      windowId,
      actionId,
      cropHash,
    });
    return;
  }
  if (isAppliedRecoveryMutation(scenario)) {
    await checkAppliedRecoveryMutation({
      scenario,
      owner,
      main: restarted,
      ledger: reopened,
      windowId,
      actionId,
      cropHash,
    });
    return;
  }
  const saved = owner.window.firstSnapshot().landingDrafts;
  if (scenario === "recover image") {
    expect(saved.map(({ id }) => id)).toEqual(rows.map(({ id }) => id));
    expect(JSON.stringify(saved)).toContain(cropHash);
    expect(JSON.stringify(owner.runtime.store.getState().content)).toContain(
      cropHash,
    );
    expect(reopened.view().deliveries).toEqual([]);
    owner.runtime.confirmRecoveryUpgrade(
      owner.runtime.store.getState().contentRevision,
    );
    await owner.bridge.flush();
    expect(
      reopened.view().deliveries.filter(({ taken }) => taken),
    ).toHaveLength(1);
    return;
  }
  if (
    scenario === "recover image with pending edit" ||
    scenario === "recover image with coalesced edit"
  ) {
    expect(saved.map(({ content }) => content)).toEqual([heldOwnerEdit]);
    expect(owner.runtime.store.getState().content).toEqual(heldOwnerEdit);
    const next = await restartImageLedger(restarted, reopened);
    const original = await openRenderer(next.restarted, next.reopened, "w5");
    expect(
      original.session.handle.store.getState().lastCopyPrompts[actionId]
        ?.content,
    ).toEqual(recoveryWithImage);
  } else {
    expect(saved).toEqual(rows);
  }
  expect(reopened.store.chatDraftRootHashes().has(cropHash)).toBe(true);
  expect(reopened.view().deliveries).toEqual([]);
}

async function checkDisplacedClose({
  scenario,
  main,
  ledger,
  renderer,
  actionId,
  cropHash,
  windowId,
}: {
  readonly scenario:
    | "clear"
    | PartialRecoveryScenario
    | "unread on close"
    | "sibling paid"
    | "sibling paid before notice"
    | RecoveryProjectionRace;
  readonly windowId: string;
  readonly main: DesktopStateTestMain;
  readonly ledger: LandingSendsTestMain;
  readonly renderer: Renderer;
  readonly actionId: string;
  readonly cropHash: string;
}): Promise<void> {
  const landing = await import("@/stores/home/landing-draft-store");
  const { createDesktopPerWindowProjectionBridge } =
    await import("@/lib/windows/per-window-projection-debounce");
  const handoff = await import("@/lib/drafts/unrecorded-prompt-handoff");
  const build = vi.spyOn(handoff, "buildUnrecordedPromptHandoff");
  harness.cleanup.push(() => build.mockRestore());
  if (scenario === "sibling paid" || scenario === "sibling paid before notice")
    await payDisplacedInSibling({
      main,
      ledger,
      renderer,
      actionId,
      windowId,
      holdNotice: scenario === "sibling paid before notice",
    });
  const window = ledger.openWindow(windowId);
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  harness.cleanup.push(() => release.resolve());
  const bridge = createDesktopPerWindowProjectionBridge({
    update: async (patch) => {
      if (
        isRecoveryProjectionRace(scenario) &&
        patch.landingDraftEdits?.some(({ kind }) => kind === "create")
      ) {
        entered.resolve();
        await release.promise;
        const writing = window.updateWindowState(patch);
        if (isRecoveryRestartScenario(scenario)) ledger.fs.failNext = "write";
        return writing;
      }
      return window.updateWindowState(patch);
    },
  });
  landing.setLandingDraftDesktopProjectionBridge(bridge);
  landing.applyLandingDraftDesktopProjection(window.firstSnapshot());
  harness.cleanup.push(() => bridge.dispose());
  if (scenario === "clear") {
    await main.service.clear({
      requestId: "clear-after-reading-displaced-return",
    });
  } else if (isPartialRecoveryScenario(scenario) && scenario !== "sidecar") {
    await mockRecoveryImage(null);
  }
  const file = join(main.directory, "landing-sends.json");
  const parked = join(main.directory, "landing-sends-parked-on-close.json");
  if (scenario === "unread on close") {
    await rename(file, parked);
    await mkdir(file);
    ledger.store.load();
    expect(
      renderer.session.handle.store.getState().lastCopyPrompts[actionId]
        ?.content,
    ).toEqual(MESSAGE_CONTENT);
  }
  renderer.session.handle.dispose();
  if (isRecoveryProjectionRace(scenario)) {
    await entered.promise;
    await checkParkedRecoveryProjection({
      scenario,
      main,
      ledger,
      renderer,
      actionId,
      windowId,
      firstSnapshot: window.firstSnapshot,
      bridge,
      release: release.resolve,
    });
    return;
  }
  await Promise.all(
    build.mock.results.flatMap(({ type, value }) =>
      type === "return" ? [value] : [],
    ),
  );
  await bridge.flush();
  if (!isPartialRecoveryScenario(scenario)) {
    expect(build).not.toHaveBeenCalled();
    expect(window.firstSnapshot().landingDrafts).toEqual([]);
  } else {
    expect(JSON.stringify(window.firstSnapshot().landingDrafts)).toContain(
      "fix the login bug",
    );
    expect(ledger.store.chatDraftRootHashes().has(cropHash)).toBe(true);
    expect(ledger.view().deliveries).toEqual([]);
    if (scenario === "recover image after edit") {
      const snapshot = window.firstSnapshot();
      const draft = snapshot.landingDrafts.at(0);
      if (draft === undefined) throw new Error("expected the partial draft");
      landing.applyLandingDraftDesktopProjection(snapshot);
      landing.useLandingDraftStore.getState().setDraftContent(
        draft.id,
        {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "edited partial" }],
            },
          ],
        },
        null,
      );
      await bridge.flush();
      expect(JSON.stringify(window.firstSnapshot().landingDrafts)).toContain(
        "edited partial",
      );
    }
    await checkSiblingPartialRecovery({
      scenario,
      main,
      ledger,
      windowId,
      actionId,
      cropHash,
    });
  }
  if (scenario === "unread on close") {
    await rmdir(file);
    await rename(parked, file);
    ledger.store.load();
    const reopened = await openRenderer(main, ledger, "w5");
    expect(
      reopened.session.handle.store.getState().lastCopyPrompts[actionId]
        ?.content,
    ).toEqual(MESSAGE_CONTENT);
    expect(ledger.view().deliveries).toEqual([]);
  }
}

function rejectTaskSend(renderer: Renderer, clientActionId: string): void {
  renderer.session.callbacks().onActionAck({
    ...base,
    kind: "actionAck",
    action: "send",
    status: "rejected",
    clientActionId,
    code: "INTERNAL",
    reason: "Refused",
    backgroundStopTaskIds: [],
    token: null,
  });
}

async function dispatchDraftForLateRefusal({
  main,
  renderer,
  content,
  isImage,
  cropHash,
  withSidecar,
}: {
  readonly main: DesktopStateTestMain;
  readonly renderer: Renderer;
  readonly content: JsonContent;
  readonly isImage: boolean;
  readonly cropHash: string;
  readonly withSidecar: boolean;
}) {
  renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, content, null);
  if (withSidecar)
    renderer.composer.useComposerDraftStore
      .getState()
      .addBrowserAnnotation(address, annotationRecord(cropHash));
  renderer.composer.recordComposerAuthoredEdit(address);
  await main.flush();
  const messageId = isImage
    ? renderer.session.handle.store.getState().sendMessage({
        content,
        sender: { type: "user", userId: "account-a" },
        settings: PICKED_SETTINGS,
        attachments: [],
        deliveryPolicy: "auto",
        restore: {
          content,
          browserAnnotations: [],
          ...renderer.mirror.captureComposerDraftDeliveries(address, "host-a"),
        },
      })?.messageId
    : dispatchCaptured(renderer);
  const wire = renderer.session.sent.find((item) => item.kind === "send");
  if (wire?.kind !== "send") throw new Error("expected first account's Send");
  expect(wire.messageId).toBe(messageId);
  renderer.composer.detachComposerDraftAfterDispatch(address);
  await main.flush();

  return wire;
}

it.each([
  "empty slot",
  "occupied slot",
  "late ledger",
  "clear",
  "local clear",
  "sibling paid",
  "sibling paid before notice",
  ...partialRecoveryScenarios,
  "unread on close",
  ...recoveryProjectionRaces,
] as const)(
  "holds a late refusal for its originating account across a restart with %s",
  async (scenario) => {
    const { main, ledger, renderer } = await openChatWithMainAuth();
    const isImage =
      isPartialRecoveryScenario(scenario) && scenario !== "sidecar";
    const content = isImage ? recoveryWithImage : MESSAGE_CONTENT;
    const cropHash = isImage ? recoveryImageHash : "a".repeat(64);
    const wire = await dispatchDraftForLateRefusal({
      main,
      renderer,
      content,
      isImage,
      cropHash,
      withSidecar: scenario === "sidecar",
    });

    const newer =
      scenario === "empty slot"
        ? null
        : {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "newer draft" }],
              },
            ],
          };
    if (newer !== null) {
      renderer.composer.useComposerDraftStore
        .getState()
        .replaceDraft(address, newer, null);
      renderer.composer.recordComposerAuthoredEdit(address);
      await main.flush();
    }
    if (scenario === "local clear") {
      rejectTaskSend(renderer, wire.clientActionId);
      const state = renderer.session.handle.store.getState();
      state.stateFailedSendRestoration(wire.clientActionId);
      expect(
        renderer.session.handle.store.getState().lastCopyPrompts[
          wire.clientActionId
        ]?.content,
      ).toEqual(MESSAGE_CONTENT);
      await checkDisplacedClose({
        scenario: "clear",
        main,
        ledger,
        renderer,
        windowId: "w1",
        actionId: wire.clientActionId,
        cropHash,
      });
      return;
    }
    main.setSignedIn("account-b", "b@example.test");
    const replacement = await harness.openRenderer(main, ledger, "w2");
    const { useAuthStore } = await import("@/stores/auth/auth-store");
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "account-b", username: "tester-b" },
      profile: {
        userId: "account-b",
        userName: "tester-b",
        email: "b@example.test",
      },
    });
    const expectedDuringSwitch = newer ?? {
      type: "doc",
      content: [{ type: "paragraph" }],
    };
    expect(
      replacement.composer.readComposerDraftSnapshot(address).content,
    ).toEqual(expectedDuringSwitch);
    rejectTaskSend(renderer, wire.clientActionId);
    await main.flush();
    expect(useAuthStore.getState().profile?.userId).toBe("account-b");
    expect(
      replacement.composer.readComposerDraftSnapshot(address).content,
    ).toEqual(expectedDuringSwitch);
    expect(replacement.session.handle.store.getState().lastCopyPrompts).toEqual(
      {},
    );
    expect(ledger.view().deliveries).toEqual([]);
    await ledger.close();
    await main.quit();
    const session = new DesktopStateTestAuthSession();
    const restarted = await DesktopStateTestMain.createIn(
      main.directory,
      session,
      nodeDesktopStateFs,
    );
    harness.preferences = restarted;
    restarted.setSignedIn("account-b", "b@example.test");
    const file = join(main.directory, "landing-sends.json");
    const parked = join(main.directory, "landing-sends-parked.json");
    if (scenario === "late ledger") {
      await rename(file, parked);
      await mkdir(file);
    }
    const reopened = await LandingSendsTestMain.attachWithDraftAccount(
      restarted.service,
      main.directory,
      new ManualSendsClock(),
      session,
    );
    harness.retirements = reopened;
    restarted.setSignedIn("account-a", "a@example.test");
    await restarted.flush();
    const original = await harness.openRenderer(restarted, reopened, "w3");
    if (scenario === "late ledger") {
      expect(original.session.handle.store.getState().lastCopyPrompts).toEqual(
        {},
      );
      await rmdir(file);
      await rename(parked, file);
      reopened.store.load();
    }
    await vi.waitFor(() =>
      expect(
        original.composer.readComposerDraftSnapshot(address).content,
      ).toEqual(newer ?? MESSAGE_CONTENT),
    );
    if (newer !== null) {
      await vi.waitFor(() =>
        expect(
          original.session.handle.store.getState().lastCopyPrompts[
            wire.clientActionId
          ]?.content,
        ).toEqual(content),
      );
      expect(reopened.view().deliveries).toEqual([]);
      if (
        scenario !== "empty slot" &&
        scenario !== "occupied slot" &&
        scenario !== "late ledger"
      )
        await checkDisplacedClose({
          scenario,
          main: restarted,
          ledger: reopened,
          renderer: original,
          windowId: "w3",
          actionId: wire.clientActionId,
          cropHash,
        });
    }
  },
);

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
    session.sendSeededUserMessage({ ...send, content: original }),
  ).not.toBeNull();
  const inline = imagePrompt({
    b64content: Buffer.from(bytes).toString("base64"),
  });
  expect(
    session.sendSeededUserMessage({ ...send, content: inline }),
  ).not.toBeNull();
  const changed = imagePrompt({
    b64content: Buffer.from([3, 2, 1]).toString("base64"),
  });
  expect(
    session.sendSeededUserMessage({ ...send, content: changed }),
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
    content,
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

async function restartImageLedger(
  main: DesktopStateTestMain,
  ledger: LandingSendsTestMain,
) {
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
    main.directory,
    new ManualSendsClock(),
  );
  harness.retirements = reopened;
  await restarted.flush();
  return { restarted, reopened };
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
  const { restarted, reopened } = await restartImageLedger(main, ledger);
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
    const { restarted, reopened } = await restartImageLedger(main, ledger);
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

it("rejects a changed payload reused with the already taken action", async () => {
  const { main, renderer } = await harness.start();
  const ids = { messageId: "handoff-id", clientActionId: "handoff-action-id" };
  const args = {
    ...ids,
    sender: { type: "user" as const, userId: "account-a" },
    settings: PICKED_SETTINGS,
    worktreeIntent: null,
  };
  renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, MESSAGE_CONTENT, null);
  renderer.composer.recordComposerAuthoredEdit(address);
  await main.flush();
  const original = {
    ...args,
    content: MESSAGE_CONTENT,
    browserAnnotations: [annotationRecord("a".repeat(64))],
    ...renderer.mirror.captureComposerDraftDeliveries(address, "host-a"),
  };
  const session = renderer.session.handle.store.getState();
  expect(session.sendSeededUserMessage(original)).not.toBeNull();
  expect(session.sendSeededUserMessage(original)).not.toBeNull();
  expect(
    session.sendSeededUserMessage({
      ...original,
      browserAnnotations: [annotationRecord("b".repeat(64))],
    }),
  ).toBeNull();
  renderer.composer.detachComposerDraftAfterDispatch(address);
  await main.flush();
  const later = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: "different second payload" }],
      },
    ],
  };
  renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, later, null);
  renderer.composer.recordComposerAuthoredEdit(address);
  await main.flush();
  const repeated = renderer.session.handle.store
    .getState()
    .sendSeededUserMessage({
      ...args,
      content: later,
      ...renderer.mirror.captureComposerDraftDeliveries(address, "host-a"),
    });
  const frames = renderer.session.sent.filter((frame) => frame.kind === "send");
  expect(frames).toMatchObject([
    { messageId: ids.messageId, content: MESSAGE_CONTENT },
    { messageId: ids.messageId, content: MESSAGE_CONTENT },
  ]);
  expect(repeated).toBeNull();
  expect(renderer.composer.readComposerDraftSnapshot(address).content).toEqual(
    later,
  );
  renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, MESSAGE_CONTENT, null);
  renderer.composer.recordComposerAuthoredEdit(address);
  await main.flush();
  expect(
    session.sendSeededUserMessage({
      ...original,
      messageId: "new-message",
      clientActionId: "new-action",
      content: MESSAGE_CONTENT,
      ...renderer.mirror.captureComposerDraftDeliveries(address, "host-a"),
    }),
  ).not.toBeNull();
});

it("retains a durable slot refusal until its descendant row is saved and its account resumes", async () => {
  let refusedWrites = false;
  const initialAccount = new DesktopStateTestAuthSession();
  const main = await DesktopStateTestMain.createWithSessionAndFs(
    initialAccount,
    {
      ...nodeDesktopStateFs,
      writeFile: (path, data) =>
        refusedWrites && path.includes("/composer-drafts-by-task.")
          ? Promise.reject(
              Object.assign(new Error("composer file unwritable"), {
                code: "EACCES",
              }),
            )
          : nodeDesktopStateFs.writeFile(path, data),
    },
  );
  harness.preferences = main;
  const clock = new ManualSendsClock();
  main.setSignedIn("account-a", "a@example.test");
  const sends = await LandingSendsTestMain.attachWithDraftAccount(
    main.service,
    main.directory,
    clock,
    initialAccount,
  );
  harness.retirements = sends;
  const renderer = await harness.openRenderer(main, sends, "w1");
  renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, MESSAGE_CONTENT, null);
  renderer.composer.recordComposerAuthoredEdit(address);
  await main.flush();
  const messageId = dispatchCaptured(renderer);
  renderer.composer.detachComposerDraftAfterDispatch(address);
  await main.flush();
  const action = renderer.session.sent.find(
    (f) => f.kind === "send" && f.messageId === messageId,
  );
  if (action?.kind !== "send") throw new Error("expected dispatch");
  refusedWrites = true;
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
  await main.flush();
  const path = join(main.directory, "landing-sends.json");
  expect(await readFile(path, "utf8")).toContain('"returned":"slot"');
  expect(sends.view().deliveries).toEqual([]);
  await sends.close();
  await main.quit();
  const resumedSession = new DesktopStateTestAuthSession();
  const restarted = await DesktopStateTestMain.createIn(
    main.directory,
    resumedSession,
    nodeDesktopStateFs,
  );
  harness.preferences = restarted;
  const resumedClock = new ManualSendsClock();
  const active = await LandingSendsTestMain.attachWithDraftAccount(
    restarted.service,
    main.directory,
    resumedClock,
    resumedSession,
  );
  harness.retirements = active;
  expect(active.view().deliveries).toEqual([]);
  expect(await readFile(path, "utf8")).toContain('"returned":"slot"');

  restarted.setSignedIn("account-b", "b@example.test");
  const unrelated = await openRenderer(restarted, active, "w2");
  expect(
    unrelated.composer.readComposerDraftSnapshot(address).draftId,
  ).toBeNull();
  expect(active.view().deliveries).toEqual([]);
  const row = await readFile(path, "utf8");
  expect(row).toContain(messageId);
  expect(row).toContain("fix the login bug");

  restarted.setSignedIn("account-a", "a@example.test");
  await restarted.flush();
  resumedClock.advance(1_000);
  const restored = await openRenderer(restarted, active, "w3");
  expect(restored.composer.readComposerDraftSnapshot(address).content).toEqual(
    MESSAGE_CONTENT,
  );
  expect(active.view().deliveries).toHaveLength(1);
  expect(await readFile(path, "utf8")).not.toContain(messageId);
});

function annotationRecord(imageHash: string): BrowserAnnotationRecord {
  return {
    kind: "browser-annotation",
    annotationId: "ann-r6f4",
    tabId: "tab-1",
    sessionId: "session-1",
    origin: "https://example.test",
    pageUrl: "https://example.test/checkout",
    pageTitle: "Checkout",
    source: {
      kind: "browser",
      tabId: "tab-1",
      sessionId: "session-1",
      origin: "https://example.test",
      pageUrl: "https://example.test/checkout",
      pageTitle: "Checkout",
    },
    capturedAt: 1_700_000_000_000,
    comment: "the button is misaligned",
    counts: { elements: 1, regions: 0, strokes: 2 },
    elements: [],
    imageFileName: "crop.png",
    imageHash,
    droppedElementCount: 0,
  };
}
