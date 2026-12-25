import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { UnifiedConnectorConnect } from "@/components/chat/segments/connector-proposal-connect";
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
  return { server, forBots: connect.mock.calls[0][0].forBots };
}

describe("a connect card in a bot's chat", () => {
  it("sends the bot with a GitLab Connect, and adds it once connected", async () => {
    const { server, forBots } = await pressConnect("gitlab");
    expect(forBots.map(({ bot }) => bot)).toEqual([BOT]);
    expect(opsOf(server, "gitlab.add")).toHaveLength(0);

    act(() => {
      for (const { connected } of forBots) connected();
    });

    await waitFor(() =>
      expect(opsOf(server, "gitlab.add").map(({ write }) => write)).toEqual([
        { ...BOT, installKey: GITLAB_CONNECTION.installKey },
      ]),
    );
  });

  it("sends no bot with another service's Connect", async () => {
    const { forBots } = await pressConnect("slack");

    expect(forBots).toEqual([]);
  });
});
