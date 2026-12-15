import { useCallback, useMemo } from "react";
import { useNavigate } from "@tanstack/react-router";
import type { HostUnavailability } from "@traycer-clients/shared/host-client/remote-fetcher";
import { routeNotificationForHost } from "@/lib/notifications/payload";
import { verifiedSecretGrantRequestEpicId } from "@/lib/notifications/secret-grant-request-navigation";
import type { SecretsNotificationDetail } from "@/lib/notifications/secrets-notification-detail";
import type { SecretGrantRequestCardOrigin } from "@/lib/sandboxes/secret-request-view-model";
import type { MergedNotificationRow } from "@/stores/notifications/merged-notifications";
import { secretGrantRequestOriginTitles } from "@/stores/notifications/needs-you-items";
import { readEffectiveHostIdSnapshot } from "@/stores/host/selection-authority-store";

type GrantRequestDetail = Extract<
  SecretsNotificationDetail,
  { kind: "grant-request" }
>;

export function useSecretGrantRequestCardOrigin(input: {
  readonly row: MergedNotificationRow;
  readonly grantDetail: GrantRequestDetail;
  readonly originUnavailability: HostUnavailability | null;
  readonly onActivate: (row: MergedNotificationRow) => void;
}): SecretGrantRequestCardOrigin {
  const navigate = useNavigate();
  const { row, grantDetail, originUnavailability, onActivate } = input;
  const epicId = verifiedSecretGrantRequestEpicId(row);
  const originReachable = originUnavailability === null;

  const onOpenTask = useCallback(() => {
    if (epicId === null) {
      return;
    }
    routeNotificationForHost(
      navigate,
      { kind: "epic", epicId },
      row.createdAt,
      {
        originHostId: row.originHostId,
        effectiveHostId: readEffectiveHostIdSnapshot(),
      },
    );
  }, [navigate, epicId, row.createdAt, row.originHostId]);

  return useMemo(() => {
    const titles = secretGrantRequestOriginTitles({
      row,
      resolvedTaskTitle: grantDetail.taskTitle ?? null,
      resolvedAgentTitle: grantDetail.agentTitle ?? null,
    });
    const onOpenChat =
      row.resolvedAt === null && row.payload !== null && originReachable
        ? () => onActivate(row)
        : null;
    return {
      hostId: row.originHostId,
      agentTitle: grantDetail.agentTitle ?? null,
      taskTitle: titles.taskTitle ?? grantDetail.taskTitle ?? null,
      onOpenChat,
      onOpenTask: epicId !== null && originReachable ? onOpenTask : null,
    };
  }, [epicId, grantDetail, onActivate, onOpenTask, originReachable, row]);
}
