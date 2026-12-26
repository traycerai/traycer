/**
 * The graph tile over agents its task's chat list does not hold. The held feed
 * stands for the cloud; the task, its chat list and the tile are the real ones.
 */
import type { CommGraphHeldFeed } from "@/lib/comm-graph/held-feed";

const heldFeed = vi.hoisted((): { current: CommGraphHeldFeed | null } => ({
  current: null,
}));

vi.mock("@/components/epic-canvas/comm-graph/use-comm-graph-held-feed", () => ({
  useCommGraphHeldFeed: () => heldFeed.current,
}));

// A computer that can be reached, so a panel offers to open its chats.
const hostDirectory = vi.hoisted(() => ({
  findById: (hostId: string) => ({
    hostId,
    label: hostId,
    kind: "local" as const,
    websocketUrl: "ws://127.0.0.1:1/stream",
    version: "2.0.0",
    transportDialability: "dialable" as const,
  }),
  onChange: () => ({ dispose: () => undefined }),
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  useRouter: () => null,
}));

vi.mock("@/lib/host", () => ({
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
  useHostDirectory: () => hostDirectory,
  useHostBinding: () => null,
}));

vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});

vi.mock("@/providers/use-resolved-theme", () => ({
  useResolvedTheme: () => ({
    resolvedTheme: "light" as const,
    themePreset: "default",
  }),
}));

vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "host-a",
  useDerivedEffectiveHostId: () => "host-a",
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));

// The node's hover card reads pull requests from a live host.
vi.mock("@/hooks/pr/use-owner-pr-references", () => ({
  useOwnerListPrReferences: () => ({
    references: [],
    isPending: false,
    error: false,
    sendRefresh: () => undefined,
  }),
}));

import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CommGraphTile } from "@/components/epic-canvas/renderers/comm-graph-tile";
import { TestEpicSessionWrapper } from "@/components/epic-canvas/__tests__/test-epic-session";
import { createEpicSessionTestHarness } from "@/components/epic-canvas/__tests__/test-epic-session-harness";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  commGraphMessageOf,
  heldChatsOf,
  heldFeedOf,
  stretchCardOf,
} from "@/lib/comm-graph/__tests__/held-feed-fixture";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import { createAppQueryClient } from "@/lib/query-client";
import { makeCommGraphTileRef } from "@/stores/epics/canvas/tile-schema/comm-graph-tile";
import { useCommGraphRowOpenStore } from "@/stores/epics/comm-graph-row-open-store";
import { listedChatRecord } from "@/stores/epics/open-epic/test-support/lane-session-fixture";

const EPIC_ID = "epic-graph-cards";
const LISTED_ID = "chat-listed";
const SECOND_LISTED_ID = "chat-second-listed";
const WORKER_ID = "chat-archived-worker";
const UNKNOWN_ID = "stranger-chat";

const harness = createEpicSessionTestHarness(EPIC_ID);

const ENTRIES = heldChatsOf(
  EPIC_ID,
  [
    stretchCardOf({
      chatId: WORKER_ID,
      taskId: EPIC_ID,
      title: "Retired fixer",
      kind: "agent",
      parentChatId: LISTED_ID,
      archived: true,
      archivedAt: 5,
      createdAt: 2,
    }),
    { result: "unknown", taskId: EPIC_ID, chatId: UNKNOWN_ID, named: true },
  ],
  () => null,
);

/** A message from `senderAgentId` to the listed chat. */
function toListed(id: number, senderAgentId: string): CommGraphEvent {
  return commGraphMessageOf({ id, senderAgentId, receiverAgentId: LISTED_ID });
}

beforeEach(() => {
  harness.install(
    {
      title: "Epic",
      artifactRecords: [],
      chats: [
        listedChatRecord({
          chatId: LISTED_ID,
          title: "Orchestrator",
          parentChatId: null,
          ownerUserId: "user-1",
          originHostId: "host-a",
          docResident: true,
        }),
        listedChatRecord({
          chatId: SECOND_LISTED_ID,
          title: "Reviewer",
          parentChatId: null,
          ownerUserId: "user-1",
          originHostId: "host-a",
          docResident: true,
        }),
      ],
    },
    "owner",
  );
});

afterEach(() => {
  harness.teardown();
  cleanup();
  useCommGraphRowOpenStore.setState({ openRowKeysByEpicId: {} });
});

/**
 * The graph over a feed holding `ENTRIES`, with `parts` in place of its own,
 * once its listed agent is drawn.
 */
async function renderTileOver(
  parts: Partial<CommGraphHeldFeed>,
): Promise<void> {
  heldFeed.current = heldFeedOf({ ...ENTRIES, ...parts });
  const ref = makeCommGraphTileRef(EPIC_ID);
  render(
    <QueryClientProvider client={createAppQueryClient()}>
      <TooltipProvider>
        <TestEpicSessionWrapper epicId={EPIC_ID}>
          <CommGraphTile
            node={{ ...ref, view: { ...ref.view, mode: "graph" } }}
            viewTabId={EPIC_ID}
          />
        </TestEpicSessionWrapper>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  await screen.findByTestId(`comm-graph-node-${LISTED_ID}`);
}

describe("the graph's agents known only by what the messages bring", () => {
  it("draws an archived worker with its name and worker mark while a message names it", async () => {
    await renderTileOver({ events: [toListed(1, WORKER_ID)] });

    const node = screen.getByTestId(`comm-graph-node-${WORKER_ID}`);
    expect(node.textContent).toContain("Retired fixer");
    expect(within(node).getByTestId("worker-mark")).toBeDefined();
  });

  it("has no node for that worker without such a message", async () => {
    await renderTileOver({ events: [toListed(1, UNKNOWN_ID)] });

    expect(screen.queryByTestId(`comm-graph-node-${WORKER_ID}`)).toBeNull();
  });

  it("has no node for a worker named only by a message older than the picture", async () => {
    // The picture reaches back 2000 messages from the position.
    const later = Array.from({ length: 2000 }, (_unused, index) =>
      toListed(index + 2, UNKNOWN_ID),
    );

    await renderTileOver({ events: [toListed(1, WORKER_ID), ...later] });

    expect(screen.queryByTestId(`comm-graph-node-${WORKER_ID}`)).toBeNull();
  });

  it("has no node for an unknown chat, whose message row shows its id", async () => {
    await renderTileOver({ events: [toListed(1, UNKNOWN_ID)] });
    expect(screen.queryByTestId(`comm-graph-node-${UNKNOWN_ID}`)).toBeNull();

    fireEvent.click(screen.getByTestId(`comm-graph-node-${LISTED_ID}`));

    expect(
      (await screen.findByTestId("comm-graph-detail-row-host-a-1")).textContent,
    ).toContain(UNKNOWN_ID);
  });

  it("tells an agent's panel how far the feed reaches and which end is in another task", async () => {
    // Both ids are listed here, so only the feed's answer finds the foreign end.
    await renderTileOver({
      older: "more",
      events: [
        commGraphMessageOf({
          id: 1,
          senderAgentId: SECOND_LISTED_ID,
          receiverAgentId: LISTED_ID,
          peerEpicId: "epic-peer-123456789",
        }),
      ],
      endOf: (_event, end) => ({
        isInOtherTask: end === "sender",
        chat: null,
      }),
    });

    fireEvent.click(screen.getByTestId(`comm-graph-node-${LISTED_ID}`));

    expect(
      (await screen.findByTestId("comm-graph-agent-panel-older-note"))
        .textContent,
    ).toBe("Earlier messages are not loaded");
    expect(
      screen.getByTestId("comm-graph-detail-row-host-a-1").textContent,
    ).toContain("Task epic-pee");
    expect(
      screen.getByTestId("comm-graph-detail-host-a-1-receiver"),
    ).toBeDefined();
    expect(
      screen.queryByTestId("comm-graph-detail-host-a-1-sender"),
    ).toBeNull();
  });
});
