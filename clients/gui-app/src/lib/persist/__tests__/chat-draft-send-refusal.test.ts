import type { JsonContent } from "@traycer/protocol/common/registry";
import { fileNodeAttrs } from "@/lib/composer/__tests__/file-attachment-fixtures";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { nodeDesktopStateFs } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import { savedLandingSends } from "../../../../../desktop/src/electron-main/desktop-state/__tests__/saved-landing-sends";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestMain,
} from "./desktop-state-test-bridge";
import { LandingSendsTestMain } from "./landing-sends-test-main";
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
} from "./mirrored-draft-delivery-test-support";

import { payDisplacedInSibling } from "./chat-draft-send-recovery.fixture";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";

const harness = createMirroredDraftDeliveryHarness();
const { openRenderer, start } = harness;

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
      content: sendable(MESSAGE_CONTENT),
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
        await payDisplacedInSibling(openRenderer, {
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
  expect(savedLandingSends(main.directory)).toContain('"returned":"slot"');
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
  expect(savedLandingSends(main.directory)).toContain('"returned":"slot"');

  restarted.setSignedIn("account-b", "b@example.test");
  const unrelated = await openRenderer(restarted, active, "w2");
  expect(
    unrelated.composer.readComposerDraftSnapshot(address).draftId,
  ).toBeNull();
  expect(active.view().deliveries).toEqual([]);
  const row = savedLandingSends(main.directory);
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
  expect(savedLandingSends(main.directory)).not.toContain(messageId);
});
