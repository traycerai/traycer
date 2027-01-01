import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import { expect, it, vi } from "vitest";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import type { BrowserAnnotationRecord } from "@/lib/browser-view/annotation/browser-annotation-record";
import type { DesktopStateTestMain } from "./desktop-state-test-bridge";
import { canvasNote } from "./filled-after-send.fixture";
import {
  base,
  composerDoc,
  holdComposerProjections,
  identity,
  savedComposerState,
  target,
  type Renderer,
} from "./mirrored-draft-delivery-test-support";
import {
  EMPTY_BOX,
  FIRST,
  SECOND,
  actionOf,
  attach,
  box,
  closeWindow,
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

/** The host says it has queued the message. */
function queue(
  renderer: Renderer,
  messageId: string,
  browserAnnotations: BrowserAnnotationRecord[],
): void {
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
            browserAnnotations,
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
}

it("shows only the later comment once the host has queued the message", async () => {
  const { main, ledger, renderer } = await start();
  const messageId = await sendWithComment(main, renderer);
  attach(renderer, "two");
  await main.flush();

  await draw(renderer, async () => {
    queue(renderer, messageId, [canvasNote("one")]);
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
  const reader = await openBeforeSnapshot(
    restarted.main,
    restarted.ledger,
    "w1",
  );

  await neverArrives(restarted.main, restarted.ledger, reader, messageId);

  expect(box(reader)).toEqual(holding(SECOND, "one"));
});

/** The returned comments main still holds for w1 to take. */
async function waitingForFirstWindow(
  main: DesktopStateTestMain,
): Promise<string[]> {
  const state = await savedComposerState(main);
  const returned: unknown = Reflect.get(state, "returnedCanvasByWindow");
  if (typeof returned !== "object" || returned === null) return [];
  const waiting: unknown = Reflect.get(returned, "w1");
  if (typeof waiting !== "object" || waiting === null) return [];
  return Object.values(waiting).map(String);
}

/** w1 sends with comment "one" and closes; w2 is left to settle the message. */
async function closeSenderAndReturnThroughAnother() {
  const { main, ledger, renderer } = await start();
  const messageId = await sendWithComment(main, renderer);
  const other = await openBeforeSnapshot(main, ledger, "w2");
  await closeWindow(main, ledger, renderer, "w1");
  await neverArrives(main, ledger, other, messageId);
  expect(box(other)).toEqual(holding(MESSAGE_CONTENT));
  return { main, ledger, other };
}

it("keeps a returned comment for its closed window until that window opens", async () => {
  const { main, ledger, other } = await closeSenderAndReturnThroughAnother();
  type(other, "second message");
  await main.flush();
  expect(await waitingForFirstWindow(main)).toEqual([
    expect.stringContaining('"annotationId":"one"'),
  ]);

  const back = await openWindow(main, ledger, "w1");
  await main.flush();

  expect(box(back)).toEqual(holding(SECOND, "one"));
  expect(await waitingForFirstWindow(main)).toEqual([]);
  const again = await reload(main, ledger, back, "w1");
  expect(box(again)).toEqual(holding(SECOND, "one"));
});

it("shows a closed window its comment again after another window sent the returned text", async () => {
  const { main, ledger, other } = await closeSenderAndReturnThroughAnother();
  const resentId = await sendBox(main, other);
  await draw(other, async () => {
    queue(other, resentId, []);
    await main.flush();
  });
  expect(box(other)).toEqual(EMPTY_BOX);

  const back = await openWindow(main, ledger, "w1");
  await main.flush();

  expect(box(back)).toEqual(holding(EMPTY_BOX.content, "one"));
});

it("keeps both comments when one is attached before the window sees the other come back", async () => {
  const { main, ledger } = await harness.startMain();
  const held = holdComposerProjections(main, "w1");
  harness.cleanup.push(() => held.release());
  const renderer = await openWindow(main, ledger, "w1");
  const messageId = await sendWithComment(main, renderer);
  const other = await openWindow(main, ledger, "w2");
  held.hold();
  await refuse(main, renderer, messageId);
  expect(held.count()).toBeGreaterThan(0);

  attach(renderer, "two");
  await main.flush();
  expect(box(other)).toEqual(holding(MESSAGE_CONTENT));
  type(other, "second message");
  await main.flush();
  held.release();
  await main.flush();

  const both = holding(SECOND, "one", "two");
  expect(box(renderer)).toEqual(both);
  const again = await reload(main, ledger, renderer, "w1");
  expect(box(again)).toEqual(both);
});

// One proof settles both: one text takes the box, the chat keeps the other.
it("keeps both comments when two messages come back to a closed window", async () => {
  const { main, ledger, renderer } = await start();
  type(renderer, "first message");
  attach(renderer, "one");
  await main.flush();
  const firstId = await sendBox(main, renderer);
  const actionId = actionOf(renderer, firstId);
  type(renderer, "second message");
  attach(renderer, "two");
  await main.flush();
  const secondId = await sendBox(main, renderer);
  const other = await openBeforeSnapshot(main, ledger, "w2");
  await closeWindow(main, ledger, renderer, "w1");
  await neverArrives(main, ledger, other, firstId, secondId);

  const back = await openWindow(main, ledger, "w1");
  await main.flush();

  expect(box(back)).toEqual(holding(SECOND, "two"));
  expect(await keptCopy(back, firstId, actionId)).toEqual([
    { where: "lastCopyPrompts", content: FIRST, comments: ["one"] },
  ]);
});
