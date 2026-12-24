import { act, renderHook } from "@testing-library/react";
import { expect, it, onTestFinished } from "vitest";
import type { TaskChatRow } from "@/components/task-bots/task-panel/task-bots-model";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { fakeChatActions } from "@/components/epic-canvas/renderers/__tests__/use-chat-message-actions-fixtures";
import { draftTestWritePress } from "@/lib/drafts/__tests__/draft-test-request-methods";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import type { DesktopStateTestMain } from "./desktop-state-test-bridge";
import {
  ARTIFACT,
  boxText,
  CARDS,
  type DraftWindow,
  holdSandboxMessage,
  openSavedDrafts,
  otherChat,
  PUT_IN,
  TERMINAL_QUOTE,
  typeInto,
  windowAfterSend,
} from "./filled-after-send.fixture";
import {
  address,
  composerDoc,
  createMirroredDraftDeliveryHarness,
  holdComposerProjections,
  type Renderer,
  target,
} from "./mirrored-draft-delivery-test-support";

const harness = createMirroredDraftDeliveryHarness();
const EMPTY_BOX = JSON.stringify([
  { type: "doc", content: [{ type: "paragraph" }] },
  [],
]);
const BOT: TaskChatRow = {
  id: address.chatId,
  title: "Bot",
  parentId: null,
  parentKind: "none",
  threadOf: null,
  chatKind: "bot",
  appearance: undefined,
  createdAt: 1,
  updatedAt: 1,
  archivedAt: null,
  ownedByViewer: true,
  hostId: target.hostId,
  userId: target.accountId,
  starterUserId: null,
  pendingMove: false,
};

async function mountQueueActions(renderer: Renderer) {
  const { useChatQueueActions } =
    await import("@/components/epic-canvas/renderers/use-chat-queue-actions");
  const drafts = renderer.composer.useComposerDraftStore.getState();
  const { result, unmount } = renderHook(() =>
    useChatQueueActions({
      chatActions: fakeChatActions(() => null),
      handle: renderer.session.handle,
      nodeId: address.chatId,
      tileInstanceId: "tile",
      replaceDraftContent: drafts.replaceDraft,
      clearDraftContent: drafts.clearDraft,
      currentComposerSettings: PICKED_SETTINGS,
      nextStepSettings: PICKED_SETTINGS,
      currentEpicId: address.epicId,
      editingQueueItemId: null,
      activeEditingQueueItemId: null,
      dispatchUi: () => undefined,
      setEpicRunSettings: () => undefined,
      persistChatRunSettings: () => undefined,
      onEditedRowLeftQueue: () => undefined,
      personWriteRefusal: () => null,
      agentInstallRefusal: () => null,
    }),
  );
  onTestFinished(unmount);
  return result;
}

async function editWaitingMessage(renderer: Renderer, text: string) {
  const { queuedPrompt } =
    await import("@/stores/chats/__tests__/reaction-store-harness");
  const actions = await mountQueueActions(renderer);
  act(() =>
    actions.current.editQueuedItem(
      queuedPrompt({
        messageId: "waiting",
        content: composerDoc(text),
        userId: target.accountId,
        status: "pending",
      }),
    ),
  );
  return actions;
}

/** Cancels a message that waits for its sandbox, in the window opened last. */
async function giveBackSandboxMessage() {
  const { returnPendingSandboxMessage } =
    await import("@/lib/sandboxes/pending-sandbox-send");
  const { id } = await holdSandboxMessage({
    kind: "message",
    chatId: address.chatId,
  });
  return returnPendingSandboxMessage(id, false, true);
}

interface Fill {
  readonly place: string;
  readonly fill: (
    renderer: Renderer,
    main: DesktopStateTestMain,
  ) => Promise<void> | void;
}

const FILLS: readonly Fill[] = [
  {
    place: "typed text",
    fill: (renderer) => typeInto(renderer, address, PUT_IN),
  },
  {
    place: "a waiting message opened with its pencil",
    fill: async (renderer) => {
      await editWaitingMessage(renderer, PUT_IN);
    },
  },
  {
    place: "a quote",
    fill: async () => {
      const { appendQuoteToDraft } =
        await import("@/components/chat/quote/append-quote-to-draft");
      appendQuoteToDraft(address, {
        type: "blockquote",
        content: composerDoc(PUT_IN).content,
      });
    },
  },
  {
    place: "a terminal quote",
    fill: async () => {
      const { appendTerminalQuoteToDraft } =
        await import("@/components/chat/quote/append-terminal-quote-to-draft");
      appendTerminalQuoteToDraft(address, TERMINAL_QUOTE);
    },
  },
  {
    place: "an artifact quote",
    fill: async () => {
      const { appendArtifactQuoteToDraft } =
        await import("@/components/chat/quote/append-artifact-quote-to-draft");
      appendArtifactQuoteToDraft(address, {
        ...ARTIFACT,
        blocks: composerDoc("Quoted").content,
      });
    },
  },
  {
    place: "an artifact mention",
    fill: async () => {
      const { appendArtifactMentionToDraft } =
        await import("@/components/chat/quote/append-artifact-quote-to-draft");
      appendArtifactMentionToDraft(address, ARTIFACT);
    },
  },
  {
    place: "an app's message",
    fill: async () => {
      const { insertAppMessageDraft } =
        await import("@/stores/composer/app-message-draft-store");
      insertAppMessageDraft(address, "App", PUT_IN);
    },
  },
  {
    place: "the draft a discarded app message gives back",
    fill: async (renderer, main) => {
      const apps = await import("@/stores/composer/app-message-draft-store");
      renderer.composer.useComposerDraftStore
        .getState()
        .replaceDraft(address, composerDoc(PUT_IN), null);
      apps.insertAppMessageDraft(address, "App", "From the app");
      await main.flush();
      expect(boxText(renderer, address)).toContain("From the app");
      apps.discardAppMessageDraft(address);
      expect(boxText(renderer, address)).not.toContain("From the app");
    },
  },
  {
    place: "text a bot is opened with",
    fill: async () => {
      const { openBotWithDraft } =
        await import("@/components/task-bots/task-panel/task-panel-open");
      openBotWithDraft(address.epicId, BOT, target.hostId, PUT_IN);
    },
  },
  {
    place: "a draft carried from another chat",
    fill: async (renderer) => {
      const { carryComposerDraft } =
        await import("@/lib/drafts/carry-composer-draft");
      const refused = { ...address, chatId: "refused" };
      typeInto(renderer, refused, PUT_IN);
      carryComposerDraft(refused, address);
    },
  },
  {
    place: "the undo of a deleted draft",
    fill: async (renderer) => {
      typeInto(renderer, address, PUT_IN);
      const { deleteComposerDraftRow } =
        await import("@/lib/drafts/draft-inventory-actions");
      const { draftId } = renderer.composer.readComposerDraftSnapshot(address);
      if (draftId === null) throw new Error("expected a draft to delete");
      const deleted = await deleteComposerDraftRow(
        { ...address, draftId, ownerHostId: null, foreign: false },
        null,
      );
      if (!deleted.deleted || deleted.undo === null)
        throw new Error("expected an undoable delete");
      expect(boxText(renderer, address)).not.toContain(PUT_IN);
      await deleted.undo(draftTestWritePress());
    },
  },
  {
    place: "a sandbox message given back",
    fill: async () => {
      expect(await giveBackSandboxMessage()).toMatchObject({ kind: "chat" });
    },
  },
  {
    place: "follow-ups to a task's first message",
    fill: async () => {
      const { restoreTaskFollowUps } =
        await import("@/stores/epics/initial-chat-handoff-store");
      restoreTaskFollowUps(address, [], composerDoc(PUT_IN));
    },
  },
  {
    place: "an annotation",
    fill: ({ composer }) =>
      composer.useComposerDraftStore
        .getState()
        .addBrowserAnnotation(address, CARDS[0]),
  },
  {
    place: "annotations given back",
    fill: ({ composer }) =>
      composer.useComposerDraftStore
        .getState()
        .restoreBrowserAnnotations(address, CARDS),
  },
];

it.each(FILLS)(
  "after a send, keeps $place through a draft change in another chat",
  async ({ fill }) => {
    const { main, renderer } = await windowAfterSend(harness);

    await fill(renderer, main);
    await main.flush();
    expect(boxText(renderer, address)).toContain(PUT_IN);
    expect(boxText(renderer, otherChat)).toContain("Typed in the other chat");

    typeInto(renderer, otherChat, "Typed on in the other chat");
    await main.flush();
    expect(boxText(renderer, address)).toContain(PUT_IN);

    typeInto(renderer, address, "Typed over it");
    await main.flush();
    expect(boxText(renderer, otherChat)).toContain(
      "Typed on in the other chat",
    );
  },
);

const UNDER_EDIT: ReadonlyArray<{
  readonly under: string;
  readonly open: (sent: DraftWindow) => Promise<Renderer> | Renderer;
  readonly givenBack: string;
}> = [
  {
    under: "the box a send left empty",
    open: ({ renderer }) => renderer,
    givenBack: EMPTY_BOX,
  },
  {
    under: "a box without an entry, in a window opened since",
    open: async ({ main, ledger }) => {
      const opened = await harness.openRenderer(main, ledger, "w2");
      const { drafts } = opened.composer.useComposerDraftStore.getState();
      expect(drafts[chatDraftKey(address)]).toBeUndefined();
      return opened;
    },
    givenBack: EMPTY_BOX,
  },
  {
    under: "a typed draft",
    open: async ({ main, renderer }) => {
      typeInto(renderer, address, PUT_IN);
      await main.flush();
      return renderer;
    },
    givenBack: JSON.stringify([composerDoc(PUT_IN), []]),
  },
];

it.each(
  UNDER_EDIT.flatMap((state) => [
    { ...state, cancelled: "before", recordHere: false },
    { ...state, cancelled: "after", recordHere: true },
  ]),
)(
  "gives back $under when a waiting message's edit is cancelled $cancelled main's record arrives",
  async ({ open, recordHere, givenBack }) => {
    const sent = await windowAfterSend(harness);
    const { main } = sent;
    const renderer = await open(sent);
    const actions = await editWaitingMessage(renderer, "Waiting message");
    if (recordHere) await main.flush();
    expect(boxText(renderer, address)).toContain("Waiting message");

    act(() => actions.current.cancelQueueEditMode());
    await main.flush();
    typeInto(renderer, otherChat, "Typed on in the other chat");
    await main.flush();

    expect(boxText(renderer, address)).toBe(givenBack);
  },
);

const CARD_FILLS: ReadonlyArray<{
  readonly text: string;
  readonly fill: (renderer: Renderer) => Promise<void> | void;
}> = [
  {
    text: "a draft carried from another chat",
    fill: async ({ composer }: Renderer) => {
      const { carryComposerDraft } =
        await import("@/lib/drafts/carry-composer-draft");
      const refused = { ...address, chatId: "refused" };
      const drafts = composer.useComposerDraftStore.getState();
      drafts.setSnapshot(refused, composerDoc(PUT_IN), null);
      drafts.restoreBrowserAnnotations(refused, CARDS);
      carryComposerDraft(refused, address);
    },
  },
  {
    text: "a message given back",
    fill: ({ composer }: Renderer) =>
      expect(
        composer.giveBackToComposer(address, composerDoc(PUT_IN), CARDS),
      ).toBe(true),
  },
];

it.each(CARD_FILLS)(
  "after a send, keeps the cards of $text with its text",
  async ({ fill }) => {
    const { main, renderer } = await windowAfterSend(harness);
    await fill(renderer);
    await main.flush();
    typeInto(renderer, otherChat, "Typed on in the other chat");
    await main.flush();
    expect(renderer.composer.readComposerDraftSnapshot(address)).toMatchObject({
      content: composerDoc(PUT_IN),
      browserAnnotations: CARDS,
    });
  },
);

it("keeps text another window typed that this one has not heard of, when a message is given back", async () => {
  const { main, ledger, renderer: sibling } = await windowAfterSend(harness);
  const projections = holdComposerProjections(main, "w2");
  harness.cleanup.push(() => projections.release());
  const renderer = await harness.openRenderer(main, ledger, "w2");
  const savedDrafts = await openSavedDrafts(ledger, harness.cleanup);
  projections.hold();
  typeInto(sibling, address, "Newer text");
  await main.flush();
  expect(boxText(renderer, address)).not.toContain("Newer text");

  expect(
    renderer.composer.giveBackToComposer(address, composerDoc(PUT_IN), []),
  ).toBe(false);
  expect(await giveBackSandboxMessage()).toMatchObject({
    kind: "landing-draft",
  });
  expect(savedDrafts()).toContain(PUT_IN);
  projections.release();
  await main.flush();
  for (const window of [renderer, sibling]) {
    expect(boxText(window, address)).toContain("Newer text");
    expect(boxText(window, address)).not.toContain(PUT_IN);
  }
});

it("announces the next text put in after a restore that threw", async () => {
  const { main, renderer } = await windowAfterSend(harness);
  expect(() =>
    renderer.composer.restoreComposerDraft(
      address,
      () => {
        throw new Error("the restore's write failed");
      },
      null,
    ),
  ).toThrow("the restore's write failed");

  renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, composerDoc(PUT_IN), null);
  typeInto(renderer, otherChat, "Typed on in the other chat");
  await main.flush();
  expect(boxText(renderer, address)).toContain(PUT_IN);
});

it("after a message that held only an annotation, keeps the next annotation", async () => {
  const { main, ledger, renderer } = await windowAfterSend(harness);
  const annotate = (annotationId: string) =>
    renderer.composer.useComposerDraftStore
      .getState()
      .addBrowserAnnotation(address, { ...CARDS[0], annotationId });
  const annotationsIn = ({ composer }: Renderer) =>
    composer
      .readComposerDraftSnapshot(address)
      .browserAnnotations.map(({ annotationId }) => annotationId);
  annotate("sent");
  await main.flush();
  await renderer.mirror.submitComposerDraft(address);
  await main.flush();
  expect(annotationsIn(renderer)).toEqual([]);

  annotate("next");
  typeInto(renderer, otherChat, "Typed on in the other chat");
  await main.flush();

  expect(annotationsIn(renderer)).toEqual(["next"]);
  const reopened = await harness.openRenderer(main, ledger, "w2");
  expect(annotationsIn(reopened)).toEqual(["next"]);
});
