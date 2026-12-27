/**
 * The panel under the Jira row in a bot's Channels, for a bot in Jira by its
 * own name: who can message it, what it hears and in which projects. Over the
 * fake connector server.
 */
import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConnectorMentionChoice } from "@traycer/protocol/environment/connector-mentions";
import type { ConnectorPlacesResponse } from "@traycer/protocol/environment/connector-places";
import { JIRA_APP_KEY } from "@/__tests__/browser/jira-app-world";
import {
  chatProjection,
  coolAllEpics,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { warmTask } from "@/components/task-bots/__tests__/chat-mark-fixture";
import {
  BOT,
  DAN,
  EDITABLE,
  type HarnessOptions,
  LATER,
  LEE,
  STAMP,
  isChecked,
  mount,
  mountInTask,
  opsOf,
  sectionLoaded,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  placeRow,
  placesPage,
} from "@/components/task-bots/bot-channels/__tests__/bot-places-fixtures";
import {
  NAME,
  SHARED_INSTALL,
  jiraTrigger,
  listJira,
  serverFor,
  sharedConnection,
  worldAt,
} from "@/components/task-bots/bot-channels/__tests__/jira-app-fixtures";
import {
  chooseOption,
  openCombobox,
} from "@/components/task-bots/bot-triggers/__tests__/bot-triggers-test-support";
import { ALL_SCOPE } from "@/hooks/bot-triggers/bot-trigger-model";
import { setupBotChannelsHooks } from "./bot-channels-support";

// The harness has no host runtime: the bot's computer is in one environment.
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/hooks/environment/use-host-own-environment", () => ({
  useHostOwnEnvironment: (
    _client: null,
    _hostId: string,
    enabled: boolean,
  ) => ({ environmentId: enabled ? "env-a" : null }),
}));

setupBotChannelsHooks();
afterEach(coolAllEpics);

type Choice = Pick<ConnectorMentionChoice, "state" | "scopes">;
const EVERYWHERE: Choice = { state: "everywhere", scopes: [] };
const ONLY_SUPPORT: Choice = {
  state: "narrowed",
  scopes: [{ installKey: JIRA_APP_KEY, scopeKey: "project:1" }],
};

/** A bot in Jira by its own name, which the reads of its mentions list too. */
function ownAppServer(choice: Choice): Server {
  const server = serverFor(worldAt("connected"));
  listJira(server, JIRA_APP_KEY, choice);
  server.state.optionsByScopeKind = {
    project: [
      { key: ALL_SCOPE, label: "Every project" },
      { key: "project:1", label: "Support" },
      { key: "project:2", label: "Sales" },
    ],
  };
  return server;
}

/** Mounts the section in the bot's open task and opens the panel. */
async function openPanel(
  server: Server,
  user: UserEvent,
  options: HarnessOptions,
): Promise<HTMLElement> {
  const task = warmTask(BOT.taskId, [
    chatProjection(BOT.botChatId, { title: NAME, chatKind: "bot" }),
    chatProjection("thread-1", {
      title: "Login fix",
      chatKind: "thread",
      threadOf: BOT.botChatId,
    }),
    chatProjection("agent-1", {
      title: "Release fixer",
      chatKind: "agent",
      parentId: BOT.botChatId,
    }),
  ]);
  mountInTask(server, options, task);
  await sectionLoaded();
  await user.click(
    await screen.findByRole("button", { name: "Jira settings" }),
  );
  return screen.findByRole("dialog", { name: "Jira" });
}

/** What the bot hears, a line each. */
function heard(panel: HTMLElement): readonly string[] {
  const list = within(panel).getByRole("list", { name: "What it hears" });
  return within(list)
    .getAllByRole("listitem")
    .map((row) => row.textContent);
}

describe("the Jira row", () => {
  it("keeps the own app and retries only its unread project choice", async () => {
    const server = ownAppServer(ONLY_SUPPORT);
    const saved = server.state.mentions;
    server.state.mentions = [];
    server.state.mentionsFailed = ["jira"];
    const user = userEvent.setup();
    const panel = await openPanel(server, user, EDITABLE);
    await within(panel).findByText("Couldn’t load where it answers.");
    expect(within(panel).queryByRole("button", { name: /^Where:/ })).toBeNull();
    const reads = opsOf(server, "descriptors.list").length;

    server.state.mentions = saved;
    server.state.mentionsFailed = [];
    await user.click(within(panel).getByRole("button", { name: "Retry" }));
    await openWhere(panel, user, "Support");
    expect(opsOf(server, "descriptors.list")).toHaveLength(reads);
  });

  it("is the only one of a bot in Jira by its own name", async () => {
    const server = ownAppServer(EVERYWHERE);
    const view = mount(server, EDITABLE);
    await screen.findByText(`@${NAME}`);
    await waitFor(() => {
      expect(opsOf(server, "mentions.list")).not.toHaveLength(0);
      expect(view.queryClient.isFetching()).toBe(0);
    });

    expect(screen.queryByText("Couldn't load Channels.")).toBeNull();
    expect(screen.getAllByText("Jira")).toHaveLength(1);
    expect(screen.queryByRole("switch", { name: "Jira" })).toBeNull();
  });

  it("stays the shared connection's, with its own menu, for a bot on that", async () => {
    const server = serverFor(worldAt("none"));
    sharedConnection(server, true);
    const view = mount(server, EDITABLE);
    const shared = await screen.findByRole("switch", { name: "Jira" });
    await waitFor(() => expect(view.queryClient.isFetching()).toBe(0));

    expect(isChecked(shared)).toBe(true);
    expect(screen.getAllByText("Jira")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Jira" })).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Jira settings" })).toBeNull();
    expect(opsOf(server, "places.list")).toEqual([]);
  });

  it.each<{
    readonly on: string;
    readonly places: ConnectorPlacesResponse | null;
  }>([
    { on: "a server with the list", places: placesPage({}) },
    { on: "a server without the list", places: null },
  ])("opens and closes a panel titled Jira on $on", async ({ places }) => {
    const server = ownAppServer(EVERYWHERE);
    server.state.places = places;
    const user = userEvent.setup();
    const panel = await openPanel(server, user, EDITABLE);

    await waitFor(() =>
      expect(opsOf(server, "places.list")).not.toHaveLength(0),
    );
    expect(heard(panel)).toEqual([`Issues where it’s called${NAME}`]);

    await user.click(screen.getByRole("button", { name: "Jira settings" }));
    expect(screen.queryByRole("dialog", { name: "Jira" })).toBeNull();
  });
});

describe("the panel's mark", () => {
  it("is Jira's own, not Atlassian's", async () => {
    const server = ownAppServer(EVERYWHERE);
    const panel = await openPanel(server, userEvent.setup(), EDITABLE);

    const marks = Array.from(panel.querySelectorAll("img"), (image) =>
      image.getAttribute("src"),
    );

    expect(marks.length).toBeGreaterThan(0);
    for (const mark of marks) expect(mark).toMatch(/connector-marks\/jira\b/u);
  });
});

describe("who can message", () => {
  it("is a list that saves the choice picked", async () => {
    const server = ownAppServer(EVERYWHERE);
    const panel = await openPanel(server, userEvent.setup(), EDITABLE);
    const select = await within(panel).findByRole("combobox", {
      name: "Who can message",
    });
    expect(select.textContent).toBe("Anyone, the bot decides");
    expect(within(panel).queryByRole("radiogroup")).toBeNull();

    openCombobox("Who can message");
    chooseOption("Only people you said yes to");

    await waitFor(() => {
      expect(server.state.serviceAudience?.audience).toBe("approved");
      expect(select.getAttribute("aria-busy")).toBe("false");
    });
    expect(select.textContent).toBe("Only people you said yes to");
    expect(
      opsOf(server, "service-audience.update").map(({ write }) => write),
    ).toEqual([
      { ...BOT, provider: "jira", audience: "approved", updatedAt: null },
    ]);
  });

  it.each([
    { people: [DAN], heading: "People you answered about" },
    { people: [DAN, LEE], heading: "People you answered about" },
  ])("calls a list of $people.length “$heading”", async (row) => {
    const server = ownAppServer(EVERYWHERE);
    server.state.people = row.people;
    const panel = await openPanel(server, userEvent.setup(), EDITABLE);

    const section = await within(panel).findByRole("region", {
      name: /^People you/u,
    });

    expect(within(section).getByRole("heading").textContent).toBe(row.heading);
    expect(within(section).getAllByRole("listitem")).toHaveLength(
      row.people.length,
    );
  });
});

describe("the bot's triggers", () => {
  const SUPPORT = "New issues in Support";

  function triggerServer(): Server {
    const server = ownAppServer(EVERYWHERE);
    server.state.bindings = [
      jiraTrigger("own", "project:1", ["issue.created"], {}),
      jiraTrigger("elsewhere", "project:2", ["issue.assigned"], {
        installKey: SHARED_INSTALL,
      }),
    ];
    return server;
  }

  it("lists its own app's, and turns one off and on at the version it read", async () => {
    const server = triggerServer();
    const panel = await openPanel(server, userEvent.setup(), EDITABLE);
    const state = await within(panel).findByRole("combobox", { name: SUPPORT });
    expect(heard(panel)).toEqual([
      `${SUPPORT}${NAME}On`,
      `Everywhere else${NAME} · Issues where it’s called`,
    ]);

    openCombobox(SUPPORT);
    chooseOption("Off");
    await waitFor(() => {
      expect(state.getAttribute("aria-disabled")).toBe("false");
      expect(state.textContent).toBe("Off");
    });
    openCombobox(SUPPORT);
    chooseOption("On");
    await waitFor(() => {
      expect(state.getAttribute("aria-disabled")).toBe("false");
      expect(state.textContent).toBe("On");
    });

    expect(opsOf(server, "bindings.state").map(({ write }) => write)).toEqual([
      { ...BOT, bindingId: "own", paused: true, updatedAt: STAMP },
      { ...BOT, bindingId: "own", paused: false, updatedAt: LATER },
    ]);
    expect(within(panel).queryByRole("alert")).toBeNull();
  });

  it.each([
    { outcome: "refused" as const, said: true, shown: "On" },
    { outcome: "answer lost" as const, said: false, shown: "Off" },
  ])(
    "holds its switch while saving, and says so only when nothing landed: $outcome",
    async ({ outcome, said, shown }) => {
      const server = triggerServer();
      const release = holdSaves(server, "bindings.state", outcome);
      const panel = await openPanel(server, userEvent.setup(), EDITABLE);
      const state = await within(panel).findByRole("combobox", {
        name: SUPPORT,
      });

      openCombobox(SUPPORT);
      chooseOption("Off");

      await waitFor(() =>
        expect(state.getAttribute("aria-disabled")).toBe("true"),
      );
      expect(state.textContent).toBe("Off");
      openCombobox(SUPPORT);
      expect(screen.queryByRole("option")).toBeNull();

      release();
      await waitFor(() =>
        expect(state.getAttribute("aria-disabled")).toBe("false"),
      );
      expect(state.textContent).toBe(shown);
      expect(
        within(panel).queryByText("Couldn’t save. Try again.") !== null,
      ).toBe(said);
      expect(opsOf(server, "bindings.state")).toHaveLength(1);
    },
  );

  it.each([
    { receiver: "agent-1", name: "Release fixer" },
    { receiver: "thread-1", name: "Its own thread" },
  ])("names who gets one: $name", async ({ receiver, name }) => {
    const server = ownAppServer(EVERYWHERE);
    server.state.bindings = [
      jiraTrigger("own", "project:1", ["issue.created"], {
        receiverChatId: receiver,
      }),
    ];
    const panel = await openPanel(server, userEvent.setup(), EDITABLE);
    await within(panel).findByText(SUPPORT);

    expect(within(panel).getByRole("button", { name })).not.toBeNull();
  });

  it("says On with nothing to press where the server can't turn one off", async () => {
    const server = triggerServer();
    server.state.supportsPause = false;
    const panel = await openPanel(server, userEvent.setup(), EDITABLE);
    await within(panel).findByText(SUPPORT);

    expect(heard(panel)[0]).toBe(`${SUPPORT}${NAME}On`);
    const list = within(panel).getByRole("list", { name: "What it hears" });
    expect(within(list).queryByRole("combobox")).toBeNull();
  });
});

describe("the issues with somewhere of their own to go", () => {
  it("are listed with who gets them, no level, and the rest after them", async () => {
    const server = ownAppServer(EVERYWHERE);
    server.state.places = placesPage({
      places: [
        placeRow({
          place: "10001",
          kind: "issue",
          name: "SUP-7 Slow search",
          receiverChatId: "agent-1",
        }),
        placeRow({
          place: "10002",
          kind: "issue",
          name: "SUP-8 Typo",
          setBy: { how: "set", name: "Ana" },
        }),
      ],
      threads: [
        placeRow({
          place: "10003",
          thread: "T1",
          kind: "issue",
          name: "SUP-9 Login broken",
          inPlace: "Support",
          receiverChatId: "thread-1",
        }),
      ],
    });
    const panel = await openPanel(server, userEvent.setup(), EDITABLE);
    await within(panel).findByText("SUP-7 Slow search");

    const [placeLine, threadLine, ...rest] = heard(panel);
    expect(placeLine).toMatch(/^SUP-7 Slow search.*Release fixer$/u);
    expect(threadLine).toMatch(/^SUP-9 Login broken.*Its own thread$/u);
    expect(rest).toEqual([`Everywhere else${NAME} · Issues where it’s called`]);
    const list = within(panel).getByRole("list", { name: "What it hears" });
    expect(within(list).queryByRole("combobox")).toBeNull();
  });
});

/** Opens the menu of "Where" once it reads `label` and no save holds it. */
async function openWhere(
  panel: HTMLElement,
  user: UserEvent,
  label: string,
): Promise<HTMLElement> {
  const where = await within(panel).findByRole("button", {
    name: `Where: ${label}`,
  });
  await waitFor(() =>
    expect(where.getAttribute("aria-disabled")).toBe("false"),
  );
  await user.click(where);
  return screen.findByRole("menu");
}

/** The menu's rows, each with whether it is ticked. */
function ticks(menu: HTMLElement) {
  return within(menu)
    .getAllByRole("menuitemcheckbox")
    .map((item) => [item.textContent, isChecked(item)]);
}

/** Waits until no save holds the menu's rows. */
async function free(menu: HTMLElement): Promise<void> {
  await waitFor(() => {
    for (const item of within(menu).getAllByRole("menuitemcheckbox"))
      expect(item.getAttribute("aria-disabled")).toBeNull();
  });
}

/**
 * Holds each save of `op` until released. `refused` never reaches the server;
 * `answer lost` is stored, and the app is told it couldn't be.
 */
function holdSaves(
  server: Server,
  op: "mentions.update" | "bindings.state",
  outcome: "saved" | "refused" | "answer lost",
): () => void {
  const send = server.client.send.bind(server.client);
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.spyOn(server.client, "send").mockImplementation(
    async (request, origin) => {
      if (request.op !== op) return send(request, origin);
      if (outcome === "refused") {
        server.requests.push(request);
        await gate;
        return { kind: "unavailable" };
      }
      const answer = await send(request, origin);
      await gate;
      return outcome === "saved" ? answer : { kind: "unavailable" };
    },
  );
  return () => release();
}

async function press(
  menu: HTMLElement,
  user: UserEvent,
  project: string,
): Promise<void> {
  await user.click(
    await within(menu).findByRole("menuitemcheckbox", { name: project }),
  );
}

describe("where it answers", () => {
  it("sends one save for two presses in one tick", async () => {
    const server = ownAppServer(EVERYWHERE);
    const release = holdSaves(server, "mentions.update", "saved");
    const user = userEvent.setup();
    const panel = await openPanel(server, user, EDITABLE);
    const menu = await openWhere(panel, user, "All projects");
    const support = await within(menu).findByRole("menuitemcheckbox", {
      name: "Support",
    });
    const sales = within(menu).getByRole("menuitemcheckbox", { name: "Sales" });

    // Nothing is drawn between the two.
    act(() => {
      support.click();
      sales.click();
    });
    release();
    await free(menu);

    expect(savedScopes(server)).toEqual([scopes(["project:1"])]);
  });

  function savedScopes(server: Server) {
    return opsOf(server, "mentions.update").map(({ write }) => write);
  }

  function scopes(scopeKeys: readonly string[]) {
    return { ...BOT, provider: "jira", installKey: JIRA_APP_KEY, scopeKeys };
  }

  it("is every project until some are ticked, and stays open meanwhile", async () => {
    const server = ownAppServer(EVERYWHERE);
    const user = userEvent.setup();
    const panel = await openPanel(server, user, EDITABLE);

    const menu = await openWhere(panel, user, "All projects");
    await within(menu).findByRole("menuitemcheckbox", { name: "Support" });
    expect(ticks(menu)).toEqual([
      ["All projects", true],
      ["Support", false],
      ["Sales", false],
    ]);
    await press(menu, user, "Support");
    await free(menu);
    await press(menu, user, "Sales");
    await free(menu);

    expect(screen.getByRole("menu")).toBe(menu);
    expect(savedScopes(server)).toEqual([
      scopes(["project:1"]),
      scopes(["project:1", "project:2"]),
    ]);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    within(panel).getByRole("button", { name: "Where: Support, Sales" });
  });

  it("closes once “All projects” is picked", async () => {
    const server = ownAppServer(ONLY_SUPPORT);
    const user = userEvent.setup();
    const panel = await openPanel(server, user, EDITABLE);

    await press(await openWhere(panel, user, "Support"), user, "All projects");

    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await within(panel).findByRole("button", { name: "Where: All projects" });
  });

  it("lists first what was ticked as it opened, and keeps that order", async () => {
    const server = ownAppServer({
      state: "narrowed",
      scopes: [{ installKey: JIRA_APP_KEY, scopeKey: "project:2" }],
    });
    const user = userEvent.setup();
    const panel = await openPanel(server, user, EDITABLE);

    const menu = await openWhere(panel, user, "Sales");
    expect(ticks(menu)).toEqual([
      ["All projects", false],
      ["Sales", true],
      ["Support", false],
    ]);
    await press(menu, user, "Support");
    await free(menu);

    expect(ticks(menu)).toEqual([
      ["All projects", false],
      ["Sales", true],
      ["Support", true],
    ]);
  });

  it("gives a ticked project that no page lists a row to untick it by", async () => {
    const server = ownAppServer({
      state: "narrowed",
      scopes: [
        { installKey: JIRA_APP_KEY, scopeKey: "project:1" },
        { installKey: JIRA_APP_KEY, scopeKey: "project:9" },
      ],
    });
    const user = userEvent.setup();
    const panel = await openPanel(server, user, EDITABLE);

    const menu = await openWhere(panel, user, "2 projects");
    await press(menu, user, "A project");
    await free(menu);

    expect(savedScopes(server)).toEqual([scopes(["project:1"])]);
  });

  it("sends one save at a time, with the control held until it settles", async () => {
    const server = ownAppServer(EVERYWHERE);
    const release = holdSaves(server, "mentions.update", "saved");
    const user = userEvent.setup();
    const panel = await openPanel(server, user, EDITABLE);
    const menu = await openWhere(panel, user, "All projects");

    await press(menu, user, "Support");
    const sales = within(menu).getByRole("menuitemcheckbox", {
      name: "Sales",
    });
    await waitFor(() =>
      expect(sales.getAttribute("aria-disabled")).toBe("true"),
    );
    await user.click(sales);

    expect(savedScopes(server)).toEqual([scopes(["project:1"])]);
    release();
    await free(menu);
  });

  it.each([
    { outcome: "refused" as const, said: true },
    { outcome: "answer lost" as const, said: false },
  ])(
    "says it couldn't save only when nothing landed: $outcome",
    async ({ outcome, said }) => {
      const server = ownAppServer(EVERYWHERE);
      const release = holdSaves(server, "mentions.update", outcome);
      const user = userEvent.setup();
      const panel = await openPanel(server, user, EDITABLE);
      const menu = await openWhere(panel, user, "All projects");

      await press(menu, user, "Support");
      release();
      await free(menu);
      await user.keyboard("{Escape}");

      expect(
        within(panel).queryByText("Couldn’t save. Try again.") !== null,
      ).toBe(said);
    },
  );

  it("is words alone where the server refuses this person's writes", async () => {
    const server = ownAppServer(ONLY_SUPPORT);
    server.state.canEditMentions = false;
    const panel = await openPanel(server, userEvent.setup(), EDITABLE);

    // The projects' names are refused too, and the stored choice keeps none.
    await within(panel).findByText("1 project");

    expect(
      within(panel).queryByRole("button", { name: /^Where:/u }),
    ).toBeNull();
  });

  it.each([
    { how: "the last one is unticked", item: "Support" },
    { how: "“All projects” is pressed", item: "All projects" },
  ])("is every project again when $how", async ({ item }) => {
    const server = ownAppServer(ONLY_SUPPORT);
    const user = userEvent.setup();
    const panel = await openPanel(server, user, EDITABLE);

    const menu = await openWhere(panel, user, "Support");
    await press(menu, user, item);
    await user.keyboard("{Escape}");

    await waitFor(() => {
      expect(server.state.mentions).toEqual([
        { provider: "jira", ...EVERYWHERE },
      ]);
    });
    await within(panel).findByRole("button", { name: "Where: All projects" });
    expect(savedScopes(server)).toEqual([scopes(["all"])]);
  });

  it("asks for the projects past the first page and keeps the menu open", async () => {
    const server = ownAppServer(EVERYWHERE);
    server.state.optionsByScopeKind = null;
    server.state.options = [{ key: "project:1", label: "Support" }];
    server.state.moreOptions = [{ key: "project:2", label: "Sales" }];
    const user = userEvent.setup();
    const panel = await openPanel(server, user, EDITABLE);

    const menu = await openWhere(panel, user, "All projects");
    await user.click(
      await within(menu).findByRole("menuitem", { name: "Show more" }),
    );

    await within(menu).findByRole("menuitemcheckbox", { name: "Sales" });
  });

  it("says so when the projects can't be read", async () => {
    const server = ownAppServer(ONLY_SUPPORT);
    server.state.optionsClosed = [JIRA_APP_KEY];
    const user = userEvent.setup();
    const panel = await openPanel(server, user, EDITABLE);

    const menu = await openWhere(panel, user, "1 project");

    expect((await within(menu).findByRole("alert")).textContent).toBe(
      "Couldn’t load projects.",
    );
  });
});

describe("what it can't read", () => {
  const CLOSING = `Issues where it’s called${NAME}`;
  const UNHEARD = "Couldn’t load what it hears.";

  function held(): { gate: Promise<void>; release: () => void } {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    return { gate, release };
  }

  it("claims nothing is all while the triggers are still loading", async () => {
    const server = ownAppServer(EVERYWHERE);
    const bindings = held();
    server.state.bindingsGate = bindings.gate;
    const panel = await openPanel(server, userEvent.setup(), EDITABLE);

    await waitFor(() =>
      expect(opsOf(server, "bindings.list")).not.toHaveLength(0),
    );
    expect(within(panel).queryByText("Issues where it’s called")).toBeNull();
    expect(within(panel).queryByText(UNHEARD)).toBeNull();

    bindings.release();
    await waitFor(() => expect(heard(panel)).toEqual([CLOSING]));
  });

  it.each([
    {
      read: "the places",
      op: "places.list" as const,
      fail: (server: Server, failing: boolean): void => {
        server.state.placesFailure = failing ? { kind: "unavailable" } : null;
      },
      hold: (server: Server, gate: Promise<void>): void => {
        server.state.placesGate = gate;
      },
    },
    {
      read: "the triggers",
      op: "bindings.list" as const,
      fail: (server: Server, failing: boolean): void => {
        server.state.bindingsFailure = failing ? { kind: "unavailable" } : null;
      },
      hold: (server: Server, gate: Promise<void>): void => {
        server.state.bindingsGate = gate;
      },
    },
  ])(
    "says so when $read fail, and reads them again on Retry",
    async ({ fail, hold, op }) => {
      const server = ownAppServer(EVERYWHERE);
      fail(server, true);
      const user = userEvent.setup();
      const panel = await openPanel(server, user, EDITABLE);

      await within(panel).findByText(UNHEARD);
      expect(within(panel).queryByText("Issues where it’s called")).toBeNull();
      const firstReadCount = opsOf(server, op).length;

      fail(server, false);
      const again = held();
      hold(server, again.gate);
      await user.click(within(panel).getByRole("button", { name: "Retry" }));
      await waitFor(() =>
        expect(opsOf(server, op)).toHaveLength(firstReadCount + 1),
      );
      await waitFor(() =>
        expect(within(panel).queryByText(UNHEARD)).toBeNull(),
      );
      expect(within(panel).queryByText("Issues where it’s called")).toBeNull();
      again.release();

      await waitFor(() => expect(heard(panel)).toEqual([CLOSING]));
    },
  );

  it("keeps the projects it last read, with both lines, when a save and its reread fail", async () => {
    const server = ownAppServer(ONLY_SUPPORT);
    const user = userEvent.setup();
    const panel = await openPanel(server, user, EDITABLE);
    const menu = await openWhere(panel, user, "Support");
    await within(menu).findByRole("menuitemcheckbox", { name: "Sales" });
    server.state.mentionsUpdateFailure = { kind: "unavailable" };
    server.state.mentionsFailure = { kind: "unavailable" };

    await press(menu, user, "Sales");
    await free(menu);
    await user.keyboard("{Escape}");

    await within(panel).findByText("Couldn’t load where it answers.");
    await within(panel).findByText("Couldn’t save. Try again.");
    within(panel).getByRole("button", { name: "Where: Support" });

    server.state.mentionsFailure = null;
    await user.click(within(panel).getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(
        within(panel).queryByText("Couldn’t load where it answers."),
      ).toBeNull(),
    );
  });

  it("says so, with Retry, when the projects were never read", async () => {
    const server = ownAppServer(ONLY_SUPPORT);
    server.state.mentionsFailure = { kind: "unavailable" };
    const user = userEvent.setup();
    const panel = await openPanel(server, user, EDITABLE);

    await within(panel).findByText("Couldn’t load where it answers.");
    expect(
      within(panel).queryByRole("button", { name: /^Where:/u }),
    ).toBeNull();

    server.state.mentionsFailure = null;
    await user.click(within(panel).getByRole("button", { name: "Retry" }));
    await within(panel).findByRole("button", { name: /^Where:/u });
  });
});

describe("somebody who may not edit the bot", () => {
  it("has no panel to open, as the server answers none of its reads", async () => {
    const server = ownAppServer(ONLY_SUPPORT);
    const refused = { kind: "not_found" } as const;
    server.state.audienceFailure = refused;
    server.state.peopleFailure = refused;
    server.state.placesFailure = refused;
    server.state.bindingsFailure = refused;
    server.state.descriptorsFailure = refused;
    server.state.mentionsFailure = refused;
    const view = mount(server, { ...EDITABLE, canEdit: false });

    await screen.findByText(`@${NAME}`);
    await waitFor(() => {
      expect(opsOf(server, "places.list")).not.toHaveLength(0);
      expect(view.queryClient.isFetching()).toBe(0);
    });

    expect(screen.queryByRole("button", { name: "Jira settings" })).toBeNull();
    expect(screen.queryByRole("dialog", { name: "Jira" })).toBeNull();
  });
});
