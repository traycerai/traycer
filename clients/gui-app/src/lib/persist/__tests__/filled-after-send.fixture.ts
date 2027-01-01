import { canvasAnnotationRecordSchema } from "@traycer/protocol/persistence/epic/schemas";
import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import { pendingSend } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import type { PendingSandboxSend } from "@/stores/sandboxes/pending-sandbox-send-store";
import { act, renderHook } from "@testing-library/react";
import { expect, onTestFinished } from "vitest";
import type { TaskChatRow } from "@/components/task-bots/task-panel/task-bots-model";
import { fakeChatActions } from "@/components/epic-canvas/renderers/__tests__/use-chat-message-actions-fixtures";
import { draftTestWritePress } from "@/lib/drafts/__tests__/draft-test-request-methods";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  annotationRecord,
  confirmTaskMessage,
} from "./chat-draft-send-recovery.fixture";
import type { DesktopStateTestMain } from "./desktop-state-test-bridge";
import type { LandingSendsTestMain } from "./landing-sends-test-main";
import {
  address,
  composerDoc,
  dispatchCaptured,
  type Renderer,
  target,
} from "./mirrored-draft-delivery-test-support";

export interface DraftWindow {
  readonly main: DesktopStateTestMain;
  readonly ledger: LandingSendsTestMain;
  readonly renderer: Renderer;
}

export const otherChat = { ...address, chatId: "other-chat" };

export const PUT_IN = "Put in by the app";

export const ARTIFACT = {
  epicId: address.epicId,
  artifactId: "plan",
  artifactKind: "spec",
  artifactTitle: PUT_IN,
  artifactStatus: null,
} as const;

export const TERMINAL_QUOTE = {
  epicId: address.epicId,
  terminalId: "terminal",
  terminalTitle: "zsh",
  terminalCwd: null,
  text: PUT_IN,
};

export function canvasNote(annotationId: string) {
  return canvasAnnotationRecordSchema.parse({
    kind: "browser-annotation",
    annotationId,
    source: {
      kind: "canvas",
      artifactId: "artifact-1",
      boardPath: "boards/home.html",
      canvasPage: null,
      artifactTitle: "Study",
    },
    capturedAt: 1,
    comment: "canvas note",
    counts: { elements: 1, regions: 0, strokes: 0 },
    elements: [],
    imageFileName: null,
    imageHash: null,
  });
}

export const CARDS = [
  { ...annotationRecord("a".repeat(64)), comment: PUT_IN },
  canvasNote("canvas-note"),
];

export function typeInto(
  { composer }: Renderer,
  chat: typeof address,
  text: string,
): void {
  composer.useComposerDraftStore
    .getState()
    .setSnapshot(chat, composerDoc(text), null);
  composer.recordComposerAuthoredEdit(chat);
}

export function boxText({ composer }: Renderer, chat: typeof address): string {
  const { content, browserAnnotations } =
    composer.readComposerDraftSnapshot(chat);
  return JSON.stringify([content, browserAnnotations]);
}

/** A window whose box has just sent a message, with a draft typed in another chat. */
export async function windowAfterSend(harness: {
  readonly start: () => Promise<DraftWindow>;
}): Promise<DraftWindow> {
  const { main, ledger, renderer } = await harness.start();
  typeInto(renderer, otherChat, "Typed in the other chat");
  typeInto(renderer, address, "Sent");
  await main.flush();
  const messageId = dispatchCaptured(renderer);
  renderer.composer.detachComposerDraftAfterDispatch(address);
  confirmTaskMessage(renderer, messageId);
  await main.flush();
  expect(boxText(renderer, address)).not.toContain("Sent");
  return { main, ledger, renderer };
}

/** A message that waits for its sandbox, held by the window opened last. */
export async function holdSandboxMessage(
  request: PendingSandboxSend["request"],
): Promise<PendingSandboxSend> {
  onTestFinished(installFakeWebLocks().restore);
  const { holdPendingSandboxSendOwnership } =
    await import("@/lib/sandboxes/pending-sandbox-send-ownership");
  const { usePendingSandboxSendStore } =
    await import("@/stores/sandboxes/pending-sandbox-send-store");
  const send = pendingSend({
    userId: target.accountId,
    epicId: address.epicId,
    request,
    content: composerDoc(PUT_IN),
  });
  usePendingSandboxSendStore.getState().add(send);
  const ownership = holdPendingSandboxSendOwnership(send.id);
  onTestFinished(ownership.release);
  await ownership.ready;
  return send;
}

/** Connects the window opened last to its Drafts, as main keeps them. */
export async function openSavedDrafts(
  ledger: LandingSendsTestMain,
  cleanup: Array<() => void>,
) {
  const window = ledger.openWindow("drafts");
  const landing = await import("@/stores/home/landing-draft-store");
  const { createDesktopPerWindowProjectionBridge } =
    await import("@/lib/windows/per-window-projection-debounce");
  const projection = createDesktopPerWindowProjectionBridge({
    update: window.updateWindowState,
  });
  cleanup.push(() => projection.dispose());
  landing.setLandingDraftDesktopProjectionBridge(projection);
  landing.applyLandingDraftDesktopProjection(window.firstSnapshot());
  return () => JSON.stringify(landing.useLandingDraftStore.getState().drafts);
}

export const EMPTY_BOX = JSON.stringify([
  { type: "doc", content: [{ type: "paragraph" }] },
  [],
]);

export const BOT: TaskChatRow = {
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

export async function mountQueueActions(renderer: Renderer) {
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
      settingsWrites: {
        persist: () => Promise.resolve(),
        changeAccount: () => Promise.resolve(true),
        accountChangeRefusal: () => null,
      },
      onEditedRowLeftQueue: () => undefined,
      personWriteRefusal: () => null,
      sendWaitsRefusal: () => null,
    }),
  );
  onTestFinished(unmount);
  return result;
}

export async function editWaitingMessage(
  renderer: Renderer,
  text: string,
): Promise<() => void> {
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
  return () => actions.current.cancelQueueEditMode();
}

export async function giveBackSandboxMessage() {
  const { returnPendingSandboxMessage } =
    await import("@/lib/sandboxes/pending-sandbox-send");
  const { id } = await holdSandboxMessage({
    kind: "message",
    chatId: address.chatId,
  });
  return returnPendingSandboxMessage(id, false, true);
}

export interface Fill {
  readonly place: string;
  readonly fill: (
    renderer: Renderer,
    main: DesktopStateTestMain,
  ) => Promise<void> | void;
}

export const FILLS: readonly Fill[] = [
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

export async function verifyFillKeptAcrossOtherChatEdit(
  harness: { readonly start: () => Promise<DraftWindow> },
  fill: Fill["fill"],
): Promise<void> {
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
  expect(boxText(renderer, otherChat)).toContain("Typed on in the other chat");
}
