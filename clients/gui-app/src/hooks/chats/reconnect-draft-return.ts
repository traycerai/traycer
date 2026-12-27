import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatDraftSendScope } from "@traycer-clients/shared/landing-send-operations";
import type { ChatComposerSubmitInput } from "@/components/chat/composer/chat-composer";
import { contentHasInput } from "@/lib/composer/composer-blocks";
import { releaseComposerContentImageRoots } from "@/lib/composer/composer-content-image-roots";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import { currentDraftOwner } from "@/lib/persist/draft-owner";
import {
  returnDesktopDraftTake,
  trackDesktopChatDraftSend,
  useLandingDraftRetirements,
  useLandingSendStamps,
} from "@/lib/persist/landing-sends-port";
import { subscribeDraftsClear } from "@/lib/persist/preference-storage";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { ChatSendRestore } from "@/stores/chats/chat-session-store";
import {
  readComposerDraftSnapshot,
  restoreComposerDraft,
  useComposerDraftProjection,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { sameJsonContent } from "@/stores/home/landing-draft-content";
import { dropUnsentMessages } from "@/stores/chats/unsent-message-store";
import { markUnconfirmedDraft } from "./reconnect-draft-notice";
import type { ParkedEvictedSend } from "./use-evicted-chat-send";

// Keep main's recovery copy while the only other copy is a waiting row.
// Only the original restore object can settle this transfer.
const desktopTakes = new WeakMap<
  ChatSendRestore,
  { readonly scope: ChatDraftSendScope; readonly transferId: string }
>();

export function finishReconnectDraft(restore: ChatSendRestore): void {
  const take = desktopTakes.get(restore);
  if (take === undefined) return;
  desktopTakes.delete(restore);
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
  desktopTakes.set(waiting, { scope, transferId });
  return { ...input, restore: waiting };
}

export function imageRootsHolder(send: ParkedEvictedSend): string {
  return `evicted-send:${send.row.clientActionId}`;
}

interface DraftReturn {
  readonly owner: string;
  readonly address: ChatDraftAddress;
  readonly messages: readonly ChatSendRestore[];
  readonly refusedHead: JsonContent | null;
  readonly uncertainId: string | null;
}

function restoreWaiting(batch: DraftReturn): boolean {
  const { address, owner, messages, refusedHead } = batch;
  const auth = useAuthStore.getState();
  if (
    auth.status !== "signed-in" ||
    auth.profile?.userId !== owner ||
    currentDraftOwner() !== owner
  )
    return false;
  const result = restoreComposerDraft(
    address,
    () => {
      const drafts = useComposerDraftStore.getState();
      const { content } = readComposerDraftSnapshot(address);
      const docs = messages.map((message) => message.content);
      // The failed-send driver may already have put the refused head back.
      if (refusedHead !== null && sameJsonContent(content, refusedHead))
        docs.unshift(content);
      else if (contentHasInput(content)) docs.push(content);
      drafts.replaceDraft(
        address,
        {
          type: "doc",
          content: docs.flatMap((doc, index) => [
            ...(index === 0 ? [] : [{ type: "paragraph" }]),
            ...(doc.content ?? []),
          ]),
        },
        null,
      );
      drafts.restoreBrowserAnnotations(
        address,
        messages.flatMap((message) => message.browserAnnotations),
      );
    },
    null,
  );
  if (result === "restored" && batch.uncertainId !== null) {
    markUnconfirmedDraft(owner, address);
    dropUnsentMessages([batch.uncertainId]);
  }
  return result === "restored";
}

/** Edit leaves the waiting row in place if its box cannot take it now. */
export function editReconnectDraft(
  address: ChatDraftAddress,
  send: ParkedEvictedSend,
): boolean {
  const { sender } = send.row;
  return (
    sender.type === "user" &&
    restoreWaiting({
      owner: sender.userId,
      address,
      messages: [send.input.restore],
      refusedHead: null,
      uncertainId: null,
    })
  );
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
  const byOwner = Map.groupBy(sends, ({ row }) =>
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
        owner,
        address,
        uncertainId:
          uncertain !== null && rows.includes(uncertain)
            ? uncertain.row.messageId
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
