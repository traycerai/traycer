import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { toast } from "sonner";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { TelegramChannelResponse } from "@traycer/protocol/environment/connector-telegram";
import {
  chatProjection,
  coolAllEpics,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { warmTask } from "@/components/task-bots/__tests__/chat-mark-fixture";
import {
  BOT,
  EDITABLE,
  TELEGRAM_CONNECTION_ID,
  TELEGRAM_INSTALL_KEY,
  TELEGRAM_OPEN_LINK,
  createServer,
  mountInTask,
  opsOf,
  signIn,
  signOut,
  telegramConnected,
  telegramRead,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  PLACE_STAMP,
  placeRow,
  placesPage,
} from "@/components/task-bots/bot-channels/__tests__/bot-places-fixtures";
import {
  chooseOption,
  openCombobox,
} from "@/components/task-bots/bot-triggers/__tests__/bot-triggers-test-support";
import {
  PERSON_LINK,
  personLinkCloud,
  resetPersonLinkCloud,
} from "./person-link-cloud-mock";
import {
  DESKTOP_EDITOR,
  answerWith,
  mountTelegram,
  type TelegramMounted,
  type TelegramOptions,
} from "@/components/task-bots/bot-channels/__tests__/telegram-test-mount";

vi.mock(
  "@/hooks/environment/use-environment-cloud",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/environment/use-environment-cloud")
    >()),
    useEnvironmentCloud: (await import("./person-link-cloud-mock"))
      .useEnvironmentCloud,
  }),
);

const SCAN = "Or scan with your phone";
const DESKTOP_WIDTH = window.innerWidth;

function setWidth(width: number): void {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: width,
  });
}

beforeEach(() => {
  resetPersonLinkCloud();
  signIn("user-1");
});

afterEach(() => {
  cleanup();
  signOut();
  setWidth(DESKTOP_WIDTH);
  vi.restoreAllMocks();
});

const CONNECTED = telegramRead(telegramConnected({}));
const OFF = telegramRead(telegramConnected({ enabled: false }));
const CANNOT_READ: TelegramChannelResponse = {
  ...CONNECTED,
  notices: [{ kind: "cannot_read_groups" }],
};

function rejoin(count: number): TelegramChannelResponse {
  return { ...CONNECTED, notices: [{ kind: "rejoin_groups", count }] };
}

interface Connected extends TelegramMounted {
  readonly server: Server;
  readonly user: UserEvent;
}

function mountConnected(
  telegram: TelegramChannelResponse,
  options: Partial<TelegramOptions>,
): Connected {
  const server = createServer({ telegram, places: placesPage({}) });
  const user = userEvent.setup();
  const view = mountTelegram(server, { ...DESKTOP_EDITOR, ...options });
  return { server, user, ...view };
}

/** The row, once it is drawn and whether Telegram is here is known. */
async function drawn(view: Connected): Promise<void> {
  await screen.findByRole("status");
  await waitFor(() => expect(view.queryClient.isFetching()).toBe(0));
}

function named(elements: readonly HTMLElement[]): string[] {
  return elements.map((element) =>
    (element.getAttribute("aria-label") ?? element.textContent).trim(),
  );
}

/** Every control of the row, as drawn. */
function controls(): string[] {
  return named(Array.from(document.body.querySelectorAll("button")));
}

async function openMore(user: UserEvent) {
  await user.click(screen.getByRole("button", { name: "More for Telegram" }));
}

async function menuItems(user: UserEvent): Promise<string[]> {
  await openMore(user);
  return named(screen.getAllByRole("menuitem"));
}

describe("a connected bot's row", () => {
  it("draws the handle, the way in, the switch and the rest in order", async () => {
    const view = mountConnected(CONNECTED, {});
    await drawn(view);

    expect(screen.getByRole("status").textContent).toBe("@triage_bot");
    expect(controls()).toEqual([
      "Telegram settings",
      "Open in Telegram",
      "Telegram",
      "More for Telegram",
    ]);
    expect(await menuItems(view.user)).toEqual([
      "Copy @triage_bot",
      "Copy bot link",
      "Add to a group",
      "Remove",
    ]);
  });

  it("shows Telegram's saved name without changing its username actions", async () => {
    const server = createServer({
      telegram: CONNECTED,
      places: placesPage({}),
    });
    server.state.serviceNameByInstall[`telegram:${TELEGRAM_INSTALL_KEY}`] = {
      name: "Alert helper",
      followsDisplayName: false,
      version: "telegram-name-v1",
      workspaceLabel: "",
      maxLength: 64,
      username: "triage_bot",
    };
    const user = userEvent.setup();
    const view = {
      server,
      user,
      ...mountTelegram(server, { ...DESKTOP_EDITOR }),
    };
    await drawn(view);

    expect(screen.getByRole("status").textContent).toBe(
      "Alert helper · @triage_bot",
    );
    await openMore(user);
    expect(named(screen.getAllByRole("menuitem"))).toEqual([
      "Copy @triage_bot",
      "Copy bot link",
      "Add to a group",
      "Change name",
      "Remove",
    ]);
    await user.click(screen.getByRole("menuitem", { name: "Change name" }));

    const field = await screen.findByRole("textbox", {
      name: "Name in Telegram",
    });
    expect(field).toHaveProperty("value", "Alert helper");
    expect(field.getAttribute("aria-label")).toBe("Name in Telegram");
  });

  it("keeps Telegram's username actions when the service-name read is refused", async () => {
    const server = createServer({
      telegram: CONNECTED,
      places: placesPage({}),
      serviceNameByInstall: {
        [`telegram:${TELEGRAM_INSTALL_KEY}`]: {
          name: "Alert helper",
          followsDisplayName: false,
          version: "telegram-name-v1",
          workspaceLabel: "",
          maxLength: 64,
          username: "triage_bot",
          refusal: "INVALID",
        },
      },
    });
    const user = userEvent.setup();
    const view = {
      server,
      user,
      ...mountTelegram(server, { ...DESKTOP_EDITOR }),
    };
    await drawn(view);

    expect(screen.getByRole("status").textContent).toBe(
      "Alert helper · @triage_bot",
    );
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Telegram doesn't allow this name.",
    );
    await openMore(user);
    expect(named(screen.getAllByRole("menuitem"))).toEqual([
      "Copy @triage_bot",
      "Copy bot link",
      "Add to a group",
      "Change name",
      "Remove",
    ]);
  });

  it("moves Open in Telegram into the actions on a narrow screen", async () => {
    setWidth(390);
    const view = mountConnected(CONNECTED, {});
    await drawn(view);

    expect(
      screen.queryByRole("button", { name: "Open in Telegram" }),
    ).toBeNull();
    await openMore(view.user);

    const sheet = screen.getByRole("dialog");
    const actions = [
      "Open in Telegram",
      "Copy @triage_bot",
      "Copy bot link",
      "Add to a group",
      "Remove",
    ];
    expect(
      named(within(sheet).getAllByRole("button")).filter((name) =>
        actions.includes(name),
      ),
    ).toEqual(actions);
  });

  it("keeps only the switch and Remove once switched off", async () => {
    const view = mountConnected(OFF, {});
    await drawn(view);

    expect(controls()).toEqual(["Telegram", "More for Telegram"]);
    expect(await menuItems(view.user)).toEqual([
      "Copy @triage_bot",
      "Copy bot link",
      "Remove",
    ]);
  });

  it("shows only the handle and Open in Telegram without edit access", async () => {
    const view = mountConnected(
      { ...CONNECTED, canEdit: false },
      {
        canEdit: false,
      },
    );
    await drawn(view);

    expect(screen.getByRole("status").textContent).toBe("@triage_bot");
    expect(controls()).toEqual(["Open in Telegram"]);
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it.each([
    [
      "on",
      CONNECTED,
      ["Telegram", "More for Telegram"],
      ["Copy @triage_bot", "Copy bot link", "Remove"],
    ],
    [
      "off",
      OFF,
      ["More for Telegram"],
      ["Copy @triage_bot", "Copy bot link", "Remove"],
    ],
  ])(
    "offers only stopping it when it is %s and the computer is gone",
    async (_name, telegram, row, items) => {
      const view = mountConnected(telegram, { removalsOnly: true });
      await drawn(view);

      expect(controls()).toEqual(row);
      expect(await menuItems(view.user)).toEqual(items);
    },
  );
});

describe("listening in Telegram", () => {
  const PANEL = "Telegram";
  const HEARS = "What it hears";
  const LAUNCH = placeRow({ place: "-100", name: "Launch", kind: "private" });
  const DEPLOY = placeRow({
    place: "-100",
    thread: "7",
    name: "Deploys",
    inPlace: "Launch",
    level: "replies",
  });

  function openedPanel(): HTMLElement | null {
    return screen.queryByRole("dialog", { name: PANEL });
  }

  async function openListening(view: Connected): Promise<HTMLElement> {
    await drawn(view);
    await view.user.click(
      screen.getByRole("button", { name: "Telegram settings" }),
    );
    const panel = await screen.findByRole("dialog", { name: PANEL });
    await waitFor(() => expect(view.queryClient.isFetching()).toBe(0));
    return panel;
  }

  it("opens from the name with the places, who can message and whom the team answered about", async () => {
    const view = mountConnected(CONNECTED, {});
    view.server.state.places = placesPage({
      places: [LAUNCH],
      threads: [DEPLOY],
    });
    view.server.state.people = [
      {
        person: "p1",
        displayName: "Dana Reyes",
        username: null,
        answer: "yes",
        answeredAt: null,
        version: "1",
      },
    ];

    const panel = await openListening(view);

    const picks = within(panel)
      .getAllByRole("combobox")
      .map((pick) => [pick.getAttribute("aria-label"), pick.textContent]);
    expect(picks).toEqual([
      ["What it hears in Launch", "Mentions only"],
      ["What it hears in Launch › Deploys", "Every reply"],
      ["Who can message", "Anyone, the bot decides"],
    ]);
    const places = within(panel).getByRole("list", { name: HEARS });
    expect(within(places).getAllByRole("listitem").at(-1)?.textContent).toBe(
      "Everywhere elseTriage Bot · Mentions, direct messages, replies",
    );
    expect(
      places.compareDocumentPosition(
        within(panel).getByText("Who can message"),
      ) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    expect(within(panel).getByText("Dana Reyes")).not.toBeNull();
  });

  it("says what it hears, and that the bot gets it, where nobody set anything", async () => {
    const view = mountConnected(CONNECTED, {});

    const panel = await openListening(view);

    expect(
      within(within(panel).getByRole("list", { name: HEARS }))
        .getAllByRole("listitem")
        .map((row) => row.textContent),
    ).toEqual(["Mentions, direct messages, repliesTriage Bot"]);
    expect(within(panel).queryByText("In no channels yet")).toBeNull();
  });

  it.each([
    { name: "Exports", title: "Support › Exports" },
    { name: "", title: "Support" },
  ])(
    "titles a topic's row $title, and doesn't say its group again",
    async ({ name, title }) => {
      const view = mountConnected(CONNECTED, {});
      view.server.state.places = placesPage({
        threads: [{ ...DEPLOY, name, inPlace: "Support" }],
      });

      const panel = await openListening(view);

      const [row] = within(
        within(panel).getByRole("list", { name: HEARS }),
      ).getAllByRole("listitem");
      expect(row.textContent).toBe(`${title}Another chatEvery reply`);
      expect(
        within(row).getByRole("combobox", {
          name: `What it hears in ${title}`,
        }),
      ).not.toBeNull();
    },
  );

  it("finds a topic by its group and its name together", async () => {
    const view = mountConnected(CONNECTED, {});
    const topic = { ...DEPLOY, inPlace: "Support" };
    view.server.state.places = placesPage({
      counts: { places: 1, threads: 2 },
    });
    view.server.state.allPlaces = {
      root: placesPage({
        places: [placeRow({ place: "-100", name: "Support", kind: "group" })],
        threads: [
          { ...topic, name: "Exports" },
          { ...topic, thread: "8", name: "Imports" },
        ],
      }),
    };
    const panel = await openListening(view);
    await view.user.click(
      await within(panel).findByRole("button", { name: /Support/ }),
    );

    fireEvent.change(
      await within(panel).findByRole("textbox", { name: "Search groups" }),
      { target: { value: "support › exp" } },
    );

    expect(
      within(panel)
        .getAllByRole("combobox")
        .map((level) => level.getAttribute("aria-label")),
    ).toEqual(["What it hears in Support › Exports"]);
  });

  /** Groups the bot is in, whose names come with the full list. */
  function inGroups(
    view: Connected,
    names: readonly string[],
    count: number,
  ): void {
    view.server.state.places = placesPage({
      counts: { places: count, threads: 0 },
    });
    view.server.state.allPlaces = {
      root: placesPage({
        places: names.map((name) =>
          placeRow({ place: name, name, kind: "group" }),
        ),
      }),
    };
  }

  it.each([
    [["Launch team"], 1, "In Launch team"],
    [["Launch team", "Support"], 2, "In Launch team and Support"],
    [
      ["Launch team", "Support", "Ops"],
      3,
      "In Launch team, Support and 1 more",
    ],
    [
      ["Launch team", "Support", "Ops"],
      60,
      "In Launch team, Support and 58 more",
    ],
  ])("names the groups %j of the %i it is in", async (names, count, words) => {
    const view = mountConnected(CONNECTED, {});
    inGroups(view, names, count);

    const panel = await openListening(view);

    expect(within(panel).getByRole("button", { name: words })).not.toBeNull();
  });

  it("counts the groups until their names are read, and lists them all on a press", async () => {
    const gate = Promise.withResolvers<void>();
    const view = mountConnected(CONNECTED, {});
    inGroups(view, ["Launch team", "Support", "Ops"], 3);
    view.server.state.allPlacesGate = gate.promise;
    await drawn(view);
    await view.user.click(
      screen.getByRole("button", { name: "Telegram settings" }),
    );
    const panel = await screen.findByRole("dialog", { name: PANEL });
    await within(panel).findByRole("button", { name: "3 groups" });

    await release(gate);
    await view.user.click(
      await within(panel).findByRole("button", {
        name: "In Launch team, Support and 1 more",
      }),
    );

    const list = within(panel).getByRole("list", { name: "Groups" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(3);
    expect(within(panel).getAllByRole("heading").at(-1)?.textContent).toBe(
      "Groups",
    );
    expect(
      within(panel)
        .getByRole("textbox", { name: "Search groups" })
        .getAttribute("placeholder"),
    ).toBe("Search groups");
  });

  it.each([
    ["by the reader", { name: "Mia Chen", you: true }, "Set by you"],
    ["by somebody else", { name: "Mia Chen" }, "Set by Mia Chen"],
  ])("says beside who gets it that it was set %s", async (_name, by, words) => {
    onTestFinished(coolAllEpics);
    const task = warmTask(BOT.taskId, [
      chatProjection(BOT.botChatId, { title: "Triage Bot", chatKind: "bot" }),
      chatProjection("agent-1", {
        title: "Release fixer",
        chatKind: "agent",
        parentId: BOT.botChatId,
      }),
    ]);
    const server = createServer({
      telegram: CONNECTED,
      places: placesPage({
        places: [
          {
            ...LAUNCH,
            level: "everything",
            // The line has no room for this count.
            posts: { count: 214, more: false },
            receiverChatId: "agent-1",
            setBy: { how: "set", ...by },
          },
        ],
      }),
    });
    const user = userEvent.setup();
    mountInTask(server, EDITABLE, task);

    await user.click(
      await screen.findByRole("button", { name: "Telegram settings" }),
    );
    const panel = await screen.findByRole("dialog", { name: PANEL });

    expect(
      (await within(panel).findByRole("button", { name: "Release fixer" }))
        .parentElement?.textContent,
    ).toBe(`Release fixer · ${words}`);
  });

  it("calls the bot's thread that a topic has the topic's own", async () => {
    onTestFinished(coolAllEpics);
    const task = warmTask(BOT.taskId, [
      chatProjection(BOT.botChatId, { title: "Triage Bot", chatKind: "bot" }),
      chatProjection("thread-1", {
        title: "Changelog",
        chatKind: "thread",
        threadOf: BOT.botChatId,
      }),
    ]);
    const server = createServer({
      telegram: CONNECTED,
      places: placesPage({
        threads: [
          {
            ...DEPLOY,
            name: "Exports",
            inPlace: "Support",
            receiverChatId: "thread-1",
          },
        ],
      }),
    });
    const user = userEvent.setup();
    mountInTask(server, EDITABLE, task);

    await user.click(
      await screen.findByRole("button", { name: "Telegram settings" }),
    );
    const panel = await screen.findByRole("dialog", { name: PANEL });

    const list = await within(panel).findByRole("list", { name: HEARS });
    expect(within(list).getAllByRole("listitem")[0]?.textContent).toBe(
      "Support › ExportsIts own threadEvery reply",
    );
  });

  it("puts the bot's handle under the title on a phone alone", async () => {
    const desktop = mountConnected(CONNECTED, {});
    expect(
      within(await openListening(desktop)).queryByText("@triage_bot"),
    ).toBeNull();
    cleanup();
    setWidth(390);

    const phone = mountConnected(CONNECTED, {});
    await drawn(phone);
    await phone.user.click(
      screen.getByRole("button", { name: "Telegram settings" }),
    );
    const panel = await screen.findByRole("dialog");

    expect(
      within(panel).getByText("@triage_bot").previousElementSibling
        ?.textContent,
    ).toBe("Telegram");
  });

  it("leaves out who can message where the server can't say it for Telegram", async () => {
    const view = mountConnected(CONNECTED, {});
    view.server.state.serviceAudience = null;

    const panel = await openListening(view);

    expect(
      opsOf(view.server, "service-audience.get").map(
        ({ query }) => query.provider,
      ),
    ).toEqual(["telegram"]);
    expect(opsOf(view.server, "audience.get")).toEqual([]);
    expect(within(panel).queryByText("Who can message")).toBeNull();
  });

  it("saves a level as Telegram's", async () => {
    const view = mountConnected(CONNECTED, {});
    view.server.state.places = placesPage({ places: [LAUNCH] });
    await openListening(view);

    openCombobox("What it hears in Launch");
    expect(named(screen.getAllByRole("option"))).toEqual([
      "All messages",
      "Every reply",
      "Mentions only",
    ]);
    chooseOption("All messages");

    await waitFor(() =>
      expect(opsOf(view.server, "places.update").map((r) => r.write)).toEqual([
        {
          ...BOT,
          provider: "telegram",
          place: "-100",
          thread: null,
          level: "everything",
          updatedAt: PLACE_STAMP,
        },
      ]),
    );
    await waitFor(() => expect(view.queryClient.isMutating()).toBe(0));
  });

  it("opens nothing from the name on a server without the list", async () => {
    const view = mountConnected(CONNECTED, {});
    view.server.state.places = null;
    await drawn(view);

    expect(opsOf(view.server, "places.list")).toHaveLength(1);
    expect(
      screen.queryByRole("button", { name: "Telegram settings" }),
    ).toBeNull();
  });

  it.each([
    ["was removed and connected again", telegramRead({ kind: "none" })],
    ["was switched off and on again", OFF],
    ["had something to fix", CANNOT_READ],
  ])("stays closed once the bot %s", async (_name, meanwhile) => {
    const view = mountConnected(CONNECTED, {});
    await openListening(view);

    await answerWith(view, view.server, meanwhile);
    await waitFor(() => expect(openedPanel()).toBeNull());
    await answerWith(view, view.server, CONNECTED);

    expect(
      await screen.findByRole("button", { name: "Telegram settings" }),
    ).not.toBeNull();
    expect(openedPanel()).toBeNull();
  });
});

describe("getting into Telegram", () => {
  it("asks for the person's link once for two presses in one frame, and opens it where Telegram is installed", async () => {
    const view = mountConnected(CONNECTED, { installed: true });
    await drawn(view);

    const open = screen.getByRole("button", { name: "Open in Telegram" });
    act(() => {
      open.click();
      open.click();
    });

    await waitFor(() =>
      expect(view.runnerHost.openedExternalLinks).not.toEqual([]),
    );
    await waitFor(() => expect(view.queryClient.isMutating()).toBe(0));
    expect(view.runnerHost.openedExternalLinks).toEqual([PERSON_LINK]);
    expect(personLinkCloud.requests.map((request) => request.body)).toEqual([
      { installKey: TELEGRAM_INSTALL_KEY },
    ]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens no link when the row unmounts before person-link/start answers", async () => {
    const gate = Promise.withResolvers<void>();
    personLinkCloud.gate = gate.promise;
    const view = mountConnected(CONNECTED, { installed: true });
    await drawn(view);

    await view.user.click(
      screen.getByRole("button", { name: "Open in Telegram" }),
    );
    await waitFor(() => expect(personLinkCloud.requests).toHaveLength(1));

    cleanup();
    await release(gate);
    await waitFor(() => expect(view.queryClient.isMutating()).toBe(0));

    expect(view.runnerHost.openedExternalLinks).toEqual([]);
  });

  it("shows the person's own link to scan where it isn't", async () => {
    const view = mountConnected(CONNECTED, {});
    await drawn(view);

    await view.user.click(
      screen.getByRole("button", { name: "Open in Telegram" }),
    );

    expect(await screen.findByRole("img", { name: SCAN })).not.toBeNull();
    expect(personLinkCloud.requests).toHaveLength(1);
    expect(view.runnerHost.openedExternalLinks).toEqual([]);

    await view.user.click(
      screen.getByRole("button", { name: "Open Telegram" }),
    );
    await waitFor(() =>
      expect(view.runnerHost.openedExternalLinks).toEqual([PERSON_LINK]),
    );
  });

  it("closes the panel and says so when the link is refused", async () => {
    personLinkCloud.answer = { status: 500, text: "{}" };
    const error = vi.spyOn(toast, "error");
    const view = mountConnected(CONNECTED, {});
    await drawn(view);

    await view.user.click(
      screen.getByRole("button", { name: "Open in Telegram" }),
    );

    await waitFor(() =>
      expect(error).toHaveBeenCalledWith("Couldn’t open Telegram. Try again."),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  async function askForHeldLink(view: Connected): Promise<() => Promise<void>> {
    const gate = Promise.withResolvers<void>();
    personLinkCloud.gate = gate.promise;
    await drawn(view);
    await view.user.click(
      screen.getByRole("button", { name: "Open in Telegram" }),
    );
    await screen.findByRole("dialog");
    return async () => {
      await act(async () => {
        gate.resolve();
        await gate.promise;
      });
      await waitFor(() => expect(view.queryClient.isMutating()).toBe(0));
    };
  }

  it("leaves the panel closed when it was closed while the link was made", async () => {
    const view = mountConnected(CONNECTED, {});
    const answer = await askForHeldLink(view);
    await view.user.click(
      screen.getByRole("button", { name: "Close Telegram" }),
    );

    await answer();

    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps a group's code opened while the link was made", async () => {
    const view = mountConnected(CONNECTED, {});
    const answer = await askForHeldLink(view);
    await openMore(view.user);
    await view.user.click(
      screen.getByRole("menuitem", { name: "Add to a group" }),
    );
    const group = (await screen.findByRole("img", { name: SCAN })).outerHTML;

    await answer();

    expect(screen.getByRole("img", { name: SCAN }).outerHTML).toBe(group);
  });

  it("copies the handle and the bot's link without asking for a person link", async () => {
    const view = mountConnected(CONNECTED, {});
    await drawn(view);

    await openMore(view.user);
    await view.user.click(
      screen.getByRole("menuitem", { name: "Copy bot link" }),
    );
    expect(await navigator.clipboard.readText()).toBe(TELEGRAM_OPEN_LINK);
    await openMore(view.user);
    await view.user.click(
      screen.getByRole("menuitem", { name: "Copy @triage_bot" }),
    );
    expect(await navigator.clipboard.readText()).toBe("@triage_bot");

    expect(personLinkCloud.requests).toEqual([]);
  });

  async function addToGroup(view: Connected) {
    await drawn(view);
    await openMore(view.user);
    await view.user.click(
      screen.getByRole("menuitem", { name: "Add to a group" }),
    );
  }

  it("opens the group picker where Telegram is installed", async () => {
    const view = mountConnected(CONNECTED, { installed: true });

    await addToGroup(view);

    await waitFor(() =>
      expect(view.runnerHost.openedExternalLinks).toEqual([
        "https://t.me/triage_bot?startgroup=true",
      ]),
    );
  });

  it("shows the group picker's code where Telegram isn't installed", async () => {
    const view = mountConnected(CONNECTED, {});

    await addToGroup(view);

    expect(await screen.findByRole("img", { name: SCAN })).not.toBeNull();
    expect(view.runnerHost.openedExternalLinks).toEqual([]);

    await view.user.click(
      screen.getByRole("button", { name: "Open Telegram" }),
    );
    await waitFor(() =>
      expect(view.runnerHost.openedExternalLinks).toEqual([
        "https://t.me/triage_bot?startgroup=true",
      ]),
    );
  });
});

describe("what the bot's groups need", () => {
  it("offers to turn group reading on, with no switch and no panel", async () => {
    const view = mountConnected(CANNOT_READ, {});
    await drawn(view);

    expect(screen.getByRole("status").textContent).toBe("Can’t read groups.");
    expect(controls()).toEqual(["Turn on", "More for Telegram"]);
    await view.user.click(screen.getByRole("button", { name: "Turn on" }));

    await waitFor(() =>
      expect(opsOf(view.server, "telegram.enable-groups")).toHaveLength(1),
    );
  });

  it.each([
    [3, "Add it again to its 3 groups."],
    [1, "Add it again to its group."],
  ])(
    "asks to be added again to %i group(s), with no switch and no panel",
    async (count, words) => {
      const view = mountConnected(rejoin(count), { installed: true });
      await drawn(view);

      expect(screen.getByRole("status").textContent).toBe(words);
      expect(controls()).toEqual(["Add to a group", "More for Telegram"]);
      await view.user.click(
        screen.getByRole("button", { name: "Add to a group" }),
      );

      await waitFor(() =>
        expect(view.runnerHost.openedExternalLinks).toEqual([
          "https://t.me/triage_bot?startgroup=true",
        ]),
      );
    },
  );
});

const REMOVAL_WARNING =
  "It stays in your Telegram until you delete it there. If you add the bot to Telegram again, it gets a new @name.";

describe("removing", () => {
  async function askToRemove(view: Connected) {
    await drawn(view);
    await openMore(view.user);
    await view.user.click(screen.getByRole("menuitem", { name: "Remove" }));
    return screen.findByRole("dialog", {
      name: "Remove Telegram from Triage Bot?",
    });
  }

  it.each([
    [[], "@triage_bot stops answering."],
    [["Launch"], "@triage_bot stops answering and leaves Launch."],
    [
      ["Launch", "Support"],
      "@triage_bot stops answering and leaves Launch and Support.",
    ],
    [
      ["A", "B", "C", "D"],
      "@triage_bot stops answering and leaves A, B and 2 more.",
    ],
  ])("says what removal does for groups %j", async (groups, firstSentence) => {
    const view = mountConnected(
      telegramRead(telegramConnected({ groups })),
      {},
    );

    const dialog = await askToRemove(view);

    expect(
      within(dialog).getByText(
        `${firstSentence} ${REMOVAL_WARNING} To keep @triage_bot, switch it off instead.`,
      ),
    ).not.toBeNull();
    expect(opsOf(view.server, "telegram.remove")).toEqual([]);
  });

  it.each([
    ["the bot is off", OFF],
    ["a notice replaces the switch", CANNOT_READ],
  ])("omits the switch advice when %s", async (_reason, telegram) => {
    const dialog = await askToRemove(mountConnected(telegram, {}));
    expect(
      within(dialog).getByText(
        `@triage_bot stops answering. ${REMOVAL_WARNING}`,
      ),
    ).not.toBeNull();
  });

  it("takes the row away on confirming, before the answer", async () => {
    const gate = Promise.withResolvers<void>();
    const view = mountConnected(CONNECTED, {});
    view.server.state.telegramWriteGate = gate.promise;
    const dialog = await askToRemove(view);

    await view.user.click(
      within(dialog).getByRole("button", { name: "Remove" }),
    );

    expect(screen.queryByRole("status")).toBeNull();
    await waitFor(() =>
      expect(opsOf(view.server, "telegram.remove")).toHaveLength(1),
    );
    await act(async () => {
      gate.resolve();
      await gate.promise;
    });
  });
});

function telegramSwitch(): HTMLElement {
  return screen.getByRole("switch", { name: "Telegram" });
}

async function release(gate: PromiseWithResolvers<void>): Promise<void> {
  await act(async () => {
    gate.resolve();
    await gate.promise;
  });
}

describe("a switch that fails after the server moved", () => {
  it.each([
    ["turned it off", OFF],
    ["removed it", telegramRead({ kind: "none" })],
  ])(
    "ends with the server's state when someone else %s",
    async (_name, moved) => {
      const gate = Promise.withResolvers<void>();
      const view = mountConnected(CONNECTED, {});
      view.server.state.channelUpdateGate = gate.promise;
      view.server.state.channelUpdateFailure = { kind: "unavailable" };
      await drawn(view);
      await view.user.click(telegramSwitch());

      view.server.state.telegram = moved;
      await release(gate);
      await waitFor(() => expect(view.queryClient.isMutating()).toBe(0));
      await waitFor(() => expect(view.queryClient.isFetching()).toBe(0));

      if (moved.state.kind === "connected")
        expect(telegramSwitch().getAttribute("aria-checked")).toBe("false");
      else expect(screen.queryByRole("status")).toBeNull();
    },
  );
});

describe("Remove while the switch is still out", () => {
  async function confirmRemoveDuringSwitch(
    failure: Server["state"]["channelUpdateFailure"],
  ) {
    const gate = Promise.withResolvers<void>();
    const view = mountConnected(CONNECTED, {});
    view.server.state.channelUpdateGate = gate.promise;
    view.server.state.channelUpdateFailure = failure;
    await drawn(view);
    await view.user.click(telegramSwitch());
    await openMore(view.user);
    await view.user.click(screen.getByRole("menuitem", { name: "Remove" }));
    await view.user.click(screen.getByRole("button", { name: "Remove" }));
    expect(opsOf(view.server, "telegram.remove")).toEqual([]);
    return { view, gate };
  }

  it.each([
    ["answered", null],
    ["failed", { kind: "unavailable" } as const],
  ])("is sent once the switch has %s", async (_name, failure) => {
    const { view, gate } = await confirmRemoveDuringSwitch(failure);

    await release(gate);

    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
    expect(opsOf(view.server, "telegram.remove")).toHaveLength(1);
  });

  it("names the connection the person saw, and leaves the one that replaced it", async () => {
    const { view, gate } = await confirmRemoveDuringSwitch(null);
    // The replacement is read before the switch answers.
    await answerWith(
      view,
      view.server,
      telegramRead(
        telegramConnected({
          connectionId: "66666666-6666-4666-8666-666666666666",
          username: "other_bot",
        }),
      ),
    );
    await screen.findByText("@other_bot");
    expect(
      within(screen.getByRole("dialog")).getByText(
        `@triage_bot stops answering. ${REMOVAL_WARNING}`,
      ),
    ).not.toBeNull();

    await release(gate);
    await waitFor(() => expect(view.queryClient.isMutating()).toBe(0));
    await waitFor(() => expect(view.queryClient.isFetching()).toBe(0));

    expect(opsOf(view.server, "telegram.remove").map((r) => r.write)).toEqual([
      { ...BOT, connectionId: TELEGRAM_CONNECTION_ID },
    ]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("@other_bot");
  });

  it("is sent even when the editor closed right after the confirm", async () => {
    const { view, gate } = await confirmRemoveDuringSwitch(null);

    cleanup();
    await release(gate);

    await waitFor(() =>
      expect(opsOf(view.server, "telegram.remove")).toHaveLength(1),
    );
  });

  it("is still sent after its question was closed, which stays closed", async () => {
    const { view, gate } = await confirmRemoveDuringSwitch(null);
    const question = () =>
      screen.queryByRole("dialog", {
        name: "Remove Telegram from Triage Bot?",
      });

    await view.user.click(screen.getByRole("button", { name: "Close" }));
    expect(question()).toBeNull();
    expect(opsOf(view.server, "telegram.remove")).toEqual([]);
    await release(gate);

    await waitFor(() =>
      expect(opsOf(view.server, "telegram.remove")).toHaveLength(1),
    );
    expect(question()).toBeNull();
  });

  it("keeps the confirmation dialog open and pending while setEnabled is out, then closes once Remove starts", async () => {
    const removeGate = Promise.withResolvers<void>();
    const { view, gate } = await confirmRemoveDuringSwitch(null);
    view.server.state.telegramWriteGate = removeGate.promise;

    const dialog = screen.getByRole("dialog", {
      name: "Remove Telegram from Triage Bot?",
    });
    expect(
      within(dialog)
        .getByRole("button", { name: "Remove" })
        .getAttribute("aria-disabled"),
    ).toBe("true");

    await release(gate);

    await waitFor(() =>
      expect(opsOf(view.server, "telegram.remove")).toHaveLength(1),
    );
    expect(
      screen.queryByRole("dialog", {
        name: "Remove Telegram from Triage Bot?",
      }),
    ).toBeNull();

    await release(removeGate);
    await waitFor(() => expect(view.queryClient.isMutating()).toBe(0));
  });
});

describe("the controls while a write is out", () => {
  /** Holds every read of Telegram from here on. */
  function holdReads(server: Server): void {
    server.state.telegramReadGate = new Promise<void>(() => undefined);
  }

  /** A read that answers while the write is still out. */
  function readAgain(view: Connected): void {
    act(() => {
      void view.queryClient.invalidateQueries({
        queryKey: ["bot-connector-settings", "telegram"],
      });
    });
  }

  it("holds the switch until it has answered, whatever is read after", async () => {
    const gate = Promise.withResolvers<void>();
    const view = mountConnected(CONNECTED, {});
    view.server.state.channelUpdateGate = gate.promise;
    await drawn(view);

    await view.user.click(telegramSwitch());
    expect(telegramSwitch().hasAttribute("disabled")).toBe(true);
    holdReads(view.server);
    await release(gate);

    await waitFor(() =>
      expect(telegramSwitch().hasAttribute("disabled")).toBe(false),
    );
    expect(view.queryClient.isFetching()).toBeGreaterThan(0);
  });

  it.each([
    ["Turn on", CANNOT_READ],
    ["Dismiss", telegramRead({ kind: "ran_out", setupId: "setup-1" })],
  ])(
    "holds %s until the write has answered, whatever is read after",
    async (name, telegram) => {
      const gate = Promise.withResolvers<void>();
      const view = mountConnected(telegram, {});
      view.server.state.telegramWriteGate = gate.promise;
      view.server.state.telegramWriteFailure = { kind: "unavailable" };
      const press = () =>
        screen.getByRole<HTMLButtonElement>("button", { name });
      await view.user.click(await screen.findByRole("button", { name }));

      readAgain(view);
      await waitFor(() => expect(press().disabled).toBe(true));
      holdReads(view.server);
      await release(gate);

      await waitFor(() => expect(press().disabled).toBe(false));
      expect(view.queryClient.isFetching()).toBeGreaterThan(0);
    },
  );

  it("holds the tile until the Dismiss has answered, whatever is read after", async () => {
    const gate = Promise.withResolvers<void>();
    const view = mountConnected(
      telegramRead({ kind: "ran_out", setupId: "setup-1" }),
      {},
    );
    view.server.state.telegramWriteGate = gate.promise;
    await view.user.click(
      await screen.findByRole("button", { name: "Dismiss" }),
    );
    const tile = screen.getByRole<HTMLButtonElement>("button", {
      name: "Telegram",
    });

    expect(tile.disabled).toBe(true);
    holdReads(view.server);
    await release(gate);

    await waitFor(() => expect(tile.disabled).toBe(false));
  });
});
