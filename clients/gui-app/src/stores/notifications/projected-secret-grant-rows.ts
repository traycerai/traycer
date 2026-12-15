import {
  gateSecretGrantRequestDetail,
  isTerminalSecretRequestDecision,
  secretGrantRequestDestination,
  type SecretsNotificationDetail,
} from "@/lib/notifications/secrets-notification-detail";
import {
  projectedSecretRequestFeedId,
  type ProjectedSecretGrantRequest,
  type SettledSecretGrantRequest,
} from "@/stores/notifications/secret-grant-requests-store";
import {
  categoryForNotificationSource,
  type NotificationCategory,
} from "@/lib/notifications/notification-category";
import type { MergedNotificationRow } from "@/stores/notifications/merged-notifications";
import type { HostNotificationSeverity } from "@traycer/protocol/host/notifications/contracts";

const PROJECTED_SOURCE = "global" as const;

function projectedBody(detail: SecretsNotificationDetail): string {
  const sandbox = detail.sandboxName ?? "A sandbox";
  const destination = secretGrantRequestDestination(detail);
  const destinationSuffix = destination === null ? "" : ` for ${destination}`;
  if (
    detail.decision !== null &&
    isTerminalSecretRequestDecision(detail.decision)
  ) {
    return `${sandbox}${destinationSuffix} • Request closed`;
  }
  return `${sandbox}${destinationSuffix} • Waiting for your decision`;
}

function baseProjectedRow(
  item: ProjectedSecretGrantRequest,
  input: {
    readonly readAt: number | null;
    readonly resolvedAt: number | null;
  },
): MergedNotificationRow {
  const detail = item.detail;
  const category: NotificationCategory =
    categoryForNotificationSource(PROJECTED_SOURCE);
  const severity: HostNotificationSeverity =
    input.resolvedAt === null ? "needs_action" : "info";
  return {
    feedId: item.feedId,
    source: PROJECTED_SOURCE,
    sourceId: item.feedId,
    createdAt: item.createdAt,
    readAt: input.readAt,
    title: "Secret requested",
    body: projectedBody(detail),
    payload: null,
    secrets: detail,
    hostKind: "secret.grant.requested",
    appLocalKind: null,
    globalEntry: null,
    severity,
    outcome: null,
    resolvedAt: input.resolvedAt,
    sourceRef: detail.requestId,
    originHostId: detail.hostId ?? null,
    category,
    filedChatTitle: detail.agentTitle ?? null,
  };
}

export function mergedRowFromProjectedSecretGrantRequest(
  item: ProjectedSecretGrantRequest,
  input: {
    readonly readAt: number | null;
    readonly resolvedAt: number | null;
  },
): MergedNotificationRow {
  return baseProjectedRow(item, input);
}

export function mergedRowFromSettledProjectedSecretGrantRequest(
  entry: SettledSecretGrantRequest,
): MergedNotificationRow | null {
  const projected = entry.projected;
  if (projected === null) return null;
  const mergedDetail: SecretsNotificationDetail = {
    ...projected.detail,
    decision: entry.status,
    decidedBy: entry.decidedBy,
    secretName: entry.secretName ?? projected.detail.secretName,
    ...(entry.resolutionKind === null
      ? {}
      : { resolutionKind: entry.resolutionKind }),
  };
  const gated = gateSecretGrantRequestDetail(mergedDetail, {
    signedIn: true,
    canReadReason: true,
    canReadOrigin: true,
  });
  return baseProjectedRow(
    { ...projected, detail: gated },
    { readAt: entry.settledAt, resolvedAt: entry.settledAt },
  );
}

export function parseProjectedSecretRequestFeedId(
  feedId: string,
): { readonly environmentId: string; readonly requestId: string } | null {
  const prefix = "secret-request:";
  if (!feedId.startsWith(prefix)) return null;
  const rest = feedId.slice(prefix.length);
  const split = rest.indexOf(":");
  if (split <= 0) return null;
  const environmentId = rest.slice(0, split);
  const requestId = rest.slice(split + 1);
  if (environmentId.length === 0 || requestId.length === 0) return null;
  return { environmentId, requestId };
}

export function isProjectedSecretRequestFeedId(feedId: string): boolean {
  return parseProjectedSecretRequestFeedId(feedId) !== null;
}

export function buildAttentionProjectedSecretGrantRows(
  pending: readonly ProjectedSecretGrantRequest[],
): readonly MergedNotificationRow[] {
  return pending.map((item) =>
    mergedRowFromProjectedSecretGrantRequest(item, {
      readAt: null,
      resolvedAt: null,
    }),
  );
}

export function buildRecentProjectedSecretGrantRows(
  settled: readonly SettledSecretGrantRequest[],
): readonly MergedNotificationRow[] {
  const rows: MergedNotificationRow[] = [];
  for (const entry of settled) {
    const row = mergedRowFromSettledProjectedSecretGrantRequest(entry);
    if (row !== null) rows.push(row);
  }
  return rows;
}

export function projectedSecretRequestFeedIdFor(
  environmentId: string,
  requestId: string,
): string {
  return projectedSecretRequestFeedId(environmentId, requestId);
}
