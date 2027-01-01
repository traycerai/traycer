import { useCallback } from "react";
import type { ChatErrorNotice } from "@traycer/protocol/host/agent/gui/subscribe";
import { addWithFifoEviction } from "@/lib/bounded-set";
import { useActivePaneEffect } from "@/components/epic-tabs/pane-visibility-context";
import {
  MAX_DELIVERED_CLIENT_ACTION_IDS,
  type ChatSessionStoreHandle,
  type DeliveredNoticeTracker,
} from "@/stores/chats/chat-session-store";
import { showErrorNoticeToast } from "@/lib/toast/chat-error-notice-toast";
import { useTileChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind-context";
import {
  noticeCarriesOnlyCopy,
  noticeMustSurviveUnfocus,
} from "@/stores/chats/chat-queue-reconciler";

interface ChatTileErrorNoticeToastsProps {
  readonly handle: ChatSessionStoreHandle;
}

export function ChatTileErrorNoticeToasts(
  props: ChatTileErrorNoticeToastsProps,
) {
  const { handle } = props;
  const chatKind = useTileChatTitleKind();
  const syncErrorNotices = useCallback(() => {
    const tracker = handle.deliveredNotices;
    // Mount-time replay: `error` toasts that arrived while the toaster was
    // unmounted (tab swap), plus any notice CARRYING the only copy of the
    // user's text. `info` / `warning` otherwise stay mounted-window-only to
    // avoid replaying stale, non-actionable noise.
    // Unfocused panes unsubscribe. Replay notices carrying the last copy of
    // a draft regardless of severity, or reconnects could lose that text.
    handle.store.getState().errorNotices.forEach((notice) => {
      // Remember muted notices first. Each append rescans the ring without a
      // severity filter and would otherwise revive stale warnings.
      if (!rememberErrorNotice(notice, tracker)) return;
      if (notice.severity !== "error" && !noticeMustSurviveUnfocus(notice)) {
        return;
      }
      showErrorNoticeToast(
        notice,
        handle.lineBreakNotices.has(notice),
        chatKind,
      );
      markDelivered(handle, notice);
    });

    return handle.store.subscribe((state, previousState) => {
      if (state.errorNotices === previousState.errorNotices) return;
      state.errorNotices.forEach((notice) => {
        if (!rememberErrorNotice(notice, tracker)) return;
        showErrorNoticeToast(
          notice,
          handle.lineBreakNotices.has(notice),
          chatKind,
        );
        markDelivered(handle, notice);
      });
    });
  }, [handle, chatKind]);
  useActivePaneEffect(syncErrorNotices);

  return null;
}

/**
 * Tell the store THIS notice reached the screen, so its eviction protection
 * (`SEND_RESTORED`) or its parking hold (a last-copy notice) can lapse. The
 * store decides the axis from the notice; this layer records every notice it
 * shows rather than learning which codes are special.
 */
function markDelivered(
  handle: ChatSessionStoreHandle,
  notice: ChatErrorNotice,
): void {
  handle.store.getState().markNoticeDelivered(notice);
}

function rememberErrorNotice(
  notice: ChatErrorNotice,
  tracker: DeliveredNoticeTracker,
): boolean {
  if (notice.clientActionId !== null) {
    // A last-copy record is never evicted from the ring, so its delivery
    // state cannot be either: the FIFO tracker below would forget it after
    // 128 ordinary notices, and the next arrival re-traverses the ring and
    // fires the draft toast a second time. Same exemption, one layer up.
    if (noticeCarriesOnlyCopy(notice)) {
      if (tracker.retainedClientActionIds.has(notice.clientActionId)) {
        return false;
      }
      tracker.retainedClientActionIds.add(notice.clientActionId);
      return true;
    }
    // Keep one FIFO key per code and action. A muted ACTION_REJECTED
    // must not suppress SEND_RESTORED for the same action.
    const key = deliveryKey(notice);
    if (tracker.clientActionIds.has(key)) return false;
    addWithFifoEviction(
      tracker.clientActionIds,
      key,
      MAX_DELIVERED_CLIENT_ACTION_IDS,
    );
    return true;
  }
  if (tracker.notices.has(notice)) return false;
  tracker.notices.add(notice);
  return true;
}

/**
 * The component tracker's key. Deliberately NOT the store's key: the store's
 * `deliveredNoticeActionIds` answers "did any speaker for this action reach
 * the user", which is a question about the ACTION, so a bare id is right
 * there. This one answers "have I already shown THIS notice", which is a
 * question about the notice.
 */
function deliveryKey(notice: ChatErrorNotice): string {
  return `${notice.code}:${notice.clientActionId ?? ""}`;
}
