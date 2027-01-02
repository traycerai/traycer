import { providerSignedOutMessage } from "@traycer/protocol/host/provider-display";
import { anchorErrorCopy } from "@traycer/protocol/persistence/chat-transcript/focused-copies";
import { errorBlockSchema } from "@traycer/protocol/persistence/epic/content-blocks";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chatTranscriptEventRowId } from "@traycer/protocol/persistence/chat-transcript/row-projection";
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
  brokenTurn,
  failedRowAt,
  rateLimitedRows,
  settledRow,
} from "@/components/courier/__tests__/courier-failure-fixtures";
import { courierClockLabel } from "@/components/courier/courier-time-label";
import { drawnTextMatches } from "@/lib/find-engine/drawn-text-lines";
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
import type { ChatMessage, ToolSegment } from "@/stores/composer/chat-store";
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
  sendTool,
  settle,
  userRow,
} from "./chat-messages-old-history-helpers";
import { issueMessage } from "@/components/courier/__tests__/issue-message-fixture";
import { makeMessageAt } from "./chat-message-fixtures";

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
const BROKEN = [
  failedRowAt(1, 0, brokenTurn(1)),
  failedRowAt(2, 14, brokenTurn(2)),
];

/** `failed`, and the bot replying again after it. */
function movedOnFrom(
  failed: ReadonlyArray<ChatMessage>,
): ReadonlyArray<ChatMessage> {
  return [
    ...failed,
    bubbleRow(20, "I'm back", FAILED_AT + 300 * SECOND, false),
  ];
}
const MOVED_ON = movedOnFrom(ROWS);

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
  it.each(["Focused", "Detailed"])(
    "finds the past sign-out instead of reconnect advice above a later reply in %s",
    async (view) => {
      const row = failedRowAt(1, 0, {
        ...brokenTurn(1),
        failure: { reason: "auth" },
        code: view === "Focused" ? "-" : "auth",
        message: providerSignedOutMessage("codex"),
      });
      const { adapter } = mountWithFind({
        ...scene(null, movedOnFrom([row])),
        courierSkin: view === "Focused",
      });
      await settle();
      await search(adapter(), "Reconnect to continue");
      expect(adapter().getSnapshot().total).toBe(0);
      await search(adapter(), "was signed out");
      expect(adapter().getSnapshot().total).toBe(1);
      expect(
        screen.getByText("Codex was signed out for this turn."),
      ).toBeDefined();
    },
  );

  it.each(["Focused", "Detailed"])(
    "shows a turn interrupted by a move in %s",
    async (view) => {
      const message =
        "This answer stopped when the chat moved to another computer. Send a message to continue.";
      const error = errorBlockSchema.parse({
        type: "error",
        blockId: "error-1",
        status: "errored",
        timestamp: FAILED_AT,
        recoverable: true,
        failure: null,
        code: "CHAT_MOVE_INTERRUPTED",
        message,
      });
      const block = view === "Focused" ? anchorErrorCopy(error, false) : error;
      expect(block.code).toBe("CHAT_MOVE_INTERRUPTED");
      const row = failedRowAt(1, 0, {
        kind: "error",
        id: block.blockId,
        hostTimestamp: block.timestamp,
        recoverable: block.recoverable,
        failure: block.failure,
        code: block.code,
        message: block.message,
      });
      mount({ ...scene(null, [row]), courierSkin: view === "Focused" });
      await settle();

      const heading = screen.getByText("Stopped when the chat moved");
      const card = heading.closest("[data-failure-presentation]");
      expect(card?.getAttribute("data-failure-presentation")).toBe(
        "interrupted",
      );
      if (view === "Focused") {
        fireEvent.click(screen.getByRole("button", { name: "Details" }));
        await settle();
      }
      expect(screen.getByText(message)).toBeDefined();
    },
  );

  it("shows the stop when Focused hides the only tool in a reply to an outside event", async () => {
    const read: ToolSegment = {
      ...sendTool("read", ""),
      toolName: "Read",
      agentMessageSend: null,
      status: "interrupted",
      endState: "interrupted",
      startedAt: FAILED_AT,
    };
    const stoppedAt = FAILED_AT + 2;
    const issue = issueMessage(0, "CHECKOUT-1", FAILED_AT - SECOND);
    const reply = makeMessageAt(1, "assistant", FAILED_AT);
    const row: ChatMessage = {
      ...reply,
      outsideInputs: {
        origins: undefined,
        byRow: new Map([[reply.id, { outsideOnly: true, target: issue.id }]]),
      },
      segments: [read],
      completedAt: stoppedAt,
      stopped: {
        stoppedAt,
        reason: null,
        turnHadOutput: true,
        turnReplySegments: [read],
      },
    };
    mount(scene(null, movedOnFrom([issue, row])));
    await settle();
    expect(screen.getByTestId("assistant-elapsed-footer").textContent).toBe(
      "Stopped · <1s",
    );
  });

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

  it.each([
    "Production has reached its spending limit for this month. Meera, Ravi can raise it.",
    "Default has reached its spending limit for this month.",
  ])("keeps one Retry and the projected refusal: %s", async (message) => {
    offerRecovery(false);
    const attempts = [7, 8].map((index) => {
      const error = brokenTurn(index);
      const copy = anchorErrorCopy(
        errorBlockSchema.parse({
          type: "error",
          blockId: error.id,
          status: "errored",
          timestamp: FAILED_AT + index * SECOND,
          recoverable: true,
          failure: null,
          code: "ENVIRONMENT_SPEND_LIMIT",
          message,
        }),
        false,
      );
      return failedRowAt(index, index, {
        ...error,
        code: copy.code,
        message: copy.message,
      });
    });
    mount(scene(null, [ROWS[0], ...attempts]));
    await settle();
    const row = screen.getByTestId("failure-card");
    expect(within(row).getByText(message)).toBeDefined();
    expect(within(row).getByRole("button", { name: "Retry" })).toBeDefined();
    expect(row.textContent).not.toMatch(
      /The bot stopped|couldn't reply|2 times/,
    );
  });

  it("counts all four failures without attaching a retry count to the Admin's action", async () => {
    offerRecovery(false);
    const message =
      "Production has reached its spending limit for this month. Ravi can raise it.";
    const attempts = [1, 2, 3].map((index) =>
      failedRowAt(index, index, {
        ...brokenTurn(index),
        code: "ENVIRONMENT_SPEND_LIMIT",
        message,
      }),
    );
    const signIn = failedRowAt(4, 4, {
      ...brokenTurn(4),
      failure: { reason: "auth" },
      code: "-",
      message: providerSignedOutMessage("codex"),
    });
    mount(scene(null, [ROWS[0], ...attempts, signIn]));
    await settle();
    const card = within(screen.getByTestId("failure-card"));
    expect(card.getByText("4 replies failed")).toBeDefined();
    expect(card.getByText(message)).toBeDefined();
    expect(card.getByText("Codex couldn’t reply")).toBeDefined();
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

  it("keep their buttons when a send fails after them", async () => {
    offerRecovery(false);
    const error = brokenTurn(9);
    mount(
      scene(null, [
        ...ROWS,
        {
          ...failedRowAt(9, 120, error),
          id: chatTranscriptEventRowId("failed"),
          turnId: undefined,
          manualRungAnchorId: undefined,
        },
      ]),
    );
    await settle();

    const [run, send] = screen.getAllByTestId("failure-card");
    expect(within(run).getByText("Rate limit reached 8 times")).toBeDefined();
    expect(within(run).getByRole("button", { name: "Retry" })).toBeDefined();
    expect(within(send).queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("are one line while the message box's routing card has the say", async () => {
    offerRecovery(true);
    mount(scene(null, ROWS));
    await settle();

    expect(screen.queryByTestId("failure-card")).toBeNull();
    expect(screen.getByTestId("failure-line")).toBeDefined();
  });

  it("stay one card each in the Detailed view", async () => {
    const [first, second, third] = rateLimitedRows(1, [0, 14, 31]);
    mount({
      ...scene(null, movedOnFrom([first, second, settledRow(third, 3)])),
      courierSkin: false,
    });
    await settle();

    expect(screen.queryByTestId("failure-line")).toBeNull();
    expect(screen.queryByTestId("failure-card")).toBeNull();
    expect(screen.getAllByText(RATE_LIMIT_MESSAGE)).toHaveLength(2);
    expect(
      screen.getAllByText("Routing couldn't recover this turn"),
    ).toHaveLength(1);
  });

  it("keep the row the reader opened when the list draws them again", async () => {
    mount(scene(null, movedOnFrom(BROKEN)));
    await settle();
    fireEvent.click(
      screen.getByRole("button", { name: /^The bot couldn't reply 2 times/ }),
    );
    fireEvent.click(rowButton(1));

    // What scrolling away and back does to them.
    cleanup();
    mount(scene(null, movedOnFrom(BROKEN)));
    await settle();

    expect(
      [0, 1].map((at) => rowButton(at).getAttribute("aria-expanded")),
    ).toEqual(["false", "true"]);
  });

  it("open straight to the provider's words where only one failed", async () => {
    mount(scene(null, movedOnFrom(rateLimitedRows(1, [0]))));
    await settle();

    fireEvent.click(
      screen.getByRole("button", { name: /^Rate limit reached/ }),
    );
    expect(screen.getByText(RATE_LIMIT_MESSAGE)).toBeDefined();
    fireEvent.click(rowButton(0));
    expect(screen.queryByText(RATE_LIMIT_MESSAGE)).toBeNull();
  });

  it("open the row find is on, again after the reader closed it", async () => {
    const { adapter } = mountWithFind(scene(null, movedOnFrom(BROKEN)));
    await settle();
    await search(adapter(), "closed the connection");
    const expanded = () =>
      [0, 1].map((at) => rowButton(at).getAttribute("aria-expanded"));
    expect(expanded()).toEqual(["true", "false"]);
    act(() => void adapter().next());
    await settle();
    expect(expanded()).toEqual(["true", "true"]);

    fireEvent.click(rowButton(1));
    expect(expanded()).toEqual(["true", "false"]);
    act(() => void adapter().next());
    await settle();
    act(() => void adapter().next());
    await settle();

    expect(adapter().getSnapshot().current).toBe(2);
    expect(expanded()).toEqual(["true", "true"]);
  });

  it.each([
    {
      what: "a provider's words",
      query: "session limit",
      failed: FAILED,
      total: 7,
    },
    {
      what: "routing's account of one",
      query: "couldn't recover",
      failed: FAILED,
      total: 1,
    },
    {
      what: "the end of a reason",
      query: "couldn't reply.",
      failed: BROKEN,
      total: 2,
    },
  ])(
    "open for find on $what, once per failure",
    async ({ query, failed, total }) => {
      const { adapter } = mountWithFind(scene(null, movedOnFrom(failed)));
      await settle();

      await search(adapter(), query);

      const { activeUnitId, current, ...found } = adapter().getSnapshot();
      expect({ current, total: found.total }).toEqual({ current: 1, total });
      const unit = Array.from(
        screen
          .getByTestId("failure-list")
          .querySelectorAll<HTMLElement>("[data-chat-find-unit]"),
      ).find((element) => element.dataset.chatFindUnit === activeUnitId);
      if (unit === undefined)
        throw new Error("the match's failure is not drawn");
      expect(drawnTextMatches(unit, query, false)).toHaveLength(1);
    },
  );
});

/** What opens the failure at `at` of the open list. */
function rowButton(at: number): HTMLElement {
  const items = within(screen.getByTestId("failure-list")).getAllByRole(
    "listitem",
  );
  return within(items[at]).getAllByRole("button")[0];
}

async function search(adapter: ChatFindAdapter, query: string): Promise<void> {
  act(() => {
    void adapter.search({ requestId: 1, query, matchCase: false });
  });
  await settle();
}
