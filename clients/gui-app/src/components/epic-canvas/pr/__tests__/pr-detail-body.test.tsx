import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type {
  PrActivitySection,
  PrReviewThreadsSection,
  PrChecksSection,
  PrCommitsSection,
  PrDetailCore,
  PrFilesSection,
  PrLiveness,
  PrOwnerRef,
  PrSourceNotice,
  PrSourceStatus,
  PrSubscribeDetailServerFrame,
} from "@traycer/protocol/host/pr-schemas";
import { MockWsStreamClient as SharedMockWsStreamClient } from "@/components/epic-canvas/pr/__tests__/pr-stream-test-fixtures";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { WsStreamClient } from "@traycer-clients/shared/host-transport/ws-stream-client";
import { readComposerDraftSnapshot } from "@/stores/composer/composer-draft-store";
import {
  chatProjection,
  coolAllEpics,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { warmSendToTask } from "@/components/task-bots/__tests__/send-to-task";
import { tooltipTextFor } from "@/components/ui/__tests__/tooltip-probe";
import { MarkTask } from "@/components/task-bots/__tests__/mark-task";
import { useLastFocusedChatStore } from "@/stores/chat/last-focused-chat-store";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import { usePrDetailViewStore } from "@/stores/epics/pr-detail-view-store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/**
 * `PrDetailBody` component-level tests - (b) GHES/unknown-host cache-only
 * zero-live-churn, and (c) warm-cache reopen paints before first live frame.
 *
 * `usePrDetailSubscription` resolves its transport via `useTabHostId()` ->
 * `useHostStreamClientFor` (NOT the app-wide default-host
 * `StreamRuntimeContext`), so this file wraps `PrDetailBody` in a real
 * `<TabHostProvider>` and mocks `useHostStreamClientFor` directly, mirroring
 * `pr-panel-body.test.tsx`'s "fake only the WS transport" convention for the
 * list stream. `@/lib/host` is mocked too - `usePrDetailSubscription` calls
 * `useHostDirectoryEntry` / `useStreamAuthRevalidator` directly, and both
 * need a `HostRuntimeContext` provider in production; their return values
 * are discarded since `useHostStreamClientFor` ignores its args here.
 *
 * The body reads the task's chats (who it can send to, its owners' labels)
 * from the open task, so every render mounts inside a real open-task store
 * holding the chats the case gives it. Only opening a tile is stubbed.
 */

const wsStreamClientRef = vi.hoisted(() => ({
  value: null as WsStreamClient<HostStreamRpcRegistry> | null,
}));

vi.mock("@/hooks/host/use-host-stream-client-for", () => ({
  useHostStreamClientFor: () => wsStreamClientRef.value,
}));

vi.mock("@/lib/host", () => ({
  // Added when the PR detail spinner became a BOUNDED load (invariant 6):
  // past its budget it renders `TileHostLoadState`, whose Report-issue action
  // reaches the barrel's `useHostBinding`. `null` is the production shape for
  // "no binding", which that surface already handles.
  useHostBinding: () => null,
  useHostDirectory: () => ({
    onChange: () => ({ dispose() {} }),
    findById: () => null,
  }),
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
  // The Files tab reads the local diff over unary RPC. `null` is the
  // production shape for "no client yet", which the query's own guard turns
  // into an error and the tab renders as the GitHub file list - the fallback
  // these tests already assert nothing about. `PrDetailFilesTab` has its own
  // file for the diff/stale/unavailable states.
  useHostClient: () => null,
  // The SPINE, a separate export.
  useHostRuntimeClient: () => null,
}));

vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => tileNavigationMock,
}));

/**
 * `openTile` takes a single intent object (`{ node, target, ... }`);
 * structurally typed on the two `node` fields the assertions read, rather
 * than on `EpicCanvasTileRef` - the ref union's other members would force a
 * cast at the call-site read, and the point of the test is which id and kind
 * got opened, on which tab.
 */
const tileNavigationMock = vi.hoisted(() => ({
  openTile: vi.fn(
    (_intent: {
      readonly node: { readonly id: string; readonly type: string };
      readonly target: { readonly tabId?: string };
    }) => null,
  ),
}));

import { PrDetailBody } from "@/components/epic-canvas/pr/pr-detail-body";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { prQueryKeys } from "@/lib/query-keys/pr-query-keys";
import { StreamRuntimeContext } from "@/lib/host/stream-runtime-context";
import {
  __resetPrDetailSubscriptionsForTesting,
  type PrDetailSubscriptionData,
} from "@/hooks/pr/use-pr-detail-subscription";
import {
  __resetPrListSubscriptionsForTesting,
  usePrListSubscription,
} from "@/hooks/pr/use-pr-list-subscription";

type MockWsStreamClient =
  SharedMockWsStreamClient<PrSubscribeDetailServerFrame>;
// Instantiation expression: binds the shared generic class to THIS
// suite's frame type, so `new MockWsStreamClient()` needs no argument.
const MockWsStreamClient =
  SharedMockWsStreamClient<PrSubscribeDetailServerFrame>;

function VisiblePrListSubscription(props: { readonly epicId: string }): null {
  usePrListSubscription({
    hostId: "host1",
    epicId: props.epicId,
    mode: "foreground",
    enabled: true,
  });
  return null;
}

function buildPrDetailCore(overrides: Partial<PrDetailCore>): PrDetailCore {
  return {
    observedAt: 1_000,
    githubHost: "ghes.example.com",
    base: { owner: "acme", repo: "widgets", prNumber: 7 },
    prUrl: "https://ghes.example.com/acme/widgets/pull/7",
    state: "open",
    isDraft: false,
    title: "Add feature X",
    body: "Some description",
    author: { login: "octocat", avatarUrl: null },
    baseRefName: "main",
    headRefName: "feature/x",
    headRefOid: "abc123",
    additions: 10,
    deletions: 2,
    checksRollup: { success: 1, failure: 0, pending: 0, total: 1 },
    reviewDecision: null,
    reviewRequests: [],
    commentCount: 0,
    updatedAt: 1_000,
    mergedAt: null,
    repoIdentifier: { owner: "acme", repo: "widgets" },
    repoRole: "superproject",
    linkGroupKey: "/tmp/worktrees/widgets",
    owners: [],
    ...overrides,
  };
}

function buildPrChecksSection(
  overrides: Partial<PrChecksSection>,
): PrChecksSection {
  return {
    observedAt: 1_000,
    contexts: [],
    isTruncated: false,
    ...overrides,
  };
}

function buildPrActivitySection(
  overrides: Partial<PrActivitySection>,
): PrActivitySection {
  return {
    observedAt: 1_000,
    items: [],
    isTruncated: false,
    ...overrides,
  };
}

function buildPrFilesSection(
  overrides: Partial<PrFilesSection>,
): PrFilesSection {
  return {
    observedAt: 1_000,
    files: [],
    totalCount: null,
    isTruncated: false,
    ...overrides,
  };
}

function buildPrCommitsSection(
  overrides: Partial<PrCommitsSection>,
): PrCommitsSection {
  return {
    observedAt: 1_000,
    commits: [],
    totalCount: null,
    isTruncated: false,
    ...overrides,
  };
}

function buildPrReviewThreadsSection(
  overrides: Partial<PrReviewThreadsSection>,
): PrReviewThreadsSection {
  return {
    observedAt: 1_000,
    threads: [],
    isTruncated: false,
    ...overrides,
  };
}

function buildPrDetailFrame(
  overrides: Partial<{
    readonly kind: "snapshot" | "updated";
    readonly sourceStatus: PrSourceStatus;
    readonly notice: PrSourceNotice | null;
    readonly liveness: PrLiveness;
    readonly core: Partial<PrDetailCore>;
    readonly checks: Partial<PrChecksSection>;
    readonly activity: Partial<PrActivitySection>;
    readonly reviewThreads: Partial<PrReviewThreadsSection>;
    readonly files: Partial<PrFilesSection>;
    readonly commits: Partial<PrCommitsSection>;
  }>,
): PrSubscribeDetailServerFrame {
  return {
    kind: overrides.kind ?? "snapshot",
    hasBinaryPayload: false,
    sourceStatus: overrides.sourceStatus ?? "ok",
    notice: overrides.notice ?? null,
    liveness: overrides.liveness ?? "live",
    core: buildPrDetailCore(overrides.core ?? {}),
    checks: buildPrChecksSection(overrides.checks ?? {}),
    activity: buildPrActivitySection(overrides.activity ?? {}),
    reviewThreads: buildPrReviewThreadsSection(overrides.reviewThreads ?? {}),
    files: buildPrFilesSection(overrides.files ?? {}),
    commits: buildPrCommitsSection(overrides.commits ?? {}),
  };
}

function buildPrDetailSubscriptionData(
  overrides: Partial<{
    readonly sourceStatus: PrSourceStatus;
    readonly notice: PrSourceNotice | null;
    readonly liveness: PrLiveness;
    readonly core: Partial<PrDetailCore>;
    readonly checks: Partial<PrChecksSection>;
    readonly activity: Partial<PrActivitySection>;
    readonly reviewThreads: Partial<PrReviewThreadsSection>;
    readonly files: Partial<PrFilesSection>;
    readonly commits: Partial<PrCommitsSection>;
  }>,
): PrDetailSubscriptionData {
  return {
    sourceStatus: overrides.sourceStatus ?? "ok",
    notice: overrides.notice ?? null,
    liveness: overrides.liveness ?? "live",
    core: buildPrDetailCore(overrides.core ?? {}),
    checks: buildPrChecksSection(overrides.checks ?? {}),
    activity: buildPrActivitySection(overrides.activity ?? {}),
    reviewThreads: buildPrReviewThreadsSection(overrides.reviewThreads ?? {}),
    files: buildPrFilesSection(overrides.files ?? {}),
    commits: buildPrCommitsSection(overrides.commits ?? {}),
  };
}

/**
 * A task's chats, in the order the task panel lists its bots: the retired bot
 * was added first, so a send that took "the first bot" without skipping
 * archived ones would land there.
 */
const RETIRED_BOT = chatProjection("bot-retired", {
  title: "Retired bot",
  chatKind: "bot",
  createdAt: 1,
  archivedAt: 9,
});
const RELEASE_HELPER = chatProjection("bot-release", {
  title: "Release helper",
  chatKind: "bot",
  createdAt: 2,
});
const DESIGNER = chatProjection("bot-designer", {
  title: "Designer",
  chatKind: "bot",
  createdAt: 3,
});
const CHANGELOG_THREAD = chatProjection("thread-changelog", {
  title: "Changelog thread",
  chatKind: "thread",
  threadOf: RELEASE_HELPER.id,
  createdAt: 4,
});
/** A worker of the Designer bot: a chat with no message box. */
const TEST_FIXER = chatProjection("worker-fixer", {
  title: "Test fixer",
  chatKind: "agent",
  parentId: DESIGNER.id,
  createdAt: 5,
});

const FAILING_CHECK: PrChecksSection["contexts"][number] = {
  name: "pre-commit",
  workflowName: "Run Pre-commit",
  event: "pull_request",
  appName: "GitHub Actions",
  appLogoUrl: null,
  description: null,
  status: "completed",
  conclusion: "failure",
  detailsUrl: "https://ci/pre-commit",
};

const CHANGES_REQUESTED_REVIEW: PrActivitySection["items"][number] = {
  kind: "review",
  id: "review-1",
  author: { login: "coderabbitai", avatarUrl: null },
  body: "Actionable comments posted: 1",
  state: "changes_requested",
  createdAt: 2_000,
};

/**
 * The COMPOSED check name, exactly as the Checks tab shows it. `pre-commit`
 * alone is the job name, which a reusable workflow reports identically for
 * every job it runs.
 */
const FAILING_CHECK_NAME = "Run Pre-commit / pre-commit (pull_request)";
const FAILING_CHECK_QUOTE = `check ${FAILING_CHECK_NAME}`;

/** What the two attention rows say they are about, in the order they list. */
const QUEUE_ROW_HEADLINES = [FAILING_CHECK_NAME, CHANGES_REQUESTED_REVIEW.body];

function ownedBy(chat: ChatProjection): PrOwnerRef {
  return { ownerId: chat.id, ownerKind: "chat" };
}

function draftText(epicId: string, chat: ChatProjection): string {
  return JSON.stringify(
    readComposerDraftSnapshot({ epicId, chatId: chat.id }).content,
  );
}

/**
 * An attention row, found by its headline: every row's Send to button names
 * the same recipient, so the row's name is the only way to tell them apart.
 */
function queueRow(index: number): HTMLElement {
  return screen.getByRole("group", { name: QUEUE_ROW_HEADLINES[index] });
}

/** A Send to button's main part: "Send to", the recipient's mark, its name. */
function sendToButtonName(recipientTitle: string): RegExp {
  return new RegExp(`^Send to\\s*${recipientTitle}$`, "u");
}

function pickFromRowArrow(rowIndex: number, recipient: ChatProjection): void {
  fireEvent.pointerDown(
    within(queueRow(rowIndex)).getByRole("button", {
      name: "Choose who to send to",
    }),
    { button: 0, ctrlKey: false },
  );
  fireEvent.click(
    screen.getByRole("menuitem", { name: new RegExp(recipient.title, "u") }),
  );
}

describe("PrDetailBody", () => {
  let queryClient: QueryClient;
  let mockWsStreamClient: MockWsStreamClient;

  interface RenderProps {
    readonly epicId: string;
    readonly githubHost: string;
    readonly owner: string;
    readonly repo: string;
    readonly prNumber: number;
    readonly isActive: boolean;
    /** The chats of the open task the body is mounted in. */
    readonly chats: ReadonlyArray<ChatProjection>;
  }

  const renderBody = (props: RenderProps): OpenEpicStoreHandle => {
    const task = warmSendToTask(props.epicId, props.chats);
    render(
      <QueryClientProvider client={queryClient}>
        <MarkTask handle={task}>
          <TabHostProvider hostId="host1">
            <PrDetailBody
              epicId={props.epicId}
              viewTabId="tab-1"
              githubHost={props.githubHost}
              owner={props.owner}
              repo={props.repo}
              prNumber={props.prNumber}
              isActive={props.isActive}
            />
          </TabHostProvider>
        </MarkTask>
      </QueryClientProvider>,
    );
    return task;
  };

  const renderBodyWithVisibleList = (props: RenderProps): void => {
    const task = warmSendToTask(props.epicId, props.chats);
    render(
      <QueryClientProvider client={queryClient}>
        <StreamRuntimeContext.Provider
          value={{
            wsStreamClient: mockWsStreamClient,
            hostId: "host1",
            retain: null,
          }}
        >
          <MarkTask handle={task}>
            <VisiblePrListSubscription epicId={props.epicId} />
            <TabHostProvider hostId="host1">
              <PrDetailBody
                epicId={props.epicId}
                viewTabId="tab-1"
                githubHost={props.githubHost}
                owner={props.owner}
                repo={props.repo}
                prNumber={props.prNumber}
                isActive={props.isActive}
              />
            </TabHostProvider>
          </MarkTask>
        </StreamRuntimeContext.Provider>
      </QueryClientProvider>,
    );
  };

  beforeEach(() => {
    __resetPrDetailSubscriptionsForTesting();
    __resetPrListSubscriptionsForTesting();
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    mockWsStreamClient = new MockWsStreamClient();
    wsStreamClientRef.value = mockWsStreamClient;
  });

  afterEach(() => {
    cleanup();
    coolAllEpics();
    __resetPrDetailSubscriptionsForTesting();
    __resetPrListSubscriptionsForTesting();
    queryClient.clear();
    wsStreamClientRef.value = null;
    tileNavigationMock.openTile.mockClear();
    useNewConversationModalOpenStore.getState().close();
    useLastFocusedChatStore.setState({ chatIdByEpicId: {} });
    usePrDetailViewStore.setState(usePrDetailViewStore.getInitialState(), true);
  });

  it("sends only one detail refresh frame while a PR list is visible", async () => {
    renderBodyWithVisibleList({
      epicId: "epic-1",
      githubHost: "github.com",
      owner: "acme",
      repo: "widgets",
      prNumber: 7,
      isActive: true,
      chats: [],
    });

    await waitFor(() => {
      expect(mockWsStreamClient.subscribeCallCount).toBe(2);
    });
    const detailSession = mockWsStreamClient.getSession("pr.subscribeDetail", {
      epicId: "epic-1",
      githubHost: "github.com",
      owner: "acme",
      repo: "widgets",
      prNumber: 7,
    });
    const listSession = mockWsStreamClient.getSession(
      "pr.subscribeListForEpic",
      { epicId: "epic-1", mode: "foreground" },
    );
    expect(detailSession).toBeDefined();
    expect(listSession).toBeDefined();
    if (detailSession === undefined || listSession === undefined) return;

    detailSession.emitFrame(buildPrDetailFrame({}));
    await screen.findByTestId("pr-detail-body");
    fireEvent.click(screen.getByTestId("pr-detail-refresh"));

    await waitFor(() => {
      expect(detailSession.sentClientFrames).toEqual([
        { kind: "refresh", hasBinaryPayload: false },
      ]);
    });
    expect(listSession.sentClientFrames).toEqual([]);
    expect(mockWsStreamClient.subscribeCallCount).toBe(2);
  });

  it("(b) GHES/unknown-host cache-only PR shows Not live, refresh sends exactly one client frame with zero new subscribe calls, and a cache-only re-emit updates content without a new subscribe", async () => {
    renderBody({
      epicId: "epic-1",
      githubHost: "ghes.example.com",
      owner: "acme",
      repo: "widgets",
      prNumber: 7,
      isActive: true,
      chats: [],
    });

    await waitFor(() => {
      expect(mockWsStreamClient.subscribeCallCount).toBe(1);
    });
    const session = mockWsStreamClient.getSession("pr.subscribeDetail", {
      epicId: "epic-1",
      githubHost: "ghes.example.com",
      owner: "acme",
      repo: "widgets",
      prNumber: 7,
    });
    expect(session).toBeDefined();
    if (session === undefined) return;

    session.emitFrame(
      buildPrDetailFrame({
        sourceStatus: "cached",
        liveness: "cache-only",
        core: { title: "Initial title" },
      }),
    );

    await screen.findByTestId("pr-detail-body");
    expect(screen.getByTestId("pr-detail-not-live")).toBeTruthy();
    expect(screen.getByText(/Initial title/)).toBeTruthy();

    fireEvent.click(screen.getByTestId("pr-detail-refresh"));

    await waitFor(() => {
      expect(session.sentClientFrames).toHaveLength(1);
    });
    expect(session.sentClientFrames[0]).toEqual({
      kind: "refresh",
      hasBinaryPayload: false,
    });
    // Refresh reuses the existing session - it must not open a second stream.
    expect(mockWsStreamClient.subscribeCallCount).toBe(1);

    // Simulate the host's cache-only re-emit contract: the GHES/unknown-host
    // policy never runs a live sweep for this PR, it only re-serves the
    // cached facts in response to the refresh request.
    session.emitFrame(
      buildPrDetailFrame({
        kind: "updated",
        sourceStatus: "cached",
        liveness: "cache-only",
        core: { title: "Refreshed title" },
      }),
    );

    await screen.findByText(/Refreshed title/);
    expect(screen.getByTestId("pr-detail-not-live")).toBeTruthy();
    expect(mockWsStreamClient.subscribeCallCount).toBe(1);
  });

  it("(c) warm-cache reopen paints pr-detail-body immediately from the pre-seeded query cache - pr-detail-loading never appears on first paint", async () => {
    queryClient.setQueryData(
      prQueryKeys.detail({
        hostId: "host1",
        epicId: "epic-2",
        githubHost: "github.com",
        owner: "acme",
        repo: "widgets",
        prNumber: 42,
      }),
      buildPrDetailSubscriptionData({
        sourceStatus: "ok",
        liveness: "live",
        core: { title: "Warm cached title" },
      }),
    );

    renderBody({
      epicId: "epic-2",
      githubHost: "github.com",
      owner: "acme",
      repo: "widgets",
      prNumber: 42,
      isActive: true,
      chats: [],
    });

    // First paint must already show the warm data - assert synchronously
    // right after render, before any server frame is emitted, so the
    // loading spinner is caught absent on the FIRST render rather than
    // merely absent "eventually".
    expect(screen.queryByTestId("pr-detail-loading")).toBeNull();
    expect(screen.getByTestId("pr-detail-body")).toBeTruthy();
    expect(screen.getByText(/Warm cached title/)).toBeTruthy();

    // The hook still opens its own session (it always does), but no server
    // frame has been emitted yet - the paint above came from the pre-seeded
    // cache, not a fast frame race.
    await waitFor(() => {
      expect(mockWsStreamClient.subscribeCallCount).toBe(1);
    });
    expect(screen.getByTestId("pr-detail-body")).toBeTruthy();
    expect(screen.queryByTestId("pr-detail-loading")).toBeNull();
  });

  it("leads Overview with the attention queue and routes files, commits and comments to their own tabs, all in one reading column", async () => {
    renderBody({
      epicId: "epic-3",
      githubHost: "github.com",
      owner: "acme",
      repo: "widgets",
      prNumber: 9,
      isActive: true,
      chats: [],
    });
    await waitFor(() => {
      expect(mockWsStreamClient.subscribeCallCount).toBe(1);
    });
    const session = mockWsStreamClient.getSession("pr.subscribeDetail", {
      epicId: "epic-3",
      githubHost: "github.com",
      owner: "acme",
      repo: "widgets",
      prNumber: 9,
    });
    expect(session).toBeDefined();
    if (session === undefined) return;

    session.emitFrame(
      buildPrDetailFrame({
        core: { base: { owner: "acme", repo: "widgets", prNumber: 9 } },
        activity: {
          items: [
            {
              kind: "comment",
              id: "c1",
              author: { login: "octocat", avatarUrl: null },
              body: "later comment",
              createdAt: 2_000,
            },
          ],
        },
        commits: {
          commits: [
            {
              oid: "abcdef1234567890",
              messageHeadline: "feat: first commit",
              author: null,
              authorName: "Git Author",
              committedAt: 1_000,
            },
          ],
          totalCount: 1,
          isTruncated: false,
        },
        files: {
          files: [
            {
              path: "src/app.ts",
              additions: 4,
              deletions: 1,
              changeType: "modified",
            },
          ],
          totalCount: 1,
          isTruncated: false,
        },
      }),
    );

    await screen.findByTestId("pr-detail-body");

    // Overview leads with the attention queue, not the description: the first
    // question a PR has to answer is whether it can land.
    expect(screen.getByTestId("pr-detail-queue")).toBeTruthy();
    expect(screen.getByTestId("pr-detail-description-section")).toBeTruthy();
    // Reference material is behind its tab, so Overview stays one screen.
    expect(screen.queryByTestId("pr-detail-files")).toBeNull();
    expect(screen.queryByTestId("pr-detail-commit-item")).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: /Files/ }));
    expect(screen.getByTestId("pr-detail-files")).toBeTruthy();
    expect(screen.getByText("src/app.ts")).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: /Commits/ }));
    const commit = screen.getByTestId("pr-detail-commit-item");
    expect(commit.textContent).toContain("feat: first commit");
    expect(commit.textContent).toContain("abcdef1");
    // Commits carries commits only; the comment belongs to Feedback.
    expect(screen.queryByTestId("pr-detail-activity-item")).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: /Feedback/ }));
    expect(screen.getByTestId("pr-detail-activity-item").textContent).toContain(
      "later comment",
    );
    expect(screen.queryByTestId("pr-detail-commit-item")).toBeNull();
  });

  it("pins the title and the tab strip, and lets the meta lines scroll away", async () => {
    // Scrolling a 300-file diff, the two things a reader keeps reaching for
    // are "which PR is this" and "which section" - and only those. The author,
    // branch flow and freshness lines are read once on open, so spending four
    // lines of every viewport on them would be the wrong trade.
    renderBody({
      epicId: "epic-sticky",
      githubHost: "github.com",
      owner: "acme",
      repo: "widgets",
      prNumber: 21,
      isActive: true,
      chats: [],
    });
    await waitFor(() => {
      expect(mockWsStreamClient.subscribeCallCount).toBe(1);
    });
    const session = mockWsStreamClient.getSession("pr.subscribeDetail", {
      epicId: "epic-sticky",
      githubHost: "github.com",
      owner: "acme",
      repo: "widgets",
      prNumber: 21,
    });
    expect(session).toBeDefined();
    if (session === undefined) return;
    session.emitFrame(
      buildPrDetailFrame({
        core: { base: { owner: "acme", repo: "widgets", prNumber: 21 } },
      }),
    );
    await screen.findByTestId("pr-detail-body");

    const bar = screen.getByTestId("pr-detail-sticky-bar");
    expect(bar.className).toContain("sticky");
    expect(bar.className).toContain("top-0");
    // A transparent sticky bar lets content scroll visibly through it.
    expect(bar.className).toContain("bg-canvas");

    // Every pinned thing lives INSIDE the one bar, so the strip needs no
    // hard-coded offset for a title that can wrap.
    expect(bar.contains(screen.getByTestId("pr-detail-tabs"))).toBe(true);
    // The merge line stays pinned too: the base branch is what every hunk in
    // the diff below is being compared against.
    expect(bar.contains(screen.getByTestId("pr-detail-merge-line"))).toBe(true);
    // ...while the reference lines are not in the bar at all - the diffstat,
    // comment count and freshness moved into the always-visible context card,
    // because a pinned bar has to earn every line it spends and those are
    // consulted once rather than re-read while scrolling.
    expect(bar.textContent).not.toContain("comment");
    expect(screen.queryByTestId("pr-detail-header-meta")).toBeNull();
  });

  it("keeps one reading column across every tab, so switching tabs never re-lays-out the document", async () => {
    renderBody({
      epicId: "epic-4",
      githubHost: "github.com",
      owner: "acme",
      repo: "widgets",
      prNumber: 11,
      isActive: true,
      chats: [],
    });
    await waitFor(() => {
      expect(mockWsStreamClient.subscribeCallCount).toBe(1);
    });
    const session = mockWsStreamClient.getSession("pr.subscribeDetail", {
      epicId: "epic-4",
      githubHost: "github.com",
      owner: "acme",
      repo: "widgets",
      prNumber: 11,
    });
    expect(session).toBeDefined();
    if (session === undefined) return;

    session.emitFrame(
      buildPrDetailFrame({
        core: { base: { owner: "acme", repo: "widgets", prNumber: 11 } },
      }),
    );
    await screen.findByTestId("pr-detail-body");

    // Files and Checks used to opt into a full-bleed container and shift the
    // whole document sideways on every tab switch.
    const shellClasses = (): string =>
      screen.getByTestId("pr-detail-shell").className;
    const overview = shellClasses();
    expect(overview).toContain("max-w-3xl");

    // Driven by ROLE: the switch is the user-facing interaction, so it should
    // go through the accessible name. `getByTestId` stays for the class
    // assertions below, which have no role to hang off.
    for (const tab of [/Feedback/, /Files/, /Checks/, /Commits/] as const) {
      fireEvent.click(screen.getByRole("tab", { name: tab }));
      expect(shellClasses()).toBe(overview);
    }

    // jsdom does not evaluate container queries, so the card renders here
    // whatever the threshold is. What IS checkable is the threshold itself -
    // and that is the thing that broke twice. It was derived from the column
    // width alone (1520, then 1400) and both times landed at or above the
    // ~1400px a maximised window with the PR panel open actually measures, so
    // the card never appeared once. This ceiling is not arithmetic; it is the
    // observation, and it is what the arithmetic has to come in under.
    const card = screen.getByTestId("pr-detail-card-gutter");
    const threshold = /@min-\[(\d+)px\]/.exec(card.className)?.[1] ?? null;
    expect(threshold).not.toBeNull();
    expect(Number(threshold)).toBeLessThanOrEqual(1300);

    // The card and the shell's wider cap are one switch. If the card appears
    // without the extra width the row squeezes the prose; if the width appears
    // without the card the measure just gets too long. Neither throws.
    const shellThreshold =
      /@min-\[(\d+)px\]:max-w-/.exec(overview)?.[1] ?? null;
    expect(shellThreshold).toBe(threshold);
  });

  it("caps the card's width fluidly instead of forcing a bare fixed width", async () => {
    // `shrink-0` alone made this a hard-coded 18rem regardless of how much
    // room the flex row actually had. `w-full max-w-[min(24vw,18rem)]` lets
    // the item size down to whatever space remains rather than overflowing
    // it, and pairs the rem ceiling with a viewport term so the cap is not a
    // fixed layout dimension.
    renderBody({
      epicId: "epic-width",
      githubHost: "github.com",
      owner: "acme",
      repo: "widgets",
      prNumber: 31,
      isActive: true,
      chats: [],
    });
    await waitFor(() => {
      expect(mockWsStreamClient.subscribeCallCount).toBe(1);
    });
    const session = mockWsStreamClient.getSession("pr.subscribeDetail", {
      epicId: "epic-width",
      githubHost: "github.com",
      owner: "acme",
      repo: "widgets",
      prNumber: 31,
    });
    expect(session).toBeDefined();
    if (session === undefined) return;
    session.emitFrame(
      buildPrDetailFrame({
        core: { base: { owner: "acme", repo: "widgets", prNumber: 31 } },
      }),
    );
    await screen.findByTestId("pr-detail-body");

    const gutterClasses = screen.getByTestId("pr-detail-card-gutter").className;
    expect(gutterClasses).toContain("w-full");
    expect(gutterClasses).toContain("max-w-[min(24vw,18rem)]");
    // The ceiling must stay a MAX, never a fixed width, and must keep its
    // viewport term rather than regressing to a bare rem cap.
    expect(gutterClasses).not.toMatch(/(?<!max-)w-\[min\(24vw,18rem\)\]/);
    expect(gutterClasses).not.toContain("max-w-[18rem]");
  });

  it("gives the active tab's content a tabpanel wired back to its tab button", async () => {
    renderBody({
      epicId: "epic-tabpanel",
      githubHost: "github.com",
      owner: "acme",
      repo: "widgets",
      prNumber: 41,
      isActive: true,
      chats: [],
    });
    await waitFor(() => {
      expect(mockWsStreamClient.subscribeCallCount).toBe(1);
    });
    const session = mockWsStreamClient.getSession("pr.subscribeDetail", {
      epicId: "epic-tabpanel",
      githubHost: "github.com",
      owner: "acme",
      repo: "widgets",
      prNumber: 41,
    });
    expect(session).toBeDefined();
    if (session === undefined) return;
    session.emitFrame(
      buildPrDetailFrame({
        core: { base: { owner: "acme", repo: "widgets", prNumber: 41 } },
      }),
    );
    await screen.findByTestId("pr-detail-body");

    const panel = screen.getByRole("tabpanel");
    expect(panel.id).toBe("pr-detail-tabpanel-overview");
    expect(panel.getAttribute("aria-labelledby")).toBe(
      "pr-detail-tab-trigger-overview",
    );

    // Regex, not an exact string: a tab's accessible name also carries its
    // count badge (e.g. "Files 324"), which is deliberately not aria-hidden.
    fireEvent.click(screen.getByRole("tab", { name: /Files/ }));
    const filesPanel = screen.getByRole("tabpanel");
    expect(filesPanel.id).toBe("pr-detail-tabpanel-files");
    expect(filesPanel.getAttribute("aria-labelledby")).toBe(
      "pr-detail-tab-trigger-files",
    );
    expect(
      document
        .getElementById("pr-detail-tab-trigger-files")
        ?.getAttribute("aria-controls"),
    ).toBe(filesPanel.id);
  });

  describe("Send to", () => {
    /**
     * Opens the pull request in a task holding `chats`, with a failing check
     * and a changes-requested review as its two attention rows, a file, and
     * `owners` as the chats whose worktrees made the branch.
     */
    async function openPullRequest(args: {
      readonly epicId: string;
      readonly chats: ReadonlyArray<ChatProjection>;
      readonly owners: ReadonlyArray<PrOwnerRef>;
    }): Promise<OpenEpicStoreHandle> {
      const task = renderBody({
        epicId: args.epicId,
        githubHost: "github.com",
        owner: "acme",
        repo: "widgets",
        prNumber: 21,
        isActive: true,
        chats: args.chats,
      });
      await waitFor(() => {
        expect(mockWsStreamClient.subscribeCallCount).toBe(1);
      });
      const session = mockWsStreamClient.getSession("pr.subscribeDetail", {
        epicId: args.epicId,
        githubHost: "github.com",
        owner: "acme",
        repo: "widgets",
        prNumber: 21,
      });
      if (session === undefined) throw new Error("no detail stream opened");
      session.emitFrame(
        buildPrDetailFrame({
          core: {
            base: { owner: "acme", repo: "widgets", prNumber: 21 },
            owners: [...args.owners],
          },
          checks: { contexts: [FAILING_CHECK] },
          activity: { items: [CHANGES_REQUESTED_REVIEW] },
          files: {
            files: [
              {
                path: "src/app.ts",
                additions: 4,
                deletions: 1,
                changeType: "modified",
              },
            ],
            totalCount: 1,
          },
        }),
      );
      await screen.findByTestId("pr-detail-queue");
      return task;
    }

    it("quotes the failing CHECK, not the generic PR overview", async () => {
      // The queue keys check rows on `prCheckContextKey(context, index)`, which
      // is the details URL when there is one. Matching on `entry.name` instead
      // never hit, so every send silently pasted the overview quote and the
      // reader lost the one fact they asked for - which check failed.
      await openPullRequest({
        epicId: "epic-send-check",
        chats: [RELEASE_HELPER],
        owners: [],
      });

      fireEvent.click(
        within(queueRow(0)).getByRole("button", {
          name: sendToButtonName("Release helper"),
        }),
      );

      const draft = draftText("epic-send-check", RELEASE_HELPER);
      expect(draft).toContain(FAILING_CHECK_QUOTE);
      expect(draft).toContain("https://ci/pre-commit");
    });

    it("sends a worker's pull request to the bot behind the worker, and opens that bot's chat", async () => {
      // The Designer is the SECOND bot: naming the worker, or the first bot,
      // would both be wrong here.
      const epicId = "epic-send-worker";
      await openPullRequest({
        epicId,
        chats: [RELEASE_HELPER, DESIGNER, TEST_FIXER],
        owners: [ownedBy(TEST_FIXER)],
      });

      fireEvent.click(
        within(queueRow(0)).getByRole("button", {
          name: sendToButtonName("Designer"),
        }),
      );

      expect(draftText(epicId, DESIGNER)).toContain("pre-commit");
      expect(draftText(epicId, RELEASE_HELPER)).not.toContain("pre-commit");
      expect(draftText(epicId, TEST_FIXER)).not.toContain("pre-commit");
      // Writing to a draft whose tab is not the visible one would look exactly
      // like a dead button, so the row finishes by showing the chat.
      expect(tileNavigationMock.openTile).toHaveBeenCalledTimes(1);
      const [intent] = tileNavigationMock.openTile.mock.calls[0];
      expect(intent.target).toEqual({ tabId: "tab-1" });
      expect(intent.node.id).toBe(DESIGNER.id);
      expect(intent.node.type).toBe("chat");
    });

    it.each([
      ["a bot", DESIGNER],
      ["a thread", CHANGELOG_THREAD],
    ])(
      "names the chat that made the branch when it is %s",
      async (_kind, owner) => {
        await openPullRequest({
          epicId: "epic-send-owner",
          chats: [RELEASE_HELPER, DESIGNER, CHANGELOG_THREAD],
          owners: [ownedBy(owner)],
        });

        expect(
          within(queueRow(0)).getByRole("button", {
            name: sendToButtonName(owner.title),
          }),
        ).toBeTruthy();
      },
    );

    it.each([
      ["the recipient used last", DESIGNER, "Designer"],
      // The archived bot was the last used: it is never named, so the first
      // bot of the task is.
      ["the first bot", RETIRED_BOT, "Release helper"],
    ])(
      "falls to %s when the chat that made the branch is archived or gone",
      async (_fallback, lastUsed, named) => {
        const epicId = "epic-send-fallback";
        useLastFocusedChatStore
          .getState()
          .recordFocusedChat(epicId, lastUsed.id);
        await openPullRequest({
          epicId,
          chats: [RETIRED_BOT, RELEASE_HELPER, DESIGNER],
          owners: [
            ownedBy(RETIRED_BOT),
            { ownerId: "deleted", ownerKind: "chat" },
          ],
        });

        expect(
          within(queueRow(0)).getByRole("button", {
            name: sendToButtonName(named),
          }),
        ).toBeTruthy();
      },
    );

    it("sends a row to the recipient picked from its arrow, and every row and quote button names it from then on", async () => {
      const epicId = "epic-send-pick";
      await openPullRequest({
        epicId,
        chats: [RELEASE_HELPER, DESIGNER],
        owners: [],
      });
      expect(
        within(queueRow(1)).getByRole("button", {
          name: sendToButtonName("Release helper"),
        }),
      ).toBeTruthy();

      pickFromRowArrow(0, DESIGNER);

      expect(draftText(epicId, DESIGNER)).toContain("pre-commit");
      expect(draftText(epicId, RELEASE_HELPER)).not.toContain("pre-commit");
      expect(tileNavigationMock.openTile).toHaveBeenCalledTimes(1);
      const [intent] = tileNavigationMock.openTile.mock.calls[0];
      expect(intent.node.id).toBe(DESIGNER.id);
      expect(
        within(queueRow(1)).getByRole("button", {
          name: sendToButtonName("Designer"),
        }),
      ).toBeTruthy();
      expect(
        screen.getByRole("button", {
          name: "Quote the description to Designer",
        }),
      ).toBeTruthy();
    });

    it("keeps naming the recipient a row's main part sent to, after another bot's message box is used", async () => {
      const epicId = "epic-send-main-part";
      useLastFocusedChatStore.getState().recordFocusedChat(epicId, DESIGNER.id);
      await openPullRequest({
        epicId,
        chats: [RELEASE_HELPER, DESIGNER],
        owners: [],
      });

      fireEvent.click(
        within(queueRow(0)).getByRole("button", {
          name: sendToButtonName("Designer"),
        }),
      );
      act(() => {
        useLastFocusedChatStore
          .getState()
          .recordFocusedChat(epicId, RELEASE_HELPER.id);
      });

      expect(
        within(queueRow(1)).getByRole("button", {
          name: sendToButtonName("Designer"),
        }),
      ).toBeTruthy();
    });

    it("stops naming a picked recipient once it is archived", async () => {
      // The pick is kept as an id and read back through the task's
      // recipients, so a chat that leaves them cannot stay the target.
      const epicId = "epic-send-pick-archived";
      const task = await openPullRequest({
        epicId,
        chats: [RELEASE_HELPER, DESIGNER],
        owners: [],
      });
      pickFromRowArrow(0, DESIGNER);
      expect(
        within(queueRow(0)).getByRole("button", {
          name: sendToButtonName("Designer"),
        }),
      ).toBeTruthy();

      act(() => {
        task.store.setState((state) => ({
          chats: {
            ...state.chats,
            byId: {
              ...state.chats.byId,
              [DESIGNER.id]: { ...DESIGNER, archivedAt: 9 },
            },
          },
        }));
      });

      expect(
        within(queueRow(0)).getByRole("button", {
          name: sendToButtonName("Release helper"),
        }),
      ).toBeTruthy();
    });

    it("reads New bot on a task with no recipient, and takes the quote to the new-conversation draft", async () => {
      // The task's only bot is archived and its only other chat is a worker:
      // neither is somewhere to send.
      const epicId = "epic-send-no-recipient";
      await openPullRequest({
        epicId,
        chats: [RETIRED_BOT, { ...TEST_FIXER, parentId: RETIRED_BOT.id }],
        owners: [ownedBy(TEST_FIXER)],
      });

      fireEvent.click(
        within(queueRow(1)).getByRole("button", { name: "New bot" }),
      );

      expect(useNewConversationModalOpenStore.getState().request).toEqual({
        epicId,
        tabId: "tab-1",
        placement: null,
        parentId: null,
        hostId: null,
      });
      // The second row's own item, not the first row's.
      const draft = JSON.stringify(
        useNewConversationModalStore.getState().draftPatchesByEpicId[epicId]
          ?.content,
      );
      expect(draft).toContain(CHANGES_REQUESTED_REVIEW.body);
      expect(draft).not.toContain(FAILING_CHECK_QUOTE);
      expect(tileNavigationMock.openTile).not.toHaveBeenCalled();
    });

    it("quotes from the small buttons into the named recipient's draft, without opening its chat", async () => {
      const epicId = "epic-send-quote";
      await openPullRequest({
        epicId,
        chats: [RELEASE_HELPER, DESIGNER],
        owners: [ownedBy(DESIGNER)],
      });

      const quoteDescription = screen.getByRole("button", {
        name: "Quote the description to Designer",
      });
      // The chat stays closed, so the hover hint is where a sighted person
      // learns which bot the quote went to.
      expect(tooltipTextFor(quoteDescription)).toBe(
        "Quote the description to Designer",
      );
      fireEvent.click(quoteDescription);
      fireEvent.click(screen.getByRole("tab", { name: /Feedback/ }));
      fireEvent.click(
        screen.getByRole("button", {
          name: "Quote coderabbitai's review to Designer",
        }),
      );
      fireEvent.click(screen.getByRole("tab", { name: /Files/ }));
      const quoteFile = screen.getByRole("button", {
        name: "Quote src/app.ts to Designer",
      });
      expect(tooltipTextFor(quoteFile)).toBe("Quote src/app.ts to Designer");
      fireEvent.click(quoteFile);

      const draft = draftText(epicId, DESIGNER);
      expect(draft).toContain("Some description");
      expect(draft).toContain("Actionable comments posted: 1");
      expect(draft).toContain("src/app.ts");
      expect(draftText(epicId, RELEASE_HELPER)).not.toContain("src/app.ts");
      // These are for stacking context before going: yanking the tab away
      // mid-collection would be its own bug.
      expect(tileNavigationMock.openTile).not.toHaveBeenCalled();
    });

    it("disables the description's quote button and hides the file's while the task has no recipient", async () => {
      await openPullRequest({
        epicId: "epic-send-quote-none",
        chats: [],
        owners: [],
      });

      expect(
        screen
          .getByRole<HTMLButtonElement>("button", {
            name: "Quote the description",
          })
          .hasAttribute("disabled"),
      ).toBe(true);
      fireEvent.click(screen.getByRole("tab", { name: /Files/ }));
      expect(screen.getByText("src/app.ts")).toBeTruthy();
      expect(screen.queryByTestId("pr-detail-file-quote")).toBeNull();
    });
  });
});
