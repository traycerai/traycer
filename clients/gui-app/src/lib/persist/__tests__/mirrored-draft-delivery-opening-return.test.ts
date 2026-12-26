import {
  cleanup,
  installFifoTakeLocks,
  openRecoveryDrafts,
  openRendererBeforeSnapshot,
  start,
} from "./mirrored-draft-delivery.fixture";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { stampDraftKey } from "@traycer-clients/shared/draft-entry-operations";
import { FaultyLandingSendsFs } from "./landing-sends-test-main";
import { UndeliveredSendsTestMain } from "./undelivered-sends-test-main";
import {
  MESSAGE_CONTENT,
  pendingSend,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  address,
  composerDoc,
  holdComposerProjections,
  target,
} from "./mirrored-draft-delivery-test-support";

const TYPED = "One more line typed.";
const OTHER = "Another draft.";

/**
 * A new task's first message waits for its sandbox, with `typed` written for
 * the next one, and its start ends: main puts the message back in the task's
 * New bot draft and tells this window after it has answered.
 */
async function endedStart(input: {
  readonly typed: string | null;
  readonly pressed: boolean;
  readonly otherDraft: boolean;
}) {
  const { main, ledger } = await start();
  const sends = await UndeliveredSendsTestMain.attach({
    service: main.service,
    folder: main.directory,
    clock: ledger.clock,
    fs: new FaultyLandingSendsFs(),
  });
  cleanup.push(() => void sends.close());
  // Wraps the window's bridge, so it goes in before the window opens.
  const notices = holdComposerProjections(main, "sandbox-opening");
  cleanup.push(() => notices.release());
  const renderer = await openRendererBeforeSnapshot(
    main,
    ledger,
    "sandbox-opening",
    sends,
  );
  renderer.mirror.bindNewChatDraftHost(address.epicId, target.hostId);
  const modal = await import("@/stores/epics/new-conversation-modal-store");
  const newBot = modal.useNewConversationModalStore;
  newBot.getState().setContent(address.epicId, MESSAGE_CONTENT);
  modal.recordNewChatAuthoredEdit(address.epicId);
  await main.flush();
  const patch = newBot.getState().draftPatchesByEpicId[address.epicId];
  if (patch === undefined) throw new Error("the New bot draft is not held");
  const source = modal.newChatDraftTakeSource(address.epicId, patch);
  if (source === undefined) throw new Error("the draft has no take source");
  const sendId = crypto.randomUUID();
  const draftDeliveries = [
    { draftId: source.draftId, target, source, sandboxSendId: sendId },
  ];
  expect(
    renderer.port.reserveDesktopSandboxDraft(
      sendId,
      address.epicId,
      target.accountId,
      draftDeliveries,
    ),
  ).toBe(true);
  const { usePendingSandboxSendStore } =
    await import("@/stores/sandboxes/pending-sandbox-send-store");
  usePendingSandboxSendStore.getState().add(
    pendingSend({
      id: sendId,
      userId: target.accountId,
      epicId: address.epicId,
      request: { kind: "chat", parentId: null, placement: null },
      draftDeliveries,
    }),
  );
  newBot.getState().clearDraft(address.epicId, null);
  await main.flush();

  const { window } = await openRecoveryDrafts(ledger, "sandbox-opening");
  renderer.port.installDesktopLandingSends(window.landingSends);
  cleanup.push(installFifoTakeLocks().restore);
  const { holdPendingSandboxSendOwnership } =
    await import("@/lib/sandboxes/pending-sandbox-send-ownership");
  const owner = holdPendingSandboxSendOwnership(sendId);
  cleanup.push(owner.release);
  await owner.ready;

  const openings = await import("@/stores/sandboxes/opening-send-store");
  const { followOpeningSends } =
    await import("@/lib/sandboxes/opening-send-delivery");
  cleanup.push(followOpeningSends());
  cleanup.push(openings.clearOpeningSends);
  const send = Object.values(usePendingSandboxSendStore.getState().sends).find(
    ({ id }) => id === sendId,
  );
  if (send === undefined) throw new Error("the send is not held");
  openings.recordOpeningSend({
    sendId,
    epicId: address.epicId,
    instanceId: "opening-tile",
    content: send.content,
    settings: send.settings,
    createdAt: 1,
    typed: null,
    selection: null,
  });
  const chatId = Object.keys(
    openings.useOpeningSendStore.getState().byChatId,
  ).at(0);
  if (chatId === undefined) throw new Error("no opening was recorded");
  if (input.typed !== null)
    openings.holdOpeningText(chatId, composerDoc(input.typed));
  if (input.pressed) openings.noteOpeningPressed(send, "tab", null);
  if (input.otherDraft) {
    newBot.getState().setContent(address.epicId, composerDoc(OTHER));
    modal.recordNewChatAuthoredEdit(address.epicId);
    await main.flush();
  }

  // What this window's New bot draft held when the opening ended: the tile
  // draws its box from it once.
  const ended = new Promise<unknown>((resolve) => {
    const stop = openings.useOpeningSendStore.subscribe(({ byChatId }) => {
      const record = Object.values(byChatId).find(
        (each) => each.sendId === sendId,
      );
      // "returning" is on the way to the box; only the box's record is an end.
      if (
        record !== undefined &&
        (record.ended === null || record.ended === "returning")
      )
        return;
      stop();
      resolve(
        newBot.getState().draftPatchesByEpicId[address.epicId]?.content ?? null,
      );
    });
    cleanup.push(stop);
  });
  const { returnPendingSandboxSend } =
    await import("@/lib/sandboxes/pending-sandbox-send");
  const landing = await import("@/stores/home/landing-draft-store");

  return {
    main,
    ended,
    chatId,
    openings,
    notices,
    end: () => returnPendingSandboxSend(sendId),
    // As this window sees it: main puts the draft back for the other one, and
    // the held send is gone.
    anotherWindowGivesBack: () => {
      const answer = ledger.openWindow("other-window").landingSends.call({
        kind: "prepare-sandbox-draft-return",
        sandboxSendId: sendId,
        accountId: target.accountId,
        address: {
          kind: "new-chat",
          key: stampDraftKey(target.accountId, address.epicId),
        },
      });
      expect(answer).toMatchObject({ returned: "slot" });
      usePendingSandboxSendStore.getState().remove(sendId);
    },
    // Below what the box shows, as typing there does.
    typeInNewBot: (text: string) => {
      const shown =
        newBot.getState().draftPatchesByEpicId[address.epicId]?.content;
      newBot.getState().setContent(address.epicId, {
        type: "doc",
        content: [...(shown?.content ?? []), ...composerDoc(text).content],
      });
      modal.recordNewChatAuthoredEdit(address.epicId);
    },
    startPageContents: () =>
      landing.useLandingDraftStore
        .getState()
        .drafts.map(({ content }) => content),
    newBotContent: () =>
      newBot.getState().draftPatchesByEpicId[address.epicId]?.content ?? null,
    saved: async () => {
      await main.flush();
      return readFile(
        join(main.directory, "new-conversation-drafts.json"),
        "utf8",
      );
    },
  };
}

function messageThen(text: string | null) {
  return {
    type: "doc",
    content: [
      ...(MESSAGE_CONTENT.content ?? []),
      ...(text === null ? [] : composerDoc(text).content),
    ],
  };
}

it.each([
  { how: "the person ended the start", pressed: true },
  { how: "the start ended by itself", pressed: false },
])(
  "puts the typed text below the message in the New bot draft, here and in main's copy, when $how",
  async ({ pressed }) => {
    const o = await endedStart({ typed: TYPED, pressed, otherDraft: false });
    o.end();

    expect(await o.ended).toEqual(messageThen(TYPED));

    expect(o.newBotContent()).toEqual(messageThen(TYPED));
    const saved = await o.saved();
    expect(saved).toContain("fix the login bug");
    expect(saved.indexOf(TYPED)).toBeGreaterThan(
      saved.indexOf("fix the login bug"),
    );
  },
);

it("does not end the opening before the message is in this window's New bot draft when nothing was typed", async () => {
  const o = await endedStart({ typed: null, pressed: true, otherDraft: false });
  o.end();

  expect(await o.ended).toEqual(messageThen(null));
});

it("leaves another draft in the New bot box alone and keeps the message and the typed text in one Start-page draft", async () => {
  const o = await endedStart({ typed: TYPED, pressed: true, otherDraft: true });
  o.end();

  await o.ended;

  expect(o.newBotContent()).toEqual(composerDoc(OTHER));
  expect(o.startPageContents()).toEqual([messageThen(TYPED)]);
});

it("has the message and the typed text in the New bot box before main's copy of the draft arrives, and once each after it does", async () => {
  const o = await endedStart({
    typed: TYPED,
    pressed: true,
    otherDraft: false,
  });
  o.notices.hold();
  o.end();
  await o.ended;
  await o.main.flush();

  expect(o.notices.count()).toBeGreaterThan(0);
  expect(o.newBotContent()).toEqual(messageThen(TYPED));
  expect(o.startPageContents()).toEqual([]);

  o.notices.release();
  const saved = await o.saved();

  expect(o.newBotContent()).toEqual(messageThen(TYPED));
  expect(saved.split("fix the login bug")).toHaveLength(2);
  expect(saved.split(TYPED)).toHaveLength(2);
});

it("keeps what is typed into the New bot box before main's copy of the draft arrives", async () => {
  const more = "And more.";
  const o = await endedStart({
    typed: TYPED,
    pressed: true,
    otherDraft: false,
  });
  o.notices.hold();
  o.end();
  await o.ended;
  await o.main.flush();
  expect(o.notices.count()).toBeGreaterThan(0);

  o.typeInNewBot(more);
  o.notices.release();
  const saved = await o.saved();

  expect(o.newBotContent()).toEqual({
    type: "doc",
    content: [...messageThen(TYPED).content, ...composerDoc(more).content],
  });
  expect(saved.split("fix the login bug")).toHaveLength(2);
  expect(saved.split(more)).toHaveLength(2);
});

it("keeps the typed text in a Start-page draft of its own when a message another window gave back arrives after the wait, and neither replaces the other", async () => {
  const o = await endedStart({
    typed: TYPED,
    pressed: true,
    otherDraft: false,
  });
  const { RETURNED_DRAFT_WAIT_MS } =
    await import("@/lib/sandboxes/take-returned-draft");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  cleanup.push(() => vi.useRealTimers());
  o.notices.hold();
  o.anotherWindowGivesBack();
  await o.main.flush();
  expect(o.notices.count()).toBeGreaterThan(0);

  await vi.advanceTimersByTimeAsync(RETURNED_DRAFT_WAIT_MS);
  await o.ended;

  expect(o.startPageContents()).toEqual([composerDoc(TYPED)]);

  o.notices.release();
  const saved = await o.saved();

  expect(o.newBotContent()).toEqual(MESSAGE_CONTENT);
  expect(saved).toContain("fix the login bug");
  expect(saved).not.toContain(TYPED);
  expect(o.startPageContents()).toEqual([composerDoc(TYPED)]);
});

it("puts what was typed during the wait for another window's give-back below the message", async () => {
  const longer = `${TYPED} And more.`;
  const o = await endedStart({
    typed: TYPED,
    pressed: true,
    otherDraft: false,
  });
  o.notices.hold();
  o.anotherWindowGivesBack();
  await o.main.flush();
  expect(o.notices.count()).toBeGreaterThan(0);

  o.openings.holdOpeningText(o.chatId, composerDoc(longer));
  o.notices.release();
  await o.ended;

  expect(o.newBotContent()).toEqual(messageThen(longer));
  expect(await o.saved()).toContain(longer);
  expect(o.startPageContents()).toEqual([]);
});
