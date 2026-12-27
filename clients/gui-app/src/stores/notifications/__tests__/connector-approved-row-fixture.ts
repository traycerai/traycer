import type { HostNotificationsCloudFeedRowV116 } from "@traycer/protocol/host/notifications/contracts";

export const CONNECTOR_APPROVED_ROW: HostNotificationsCloudFeedRowV116 = {
  entryId: "connector-approved-1",
  originHostId: "00000000-0000-0000-0000-000000000000",
  coalesceKey: "connector.approved:env-1:sentry",
  entry: {
    id: "connector-approved-1",
    updatedAt: 20,
    readAt: null,
    kind: "connector.approved",
    sourceRef: null,
    severity: "done",
    outcome: "completed",
    epicId: null,
    chatId: null,
    payload: {
      kind: "connector_approved",
      environmentId: "env-1",
      catalogueId: "sentry",
      title: "A Sentry admin approved Acme",
      message: "Sentry",
    },
  },
  presentation: { epicTitle: null, chatTitle: null },
};
