import type { BrowserAnnotationRecord } from "@/lib/browser-view/annotation/browser-annotation-record";
import { expect, vi } from "vitest";
import { nodeDesktopStateFs } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestMain,
} from "./desktop-state-test-bridge";
import { LandingSendsTestMain } from "./landing-sends-test-main";
import { ManualSendsClock } from "./undelivered-sends-test-main";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  address,
  base,
  target,
  type Renderer,
} from "./mirrored-draft-delivery-test-support";

interface RecoveryMain {
  preferences: DesktopStateTestMain | null;
  retirements: LandingSendsTestMain | null;
}

interface AuthRecoveryMain extends RecoveryMain {
  readonly openRenderer: (
    main: DesktopStateTestMain,
    ledger: LandingSendsTestMain,
    windowId: string,
  ) => Promise<Renderer>;
}

export function confirmTaskMessage(
  renderer: Renderer,
  messageId: string,
): void {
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

export function sendFromWindow(renderer: Renderer) {
  const boxContent =
    renderer.composer.readComposerDraftSnapshot(address).content;
  const dispatched = renderer.session.handle.store.getState().sendMessage({
    content: sendable(boxContent),
    sender: { type: "user", userId: target.accountId },
    settings: PICKED_SETTINGS,
    attachments: [],
    deliveryPolicy: "auto",
    restore: {
      content: boxContent,
      browserAnnotations: [],
      ...renderer.mirror.captureComposerDraftDeliveries(address, target.hostId),
    },
  });
  if (dispatched === null) throw new Error("expected a chat send");
  renderer.composer.detachComposerDraftAfterDispatch(address);
  confirmTaskMessage(renderer, dispatched.messageId);
}

export async function openSignedInDraftMain(harness: RecoveryMain) {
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
  return { main, ledger, session };
}

export async function openChatWithMainAuth(harness: AuthRecoveryMain) {
  const { main, ledger, session } = await openSignedInDraftMain(harness);
  const renderer = await harness.openRenderer(main, ledger, "w1");
  return { main, ledger, renderer, session };
}

export async function payDisplacedInSibling(
  openRenderer: AuthRecoveryMain["openRenderer"],
  {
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
  },
): Promise<void> {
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

export async function restartImageLedger(
  harness: RecoveryMain,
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

export function annotationRecord(imageHash: string): BrowserAnnotationRecord {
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
