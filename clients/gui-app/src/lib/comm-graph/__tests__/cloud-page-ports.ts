import { expect, vi } from "vitest";
import type {
  CommGraphCloudPorts,
  CommGraphCloudSubscriptionManager,
  CommGraphCloudSubscriptionOpener,
} from "@/lib/comm-graph/comm-graph-cloud-subscription";
import {
  __setCommGraphCloudPageReaderForTests,
  __setCommGraphCloudSubscriptionOpenerForTests,
} from "@/lib/comm-graph/comm-graph-opener-override";

/** The resume position of an empty cloud feed. */
export const EMPTY_GRAPH_RESUME = {
  ingestVersion: 0,
  eventId: "00000000-0000-7000-8000-000000000000",
};

/** A peer with an empty page and a tail the case can drive. */
export function cloudPagePorts(
  open: CommGraphCloudSubscriptionOpener,
): CommGraphCloudPorts {
  return {
    open,
    read: () =>
      Promise.resolve({
        page: { taskId: "epic-1", rows: [], next: null, readAt: 0, chats: [] },
        resumeCursor: EMPTY_GRAPH_RESUME,
      }),
    isKnownChat: () => true,
  };
}

export async function attachCloudManager(
  manager: CommGraphCloudSubscriptionManager,
): Promise<void> {
  manager.attach();
  await vi.waitFor(() =>
    expect(manager.getPublishedGraph().window).not.toBeNull(),
  );
}

export function setPagedGraphOpenerForTests(
  opener: CommGraphCloudSubscriptionOpener | null,
): void {
  __setCommGraphCloudSubscriptionOpenerForTests(opener);
  __setCommGraphCloudPageReaderForTests(
    opener === null ? null : cloudPagePorts(opener).read,
  );
}
