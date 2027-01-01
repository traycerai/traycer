import { expect, it } from "vitest";
import { MESSAGE_CONTENT } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { confirmTaskMessage } from "./chat-draft-send-recovery.fixture";
import {
  EMPTY_BOX,
  FIRST,
  SECOND,
  actionOf,
  attach,
  box,
  draw,
  holding,
  keptCopy,
  openWindow,
  refuse,
  reload,
  restartApp,
  sendBox,
  sendWithComment,
  start,
  takeOff,
  type,
} from "./sent-canvas-comments.fixture";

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
