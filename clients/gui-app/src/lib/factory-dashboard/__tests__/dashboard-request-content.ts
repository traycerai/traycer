import type { JsonContent } from "@traycer/protocol/common/registry";
import { DASHBOARD_EPIC_ID } from "@/components/factory-dashboard/__tests__/dashboard-figures-fixture";
import { dashboardRequestBlocks } from "@/lib/factory-dashboard/dashboard-request-draft";

/** A message that carries these dashboard requests, each with its note. */
export function contentWithRequests(
  requestIds: readonly string[],
): JsonContent {
  return {
    type: "doc",
    content: requestIds.flatMap((requestId) =>
      dashboardRequestBlocks({
        epicId: DASHBOARD_EPIC_ID,
        request: {
          requestId,
          about: { kind: "tab", tabId: "usage" },
          note: "Show tickets",
          agentId: "agent-canvas",
          state: "draft",
          reason: null,
          createdAt: 0,
          updatedAt: 0,
        },
        label: "Usage dashboard",
      }),
    ),
  };
}
