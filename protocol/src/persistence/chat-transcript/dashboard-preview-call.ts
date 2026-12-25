import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { traycerToolName } from "@traycer/protocol/host/agent/gui/traycer-tool-name";
import type { ToolInputDetail } from "@traycer/protocol/persistence/epic/content-blocks";
import type { OpenContentBlock } from "@traycer/protocol/persistence/epic/open-harness-records";

type ToolCallBlock = Extract<OpenContentBlock, { readonly type: "tool_call" }>;

const DASHBOARD_TOOL = "traycer_dashboard";

/** What a call's input says of the preview it made. */
export type DashboardPreviewCall =
  /** It answered a dashboard request, which its preview is kept under. */
  | { readonly by: "request"; readonly requestId: string }
  /**
   * A person asked for it in the chat. The preview's id is in the tool's
   * answer, which a chat does not keep: `previewCalls` of the dashboard says
   * which preview the call made.
   */
  | { readonly by: "operation"; readonly operationId: string };

/**
 * The preview a finished `change` of the dashboard was held as. `null` for
 * every other call, for one that failed, while it runs, and for a change
 * that was saved at once.
 */
export function dashboardPreviewCall(
  call: Pick<ToolCallBlock, "toolName" | "inputDetail" | "error" | "status">,
): DashboardPreviewCall | null {
  const { error, inputDetail, status, toolName } = call;
  if (status !== "completed" || error !== null) return null;
  if (inputDetail?.kind !== "fields") return null;
  if (traycerToolName(toolName) !== DASHBOARD_TOOL) return null;
  // The tool takes `null` for a field left out, which is stored as its text.
  const field = (key: string): string | null => {
    const entry = inputDetail.entries.find(
      (candidate) => candidate.key === key,
    );
    return entry === undefined || entry.value === "null" ? null : entry.value;
  };
  if (field("action") !== "change") return null;
  const requestId = field("requestId");
  if (requestId !== null) return { by: "request", requestId };
  const operationId = field("operationId");
  if (field("preview") !== "true" || operationId === null) return null;
  // A change that only brings tabs back is saved at once.
  if (field("widgets") === null && onlyBringsTabsBack(field("tabs")))
    return null;
  return { by: "operation", operationId };
}

const bringingTabsBackSchema = lazySchema(() =>
  z.array(z.object({ op: z.literal("bringBack") })).min(1),
);

/** `tabs` is the JSON of the call's tab edits; one that cannot be read is not. */
function onlyBringsTabsBack(tabs: string | null): boolean {
  if (tabs === null) return false;
  try {
    return bringingTabsBackSchema.safeParse(JSON.parse(tabs)).success;
  } catch {
    return false;
  }
}

/** A preview call's name and input with nothing in them but its preview. */
export function dashboardPreviewCallCopy(preview: DashboardPreviewCall): {
  readonly toolName: string;
  readonly inputDetail: ToolInputDetail;
} {
  const names =
    preview.by === "request"
      ? { requestId: preview.requestId }
      : { preview: "true", operationId: preview.operationId };
  return {
    toolName: DASHBOARD_TOOL,
    inputDetail: {
      kind: "fields",
      entries: Object.entries({ action: "change", ...names }).map(
        ([key, value]) => ({ key, label: key, value }),
      ),
    },
  };
}
