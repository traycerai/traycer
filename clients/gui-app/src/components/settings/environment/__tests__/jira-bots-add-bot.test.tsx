import {
  NO_BOTS,
  PICKER,
  ROW,
  SERVICES_ROUTE,
  TOOLS_ALONE,
  atlassianRow,
  isServerList,
  mountAtlassian,
  prepared,
  pressTile,
  waitingRow,
} from "./jira-bots-test-support";
import { setupConnectorUser } from "@/__tests__/connector-user";
import { act, screen, waitFor, within } from "@testing-library/react";
import { notifyManager } from "@tanstack/react-query";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { JiraAppWorld } from "@/__tests__/browser/jira-app-world";
import { botConnectorQueryKeys } from "@/lib/query-keys";
import { MCP_SERVERS_PATH } from "./environment-connectors-support";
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
  standingOf,
} from "./connector-list-test-support";

describe("Atlassian with no bot in Jira yet", () => {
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
