import {
  ACME,
  botCountOf,
  client,
  discord,
  discordCloud,
  failedTrip,
  mountPage,
  opened,
  pickBot,
  rowSaying,
  standings,
  unlinks,
} from "./environment-connectors-discord-test-support";
import { handlers } from "./environment-mcp-servers-test-support";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DiscordServer } from "@traycer/protocol/environment/connector-discord-bots";
import type { ReturnView } from "@/components/settings/environment/connector-return-broker";
import { setWebApp } from "@/lib/mobile-app";
import { DiscordBotPicker } from "@/components/settings/environment/discord-bot-picker";
import {
  DiscordServerRow,
  DiscordTrip,
} from "@/components/settings/environment/discord-connection-row";
import type { DiscordListing } from "@/components/settings/environment/discord-connection-model";
import type { ConnectorListPage } from "@/components/settings/environment/connector-settled-row";
import { connectorAnchor } from "@/stores/settings/connectors-page-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
import { confirmDisconnect } from "./environment-connectors-support";
import {
  choose,
  connectorsNamed,
  isTile,
  menuOf,
  offeredBy,
  standingOf,
  waitForOffer,
} from "./connector-list-test-support";
import {
  mountSignedInTeamPage,
  poolSource,
} from "./team-configuration-test-support";

/** The lines of the rows a search leaves on screen. */
function shownStandings(): string[] {
  return connectorsNamed("Discord")
    .filter((item) => !isTile(item) && item.closest("[hidden]") === null)
    .map(standingOf);
}

describe("a trip to Discord's page while the window holds every control", () => {
  afterEach(() => {
    setWebApp(false);
  });
  it.each([
    { state: "waiting", held: true },
    { state: "waiting", held: false },
    { state: "web", held: false },
    { state: "failed", held: true },
    { state: "failed", held: false },
  ] as const)("holds its ways on: $state, $held", async ({ state, held }) => {
    setWebApp(state === "web");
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

    if (state === "web") {
      expect(
        await screen.findByText(/Sign in at Discord in the new tab/),
      ).toBeTruthy();
      expect(screen.getByLabelText("Return code")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
      return;
    }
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
    githubUsage: undefined,
    usageRefused: false,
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
    discordCloud.summary = null;
    discordCloud.failTeamsConnection = true;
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
    discordCloud.unlinkAnswer = { status: 503, text: "{}" };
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
