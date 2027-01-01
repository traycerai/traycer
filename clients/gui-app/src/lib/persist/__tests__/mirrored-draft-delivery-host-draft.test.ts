import type { JsonContent } from "@traycer/protocol/common/registry";
import { expect, it } from "vitest";
import {
  composerDocument,
  newChatDocument,
  replicaDocument,
  typed,
} from "@/lib/drafts/__tests__/draft-listing-test-support";
import { draftTestWritePress } from "@/lib/drafts/__tests__/draft-test-request-methods";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import type { DesktopStateTestMain } from "./desktop-state-test-bridge";
import {
  editedContent,
  openRenderer,
  start,
} from "./mirrored-draft-delivery.fixture";
import {
  address,
  base,
  dispatchCaptured,
  parkComposerProjection,
  type Renderer,
  target,
} from "./mirrored-draft-delivery-test-support";

const FROM_PHONE = composerDocument("from-phone", 3, address);
const PHONE_TEXT = typed("listed");

function type(
  { composer }: Renderer,
  chat: typeof address,
  content: JsonContent,
): void {
  composer.useComposerDraftStore.getState().setSnapshot(chat, content, null);
  composer.recordComposerAuthoredEdit(chat);
}

function boxOf({ composer }: Renderer) {
  const { draftId, content } = composer.readComposerDraftSnapshot(address);
  return { draftId, content };
}

async function send(
  main: DesktopStateTestMain,
  renderer: Renderer,
): Promise<string> {
  const messageId = dispatchCaptured(renderer);
  renderer.composer.detachComposerDraftAfterDispatch(address);
  await main.flush();
  return messageId;
}

/** A window whose box has just sent its text. */
async function sentChat() {
  const { main, ledger, renderer } = await start();
  type(renderer, address, MESSAGE_CONTENT);
  await main.flush();
  const messageId = await send(main, renderer);
  return { main, ledger, renderer, messageId };
}

/** Another draft's edit makes main send every window its record again. */
async function typeInAnotherChat(
  main: DesktopStateTestMain,
  renderer: Renderer,
): Promise<void> {
  type(renderer, { ...address, chatId: "other-chat" }, editedContent);
  await main.flush();
}

it.each([
  { held: "this host", document: FROM_PHONE },
  {
    held: "another host",
    document: replicaDocument("from-phone", 3, address, "host-phone"),
  },
])(
  "after a send, keeps a draft from another device that $held holds",
  async ({ document }) => {
    const { main, ledger, renderer } = await sentChat();
    const second = await openRenderer(main, ledger, "w2");

    await renderer.mirror.applyIncomingDraftDocument(document);
    await main.flush();
    await typeInAnotherChat(main, renderer);

    const shown = {
      draftId: "from-phone",
      content: PHONE_TEXT,
    };
    expect(boxOf(renderer)).toEqual(shown);
    expect(boxOf(second)).toEqual(shown);
  },
);

it.each([
  { seen: true, expected: editedContent },
  { seen: false, expected: typed("listed only in W2") },
])(
  "keeps the phone draft id after a send and replaces only text the writer saw (seen $seen)",
  async ({ seen, expected }) => {
    const { main, ledger, renderer } = await sentChat();
    const second = await openRenderer(main, ledger, "w2");
    await renderer.mirror.applyIncomingDraftDocument(FROM_PHONE);
    await main.flush();

    if (seen) {
      await second.mirror.applyIncomingDraftDocument(FROM_PHONE);
      await main.flush();
      expect(boxOf(second)).toEqual({
        draftId: "from-phone",
        content: PHONE_TEXT,
      });
    } else {
      expect(boxOf(second).draftId).toBeNull();
    }
    type(second, address, editedContent);
    await main.flush();
    await typeInAnotherChat(main, renderer);

    const edited = { draftId: "from-phone", content: expected };
    expect(boxOf(second)).toEqual(edited);
    expect(boxOf(renderer)).toEqual(edited);
  },
);

it.each(["the window that shows it", "a window that has not heard of it"])(
  "keeps text typed after a send when another device's draft reaches %s",
  async (reached) => {
    const { main, ledger, renderer } = await sentChat();
    const release = parkComposerProjection(main, "w2");
    const second = await openRenderer(main, ledger, "w2");
    type(renderer, address, editedContent);
    await main.flush();
    const kept = boxOf(renderer);
    expect(kept.content).toEqual(editedContent);

    const window = reached === "the window that shows it" ? renderer : second;
    await window.mirror.applyIncomingDraftDocument(FROM_PHONE);
    await main.flush();
    release();
    await typeInAnotherChat(main, renderer);

    expect(boxOf(renderer)).toEqual(kept);
    expect(boxOf(second)).toEqual(kept);
  },
);

it("keeps sent text out of the box when a window saves it late under the id it was typed under", async () => {
  const { main, ledger, renderer } = await sentChat();
  const release = parkComposerProjection(main, "w2");
  const second = await openRenderer(main, ledger, "w2");
  second.composer.useComposerDraftStore
    .getState()
    .setSnapshot(address, editedContent, null);
  const provisionalId = boxOf(second).draftId;
  expect(provisionalId).not.toBeNull();
  second.composer.recordComposerAuthoredEdit(address);
  await main.flush();
  expect(boxOf(renderer).content).toEqual(editedContent);
  expect(boxOf(renderer).draftId).not.toBe(provisionalId);
  expect(boxOf(second).draftId).toBe(boxOf(renderer).draftId);

  await send(main, renderer);
  second.composer.useComposerDraftStore
    .getState()
    .setSnapshot(address, editedContent, { from: 2, to: 2 });
  await main.flush();
  release();
  await typeInAnotherChat(main, renderer);

  expect(boxOf(renderer).draftId).toBeNull();
  expect(boxOf(second).draftId).toBeNull();
});

it("hands a refused message back beside a draft from another device", async () => {
  const { main, renderer, messageId } = await sentChat();
  await renderer.mirror.applyIncomingDraftDocument(FROM_PHONE);
  await main.flush();
  const action = renderer.session.sent.find(
    (sent) => sent.kind === "send" && sent.messageId === messageId,
  );
  if (action?.kind !== "send") throw new Error("expected dispatch");

  renderer.session.callbacks().onActionAck({
    ...base,
    kind: "actionAck",
    clientActionId: action.clientActionId,
    action: "send",
    status: "rejected",
    reason: "Refused",
    code: "INTERNAL",
    backgroundStopTaskIds: [],
    token: null,
  });
  await main.flush();
  await typeInAnotherChat(main, renderer);

  expect(boxOf(renderer)).toEqual({
    draftId: "from-phone",
    content: PHONE_TEXT,
  });
  const { store } = renderer.session.handle;
  store.getState().stateFailedSendRestoration(action.clientActionId);
  expect(
    store.getState().lastCopyPrompts[action.clientActionId]?.content,
  ).toEqual(MESSAGE_CONTENT);
});

it("after a chat is created, keeps a new conversation's draft from another device", async () => {
  const { main, renderer } = await start();
  const dialog = await import("@/stores/epics/new-conversation-modal-store");
  const { epicId } = address;
  const typeFor = async (task: string, content: JsonContent) => {
    dialog.useNewConversationModalStore.getState().setContent(task, content);
    dialog.recordNewChatAuthoredEdit(task);
    await main.flush();
  };
  const patch = () =>
    dialog.useNewConversationModalStore.getState().draftPatchesByEpicId[epicId];
  await typeFor(epicId, MESSAGE_CONTENT);
  const created = patch();
  if (created === undefined || created.draftId === null)
    throw new Error("typing minted no draft id");
  renderer.port.trackDesktopChatDraftSend(
    { ...target, epicId, chatId: "created" },
    "first-message",
    [
      {
        draftId: created.draftId,
        target,
        source: dialog.newChatDraftTakeSource(epicId, created),
      },
    ],
    {
      clientActionId: "create",
      content: MESSAGE_CONTENT,
      settings: PICKED_SETTINGS,
      accountContext: { type: "PERSONAL" },
      worktreeIntent: null,
    },
  );
  dialog.useNewConversationModalStore
    .getState()
    .clearDraft(epicId, draftTestWritePress());
  await main.flush();

  await renderer.mirror.applyIncomingDraftDocument(
    newChatDocument("from-phone", 3, epicId),
  );
  await main.flush();
  await typeFor("other-task", editedContent);

  expect(patch()).toMatchObject({
    draftId: "from-phone",
    content: PHONE_TEXT,
  });
});
