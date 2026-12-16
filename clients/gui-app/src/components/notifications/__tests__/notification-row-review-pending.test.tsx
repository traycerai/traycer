import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { MergedNotificationRow } from "@/stores/notifications/merged-notifications";

interface EnvironmentState {
  environments: ReadonlyArray<{
    environmentId: string;
    ownerKind: "user" | "organization";
    label: string;
  }>;
  row: MergedNotificationRow | null;
}

const mocks = vi.hoisted(() => {
  const state: EnvironmentState = { environments: [], row: null };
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
vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({
    data: { environments: mocks.state.environments },
  }),
}));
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

const REVIEW_ROW: MergedNotificationRow = {
  feedId: "cloud:review-pending-1",
  source: "cloud",
  sourceId: "review-pending-1",
  createdAt: 1_000,
  readAt: null,
  title: "2 messages waiting for your team's review",
  body: "Open the review queue to approve or reject them",
  payload: { kind: "a2aReviewQueue", environmentId: "env-1" },
  reviewQueue: { environmentId: "env-1", pendingCount: 2 },
  hostKind: "a2a.review.pending",
  appLocalKind: null,
  globalEntry: null,
  severity: "needs_action",
  outcome: "completed",
  resolvedAt: null,
  sourceRef: null,
  originHostId: null,
  category: "collaboration",
};

function renderTitle(): string {
  mocks.state.row = REVIEW_ROW;
  render(
    <ul>
      <NotificationRow
        feedId={REVIEW_ROW.feedId}
        highlightRelocation={false}
        onActivate={vi.fn()}
        onAcknowledge={vi.fn()}
        virtual={undefined}
      />
    </ul>,
  );
  return screen.getByTestId("notification-title").textContent;
}

beforeEach(() => {
  mocks.state.environments = [];
  mocks.state.row = null;
});
afterEach(cleanup);

describe("<NotificationRow /> a team's waiting review count", () => {
  it("names the team whose environment the count belongs to", () => {
    mocks.state.environments = [
      { environmentId: "env-1", ownerKind: "organization", label: "Acme" },
    ];

    expect(renderTitle()).toBe("2 messages waiting for Acme's review");
  });

  it("says 'your team' when no team environment carries the id", () => {
    mocks.state.environments = [
      { environmentId: "env-1", ownerKind: "user", label: "My laptop" },
    ];

    expect(renderTitle()).toBe("2 messages waiting for your team's review");
  });
});
