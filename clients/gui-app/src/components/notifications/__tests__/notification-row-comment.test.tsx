import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import type { HostNotificationsCloudFeedRowV117 } from "@traycer/protocol/host/notifications/contracts";
import type { ReadArtifactTitle } from "@/lib/notifications/artifact-title-reader";
import { setupImageFailedFeedRow } from "@/lib/notifications/__tests__/setup-notification-rows";
import { createAppQueryClient } from "@/lib/query-client";
import { useArtifactTitleReaderStore } from "@/stores/notifications/artifact-title-reader-store";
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

let queryClient: QueryClient;

function renderRow(feedRow: HostNotificationsCloudFeedRowV117): void {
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

function publishReader(read: ReadArtifactTitle): void {
  useArtifactTitleReaderStore.setState({ viewerUserId: "viewer-1", read });
}

beforeEach(() => {
  mocks.state.row = null;
  queryClient = createAppQueryClient();
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  useArtifactTitleReaderStore.setState({ viewerUserId: "", read: null });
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
    publishReader(() => Promise.resolve("Winter menu"));
    renderRow(withoutTitles(entry));

    expect(await screen.findByText("Winter menu")).toBeDefined();
    expect(screen.getByText(sentence)).toBeDefined();
    expect(screen.queryByText("Collaboration")).toBeNull();
  });

  it("reads Collaboration until the name arrives, and then changes only the title", async () => {
    const answer = Promise.withResolvers<string | null>();
    publishReader(() => answer.promise);
    renderRow(withoutTitles(commentEntry(INPUT)));
    const entry = screen.getByTestId("notification-entry");
    expect(screen.getByText("Alice replied to a comment")).toBeDefined();
    const before = entry.textContent;

    expect(before).toContain("Collaboration");
    answer.resolve("Winter menu");

    expect(await screen.findByText("Winter menu")).toBeDefined();
    expect(entry.textContent).toBe(
      before.replace("Collaboration", "Winter menu"),
    );
  });

  it("keeps today's words for a comment on a kind of artifact it does not know, and asks nothing", () => {
    const read = vi.fn<ReadArtifactTitle>(() => Promise.resolve("Winter menu"));
    publishReader(read);
    const feedRow = withoutTitles(commentEntryOn("whiteboard", INPUT));
    const { title, body } = rowFromCloudFeedRow(feedRow);

    renderRow(feedRow);

    expect(title).toBe("Collaboration");
    expect(screen.getByText(title)).toBeDefined();
    expect(screen.getByText(body)).toBeDefined();
    expect(screen.queryByText("Alice replied to a comment")).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });

  it("asks nothing for a row that is not about a comment", () => {
    const read = vi.fn<ReadArtifactTitle>(() => Promise.resolve("Winter menu"));
    publishReader(read);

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

    expect(screen.getByTestId("notification-entry")).toBeDefined();
    expect(read).not.toHaveBeenCalled();
  });
});
