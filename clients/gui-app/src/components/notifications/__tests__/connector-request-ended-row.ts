import type { HostNotificationsCloudFeedRowV116 } from "@traycer/protocol/host/notifications/contracts";

export const ENDED_ENTRY_ID = "request-ended-1";

/** The cloud feed's notice that a GitHub request in `environmentId` ended. */
export function connectorRequestEndedRow(
  environmentId: string,
  teamName: string | null,
): HostNotificationsCloudFeedRowV116 {
  return {
    entryId: ENDED_ENTRY_ID,
    originHostId: "00000000-0000-0000-0000-000000000000",
    coalesceKey: `environment:${ENDED_ENTRY_ID}`,
    entry: {
      id: ENDED_ENTRY_ID,
      updatedAt: 1,
      readAt: null,
      kind: "connector.request.ended",
      sourceRef: null,
      severity: "done",
      outcome: "completed",
      epicId: null,
      chatId: null,
      payload: {
        kind: "connector_request_ended",
        environmentId,
        teamName,
        service: "github",
        accountName: "globex",
        outcome: "connected",
      },
    },
    presentation: { epicTitle: null, chatTitle: null },
  };
}
