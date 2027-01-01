import { expect, it } from "vitest";
import { MESSAGE_CONTENT } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { confirmTaskMessage } from "./chat-draft-send-recovery.fixture";
import type { DesktopStateTestMain } from "./desktop-state-test-bridge";
import { address, type Renderer } from "./mirrored-draft-delivery-test-support";
import {
  attach,
  attachRecord,
  box,
  dispatchBox,
  holding,
  neverArrives,
  openBeforeSnapshot,
  pageNote,
  refuse,
  reload,
  restartApp,
  sendBox,
  sendWithComment,
  start,
  takeOff,
  takeOffAndUndo,
  typeWithComment,
} from "./sent-canvas-comments.fixture";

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
