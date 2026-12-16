import { defineRpcContract } from "@traycer/protocol/framework/index";
import {
  hostFactoryMetricsCustomRequestSchema,
  hostFactoryMetricsCustomResponseSchema,
  hostFactoryMetricsPublishRequestSchema,
  hostFactoryMetricsPublishResponseSchema,
} from "@traycer/protocol/host/factory-dashboard/custom-metrics";
import {
  factoryDashboardConfigSchema,
  hostFactoryDashboardGetRequestSchema,
  hostFactoryDashboardResetRequestSchema,
  hostFactoryDashboardResetResponseSchema,
} from "@traycer/protocol/host/factory-dashboard/dashboard-config";
import {
  hostFactoryMetricsRequestSchema,
  hostFactoryMetricsResponseSchema,
} from "@traycer/protocol/host/factory-dashboard/schemas";
import {
  hostWorkItemsAttentionRequestSchema,
  hostWorkItemsAttentionResponseSchema,
  hostWorkItemsListRequestSchema,
  hostWorkItemsListResponseSchema,
  hostWorkItemsReadRequestSchema,
  hostWorkItemsReadResponseSchema,
} from "@traycer/protocol/host/factory-dashboard/work-items";

/**
 * The Task and Factory dashboard. Optional methods, registered with
 * `degrade: { kind: "unsupported" }` like `host.usage.sandboxSummary`: a host
 * that predates them lacks them, and the client hides the dashboard's work
 * widgets rather than failing the session. Usage widgets keep reading
 * `host.usage.summary`.
 */

/** Work and message counts for one epic, aggregated per widget query. */
export const hostFactoryMetricsV10 = defineRpcContract({
  method: "host.factory.metrics",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostFactoryMetricsRequestSchema,
  responseSchema: hostFactoryMetricsResponseSchema,
});

/** Record a Task's custom metric observations (CLI, Monitor scripts). */
export const hostFactoryMetricsPublishV10 = defineRpcContract({
  method: "host.factory.metrics.publish",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostFactoryMetricsPublishRequestSchema,
  responseSchema: hostFactoryMetricsPublishResponseSchema,
});

/** One custom metric widget's series. */
export const hostFactoryMetricsCustomV10 = defineRpcContract({
  method: "host.factory.metrics.custom",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostFactoryMetricsCustomRequestSchema,
  responseSchema: hostFactoryMetricsCustomResponseSchema,
});

export const hostFactoryDashboardGetV10 = defineRpcContract({
  method: "host.factory.dashboard.get",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostFactoryDashboardGetRequestSchema,
  responseSchema: factoryDashboardConfigSchema,
});

export const hostFactoryDashboardResetV10 = defineRpcContract({
  method: "host.factory.dashboard.reset",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostFactoryDashboardResetRequestSchema,
  responseSchema: hostFactoryDashboardResetResponseSchema,
});

export const hostWorkItemsListV10 = defineRpcContract({
  method: "host.work.items.list",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostWorkItemsListRequestSchema,
  responseSchema: hostWorkItemsListResponseSchema,
});

/** The current Task's items that need someone, with exact counts. */
export const hostWorkItemsAttentionV10 = defineRpcContract({
  method: "host.work.items.attention",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostWorkItemsAttentionRequestSchema,
  responseSchema: hostWorkItemsAttentionResponseSchema,
});

/** One item of the current Task with its history. */
export const hostWorkItemsReadV10 = defineRpcContract({
  method: "host.work.items.read",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostWorkItemsReadRequestSchema,
  responseSchema: hostWorkItemsReadResponseSchema,
});
