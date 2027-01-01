import { expect, it, onTestFinished } from "vitest";
import { draftTestWritePress } from "@/lib/drafts/__tests__/draft-test-request-methods";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  ARTIFACT,
  CARDS,
  holdSandboxMessage,
  openSavedDrafts,
  PUT_IN,
  TERMINAL_QUOTE,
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
const { epicId } = address;
const OTHER_TASK = "other-task";

type Dialog = typeof import("@/stores/epics/new-conversation-modal-store");

function typeInto(dialog: Dialog, task: string, text: string): void {
  dialog.useNewConversationModalStore
    .getState()
    .setContent(task, composerDoc(text));
  dialog.recordNewChatAuthoredEdit(task);
}

function dialogText(dialog: Dialog, task: string): string {
  const patch =
    dialog.useNewConversationModalStore.getState().draftPatchesByEpicId[task];
  return JSON.stringify([patch?.content, patch?.captures?.records]);
}

/** A window whose dialog has just created a chat, with one typed for another task. */
async function dialogAfterCreate() {
  const { main, ledger, renderer } = await harness.start();
  const dialog = await import("@/stores/epics/new-conversation-modal-store");
  typeInto(dialog, OTHER_TASK, "Typed for the other task");
  typeInto(dialog, epicId, "Sent");
  await main.flush();
  createChat(renderer, dialog);
  dialog.useNewConversationModalStore
    .getState()
    .clearDraft(epicId, draftTestWritePress());
  await main.flush();
  expect(dialogText(dialog, epicId)).not.toContain("Sent");
  return { main, ledger, renderer, dialog };
}

function createChat(renderer: Renderer, dialog: Dialog): void {
  const patch =
    dialog.useNewConversationModalStore.getState().draftPatchesByEpicId[epicId];
  if (patch === undefined || patch.draftId === null)
    throw new Error("expected the dialog's draft");
  const source = dialog.newChatDraftTakeSource(epicId, patch);
  expect(
    renderer.port.trackDesktopChatDraftSend(
      { ...target, epicId, chatId: "created" },
      "first-message",
      [{ draftId: patch.draftId, target, source }],
      {
        clientActionId: "create",
        content: composerDoc("Sent"),
        settings: PICKED_SETTINGS,
        accountContext: { type: "PERSONAL" },
        worktreeIntent: null,
      },
    ),
  ).toBe(true);
}

/** Cancels a new chat that waits for its sandbox, in the window opened last. */
async function giveBackNewChat(cards: typeof CARDS) {
  const { bindNewChatDraftHost, unbindNewChatDraftHost } =
    await import("@/lib/drafts/draft-mirror-coordinator");
  const { returnPendingSandboxSend } =
    await import("@/lib/sandboxes/pending-sandbox-send");
  bindNewChatDraftHost(epicId, target.hostId);
  onTestFinished(() => unbindNewChatDraftHost(epicId, target.hostId));
  const { id } = await holdSandboxMessage({
    kind: "chat",
    parentId: null,
    placement: null,
    browserAnnotations: cards,
  });
  return returnPendingSandboxSend(id);
}

const FILLS: ReadonlyArray<{
  readonly place: string;
  readonly fill: (dialog: Dialog) => Promise<void> | void;
}> = [
  {
    place: "typed text",
    fill: (dialog) => typeInto(dialog, epicId, PUT_IN),
  },
  {
    place: "a terminal quote",
    fill: async () => {
      const { appendTerminalQuoteToNewConversationDraft } =
        await import("@/components/chat/quote/append-terminal-quote-to-draft");
      appendTerminalQuoteToNewConversationDraft(TERMINAL_QUOTE);
    },
  },
  {
    place: "an artifact quote",
    fill: async () => {
      const { appendArtifactQuoteToNewConversationDraft } =
        await import("@/components/chat/quote/append-artifact-quote-to-draft");
      appendArtifactQuoteToNewConversationDraft({
        ...ARTIFACT,
        blocks: composerDoc("Quoted").content,
      });
    },
  },
  {
    place: "an annotation",
    fill: (dialog) =>
      dialog.setNewConversationAnnotations(epicId, target.accountId, CARDS),
  },
  {
    place: "the undo of a deleted draft",
    fill: async (dialog) => {
      typeInto(dialog, epicId, PUT_IN);
      const { deleteNewChatDraftRow } =
        await import("@/lib/drafts/draft-inventory-actions");
      const draftId =
        dialog.useNewConversationModalStore.getState().draftPatchesByEpicId[
          epicId
        ]?.draftId;
      if (typeof draftId !== "string")
        throw new Error("expected a draft to delete");
      const deleted = deleteNewChatDraftRow(
        { epicId, draftId, ownerHostId: null },
        null,
        draftTestWritePress(),
      );
      if (!deleted.deleted || deleted.undo === null)
        throw new Error("expected an undoable delete");
      expect(dialogText(dialog, epicId)).not.toContain(PUT_IN);
      await deleted.undo(draftTestWritePress());
    },
  },
  {
    place: "a sandbox message given back",
    fill: async () => {
      expect(await giveBackNewChat([])).toMatchObject({ kind: "task" });
    },
  },
];

it.each(FILLS)(
  "after a create, keeps $place in the dialog through a change of another task's",
  async ({ fill }) => {
    const { main, dialog } = await dialogAfterCreate();

    await fill(dialog);
    await main.flush();
    expect(dialogText(dialog, epicId)).toContain(PUT_IN);

    typeInto(dialog, OTHER_TASK, "Typed on for the other task");
    await main.flush();
    expect(dialogText(dialog, epicId)).toContain(PUT_IN);
    expect(dialogText(dialog, OTHER_TASK)).toContain(
      "Typed on for the other task",
    );
  },
);

it("after a create, keeps the cards of a sandbox message given back with its text", async () => {
  const { main, dialog } = await dialogAfterCreate();
  expect(await giveBackNewChat(CARDS)).toMatchObject({ kind: "task" });
  await main.flush();
  typeInto(dialog, OTHER_TASK, "Typed on for the other task");
  await main.flush();
  expect(
    dialog.useNewConversationModalStore.getState().draftPatchesByEpicId[epicId],
  ).toMatchObject({
    content: composerDoc(PUT_IN),
    captures: { userId: target.accountId, records: CARDS },
  });
});

it("keeps dialog text another window typed that this one has not heard of, when a sandbox message is given back", async () => {
  const { main, ledger, dialog: sibling } = await dialogAfterCreate();
  const projections = holdComposerProjections(main, "w2");
  harness.cleanup.push(() => projections.release());
  await harness.openRenderer(main, ledger, "w2");
  const dialog = await import("@/stores/epics/new-conversation-modal-store");
  const savedDrafts = await openSavedDrafts(ledger, harness.cleanup);
  projections.hold();
  typeInto(sibling, epicId, "Newer text");
  await main.flush();
  expect(dialogText(dialog, epicId)).not.toContain("Newer text");

  expect(await giveBackNewChat([])).toMatchObject({ kind: "landing-draft" });
  expect(savedDrafts()).toContain(PUT_IN);
  projections.release();
  await main.flush();
  for (const window of [dialog, sibling]) {
    expect(dialogText(window, epicId)).toContain("Newer text");
    expect(dialogText(window, epicId)).not.toContain(PUT_IN);
  }
});
