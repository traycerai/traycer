import { UNSENT_EDIT_PREFIX } from "@traycer-clients/shared/landing-send-operations";
import {
  hasSavedEdit,
  readUnsentMessage,
  unsentOfferCurrent,
} from "@/stores/chats/unsent-message-store";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  ChatDraftRestoreClaim,
  ChatDraftSendScope,
  DesktopDraftDelivery,
} from "@traycer-clients/shared/landing-send-operations";
import type { ChatComposerSubmitInput } from "@/components/chat/composer/chat-composer";
import { contentHasInput } from "@/lib/composer/composer-blocks";
import { releaseComposerContentImageRoots } from "@/lib/composer/composer-content-image-roots";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import { currentDraftOwner } from "@/lib/persist/draft-owner";
import {
  acknowledgeDesktopDraftRestore,
  claimedDesktopDraftSettled,
  desktopLandingSends,
  returnDesktopDraftTake,
  trackDesktopChatDraftSend,
  useLandingDraftRetirements,
  useLandingSendStamps,
} from "@/lib/persist/landing-sends-port";
import { subscribeDraftsClear } from "@/lib/persist/preference-storage";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  chatSendConfirmed,
  retireSendReturnedToDraft,
  type ChatSendRestore,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import {
  type ClaimedDraftExtras,
  persistClaimedCanvas,
  projectClaimedComposerDraft,
  readComposerDraftSnapshot,
  restoreComposerDraft,
  mergeWaitingDraftDeliveries,
  restoreBrowserComposerDraft,
  useComposerDraftProjection,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { sameJsonContent } from "@/stores/home/landing-draft-content";
import { markUnconfirmedDraft } from "./reconnect-draft-notice";
import type { ParkedEvictedSend } from "./use-evicted-chat-send";

// Keep main's recovery copy while the only other copy is a waiting row.
// Only the original restore object can settle this transfer.
interface DesktopTake {
  readonly scope: ChatDraftSendScope;
  readonly transferId: string;
  readonly owed: readonly DesktopDraftDelivery[];
  pending?: PendingEdit;
}

interface PendingEdit {
  readonly claim: ChatDraftRestoreClaim;
  readonly extras: ClaimedDraftExtras | null;
  saved: boolean;
  projection?: number;
  retirement?: number;
}

const desktopTakes = new WeakMap<ChatSendRestore, DesktopTake>();

export function reconnectEditBlocksSend(restore: ChatSendRestore): boolean {
  return desktopTakes.get(restore)?.pending !== undefined;
}

// A delayed publication can be the first evidence in this window. A
// subsequent Send may also have taken that exact draft in another window.
export function watchPendingReconnectEdits(
  parked: readonly ParkedEvictedSend[],
  finish: (send: ParkedEvictedSend) => void,
  resume: (send: ParkedEvictedSend) => void,
): (() => void) | undefined {
  const blocked = parked.filter((send) =>
    reconnectEditBlocksSend(send.input.restore),
  );
  if (blocked.length === 0) return;
  let checking = false;
  const check = () => {
    if (checking) return;
    checking = true;
    try {
      for (const send of blocked) {
        const take = desktopTakes.get(send.input.restore);
        if (!take?.pending || !send.onOriginSignIn()) continue;
        const result = checkPendingEdit(take, take.pending);
        if (result === true) finish(send);
        else if (result === "waiting") resume(send);
      }
    } finally {
      checking = false;
    }
  };
  const stopProjection = useComposerDraftProjection.subscribe(check);
  const stopRetirement = useLandingDraftRetirements.subscribe(check);
  check();
  return () => {
    stopProjection();
    stopRetirement();
  };
}

function checkPendingEdit(
  take: DesktopTake,
  pending: PendingEdit,
): boolean | "waiting" {
  const { claim } = pending;
  if (currentDraftOwner() !== claim.accountId) return false;
  if (claimedDesktopDraftSettled(claim, readComposerDraftSnapshot(claim)))
    return true;
  // A notification can follow two lost answers, or a key may have advanced
  // the restored edit. Ask for evidence once per change, never on a render.
  if (
    pending.projection === useComposerDraftProjection.getState().revision &&
    pending.retirement === useLandingDraftRetirements.getState().revision
  )
    return false;
  return resolvePendingEdit(take, pending, "edit");
}

export function finishReconnectDraft(restore: ChatSendRestore): void {
  const take = desktopTakes.get(restore);
  if (take === undefined) return;
  desktopTakes.delete(restore);
  if (take.pending?.saved) acknowledgeDesktopDraftRestore(take.pending.claim);
  returnDesktopDraftTake(take.scope, take.transferId, { savedHandBack: true });
}

/**
 * Transfer just the submitted edit to the waiting row. Main compares the
 * observed edit and carries any later text over to the successor draft.
 * The transfer has its own identity, separate from the eventual wire send.
 */
export function parkReconnectDraft(
  address: ChatDraftAddress,
  hostId: string,
  message: ChatComposerSubmitInput,
): ChatComposerSubmitInput | null {
  const {
    parkReconnectDraft: _park,
    desktopAttempt,
    onTabBlocked: _blocked,
    restore,
    ...input
  } = message;
  const { draftDeliveries, ...waiting } = restore;
  const source = draftDeliveries?.find((draft) => draft.source !== undefined);
  const accountId = currentDraftOwner();
  if (source === undefined || accountId !== source.target.accountId)
    return null;
  const scope = { ...address, hostId, accountId };
  // Keep the prior deliveries included in this take, separate from the
  // live source and any retraction generated for the submitted draft.
  const owed =
    readComposerDraftSnapshot(address).returnedDraftDeliveries?.filter(
      (entry) =>
        entry.target.accountId === accountId &&
        draftDeliveries?.some((delivery) => delivery.draftId === entry.draftId),
    ) ?? [];
  const transferId = desktopAttempt?.messageId ?? crypto.randomUUID();
  if (
    !trackDesktopChatDraftSend(scope, transferId, draftDeliveries, {
      clientActionId: desktopAttempt?.clientActionId ?? transferId,
      content: input.content,
      browserAnnotations: waiting.browserAnnotations,
      settings: input.settings,
      worktreeIntent: null,
      deliveryPolicy: input.deliveryPolicy,
    })
  ) {
    desktopAttempt?.onRefused();
    return null;
  }
  // No delivery source rides the later send. It cannot take the next draft.
  desktopTakes.set(waiting, { scope, transferId, owed });
  return { ...input, restore: waiting };
}

export function imageRootsHolder(send: ParkedEvictedSend): string {
  return `evicted-send:${send.row.clientActionId}`;
}

interface DraftReturn {
  readonly source: "edit" | "close";
  readonly owner: string;
  readonly address: ChatDraftAddress;
  readonly messages: readonly ChatSendRestore[];
  readonly refusedHead: JsonContent | null;
  readonly uncertain: {
    readonly session: ChatSessionStoreHandle["store"];
    readonly messageId: string;
    readonly hadOffer: boolean;
  } | null;
}

function waitingContent(
  messages: readonly ChatSendRestore[],
  content: JsonContent,
  refusedHead: JsonContent | null,
): JsonContent {
  const docs = messages.map((message) => message.content);
  // The failed-send driver may already have put the refused head back.
  if (refusedHead !== null && sameJsonContent(content, refusedHead))
    docs.unshift(content);
  else if (contentHasInput(content)) docs.push(content);
  return {
    type: "doc",
    content: docs.flatMap((doc, index) => [
      ...(index === 0 ? [] : [{ type: "paragraph" }]),
      ...(doc.content ?? []),
    ]),
  };
}

// A draft write can wait for sign-in or desktop projection. Recheck the
// persisted offer at the write, including a retry made in another window.
function stillOwnsReturn(
  attempt: NonNullable<DraftReturn["uncertain"]>,
  first: ChatSendRestore,
): boolean {
  const offer = readUnsentMessage(attempt.messageId);
  if (!offer) return !attempt.hadOffer;
  if (
    !first.parkedReturnId ||
    first.parkedReturnId !== offer.parkedReturnId ||
    offer.editing
  )
    return false;
  try {
    return unsentOfferCurrent(offer);
  } catch {
    return false;
  }
}

function restoreWaiting(batch: DraftReturn): boolean {
  const { address, owner, uncertain } = batch;
  const auth = useAuthStore.getState();
  if (
    auth.status !== "signed-in" ||
    auth.profile?.userId !== owner ||
    currentDraftOwner() !== owner
  )
    return false;
  // A deferred restore may now have a host answer. The uncertain prompt,
  // when present, is the first in the batch, ahead of the unsent text.
  const skipFirst =
    uncertain !== null &&
    (chatSendConfirmed(uncertain.session.getState(), uncertain.messageId) ||
      !stillOwnsReturn(uncertain, batch.messages[0]));
  const messages = skipFirst ? batch.messages.slice(1) : batch.messages;
  if (messages.length === 0) return true;
  if (!writeWaiting(batch, messages)) return false;
  if (!skipFirst && uncertain !== null) {
    markUnconfirmedDraft(owner, address);
    retireSendReturnedToDraft(uncertain.session, uncertain.messageId);
  }
  return true;
}

function writeWaiting(
  batch: DraftReturn,
  messages: readonly ChatSendRestore[],
): boolean {
  const { address, refusedHead } = batch;
  const take = messages
    .map((message) => desktopTakes.get(message))
    .find((entry) => entry !== undefined);
  if (take?.pending) {
    const settled = resolvePendingEdit(take, take.pending, batch.source);
    if (settled !== "waiting") return settled;
  }
  const claim: ChatDraftRestoreClaim | null = take
    ? {
        ...take.scope,
        kind: "refused-send",
        id: UNSENT_EDIT_PREFIX + take.transferId,
      }
    : null;
  let extras: ClaimedDraftExtras | null = null;
  const write = (): void => {
    const drafts = useComposerDraftStore.getState();
    const { content } = readComposerDraftSnapshot(address);
    drafts.replaceDraft(
      address,
      waitingContent(messages, content, refusedHead),
      null,
    );
    drafts.restoreBrowserAnnotations(
      address,
      messages.flatMap((message) => message.browserAnnotations),
    );
    mergeWaitingDraftDeliveries(
      address,
      messages.flatMap((message) => desktopTakes.get(message)?.owed ?? []),
    );
    const { browserAnnotations, returnedDraftDeliveries } =
      readComposerDraftSnapshot(address);
    extras = { browserAnnotations, returnedDraftDeliveries };
  };
  // Main saves the claim with the merged row. Ask once more under that
  // same claim if the answer was lost before leaving Edit dispatchable.
  let result = restoreComposerDraft(address, write, claim);
  if (result === "refused" && claim !== null)
    result = restoreComposerDraft(address, write, claim);
  if (!claim || !take) return result === "restored";
  if (result === "restored") {
    acknowledgeDesktopDraftRestore(claim);
    return true;
  }
  // Even two unavailable answers can follow a durable write. Only main's
  // proof of the original open take may leave this prompt dispatchable.
  const pending = {
    claim,
    extras: result === "claimed" ? null : extras,
    saved: result !== "refused",
  };
  take.pending = pending;
  if (pending.saved) persistClaimedCanvas(claim, pending.extras);
  return resolvePendingEdit(take, pending, batch.source) === true;
}

function resolvePendingEdit(
  take: DesktopTake,
  pending: PendingEdit,
  source: DraftReturn["source"],
): boolean | "waiting" {
  const { claim, extras } = pending;
  pending.projection = useComposerDraftProjection.getState().revision;
  pending.retirement = useLandingDraftRetirements.getState().revision;
  const result = projectClaimedComposerDraft(claim, extras);
  if (!pending.saved && result === "waiting") {
    delete take.pending;
    return "waiting";
  }
  if (
    !pending.saved &&
    (result === "shown" || result === "saved" || result === "taken")
  ) {
    pending.saved = true;
    if (result === "saved") persistClaimedCanvas(claim, extras);
  }
  // A closing window needs proof of custody, not a successful read. Finish
  // every take in that batch before the window's subscriptions disappear.
  return (
    result === "shown" ||
    result === "taken" ||
    (pending.saved && source === "close")
  );
}

/** Edit leaves the waiting row in place if its box cannot take it now. */
export function editReconnectDraft(
  address: ChatDraftAddress & { readonly hostId: string },
  send: ParkedEvictedSend,
  stillWaiting: () => boolean,
): boolean | Promise<boolean> {
  const { row, session } = send;
  const { sender } = row;
  if (sender.type !== "user" || currentDraftOwner() !== sender.userId)
    return false;
  if (session && !desktopLandingSends()) {
    // The browser has no main-process take. Move the waiting row into
    // durable Edit custody before releasing it from the reconnect queue.
    const message = {
      ...address,
      userId: sender.userId,
      messageId: row.messageId,
      content: row.content,
      restoreContent: send.input.restore.content,
      browserAnnotations: send.input.restore.browserAnnotations,
      sender,
      settings: row.settings,
      accountContext: row.accountContext,
      sentFromHostId: address.hostId,
      deliveryPolicy: send.input.deliveryPolicy,
      worktreeIntent: row.restoreWorktreeIntent,
      sentAt: row.timestamp,
      reason: null,
    };
    let committed = false;
    return (
      session
        .getState()
        .recoverUnsentMessage(row.messageId, {
          kind: "edit",
          waiting: { message, current: stillWaiting },
          prepareRestore: () =>
            !stillWaiting()
              ? null
              : async (claim, current) => {
                  await restoreBrowserComposerDraft(
                    address,
                    (content) =>
                      waitingContent([send.input.restore], content, null),
                    claim,
                    {
                      current: () => stillWaiting() && current(),
                      unsent: message,
                      onCommitted: () => {
                        committed = true;
                      },
                    },
                  );
                  return committed;
                },
        })
        // A receipt survives a lost publication or a failed row deletion.
        // A provisional marker alone cannot release the next waiting send.
        .then(
          () => committed,
          () => committed,
        )
    );
  }
  return restoreWaiting({
    source: "edit",
    owner: sender.userId,
    address,
    messages: [send.input.restore],
    refusedHead: null,
    uncertain: null,
  });
}

/**
 * The tile can disappear before its owner signs in again. Keep only the
 * draft material and its image roots, with no way to dispatch the sends.
 * Desktop may refuse until its draft and delivery projections catch up.
 */
function returnToOwner(batch: DraftReturn, holders: readonly string[]): void {
  const stops: Array<() => void> = [];
  let writing = false;
  function finish(): void {
    for (const stop of stops.splice(0)) stop();
    for (const message of batch.messages) finishReconnectDraft(message);
    for (const holder of holders) releaseComposerContentImageRoots(holder);
  }
  function retry(): void {
    if (writing || stops.length === 0) return;
    writing = true;
    try {
      if (restoreWaiting(batch)) finish();
    } finally {
      writing = false;
    }
  }
  if (restoreWaiting(batch)) {
    finish();
    return;
  }
  stops.push(
    useAuthStore.subscribe(retry),
    useComposerDraftProjection.subscribe(retry),
    useLandingSendStamps.subscribe(retry),
    useLandingDraftRetirements.subscribe(retry),
    subscribeDraftsClear(finish),
  );
}

export function returnReconnectDrafts(
  address: ChatDraftAddress,
  sends: readonly ParkedEvictedSend[],
  refused: ParkedEvictedSend | null,
  uncertain: ParkedEvictedSend | null,
): void {
  // A saved Edit already has a durable recovery source. Exclude it so
  // the other waiting messages get their own handback on close.
  const returning = sends.filter((send) => {
    const pending = desktopTakes.get(send.input.restore)?.pending;
    // Resolve each earlier Edit separately. A saved slot may still be
    // missing here and must be the base for the remaining handback.
    if (pending) {
      returnToOwner(
        {
          source: "close",
          owner: pending.claim.accountId,
          address,
          messages: [send.input.restore],
          refusedHead: null,
          uncertain: null,
        },
        [imageRootsHolder(send)],
      );
      return false;
    }
    if (!hasSavedEdit(send.row.messageId)) return true;
    releaseComposerContentImageRoots(imageRootsHolder(send));
    return false;
  });
  const byOwner = Map.groupBy(returning, ({ row }) =>
    row.sender.type === "user" ? row.sender.userId : null,
  );
  for (const [owner, rows] of byOwner) {
    const holders = rows.map(imageRootsHolder);
    if (owner === null) {
      for (const holder of holders) releaseComposerContentImageRoots(holder);
      continue;
    }
    returnToOwner(
      {
        source: "close",
        owner,
        address,
        uncertain:
          uncertain?.session !== undefined && rows[0] === uncertain
            ? {
                session: uncertain.session,
                messageId: uncertain.row.messageId,
                hadOffer: readUnsentMessage(uncertain.row.messageId) !== null,
              }
            : null,
        messages: rows.map((send) => send.input.restore),
        refusedHead:
          refused?.row.sender.type === "user" &&
          refused.row.sender.userId === owner
            ? refused.input.restore.content
            : null,
      },
      holders,
    );
  }
}
