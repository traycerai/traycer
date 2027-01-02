import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import type { HostNotificationsCloudFeedRowV118 } from "@traycer/protocol/host/notifications/contracts";
import {
  answerTitles,
  requestTitles,
  signInViewer,
} from "@/hooks/notifications/__tests__/pool-viewer-client-test-support";
import { createAppQueryClient } from "@/lib/query-client";
import { useAuthStore } from "@/stores/auth/auth-store";
import { setupImageFailedFeedRow } from "@/lib/notifications/__tests__/setup-notification-rows";
import {
  rowFromCloudFeedRow,
  type MergedNotificationRow,
} from "@/stores/notifications/merged-notifications";
import {
  commentEntry,
  commentEntryOn,
  threadChangeEntryOn,
  withoutTitles,
} from "./collaboration-feed-fixture";

interface RowState {
  row: MergedNotificationRow | null;
}

const mocks = vi.hoisted(() => {
  const state: RowState = { row: null };
  return { state };
});

vi.mock("@/stores/notifications/merged-notifications", async (importActual) => {
  const actual =
    await importActual<
      typeof import("@/stores/notifications/merged-notifications")
    >();
  return {
    ...actual,
    useMergedNotificationRow: () => mocks.state.row,
  };
});
vi.mock(
  "@/hooks/host/use-pool-viewer-client",
  () =>
    import("@/hooks/notifications/__tests__/pool-viewer-client-test-support"),
);
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => null,
}));
vi.mock("@/hooks/host/use-reactive-local-host-entry", () => ({
  useReactiveLocalHostEntry: () => null,
}));
vi.mock("@/hooks/agent/use-host-reachability", () => ({
  useRemoteSessionPollReadiness: () => false,
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => null,
}));

import { NotificationRow } from "@/components/notifications/notification-row";

const INPUT = {
  id: "comment-1",
  updatedAt: 2,
  epicId: "epic-1",
  artifactId: "artifact-1",
  threadId: "thread-1",
};

function renderRow(feedRow: HostNotificationsCloudFeedRowV118): void {
  const row = rowFromCloudFeedRow(feedRow);
  mocks.state.row = row;
  render(
    <QueryClientProvider client={queryClient}>
      <ul>
        <NotificationRow
          feedId={row.feedId}
          highlightRelocation={false}
          onActivate={vi.fn()}
          onAcknowledge={vi.fn()}
          virtual={undefined}
        />
      </ul>
    </QueryClientProvider>,
  );
}

/** Long enough for the drawn titles to have been asked for. */
async function elapse(): Promise<void> {
  await act(() => vi.advanceTimersByTimeAsync(1_000));
}

let queryClient: QueryClient;

beforeEach(() => {
  mocks.state.row = null;
  vi.useFakeTimers();
  requestTitles.mockReset();
  signInViewer();
  queryClient = createAppQueryClient();
});

afterEach(async () => {
  cleanup();
  // The queries' timers run out on this clock.
  await vi.advanceTimersByTimeAsync(60_000);
  queryClient.clear();
  useAuthStore.getState().setSignedOut();
  vi.useRealTimers();
});

describe("<NotificationRow /> for a comment", () => {
  it.each([
    [
      "a mention",
      threadChangeEntryOn("created", "ticket", INPUT),
      "Alice mentioned you in a comment",
    ],
    ["a reply", commentEntry(INPUT), "Alice replied to a comment"],
    [
      "a resolved thread",
      threadChangeEntryOn("resolved", "ticket", INPUT),
      "Alice resolved a comment",
    ],
    [
      "a deleted thread",
      threadChangeEntryOn("deleted", "ticket", INPUT),
      "Alice deleted a comment thread",
    ],
  ])("titles %s with the artifact's name", async (_event, entry, sentence) => {
    answerTitles("Winter menu");
    renderRow(withoutTitles(entry));
    await elapse();

    expect(screen.getByText("Winter menu")).toBeDefined();
    expect(screen.getByText(sentence)).toBeDefined();
    expect(screen.queryByText("Collaboration")).toBeNull();
  });

  it("reads Collaboration until the name arrives, and then changes only the title", async () => {
    const answer = Promise.withResolvers<string>();
    answerTitles(answer.promise);
    renderRow(withoutTitles(commentEntry(INPUT)));
    const entry = screen.getByTestId("notification-entry");
    expect(screen.getByText("Alice replied to a comment")).toBeDefined();
    const before = entry.textContent;

    expect(before).toContain("Collaboration");
    answer.resolve("Winter menu");
    await elapse();

    expect(screen.getByText("Winter menu")).toBeDefined();
    expect(entry.textContent).toBe(
      before.replace("Collaboration", "Winter menu"),
    );
  });

  it("keeps today's words for a comment on a kind of artifact it does not know, and asks nothing", async () => {
    answerTitles("Winter menu");
    const feedRow = withoutTitles(commentEntryOn("whiteboard", INPUT));
    const { title, body } = rowFromCloudFeedRow(feedRow);

    renderRow(feedRow);
    await elapse();

    expect(title).toBe("Collaboration");
    expect(screen.getByText(title)).toBeDefined();
    expect(screen.getByText(body)).toBeDefined();
    expect(screen.queryByText("Alice replied to a comment")).toBeNull();
    expect(requestTitles).not.toHaveBeenCalled();
  });

  it("asks nothing for a row that is not about a comment", async () => {
    answerTitles("Winter menu");

    renderRow(
      setupImageFailedFeedRow(
        {
          epicId: "epic-1",
          chatId: "chat-1",
          hostId: "host-1",
          surface: "chat",
        },
        null,
      ),
    );

    await elapse();
    expect(screen.getByTestId("notification-entry")).toBeDefined();
    expect(requestTitles).not.toHaveBeenCalled();
  });
});
