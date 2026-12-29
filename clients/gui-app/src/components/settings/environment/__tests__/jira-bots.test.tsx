import {
  ROW,
  atlassianRow,
  mountAtlassian,
  prepared,
} from "./jira-bots-test-support";
import { setupConnectorUser } from "@/__tests__/connector-user";
import { act, screen, waitFor, within } from "@testing-library/react";
import { notifyManager, type Query } from "@tanstack/react-query";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { JiraAppWorld } from "@/__tests__/browser/jira-app-world";
import { botConnectorQueryKeys } from "@/lib/query-keys";
import {
  CONNECTOR_SERVICES_PATH,
  MCP_SERVERS_PATH,
} from "./environment-connectors-support";
import {
  holdNext,
  press,
  rereadServices,
  settled,
} from "./environment-connectors-plain-row-support";
import {
  connectorNamed,
  isTile,
  offeredBy,
  rowButton,
  standingOf,
} from "./connector-list-test-support";

const PICKER = "Which bot should be in Jira?";
const SERVICES_ROUTE = `GET ${CONNECTOR_SERVICES_PATH}`;
const TOOLS_ALONE = "No bot, just let chats use Jira and Confluence";
const NO_BOTS = { count: 0, siteUrls: [] };

function isServerList({ queryKey }: Pick<Query, "queryKey">): boolean {
  return queryKey.includes("environment.configuration.mcpServers.list");
}

function pressTile(): void {
  const tile = rowButton(connectorNamed(ROW), "Connect");
  if (tile === undefined) throw new Error("no tile");
  act(() => tile.click());
}

/** Atlassian's row while it says `line`. */
async function waitingRow(line: string): Promise<HTMLElement> {
  await waitFor(() => expect(standingOf(connectorNamed(ROW))).toContain(line));
  return connectorNamed(ROW);
}

function openPart(): string | null | undefined {
  return screen.queryByRole("tab", { selected: true })?.textContent;
}

describe("Atlassian while a bot is on its way into Jira", () => {
  const WAITING = "Waiting for a Jira admin";
  const row = {
    jiraBots: NO_BOTS,
    tools: "disconnected",
    shared: "none",
  } as const;

  it("stands among the person's connectors and goes on with the one bot", async () => {
    const world = new JiraAppWorld();
    world.move("Reviewer", "install");
    const page = await mountAtlassian({ row, world, role: "editor" });
    const user = setupConnectorUser();
    await waitFor(() => expect(openPart()).toContain("Your connectors"));
    const waiting = await waitingRow(WAITING);
    expect(offeredBy(waiting)).toEqual([
      "Continue adding Reviewer to Jira",
      "Add a bot",
      "Connect tools",
    ]);

    await user.click(
      within(waiting).getByRole("button", {
        name: "Continue adding Reviewer to Jira",
      }),
    );

    await screen.findByRole("dialog", { name: "Add Reviewer to Jira" });
    await settled(page.harness);
    expect(
      page.client.requests.filter(({ op }) => op === "jira-app.connect"),
    ).toEqual([]);
  });

  it("becomes a row once its tile's window is closed, and a tile again after Cancel", async () => {
    const world = new JiraAppWorld();
    await mountAtlassian({ row, world, role: "editor" });
    const user = setupConnectorUser();
    pressTile();
    await user.click(
      await screen.findByRole("button", { name: "Add Reviewer to Jira" }),
    );
    const adding = await screen.findByRole("dialog", {
      name: "Add Reviewer to Jira",
    });
    await within(adding).findByText(
      "Press Get app and Install on Atlassian's page",
    );
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await waitFor(() => expect(openPart()).toContain("Your connectors"));
    const waiting = await waitingRow(WAITING);
    await waitFor(() =>
      expect(waiting.contains(document.activeElement)).toBe(true),
    );

    await user.click(
      within(waiting).getByRole("button", {
        name: "Continue adding Reviewer to Jira",
      }),
    );
    await user.click(
      await screen.findByRole("button", { name: "More for Jira" }),
    );
    await user.click(await screen.findByRole("menuitem", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(isTile(connectorNamed(ROW))).toBe(true));
  });

  it("shows the bot in Jira by itself, also while the services still count none", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onTestFinished(() => void vi.useRealTimers());
    const world = new JiraAppWorld();
    world.move("Reviewer", "install");
    await mountAtlassian({ row, world, role: "editor" });
    await waitingRow(WAITING);

    world.move("Reviewer", "connected");
    await act(() => vi.advanceTimersByTimeAsync(15_000));

    const connected = await waitingRow("Jira connected · acme");
    expect(offeredBy(connected)).toContain("Add a bot");
  });

  it("is no tile where a bot got into Jira after the services were read", async () => {
    const world = new JiraAppWorld();
    world.move("Reviewer", "connected");
    await mountAtlassian({ row, world, role: "editor" });

    await waitingRow("Jira connected · acme");
  });

  it("goes by the bots while the services count none", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onTestFinished(() => void vi.useRealTimers());
    const world = new JiraAppWorld();
    world.move("Reviewer", "connected");
    const { harness } = await mountAtlassian({ row, world, role: "editor" });
    await waitingRow("Jira connected · acme");

    // A quiet reread that fails keeps the answer from before.
    harness.cloudResponses.set(SERVICES_ROUTE, () => ({
      status: 503,
      text: "{}",
    }));
    await act(() => rereadServices(harness));
    await settled(harness);
    expect(isTile(connectorNamed(ROW))).toBe(false);

    world.move("Reviewer", "none");
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    await waitFor(() => expect(isTile(connectorNamed(ROW))).toBe(true));
  });

  it("doesn't move the person for a wait that another window began", async () => {
    const world = new JiraAppWorld();
    const { harness } = await mountAtlassian({ row, world, role: "editor" });
    const user = setupConnectorUser();
    pressTile();
    await screen.findByRole("button", { name: "Add Reviewer to Jira" });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await settled(harness);

    world.move("Reviewer", "install");
    await act(() =>
      harness.queryClient.refetchQueries({
        queryKey: botConnectorQueryKeys.jiraAppBotsPrefix,
      }),
    );
    const waiting = await waitingRow(WAITING);
    await settled(harness);

    expect(waiting.contains(document.activeElement)).toBe(false);
  });

  it("stays a tile for a bot the person can't change", async () => {
    const world = new JiraAppWorld();
    world.move("Reviewer", "install");
    world.bots[0].canEdit = false;
    const page = await mountAtlassian({ row, world, role: "editor" });
    await settled(page.harness);

    expect(
      page.client.requests.filter(({ op }) => op === "jira-apps.list"),
    ).toHaveLength(1);
    expect(isTile(connectorNamed(ROW))).toBe(true);
  });

  it("isn't read for someone who can't edit", async () => {
    const world = new JiraAppWorld();
    world.move("Reviewer", "install");
    const page = await mountAtlassian({ row, world, role: "viewer" });
    await settled(page.harness);

    expect(
      page.client.requests.filter(({ op }) => op === "jira-apps.list"),
    ).toEqual([]);
    expect(isTile(connectorNamed(ROW))).toBe(true);
  });
});

describe("Atlassian where no bot can be in Jira under its own name", () => {
  it("connects from the tile as it does today, asking no question", async () => {
    const page = await mountAtlassian({
      row: { jiraBots: null, tools: "disconnected", shared: "none" },
      world: new JiraAppWorld(),
      role: "editor",
    });

    pressTile();

    expect(await prepared(page.prepares)).toHaveProperty(
      "selection.continueTo",
      "events",
    );
    expect(screen.queryByRole("dialog", { name: PICKER })).toBeNull();
  });

  it("leaves a connected row without Add a bot", async () => {
    await mountAtlassian({
      row: { jiraBots: null, tools: "none", shared: "working" },
      world: new JiraAppWorld(),
      role: "editor",
    });

    expect(offeredBy(connectorNamed(ROW))).not.toContain("Add a bot");
    expect(standingOf(connectorNamed(ROW))).toContain("Connected");
  });
});

describe("Atlassian with no bot in Jira yet", () => {
  it("offers Jira bots in the editable list’s order even if Jira returned them backwards", async () => {
    const world = new JiraAppWorld();
    const page = await mountAtlassian({
      row: { jiraBots: NO_BOTS, tools: "disconnected", shared: "none" },
      world,
      role: "editor",
    });
    const bots = world.bots.map(
      ({ taskId, botOwnerKey, botChatId, title }) => ({
        taskId,
        botOwnerKey,
        botChatId,
        title,
        taskTitle: "On call",
      }),
    );
    world.bots.reverse();
    const send = page.client.send.bind(page.client);
    vi.spyOn(page.client, "send").mockImplementation((request, origin) =>
      request.op === "bots.list"
        ? Promise.resolve({ kind: "ok", answer: { op: request.op, bots } })
        : send(request, origin),
    );
    pressTile();
    const dialog = await screen.findByRole("dialog", { name: PICKER });
    await within(dialog).findAllByText("On call");
    expect(
      within(dialog)
        .getAllByRole("button", { name: /^Add .* to Jira$/ })
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["Add Reviewer to Jira", "Add Triage to Jira"]);
  });

  it("asks which bot, adds it in the same window and closes once it is connected", async () => {
    const world = new JiraAppWorld();
    const page = await mountAtlassian({
      row: { jiraBots: NO_BOTS, tools: "disconnected", shared: "none" },
      world,
      role: "editor",
    });
    const user = setupConnectorUser();
    expect(isTile(connectorNamed(ROW))).toBe(true);
    pressTile();

    await screen.findByRole("dialog", { name: PICKER });
    await user.click(
      await screen.findByRole("button", { name: "Add Reviewer to Jira" }),
    );
    const adding = await screen.findByRole("dialog", {
      name: "Add Reviewer to Jira",
    });
    await within(adding).findByText(
      "Press Get app and Install on Atlassian's page",
    );
    world.move("Reviewer", "connected");
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      page.client.requests.filter(({ op }) => op === "jira-app.connect"),
    ).toHaveLength(1);
    expect(page.prepares()).toEqual([]);
  });

  it("shows where a bot on its way stands, and continues it", async () => {
    const world = new JiraAppWorld();
    world.move("Reviewer", "install");
    world.move("Triage", "confirm");
    world.bots.push({
      ...world.bots[0],
      botChatId: "chat-2",
      title: "Scout",
      jiraApp: { state: "unavailable" },
    });
    const page = await mountAtlassian({
      row: { jiraBots: NO_BOTS, tools: "disconnected", shared: "none" },
      world,
      role: "editor",
    });
    const user = setupConnectorUser();
    // What the person can answer comes first.
    const row = await waitingRow("Installed in acme.atlassian.net");
    expect(offeredBy(row)).toEqual(["Continue", "Add a bot", "Connect tools"]);
    await user.click(within(row).getByRole("button", { name: "Continue" }));

    const picker = await screen.findByRole("dialog", { name: PICKER });
    const reviewer = await within(picker).findByRole("button", {
      name: "Continue adding Reviewer to Jira",
    });
    expect(
      within(picker)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual([
      "New bot",
      expect.stringContaining("ReviewerWaiting for a Jira adminContinue"),
      expect.stringContaining("TriageInstalled in acme.atlassian.netContinue"),
      TOOLS_ALONE,
    ]);
    await user.click(reviewer);

    await screen.findByRole("dialog", { name: "Add Reviewer to Jira" });
    await settled(page.harness);
    expect(
      page.client.requests.filter(({ op }) => op === "jira-app.connect"),
    ).toEqual([]);
  });

  it("makes a new bot from the picker when there is none to add", async () => {
    const world = new JiraAppWorld();
    world.bots.length = 0;
    const page = await mountAtlassian({
      row: { jiraBots: NO_BOTS, tools: "disconnected", shared: "none" },
      world,
      role: "editor",
    });
    const user = setupConnectorUser();
    const tile = rowButton(connectorNamed(ROW), "Connect");
    pressTile();
    const picker = await screen.findByRole("dialog", { name: PICKER });
    const newBot = await within(picker).findByRole("button", {
      name: "New bot",
    });
    expect(
      within(picker).queryByText("There is no bot you can add."),
    ).toBeNull();

    await user.click(newBot);

    const taskChooser = await screen.findByRole("dialog", {
      name: "New bot for Jira",
    });
    expect(within(taskChooser).getByText("Choose a task")).toBeTruthy();
    // The window over it would hide the picker from a query by role.
    expect(picker.isConnected).toBe(false);
    await user.click(screen.getByRole("button", { name: "Ship the release" }));
    expect(screen.getByDisplayValue("Add yourself to Jira.")).toBeTruthy();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(tile);
    expect(
      page.client.requests.filter(({ op }) => op === "jira-app.connect"),
    ).toEqual([]);
  });

  it("keeps the picker's bots when reading them again fails", async () => {
    const page = await mountAtlassian({
      row: { jiraBots: NO_BOTS, tools: "none", shared: "none" },
      world: new JiraAppWorld(),
      role: "editor",
    });
    pressTile();
    await screen.findByRole("button", { name: "Add Reviewer to Jira" });
    const queryKey = botConnectorQueryKeys.jiraAppBotsPrefix;
    page.harness.queryClient.setQueryDefaults(queryKey, { retryDelay: 0 });
    page.client.botsFail = true;

    await act(() => page.harness.queryClient.invalidateQueries({ queryKey }));

    await screen.findByText("Couldn't load your bots.");
    expect(
      screen.getByRole("button", { name: "Add Reviewer to Jira" }),
    ).not.toBeNull();
  });

  it("keeps the window of a bot being added while the page can't reread", async () => {
    const world = new JiraAppWorld();
    const page = await mountAtlassian({
      row: { jiraBots: NO_BOTS, tools: "disconnected", shared: "none" },
      world,
      role: "editor",
    });
    const user = setupConnectorUser();
    pressTile();
    await user.click(
      await screen.findByRole("button", { name: "Add Reviewer to Jira" }),
    );
    const adding = await screen.findByRole("dialog", {
      name: "Add Reviewer to Jira",
    });
    await settled(page.harness);
    const { queryClient } = page.harness;
    queryClient.setDefaultOptions({
      ...queryClient.getDefaultOptions(),
      queries: { ...queryClient.getDefaultOptions().queries, retryDelay: 0 },
    });
    page.harness.cloudResponses.set(`GET ${MCP_SERVERS_PATH}`, () => ({
      status: 500,
      text: JSON.stringify({ code: "server_error" }),
    }));

    await act(() => queryClient.invalidateQueries());
    await settled(page.harness);

    expect(() => connectorNamed(ROW)).toThrow();
    expect(adding.isConnected).toBe(true);
    world.move("Reviewer", "connected");
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("starts today's sign-in for the tools alone, the events with it", async () => {
    const page = await mountAtlassian({
      row: { jiraBots: NO_BOTS, tools: "disconnected", shared: "none" },
      world: new JiraAppWorld(),
      role: "editor",
    });
    const user = setupConnectorUser();
    pressTile();

    await user.click(await screen.findByRole("button", { name: TOOLS_ALONE }));

    expect(await prepared(page.prepares)).toHaveProperty(
      "selection.continueTo",
      "events",
    );
    expect(screen.queryByRole("dialog", { name: PICKER })).toBeNull();
  });

  it("keeps a connected row and offers Add a bot on it", async () => {
    await mountAtlassian({
      row: { jiraBots: NO_BOTS, tools: "none", shared: "working" },
      world: new JiraAppWorld(),
      role: "editor",
    });
    const user = setupConnectorUser();
    expect(standingOf(connectorNamed(ROW))).toContain("Connected");

    await user.click(screen.getByRole("button", { name: "Add a bot" }));

    await screen.findByRole("dialog", { name: PICKER });
    expect(
      await screen.findByRole("button", { name: "Add Triage to Jira" }),
    ).not.toBeNull();
    // Nothing is left for today's sign-in to bring.
    expect(screen.queryByRole("button", { name: TOOLS_ALONE })).toBeNull();
  });

  it("goes straight to a new bot when nothing else is left to choose", async () => {
    const world = new JiraAppWorld();
    world.bots.length = 0;
    await mountAtlassian({
      row: { jiraBots: NO_BOTS, tools: "connected", shared: "working" },
      world,
      role: "editor",
    });
    const user = setupConnectorUser();
    const add = screen.getByRole("button", { name: "Add a bot" });

    await user.click(add);

    const newBot = await screen.findByRole("dialog", {
      name: "New bot for Jira",
    });
    // It takes presses a moment after it is drawn, and no press opened it.
    await waitFor(() => expect(newBot.style.pointerEvents).toBe("auto"));
    expect(screen.queryByText(PICKER)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Ship the release" }));
    expect(
      screen.getByDisplayValue("Add yourself to Jira, in Acme."),
    ).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(add);
  });

  it("asks with the bot that was made since the list was last read", async () => {
    const world = new JiraAppWorld();
    const made = world.bots.splice(0);
    const page = await mountAtlassian({
      row: { jiraBots: NO_BOTS, tools: "connected", shared: "working" },
      world,
      role: "editor",
    });
    page.harness.queryClient.setQueryDefaults(
      botConnectorQueryKeys.jiraAppBotsPrefix,
      { gcTime: Infinity },
    );
    const user = setupConnectorUser();
    await user.click(screen.getByRole("button", { name: "Add a bot" }));
    await screen.findByRole("dialog", { name: "New bot for Jira" });
    await user.keyboard("{Escape}");
    world.bots.push(...made);
    const read = Promise.withResolvers<void>();
    page.client.botsAfter = read.promise;

    await user.click(screen.getByRole("button", { name: "Add a bot" }));

    // The empty list from before is still known, and is not trusted.
    const picker = await screen.findByRole("dialog", { name: PICKER });
    await within(picker).findByRole("button", { name: "New bot" });
    await act(() => {
      read.resolve();
      return read.promise;
    });
    await within(picker).findByRole("button", { name: "Add Reviewer to Jira" });
    expect(screen.getByRole("dialog")).toBe(picker);
  });

  it("asks when a read under way makes the tools an answer", async () => {
    const world = new JiraAppWorld();
    world.bots.length = 0;
    const page = await mountAtlassian({
      row: { jiraBots: NO_BOTS, tools: "connected", shared: "working" },
      world,
      role: "editor",
    });
    const read = Promise.withResolvers<void>();
    page.harness.cloudResponses.set(SERVICES_ROUTE, async () => {
      await read.promise;
      return {
        status: 200,
        text: JSON.stringify({
          connectors: [
            atlassianRow({
              jiraBots: NO_BOTS,
              tools: "disconnected",
              shared: "working",
            }),
          ],
        }),
      };
    });
    const reread = rereadServices(page.harness);
    const user = setupConnectorUser();

    await user.click(screen.getByRole("button", { name: "Add a bot" }));

    const picker = await screen.findByRole("dialog", { name: PICKER });
    await within(picker).findByRole("button", { name: "New bot" });
    read.resolve();
    await reread;
    await within(picker).findByRole("button", { name: TOOLS_ALONE });
    expect(screen.getByRole("dialog")).toBe(picker);
  });

  it("asks while the servers are read again, then goes straight on", async () => {
    const world = new JiraAppWorld();
    world.bots.length = 0;
    const page = await mountAtlassian({
      row: { jiraBots: NO_BOTS, tools: "connected", shared: "working" },
      world,
      role: "editor",
    });
    const bots = Promise.withResolvers<void>();
    page.client.botsAfter = bots.promise;
    const user = setupConnectorUser();
    await user.click(screen.getByRole("button", { name: "Add a bot" }));
    const picker = await screen.findByRole("dialog", { name: PICKER });
    const servers = holdNext(page.harness, `GET ${MCP_SERVERS_PATH}`);
    const reread = page.harness.queryClient.invalidateQueries({
      predicate: isServerList,
    });
    await servers.asked();

    await act(() => {
      bots.resolve();
      return bots.promise;
    });

    await within(picker).findByRole("button", { name: "New bot" });
    expect(screen.getByRole("dialog")).toBe(picker);
    await act(() => {
      servers.release(null);
      return reread;
    });
    await screen.findByRole("dialog", { name: "New bot for Jira" });
  });

  it("asks when the servers' answer lands behind another read's", async () => {
    const world = new JiraAppWorld();
    world.bots.length = 0;
    const page = await mountAtlassian({
      row: { jiraBots: NO_BOTS, tools: "connected", shared: "working" },
      world,
      role: "editor",
    });
    const { queryClient } = page.harness;
    const bots = Promise.withResolvers<void>();
    page.client.botsAfter = bots.promise;
    const user = setupConnectorUser();
    await user.click(screen.getByRole("button", { name: "Add a bot" }));
    const picker = await screen.findByRole("dialog", { name: PICKER });
    const servers = holdNext(page.harness, `GET ${MCP_SERVERS_PATH}`);
    const reread = queryClient.invalidateQueries({ predicate: isServerList });
    await servers.asked();
    await act(() => {
      bots.resolve();
      return bots.promise;
    });

    // Its notice is on its way when the read ends, before the page has drawn.
    queryClient.setQueryData(["other-read"], 1);
    servers.release({ status: 200, text: JSON.stringify({ servers: [] }) });
    await reread;
    await new Promise<void>((resolve) => notifyManager.schedule(resolve));
    await settled(page.harness);

    expect(screen.getByRole("dialog")).toBe(picker);
  });

  it("asks when the servers' read ends before the page heard of it", async () => {
    const world = new JiraAppWorld();
    world.bots.length = 0;
    const page = await mountAtlassian({
      row: { jiraBots: NO_BOTS, tools: "connected", shared: "working" },
      world,
      role: "editor",
    });
    const { queryClient } = page.harness;
    const bots = Promise.withResolvers<void>();
    page.client.botsAfter = bots.promise;
    const user = setupConnectorUser();
    await user.click(screen.getByRole("button", { name: "Add a bot" }));
    const picker = await screen.findByRole("dialog", { name: PICKER });
    const botsRead = queryClient.getQueryCache().find({
      queryKey: botConnectorQueryKeys.jiraAppBotsPrefix,
      exact: false,
      fetchStatus: "fetching",
    })?.promise;
    expect(botsRead).toBeDefined();
    const asked = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<void>();
    page.harness.cloudResponses.set(`GET ${MCP_SERVERS_PATH}`, async () => {
      asked.resolve();
      await answer.promise;
      return { status: 200, text: JSON.stringify({ servers: [] }) };
    });

    // No turn in between, or the page would hear that the read has started.
    const reread = queryClient.invalidateQueries({ predicate: isServerList });
    await asked.promise;
    bots.resolve();
    await botsRead;
    answer.resolve();
    await reread;
    await new Promise<void>((resolve) => notifyManager.schedule(resolve));
    await settled(page.harness);

    expect(screen.getByRole("dialog")).toBe(picker);
  });

  it.each([
    ["the connectors", SERVICES_ROUTE],
    ["the servers", `GET ${MCP_SERVERS_PATH}`],
  ])("asks when %s couldn't be read again", async (_read, route) => {
    const world = new JiraAppWorld();
    world.bots.length = 0;
    const page = await mountAtlassian({
      row: { jiraBots: NO_BOTS, tools: "connected", shared: "working" },
      world,
      role: "editor",
    });
    const { queryClient } = page.harness;
    queryClient.setDefaultOptions({
      ...queryClient.getDefaultOptions(),
      queries: { ...queryClient.getDefaultOptions().queries, retryDelay: 0 },
    });
    const bots = Promise.withResolvers<void>();
    page.client.botsAfter = bots.promise;
    const user = setupConnectorUser();
    await user.click(screen.getByRole("button", { name: "Add a bot" }));
    const picker = await screen.findByRole("dialog", { name: PICKER });
    page.harness.cloudResponses.set(route, () => ({
      status: 500,
      text: JSON.stringify({ code: "server_error" }),
    }));
    await act(() =>
      queryClient.invalidateQueries({
        predicate: ({ queryKey }) => queryKey[0] !== "bot-connector-settings",
      }),
    );

    await act(() => {
      bots.resolve();
      return bots.promise;
    });

    await within(picker).findByRole("button", { name: "New bot" });
    expect(screen.getByRole("dialog")).toBe(picker);
  });

  it("offers no Add a bot to someone who can't edit", async () => {
    await mountAtlassian({
      row: { jiraBots: NO_BOTS, tools: "none", shared: "working" },
      world: new JiraAppWorld(),
      role: "viewer",
    });

    expect(screen.queryByRole("button", { name: "Add a bot" })).toBeNull();
  });

  it.each(["awaiting_approval", "broken"] as const)(
    "shows Setup not finished with Add a bot and Reconnect when shared Jira is %s",
    async (shared) => {
      const page = await mountAtlassian({
        row: { jiraBots: NO_BOTS, tools: "none", shared },
        world: new JiraAppWorld(),
        role: "editor",
      });
      const row = connectorNamed(ROW);

      expect(isTile(row)).toBe(false);
      expect(standingOf(row)).toBe("Setup not finished");
      expect(offeredBy(row)).toEqual(
        expect.arrayContaining(["Add a bot", "Reconnect"]),
      );

      await press(ROW, "Reconnect");

      expect(await prepared(page.prepares)).toHaveProperty(
        "selection.part",
        "events",
      );
    },
  );

  it("reads no per-bot status when opening the picker with waiting bots", async () => {
    const world = new JiraAppWorld();
    world.move("Reviewer", "install");
    world.move("Triage", "confirm");
    const page = await mountAtlassian({
      row: { jiraBots: NO_BOTS, tools: "none", shared: "none" },
      world,
      role: "editor",
    });

    const row = await waitingRow("Installed in acme.atlassian.net");
    act(() => within(row).getByRole("button", { name: "Continue" }).click());
    await screen.findByRole("button", {
      name: "Continue adding Reviewer to Jira",
    });
    await settled(page.harness);

    // One for the page and one for the picker.
    expect(
      page.client.requests.filter(({ op }) => op === "jira-apps.list"),
    ).toHaveLength(2);
    expect(
      page.client.requests.filter(({ op }) => op === "jira-app.get"),
    ).toEqual([]);
  });

  it("reads only the bot list when reopening the picker after staleTime", async () => {
    const realNow = Date.now.bind(Date);
    let offset = 0;
    const clock = vi
      .spyOn(Date, "now")
      .mockImplementation(() => realNow() + offset);
    const page = await mountAtlassian({
      row: { jiraBots: NO_BOTS, tools: "none", shared: "none" },
      world: new JiraAppWorld(),
      role: "editor",
    });
    const { queryClient } = page.harness;
    const defaults = queryClient.getDefaultOptions();
    queryClient.setDefaultOptions({
      ...defaults,
      queries: {
        ...defaults.queries,
        staleTime: 60_000,
        gcTime: 5 * 60_000,
      },
    });
    onTestFinished(() => {
      clock.mockRestore();
      queryClient.clear();
    });
    const user = setupConnectorUser();

    pressTile();
    await screen.findByRole("button", { name: "Add Reviewer to Jira" });
    await settled(page.harness);
    expect(
      page.client.requests.filter(({ op }) => op === "jira-apps.list"),
    ).toHaveLength(2);
    expect(
      page.client.requests.filter(({ op }) => op === "jira-app.get"),
    ).toEqual([]);

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    offset += 61_000;
    pressTile();
    await screen.findByRole("button", { name: "Add Reviewer to Jira" });
    await settled(page.harness);

    expect(
      page.client.requests.filter(({ op }) => op === "jira-apps.list"),
    ).toHaveLength(3);
    expect(
      page.client.requests.filter(({ op }) => op === "jira-app.get"),
    ).toEqual([]);
  });

  it("keeps the window open with Close when Connect answers unavailable", async () => {
    const world = new JiraAppWorld();
    world.connectAnswers = "unavailable";
    await mountAtlassian({
      row: { jiraBots: NO_BOTS, tools: "none", shared: "none" },
      world,
      role: "editor",
    });
    const user = setupConnectorUser();
    pressTile();

    await user.click(
      await screen.findByRole("button", { name: "Add Reviewer to Jira" }),
    );
    const adding = await screen.findByRole("dialog", {
      name: "Add Reviewer to Jira",
    });
    await within(adding).findByText(
      "Reload the page to see where this bot is.",
    );
    const close = within(adding)
      .getAllByRole("button", { name: "Close" })
      .find((button) => button.dataset.slot === "button");
    if (close === undefined) throw new Error("no footer Close button");
    await user.click(close);

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});
