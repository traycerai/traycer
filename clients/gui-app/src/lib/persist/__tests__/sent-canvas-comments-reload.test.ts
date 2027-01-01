import { expect, it, vi } from "vitest";
import { MESSAGE_CONTENT } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { confirmTaskMessage } from "./chat-draft-send-recovery.fixture";
import { canvasNote } from "./filled-after-send.fixture";
import {
  base,
  composerDoc,
  identity,
  publishDraftProjection,
  target,
  type Renderer,
} from "./mirrored-draft-delivery-test-support";
import {
  EMPTY_BOX,
  attach,
  box,
  closeWindow,
  harness,
  holding,
  neverArrives,
  openBeforeSnapshot,
  openWindow,
  pressSend,
  refuse,
  reload,
  restartApp,
  sendWithComment,
  start,
  typeWithComment,
} from "./sent-canvas-comments.fixture";
import { lose } from "./unsent-window-test-support";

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
        browserAnnotations: [canvasNote("one")],
      },
      timestamp: 2,
      sessionAnchor: null,
    },
  });
}

it("keeps a sent comment out of the box after a reload once its message arrived", async () => {
  const { main, ledger, renderer } = await start();
  const messageId = await sendWithComment(main, renderer);
  acceptMessage(renderer, messageId);

  const again = await reload(main, ledger, renderer, "w1");

  expect(box(again)).toEqual(EMPTY_BOX);
});

it("keeps a sent comment out of the box when main's emptied row is read back", async () => {
  const { main, ledger, renderer } = await start();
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
  const { main, ledger, renderer } = await start();
  const messageId = await sendWithComment(main, renderer);
  const again = await restartApp(main, ledger);
  const reader = await openBeforeSnapshot(again.main, again.ledger, "w1");

  await neverArrives(again.main, again.ledger, reader, messageId);

  expect(box(reader)).toEqual(holding(MESSAGE_CONTENT, "one"));
});

it("returns the text and the comment of a refused send, also after a reload", async () => {
  const { main, ledger, renderer } = await start();
  const messageId = await sendWithComment(main, renderer);
  await refuse(main, renderer, messageId);
  const returned = holding(MESSAGE_CONTENT, "one");
  expect(box(renderer)).toEqual(returned);

  const again = await reload(main, ledger, renderer, "w1");

  expect(box(again)).toEqual(returned);
});

it("keeps the text and the comment of a send main refuses to hold", async () => {
  const { main, ledger, renderer } = await start();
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
  const { main, ledger, renderer } = await start();
  const messageId = await sendWithComment(main, renderer);
  const other = await openWindow(main, ledger, "w2");
  attach(other, "other");
  await main.flush();
  confirmTaskMessage(renderer, messageId);

  const first = await reload(main, ledger, renderer, "w1");
  const second = await reload(main, ledger, other, "w2");

  expect(box(second).comments).toEqual(["other"]);
  expect(box(first).comments).toEqual([]);
});

it("leaves no comment in the box for a message kept in the chat as not sent", async () => {
  const { main, ledger, renderer } = await start();
  const messageId = await sendWithComment(main, renderer);
  lose(renderer);
  const { readUnsentMessage } =
    await import("@/stores/chats/unsent-message-store");
  expect(renderer.session.handle.store.getState().pendingActions).toEqual({});
  expect(readUnsentMessage(messageId)).not.toBeNull();

  const again = await reload(main, ledger, renderer, "w1");

  expect(box(again)).toEqual(EMPTY_BOX);
});

it("shows a comment again after a reload while its message is on its way", async () => {
  const { main, ledger, renderer } = await start();
  const messageId = await sendWithComment(main, renderer);
  expect(box(renderer)).toEqual(EMPTY_BOX);

  await closeWindow(main, ledger, renderer, "w1");
  const reader = await openBeforeSnapshot(main, ledger, "w1");
  expect(box(reader)).toEqual(holding(EMPTY_BOX.content, "one"));

  await neverArrives(main, ledger, reader, messageId);
  expect(box(reader)).toEqual(holding(MESSAGE_CONTENT, "one"));
});
