import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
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
import {
  ENVIRONMENT_ID,
  environmentAnswer,
  harness,
  installLiveHarness,
  renderLive,
  serveListed,
} from "./connector-proposal-live-test-support";

installLiveHarness();

/** Presses Connect on a service's card in a bot's chat; answers what it sent. */
async function pressConnect(catalogueId: string) {
  const server = createServer({
    gitlab: { connection: GITLAB_CONNECTION, bot: null },
  });
  harness.botChat = { bot: BOT, client: server.client };
  const connect = vi.fn<UnifiedConnectorConnect>();
  serveListed(catalogueId, "disconnected");
  renderLive({
    catalogueId,
    environmentResolver: environmentAnswer(ENVIRONMENT_ID),
    connect,
    dismiss: vi.fn(),
  });
  fireEvent.click(await screen.findByRole("button", { name: "Connect" }));
  await waitFor(() => expect(connect).toHaveBeenCalledTimes(1));
  return { server, forBot: connect.mock.calls[0][0].forBot };
}

describe("a connect card in a bot's chat", () => {
  it("sends the bot with a GitLab Connect, and adds it once connected", async () => {
    const { server, forBot } = await pressConnect("gitlab");
    expect(forBot?.bot).toEqual(BOT);
    expect(opsOf(server, "gitlab.add")).toHaveLength(0);

    act(() => {
      forBot?.ended("connected", false);
    });

    await waitFor(() =>
      expect(opsOf(server, "gitlab.add").map(({ write }) => write)).toEqual([
        { ...BOT, installKey: GITLAB_CONNECTION.installKey },
      ]),
    );
  });

  it("stores the bot's picture before it adds it", async () => {
    warmEpic(BOT.taskId, [chatProjection(BOT.botChatId, {})]);
    onTestFinished(coolAllEpics);
    const { server, forBot } = await pressConnect("gitlab");

    act(() => {
      forBot?.ended("connected", false);
    });

    await waitFor(() => expect(server.state.gitlab?.bot).not.toBeNull());
    expect(server.requests.map(({ op }) => op)).toEqual([
      "gitlab.get",
      "picture.get",
      "picture.stage",
      "picture.update",
      "gitlab.add",
    ]);
  });

  it("sends no bot with another service's Connect", async () => {
    const { forBot } = await pressConnect("slack");

    expect(forBot).toBeNull();
  });
});
