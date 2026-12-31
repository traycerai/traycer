import { v4 as uuidv4 } from "uuid";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { fleetMembershipMatchesAccount } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { pendingSandboxRecoveryDraftId } from "@traycer-clients/shared/sandboxes/pending-sandbox-recovery-id";
import {
  appendBlocks,
  appendBlocksToNewConversationDraft,
} from "@/components/chat/quote/append-quote-to-draft";
import {
  openHostList,
  openStagedShapeSheet,
} from "@/components/composer/use-sandbox-staging";
import type { NewBotSent } from "@/components/epic-canvas/sidebar/new-conversation-modal";
import { contentHasInput } from "@/lib/composer/composer-content";
import { landingDraftIsRetired } from "@/lib/drafts/landing-draft-retirement";
import { draftOwnerLifetimeCurrent } from "@/lib/persist/draft-owner";
import { appLogger, describeLogError } from "@/lib/logger";
import { afterPhoneDraftSave } from "@/lib/persist/phone-draft-commits";
import {
  desktopLandingSends,
  useLandingDraftRetirements,
} from "@/lib/persist/landing-sends-port";
import { openingTileOf } from "@/lib/sandboxes/opening-send-start";
import {
  afterOpeningComposed,
  openingTilePlace,
  replaceOpeningTile,
  retireOpeningTile,
  showOpeningTile,
  type OpeningTilePlace,
} from "@/lib/sandboxes/opening-tile-place";
import { returnedNewChatDraftId } from "@/lib/sandboxes/pending-sandbox-send";
import {
  dropTypedCopy,
  saveTypedCopy,
} from "@/lib/sandboxes/opening-typed-copy";
import {
  readReturnedStartPageDraft,
  RETURNED_DRAFT_WAIT_MS,
  returnedStartPageDraft,
  takeReturnedDraft,
} from "@/lib/sandboxes/take-returned-draft";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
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
  draftHasWorkInFlight,
  flushLandingDraftProjection,
  landingDraftIsSaved,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  isSurfacePinDeposed,
  newConversationSurfaceKey,
} from "@/stores/host/surface-host-selection-store";
import { pickNewBotHost } from "@/lib/composer/new-bot-pick";
import {
  dropOpeningSend,
  markOpeningReturning,
  readOpeningSend,
  returnsToOpeningTask,
  showOpeningNewBot,
  useOpeningSendStore,
  type OpeningChoice,
  typedInSend,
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
 * The draft that holds a returned message: "neither" once it was sent, deleted
 * or moved away, "unknown" while main has not said that the New bot draft does.
 */
type MessagePlace = "new-bot" | "start-page" | "neither" | "unknown";

/** The draft that took what was typed, or "refused" while none can. */
type TypedPlace = "new-bot" | "start-page" | "refused";

/**
 * The chat's held send is gone and no computer took it. `last` is the send as
 * this window last saw it. Where its message went, and what was typed for the
 * next one goes with it:
 *
 * - back to its task: the tile stays and draws the task's New bot box;
 * - to a Start-page draft, for a task that was never confirmed or is deleted,
 *   and for a message with a setup log to fix: the tile goes at once, before
 *   its caller drops a task's unused tab, which must look as it was opened;
 * - nowhere, when another draft or send has its text, or when `last` is null
 *   because it ended while this window did not look: the tile goes, and what
 *   was typed gets a Start-page draft of its own.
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
  const owner = last === null ? opening.drafts?.owner : last.userId;
  const current = (): boolean =>
    readOpeningSend(chatId) !== null &&
    opening.drafts?.owner === owner &&
    draftOwnerLifetimeCurrent(opening.drafts);
  if (last === null || opening.leavesTask === "text-elsewhere")
    leaveTask(opening);
  if (!current()) {
    dropOpeningSend(chatId);
    return;
  }
  const inTask = last !== null && returnsToOpeningTask(last);
  markOpeningReturning(chatId);
  if (inTask) {
    void showMessageInNewBot(chatId, last, current);
    return;
  }
  leaveTask(opening);
  void typedToStartPage(chatId, last, current);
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
  const show = (): void =>
    // Read last: the person can type until the box is replaced.
    afterOpeningComposed(chatId, () => {
      const opening = readOpeningSend(chatId);
      if (opening === null || !current()) {
        dropOpeningSend(chatId);
        return;
      }
      const typed = typedBlocks(opening);
      if (typed.length === 0) dropTypedCopy(opening);
      const typedPlace =
        typed.length === 0
          ? null
          : keepTyped(opening, send.userId, place, typed);
      if (typedPlace === "refused") {
        void draftAdmissionMoves(chatId).then(show);
        return;
      }
      showNewBot(chatId, opening, send, { place, typedPlace });
    });
  show();
}

/**
 * Resolves once main may answer differently about a draft it refused, or the
 * opening went, which ends the wait.
 */
function draftAdmissionMoves(chatId: string): Promise<void> {
  return new Promise((resolve) => {
    const settle = (): void => {
      stops.forEach((stop) => stop());
      resolve();
    };
    const stops = [
      useLandingDraftRetirements.subscribe(settle),
      useOpeningSendStore.subscribe(() => {
        if (readOpeningSend(chatId) === null) settle();
      }),
    ];
  });
}

async function messagePlace(
  chatId: string,
  send: PendingSandboxSend,
  current: () => boolean,
): Promise<MessagePlace> {
  const { id: sendId, epicId, userId, settings, createdAt } = send;
  const viaStartPage =
    Object.hasOwn(send, "landingSource") ||
    readReturnedStartPageDraft(sendId) !== null;
  if (userId === null || !viaStartPage) return placeInTask(send);
  const message = {
    sendId,
    userId,
    epicId,
    settings,
    accountFollowsDefault: send.accountFollowsDefault,
    createdAt,
    ...newBotPlace(send),
  };
  const move = await onceReturned(chatId, sendId, current, async () => {
    const taken = await takeReturnedDraft(message);
    return taken === "absent" ? null : taken;
  });
  if (move === null) return "neither";
  return move === "moved" || move === "both" ? "new-bot" : "start-page";
}

/**
 * What `look` finds of the returned draft, which on the desktop can be a while
 * behind the end of its send. `null` once it can no longer come. With no tab
 * of the task in this window one look is enough: the task can have moved to
 * another window, whose Start page then has the draft, and nothing says so
 * here.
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
    if (!taskOpenHere(chatId)) return null;
  }
  return null;
}

function taskOpenHere(chatId: string): boolean {
  const epicId = readOpeningSend(chatId)?.epicId;
  return Object.values(useEpicCanvasStore.getState().tabsById).some(
    (tab) => tab?.epicId === epicId,
  );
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
  if (desktopLandingSends())
    return (await newBotTextArrives(epicId, userId)) ? "new-bot" : "unknown";
  const isMessage = (): boolean =>
    useNewConversationModalStore.getState().draftPatchesByEpicId[epicId]
      ?.draftId === returnedNewChatDraftId(sendId);
  // Another window may have written it: this one reads the draft again.
  if (!isMessage()) await useNewConversationModalStore.persist.rehydrate();
  return isMessage() ? "new-bot" : "neither";
}

/**
 * Whether the task's New bot draft has a message in this window. When another
 * window gave it back, this one hears of it from main later, and until then any
 * edit of the draft here would replace the message.
 */
function newBotTextArrives(
  epicId: string,
  userId: string | null,
): Promise<boolean> {
  const arrived = (): boolean => {
    const draft =
      useNewConversationModalStore.getState().draftPatchesByEpicId[epicId];
    return isNewConversationDraftOccupied(draft, userId);
  };
  if (arrived()) return Promise.resolve(true);
  return new Promise((resolve) => {
    const settle = (): void => {
      stop();
      clearTimeout(timer);
      resolve(arrived());
    };
    const stop = useNewConversationModalStore.subscribe(() => {
      if (arrived()) settle();
    });
    const timer = setTimeout(settle, RETURNED_DRAFT_WAIT_MS);
  });
}

/**
 * What was typed joins the message in the draft the Start page gives it back
 * in. No such draft is on its way when the message's text is elsewhere.
 */
async function typedToStartPage(
  chatId: string,
  last: PendingSandboxSend | null,
  current: () => boolean,
): Promise<void> {
  const opening = readOpeningSend(chatId);
  if (opening !== null && typedBlocks(opening).length > 0) {
    if (last !== null && opening.leavesTask !== "text-elsewhere")
      await onceReturned(chatId, last.id, current, () =>
        returnedStartPageDraft(last.id),
      );
    while (current() && !keptOnStartPage(chatId))
      await draftAdmissionMoves(chatId);
  } else if (opening !== null) dropTypedCopy(opening);
  dropOpeningSend(chatId);
}

function keptOnStartPage(chatId: string): boolean {
  const opening = readOpeningSend(chatId);
  return opening === null || addToStartPageDraft(opening, typedBlocks(opening));
}

function typedBlocks(opening: OpeningSend): ReadonlyArray<JsonContent> {
  const { typed } = opening;
  return typed !== null && contentHasInput(typed) ? (typed.content ?? []) : [];
}

/**
 * With the message, or in the New bot box alone where that box holds no other
 * text. Never there while the message can still arrive: the edit would replace it.
 */
function keepTyped(
  opening: OpeningSend,
  userId: string | null,
  place: MessagePlace,
  typed: ReadonlyArray<JsonContent>,
): TypedPlace {
  const { epicId } = opening;
  const { draftPatchesByEpicId } = useNewConversationModalStore.getState();
  if (
    place === "new-bot" ||
    (place === "neither" &&
      !isNewConversationDraftOccupied(draftPatchesByEpicId[epicId], userId))
  ) {
    try {
      appendBlocksToNewConversationDraft(epicId, typed);
    } catch (error: unknown) {
      // Storage refused the row, which stays in memory and in the box: the
      // draft's own notice offers a Retry.
      appLogger.warn("[opening-send] typed text is not saved yet", {
        error: describeLogError(error),
      });
    }
    const draftId =
      useNewConversationModalStore.getState().draftPatchesByEpicId[epicId]
        ?.draftId ?? null;
    if (draftId !== null)
      afterPhoneDraftSave(draftId, () => dropTypedCopy(opening));
    return "new-bot";
  }
  return addToStartPageDraft(opening, typed) ? "start-page" : "refused";
}

/**
 * Below the message in its Start-page draft, or in a draft of its own where
 * that is gone or being sent again. `false` while main cannot say whether that one may be made.
 */
function addToStartPageDraft(
  opening: OpeningSend,
  blocks: ReadonlyArray<JsonContent>,
): boolean {
  const returned = readReturnedStartPageDraft(opening.sendId);
  if (returned === null || draftHasWorkInFlight(returned))
    return saveTypedCopy(typedInSend(opening));
  const { id } = returned;
  const content = appendBlocks(returned.content, blocks);
  try {
    useLandingDraftStore.getState().setDraftContent(id, content, null);
  } catch (error: unknown) {
    // Storage refused the row, which stays in memory: the next change of a
    // draft writes it again.
    appLogger.warn("[opening-send] typed text is not saved yet", {
      error: describeLogError(error),
    });
    return true;
  } finally {
    // An editor that has the draft open does not follow the store.
    draftRuntimeRegistry.applyHostDocument(id, content, null, true);
  }
  if (!landingDraftIsSaved(id)) return true;
  void flushLandingDraftProjection().then(
    () => dropTypedCopy(opening),
    () => undefined,
  );
  return true;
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
  returned: {
    readonly place: MessagePlace;
    readonly typedPlace: Exclude<TypedPlace, "refused"> | null;
  },
): void {
  const { place, typedPlace } = returned;
  const { epicId } = opening;
  const placed = place === "new-bot" || place === "start-page";
  // A box without the message is not the one the button was about.
  const choice = place === "new-bot" ? pressedChoice(opening) : null;
  askForChoice(epicId, choice);
  const request: Omit<NewConversationModalOpenRequest, "tabId"> = {
    epicId,
    ...newBotPlace(send),
    hostId: null,
  };
  const tile = openingTilePlace(opening);
  const open = openNewBotDialog(epicId);
  const dialogTab =
    !placed && typedPlace === null ? null : tabWithoutTile(opening, open, tile);
  // One box opens the models, not each that draws the draft.
  const models =
    choice?.kind === "model" ? { modelPickerHarnessId: choice.harnessId } : {};
  if (tile === null) dropOpeningSend(chatId);
  else {
    if (placed) sayWhereMessageIs(send, place);
    showOpeningNewBot(chatId, {
      ...request,
      ...(dialogTab === null ? models : {}),
      tabId: tile.tabId,
    });
  }
  if (dialogTab !== null)
    useNewConversationModalOpenStore
      .getState()
      .open({ ...request, ...models, tabId: dialogTab, box: chatId });
  else if (open !== null && [place, typedPlace].includes("new-bot"))
    mountDialogAgain(open, chatId);
}

/** The tab of the pressed button, or of an open dialog, where the tile is not in it. */
function tabWithoutTile(
  { pressed }: OpeningSend,
  open: NewConversationModalOpenRequest | null,
  tile: OpeningTilePlace | null,
): string | null {
  const tabId = pressed?.tabId ?? open?.tabId ?? null;
  return tabId === tile?.tabId ? null : tabId;
}

function openNewBotDialog(
  epicId: string,
): NewConversationModalOpenRequest | null {
  const { request } = useNewConversationModalOpenStore.getState();
  return request?.epicId === epicId ? request : null;
}

/**
 * For a dialog that read the task's draft before a returned text was put in
 * it. The models it was opened to browse are not opened a second time.
 */
function mountDialogAgain(
  { modelPickerHarnessId: _opened, ...asked }: NewConversationModalOpenRequest,
  box: string,
): void {
  useNewConversationModalOpenStore.getState().open({ ...asked, box });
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
  if (sent.kind === "chat") {
    const { hostId } = sent;
    if (tile !== null)
      replaceOpeningTile(tile, {
        type: "chat",
        id: sent.chatId,
        instanceId: uuidv4(),
        hostId,
      });
  } else {
    const send = readPendingSandboxSend(sent.sendId);
    if (send === null) return;
    const next = openingTileOf(send);
    if (tile !== null) replaceOpeningTile(tile, next);
  }
  dropOpeningSend(chatId);
}

/** Not every ending has a line of its own; one that has writes it over this. */
function sayWhereMessageIs(
  send: PendingSandboxSend,
  place: "new-bot" | "start-page",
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

function askForChoice(epicId: string, choice: OpeningChoice | null): void {
  const surfaceKey = newConversationSurfaceKey(epicId);
  if (choice?.kind === "host") {
    // Never another computer than the one named: the person picks again.
    if (choice.hostId === null || !canPickHost(choice.hostId))
      openHostList(surfaceKey);
    else pickNewBotHost(epicId, choice.hostId);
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
