import type { ToolInputDetail } from "@traycer/protocol/host/agent/gui/tool-input-detail";
import { traycerToolName } from "@/lib/chat/traycer-tool-name";

/**
 * The dashboard request a finished tool call answered with a preview: a
 * `change` that names its `requestId`. `null` for every other call, for one
 * that failed, and while it runs. A change made with `preview: true` names no
 * request in its input, so it has no card.
 */
export function dashboardPreviewRequestId(call: {
  readonly toolName: string;
  readonly inputDetail: ToolInputDetail | null;
  readonly error: string | null;
  readonly isStreaming: boolean;
}): string | null {
  const { error, inputDetail, isStreaming, toolName } = call;
  if (isStreaming || error !== null || inputDetail?.kind !== "fields")
    return null;
  if (traycerToolName(toolName) !== "traycer_dashboard") return null;
  const field = (key: string): string | null =>
    inputDetail.entries.find((entry) => entry.key === key)?.value ?? null;
  return field("action") === "change" ? field("requestId") : null;
}
