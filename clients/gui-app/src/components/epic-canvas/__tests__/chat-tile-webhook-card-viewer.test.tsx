/** A person who may only look reads a bot's chat: its webhook card still says how the webhook is doing. */
import "./chat-tile-queue-edit-stubs";
import { act, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BotConnectorSettingsRequest } from "@traycer-clients/shared/host-client/bot-connector-settings";
import { webhookCall } from "@/components/chat/__tests__/webhook-chat-fixtures";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import {
  ALERTS,
  ALERTS_ID,
  answerWebhookRequest,
  webhookServer,
} from "@/components/task-bots/bot-triggers/webhook/__tests__/webhook-server";
import {
  __resetChatOpenExpectationsForTests,
  installChatOpenExpectation,
} from "@/lib/chats/chat-open-expectations";
import type { BotConnectorSettingsClient } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  CHAT_ARTIFACT,
  chatHarness,
  cleanUpQueueEditTileTest,
  emitChatSnapshot,
  EPIC_ID,
  holdChatRecordList,
  hostState,
  renderChatTile,
  renderChatTileForOwner,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";
import {
  assistantRecord,
  opening,
} from "./chat-tile-courier-reactions-fixtures";

const bots = vi.hoisted((): { client: BotConnectorSettingsClient | null } => ({
  client: null,
}));

vi.mock(
  "@/hooks/bot-connectors/bot-connector-settings-client",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/bot-connectors/bot-connector-settings-client")
    >()),
    useBotConnectorSettingsClient: () => bots.client,
  }),
);

/** Whose bot it is: not the signed-in person. */
const OWNER = "somebody-else";

let calls: BotConnectorSettingsRequest[];

beforeEach(() => {
  resetQueueEditTileTest();
  // The server leaves somebody else's bot out of the person's list of chats.
  holdChatRecordList();
  setCourierDetailedView(CHAT_ARTIFACT.id, true);
  chatHarness.install("viewer", []);
  // What opening it by its address leaves, which stands for the missing record.
  installChatOpenExpectation(
    {
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
      hostId: CHAT_ARTIFACT.hostId,
    },
    { ownerUserId: OWNER, publicId: null },
    CHAT_ARTIFACT.id,
  );
  hostState.sessionOwnerUserId = OWNER;
  const server = webhookServer([
    {
      ...ALERTS,
      address: null,
      keyHint: null,
      lastDelivered: new Date(Date.now() - 3_600_000).toISOString(),
    },
  ]);
  calls = [];
  bots.client = {
    signIn: () => ({ identity: "owner-1", session: 1, credential: 1 }),
    subscribe: () => () => undefined,
    send: async (request) => {
      calls.push(request);
      return (
        (await answerWebhookRequest(server, request)) ?? { kind: "not_found" }
      );
    },
  };
});

afterEach(() => {
  cleanUpQueueEditTileTest();
  __resetChatOpenExpectationsForTests();
});

/** The bot's turn that added the webhook. */
function emitWebhookTurn(): void {
  const turn = assistantRecord("added", 100, [
    webhookCall("mcp__traycer_a2a__traycer_set_webhook", {
      kind: "added",
      bindingId: ALERTS_ID,
      name: ALERTS.name,
      instruction: ALERTS.instruction,
      receiverChatId: null,
      state: "done",
      reason: null,
    }),
  ]);
  const callbacks = chatHarness.callbacks();
  act(() => {
    emitChatSnapshot(
      {
        ...callbacks,
        onSnapshot: (frame) => {
          callbacks.onSnapshot({
            ...frame,
            snapshot: {
              ...frame.snapshot,
              chat: { ...frame.snapshot.chat, messages: [opening(), turn] },
            },
          });
        },
      },
      "viewer",
      [],
    );
  });
}

describe("a webhook's card for a person who may only look", () => {
  it.each([
    {
      from: "the tile's node",
      render: () => renderChatTileForOwner(OWNER),
    },
    { from: "the loaded session alone", render: renderChatTile },
  ])(
    "says how the webhook is doing, its bot's owner known from $from",
    async ({ render }) => {
      render();
      await screen.findByText("Host chat content");
      emitWebhookTurn();
      await settleLegendList();

      const card = await screen.findByRole("region", {
        name: "Webhook added: Alerts",
      });
      expect(await within(card).findByText(/^Last request /)).toBeTruthy();
      expect(within(card).queryByRole("button")).toBeNull();
      expect(
        __getOpenEpicRegistryForTests().get(EPIC_ID)?.store.getState().chats
          .byId[CHAT_ARTIFACT.id],
      ).toBeUndefined();
      expect(calls).toEqual([
        {
          op: "webhooks.list",
          bot: {
            taskId: EPIC_ID,
            botOwnerKey: OWNER,
            botChatId: CHAT_ARTIFACT.id,
          },
        },
      ]);
    },
  );
});
