import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { buildChatFindRows } from "@/components/chat/chat-find";
import { queryMountedChatFindUnit } from "@/components/chat/chat-find-highlighter";
import {
  chatFindMessageContentUnitId,
  chatFindMessageSenderUnitId,
} from "@/components/chat/chat-find-projection";
import { UserMessageBody } from "@/components/chat/chat-message-user-body";
import {
  TriggerProposalContext,
  type TriggerProposalSession,
} from "@/components/chat/segments/trigger-proposal-context";
import { WebhookRequestArrival } from "@/components/chat/segments/webhook/webhook-request-arrival";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useBotWebhooksQuery } from "@/hooks/bot-connectors/use-bot-webhooks";
import {
  BotConnectorSettingsClientContext,
  type BotConnectorSettingsClient,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { ChatExpansionTestProviders } from "./chat-expansion-test-providers";
import { PLAIN_FIND_RENDERING } from "./chat-find-rendering-fixture";
import { WEBHOOK_REQUEST, webhookRow } from "./webhook-chat-fixtures";

const BOT = { taskId: "task-1", botOwnerKey: "user-1", botChatId: "bot-chat" };

function Providers(props: { readonly children: ReactNode }) {
  return (
    <ChatExpansionTestProviders tileInstanceId="webhook-body-test-tile">
      <TabHostProvider hostId="host-1">
        <TooltipProvider>{props.children}</TooltipProvider>
      </TabHostProvider>
    </ChatExpansionTestProviders>
  );
}

function draw(message: ChatMessage) {
  return render(
    <Providers>
      <UserMessageBody actions={null} message={message} />
    </Providers>,
  );
}

afterEach(cleanup);

describe("a webhook request's row", () => {
  it("draws the request and none of what the agent reads", () => {
    const { container } = draw(webhookRow(WEBHOOK_REQUEST, 1_000));

    for (const words of [
      "Alerts",
      "Checkout errors",
      "Service",
      "web-checkout",
    ]) {
      expect(screen.getByText(words)).toBeTruthy();
    }
    expect(container.textContent).not.toContain("agent-only words");
    expect(container.textContent).not.toContain("Investigate each alert.");
  });

  it("copies the request, not the text written for the agent", async () => {
    const user = userEvent.setup();
    draw(webhookRow(WEBHOOK_REQUEST, 1_000));

    await user.click(screen.getByRole("button", { name: /copy/i }));

    await vi.waitFor(async () =>
      expect(await navigator.clipboard.readText()).toBe(
        `Checkout errors\nService: web-checkout\n${WEBHOOK_REQUEST.raw}`,
      ),
    );
  });

  it("is found by what it shows while closed", () => {
    const message = webhookRow(WEBHOOK_REQUEST, 1_000);
    const units = buildChatFindRows(
      [message],
      "webhook-body-test-tile",
      new Set(),
      PLAIN_FIND_RENDERING,
    ).flatMap((row) => row.units);
    draw(message);

    expect(units.map((unit) => [unit.unitId, unit.text])).toEqual([
      [chatFindMessageSenderUnitId(message.id), "Alerts"],
      [
        chatFindMessageContentUnitId(message.id),
        "Checkout errors\nService\nweb-checkout",
      ],
    ]);
    for (const unit of units) {
      expect(
        queryMountedChatFindUnit(document.body, unit.unitId),
      ).not.toBeNull();
    }
  });

  it("is found by the start of a plain text, not by the rest of it", () => {
    const raw = Array.from({ length: 30 }, (_, line) => `disk ${line}`).join(
      "\n",
    );
    const found = buildChatFindRows(
      [webhookRow({ ...WEBHOOK_REQUEST, fields: [], raw }, 1_000)],
      "webhook-body-test-tile",
      new Set(),
      PLAIN_FIND_RENDERING,
    ).flatMap((row) => row.units.map((unit) => unit.text));

    expect(found.join("\n")).toContain("disk 7");
    expect(found.join("\n")).not.toContain("disk 8");
  });
});

describe("a webhook request as it comes in", () => {
  beforeEach(() => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-1", username: "user-1" },
    });
  });

  function List() {
    const { data } = useBotWebhooksQuery(BOT, true);
    return data === undefined ? null : <p>list read</p>;
  }

  /** A folded request reaches the transcript without mounting its message body. */
  async function expectReadsAfter(
    sentAt: number,
    expected: number,
  ): Promise<void> {
    let reads = 0;
    const client: BotConnectorSettingsClient = {
      signIn: () => ({ identity: "user-1", session: 1, credential: 1 }),
      subscribe: () => () => undefined,
      send: (request) => {
        if (request.op === "webhooks.list") reads += 1;
        return Promise.resolve({
          kind: "ok",
          answer: { op: "webhooks.list", webhooks: [] },
        });
      },
    };
    const session: TriggerProposalSession = {
      bot: BOT,
      hostId: "host-1",
      canEdit: true,
      publishedCopy: false,
      connecting: false,
      connect: () => undefined,
      confirmation: () => null,
    };
    const queryClient = new QueryClient();
    const tree = (messages: readonly ChatMessage[]) => (
      <QueryClientProvider client={queryClient}>
        <BotConnectorSettingsClientContext value={client}>
          <TriggerProposalContext value={session}>
            <Providers>
              <List />
              <WebhookRequestArrival messages={messages} />
            </Providers>
          </TriggerProposalContext>
        </BotConnectorSettingsClientContext>
      </QueryClientProvider>
    );
    const view = render(tree([]));
    await screen.findByText("list read");
    view.rerender(tree([webhookRow(WEBHOOK_REQUEST, sentAt)]));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(reads).toBe(expected);
    queryClient.clear();
  }

  it("asks for the bot's webhooks again while the request is folded", async () => {
    await expectReadsAfter(Date.now(), 2);
  });

  it("does not ask again for an old request", async () => {
    await expectReadsAfter(Date.now() - 60_000, 1);
  });
});
