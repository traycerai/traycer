import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import { expect, it, vi } from "vitest";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { canvasNote } from "./filled-after-send.fixture";
import {
  base,
  composerDoc,
  holdComposerProjections,
  identity,
  target,
  type Renderer,
} from "./mirrored-draft-delivery-test-support";
import {
  EMPTY_BOX,
  SECOND,
  actionOf,
  attach,
  box,
  draw,
  harness,
  holding,
  keptCopy,
  neverArrives,
  openBeforeSnapshot,
  openWindow,
  refuse,
  reload,
  restartApp,
  sendBox,
  sendWithComment,
  start,
  type,
} from "./sent-canvas-comments.fixture";
import { lose } from "./unsent-window-test-support";

const sender = { type: "user" as const, userId: target.accountId };

it("shows only the later comment once the host has queued the message", async () => {
  const { main, ledger, renderer } = await start();
  const messageId = await sendWithComment(main, renderer);
  attach(renderer, "two");
  await main.flush();

  await draw(renderer, async () => {
    renderer.session.callbacks().onQueueChanged({
      ...base,
      kind: "queueChanged",
      queue: {
        status: "idle",
        items: [
          {
            kind: "prompt",
            queueItemId: "q1",
            messageId,
            message: {
              kind: "user",
              content: MESSAGE_CONTENT,
              browserAnnotations: [canvasNote("one")],
            },
            sender,
            settings: PICKED_SETTINGS,
            accountContext: { type: "PERSONAL" },
            sentFromHostId: null,
            delivery: "next_turn",
            status: "pending",
            targetTurnId: null,
            steerRequest: null,
            fallbackReason: null,
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      },
    });
    await main.flush();
  });

  expect(box(renderer)).toEqual(holding(EMPTY_BOX.content, "two"));
  const again = await reload(main, ledger, renderer, "w1");
  expect(box(again)).toEqual(holding(EMPTY_BOX.content, "two"));
});

/** The connection drops, and comes back with these messages in the chat. */
function reconnectWith(renderer: Renderer, messages: Message[]): void {
  const callbacks = renderer.session.callbacks();
  callbacks.onConnectionStatus("reconnecting", null, null, null);
  renderer.chat.emitLegacySnapshot(
    {
      ...callbacks,
      onSnapshot(frame) {
        callbacks.onSnapshot({
          ...frame,
          snapshot: {
            ...frame.snapshot,
            chat: { ...frame.snapshot.chat, messages },
          },
        });
      },
    },
    identity,
    { pendingFallback: undefined, pendingReturn: undefined },
  );
}

it("keeps the message as not sent with its comment when the connection comes back without it", async () => {
  const { main, ledger, renderer } = await start();
  const messageId = await sendWithComment(main, renderer);
  const actionId = actionOf(renderer, messageId);
  attach(renderer, "two");
  await main.flush();

  await draw(renderer, async () => {
    lose(renderer);
    await main.flush();
  });

  const later = holding(EMPTY_BOX.content, "two");
  const notSent = [
    { where: "unsent", content: MESSAGE_CONTENT, comments: ["one"] },
  ];
  expect(box(renderer)).toEqual(later);
  expect(await keptCopy(renderer, messageId, actionId)).toEqual(notSent);
  const again = await reload(main, ledger, renderer, "w1");
  expect(box(again)).toEqual(later);
  expect(await keptCopy(again, messageId, actionId)).toEqual(notSent);
});

it("shows only the later comment when the connection comes back with the message", async () => {
  const { main, ledger, renderer } = await start();
  const messageId = await sendWithComment(main, renderer);
  attach(renderer, "two");
  await main.flush();

  await draw(renderer, async () => {
    reconnectWith(renderer, [
      {
        role: "user",
        messageId,
        sender,
        message: {
          kind: "user",
          content: MESSAGE_CONTENT,
          browserAnnotations: [canvasNote("one")],
        },
        timestamp: 2,
        sessionAnchor: null,
      },
    ]);
    await main.flush();
  });

  expect(box(renderer)).toEqual(holding(EMPTY_BOX.content, "two"));
  const again = await reload(main, ledger, renderer, "w1");
  expect(box(again)).toEqual(holding(EMPTY_BOX.content, "two"));
});

it("shows another window's new draft without the comment this one sent", async () => {
  const { main, ledger, renderer } = await start();
  await sendWithComment(main, renderer);
  const other = await openWindow(main, ledger, "w2");
  type(other, "second message");
  await main.flush();

  expect(box(renderer)).toEqual(holding(SECOND));
  const again = await reload(main, ledger, renderer, "w1");
  expect(box(again)).toEqual(holding(SECOND));
});

it("keeps a returned comment in its window when another window types on the text first", async () => {
  const { main, ledger, renderer } = await start();
  const messageId = await sendWithComment(main, renderer);
  const other = await openWindow(main, ledger, "w2");

  await refuse(main, renderer, messageId);
  expect(box(other)).toEqual(holding(MESSAGE_CONTENT));
  type(other, "second message");
  await main.flush();

  expect(box(renderer)).toEqual(holding(SECOND, "one"));
  const again = await reload(main, ledger, renderer, "w1");
  expect(box(again)).toEqual(holding(SECOND, "one"));
});

it("loses nothing when the person types before their window sees the message come back", async () => {
  const { main, ledger } = await harness.startMain();
  const held = holdComposerProjections(main, "w1");
  harness.cleanup.push(() => held.release());
  const renderer = await openWindow(main, ledger, "w1");
  const messageId = await sendWithComment(main, renderer);
  held.hold();
  await refuse(main, renderer, messageId);
  expect(held.count()).toBeGreaterThan(0);
  expect(box(renderer)).toEqual(EMPTY_BOX);

  type(renderer, "second message");
  held.release();
  await main.flush();

  const both = holding(composerDoc("fix the login bug second message"), "one");
  expect(box(renderer)).toEqual(both);
  const again = await reload(main, ledger, renderer, "w1");
  expect(box(again)).toEqual(both);
});

it("returns a comment this window saved beside a take that holds none, as an older version wrote them", async () => {
  const { main, ledger, renderer } = await start();
  const take = vi.spyOn(main.service, "prepareChatDraftTake");
  harness.cleanup.push(() => take.mockRestore());
  type(renderer, "second message");
  await main.flush();
  const messageId = await sendBox(main, renderer);
  expect(take).toHaveBeenCalled();
  expect(JSON.stringify(take.mock.calls)).not.toContain("canvasWindowId");
  // Saved by the window alone, which is where that version kept it.
  attach(renderer, "one");
  await main.flush();
  const restarted = await restartApp(main, ledger);
  const reader = await openBeforeSnapshot(restarted.main, restarted.ledger);

  await neverArrives(restarted.main, restarted.ledger, reader, messageId);

  expect(box(reader)).toEqual(holding(SECOND, "one"));
});
