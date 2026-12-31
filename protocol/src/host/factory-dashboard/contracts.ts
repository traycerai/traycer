import {
  defineDowngradePath,
  defineRpcContract,
  defineUpgradePath,
  type DowngradeResult,
} from "@traycer/protocol/framework/index";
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
  factoryDashboardV1FromV2,
  factoryDashboardV2FromV1,
} from "@traycer/protocol/host/factory-dashboard/dashboard-compat";
import {
  factoryDashboardSchemaV2,
  factoryDashboardSchemaV20,
  hostFactoryDashboardEditRequestSchema,
  hostFactoryDashboardRequestRequestSchema,
  hostFactoryDashboardRequestResponseSchema,
  hostFactoryDashboardRequestResponseSchemaV10,
  hostFactoryDashboardResetRequestSchemaV20,
  hostFactoryDashboardUndoRequestSchema,
  hostFactoryDashboardWriteResponseSchema,
  hostFactoryDashboardWriteResponseSchemaV10,
  type FactoryDashboardV2,
} from "@traycer/protocol/host/factory-dashboard/dashboard-tabs";
import {
  hostFactoryDashboardCopyLayoutRequestSchema,
  hostFactoryDashboardCopyLayoutResponseSchema,
  hostFactoryDashboardLayoutDefaultRequestSchema,
  hostFactoryDashboardLayoutDefaultResponseSchema,
} from "@traycer/protocol/host/factory-dashboard/layout-copy";
import {
  hostWorkAgentsRequestSchema,
  hostWorkAgentsResponseSchema,
} from "@traycer/protocol/host/factory-dashboard/work-agents";
import {
  hostFactoryMetricsRequestSchema,
  hostFactoryMetricsResponseSchema,
} from "@traycer/protocol/host/factory-dashboard/schemas";
import {
  hostWorkItemsAttentionRequestSchema,
  hostWorkItemsAttentionResponseSchema,
  hostWorkItemsListRequestSchema,
  hostWorkItemsListRequestSchemaV20,
  hostWorkItemsListResponseSchema,
  hostWorkItemsListResponseSchemaV20,
  hostWorkItemsReadRequestSchema,
  hostWorkItemsReadResponseSchema,
  hostWorkItemsReadResponseSchemaV11,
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

/**
 * `host.factory.dashboard.get@2.0`: every tab. A MAJOR because `@1`'s
 * answer is one list of widgets that fails as a whole on a source it does
 * not know; `@1` keeps answering with the Work tab alone.
 */
export const hostFactoryDashboardGetV20 = defineRpcContract({
  method: "host.factory.dashboard.get",
  schemaVersion: { major: 2, minor: 0 } as const,
  requestSchema: hostFactoryDashboardGetRequestSchema,
  responseSchema: factoryDashboardSchemaV20,
});

export const hostFactoryDashboardGetUpgradeV10ToV20 = defineUpgradePath<
  typeof hostFactoryDashboardGetV10,
  typeof hostFactoryDashboardGetV20
>({
  from: hostFactoryDashboardGetV10.schemaVersion,
  to: hostFactoryDashboardGetV20.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: factoryDashboardV2FromV1,
});

/**
 * `get@2.1`, `reset@2.1`, `edit@1.1`, `undo@1.1` and `request@1.1` answer a
 * dashboard with `previewCalls`; a host below them does not say.
 */
function withUnknownPreviewCalls(
  dashboard: Omit<FactoryDashboardV2, "previewCalls">,
): FactoryDashboardV2 {
  return { ...dashboard, previewCalls: null };
}

function writtenWithUnknownPreviewCalls<
  Answer extends { dashboard: Omit<FactoryDashboardV2, "previewCalls"> },
>(answer: Answer) {
  return { ...answer, dashboard: withUnknownPreviewCalls(answer.dashboard) };
}

export const hostFactoryDashboardGetV21 = defineRpcContract({
  method: "host.factory.dashboard.get",
  schemaVersion: { major: 2, minor: 1 } as const,
  requestSchema: hostFactoryDashboardGetRequestSchema,
  responseSchema: factoryDashboardSchemaV2,
});

export const hostFactoryDashboardGetUpgradeV20ToV21 = defineUpgradePath<
  typeof hostFactoryDashboardGetV20,
  typeof hostFactoryDashboardGetV21
>({
  from: hostFactoryDashboardGetV20.schemaVersion,
  to: hostFactoryDashboardGetV21.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => withUnknownPreviewCalls(response),
});

/** `@2.1` -> `@1.0`: the Work tab, without what `@1` cannot draw. */
export const hostFactoryDashboardGetDowngradeV21ToV10 = defineDowngradePath<
  typeof hostFactoryDashboardGetV21,
  typeof hostFactoryDashboardGetV10
>({
  from: hostFactoryDashboardGetV21.schemaVersion,
  to: hostFactoryDashboardGetV10.schemaVersion,
  downgradeRequest: (request) => ({ ok: true, value: request }),
  downgradeResponse: (response) => ({
    ok: true,
    value: factoryDashboardV1FromV2(response),
  }),
});

/** `host.factory.dashboard.reset@2.0`: one tab, or all of them. A MAJOR because the request is `.strict()`. */
export const hostFactoryDashboardResetV20 = defineRpcContract({
  method: "host.factory.dashboard.reset",
  schemaVersion: { major: 2, minor: 0 } as const,
  requestSchema: hostFactoryDashboardResetRequestSchemaV20,
  responseSchema: hostFactoryDashboardWriteResponseSchemaV10,
});

/** A `@1.0` reset is a reset of the Work tab, the only tab `@1` knows. */
export const hostFactoryDashboardResetUpgradeV10ToV20 = defineUpgradePath<
  typeof hostFactoryDashboardResetV10,
  typeof hostFactoryDashboardResetV20
>({
  from: hostFactoryDashboardResetV10.schemaVersion,
  to: hostFactoryDashboardResetV20.schemaVersion,
  upgradeRequest: (request) => ({
    epicId: request.epicId,
    operationId: request.operationId,
    versions: { layout: null, tabs: { work: request.expectedVersion } },
    tabId: "work",
    widgetIds: request.widgetIds,
  }),
  upgradeResponse: (response) => ({
    outcome: response.outcome,
    refusal: null,
    dashboard: factoryDashboardV2FromV1(response.dashboard),
  }),
});

export const hostFactoryDashboardResetV21 = defineRpcContract({
  method: "host.factory.dashboard.reset",
  schemaVersion: { major: 2, minor: 1 } as const,
  requestSchema: hostFactoryDashboardResetRequestSchemaV20,
  responseSchema: hostFactoryDashboardWriteResponseSchema,
});

export const hostFactoryDashboardResetUpgradeV20ToV21 = defineUpgradePath<
  typeof hostFactoryDashboardResetV20,
  typeof hostFactoryDashboardResetV21
>({
  from: hostFactoryDashboardResetV20.schemaVersion,
  to: hostFactoryDashboardResetV21.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => writtenWithUnknownPreviewCalls(response),
});

function downgradeUnsupported(message: string): DowngradeResult<never> {
  return { ok: false, error: { code: "DOWNGRADE_UNSUPPORTED", message } };
}

/**
 * `@2.1` -> `@1.0`. A host before tabs has saved changes on Work alone, so
 * a reset of Work or of every tab resets Work there; a reset of another tab
 * is refused rather than reported as done. A refused reset has no `@1`
 * form.
 */
export const hostFactoryDashboardResetDowngradeV21ToV10 = defineDowngradePath<
  typeof hostFactoryDashboardResetV21,
  typeof hostFactoryDashboardResetV10
>({
  from: hostFactoryDashboardResetV21.schemaVersion,
  to: hostFactoryDashboardResetV10.schemaVersion,
  downgradeRequest: (request) => {
    const workVersion = Object.hasOwn(request.versions.tabs, "work")
      ? request.versions.tabs.work
      : undefined;
    if (
      (request.tabId !== null && request.tabId !== "work") ||
      workVersion === undefined
    ) {
      return downgradeUnsupported(
        "host.factory.dashboard.reset@1.0 resets the Work tab only",
      );
    }
    return {
      ok: true,
      value: {
        epicId: request.epicId,
        operationId: request.operationId,
        expectedVersion: workVersion,
        widgetIds: request.widgetIds,
      },
    };
  },
  downgradeResponse: (response) => {
    if (response.outcome === "refused") {
      return downgradeUnsupported(
        "A refused reset has no representation in host.factory.dashboard.reset@1.0",
      );
    }
    return {
      ok: true,
      value: {
        outcome: response.outcome,
        dashboard: factoryDashboardV1FromV2(response.dashboard),
      },
    };
  },
});

/** A person's own edits, saved at once. */
export const hostFactoryDashboardEditV10 = defineRpcContract({
  method: "host.factory.dashboard.edit",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostFactoryDashboardEditRequestSchema,
  responseSchema: hostFactoryDashboardWriteResponseSchemaV10,
});

export const hostFactoryDashboardEditV11 = defineRpcContract({
  method: "host.factory.dashboard.edit",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: hostFactoryDashboardEditRequestSchema,
  responseSchema: hostFactoryDashboardWriteResponseSchema,
});

export const hostFactoryDashboardEditUpgradeV10ToV11 = defineUpgradePath<
  typeof hostFactoryDashboardEditV10,
  typeof hostFactoryDashboardEditV11
>({
  from: hostFactoryDashboardEditV10.schemaVersion,
  to: hostFactoryDashboardEditV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => writtenWithUnknownPreviewCalls(response),
});

/** The notice's Undo: one whole set of changes put back. */
export const hostFactoryDashboardUndoV10 = defineRpcContract({
  method: "host.factory.dashboard.undo",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostFactoryDashboardUndoRequestSchema,
  responseSchema: hostFactoryDashboardWriteResponseSchemaV10,
});

export const hostFactoryDashboardUndoV11 = defineRpcContract({
  method: "host.factory.dashboard.undo",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: hostFactoryDashboardUndoRequestSchema,
  responseSchema: hostFactoryDashboardWriteResponseSchema,
});

export const hostFactoryDashboardUndoUpgradeV10ToV11 = defineUpgradePath<
  typeof hostFactoryDashboardUndoV10,
  typeof hostFactoryDashboardUndoV11
>({
  from: hostFactoryDashboardUndoV10.schemaVersion,
  to: hostFactoryDashboardUndoV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => writtenWithUnknownPreviewCalls(response),
});

/** A person's request to an agent: create, cancel, keep or discard. */
export const hostFactoryDashboardRequestV10 = defineRpcContract({
  method: "host.factory.dashboard.request",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostFactoryDashboardRequestRequestSchema,
  responseSchema: hostFactoryDashboardRequestResponseSchemaV10,
});

export const hostFactoryDashboardRequestV11 = defineRpcContract({
  method: "host.factory.dashboard.request",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: hostFactoryDashboardRequestRequestSchema,
  responseSchema: hostFactoryDashboardRequestResponseSchema,
});

export const hostFactoryDashboardRequestUpgradeV10ToV11 = defineUpgradePath<
  typeof hostFactoryDashboardRequestV10,
  typeof hostFactoryDashboardRequestV11
>({
  from: hostFactoryDashboardRequestV10.schemaVersion,
  to: hostFactoryDashboardRequestV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => writtenWithUnknownPreviewCalls(response),
});

/** This task's layout onto another task, as one set of changes there. */
export const hostFactoryDashboardCopyLayoutV10 = defineRpcContract({
  method: "host.factory.dashboard.copyLayout",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostFactoryDashboardCopyLayoutRequestSchema,
  responseSchema: hostFactoryDashboardCopyLayoutResponseSchema,
});

/** The layout the person's new tasks start with: read, save or clear it. */
export const hostFactoryDashboardLayoutDefaultV10 = defineRpcContract({
  method: "host.factory.dashboard.layoutDefault",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostFactoryDashboardLayoutDefaultRequestSchema,
  responseSchema: hostFactoryDashboardLayoutDefaultResponseSchema,
});

/** The task's bots and threads with their work and usage. */
export const hostWorkAgentsV10 = defineRpcContract({
  method: "host.work.agents",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostWorkAgentsRequestSchema,
  responseSchema: hostWorkAgentsResponseSchema,
});

/**
 * `host.work.items.list@2.0`: by delivery, by state, by agent and by title,
 * with counts. A MAJOR because the request is `.strict()`.
 */
export const hostWorkItemsListV20 = defineRpcContract({
  method: "host.work.items.list",
  schemaVersion: { major: 2, minor: 0 } as const,
  requestSchema: hostWorkItemsListRequestSchemaV20,
  responseSchema: hostWorkItemsListResponseSchemaV20,
});

export const hostWorkItemsListUpgradeV10ToV20 = defineUpgradePath<
  typeof hostWorkItemsListV10,
  typeof hostWorkItemsListV20
>({
  from: hostWorkItemsListV10.schemaVersion,
  to: hostWorkItemsListV20.schemaVersion,
  upgradeRequest: (request) => ({
    ...request,
    basis: "updated",
    state: null,
    producerAgentId: null,
    search: null,
  }),
  upgradeResponse: (response) => ({ ...response, counts: null }),
});

/**
 * `@2.0` -> `@1.0`. REFUSES a request using any new filter or order: dropped,
 * it would answer an unfiltered list under the filter's name.
 */
export const hostWorkItemsListDowngradeV20ToV10 = defineDowngradePath<
  typeof hostWorkItemsListV20,
  typeof hostWorkItemsListV10
>({
  from: hostWorkItemsListV20.schemaVersion,
  to: hostWorkItemsListV10.schemaVersion,
  downgradeRequest: (request) => {
    const { basis, state, producerAgentId, search, ...rest } = request;
    if (
      basis !== "updated" ||
      state !== null ||
      producerAgentId !== null ||
      search !== null
    ) {
      return downgradeUnsupported(
        "host.work.items.list@1.0 lists by last update, with no state, agent or search filter",
      );
    }
    return { ok: true, value: rest };
  },
  downgradeResponse: (response) => {
    const { counts: _counts, ...rest } = response;
    return { ok: true, value: rest };
  },
});

/** `host.work.items.read@1.1`: reports with their reasons, and who acted. */
export const hostWorkItemsReadV11 = defineRpcContract({
  method: "host.work.items.read",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: hostWorkItemsReadRequestSchema,
  responseSchema: hostWorkItemsReadResponseSchemaV11,
});

export const hostWorkItemsReadUpgradeV10ToV11 = defineUpgradePath<
  typeof hostWorkItemsReadV10,
  typeof hostWorkItemsReadV11
>({
  from: hostWorkItemsReadV10.schemaVersion,
  to: hostWorkItemsReadV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    ...response,
    history: response.history.map((entry) => ({
      ...entry,
      actorAgentId: null,
    })),
    reports: null,
  }),
});
