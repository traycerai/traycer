import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  connectorReturnSteps,
  mountConnectorReturns,
  wireJson,
} from "@/components/settings/environment/__tests__/connector-return-runtime-test-support";
import {
  mountSignedInTeamPage,
  poolSource,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { useDiscordPage } from "@/hooks/bot-connectors/use-discord-page";
import { useConnectorServices } from "@/hooks/environment/use-connector-services";

const ENVIRONMENT_ID = "env-a";

afterEach(cleanup);

const DISCORD_ROW = {
  catalogueId: "discord",
  tools: null,
  events: { status: "disconnected", installs: [] },
  actionSnapshot: { tools: null, install: null },
};

function tripFor(waitingId: string, botName: string) {
  return {
    bot: { taskId: "task-1", botOwnerKey: "owner-1", botChatId: "chat-1" },
    waitingId,
    botName,
    serverId: null,
  };
}

const FIRST = "11111111-1111-4111-8111-111111111111";
const SECOND = "22222222-2222-4222-8222-222222222222";

/** The hook over the real connect-return runtime, once Discord's row is read. */
async function mountDiscordPage() {
  const harness = mountSignedInTeamPage(poolSource("owner"), {});
  harness.cloudResponses.set(
    `GET /api/v3/environments/${ENVIRONMENT_ID}/connector-services`,
    () => wireJson(200, { connectors: [DISCORD_ROW] }),
  );
  const { wire } = await mountConnectorReturns(harness, {
    capabilities: () =>
      wireJson(200, {
        version: 1,
        providers: ["discord"],
        fixedMcpCatalogueIds: [],
        discordBots: true,
      }),
  });
  const view = renderHook(
    () => {
      const services = useConnectorServices(ENVIRONMENT_ID);
      return { page: useDiscordPage(ENVIRONMENT_ID, services), services };
    },
    { wrapper: harness.Wrapper },
  );
  await waitFor(() => expect(view.result.current.services.data).toBeDefined());
  const open = (
    waitingId: string,
    botName: string,
    onEnd: (end: string) => void,
  ) =>
    act(() =>
      view.result.current.page.open({
        server: null,
        trip: tripFor(waitingId, botName),
        onEnd,
      }),
    );
  return { harness, wire, open };
}

describe("opening Discord's page", () => {
  it("ends the open trip before it starts the next", async () => {
    const { harness, wire, open } = await mountDiscordPage();
    const first = vi.fn();
    await open(FIRST, "Triage Bot", first);
    expect(wire.starts()).toHaveLength(1);
    expect(first).not.toHaveBeenCalled();

    const second = vi.fn();
    await open(SECOND, "Sorter", second);

    const steps = connectorReturnSteps(harness, 0);
    expect(steps).toContain("POST cancel");
    expect(steps.indexOf("POST cancel")).toBeLessThan(
      steps.lastIndexOf("POST discord/prepare"),
    );
    expect(first).toHaveBeenCalledWith("cancelled");
    expect(wire.starts()).toHaveLength(2);
    expect(second).not.toHaveBeenCalled();
  });
});
