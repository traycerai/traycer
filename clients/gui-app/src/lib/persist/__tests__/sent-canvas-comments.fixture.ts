import type { JsonContent } from "@traycer/protocol/common/registry";
import { HELD_LANDING_SEND_DEADLINE_MS } from "@traycer-clients/shared/landing-send-operations";
import { expect, vi } from "vitest";
import { isRecord } from "@/lib/editor/prosemirror-json";
import { buildAttachmentsFromJSONContent } from "@/lib/composer/tiptap-json-content";
import {
  sendable,
  supplyWithNoComputer,
} from "@/lib/composer/__tests__/supply-files-fixtures";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import type { BrowserAnnotationRecord } from "@/lib/browser-view/annotation/browser-annotation-record";
import { annotationRecord } from "./chat-draft-send-recovery.fixture";
import { nodeDesktopStateFs } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestMain,
} from "./desktop-state-test-bridge";
import { canvasNote, typeInto } from "./filled-after-send.fixture";
import { LandingSendsTestMain } from "./landing-sends-test-main";
import {
  unrelatedTailMessage,
  windowedProofSnapshot,
} from "./mirrored-draft-delivery.fixture";
import {
  address,
  base,
  composerDoc,
  createMirroredDraftDeliveryHarness,
  identity,
  savedComposerState,
  target,
  type Renderer,
} from "./mirrored-draft-delivery-test-support";
import { ManualSendsClock } from "./undelivered-sends-test-main";

export const harness = createMirroredDraftDeliveryHarness();

/** The box's text and the ids of the comments attached to it. */
export function box({ composer }: Renderer) {
  const { content, browserAnnotations } =
    composer.readComposerDraftSnapshot(address);
  return {
    content,
    comments: browserAnnotations
      .map(({ annotationId }) => annotationId)
      .toSorted(),
  };
}

export const EMPTY_BOX = {
  content: { type: "doc", content: [{ type: "paragraph" }] },
  comments: [],
};

export function holding(content: JsonContent, ...comments: string[]) {
  return { content, comments };
}

export function attachRecord(
  renderer: Renderer,
  record: BrowserAnnotationRecord,
): void {
  renderer.composer.useComposerDraftStore
    .getState()
    .addBrowserAnnotation(address, record);
  renderer.composer.recordComposerAuthoredEdit(address);
}

export function attach(renderer: Renderer, annotationId: string): void {
  attachRecord(renderer, canvasNote(annotationId));
}

/** A comment on the built-in browser's page. */
export function pageNote(annotationId: string): BrowserAnnotationRecord {
  return { ...annotationRecord("a".repeat(64)), annotationId };
}

/** The X on a comment's card. */
export function takeOff(renderer: Renderer, annotationId: string): void {
  renderer.composer.useComposerDraftStore
    .getState()
    .removeBrowserAnnotation(address, annotationId);
  renderer.composer.recordComposerAuthoredEdit(address);
}

/** The X on a comment's card, then Undo, as the attachment strip does both. */
export function takeOffAndUndo(renderer: Renderer, annotationId: string): void {
  const records =
    renderer.composer.readComposerDraftSnapshot(address).browserAnnotations;
  takeOff(renderer, annotationId);
  const store = renderer.composer.useComposerDraftStore.getState();
  for (const record of records)
    store.removeBrowserAnnotation(address, record.annotationId);
  store.restoreBrowserAnnotations(address, records);
  renderer.composer.recordComposerAuthoredEdit(address);
}

export function type(renderer: Renderer, text: string): void {
  typeInto(renderer, address, text);
}

/** What takes a window's tile down and stops main publishing to it. */
const shut = new WeakMap<Renderer, () => void>();

/** Runs `work` and draws what it changed, in the window's own module graph. */
const inWindow = new WeakMap<
  Renderer,
  (work: () => void | Promise<void>) => Promise<void>
>();

export async function draw(
  renderer: Renderer,
  work: () => void | Promise<void>,
): Promise<void> {
  const run = inWindow.get(renderer);
  if (run === undefined) throw new Error("the window has no chat tile");
  await run(work);
}

/** What a chat tile runs to put a returned message back into its box. */
async function mountTile(
  renderer: Renderer,
  disconnect: () => void,
): Promise<Renderer> {
  // Loaded now, while this window's module graph is the live one.
  const { act, renderHook } = await import("@testing-library/react");
  const { useChatRestoreDraftTarget } =
    await import("@/hooks/chats/use-chat-restore-draft-target");
  const { useInitialChatHandoffDriver } =
    await import("@/hooks/chats/use-initial-chat-handoff-driver");
  const { useChatSetupFailureRestoreDriver } =
    await import("@/hooks/chats/use-chat-setup-failure-restore-driver");
  const { useChatMessageDeliveryRestoreDriver } =
    await import("@/hooks/chats/use-chat-message-delivery-restore-driver");
  const { handle } = renderer.session;
  const composerWritable = (): boolean => true;
  const getDraftBlobBridgeSupported = (): boolean => false;
  const isQueueEditOpen = (): boolean => false;
  const scope = {
    hostId: identity.hostId,
    userId: target.accountId,
    epicId: address.epicId,
  };
  handle.store.getState().bindComposerRestoreTarget(() => address);
  const run = async (work: () => void | Promise<void>) => {
    await act(async () => {
      await work();
    });
  };
  await run(() => {
    const tile = renderHook(() => {
      const draftTarget = useChatRestoreDraftTarget({
        tile: {
          epicId: address.epicId,
          chatId: address.chatId,
          viewTabId: "view-tab",
          tileInstanceId: "tile-instance",
        },
        tabHostId: identity.hostId,
        servingHostId: handle.servingHostId,
        composerWritable,
      });
      const waitingForFollowUps = useInitialChatHandoffDriver({
        handle,
        nodeId: address.chatId,
        draftTarget,
        scope,
        profileUserId: target.accountId,
        supplyFiles: supplyWithNoComputer,
        getDraftBlobBridgeSupported,
        isQueueEditOpen,
      });
      useChatSetupFailureRestoreDriver({ handle, draftTarget });
      useChatMessageDeliveryRestoreDriver({
        waitingForFollowUps,
        handle,
        draftTarget,
        profileUserId: target.accountId,
      });
    });
    harness.cleanup.push(tile.unmount);
    shut.set(renderer, () => {
      tile.unmount();
      disconnect();
    });
  });
  inWindow.set(renderer, run);
  return renderer;
}

/** Opens a window with `open`, keeping hold of its line to main. */
async function connected(
  main: DesktopStateTestMain,
  open: () => Promise<Renderer>,
): Promise<Renderer> {
  // Put back exactly afterwards: a held window's spy sits on the same method.
  const previous = Object.getOwnPropertyDescriptor(main, "openWindow");
  const connect = main.openWindow.bind(main);
  const lines: Array<{ close: () => void }> = [];
  main.openWindow = (windowId) => {
    const line = connect(windowId);
    lines.push(line);
    return line;
  };
  try {
    const renderer = await open();
    return await mountTile(renderer, () => {
      for (const line of lines) line.close();
    });
  } finally {
    if (previous === undefined) Reflect.deleteProperty(main, "openWindow");
    else Object.defineProperty(main, "openWindow", previous);
  }
}

export function openWindow(
  main: DesktopStateTestMain,
  ledger: LandingSendsTestMain,
  windowId: string,
): Promise<Renderer> {
  return connected(main, () => harness.openRenderer(main, ledger, windowId));
}

/** Closes the window for good: nothing main does afterwards reaches it. */
export async function closeWindow(
  main: DesktopStateTestMain,
  ledger: LandingSendsTestMain,
  renderer: Renderer,
  windowId: string,
): Promise<void> {
  await main.flush();
  const close = shut.get(renderer);
  if (close === undefined) throw new Error("the window is not open");
  close();
  renderer.session.handle.dispose();
  main.closeWindow(windowId);
  ledger.closeWindow(windowId);
}

export async function start() {
  const { main, ledger } = await harness.startMain();
  return { main, ledger, renderer: await openWindow(main, ledger, "w1") };
}

/** Types the message and attaches comment "one". */
export async function typeWithComment(
  main: DesktopStateTestMain,
  renderer: Renderer,
): Promise<void> {
  renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, MESSAGE_CONTENT, null);
  attach(renderer, "one");
  await main.flush();
}

/** What is in the box, as the composer sends it. */
export function pressSend(renderer: Renderer) {
  const { content, browserAnnotations } =
    renderer.composer.readComposerDraftSnapshot(address);
  return renderer.session.handle.store.getState().sendMessage({
    content: sendable(content),
    sender: { type: "user", userId: target.accountId },
    settings: PICKED_SETTINGS,
    attachments: [
      ...buildAttachmentsFromJSONContent(content),
      ...browserAnnotations,
    ],
    deliveryPolicy: "auto",
    restore: {
      content,
      browserAnnotations,
      ...renderer.mirror.captureComposerDraftDeliveries(address, target.hostId),
    },
  });
}

/** Sends the box as the composer does, leaving its writes on their way. */
export function dispatchBox(renderer: Renderer): string {
  const dispatched = pressSend(renderer);
  if (dispatched === null) throw new Error("expected a chat send");
  renderer.composer.detachComposerDraftAfterDispatch(address);
  return dispatched.messageId;
}

export async function sendBox(
  main: DesktopStateTestMain,
  renderer: Renderer,
): Promise<string> {
  const messageId = dispatchBox(renderer);
  await main.flush();
  return messageId;
}

export async function sendWithComment(
  main: DesktopStateTestMain,
  renderer: Renderer,
): Promise<string> {
  await typeWithComment(main, renderer);
  return sendBox(main, renderer);
}

export function actionOf(renderer: Renderer, messageId: string): string {
  const action = Object.values(
    renderer.session.handle.store.getState().pendingActions,
  ).find((pending) => pending.messageId === messageId);
  if (action === undefined) throw new Error("expected a pending send");
  return action.clientActionId;
}

export async function refuse(
  main: DesktopStateTestMain,
  renderer: Renderer,
  messageId: string,
): Promise<void> {
  const clientActionId = actionOf(renderer, messageId);
  await draw(renderer, async () => {
    renderer.session.callbacks().onActionAck({
      ...base,
      kind: "actionAck",
      clientActionId,
      action: "send",
      status: "rejected",
      reason: "host refused the message",
      code: "SEND_REFUSED",
      backgroundStopTaskIds: [],
      token: null,
    });
    await main.flush();
  });
}

export async function reload(
  main: DesktopStateTestMain,
  ledger: LandingSendsTestMain,
  renderer: Renderer,
  windowId: string,
): Promise<Renderer> {
  await closeWindow(main, ledger, renderer, windowId);
  return openWindow(main, ledger, windowId);
}

/** Quits the app and starts it again over what it saved. */
export async function restartApp(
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
    restarted.directory,
    new ManualSendsClock(),
  );
  harness.retirements = reopened;
  return { main: restarted, ledger: reopened };
}

/** A window opened before the host has said anything about the chat. */
export function openBeforeSnapshot(
  main: DesktopStateTestMain,
  ledger: LandingSendsTestMain,
  windowId: string,
): Promise<Renderer> {
  return connected(main, () =>
    harness.openRendererBeforeSnapshot(main, ledger, windowId, null),
  );
}

/** The host answers past the deadline with a whole index without the message. */
export async function neverArrives(
  main: DesktopStateTestMain,
  ledger: LandingSendsTestMain,
  reader: Renderer,
  ...messageIds: string[]
): Promise<void> {
  const deadline = ledger.clock.now() + HELD_LANDING_SEND_DEADLINE_MS;
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(deadline - 1);
  const callbacks = reader.session.callbacks();
  await draw(reader, async () => {
    callbacks.onConnectionStatus("open", null, null, null);
    callbacks.onWindowedSnapshot(
      windowedProofSnapshot({
        rowCount: 2,
        tailFromOrdinal: 1,
        tailMessages: [unrelatedTailMessage],
        queue: { status: "idle", items: [] },
      }),
    );
    expect(
      reader.session.handle.store.getState().pendingUserMessages,
    ).toMatchObject(messageIds.map((messageId) => ({ messageId })));
    await vi.advanceTimersByTimeAsync(1);
    callbacks.onSkeletonChunk({
      ...base,
      kind: "skeletonChunk",
      chunk: {
        epoch: 1,
        fromOrdinal: 0,
        isFinal: true,
        entries: [
          {
            rowId: "unrelated-earlier-message",
            createdAt: 1,
            role: "user",
            byteLength: 64,
            bodyDigest: "1",
          },
          {
            rowId: unrelatedTailMessage.messageId,
            createdAt: unrelatedTailMessage.timestamp,
            role: "user",
            byteLength: 64,
            bodyDigest: "1",
          },
        ],
      },
    });
    await main.flush();
    ledger.clock.advance(1_000);
    await vi.advanceTimersByTimeAsync(0);
    await main.flush();
  });
  vi.useRealTimers();
}

/**
 * The copy of a message's text the chat keeps beside the box, and where it is
 * kept; `null` when the chat keeps none.
 */
export async function keptCopy(
  renderer: Renderer,
  messageId: string,
  actionId: string,
) {
  const { lastCopyPrompts, failedSendRestoration } =
    renderer.session.handle.store.getState();
  const { readUnsentMessage } =
    await import("@/stores/chats/unsent-message-store");
  const ids = (records: ReadonlyArray<{ readonly annotationId: string }>) =>
    records.map(({ annotationId }) => annotationId);
  const copies = [];
  if (Object.hasOwn(lastCopyPrompts, actionId)) {
    const copy = lastCopyPrompts[actionId];
    copies.push({
      where: "lastCopyPrompts",
      content: copy.content,
      comments: ids(copy.browserAnnotations),
    });
  }
  if (failedSendRestoration?.clientActionId === actionId)
    copies.push({
      where: "failedSendRestoration",
      content: failedSendRestoration.content,
      comments: ids(failedSendRestoration.browserAnnotations),
    });
  const unsent = readUnsentMessage(messageId);
  if (unsent !== null)
    copies.push({
      where: "unsent",
      content: unsent.restoreContent,
      comments: ids(unsent.browserAnnotations),
    });
  return copies;
}

export const FIRST = composerDoc("first message");
export const SECOND = composerDoc("second message");

/** The composer record main has saved, once it has written what it holds. */
export async function savedState(
  main: DesktopStateTestMain,
): Promise<Record<string, unknown>> {
  return { ...(await savedComposerState(main)) };
}

/** What that record keeps of `windowId`'s canvas comments. */
export async function savedWindowEntry(
  main: DesktopStateTestMain,
  windowId: string,
): Promise<unknown> {
  const { canvasByWindow } = await savedState(main);
  return isRecord(canvasByWindow) ? canvasByWindow[windowId] : undefined;
}
