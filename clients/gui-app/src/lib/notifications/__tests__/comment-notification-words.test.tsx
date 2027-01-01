import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import type {
  NotificationForegroundDisplay,
  NotificationShowOutcome,
} from "@traycer-clients/shared/platform/runner-host";
import {
  commentEntry,
  withoutTitles,
} from "@/components/notifications/__tests__/collaboration-feed-fixture";
import { Toaster } from "@/components/ui/sonner";
import type { ReadArtifactTitle } from "@/lib/notifications/artifact-title-reader";
import {
  buildNotificationActivationEnvelope,
  type NotificationActivationEnvelopeV1,
} from "@/lib/notifications/notification-activation-envelope";
import {
  displayCloudSnapshotArrivals,
  displayForwardedForegroundNotification,
  displayNotificationRows,
  resetNotificationFeedDisplayReceiptsForTests,
  type NotificationDisplayTarget,
} from "@/lib/notifications/notification-display";
import { createAppQueryClient } from "@/lib/query-client";
import { useArtifactTitleReaderStore } from "@/stores/notifications/artifact-title-reader-store";
import { rowFromCloudFeedRow } from "@/stores/notifications/merged-notifications";

const NAME = "Winter menu";
const SYSTEM_BODY = "Alice replied in a comment thread on a task";

function replyEntry(id: string, updatedAt: number) {
  return withoutTitles(
    commentEntry({
      id,
      updatedAt,
      epicId: "epic-1",
      artifactId: "artifact-1",
      threadId: `thread-${id}`,
    }),
  );
}

const showNotification = vi.fn<NotificationDisplayTarget["showNotification"]>(
  () => Promise.resolve<NotificationShowOutcome>("presented"),
);
const target: NotificationDisplayTarget = {
  showNotification,
  playChime: vi.fn(),
  onToastClick: vi.fn(),
  notifies: () => true,
};
const relayTarget = {
  playChime: target.playChime,
  onToastClick: vi.fn<(payload: unknown) => void>(),
  notifies: target.notifies,
};
const read = vi.fn<ReadArtifactTitle>(() => Promise.resolve(NAME));

function relayed(
  envelope: NotificationActivationEnvelopeV1,
): NotificationForegroundDisplay {
  return {
    title: "Collaboration",
    body: SYSTEM_BODY,
    payload: envelope,
    replaceKey: "relay:comment",
    deliveryKey: null,
    feedSource: "cloud",
    foregroundAppLocal: null,
  };
}

const ENVELOPE_INPUT = {
  route: { kind: "epic", epicId: "epic-1" },
  feed: { source: "cloud", id: "comment-relayed" },
  chimeEventType: "done",
  originHostId: null,
  sender: null,
} as const;

let queryClient: QueryClient;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  resetNotificationFeedDisplayReceiptsForTests();
  showNotification.mockClear();
  read.mockClear();
  queryClient = createAppQueryClient();
  useArtifactTitleReaderStore.setState({ viewerUserId: "viewer-1", read });
  render(
    <QueryClientProvider client={queryClient}>
      <Toaster />
    </QueryClientProvider>,
  );
});

afterEach(() => {
  toast.dismiss();
  cleanup();
  queryClient.clear();
  useArtifactTitleReaderStore.setState({ viewerUserId: "", read: null });
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("a comment's pop-up and system notification", () => {
  it("names the artifact in the app's pop-up and never in the system notification", async () => {
    await act(() =>
      displayCloudSnapshotArrivals([replyEntry("comment-1", 1)], target),
    );

    expect(
      await screen.findByRole("button", {
        name: `${NAME} Alice replied to a comment`,
      }),
    ).toBeDefined();

    // A second reply, once the name is already held.
    await act(() =>
      displayCloudSnapshotArrivals([replyEntry("comment-2", 2)], target),
    );

    expect(showNotification.mock.calls).toHaveLength(2);
    for (const [request] of showNotification.mock.calls) {
      expect(request.title).toBe("Collaboration");
      expect(request.body).toBe(SYSTEM_BODY);
    }
    expect(JSON.stringify(showNotification.mock.calls)).not.toContain(NAME);
  });

  it("reads a relayed comment as the list does", async () => {
    const { comment } = rowFromCloudFeedRow(replyEntry("comment-relayed", 1));

    act(() => {
      displayForwardedForegroundNotification(
        relayed(
          buildNotificationActivationEnvelope({ ...ENVELOPE_INPUT, comment }),
        ),
        relayTarget,
      );
    });

    expect(
      await screen.findByRole("button", {
        name: `${NAME} Alice replied to a comment`,
      }),
    ).toBeDefined();
  });

  it("keeps the relayed words when the envelope names no comment", async () => {
    act(() => {
      displayForwardedForegroundNotification(
        relayed(buildNotificationActivationEnvelope(ENVELOPE_INPUT)),
        relayTarget,
      );
    });

    expect(
      await screen.findByRole("button", {
        name: `Collaboration ${SYSTEM_BODY}`,
      }),
    ).toBeDefined();
    expect(read).not.toHaveBeenCalled();
  });

  it("sums up a batch of two and asks for no name", async () => {
    act(() => {
      displayNotificationRows(
        [
          rowFromCloudFeedRow(replyEntry("comment-1", 1)),
          rowFromCloudFeedRow(replyEntry("comment-2", 2)),
        ],
        target,
        null,
      );
    });

    expect(
      await screen.findByRole("button", {
        name: "Traycer 2 new notifications",
      }),
    ).toBeDefined();
    expect(read).not.toHaveBeenCalled();
  });
});
