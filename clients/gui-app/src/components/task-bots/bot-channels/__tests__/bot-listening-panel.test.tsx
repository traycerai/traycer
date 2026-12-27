import { setupConnectorUser } from "@/__tests__/connector-user";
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
import { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { BotConnectorSettingsFailure } from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { ConnectorPlaceRow } from "@traycer/protocol/environment/connector-places";
import type { SlackAppState } from "@traycer/protocol/environment/connector-slack-app";
import type { CloudChatSummaryV14 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { ListeningLevel } from "@traycer/protocol/persistence/epic/outside-conversation";
import {
  chatProjection,
  coolAllEpics,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { warmTask } from "@/components/task-bots/__tests__/chat-mark-fixture";
import {
  BOT,
  DAN,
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
import type { UseCloudChatListArgs } from "@/hooks/chats/use-cloud-chat-queries";
import {
  openInBotsPane,
  openInSidePane,
} from "@/lib/bots-in-tasks/open-task-pane";
import * as select from "@/components/ui/select";
import { setupBotChannelsHooks } from "./bot-channels-support";

const shared = vi.hoisted(() => ({
  chats: new Array<CloudChatSummaryV14>(),
}));

vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatList: ({ taskId }: UseCloudChatListArgs) => ({
    data: taskId === BOT.taskId ? { chats: shared.chats } : undefined,
  }),
}));

vi.mock("@/lib/bots-in-tasks/open-task-pane", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/bots-in-tasks/open-task-pane")
  >()),
  openInBotsPane: vi.fn(),
  openInSidePane: vi.fn(),
}));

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
  vi.mocked(openInBotsPane).mockClear();
  vi.mocked(openInSidePane).mockClear();
  shared.chats = [];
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

/** A chat only the task's shared list has, as the one who gets #qa. */
function sharedChat(
  chatKind: "bot" | "thread" | "agent",
  ownerUserId: string,
): CloudChatSummaryV14 {
  return {
    identity: { taskId: BOT.taskId, chatId: "gone-chat", ownerUserId },
    ownerHostId: "team-host",
    createdAt: 100,
    visibility: "task",
    title: "Issue triage",
    isTitleEditedByUser: false,
    parentChatId: BOT.botChatId,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 200,
    headSha256: null,
    publishedAt: null,
    throughRecordSeq: null,
    isOwnedByViewer: false,
    chatKind,
  };
}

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
  return screen.queryByRole("button", { name: "Slack settings" });
}

async function openPanel(user: UserEvent): Promise<HTMLElement> {
  await sectionLoaded();
  await user.click(
    await screen.findByRole("button", { name: "Slack settings" }),
  );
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

/** For the rest of the test, the window is a phone's width. */
function onPhone(): void {
  const matchMedia = window.matchMedia.bind(window);
  const spy = vi.spyOn(window, "matchMedia").mockImplementation((query) =>
    Object.defineProperty(matchMedia(query), "matches", {
      value: query === "(max-width: 590px)",
    }),
  );
  onTestFinished(() => {
    spy.mockRestore();
  });
}

describe("the Slack row", () => {
  it("opens and closes what the bot hears", async () => {
    const user = setupConnectorUser();
    mount(slackServer([ENG]), EDITABLE);
    await openPanel(user);

    await user.click(screen.getByRole("button", { name: "Slack settings" }));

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
    await screen.findByRole("button", { name: "Add to Slack" });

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
    const user = setupConnectorUser();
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

  it("names a set channel after its team", async () => {
    const alerts = placeRow({
      place: "T1:alerts",
      name: "Alerts",
      group: "Engineering",
      level: "everything",
    });
    const user = setupConnectorUser();
    mount(slackServer([alerts]), EDITABLE);
    const panel = await loadedPanel(user);

    const list = within(panel).getByRole("list", { name: "What it hears" });
    expect(rowsOf(list)[0]).toMatch(/^Engineering › Alerts/);
    expect(levelOf("Engineering › Alerts")).not.toBeNull();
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
      const user = setupConnectorUser();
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
    const user = setupConnectorUser();
    mountInTask(slackServer([OPS]), EDITABLE, task);
    const panel = await loadedPanel(user);

    await user.click(within(panel).getByRole("button", { name: "Triage Bot" }));

    expect(useBotSettingsDialogStore.getState().target).toBeNull();
    expect(openTaskChat).toHaveBeenCalledWith(BOT.taskId, BOT.botChatId, null);
  });

  it.each([
    { chatKind: "agent", name: "Issue triage", open: openInSidePane },
    { chatKind: "thread", name: "A Traycer thread", open: openInSidePane },
    { chatKind: "bot", name: "Issue triage", open: openInBotsPane },
  ] as const)(
    "names and opens a receiver of kind $chatKind that the viewer didn't start",
    async ({ chatKind, name, open }) => {
      shared.chats = [sharedChat(chatKind, BOT.botOwnerKey)];
      const task = warmTask(BOT.taskId, [
        chatProjection(BOT.botChatId, { title: "Triage Bot", chatKind: "bot" }),
      ]);
      openBotSettings(BOT.taskId, BOT.botChatId, null, null);
      const user = setupConnectorUser();
      mountInTask(slackServer([QA]), EDITABLE, task);
      const panel = await loadedPanel(user);

      await user.click(within(panel).getByRole("button", { name }));

      expect(useBotSettingsDialogStore.getState().target).toBeNull();
      expect(open).toHaveBeenCalledExactlyOnceWith(
        BOT.taskId,
        expect.objectContaining({ chatId: "gone-chat", name: "Issue triage" }),
      );
    },
  );

  it("doesn't take another owner's chat with the same id for the receiver", async () => {
    shared.chats = [sharedChat("agent", "owner-2")];
    const task = warmTask(BOT.taskId, [
      chatProjection(BOT.botChatId, { title: "Triage Bot", chatKind: "bot" }),
    ]);
    const user = setupConnectorUser();
    mountInTask(slackServer([QA]), EDITABLE, task);
    const panel = await loadedPanel(user);

    expect(
      rowsOf(within(panel).getByRole("list", { name: "What it hears" }))[0],
    ).toContain("#qaAnother chat · 1 post in 24 h");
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
      const user = setupConnectorUser();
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

  it("saves nothing for a letter typed on the closed list", async () => {
    const server = slackServer([ENG]);
    const user = setupConnectorUser();
    mount(server, EDITABLE);
    await loadedPanel(user);
    const shown = levelOf("#eng").textContent;

    levelOf("#eng").focus();
    await user.keyboard("m");

    expect(levelOf("#eng").textContent).toBe(shown);
    expect(opsOf(server, "places.update")).toEqual([]);
  });

  it("sends one write for two quick picks", async () => {
    const server = slackServer([ENG]);
    const user = setupConnectorUser();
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
      const user = setupConnectorUser();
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
      const user = setupConnectorUser();
      mount(server, EDITABLE);
      await loadedPanel(user);

      openCombobox(`What it hears in ${name}`);

      expect(
        screen.getAllByRole("option").map((option) => option.textContent),
      ).toEqual(choices);
    },
  );

  it.each([
    {
      name: "#eng",
      row: placeRow({ place: "C1", name: "#eng", level: "mentions" }),
      off: true,
    },
    {
      name: "Deploy failed",
      row: placeRow({
        place: "C1",
        thread: "T1",
        name: "Deploy failed",
        inPlace: "#eng",
        level: "mentions",
      }),
      off: false,
    },
    {
      name: "Ari",
      row: placeRow({
        place: "D1",
        name: "Ari",
        kind: "direct",
        level: "mentions",
      }),
      off: false,
    },
  ])(
    "offers Off only for a listed channel, not $name",
    async ({ name, row, off }) => {
      const server = createServer({
        channels: [DISABLED_SLACK],
        slackApp: CONNECTED,
        places: placesPage({
          places: row.thread === null ? [row] : [],
          threads: row.thread === null ? [] : [row],
          levels: {
            place: ["everything", "mentions", "off"],
            thread: ["everything", "mentions", "off"],
          },
        }),
      });
      const user = setupConnectorUser();
      mount(server, EDITABLE);
      await loadedPanel(user);

      openCombobox(`What it hears in ${name}`);

      const options = screen
        .getAllByRole("option")
        .map((option) => option.textContent);
      expect(options.includes("Off")).toBe(off);
      expect(opsOf(server, "places.update")).toEqual([]);
    },
  );

  it("saves Off for a channel and restores its prior level after a refused save", async () => {
    const row = placeRow({ place: "C1", name: "#eng", level: "everything" });
    const server = createServer({
      channels: [DISABLED_SLACK],
      slackApp: CONNECTED,
      places: placesPage({
        places: [row],
        levels: {
          place: ["everything", "mentions", "off"],
          thread: ["everything", "mentions"],
        },
      }),
    });
    const user = setupConnectorUser();
    const { queryClient } = mount(server, EDITABLE);
    await loadedPanel(user);

    pick("#eng", "Off");
    await saveSettled("#eng");
    expect(levelOf("#eng").textContent).toBe("Off");
    expect(opsOf(server, "places.update").at(-1)?.write.level).toBe("off");
    await act(async () => {
      await queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("places"),
      });
    });
    await waitFor(() => expect(levelOf("#eng").textContent).toBe("Off"));

    server.state.placeUpdateFailure = {
      kind: "place_refused",
      message: "Invite the bot to #eng first.",
    };
    pick("#eng", "Mentions");

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Invite the bot to #eng first.",
    );
    expect(levelOf("#eng").textContent).toBe("Off");
    expect(opsOf(server, "places.update").at(-1)?.write.level).toBe("mentions");
    server.state.placeUpdateFailure = null;
    pick("#eng", "Mentions");
    await saveSettled("#eng");
    expect(levelOf("#eng").textContent).toBe("Mentions");
  });

  it("closes an open list of levels once the window takes every control", async () => {
    const server = slackServer([ENG]);
    const user = setupConnectorUser();
    const view = mount(server, EDITABLE);
    await loadedPanel(user);
    openCombobox("What it hears in #eng");
    expect(screen.queryAllByRole("option")).not.toEqual([]);

    view.rerender({ ...EDITABLE, saving: true }, server);
    expect(screen.queryByRole("option")).toBeNull();
    view.rerender(EDITABLE, server);

    expect(screen.queryByRole("option")).toBeNull();
  });

  it("shows the levels, unopenable, to someone who may not edit", async () => {
    const user = setupConnectorUser();
    mount(slackServer([ENG]), { ...EDITABLE, canEdit: false });
    await loadedPanel(user);

    expect(levelOf("#eng").textContent).toBe("Everything");
    openCombobox("What it hears in #eng");

    expect(levelOf("#eng").hasAttribute("disabled")).toBe(true);
    expect(screen.queryByRole("option")).toBeNull();
  });

  it("shows the levels, unopenable, to an owner the server keeps from them", async () => {
    const server = slackServer([ENG]);
    const refused = placesPage({
      ...server.state.places,
      canEdit: false,
    });
    server.state.places = refused;
    server.state.allPlaces = { root: refused };
    const user = setupConnectorUser();
    mount(server, EDITABLE);
    const panel = await loadedPanel(user);

    expect(levelOf("#eng").textContent).toBe("Everything");
    expect(levelOf("#eng").hasAttribute("disabled")).toBe(true);

    await user.click(
      within(panel).getByRole("button", { name: "5 channels, 12 threads" }),
    );
    await within(panel).findByRole("list", { name: "Channels" });
    expect(levelOf("#eng").hasAttribute("disabled")).toBe(true);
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
    const user = setupConnectorUser();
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
  ])(
    "searches names and where a thread is for $text",
    async ({ text, channels, threads }) => {
      const user = setupConnectorUser();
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
    },
  );

  it("calls a place with no name by its kind, and finds it by that", async () => {
    const unnamed = (
      [
        ["C6", "public"],
        ["C7", "private"],
        ["C8", "group"],
        ["C9", "direct"],
      ] as const
    ).map(([place, kind]) => placeRow({ place, kind, name: "" }));
    const thread = placeRow({
      place: "C7",
      thread: "T9",
      kind: "private",
      name: "",
      inPlace: "",
    });
    const server = slackServer([ENG]);
    server.state.allPlaces = {
      root: placesPage({ places: unnamed, threads: [thread, DEPLOY] }),
    };
    const user = setupConnectorUser();
    mount(server, EDITABLE);
    const panel = await showAll(user);

    expect(names(panel, "Channels")).toEqual([
      "a channel",
      "a private channel",
      "a group message",
      "a direct message",
    ]);
    expect(
      rowsOf(within(panel).getByRole("list", { name: "Channels" })),
    ).toEqual([
      "A channelMentions",
      "A private channelMentions",
      "A group messageMentions",
      "A direct messageMentions",
    ]);

    fireEvent.change(
      within(panel).getByRole("textbox", {
        name: "Search channels and threads",
      }),
      { target: { value: "private channel" } },
    );

    expect(names(panel, "Channels")).toEqual(["a private channel"]);
    expect(names(panel, "Threads")).toEqual(["a thread"]);
    expect(
      rowsOf(within(panel).getByRole("list", { name: "Threads" })),
    ).toEqual(["A threadAnother chat · in a private channelMentions"]);
  });

  function inTeam(
    group: string | null,
    place: string,
    name: string,
  ): ConnectorPlaceRow {
    return placeRow({ place, name, group });
  }

  /** The list of everything, over `places` and one thread. */
  async function showPlaces(
    user: UserEvent,
    places: readonly ConnectorPlaceRow[],
  ): Promise<HTMLElement> {
    const server = slackServer([ENG]);
    server.state.allPlaces = {
      root: placesPage({ places: [...places], threads: [DEPLOY] }),
    };
    mount(server, EDITABLE);
    const panel = await loadedPanel(user);
    await user.click(
      within(panel).getByRole("button", { name: "5 channels, 12 threads" }),
    );
    await within(panel).findByRole("textbox", {
      name: "Search channels and threads",
    });
    await within(panel).findAllByRole("heading", { level: 3 });
    return panel;
  }

  const TEAM_PLACES = [
    inTeam("Marketing", "M:launches", "Launches"),
    inTeam("Engineering", "E:general", "General"),
    inTeam("Marketing", "M:general", "General"),
    inTeam(null, "C4", "#random"),
    inTeam("Engineering", "E:alerts", "Alerts"),
  ];

  function headings(panel: HTMLElement): readonly string[] {
    return within(panel)
      .queryAllByRole("heading", { level: 3 })
      .map((heading) => heading.textContent);
  }

  it("prepares choices only for the channel the viewer reaches", async () => {
    const items = vi.spyOn(select, "SelectItem");
    onTestFinished(() => {
      items.mockRestore();
    });
    const user = setupConnectorUser();
    await showPlaces(user, TEAM_PLACES);
    const trigger = levelOf("#random");
    expect(trigger.textContent).toBe("Mentions");
    expect(
      items.mock.calls.filter(([props]) => props.value === "mentions"),
    ).toHaveLength(0);
    await user.hover(trigger);
    expect(
      items.mock.calls.filter(([props]) => props.value === "mentions"),
    ).toHaveLength(1);
    await user.click(trigger);
    expect(document.activeElement).toBe(
      screen.getByRole("option", { name: "Mentions" }),
    );
  });

  it("lists a team's channels under its name, the teams by name", async () => {
    const user = setupConnectorUser();
    const panel = await showPlaces(user, TEAM_PLACES);

    expect(headings(panel)).toEqual([
      "Engineering",
      "Marketing",
      "Channels",
      "Threads",
    ]);
    expect(names(panel, "Engineering")).toEqual([
      "Engineering › General",
      "Engineering › Alerts",
    ]);
    expect(names(panel, "Marketing")).toEqual([
      "Marketing › Launches",
      "Marketing › General",
    ]);
    expect(names(panel, "Channels")).toEqual(["#random"]);
    expect(names(panel, "Threads")).toEqual(["Deploy failed"]);
    // Under its team's heading a row is the channel's name alone.
    expect(
      rowsOf(within(panel).getByRole("list", { name: "Engineering" })),
    ).toEqual(["GeneralMentions", "AlertsMentions"]);
  });

  it("keeps a team called Threads apart from the threads", async () => {
    const user = setupConnectorUser();
    const panel = await showPlaces(user, [
      inTeam("Threads", "T:general", "General"),
    ]);

    expect(headings(panel)).toEqual(["Threads", "Threads"]);
    expect(
      within(panel)
        .getAllByRole("list", { name: "Threads" })
        .map((list) =>
          within(list)
            .getAllByRole("combobox")
            .map((level) => level.getAttribute("aria-label")),
        ),
    ).toEqual([
      ["What it hears in Threads › General"],
      ["What it hears in Deploy failed"],
    ]);
  });

  it.each([
    {
      text: "marketing",
      shown: ["Marketing"],
      channels: ["Marketing › Launches", "Marketing › General"],
    },
    {
      text: "alerts",
      shown: ["Engineering"],
      channels: ["Engineering › Alerts"],
    },
  ])(
    "searches a team's name and a channel's for $text",
    async ({ text, shown, channels }) => {
      const user = setupConnectorUser();
      const panel = await showPlaces(user, TEAM_PLACES);

      fireEvent.change(
        within(panel).getByRole("textbox", {
          name: "Search channels and threads",
        }),
        { target: { value: text } },
      );

      expect(headings(panel)).toEqual(shown);
      expect(names(panel, shown[0])).toEqual(channels);
    },
  );

  async function showOlder(user: UserEvent, panel: HTMLElement): Promise<void> {
    await user.click(within(panel).getByRole("button", { name: "Show older" }));
  }

  function launchPlan(panel: HTMLElement): Promise<HTMLElement> {
    return within(panel).findByRole("combobox", {
      name: "What it hears in Launch plan",
    });
  }

  it("loads older threads by their cursor until the last page", async () => {
    const server = allServer();
    const user = setupConnectorUser();
    mount(server, EDITABLE);
    const panel = await showAll(user);

    await showOlder(user, panel);

    await launchPlan(panel);
    expect(names(panel, "Threads")).toEqual(["Deploy failed", "Launch plan"]);
    expect(
      within(panel).queryByRole("button", { name: "Show older" }),
    ).toBeNull();
    expect(opsOf(server, "places.list").at(-1)?.query).toMatchObject({
      view: "all",
      cursor: "page-2",
    });
  });

  it("keeps what it has when older threads fail to load, until a press works", async () => {
    const server = allServer();
    const user = setupConnectorUser();
    mount(server, EDITABLE);
    const panel = await showAll(user);
    server.state.placesFailure = { kind: "unavailable" };

    await showOlder(user, panel);

    expect((await within(panel).findByRole("alert")).textContent).toBe(
      "Couldn’t load older threads.",
    );
    expect(names(panel, "Channels")).toEqual(["#eng", "#random"]);
    expect(names(panel, "Threads")).toEqual(["Deploy failed"]);
    server.state.placesFailure = null;

    await showOlder(user, panel);

    await launchPlan(panel);
    expect(names(panel, "Threads")).toEqual(["Deploy failed", "Launch plan"]);
    expect(within(panel).queryByRole("alert")).toBeNull();
  });

  it("says No matches only once there is no older page to load", async () => {
    const user = setupConnectorUser();
    mount(allServer(), EDITABLE);
    const panel = await showAll(user);

    fireEvent.change(
      within(panel).getByRole("textbox", {
        name: "Search channels and threads",
      }),
      { target: { value: "nothing like it" } },
    );

    expect(names(panel, "Channels")).toEqual([]);
    expect(names(panel, "Threads")).toEqual([]);
    expect(within(panel).queryByText("No matches")).toBeNull();

    await showOlder(user, panel);

    expect(await within(panel).findByText("No matches")).not.toBeNull();
  });

  it("lists a thread that is on two pages once, as first read", async () => {
    const server = allServer();
    server.state.allPlaces = {
      ...server.state.allPlaces,
      "page-2": placesPage({
        threads: [
          { ...DEPLOY, name: "Deploy failed again", level: "everything" },
          LAUNCH,
        ],
      }),
    };
    const user = setupConnectorUser();
    mount(server, EDITABLE);
    const panel = await showAll(user);

    await showOlder(user, panel);

    await launchPlan(panel);
    expect(names(panel, "Threads")).toEqual(["Deploy failed", "Launch plan"]);
    expect(levelOf("Deploy failed").textContent).toBe("People’s replies");
  });
});

describe("a read that fails", () => {
  it("says so, and Retry reads again", async () => {
    const server = slackServer([ENG]);
    server.state.placesFailure = { kind: "unavailable" };
    const user = setupConnectorUser();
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

describe("who can message", () => {
  function peopleServer(places: readonly ConnectorPlaceRow[]): Server {
    const server = slackServer(places);
    server.state.people = [DAN];
    return server;
  }

  function choices(panel: HTMLElement): HTMLElement | null {
    return within(panel).queryByRole("combobox", { name: "Who can message" });
  }

  function removeDan(panel: HTMLElement): HTMLElement | null {
    return within(panel).queryByRole("button", { name: "Remove Dan Kim" });
  }

  it.each([
    { where: "in channels", phone: false, places: [ENG], channels: 5 },
    { where: "in no channels", phone: false, places: [], channels: 0 },
    { where: "on a phone", phone: true, places: [ENG], channels: 5 },
  ])("is above what it hears, $where", async ({ phone, places, channels }) => {
    if (phone) onPhone();
    const server = peopleServer(places);
    server.state.places = placesPage({
      places,
      counts: { places: channels, threads: 0 },
    });
    const user = setupConnectorUser();
    mount(server, EDITABLE);
    const panel = await loadedPanel(user);

    const group = await within(panel).findByRole("combobox", {
      name: "Who can message",
    });

    expect(
      group.compareDocumentPosition(
        within(panel).getByRole("list", { name: "What it hears" }),
      ) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
  });

  it("saves a pick for Slack and lists who was answered about", async () => {
    const server = peopleServer([ENG]);
    const user = setupConnectorUser();
    mount(server, EDITABLE);
    const panel = await loadedPanel(user);
    const people = await within(panel).findByRole("region", {
      name: "People you answered about",
    });
    expect(within(people).getAllByRole("listitem")).toHaveLength(1);

    await user.click(
      await within(panel).findByRole("combobox", { name: "Who can message" }),
    );
    await user.click(
      await screen.findByRole("option", {
        name: "Only people you said yes to",
      }),
    );

    await waitFor(() => {
      expect(choices(panel)?.getAttribute("aria-busy")).toBe("false");
    });
    expect(
      opsOf(server, "service-audience.update").map((request) => request.write),
    ).toEqual([
      expect.objectContaining({
        ...BOT,
        provider: "slack",
        audience: "approved",
      }),
    ]);
  });

  it("holds the choice and each Remove once the window takes every control", async () => {
    const server = peopleServer([ENG]);
    const user = setupConnectorUser();
    const view = mount(server, EDITABLE);
    const panel = await loadedPanel(user);
    const remove = await within(panel).findByRole<HTMLButtonElement>("button", {
      name: "Remove Dan Kim",
    });
    const who = await within(panel).findByRole("combobox", {
      name: "Who can message",
    });
    expect(remove.disabled).toBe(false);
    openCombobox("Who can message");
    expect(screen.queryAllByRole("option")).not.toEqual([]);

    view.rerender({ ...EDITABLE, saving: true }, server);

    expect(screen.queryByRole("option")).toBeNull();
    expect(who.hasAttribute("disabled")).toBe(true);
    expect(remove.disabled).toBe(true);

    view.rerender(EDITABLE, server);

    expect(screen.queryByRole("option")).toBeNull();
  });

  it("leaves with the first view and comes back with it", async () => {
    const server = peopleServer([ENG]);
    server.state.allPlaces = { root: placesPage({ places: [ENG] }) };
    const user = setupConnectorUser();
    mount(server, EDITABLE);
    const panel = await loadedPanel(user);
    await within(panel).findByRole("button", { name: "Remove Dan Kim" });

    await user.click(
      within(panel).getByRole("button", { name: "5 channels, 12 threads" }),
    );
    await within(panel).findByRole("list", { name: "Channels" });

    expect(choices(panel)).toBeNull();
    expect(removeDan(panel)).toBeNull();

    await user.click(within(panel).getByRole("button", { name: "Back" }));

    expect(choices(panel)).not.toBeNull();
    expect(removeDan(panel)).not.toBeNull();
  });
});

describe("on a phone", () => {
  it("is a sheet with Back before the title, and no Done", async () => {
    onPhone();
    const server = slackServer([ENG]);
    server.state.allPlaces = { root: placesPage({ places: [ENG] }) };
    const user = setupConnectorUser();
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
