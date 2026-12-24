import { v4 as uuidv4 } from "uuid";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { fleetMembershipMatchesAccount } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { pendingSandboxRecoveryDraftId } from "@traycer-clients/shared/sandboxes/pending-sandbox-recovery-id";
import { pendingSandboxSendChatId } from "@traycer-clients/shared/sandboxes/pending-sandbox-send-ids";
import {
  appendBlocks,
  appendBlocksToNewConversationDraft,
} from "@/components/chat/quote/append-quote-to-draft";
import {
  openHostList,
  openStagedShapeSheet,
} from "@/components/composer/use-sandbox-staging";
import type { NewBotSent } from "@/components/epic-canvas/sidebar/new-conversation-modal";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import { contentHasInput } from "@/lib/composer/composer-content";
import {
  captureDraftOwnerLifetime,
  draftOwnerLifetimeCurrent,
} from "@/lib/persist/draft-owner";
import {
  afterOpeningComposed,
  openingTilePlace,
  replaceOpeningTile,
  retireOpeningTile,
  showOpeningTile,
} from "@/lib/sandboxes/opening-tile-place";
import {
  readReturnedStartPageDraft,
  returnedStartPageDraft,
  takeReturnedDraft,
} from "@/lib/sandboxes/take-returned-draft";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import {
  closeEmptyNewBotBox,
  useNewConversationModalOpenStore,
  type NewConversationModalOpenRequest,
} from "@/stores/epics/new-conversation-modal-open-store";
import {
  isNewConversationDraftOccupied,
  useNewConversationModalStore,
} from "@/stores/epics/new-conversation-modal-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import {
  flushLandingDraftProjection,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  isSurfacePinDeposed,
  newConversationSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import {
  dropOpeningSend,
  markOpeningReturning,
  readOpeningSend,
  recordOpeningSend,
  returnsToOpeningTask,
  showOpeningNewBot,
  type OpeningChoice,
  type OpeningSend,
} from "@/stores/sandboxes/opening-send-store";
import {
  readPendingSandboxSend,
  type PendingSandboxSend,
} from "@/stores/sandboxes/pending-sandbox-send-store";
import {
  recordCancelledSandboxSend,
  useStoppedSandboxSendReceiptStore,
} from "@/stores/sandboxes/stopped-sandbox-send-receipt-store";

/**
 * The chat's held send is gone and no computer took it. `last` is the send as
 * this window last saw it. Where its message went, and what was typed for the
 * next one goes with it:
 *
 * - back to its task: the tile stays and draws the task's New bot box;
 * - to a Start-page draft, for a task that was never confirmed or is deleted,
 *   and for a message with a setup log to fix: the tile goes at once, before
 *   its caller drops a task's unused tab, which must look as it was opened;
 * - nowhere, when another draft or send has its text: the tile and the record go.
 */
export function endOpeningSend(
  chatId: string,
  last: PendingSandboxSend | null,
): void {
  const opening = readOpeningSend(chatId);
  if (opening === null || opening.ended !== null) return;
  if (last === null || opening.leavesTask === "text-elsewhere") {
    leaveTask(opening);
    dropOpeningSend(chatId);
    return;
  }
  const lifetime = captureDraftOwnerLifetime();
  const current = (): boolean =>
    readOpeningSend(chatId) !== null && draftOwnerLifetimeCurrent(lifetime);
  const inTask = returnsToOpeningTask(last);
  markOpeningReturning(chatId);
  if (inTask) {
    void showMessageInNewBot(chatId, last, current);
    return;
  }
  leaveTask(opening);
  void typedToStartPage(chatId, last.id, current);
}

function leaveTask(opening: OpeningSend): void {
  const tile = openingTilePlace(opening);
  if (tile !== null) retireOpeningTile(tile);
}

/**
 * Brings the message and what was typed into one draft, then lets the tile
 * draw the New bot box: the box reads its draft once, as it mounts, and its
 * first key would replace a message that came later.
 */
async function showMessageInNewBot(
  chatId: string,
  send: PendingSandboxSend,
  current: () => boolean,
): Promise<void> {
  const { id: sendId, epicId } = send;
  closeEmptyNewBotBox(epicId, send.userId);
  const inNewBot = await messageInNewBotDraft(send, current);
  if (!current()) return;
  // Read last: the person can type until the box is replaced.
  afterOpeningComposed(chatId, () => {
    const opening = readOpeningSend(chatId);
    if (opening === null || !current()) return;
    const typed = typedBlocks(opening);
    if (typed.length > 0) {
      if (inNewBot) appendBlocksToNewConversationDraft(epicId, typed);
      else addToStartPageDraft(sendId, typed);
    }
    showNewBot(chatId, opening, send, inNewBot);
  });
}

/** Whether the New bot draft holds the message; otherwise a Start-page draft does. */
async function messageInNewBotDraft(
  send: PendingSandboxSend,
  current: () => boolean,
): Promise<boolean> {
  const { id: sendId, epicId, userId, settings } = send;
  const viaStartPage =
    Object.hasOwn(send, "landingSource") ||
    readReturnedStartPageDraft(sendId) !== null;
  if (userId === null || !viaStartPage) {
    // Another window may have written it: this one reads the draft again.
    const draft =
      useNewConversationModalStore.getState().draftPatchesByEpicId[epicId];
    if (!isNewConversationDraftOccupied(draft, userId))
      await useNewConversationModalStore.persist.rehydrate();
    return true;
  }
  const message = { sendId, userId, epicId, settings, ...newBotPlace(send) };
  let move = await takeReturnedDraft(message);
  while (move === "absent" && current())
    move = await takeReturnedDraft(message);
  return move === "moved" || move === "both";
}

/** What was typed joins the message in the draft the Start page gives it back in. */
async function typedToStartPage(
  chatId: string,
  sendId: string,
  current: () => boolean,
): Promise<void> {
  const opening = readOpeningSend(chatId);
  const typed = opening === null ? [] : typedBlocks(opening);
  if (typed.length > 0) {
    let draft = await returnedStartPageDraft(sendId);
    while (draft === null && current())
      draft = await returnedStartPageDraft(sendId);
    if (!current()) return;
    addToStartPageDraft(sendId, typed);
  }
  dropOpeningSend(chatId);
}

function typedBlocks(opening: OpeningSend): ReadonlyArray<JsonContent> {
  const { typed } = opening;
  return typed !== null && contentHasInput(typed) ? (typed.content ?? []) : [];
}

function addToStartPageDraft(
  sendId: string,
  blocks: ReadonlyArray<JsonContent>,
): void {
  const draft = readReturnedStartPageDraft(sendId);
  if (draft === null) return;
  const { id } = draft;
  const content = appendBlocks(draft.content, blocks);
  useLandingDraftStore.getState().setDraftContent(id, content, null);
  // An editor that has the draft open does not follow the store.
  draftRuntimeRegistry.applyHostDocument(id, content, null, true);
  void flushLandingDraftProjection().catch(() => undefined);
}

function newBotPlace(
  send: PendingSandboxSend,
): Pick<NewConversationModalOpenRequest, "parentId" | "placement"> {
  const { request } = send;
  return request.kind === "chat"
    ? { parentId: request.parentId, placement: request.placement }
    : { parentId: null, placement: null };
}

/**
 * The New bot box takes the opening's place in its tile, with the control the
 * person's button asked for. The dialog is that box where the tile is not:
 * the tile is closed, or stands in another tab than the pressed button.
 */
function showNewBot(
  chatId: string,
  opening: OpeningSend,
  send: PendingSandboxSend,
  inNewBot: boolean,
): void {
  const { epicId, pressed } = opening;
  // A box that kept another message is not the one the button was about.
  const choice = inNewBot ? (pressed?.choice ?? null) : null;
  askForChoice(newConversationSurfaceKey(epicId), choice);
  const request: Omit<NewConversationModalOpenRequest, "tabId"> = {
    epicId,
    ...newBotPlace(send),
    hostId: null,
    ...(choice?.kind === "model"
      ? { modelPickerHarnessId: choice.harnessId }
      : {}),
  };
  const tile = openingTilePlace(opening);
  if (tile === null) dropOpeningSend(chatId);
  else {
    sayWhereMessageIs(send, inNewBot);
    showOpeningNewBot(chatId, { ...request, tabId: tile.tabId });
  }
  const dialog = useNewConversationModalOpenStore.getState();
  const openInTab =
    dialog.request?.epicId === epicId ? dialog.request.tabId : null;
  const tabId = pressed?.tabId ?? openInTab;
  if (tabId !== null && tabId !== tile?.tabId)
    dialog.open({ ...request, tabId, box: chatId });
}

/** The New bot box was asked for where an ended chat's tile already draws it. */
export function openNewBotInTile(
  chatId: string,
  request: NewConversationModalOpenRequest,
): void {
  showOpeningNewBot(chatId, request);
  const opening = readOpeningSend(chatId);
  const tile = opening === null ? null : openingTilePlace(opening);
  if (tile !== null) showOpeningTile(tile);
}

/** An ended chat's New bot box sent: its tile goes on as the chat that comes of it. */
export function goOnAsNewChat(chatId: string, sent: NewBotSent): void {
  const opening = readOpeningSend(chatId);
  if (opening === null || sent.kind === "terminal") return;
  const tile = openingTilePlace(opening);
  const instanceId = uuidv4();
  if (sent.kind === "chat") {
    const { hostId } = sent;
    if (tile !== null)
      replaceOpeningTile(tile, {
        type: "chat",
        id: sent.chatId,
        instanceId,
        hostId,
      });
  } else {
    const send = readPendingSandboxSend(sent.sendId);
    if (send === null) return;
    const { id: sendId, epicId, content, settings, createdAt } = send;
    recordOpeningSend({
      sendId,
      epicId,
      instanceId,
      content,
      settings,
      createdAt,
      typed: null,
      selection: null,
    });
    if (tile !== null)
      replaceOpeningTile(tile, {
        type: "chat-opening",
        id: pendingSandboxSendChatId(sendId),
        instanceId,
        hostId: UNKNOWN_HOST_PLACEHOLDER,
      });
  }
  dropOpeningSend(chatId);
}

/** Not every ending has a line of its own; one that has writes it over this. */
function sayWhereMessageIs(send: PendingSandboxSend, inNewBot: boolean): void {
  const { id, epicId } = send;
  const { receipts } = useStoppedSandboxSendReceiptStore.getState();
  if (Object.hasOwn(receipts, id)) return;
  recordCancelledSandboxSend(
    send,
    inNewBot
      ? { kind: "task", epicId, ...newBotPlace(send) }
      : { kind: "landing-draft", draftId: pendingSandboxRecoveryDraftId(id) },
  );
}

function askForChoice(surfaceKey: string, choice: OpeningChoice | null): void {
  if (choice?.kind === "host") {
    // Never another computer than the one named: the person picks again.
    if (choice.hostId === null || !canPickHost(choice.hostId))
      openHostList(surfaceKey);
    else
      useSurfaceHostSelectionStore
        .getState()
        .setSelection(surfaceKey, choice.hostId);
  }
  if (choice?.kind !== "shape") return;
  useStagedSandboxStore.getState().stage(surfaceKey, choice.target);
  openStagedShapeSheet(surfaceKey);
}

/** Whether the box would keep `hostId` as its pick, by the rule its chip has. */
function canPickHost(hostId: string): boolean {
  const { attached, leases, fleetMembership } =
    useSelectionAuthorityStore.getState();
  const accountId = useAuthStore.getState().profile?.userId ?? null;
  return !isSurfacePinDeposed(hostId, {
    authorityAttached:
      attached && fleetMembershipMatchesAccount(fleetMembership, accountId),
    leases,
    membership: fleetMembership,
  });
}
