import { traycerToolName } from "@traycer/protocol/host/agent/gui/traycer-tool-name";
import type { ToolInputDetail } from "@traycer/protocol/persistence/epic/content-blocks";
import type { OpenContentBlock } from "@traycer/protocol/persistence/epic/open-harness-records";

type ToolCallBlock = Extract<OpenContentBlock, { readonly type: "tool_call" }>;

const DASHBOARD_TOOL = "traycer_dashboard";

/**
 * The dashboard request a finished tool call answered with a preview: a
 * `change` that names its `requestId`. `null` for every other call, for one
 * that failed, and while it runs. A change made with `preview: true` names no
 * request in its input, so it has no card.
 */
export function dashboardPreviewRequestId(
  call: Pick<ToolCallBlock, "toolName" | "inputDetail" | "error" | "status">,
): string | null {
  const { error, inputDetail, status, toolName } = call;
  if (status !== "completed" || error !== null) return null;
  if (inputDetail?.kind !== "fields") return null;
  if (traycerToolName(toolName) !== DASHBOARD_TOOL) return null;
  const field = (key: string): string | null =>
    inputDetail.entries.find((entry) => entry.key === key)?.value ?? null;
  if (field("action") !== "change") return null;
  const requestId = field("requestId");
  // The tool takes `null` for "no request", which is stored as its text.
  return requestId === "null" ? null : requestId;
}

/** A preview call's name and input with nothing in them but its request. */
export function dashboardPreviewCallOf(requestId: string): {
  readonly toolName: string;
  readonly inputDetail: ToolInputDetail;
} {
  return {
    toolName: DASHBOARD_TOOL,
    inputDetail: {
      kind: "fields",
      entries: [
        { key: "action", label: "action", value: "change" },
        { key: "requestId", label: "requestId", value: requestId },
      ],
    },
  };
}
