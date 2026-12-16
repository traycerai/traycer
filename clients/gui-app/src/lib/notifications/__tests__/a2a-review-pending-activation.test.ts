import { afterEach, describe, expect, it, vi } from "vitest";
import { routeNotificationForHost } from "@/lib/notifications/payload";
import { rowFromCloudFeedRow } from "@/stores/notifications/merged-notifications";
import { useA2aReviewQueueStore } from "@/stores/a2a-review/a2a-review-queue-store";

afterEach(() => {
  useA2aReviewQueueStore.getState().close();
});

describe("activating a team's waiting review count", () => {
  it("opens that environment's review queue on the host serving the window", () => {
    const row = rowFromCloudFeedRow({
      entryId: "review-pending-1",
      originHostId: "00000000-0000-0000-0000-000000000000",
      coalesceKey: "a2a-review-queue:env-1",
      entry: {
        id: "review-pending-1",
        updatedAt: 1,
        readAt: null,
        kind: "a2a.review.pending",
        sourceRef: null,
        severity: "needs_action",
        outcome: "completed",
        epicId: null,
        chatId: null,
        payload: {
          kind: "a2a_review_pending",
          environmentId: "env-1",
          pendingCount: 2,
          revision: 4,
        },
      },
      presentation: { epicTitle: null, chatTitle: null },
    });
    if (row.payload === null) throw new Error("expected a routable payload");

    const routed = routeNotificationForHost(vi.fn(), row.payload, 1_000, {
      originHostId: null,
      effectiveHostId: "host-A",
    });

    expect(routed).toBe(true);
    expect(useA2aReviewQueueStore.getState().target).toEqual({
      hostId: null,
      environmentId: "env-1",
    });
  });
});
