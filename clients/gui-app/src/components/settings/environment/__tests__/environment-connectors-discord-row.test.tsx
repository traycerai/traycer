import { ALL_METHODS, handlers } from "./environment-mcp-servers-test-support";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import { DISCORD_ADMIN_LINK_USER_PATH } from "@traycer/protocol/environment/connector-discord-pages";
import { ConnectorListDiscord } from "@/__tests__/browser/connector-list-discord";
import {
  BotConnectorSettingsClientContext,
  type BotConnectorSettingsClient,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import {
  discordPage,
  resetDiscordPage,
} from "@/components/task-bots/bot-channels/__tests__/discord-page-mock";
import { useBotSettingsDialogStore } from "@/components/task-bots/bot-settings-dialog-store";
import {
  CONNECTOR_SERVICES_PATH,
  EMPTY_ACTION_SNAPSHOT,
  confirmDisconnect,
} from "./environment-connectors-support";
import { settled } from "./environment-connectors-plain-row-support";
import {
  choose,
  connectorsNamed,
  isTile,
  offeredBy,
  rowButton,
  standingOf,
  waitForOffer,
} from "./connector-list-test-support";
import { negotiateMethods } from "./mcp-skills-test-support";
import {
  TEAM_TEST_VIEWER,
  mountSignedInTeamPage,
  poolSource,
} from "./team-configuration-test-support";

vi.mock(
  "@/hooks/bot-connectors/use-discord-page",
  () =>
    import("@/components/task-bots/bot-channels/__tests__/discord-page-mock"),
);

const ACME = "Acme HQ";
const SIGN_IN: BotConnectorSignIn = {
  identity: TEAM_TEST_VIEWER,
  session: 1,
  credential: 1,
};

type DiscordWrite = Extract<
  BotConnectorSettingsRequest,
  { op: "discord.add" | "discord.remove" | "discord.disconnect" }
>;

class DiscordClient implements BotConnectorSettingsClient {
  readonly writes: DiscordWrite[] = [];

  constructor(private readonly discord: ConnectorListDiscord) {}

  signIn(): BotConnectorSignIn {
    return SIGN_IN;
  }

  subscribe(): () => void {
    return () => undefined;
  }

  send(
    request: BotConnectorSettingsRequest,
  ): Promise<BotConnectorSettingsResult> {
    if (
      request.op === "discord.add" ||
      request.op === "discord.remove" ||
      request.op === "discord.disconnect"
    )
      this.writes.push(request);
    return Promise.resolve(
      this.discord.answer(request, "env-a") ?? { kind: "not_found" },
    );
  }
}

let discord: ConnectorListDiscord;

beforeEach(() => {
  resetDiscordPage();
  useBotSettingsDialogStore.setState({ target: null, pendingUsage: null });
  discord = new ConnectorListDiscord();
  discord.served = true;
});

/** What Traycer has a person send to a server's admin. */
const ADMIN_MESSAGE =
  "Please let Checkout Reviewer into our Discord: https://platform.example/discord/admin#token";

async function mountPage(role: "editor" | "viewer"): Promise<DiscordClient> {
  negotiateMethods(ALL_METHODS);
  const harness = mountSignedInTeamPage(
    poolSource(role),
    handlers({ servers: () => [], hostServers: [] }),
  );
  harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
    status: 200,
    text: JSON.stringify({
      connectors: [
        {
          catalogueId: "discord",
          tools: null,
          events: { status: "disconnected", installs: [] },
          actionSnapshot: EMPTY_ACTION_SNAPSHOT,
        },
      ],
    }),
  }));
  harness.cloudResponses.set(`POST ${DISCORD_ADMIN_LINK_USER_PATH}`, () => ({
    status: 200,
    text: JSON.stringify({
      url: "https://platform.example/discord/admin#token",
      message: ADMIN_MESSAGE,
      expiresAtMs: Date.now() + 86_400_000,
    }),
  }));
  const client = new DiscordClient(discord);
  render(
    <BotConnectorSettingsClientContext value={client}>
      <EnvironmentMcpServersPage />
    </BotConnectorSettingsClientContext>,
    { wrapper: harness.Wrapper },
  );
  await waitFor(() => expect(connectorsNamed("Discord")).not.toEqual([]));
  await settled(harness);
  return client;
}

/** The lines of Discord's rows, in order. None while it is only a tile. */
function standings(): string[] {
  return connectorsNamed("Discord")
    .filter((item) => !isTile(item))
    .map(standingOf);
}

async function rowSaying(line: string): Promise<HTMLElement> {
  await waitFor(() => expect(standings()).toContain(line));
  const row = connectorsNamed("Discord").find(
    (item) => !isTile(item) && standingOf(item) === line,
  );
  if (row === undefined) throw new Error(`no row says ${line}`);
  return row;
}

async function pickBot(title: string): Promise<void> {
  const dialog = await screen.findByRole("dialog", {
    name: "Add a bot to Discord",
  });
  await userEvent.click(within(dialog).getByRole("button", { name: title }));
}

/** Discord's page has put Traycer into `server`, and the person is back. */
async function finishPage(server: string): Promise<void> {
  await waitFor(() => expect(discordPage.starts).toHaveLength(1));
  discord.finish(server);
  act(() => discordPage.starts[0].onEnd("connected"));
}

describe("connecting Discord from the list", () => {
  it("adds the picked bot to the server that Discord's page ends in", async () => {
    const client = await mountPage("editor");

    choose(connectorsNamed("Discord")[0], "Connect");
    await pickBot("Checkout Reviewer");
    await waitFor(() => expect(discordPage.starts).toHaveLength(1));
    const { server, trip } = discordPage.starts[0];
    expect(server).toBeNull();
    expect(trip).toMatchObject({
      botName: "Checkout Reviewer",
      serverId: null,
    });
    await finishPage(ACME);

    const row = await rowSaying("Connected · Acme HQ · 1 bot");
    await waitForOffer(() =>
      expect(offeredBy(row)).toEqual([
        "Open Checkout Reviewer",
        "Add a bot",
        "Disconnect for Acme",
      ]),
    );
    expect(client.writes.map(({ op }) => op)).toEqual([
      "discord.add",
      "discord.add",
    ]);
    expect(client.writes[1].write).toMatchObject({
      serverId: null,
      waitingId: trip?.waitingId,
    });
  });

  it("is a tile again after a cancel, and leaves the wait to Discord's page", async () => {
    const client = await mountPage("editor");
    choose(connectorsNamed("Discord")[0], "Connect");
    await pickBot("Checkout Reviewer");
    await waitFor(() => expect(discordPage.starts).toHaveLength(1));

    act(() => discordPage.starts[0].onEnd("cancelled"));

    await waitFor(() => expect(standings()).toEqual([]));
    expect(client.writes.map(({ op }) => op)).toEqual(["discord.add"]);
  });

  it("tries a failed trip again for the same bot and the same wait", async () => {
    const client = await mountPage("editor");
    choose(connectorsNamed("Discord")[0], "Connect");
    await pickBot("Checkout Reviewer");
    await waitFor(() => expect(discordPage.starts).toHaveLength(1));
    const { trip } = discordPage.starts[0];
    discordPage.attempt = {
      github: false,
      key: "discord",
      name: "Discord",
      catalogueId: "discord",
      phase: 1,
      state: { kind: "failed" },
      busy: false,
      doing: null,
      failure: { code: "cancelled", reason: null, approvalUrl: null },
      browserFailed: false,
      second: false,
      cancelling: false,
      exhausted: false,
      copyLimit: false,
      line: null,
      workspace: null,
      asksForEvents: false,
      discord: trip,
    };
    act(() => discordPage.starts[0].onEnd("attempt_failed"));

    const row = connectorsNamed("Discord")[0];
    await waitFor(() =>
      expect(offeredBy(row)).toEqual(["Try again", "Dismiss"]),
    );
    choose(row, "Try again");

    await waitFor(() => expect(discordPage.starts).toHaveLength(2));
    expect(client.writes.map(({ write }) => write)).toEqual([
      expect.objectContaining({ botChatId: "chat-0", waitingId: null }),
      expect.objectContaining({
        botChatId: "chat-0",
        waitingId: trip?.waitingId,
      }),
    ]);
  });

  it("adds a bot to the server whose menu asked, without Discord's page", async () => {
    discord.join(ACME, 1, {});
    discord.join("Pixel Club", 1, {});
    const client = await mountPage("editor");

    choose(await rowSaying("Connected · Pixel Club · 1 bot"), "Add a bot");
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).queryByRole("button", { name: "Checkout Reviewer" }),
    ).toBeNull();
    await pickBot("Release Notes");

    await rowSaying("Connected · Pixel Club · 2 bots");
    expect(standings()).toContain("Connected · Acme HQ · 1 bot");
    expect(discordPage.starts).toEqual([]);
    expect(client.writes).toHaveLength(1);
  });

  it("says why Discord refused the bot, and opens that bot's channels", async () => {
    discord.join(ACME, 1, {});
    discord.refusal = "name_taken";
    await mountPage("editor");

    choose(await rowSaying("Connected · Acme HQ · 1 bot"), "Add a bot");
    await pickBot("Release Notes");
    const row = await rowSaying("Acme HQ already has @Release Notes");
    choose(row, "Open Release Notes");

    await waitFor(() =>
      expect(useBotSettingsDialogStore.getState().pendingUsage).toMatchObject({
        bot: { botChatId: "chat-1" },
        initialTab: "channels",
      }),
    );
  });
});

describe("a server that Traycer was removed from", () => {
  it("gets every bot back that it had, after one trip to its own page", async () => {
    discord.join(ACME, 3, {});
    discord.lose(ACME);
    const client = await mountPage("editor");

    choose(await rowSaying("Removed from Acme HQ"), "Add again");
    await waitFor(() => expect(discordPage.starts).toHaveLength(1));
    expect(discordPage.starts[0].server).toMatchObject({
      state: "removed",
      install: { installKey: "66666666-0000-4000-8000-000000000001" },
    });
    await finishPage(ACME);

    await rowSaying("Connected · Acme HQ · 3 bots");
    expect(discordPage.starts).toHaveLength(1);
    expect(
      client.writes.map(({ write }) =>
        "botChatId" in write ? write.botChatId : null,
      ),
    ).toEqual(["chat-0", "chat-0", "chat-1", "chat-2"]);
  });
});

describe("a server whose bots answer as Traycer", () => {
  it("opens that server's page for no bot", async () => {
    discord.join(ACME, 2, { answersAsTraycer: true });
    const client = await mountPage("editor");

    choose(
      await rowSaying("Bots answer as Traycer in Acme HQ"),
      "Fix in Discord",
    );

    await waitFor(() => expect(discordPage.starts).toHaveLength(1));
    expect(discordPage.starts[0]).toMatchObject({
      server: {
        install: { installKey: "66666666-0000-4000-8000-000000000001" },
      },
      trip: null,
    });
    expect(client.writes).toEqual([]);
  });
});

describe("disconnecting one of two servers", () => {
  beforeEach(() => {
    discord.join(ACME, 2, {});
    discord.join("Pixel Club", 1, {});
  });

  it("says how many bots leave, and keeps the other", async () => {
    const client = await mountPage("editor");

    choose(
      await rowSaying("Connected · Acme HQ · 2 bots"),
      "Disconnect for Acme",
    );
    expect(await screen.findByText("Both bots leave Acme HQ.")).toBeTruthy();
    confirmDisconnect();

    await waitFor(() =>
      expect(standings()).toEqual(["Connected · Pixel Club · 1 bot"]),
    );
    expect(client.writes.map(({ write }) => write)).toEqual([
      {
        environmentId: "env-a",
        installs: [
          expect.objectContaining({
            installKey: "66666666-0000-4000-8000-000000000001",
          }),
        ],
      },
    ]);
  });

  it("stays, with nothing to press, until Discord lets go", async () => {
    discord.slow = true;
    await mountPage("editor");

    choose(
      await rowSaying("Connected · Acme HQ · 2 bots"),
      "Disconnect for Acme",
    );
    confirmDisconnect();

    expect(offeredBy(await rowSaying("Leaving Acme HQ"))).toEqual([]);
  });
});

describe("a bot that waits for a server's admin", () => {
  it("has the message for the admin to copy", async () => {
    const user = userEvent.setup();
    discord.waitForAdmin();
    await mountPage("editor");

    const row = await rowSaying("Waiting for a server admin");
    await waitFor(() =>
      expect(offeredBy(row)).toEqual(["Copy message", "Cancel"]),
    );
    await waitFor(() =>
      expect(rowButton(row, "Copy message")?.hasAttribute("disabled")).toBe(
        false,
      ),
    );
    await user.click(within(row).getByRole("button", { name: "Copy message" }));

    expect(await navigator.clipboard.readText()).toBe(ADMIN_MESSAGE);
  });

  it("leaves the list on ✕", async () => {
    discord.waitForAdmin();
    const client = await mountPage("editor");

    choose(await rowSaying("Waiting for a server admin"), "Cancel");

    await waitFor(() => expect(standings()).toEqual([]));
    expect(client.writes.map(({ op }) => op)).toEqual(["discord.remove"]);
  });
});

describe("Discord's rows for a person who cannot change connectors", () => {
  it.each([
    ["Removed from Acme HQ", () => discord.lose(ACME)],
    ["Connected · Acme HQ · 2 bots", () => undefined],
  ])("say %s with nothing to change", async (line, change) => {
    discord.join(ACME, 2, {});
    change();
    await mountPage("viewer");

    const offered = offeredBy(await rowSaying(line));
    expect(offered.filter((name) => name !== "Open in Discord")).toEqual([]);
  });
});
