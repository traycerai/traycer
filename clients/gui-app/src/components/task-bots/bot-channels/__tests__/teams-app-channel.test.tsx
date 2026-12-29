// First: it replaces the environment's cloud before anything loads it.
import {
  CONNECTED,
  OPTIONS,
  NOT_CONNECTED,
  NONE_FULL,
  NONE_EACH,
  ASKED,
  openWith,
  cloud,
  environmentId,
  open,
  teamsServer,
  readAgain,
  connectTeams,
  openMenu,
  choose,
  teamBox,
  writes,
  ENGINEERING,
  MARKETING,
  SALES,
  SUPPORT,
  waitForTeams,
} from "@/components/task-bots/bot-channels/__tests__/teams-app-support";
import { setupConnectorUser } from "@/__tests__/connector-user";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { toast } from "sonner";
import { describe, expect, it, vi } from "vitest";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import type { TeamsAppState } from "@traycer/protocol/environment/connector-teams-app";
import type { ConnectorServiceName } from "@traycer/protocol/environment/connector-service-name";
import {
  INSTALL_KEY,
  TEAMS_PAGE_CHOICES,
  TEAMS_PAGE_STATES,
} from "@/__tests__/browser/bot-teams-app-states";
import { beginTeamsAdding } from "@/stores/task-bots/teams-adding-store";
import {
  ENABLED_SLACK,
  BOT,
  chatMention,
  createServer,
  opsOf,
  statusLine,
  UNCONNECTED_GITHUB,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  placeRow,
  placesPage,
} from "@/components/task-bots/bot-channels/__tests__/bot-places-fixtures";

describe("a connected Teams app name", () => {
  const key = `teams:${INSTALL_KEY}`;
  const name: ConnectorServiceName = {
    name: "Reviewer",
    followsDisplayName: true,
    version: "teams-v1",
    workspaceLabel: "Teams",
    maxLength: 30,
    username: null,
  };
  const pin = { ...name, name: "Release Reviewer", followsDisplayName: false };
  const target = { ...BOT, provider: "teams", installKey: INSTALL_KEY };

  it("shows only Cancelling during the write and restores setup if it fails", async () => {
    const failed = vi.spyOn(toast, "error");
    const gate = Promise.withResolvers<void>();
    const server = teamsServer(TEAMS_PAGE_STATES["first-add"].app, {
      serviceNameByInstall: { [key]: { ...pin, refusal: "INVALID" } },
      teamsWriteGate: gate.promise,
      onTeamsWrite: () => ({ kind: "unavailable" }),
    });
    const user = setupConnectorUser();
    const view = open(server);
    const refused = "Teams doesn't allow this name.";
    await screen.findByText(refused);
    const note = /Teams is still setting up this bot/;
    await screen.findByText(note);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    try {
      await waitForTeams(() =>
        expect(opsOf(server, "teams-app.disconnect")).toHaveLength(1),
      );
      const line = await screen.findByText("Cancelling…");
      expect(
        line.closest('[role="status"]')?.querySelector('[aria-hidden="true"]'),
      ).toBeTruthy();
      expect(screen.queryByText("Adding @Reviewer")).toBeNull();
      expect(screen.queryByText(note)).toBeNull();
      expect(screen.queryByRole("button", { name: "Change teams" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
      expect(screen.queryByText(refused)).toBeNull();
      server.state.teamsApp = CONNECTED;
      await readAgain(view);
      expect(screen.getByText("Cancelling…")).not.toBeNull();
      expect(
        screen.queryByRole("button", { name: "More for Teams" }),
      ).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Open in Teams" }),
      ).toBeNull();
      server.state.teamsApp = TEAMS_PAGE_STATES["first-add"].app;
    } finally {
      gate.resolve();
    }
    await waitForTeams(() =>
      expect(failed).toHaveBeenCalledWith("Couldn't change Teams. Try again."),
    );
    expect(screen.getByText("Adding @Reviewer")).not.toBeNull();
    expect(screen.getByText(refused)).not.toBeNull();
    expect(screen.getByText(note)).not.toBeNull();
    expect(screen.getByRole("button", { name: "Change teams" })).not.toBeNull();
    expect(screen.getByRole("button", { name: "Cancel" })).not.toBeNull();
  });

  it("opens the editor for this install and keeps the applied name after Save", async () => {
    const user = setupConnectorUser();
    const server = teamsServer(CONNECTED, {
      serviceNameByInstall: { [key]: name },
    });
    open(server);
    await choose(user, "Change name");
    const dialog = await screen.findByRole("dialog", { name: "Name in Teams" });
    const field = within(dialog).getByRole("textbox");
    expect(within(dialog).getByDisplayValue(name.name)).toBe(field);
    await user.clear(field);
    await user.type(field, pin.name);
    await user.click(within(dialog).getByRole("button", { name: "Save" }));

    await screen.findByText("Teams still shows @Reviewer");
    expect(opsOf(server, "service-name.get")).toEqual([
      { op: "service-name.get", query: target },
      { op: "service-name.get", query: target },
    ]);
    expect(opsOf(server, "service-name.update")).toEqual([
      {
        op: "service-name.update",
        write: { ...target, version: name.version, name: pin.name },
      },
    ]);
  });

  it("shows a published pin normally and resets it with a null write", async () => {
    const user = setupConnectorUser();
    const server = teamsServer(
      { ...CONNECTED, name: pin.name },
      { serviceNameByInstall: { [key]: pin } },
    );
    open(server);
    await screen.findByText("@Release Reviewer");
    await choose(user, "Change name");
    await user.click(
      await screen.findByRole("button", { name: "Use the bot’s name" }),
    );
    await waitFor(() => {
      expect(opsOf(server, "service-name.update")).toEqual([
        {
          op: "service-name.update",
          write: { ...target, version: pin.version, name: null },
        },
      ]);
    });
  });

  it.each([
    { applied: pin.name, wanted: pin, reads: 1 },
    { applied: name.name, wanted: pin, reads: 2 },
    {
      applied: "Earlier",
      wanted: { ...pin, refusal: "INVALID" as const },
      reads: 1,
    },
  ])(
    "makes $reads Teams reads for @$applied with choice $wanted after a minute",
    async ({ applied, wanted, reads }) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const server = teamsServer(
        { ...CONNECTED, name: applied },
        { serviceNameByInstall: { [key]: wanted } },
      );
      const view = open(server);
      await waitForTeams(() => {
        expect(opsOf(server, "service-name.get")).toHaveLength(1);
        expect(view.queryClient.isFetching()).toBe(0);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_001);
      });
      expect(opsOf(server, "teams-app.get")).toHaveLength(reads);
    },
  );

  it("keeps the draft in the dialog on an immediate conflict", async () => {
    const user = setupConnectorUser();
    const server = teamsServer(CONNECTED, {
      serviceNameByInstall: { [key]: name },
      serviceNameUpdateFailure: {
        kind: "service_name_refused",
        code: "SERVICE_NAME_CONFLICT",
      },
    });
    open(server);
    await choose(user, "Change name");
    const dialog = await screen.findByRole("dialog", { name: "Name in Teams" });
    const field = within(dialog).getByRole("textbox");
    await user.clear(field);
    await user.type(field, pin.name);
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "That name is already in use in Teams.",
    );
    expect(within(dialog).getByDisplayValue(pin.name)).toBe(field);
  });

  it("discovers a refusal even if Teams never showed a pending change", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const server = teamsServer(CONNECTED, {
      serviceNameByInstall: { [key]: pin },
    });
    open(server);
    await screen.findByText("Teams still shows @Reviewer");
    server.state.serviceNameByInstall[key] = { ...pin, refusal: "INVALID" };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_001);
    });
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Teams doesn't allow this name.",
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_001);
    });
    expect(opsOf(server, "teams-app.get")).toHaveLength(2);
  });

  it("rereads the refusal when admin review ends, keeping Copy on the applied name", async () => {
    const user = setupConnectorUser();
    const server = teamsServer(
      { ...CONNECTED, access: "each", change: "asked" },
      { serviceNameByInstall: { [key]: pin } },
    );
    const view = open(server);
    await screen.findByText("@Reviewer · new name waits for a Teams admin");
    await waitFor(() =>
      expect(opsOf(server, "service-name.get")).toHaveLength(1),
    );
    server.state.serviceNameByInstall[key] = { ...pin, refusal: "INVALID" };
    server.state.teamsApp = { ...CONNECTED, access: "each" };
    await act(() =>
      view.queryClient.refetchQueries({
        predicate: (query) => query.queryKey[1] === "teams-app",
      }),
    );
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Teams doesn't allow this name.",
    );
    expect(screen.getByText("Teams still shows @Reviewer")).not.toBeNull();
    await openMenu(user);
    expect(
      await screen.findByRole("menuitem", { name: "Copy @Reviewer" }),
    ).not.toBeNull();
  });
});

describe("changing the teams", () => {
  const ONE_TEAM: TeamsAppState = {
    ...CONNECTED,
    teams: [CONNECTED.teams[0]],
  };

  async function openList(
    server: Server,
    user: UserEvent,
  ): Promise<{ engineering: HTMLElement; marketing: HTMLElement }> {
    open(server);
    await choose(user, "Change teams");
    return {
      engineering: await teamBox(ENGINEERING.name),
      marketing: await teamBox(MARKETING.name),
    };
  }

  const changes = (server: Server) =>
    opsOf(server, "teams-app.teams").map(({ write }) => [
      write.add,
      write.remove,
    ]);

  it("sends one write for each tick in order, showing what is on its way", async () => {
    const gate = Promise.withResolvers<void>();
    const server = teamsServer(ONE_TEAM, { teamsWriteGate: gate.promise });
    const user = setupConnectorUser();
    const { engineering, marketing } = await openList(server, user);

    await user.click(marketing);
    await user.click(engineering);

    expect(marketing.getAttribute("aria-checked")).toBe("true");
    expect(engineering.getAttribute("aria-checked")).toBe("false");
    expect(changes(server)).toEqual([[[MARKETING.teamId], []]]);
    gate.resolve();

    await waitForTeams(() =>
      expect(changes(server)).toEqual([
        [[MARKETING.teamId], []],
        [[], [ENGINEERING.teamId]],
      ]),
    );
  });

  it("puts a tick back when its write fails", async () => {
    const gate = Promise.withResolvers<void>();
    const server = teamsServer(ONE_TEAM, {
      teamsWriteGate: gate.promise,
      onTeamsWrite: () => ({ kind: "unavailable" }),
    });
    const user = setupConnectorUser();
    const { marketing } = await openList(server, user);

    await user.click(marketing);
    expect(marketing.getAttribute("aria-checked")).toBe("true");
    gate.resolve();

    await waitForTeams(() =>
      expect(marketing.getAttribute("aria-checked")).toBe("false"),
    );
  });

  it("says the teams didn't load, and reads them again on Retry", async () => {
    const server = teamsServer(ONE_TEAM, {
      teamsChoicesFailure: { kind: "unavailable" },
    });
    const user = setupConnectorUser();
    open(server);
    await choose(user, "Change teams");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Couldn't load teams.",
    );

    server.state.teamsChoicesFailure = null;
    await user.click(screen.getByRole("button", { name: "Retry" }));

    await teamBox(ENGINEERING.name);
    await teamBox(MARKETING.name);
  });

  it("closes the list on Escape and on a press outside it, and keeps the focus in it as the menu closes", async () => {
    const user = setupConnectorUser();
    await openList(teamsServer(ONE_TEAM, {}), user);
    const list = () =>
      screen.queryByRole("dialog", { name: "Teams with @Reviewer" });

    expect(list()?.contains(document.activeElement)).toBe(true);
    await user.keyboard("{Escape}");
    expect(list()).toBeNull();

    await choose(user, "Change teams");
    await teamBox(ENGINEERING.name);
    await user.click(screen.getByText("channels loaded"));
    expect(list()).toBeNull();
  });

  it("keeps an adding team ticked with Adding in the open list while the row says Adding", async () => {
    const server = teamsServer(ONE_TEAM, {
      onTeamsWrite: (request) => {
        if (request.op !== "teams-app.teams") return ONE_TEAM;
        if (request.write.add.includes(SALES.teamId))
          return {
            ...ONE_TEAM,
            teams: [
              ...ONE_TEAM.teams,
              { ...SALES, state: "adding", hearsAll: true },
            ],
          };
        return {
          ...ONE_TEAM,
          teams: [{ ...SALES, state: "adding", hearsAll: true }],
        };
      },
    });
    const user = setupConnectorUser();
    const view = open(server);
    await choose(user, "Change teams");
    const engineering = await teamBox(ENGINEERING.name);
    const sales = await teamBox(SALES.name);

    await user.click(sales);
    await user.click(engineering);
    await waitForTeams(() => expect(view.queryClient.isMutating()).toBe(0));

    await screen.findByText("Adding @Reviewer");
    const panel = screen.getByRole("dialog", { name: "Teams with @Reviewer" });
    expect(sales.getAttribute("aria-checked")).toBe("true");
    expect(engineering.getAttribute("aria-checked")).toBe("false");
    expect(within(panel).getByText("Adding")).not.toBeNull();
  });

  it("marks only checked added teams that don't hear all as Mentions only, and pending adds as Adding", async () => {
    const notesOf = (panel: HTMLElement) =>
      within(panel)
        .getAllByRole("listitem")
        .map((item) => [
          TEAMS_PAGE_CHOICES.choices.find(({ name }) =>
            item.textContent.includes(name),
          )?.name,
          within(item).getByRole("checkbox").getAttribute("aria-checked") ===
            "true",
          ["Adding", "Mentions only"].filter(
            (note) => within(item).queryByText(note) !== null,
          ),
        ]);
    const gate = Promise.withResolvers<void>();
    const server = teamsServer(
      {
        ...CONNECTED,
        teams: [
          { ...ENGINEERING, state: "added", hearsAll: true },
          { ...MARKETING, state: "added", hearsAll: false },
          { ...SUPPORT, state: "adding", hearsAll: false },
          { ...SALES, state: "failed", hearsAll: false },
        ],
      },
      { teamsWriteGate: gate.promise },
    );
    const user = setupConnectorUser();
    const view = open(server);
    await choose(user, "Change teams");
    const marketing = await teamBox(MARKETING.name);
    const sales = await teamBox(SALES.name);
    const panel = screen.getByRole("dialog", { name: "Teams with @Reviewer" });

    expect(notesOf(panel)).toEqual([
      ["Engineering", true, []],
      ["Marketing", true, ["Mentions only"]],
      ["Sales", false, []],
      ["Support", true, ["Adding"]],
    ]);

    await user.click(marketing);
    await user.click(sales);

    expect(notesOf(panel)).toEqual([
      ["Engineering", true, []],
      ["Marketing", false, []],
      ["Sales", true, ["Adding"]],
      ["Support", true, ["Adding"]],
    ]);

    gate.resolve();
    await waitForTeams(() => expect(view.queryClient.isMutating()).toBe(0));
  });
});

describe("listening in Teams", () => {
  const ALERTS = placeRow({
    place: "T1:alerts",
    group: "Engineering",
    name: "Alerts",
    level: "everything",
  });
  const GENERAL = placeRow({
    place: "T1:general",
    group: "Engineering",
    name: "General",
    level: "mentions",
  });

  const press = async (user: UserEvent, name: string) => {
    await user.click(await screen.findByRole("button", { name }));
  };

  it("names a channel set to everything on the row, and opens and closes Listening in Teams", async () => {
    const server = teamsServer(CONNECTED, {
      places: placesPage({
        places: [ALERTS, GENERAL],
        counts: { places: 2, threads: 0 },
      }),
    });
    const user = setupConnectorUser();
    open(server);

    await screen.findByText(
      statusLine("@Reviewer · everything in Engineering › Alerts"),
    );
    await user.click(
      await screen.findByRole("button", { name: "Teams settings" }),
    );
    const panel = await screen.findByRole("dialog", {
      name: "Listening in Teams",
    });

    await within(panel).findByRole("combobox", { name: "Who can message" });
    const list = await within(panel).findByRole("list", {
      name: "What it hears",
    });
    expect(list.textContent).toContain("Engineering › Alerts");
    expect(opsOf(server, "places.list")).toContainEqual({
      op: "places.list",
      query: { ...BOT, provider: "teams", view: "set" },
    });

    await user.click(screen.getByRole("button", { name: "Teams settings" }));
    expect(
      screen.queryByRole("dialog", { name: "Listening in Teams" }),
    ).toBeNull();
  });

  it("says mentions only when no active team hears all, and still opens Listening in Teams for Who can message", async () => {
    const server = teamsServer(TEAMS_PAGE_STATES["mentions-only"].app, {
      places: placesPage({}),
    });
    const user = setupConnectorUser();
    open(server);

    await screen.findByText(statusLine("@Reviewer · mentions only"));
    await user.click(
      await screen.findByRole("button", { name: "Teams settings" }),
    );
    const panel = await screen.findByRole("dialog", {
      name: "Listening in Teams",
    });

    expect(
      await within(panel).findByRole("combobox", { name: "Who can message" }),
    ).not.toBeNull();
  });

  it("closes Listening in Teams when Change teams opens, and closes Change teams when Teams settings is pressed", async () => {
    const server = teamsServer(CONNECTED, { places: placesPage({}) });
    const user = setupConnectorUser();
    open(server);

    await user.click(
      await screen.findByRole("button", { name: "Teams settings" }),
    );
    await screen.findByRole("dialog", { name: "Listening in Teams" });

    await choose(user, "Change teams");
    await screen.findByRole("dialog", { name: "Teams with @Reviewer" });
    expect(
      screen.queryByRole("dialog", { name: "Listening in Teams" }),
    ).toBeNull();

    await user.click(screen.getByRole("button", { name: "Teams settings" }));
    await screen.findByRole("dialog", { name: "Listening in Teams" });
    expect(
      screen.queryByRole("dialog", { name: "Teams with @Reviewer" }),
    ).toBeNull();
  });

  it.each([
    { channels: 6, button: "2 teams, 6 channels", line: null },
    { channels: 0, button: null, line: "In no channels yet" },
  ])(
    "counts the teams the bot is in over $channels channels",
    async ({ channels, button, line }) => {
      const server = teamsServer(
        {
          ...CONNECTED,
          teams: [
            { ...ENGINEERING, state: "added", hearsAll: true },
            { ...MARKETING, state: "added", hearsAll: true },
            { ...SUPPORT, state: "adding", hearsAll: true },
          ],
        },
        {
          places: placesPage({ counts: { places: channels, threads: 0 } }),
        },
      );
      const user = setupConnectorUser();
      open(server);

      await press(user, "Teams settings");
      const panel = await screen.findByRole("dialog", {
        name: "Listening in Teams",
      });
      await within(panel).findByRole("list", { name: "What it hears" });

      expect(
        within(panel).queryByRole("button", { name: /channel/ })?.textContent ??
          null,
      ).toBe(button);
      expect(
        within(panel).queryByText("In no channels yet")?.textContent ?? null,
      ).toBe(line);
      expect(within(panel).queryAllByText(/\d teams?\b/)).toHaveLength(
        button === null ? 0 : 1,
      );
    },
  );

  it("lets someone who may not edit read Listening in Teams, and no more", async () => {
    const server = teamsServer(CONNECTED, {
      places: placesPage({
        places: [ALERTS],
        counts: { places: 1, threads: 0 },
      }),
    });
    const user = setupConnectorUser();
    openWith(server, { ...OPTIONS, canEdit: false });

    await press(user, "Teams settings");
    const panel = await screen.findByRole("dialog", {
      name: "Listening in Teams",
    });
    const level = await within(panel).findByRole("combobox", {
      name: "What it hears in Engineering › Alerts",
    });

    expect(level.hasAttribute("disabled")).toBe(true);
    expect(screen.queryByRole("button", { name: "More for Teams" })).toBeNull();
  });

  it("keeps the list of teams and its tick when it closes Slack's panel", async () => {
    beginTeamsAdding(environmentId, BOT);
    const server = teamsServer(ASKED, {
      channels: [ENABLED_SLACK],
    });
    const user = setupConnectorUser();
    const view = open(server);
    await press(user, "Slack");
    await screen.findByRole("dialog", { name: "Slack" });

    server.state.teamsApp = NONE_FULL;
    await readAgain(view);
    await teamBox(ENGINEERING.name);
    // A bare click: a pointer press would dismiss the list by itself.
    fireEvent.click(screen.getByRole("button", { name: "Close Slack" }));
    expect(screen.queryByRole("dialog", { name: "Slack" })).toBeNull();
    await user.click(await teamBox(ENGINEERING.name));

    expect((await teamBox(ENGINEERING.name)).getAttribute("aria-checked")).toBe(
      "true",
    );
  });

  it("offers no Teams settings button on a server without places.list", async () => {
    const server = teamsServer(CONNECTED, { places: null });
    const view = open(server);

    await screen.findByText("@Reviewer");
    await waitForTeams(() => {
      expect(opsOf(server, "places.list")).toHaveLength(1);
      expect(view.queryClient.isFetching()).toBe(0);
    });

    expect(screen.queryByRole("button", { name: "Teams settings" })).toBeNull();
  });
});

describe("removing a bot from Teams", () => {
  const dialog = () => screen.findByRole("dialog", { name: /^Remove @/ });

  it("asks first, sends the app it saw, and doesn't add the bot again", async () => {
    const server = teamsServer(CONNECTED, {
      onTeamsWrite: () => NONE_EACH,
    });
    const user = setupConnectorUser();
    open(server);

    await choose(user, "Remove from Teams");
    const question = await dialog();
    expect(
      within(question).getByText(
        "It leaves Engineering and Marketing. Added again, it starts with no teams.",
      ),
    ).not.toBeNull();
    expect(writes(server)).toEqual([]);
    await user.click(within(question).getByRole("button", { name: "Remove" }));

    await connectTeams();
    expect(writes(server)).toEqual([
      {
        op: "teams-app.disconnect",
        write: { ...BOT, installKey: INSTALL_KEY },
      },
    ]);
  });

  it.each([
    {
      when: "with less access",
      app: { ...CONNECTED, access: "each" as const },
    },
    { when: "once the sign-in ended", app: CONNECTED },
  ])("says the app stays $when", async ({ app }) => {
    cloud.connection = {
      state: "connected",
      access: "full",
      organization: "Acme",
      fullAsked: null,
      signIn: { reason: "ended", name: null, request: null },
    };
    const user = setupConnectorUser();
    open(teamsServer(app, {}));
    await openMenu(user);
    // The connection has answered once the teams can no longer be changed.
    await waitForTeams(() =>
      expect(
        screen.queryByRole("menuitem", { name: "Change teams" }),
      ).toBeNull(),
    );
    await user.click(
      screen.getByRole("menuitem", { name: "Remove from Teams" }),
    );

    expect(
      within(await dialog()).getByText(
        "It stops answering in Engineering and Marketing. Its app stays there until an admin deletes it.",
      ),
    ).not.toBeNull();
  });
});

it("keeps the Teams menu and Listening for a bot editor outside its environment", async () => {
  cloud.connectionRead = Promise.resolve({
    status: 404,
    text: JSON.stringify({ code: "environment_not_found" }),
  });
  const user = setupConnectorUser();
  const server = teamsServer(CONNECTED, { places: placesPage({}) });
  const view = open(server);
  await screen.findByText("@Reviewer");
  await waitForTeams(() => {
    expect(
      cloud.sent.some((request) => request.url.endsWith("/teams/connection")),
    ).toBe(true);
    expect(view.queryClient.isFetching()).toBe(0);
  });
  view.rerender(OPTIONS, server);
  await openMenu(user);
  expect(
    screen.getAllByRole("menuitem").map((item) => item.textContent),
  ).toEqual(["Copy @Reviewer", "Change teams", "Remove from Teams"]);
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("button", { name: "Teams settings" }));
  await screen.findByRole("dialog", { name: "Listening in Teams" });
});

describe("a bot without a Teams app maker", () => {
  it.each(["full", "each"] as const)(
    "keeps only Open, Copy and Remove with %s access and hides the row after removal",
    async (access) => {
      cloud.connection = { state: "unavailable" };
      const server = teamsServer(
        { ...CONNECTED, access },
        {
          places: placesPage({}),
          onTeamsWrite: () => ({ state: "unavailable" }),
        },
      );
      const user = setupConnectorUser();
      const view = open(server);
      await screen.findByText("@Reviewer");
      await screen.findByRole("button", { name: "Open in Teams" });
      expect(
        screen.queryByRole("button", { name: "Teams settings" }),
      ).toBeNull();
      await openMenu(user);
      expect(
        screen.getAllByRole("menuitem").map((item) => item.textContent),
      ).toEqual(["Copy @Reviewer", "Remove from Teams"]);
      await user.click(
        screen.getByRole("menuitem", { name: "Remove from Teams" }),
      );
      const dialog = await screen.findByRole("dialog", { name: /^Remove @/ });
      expect(dialog.textContent).toContain("Its app stays there");
      await user.click(within(dialog).getByRole("button", { name: "Remove" }));

      await waitForTeams(() => {
        expect(writes(server)).toEqual([
          {
            op: "teams-app.disconnect",
            write: { ...BOT, installKey: INSTALL_KEY },
          },
        ]);
        expect(view.queryClient.isMutating()).toBe(0);
        expect(screen.queryByText("@Reviewer")).toBeNull();
      });
      expect(screen.queryByRole("button", { name: "Add to Teams" })).toBeNull();
    },
  );

  it.each([
    ["submitted", "Waiting for a Teams admin", "Cancel"],
    ["submitted-refused", "A Teams admin turned this down.", "Dismiss"],
  ])("keeps the existing way out for %s", async (page, line, label) => {
    cloud.connection = { state: "unavailable" };
    const server = teamsServer(TEAMS_PAGE_STATES[page].app, {
      onTeamsWrite: () => ({ state: "unavailable" }),
    });
    const user = setupConnectorUser();
    open(server);

    await screen.findByText(line);
    await waitForTeams(() => {
      expect(screen.queryByRole("button", { name: "Copy request" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Send again" })).toBeNull();
    });
    await user.click(screen.getByRole("button", { name: label }));
    expect(writes(server)).toEqual([
      {
        op: "teams-app.disconnect",
        write: { ...BOT, installKey: INSTALL_KEY },
      },
    ]);
  });

  // Opening the menu closes the list, so watch each across the same reads.
  it.each(["list", "menu"])(
    "keeps the %s through a pending and failed read until Teams is unavailable",
    async (watch) => {
      const user = setupConnectorUser();
      const server = teamsServer(CONNECTED, {});
      const view = open(server);
      if (watch === "list") {
        await choose(user, "Change teams");
        await teamBox(ENGINEERING.name);
      } else {
        await openMenu(user);
        await screen.findByRole("menuitem", { name: "Change teams" });
      }
      const shown = () =>
        watch === "list"
          ? screen.queryByRole("dialog", { name: "Teams with @Reviewer" })
          : screen.queryByRole("menuitem", { name: "Change teams" });
      const read = Promise.withResolvers<EnvironmentTransportAnswer>();
      cloud.connectionRead = read.promise;
      const refresh = view.queryClient.refetchQueries({
        predicate: (query) => query.queryKey.at(-1) === "teams-connection",
      });
      try {
        await waitForTeams(() =>
          expect(
            cloud.sent.filter((request) =>
              request.url.endsWith("/teams/connection"),
            ),
          ).toHaveLength(2),
        );
        view.rerender(OPTIONS, server);
        expect(shown()).not.toBeNull();
      } finally {
        read.resolve({ status: 503, text: "{}" });
        await act(() => refresh);
      }
      view.rerender(OPTIONS, server);
      expect(shown()).not.toBeNull();

      cloud.connectionRead = null;
      cloud.connection = { state: "unavailable" };
      await readAgain(view);
      await waitForTeams(() => expect(shown()).toBeNull());
      if (watch === "menu")
        expect(
          screen.getByRole("menuitem", { name: "Remove from Teams" }),
        ).not.toBeNull();
    },
  );
});

describe("which Teams row a bot has", () => {
  /**
   * A server whose shared app lists Teams with the bot's mentions: `answers`
   * says whether the bot answers there as saved.
   */
  const shared = (answers: boolean) => ({
    descriptors: [{ ...UNCONNECTED_GITHUB, provider: "jira" as const }],
    chatMentions: [
      {
        ...chatMention("teams"),
        state: answers ? ("everywhere" as const) : ("removed" as const),
      },
    ],
  });
  const sharedRow = () => screen.queryByRole("switch", { name: "Teams" });

  it("retries the shared Teams mention beside the connected own app", async () => {
    const server = teamsServer(CONNECTED, shared(true));
    const { queryClient } = open(server);
    await screen.findByRole("switch", { name: "Teams" });
    await screen.findByText("@Reviewer");
    server.state.chatMentions = [];
    server.state.mentionsFailed = ["teams"];
    await act(() => queryClient.invalidateQueries());
    await waitForTeams(() => expect(sharedRow()).toBeNull());
    expect(screen.getByText("@Reviewer")).toBeTruthy();
    expect(screen.getByText("Couldn't load Teams.")).toBeTruthy();
    const own = opsOf(server, "teams-app.get").length;
    server.state.chatMentions = shared(true).chatMentions;
    server.state.mentionsFailed = [];
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByRole("switch", { name: "Teams" });
    expect(opsOf(server, "teams-app.get")).toHaveLength(own);
  });

  it("keeps the shared app's row where the server has no apps for bots", async () => {
    open(createServer({ channels: [], ...shared(false) }));

    expect(await screen.findByRole("switch", { name: "Teams" })).not.toBeNull();
  });

  it("keeps the shared app's row, with its own app behind Add, for a bot that answers there", async () => {
    const user = setupConnectorUser();
    open(teamsServer(NONE_FULL, shared(true)));

    await screen.findByRole("switch", { name: "Teams" });
    await user.click(screen.getByRole("button", { name: "Add" }));

    expect(await connectTeams()).not.toBeNull();
  });

  it("shows a bot that doesn't answer in the shared app only its own row", async () => {
    open(teamsServer(CONNECTED, shared(false)));

    await screen.findByText("@Reviewer");
    // Listed by the same read as the shared app's Teams.
    await screen.findByRole("button", { name: "Add" });

    expect(sharedRow()).toBeNull();
  });

  it("offers Retry when the read failed", async () => {
    const server = teamsServer(CONNECTED, {
      teamsAppFailure: { kind: "unavailable" },
    });
    const user = setupConnectorUser();
    open(server);
    await screen.findByText("Couldn't load.");

    server.state.teamsAppFailure = null;
    await user.click(screen.getByRole("button", { name: "Retry" }));

    await screen.findByText("@Reviewer");
  });

  it.each(["forbidden", "not_found"] as const)(
    "draws no load error or Retry when teams-app.get is refused with %s",
    async (kind) => {
      const server = teamsServer(CONNECTED, {
        teamsAppFailure: { kind },
      });
      const view = open(server);

      await waitForTeams(() => {
        expect(opsOf(server, "teams-app.get")).toHaveLength(1);
        expect(view.queryClient.isFetching()).toBe(0);
      });

      expect(screen.queryByText("Couldn't load.")).toBeNull();
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    },
  );

  it("reads an asked bot again on a window focus, with no clock moved", async () => {
    beginTeamsAdding(environmentId, BOT);
    const server = teamsServer(ASKED, {});
    open(server);
    await screen.findByText("Waiting for a Global admin");

    server.state.teamsApp = { ...ASKED, answer: "refused" };
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    await screen.findByText("Request turned down");
  });

  it("does not read a connected bot that is all well on a window focus", async () => {
    const server = teamsServer(CONNECTED, {});
    const view = open(server);
    await screen.findByText("@Reviewer");
    await waitForTeams(() => expect(view.queryClient.isFetching()).toBe(0));

    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    // The channel list is read on every return.
    await waitForTeams(() => {
      expect(opsOf(server, "channels.list")).toHaveLength(2);
      expect(view.queryClient.isFetching()).toBe(0);
    });

    expect(opsOf(server, "teams-app.get")).toHaveLength(1);
  });

  it.each([
    {
      when: "Teams still shows an older name",
      initial: TEAMS_PAGE_STATES["name-differs"].app,
      ready: () => screen.findByText("Teams still shows @Code reviewer"),
      next: CONNECTED,
      then: "@Reviewer",
    },
    {
      when: "Teams isn't connected yet",
      initial: NOT_CONNECTED,
      ready: () => connectTeams(),
      next: CONNECTED,
      then: "@Reviewer",
    },
    {
      when: "an administrator hasn't answered",
      initial: ASKED,
      ready: () => screen.findByText("Waiting for a Global admin"),
      next: { ...ASKED, answer: "refused" as const },
      then: "Request turned down",
    },
  ])("polls every 60 s while $when", async ({ initial, ready, next, then }) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    if (initial === ASKED) beginTeamsAdding(environmentId, BOT);
    const server = teamsServer(initial, {});
    open(server);
    await ready();

    server.state.teamsApp = next;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });

    await screen.findByText(then);
  });

  it("has Open in Teams only behind the menu while the row offers a request to copy", async () => {
    const app = TEAMS_PAGE_STATES["name-asked"].app;
    const user = setupConnectorUser();
    open(teamsServer(app, {}));

    await screen.findByRole("button", { name: "Copy request" });
    expect(screen.queryByRole("button", { name: "Open in Teams" })).toBeNull();
    await openMenu(user);

    expect(
      await screen.findByRole("menuitem", { name: "Open in Teams" }),
    ).not.toBeNull();
  });
});
