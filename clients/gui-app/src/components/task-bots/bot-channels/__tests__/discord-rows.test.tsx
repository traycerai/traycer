import { removeFromConnectors } from "@/components/task-bots/bot-channels/__tests__/remove-from-connectors";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { setMobileApp, setPhoneLayoutOnly, setWebApp } from "@/lib/mobile-app";
import type { ReturnView } from "@/components/settings/environment/connector-return-broker";
import type {
  EnvironmentCloud,
  EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import type { BotConnectorSettingsResult } from "@traycer-clients/shared/host-client/bot-connector-settings";
import { botPictureSourceOf } from "@traycer-clients/shared/host-client/bot-picture-source";
import type {
  DiscordBot,
  DiscordBotAddResponse,
  DiscordServer,
  DiscordServersResponse,
  DiscordWaitingBot,
} from "@traycer/protocol/environment/connector-discord-bots";
import {
  BOT,
  EDITABLE,
  buttonNamed,
  createServer,
  inputNamed,
  mount,
  nth,
  opsOf,
  type DiscordRequest,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  openBotListening,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import { savedChatAppearance } from "@/lib/task-bots/mascot-mark";
import { isDiscordServersRead } from "@/lib/query-keys";
import { useBotRenameStore } from "@/stores/task-bots/bot-rename-store";
import {
  placeRow,
  placesPage,
} from "@/components/task-bots/bot-channels/__tests__/bot-places-fixtures";
import { setupBotChannelsHooks } from "./bot-channels-support";
import { discordPage } from "./discord-page-mock";
import { followDiscordRename } from "@/hooks/bot-connectors/bot-connector-settings-read";

setupBotChannelsHooks();

afterEach(() => {
  vi.useRealTimers();
  useBotRenameStore.setState({ renames: new Map(), namedSince: new Map() });
});

/** How Traycer cloud is asked; null where a test needs none. */
const cloudSource = vi.hoisted<{ value: (() => EnvironmentCloud) | null }>(
  () => ({ value: null }),
);

vi.mock(
  "@/hooks/environment/use-environment-cloud",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/environment/use-environment-cloud")
    >()),
    useEnvironmentCloud: () => cloudSource.value,
  }),
);

const ROW_ID = "33333333-3333-4333-8333-333333333333";
const OTHER_ROW_ID = "44444444-4444-4444-8444-444444444444";
const THIRD_ROW_ID = "66666666-6666-4666-8666-666666666666";
const ADMIN_PENDING = "Waiting for a server admin";

function installOf(serverId: string): DiscordServer["install"] {
  return {
    installKey: `00000000-0000-4000-8000-${serverId.padStart(12, "0")}`,
    ownershipGeneration: "55555555-5555-4555-8555-555555555555",
    credentialRevision: 1,
  };
}

function botThere(overrides: Partial<DiscordBot>): DiscordBot {
  return {
    ...BOT,
    id: ROW_ID,
    title: "Triage Bot",
    canEdit: true,
    state: "live",
    name: "Triage Bot",
    refusal: null,
    ...overrides,
  };
}

function discordServer(
  serverId: string,
  name: string,
  bots: DiscordBot[],
): DiscordServer {
  return {
    serverId,
    name,
    state: "connected",
    install: installOf(serverId),
    openUrl: `https://discord.com/channels/${serverId}`,
    reconnectingSince: null,
    answersAsTraycer: false,
    bots,
    botCount: bots.length,
  };
}

function adminWait(): DiscordWaitingBot {
  return {
    ...BOT,
    id: ROW_ID,
    title: "Triage Bot",
    canEdit: true,
    for: "admin",
  };
}

/** What the server's Discord routes hold and answer. */
interface Discord {
  list: DiscordServersResponse;
  /** The answer to each `add`, in turn. */
  readonly answers: DiscordBotAddResponse[];
  /** Runs as an `add` is answered, to move the list with it. */
  onAdd: (() => void) | null;
  /** Holds each `add` until it settles. */
  addGate: Promise<void> | null;
  /** Holds each `remove` until it settles. */
  removeGate: Promise<void> | null;
  /** Holds a Discord list read until the stand-in releases its answer. */
  readGate: Promise<void> | null;
  readFails: boolean;
}

function answerDiscord(
  discord: Discord,
  request: DiscordRequest,
): Promise<BotConnectorSettingsResult> {
  if (request.op === "discord.servers") {
    return (discord.readGate ?? Promise.resolve()).then(() =>
      discord.readFails
        ? { kind: "unavailable" }
        : { kind: "ok", answer: { op: request.op, discord: discord.list } },
    );
  }
  if (request.op !== "discord.add") {
    const ended: BotConnectorSettingsResult = {
      kind: "ok",
      answer: { op: request.op, state: "ended" },
    };
    return (discord.removeGate ?? Promise.resolve()).then(() => ended);
  }
  // An `add` with no answer left fails.
  const added = discord.answers.shift();
  if (added !== undefined) discord.onAdd?.();
  const answered: BotConnectorSettingsResult =
    added === undefined
      ? { kind: "unavailable" }
      : { kind: "ok", answer: { op: request.op, added } };
  return (discord.addGate ?? Promise.resolve()).then(() => answered);
}

function discordWith(
  servers: DiscordServer[],
  answers: DiscordBotAddResponse[],
): { readonly discord: Discord; readonly server: Server } {
  const discord: Discord = {
    list: {
      environmentId: "env-1",
      servers,
      waiting: [],
      readsAllMessages: true,
    },
    answers,
    onAdd: null,
    addGate: null,
    removeGate: null,
    readGate: null,
    readFails: false,
  };
  const server = createServer({
    channels: [],
    onDiscord: (request) => answerDiscord(discord, request),
  });
  return { discord, server };
}

function added(server: DiscordServer): DiscordBotAddResponse {
  return {
    kind: "added",
    serverId: server.serverId,
    serverName: server.name,
    bot: botThere({}),
  };
}

function installNeeded(
  install: DiscordServer["install"] | null,
): DiscordBotAddResponse {
  return { kind: "install_needed", waitingId: ROW_ID, install };
}

/** The `add` for this bot; a field left out names nothing. */
function addOf(target: {
  readonly serverId?: string;
  readonly waitingId?: string;
  readonly name?: string;
}) {
  return {
    op: "discord.add",
    write: {
      ...BOT,
      serverId: target.serverId ?? null,
      waitingId: target.waitingId ?? null,
      name: target.name ?? null,
    },
  } as const;
}

function removeOf(id: string) {
  return { op: "discord.remove", write: { ...BOT, id } } as const;
}

function nameTaken() {
  return {
    kind: "name_taken",
    name: "Triage Bot",
    suggestion: "Triage Bot 2",
    serverName: "Alpha",
  } as const;
}

/** This bot's own trip to Discord's page, open in the browser. */
function waitingAtDiscord(): ReturnView {
  return {
    github: false,
    askers: [],
    key: "discord",
    name: "Discord",
    catalogueId: "discord",
    phase: 1,
    state: { kind: "waiting", copied: false },
    busy: false,
    doing: null,
    failure: null,
    browserFailed: false,
    approvedPlace: null,
    second: false,
    cancelling: false,
    exhausted: false,
    copyLimit: false,
    line: null,
    workspace: null,
    bots: [],
    teamsApproval: null,
    discordInstall: null,
    discord: {
      bot: BOT,
      waitingId: ROW_ID,
      botName: "Triage Bot",
      serverId: null,
    },
  };
}

function findTile(): Promise<HTMLElement> {
  return screen.findByRole("button", { name: "Add to Discord" });
}

/** The rows, not the tile that adds the first one. */
function discordRows(): HTMLElement[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>('div[data-service="discord"]'),
  );
}

/** Ends the trip to Discord's page that the row asked for. */
function endTrip(end: "connected" | "cancelled"): void {
  const trip = discordPage.starts.at(-1);
  if (trip === undefined) throw new Error("no trip");
  act(() => trip.onEnd(end));
}

async function openedPage(): Promise<void> {
  await waitFor(() => expect(discordPage.starts).toHaveLength(1));
}

async function chooseFromMore(user: UserEvent, item: string): Promise<void> {
  await user.click(
    await screen.findByRole("button", { name: "More for Discord" }),
  );
  await user.click(await screen.findByRole("menuitem", { name: item }));
}

describe("adding a bot where Traycer is in no server yet", () => {
  it("asks the server first, opens Discord's page, and adds again once back", async () => {
    const live = discordServer("1", "Alpha", [botThere({})]);
    const { discord, server } = discordWith(
      [],
      [installNeeded(null), added(live)],
    );
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await user.click(await findTile());

    await openedPage();
    expect(opsOf(server, "discord.add")).toEqual([addOf({})]);
    expect(discordPage.starts[0].server).toBeNull();
    expect(discordPage.starts[0].trip).toEqual({
      bot: BOT,
      waitingId: ROW_ID,
      botName: "Triage Bot",
      serverId: null,
    });
    expect(discordRows()).toHaveLength(1);
    expect(screen.getByText("Waiting for Discord")).not.toBeNull();

    discord.onAdd = () => {
      discord.list = { ...discord.list, servers: [live] };
    };
    endTrip("connected");

    await screen.findByText("@Triage Bot · Alpha");
    expect(opsOf(server, "discord.add")).toEqual([
      addOf({}),
      addOf({ waitingId: ROW_ID }),
    ]);
    expect(discordRows()).toHaveLength(1);
  });

  it("sends one add for two presses in the same tick", async () => {
    const gate = Promise.withResolvers<void>();
    const { discord, server } = discordWith(
      [],
      [installNeeded(null), installNeeded(null)],
    );
    discord.addGate = gate.promise;
    mount(server, EDITABLE);
    const tile = await findTile();

    act(() => {
      fireEvent.click(tile);
      fireEvent.click(tile);
    });

    await waitFor(() =>
      expect(opsOf(server, "discord.add")).not.toHaveLength(0),
    );
    gate.resolve();
    await openedPage();
    expect(opsOf(server, "discord.add")).toHaveLength(1);
  });

  it("ends without a removal when cancelled, and shows the wait an admin was asked for", async () => {
    const { discord, server } = discordWith([], [installNeeded(null)]);
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await user.click(await findTile());
    await openedPage();

    endTrip("cancelled");

    await findTile();
    expect(discordRows()).toHaveLength(0);
    expect(opsOf(server, "discord.remove")).toEqual([]);

    discord.list = { ...discord.list, waiting: [adminWait()] };
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    await screen.findByText(ADMIN_PENDING);
    await user.click(buttonNamed("Cancel"));

    await waitFor(() =>
      expect(opsOf(server, "discord.remove")).toEqual([removeOf(ROW_ID)]),
    );
  });

  it("does not open Discord's page a second time, and says the add failed", async () => {
    const { server } = discordWith(
      [],
      [installNeeded(null), installNeeded(null)],
    );
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await user.click(await findTile());
    await openedPage();

    endTrip("connected");

    await screen.findByText("Couldn't add it. Try again.");
    expect(opsOf(server, "discord.add")).toHaveLength(2);
    expect(discordPage.starts).toHaveLength(1);
  });
});

describe("adding a bot where Traycer is in a server", () => {
  it("adds to the one server at once, with no page", async () => {
    const empty = discordServer("1", "Alpha", []);
    const live = discordServer("1", "Alpha", [botThere({})]);
    const { discord, server } = discordWith([empty], [added(live)]);
    discord.onAdd = () => {
      discord.list = { ...discord.list, servers: [live] };
    };
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await user.click(await findTile());

    await screen.findByText("@Triage Bot · Alpha");
    expect(opsOf(server, "discord.add")).toEqual([addOf({ serverId: "1" })]);
    expect(screen.queryByRole("dialog", { name: "Which server?" })).toBeNull();
    expect(discordPage.starts).toEqual([]);
  });

  it("asks which of two servers, and adds to the one picked", async () => {
    const beta = discordServer("2", "Beta", []);
    const { server } = discordWith(
      [discordServer("1", "Alpha", []), beta],
      [added(beta)],
    );
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await user.click(await findTile());
    const asked = await screen.findByRole("dialog", { name: "Which server?" });
    expect(opsOf(server, "discord.add")).toEqual([]);
    await user.click(within(asked).getByRole("button", { name: "Beta" }));

    await waitFor(() =>
      expect(opsOf(server, "discord.add")).toEqual([addOf({ serverId: "2" })]),
    );
    expect(discordPage.starts).toEqual([]);
  });

  it("opens Discord's page for another server", async () => {
    const { server } = discordWith(
      [discordServer("1", "Alpha", []), discordServer("2", "Beta", [])],
      [installNeeded(null)],
    );
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await user.click(await findTile());
    const asked = await screen.findByRole("dialog", { name: "Which server?" });
    await user.click(
      within(asked).getByRole("button", { name: "Another server" }),
    );

    await openedPage();
    expect(opsOf(server, "discord.add")).toEqual([addOf({})]);
    expect(discordPage.starts[0].trip?.serverId).toBeNull();
  });
});

describe("the picture a bot takes into a server", () => {
  const LOOK = {
    ...savedChatAppearance(BOT.botChatId, null),
    color: "#123456",
  };

  /** Edit bot's Channels, in the bot's open task, with one server to add to. */
  async function pressAdd(discord: Discord, server: Server): Promise<void> {
    warmEpic(BOT.taskId, [chatProjection(BOT.botChatId, { appearance: LOOK })]);
    onTestFinished(coolAllEpics);
    const live = discordServer("1", "Alpha", [botThere({})]);
    discord.onAdd = () => {
      discord.list = { ...discord.list, servers: [live] };
    };
    const user = userEvent.setup();
    mount(server, { ...EDITABLE, pictureRoutes: true });
    await user.click(await findTile());
  }

  it("is stored before the server is asked to add the bot", async () => {
    const empty = discordServer("1", "Alpha", []);
    const { discord, server } = discordWith([empty], [added(empty)]);
    const gate = Promise.withResolvers<void>();
    server.state.pictureUpdateGate = gate.promise;

    await pressAdd(discord, server);

    await waitFor(() =>
      expect(opsOf(server, "picture.update")).toHaveLength(1),
    );
    expect(opsOf(server, "picture.stage")).toMatchObject([
      { upload: { ...BOT, source: await botPictureSourceOf(LOOK) } },
    ]);
    expect(opsOf(server, "discord.add")).toEqual([]);
    act(() => gate.resolve());

    await screen.findByText("@Triage Bot · Alpha");
    expect(opsOf(server, "discord.add")).toEqual([addOf({ serverId: "1" })]);
  });

  it("does not hold back the add when the server refuses it", async () => {
    const empty = discordServer("1", "Alpha", []);
    const { discord, server } = discordWith([empty], [added(empty)]);
    server.state.pictureStageFailure = { kind: "invalid" };

    await pressAdd(discord, server);

    await screen.findByText("@Triage Bot · Alpha");
    expect(opsOf(server, "picture.stage")).toHaveLength(1);
    expect(opsOf(server, "discord.add")).toEqual([addOf({ serverId: "1" })]);
  });
});

describe("a bot's row for a server", () => {
  it.each([
    {
      name: "Team-dIsCoRdOps",
      line: "Discord doesn’t allow “Discord” in a sender name. Answers come from Traycer.",
    },
    {
      name: "clyde bot",
      line: "Discord doesn’t allow “Clyde” in a sender name. Answers come from Traycer.",
    },
  ])(
    "says why Discord answers as Traycer for $name",
    async ({ name, line }) => {
      const { server } = discordWith(
        [discordServer("1", "Alpha", [botThere({ name })])],
        [],
      );
      mount(server, EDITABLE);

      await screen.findByText(`@${name} · Alpha`);
      const row = discordRows()[0];
      expect(within(row).getByText(line, { exact: true })).not.toBeNull();
      expect(
        within(row).getByRole("button", { name: "Open in Discord" }),
      ).not.toBeNull();
    },
  );

  it("shows Discord's updated name after a bot rename without focus or remount", async () => {
    vi.useFakeTimers();
    const { discord, server } = discordWith(
      [discordServer("1", "Alpha", [botThere({})])],
      [],
    );
    const view = mount(server, EDITABLE);
    const advance = (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    await advance(20);
    expect(screen.getByText("@Triage Bot · Alpha")).not.toBeNull();
    followDiscordRename(view.queryClient, BOT.taskId, BOT.botChatId);

    await advance(4_000);
    discord.list = {
      ...discord.list,
      servers: [
        discordServer("1", "Alpha", [botThere({ name: "Triage Ops" })]),
      ],
    };
    await advance(2_000);

    expect(opsOf(server, "discord.servers")).toHaveLength(3);
    await advance(50);
    expect(screen.getByText("@Triage Ops · Alpha")).not.toBeNull();
    expect(screen.queryByText("@Triage Bot · Alpha")).toBeNull();
  });

  it("shows the rename as pending until Discord's reread returns the new name", async () => {
    vi.useFakeTimers();
    const { discord, server } = discordWith(
      [discordServer("1", "Alpha", [botThere({})])],
      [],
    );
    const view = mount(server, EDITABLE);
    const advance = (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    await advance(20);
    expect(screen.getByText("@Triage Bot · Alpha")).not.toBeNull();

    act(() => {
      useBotRenameStore
        .getState()
        .note(BOT.taskId, BOT.botChatId, "Triage Ops");
    });
    expect(screen.getByText("Renaming in Discord…")).not.toBeNull();
    const row = discordRows()[0];
    expect(
      within(row).getByRole("button", { name: "Open in Discord" }),
    ).not.toBeNull();
    expect(
      within(row).getByRole("button", { name: "More for Discord" }),
    ).not.toBeNull();

    followDiscordRename(view.queryClient, BOT.taskId, BOT.botChatId);
    await advance(4_000);
    discord.list = {
      ...discord.list,
      servers: [
        discordServer("1", "Alpha", [botThere({ name: "Triage Ops" })]),
      ],
    };
    await advance(2_050);

    expect(screen.queryByText("Renaming in Discord…")).toBeNull();
    expect(screen.getByText("@Triage Ops · Alpha")).not.toBeNull();
  });

  it("clears the pending rename line when Discord keeps the old name", async () => {
    vi.useFakeTimers();
    const { server } = discordWith(
      [discordServer("1", "Alpha", [botThere({})])],
      [],
    );
    const view = mount(server, EDITABLE);
    const advance = (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    await advance(20);
    act(() => {
      useBotRenameStore
        .getState()
        .note(BOT.taskId, BOT.botChatId, "Triage Ops");
    });
    expect(screen.getByText("Renaming in Discord…")).not.toBeNull();
    followDiscordRename(view.queryClient, BOT.taskId, BOT.botChatId);

    await advance(15_000);

    expect(screen.queryByText("Renaming in Discord…")).toBeNull();
    expect(screen.getByText("@Triage Bot · Alpha")).not.toBeNull();
  });

  it("keeps a Discord read in flight at the first rename turn", async () => {
    vi.useFakeTimers();
    const { discord, server } = discordWith(
      [discordServer("1", "Alpha", [botThere({})])],
      [],
    );
    const view = mount(server, EDITABLE);
    const advance = (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    await advance(20);
    expect(screen.getByText("@Triage Bot · Alpha")).not.toBeNull();
    const readGate = Promise.withResolvers<void>();
    discord.readGate = readGate.promise;
    followDiscordRename(view.queryClient, BOT.taskId, BOT.botChatId);

    const inFlight = view.queryClient.refetchQueries({
      predicate: ({ queryKey }) => isDiscordServersRead(queryKey),
    });
    await advance(0);
    expect(opsOf(server, "discord.servers")).toHaveLength(2);
    await advance(3_000);
    expect(opsOf(server, "discord.servers")).toHaveLength(2);

    discord.list = {
      ...discord.list,
      servers: [
        discordServer("1", "Alpha", [botThere({ name: "Triage Ops" })]),
      ],
    };
    await act(async () => {
      readGate.resolve();
      await inFlight;
    });
    await advance(50);
    expect(screen.getByText("@Triage Ops · Alpha")).not.toBeNull();
    await advance(2_949);
    expect(opsOf(server, "discord.servers")).toHaveLength(3);
  });

  it("re-reads after the first Discord read settles, including a waiting bot", async () => {
    vi.useFakeTimers();
    const { discord, server } = discordWith([], []);
    const readGate = Promise.withResolvers<void>();
    discord.readGate = readGate.promise;
    discord.list = { ...discord.list, waiting: [adminWait()] };
    const view = mount(server, EDITABLE);
    const advance = (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    followDiscordRename(view.queryClient, BOT.taskId, BOT.botChatId);

    await advance(0);
    expect(opsOf(server, "discord.servers")).toHaveLength(1);
    await advance(3_000);
    expect(opsOf(server, "discord.servers")).toHaveLength(1);

    discord.readGate = null;
    await act(async () => {
      readGate.resolve();
      await Promise.resolve();
    });
    await advance(50);

    expect(opsOf(server, "discord.servers")).toHaveLength(2);
    expect(screen.getByText(ADMIN_PENDING)).not.toBeNull();
  });

  it("shows the refreshed name when its row opens again within a minute", async () => {
    vi.useFakeTimers();
    const { discord, server } = discordWith(
      [discordServer("1", "Alpha", [botThere({})])],
      [],
    );
    const view = mount(server, EDITABLE);
    const advance = (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    await advance(20);
    expect(screen.getByText("@Triage Bot · Alpha")).not.toBeNull();
    view.queryClient.setDefaultOptions({
      queries: {
        ...view.queryClient.getDefaultOptions().queries,
        staleTime: 60_000,
      },
    });
    followDiscordRename(view.queryClient, BOT.taskId, BOT.botChatId);

    await advance(2_000);
    view.unmount();
    await advance(2_000);
    discord.list = {
      ...discord.list,
      servers: [
        discordServer("1", "Alpha", [botThere({ name: "Triage Ops" })]),
      ],
    };
    await advance(1_000);
    view.reopen();
    await advance(50);

    expect(screen.getByText("@Triage Ops · Alpha")).not.toBeNull();
    expect(screen.queryByText("@Triage Bot · Alpha")).toBeNull();
  });

  it("shows the sender name note only in its server row for someone who may only look", async () => {
    const { server } = discordWith(
      [
        discordServer("1", "Alpha", [botThere({})]),
        discordServer("2", "Beta", [
          botThere({ id: OTHER_ROW_ID, name: "Discord Helper" }),
        ]),
      ],
      [],
    );
    mount(server, { ...EDITABLE, canEdit: false });

    await screen.findByText("@Triage Bot · Alpha");
    const rows = discordRows();
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).queryByText(/Discord doesn’t allow/)).toBeNull();
    expect(
      within(rows[1]).getByText(
        "Discord doesn’t allow “Discord” in a sender name. Answers come from Traycer.",
        { exact: true },
      ),
    ).not.toBeNull();
    expect(
      rows.flatMap((row) =>
        within(row).queryAllByText(/Discord doesn’t allow/),
      ),
    ).toHaveLength(1);
  });

  it.each([
    { suggestion: "Triage Bot 2", offered: "Triage Bot 2" },
    { suggestion: null, offered: "Triage Bot" },
  ])(
    "offers $offered for a taken name and adds under the typed one",
    async ({ suggestion, offered }) => {
      const taken = discordServer("1", "Alpha", [
        botThere({
          state: "adding",
          refusal: {
            kind: "name_taken",
            name: "Triage Bot",
            suggestion,
            serverName: "Alpha",
          },
        }),
      ]);
      const { server } = discordWith([taken], [added(taken)]);
      const user = userEvent.setup();
      mount(server, EDITABLE);
      await screen.findByText("Alpha already has @Triage Bot");
      const field = inputNamed("Name in Discord");
      expect(field.value).toBe(offered);

      await user.clear(field);
      await user.type(field, "Sorter");
      await user.click(screen.getByRole("button", { name: "Add" }));

      await waitFor(() =>
        expect(opsOf(server, "discord.add")).toEqual([
          addOf({ serverId: "1", name: "Sorter" }),
        ]),
      );
    },
  );

  it("keeps the typed name while its add is on the way and after it fails", async () => {
    const gate = Promise.withResolvers<void>();
    const taken = discordServer("1", "Alpha", [
      botThere({ state: "adding", refusal: nameTaken() }),
    ]);
    const { discord, server } = discordWith([taken], []);
    discord.addGate = gate.promise;
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await screen.findByText("Alpha already has @Triage Bot");
    await user.clear(inputNamed("Name in Discord"));
    await user.type(inputNamed("Name in Discord"), "Sorter");

    await user.click(buttonNamed("Add"));

    await screen.findByText("Adding @Sorter");
    gate.resolve();
    await screen.findByText("Couldn't add it. Try again.");
    expect(inputNamed("Name in Discord").value).toBe("Sorter");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();

    await user.click(buttonNamed("Add"));

    await waitFor(() =>
      expect(opsOf(server, "discord.add")).toEqual([
        addOf({ serverId: "1", name: "Sorter" }),
        addOf({ serverId: "1", name: "Sorter" }),
      ]),
    );
  });

  it("renames a live bot under the typed name and returns to its ordinary line", async () => {
    const taken = discordServer("1", "Alpha", [
      botThere({
        name: "Release Notes",
        refusal: {
          kind: "name_taken",
          name: "Release Notes",
          suggestion: "Release Notes 2",
          serverName: "Alpha",
        },
      }),
    ]);
    const renamed = discordServer("1", "Alpha", [
      botThere({ name: "Release Notes 3" }),
    ]);
    const { discord, server } = discordWith([taken], [added(renamed)]);
    discord.onAdd = () => {
      discord.list = { ...discord.list, servers: [renamed] };
    };
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await screen.findByText("Alpha already has @Release Notes");
    expect(
      screen.getByRole("button", { name: "Open in Discord" }),
    ).not.toBeNull();
    expect(inputNamed("Name in Discord").value).toBe("Release Notes 2");
    await user.clear(inputNamed("Name in Discord"));
    await user.type(inputNamed("Name in Discord"), "Release Notes 3");
    await user.click(buttonNamed("Rename"));

    await screen.findByText("@Release Notes 3 · Alpha");
    expect(opsOf(server, "discord.add")).toEqual([
      addOf({ serverId: "1", name: "Release Notes 3" }),
    ]);
  });

  it("lets a bot rename again after Discord takes the first new name", async () => {
    vi.useFakeTimers();
    const original = discordServer("1", "Alpha", [botThere({ name: "Alpha" })]);
    const gamma = discordServer("1", "Alpha", [botThere({ name: "Gamma" })]);
    const { discord, server } = discordWith([original], [added(gamma)]);
    const betaTaken = discordServer("1", "Alpha", [
      botThere({
        name: "Alpha",
        refusal: {
          kind: "name_taken",
          name: "Beta",
          suggestion: "Beta 2",
          serverName: "Alpha",
        },
      }),
    ]);
    discord.onAdd = () => {
      discord.list = { ...discord.list, servers: [gamma] };
    };
    const view = mount(server, EDITABLE);
    const advance = (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    await advance(20);
    act(() => {
      useBotRenameStore.getState().note(BOT.taskId, BOT.botChatId, "Beta");
    });
    followDiscordRename(view.queryClient, BOT.taskId, BOT.botChatId);
    await advance(2_000);
    discord.list = { ...discord.list, servers: [betaTaken] };
    await advance(1_050);

    expect(screen.getByText("Alpha already has @Beta")).not.toBeNull();
    fireEvent.change(inputNamed("Name in Discord"), {
      target: { value: "Gamma" },
    });
    fireEvent.click(buttonNamed("Rename"));
    await advance(50);

    expect(screen.getByText("@Gamma · Alpha")).not.toBeNull();
    expect(screen.queryByText("Alpha already has @Beta")).toBeNull();
    expect(opsOf(server, "discord.add")).toEqual([
      addOf({ serverId: "1", name: "Gamma" }),
    ]);
  });

  it("keeps the second rename's settled line after closing and reopening settings", async () => {
    vi.useFakeTimers();
    const original = discordServer("1", "Alpha", [botThere({ name: "Alpha" })]);
    const gamma = discordServer("1", "Alpha", [botThere({ name: "Gamma" })]);
    const { discord, server } = discordWith([original], [added(gamma)]);
    const betaTaken = discordServer("1", "Alpha", [
      botThere({
        name: "Alpha",
        refusal: {
          kind: "name_taken",
          name: "Beta",
          suggestion: "Beta 2",
          serverName: "Alpha",
        },
      }),
    ]);
    discord.onAdd = () => {
      discord.list = { ...discord.list, servers: [gamma] };
    };
    const view = mount(server, EDITABLE);
    const advance = (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    await advance(20);
    act(() => {
      useBotRenameStore.getState().note(BOT.taskId, BOT.botChatId, "Beta");
    });
    followDiscordRename(view.queryClient, BOT.taskId, BOT.botChatId);
    await advance(2_000);
    discord.list = { ...discord.list, servers: [betaTaken] };
    await advance(1_050);
    expect(screen.getByText("Alpha already has @Beta")).not.toBeNull();

    fireEvent.change(inputNamed("Name in Discord"), {
      target: { value: "Gamma" },
    });
    fireEvent.click(buttonNamed("Rename"));
    await advance(50);
    expect(screen.getByText("@Gamma · Alpha")).not.toBeNull();
    view.unmount();
    await advance(1_000);
    view.reopen();

    expect(screen.getByText("@Gamma · Alpha")).not.toBeNull();
    expect(screen.queryByText("Renaming in Discord…")).toBeNull();
  });

  it("keeps the keyboard in the second row after Add there", async () => {
    const gate = Promise.withResolvers<void>();
    const alpha = discordServer("1", "Alpha", [botThere({})]);
    const taken = discordServer("2", "Beta", [
      botThere({ id: OTHER_ROW_ID, state: "adding", refusal: nameTaken() }),
    ]);
    const live = discordServer("2", "Beta", [
      botThere({ id: OTHER_ROW_ID, name: "Triage Bot 2" }),
    ]);
    const { discord, server } = discordWith([alpha, taken], [added(live)]);
    discord.addGate = gate.promise;
    discord.onAdd = () => {
      discord.list = { ...discord.list, servers: [alpha, live] };
    };
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await user.click(await screen.findByRole("button", { name: "Add" }));
    await screen.findByText("Adding @Triage Bot 2");
    gate.resolve();

    await screen.findByText("@Triage Bot 2 · Beta");
    await waitFor(() =>
      expect(nth(discordRows(), 1).contains(document.activeElement)).toBe(true),
    );
  });

  it.each([
    { server: "one server", others: [] },
    {
      server: "the row that is left",
      others: [discordServer("2", "Beta", [botThere({ id: OTHER_ROW_ID })])],
    },
  ])("puts the keyboard on $server after Remove", async ({ others }) => {
    const { discord, server } = discordWith(
      [discordServer("1", "Alpha", [botThere({})]), ...others],
      [],
    );
    server.state.places = placesPage({});
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await screen.findByText("@Triage Bot · Alpha");
    // The keyboard's own way in: a click leaves the menu's button unfocused.
    act(() => {
      within(nth(discordRows(), 0))
        .getByRole("button", { name: "More for Discord" })
        .focus();
    });
    await user.keyboard("{Enter}");
    await screen.findByRole("menuitem", { name: "Remove from Discord" });
    await user.keyboard("{ArrowDown}{Enter}");
    const asked = await screen.findByRole("dialog", {
      name: "Remove Triage Bot from Discord?",
    });
    discord.list = { ...discord.list, servers: others };

    await user.click(within(asked).getByRole("button", { name: "Remove" }));

    await waitFor(() =>
      expect(screen.queryByText("@Triage Bot · Alpha")).toBeNull(),
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(
        others.length === 0
          ? screen.getByRole("button", { name: "Add to Discord" })
          : within(nth(discordRows(), 0)).getByRole("button", {
              name: "Discord settings",
            }),
      ),
    );
  });

  it("gives the keyboard back to the menu that asked for another server", async () => {
    const { server } = discordWith(
      [
        discordServer("1", "Alpha", [botThere({})]),
        discordServer("2", "Beta", []),
      ],
      [],
    );
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await chooseFromMore(user, "Add to another server");
    const asked = await screen.findByRole("dialog", { name: "Which server?" });
    await user.click(within(asked).getByRole("button", { name: "Cancel" }));

    await waitFor(() =>
      expect(document.activeElement).toBe(buttonNamed("More for Discord")),
    );
  });

  it("has no settings on a row that is reconnecting or being removed", async () => {
    const gate = Promise.withResolvers<void>();
    onTestFinished(() => gate.resolve());
    const { discord, server } = discordWith(
      [
        discordServer("1", "Alpha", [botThere({})]),
        {
          ...discordServer("2", "Beta", [botThere({ id: OTHER_ROW_ID })]),
          reconnectingSince: "2026-12-25T11:02:00.000Z",
        },
        discordServer("3", "Gamma", [
          botThere({ id: THIRD_ROW_ID, state: "removing" }),
        ]),
      ],
      [],
    );
    discord.removeGate = gate.promise;
    server.state.places = placesPage({});
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await screen.findByText(/^Reconnecting since/);
    expect(screen.getByText("Removing @Triage Bot")).not.toBeNull();
    const settings = () =>
      discordRows().map(
        (row) =>
          within(row).queryByRole("button", { name: "Discord settings" }) !==
          null,
      );
    await waitFor(() => expect(settings()).toEqual([true, false, false]));

    await user.click(
      within(nth(discordRows(), 0)).getByRole("button", {
        name: "More for Discord",
      }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: "Remove from Discord" }),
    );
    const asked = await screen.findByRole("dialog");
    await user.click(within(asked).getByRole("button", { name: "Remove" }));

    await waitFor(() => expect(settings()).toEqual([false, false, false]));
  });

  it.each([false, true])(
    "shows the code below the website controls (phone layout %s)",
    async (phone) => {
      setWebApp(true);
      setPhoneLayoutOnly(phone);
      onTestFinished(() => {
        setWebApp(false);
        setPhoneLayoutOnly(false);
      });
      discordPage.attempt = waitingAtDiscord();
      const { server } = discordWith([], []);
      const user = userEvent.setup();
      mount(server, EDITABLE);

      const trouble = await screen.findByRole("button", {
        name: "Having trouble?",
      });
      expect(buttonNamed("Cancel").disabled).toBe(false);
      const input = inputNamed("Return code");
      expect(document.activeElement).not.toBe(input);
      expect(
        trouble.compareDocumentPosition(input) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Back" })).toBeNull();

      await user.click(trouble);
      await screen.findByRole("menuitem", { name: "Copy link" });
      expect(
        screen.queryByRole("menuitem", { name: "Enter return code" }),
      ).toBeNull();
    },
  );

  it.each(["desktop", "phone"])(
    "opens the code on request and restores focus in the %s app",
    async (app) => {
      setMobileApp(app === "phone");
      setPhoneLayoutOnly(app === "phone");
      onTestFinished(() => {
        setMobileApp(false);
        setPhoneLayoutOnly(false);
      });
      discordPage.attempt = waitingAtDiscord();
      const { server } = discordWith([], []);
      const user = userEvent.setup();
      mount(server, EDITABLE);
      const trouble = await screen.findByRole("button", {
        name: "Having trouble?",
      });
      expect(buttonNamed("Cancel").disabled).toBe(false);
      expect(screen.queryByRole("textbox", { name: "Return code" })).toBeNull();
      await user.click(trouble);
      await user.click(
        await screen.findByRole("menuitem", { name: "Enter return code" }),
      );
      const back = await screen.findByRole("button", { name: "Back" });
      expect(document.activeElement).toBe(inputNamed("Return code"));
      expect(
        screen.queryByRole("button", { name: "Having trouble?" }),
      ).toBeNull();
      expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();

      await user.click(back);

      await waitFor(() =>
        expect(document.activeElement).toBe(
          buttonNamed(app === "phone" ? "Cancel" : "Open the page again"),
        ),
      );
    },
  );

  it("holds the ways on from a trip while the window holds every control", async () => {
    discordPage.attempt = waitingAtDiscord();
    const { server } = discordWith([], []);
    mount(server, { ...EDITABLE, saving: true });

    await screen.findByRole("button", { name: "Having trouble?" });

    expect(buttonNamed("Having trouble?").disabled).toBe(true);
  });

  it("keeps the name a bot has in the server when it is allowed there", async () => {
    const refused = discordServer("1", "Alpha", [
      botThere({
        state: "adding",
        name: "Sorter",
        refusal: {
          kind: "needs_permission",
          serverName: "Alpha",
          install: installOf("1"),
        },
      }),
    ]);
    const { server } = discordWith([refused], [added(refused)]);
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await user.click(
      await screen.findByRole("button", { name: "Allow in Discord" }),
    );
    await openedPage();

    endTrip("connected");

    await waitFor(() =>
      expect(opsOf(server, "discord.add")).toEqual([
        addOf({ serverId: "1", name: "Sorter" }),
      ]),
    );
  });

  it("keeps the name a bot had in the server when it is added again", async () => {
    const lost = discordServer("1", "Alpha", [
      botThere({ state: "lost", name: "Sorter" }),
    ]);
    const { server } = discordWith([lost], [added(lost)]);
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await user.click(await screen.findByRole("button", { name: "Add again" }));

    await waitFor(() =>
      expect(opsOf(server, "discord.add")).toEqual([
        addOf({ serverId: "1", name: "Sorter" }),
      ]),
    );
  });

  it("sends a server's permission back through its own page, then adds again", async () => {
    const install = { ...installOf("1"), credentialRevision: 7 };
    const refused = discordServer("1", "Alpha", [
      botThere({
        state: "adding",
        refusal: { kind: "needs_permission", serverName: "Alpha", install },
      }),
    ]);
    const { server } = discordWith([refused], [added(refused)]);
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await user.click(
      await screen.findByRole("button", { name: "Allow in Discord" }),
    );

    await openedPage();
    expect(opsOf(server, "discord.add")).toEqual([]);
    expect(discordPage.starts[0].server).toEqual({
      install,
      state: "connected",
    });
    expect(discordPage.starts[0].trip).toMatchObject({
      waitingId: ROW_ID,
      serverId: "1",
    });

    endTrip("connected");

    await waitFor(() =>
      expect(opsOf(server, "discord.add")).toEqual([addOf({ serverId: "1" })]),
    );
  });

  it("adds a removed bot again, by way of the page the answer asks for", async () => {
    const install = { ...installOf("1"), credentialRevision: 3 };
    const lost = discordServer("1", "Alpha", [botThere({ state: "lost" })]);
    const { server } = discordWith(
      [lost],
      [installNeeded(install), added(lost)],
    );
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await screen.findByText("Removed from Alpha");

    await user.click(buttonNamed("Add again"));

    await openedPage();
    expect(opsOf(server, "discord.add")).toEqual([addOf({ serverId: "1" })]);
    expect(discordPage.starts[0].server).toEqual({
      install,
      state: "removed",
    });
    expect(discordPage.starts[0].trip?.serverId).toBe("1");

    endTrip("connected");

    await waitFor(() =>
      expect(opsOf(server, "discord.add")).toEqual([
        addOf({ serverId: "1" }),
        addOf({ waitingId: ROW_ID }),
      ]),
    );
  });

  it.each(["read-only", "absent"])(
    "uses up the request from Connectors when Discord membership is %s",
    async (kind) => {
      await removeFromConnectors("discord", installOf("2").installKey);
      const gate = Promise.withResolvers<void>();
      const members =
        kind === "read-only" ? [botThere({ canEdit: false })] : [];
      const { discord, server } = discordWith(
        [discordServer("2", "Beta", members)],
        [],
      );
      discord.readGate = gate.promise;
      const { queryClient } = mount(server, EDITABLE);
      await waitFor(() =>
        expect(opsOf(server, "discord.servers")).toHaveLength(1),
      );
      await waitFor(() => expect(queryClient.isFetching()).toBe(1));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(
        useBotSettingsDialogStore.getState().target?.removeFrom,
      ).toBeDefined();
      await act(() => {
        gate.resolve();
        return gate.promise;
      });
      if (kind === "read-only") await screen.findByText("@Triage Bot · Beta");
      else await screen.findByRole("button", { name: "Add to Discord" });
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(
        screen.queryByRole("button", { name: "More for Discord" }),
      ).toBeNull();
      discord.list = {
        ...discord.list,
        servers: [discordServer("2", "Beta", [botThere({ id: OTHER_ROW_ID })])],
      };
      await act(() => queryClient.invalidateQueries());
      await screen.findByRole("button", { name: "More for Discord" });
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(opsOf(server, "discord.remove")).toEqual([]);
      expect(
        useBotSettingsDialogStore.getState().target?.removeFrom,
      ).toBeUndefined();
    },
  );

  it("withdraws the question from Connectors if Discord revokes this membership's right", async () => {
    await removeFromConnectors("discord", installOf("2").installKey);
    const { discord, server } = discordWith(
      [discordServer("2", "Beta", [botThere({})])],
      [],
    );
    const { queryClient } = mount(server, EDITABLE);
    const question = await screen.findByRole("dialog", {
      name: "Remove Triage Bot from Discord?",
    });
    const gate = Promise.withResolvers<void>();
    discord.readGate = gate.promise;
    const pending = queryClient.refetchQueries({
      predicate: ({ queryKey }) => isDiscordServersRead(queryKey),
    });
    await waitFor(() =>
      expect(opsOf(server, "discord.servers")).toHaveLength(2),
    );
    discord.list = {
      ...discord.list,
      servers: [discordServer("2", "Beta", [botThere({ canEdit: false })])],
    };
    await act(async () => {
      gate.resolve();
      await pending;
    });
    await waitFor(() => expect(question.isConnected).toBe(false));
    expect(opsOf(server, "discord.remove")).toEqual([]);
  });

  it("opens the question from Connectors for just the chosen Discord server", async () => {
    await removeFromConnectors("discord", installOf("2").installKey);
    const { server } = discordWith(
      [
        discordServer("1", "Alpha", [botThere({})]),
        discordServer("2", "Beta", [botThere({ id: OTHER_ROW_ID })]),
      ],
      [],
    );
    mount(server, EDITABLE);
    const question = await screen.findByRole("dialog", {
      name: "Remove Triage Bot from Discord?",
    });
    expect(question.textContent).toContain("in Beta");
    expect(opsOf(server, "discord.remove")).toEqual([]);
  });

  it("asks before removing, and has no controls while the removal runs", async () => {
    const { discord, server } = discordWith(
      [discordServer("1", "Alpha", [botThere({})])],
      [],
    );
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await chooseFromMore(user, "Remove from Discord");
    const asked = await screen.findByRole("dialog", {
      name: "Remove Triage Bot from Discord?",
    });
    expect(opsOf(server, "discord.remove")).toEqual([]);
    discord.list = {
      ...discord.list,
      servers: [discordServer("1", "Alpha", [botThere({ state: "removing" })])],
    };
    await user.click(within(asked).getByRole("button", { name: "Remove" }));

    await screen.findByText("Removing @Triage Bot");
    expect(opsOf(server, "discord.remove")).toEqual([removeOf(ROW_ID)]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(within(nth(discordRows(), 0)).queryAllByRole("button")).toEqual([]);
  });

  it("says on a phone that a removal failed, in place of the server's name", async () => {
    const matchMedia = window.matchMedia.bind(window);
    const phone = vi.spyOn(window, "matchMedia").mockImplementation((query) =>
      Object.defineProperty(matchMedia(query), "matches", {
        value: query === "(max-width: 590px)",
      }),
    );
    onTestFinished(() => {
      phone.mockRestore();
    });
    const { discord, server } = discordWith(
      [discordServer("1", "Alpha", [botThere({})])],
      [],
    );
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await screen.findByText("Alpha");
    discord.removeGate = Promise.reject(new Error("no"));
    discord.removeGate.catch(() => undefined);

    await user.click(screen.getByRole("button", { name: "More for Discord" }));
    await user.click(
      await screen.findByRole("button", { name: "Remove from Discord" }),
    );
    await user.click(
      within(
        await screen.findByRole("dialog", {
          name: "Remove Triage Bot from Discord?",
        }),
      ).getByRole("button", { name: "Remove" }),
    );

    await screen.findByText("Couldn't remove it. Try again.");
  });

  it("does not add to another server on Try again of a trip for one it lacks", async () => {
    const trip = waitingAtDiscord();
    discordPage.attempt = {
      ...trip,
      state: { kind: "failed" },
      failure: { code: "cancelled", reason: null, approvalUrl: null },
      discord: {
        bot: BOT,
        waitingId: ROW_ID,
        botName: "Triage Bot",
        serverId: "9",
      },
    };
    const { server } = discordWith([], []);
    const user = userEvent.setup();
    mount(server, EDITABLE);

    await user.click(await screen.findByRole("button", { name: "Try again" }));

    expect(opsOf(server, "discord.add")).toEqual([]);
  });

  it("shows someone who may not edit the line and the way to Discord only", async () => {
    const { server } = discordWith(
      [
        discordServer("1", "Alpha", [botThere({})]),
        discordServer("2", "Beta", [
          botThere({ id: OTHER_ROW_ID, state: "lost" }),
        ]),
      ],
      [],
    );
    mount(server, { ...EDITABLE, canEdit: false });

    await screen.findByText("@Triage Bot · Alpha");
    expect(screen.getByText("Removed from Beta")).not.toBeNull();
    const controls = discordRows()
      .flatMap((row) => within(row).queryAllByRole("button"))
      .map((button) => button.getAttribute("aria-label"))
      // The row's own name, which opens what the bot hears there.
      .filter((label) => label !== "Discord settings");
    expect(controls).toEqual(["Open in Discord"]);
  });
});

describe("a question left open when the window takes every control", () => {
  it("holds Remove", async () => {
    const { server } = discordWith(
      [discordServer("1", "Alpha", [botThere({})])],
      [],
    );
    const user = userEvent.setup();
    const view = mount(server, EDITABLE);
    await chooseFromMore(user, "Remove from Discord");
    const asked = await screen.findByRole("dialog", {
      name: "Remove Triage Bot from Discord?",
    });
    const remove = within(asked).getByRole<HTMLButtonElement>("button", {
      name: "Remove",
    });
    expect(remove.disabled).toBe(false);

    view.rerender({ ...EDITABLE, saving: true }, server);

    expect(remove.disabled).toBe(true);
  });

  it("holds every server of Which server?", async () => {
    const { server } = discordWith(
      [discordServer("1", "Alpha", []), discordServer("2", "Beta", [])],
      [],
    );
    const user = userEvent.setup();
    const view = mount(server, EDITABLE);
    await user.click(await findTile());
    const asked = await screen.findByRole("dialog", { name: "Which server?" });
    const choices = ["Alpha", "Beta", "Another server"].map((name) =>
      within(asked).getByRole<HTMLButtonElement>("button", { name }),
    );
    expect(choices.map((choice) => choice.disabled)).toEqual([
      false,
      false,
      false,
    ]);

    view.rerender({ ...EDITABLE, saving: true }, server);

    expect(choices.map((choice) => choice.disabled)).toEqual([
      true,
      true,
      true,
    ]);
  });
});

describe("a bot waiting for a server's admin", () => {
  it("has a message to copy, asked for with this row's bot", async () => {
    const sent: EnvironmentTransportRequest[] = [];
    const cloud: EnvironmentCloud = {
      authnBaseUrl: "https://authn.example.test",
      bearer: { kind: "cloud", getBearerToken: () => "session" },
      onOriginSignIn: () => true,
      transport: (request) => {
        sent.push(request);
        return Promise.resolve({
          status: 200,
          text: JSON.stringify({
            url: "https://traycer.example/discord/approve",
            message: "Can you approve Triage Bot?",
            expiresAtMs: 4_000_000_000_000,
          }),
        });
      },
    };
    cloudSource.value = () => cloud;
    onTestFinished(() => {
      cloudSource.value = null;
    });
    const { discord, server } = discordWith([], []);
    discord.list = { ...discord.list, waiting: [adminWait()] };

    mount(server, EDITABLE);
    await screen.findByText(ADMIN_PENDING);

    await waitFor(() =>
      expect(buttonNamed("Copy message").disabled).toBe(false),
    );
    expect(
      sent.map(({ method, url, body }) => ({
        method,
        path: new URL(url).pathname,
        body,
      })),
    ).toEqual([
      {
        method: "POST",
        path: "/api/user/discord/admin-link",
        body: {
          environmentId: "env-1",
          waitingId: ROW_ID,
          botName: "Triage Bot",
        },
      },
    ]);
  });
});

describe("the message for a server's admin", () => {
  it("shows that it is on its way, and keeps Try again while it asks again", async () => {
    let gate = Promise.withResolvers<void>();
    const cloud: EnvironmentCloud = {
      authnBaseUrl: "https://authn.example.test",
      bearer: { kind: "cloud", getBearerToken: () => "session" },
      onOriginSignIn: () => true,
      transport: () => gate.promise.then(() => ({ status: 503, text: "{}" })),
    };
    cloudSource.value = () => cloud;
    onTestFinished(() => {
      cloudSource.value = null;
    });
    const { discord, server } = discordWith([], []);
    discord.list = { ...discord.list, waiting: [adminWait()] };
    const reading = (): HTMLElement | null =>
      screen.queryByTestId("discord-admin-message-reading");

    mount(server, EDITABLE);
    await screen.findByText(ADMIN_PENDING);

    expect(buttonNamed("Copy message").disabled).toBe(true);
    expect(reading()).not.toBeNull();
    act(() => gate.resolve());
    await waitFor(() => expect(buttonNamed("Try again").disabled).toBe(false));
    expect(reading()).toBeNull();

    gate = Promise.withResolvers<void>();
    fireEvent.click(buttonNamed("Try again"));

    await waitFor(() => expect(reading()).not.toBeNull());
    expect(buttonNamed("Try again").disabled).toBe(true);
  });
});

describe("what a bot hears in its servers", () => {
  it("reads each server's places with that server's install", async () => {
    const { server } = discordWith(
      [
        discordServer("1", "Alpha", [botThere({})]),
        discordServer("2", "Beta", [botThere({ id: OTHER_ROW_ID })]),
      ],
      [],
    );
    server.state.places = placesPage({});
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await screen.findByText("@Triage Bot · Beta");
    expect(discordRows()).toHaveLength(2);

    for (const [index, serverId] of ["1", "2"].entries()) {
      const settings = await screen.findAllByRole("button", {
        name: "Discord settings",
      });
      await user.click(nth(settings, index));
      await screen.findByText("Everywhere");
      expect(opsOf(server, "places.list").at(-1)?.query.installKey).toBe(
        installOf(serverId).installKey,
      );
      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    }
  });

  it("keeps Everything in sight, off, where Discord allows mentions only", async () => {
    const { discord, server } = discordWith(
      [discordServer("1", "Alpha", [botThere({})])],
      [],
    );
    discord.list = { ...discord.list, readsAllMessages: false };
    server.state.places = placesPage({
      places: [placeRow({ place: "C1", name: "general" })],
      levels: { place: ["mentions"], thread: ["mentions"] },
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await user.click(
      await screen.findByRole("button", { name: "Discord settings" }),
    );

    await user.click(
      await screen.findByRole("combobox", { name: /What it hears in/ }),
    );

    const option = await screen.findByRole("option", {
      name: /Everything.*Not allowed by Discord/,
    });
    expect(option.getAttribute("aria-disabled")).toBe("true");
  });

  it("opens for somebody who asks for it while the row is already there", async () => {
    const { server } = discordWith(
      [discordServer("1", "Alpha", [botThere({})])],
      [],
    );
    server.state.places = placesPage({});
    mount(server, EDITABLE);
    await screen.findByRole("button", { name: "Discord settings" });

    act(() =>
      openBotListening(BOT.taskId, BOT.botChatId, "discord", document.body),
    );

    await screen.findByText("Everywhere");
    useBotSettingsDialogStore.setState({ target: null });
  });
});

describe("reading Discord", () => {
  it("says a failed read, and shows the row once Retry reads", async () => {
    const { discord, server } = discordWith(
      [discordServer("1", "Alpha", [botThere({})])],
      [],
    );
    discord.readFails = true;
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await screen.findByText("Couldn't load Discord.");
    expect(discordRows()).toHaveLength(1);

    discord.readFails = false;
    await user.click(buttonNamed("Retry"));

    await screen.findByText("@Triage Bot · Alpha");
    expect(screen.queryByText("Couldn't load Discord.")).toBeNull();
  });

  it("keeps Retry pressed, with a spinner, while it reads again", async () => {
    const { discord, server } = discordWith([], []);
    discord.readFails = true;
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await screen.findByText("Couldn't load Discord.");

    server.state.onDiscord = () => new Promise(() => undefined);
    await user.click(buttonNamed("Retry"));

    await waitFor(() => expect(buttonNamed("Retry").disabled).toBe(true));
    expect(buttonNamed("Retry").childElementCount).toBeGreaterThan(0);
  });
});

describe("Discord's service name", () => {
  const discordName = {
    name: "Triage Bot",
    followsDisplayName: false,
    version: "service-name-v1",
    workspaceLabel: "Alpha",
    maxLength: 100,
    username: "triage_bot",
  } as const;

  function namedDiscord(): {
    readonly server: Server;
    readonly installKey: string;
  } {
    const discordServerState = discordServer("1", "Alpha", [botThere({})]);
    const { server } = discordWith([discordServerState], []);
    const installKey = discordServerState.install.installKey;
    server.state.serviceNameByInstall[`discord:${installKey}`] = discordName;
    return { server, installKey };
  }

  async function openNameEditor(user: UserEvent) {
    await screen.findByText("@Triage Bot · Alpha");
    await user.click(buttonNamed("More for Discord"));
    await user.click(
      await screen.findByRole("menuitem", { name: "Change name" }),
    );
    return screen.findByRole("dialog", { name: "Name in Discord" });
  }

  it("sends a typed title as an explicit reset even when it matches the saved name", async () => {
    const { server } = namedDiscord();
    const user = userEvent.setup();
    mount(server, EDITABLE);

    const dialog = await openNameEditor(user);
    const field = within(dialog).getByRole("textbox", {
      name: "Name in Discord",
    });
    expect(field).toHaveProperty("value", "Triage Bot");
    await user.clear(field);
    await user.type(field, "Triage Bot");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(opsOf(server, "service-name.update")).toEqual([
        {
          op: "service-name.update",
          write: {
            ...BOT,
            provider: "discord",
            installKey: installOf("1").installKey,
            version: "service-name-v1",
            name: "Triage Bot",
          },
        },
      ]),
    );
  });

  it("keeps a refused draft and refreshes the Discord lease before retry", async () => {
    const { server, installKey } = namedDiscord();
    server.state.serviceNameUpdateFailure = {
      kind: "service_name_refused",
      code: "SERVICE_NAME_CONFLICT",
    };
    server.state.onServiceNameUpdateFailure = () => {
      server.state.serviceNameByInstall[`discord:${installKey}`] = {
        ...discordName,
        version: "service-name-v2",
      };
    };
    const user = userEvent.setup();
    mount(server, EDITABLE);

    const dialog = await openNameEditor(user);
    const field = within(dialog).getByRole("textbox", {
      name: "Name in Discord",
    });
    await user.clear(field);
    await user.type(field, "Sorter");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));

    const error = await screen.findByRole("alert");
    expect(error.textContent).toBe("Alpha already has @Sorter.");
    expect(field).toHaveProperty("value", "Sorter");
    await waitFor(() =>
      expect(opsOf(server, "service-name.get")).toHaveLength(2),
    );
    await user.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(
        opsOf(server, "service-name.update").map(({ write }) => write),
      ).toEqual([
        {
          ...BOT,
          provider: "discord",
          installKey,
          version: "service-name-v1",
          name: "Sorter",
        },
        {
          ...BOT,
          provider: "discord",
          installKey,
          version: "service-name-v2",
          name: "Sorter",
        },
      ]),
    );
  });

  it("keeps the refusal visible until the person edits the draft", async () => {
    const { server } = namedDiscord();
    server.state.serviceNameUpdateFailure = {
      kind: "service_name_refused",
      code: "SERVICE_NAME_INVALID",
    };
    const user = userEvent.setup();
    mount(server, EDITABLE);

    const dialog = await openNameEditor(user);
    const field = within(dialog).getByRole("textbox", {
      name: "Name in Discord",
    });
    await user.clear(field);
    await user.type(field, "Sorter");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));

    const error = await screen.findByRole("alert");
    expect(error.textContent).toBe("Discord doesn't allow this name.");
    expect(field).toHaveProperty("value", "Sorter");
    await user.type(field, "2");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(field).toHaveProperty("value", "Sorter2");
  });
});
