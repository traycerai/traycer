import { canvasAnnotationRecordSchema } from "@traycer/protocol/persistence/epic/schemas";
import { expect, it, vi } from "vitest";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { HELD_LANDING_SEND_DEADLINE_MS } from "@traycer-clients/shared/landing-send-operations";
import { nodeDesktopStateFs } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import { confirmTaskMessage } from "./chat-draft-send-recovery.fixture";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestMain,
} from "./desktop-state-test-bridge";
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
  publishDraftProjection,
  target,
  type Renderer,
} from "./mirrored-draft-delivery-test-support";
import { lose } from "./unsent-window-test-support";
import { ManualSendsClock } from "./undelivered-sends-test-main";

const harness = createMirroredDraftDeliveryHarness();

function comment(annotationId: string) {
  return canvasAnnotationRecordSchema.parse({
    kind: "browser-annotation",
    annotationId,
    source: {
      kind: "canvas",
      artifactId: "artifact-1",
      boardPath: "boards/home.html",
      canvasPage: null,
      artifactTitle: "Study",
    },
    capturedAt: 1,
    comment: "canvas note",
    counts: { elements: 1, regions: 0, strokes: 0 },
    elements: [],
    imageFileName: null,
    imageHash: null,
  });
}

/** The box's text and the ids of the comments attached to it. */
function box({ composer }: Renderer) {
  const { content, browserAnnotations } =
    composer.readComposerDraftSnapshot(address);
  return {
    content,
    comments: browserAnnotations.map(({ annotationId }) => annotationId),
  };
}

const EMPTY_BOX = {
  content: { type: "doc", content: [{ type: "paragraph" }] },
  comments: [],
};

function attach(renderer: Renderer, annotationId: string): void {
  renderer.composer.useComposerDraftStore
    .getState()
    .addBrowserAnnotation(address, comment(annotationId));
  renderer.composer.recordComposerAuthoredEdit(address);
}

/** Types the message and attaches comment "one". */
async function typeWithComment(
  main: DesktopStateTestMain,
  renderer: Renderer,
): Promise<void> {
  renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, MESSAGE_CONTENT, null);
  attach(renderer, "one");
  await main.flush();
}

function pressSend(renderer: Renderer) {
  return renderer.session.handle.store.getState().sendMessage({
    content: sendable(MESSAGE_CONTENT),
    sender: { type: "user", userId: target.accountId },
    settings: PICKED_SETTINGS,
    attachments: [],
    deliveryPolicy: "auto",
    restore: {
      content: MESSAGE_CONTENT,
      browserAnnotations: [comment("one")],
      ...renderer.mirror.captureComposerDraftDeliveries(address, target.hostId),
    },
  });
}

/** Sends the box as the composer does, leaving its writes on their way. */
function dispatchBox(renderer: Renderer): string {
  const dispatched = pressSend(renderer);
  if (dispatched === null) throw new Error("expected a chat send");
  renderer.composer.detachComposerDraftAfterDispatch(address);
  return dispatched.messageId;
}

async function sendWithComment(
  main: DesktopStateTestMain,
  renderer: Renderer,
): Promise<string> {
  await typeWithComment(main, renderer);
  const messageId = dispatchBox(renderer);
  await main.flush();
  return messageId;
}

function acceptMessage(renderer: Renderer, messageId: string): void {
  renderer.session.callbacks().onMessageAccepted({
    ...base,
    kind: "messageAccepted",
    message: {
      role: "user",
      messageId,
      sender: { type: "user", userId: target.accountId },
      message: {
        kind: "user",
        content: MESSAGE_CONTENT,
        browserAnnotations: [comment("one")],
      },
      timestamp: 2,
      sessionAnchor: null,
    },
  });
}

async function reload(
  main: DesktopStateTestMain,
  ledger: LandingSendsTestMain,
  renderer: Renderer,
  windowId: string,
): Promise<Renderer> {
  await main.flush();
  renderer.session.handle.dispose();
  ledger.closeWindow(windowId);
  return harness.openRenderer(main, ledger, windowId);
}

it("keeps a sent comment out of the box after a reload once its message arrived", async () => {
  const { main, ledger, renderer } = await harness.start();
  const messageId = await sendWithComment(main, renderer);
  acceptMessage(renderer, messageId);

  const again = await reload(main, ledger, renderer, "w1");

  expect(box(again)).toEqual(EMPTY_BOX);
});

it("keeps a sent comment out of the box when main's emptied row is read back", async () => {
  const { main, ledger, renderer } = await harness.start();
  await sendWithComment(main, renderer);

  await publishDraftProjection(harness, main, ledger, "w2");

  expect(
    renderer.composer.readComposerDraftSnapshot({
      epicId: identity.epicId,
      chatId: "unrelated-chat",
    }).content,
  ).toEqual(composerDoc("unrelated"));
  expect(box(renderer)).toEqual(EMPTY_BOX);
});

it("returns the text and the comment of a message that never arrived", async () => {
  const { main, ledger, renderer } = await harness.start();
  const messageId = await sendWithComment(main, renderer);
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
  const reader = await harness.openRendererBeforeSnapshot(
    restarted,
    reopened,
    "w1",
    null,
  );
  const deadline = reopened.clock.now() + HELD_LANDING_SEND_DEADLINE_MS;
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  harness.cleanup.push(() => vi.useRealTimers());
  vi.setSystemTime(deadline - 1);
  const callbacks = reader.session.callbacks();
  reader.session.handle.store
    .getState()
    .bindComposerRestoreTarget(() => address);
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
  ).toMatchObject([{ messageId }]);
  await vi.advanceTimersByTimeAsync(1);
  // A complete index without the message is the proof it never arrived.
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
  await restarted.flush();
  reopened.clock.advance(1_000);
  await vi.advanceTimersByTimeAsync(0);
  await restarted.flush();

  expect(box(reader)).toEqual({ content: MESSAGE_CONTENT, comments: ["one"] });
});

it("returns the text and the comment of a refused send, also after a reload", async () => {
  const { main, ledger, renderer } = await harness.start();
  renderer.session.handle.store
    .getState()
    .bindComposerRestoreTarget(() => address);
  const messageId = await sendWithComment(main, renderer);
  const action = Object.values(
    renderer.session.handle.store.getState().pendingActions,
  ).find((pending) => pending.messageId === messageId);
  if (action === undefined) throw new Error("expected a pending send");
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
  await main.flush();
  const returned = { content: MESSAGE_CONTENT, comments: ["one"] };
  expect(box(renderer)).toEqual(returned);

  const again = await reload(main, ledger, renderer, "w1");

  expect(box(again)).toEqual(returned);
});

it.each([
  {
    writes: "once the send is written",
    settle: (main: DesktopStateTestMain) => main.flush(),
  },
  {
    writes: "before anything is written",
    settle: () => Promise.resolve(),
  },
])(
  "keeps a comment attached after the send, $writes, and not the sent one",
  async ({ settle }) => {
    const { main, ledger, renderer } = await harness.start();
    await typeWithComment(main, renderer);
    const messageId = dispatchBox(renderer);
    await settle(main);
    attach(renderer, "two");
    await settle(main);
    confirmTaskMessage(renderer, messageId);
    await main.flush();
    expect(box(renderer).comments).toEqual(["two"]);

    const again = await reload(main, ledger, renderer, "w1");

    expect(box(again).comments).toEqual(["two"]);
  },
);

it("keeps the text and the comment of a send main refuses to hold", async () => {
  const { main, ledger, renderer } = await harness.start();
  await typeWithComment(main, renderer);
  // Main cannot take the draft, so it answers that it does not hold the send.
  const refusal = vi
    .spyOn(main.service, "prepareChatDraftTake")
    .mockReturnValue(null);

  expect(pressSend(renderer)).toBeNull();

  expect(refusal).toHaveBeenCalled();
  expect(renderer.session.sent.filter(({ kind }) => kind === "send")).toEqual(
    [],
  );
  const kept = { content: MESSAGE_CONTENT, comments: ["one"] };
  expect(box(renderer)).toEqual(kept);

  const again = await reload(main, ledger, renderer, "w1");

  expect(box(again)).toEqual(kept);
});

it("leaves another window's comment on the same chat", async () => {
  const { main, ledger, renderer } = await harness.start();
  const messageId = await sendWithComment(main, renderer);
  const other = await harness.openRenderer(main, ledger, "w2");
  attach(other, "other");
  await main.flush();
  confirmTaskMessage(renderer, messageId);

  const first = await reload(main, ledger, renderer, "w1");
  const second = await reload(main, ledger, other, "w2");

  expect(box(second).comments).toEqual(["other"]);
  expect(box(first).comments).toEqual([]);
});

it("leaves no comment in the box for a message kept in the chat as not sent", async () => {
  const { main, ledger, renderer } = await harness.start();
  const messageId = await sendWithComment(main, renderer);
  lose(renderer);
  const { readUnsentMessage } =
    await import("@/stores/chats/unsent-message-store");
  expect(renderer.session.handle.store.getState().pendingActions).toEqual({});
  expect(readUnsentMessage(messageId)).not.toBeNull();

  const again = await reload(main, ledger, renderer, "w1");

  expect(box(again)).toEqual(EMPTY_BOX);
});
