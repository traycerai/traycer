import { supportsExclusiveDraftWrites } from "@/lib/persist/account-storage-lock";
import {
  readDraftOwnerLifetimeSnapshot,
  subscribeDraftOwnerLifetime,
  draftOwnerLifetimeCurrent,
} from "@/lib/persist/draft-owner";
import { useEffect, useSyncExternalStore } from "react";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  useDraftRestoreRetryRevision,
  type ChatRestoreDraftTarget,
} from "@/hooks/chats/use-chat-restore-draft-target";
import {
  queueEditOpenForChat,
  useWorktreeIntentStagingStore,
} from "@/stores/worktree/worktree-intent-staging-store";
import {
  consumeWithdrawnOpening,
  taskFollowUpBlocks,
  freezeWithdrawnOpening,
  refreshInitialHandoff,
  sameWithdrawnOpening,
  selectInitialChatHandoff,
  selectUnsettledFollowUps,
  useInitialChatHandoffStore,
  type InitialChatHandoff,
  type InitialChatHandoffScope,
} from "@/stores/epics/initial-chat-handoff-store";
import { desktopLandingSends } from "@/lib/persist/landing-sends-port";
import { desktopUndeliveredSends } from "@/lib/persist/undelivered-sends-port";
import {
  messageDeliveryIsFrom,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import {
  readComposerDraftSnapshot,
  restoreBrowserComposerDraft,
  restoreComposerDraft,
  useComposerDraftStore,
  type ComposerDraftRestore,
} from "@/stores/composer/composer-draft-store";
import { contentIsSubmittable } from "@/lib/composer/composer-content";
import { containsPendingInlineImageNode } from "@/lib/composer/image-atoms";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { appendBlocks } from "@/components/chat/quote/append-quote-to-draft";

/**
 * Puts a withdrawn opening prompt back in its composer - the one restorer for
 * that message on a host that publishes a delivery view
 * (`chat.subscribe@1.15`).
 *
 * An opening prompt is either sent or back in the composer. The host withdraws
 * one it never started (worktree setup, preparation, a failed start, Stop) and
 * hands its text back through the view's `restore`. Every local copy of that
 * message stands aside for it: the store drops them in the same update that
 * seats the withdrawal, and refuses to restore the message by id while the
 * view names it, so this is the only way the prompt comes back.
 *
 * WHEN is `peekMessageDeliveryRestoration`'s answer, once per message per
 * session: the chat's owner, a restore to take, and either a withdrawal this
 * session watched happen (the view named the message while it was pending or
 * preparing) or one no composer has claimed yet - so reopening a chat never
 * pushes an old prompt into a composer the user has moved on from. The tile
 * adds its own gates: an open stream it can act on, which is also what lets
 * the acknowledgement go out at once, and a composer that can take the prompt
 * now (`draftTarget`), asked before the read so a composer still opening
 * leaves the prompt untouched.
 *
 * MERGED, NEVER OVERWRITTEN. A composer holding a draft keeps it: the restored
 * prompt goes first and the draft follows, in one document. The withdrawal can
 * land while the user is already typing their next message, and neither text
 * is ours to drop. On the desktop main admits the merge only over the slot it
 * was made from, so a sibling window's typing since is merged in as well
 * (`restoreComposerDraft`), and the message is claimed with the saved row:
 * two windows watching the withdrawal put it back once.
 *
 * SETTLED ONCE LANDED. Nothing is consumed before the restore lands: the
 * message is marked handled and its notice said only then
 * (`settleMessageDeliveryRestoration`). A restore main refused leaves the
 * prompt claimable, asked again when main's projection moves
 * ({@link useDraftRestoreRetryRevision}). `messageDeliveryRestored` tells the
 * host a composer holds the prompt (`restoreClaimed`), and goes out from the
 * window that restored it, or from any window that finds main saved the
 * restore and was never told the host heard (`unacknowledged`): main keeps
 * the row until then, across its own restart. An acknowledgement that cannot
 * go out stays owed in the store, and on this device across a reload, and is
 * sent when the session can.
 */
interface ChatMessageDeliveryRestoreDriverOptions {
  readonly handle: ChatSessionStoreHandle;
  readonly draftTarget: ChatRestoreDraftTarget;
  readonly profileUserId: string | null;
  readonly waitingForFollowUps: boolean;
}

// The persisted key omits the host. An incomplete identity cannot prove
// that the withdrawal belongs to a different message.
function identifiedHandoff(
  row: InitialChatHandoff,
  scope: InitialChatHandoffScope,
): boolean {
  return (
    row.userId === scope.userId &&
    row.hostId === scope.hostId &&
    row.epicId === scope.epicId &&
    Boolean(row.chatId) &&
    typeof row.messageId === "string" &&
    row.messageId.length > 0
  );
}

// A desktop window may install `undeliveredSends` without `landingSends`; either
// bridge puts delivery restoration on the desktop synchronous path rather than
// the browser localStorage journal.
function isDesktopRestore(): boolean {
  return desktopLandingSends() || desktopUndeliveredSends();
}

function consumeSettledOpeningHandoff(input: {
  readonly ordinary: boolean;
  readonly scope: InitialChatHandoffScope;
  readonly hostId: string;
  readonly chatId: string;
  readonly messageId: string;
  readonly frozen: InitialChatHandoff | null | undefined;
}): boolean {
  if (input.ordinary) return true;
  const row = refreshInitialHandoff(input.scope, true);
  if (row === undefined) return false;
  if (
    !row?.opening ||
    row.chatId !== input.chatId ||
    row.messageId !== input.messageId
  ) {
    return true;
  }
  // A repeated claim skips merge. Only a queue frozen before the
  // original claim belongs to it.
  if (
    row.hostId !== input.hostId ||
    !row.opening.withdrawn ||
    input.frozen === null ||
    (input.frozen && !sameWithdrawnOpening(row, input.frozen))
  ) {
    return false;
  }
  return consumeWithdrawnOpening(row);
}

// A receipt replay skips the merge. Re-read the durable handoff at every
// admission and settlement check, including inside the document queue.
function ordinaryWithdrawal(
  scope: InitialChatHandoffScope,
  chatId: string,
  messageId: string,
): boolean {
  const held = selectInitialChatHandoff(
    useInitialChatHandoffStore.getState(),
    scope,
  );
  if (held?.opening && held.messageId === messageId) return false;
  const row = refreshInitialHandoff(scope, false);
  if (row === null) return true;
  if (row === undefined || !identifiedHandoff(row, scope)) return false;
  if (row.messageId !== messageId) return true;
  return (
    row.chatId === chatId &&
    row.opening === undefined &&
    selectUnsettledFollowUps(useInitialChatHandoffStore.getState(), row)
      .length === 0
  );
}

export function useChatMessageDeliveryRestoreDriver(
  options: ChatMessageDeliveryRestoreDriverOptions,
): void {
  const { handle, draftTarget, profileUserId, waitingForFollowUps } = options;
  const { canAct, connectionStatus, messageDelivery } = useStore(
    handle.store,
    useShallow((state) => ({
      canAct:
        state.access?.canAct === true &&
        state.accessVerdictEpoch === state.connectionEpoch,
      connectionStatus: state.connectionStatus,
      messageDelivery: state.messageDelivery,
    })),
  );
  const replaceDraft = useComposerDraftStore((state) => state.replaceDraft);
  const pendingInlineImage = useComposerDraftStore((state) => {
    if (messageDelivery?.state.phase !== "withdrawn") return false;
    const row =
      state.drafts[
        chatDraftKey({ epicId: handle.epicId, chatId: handle.chatId })
      ];
    return row !== undefined && containsPendingInlineImageNode(row.content);
  });
  const lifetime = useSyncExternalStore(
    subscribeDraftOwnerLifetime,
    readDraftOwnerLifetimeSnapshot,
    readDraftOwnerLifetimeSnapshot,
  );
  const retryRevision = useDraftRestoreRetryRevision();
  // Closing the last editor changes staging without a delivery frame.
  const editing = useWorktreeIntentStagingStore(() => {
    if (messageDelivery?.state.phase !== "withdrawn") return false;
    const claim = handle.store
      .getState()
      .draftRestoreClaim("message-delivery", messageDelivery.messageId);
    return (
      claim !== null &&
      queueEditOpenForChat(claim.hostId, claim.epicId, claim.chatId)
    );
  });

  const waiting = editing || waitingForFollowUps;
  useEffect(() => {
    if (waiting || messageDelivery?.state.phase !== "withdrawn") return;
    if (connectionStatus !== "open" || !canAct || profileUserId === null) {
      return;
    }
    const address = draftTarget.resolve();
    if (address === null) return;
    const store = handle.store.getState();
    const restoration = store.peekMessageDeliveryRestoration();
    if (restoration === null) return;
    const claim = store.draftRestoreClaim(
      "message-delivery",
      restoration.messageId,
    );
    if (claim === null || claim.accountId !== profileUserId) return;
    const { hostId, epicId, chatId } = claim;
    const scope = { hostId, epicId, userId: profileUserId };
    const { messageId, revision } = restoration;
    const desktop = isDesktopRestore();
    const ordinary = !desktop && !supportsExclusiveDraftWrites();
    const ownsDraft = (): boolean =>
      desktop ||
      ((ordinary || supportsExclusiveDraftWrites()) &&
        lifetime?.owner === claim.accountId &&
        draftOwnerLifetimeCurrent(lifetime));
    if (!ownsDraft()) return;
    let active = true;
    const currentDelivery = (): boolean => {
      const live = handle.store.getState();
      const target = draftTarget.resolve();
      const delivery = live.messageDelivery;
      return (
        active &&
        ownsDraft() &&
        target?.epicId === epicId &&
        target.chatId === chatId &&
        !queueEditOpenForChat(hostId, epicId, chatId) &&
        live.connectionStatus === "open" &&
        live.accessVerdictEpoch === live.connectionEpoch &&
        live.access?.canAct === true &&
        messageDeliveryIsFrom(live, profileUserId) &&
        delivery?.messageId === messageId &&
        delivery.revision === revision &&
        delivery.state.phase === "withdrawn"
      );
    };
    const current = (): boolean => {
      if (!currentDelivery()) return false;
      if (!ordinary) return true;
      return ordinaryWithdrawal(scope, chatId, messageId) && ownsDraft();
    };
    let frozen: InitialChatHandoff | null | undefined;
    const merge = (draft: JsonContent): JsonContent | null => {
      if (ordinary) return mergedIntoDraft(restoration.content, draft);
      frozen = freezeWithdrawnOpening(scope, chatId, messageId);
      if (frozen === undefined) return null;
      const queued = frozen
        ? selectUnsettledFollowUps(
            useInitialChatHandoffStore.getState(),
            frozen,
          )
        : [];
      const prompt = queued?.length
        ? appendBlocks(restoration.content, taskFollowUpBlocks(queued))
        : restoration.content;
      return mergedIntoDraft(prompt, draft);
    };
    let recoveryRegistered = false;
    const onRecovery = (): void => {
      recoveryRegistered = true;
    };
    const settle = (result: ComposerDraftRestore): void => {
      if (result === "refused") {
        if (!desktop && recoveryRegistered && current()) {
          store.releaseMessageDeliveryRestoreHold(messageId);
        }
        return;
      }
      if (!current()) return;
      if (
        !consumeSettledOpeningHandoff({
          ordinary,
          scope,
          hostId,
          chatId,
          messageId,
          frozen,
        })
      ) {
        return;
      }
      store.settleMessageDeliveryRestoration(
        restoration,
        result === "restored",
      );
      if (result !== "claimed")
        store.messageDeliveryRestored({
          messageId,
          expectedRevision: revision,
        });
    };
    if (!desktop) {
      void restoreBrowserComposerDraft(
        address,
        merge,
        claim,
        ordinary
          ? { ordinaryDeliveryCurrent: current, onRecovery }
          : { current, onRecovery },
      ).then(settle);
      return () => {
        active = false;
      };
    }
    if (!current()) return;
    settle(
      restoreComposerDraft(
        address,
        () => {
          const draft = readComposerDraftSnapshot(address).content;
          const content = merge(draft);
          if (content === null) return false;
          replaceDraft(address, content, null);
          return true;
        },
        claim,
      ),
    );
  }, [
    canAct,
    connectionStatus,
    draftTarget,
    handle.chatId,
    handle.epicId,
    handle.store,
    lifetime,
    messageDelivery,
    pendingInlineImage,
    profileUserId,
    replaceDraft,
    retryRevision,
    waiting,
  ]);
}

/**
 * The composer's document once the restored prompt is back in it: the prompt
 * alone over an empty draft, and the prompt followed by the draft over one the
 * user had started. "Started" is {@link contentIsSubmittable}, so an
 * attachment-only draft is kept too - images cannot be retyped.
 */
export function mergedIntoDraft(
  restored: JsonContent,
  draft: JsonContent,
): JsonContent {
  if (!contentIsSubmittable(draft)) return restored;
  return appendBlocks(restored, draft.content ?? []);
}
