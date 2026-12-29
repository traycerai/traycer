import { memo, useCallback, useRef, type ReactNode } from "react";
import {
  NotificationChatMark,
  NotificationMarkDot,
} from "@/components/notifications/notification-chat-mark";
import { notificationChatOf } from "@/components/notifications/notification-chat";
import { NotificationRowControlButton } from "@/components/notifications/notification-row";
import { StatusGlyph } from "@/components/notifications/status-glyph";
import {
  APPROVAL_TONE,
  INTERVIEW_TONE,
  type IndicatorTone,
} from "@/components/notifications/notification-indicator-tones";
import { useHeadingFocusOnRemoval } from "@/components/notifications/use-heading-focus-on-removal";
import { useRelativeTimestamp } from "@/lib/relative-time";
import type { MergedNotificationRow } from "@/stores/notifications/merged-notifications";
import type {
  NeedsYouItem as NeedsYouItemData,
  FiledNeedsYouReason,
} from "@/stores/notifications/needs-you-items";

const REASON_TONE: Readonly<Record<FiledNeedsYouReason, IndicatorTone>> = {
  approval: APPROVAL_TONE,
  reply: INTERVIEW_TONE,
  // A secret request lights the same pending-approval glyph as a command.
  secret: APPROVAL_TONE,
  credits: APPROVAL_TONE,
  sign_in: APPROVAL_TONE,
  access_ended: APPROVAL_TONE,
};

/**
 * One prompt waiting on the person: the ask, "task · agent" and the
 * time. The row opens the chat on its pending card through the
 * notification's own activation; replying and approving happen there. Its
 * tick, a sibling of the row, dismisses it. Shared
 * by the notification center's Needs you group and the Activity view's Needs
 * you block.
 */
export const NeedsYouItem = memo(function NeedsYouItem(props: {
  readonly item: NeedsYouItemData;
  readonly onActivate: (row: MergedNotificationRow) => void;
  /** Removes the row's requests from the feed; `null` draws no tick. */
  readonly onDismiss: ((item: NeedsYouItemData) => void) | null;
  readonly index?: number;
  readonly measure?: (element: HTMLButtonElement | null) => void;
}): ReactNode {
  const { item, measure } = props;
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  useHeadingFocusOnRemoval(buttonRef);
  const bind = useCallback(
    (element: HTMLButtonElement | null) => {
      buttonRef.current = element;
      measure?.(element);
    },
    [measure],
  );
  const time = useRelativeTimestamp(item.createdAt);
  const context =
    item.agentTitle === null
      ? item.taskTitle
      : `${item.taskTitle} · ${item.agentTitle}`;
  const { onDismiss } = props;
  return (
    <div className="relative">
      <button
        ref={bind}
        type="button"
        data-index={props.index}
        data-testid="needs-you-item"
        data-notification-id={item.row.feedId}
        data-needs-you-reason={item.reason}
        onClick={() => props.onActivate(item.row)}
        className="flex w-full min-w-0 items-start gap-2.5 rounded-lg px-2.5 py-2 text-left outline-none hover:bg-foreground/5 focus-visible:bg-foreground/5 focus-visible:ring-1 focus-visible:ring-ring/50 focus-visible:ring-inset active:press-scrim"
      >
        <span className="mt-0.5 flex shrink-0">
          <NotificationChatMark
            chat={notificationChatOf(
              item.row.payload,
              item.row.chatSender ?? null,
            )}
            className="size-4"
            badge={<NotificationMarkDot tone="needs-you" />}
            fallback={
              <StatusGlyph
                status={REASON_TONE[item.reason]}
                className="size-4"
                testId={undefined}
                label={null}
              />
            }
          />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-ui-sm font-medium text-foreground">
            {item.ask}
          </span>
          <span className="truncate text-ui-xs text-muted-foreground">
            {context}
          </span>
        </span>
        <span className="shrink-0 pt-0.5 text-ui-xs text-muted-foreground tabular-nums">
          {time}
        </span>
      </button>
      {onDismiss === null ? null : (
        <span className="absolute right-2.5 bottom-1.5 flex">
          <NotificationRowControlButton
            label="Dismiss"
            testId="needs-you-dismiss"
            onClick={() => onDismiss(item)}
            isPending={false}
          />
        </span>
      )}
    </div>
  );
});
