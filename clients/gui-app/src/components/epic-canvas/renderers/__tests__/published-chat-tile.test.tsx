import { useChangeHostDialogStore } from "@/stores/chats/change-host-dialog-store";
import {
  appHost,
  chatTileSessionViewCalls,
  cloudChatList,
  collaboratorList,
  deadTileBannerContainerProps,
  environments,
  fixtureState,
  installPublishedChatTileHooks,
  mockUseChatReplicaRead,
  mockUseCloudChatTranscript,
  mockUseHostReachability,
  NODE,
  OFFLINE_OWNER_ROW,
  readyState,
  readyStateWithCreator,
  realDirectory,
  refusedCorrupt,
  refusedUnpublished,
  render,
  replicaAbsent,
  replicaFailed,
  replicaNotFetched,
  replicaOk,
  replicaOkWithUnreadableBlock,
  runtime,
  runtimeClient,
  SAME_HOST_NODE,
  sandboxSurface,
  transcriptQueryTestState,
  type MockHostReachability,
} from "./published-chat-tile-test-support";

import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
  type RenderResult,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  evictChatTileLoadEpisodes,
  recordChatTileLoadEpisode,
} from "@/stores/chats/chat-tile-load-waits";
import { SubstitutedChatOccurrenceContext } from "../use-chat-tile-load-wait";
import { CHAT_LOAD_DEADLINE_MS } from "../chat-pre-content";
import type { ReactNode } from "react";
import {
  advanceLegendListTime,
  installLegendListTestClock,
  installLegendListViewportMetrics,
  restoreLegendListTestClock,
  setLegendListScrollContainerScrollHeightOverride,
} from "@/components/chat/__tests__/legend-list-test-environment";
import {
  assistantMessage,
  FIRST_COHORT,
  IDENTITY,
  SECOND_COHORT,
  userMessage,
} from "@traycer-clients/shared/cloud-chat/__tests__/__fixtures__/published-cloud-chat";
import type { CollaboratorEntry } from "@traycer/protocol/host/epic/unary-schemas";
import type {
  EnvironmentHostRecordV12,
  EnvironmentListResponse,
} from "@traycer/protocol/host/environment/contracts";
import {
  recordNegotiatedHostManifest,
  recordNegotiatedHostMethods,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { manifestOf } from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import { installHostConnectionRegistrySource } from "@traycer-clients/shared/host-client/host-connection-registry";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  remoteEntry,
  sandboxFacts,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import {
  mountTeamPage,
  personalPoolSource,
  requireTeamHostBinding,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { UNNAMED_HOST_LABEL } from "@/hooks/agent/use-host-reachability";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { PublishedChatTileRef } from "@/stores/epics/canvas/types";
import { TestRouterProvider } from "@/__tests__/with-test-router";
import { PublishedChatTile } from "@/components/epic-canvas/renderers/published-chat-tile";
import { cloudRowOwnedBy } from "@/lib/chats/__tests__/cloud-row-fixtures";
import { QualifiedPublishedCopyContext } from "@/lib/chats/chat-open-expectations";
import {
  recordHostOlderThanDataRefusal,
  resetHostOlderThanDataRefusalsForTests,
} from "@/lib/chats/host-older-than-data-refusals";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  EpicSessionHostClientContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import type { ChatSandboxState } from "@/lib/sandboxes/chat-sandbox-state";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import type { CloudChatTranscriptState } from "@/lib/chats/cloud-chat-transcript-state";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { TaskHostRow } from "@traycer/protocol/host/task-host-summary";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";

installPublishedChatTileHooks(undefined);

async function publishedListingForNode(): Promise<CloudChatSummary> {
  const state = await readyStateWithCreator(null);
  if (state.kind !== "ready" || state.read.chat === null)
    throw new Error("expected a published listing");
  return {
    ...state.read.chat,
    identity: {
      taskId: NODE.taskId,
      chatId: NODE.chatId,
      ownerUserId: NODE.ownerUserId,
    },
    ownerHostId: NODE.ownerHostId,
    runSettingsSummary: "codex",
  };
}

describe("PublishedChatTile - doc-replica fallback", () => {
  it.each([false, true])(
    "shows recovery on the first copy frame after a minute even with a clock rollback (%s)",
    (rollback) => {
      const instanceId = "live-before-copy";
      const elapsed = vi.spyOn(performance, "now").mockReturnValue(0);
      mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
      mockUseChatReplicaRead.mockReturnValue(replicaNotFetched());
      recordChatTileLoadEpisode(
        {
          instanceId,
          epicId: NODE.taskId,
          chatId: NODE.chatId,
          hostId: NODE.ownerHostId,
        },
        {
          wait: {
            startedAt:
              Date.now() +
              (rollback ? CHAT_LOAD_DEADLINE_MS : -CHAT_LOAD_DEADLINE_MS),
            elapsedStart: rollback ? 0 : -CHAT_LOAD_DEADLINE_MS,
            attemptsBefore: 0,
            inheritsStreak: true,
          },
          loadedReader: null,
          awaitingReader: null,
          refusalBaseline: null,
        },
      );
      try {
        if (rollback) elapsed.mockReturnValue(CHAT_LOAD_DEADLINE_MS + 1);
        render(
          <SubstitutedChatOccurrenceContext
            value={{ instanceId, ownerRead: "unknown" }}
          >
            <PublishedChatTile
              node={NODE}
              viewTabId="tab-1"
              tileId="pane-1"
              isActive
              epicId={NODE.taskId}
            />
          </SubstitutedChatOccurrenceContext>,
        );
        const load = screen.getByTestId(`published-chat-tile-load-${NODE.id}`);
        expect(load.getAttribute("data-load-kind")).toBe("timed-out");
      } finally {
        elapsed.mockRestore();
        evictChatTileLoadEpisodes([instanceId]);
      }
    },
  );

  it("renders the transcript with the replica lock reason when the cloud read is unpublished and the replica has content", () => {
    mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
    mockUseChatReplicaRead.mockReturnValue(replicaOk());

    render(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );

    const view = screen.getByTestId("chat-tile-session-view");
    expect(view.textContent).toContain("This agent lives on Ada's Mac");
    expect(view.textContent).toContain("showing this device's synced copy");
    expect(screen.queryByTestId("published-chat-notice")).toBeNull();
  });

  it("keeps a substituted tile on its identity notice when the replica answers for a different owner", () => {
    mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
    const fixture = replicaOk();
    if (fixture.data?.outcome.status !== "ok")
      throw new Error("expected replica content");
    const outcome = fixture.data.outcome;
    mockUseChatReplicaRead.mockReturnValue({
      ...fixture,
      data: {
        outcome: {
          ...outcome,
          chat: { ...outcome.chat, userId: "other-owner" },
        },
      },
    });

    render(
      <QualifiedPublishedCopyContext value>
        <PublishedChatTile
          node={NODE}
          viewTabId="tab-1"
          tileId="pane-1"
          isActive
          epicId="epic-1"
        />
      </QualifiedPublishedCopyContext>,
    );

    expect(screen.queryByTestId("chat-tile-session-view")).toBeNull();
    expect(screen.getByText("This agent could not be identified")).toBeTruthy();
  });

  it("keeps today's notice when the cloud read is unpublished and the replica has no content", () => {
    mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
    mockUseChatReplicaRead.mockReturnValue(replicaAbsent());

    render(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );

    expect(screen.queryByTestId("published-chat-notice")).not.toBeNull();
    expect(screen.queryByTestId("chat-tile-session-view")).toBeNull();
  });

  it('says the replica read FAILED rather than repeating "not published yet"', () => {
    // Retries exhausted, `data` undefined - identical to an absent replica from
    // the notice's point of view, and the difference matters: one means no copy
    // exists, the other means the lookup never completed and is worth retrying.
    mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
    mockUseChatReplicaRead.mockReturnValue(replicaFailed("RPC_ERROR"));

    render(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );

    expect(
      screen.getByTestId("published-chat-notice-state").dataset.stateKind,
    ).toBe("failed");
  });

  it.each([
    // An older host has no replica RPC at all.
    "E_HOST_UNSUPPORTED",
    // Traycer cloud refuses a computer's own read before sending it.
    "E_COMPUTER_NEEDED",
  ] as const)(
    "keeps the cloud refusal when the serving peer answers no replica RPC (%s)",
    (code) => {
      // Neither failed - there is no second source at all, so the cloud's own
      // answer is still the honest one.
      mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
      mockUseChatReplicaRead.mockReturnValue(replicaFailed(code));

      render(
        <PublishedChatTile
          node={NODE}
          viewTabId="tab-1"
          tileId="pane-1"
          isActive
          epicId="epic-1"
        />,
      );

      expect(
        screen.getByTestId("published-chat-notice-state").dataset.stateKind,
      ).toBe("refused");
      const notice = screen.getByTestId("published-chat-notice").textContent;
      expect(notice).toContain("Not published yet");
      expect(notice).not.toContain("Could not reach the cloud");
    },
  );

  it("does not fall back to the replica for a non-unpublished refusal", () => {
    mockUseCloudChatTranscript.mockReturnValue(refusedCorrupt());
    // Even if the replica happened to have content, a corrupt-publication
    // refusal must not be masked by it.
    mockUseChatReplicaRead.mockReturnValue(replicaOk());

    render(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );

    expect(screen.queryByTestId("published-chat-notice")).not.toBeNull();
    expect(screen.queryByTestId("chat-tile-session-view")).toBeNull();
  });

  it("never enables the replica query for a non-unpublished refusal", () => {
    mockUseCloudChatTranscript.mockReturnValue(refusedCorrupt());
    mockUseChatReplicaRead.mockReturnValue(replicaNotFetched());

    render(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );

    expect(mockUseChatReplicaRead).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: false }),
    );
  });

  it("enables the replica query once the cloud read settles unpublished", () => {
    mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
    mockUseChatReplicaRead.mockReturnValue(replicaNotFetched());

    render(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );

    expect(mockUseChatReplicaRead).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: true }),
    );
  });

  it("shimmers only once the serving host is ready while the replica read is pending", () => {
    mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
    mockUseChatReplicaRead.mockReturnValue(replicaNotFetched());

    render(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );

    // Neither the notice NOR the transcript yet - a stale "not published"
    // flash is exactly the bug this branch exists to prevent. With no host
    // lease, the pending read takes the connecting path.
    const loadState = screen.getByTestId(`published-chat-tile-load-${NODE.id}`);
    expect(loadState.getAttribute("data-load-kind")).toBe("connecting");
    const copyLine = () =>
      within(loadState).getByText("Loading a copy of this chat…");
    expect(copyLine().closest(".working-text-shimmer")).toBeNull();

    expect(screen.queryByTestId("published-chat-notice")).toBeNull();
    expect(screen.queryByTestId("chat-tile-session-view")).toBeNull();

    act(() => {
      useSelectionAuthorityStore.setState({
        attached: true,
        leases: [
          {
            hostId: transcriptQueryTestState.defaultTabHostId,
            status: "ready",
            dead: null,
          },
        ],
      });
    });
    expect(loadState.getAttribute("data-load-kind")).toBe("loading");
    expect(copyLine().closest(".working-text-shimmer")).not.toBeNull();
    expect(loadState.getAttribute("role")).toBe("status");
    expect(within(loadState).queryByRole("status")).toBeNull();
    expect(loadState.querySelectorAll('[aria-hidden="true"]')).toHaveLength(1);
    expect(screen.queryByTestId("published-chat-notice")).toBeNull();
    expect(screen.queryByTestId("chat-tile-session-view")).toBeNull();
  });

  it("uses the reachable-owner sentence once the owner comes back while the replica view is open", () => {
    mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
    mockUseChatReplicaRead.mockReturnValue(replicaOk());
    mockUseHostReachability.mockReturnValue({
      status: "reachable",
      hostLabel: "Ada's Mac",
    });

    render(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );

    const view = screen.getByTestId("chat-tile-session-view");
    // The cloud read can stay `unpublished` forever (a legacy chat, or a
    // server declining this viewer the row) even after the owner is back
    // online, so the lock reason must say so honestly instead of repeating
    // the "which is offline" sentence past the point it stopped being true.
    expect(view.textContent).toContain("which lives on Ada's Mac");
    expect(view.textContent).not.toContain("which is offline");
  });

  it.each(["published", "synced"] as const)(
    "waits for the owner's answer over a %s copy after a restart",
    async (copy) => {
      mockUseCloudChatTranscript.mockReturnValue(
        copy === "published"
          ? await readyState([FIRST_COHORT])
          : refusedUnpublished(),
      );
      mockUseChatReplicaRead.mockReturnValue(replicaOk());
      const tile = (ownerRead: "pending" | "missing" | "unknown") => (
        <SubstitutedChatOccurrenceContext
          value={{ instanceId: "chat-1", ownerRead }}
        >
          <PublishedChatTile
            node={SAME_HOST_NODE}
            viewTabId="tab-1"
            tileId="pane-1"
            isActive
            epicId="epic-1"
          />
        </SubstitutedChatOccurrenceContext>
      );
      const view = render(tile("unknown"));
      expect(screen.queryByText(/no longer on this host/)).toBeNull();
      mockUseHostReachability.mockReturnValue({
        status: "reachable",
        hostLabel: "Ada's Mac",
      });
      view.rerender(tile("pending"));
      const footer = screen.getByTestId("chat-tile-session-view");
      expect(footer.textContent).not.toContain("no longer on this host");
      expect(footer.textContent).toContain("Reconnecting to your computer");
      view.rerender(tile("unknown"));
      expect(footer.textContent).toContain(
        copy === "published"
          ? "Showing the last published copy of this"
          : "Showing this device's synced copy of this",
      );
      expect(footer.textContent).not.toMatch(
        /Reconnecting|no longer on this host/,
      );
      view.rerender(tile("missing"));
      expect(footer.textContent).toContain("no longer on this host");
      expect(footer.textContent).not.toContain("lives on");
      expect(footer.textContent).not.toContain("from this device");
    },
  );

  it("ends the return notice over a silent owner's published copy at the chat deadline", async () => {
    mockUseCloudChatTranscript.mockReturnValue(
      await readyState([FIRST_COHORT]),
    );
    mockUseHostReachability.mockReturnValue({
      status: "reachable",
      hostLabel: "Ada's Mac",
    });
    vi.useFakeTimers();
    try {
      render(
        <SubstitutedChatOccurrenceContext
          value={{ instanceId: "chat-1", ownerRead: "pending" }}
        >
          <PublishedChatTile
            node={SAME_HOST_NODE}
            viewTabId="tab-1"
            tileId="pane-1"
            isActive
            epicId="epic-1"
          />
        </SubstitutedChatOccurrenceContext>,
      );
      const footer = screen.getByTestId("chat-tile-session-view");
      expect(footer.textContent).toContain("Reconnecting to your computer");
      act(() => {
        vi.advanceTimersByTime(60_000);
      });
      expect(footer.textContent).toContain(
        "Showing the last published copy of this",
      );
      expect(footer.textContent).not.toMatch(
        /Reconnecting|no longer on this host/,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("appends the unreadable-item count to the replica lock reason", () => {
    mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
    mockUseChatReplicaRead.mockReturnValue(replicaOkWithUnreadableBlock());

    render(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );

    const view = screen.getByTestId("chat-tile-session-view");
    expect(view.textContent).toContain(
      "1 item needs a newer version of Traycer to render",
    );
  });
});

describe("PublishedChatTile - clicked owner identity", () => {
  it("asks for the ref's owner and renders the existing refusal for a different row", () => {
    const node: PublishedChatTileRef = {
      ...NODE,
      id: "published:task-1:clicked-owner:chat-1",
      ownerUserId: "clicked-owner",
      hostId: POOL_HOST_ID,
    };
    mockUseCloudChatTranscript.mockReturnValue({
      kind: "refused",
      read: {
        chat: null,
        outcome: {
          kind: "ambiguous-identity",
          resolvedOwnerUserId: "other-owner",
        },
      },
    });
    mockUseChatReplicaRead.mockReturnValue(replicaNotFetched());

    render(
      <PublishedChatTile
        node={node}
        viewTabId="tab-pool"
        tileId="pane-pool"
        isActive
        epicId="task-1"
      />,
    );

    expect(transcriptQueryTestState.identities.length).toBeGreaterThan(0);
    expect(
      transcriptQueryTestState.identities.every(
        (identity) =>
          identity.taskId === "task-1" &&
          identity.chatId === "chat-1" &&
          identity.ownerUserId === "clicked-owner",
      ),
    ).toBe(true);
    const notice = screen.getByTestId("published-chat-notice");
    expect(notice.textContent).toContain("This agent could not be identified");
    expect(notice.textContent).toContain(
      "Another agent in this task shares this one's id, so it could not be opened safely. Try opening it from the list again.",
    );
    expect(notice.textContent).not.toContain("other-owner");
    expect(screen.queryByTestId("chat-tile-session-view")).toBeNull();
  });
});

describe("PublishedChatTile - dead-tile host banner", () => {
  it("mounts the host banner above the transcript when the owner is unreachable and not this host", () => {
    mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
    mockUseChatReplicaRead.mockReturnValue(replicaOk());

    render(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );

    const banner = screen.getByTestId("published-chat-dead-tile-chat-1");
    // The Change host affordance, not just the banner chrome.
    expect(screen.getByRole("button", { name: "Change host" })).toBeTruthy();
    // The banner sits ABOVE the transcript, not under it.
    const view = screen.getByTestId("chat-tile-session-view");
    expect(
      banner.compareDocumentPosition(view) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
  });

  it("passes the ref's independent owner and matching published listing to the banner", async () => {
    useAuthStore.getState().setSignedIn(
      {
        userId: NODE.ownerUserId,
        userName: "Owner",
        email: "owner@example.com",
      },
      { userId: NODE.ownerUserId, username: "Owner" },
      [],
    );
    const listing = await publishedListingForNode();
    mockUseCloudChatTranscript.mockReturnValue({
      kind: "refused",
      read: { chat: listing, outcome: { kind: "unpublished" } },
    });
    mockUseChatReplicaRead.mockReturnValue(replicaOk());

    render(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );

    expect(deadTileBannerContainerProps).toHaveLength(1);
    expect(deadTileBannerContainerProps[0]).toEqual({
      epicId: "epic-1",
      tabId: "tab-1",
      chatId: "chat-1",
      sourceHostId: "owner-host-1",
      hostLabel: "Ada's Mac",
      reason: "host-offline",
      // This tile really does render a copy under the banner, so the
      // foreign-owner sentence may claim one.
      showsPublishedCopy: true,
      testId: "published-chat-dead-tile-chat-1",
      // Off the ref - a post-restart host with swept registry facts cannot
      // answer the lookup, and the ref knew the owner the whole time.
      sourceOwnerUserId: "user-1",
      publishedSourceListing: listing,
    });
  });

  it("opens Change host from an offline copy with its public ID and no record", () => {
    mountTeamPage(personalPoolSource(), {});
    fixtureState.accountBinding = requireTeamHostBinding();
    fixtureState.realDeadTileBanner = true;
    mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
    mockUseChatReplicaRead.mockReturnValue(replicaOk());
    useChangeHostDialogStore.setState(
      useChangeHostDialogStore.getInitialState(),
      true,
    );
    onTestFinished(() =>
      useChangeHostDialogStore.setState(
        useChangeHostDialogStore.getInitialState(),
        true,
      ),
    );

    const handle = openStoreForTest({
      epicId: "epic-1",
      userId: "user-1",
      factories: silentLaneFactories(),
      writeCommand: null,
    });
    onTestFinished(() => handle.dispose());
    render(
      <EpicSessionContext value={handle}>
        <PublishedChatTile
          node={{ ...NODE, publicId: "claimed-chat-1" }}
          viewTabId="tab-1"
          tileId="pane-1"
          isActive
          epicId="epic-1"
        />
      </EpicSessionContext>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Change host" }));
    expect(
      useChangeHostDialogStore.getState().byTabId["tab-1"]?.chat,
    ).toMatchObject({
      chatId: NODE.chatId,
      sourceHostId: NODE.ownerHostId,
      publicId: "claimed-chat-1",
    });
  });

  it("hands the banner no host name when nothing names the owner", () => {
    mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
    mockUseChatReplicaRead.mockReturnValue(replicaOk());
    mockUseHostReachability.mockReturnValue({
      status: "unreachable",
      hostLabel: UNNAMED_HOST_LABEL,
    });

    render(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );

    expect(deadTileBannerContainerProps).toHaveLength(1);
    expect(deadTileBannerContainerProps[0]?.hostLabel).toBeNull();
    const banner = screen.getByTestId("published-chat-dead-tile-chat-1");
    expect(banner.textContent).not.toContain("owner-host-1");
  });

  it("mounts no banner once the owner is reachable", () => {
    mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
    mockUseChatReplicaRead.mockReturnValue(replicaOk());
    mockUseHostReachability.mockReturnValue({
      status: "reachable",
      hostLabel: "Ada's Mac",
    });

    render(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );

    expect(screen.queryByTestId("published-chat-dead-tile-chat-1")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /^(Clone|Change host)$/ }),
    ).toBeNull();
    expect(screen.getByTestId("chat-tile-session-view")).not.toBeNull();
  });

  it("mounts the banner when the copy's owner IS the serving host, too", () => {
    // The canvas-substitution case. This tile owns the unreachable-owner
    // banner in every mount; `tab-group-view` draws one above it only for a
    // REACHABLE host's "not here" answer, so nothing doubles.
    mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
    mockUseChatReplicaRead.mockReturnValue(replicaOk());

    render(
      <PublishedChatTile
        node={SAME_HOST_NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );

    expect(
      screen.getByTestId("published-chat-dead-tile-chat-1"),
    ).not.toBeNull();
    expect(screen.getByTestId("chat-tile-session-view")).not.toBeNull();
  });

  // The canvas no longer draws a banner over this tile for an unreachable
  // owner, so the tile's own has to be there on every branch - a reader
  // stuck on the load state or a refused read still needs the host sentence
  // and the Change host action (PR #1818). Neither branch has a copy on
  // screen, so neither may claim one.
  it("keeps the banner above the load state before the first copy", () => {
    mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
    mockUseChatReplicaRead.mockReturnValue(replicaNotFetched());

    render(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );

    expect(
      screen.queryByTestId(`published-chat-tile-load-${NODE.id}`),
    ).not.toBeNull();
    expect(screen.getByRole("button", { name: "Change host" })).toBeTruthy();
    expect(deadTileBannerContainerProps).toHaveLength(1);
    expect(deadTileBannerContainerProps[0]?.showsPublishedCopy).toBe(false);
  });

  it("keeps the banner above the notice when no copy could be read", () => {
    mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
    mockUseChatReplicaRead.mockReturnValue(replicaAbsent());

    render(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );

    expect(screen.queryByTestId("published-chat-notice")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Change host" })).toBeTruthy();
    expect(deadTileBannerContainerProps).toHaveLength(1);
    expect(deadTileBannerContainerProps[0]?.showsPublishedCopy).toBe(false);
  });
});

describe("PublishedChatTile - Team cloud creator projection", () => {
  const TEAM_NODE: PublishedChatTileRef = {
    ...NODE,
    id: "published:task-1:u-1:chat-1",
    ownerUserId: IDENTITY.ownerUserId,
    ownerHostId: "host-origin",
  };
  const TEAM_ENVIRONMENTS: EnvironmentListResponse = {
    environments: [
      {
        environmentId: IDENTITY.ownerUserId,
        ownerKind: "organization",
        ownerId: "team-1",
        roomId: "room-team",
        label: "acme",
      },
    ],
  };

  it("passes the matching Team creator summary into the read-only copy surface", async () => {
    environments.pool = true;
    environments.list = TEAM_ENVIRONMENTS;
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: "viewer-user",
        userName: "Viewer",
        email: "viewer@example.com",
      },
      contextMetadata: { userId: "viewer-user", username: "Viewer" },
    });

    const state = await readyStateWithCreator("viewer-user");
    if (state.kind !== "ready" || state.read.chat === null) {
      throw new Error("expected a published Team row");
    }
    const expectedCloudChat = state.read.chat;
    mockUseCloudChatTranscript.mockReturnValue(state);
    mockUseChatReplicaRead.mockReturnValue(replicaNotFetched());

    render(
      <PublishedChatTile
        node={TEAM_NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId={TEAM_NODE.taskId}
      />,
    );

    await waitFor(() => {
      const surface = chatTileSessionViewCalls.at(-1);
      expect(surface?.cloudChat).toEqual(expectedCloudChat);
      expect(surface?.readOnlyNotice).toContain(
        "This agent's host isn't available — showing the last published copy.",
      );
    });
    expect(screen.getByRole("button", { name: "Change host" })).toBeTruthy();
    expect(
      screen.getByTestId("published-chat-dead-tile-chat-1").textContent,
    ).toContain("This agent's host isn't available.");
    expect(
      screen.getByTestId("published-chat-dead-tile-chat-1").textContent,
    ).not.toContain("another collaborator");
  });
});

/**
 * The head-keyed refresh: once a copy has been shown, a LATER read for a
 * newer record head is applied INTO the same store (`applyConversion`)
 * rather than by remounting the surface - see `published-chat-tile.tsx`'s
 * own doc comment ("The copy FOLLOWS the owner's publications, in place").
 * These build the `ready` state through the REAL pipeline
 * (`publishCloudChat` -> `readCloudChat` -> `composeCloudChatTranscriptState`)
 * rather than hand-rolling a `PresentedChat`, so the conversion each `ready`
 * state carries is exactly what production would produce.
 *
 * Ablation each test guards against: gate the store creation on anything
 * other than "no store yet" (e.g. re-create per read) and the SAME-handle
 * assertions below fail - `ChatTileSessionView` would receive a fresh
 * `handle` on every publication, dropping every subscription the rendered
 * surface (scroll, memoized rows) held on the old one.
 */
describe("PublishedChatTile - head-keyed refresh", () => {
  function renderTile(): RenderResult {
    return render(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );
  }

  function rerenderTile(rerender: (ui: ReactNode) => void): void {
    rerender(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );
  }

  it("renders the bounded load state, never the notice, for a loading or not-yet-applied ready transcript before the first copy", async () => {
    mockUseChatReplicaRead.mockReturnValue(replicaNotFetched());
    mockUseCloudChatTranscript.mockReturnValue({ kind: "loading" });

    const { unmount } = renderTile();
    expect(
      screen.queryByTestId(`published-chat-tile-load-${NODE.id}`),
    ).not.toBeNull();
    expect(screen.queryByTestId("published-chat-notice")).toBeNull();
    expect(screen.queryByTestId("chat-tile-session-view")).toBeNull();
    unmount();

    // A `ready` state the effect has not yet applied is the SAME gate, not
    // the notice branch - the notice would flash "not published yet" for a
    // chat that is, in fact, about to render.
    const v1 = await readyState([FIRST_COHORT]);
    mockUseCloudChatTranscript.mockReturnValue(v1);
    renderTile();
    expect(screen.queryByTestId("published-chat-notice")).toBeNull();
    await waitFor(() => {
      expect(screen.getByTestId("chat-tile-session-view")).not.toBeNull();
    });
    expect(screen.queryByTestId("published-chat-notice")).toBeNull();
  });

  it("hands the session view the chat's own run settings", async () => {
    mockUseChatReplicaRead.mockReturnValue(replicaNotFetched());
    const state = await readyState([FIRST_COHORT]);
    if (state.kind !== "ready") throw new Error("expected a readable copy");
    const settings = {
      harnessId: "claude",
      model: "claude-opus",
      permissionMode: "supervised",
      reasoningEffort: "high",
      serviceTier: null,
      agentMode: "regular",
      profileId: null,
      ultracode: false,
    } as const;
    mockUseCloudChatTranscript.mockReturnValue({
      ...state,
      presented: {
        ...state.presented,
        settings: { ...settings, residual: {} },
      },
    });

    renderTile();
    await screen.findByTestId("chat-tile-session-view");

    expect(
      chatTileSessionViewCalls.at(-1)?.handle.store.getState().chat?.settings,
    ).toEqual(settings);
  });

  it("keeps rendering the session view through a loading refresh, and hands the SAME handle back once the next read is applied", async () => {
    mockUseChatReplicaRead.mockReturnValue(replicaNotFetched());
    const v1 = await readyState([FIRST_COHORT]);
    mockUseCloudChatTranscript.mockReturnValue(v1);

    const { rerender } = renderTile();
    await waitFor(() => {
      expect(screen.getByTestId("chat-tile-session-view")).not.toBeNull();
    });
    expect(chatTileSessionViewCalls).toHaveLength(1);
    const firstHandle = chatTileSessionViewCalls[0].handle;
    const firstMessageCount = firstHandle.store.getState().messages.length;
    expect(firstMessageCount).toBeGreaterThan(0);

    // A re-read for a newer head is in flight: the previous transcript stays
    // on screen, and the footer says so instead of a load gate or a notice.
    mockUseCloudChatTranscript.mockReturnValue({ kind: "loading" });
    rerenderTile(rerender);

    const loadingView = screen.getByTestId("chat-tile-session-view");
    expect(screen.queryByTestId("published-chat-notice")).toBeNull();
    expect(loadingView.textContent).toContain("A newer copy is being fetched.");

    // The re-read lands: applied into the SAME handle, never a fresh one.
    const v2 = await readyState([FIRST_COHORT, SECOND_COHORT]);
    mockUseCloudChatTranscript.mockReturnValue(v2);
    rerenderTile(rerender);

    await waitFor(() => {
      const last =
        chatTileSessionViewCalls[chatTileSessionViewCalls.length - 1];
      expect(last.handle.store.getState().messages.length).toBeGreaterThan(
        firstMessageCount,
      );
    });
    const laterHandle =
      chatTileSessionViewCalls[chatTileSessionViewCalls.length - 1].handle;
    expect(laterHandle).toBe(firstHandle);
  });

  it("keeps the session view after a copy has been shown, and states the retry story when the re-read FAILED", async () => {
    mockUseChatReplicaRead.mockReturnValue(replicaNotFetched());
    const v1 = await readyState([FIRST_COHORT]);
    mockUseCloudChatTranscript.mockReturnValue(v1);

    const { rerender } = renderTile();
    await waitFor(() => {
      expect(screen.getByTestId("chat-tile-session-view")).not.toBeNull();
    });

    mockUseCloudChatTranscript.mockReturnValue({
      kind: "failed",
      error: new HostRpcError({
        code: "RPC_ERROR",
        message: "boom",
        requestId: "r",
        method: "epic.resolveCloudChatHead",
        fatalDetails: null,
      }),
    });
    rerenderTile(rerender);

    const view = screen.getByTestId("chat-tile-session-view");
    expect(view.textContent).toContain("could not be fetched");
    expect(screen.queryByTestId("published-chat-notice")).toBeNull();
  });

  it("keeps the session view after a copy has been shown, states the refusal, and does not fall back to the replica read", async () => {
    mockUseChatReplicaRead.mockReturnValue(replicaNotFetched());
    const v1 = await readyState([FIRST_COHORT]);
    mockUseCloudChatTranscript.mockReturnValue(v1);

    const { rerender } = renderTile();
    await waitFor(() => {
      expect(screen.getByTestId("chat-tile-session-view")).not.toBeNull();
    });

    mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
    rerenderTile(rerender);

    const view = screen.getByTestId("chat-tile-session-view");
    expect(view.textContent).toContain("A newer copy could not be read");
    expect(screen.queryByTestId("published-chat-notice")).toBeNull();
    // A copy is already on screen, so the replica fallback - which exists
    // only for the BEFORE-first-copy case - must stay disabled.
    expect(mockUseChatReplicaRead).toHaveBeenLastCalledWith(
      expect.objectContaining({ enabled: false }),
    );
  });
});

/**
 * The name the footer and the banner give an owner host the directory does
 * not list: its own report in the account's environment host lists, read
 * through the REAL `useHostQueries` over the app-wide client, or "the host" -
 * never its id.
 */
describe("PublishedChatTile - an unlisted owner's name", () => {
  const PERSONAL: EnvironmentListResponse = {
    environments: [
      {
        environmentId: "env-personal",
        ownerKind: "user",
        ownerId: "user-1",
        roomId: "room-personal",
        label: "Personal",
      },
    ],
  };
  const OWNER_RECORD: EnvironmentHostRecordV12 = {
    hostId: "owner-host-1",
    hostLabel: "windows-test-machine",
    hostPlatform: "win32",
    enrolledByUserId: "user-1",
    kind: "personal",
    boundAt: 1,
    reachable: false,
    lastReportedAt: 1,
    applied: [],
    hasLocalRow: false,
  };
  // What `useHostReachability` answers for a host its directory does not list.
  const UNLISTED_OWNER: MockHostReachability = {
    status: "unreachable",
    hostLabel: UNNAMED_HOST_LABEL,
    unavailability: "offline",
    hostKind: "unknown",
  };

  let hostListCalls: () => readonly unknown[] = () => [];

  function signInOnAppHost(): void {
    const harness = mountTeamPage(personalPoolSource(), {
      "environment.host.list": ({ environmentId }) => ({
        hosts: appHost.hostsByEnvironmentId.get(environmentId) ?? [],
      }),
    });
    fixtureState.accountBinding = requireTeamHostBinding();
    hostListCalls = () => harness.paramsOf("environment.host.list");
    useAuthStore.setState({
      status: "signed-in",
      profile: { userId: "user-1", userName: "Ada", email: "ada@example.com" },
      contextMetadata: { userId: "user-1", username: "Ada" },
    });
    environments.list = PERSONAL;
  }

  /** The tile over a published copy, the copy the runner saw. */
  function renderTile(): Promise<RenderResult> {
    return renderTileFor(NODE);
  }

  async function renderTileFor(
    node: PublishedChatTileRef,
  ): Promise<RenderResult> {
    mockUseCloudChatTranscript.mockReturnValue(
      await readyState([FIRST_COHORT]),
    );
    mockUseChatReplicaRead.mockReturnValue(replicaNotFetched());
    return render(
      <PublishedChatTile
        node={node}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );
  }

  async function settled(): Promise<void> {
    await waitFor(() => {
      expect(fixtureState.queryClient.isFetching()).toBe(0);
    });
  }

  it("names the host by what it reported to the account, in the footer and the banner", async () => {
    signInOnAppHost();
    appHost.hostsByEnvironmentId.set("env-personal", [OWNER_RECORD]);
    mockUseHostReachability.mockReturnValue(UNLISTED_OWNER);

    const view = await renderTile();

    await waitFor(() => {
      expect(
        screen.getByTestId("chat-tile-session-view").textContent,
      ).toContain(
        "This agent lives on windows-test-machine, which is offline — showing the last published copy. Sending resumes when that host is back.",
      );
    });
    expect(
      screen.getByTestId("published-chat-dead-tile-chat-1").textContent,
    ).toContain(
      'Continue this agent on another computer while "windows-test-machine" is offline.',
    );
    expect(view.container.textContent).not.toContain("owner-host-1");
  });

  it("never names the host from the previous account's list", async () => {
    signInOnAppHost();
    appHost.hostsByEnvironmentId.set("env-personal", [OWNER_RECORD]);
    mockUseHostReachability.mockReturnValue(UNLISTED_OWNER);
    const first = await renderTile();
    await waitFor(() => {
      expect(
        screen.getByTestId("published-chat-dead-tile-chat-1").textContent,
      ).toContain('"windows-test-machine"');
    });
    first.unmount();

    // Another account on the same app: its list does not carry the machine.
    appHost.hostsByEnvironmentId.clear();
    useAuthStore.setState({
      status: "signed-in",
      profile: { userId: "user-2", userName: "Bo", email: "bo@example.com" },
      contextMetadata: { userId: "user-2", username: "Bo" },
    });
    // Its own agent on that same unlisted host: a chat the new account does
    // not own reads as a collaborator's and names no host at all.
    const second = await renderTileFor({ ...NODE, ownerUserId: "user-2" });

    // The first frame, before any refetch: the cached answer is user-1's.
    expect(
      screen.getByTestId("published-chat-dead-tile-chat-1").textContent,
    ).toContain(
      "Continue this agent on another computer while the host is offline",
    );
    await settled();
    expect(second.container.textContent).not.toContain("windows-test-machine");
  });

  // A label the host reported that is its own id names nothing either: the
  // search goes on to the next environment, and stops at "the host".
  describe("an account record labelled with the host's own id", () => {
    const ID_LABELLED_RECORD: EnvironmentHostRecordV12 = {
      ...OWNER_RECORD,
      hostLabel: "owner-host-1",
    };

    it("takes the next environment's name for the host", async () => {
      signInOnAppHost();
      environments.list = {
        environments: [
          ...PERSONAL.environments,
          {
            environmentId: "env-team",
            ownerKind: "organization",
            ownerId: "org-1",
            roomId: "room-team",
            label: "acme",
          },
        ],
      };
      appHost.hostsByEnvironmentId.set("env-personal", [ID_LABELLED_RECORD]);
      appHost.hostsByEnvironmentId.set("env-team", [OWNER_RECORD]);
      mockUseHostReachability.mockReturnValue(UNLISTED_OWNER);

      const view = await renderTile();

      await waitFor(() => {
        expect(
          screen.getByTestId("chat-tile-session-view").textContent,
        ).toContain(
          "This agent lives on windows-test-machine, which is offline",
        );
      });
      expect(
        screen.getByTestId("published-chat-dead-tile-chat-1").textContent,
      ).toContain(
        'Continue this agent on another computer while "windows-test-machine" is offline',
      );
      expect(view.container.textContent).not.toContain("owner-host-1");
    });

    it('says "the host" when that is the only record', async () => {
      signInOnAppHost();
      appHost.hostsByEnvironmentId.set("env-personal", [ID_LABELLED_RECORD]);
      mockUseHostReachability.mockReturnValue(UNLISTED_OWNER);

      const view = await renderTile();
      await settled();

      expect(
        screen.getByTestId("chat-tile-session-view").textContent,
      ).toContain("This agent lives on the host, which is offline");
      expect(
        screen.getByTestId("published-chat-dead-tile-chat-1").textContent,
      ).toContain(
        "Continue this agent on another computer while the host is offline",
      );
      expect(view.container.textContent).not.toContain("owner-host-1");
    });
  });

  it('says "the host", never its id, when no environment lists the host', async () => {
    signInOnAppHost();
    mockUseHostReachability.mockReturnValue(UNLISTED_OWNER);

    const view = await renderTile();
    await settled();

    expect(screen.getByTestId("chat-tile-session-view").textContent).toContain(
      "This agent lives on the host, which is offline — showing the last published copy. Sending resumes when that host is back.",
    );
    expect(
      screen.getByTestId("published-chat-dead-tile-chat-1").textContent,
    ).toContain(
      "Continue this agent on another computer while the host is offline",
    );
    expect(view.container.textContent).not.toContain("owner-host-1");
    expect(hostListCalls()).toHaveLength(1);
  });

  it("asks the account nothing for a host the directory names", async () => {
    signInOnAppHost();
    appHost.hostsByEnvironmentId.set("env-personal", [OWNER_RECORD]);
    mockUseHostReachability.mockReturnValue({
      ...UNLISTED_OWNER,
      hostLabel: "Ada's Mac",
    });

    const view = await renderTile();
    await settled();

    expect(hostListCalls()).toHaveLength(0);
    expect(screen.getByTestId("chat-tile-session-view").textContent).toContain(
      "This agent lives on Ada's Mac, which is offline",
    );

    // The same mounted tile asks once the directory loses the name, so the
    // silence above is the gate and not a harness that cannot send.
    mockUseHostReachability.mockReturnValue(UNLISTED_OWNER);
    view.rerender(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );
    await waitFor(() => {
      expect(hostListCalls()).toEqual([{ environmentId: "env-personal" }]);
    });
  });

  // The registry hands a host it has no display name for to the directory
  // labelled with its own id (`hostListItemToDirectoryEntry`). Through the
  // REAL reachability hook, that label is no name: the tile asks the account,
  // and says "the host" when the account has none either.
  describe("a listed owner whose directory label is its own id", () => {
    beforeEach(() => {
      realDirectory.entries = [
        remoteEntry("host-1", null),
        { ...OFFLINE_OWNER_ROW, label: "owner-host-1" },
      ];
    });

    it("takes the account's label for the host", async () => {
      signInOnAppHost();
      appHost.hostsByEnvironmentId.set("env-personal", [OWNER_RECORD]);

      const view = await renderTile();

      await waitFor(() => {
        expect(
          screen.getByTestId("published-chat-dead-tile-chat-1").textContent,
        ).toContain(
          'Continue this agent on another computer while "windows-test-machine" is offline.',
        );
      });
      expect(view.container.textContent).not.toContain("owner-host-1");
    });

    it('says "the host" when the account has no label for it either', async () => {
      signInOnAppHost();

      const view = await renderTile();
      await settled();

      expect(
        screen.getByTestId("published-chat-dead-tile-chat-1").textContent,
      ).toContain(
        "Continue this agent on another computer while the host is offline",
      );
      expect(view.container.textContent).not.toContain("owner-host-1");
    });
  });
});

/**
 * Who the footer says the chat belongs to, with the REAL ownership hook under
 * the tile. A signed-in viewer who is not the ref's owner, in a build with a
 * pool: whether the owner is a collaborator or a team's sandbox is what the
 * environment list and the owner host's row say, and while neither has
 * answered the footer must not name a collaborator.
 */
describe("PublishedChatTile - footer ownership", () => {
  const TEAM_NODE: PublishedChatTileRef = {
    ...NODE,
    id: "published:task-1:env_team:chat-1",
    ownerUserId: "env_team",
  };
  const TEAM_ENVIRONMENTS: EnvironmentListResponse = {
    environments: [
      {
        environmentId: NODE.ownerUserId,
        ownerKind: "organization",
        ownerId: "org-1",
        roomId: "room-team",
        label: "acme",
      },
    ],
  };
  const PERSONAL_ONLY_ENVIRONMENTS: EnvironmentListResponse = {
    environments: [
      {
        environmentId: "viewer-user",
        ownerKind: "user",
        ownerId: "viewer-user",
        roomId: "room-personal",
        label: "Personal",
      },
    ],
  };

  function signInAsAnotherUser(): void {
    environments.pool = true;
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: "viewer-user",
        userName: "Viewer",
        email: "viewer@example.com",
      },
      contextMetadata: { userId: "viewer-user", username: "Viewer" },
    });
  }

  function seedOwnerHostRow(row: HostDirectoryEntry): void {
    installHostConnectionRegistrySource({
      directory: {
        findById: (hostId) => (hostId === row.hostId ? { ...row } : null),
        onDirectoryChanged: () => ({ dispose: () => undefined }),
      },
      leases: null,
    });
  }

  function renderFooter(node: PublishedChatTileRef): string | null {
    mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
    mockUseChatReplicaRead.mockReturnValue(replicaOk());
    render(
      <PublishedChatTile
        node={node}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );
    return screen.getByTestId("chat-tile-session-view").textContent;
  }

  /** The copy of a chat a team may own, over a row its creator, another member, published. */
  async function renderTeamCopy(): Promise<void> {
    const state = await readyStateWithCreator("another-member");
    if (state.kind !== "ready" || state.read.chat === null) {
      throw new Error("expected a published row");
    }
    mockUseCloudChatTranscript.mockReturnValue({
      ...state,
      read: {
        ...state.read,
        chat: {
          ...state.read.chat,
          identity: {
            taskId: TEAM_NODE.taskId,
            chatId: TEAM_NODE.chatId,
            ownerUserId: TEAM_NODE.ownerUserId,
          },
          ownerHostId: TEAM_NODE.ownerHostId,
        },
      },
    });
    mockUseChatReplicaRead.mockReturnValue(replicaNotFetched());
    render(
      <PublishedChatTile
        node={TEAM_NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );
    await screen.findByTestId("chat-tile-session-view");
  }

  it("keeps the own-chat sentence, never a collaborator's, while the environment list has not answered for a team's id", () => {
    signInAsAnotherUser();
    environments.list = undefined;

    const footer = renderFooter(TEAM_NODE);

    expect(footer).toContain("This agent lives on Ada's Mac, which is offline");
    expect(footer).not.toContain("belongs to another collaborator");
  });

  it("keeps the banner over a team's copy, in step with its footer, while the environment list has not answered", async () => {
    signInAsAnotherUser();
    environments.list = undefined;

    await renderTeamCopy();

    expect(screen.getByTestId("published-chat-dead-tile-chat-1")).toBeTruthy();
    expect(footerText()).toContain(
      "This agent lives on Ada's Mac, which is offline",
    );
    expect(footerText()).not.toContain("belongs to");
  });

  it.each([
    { when: "before the list has answered", list: undefined },
    {
      when: "once it has answered without the owner",
      list: PERSONAL_ONLY_ENVIRONMENTS,
    },
  ])("names another collaborator $when", ({ list }) => {
    signInAsAnotherUser();
    environments.list = list;

    expect(renderFooter(NODE)).toContain("belongs to another collaborator");
    expectNoBanner();
  });

  function collaboratorRow(
    userId: string,
    profile: { displayName: string; email: string } | null,
  ): CollaboratorEntry {
    return {
      role: "editor",
      accessType: "direct",
      environmentId: null,
      grantedAt: 1,
      grantedBy: "viewer-user",
      user: {
        userId,
        profile:
          profile === null ? null : { ...profile, avatarUrl: "", handle: "" },
      },
      team: null,
    };
  }

  /**
   * The tile for a collaborator's chat, over the REAL `useHostQueries` asking
   * the Epic session's client for `epic.listCollaborators`.
   */
  async function renderCollaboratorTile(
    entries: CollaboratorEntry[],
    state: "published" | "replica",
  ): Promise<void> {
    signInAsAnotherUser();
    environments.list = PERSONAL_ONLY_ENVIRONMENTS;
    collaboratorList.entries = entries;
    recordNegotiatedHostMethods("host-1", ["epic.listCollaborators"]);
    mockUseCloudChatTranscript.mockReturnValue(
      state === "published"
        ? await readyState([FIRST_COHORT])
        : refusedUnpublished(),
    );
    mockUseChatReplicaRead.mockReturnValue(
      state === "published" ? replicaNotFetched() : replicaOk(),
    );
    render(
      <EpicSessionHostClientContext
        value={runtimeClient().createRequesterForHostId("host-1")}
      >
        <PublishedChatTile
          node={NODE}
          viewTabId="tab-1"
          tileId="pane-1"
          isActive
          epicId="epic-1"
        />
      </EpicSessionHostClientContext>,
    );
  }

  function footerText(): string | null {
    return screen.getByTestId("chat-tile-session-view").textContent;
  }

  function expectNoBanner(): void {
    expect(screen.queryByTestId("published-chat-dead-tile-chat-1")).toBeNull();
  }

  it("names the collaborator in the published footer alone, with no banner, once the list names them", async () => {
    await renderCollaboratorTile(
      [collaboratorRow("user-1", { displayName: "Ada Lovelace", email: "" })],
      "published",
    );

    await waitFor(() => {
      expect(footerText()).toContain("belongs to Ada Lovelace");
    });
    expect(footerText()).toMatch(
      /^This agent belongs to Ada Lovelace — showing the last published copy\. Published [A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2} [AP]M\./u,
    );
    expect(footerText()).not.toContain("It isn't available live from here.");
    expectNoBanner();
  });

  it("names the collaborator in the synced-copy footer", async () => {
    await renderCollaboratorTile(
      [collaboratorRow("user-1", { displayName: "Ada Lovelace", email: "" })],
      "replica",
    );

    await waitFor(() => {
      expect(footerText()).toBe(
        "This agent belongs to Ada Lovelace — showing this device's synced copy.",
      );
    });
  });

  /** The published copy of Ada's chat, beside the row the task's list holds. */
  async function withListedChat(
    stated: Pick<CloudChatSummaryV13, "chatKind">,
    check: () => Promise<void>,
  ): Promise<void> {
    signInAsAnotherUser();
    environments.list = PERSONAL_ONLY_ENVIRONMENTS;
    collaboratorList.entries = [
      collaboratorRow("user-1", { displayName: "Ada Lovelace", email: "" }),
    ];
    const listedRow: CloudChatSummaryV13 = {
      identity: {
        taskId: "epic-1",
        chatId: NODE.chatId,
        ownerUserId: NODE.ownerUserId,
      },
      ownerHostId: NODE.ownerHostId,
      createdAt: 1,
      visibility: "task",
      title: "Some agent",
      isTitleEditedByUser: false,
      parentChatId: null,
      isArchived: false,
      runSettingsSummary: null,
      metadataUpdatedAt: 2,
      headSha256: null,
      publishedAt: null,
      throughRecordSeq: null,
      isOwnedByViewer: false,
      ...stated,
    };
    cloudChatList.rows = [listedRow];
    recordNegotiatedHostManifest(
      "host-1",
      manifestOf(["epic.listCollaborators", "epic.listCloudChats"], {
        "epic.listCloudChats": { major: 1, minor: 3 },
      }),
    );
    warmEpic("epic-1", [chatProjection("local-chat", {})]);
    const handle = __getOpenEpicRegistryForTests().peek("epic-1");
    if (handle === null) throw new Error("epic-1 is not warm");
    handleHostIds.set(handle, "host-1");
    mockUseCloudChatTranscript.mockReturnValue(
      await readyState([FIRST_COHORT]),
    );
    mockUseChatReplicaRead.mockReturnValue(replicaNotFetched());

    try {
      render(
        <EpicSessionContext value={handle}>
          <EpicSessionHostClientContext
            value={runtimeClient().createRequesterForHostId("host-1")}
          >
            <PublishedChatTile
              node={NODE}
              viewTabId="tab-1"
              tileId="pane-1"
              isActive
              epicId="epic-1"
            />
          </EpicSessionHostClientContext>
        </EpicSessionContext>,
      );

      await check();
    } finally {
      coolAllEpics();
    }
  }

  it("says the teammate notice with the owner's name, from the task's cloud list, for a chat its computer has not labelled", async () => {
    await withListedChat({}, async () => {
      await waitFor(() => {
        expect(footerText()).toContain(
          "This chat is Ada Lovelace's and hasn't been updated to bots yet. Ask them to update Traycer on their computer and open this task there. Until then you can read it here.",
        );
      });
      expect(footerText()).not.toContain("belongs to");
    });
  });

  it("calls a collaborator's bot a bot, as the task's cloud list states it", async () => {
    await withListedChat({ chatKind: "bot" }, async () => {
      await waitFor(() => {
        expect(footerText()).toContain(
          "This bot belongs to Ada Lovelace — showing the last published copy.",
        );
      });
    });
  });

  it("calls it a bot by its own published row while the task's cloud list has not answered, also while a newer copy is read", async () => {
    signInAsAnotherUser();
    environments.list = PERSONAL_ONLY_ENVIRONMENTS;
    const state = await readyState([FIRST_COHORT]);
    if (state.kind !== "ready" || state.read.chat === null) {
      throw new Error("expected a published row");
    }
    mockUseCloudChatTranscript.mockReturnValue({
      ...state,
      read: {
        ...state.read,
        chat: {
          ...state.read.chat,
          identity: {
            taskId: NODE.taskId,
            chatId: NODE.chatId,
            ownerUserId: NODE.ownerUserId,
          },
          ownerHostId: NODE.ownerHostId,
          isOwnedByViewer: false,
          chatKind: "bot",
        },
      },
    });
    mockUseChatReplicaRead.mockReturnValue(replicaNotFetched());
    const copyTile = (): ReactNode => (
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />
    );
    const { rerender } = render(copyTile());

    await waitFor(() => {
      expect(footerText()).toContain("This bot belongs to");
    });

    mockUseCloudChatTranscript.mockReturnValue({ kind: "loading" });
    rerender(copyTile());

    expect(footerText()).toContain("This bot belongs to");
    expect(footerText()).toContain("A newer copy is being fetched.");
  });

  it("names the teammate's bot on its request card in the published copy", async () => {
    transcriptQueryTestState.useRealChatSessionView = true;
    mountTeamPage(personalPoolSource(), {});
    fixtureState.accountBinding = requireTeamHostBinding();
    signInAsAnotherUser();
    environments.list = PERSONAL_ONLY_ENVIRONMENTS;
    cloudChatList.rows = [
      {
        ...cloudRowOwnedBy({
          taskId: NODE.taskId,
          chatId: NODE.chatId,
          ownerUserId: NODE.ownerUserId,
          isOwnedByViewer: false,
          ownerHostId: NODE.ownerHostId,
        }),
        title: "Reviewer",
        chatKind: "bot",
      },
    ];
    recordNegotiatedHostManifest(
      "host-1",
      manifestOf(["epic.listCloudChats"], {
        "epic.listCloudChats": { major: 1, minor: 3 },
      }),
    );
    warmEpic(NODE.taskId, [chatProjection("local-chat", {})]);
    const handle = __getOpenEpicRegistryForTests().peek(NODE.taskId);
    if (handle === null) throw new Error("the task is not warm");
    handleHostIds.set(handle, "host-1");
    mockUseCloudChatTranscript.mockReturnValue(
      await readyState([
        [
          userMessage("m-user"),
          assistantMessage("m-assistant", [
            {
              blockId: "b-proposal",
              status: "completed",
              timestamp: 3,
              type: "tool_call",
              toolName: "traycer_propose_connector",
              error: null,
              parentBlockId: null,
              connectorProposal: {
                catalogueId: "slack",
                reason: "Answer the team there.",
                dismissed: false,
                channel: { state: "asked", name: null, url: null },
              },
            },
          ]),
        ],
      ]),
    );
    mockUseChatReplicaRead.mockReturnValue(replicaNotFetched());

    installLegendListViewportMetrics();
    installLegendListTestClock();
    setLegendListScrollContainerScrollHeightOverride(700);

    try {
      render(
        <TestRouterProvider>
          <EpicSessionContext value={handle}>
            <EpicSessionHostClientContext
              value={runtimeClient().createRequesterForHostId("host-1")}
            >
              <PublishedChatTile
                node={NODE}
                viewTabId="tab-1"
                tileId="pane-1"
                isActive
                epicId={NODE.taskId}
              />
            </EpicSessionHostClientContext>
          </EpicSessionContext>
        </TestRouterProvider>,
      );
      await advanceLegendListTime(0);

      await waitFor(() => {
        expect(document.body.textContent).toContain("Add @Reviewer to Slack");
      });
    } finally {
      restoreLegendListTestClock();
      coolAllEpics();
    }
  });

  it("never shows the email address of a profile with no display name", async () => {
    await renderCollaboratorTile(
      [
        collaboratorRow("user-1", {
          displayName: "",
          email: "ada@example.com",
        }),
      ],
      "replica",
    );

    // The list has answered: the cache holds the row the name would come from.
    await waitFor(() => {
      expect(fixtureState.queryClient.isFetching()).toBe(0);
    });
    expect(
      runtime.messenger?.calls.some(
        (call) => call.method === "epic.listCollaborators",
      ),
    ).toBe(true);
    expect(footerText()).toBe(
      "This agent belongs to another collaborator — showing this device's synced copy.",
    );
  });

  it("reads a list row that names nobody but the user id as no name", async () => {
    await renderCollaboratorTile(
      [collaboratorRow("user-1", null)],
      "published",
    );

    // The list has answered: the cache holds the row the name would come from.
    await waitFor(() => {
      expect(fixtureState.queryClient.isFetching()).toBe(0);
    });
    expect(
      runtime.messenger?.calls.some(
        (call) => call.method === "epic.listCollaborators",
      ),
    ).toBe(true);
    expect(footerText()).toMatch(
      /^This agent belongs to another collaborator — showing the last published copy\./u,
    );
    expect(footerText()).not.toContain("user-1");
    expectNoBanner();
  });

  it("says the sandbox is out when the owner host's row is a team sandbox, before the list answers", () => {
    signInAsAnotherUser();
    environments.list = undefined;
    seedOwnerHostRow(remoteEntry("owner-host-1", sandboxFacts("team-1")));

    const footer = renderFooter(NODE);

    expect(footer).toContain("This agent's host isn't available");
    expect(footer).not.toContain("belongs to another collaborator");
  });

  it("says the sandbox is out when the answered list holds the owner as a team environment", () => {
    signInAsAnotherUser();
    environments.list = TEAM_ENVIRONMENTS;

    expect(renderFooter(NODE)).toContain("This agent's host isn't available");
  });
});

describe("PublishedChatTile - offline owner recovery", () => {
  const OFFLINE_REMOTE_OWNER: MockHostReachability = {
    status: "unreachable",
    hostLabel: "Ada's Mac",
    unavailability: "offline",
    hostKind: "remote",
  };

  function statusCalls(): readonly { readonly hostId: string }[] {
    if (runtime.messenger === null) {
      throw new Error("test messenger not configured");
    }
    return runtime.messenger.calls
      .filter((call) => call.method === "host.status")
      .map((call) => ({ hostId: call.authority.endpoint.hostId }));
  }

  function tile(paneVisible: boolean, tabSelected: boolean): ReactNode {
    return (
      <PaneVisibilityContext.Provider value={paneVisible}>
        <TabBodySelectedContext.Provider value={tabSelected}>
          <PublishedChatTile
            node={NODE}
            viewTabId="tab-1"
            tileId="pane-1"
            isActive={false}
            epicId="epic-1"
          />
        </TabBodySelectedContext.Provider>
      </PaneVisibilityContext.Provider>
    );
  }

  async function settled(): Promise<void> {
    await waitFor(() => {
      expect(fixtureState.queryClient.isFetching()).toBe(0);
    });
  }

  beforeEach(() => {
    mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
    mockUseChatReplicaRead.mockReturnValue(replicaOk());
    mockUseHostReachability.mockReturnValue(OFFLINE_REMOTE_OWNER);
  });

  it("keeps the recovery read when the saved copy names the network", async () => {
    mockUseHostReachability.mockReturnValue({
      ...OFFLINE_REMOTE_OWNER,
      unavailability: "network",
    });
    render(tile(true, true));
    await settled();
    expect(statusCalls()).toEqual([{ hostId: "owner-host-1" }]);
    expect(screen.getByTestId("chat-tile-session-view").textContent).toContain(
      "from this network",
    );
  });

  it("asks the owner host for its status while the copy stays on the serving host", async () => {
    render(tile(true, true));

    await waitFor(() => {
      expect(statusCalls()).toEqual([{ hostId: "owner-host-1" }]);
    });
    await settled();
    expect(statusCalls()).toHaveLength(1);
    expect(screen.queryByTestId("chat-tile-session-view")).not.toBeNull();
  });

  it.each([
    { name: "its pane is hidden", paneVisible: false, tabSelected: true },
    { name: "its tab is not selected", paneVisible: true, tabSelected: false },
  ])(
    "sends nothing while $name and asks once more each time it is shown again",
    async ({ paneVisible, tabSelected }) => {
      const view = render(tile(paneVisible, tabSelected));
      expect(statusCalls()).toHaveLength(0);

      view.rerender(tile(true, true));
      await waitFor(() => {
        expect(statusCalls()).toHaveLength(1);
      });
      await settled();

      view.rerender(tile(paneVisible, tabSelected));
      await settled();
      expect(statusCalls()).toHaveLength(1);

      view.rerender(tile(true, true));
      await waitFor(() => {
        expect(statusCalls()).toHaveLength(2);
      });
      await settled();
      expect(statusCalls()).toHaveLength(2);
    },
  );

  it.each([
    {
      name: "a reachable owner",
      owner: { ...OFFLINE_REMOTE_OWNER, status: "reachable" as const },
    },
    {
      name: "a local owner",
      owner: { ...OFFLINE_REMOTE_OWNER, hostKind: "local" as const },
    },
    {
      name: "an owner of unknown kind",
      owner: { ...OFFLINE_REMOTE_OWNER, hostKind: "unknown" as const },
    },
  ])("never dials $name", async ({ owner }) => {
    mockUseHostReachability.mockReturnValue(owner);
    const view = render(tile(true, true));
    await settled();
    expect(statusCalls()).toHaveLength(0);

    // The same mounted tile dials as soon as the owner qualifies, so the
    // silence above is the gate and not a harness that cannot send.
    mockUseHostReachability.mockReturnValue(OFFLINE_REMOTE_OWNER);
    view.rerender(tile(true, true));
    await waitFor(() => {
      expect(statusCalls()).toHaveLength(1);
    });
  });
});

/**
 * The copy converting ITSELF into the live tile, against the REAL canvas
 * store and a REAL open-epic session: the tile kind is chosen once at the
 * tap, so a copy opened while the owner was away used to stay a copy for the
 * tab's life with no way out but close-and-reopen. The decision is the
 * sidebar row's own, re-run from inside the tile, plus the proof the row does
 * not have: the epic's record for this chat under this owner host.
 */
describe("PublishedChatTile - conversion to the live tile", () => {
  const TAB_ID = "tab-1";
  const EPIC_ID = "epic-1";
  const REACHABLE_OWNER: MockHostReachability = {
    status: "reachable",
    hostLabel: "Ada's Mac",
  };
  const PUBLISHED_HEAD = {
    headSha256: "a".repeat(64),
    throughRecordSeq: 1,
    publishedAt: 1,
  };
  let session: OpenedStoreForTest;

  /** The epic's record for the copy's chat, persisted under `hostId`. */
  function seedChatRecord(hostId: string): void {
    const chat: ChatProjection = {
      id: NODE.chatId,
      title: NODE.name,
      parentId: null,
      createdAt: 1,
      updatedAt: 2,
      userId: NODE.ownerUserId,
      ownedByViewer: true,
      hostId,
      isTitleEditedByUser: false,
      docResident: null,
      pendingMove: false,
      settings: null,
      archivedAt: null,
    };
    session.store.setState({
      chats: { allIds: [chat.id], byId: { [chat.id]: chat } },
    });
  }

  /** Opens the copy as a tab the way a row does; returns its pane. */
  function openPublishedTab(node: PublishedChatTileRef): string {
    const store = useEpicCanvasStore.getState();
    store.openEpicTabWithId(TAB_ID, EPIC_ID, "Epic");
    store.openTileInTab(TAB_ID, node);
    const root = useEpicCanvasStore.getState().canvasByTabId[TAB_ID]?.root;
    if (root === undefined || root === null) {
      throw new Error("expected a canvas root");
    }
    return collectPanes(root)[0].id;
  }

  /** Every tab of the tab's canvas, in strip order. */
  function openTabs(): readonly EpicCanvasTileRef[] {
    const canvas = useEpicCanvasStore.getState().canvasByTabId[TAB_ID];
    if (canvas === undefined || canvas.root === null) return [];
    return collectPanes(canvas.root).flatMap((pane) =>
      pane.tabInstanceIds.flatMap((instanceId) => {
        const ref = canvas.tilesByInstanceId[instanceId];
        return ref === undefined ? [] : [ref];
      }),
    );
  }

  function renderCopy(node: PublishedChatTileRef, paneId: string): void {
    mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
    mockUseChatReplicaRead.mockReturnValue(replicaOk());
    render(
      <EpicSessionContext value={session}>
        <PublishedChatTile
          node={node}
          viewTabId={TAB_ID}
          tileId={paneId}
          isActive
          epicId={EPIC_ID}
        />
      </EpicSessionContext>,
    );
  }

  beforeEach(() => {
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    session = openStoreForTest({
      epicId: EPIC_ID,
      userId: NODE.ownerUserId,
      factories: silentLaneFactories(),
      writeCommand: null,
    });
    mockUseHostReachability.mockReturnValue(REACHABLE_OWNER);
  });

  afterEach(() => {
    session.dispose();
    resetHostOlderThanDataRefusalsForTests();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  });

  it("replaces the copy with the owner-bound live chat in the same slot when no pool is configured", async () => {
    environments.pool = false;
    seedChatRecord(NODE.ownerHostId);
    const paneId = openPublishedTab(NODE);

    renderCopy(NODE, paneId);

    await waitFor(() => {
      expect(openTabs()).toEqual([
        expect.objectContaining({
          type: "chat",
          id: NODE.chatId,
          hostId: NODE.ownerHostId,
        }),
      ]);
    });
    // The copy is gone for good: not a closed tile a reopen gesture or
    // Back/Forward could put back over the live chat.
    expect(
      useEpicCanvasStore.getState().closedTilePayloadsByTabId[TAB_ID],
    ).toBeUndefined();
  });

  it("keeps the copy while the reachable owner refuses the epic's store", () => {
    seedChatRecord(NODE.ownerHostId);
    // The tile keys the refusal on the ref's task (the epic, in production).
    recordHostOlderThanDataRefusal({
      hostId: NODE.ownerHostId,
      epicId: NODE.taskId,
      hostVersion: null,
      now: 1,
    });
    const paneId = openPublishedTab(NODE);

    renderCopy(NODE, paneId);

    expect(openTabs()).toEqual([NODE]);
  });

  it("keeps the copy when the epic holds no record for the chat under that owner", () => {
    // A record the id matches but another host persisted: a fork clone, or
    // a cloud-only row - not proof the owner holds this chat live.
    seedChatRecord("another-host");
    const paneId = openPublishedTab(NODE);

    renderCopy(NODE, paneId);

    expect(openTabs()).toEqual([NODE]);
  });

  it("keeps the copy when the owner is the host serving it", () => {
    seedChatRecord(SAME_HOST_NODE.ownerHostId);
    const paneId = openPublishedTab(SAME_HOST_NODE);

    renderCopy(SAME_HOST_NODE, paneId);

    expect(openTabs()).toEqual([SAME_HOST_NODE]);
    const footer = screen.getByTestId("chat-tile-session-view");
    expect(footer.textContent).toContain(
      "Showing this device's synced copy of this",
    );
    expect(footer.textContent).not.toMatch(
      /Reconnecting|no longer on this host/,
    );
  });

  it.each([
    { copy: "a published chat", head: PUBLISHED_HEAD, owner: NODE.ownerUserId },
    { copy: "a chat never published", head: null, owner: undefined },
  ])(
    "names the owner in the live tab for $copy: $owner",
    async ({ head, owner }) => {
      environments.pool = true;
      seedChatRecord(NODE.ownerHostId);
      if (head !== null) {
        session.store.setState({
          chatRecordHeads: {
            [chatRecordKey(NODE.ownerUserId, NODE.ownerHostId, NODE.chatId)]:
              head,
          },
        });
      }
      const paneId = openPublishedTab(NODE);

      renderCopy(NODE, paneId);

      await waitFor(() => {
        expect(openTabs().map((tab) => tab.type)).toEqual(["chat"]);
      });
      const [live] = openTabs();
      expect(live.type === "chat" ? live.ownerUserId : "no chat tab").toBe(
        owner,
      );
    },
  );

  it("keeps the copy while the owner's host is unreachable", () => {
    seedChatRecord(NODE.ownerHostId);
    mockUseHostReachability.mockReturnValue({
      status: "unreachable",
      hostLabel: "Ada's Mac",
    });
    const paneId = openPublishedTab(NODE);

    renderCopy(NODE, paneId);

    expect(openTabs()).toEqual([NODE]);
  });
});

describe("PublishedChatTile - the sandbox's own state", () => {
  const ROW = sandboxSummaryFixture({
    id: "sbx-p",
    hostId: "owner-host-1",
    displayName: "e2e-sbx-stop3",
  });
  const RESTING: ChatSandboxState = {
    kind: "resting",
    sandbox: ROW,
    configuration: { kind: "personal" },
  };

  function signInAsOwner(): void {
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: NODE.ownerUserId,
        userName: "Owner",
        email: "owner@example.com",
      },
      contextMetadata: { userId: NODE.ownerUserId, username: "Owner" },
    });
  }

  function mountCopy(transcript: CloudChatTranscriptState): RenderResult {
    mockUseCloudChatTranscript.mockReturnValue(transcript);
    mockUseChatReplicaRead.mockReturnValue(replicaOk());
    return render(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );
  }

  const DESTROYED: ChatSandboxState = {
    kind: "destroyed",
    ended: {
      name: "e2e-sbx-p3",
      end: {
        state: "destroyed",
        destroyedAt: new Date(2026, 9, 28, 0, 55).getTime(),
        cause: "resting",
        actor: null,
        idleMinutes: null,
      },
    },
  };

  it("passes the matched listing to the destroyed sandbox's footer actions", async () => {
    sandboxSurface.state = DESTROYED;
    signInAsOwner();
    mountCopy({
      kind: "refused",
      read: {
        chat: await publishedListingForNode(),
        outcome: { kind: "unpublished" },
      },
    });

    expect(screen.queryByTestId("published-chat-dead-tile-chat-1")).toBeNull();
    const footer = screen.getByTestId("chat-tile-session-view");
    expect(footer.textContent).toBe(
      "e2e-sbx-p3 was destroyed on Oct 28 at 00:55 after its idle period. Its files are gone; this conversation stays readable.",
    );
    // Its actions ride in the same line, for the chat's own owner host.
    const actions = within(footer).getByTestId("sandbox-end-actions");
    expect(actions.getAttribute("data-source-host")).toBe("owner-host-1");
    expect(actions.getAttribute("data-source-owner")).toBe(NODE.ownerUserId);
    expect(actions.getAttribute("data-source-harness")).toBe("codex");
  });

  it("keeps the displayed copy's listing during refresh and clears it when cloud authorization is withdrawn", async () => {
    sandboxSurface.state = DESTROYED;
    signInAsOwner();
    const listing = await publishedListingForNode();
    const original = await readyState([FIRST_COHORT]);
    if (original.kind !== "ready")
      throw new Error("expected a ready transcript");
    const { rerender } = mountCopy({
      ...original,
      read: { ...original.read, chat: listing },
    });
    await waitFor(() => {
      expect(
        screen
          .getByTestId("sandbox-end-actions")
          .getAttribute("data-source-harness"),
      ).toBe("codex");
    });

    mockUseCloudChatTranscript.mockReturnValue({ kind: "loading" });
    rerender(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );
    expect(
      screen
        .getByTestId("sandbox-end-actions")
        .getAttribute("data-source-harness"),
    ).toBe("codex");

    act(() => useAuthStore.setState({ status: "unverified" }));
    expect(
      screen
        .getByTestId("sandbox-end-actions")
        .getAttribute("data-source-harness"),
    ).toBeNull();
    act(signInAsOwner);
    expect(
      screen
        .getByTestId("sandbox-end-actions")
        .getAttribute("data-source-harness"),
    ).toBeNull();
  });

  it("passes a resting sandbox to the session view so the composer can send, with no offline banner and no lock sentence", () => {
    sandboxSurface.state = RESTING;
    signInAsOwner();
    mountCopy(refusedUnpublished());

    const call = chatTileSessionViewCalls.at(-1);
    expect(call?.restingSandbox).toEqual(RESTING);
    expect(call?.readOnlyNotice).toBeNull();
    expect(screen.queryByTestId("published-chat-dead-tile-chat-1")).toBeNull();
  });

  it("shows no host banner for a sandbox that is awake but cannot be reached; its footer says so, under a box that waits for it", () => {
    sandboxSurface.state = {
      kind: "unreachable",
      sandbox: ROW,
      configuration: { kind: "personal" },
      lastSeenAt: null,
    };
    signInAsOwner();
    mountCopy(refusedUnpublished());

    expect(screen.queryByTestId("published-chat-dead-tile-chat-1")).toBeNull();
    expect(screen.getByText(/running, but Traycer can’t connect/)).toBeTruthy();
    expect(chatTileSessionViewCalls.at(-1)?.restingSandbox).toMatchObject({
      kind: "waiting",
      until: "connected",
    });
  });
});

/**
 * The REAL state hook over its data sources: what a sandbox chat shows while
 * its state is moving or not yet known to this device, as after a Stop and
 * after a reload of a destroyed chat.
 */
describe("PublishedChatTile - a sandbox chat whose state is not known yet", () => {
  const TASK_ROW: TaskHostRow = {
    hostId: "owner-host-1",
    label: "e2e-sbx-p1",
    principal: { kind: "user", id: "user-1" },
    reach: "same_principal",
    sandboxEnd: null,
  };

  function mountOwnCopy(): RenderResult {
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: NODE.ownerUserId,
        userName: "Owner",
        email: "owner@example.com",
      },
      contextMetadata: { userId: NODE.ownerUserId, username: "Owner" },
    });
    // The directory has no row for the host, so reachability falls back to
    // the raw id, as `useHostReachability` does.
    mockUseHostReachability.mockReturnValue({
      status: "unreachable",
      hostLabel: "owner-host-1",
    });
    mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
    mockUseChatReplicaRead.mockReturnValue(replicaOk());
    return render(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );
  }

  it("draws no offline banner, no recovery action and no offline footer while the sandbox is stopping", () => {
    sandboxSurface.sources = {
      taskHosts: { kind: "hosts", hosts: [TASK_ROW] },
      sandboxes: [
        sandboxSummaryFixture({
          id: "sbx-p1",
          hostId: "owner-host-1",
          displayName: "e2e-sbx-p1",
          state: "stopping",
        }),
      ],
      entry: {
        ...remoteEntry("owner-host-1", sandboxFacts(null)),
        label: "e2e-sbx-p1",
      },
    };
    mountOwnCopy();

    expect(screen.queryByTestId("published-chat-dead-tile-chat-1")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /^(Clone|Change host)$/ }),
    ).toBeNull();
    // A known move says what it is, once, never the generic unknown line.
    const text = screen.getByTestId("chat-tile-session-view").textContent;
    expect(text).toBe("Stopping e2e-sbx-p1 · pending");
  });

  it("never prints the raw host id of a sandbox the task names and the directory no longer lists, before and after its end arrives", () => {
    sandboxSurface.sources = {
      taskHosts: { kind: "hosts", hosts: [TASK_ROW] },
      sandboxes: [],
      entry: null,
    };
    const view = mountOwnCopy();

    expect(view.container.textContent).not.toContain("owner-host-1");

    sandboxSurface.sources = {
      ...sandboxSurface.sources,
      taskHosts: {
        kind: "hosts",
        hosts: [
          {
            ...TASK_ROW,
            sandboxEnd: {
              state: "destroyed",
              destroyedAt: new Date(2026, 9, 28, 1, 27).getTime(),
              cause: "verb",
              actor: "you",
              idleMinutes: null,
            },
          },
        ],
      },
    };
    view.rerender(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );

    expect(view.container.textContent).not.toContain("owner-host-1");
    expect(chatTileSessionViewCalls.at(-1)?.readOnlyNotice).toBe(
      "e2e-sbx-p1 was destroyed on Oct 28 at 01:27 by you. Its files are gone; this conversation stays readable.",
    );
  });
});

/**
 * One precedence on the copy, through the real hook: a task end, then a
 * listed row's known state, then a move, then a named sandbox not known here.
 * A host nothing names as a sandbox takes the surface's own path.
 */
describe("PublishedChatTile - a sandbox chat's state, by precedence", () => {
  function mountOwnCopy(): void {
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: NODE.ownerUserId,
        userName: "Owner",
        email: "owner@example.com",
      },
      contextMetadata: { userId: NODE.ownerUserId, username: "Owner" },
    });
    mockUseHostReachability.mockReturnValue({
      status: "unreachable",
      hostLabel: "owner-host-1",
    });
    mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
    mockUseChatReplicaRead.mockReturnValue(replicaOk());
    render(
      <PublishedChatTile
        node={NODE}
        viewTabId="tab-1"
        tileId="pane-1"
        isActive
        epicId="epic-1"
      />,
    );
  }

  function listed(overrides: Partial<SandboxSummary>): SandboxSummary {
    return sandboxSummaryFixture({
      id: "sbx-p1",
      hostId: "owner-host-1",
      displayName: "e2e-sbx-p1",
      ...overrides,
    });
  }

  const FAILED_AT = new Date(2026, 9, 28, 1, 2).getTime();
  const FAILED_TIME = new Date(FAILED_AT).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

  it("takes the ordinary offline path for a host nothing names as a sandbox, when both the task's hosts and the list fail", () => {
    sandboxSurface.sources = {
      taskHosts: { kind: "error", retry: () => undefined },
      sandboxes: null,
      entry: null,
    };
    mountOwnCopy();

    expect(screen.getByTestId("published-chat-dead-tile-chat-1")).toBeTruthy();
    expect(chatTileSessionViewCalls.at(-1)?.readOnlyNotice).not.toContain(
      "isn't available",
    );
  });

  it.each([
    [
      "suspended",
      "e2e-sbx-p1 is suspended. Checking whose credits it uses before it can resume.",
    ],
    [
      "stopped",
      "e2e-sbx-p1 is stopped. Checking whose credits it uses before it can start.",
    ],
  ] as const)(
    "says a listed %s team sandbox's state and what its wake waits for, with no box, before its configuration resolves",
    (state, line) => {
      sandboxSurface.sources = {
        taskHosts: { kind: "none" },
        sandboxes: [
          listed({
            state,
            environmentId: "env-not-loaded",
            createdBy: { userId: "member-2", displayName: "Dana" },
          }),
        ],
        entry: null,
      };
      mountOwnCopy();

      // The composer's place is the state line, so there is no Send to press.
      expect(chatTileSessionViewCalls.at(-1)?.restingSandbox).toBeUndefined();
      expect(screen.getByTestId("chat-tile-session-view").textContent).toBe(
        line,
      );
      expect(document.body.textContent).not.toContain("when you type");
      expect(document.body.textContent).not.toContain("isn't available");
    },
  );

  it.each([
    [
      "failed",
      {
        state: "failed",
        failureCode: "boot-timeout",
        lastTransitionAt: FAILED_AT,
      },
      `Couldn't start e2e-sbx-p1 at ${FAILED_TIME} · The sandbox took too long to start. · SBX-0414RetryDetailsDestroy`,
    ],
    [
      "released",
      { state: "released", kind: "automation" },
      "e2e-sbx-p1 is not running · files kept · the next shell starts it",
    ],
    [
      "destroyed before the task records its end",
      { state: "destroyed" },
      "Destroyed e2e-sbx-p1 · pending",
    ],
  ] as const)(
    "says a listed %s sandbox's own line, never the unknown one",
    (_state, overrides, line) => {
      sandboxSurface.sources = {
        taskHosts: { kind: "none" },
        sandboxes: [listed(overrides)],
        entry: null,
      };
      mountOwnCopy();

      expect(
        screen.queryByTestId("published-chat-dead-tile-chat-1"),
      ).toBeNull();
      expect(screen.getByTestId("chat-tile-session-view").textContent).toBe(
        line,
      );
    },
  );

  it("puts the chat's own actions beside a failed sandbox's", () => {
    sandboxSurface.sources = {
      taskHosts: { kind: "none" },
      sandboxes: [listed({ state: "failed" })],
      entry: null,
    };
    mountOwnCopy();

    const line = within(screen.getByTestId("chat-tile-session-view"));
    expect(line.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(
      line.getByTestId("sandbox-end-actions").getAttribute("data-source-host"),
    ).toBe(NODE.ownerHostId);
  });
});

/**
 * The unknown line is the state's, never the role's: a team member and a
 * collaborator looking at a sandbox whose state this device cannot read get
 * the same line the owner does.
 */
describe("PublishedChatTile - an unknown sandbox state, for every role", () => {
  const TEAM_ENVIRONMENTS: EnvironmentListResponse = {
    environments: [
      {
        environmentId: NODE.ownerUserId,
        ownerKind: "organization",
        ownerId: "org-1",
        roomId: "room-team",
        label: "acme",
      },
    ],
  };
  const PERSONAL_ONLY_ENVIRONMENTS: EnvironmentListResponse = {
    environments: [
      {
        environmentId: "viewer-user",
        ownerKind: "user",
        ownerId: "viewer-user",
        roomId: "room-personal",
        label: "Personal",
      },
    ],
  };

  it.each([
    ["a team member", TEAM_ENVIRONMENTS],
    ["a collaborator", PERSONAL_ONLY_ENVIRONMENTS],
  ] as const)(
    "gives %s the unknown line, by the sandbox's name",
    (_role, list) => {
      environments.pool = true;
      environments.list = list;
      useAuthStore.setState({
        status: "signed-in",
        profile: {
          userId: "viewer-user",
          userName: "Viewer",
          email: "viewer@example.com",
        },
        contextMetadata: { userId: "viewer-user", username: "Viewer" },
      });
      sandboxSurface.sources = {
        taskHosts: {
          kind: "hosts",
          hosts: [
            {
              hostId: "owner-host-1",
              label: "e2e-sbx-p1",
              principal: { kind: "team", id: "team-1" },
              reach: "same_principal",
              sandboxEnd: null,
            },
          ],
        },
        sandboxes: null,
        entry: null,
      };
      mockUseHostReachability.mockReturnValue({
        status: "unreachable",
        hostLabel: "owner-host-1",
      });
      mockUseCloudChatTranscript.mockReturnValue(refusedUnpublished());
      mockUseChatReplicaRead.mockReturnValue(replicaOk());
      render(
        <PublishedChatTile
          node={NODE}
          viewTabId="tab-1"
          tileId="pane-1"
          isActive
          epicId="epic-1"
        />,
      );

      expect(screen.getByTestId("chat-tile-session-view").textContent).toBe(
        "e2e-sbx-p1 isn't available — this conversation stays readable.",
      );
      expect(
        screen.queryByTestId("published-chat-dead-tile-chat-1"),
      ).toBeNull();
    },
  );
});
