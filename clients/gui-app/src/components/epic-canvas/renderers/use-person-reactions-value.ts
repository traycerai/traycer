import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { toast } from "sonner";

import { dropHeldPersonReactions } from "@/components/courier/courier-held-reactions";
import {
  hostServesPersonReactions,
  useHostServesPersonReactions,
} from "@/components/courier/courier-reaction-gate";
import type { CourierReactionsValue } from "@/components/courier/courier-reactions-context";
import type { ChatActions } from "@/hooks/chats/use-chat-actions";
import type {
  ChatSessionState,
  ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ShownPayer } from "@/lib/traycer-accounts/shown-payer";
import { NO_FILES, sendableContent } from "@/lib/composer/message-files";
import {
  personReactionContent,
  type PersonReactionWrite,
} from "@traycer/protocol/host/courier/person-reaction";

/**
 * The reactions a chat shows, and the person's own way to add one.
 *
 * A hook of its own, not part of the chat tile's body, because of what a
 * callback keeps alive: every value captured in the scope it was made in. The
 * chat's settings are a new object on each snapshot, so this callback renews on
 * its own schedule. Made in the tile, it and the tile's send callbacks would
 * hold each other's earlier renders, each with that render's whole transcript,
 * for as long as the chat stays open.
 */
export function usePersonReactionsValue(input: {
  readonly store: ChatSessionStoreHandle["store"];
  readonly reactions: CourierReactionsValue["reactions"];
  readonly viewerUserId: string | null;
  /** The chat's own serving host. */
  readonly hostId: string;
  readonly settings: ChatRunSettings | null;
  readonly payer: ShownPayer;
  /** The right to write that a typed send needs. */
  readonly canSend: boolean;
  /**
   * Why the chat's sandbox or its agent can't run yet, as of the call, or
   * `null` once it can. A reaction is still offered then: the press says why
   * it was not sent.
   */
  readonly sendWaitsRefusal: () => string | null;
  readonly chatActions: Pick<ChatActions, "sendMessage" | "queueCancel">;
  readonly queue: ChatSessionState["queue"];
}): CourierReactionsValue {
  const {
    store,
    reactions,
    viewerUserId,
    hostId,
    settings,
    payer,
    canSend,
    sendWaitsRefusal,
    chatActions,
    queue,
  } = input;
  // A person's reaction to a bot's bubble: a send with the same right to write
  // as a typed one, whose content is the reaction (`personReactionContent`).
  // Nothing of the composer rides on it: no restore copy (a failed reaction
  // only takes its mark away, never fills the message box), no staged worktree
  // pick, no attachments, and the chat's own settings rather than the
  // composer's model pick. Never through the folder rebind a typed send may
  // carry. While a turn runs it waits for its next safe point, as a typed Enter
  // does.
  //
  // Only a host that handles reactions takes one: an older host would run the
  // reaction as a typed message. The host is read again at the send in case its
  // line moved since this render.
  const servesReactions = useHostServesPersonReactions(hostId);
  // Every bubble holds the callback, so what each snapshot renews is read at
  // the press.
  const latest = useRef({ settings, payer, chatActions });
  useLayoutEffect(() => {
    latest.current = { settings, payer, chatActions };
  }, [settings, payer, chatActions]);
  const sendReaction = useCallback(
    (reaction: PersonReactionWrite): void => {
      const press = latest.current;
      if (!canSend || viewerUserId === null || press.settings === null) return;
      if (!hostServesPersonReactions(hostId)) return;
      const waits =
        sendWaitsRefusal() ?? press.payer.accountRefusal(press.settings);
      if (waits !== null) {
        toast(waits);
        return;
      }
      const content = sendableContent(
        personReactionContent(reaction),
        NO_FILES,
      );
      if (content === null) return;
      const { activeTurn } = store.getState();
      press.chatActions.sendMessage({
        content,
        sender: { type: "user", userId: viewerUserId },
        settings: press.payer.onShownAccount(press.settings) ?? press.settings,
        attachments: [],
        deliveryPolicy: activeTurn === null ? "auto" : "after_safe_point",
        restore: null,
      });
    },
    [sendWaitsRefusal, canSend, hostId, store, viewerUserId],
  );
  // A reaction is never held: one of the viewer's the host parks in a paused
  // queue (a Stop parks the person's queued prompts) is dropped, and its mark
  // goes with it (`dropHeldPersonReactions`: once per item on each
  // connection). Read from the store at the effect, so a cancel already sent
  // is seen; the rendered queue only triggers it.
  const heldReactionCancels = useRef(new Map<string, number>());
  useEffect(() => {
    if (viewerUserId === null) return;
    dropHeldPersonReactions(
      store.getState(),
      viewerUserId,
      heldReactionCancels.current,
      chatActions.queueCancel,
    );
  }, [chatActions, queue, store, viewerUserId]);
  // Offered only where a press can send: the right to write on an open stream
  // with a profile, a host that handles reactions, and the chat's settings
  // already loaded.
  const canReact = canSend && servesReactions && settings !== null;
  return useMemo(
    () => ({
      reactions,
      viewerUserId,
      react: canReact ? sendReaction : null,
    }),
    [canReact, reactions, sendReaction, viewerUserId],
  );
}
