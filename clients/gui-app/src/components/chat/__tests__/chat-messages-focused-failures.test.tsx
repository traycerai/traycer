import {
  act,
  cleanup,
  fireEvent,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatFindAdapter } from "@/components/chat/chat-find";
import {
  FAILED_CLAUDE_TUPLE,
  TARGET_CODEX_TUPLE,
  lastFailedAttempt,
  pendingFallback,
} from "@/components/chat/fallback/__tests__/fallback-fixtures";
import {
  FAILED_AT,
  RATE_LIMIT_MESSAGE,
  SECOND,
  rateLimitedRows,
  settledRow,
} from "@/components/courier/__tests__/courier-failure-fixtures";
import { courierClockLabel } from "@/components/courier/courier-time-label";
import {
  disposeAllChatSessions,
  getChatSessionRegistry,
} from "@/lib/registries/chat-session-registry";
import {
  OWNER_ACCESS,
  openRequestSession,
  seatRequests,
} from "@/stores/chats/__tests__/request-test-support";
import { evictActivityGroupOpenStores } from "@/stores/chats/activity-group-open-store-core";
import type { ChatMessage } from "@/stores/composer/chat-store";
import {
  BOT,
  EPIC_ID,
  HOST,
  bubbleRow,
  cleanUpOldHistoryEnvironment,
  installOldHistoryEnvironment,
  mount,
  mountWithFind,
  scene,
  settle,
  userRow,
} from "./chat-messages-old-history-helpers";

/**
 * Turns of a bot that failed one after another, through the real list: one
 * line or one card in its focused view, one card each in its Detailed view.
 */

// No computer is connected here: the card's buttons are drawn, not pressed.
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/components/chat/fallback/routing-destination-picker", () => ({
  RoutingDestinationPicker: (props: { readonly triggerLabel: string }) => (
    <button type="button">{props.triggerLabel}</button>
  ),
}));

const FAILED = rateLimitedRows(1, [0, 14, 31, 47, 63, 80, 96, 113]).map(
  (row, index) => (index === 4 ? settledRow(row, 5) : row),
);
const ROWS: ReadonlyArray<ChatMessage> = [
  userRow(0, "Look for memory leaks", FAILED_AT - 60 * SECOND),
  ...FAILED,
];
const MOVED_ON = [
  ...ROWS,
  bubbleRow(20, "I'm back", FAILED_AT + 300 * SECOND, false),
];

beforeEach(installOldHistoryEnvironment);

afterEach(() => {
  cleanup();
  disposeAllChatSessions();
  evictActivityGroupOpenStores(["instance-fold", "courier:instance-fold"]);
  cleanUpOldHistoryEnvironment();
});

/** The chat's host names the last failed turn as the one to recover. */
function offerRecovery(routing: boolean): void {
  const opened = openRequestSession(true);
  getChatSessionRegistry().acquire(
    { epicId: EPIC_ID, chatId: BOT, hostId: HOST, scopeKey: "failures" },
    () => opened.handle,
  );
  seatRequests(opened, OWNER_ACCESS, []);
  opened.handle.store.setState({
    lastFailedAttempt: lastFailedAttempt({
      userMessageId: "message-0",
      turnId: "turn-8",
      failure: { reason: "rate_limit" },
      eligibleRungs: ["retry", "switch"],
      waitDisposition: "no_verified_reset",
      switchDisposition: "eligible",
      failedTuple: FAILED_CLAUDE_TUPLE,
    }),
    pendingFallback: routing
      ? pendingFallback({
          state: "waiting",
          reason: "rate_limit",
          failedTuple: FAILED_CLAUDE_TUPLE,
          targetTuple: TARGET_CODEX_TUPLE,
          impendingAction: null,
          deadline: Date.now() + 30 * SECOND,
          attempt: 1,
          maxAttempts: 3,
          queuedItemsMoving: 0,
          siblingSwitching: 0,
          traversalId: "traversal-1",
          revision: 1,
        })
      : undefined,
  });
}

describe("failed turns in a row, in a bot's focused view", () => {
  it("are one line that opens a row for each, once the bot has moved on", async () => {
    mount(scene(null, MOVED_ON));
    await settle();

    expect(screen.queryByTestId("failure-card")).toBeNull();
    const line = screen.getByRole("button", {
      name: /^Rate limit reached 8 times/,
    });
    expect(line.textContent).toBe(
      `Rate limit reached 8 times · ${courierClockLabel(FAILED_AT)} to ${courierClockLabel(FAILED_AT + 113 * SECOND)}`,
    );
    expect(screen.queryByText(RATE_LIMIT_MESSAGE)).toBeNull();
    fireEvent.click(line);

    const items = within(screen.getByTestId("failure-list")).getAllByRole(
      "listitem",
    );
    expect(items).toHaveLength(8);
    fireEvent.click(within(items[0]).getByRole("button"));
    expect(items[0].textContent).toContain(RATE_LIMIT_MESSAGE);
    fireEvent.click(
      within(items[4]).getByRole("button", {
        name: /routing tried 5 other accounts/,
      }),
    );
    expect(items[4].textContent).toContain(
      "Switched to Opus 5.6 on Claude 2, Claude 3, Claude 4, Claude 5, and Claude 6. Rate limit reached each time.",
    );
  });

  it("are one card with one set of buttons while the bot is stopped on them", async () => {
    offerRecovery(false);
    mount(scene(null, ROWS));
    await settle();

    expect(screen.queryByTestId("failure-line")).toBeNull();
    const card = within(screen.getByTestId("failure-card"));
    expect(card.getByText("Rate limit reached 8 times")).toBeDefined();
    expect(
      card.getByText(
        "The bot stopped. Routing tried 5 other accounts, and none could reply.",
      ),
    ).toBeDefined();
    expect(screen.getAllByRole("button", { name: "Retry" })).toHaveLength(1);
    fireEvent.click(card.getByRole("button", { name: "All 8" }));
    expect(card.getAllByRole("listitem")).toHaveLength(8);
  });

  it("are one line while the message box's routing card has the say", async () => {
    offerRecovery(true);
    mount(scene(null, ROWS));
    await settle();

    expect(screen.queryByTestId("failure-card")).toBeNull();
    expect(screen.getByTestId("failure-line")).toBeDefined();
  });

  it("stay one card each in the Detailed view", async () => {
    mount({ ...scene(null, MOVED_ON), courierSkin: false });
    await settle();

    expect(screen.queryByTestId("failure-line")).toBeNull();
    expect(screen.queryByTestId("failure-card")).toBeNull();
    expect(screen.getAllByText(RATE_LIMIT_MESSAGE).length).toBeGreaterThan(1);
  });

  it.each([
    { what: "a provider's words", query: "session limit", total: 7 },
    { what: "routing's account of one", query: "couldn't recover", total: 1 },
  ])("open for find on $what, once per failure", async ({ query, total }) => {
    const { adapter } = mountWithFind(scene(null, MOVED_ON));
    await settle();

    await search(adapter(), query);

    const { activeUnitId, current, ...found } = adapter().getSnapshot();
    expect({ current, total: found.total }).toEqual({ current: 1, total });
    const unit = Array.from(
      screen
        .getByTestId("failure-list")
        .querySelectorAll<HTMLElement>("[data-chat-find-unit]"),
    ).find((element) => element.dataset.chatFindUnit === activeUnitId);
    expect(unit?.textContent).toContain(query);
  });
});

async function search(adapter: ChatFindAdapter, query: string): Promise<void> {
  act(() => {
    void adapter.search({ requestId: 1, query, matchCase: false });
  });
  await settle();
}
