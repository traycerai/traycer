import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, screen } from "@testing-library/react";
import {
  commentEntry,
  withoutTitles,
} from "@/components/notifications/__tests__/collaboration-feed-fixture";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  rowFromCloudFeedRow,
  type MergedNotificationRow,
} from "@/stores/notifications/merged-notifications";
import {
  COMPUTER,
  mountTitlesApp,
  OWN_COMPUTER,
  serverTitle,
  type TitlesApp,
} from "./artifact-titles-test-support";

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
vi.mock("@/hooks/host/use-reactive-local-host-entry", () => ({
  useReactiveLocalHostEntry: () => null,
}));
vi.mock("@/hooks/agent/use-host-reachability", () => ({
  useRemoteSessionPollReadiness: () => false,
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => null,
}));

const ROW = rowFromCloudFeedRow(
  withoutTitles(
    commentEntry({
      id: "comment-1",
      updatedAt: 2,
      epicId: "epic-1",
      artifactId: "artifact-1",
      threadId: "thread-1",
    }),
  ),
);

let app: TitlesApp | null = null;

beforeEach(() => {
  useSelectionAuthorityStore.getState().reset();
  mocks.state.row = ROW;
});

afterEach(async () => {
  await app?.dispose();
  app = null;
  useAuthStore.getState().setSignedOut();
  vi.useRealTimers();
});

describe("artifact titles in a build without a pool", () => {
  it("asks nobody, not even the person's serving computer that offers the method", async () => {
    serverTitle.mockReturnValue("Winter menu");
    app = await mountTitlesApp(
      {
        computer: OWN_COMPUTER,
        build: "no-pool",
        poolMethods: null,
        cancelledCalls: "end-at-once",
      },
      ROW,
    );
    expect(useSelectionAuthorityStore.getState().effectiveHostId).toBe(
      COMPUTER,
    );

    await act(() => vi.advanceTimersByTimeAsync(120_000));

    expect(screen.getByText("Collaboration")).toBeDefined();
    expect(screen.queryByText("Winter menu")).toBeNull();
    expect(app.titleCalls()).toEqual([]);
  });
});
