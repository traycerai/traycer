import { placeFixtureChat } from "@/__tests__/posted-transcript-jump";
import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectorWebhookRequest } from "@traycer/protocol/environment/connector-webhooks";
import {
  BOT_ID,
  EPIC_ID,
  HOST_ID,
  OWNER_ID,
  dialogState,
  deferred,
  openDialogAtTab,
  setupDialogChannelsHooks,
} from "@/components/task-bots/__tests__/bot-settings-dialog-channels-support";
import {
  createServer,
  opsOf,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { useBotSettingsDialogStore } from "@/components/task-bots/bot-settings-dialog-store";
import {
  ALERTS,
  ALERTS_ID,
  webhookServer,
} from "@/components/task-bots/bot-triggers/webhook/__tests__/webhook-server";
import { useWebhookPressStore } from "@/components/task-bots/bot-triggers/webhook/webhook-press-store";
import { useChatTranscriptJumpStore } from "@/stores/chats/chat-transcript-jump-store";

const panel = vi.hoisted(() => ({
  openTaskChat: vi.fn((taskId: string, chatId: string, _mobileTarget: null) =>
    placeFixtureChat(taskId, chatId, HOST_ID),
  ),
}));
vi.mock(
  "@/components/task-bots/task-panel/task-panel-open",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/task-bots/task-panel/task-panel-open")
    >()),
    openTaskChat: panel.openTaskChat,
  }),
);

setupDialogChannelsHooks();

const jump = vi.fn();

beforeEach(() => {
  useWebhookPressStore.setState(useWebhookPressStore.getInitialState(), true);
  useChatTranscriptJumpStore.setState({ requestJump: jump });
  jump.mockClear();
  panel.openTaskChat.mockClear();
});

function request(
  id: string,
  title: string | null,
  outcome: ConnectorWebhookRequest["outcome"],
): ConnectorWebhookRequest {
  return {
    id,
    at: "2026-12-20T09:00:00.000Z",
    title,
    outcome,
    reason: null,
    count: 1,
    cut: false,
    landed: null,
    canSend: outcome === "paused" || outcome === "expired",
  };
}

function refused(
  id: string,
  reason: NonNullable<ConnectorWebhookRequest["reason"]>,
  count: number,
): ConnectorWebhookRequest {
  return { ...request(id, null, "refused"), reason, count };
}

/** Alerts' recent requests, opened from its ⋯. */
async function openRequests(
  requests: ReadonlyArray<ConnectorWebhookRequest>,
): Promise<{ readonly server: Server; readonly user: UserEvent }> {
  const webhooks = webhookServer([ALERTS]);
  webhooks.requests = { [ALERTS_ID]: requests };
  const server = createServer({ channels: [], webhooks });
  openDialogAtTab(server, OWNER_ID, false, "triggers");
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole("button", { name: "More for Alerts" }),
  );
  await user.click(screen.getByRole("menuitem", { name: "Recent requests" }));
  await screen.findByRole("list");
  return { server, user };
}

function lines(): HTMLElement[] {
  return within(
    screen.getByRole("region", { name: "Alerts: recent requests" }),
  ).getAllByRole("listitem");
}

function lineAt(index: number): HTMLElement {
  const line = lines().at(index);
  if (line === undefined) throw new Error(`no request line at ${index}`);
  return line;
}

async function settled(): Promise<void> {
  await waitFor(() => {
    expect(dialogState.queryClient.isMutating()).toBe(0);
    expect(dialogState.queryClient.isFetching()).toBe(0);
  });
}

describe("what became of each request", () => {
  it.each<[string, ConnectorWebhookRequest]>([
    ["Delivered", request("r-1", "One", "delivered")],
    ["Waiting", request("r-1", "One", "waiting")],
    ["Paused", request("r-1", "One", "paused")],
    ["Expired", request("r-1", "One", "expired")],
    ["Repeat", request("r-1", "One", "repeat")],
    ["Wrong key", refused("r-1", "wrong_key", 1)],
    ["Old key", refused("r-1", "old_key", 1)],
    ["No key", refused("r-1", "no_key", 1)],
    ["Signature not recognised", refused("r-1", "signature_not_recognised", 1)],
    ["Over 1 MB", refused("r-1", "too_large", 1)],
    ["Not a POST", refused("r-1", "not_a_post", 1)],
  ])("says %s", async (words, entry) => {
    await openRequests([entry]);

    expect(within(lines()[0]).getByText(words)).not.toBeNull();
  });

  it("draws a run of equal refusals as one line with its count", async () => {
    await openRequests([refused("r-1", "wrong_key", 3)]);

    expect(lines()).toHaveLength(1);
    expect(within(lines()[0]).getByText("3 requests")).not.toBeNull();
    expect(within(lines()[0]).getByText("Wrong key")).not.toBeNull();
  });
});

describe("older webhook requests", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function pagedServer() {
    const newest = Array.from({ length: 50 }, (_, index) => ({
      ...request(`r-${index}`, `Request ${index}`, "delivered"),
      at: new Date(
        Date.parse("2026-12-20T10:00:00.000Z") - index * 1_000,
      ).toISOString(),
    }));
    const boundary = newest.at(-1);
    if (boundary === undefined)
      throw new Error("request page fixture is empty");
    const nextCursor = `${Date.parse(boundary.at)}.${boundary.id}`;
    const webhooks = webhookServer([ALERTS]);
    webhooks.requests = { [ALERTS_ID]: newest };
    webhooks.requestPages[ALERTS_ID] = [
      { requests: newest, nextCursor },
      {
        before: nextCursor,
        requests: [request("r-50", "Request 50", "delivered")],
      },
    ];
    return {
      newest,
      boundary,
      nextCursor,
      server: createServer({ channels: [], webhooks }),
    };
  }

  it("appends the next page from Show older without repeating the boundary row", async () => {
    const { newest, boundary, nextCursor, server } = pagedServer();
    server.state.webhooks.requestPages[ALERTS_ID] = [
      { requests: newest, nextCursor },
      {
        before: nextCursor,
        requests: [request("r-50", "Request 50", "delivered"), boundary],
      },
    ];
    openDialogAtTab(server, OWNER_ID, false, "triggers");
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "More for Alerts" }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Recent requests" }));
    await screen.findByRole("list");

    await user.click(screen.getByRole("button", { name: "Show older" }));

    await waitFor(() => expect(lines()).toHaveLength(51));
    expect(opsOf(server, "webhooks.requests")).toHaveLength(2);
    expect(screen.getAllByText("Request 49", { exact: true })).toHaveLength(1);
    expect(screen.getByText("Request 50", { exact: true })).not.toBeNull();
  });

  it("retries a failed append from the same Show older button", async () => {
    const { server } = pagedServer();
    openDialogAtTab(server, OWNER_ID, false, "triggers");
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "More for Alerts" }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Recent requests" }));
    await screen.findByRole("list");

    server.state.webhooks.failures["webhooks.requests"] = {
      kind: "unavailable",
    };
    await user.click(screen.getByRole("button", { name: "Show older" }));
    await waitFor(() => {
      expect(opsOf(server, "webhooks.requests")).toHaveLength(2);
      expect(lines()).toHaveLength(50);
    });

    server.state.webhooks.failures["webhooks.requests"] = undefined;
    await user.click(screen.getByRole("button", { name: "Show older" }));

    await waitFor(() => expect(lines()).toHaveLength(51));
    expect(opsOf(server, "webhooks.requests")).toHaveLength(3);
    expect(screen.getByText("Request 50", { exact: true })).not.toBeNull();
  });

  it("sends an appended request and refreshes that older page to Delivered", async () => {
    const { newest, nextCursor, server } = pagedServer();
    const held = request("r-50", "Older request", "paused");
    server.state.webhooks.requests = { [ALERTS_ID]: [...newest, held] };
    server.state.webhooks.requestPages[ALERTS_ID] = [
      { requests: newest, nextCursor },
      { before: nextCursor, requests: [held] },
    ];
    openDialogAtTab(server, OWNER_ID, false, "triggers");
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "More for Alerts" }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Recent requests" }));
    await screen.findByRole("list");
    await user.click(screen.getByRole("button", { name: "Show older" }));
    await screen.findByRole("button", { name: "Send to bot: Older request" });

    const gate = deferred();
    server.state.webhooks.holds["webhooks.requests.send"] = gate.promise;
    server.state.webhooks.answers["webhooks.requests.send"] = {
      kind: "ok",
      answer: {
        op: "webhooks.requests.send",
        request: {
          ...held,
          outcome: "delivered",
          canSend: false,
          landed: { chatId: BOT_ID, messageId: null },
        },
      },
    };
    await user.click(
      screen.getByRole("button", { name: "Send to bot: Older request" }),
    );
    server.state.webhooks.requestPages[ALERTS_ID] = [
      { requests: newest, nextCursor },
      {
        before: nextCursor,
        requests: [
          {
            ...held,
            outcome: "delivered",
            canSend: false,
            landed: { chatId: BOT_ID, messageId: null },
          },
        ],
      },
    ];
    gate.resolve();

    await waitFor(() => {
      expect(within(lineAt(50)).getByText("Delivered")).not.toBeNull();
    });
    expect(opsOf(server, "webhooks.requests")).toHaveLength(4);
  });

  it("keeps the displaced 50th row when a head poll adds a new arrival", async () => {
    const { newest, nextCursor, server } = pagedServer();
    const older = request("r-50", "Request 50", "delivered");
    const number51 = request("r-51", "Request 51", "delivered");
    server.state.webhooks.requests = {
      [ALERTS_ID]: [...newest, older, number51],
    };
    server.state.webhooks.requestPages[ALERTS_ID] = [
      { requests: newest, nextCursor },
      { before: nextCursor, requests: [older, number51] },
    ];
    openDialogAtTab(server, OWNER_ID, false, "triggers");
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "More for Alerts" }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Recent requests" }));
    await screen.findByRole("list");
    await user.click(screen.getByRole("button", { name: "Show older" }));
    await waitFor(() => expect(lines()).toHaveLength(52));

    const newHead = {
      ...request("r-new", "Newest arrival", "delivered"),
      at: "2026-12-20T10:00:01.000Z",
    };
    const refreshedHead = [newHead, ...newest.slice(0, 49)];
    const refreshedBoundary = refreshedHead.at(-1);
    if (refreshedBoundary === undefined)
      throw new Error("refreshed request page is empty");
    const refreshedCursor = `${Date.parse(refreshedBoundary.at)}.${refreshedBoundary.id}`;
    server.state.webhooks.requests = {
      [ALERTS_ID]: [...refreshedHead, older, number51],
    };
    server.state.webhooks.requestPages[ALERTS_ID] = [
      { requests: refreshedHead, nextCursor: refreshedCursor },
      {
        before: nextCursor,
        requests: [older, number51],
      },
    ];

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });

    await waitFor(() => expect(lines()).toHaveLength(53));
    expect(screen.getByText("Newest arrival", { exact: true })).not.toBeNull();
    expect(screen.getByText("Request 49", { exact: true })).not.toBeNull();
    expect(screen.getByText("Request 50", { exact: true })).not.toBeNull();
    expect(screen.getByText("Request 51", { exact: true })).not.toBeNull();
    expect(screen.getAllByText("Request 50", { exact: true })).toHaveLength(1);
    expect(opsOf(server, "webhooks.requests")).toHaveLength(3);
  });

  it("drops both expanded pages when a head refresh loses access", async () => {
    const { server } = pagedServer();
    openDialogAtTab(server, OWNER_ID, false, "triggers");
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "More for Alerts" }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Recent requests" }));
    await screen.findByRole("list");
    await user.click(screen.getByRole("button", { name: "Show older" }));
    await waitFor(() => expect(lines()).toHaveLength(51));

    server.state.webhooks.failures["webhooks.requests"] = { kind: "forbidden" };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });

    expect(
      await screen.findByText("Couldn’t load recent requests."),
    ).not.toBeNull();
    expect(screen.queryByText("Request 0", { exact: true })).toBeNull();
    expect(screen.queryByText("Request 50", { exact: true })).toBeNull();
    expect(screen.queryByRole("button", { name: "Show older" })).toBeNull();
  });
});

describe("Send to bot", () => {
  const HELD = [
    request("r-1", "First", "paused"),
    request("r-2", "Second", "expired"),
  ];

  it("sends once for two presses, and the line then reads Delivered", async () => {
    const { server, user } = await openRequests(HELD);
    const gate = deferred();
    server.state.webhooks.holds["webhooks.requests.send"] = gate.promise;
    const send = screen.getByRole("button", { name: "Send to bot: First" });

    await user.click(send);
    await user.click(send);
    gate.resolve();
    await settled();

    expect(opsOf(server, "webhooks.requests.send")).toHaveLength(1);
    expect(within(lines()[0]).getByText("Delivered")).not.toBeNull();
    expect(
      screen.queryByRole("button", { name: "Send to bot: First" }),
    ).toBeNull();
  });

  it("says on its own line that it couldn't send", async () => {
    const { server, user } = await openRequests(HELD);
    server.state.webhooks.failures["webhooks.requests.send"] = {
      kind: "unavailable",
    };

    await user.click(
      screen.getByRole("button", { name: "Send to bot: Second" }),
    );

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Couldn’t send · no connection");
    expect(lines()[1].contains(alert)).toBe(true);
    expect(within(lines()[0]).getByText("Paused")).not.toBeNull();
  });
});

describe("how often the list is read", () => {
  const HELD = request("r-1", "First", "paused");
  const WAITING = request("r-1", "First", "waiting");
  const DELIVERED = request("r-1", "First", "delivered");
  const OTHER = request("r-2", "Second", "waiting");

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  function reads(server: Server): number {
    return opsOf(server, "webhooks.requests").length;
  }

  function listReads(server: Server): number {
    return opsOf(server, "webhooks.list").length;
  }

  async function pass(milliseconds: number): Promise<void> {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(milliseconds);
    });
  }

  function keep(
    server: Server,
    requests: ReadonlyArray<ConnectorWebhookRequest>,
  ): void {
    server.state.webhooks.requests = { [ALERTS_ID]: requests };
  }

  /** Send to bot on the first line, answered that the bot doesn't have it. */
  async function sendAndWait(
    others: ReadonlyArray<ConnectorWebhookRequest>,
  ): Promise<Server> {
    const { server, user } = await openRequests([HELD, ...others]);
    server.state.webhooks.answers["webhooks.requests.send"] = {
      kind: "ok",
      answer: { op: "webhooks.requests.send", request: WAITING },
    };
    const gate = deferred();
    server.state.webhooks.holds["webhooks.requests.send"] = gate.promise;
    await user.click(
      screen.getByRole("button", { name: "Send to bot: First" }),
    );
    keep(server, [WAITING, ...others]);
    gate.resolve();
    await settled();
    expect(within(lines()[0]).getByText("Waiting")).not.toBeNull();
    return server;
  }

  it("reads a second after Send to bot, and every ten once the bot has it", async () => {
    const server = await sendAndWait([OTHER]);
    const lists = listReads(server);
    keep(server, [DELIVERED, OTHER]);

    await pass(1_100);

    expect(within(lines()[0]).getByText("Delivered")).not.toBeNull();
    const delivered = reads(server);
    await pass(8_000);
    expect(reads(server)).toBe(delivered);
    await pass(3_000);
    expect(reads(server)).toBe(delivered + 1);
    expect(listReads(server) - lists).toBeLessThanOrEqual(2);
  });

  it("reads the webhook's own line again with the read that says Delivered", async () => {
    const server = await sendAndWait([OTHER]);
    const lists = listReads(server);

    await pass(1_100);
    expect(within(lines()[0]).getByText("Waiting")).not.toBeNull();
    expect(listReads(server)).toBe(lists);

    keep(server, [DELIVERED, OTHER]);
    await pass(1_100);

    expect(within(lines()[0]).getByText("Delivered")).not.toBeNull();
    expect(listReads(server)).toBe(lists + 1);
  });

  it("reads every second for fifteen at most, then every ten", async () => {
    const server = await sendAndWait([]);
    const sent = reads(server);
    const lists = listReads(server);

    await pass(15_500);

    expect(reads(server) - sent).toBeGreaterThanOrEqual(13);
    expect(reads(server) - sent).toBeLessThanOrEqual(17);
    const after = reads(server);
    await pass(40_000);
    expect(reads(server) - after).toBeGreaterThanOrEqual(3);
    expect(reads(server) - after).toBeLessThanOrEqual(5);
    expect(listReads(server) - lists).toBeLessThanOrEqual(6);
  });

  it("reads every ten seconds for a waiting request nobody sent", async () => {
    const { server } = await openRequests([WAITING]);
    await settled();
    const opened = reads(server);
    const lists = listReads(server);

    await pass(8_000);

    expect(reads(server)).toBe(opened);
    await pass(23_000);
    expect(reads(server) - opened).toBe(3);
    expect(listReads(server) - lists).toBeLessThanOrEqual(4);
  });

  it("reads every second after a Test until the bot has the newest request", async () => {
    const webhooks = webhookServer([ALERTS]);
    webhooks.requests = { [ALERTS_ID]: [WAITING] };
    const server = createServer({ channels: [], webhooks });
    openDialogAtTab(server, OWNER_ID, false, "triggers");
    const user = userEvent.setup();
    const row = await screen.findByRole("region", { name: "Alerts" });
    await user.click(within(row).getByRole("button", { name: "Alerts" }));
    await user.click(within(row).getByRole("button", { name: "Test" }));
    await within(row).findAllByText(/Test arrived/);
    await settled();
    const lists = listReads(server);
    await user.click(screen.getByRole("button", { name: "More for Alerts" }));
    await user.click(screen.getByRole("menuitem", { name: "Recent requests" }));
    await screen.findByRole("list");
    await settled();
    const opened = reads(server);

    await pass(5_000);

    expect(reads(server) - opened).toBeGreaterThanOrEqual(4);
    expect(reads(server) - opened).toBeLessThanOrEqual(6);
    keep(server, [DELIVERED]);
    await pass(1_100);
    expect(within(lines()[0]).getByText("Delivered")).not.toBeNull();
    const delivered = reads(server);
    await pass(8_000);
    expect(reads(server)).toBe(delivered);
    expect(listReads(server) - lists).toBeLessThanOrEqual(2);
  });
});

describe("a Couldn’t send that no longer holds", () => {
  const sent = request("r-1", "First", "delivered");
  const gone = { ...request("r-1", "First", "expired"), canSend: false };

  it.each([
    ["was delivered", "Delivered", sent],
    ["can no longer be sent", "Expired", gone],
  ])("gives way once the request %s", async (_name, words, now) => {
    const { server, user } = await openRequests([
      request("r-1", "First", "paused"),
    ]);
    server.state.webhooks.failures["webhooks.requests.send"] = {
      kind: "unavailable",
    };
    await user.click(
      screen.getByRole("button", { name: "Send to bot: First" }),
    );
    await screen.findByRole("alert");
    await settled();

    server.state.webhooks.requests = { [ALERTS_ID]: [now] };
    await act(() => dialogState.queryClient.refetchQueries());

    await waitFor(() =>
      expect(within(lines()[0]).getByText(words)).not.toBeNull(),
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("leaving the list", () => {
  it.each([
    ["at its message", "message-1"],
    ["before its message is known", null],
  ])(
    "opens the chat a delivered request landed in %s",
    async (_name, messageId) => {
      const { user } = await openRequests([
        {
          ...request("r-1", "One", "delivered"),
          landed: { chatId: BOT_ID, messageId },
        },
      ]);

      await user.click(within(lines()[0]).getByRole("button"));

      expect(panel.openTaskChat).toHaveBeenCalledWith(EPIC_ID, BOT_ID, null);
      expect(jump.mock.calls).toEqual(
        messageId === null
          ? []
          : [
              [
                expect.objectContaining({
                  chatId: BOT_ID,
                  target: { kind: "message", messageId },
                }),
              ],
            ],
      );
      expect(useBotSettingsDialogStore.getState().target).toBeNull();
    },
  );

  it("gives the focus back to the webhook's row on Back", async () => {
    const { user } = await openRequests([request("r-1", "One", "delivered")]);

    await user.click(screen.getByRole("button", { name: "Back to triggers" }));

    const row = await screen.findByRole("region", { name: "Alerts" });
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(row).getByRole("button", { name: "Alerts" }),
      ),
    );
  });
});
