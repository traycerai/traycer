import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, screen } from "@testing-library/react";
import type { HostNotificationsCloudFeedRowV117 } from "@traycer/protocol/host/notifications/contracts";
import {
  commentEntry,
  publishCloudRows,
  withoutTitles,
} from "@/components/notifications/__tests__/collaboration-feed-fixture";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { BASE_COMPUTER_METHODS } from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import { __setBrowserDocumentHiddenForTests } from "@/lib/dom/document-visibility";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  recordTaskLoss,
  useTaskLossRegister,
} from "@/stores/epics/task-loss-register-store";
import { newEmptyEpicSession } from "@/stores/epics/open-epic/test-support/empty-epic-session";
import {
  laneArtifactRecord,
  NO_LANE_STATE_CHANGES,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import {
  rowFromCloudFeedRow,
  type MergedNotificationRow,
} from "@/stores/notifications/merged-notifications";
import {
  COMPUTER,
  mountTitlesApp,
  OWN_COMPUTER,
  POOL_WITH_TITLES,
  serverTitle,
  signIn,
  TEAM_COMPUTER,
  UNKNOWN_OWNER_COMPUTER,
  VIEWER,
  VIEWER_CONTEXT,
  type AppInput,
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
const POOL_APP: AppInput = {
  computer: OWN_COMPUTER,
  build: "pool",
  poolMethods: POOL_WITH_TITLES,
  cancelledCalls: "end-at-once",
};

function offline(): Promise<string | null> {
  return Promise.reject(new Error("no connection"));
}

function revokedRow(
  id: string,
  epicId: string,
): HostNotificationsCloudFeedRowV117 {
  return {
    entryId: id,
    originHostId: "00000000-0000-0000-0000-000000000000",
    coalesceKey: `collab:revoked:${epicId}`,
    presentation: { epicTitle: null, chatTitle: null },
    entry: {
      id: `collab:revoked:${epicId}`,
      updatedAt: 3,
      epicId,
      readAt: null,
      chatId: null,
      sourceRef: null,
      kind: "collab.revoked",
      severity: "info",
      outcome: "completed",
      payload: { kind: "collab_revoked", epicId, actorName: "Alice" },
    },
  };
}

let disposeApp: (() => Promise<void>) | null = null;

async function mountApp(input: AppInput) {
  const app = await mountTitlesApp(input, ROW);
  disposeApp = app.dispose;
  return app;
}

async function elapse(ms: number): Promise<void> {
  await act(() => vi.advanceTimersByTimeAsync(ms));
}

/** The app with its list open and the pool's title on the row. */
async function mountShowingTitle() {
  serverTitle.mockReturnValue("Winter menu");
  const app = await mountApp(POOL_APP);
  await elapse(1_000);
  expect(screen.getByText("Winter menu")).toBeDefined();
  return app;
}

/** The app with its first read sent and not yet answered. */
async function mountReading(cancelledCalls: AppInput["cancelledCalls"]) {
  const answer = Promise.withResolvers<string | null>();
  serverTitle.mockReturnValue(answer.promise);
  const app = await mountApp({ ...POOL_APP, cancelledCalls });
  await elapse(1_000);
  expect(app.titleCalls()).toHaveLength(1);
  return { app, answer };
}

/**
 * The artifact's task, open and listing it under the title the pool answers.
 * Call it before the app mounts: the task opens on the real clock.
 */
async function openListingTask() {
  const { handle, lanes } = newEmptyEpicSession("epic-1", COMPUTER);
  lanes.deliverStateDelta({
    ...NO_LANE_STATE_CHANGES,
    artifactUpserts: [
      laneArtifactRecord({
        id: "artifact-1",
        kind: "spec",
        title: "Winter menu",
        parentId: null,
        revision: 1,
      }),
    ],
  });
  await handle.flush();
  return {
    deleteArtifact: () =>
      act(async () => {
        lanes.deliverStateDelta({
          ...NO_LANE_STATE_CHANGES,
          artifactTombstones: [
            {
              kind: "spec",
              id: "artifact-1",
              title: "Winter menu",
              deletedAt: "2026-01-01T00:00:00.000Z",
              revision: 2,
            },
          ],
        });
        const delivered = handle.flush();
        await vi.advanceTimersByTimeAsync(10);
        await delivered;
      }),
  };
}

function expectNoTitle(): void {
  expect(screen.queryByText("Winter menu")).toBeNull();
  expect(screen.getByText("Collaboration")).toBeDefined();
}

function askedHosts(app: TitlesApp) {
  return app.titleCalls().map((call) => call.authority.endpoint.hostId);
}

function hideWindow(): void {
  act(() => __setBrowserDocumentHiddenForTests(true));
}

function showWindow(): void {
  act(() => __setBrowserDocumentHiddenForTests(false));
}

function loseVerification(): void {
  act(() => {
    useAuthStore.getState().setUnverifiedSession(VIEWER, VIEWER_CONTEXT);
  });
}

beforeEach(() => {
  useSelectionAuthorityStore.getState().reset();
  serverTitle.mockReset();
  mocks.state.row = ROW;
});

afterEach(async () => {
  await disposeApp?.();
  disposeApp = null;
  __getOpenEpicRegistryForTests().disposeAll();
  __setBrowserDocumentHiddenForTests(false);
  useTaskLossRegister.setState({ byUserId: {} });
  useCloudNotificationsStore.setState(
    useCloudNotificationsStore.getInitialState(),
    true,
  );
  useAuthStore.getState().setSignedOut();
  vi.useRealTimers();
});

describe("<ArtifactTitlesBridge />", () => {
  it.each([
    ["the person's own", OWN_COMPUTER],
    ["a team's", TEAM_COMPUTER],
    ["an unknown owner's", UNKNOWN_OWNER_COMPUTER],
  ])(
    "asks only the pool while %s computer offers the method",
    async (_owner, computer) => {
      serverTitle.mockReturnValue("Winter menu");
      const app = await mountApp({ ...POOL_APP, computer });
      await elapse(1_000);

      expect(screen.getByText("Winter menu")).toBeDefined();
      expect(askedHosts(app)).toEqual([POOL_HOST_ID]);
      expect(app.titleCalls().map((call) => call.params)).toEqual([
        { artifacts: [{ epicId: "epic-1", artifactId: "artifact-1" }] },
      ]);
    },
  );

  it("drops one account's title at a switch and asks the pool for the next", async () => {
    const app = await mountShowingTitle();
    const answer = Promise.withResolvers<string | null>();
    serverTitle.mockReturnValue(answer.promise);

    app.switchAccount("viewer-2");

    expectNoTitle();
    await elapse(1_000);
    expectNoTitle();
    expect(askedHosts(app)).toEqual([POOL_HOST_ID, POOL_HOST_ID]);

    answer.resolve("Spring menu");
    await elapse(1_000);

    expect(screen.getByText("Spring menu")).toBeDefined();
  });

  it("never asks a pool whose handshake lacked the method", async () => {
    serverTitle.mockReturnValue("Winter menu");
    const app = await mountApp({
      ...POOL_APP,
      poolMethods: BASE_COMPUTER_METHODS,
    });

    await elapse(120_000);

    expectNoTitle();
    expect(app.titleCalls()).toEqual([]);
  });

  it("asks a pool that has made no handshake yet", async () => {
    serverTitle.mockReturnValue("Winter menu");
    const app = await mountApp({ ...POOL_APP, poolMethods: null });

    await elapse(1_000);

    expect(screen.getByText("Winter menu")).toBeDefined();
    expect(askedHosts(app)).toEqual([POOL_HOST_ID]);
  });

  it("keeps a listed title shown for ten minutes, reading it every 50 seconds", async () => {
    const app = await mountShowingTitle();

    for (let second = 1; second < 600; second += 1) {
      await elapse(1_000);
      expect(screen.getByText("Winter menu")).toBeDefined();
    }

    // The first read, then one 50, 100, ... 550 seconds after it.
    expect(app.titleCalls()).toHaveLength(12);

    serverTitle.mockReturnValue(null);
    await elapse(60_000);

    expectNoTitle();
  });

  it("reads again for a row mounted over an answer older than ten seconds", async () => {
    const app = await mountShowingTitle();
    app.showRows(0);
    await elapse(5_000);

    app.showRows(1);
    await elapse(1_000);

    expect(screen.getByText("Winter menu")).toBeDefined();
    expect(app.titleCalls()).toHaveLength(1);

    app.showRows(0);
    await elapse(20_000);
    serverTitle.mockReturnValue(Promise.withResolvers<string | null>().promise);

    app.showRows(1);

    expect(screen.getByText("Winter menu")).toBeDefined();
    await elapse(1_000);
    expect(screen.getByText("Winter menu")).toBeDefined();
    expect(app.titleCalls()).toHaveLength(2);
  });

  it("reads a failed title again as soon as the pool is reachable", async () => {
    const app = await mountShowingTitle();
    serverTitle.mockImplementation(offline);
    await elapse(65_000);
    expectNoTitle();
    const before = app.titleCalls().length;
    serverTitle.mockReturnValue("Winter menu");

    app.recoverPool();
    await elapse(1_000);

    expect(screen.getByText("Winter menu")).toBeDefined();
    expect(app.titleCalls()).toHaveLength(before + 1);
  });

  it("reads nothing while the list is closed, and shows no old title when it reopens", async () => {
    const app = await mountShowingTitle();
    app.showRows(0);
    await elapse(70_000);
    expect(app.titleCalls()).toHaveLength(1);
    const answer = Promise.withResolvers<string | null>();
    serverTitle.mockReturnValue(answer.promise);

    app.showRows(1);

    expectNoTitle();
    await elapse(5_000);
    expect(app.titleCalls()).toHaveLength(2);
    expectNoTitle();

    serverTitle.mockImplementation(offline);
    answer.reject(new Error("no connection"));
    await elapse(5_000);

    expectNoTitle();
  });

  it("drops a title a minute after its read was sent, not after its answer came", async () => {
    let sentAt = 0;
    const answer = Promise.withResolvers<string | null>();
    serverTitle.mockImplementation(() => {
      sentAt = Date.now();
      return answer.promise;
    });
    await mountApp(POOL_APP);
    // So late that the next read is due only after the minute.
    await elapse(15_000);
    answer.resolve("Winter menu");

    const sentFirstAt = sentAt;
    // The minute starts just before, as the read waits for others to join.
    await elapse(sentFirstAt + 59_900 - Date.now());
    expect(screen.getByText("Winter menu")).toBeDefined();

    await elapse(sentFirstAt + 60_000 - Date.now());
    expectNoTitle();
  });

  it("drops a title within its minute when reading it again fails", async () => {
    await mountShowingTitle();
    serverTitle.mockImplementation(offline);

    await elapse(45_000);
    expect(screen.getByText("Winter menu")).toBeDefined();

    await elapse(14_000);
    expectNoTitle();
  });

  it("drops an old title as a window is seen again after the computer slept", async () => {
    const app = await mountShowingTitle();
    hideWindow();
    const answer = Promise.withResolvers<string | null>();
    serverTitle.mockReturnValue(answer.promise);
    // The clock moves through a sleep; no timer runs.
    vi.setSystemTime(Date.now() + 120_000);

    showWindow();

    expectNoTitle();
    await elapse(1_000);
    expectNoTitle();
    expect(app.titleCalls()).toHaveLength(2);

    answer.resolve("Spring menu");
    await elapse(1_000);

    expect(screen.getByText("Spring menu")).toBeDefined();
  });

  it("drops a title as a window is seen again after the clock was set back", async () => {
    const app = await mountShowingTitle();
    hideWindow();
    const answer = Promise.withResolvers<string | null>();
    serverTitle.mockReturnValue(answer.promise);
    vi.setSystemTime(Date.now() - 600_000);

    showWindow();

    expectNoTitle();
    await elapse(1_000);
    expectNoTitle();
    expect(app.titleCalls()).toHaveLength(2);

    answer.resolve("Spring menu");
    await elapse(1_000);

    expect(screen.getByText("Spring menu")).toBeDefined();
  });

  it("reads nothing while the window is hidden, and again once it is seen", async () => {
    const app = await mountShowingTitle();

    hideWindow();
    await elapse(600_000);

    expect(app.titleCalls()).toHaveLength(1);

    showWindow();

    expectNoTitle();
    await elapse(1_000);

    expect(screen.getByText("Winter menu")).toBeDefined();
    expect(app.titleCalls()).toHaveLength(2);
  });

  it("cancels a read on its way when the window is hidden", async () => {
    const { app } = await mountReading("end-at-once");

    hideWindow();

    expect(
      app.titleCalls().map((call) => call.authority.abortSignal.aborted),
    ).toEqual([true]);
  });

  it("makes one read for rows of one artifact mounted one after another beside its open task", async () => {
    await openListingTask();
    const { app, answer } = await mountReading("end-at-once");

    for (let rows = 2; rows <= 6; rows += 1) {
      app.showRows(rows);
      await elapse(80);
    }
    expect(app.titleCalls()).toHaveLength(1);

    answer.resolve("Winter menu");
    await elapse(1_000);

    expect(screen.getAllByText("Winter menu")).toHaveLength(6);
    expect(app.titleCalls()).toHaveLength(1);
  });

  it("never shows the answer to a read the task deleted the artifact during", async () => {
    const task = await openListingTask();
    const { answer } = await mountReading("end-at-once");

    await task.deleteArtifact();
    answer.resolve("Winter menu");
    await elapse(0);

    expect(screen.queryByText("Winter menu")).toBeNull();
    await elapse(5_000);
    expect(screen.queryByText("Winter menu")).toBeNull();
  });

  it.each<[string, (app: TitlesApp) => void]>([
    ["the list closes", (app) => app.showRows(0)],
    ["the window is hidden", hideWindow],
    ["the session is no longer verified", loseVerification],
  ])("never starts a queued read once %s", async (_way, end) => {
    await openListingTask();
    const { app, answer } = await mountReading("end-with-answer");
    app.showRows(2);
    await elapse(80);
    // The reopened list's read waits behind the cancelled one, which the
    // transport has not finished.
    app.showRows(0);
    app.showRows(1);
    await elapse(1_000);
    expect(app.titleCalls()).toHaveLength(1);

    end(app);
    answer.resolve("Winter menu");
    await elapse(5_000);

    expect(app.titleCalls()).toHaveLength(1);
  });

  it("drops a shown title with the verified session and reads it before showing it again", async () => {
    const app = await mountShowingTitle();
    const answer = Promise.withResolvers<string | null>();
    serverTitle.mockReturnValue(answer.promise);

    loseVerification();

    expectNoTitle();

    await elapse(10_000);
    act(() => signIn("viewer-1"));

    expectNoTitle();
    await elapse(1_000);
    expectNoTitle();
    expect(app.titleCalls()).toHaveLength(2);

    answer.resolve("Spring menu");
    await elapse(1_000);

    expect(screen.getByText("Spring menu")).toBeDefined();
  });

  it("never shows an answer that arrives after the session stopped being verified", async () => {
    const { answer } = await mountReading("end-at-once");

    loseVerification();
    answer.resolve("Winter menu");
    await elapse(1_000);

    expectNoTitle();
  });

  it.each([
    ["every host", null],
    ["the pool", POOL_HOST_ID],
  ])(
    "drops a title and reads it again when %s records the task as lost",
    async (_scope, hostId) => {
      const app = await mountShowingTitle();
      const answer = Promise.withResolvers<string | null>();
      serverTitle.mockReturnValue(answer.promise);

      act(() => {
        recordTaskLoss({ hostId, userId: "viewer-1" }, ["epic-1"], "recheck");
      });
      await elapse(0);

      expectNoTitle();

      await elapse(1_000);
      answer.resolve("Spring menu");
      await elapse(1_000);

      expect(screen.getByText("Spring menu")).toBeDefined();
      expect(app.titleCalls()).toHaveLength(2);
    },
  );

  it("keeps a title when one computer records the task as lost", async () => {
    const app = await mountShowingTitle();

    act(() => {
      recordTaskLoss(
        { hostId: COMPUTER, userId: "viewer-1" },
        ["epic-1"],
        "recheck",
      );
    });

    expect(screen.getByText("Winter menu")).toBeDefined();
    await elapse(1_000);
    expect(screen.getByText("Winter menu")).toBeDefined();
    expect(app.titleCalls()).toHaveLength(1);
  });

  it("drops a title and reads it again on a new notice that access was taken away", async () => {
    const app = await mountShowingTitle();
    const answer = Promise.withResolvers<string | null>();
    serverTitle.mockReturnValue(answer.promise);

    const revoked = revokedRow("revoked-1", "epic-1");

    act(() => publishCloudRows([revoked]));
    await elapse(0);

    expectNoTitle();

    await elapse(1_000);
    answer.resolve("Spring menu");
    await elapse(1_000);

    expect(screen.getByText("Spring menu")).toBeDefined();
    expect(app.titleCalls()).toHaveLength(2);

    // The same notice, still listed as another arrives, is not a new one.
    act(() => publishCloudRows([revoked, revokedRow("revoked-2", "epic-2")]));

    expect(screen.getByText("Spring menu")).toBeDefined();
    await elapse(1_000);
    expect(app.titleCalls()).toHaveLength(2);
  });

  it("keeps a title through notices about other things", async () => {
    const app = await mountShowingTitle();
    const otherTask = revokedRow("revoked-2", "epic-2");
    const comment = commentEntry({
      id: "comment-9",
      updatedAt: 4,
      epicId: "epic-1",
      artifactId: "artifact-9",
      threadId: "thread-9",
    });

    for (const rows of [[otherTask], [otherTask, comment], []]) {
      act(() => publishCloudRows(rows));
      expect(screen.getByText("Winter menu")).toBeDefined();
      await elapse(1_000);
    }

    expect(app.titleCalls()).toHaveLength(1);
  });
});
