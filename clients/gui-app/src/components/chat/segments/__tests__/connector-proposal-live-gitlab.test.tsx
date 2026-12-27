import { act, fireEvent, waitFor } from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { UnifiedConnectorConnect } from "@/components/chat/segments/connector-proposal-connect";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  BOT,
  createServer,
  GITLAB_CONNECTION,
  opsOf,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import {
  EpicSessionContext,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import {
  ENVIRONMENT_ID,
  VIEWER_ID,
  environmentAnswer,
  installLiveHarness,
  pressableConnect,
  renderLive,
  serveListed,
} from "./connector-proposal-live-test-support";

installLiveHarness();

/** Presses Connect on a service's card in a bot's chat, in `task` where one is open; answers what it sent. */
async function pressConnect(
  catalogueId: string,
  person: "owner" | "teammate",
  bot: ConnectorBotKey,
  task: OpenEpicStoreHandle | null,
) {
  const server = createServer({
    gitlab: { connection: GITLAB_CONNECTION, bot: null },
  });
  const connect = vi.fn<UnifiedConnectorConnect>();
  serveListed(catalogueId, "disconnected");
  const { queryClient } = renderLive({
    catalogueId,
    environmentResolver: environmentAnswer(ENVIRONMENT_ID),
    connect,
    dismiss: vi.fn(),
    canEdit: person === "owner",
    canWrite: true,
    bot,
    around: (tree) => (
      <BotConnectorSettingsClientContext value={server.client}>
        <EpicSessionContext value={task}>{tree}</EpicSessionContext>
      </BotConnectorSettingsClientContext>
    ),
  });
  fireEvent.click(await pressableConnect());
  await waitFor(() => expect(connect).toHaveBeenCalledTimes(1));
  return { server, queryClient, forBot: connect.mock.calls[0][0].forBot };
}

describe("a connect card in a bot's chat", () => {
  it("sends the bot with a GitLab Connect, and adds it once connected", async () => {
    const { server, forBot } = await pressConnect("gitlab", "owner", BOT, null);
    expect(forBot?.bot).toEqual(BOT);
    expect(opsOf(server, "gitlab.add")).toHaveLength(0);

    act(() => forBot?.approvedInstall(GITLAB_CONNECTION.installKey));

    await waitFor(() =>
      expect(opsOf(server, "gitlab.add").map(({ write }) => write)).toEqual([
        { ...BOT, installKey: GITLAB_CONNECTION.installKey },
      ]),
    );
  });

  it("stores the bot's picture before it adds it", async () => {
    warmEpic(BOT.taskId, [chatProjection(BOT.botChatId, {})]);
    onTestFinished(coolAllEpics);
    const { server, forBot } = await pressConnect("gitlab", "owner", BOT, null);

    act(() => forBot?.approvedInstall(GITLAB_CONNECTION.installKey));

    await waitFor(() => expect(server.state.gitlab?.bot).not.toBeNull());
    expect(server.requests.map(({ op }) => op)).toEqual([
      "gitlab.get",
      "picture.get",
      "picture.stage",
      "picture.update",
      "gitlab.add",
    ]);
  });

  it("does not add a bot when refresh sees a different GitLab install", async () => {
    warmEpic(BOT.taskId, [chatProjection(BOT.botChatId, {})]);
    onTestFinished(coolAllEpics);
    const { server, forBot, queryClient } = await pressConnect(
      "gitlab",
      "owner",
      BOT,
      null,
    );
    const approved = "00000000-0000-4000-8000-000000000072";

    act(() => forBot?.approvedInstall(approved));

    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    const requests = server.requests.map(({ op }) => op);
    expect(requests).toContain("gitlab.get");
    expect(requests).not.toContain("gitlab.add");
    expect(requests.filter((op) => op.startsWith("picture."))).toEqual([]);
  });

  it.each([
    { whose: "another service's", catalogueId: "slack", person: "owner" },
    { whose: "a teammate's GitLab", catalogueId: "gitlab", person: "teammate" },
  ] as const)(
    "sends no bot with $whose Connect",
    async ({ catalogueId, person }) => {
      const { forBot } = await pressConnect(catalogueId, person, BOT, null);

      expect(forBot).toBeNull();
    },
  );

  it.each([
    { who: "the person who created it", starter: VIEWER_ID, sent: true },
    { who: "somebody else of the team", starter: "user-2", sent: false },
  ])(
    "on the team's own computer, sends the team's bot with a Connect by $who: $sent",
    async ({ starter, sent }) => {
      const bot = { ...BOT, botOwnerKey: "env_team" };
      const chat = chatProjection(bot.botChatId, {
        userId: bot.botOwnerKey,
        hostId: "host-team",
        ownedByViewer: true,
      });
      warmEpic(bot.taskId, [chat]);
      onTestFinished(coolAllEpics);
      const task = getOpenEpicRegistry().peek(bot.taskId);
      task?.store.setState({
        chatRecordStarters: {
          [chatRecordKey(bot.botOwnerKey, "host-team", bot.botChatId)]: starter,
        },
      });

      const { forBot } = await pressConnect("gitlab", "owner", bot, task);

      expect(forBot?.bot ?? null).toEqual(sent ? bot : null);
    },
  );
});
