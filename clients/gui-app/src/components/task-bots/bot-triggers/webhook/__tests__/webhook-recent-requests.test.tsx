import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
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
  openTaskChat: vi.fn(
    (_taskId: string, _chatId: string, _mobileTarget: null) => true,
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
          : [[HOST_ID, BOT_ID, { kind: "message", messageId }]],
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
