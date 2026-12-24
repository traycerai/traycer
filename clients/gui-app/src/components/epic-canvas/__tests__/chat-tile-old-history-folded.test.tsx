/**
 * An old chat's tile once its host folds the conversation from before bots in
 * tasks: whether find works over what is drawn, and where a message the person
 * sends while an old turn is still running waits.
 */
import "./chat-tile-queue-edit-stubs";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TestRouterProvider } from "@/__tests__/with-test-router";
import { TooltipProvider } from "@/components/ui/tooltip";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { ChatTile } from "@/components/epic-canvas/renderers/chat-tile";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import {
  TileFindContext,
  type TileFindContextValue,
} from "@/components/epic-canvas/tile-find/tile-find-adapter-context";
import { TestEpicSessionWrapper } from "./test-epic-session";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import type { ChatOldHistory } from "@traycer/protocol/host/epic/chat-records";
import {
  installAnimationDouble,
  type AnimationDoubles,
} from "@/components/chat/__tests__/animation-double";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import {
  CHAT_ARTIFACT,
  chatHarness,
  cleanUpQueueEditTileTest,
  emitChatSnapshot,
  EPIC_ID,
  hostState,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";
import {
  FOLDED_AT_NEW_MESSAGE,
  HER_MESSAGE_ID,
  herRow,
  hostQueuesAndFolds,
  openTile,
  PLAIN,
} from "./chat-tile-old-history-harness";

let animations: AnimationDoubles | null = null;

beforeEach(() => {
  animations = installAnimationDouble();
  resetQueueEditTileTest();
  hostState.turnRunning = false;
});
afterEach(() => {
  animations?.restore();
  animations = null;
  cleanUpQueueEditTileTest();
});

/** The tile with a find host above it, which keeps the adapter the chat's list registers. */
function renderChatTileWithFind(registered: { adapters: number }): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const find: TileFindContextValue = {
    tileInstanceId: CHAT_ARTIFACT.instanceId,
    registerAdapter: () => {
      registered.adapters += 1;
      return () => {
        registered.adapters -= 1;
      };
    },
  };
  render(
    <TestRouterProvider>
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider
          runnerHost={
            new MockRunnerHost({
              signInUrl: "https://example.com",
              authnBaseUrl: "https://auth.example.com",
              localHost: null,
              hosts: [],
              workspaceFolderPickerPaths: undefined,
              hasLocalHost: undefined,
              traycerCli: undefined,
            })
          }
        >
          <TooltipProvider>
            <TestEpicSessionWrapper epicId={EPIC_ID}>
              <TabHostProvider hostId={CHAT_ARTIFACT.hostId}>
                <TileFindContext value={find}>
                  <ChatTile
                    node={CHAT_ARTIFACT}
                    viewTabId="tab-queue-edit-steer"
                    tileId="pane-queue-edit-steer"
                    isActive
                  />
                </TileFindContext>
              </TabHostProvider>
            </TestEpicSessionWrapper>
          </TooltipProvider>
        </RunnerHostProvider>
      </QueryClientProvider>
    </TestRouterProvider>,
  );
}

describe("find in an old chat drawn as a conversation", () => {
  async function openWithFind(
    oldHistory: ChatOldHistory | undefined,
  ): Promise<{ adapters: number }> {
    const registered = { adapters: 0 };
    await openTile(oldHistory, {
      newMessage: true,
      render: () => {
        renderChatTileWithFind(registered);
      },
    });
    await settleLegendList();
    return registered;
  }

  it("works while nothing has been sent since: the old rows are drawn classic and searchable", async () => {
    const registered = await openWithFind({ version: 1, state: "unfolded" });

    expect(registered.adapters).toBeGreaterThan(0);
  });

  it("is off once the old conversation has folded: the conversation draws little of the transcript", async () => {
    const registered = await openWithFind(FOLDED_AT_NEW_MESSAGE);

    expect(registered.adapters).toBe(0);
  });

  it("is off in a bot chat with no old conversation", async () => {
    const registered = await openWithFind({ version: 1, state: "new" });

    expect(registered.adapters).toBe(0);
  });

  it("stays searchable while history is still pending", async () => {
    const registered = await openWithFind(undefined);

    expect(registered.adapters).toBeGreaterThan(0);
  });
});

describe("her message sent while an old turn is still running", () => {
  it("waits below the fold as a sent message, and is not drawn in the queue", async () => {
    hostState.turnRunning = true;
    await openTile({ version: 1, state: "unfolded" }, PLAIN);
    await settleLegendList();
    expect(screen.queryByTestId("old-history-fold")).toBeNull();
    expect(screen.getByText("Host chat content")).not.toBeNull();

    hostQueuesAndFolds();
    await settleLegendList();

    const fold = await screen.findByTestId("old-history-fold");
    // The old turn's rows are behind the fold; hers is below it, not in it.
    expect(screen.queryByText("Host chat content")).toBeNull();
    const row = document.querySelector(herRow());
    if (row === null) throw new Error("expected her waiting row");
    expect(fold.contains(row)).toBe(false);
    // Waiting for the bot reads as the bar on her bubble, not as text.
    expect(
      within(row as HTMLElement).getAllByTestId("courier-sending-bar"),
    ).toHaveLength(1);
    expect(
      within(row as HTMLElement)
        .queryAllByText(/^Sent · waiting for /u)
        .filter((line) => line.closest(".sr-only") === null),
    ).toHaveLength(0);
    expect(row.textContent).toContain("edited queue item");
    expect(screen.queryAllByTestId("queued-message-row")).toHaveLength(0);
  });

  it("is one row, no longer waiting, once the host has stored it, and the old turn stays behind the fold", async () => {
    hostState.turnRunning = true;
    await openTile({ version: 1, state: "unfolded" }, PLAIN);
    await settleLegendList();
    hostQueuesAndFolds();
    await settleLegendList();
    expect(await screen.findByTestId("old-history-fold")).not.toBeNull();

    hostState.begunQueuedMessageIds = [HER_MESSAGE_ID];
    act(() => {
      emitChatSnapshot(chatHarness.callbacks(), "owner", []);
    });
    await settleLegendList();

    expect(document.querySelectorAll(herRow())).toHaveLength(1);
    expect(screen.queryAllByTestId("courier-sending-bar")).toHaveLength(0);
    expect(document.querySelector(herRow())?.textContent).toContain(
      "edited queue item",
    );
    expect(screen.queryByText("Host chat content")).toBeNull();
  });
});
