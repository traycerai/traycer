import { expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { stampDraftKey } from "@traycer-clients/shared/draft-entry-operations";
import type { LandingSendsRequest } from "@traycer-clients/shared/landing-send-operations";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { MESSAGE_CONTENT } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  harness,
  mirroredDraft,
  openRenderer,
} from "./mirrored-draft-delivery.fixture";
import { DesktopStateTestMain } from "./desktop-state-test-bridge";
import { LandingSendsTestMain } from "./landing-sends-test-main";
import { ManualSendsClock } from "./undelivered-sends-test-main";
import {
  address,
  base,
  composerDoc,
  dispatchCaptured,
  holdComposerProjections,
  identity,
  publishDraftProjection,
  savedComposerState,
  savedLease,
  setupFailedEvent,
  target,
  type Renderer,
  withdrawOpening,
} from "./mirrored-draft-delivery-test-support";
import { supplyWithNoComputer } from "@/lib/composer/__tests__/supply-files-fixtures";

/**
 * A keystroke authors the edit to main, and main projects the record back to
 * every window, the typing one included. That projection of the window's own
 * edit holds nothing the window did not already hold: it wakes none of the
 * restore drivers a chat tile hosts. A projection that brings something new,
 * a sibling's re-stamp of the same text included, still wakes them, and a
 * restore main refused is still asked again on it.
 */
const KEY = chatDraftKey(address);
const RESTORED: JsonContent = composerDoc("restored opening");

interface Window {
  readonly renderer: Renderer;
  /** Rewrites a request to main on its way in, until cleared. */
  tamper: ((request: LandingSendsRequest) => LandingSendsRequest) | null;
  /**
   * The restore drivers a chat tile's session view hosts, mounted as that
   * view mounts them; `renders` counts the host's renders.
   */
  readonly mountTile: () => Promise<{ readonly renders: () => number }>;
  readonly act: (work: () => Promise<void> | void) => Promise<void>;
}

async function openWindow(
  main: DesktopStateTestMain,
  ledger: LandingSendsTestMain,
  windowId: string,
): Promise<Window> {
  const renderer = await openRenderer(main, ledger, windowId);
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
  const opened: Window = {
    renderer,
    tamper: null,
    act: async (work) => {
      await act(async () => {
        await work();
      });
    },
    mountTile: async () => {
      let renders = 0;
      await opened.act(() => {
        renderHook(() => {
          renders += 1;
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
      });
      return { renders: () => renders };
    },
  };
  renderer.port.installDesktopLandingSends({
    ...renderer.landingSends,
    call: (request) =>
      renderer.landingSends.call(
        opened.tamper === null ? request : opened.tamper(request),
      ),
  });
  return opened;
}

async function newMain() {
  window.localStorage.clear();
  const main = await DesktopStateTestMain.create();
  harness.preferences = main;
  const ledger = await LandingSendsTestMain.attach(
    main.service,
    main.directory,
    new ManualSendsClock(),
  );
  harness.retirements = ledger;
  return { main, ledger };
}

/** What chat-composer.tsx does on a document change: the edit, then its authoring to main. */
function typeInto(renderer: Renderer, text: string): void {
  renderer.composer.useComposerDraftStore
    .getState()
    .setSnapshot(address, composerDoc(text), caretAfter(text));
  renderer.composer.recordComposerAuthoredEdit(address);
}

function caretAfter(text: string) {
  return { from: text.length + 1, to: text.length + 1 };
}

/** Main's saved row for the test's chat, as its record keeps it. */
async function savedRow(main: DesktopStateTestMain) {
  const saved = (await savedComposerState(main)).drafts[
    stampDraftKey(identity.userId, KEY)
  ];
  if (saved === undefined) throw new Error("main saved no row");
  return JSON.parse(saved) as {
    readonly content: JsonContent;
    readonly draftEditId: string;
  };
}

/** A restore of the opening main refuses: the slot's clear revision moved. */
function staleClear(request: LandingSendsRequest): LandingSendsRequest {
  return request.kind === "restore-draft"
    ? {
        ...request,
        edit: {
          ...request.edit,
          clearRevision: request.edit.clearRevision + 1,
        },
      }
    : request;
}

it("main's projection of each keystroke wakes no restore driver, and what was typed stays in the composer and in main's record", async () => {
  const { main, ledger } = await newMain();
  const held = holdComposerProjections(main, "w1");
  const w1 = await openWindow(main, ledger, "w1");
  const tile = await w1.mountTile();
  held.hold();

  for (const text of ["h", "hi", "hi!"]) {
    await w1.act(() => typeInto(w1.renderer, text));
    await w1.act(() => main.flush());
    expect(held.count()).toBeGreaterThan(0);
    const afterKeystroke = tile.renders();

    await w1.act(async () => {
      held.deliver(held.count());
      await main.flush();
    });

    expect(tile.renders()).toBe(afterKeystroke);
  }
  held.release();

  const row = w1.renderer.composer.readComposerDraftSnapshot(address);
  expect(row).toMatchObject({
    content: composerDoc("hi!"),
    selection: caretAfter("hi!"),
  });
  const saved = await savedRow(main);
  expect(saved.content).toEqual(composerDoc("hi!"));
  expect(row.draftEditId).toBe(saved.draftEditId);
  const reader = await openRenderer(main, ledger, "reader");
  expect(reader.composer.readComposerDraftSnapshot(address)).toMatchObject({
    content: composerDoc("hi!"),
    draftId: row.draftId,
  });
});

it("a projection of another window's edit of an unrelated chat still wakes the restore drivers", async () => {
  const { main, ledger } = await newMain();
  const w1 = await openWindow(main, ledger, "w1");
  const tile = await w1.mountTile();
  await w1.act(() => typeInto(w1.renderer, "typed"));
  await w1.act(() => main.flush());
  const before = tile.renders();

  await w1.act(() =>
    publishDraftProjection(harness, main, ledger, "w-projection"),
  );

  expect(tile.renders()).toBeGreaterThan(before);
});

it("a sibling's write of the same text, which main stamps with the sibling's edit, still wakes the restore drivers", async () => {
  const { main, ledger } = await newMain();
  // Both windows stamp what they type at the same moment.
  harness.alignRendererLaunchTime(ledger.clock);
  const first = await openRenderer(main, ledger, "w-base");
  typeInto(first, "base");
  await main.flush();
  // The sibling does not hear of this window's typing.
  const siblingProjections = holdComposerProjections(main, "w2");
  const w1 = await openWindow(main, ledger, "w1");
  const w2 = await openWindow(main, ledger, "w2");
  siblingProjections.hold();
  const tile = await w1.mountTile();
  await w1.act(async () => {
    typeInto(w1.renderer, "same text");
    await main.flush();
  });
  const held =
    w1.renderer.composer.useComposerDraftStore.getState().drafts[KEY];
  const heldStamp = held?.draftEditId;
  expect(heldStamp).toBe((await savedRow(main)).draftEditId);
  const before = tile.renders();

  await w1.act(async () => {
    typeInto(w2.renderer, "same text");
    await main.flush();
  });

  const saved = await savedRow(main);
  expect(saved.content).toEqual(composerDoc("same text"));
  expect(saved.draftEditId).not.toBe(heldStamp);
  expect(saved.draftEditId).toBe(
    w2.renderer.composer.readComposerDraftSnapshot(address).draftEditId,
  );
  // The row reads the same, so the window keeps the one it holds.
  expect(
    w1.renderer.composer.useComposerDraftStore.getState().drafts[KEY],
  ).toBe(held);
  expect(tile.renders()).toBeGreaterThan(before);
  siblingProjections.release();
});

it("after a sibling's same-text re-stamp is counted once, this window's keystrokes in another chat wake no restore driver", async () => {
  const { main, ledger } = await newMain();
  harness.alignRendererLaunchTime(ledger.clock);
  const first = await openRenderer(main, ledger, "w-base");
  typeInto(first, "base");
  await main.flush();
  const siblingProjections = holdComposerProjections(main, "w2");
  const w1 = await openWindow(main, ledger, "w1");
  const w2 = await openWindow(main, ledger, "w2");
  siblingProjections.hold();
  const tile = await w1.mountTile();
  await w1.act(async () => {
    typeInto(w1.renderer, "same text");
    await main.flush();
  });
  const held =
    w1.renderer.composer.useComposerDraftStore.getState().drafts[KEY];
  const beforeRestamp = tile.renders();
  await w1.act(async () => {
    typeInto(w2.renderer, "same text");
    await main.flush();
  });
  expect(tile.renders()).toBeGreaterThan(beforeRestamp);
  const counted = tile.renders();

  const elsewhere = { epicId: address.epicId, chatId: "other-chat" };
  for (const text of ["o", "ot", "oth"]) {
    await w1.act(async () => {
      w1.renderer.composer.useComposerDraftStore
        .getState()
        .setSnapshot(elsewhere, composerDoc(text), caretAfter(text));
      w1.renderer.composer.recordComposerAuthoredEdit(elsewhere);
      await main.flush();
    });
  }

  expect(tile.renders()).toBe(counted);
  expect(
    w1.renderer.composer.useComposerDraftStore.getState().drafts[KEY],
  ).toBe(held);
  siblingProjections.release();
});

function acks(renderer: Renderer): number {
  return renderer.session.sent.filter(
    (frame) => frame.kind === "messageDeliveryRestored",
  ).length;
}

it("a withdrawn opening main refused is restored once, merged with what the person typed since, on the next projection", async () => {
  const { main, ledger } = await newMain();
  const w1 = await openWindow(main, ledger, "w1");
  const { renderer } = w1;
  await renderer.mirror.applyIncomingDraftDocument(
    mirroredDraft({
      draftId: "draft-to-send",
      kind: "chat-composer",
      chatId: address.chatId,
      content: MESSAGE_CONTENT,
    }),
  );
  await main.flush();
  const messageId = dispatchCaptured(renderer);
  renderer.composer.detachComposerDraftAfterDispatch(address);
  await main.flush();
  if ((await savedLease(main)) === undefined)
    throw new Error("main left no lease");
  w1.tamper = staleClear;
  withdrawOpening(renderer, messageId, RESTORED);
  await w1.mountTile();
  await w1.act(() => main.flush());
  expect(acks(renderer)).toBe(0);

  for (const text of ["n", "ne"]) {
    await w1.act(async () => {
      typeInto(renderer, text);
      await main.flush();
    });
  }
  expect(renderer.composer.readComposerDraftSnapshot(address).content).toEqual(
    composerDoc("ne"),
  );

  w1.tamper = null;
  await w1.act(() =>
    publishDraftProjection(harness, main, ledger, "w-projection"),
  );

  const merged = {
    type: "doc",
    content: [...(RESTORED.content ?? []), ...composerDoc("ne").content],
  };
  expect(renderer.composer.readComposerDraftSnapshot(address).content).toEqual(
    merged,
  );
  expect(acks(renderer)).toBe(1);
  expect((await savedRow(main)).content).toEqual(merged);
});

it("a setup failure's recovery main refused is restored once, merged with what the person typed since, on the next projection", async () => {
  const { main, ledger } = await newMain();
  const w1 = await openWindow(main, ledger, "w1");
  const { renderer } = w1;
  await renderer.mirror.applyIncomingDraftDocument(
    mirroredDraft({
      draftId: "draft-to-send",
      kind: "chat-composer",
      chatId: address.chatId,
      content: MESSAGE_CONTENT,
    }),
  );
  const messageId = dispatchCaptured(renderer);
  const frame = renderer.session.sent.find(({ kind }) => kind === "send");
  if (frame?.kind !== "send") throw new Error("expected a send frame");
  await main.flush();
  // The host confirmed the message, so the recovery is the driver's to write.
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
        browserAnnotations: [],
      },
      timestamp: 2,
      sessionAnchor: null,
    },
  });
  w1.tamper = staleClear;
  await w1.mountTile();
  await w1.act(async () => {
    renderer.session.callbacks().onEventAppended({
      ...base,
      kind: "eventAppended",
      event: setupFailedEvent(messageId),
    });
    await main.flush();
  });
  expect(
    renderer.session.handle.store.getState().pendingActions[
      frame.clientActionId
    ],
  ).toMatchObject({ restore: { content: MESSAGE_CONTENT } });

  for (const text of ["n", "ne"]) {
    await w1.act(async () => {
      typeInto(renderer, text);
      await main.flush();
    });
  }
  expect(renderer.composer.readComposerDraftSnapshot(address).content).toEqual(
    composerDoc("ne"),
  );

  w1.tamper = null;
  await w1.act(() =>
    publishDraftProjection(harness, main, ledger, "w-projection"),
  );

  const merged = {
    type: "doc",
    content: [...(MESSAGE_CONTENT.content ?? []), ...composerDoc("ne").content],
  };
  expect(renderer.composer.readComposerDraftSnapshot(address).content).toEqual(
    merged,
  );
  expect(
    renderer.session.handle.store.getState().pendingActions[
      frame.clientActionId
    ]?.restore ?? null,
  ).toBeNull();
  expect((await savedRow(main)).content).toEqual(merged);
});

it("a withdrawn opening main refused because its own write of the row had not landed is restored once, merged with what the person typed, on the first keystroke", async () => {
  const { main, ledger } = await newMain();
  const w1 = await openWindow(main, ledger, "w1");
  const { renderer } = w1;
  await w1.mountTile();
  const { act } = await import("@testing-library/react");

  // The host mirror's row and the withdrawal arrive in one synchronous act:
  // the restore reads main's slot before main has applied the write of that row.
  act(() => {
    renderer.composer.applyComposerHostDocument(
      mirroredDraft({
        draftId: "host-row",
        kind: "chat-composer",
        chatId: address.chatId,
        content: composerDoc("from host"),
      }),
    );
    withdrawOpening(renderer, "m-1", RESTORED);
  });
  await w1.act(() => main.flush());
  expect(acks(renderer)).toBe(0);

  await w1.act(async () => {
    typeInto(renderer, "n");
    await main.flush();
  });

  // The restore lands on the first key, merged with what was typed.
  expect(renderer.composer.readComposerDraftSnapshot(address).content).toEqual({
    type: "doc",
    content: [...(RESTORED.content ?? []), ...composerDoc("n").content],
  });
  expect(acks(renderer)).toBe(1);

  await w1.act(async () => {
    typeInto(renderer, "ne");
    await main.flush();
  });
  expect(acks(renderer)).toBe(1);
});

it("late echoes of earlier keystrokes wake no restore driver and roll nothing back", async () => {
  const { main, ledger } = await newMain();
  const held = holdComposerProjections(main, "w1");
  const w1 = await openWindow(main, ledger, "w1");
  const tile = await w1.mountTile();
  held.hold();
  for (const text of ["h", "hi", "hi!"]) {
    await w1.act(() => typeInto(w1.renderer, text));
    await w1.act(() => main.flush());
  }
  const pending = held.count();
  expect(pending).toBeGreaterThan(0);
  const before = tile.renders();

  for (let index = 0; index < pending; index += 1) {
    await w1.act(async () => {
      held.deliver(1);
      await main.flush();
    });
    expect(
      w1.renderer.composer.readComposerDraftSnapshot(address).content,
    ).toEqual(composerDoc("hi!"));
  }

  expect(tile.renders()).toBe(before);
  held.release();
});
