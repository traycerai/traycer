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
import { landingDraftIsRetired } from "@/lib/drafts/landing-draft-retirement";
import { draftOwnerLifetimeCurrent } from "@/lib/persist/draft-owner";
import { desktopLandingSends } from "@/lib/persist/landing-sends-port";
import {
  afterOpeningComposed,
  openingTilePlace,
  replaceOpeningTile,
  retireOpeningTile,
  showOpeningTile,
} from "@/lib/sandboxes/opening-tile-place";
import { returnedNewChatDraftId } from "@/lib/sandboxes/pending-sandbox-send";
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
  emptyLandingDraftWorkspaceSnapshot,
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

/** The draft that holds a returned message: "neither" once it was sent, deleted or moved away. */
type MessagePlace = "new-bot" | "start-page" | "neither";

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
 *
 * A clear or another account drops the record too, and a tile with no record
 * leaves its pane: its texts have no draft left to go to.
 */
export function endOpeningSend(
  chatId: string,
  last: PendingSandboxSend | null,
): void {
  const opening = readOpeningSend(chatId);
  if (opening === null || opening.ended !== null) return;
  const current = (): boolean =>
    readOpeningSend(chatId) !== null &&
    opening.drafts?.owner === last?.userId &&
    draftOwnerLifetimeCurrent(opening.drafts);
  if (last === null || opening.leavesTask === "text-elsewhere") {
    leaveTask(opening);
    dropOpeningSend(chatId);
    return;
  }
  if (!current()) {
    dropOpeningSend(chatId);
    return;
  }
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
  closeEmptyNewBotBox(send.epicId, send.userId);
  const place = await messagePlace(chatId, send, current);
  // Read last: the person can type until the box is replaced.
  afterOpeningComposed(chatId, () => {
    const opening = readOpeningSend(chatId);
    if (opening === null || !current()) {
      dropOpeningSend(chatId);
      return;
    }
    const typed = typedBlocks(opening);
    if (typed.length > 0) keepTyped(opening, send.userId, place, typed);
    showNewBot(chatId, opening, send, {
      place,
      toShow: place !== "neither" || typed.length > 0,
    });
  });
}

async function messagePlace(
  chatId: string,
  send: PendingSandboxSend,
  current: () => boolean,
): Promise<MessagePlace> {
  const { id: sendId, epicId, userId, settings } = send;
  const viaStartPage =
    Object.hasOwn(send, "landingSource") ||
    readReturnedStartPageDraft(sendId) !== null;
  if (userId === null || !viaStartPage) return placeInTask(send);
  const message = { sendId, userId, epicId, settings, ...newBotPlace(send) };
  const move = await onceReturned(chatId, sendId, current, async () => {
    const taken = await takeReturnedDraft(message);
    return taken === "absent" ? null : taken;
  });
  if (move === null) return "neither";
  return move === "moved" || move === "both" ? "new-bot" : "start-page";
}

/**
 * What `look` finds of the returned draft, which on the desktop can be a while
 * behind the end of its send. `null` once it can no longer come.
 */
async function onceReturned<Found>(
  chatId: string,
  sendId: string,
  current: () => boolean,
  look: () => Promise<Found | null>,
): Promise<Found | null> {
  while (current() && !returnedDraftGone(chatId, sendId)) {
    const found = await look();
    if (found !== null) return found;
  }
  return null;
}

/** The returned draft was here and is not, or main says it was sent or deleted. */
function returnedDraftGone(chatId: string, sendId: string): boolean {
  return (
    readReturnedStartPageDraft(sendId) === null &&
    (readOpeningSend(chatId)?.returnedDraftSeen === true ||
      landingDraftIsRetired(pendingSandboxRecoveryDraftId(sendId)))
  );
}

/** Whether the New bot draft the message was put in holds it, and not another tab's text. */
async function placeInTask(send: PendingSandboxSend): Promise<MessagePlace> {
  const { id: sendId, epicId, userId } = send;
  const draft = () =>
    useNewConversationModalStore.getState().draftPatchesByEpicId[epicId];
  const isMessage = (): boolean =>
    desktopLandingSends()
      ? isNewConversationDraftOccupied(draft(), userId)
      : draft()?.draftId === returnedNewChatDraftId(sendId);
  // Another window may have written it: this one reads the draft again.
  if (!isMessage()) await useNewConversationModalStore.persist.rehydrate();
  return desktopLandingSends() || isMessage() ? "new-bot" : "neither";
}

/** What was typed joins the message in the draft the Start page gives it back in. */
async function typedToStartPage(
  chatId: string,
  sendId: string,
  current: () => boolean,
): Promise<void> {
  const opening = readOpeningSend(chatId);
  const typed = opening === null ? [] : typedBlocks(opening);
  if (opening !== null && typed.length > 0) {
    await onceReturned(chatId, sendId, current, () =>
      returnedStartPageDraft(sendId),
    );
    if (current()) addToStartPageDraft(opening, typed);
  }
  dropOpeningSend(chatId);
}

function typedBlocks(opening: OpeningSend): ReadonlyArray<JsonContent> {
  const { typed } = opening;
  return typed !== null && contentHasInput(typed) ? (typed.content ?? []) : [];
}

/** With the message, or in the New bot box alone where that box holds no other text. */
function keepTyped(
  opening: OpeningSend,
  userId: string | null,
  place: MessagePlace,
  typed: ReadonlyArray<JsonContent>,
): void {
  const { epicId } = opening;
  const { draftPatchesByEpicId } = useNewConversationModalStore.getState();
  if (
    place === "new-bot" ||
    (place === "neither" &&
      !isNewConversationDraftOccupied(draftPatchesByEpicId[epicId], userId))
  )
    appendBlocksToNewConversationDraft(epicId, typed);
  else addToStartPageDraft(opening, typed);
}

/** Below the message in its Start-page draft, or in a draft of its own where that is gone. */
function addToStartPageDraft(
  { sendId, settings }: OpeningSend,
  blocks: ReadonlyArray<JsonContent>,
): void {
  const draft = readReturnedStartPageDraft(sendId);
  if (draft === null) {
    useLandingDraftStore.getState().installLandingDraft({
      // From the send, so that no second look makes a second draft.
      id: pendingSandboxRecoveryDraftId(`${sendId}:typed`),
      content: { type: "doc", content: [...blocks] },
      selection: null,
      lastTouchedAt: Date.now(),
      settings,
      workspace: emptyLandingDraftWorkspaceSnapshot(),
      closed: true,
      returnedSandbox: null,
      namedHostId: null,
      durability: "in-memory",
    });
  } else {
    const { id } = draft;
    const content = appendBlocks(draft.content, blocks);
    useLandingDraftStore.getState().setDraftContent(id, content, null);
    // An editor that has the draft open does not follow the store.
    draftRuntimeRegistry.applyHostDocument(id, content, null, true);
  }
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

function pressedChoice({ pressed }: OpeningSend): OpeningChoice | null {
  return pressed === null ? null : pressed.choice;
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
  returned: { readonly place: MessagePlace; readonly toShow: boolean },
): void {
  const { place, toShow } = returned;
  const { epicId } = opening;
  // A box without the message is not the one the button was about.
  const choice = place === "new-bot" ? pressedChoice(opening) : null;
  askForChoice(newConversationSurfaceKey(epicId), choice);
  const request: Omit<NewConversationModalOpenRequest, "tabId"> = {
    epicId,
    ...newBotPlace(send),
    hostId: null,
  };
  const tile = openingTilePlace(opening);
  const dialog = useNewConversationModalOpenStore.getState();
  const openInTab =
    dialog.request?.epicId === epicId ? dialog.request.tabId : null;
  const askedInTab = toShow ? (opening.pressed?.tabId ?? openInTab) : null;
  const dialogTab = askedInTab === tile?.tabId ? null : askedInTab;
  // One box opens the models, not each that draws the draft.
  const models =
    choice?.kind === "model" ? { modelPickerHarnessId: choice.harnessId } : {};
  if (tile === null) dropOpeningSend(chatId);
  else {
    if (place !== "neither") sayWhereMessageIs(send, place);
    showOpeningNewBot(chatId, {
      ...request,
      ...(dialogTab === null ? models : {}),
      tabId: tile.tabId,
    });
  }
  if (dialogTab !== null)
    dialog.open({ ...request, ...models, tabId: dialogTab, box: chatId });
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
function sayWhereMessageIs(
  send: PendingSandboxSend,
  place: Exclude<MessagePlace, "neither">,
): void {
  const { id, epicId } = send;
  const { receipts } = useStoppedSandboxSendReceiptStore.getState();
  if (Object.hasOwn(receipts, id)) return;
  recordCancelledSandboxSend(
    send,
    place === "new-bot"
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
