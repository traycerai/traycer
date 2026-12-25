import { QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import {
  secondWebhookBindingId,
  type ConnectorWebhook,
} from "@traycer/protocol/environment/connector-webhooks";
import { proposalFindText } from "@/components/chat/segments/proposal-card-text";
import { TriggerProposalContext } from "@/components/chat/segments/trigger-proposal-context";
import {
  ALERTS,
  ALERTS_ID,
  answerWebhookRequest,
} from "@/components/task-bots/bot-triggers/webhook/__tests__/webhook-server";
import {
  BotConnectorSettingsClientContext,
  type BotConnectorSettingsClient,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import { useBotWebhooksQuery } from "@/hooks/bot-connectors/use-bot-webhooks";
import { useWebhookCardWords } from "../use-webhook-card-words";
import {
  BOT,
  queryClient,
  server,
  stamp,
} from "./webhook-card-live-test-support";

/** What find reads of a card, with the bot's list read as its cards read it. */
async function foundIn(webhooks: ReadonlyArray<ConnectorWebhook>) {
  server.webhooks = webhooks;
  const client: BotConnectorSettingsClient = {
    signIn: () => ({ identity: "user-1", session: 1, credential: 1 }),
    subscribe: () => () => undefined,
    send: async (request) =>
      (await answerWebhookRequest(server, request)) ?? { kind: "not_found" },
  };
  const wrapper = ({ children }: { readonly children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <BotConnectorSettingsClientContext value={client}>
        <TriggerProposalContext
          value={{
            bot: BOT,
            hostId: "host-1",
            canEdit: true,
            publishedCopy: false,
            connecting: false,
            connect: () => undefined,
            confirmation: () => null,
          }}
        >
          {children}
        </TriggerProposalContext>
      </BotConnectorSettingsClientContext>
    </QueryClientProvider>
  );
  const view = renderHook(
    () => ({
      list: useBotWebhooksQuery(BOT, true),
      words: useWebhookCardWords(),
    }),
    { wrapper },
  );
  await waitFor(() => expect(view.result.current.list.isSuccess).toBe(true));
  return proposalFindText(
    {
      connectorProposal: undefined,
      deferredTriggerProposal: undefined,
      triggerProposal: undefined,
      webhook: stamp({}),
    },
    true,
    view.result.current.words,
  );
}

describe("find in a webhook's card", () => {
  it("reads the name the bot's list has now", async () => {
    const found = await foundIn([{ ...ALERTS, name: "Renamed" }]);

    expect(found).toBe(`Renamed\n${ALERTS.instruction}`);
  });

  it("reads the name of a webhook added under the card's second id", async () => {
    const found = await foundIn([
      {
        ...ALERTS,
        bindingId: secondWebhookBindingId(ALERTS_ID),
        name: "Renamed",
      },
    ]);

    expect(found).toBe(`Renamed\n${ALERTS.instruction}`);
  });

  it("reads the card's own words where the list does not hold it", async () => {
    const found = await foundIn([]);

    expect(found).toBe(`${ALERTS.name}\n${ALERTS.instruction}`);
  });
});
