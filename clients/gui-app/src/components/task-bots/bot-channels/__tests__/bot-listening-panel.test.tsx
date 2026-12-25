/**
 * "Listening in Slack" in a bot's Channels: what opens it, what its rows say,
 * the levels it saves, and the list of every channel and thread behind it.
 * Over the fake connector server.
 */
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { BotConnectorSettingsFailure } from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { ConnectorPlaceRow } from "@traycer/protocol/environment/connector-places";
import type { SlackAppState } from "@traycer/protocol/environment/connector-slack-app";
import type { ListeningLevel } from "@traycer/protocol/persistence/epic/outside-conversation";
import {
  chatProjection,
  coolAllEpics,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { warmTask } from "@/components/task-bots/__tests__/chat-mark-fixture";
import {
  BOT,
  DISABLED_SLACK,
  EDITABLE,
  createServer,
  mount,
  mountInTask,
  opsOf,
  sectionLoaded,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  PLACE_STAMP,
  placeRow,
  placesPage,
} from "@/components/task-bots/bot-channels/__tests__/bot-places-fixtures";
import {
  closeBotSettings,
  openBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import {
  chooseOption,
  deferred,
  openCombobox,
} from "@/components/task-bots/bot-triggers/__tests__/bot-triggers-test-support";
import { openTaskChat } from "@/components/task-bots/task-panel/task-panel-open";
import { setupBotChannelsHooks } from "./bot-channels-support";

vi.mock(
  "@/components/task-bots/task-panel/task-panel-open",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/task-bots/task-panel/task-panel-open")
    >()),
    openTaskChat: vi.fn(() => true),
  }),
);

setupBotChannelsHooks();

afterEach(() => {
  closeBotSettings();
  coolAllEpics();
  vi.mocked(openTaskChat).mockClear();
});

const PANEL = "Listening in Slack";
const CONNECTED: SlackAppState = {
  state: "connected",
  installKey: "22222222-2222-4222-8222-222222222222",
  name: "Triage Bot",
  openUrl: "https://slack.com/app_redirect?app=A1&team=T1",
};

const ENG = placeRow({
  place: "C1",
  name: "#eng",
  level: "everything",
  receiverChatId: "agent-1",
  posts: { count: 1214, more: false },
  setBy: { how: "set", name: "Ana" },
});
const OPS = placeRow({
  place: "C2",
  name: "#ops",
  level: "replies",
  posts: { count: 500, more: true },
  setBy: { how: "asked", name: "Ben" },
});
const QA = placeRow({
  place: "C3",
  name: "#qa",
  receiverChatId: "gone-chat",
  posts: { count: 1, more: false },
});
const DEPLOY = placeRow({
  place: "C1",
  thread: "T1",
  name: "Deploy failed",
  inPlace: "#eng",
  level: "replies",
  receiverChatId: "thread-1",
});
const RANDOM = placeRow({ place: "C4", name: "#random" });

/** A bot in Slack through its own app, hearing what `places` lists. */
function slackServer(places: readonly ConnectorPlaceRow[]): Server {
  return createServer({
    channels: [DISABLED_SLACK],
    slackApp: CONNECTED,
    places: placesPage({
      places: places.filter((row) => row.thread === null),
      threads: places.filter((row) => row.thread !== null),
      counts: { places: 5, threads: 12 },
    }),
  });
}

function rowButton(): HTMLElement | null {
  return screen.queryByRole("button", { name: "Slack" });
}

async function openPanel(user: UserEvent): Promise<HTMLElement> {
  await sectionLoaded();
  await user.click(await screen.findByRole("button", { name: "Slack" }));
  return screen.findByRole("dialog", { name: PANEL });
}

/** The panel once the places are drawn. */
async function loadedPanel(user: UserEvent): Promise<HTMLElement> {
  const panel = await openPanel(user);
  await within(panel).findByRole("list", { name: "What it hears" });
  return panel;
}

function levelOf(name: string): HTMLElement {
  return screen.getByRole("combobox", { name: `What it hears in ${name}` });
}

function pick(name: string, level: string): void {
  openCombobox(`What it hears in ${name}`);
  chooseOption(level);
}

function rowsOf(list: HTMLElement): readonly string[] {
  return within(list)
    .getAllByRole("listitem")
    .map((row) => row.textContent);
}

async function saveSettled(name: string): Promise<void> {
  await waitFor(() => {
    expect(levelOf(name).getAttribute("aria-disabled")).toBe("false");
  });
}

describe("the Slack row", () => {
  it("opens and closes what the bot hears", async () => {
    const user = userEvent.setup();
    mount(slackServer([ENG]), EDITABLE);
    await openPanel(user);

    await user.click(screen.getByRole("button", { name: "Slack" }));

    expect(screen.queryByRole("dialog", { name: PANEL })).toBeNull();
  });

  it("is no button on a server without the list", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      slackApp: CONNECTED,
    });
    mount(server, EDITABLE);
    await sectionLoaded();
    await screen.findByText("@Triage Bot");

    await waitFor(() => {
      expect(rowButton()).toBeNull();
    });
    expect(opsOf(server, "places.list")).not.toHaveLength(0);
  });

  it("is no button, and reads nothing, while Slack is not connected", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      slackApp: { state: "none", refusal: null },
      places: placesPage({ places: [ENG] }),
    });
    mount(server, EDITABLE);
    await sectionLoaded();
    await screen.findByRole("switch", { name: "Slack" });

    expect(rowButton()).toBeNull();
    expect(opsOf(server, "places.list")).toEqual([]);
  });
});

describe("what a row says", () => {
  it("names the place, who gets it, what came in and who set it", async () => {
    const task = warmTask(BOT.taskId, [
      chatProjection(BOT.botChatId, {
        title: "Triage Bot",
        chatKind: "bot",
      }),
      chatProjection("agent-1", {
        title: "Release fixer",
        chatKind: "agent",
        parentId: BOT.botChatId,
      }),
      chatProjection("thread-1", {
        title: "Changelog",
        chatKind: "thread",
        threadOf: BOT.botChatId,
      }),
    ]);
    const user = userEvent.setup();
    mountInTask(slackServer([ENG, OPS, QA, DEPLOY]), EDITABLE, task);
    const panel = await loadedPanel(user);

    const [eng, ops, qa, deploy] = rowsOf(
      within(panel).getByRole("list", { name: "What it hears" }),
    );
    expect(eng).toContain("#engRelease fixer · 1,214 posts in 24 hSet by Ana");
    expect(ops).toContain("#opsTriage Bot · 500+ posts in 24 hAsked by Ben");
    expect(qa).toContain("#qaAnother chat · 1 post in 24 h");
    expect(deploy).toContain("“Deploy failed”A Traycer thread · in #eng");
    expect(
      within(panel).queryByRole("button", { name: "Another chat" }),
    ).toBeNull();
  });

  it.each([
    {
      places: 5,
      threads: 12,
      rows: [ENG],
      rest: "Everywhere else",
      button: "5 channels, 12 threads",
      line: null,
    },
    {
      places: 1,
      threads: 0,
      rows: [ENG],
      rest: "Everywhere else",
      button: "1 channel",
      line: null,
    },
    {
      places: 0,
      threads: 0,
      rows: [],
      rest: "Everywhere",
      button: null,
      line: "In no channels yet",
    },
  ])(
    "ends with $rest, over $places channels and $threads threads",
    async ({ places, threads, rows, rest, button, line }) => {
      const server = createServer({
        channels: [DISABLED_SLACK],
        slackApp: CONNECTED,
        places: placesPage({ places: rows, counts: { places, threads } }),
      });
      const user = userEvent.setup();
      mount(server, EDITABLE);
      const panel = await loadedPanel(user);

      const list = within(panel).getByRole("list", { name: "What it hears" });
      expect(rowsOf(list).at(-1)).toBe(
        `${rest}Mentions, direct messages, threads it follows`,
      );
      if (button === null) {
        expect(within(panel).getByText(line).tagName).toBe("P");
        expect(
          within(panel).queryByRole("button", { name: /channel/ }),
        ).toBeNull();
      } else {
        expect(
          within(panel).getByRole("button", { name: button }),
        ).not.toBeNull();
      }
    },
  );

  it("opens the receiver's chat and closes the bot's settings", async () => {
    const task = warmTask(BOT.taskId, [
      chatProjection(BOT.botChatId, { title: "Triage Bot", chatKind: "bot" }),
    ]);
    openBotSettings(BOT.taskId, BOT.botChatId, null, null);
    const user = userEvent.setup();
    mountInTask(slackServer([OPS]), EDITABLE, task);
    const panel = await loadedPanel(user);

    await user.click(within(panel).getByRole("button", { name: "Triage Bot" }));

    expect(useBotSettingsDialogStore.getState().target).toBeNull();
    expect(openTaskChat).toHaveBeenCalledWith(BOT.taskId, BOT.botChatId, null);
  });
});

describe("picking a level", () => {
  it.each([
    { row: ENG, name: "#eng", thread: null },
    { row: DEPLOY, name: "Deploy failed", thread: "T1" },
  ])(
    "saves $name against the row it read, and shows the level while held",
    async ({ row, name, thread }) => {
      const server = slackServer([row]);
      const gate = deferred();
      server.state.placeUpdateGate = gate.promise;
      const user = userEvent.setup();
      mount(server, EDITABLE);
      await loadedPanel(user);
      const reads = opsOf(server, "places.list").length;

      pick(name, "Mentions");

      expect(levelOf(name).textContent).toBe("Mentions");
      expect(levelOf(name).getAttribute("aria-disabled")).toBe("true");
      openCombobox(`What it hears in ${name}`);
      expect(screen.queryByRole("option")).toBeNull();
      // The list is read again after the save, so its answer is drawn.
      if (server.state.places === null) throw new Error("no places");
      server.state.places = {
        ...server.state.places,
        counts: { places: 6, threads: 0 },
      };
      await act(async () => {
        gate.resolve();
        await gate.promise;
      });

      await screen.findByRole("button", { name: "6 channels" });
      expect(opsOf(server, "places.list").length).toBeGreaterThan(reads);
      expect(levelOf(name).textContent).toBe("Mentions");
      expect(opsOf(server, "places.update")).toEqual([
        {
          op: "places.update",
          write: {
            ...BOT,
            provider: "slack",
            place: "C1",
            thread,
            level: "mentions",
            updatedAt: PLACE_STAMP,
          },
        },
      ]);
    },
  );

  it("sends one write for two quick picks", async () => {
    const server = slackServer([ENG]);
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await loadedPanel(user);

    openCombobox("What it hears in #eng");
    act(() => {
      chooseOption("Mentions");
      chooseOption("People’s replies");
    });
    await saveSettled("#eng");

    expect(
      opsOf(server, "places.update").map((request) => request.write.level),
    ).toEqual(["mentions"]);
  });

  it.each<{
    readonly failure: BotConnectorSettingsFailure;
    readonly message: string;
  }>([
    {
      failure: {
        kind: "place_refused",
        message: "Invite the bot to #eng first.",
      },
      message: "Invite the bot to #eng first.",
    },
    { failure: { kind: "unavailable" }, message: "Couldn’t save. Try again." },
  ])(
    "keeps the old level and says “$message” until a pick lands",
    async ({ failure, message }) => {
      const server = slackServer([ENG]);
      server.state.placeUpdateFailure = failure;
      const user = userEvent.setup();
      mount(server, EDITABLE);
      await loadedPanel(user);

      pick("#eng", "Mentions");

      expect((await screen.findByRole("alert")).textContent).toBe(message);
      expect(levelOf("#eng").textContent).toBe("Everything");
      server.state.placeUpdateFailure = null;
      pick("#eng", "Mentions");
      await saveSettled("#eng");
      expect(screen.queryByRole("alert")).toBeNull();
      expect(levelOf("#eng").textContent).toBe("Mentions");
    },
  );

  it.each<{
    readonly row: ConnectorPlaceRow;
    readonly level: ListeningLevel;
    readonly name: string;
    readonly choices: readonly string[];
  }>([
    {
      row: ENG,
      level: "everything",
      name: "#eng",
      choices: ["Everything", "Mentions"],
    },
    {
      row: ENG,
      level: "replies",
      name: "#eng",
      choices: ["Everything", "People’s replies", "Mentions"],
    },
    {
      row: DEPLOY,
      level: "replies",
      name: "Deploy failed",
      choices: ["Everything", "People’s replies"],
    },
  ])(
    "offers $name on $level what the service offers, and its own level",
    async ({ row, level, name, choices }) => {
      const server = createServer({
        channels: [DISABLED_SLACK],
        slackApp: CONNECTED,
        places: placesPage({
          places: row.thread === null ? [{ ...row, level }] : [],
          threads: row.thread === null ? [] : [{ ...row, level }],
          levels: {
            place: ["everything", "mentions"],
            thread: ["everything", "replies"],
          },
        }),
      });
      const user = userEvent.setup();
      mount(server, EDITABLE);
      await loadedPanel(user);

      openCombobox(`What it hears in ${name}`);

      expect(
        screen.getAllByRole("option").map((option) => option.textContent),
      ).toEqual(choices);
    },
  );

  it("shows the levels, unopenable, to someone who may not edit", async () => {
    const user = userEvent.setup();
    mount(slackServer([ENG]), { ...EDITABLE, canEdit: false });
    await loadedPanel(user);

    expect(levelOf("#eng").textContent).toBe("Everything");
    openCombobox("What it hears in #eng");

    expect(levelOf("#eng").hasAttribute("disabled")).toBe(true);
    expect(screen.queryByRole("option")).toBeNull();
  });
});

describe("every channel and thread", () => {
  const LAUNCH = placeRow({
    place: "C5",
    thread: "T2",
    name: "Launch plan",
    inPlace: "#marketing",
  });

  function allServer(): Server {
    const server = slackServer([ENG]);
    server.state.allPlaces = {
      root: placesPage({
        places: [ENG, RANDOM],
        threads: [DEPLOY],
        nextCursor: "page-2",
      }),
      "page-2": placesPage({ threads: [LAUNCH] }),
    };
    return server;
  }

  async function showAll(user: UserEvent): Promise<HTMLElement> {
    const panel = await loadedPanel(user);
    await user.click(
      within(panel).getByRole("button", { name: "5 channels, 12 threads" }),
    );
    await within(panel).findByRole("list", { name: "Channels" });
    return panel;
  }

  function names(panel: HTMLElement, group: string): readonly string[] {
    const list = within(panel).queryByRole("list", { name: group });
    if (list === null) return [];
    return within(list)
      .getAllByRole("combobox")
      .map((level) =>
        (level.getAttribute("aria-label") ?? "").replace(
          "What it hears in ",
          "",
        ),
      );
  }

  it("lists them by kind, and Back returns to the count", async () => {
    const user = userEvent.setup();
    mount(allServer(), EDITABLE);
    const panel = await showAll(user);

    expect(
      within(panel)
        .getAllByRole("heading", { level: 3 })
        .map((heading) => heading.textContent),
    ).toEqual(["Channels", "Threads"]);
    expect(names(panel, "Channels")).toEqual(["#eng", "#random"]);
    expect(names(panel, "Threads")).toEqual(["Deploy failed"]);
    // A place nobody set shows its name alone.
    expect(
      rowsOf(within(panel).getByRole("list", { name: "Channels" }))[1],
    ).toBe("#randomMentions");

    await user.click(within(panel).getByRole("button", { name: "Back" }));

    expect(document.activeElement).toBe(
      within(panel).getByRole("button", { name: "5 channels, 12 threads" }),
    );
  });

  it.each([
    { text: "RANDOM", channels: ["#random"], threads: [] },
    { text: "#eng", channels: ["#eng"], threads: ["Deploy failed"] },
    { text: "nothing like it", channels: [], threads: [] },
  ])(
    "searches names and where a thread is for $text",
    async ({ text, channels, threads }) => {
      const user = userEvent.setup();
      mount(allServer(), EDITABLE);
      const panel = await showAll(user);

      fireEvent.change(
        within(panel).getByRole("textbox", {
          name: "Search channels and threads",
        }),
        { target: { value: text } },
      );

      expect(names(panel, "Channels")).toEqual(channels);
      expect(names(panel, "Threads")).toEqual(threads);
      expect(within(panel).queryByText("No matches") !== null).toBe(
        channels.length + threads.length === 0,
      );
    },
  );

  it("loads older threads by their cursor until the last page", async () => {
    const server = allServer();
    const user = userEvent.setup();
    mount(server, EDITABLE);
    const panel = await showAll(user);

    await user.click(within(panel).getByRole("button", { name: "Show older" }));

    await within(panel).findByRole("combobox", {
      name: "What it hears in Launch plan",
    });
    expect(names(panel, "Threads")).toEqual(["Deploy failed", "Launch plan"]);
    expect(
      within(panel).queryByRole("button", { name: "Show older" }),
    ).toBeNull();
    expect(opsOf(server, "places.list").at(-1)?.query).toMatchObject({
      view: "all",
      cursor: "page-2",
    });
  });
});

describe("a read that fails", () => {
  it("says so, and Retry reads again", async () => {
    const server = slackServer([ENG]);
    server.state.placesFailure = { kind: "unavailable" };
    const user = userEvent.setup();
    mount(server, EDITABLE);
    const panel = await openPanel(user);
    expect((await within(panel).findByRole("alert")).textContent).toBe(
      "Couldn’t load what it hears.",
    );
    server.state.placesFailure = null;

    await user.click(within(panel).getByRole("button", { name: "Retry" }));

    await within(panel).findByRole("list", { name: "What it hears" });
    expect(within(panel).queryByRole("alert")).toBeNull();
  });
});

describe("on a phone", () => {
  it("is a sheet with Back before the title, and no Done", async () => {
    const matchMedia = window.matchMedia.bind(window);
    const spy = vi.spyOn(window, "matchMedia").mockImplementation((query) =>
      Object.defineProperty(matchMedia(query), "matches", {
        value: query === "(max-width: 590px)",
      }),
    );
    onTestFinished(() => {
      spy.mockRestore();
    });
    const server = slackServer([ENG]);
    server.state.allPlaces = { root: placesPage({ places: [ENG] }) };
    const user = userEvent.setup();
    mount(server, EDITABLE);
    const sheet = await loadedPanel(user);
    expect(sheet.getAttribute("data-slot")).toBe("sheet-content");

    await user.click(
      within(sheet).getByRole("button", { name: "5 channels, 12 threads" }),
    );

    const back = within(sheet).getByRole("button", { name: "Back" });
    const title = within(sheet).getByRole("heading", { name: PANEL });
    expect(
      back.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    expect(within(sheet).queryByRole("button", { name: "Done" })).toBeNull();
  });
});
