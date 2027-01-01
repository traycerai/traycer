import { expect, it, vi } from "vitest";
import { MESSAGE_CONTENT } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { confirmTaskMessage } from "./chat-draft-send-recovery.fixture";
import type { DesktopStateTestMain } from "./desktop-state-test-bridge";
import { canvasNote } from "./filled-after-send.fixture";
import {
  address,
  base,
  composerDoc,
  identity,
  publishDraftProjection,
  target,
  type Renderer,
} from "./mirrored-draft-delivery-test-support";
import {
  EMPTY_BOX,
  FIRST,
  SECOND,
  actionOf,
  attach,
  attachRecord,
  box,
  closeWindow,
  dispatchBox,
  draw,
  harness,
  holding,
  keptCopy,
  neverArrives,
  openBeforeSnapshot,
  openWindow,
  pageNote,
  pressSend,
  refuse,
  reload,
  restartApp,
  sendBox,
  sendWithComment,
  start,
  takeOff,
  takeOffAndUndo,
  type,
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
    const { main, ledger, renderer } = await start();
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

it.each([
  {
    then: "left attached",
    change: () => undefined,
    comments: ["one", "two"],
  },
  {
    then: "taken off again",
    change: (renderer: Renderer) => takeOff(renderer, "two"),
    comments: ["one"],
  },
  {
    then: "taken off and undone",
    change: (renderer: Renderer) => takeOffAndUndo(renderer, "two"),
    comments: ["one", "two"],
  },
])(
  "returns a refused message's comment beside one attached while it waited and $then",
  async ({ change, comments }) => {
    const { main, ledger, renderer } = await start();
    const messageId = await sendWithComment(main, renderer);
    attach(renderer, "two");
    await main.flush();
    change(renderer);
    await main.flush();

    await refuse(main, renderer, messageId);

    expect(box(renderer)).toEqual(holding(MESSAGE_CONTENT, ...comments));
    const again = await reload(main, ledger, renderer, "w1");
    expect(box(again)).toEqual(holding(MESSAGE_CONTENT, ...comments));
  },
);

it("returns a refused browser-page comment beside a canvas one attached while it waited", async () => {
  const { main, ledger, renderer } = await start();
  renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, MESSAGE_CONTENT, null);
  attachRecord(renderer, pageNote("one"));
  await main.flush();
  const messageId = await sendBox(main, renderer);
  attach(renderer, "two");
  await main.flush();

  await refuse(main, renderer, messageId);

  const both = holding(MESSAGE_CONTENT, "one", "two");
  expect(box(renderer)).toEqual(both);
  const again = await reload(main, ledger, renderer, "w1");
  expect(box(again)).toEqual(both);
});

it("returns both comments when the app restarts before a message that never arrived", async () => {
  const { main, ledger, renderer } = await start();
  const messageId = await sendWithComment(main, renderer);
  attach(renderer, "two");
  await main.flush();
  const restarted = await restartApp(main, ledger);
  const reader = await openBeforeSnapshot(
    restarted.main,
    restarted.ledger,
    "w1",
  );

  await neverArrives(restarted.main, restarted.ledger, reader, messageId);

  expect(box(reader)).toEqual(holding(MESSAGE_CONTENT, "one", "two"));
  const again = await reload(restarted.main, restarted.ledger, reader, "w1");
  expect(box(again)).toEqual(holding(MESSAGE_CONTENT, "one", "two"));
});

it("never returns a comment taken off before the send", async () => {
  const { main, ledger, renderer } = await start();
  await typeWithComment(main, renderer);
  attach(renderer, "three");
  await main.flush();
  takeOff(renderer, "three");
  await main.flush();
  const messageId = await sendBox(main, renderer);

  await refuse(main, renderer, messageId);

  expect(box(renderer)).toEqual(holding(MESSAGE_CONTENT, "one"));
  const again = await reload(main, ledger, renderer, "w1");
  expect(box(again)).toEqual(holding(MESSAGE_CONTENT, "one"));
});

it("keeps a returned comment off once the person takes it off", async () => {
  const { main, ledger, renderer } = await start();
  const messageId = await sendWithComment(main, renderer);
  await refuse(main, renderer, messageId);
  takeOff(renderer, "one");

  const again = await reload(main, ledger, renderer, "w1");

  expect(box(again)).toEqual(holding(MESSAGE_CONTENT));
});

it("leaves the box empty once a returned message is sent again and arrives", async () => {
  const { main, ledger, renderer } = await start();
  const messageId = await sendWithComment(main, renderer);
  await refuse(main, renderer, messageId);
  const secondId = await sendBox(main, renderer);
  confirmTaskMessage(renderer, secondId);
  await main.flush();
  expect(box(renderer)).toEqual(EMPTY_BOX);

  const again = await reload(main, ledger, renderer, "w1");

  expect(box(again)).toEqual(EMPTY_BOX);
});

/** Sends FIRST with comment "one", then SECOND with "two", neither answered. */
async function sendTwo() {
  const started = await start();
  const { main, renderer } = started;
  type(renderer, "first message");
  attach(renderer, "one");
  await main.flush();
  const first = await sendBox(main, renderer);
  type(renderer, "second message");
  attach(renderer, "two");
  await main.flush();
  const second = await sendBox(main, renderer);
  return { ...started, first, second };
}

it.each([
  {
    refused: "the first",
    arrived: "the second",
    returned: holding(FIRST, "one"),
    pick: ({ first, second }: { first: string; second: string }) => ({
      no: first,
      yes: second,
    }),
  },
  {
    refused: "the second",
    arrived: "the first",
    returned: holding(SECOND, "two"),
    pick: ({ first, second }: { first: string; second: string }) => ({
      no: second,
      yes: first,
    }),
  },
])(
  "returns only $refused of two messages on their way when $arrived arrives",
  async ({ returned, pick }) => {
    const { main, ledger, renderer, first, second } = await sendTwo();
    const { no, yes } = pick({ first, second });

    await refuse(main, renderer, no);
    await draw(renderer, async () => {
      confirmTaskMessage(renderer, yes);
      await main.flush();
    });

    expect(box(renderer)).toEqual(returned);
    const again = await reload(main, ledger, renderer, "w1");
    expect(box(again)).toEqual(returned);
  },
);

it.each([
  { order: "first", back: FIRST, copy: SECOND, id: "two" },
  { order: "second", back: SECOND, copy: FIRST, id: "one" },
])(
  "loses neither comment when both messages are refused, the $order one first",
  async ({ order, back, copy, id }) => {
    const { main, ledger, renderer, first, second } = await sendTwo();
    const [early, late] = order === "first" ? [first, second] : [second, first];
    const lateAction = actionOf(renderer, late);

    for (const messageId of [early, late])
      await refuse(main, renderer, messageId);

    const kept = { where: "lastCopyPrompts", content: copy };
    const both = holding(back, "one", "two");
    expect(box(renderer)).toEqual(both);
    expect(await keptCopy(renderer, late, lateAction)).toEqual([
      { ...kept, comments: [id] },
    ]);
    const again = await reload(main, ledger, renderer, "w1");
    expect(box(again)).toEqual(both);
    expect(await keptCopy(again, late, lateAction)).toEqual([
      { ...kept, comments: [] },
    ]);
  },
);

it("keeps a refused message's text and comment in a copy when the box has new text", async () => {
  const { main, ledger, renderer } = await start();
  const messageId = await sendWithComment(main, renderer);
  const actionId = actionOf(renderer, messageId);
  type(renderer, "second message");
  attach(renderer, "two");
  await main.flush();

  await refuse(main, renderer, messageId);

  expect(box(renderer)).toEqual(holding(SECOND, "one", "two"));
  const copies = await keptCopy(renderer, messageId, actionId);
  expect(copies).toContainEqual({
    where: "lastCopyPrompts",
    content: MESSAGE_CONTENT,
    comments: ["one"],
  });
  const again = await reload(main, ledger, renderer, "w1");
  expect(box(again)).toEqual(holding(SECOND, "one", "two"));
});

it("still has the refused message's copy after the app restarts", async () => {
  const { main, ledger, renderer } = await start();
  const messageId = await sendWithComment(main, renderer);
  const actionId = actionOf(renderer, messageId);
  type(renderer, "second message");
  attach(renderer, "two");
  await main.flush();
  await refuse(main, renderer, messageId);

  const restarted = await restartApp(main, ledger);
  const reader = await openWindow(restarted.main, restarted.ledger, "w1");

  expect(box(reader)).toEqual(holding(SECOND, "one", "two"));
  expect(await keptCopy(reader, messageId, actionId)).toContainEqual({
    where: "lastCopyPrompts",
    content: MESSAGE_CONTENT,
    comments: [],
  });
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
