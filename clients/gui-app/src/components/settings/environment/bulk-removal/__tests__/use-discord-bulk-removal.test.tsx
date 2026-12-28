import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type {
  DiscordBot,
  DiscordServer,
} from "@traycer/protocol/environment/connector-discord-bots";
import {
  usageBotKey,
  type ConnectorUsageBot,
} from "@traycer/protocol/environment/connector-usage";
import {
  mountSignedInTeamPage,
  poolSource,
  TEAM_TEST_VIEWER,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  BotConnectorSettingsClientContext,
  type BotConnectorSettingsClient,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import { useDiscordServersQuery } from "@/hooks/bot-connectors/use-bot-discord";
import type { ConnectorUse } from "../../connector-list-model";
import type { ServiceBulkRemoval } from "../types";
import { openQuestion } from "./removal-question-support";
import { useDiscordBulkRemoval } from "../use-discord-bulk-removal";

const ENVIRONMENT_ID = "env-a";
const FAILED = "Couldn't remove it. Try again.";

function uuid(server: number, bot: number): string {
  return `77777777-0000-4000-8000-${String(server * 100 + bot).padStart(12, "0")}`;
}

function member(server: number, bot: number): DiscordBot {
  return {
    taskId: `task-${String(bot)}`,
    botOwnerKey: `owner-${String(bot)}`,
    botChatId: `chat-${String(bot)}`,
    title: `Bot ${String(bot)}`,
    id: uuid(server, bot),
    canEdit: true,
    state: "live",
    name: `Bot ${String(bot)}`,
    refusal: null,
  };
}

function serverWith(
  index: number,
  name: string,
  bots: readonly DiscordBot[],
): DiscordServer {
  return {
    serverId: `90000000000000000${String(index)}`,
    name,
    state: "connected",
    install: {
      installKey: `install-${String(index)}`,
      ownershipGeneration: "88888888-0000-4000-8000-000000000001",
      credentialRevision: 1,
    },
    openUrl: `https://discord.com/channels/90000000000000000${String(index)}`,
    reconnectingSince: null,
    answersAsTraycer: false,
    bots: [...bots],
    botCount: bots.length,
  };
}

/** Discord's bots as traycer-server answers for them. */
class DiscordCloud implements BotConnectorSettingsClient {
  servers: readonly DiscordServer[] = [
    serverWith(
      1,
      "Acme HQ",
      [1, 2, 3].map((bot) => member(1, bot)),
    ),
    serverWith(2, "Pixel Club", [member(2, 1)]),
  ];
  readsFail = false;
  /** The row whose removal the server turns down. */
  refusedId: string | null = null;
  session = 1;
  readonly reads: BotConnectorSettingsRequest[] = [];
  readonly removed: string[] = [];
  /** Runs as a bot's own servers are asked for, before the answer. */
  beforeBotRead: () => void = () => undefined;

  signIn() {
    return { identity: TEAM_TEST_VIEWER, session: this.session, credential: 1 };
  }

  subscribe(): () => void {
    return () => undefined;
  }

  namesIn(name: string): readonly string[] {
    const server = this.servers.find((entry) => entry.name === name);
    return server?.bots.map(({ title }) => title) ?? [];
  }

  send(
    request: BotConnectorSettingsRequest,
  ): Promise<BotConnectorSettingsResult> {
    if (request.op === "discord.servers") {
      const { query } = request;
      this.reads.push(request);
      if (this.readsFail) return Promise.resolve({ kind: "unavailable" });
      const own = "taskId" in query ? usageBotKey(query) : null;
      if (own !== null) this.beforeBotRead();
      return Promise.resolve({
        kind: "ok",
        answer: {
          op: request.op,
          discord: {
            environmentId: ENVIRONMENT_ID,
            servers: this.servers.map((server) => ({
              ...server,
              bots: server.bots.filter(
                (bot) => own === null || usageBotKey(bot) === own,
              ),
            })),
            waiting: [],
            readsAllMessages: true,
          },
        },
      });
    }
    if (request.op !== "discord.remove")
      return Promise.resolve({ kind: "not_found" });
    const { id } = request.write;
    this.removed.push(id);
    if (id === this.refusedId) return Promise.resolve({ kind: "unavailable" });
    this.servers = this.servers.map((server) => ({
      ...server,
      bots: server.bots.filter((bot) => bot.id !== id),
    }));
    return Promise.resolve({
      kind: "ok",
      answer: { op: request.op, state: "ended" },
    });
  }
}

let cloud: DiscordCloud;
beforeEach(() => {
  cloud = new DiscordCloud();
});
afterEach(cleanup);

/** The question over the row of Acme HQ, with that page's own list of servers. */
function setup(bots: readonly ConnectorUsageBot[]) {
  const harness = mountSignedInTeamPage(poolSource("editor"), {});
  // Else a failed read is tried again in real time.
  harness.queryClient.setQueryDefaults(["bot-connector-settings"], {
    retryDelay: 0,
  });
  const usedBy: ConnectorUse = {
    environmentId: ENVIRONMENT_ID,
    installKey: "install-1",
    connectedBy: null,
    connected: true,
    bots,
    more: 0,
  };
  const wrapper = ({ children }: { readonly children: ReactNode }) => (
    <harness.Wrapper>
      <BotConnectorSettingsClientContext value={cloud}>
        {children}
      </BotConnectorSettingsClientContext>
    </harness.Wrapper>
  );
  return { usedBy, wrapper };
}

function ask(bots: readonly ConnectorUsageBot[], open: boolean) {
  const { usedBy, wrapper } = setup(bots);
  return renderHook(
    (props: { readonly open: boolean }) => ({
      removal: useDiscordBulkRemoval({ usedBy, bots, open: props.open }),
      list: useDiscordServersQuery(props.open ? ENVIRONMENT_ID : null, false),
    }),
    { wrapper, initialProps: { open } },
  );
}

function removeAll(
  asked: { readonly current: { readonly removal: ServiceBulkRemoval } },
  bots: readonly ConnectorUsageBot[],
): Promise<readonly (string | null)[]> {
  return act(() =>
    Promise.all(
      bots.map((bot) =>
        asked.current.removal.remove(bot).then(
          () => null,
          (error: unknown) => (error instanceof Error ? error.message : "?"),
        ),
      ),
    ),
  );
}

describe("removing several bots from one Discord server", () => {
  it("removes the Discord memberships the first complete question showed", async () => {
    const { usedBy, wrapper } = setup([member(1, 1), member(1, 2)]);
    const view = openQuestion(
      "Discord",
      usedBy,
      useDiscordBulkRemoval,
      wrapper,
    );
    await view.confirm(new Map());
    expect(cloud.removed.sort()).toEqual([uuid(1, 1), uuid(1, 2)]);
    view.close();
  });

  it("reads nothing before the question is open, then says what it does to them all", async () => {
    const view = ask([member(1, 1), member(1, 2)], false);
    // The page mounts once its sign-in is read.
    await waitFor(() => expect(view.result.current).not.toBeNull());
    expect(view.result.current.removal).toMatchObject({
      body: null,
      failed: null,
    });
    expect(cloud.reads).toEqual([]);

    view.rerender({ open: true });
    await waitFor(() =>
      expect(view.result.current.removal.body).toBe(
        "They stop answering in Acme HQ. Their messages there stay. Where people wrote their names, Discord shows @unknown-role.",
      ),
    );
  });

  it("asks about one bot in the words of its own settings", async () => {
    const { result } = ask([member(1, 1)], true);
    await waitFor(() =>
      expect(result.current.removal.body).toBe(
        "It stops answering in Acme HQ. Its messages there stay. Where people wrote its name, Discord shows @unknown-role.",
      ),
    );
  });

  it("takes them out of that server at the same time, and leaves a bot in its other server", async () => {
    const bots = [member(1, 1), member(1, 2), member(1, 3)];
    const { result } = ask(bots, true);
    await waitFor(() => expect(result.current.list.isSuccess).toBe(true));

    expect(await removeAll(result, bots)).toEqual([null, null, null]);

    expect([...cloud.removed].sort()).toEqual([
      uuid(1, 1),
      uuid(1, 2),
      uuid(1, 3),
    ]);
    expect(cloud.namesIn("Pixel Club")).toEqual(["Bot 1"]);
    await waitFor(() =>
      expect(
        result.current.list.data?.servers.map(({ bots: left }) => left.length),
      ).toEqual([0, 1]),
    );
  });

  it("says which one failed while the others go", async () => {
    const bots = [member(1, 1), member(1, 2), member(1, 3)];
    cloud.refusedId = uuid(1, 2);
    const { result } = ask(bots, true);
    await waitFor(() => expect(result.current.list.isSuccess).toBe(true));

    expect(await removeAll(result, bots)).toEqual([null, FAILED, null]);

    expect(cloud.namesIn("Acme HQ")).toEqual(["Bot 2"]);
    await waitFor(() =>
      expect(
        result.current.list.data?.servers[0].bots.map(({ title }) => title),
      ).toEqual(["Bot 2"]),
    );
  });

  it("sends nothing for a bot that the person can't edit any more", async () => {
    const bots = [member(1, 1), member(1, 2)];
    const { result } = ask(bots, true);
    await waitFor(() => expect(result.current.list.isSuccess).toBe(true));
    cloud.servers = [
      serverWith(1, "Acme HQ", [
        { ...member(1, 1), canEdit: false },
        member(1, 2),
      ]),
    ];

    expect(await removeAll(result, bots)).toEqual([FAILED, null]);

    expect(cloud.removed).toEqual([uuid(1, 2)]);
  });

  it("fails only a bot that was taken out and added again since the question opened", async () => {
    const bots = [member(1, 1), member(1, 2)];
    const { result } = ask(bots, true);
    await waitFor(() => expect(result.current.removal.body).not.toBeNull());
    const addedAgain = { ...member(1, 1), id: uuid(9, 1) };
    cloud.servers = [serverWith(1, "Acme HQ", [addedAgain, member(1, 2)])];
    // The list behind the question may have the new row by then.
    await act(() => result.current.list.refetch());

    expect(await removeAll(result, bots)).toEqual([FAILED, null]);
    expect(cloud.removed).toEqual([uuid(1, 2)]);

    expect(await removeAll(result, [member(1, 1)])).toEqual([null]);
    expect(cloud.removed).toEqual([uuid(1, 2), uuid(9, 1)]);
  });

  it("sends nothing for a bot that is only in another server by now", async () => {
    const { result } = ask([member(1, 1)], true);
    await waitFor(() => expect(result.current.list.isSuccess).toBe(true));
    cloud.servers = [
      serverWith(1, "Acme HQ", []),
      serverWith(2, "Pixel Club", [member(2, 1)]),
    ];

    expect(await removeAll(result, [member(1, 1)])).toEqual([FAILED]);

    expect(cloud.removed).toEqual([]);
  });

  it("sends nothing once another session has signed in", async () => {
    const { result } = ask([member(1, 1)], true);
    await waitFor(() => expect(result.current.list.isSuccess).toBe(true));
    cloud.beforeBotRead = () => {
      cloud.session = 2;
    };

    expect(await removeAll(result, [member(1, 1)])).toEqual([FAILED]);

    expect(cloud.removed).toEqual([]);
  });

  it("offers to read again when Discord couldn't be read", async () => {
    cloud.readsFail = true;
    const { result } = ask([member(1, 1)], true);
    await waitFor(() =>
      expect(result.current.removal.failed?.message).toBe(
        "Couldn't load Discord.",
      ),
    );
    expect(result.current.removal.body).toBeNull();

    cloud.readsFail = false;
    act(() => result.current.removal.failed?.retry());
    await waitFor(() => expect(result.current.removal.body).not.toBeNull());
    expect(result.current.removal.failed).toBeNull();
  });
});
