import { ALL_METHODS, handlers } from "./environment-mcp-servers-test-support";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type {
  EnvironmentTransportAnswer,
  EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import { encodeBase64 } from "@traycer-clients/shared/cloud-chat/bytes";
import { botPictureSourceOf } from "@traycer-clients/shared/host-client/bot-picture-source";
import {
  DISCORD_ACCOUNT_USER_PATH,
  DISCORD_ADMIN_LINK_USER_PATH,
} from "@traycer/protocol/environment/connector-discord-pages";
import type {
  DiscordBot,
  DiscordServer,
} from "@traycer/protocol/environment/connector-discord-bots";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import { ConnectorListDiscord } from "@/__tests__/browser/connector-list-discord";
import {
  BotConnectorSettingsClientContext,
  type BotConnectorSettingsClient,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import type { ReturnView } from "@/components/settings/environment/connector-return-broker";
import { DiscordBotPicker } from "@/components/settings/environment/discord-bot-picker";
import {
  DiscordServerRow,
  DiscordTrip,
} from "@/components/settings/environment/discord-connection-row";
import type { DiscordListing } from "@/components/settings/environment/discord-connection-model";
import type { ConnectorListPage } from "@/components/settings/environment/connector-settled-row";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import {
  createServer,
  opsOf,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  discordPage,
  resetDiscordPage,
} from "@/components/task-bots/bot-channels/__tests__/discord-page-mock";
import { useBotSettingsDialogStore } from "@/components/task-bots/bot-settings-dialog-store";
import { chatMascot, savedChatAppearance } from "@/lib/task-bots/mascot-mark";
import { connectorAnchor } from "@/stores/settings/connectors-page-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
import { mascotPng } from "@/lib/task-bots/mascot-png";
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
  menuOf,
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
const newTask = vi.hoisted(() => ({ start: vi.fn() }));
vi.mock(
  "@/components/task-bots/new-conversation-actions",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/task-bots/new-conversation-actions")
    >()),
    startNewTask: newTask.start,
  }),
);

const ACME = "Acme HQ";
const WAITING = "Checkout Reviewer · Waiting for a server admin";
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
  /** The server's picture routes. Null: a server without them. */
  pictures: Server | null = null;
  private held: {
    readonly op: BotConnectorSettingsRequest["op"];
    readonly released: Promise<void>;
  } | null = null;

  constructor(private readonly discord: ConnectorListDiscord) {}

  signIn(): BotConnectorSignIn {
    return SIGN_IN;
  }

  subscribe(): () => void {
    return () => undefined;
  }

  /** While something is held, the page's reads never all settle. */
  get holds(): boolean {
    return this.held !== null;
  }

  /** Leaves every `op` unanswered until the returned release. */
  hold(op: BotConnectorSettingsRequest["op"]): () => void {
    const { promise, resolve } = Promise.withResolvers<void>();
    this.held = { op, released: promise };
    return () => {
      this.held = null;
      resolve();
    };
  }

  async send(
    request: BotConnectorSettingsRequest,
  ): Promise<BotConnectorSettingsResult> {
    if (
      request.op === "discord.add" ||
      request.op === "discord.remove" ||
      request.op === "discord.disconnect"
    )
      this.writes.push(request);
    if (this.held?.op === request.op) await this.held.released;
    if (this.pictures !== null && request.op.startsWith("picture.")) {
      // That server's client takes only its own stamp of the sign-in.
      const own = this.pictures.client.signIn();
      if (own !== null) return this.pictures.client.send(request, own);
    }
    return this.discord.answer(request, "env-a") ?? { kind: "not_found" };
  }
}

let discord: ConnectorListDiscord;
let client: DiscordClient;
/** The unlinks that were sent, by the environment each one names. */
let unlinks: (string | null)[];
/** What answers an unlink in place of `discord`. */
let unlinkAnswer: EnvironmentTransportAnswer | null;
/** What the page's read of all services says about Discord. */
let summary: Pick<
  EnvironmentConnectorSummary,
  "events" | "actionSnapshot"
> | null;
let failTeamsConnection: boolean;

beforeEach(() => {
  summary = {
    events: { status: "disconnected", installs: [] },
    actionSnapshot: EMPTY_ACTION_SNAPSHOT,
  };
  failTeamsConnection = false;
  resetDiscordPage();
  unlinks = [];
  unlinkAnswer = null;
  useBotSettingsDialogStore.setState({ target: null, pendingUsage: null });
  newTask.start.mockReset();
  discord = new ConnectorListDiscord();
  discord.served = true;
  client = new DiscordClient(discord);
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
      connectors:
        summary === null
          ? []
          : [
              {
                catalogueId: "discord",
                tools: null,
                ...summary,
              },
            ],
    }),
  }));
  if (failTeamsConnection)
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/connector-installs/teams/connection",
      () => ({ status: 500, text: "{}" }),
    );
  harness.cloudResponses.set(`POST ${DISCORD_ADMIN_LINK_USER_PATH}`, () => ({
    status: 200,
    text: JSON.stringify({
      url: "https://platform.example/discord/admin#token",
      message: ADMIN_MESSAGE,
      expiresAtMs: Date.now() + 86_400_000,
    }),
  }));
  const account = (request: EnvironmentTransportRequest) => {
    const answer = discord.respond(request);
    if (answer === null) throw new Error("Discord answers for the account");
    return answer;
  };
  harness.cloudResponses.set(`GET ${DISCORD_ACCOUNT_USER_PATH}`, account);
  harness.cloudResponses.set(
    `DELETE ${DISCORD_ACCOUNT_USER_PATH}`,
    (request) => {
      unlinks.push(new URL(request.url).searchParams.get("environmentId"));
      return unlinkAnswer ?? account(request);
    },
  );
  // Else a failed read is tried again in real time.
  harness.queryClient.setQueryDefaults(["bot-connector-settings"], {
    retryDelay: 0,
  });
  render(
    <BotConnectorSettingsClientContext value={client}>
      <EnvironmentMcpServersPage />
    </BotConnectorSettingsClientContext>,
    { wrapper: harness.Wrapper },
  );
  await screen.findByRole("region", { name: "Connectors" });
  if (!client.holds) await settled(harness);
  return client;
}

function isTinted(row: HTMLElement): boolean {
  return row.classList.contains("connector-row-connected");
}

/** A trip to Discord's page that didn't go through. */
function failedTrip(
  about: Partial<
    Pick<ReturnView, "discord" | "discordInstall" | "bots" | "ownReturn">
  >,
): ReturnView {
  return {
    github: false,
    askers: [],
    key: "discord",
    name: "Discord",
    catalogueId: "discord",
    phase: 1,
    state: { kind: "failed" },
    busy: false,
    doing: null,
    failure: { code: "cancelled", reason: null, approvalUrl: null },
    browserFailed: false,
    approvedPlace: null,
    second: false,
    cancelling: false,
    exhausted: false,
    copyLimit: false,
    line: null,
    workspace: null,
    bots: [],
    discord: null,
    teamsApproval: null,
    discordInstall: null,
    ...about,
  };
}

async function opened(name: string): Promise<HTMLElement> {
  return screen.findByRole("dialog", { name });
}

/** The lines of Discord's rows, in order. None while it is only a tile. */
function standings(): string[] {
  return connectorsNamed("Discord")
    .filter((item) => !isTile(item))
    .map(standingOf);
}

/** A server's bot count lives in its separate count button. */
function botCountOf(row: HTMLElement): string {
  return row.querySelector("[data-connector-count]")?.textContent ?? "";
}

/** The lines of the rows a search leaves on screen. */
function shownStandings(): string[] {
  return connectorsNamed("Discord")
    .filter((item) => !isTile(item) && item.closest("[hidden]") === null)
    .map(standingOf);
}

async function rowSaying(line: string): Promise<HTMLElement> {
  const match = /^(.*) · (\d+ bots?)$/u.exec(line);
  const status = match?.[1] ?? line;
  const count = match?.[2];
  const rows = (): HTMLElement[] =>
    connectorsNamed("Discord").filter((item) => !isTile(item));
  await waitFor(() =>
    expect(
      rows().some(
        (item) =>
          standingOf(item) === status &&
          (count === undefined || botCountOf(item) === count),
      ),
    ).toBe(true),
  );
  const row = rows().find(
    (item) =>
      standingOf(item) === status &&
      (count === undefined || botCountOf(item) === count),
  );
  if (row === undefined) throw new Error(`no row says ${line}`);
  return row;
}

async function pickBot(title: string): Promise<void> {
  const dialog = await screen.findByRole("dialog", {
    name: "Which bot should be in Discord?",
  });
  await within(dialog).findByRole("button", { name: "New bot" });
  const choices = within(dialog)
    .getAllByRole("button")
    .filter((button) => !["Cancel", "Close"].includes(button.textContent));
  expect(choices[0].textContent).toBe("New bot");
  await userEvent.click(
    await within(dialog).findByRole("button", { name: new RegExp(title, "u") }),
  );
}

/** Discord's page has put Traycer into `server`, and the person is back. */
async function finishPage(server: string): Promise<void> {
  await waitFor(() => expect(discordPage.starts).toHaveLength(1));
  discord.finish(server);
  act(() => discordPage.starts[0].onEnd("connected"));
}

describe("a trip to Discord's page while the window holds every control", () => {
  it.each([
    { state: "waiting", held: true },
    { state: "waiting", held: false },
    { state: "failed", held: true },
    { state: "failed", held: false },
  ] as const)("holds its ways on: $state, $held", async ({ state, held }) => {
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [], hostServers: [] }),
    );
    const view: ReturnView =
      state === "failed"
        ? failedTrip({})
        : {
            ...failedTrip({}),
            state: { kind: "waiting", copied: false },
            failure: null,
          };
    render(
      <DiscordTrip
        trip={{ view, serverId: null, tryAgain: vi.fn(), leave: vi.fn() }}
        held={held}
      />,
      { wrapper: harness.Wrapper },
    );

    const offered = await screen.findAllByRole("button");
    expect(offered.length).toBeGreaterThan(1);
    expect(offered.map((button) => button.hasAttribute("disabled"))).toEqual(
      offered.map(() => held),
    );
  });
});

/** A server's row on its own, which the test can hold at any moment. */
function serverRowUnder(): { readonly hold: () => void } {
  const harness = mountSignedInTeamPage(
    poolSource("editor"),
    handlers({ servers: () => [], hostServers: [] }),
  );
  const server: DiscordServer = {
    serverId: "900000000000000001",
    name: ACME,
    state: "connected",
    install: {
      installKey: "66666666-0000-4000-8000-000000000001",
      ownershipGeneration: "88888888-0000-4000-8000-000000000001",
      credentialRevision: 1,
    },
    openUrl: "https://discord.com/channels/900000000000000001",
    reconnectingSince: null,
    answersAsTraycer: false,
    bots: [],
    botCount: 0,
  };
  const listing: DiscordListing = {
    servers: [server],
    answered: true,
    waits: [],
    trip: null,
    adding: null,
    failed: null,
    cancelFailed: null,
    joined: null,
    arrived: null,
    busy: false,
    addBot: vi.fn(),
    allowAgain: vi.fn(),
    cancelWait: vi.fn(),
    leaving: new Set(),
    disconnect: () => Promise.resolve(),
    account: "Sam Rivera",
    unlink: () => Promise.resolve(),
    picker: {
      open: false,
      onOpenChange: vi.fn(),
      opener: null,
      bots: [],
      retry: null,
      onPick: vi.fn(),
      onNewBot: vi.fn(),
    },
  };
  const page: ConnectorListPage = {
    canEdit: true,
    held: false,
    usage: undefined,
    providers: [],
    overrideHosts: new Map(),
    differences: new Map(),
    onIssue: vi.fn(),
    pageCurrent: () => true,
    onToolIssue: vi.fn(),
    onAddJiraBot: vi.fn(),
    environmentId: "env-a",
    rows: { rows: [], read: null },
    reachProviders: [],
    slack: null,
    disconnectingKey: null,
    onPress: vi.fn(),
    onDisconnect: vi.fn(),
    onReconnect: vi.fn(),
    onCancelApproval: vi.fn(),
    onEdit: vi.fn(),
    onAddToTeam: vi.fn(),
    teams: null,
    firstBotPicker: { openFor: null, onOpenFor: vi.fn() },
  };
  const row = (held: boolean) => (
    <DiscordServerRow
      server={server}
      discord={listing}
      page={{ ...page, held }}
    />
  );
  const view = render(row(false), { wrapper: harness.Wrapper });
  return { hold: () => view.rerender(row(true)) };
}

describe("what was open when the window took every control", () => {
  it("holds every item of a server's menu", async () => {
    const { hold } = serverRowUnder();
    await userEvent.click(
      await screen.findByRole("button", { name: "More for Discord" }),
    );
    const items = await screen.findAllByRole("menuitem");
    const off = (): (string | null)[] =>
      items.map((item) => item.getAttribute("aria-disabled"));
    expect(off()).toEqual([null, null, null]);

    hold();

    expect(off()).toEqual(["true", "true", "true"]);
  });

  it("holds the answer to a server's Disconnect", async () => {
    const { hold } = serverRowUnder();
    await userEvent.click(
      await screen.findByRole("button", { name: "More for Discord" }),
    );
    await userEvent.click(
      await screen.findByRole("menuitem", { name: /^Disconnect/ }),
    );
    const answer = within(
      await opened("Disconnect Discord?"),
    ).getByRole<HTMLButtonElement>("button", { name: "Disconnect" });
    expect(answer.disabled).toBe(false);

    hold();

    expect(answer.disabled).toBe(true);
  });

  it.each([true, false])(
    "holds the bots to pick, and still leads to a new one: %s",
    async (locked) => {
      const harness = mountSignedInTeamPage(
        poolSource("editor"),
        handlers({ servers: () => [], hostServers: [] }),
      );
      render(
        <DiscordBotPicker
          picker={{
            open: true,
            onOpenChange: vi.fn(),
            opener: null,
            bots: discord.bots,
            retry: null,
            onPick: vi.fn(),
            onNewBot: vi.fn(),
          }}
          locked={locked}
        />,
        { wrapper: harness.Wrapper },
      );
      const dialog = await opened("Which bot should be in Discord?");
      const disabled = (name: string): boolean =>
        within(dialog).getByRole<HTMLButtonElement>("button", {
          name: new RegExp(name, "u"),
        }).disabled;

      expect(discord.bots.map(({ title }) => disabled(title))).toEqual(
        discord.bots.map(() => locked),
      );
      expect(disabled("New bot")).toBe(false);
    },
  );
});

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
    expect(standingOf(row)).toBe("Connected · Acme HQ");
    expect(botCountOf(row)).toBe("1 bot");
    await userEvent.click(
      within(row).getByRole("button", { name: "More for Discord" }),
    );
    const openBot = await screen.findByRole("menuitem", {
      name: "Open Checkout Reviewer",
    });
    expect(openBot.classList.contains("truncate")).toBe(false);
    expect(
      await screen.findByRole("menuitem", { name: "Open in Discord" }),
    ).toBeTruthy();
    await userEvent.keyboard("{Escape}");
    await waitForOffer(() =>
      expect(
        offeredBy(row).filter((action) => action !== "Open in Discord"),
      ).toEqual(["Add a bot", "Open Checkout Reviewer", "Disconnect for Acme"]),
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

  it("shows only the connected server after a first trip expires with a known empty prior server list", async () => {
    await mountPage("editor");

    choose(connectorsNamed("Discord")[0], "Connect");
    await pickBot("Checkout Reviewer");
    await waitFor(() => expect(discordPage.starts).toHaveLength(1));
    const { trip } = discordPage.starts[0];

    // This live trip knows there were no prior servers, so the newly read
    // server can satisfy it when Discord's page has expired.
    discord.join(ACME, 1, {});
    if (!trip) throw new Error("the Discord trip was not started");
    discordPage.attempt = {
      ...failedTrip({ discord: trip }),
      failure: {
        code: "connector_state_expired",
        reason: null,
        approvalUrl: null,
      },
    };
    act(() => discordPage.starts[0].onEnd("attempt_failed"));

    await rowSaying("Connected · Acme HQ · 1 bot");
    expect(standings()).toEqual(["Connected · Acme HQ"]);
    expect(botCountOf(connectorsNamed("Discord")[0])).toBe("1 bot");
  });

  it("keeps its own refusal when the same bot appears on a newly read server", async () => {
    await mountPage("editor");

    choose(connectorsNamed("Discord")[0], "Connect");
    await pickBot("Checkout Reviewer");
    await waitFor(() => expect(discordPage.starts).toHaveLength(1));
    const { trip } = discordPage.starts[0];
    if (!trip) throw new Error("the Discord trip was not started");
    discord.join(ACME, 1, {});
    discordPage.attempt = {
      ...failedTrip({ discord: trip, ownReturn: true }),
      failure: {
        code: "connector_access_denied",
        reason: null,
        approvalUrl: null,
      },
    };
    act(() => discordPage.starts[0].onEnd("attempt_failed"));

    await rowSaying("Connected · Acme HQ · 1 bot");
    expect(standings()).toHaveLength(2);
    expect(offeredBy(connectorsNamed("Discord")[0])).toContain("Try again");
  });

  it.each(["restored", "Channels"])(
    "keeps a failure when an old server has the bot and prior servers are unknown (%s)",
    async (source) => {
      const requestedBot = discord.bots.find(
        ({ title }) => title === "Checkout Reviewer",
      );
      if (requestedBot === undefined)
        throw new Error("Discord has no bot to request");
      // Neither source records where this bot was answering before the trip.
      discord.join(ACME, 1, {});
      discordPage.attempt = {
        ...failedTrip(
          source === "restored"
            ? { bots: [requestedBot] }
            : {
                discord: {
                  bot: requestedBot,
                  botName: requestedBot.title,
                  serverId: null,
                  waitingId: "waiting",
                },
              },
        ),
        failure: {
          code: "connector_access_denied",
          reason: null,
          approvalUrl: null,
        },
      };

      await mountPage("editor");

      await rowSaying("Connected · Acme HQ · 1 bot");
      expect(standings()).toHaveLength(2);
      expect(offeredBy(connectorsNamed("Discord")[0])).toContain("Try again");
      expect(discordPage.starts).toEqual([]);
    },
  );

  it("keeps a Discord request for a different bot when another bot's first server connects", async () => {
    const bot = discord.bots.find(({ title }) => title === "Release Notes");
    if (!bot) throw new Error("missing Release Notes bot");
    // The connected server has Checkout Reviewer, while this trip asks for
    // Release Notes. A first server alone cannot satisfy the named request.
    discordPage.attempt = {
      ...failedTrip({
        discord: {
          bot,
          botName: bot.title,
          serverId: null,
          waitingId: "waiting",
          priorServers: new Map(),
        },
      }),
      state: { kind: "waiting", copied: false },
      failure: null,
    };
    discord.join(ACME, 1, {});
    await mountPage("editor");
    await rowSaying("Connected · Acme HQ · 1 bot");
    expect(standings()).toHaveLength(2);
    expect(offeredBy(connectorsNamed("Discord")[0])).toContain("Cancel");
  });

  it("stores the picture of a bot whose task is not open, then adds it", async () => {
    discord.join(ACME, 1, {});
    const appearance = {
      ...savedChatAppearance("chat-1", null),
      color: "#123456",
    };
    discord.bots = discord.bots.map((bot) =>
      bot.botChatId === "chat-1" ? { ...bot, appearance } : bot,
    );
    const pictures = createServer({});
    const gate = Promise.withResolvers<void>();
    pictures.state.pictureUpdateGate = gate.promise;
    const client = await mountPage("editor");
    client.pictures = pictures;

    choose(await rowSaying("Connected · Acme HQ · 1 bot"), "Add a bot");
    await pickBot("Release Notes");

    await waitFor(() =>
      expect(opsOf(pictures, "picture.update")).toHaveLength(1),
    );
    expect(opsOf(pictures, "picture.stage")).toMatchObject([
      {
        upload: {
          taskId: "task-1",
          botOwnerKey: "owner-1",
          botChatId: "chat-1",
          pngBase64: encodeBase64(mascotPng(chatMascot("chat-1", appearance))),
          source: await botPictureSourceOf(appearance),
        },
      },
    ]);
    expect(client.writes).toEqual([]);
    act(() => gate.resolve());

    await rowSaying("Connected · Acme HQ · 2 bots");
    expect(client.writes.map(({ op }) => op)).toEqual(["discord.add"]);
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
    discordPage.attempt = failedTrip({ discord: trip });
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
      within(dialog).queryByRole("button", { name: /Checkout Reviewer/u }),
    ).toBeNull();
    await pickBot("Release Notes");

    await rowSaying("Connected · Pixel Club · 2 bots");
    const acme = connectorsNamed("Discord").find(
      (row) => standingOf(row) === "Connected · Acme HQ",
    );
    expect(acme).toBeDefined();
    expect(botCountOf(acme as HTMLElement)).toBe("1 bot");
    expect(discordPage.starts).toEqual([]);
    expect(client.writes).toHaveLength(1);
  });

  it("takes the result from the server of the add, not an older refusal", async () => {
    discord.join(ACME, 0, {
      bots: [
        {
          taskId: "task-1",
          botOwnerKey: "owner-1",
          botChatId: "chat-1",
          title: "Release Notes",
          id: "77777777-0000-4000-8000-000000000002",
          canEdit: true,
          state: "adding",
          name: "Release Notes",
          refusal: {
            kind: "name_taken",
            serverName: ACME,
            name: "Release Notes",
            suggestion: "Release Notes 2",
          },
        },
      ],
    });
    discord.join("Pixel Club", 0, {});
    await mountPage("editor");

    choose(await rowSaying("Connected · Pixel Club"), "Add a bot");
    await pickBot("Release Notes");

    const row = await rowSaying("Connected · Pixel Club · 1 bot");
    expect(offeredBy(row)).toContain("Open Release Notes");
    expect(standings()).toContain("Connected · Acme HQ");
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
      expect(useBotSettingsDialogStore.getState().target).toMatchObject({
        botChatId: "chat-1",
        initialTab: "channels",
      }),
    );
  });
});

describe("Discord while its servers aren't read", () => {
  it("says that they couldn't be loaded, and Retry reads them again", async () => {
    discord.join(ACME, 2, {});
    discord.fail("discord.servers");
    await mountPage("editor");

    const row = await rowSaying("Couldn't load Discord.");
    expect(offeredBy(row)).toEqual(["Retry"]);
    const answer = client.hold("discord.servers");
    expect(within(row).queryByTestId("discord-retry-reading")).toBeNull();
    choose(row, "Retry");
    await waitFor(() =>
      expect(
        within(row)
          .getByRole("button", { name: /Retry/ })
          .hasAttribute("disabled"),
      ).toBe(true),
    );
    within(row).getByTestId("discord-retry-reading");
    discord.fail(null);
    answer();

    await rowSaying("Connected · Acme HQ · 2 bots");
  });

  it("is no tile where a server is connected, and then that server's row", async () => {
    discord.join(ACME, 2, {});
    const installKey = "11111111-1111-4111-8111-111111111111";
    summary = {
      events: {
        status: "connected",
        installs: [
          {
            id: installKey,
            environmentId: "env-a",
            provider: "discord",
            vendorAccountId: null,
            vendorAccountLabel: null,
            botAddress: null,
            status: "connected",
            statusReason: null,
          },
        ],
      },
      actionSnapshot: {
        tools: null,
        install: {
          installKey,
          ownershipGeneration: "9b2f5c1e-3a4d-4e6f-8a7b-1c2d3e4f5a6b",
          credentialRevision: 7,
        },
      },
    };
    const answer = client.hold("discord.servers");
    await mountPage("editor");

    expect(connectorsNamed("Discord")).toEqual([]);
    answer();

    await rowSaying("Connected · Acme HQ · 2 bots");
  });

  it("asks which bot as soon as they are, after an earlier press", async () => {
    const answer = client.hold("discord.servers");
    await mountPage("editor");

    choose(connectorsNamed("Discord")[0], "Connect");
    const dialog = await opened("Which bot should be in Discord?");
    within(dialog).getByText("Loading bots");
    answer();

    await pickBot("Checkout Reviewer");
    await waitFor(() => expect(discordPage.starts).toHaveLength(1));
  });
});

describe("the bots to add to Discord", () => {
  it.each([null, ACME])(
    "opens a fresh Discord wish from New bot for server %s",
    async (serverName) => {
      if (serverName !== null) discord.join(serverName, 0, {});
      await mountPage("editor");

      if (serverName === null) {
        choose(connectorsNamed("Discord")[0], "Connect");
      } else {
        choose(await rowSaying(`Connected · ${serverName}`), "Add a bot");
      }
      const dialog = await opened("Which bot should be in Discord?");
      await userEvent.click(
        within(dialog).getByRole("button", { name: "New bot" }),
      );

      expect(newTask.start).toHaveBeenCalledExactlyOnceWith({
        replace: false,
        text:
          serverName === null
            ? "Add yourself to Discord."
            : `Add yourself to Discord, in ${serverName}.`,
      });
      expect(client.writes).toEqual([]);
    },
  );

  it("can be read again where that failed, from the question itself", async () => {
    discord.fail("bots.list");
    await mountPage("editor");

    choose(connectorsNamed("Discord")[0], "Connect");
    const dialog = await opened("Which bot should be in Discord?");
    await within(dialog).findByText("Couldn't load bots.");
    discord.fail(null);
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Retry" }),
    );

    await pickBot("Checkout Reviewer");
    await waitFor(() => expect(discordPage.starts).toHaveLength(1));
  });

  const ONE = "Connected · Acme HQ · 1 bot";

  /** Presses `answer` in the question that the row's "⋯" asks. */
  async function answerFromMenu(answer: string): Promise<void> {
    await mountPage("editor");
    choose(await rowSaying(ONE), "Add a bot");
    const dialog = await opened("Which bot should be in Discord?");
    await userEvent.click(
      await within(dialog).findByRole("button", {
        name: new RegExp("^" + answer, "u"),
      }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  }

  it.each([
    ["Cancel", "Cancel", null, ONE],
    ["a bot", "Release Notes", null, "Connected · Acme HQ · 2 bots"],
    [
      "a bot whose name is taken",
      "Release Notes",
      "name_taken" as const,
      "Acme HQ already has @Release Notes",
    ],
  ])("give focus back to Add a bot after %s", async (_, answer, no, line) => {
    discord.join(ACME, 1, {});
    discord.refusal = no;
    await answerFromMenu(answer);

    const row = await rowSaying(line);
    const addBot = within(row).getByRole("button", { name: "Add a bot" });
    await waitFor(() => expect(document.activeElement).toBe(addBot));
  });

  it("returns to Add a bot when Discord refuses the name after the picker closes", async () => {
    discord.join(ACME, 1, {});
    discord.join("Pixel Club", 1, {});
    discord.refusal = "name_taken";
    const user = userEvent.setup();
    const client = await mountPage("editor");
    const release = client.hold("discord.add");
    const row = await rowSaying(ONE);
    const other = await rowSaying("Connected · Pixel Club · 1 bot");
    const addBot = (server: HTMLElement): HTMLElement =>
      within(server).getByRole("button", { name: "Add a bot" });
    addBot(row).focus();
    await user.keyboard("{Enter}");
    const dialog = await opened("Which bot should be in Discord?");
    const bot = await within(dialog).findByRole("button", {
      name: /^Release Notes/u,
    });
    bot.focus();

    // The dialog leaves the DOM before it gives focus back to the row.
    const returned = Promise.withResolvers<void>();
    row.addEventListener("focusin", () => returned.resolve(), { once: true });
    await user.keyboard("{Enter}");
    await returned.promise;
    expect(addBot(row).getAttribute("aria-busy")).toBe("true");
    expect(addBot(other).getAttribute("aria-busy")).toBeNull();

    // A second Enter while Discord is answering cannot reopen the picker.
    await user.keyboard("{Enter}");
    expect(screen.queryByRole("dialog")).toBeNull();
    release();

    const refused = await rowSaying("Acme HQ already has @Release Notes");
    expect(addBot(refused).getAttribute("aria-busy")).toBeNull();
    expect(document.activeElement).toBe(addBot(refused));
  });

  it("leave focus in the row when the add fails", async () => {
    discord.join(ACME, 1, {});
    discord.fail("discord.add");
    await answerFromMenu("Release Notes");

    const row = await rowSaying("Couldn't add it. Try again.");
    await waitFor(() =>
      expect(row.contains(document.activeElement)).toBe(true),
    );
  });
});

describe("the green of a server's row", () => {
  it.each([
    ["shows a bot that went in", null, "Connected · Acme HQ · 2 bots", true],
    [
      "is left out for a bot that Discord refused",
      "refused",
      "Acme HQ already has @Release Notes",
      false,
    ],
    [
      "is left out for an add that failed",
      "failed",
      "Couldn't add it. Try again.",
      false,
    ],
  ])("%s", async (_, end, line, tinted) => {
    discord.join(ACME, 1, {});
    if (end === "refused") discord.refusal = "name_taken";
    if (end === "failed") discord.fail("discord.add");
    await mountPage("editor");
    choose(await rowSaying("Connected · Acme HQ · 1 bot"), "Add a bot");
    await pickBot("Release Notes");

    expect(isTinted(await rowSaying(line))).toBe(tinted);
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

  it("stores each bot's picture before its add, for bots whose tasks are not open", async () => {
    const lost = ["#123456", "#654321"].map((color, index): DiscordBot => {
      const bot = discord.bots[index];
      return {
        ...bot,
        id: `77777777-0000-4000-8000-00000000000${String(index + 1)}`,
        canEdit: true,
        state: "live",
        name: bot.title,
        refusal: null,
        appearance: { ...savedChatAppearance(bot.botChatId, null), color },
      };
    });
    discord.join(ACME, 2, { bots: lost });
    discord.lose(ACME);
    const uploads = await Promise.all(
      lost.map(async ({ taskId, botOwnerKey, botChatId, appearance }) => ({
        upload: {
          taskId,
          botOwnerKey,
          botChatId,
          pngBase64: encodeBase64(
            mascotPng(chatMascot(botChatId, appearance ?? null)),
          ),
          source: await botPictureSourceOf(appearance ?? null),
        },
      })),
    );
    const pictures = createServer({});
    const first = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    pictures.state.pictureUpdateGate = first.promise;
    const client = await mountPage("editor");
    client.pictures = pictures;
    const added = () =>
      client.writes.map(({ write }) =>
        "botChatId" in write ? write.botChatId : null,
      );

    choose(await rowSaying("Removed from Acme HQ"), "Add again");

    await waitFor(() =>
      expect(opsOf(pictures, "picture.update")).toHaveLength(1),
    );
    expect(opsOf(pictures, "picture.stage")).toMatchObject([uploads[0]]);
    expect(added()).toEqual([]);
    pictures.state.pictureUpdateGate = second.promise;
    act(() => first.resolve());
    await finishPage(ACME);

    await waitFor(() =>
      expect(opsOf(pictures, "picture.update")).toHaveLength(2),
    );
    expect(opsOf(pictures, "picture.stage")).toMatchObject(uploads);
    expect(added()).toEqual(["chat-0", "chat-0"]);
    act(() => second.resolve());

    await rowSaying("Connected · Acme HQ · 2 bots");
    expect(added()).toEqual(["chat-0", "chat-0", "chat-1"]);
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

describe("a trip that was open when Settings closed", () => {
  it("is in its server's row, not in one of its own", async () => {
    discord.join(ACME, 2, { answersAsTraycer: true });
    discordPage.attempt = failedTrip({
      discordInstall: "66666666-0000-4000-8000-000000000001",
    });
    await mountPage("editor");

    await waitFor(() => expect(standings()).toHaveLength(1));
    expect(offeredBy(connectorsNamed("Discord")[0])).toEqual([
      "Try again",
      "Dismiss",
    ]);
  });
});

function partIsOpen(name: RegExp): boolean {
  return (
    screen.queryByRole("tab", { name })?.getAttribute("aria-selected") ===
    "true"
  );
}

const YOURS = /^Your connectors/;
const TO_ADD = /^Add a connector/;

describe("Discord in the list's two parts", () => {
  it("opens on the person's own where a server, read last, is their only one", async () => {
    discord.join(ACME, 1, {});
    const answer = client.hold("discord.servers");
    await mountPage("editor");
    await waitFor(() => expect(connectorsNamed("Webhook")).toHaveLength(1));

    answer();

    await waitFor(() => expect(partIsOpen(YOURS)).toBe(true));
  });

  it("goes from the tile to the row of the first bot", async () => {
    await mountPage("editor");

    choose(connectorsNamed("Discord")[0], "Connect");
    await pickBot("Checkout Reviewer");

    await waitFor(() => expect(partIsOpen(YOURS)).toBe(true));
  });

  it("opens the part with the servers when Settings asks for Discord", async () => {
    discord.join(ACME, 1, {});
    await mountPage("editor");
    await rowSaying("Connected · Acme HQ · 1 bot");
    await userEvent.click(screen.getByRole("tab", { name: TO_ADD }));
    expect(partIsOpen(TO_ADD)).toBe(true);

    act(() => {
      useSettingsSearchStore
        .getState()
        .requestReveal("mcp-servers", connectorAnchor("discord"));
    });

    await waitFor(() => expect(partIsOpen(YOURS)).toBe(true));
  });

  it("keeps a search while it asks which bot, and goes back to the tile", async () => {
    await mountPage("editor");
    const search = screen.getByRole("searchbox");
    await userEvent.type(search, "disc");

    await userEvent.click(
      within(connectorsNamed("Discord")[0]).getByRole("button"),
    );
    const dialog = await opened("Which bot should be in Discord?");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(dialog.isConnected).toBe(false));

    expect(search).toHaveProperty("value", "disc");
    await waitFor(() =>
      expect(
        connectorsNamed("Discord")[0].contains(document.activeElement),
      ).toBe(true),
    );
  });
});

describe("searching Discord's rows", () => {
  beforeEach(() => {
    discord.join(ACME, 2, {});
    discord.join("Pixel Club", 1, {});
  });

  it("finds one server by its name, and both by Discord's", async () => {
    await mountPage("editor");
    await rowSaying("Connected · Pixel Club · 1 bot");
    const search = screen.getByRole("searchbox");

    await userEvent.type(search, "pixel");
    await waitFor(() =>
      expect(shownStandings()).toEqual(["Connected · Pixel Club"]),
    );
    const pixel = connectorsNamed("Discord").find(
      (row) => standingOf(row) === "Connected · Pixel Club",
    );
    expect(pixel).toBeDefined();
    expect(botCountOf(pixel as HTMLElement)).toBe("1 bot");

    await userEvent.clear(search);
    await userEvent.type(search, "discord");
    await waitFor(() => expect(shownStandings()).toHaveLength(2));
  });

  it("keeps search open until Discord's servers can be read", async () => {
    const answer = client.hold("discord.servers");
    await mountPage("editor");
    const search = screen.getByRole("searchbox");
    await userEvent.type(search, "Pixel Club");

    expect(screen.queryByText("No matches", { exact: true })).toBeNull();
    discord.fail("discord.servers");
    answer();

    const failed = await rowSaying("Couldn't load Discord.");
    expect(offeredBy(failed)).toEqual(["Retry"]);
    expect(screen.queryByText("No matches", { exact: true })).toBeNull();

    discord.fail(null);
    await userEvent.click(
      within(failed).getByRole("button", { name: "Retry" }),
    );

    await rowSaying("Connected · Pixel Club · 1 bot");
    expect(shownStandings()).toEqual(["Connected · Pixel Club"]);
  });

  it("offers a custom connector when Discord and Teams aren't listed", async () => {
    summary = null;
    failTeamsConnection = true;
    discord.fail("discord.servers");
    await mountPage("editor");
    const search = screen.getByRole("searchbox");
    await userEvent.type(search, "https://missing.example/mcp");

    expect(await screen.findByText("No matches", { exact: true })).toBeTruthy();
    expect(
      await screen.findByRole("button", {
        name: "Add “https://missing.example/mcp” as custom",
      }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });
});

describe("a server that goes while its bot is being picked", () => {
  it("takes the question with it, and adds no bot to another", async () => {
    discord.join(ACME, 1, {});
    const sent = await mountPage("editor");
    choose(await rowSaying("Connected · Acme HQ · 1 bot"), "Add a bot");
    const dialog = await opened("Which bot should be in Discord?");

    discord.forget(ACME);
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    await waitFor(() => expect(dialog.isConnected).toBe(false));
    expect(sent.writes).toEqual([]);
  });
});

describe("the browser fixture's Discord", () => {
  const listed = {
    op: "bots.list",
    query: { environmentId: "env-a" },
  } as const;

  it("takes a removed bot out of its server, which the row then counts", async () => {
    discord.join(ACME, 2, {});
    await mountPage("editor");
    await rowSaying("Connected · Acme HQ · 2 bots");
    const { taskId, botOwnerKey, botChatId } = discord.bots[0];

    discord.answer(
      {
        op: "discord.remove",
        write: {
          taskId,
          botOwnerKey,
          botChatId,
          id: "77777777-0000-4000-8000-000000000001",
        },
      },
      "env-a",
    );
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    const row = await rowSaying("Connected · Acme HQ · 1 bot");
    choose(row, "Add a bot");
    await pickBot(discord.bots[0].title);
  });

  it("leaves the list of bots to a server without Discord's", () => {
    const without = new ConnectorListDiscord();

    expect(without.answer(listed, "env-a")).toBeNull();
    expect(discord.answer(listed, "env-a")).toMatchObject({ kind: "ok" });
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
      expect(standings()).toEqual(["Connected · Pixel Club"]),
    );
    expect(botCountOf(connectorsNamed("Discord")[0])).toBe("1 bot");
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

  it("keeps both rows leaving while two disconnects are still ending", async () => {
    discord.slow = true;
    await mountPage("editor");

    choose(
      await rowSaying("Connected · Acme HQ · 2 bots"),
      "Disconnect for Acme",
    );
    confirmDisconnect();
    await rowSaying("Leaving Acme HQ");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    choose(
      await rowSaying("Connected · Pixel Club · 1 bot"),
      "Disconnect for Acme",
    );
    confirmDisconnect();

    await rowSaying("Leaving Pixel Club");
    expect(standings()).toContain("Leaving Acme HQ");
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

/** Discord's row once the person's own account has been read. */
async function rowOffering(line: string, action: string): Promise<HTMLElement> {
  const row = await rowSaying(line);
  await waitForOffer(() => expect(menuOf(row)).toContain(action));
  return row;
}

describe("the person's own Discord account", () => {
  const THREE = "Connected · Acme HQ · 3 bots";

  beforeEach(() => {
    discord.join(ACME, 3, {});
    discord.account = { linked: true, name: "Sam Rivera" };
  });

  it("is unlinked once they agree, and then not offered again", async () => {
    await mountPage("editor");

    const row = await rowOffering(THREE, "Unlink my account");
    expect(menuOf(row)).toEqual([
      "Open in Discord",
      "Unlink my account",
      "Disconnect for Acme",
    ]);
    choose(row, "Unlink my account");
    const dialog = await screen.findByRole("dialog", {
      name: "Unlink Sam Rivera from Discord?",
    });
    within(dialog).getByText(
      "You can’t allow or deny in Discord until you connect it again.",
    );
    expect(unlinks).toEqual([]);
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Unlink" }),
    );

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(unlinks).toEqual(["env-a"]);
    expect(offeredBy(await rowSaying(THREE))).toEqual([
      "Add a bot",
      "Open in Discord",
      "Disconnect for Acme",
    ]);
  });

  it("stays offered when the unlink fails", async () => {
    unlinkAnswer = { status: 503, text: "{}" };
    await mountPage("editor");

    choose(await rowOffering(THREE, "Unlink my account"), "Unlink my account");
    await userEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Unlink",
      }),
    );

    await screen.findByText("Couldn't unlink. Try again.");
    await rowOffering(THREE, "Unlink my account");
  });

  it("has plain words where Discord gave no name", async () => {
    discord.account = { linked: true, name: null };
    await mountPage("editor");

    choose(await rowOffering(THREE, "Unlink my account"), "Unlink my account");

    await screen.findByRole("dialog", {
      name: "Unlink your account from Discord?",
    });
  });

  it("is all that a person who cannot change connectors is offered", async () => {
    discord.lose(ACME);
    await mountPage("viewer");

    const row = await rowOffering("Removed from Acme HQ", "Unlink my account");
    expect(offeredBy(row)).toEqual(["Unlink my account"]);
  });
});

describe("a bot that waits for a server's admin", () => {
  it("has the message for the admin to copy", async () => {
    const user = userEvent.setup();
    discord.waitForAdmin();
    await mountPage("editor");

    const row = await rowSaying(WAITING);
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

    choose(await rowSaying(WAITING), "Cancel");

    await waitFor(() => expect(standings()).toEqual([]));
    expect(client.writes.map(({ op }) => op)).toEqual(["discord.remove"]);
  });

  it("names its bot, which tells two of them apart, also where ✕ failed", async () => {
    discord.waitForAdmin();
    discord.waitForAdmin();
    await mountPage("editor");

    const row = await rowSaying(WAITING);
    expect(standings()).toContain("Release Notes · Waiting for a server admin");
    discord.fail("discord.remove");
    choose(row, "Cancel");

    await rowSaying("Checkout Reviewer · Couldn't cancel. Try again.");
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
