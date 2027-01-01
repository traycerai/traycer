import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, screen } from "@testing-library/react";
import type { HostNotificationsCloudFeedRowV117 } from "@traycer/protocol/host/notifications/contracts";
import {
  commentEntry,
  publishCloudRows,
  withoutTitles,
} from "@/components/notifications/__tests__/collaboration-feed-fixture";
import { BASE_COMPUTER_METHODS } from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import { __setBrowserDocumentHiddenForTests } from "@/lib/dom/document-visibility";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  recordTaskLoss,
  useTaskLossRegister,
} from "@/stores/epics/task-loss-register-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import {
  rowFromCloudFeedRow,
  type MergedNotificationRow,
} from "@/stores/notifications/merged-notifications";
import {
  mountTitlesApp,
  OWN_COMPUTER,
  serverTitle,
  TEAM_COMPUTER,
  UNKNOWN_OWNER_COMPUTER,
  VIEWER,
  VIEWER_CONTEXT,
  WITH_TITLES,
  type AppInput,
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

const SENTENCE = "Alice replied to a comment";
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
const OWN_APP: AppInput = { computer: OWN_COMPUTER, methods: WITH_TITLES };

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

/** The app with its list open and the computer's title on the row. */
async function mountShowingTitle() {
  serverTitle.mockReturnValue("Winter menu");
  const app = await mountApp(OWN_APP);
  await elapse(1_000);
  expect(screen.getByText("Winter menu")).toBeDefined();
  return app;
}

function expectNoTitle(): void {
  expect(screen.queryByText("Winter menu")).toBeNull();
  expect(screen.getByText("Collaboration")).toBeDefined();
}

beforeEach(() => {
  useSelectionAuthorityStore.getState().reset();
  serverTitle.mockReset();
  mocks.state.row = ROW;
});

afterEach(async () => {
  await disposeApp?.();
  disposeApp = null;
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
  it("asks the person's own computer and shows the title", async () => {
    const app = await mountShowingTitle();

    expect(app.titleCalls().map((call) => call.params)).toEqual([
      { artifacts: [{ epicId: "epic-1", artifactId: "artifact-1" }] },
    ]);
  });

  it("never asks a computer whose handshake lacked the method", async () => {
    serverTitle.mockReturnValue("Winter menu");
    const app = await mountApp({
      computer: OWN_COMPUTER,
      methods: BASE_COMPUTER_METHODS,
    });

    await elapse(1_000);

    expectNoTitle();
    expect(screen.getByText(SENTENCE)).toBeDefined();
    expect(app.titleCalls()).toEqual([]);
  });

  it("asks a computer only once the directory learns it is the person's own", async () => {
    serverTitle.mockReturnValue("Winter menu");
    const app = await mountApp({
      computer: UNKNOWN_OWNER_COMPUTER,
      methods: WITH_TITLES,
    });
    await elapse(70_000);
    expectNoTitle();
    expect(app.titleCalls()).toEqual([]);

    await app.relist(OWN_COMPUTER);
    await elapse(1_000);

    expect(screen.getByText("Winter menu")).toBeDefined();
    expect(app.titleCalls()).toHaveLength(1);
  });

  it("never asks a team's computer", async () => {
    serverTitle.mockReturnValue("Winter menu");
    const app = await mountApp({
      computer: TEAM_COMPUTER,
      methods: WITH_TITLES,
    });

    await elapse(120_000);

    expectNoTitle();
    expect(app.titleCalls()).toEqual([]);
  });

  it("drops one account's title at a switch and asks again for the next", async () => {
    const app = await mountShowingTitle();
    const answer = Promise.withResolvers<string | null>();
    serverTitle.mockReturnValue(answer.promise);

    app.switchAccount("viewer-2");
    await elapse(1_000);

    expectNoTitle();

    answer.resolve("Spring menu");
    await elapse(1_000);

    expect(screen.getByText("Spring menu")).toBeDefined();
    expect(app.titleCalls()).toHaveLength(2);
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

  it("reads nothing while the list is closed", async () => {
    const app = await mountShowingTitle();

    app.closeList();
    await elapse(600_000);

    expect(app.titleCalls()).toHaveLength(1);
  });

  it("shows no old title in a list reopened offline after more than a minute", async () => {
    const app = await mountShowingTitle();
    app.closeList();
    serverTitle.mockImplementation(offline);
    await elapse(70_000);

    app.openList();

    expectNoTitle();
    await elapse(1_000);
    expectNoTitle();
  });

  it("shows no title while a reopened list's read is still on its way", async () => {
    const app = await mountShowingTitle();
    app.closeList();
    await elapse(70_000);
    const answer = Promise.withResolvers<string | null>();
    serverTitle.mockReturnValue(answer.promise);

    app.openList();
    await elapse(5_000);

    expect(app.titleCalls()).toHaveLength(2);
    expectNoTitle();

    answer.resolve("Spring menu");
    await elapse(1_000);

    expect(screen.getByText("Spring menu")).toBeDefined();
  });

  it("drops a title a minute after its read was sent when later reads fail", async () => {
    let sentAt = 0;
    serverTitle.mockImplementation(() => {
      sentAt = Date.now();
      return "Winter menu";
    });
    await mountApp(OWN_APP);
    await elapse(1_000);
    const firstSentAt = sentAt;
    serverTitle.mockImplementation(offline);

    await elapse(firstSentAt + 59_999 - Date.now());

    expect(screen.getByText("Winter menu")).toBeDefined();

    await elapse(1);

    expectNoTitle();
  });

  it("reads at once when the computer is reachable again after failed reads", async () => {
    const app = await mountShowingTitle();
    serverTitle.mockImplementation(offline);
    await elapse(60_000);
    expectNoTitle();
    await app.relist({ ...OWN_COMPUTER, websocketUrl: null });
    await elapse(1_000);
    const before = app.titleCalls().length;
    serverTitle.mockReturnValue("Winter menu");

    await app.relist(OWN_COMPUTER);
    await elapse(1_000);

    expect(screen.getByText("Winter menu")).toBeDefined();
    expect(app.titleCalls()).toHaveLength(before + 1);
  });

  it("reads nothing while the window is hidden, and again once it is seen", async () => {
    const app = await mountShowingTitle();

    act(() => __setBrowserDocumentHiddenForTests(true));
    await elapse(600_000);

    expect(app.titleCalls()).toHaveLength(1);
    expectNoTitle();

    act(() => __setBrowserDocumentHiddenForTests(false));
    await elapse(1_000);

    expect(screen.getByText("Winter menu")).toBeDefined();
    expect(app.titleCalls()).toHaveLength(2);
  });

  it("drops a shown title as soon as the session is no longer verified", async () => {
    await mountShowingTitle();

    act(() => {
      useAuthStore.getState().setUnverifiedSession(VIEWER, VIEWER_CONTEXT);
    });

    expectNoTitle();
  });

  it("never shows an answer that arrives after the session stopped being verified", async () => {
    const answer = Promise.withResolvers<string | null>();
    serverTitle.mockReturnValue(answer.promise);
    const app = await mountApp(OWN_APP);
    await elapse(1_000);
    expect(app.titleCalls()).toHaveLength(1);

    act(() => {
      useAuthStore.getState().setUnverifiedSession(VIEWER, VIEWER_CONTEXT);
    });
    answer.resolve("Winter menu");
    await elapse(1_000);

    expectNoTitle();
  });

  it("drops a title and reads it again when the task is recorded as lost", async () => {
    const app = await mountShowingTitle();
    const answer = Promise.withResolvers<string | null>();
    serverTitle.mockReturnValue(answer.promise);

    act(() => {
      recordTaskLoss(
        { hostId: null, userId: "viewer-1" },
        ["epic-1"],
        "recheck",
      );
    });

    expectNoTitle();

    await elapse(1_000);
    answer.resolve("Spring menu");
    await elapse(1_000);

    expect(screen.getByText("Spring menu")).toBeDefined();
    expect(app.titleCalls()).toHaveLength(2);
  });

  it("drops a title and reads it again on a new notice that access was taken away", async () => {
    const app = await mountShowingTitle();
    const answer = Promise.withResolvers<string | null>();
    serverTitle.mockReturnValue(answer.promise);

    const revoked = revokedRow("revoked-1", "epic-1");

    act(() => publishCloudRows([revoked]));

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
