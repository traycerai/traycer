import type { ReactNode } from "react";
import {
  NotificationChatMark,
  NotificationMarkBadge,
} from "@/components/notifications/notification-chat-mark";
import { notificationChatOf } from "@/components/notifications/notification-chat";
import { StatusGlyph } from "@/components/notifications/status-glyph";
import {
  APPROVAL_TONE,
  INTERVIEW_TONE,
  type IndicatorTone,
} from "@/components/notifications/notification-indicator-tones";
import { SecretGrantRequestNotificationControls } from "@/components/notifications/secret-grant-request-notification-controls";
import { useRemoteSessionPollReadiness } from "@/hooks/agent/use-host-reachability";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useSecretGrantRequestCardOrigin } from "@/hooks/notifications/use-secret-grant-request-card-origin";
import { secretGrantOriginRefusal } from "@/lib/notifications/secret-grant-origin-refusal";
import { useRelativeTimestamp } from "@/lib/relative-time";
import type { SecretsNotificationDetail } from "@/lib/notifications/secrets-notification-detail";
import type { MergedNotificationRow } from "@/stores/notifications/merged-notifications";
import type {
  NeedsYouItem as NeedsYouItemData,
  NeedsYouReason,
} from "@/stores/notifications/needs-you-items";

const REASON_TONE: Readonly<Record<NeedsYouReason, IndicatorTone>> = {
  approval: APPROVAL_TONE,
  reply: INTERVIEW_TONE,
  // A grant request lights the same pending-approval glyph as a command.
  secret: APPROVAL_TONE,
};

/**
 * One prompt waiting on the person: the ask, "task · agent" and the
 * time. The whole row opens the chat on its pending card through the
 * notification's own activation; replying and approving happen there. Shared
 * by the Notifications drawer's Needs you group and the Activity view's Needs you block.
 */
function isSecretGrantNeedsYouItem(item: NeedsYouItemData): boolean {
  if (item.reason !== "secret") return false;
  return (item.row.secrets ?? null) !== null;
}

export function NeedsYouItem(props: {
  readonly item: NeedsYouItemData;
  readonly onActivate: (row: MergedNotificationRow) => void;
}): ReactNode {
  const { item } = props;
  const time = useRelativeTimestamp(item.createdAt);
  if (isSecretGrantNeedsYouItem(item)) {
    return (
      <NeedsYouSecretGrantItem item={item} onActivate={props.onActivate} />
    );
  }
  const context =
    item.agentTitle === null
      ? item.taskTitle
      : `${item.taskTitle} · ${item.agentTitle}`;
  return (
    <button
      type="button"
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
          badge={
            <NotificationMarkBadge>
              <StatusGlyph
                status={REASON_TONE[item.reason]}
                className="size-2.5"
                testId={undefined}
                label={null}
              />
            </NotificationMarkBadge>
          }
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
  );
}

function NeedsYouSecretGrantItem(props: {
  readonly item: NeedsYouItemData;
  readonly onActivate: (row: MergedNotificationRow) => void;
}): ReactNode {
  const { item } = props;
  const detail = item.row.secrets ?? null;
  if (detail === null) {
    return null;
  }
  return (
    <NeedsYouSecretGrantCard
      item={item}
      detail={detail}
      onActivate={props.onActivate}
    />
  );
}

function NeedsYouSecretGrantCard(props: {
  readonly item: NeedsYouItemData;
  readonly detail: SecretsNotificationDetail;
  readonly onActivate: (row: MergedNotificationRow) => void;
}): ReactNode {
  const row = props.item.row;
  const originHostId = row.originHostId ?? "";
  const originHost = useHostDirectoryEntry(originHostId);
  const originHasReadySession = useRemoteSessionPollReadiness(originHostId);
  const originUnavailability = secretGrantOriginRefusal({
    row,
    originEntry: originHost,
    hasReadySession: originHasReadySession,
  });
  const origin = useSecretGrantRequestCardOrigin({
    row,
    grantDetail: props.detail,
    originUnavailability,
    onActivate: props.onActivate,
  });
  return (
    <div
      data-testid="needs-you-item"
      data-notification-id={props.item.row.feedId}
      data-needs-you-reason="secret"
      className="flex w-full min-w-0 rounded-lg px-2.5 py-2"
    >
      <SecretGrantRequestNotificationControls
        detail={props.detail}
        resolved={props.item.row.resolvedAt !== null}
        createdAt={props.item.createdAt}
        origin={origin}
      />
    </div>
  );
}
