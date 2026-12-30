import { ROW, mountAtlassian, prepared } from "./jira-bots-test-support";
import { setupConnectorUser } from "@/__tests__/connector-user";
import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { JiraAppWorld } from "@/__tests__/browser/jira-app-world";
import { useBotSettingsDialogStore } from "@/components/task-bots/bot-settings-dialog-store";
import { botConnectorQueryKeys } from "@/lib/query-keys";
import { withJiraBots } from "../connector-list-model";
import {
  disconnectRoute,
  press,
  settled,
} from "./environment-connectors-plain-row-support";
import {
  connectorNamed,
  menuOf,
  rowButton,
  standingOf,
} from "./connector-list-test-support";

const SITE = "https://acme.atlassian.net";
const SECOND_SITE = "https://acme-labs.atlassian.net";

/** Two bots already in Jira, one in each of `sites`. */
function worldWithBots(sites: readonly [string, string]): JiraAppWorld {
  const world = new JiraAppWorld();
  world.bots.forEach((bot, index) => {
    world.move(bot.title, "connected");
    if (bot.jiraApp.state !== "connected") throw new Error("not connected");
    bot.jiraApp = {
      ...bot.jiraApp,
      siteUrl: sites[index],
      manageUrl: `https://admin.atlassian.com/s/cloud-${String(index)}`,
    };
  });
  return world;
}

describe("Atlassian with bots in Jira", () => {
  it.each(["before", "after"])(
    "keeps the Jira count when the open list recovers %s shared usage settles",
    async (order) => {
      const usage =
        order === "before" ? Promise.withResolvers<void>() : undefined;
      const world = new JiraAppWorld();
      world.move("Reviewer", "connected");
      const page = await mountAtlassian({
        row: {
          jiraBots: { count: 1, siteUrls: [SITE] },
          tools: "none",
          shared: "none",
        },
        world,
        role: "editor",
        botsFail: true,
        usageAfter: usage?.promise,
      });
      const jiraAppReads = () =>
        page.client.requests.filter(({ op }) => op === "jira-apps.list").length;

      await waitFor(() => expect(jiraAppReads()).toBe(3));
      const row = connectorNamed(ROW);
      const count = within(row).getByRole("button", { name: "1 bot" });
      expect(count).toBeTruthy();

      await setupConnectorUser().click(count);

      await waitFor(() => expect(jiraAppReads()).toBe(6));
      expect(within(row).getByText("Couldn't load your bots.")).toBeTruthy();
      expect(within(row).getByRole("button", { name: "Retry" })).toBeTruthy();
      expect(within(row).getByRole("button", { name: "1 bot" })).toBe(count);
      expect(count.getAttribute("aria-expanded")).toBe("true");

      page.client.botsFail = false;
      await setupConnectorUser().click(
        within(row).getByRole("button", { name: "Retry" }),
      );

      expect(
        await within(row).findByRole("button", { name: "Edit Reviewer" }),
      ).toBeTruthy();
      expect(within(row).getByRole("button", { name: "1 bot" })).toBe(count);
      expect(count.getAttribute("aria-expanded")).toBe("true");
      if (usage !== undefined) {
        expect(page.client.requests.some(({ op }) => op === "usage.list")).toBe(
          true,
        );
        usage.resolve();
        await settled(page.harness);
        expect(within(row).getByRole("button", { name: "1 bot" })).toBe(count);
        expect(
          within(row).getByRole("button", { name: "Edit Reviewer" }),
        ).toBeTruthy();
      }
    },
  );

  it("doesn't show a partial count when Jira apps fail beside shared-connection bots", async () => {
    const page = await mountAtlassian({
      row: {
        jiraBots: { count: 1, siteUrls: [SITE] },
        tools: "none",
        shared: "working",
      },
      world: new JiraAppWorld(),
      role: "editor",
      botsFail: true,
      sharedBots: [
        {
          taskId: "task-1",
          botOwnerKey: "owner-shared",
          botChatId: "chat-shared",
          title: "Shared Jira bot",
        },
      ],
    });

    await waitFor(() =>
      expect(
        page.client.requests.filter(({ op }) => op === "jira-apps.list"),
      ).toHaveLength(3),
    );
    const row = connectorNamed(ROW);
    expect(within(row).queryByRole("button", { name: "1 bot" })).toBeNull();
    expect(within(row).getByText("Bot count unavailable")).toBeTruthy();
  });

  it("names the shared connection's bots beside those it only counts", async () => {
    await mountAtlassian({
      row: {
        jiraBots: { count: 0, siteUrls: [] },
        tools: "none",
        shared: "working",
      },
      world: new JiraAppWorld(),
      role: "editor",
      sharedBots: [
        {
          taskId: "task-1",
          botOwnerKey: "owner-shared",
          botChatId: "chat-shared",
          title: "Shared Jira bot",
        },
      ],
      sharedUnnamed: 3,
    });
    const row = connectorNamed(ROW);

    await setupConnectorUser().click(
      await within(row).findByRole("button", { name: "4 bots" }),
    );

    expect(within(row).getByText("Shared Jira bot")).toBeTruthy();
    expect(within(row).getByText("3 more bots")).toBeTruthy();
  });

  it("says the site and the number, with what Jira's menu holds", async () => {
    await mountAtlassian({
      row: {
        jiraBots: { count: 2, siteUrls: [SITE] },
        tools: "disconnected",
        shared: "none",
      },
      world: worldWithBots([SITE, SITE]),
      role: "editor",
    });

    expect(standingOf(connectorNamed(ROW))).toBe("Jira connected · acme");
    await waitFor(() => {
      expect(menuOf(connectorNamed(ROW))).toContain("Open Jira's apps");
    });
    expect(menuOf(connectorNamed(ROW))).toEqual([
      "Open Jira",
      "Open Jira's apps",
      "Connect tools",
      expect.stringMatching(/^Disconnect for /u),
    ]);
  });

  it("says so once the tools are connected too", async () => {
    await mountAtlassian({
      row: {
        jiraBots: { count: 2, siteUrls: [SITE] },
        tools: "connected",
        shared: "none",
      },
      world: worldWithBots([SITE, SITE]),
      role: "editor",
    });

    expect(standingOf(connectorNamed(ROW))).toBe(
      "Jira and tools connected · acme",
    );
  });

  it("counts the bots with their own name on the row's button", async () => {
    await mountAtlassian({
      row: {
        jiraBots: { count: 2, siteUrls: [SITE] },
        tools: "none",
        shared: "none",
      },
      world: worldWithBots([SITE, SITE]),
      role: "editor",
    });
    const user = setupConnectorUser();

    await user.click(await screen.findByRole("button", { name: "2 bots" }));

    expect(screen.getByRole("button", { name: "Edit Triage" })).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "Edit Reviewer" }));
    // Its app is set up on Channels, not on Triggers.
    expect(useBotSettingsDialogStore.getState().target).toMatchObject({
      initialTab: "channels",
    });
  });

  it("adds a bot of its own to those the shared read only counted", () => {
    const [named, unnamed] = worldWithBots([SITE, SITE]).bots;
    const shared = {
      environmentId: "env-a",
      installKey: null,
      connectedBy: null,
      connected: true,
      bots: [named],
      more: 5,
    };

    expect(withJiraBots(shared, "env-a", [named, unnamed])).toMatchObject({
      bots: [{ title: named.title }, { title: unnamed.title }],
      more: 5,
    });
  });

  it("counts a bot once that is in Jira both ways, beside those in it one way", async () => {
    const world = worldWithBots([SITE, SITE]);
    const page = await mountAtlassian({
      row: {
        jiraBots: { count: 2, siteUrls: [SITE] },
        tools: "none",
        shared: "working",
      },
      world,
      role: "editor",
    });
    const { taskId, botOwnerKey, botChatId, title } = world.bots[0];
    page.client.onShared = [
      { taskId, botOwnerKey, botChatId, title },
      {
        taskId: "task-1",
        botOwnerKey: "owner-9",
        botChatId: "chat-9",
        title: "On call",
      },
    ];

    await act(() => page.harness.queryClient.invalidateQueries());

    await setupConnectorUser().click(
      await screen.findByRole("button", { name: "3 bots" }),
    );
    expect(screen.getAllByRole("button", { name: /^Edit / })).toHaveLength(3);
  });

  /** The second bot is on its way, beside the first in Jira. */
  async function mountWithOneOnItsWay(canEdit: boolean) {
    const world = worldWithBots([SITE, SITE]);
    const [, waiting] = world.bots;
    world.move(waiting.title, "install");
    waiting.canEdit = canEdit;
    await mountAtlassian({
      row: {
        jiraBots: { count: 1, siteUrls: [SITE] },
        tools: "none",
        shared: "none",
      },
      world,
      role: "editor",
    });
    return waiting.title;
  }

  it("lists a bot on its way beside those in Jira and goes on with it", async () => {
    const title = await mountWithOneOnItsWay(true);
    const user = setupConnectorUser();
    const row = connectorNamed(ROW);
    expect(standingOf(row)).toBe("Jira connected · acme");

    await user.click(await screen.findByRole("button", { name: "2 bots" }));

    expect(screen.getAllByRole("button", { name: /^Edit / })).toHaveLength(1);
    expect(within(row).getByText("Waiting for a Jira admin")).toBeTruthy();
    await user.click(
      within(row).getByRole("button", {
        name: `Continue adding ${title} to Jira`,
      }),
    );
    expect(
      await screen.findByRole("dialog", { name: `Add ${title} to Jira` }),
    ).toBeTruthy();
  });

  it("leaves out a bot on its way that the person can't change", async () => {
    await mountWithOneOnItsWay(false);

    await setupConnectorUser().click(
      await screen.findByRole("button", { name: "1 bot" }),
    );

    expect(screen.getAllByRole("button", { name: /^Edit / })).toHaveLength(1);
    expect(screen.queryByText("Waiting for a Jira admin")).toBeNull();
  });

  it("counts nothing while the bots in Jira are still being read", async () => {
    const world = worldWithBots([SITE, SITE]);
    const page = await mountAtlassian({
      row: {
        jiraBots: { count: 2, siteUrls: [SITE] },
        tools: "none",
        shared: "working",
      },
      world,
      role: "editor",
    });
    page.client.onShared = [
      {
        taskId: "task-1",
        botOwnerKey: "owner-9",
        botChatId: "chat-9",
        title: "On call",
      },
    ];
    await act(() => page.harness.queryClient.invalidateQueries());
    await screen.findByRole("button", { name: "3 bots" });
    const read = Promise.withResolvers<void>();
    page.client.botsAfter = read.promise;

    act(() => {
      void page.harness.queryClient.resetQueries({
        queryKey: botConnectorQueryKeys.jiraAppBotsPrefix,
      });
    });

    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /\d bots?$/ })).toBeNull(),
    );
    read.resolve();
    await screen.findByRole("button", { name: "3 bots" });
  });

  it("says the bot count is unavailable while the shared connection can't be read", async () => {
    await mountAtlassian({
      row: {
        jiraBots: { count: 2, siteUrls: [SITE] },
        tools: "none",
        shared: "working",
      },
      world: worldWithBots([SITE, SITE]),
      role: "editor",
    });

    await waitFor(() =>
      expect(
        within(connectorNamed(ROW)).getByText("Bot count unavailable"),
      ).not.toBeNull(),
    );
    expect(screen.queryByRole("button", { name: /\d bots?$/ })).toBeNull();
  });

  it("names each site where there are two", async () => {
    await mountAtlassian({
      row: {
        jiraBots: { count: 2, siteUrls: [SITE, SECOND_SITE] },
        tools: "none",
        shared: "none",
      },
      world: worldWithBots([SITE, SECOND_SITE]),
      role: "editor",
    });

    await waitFor(() => {
      expect(menuOf(connectorNamed(ROW))).toEqual(
        expect.arrayContaining([
          "Open acme",
          "Open acme-labs",
          "Open Jira's apps · acme",
          "Open Jira's apps · acme-labs",
        ]),
      );
    });
  });

  it.each(["awaiting_approval", "broken"] as const)(
    "says setup isn't finished while the shared connection is %s",
    async (shared) => {
      const page = await mountAtlassian({
        row: {
          jiraBots: { count: 2, siteUrls: [SITE] },
          tools: "disconnected",
          shared,
        },
        world: worldWithBots([SITE, SITE]),
        role: "editor",
      });

      expect(standingOf(connectorNamed(ROW))).toBe("Setup not finished");
      expect(menuOf(connectorNamed(ROW))).not.toContain("Connect tools");
      await press(ROW, "Reconnect");

      expect(await prepared(page.prepares)).toHaveProperty(
        "selection.continueTo",
        "events",
      );
    },
  );

  it.each(["working", "ended"] as const)(
    "stays connected with a shared connection that is %s",
    async (shared) => {
      await mountAtlassian({
        row: {
          jiraBots: { count: 2, siteUrls: [SITE] },
          tools: "none",
          shared,
        },
        world: worldWithBots([SITE, SITE]),
        role: "editor",
      });

      expect(standingOf(connectorNamed(ROW))).toBe("Jira connected · acme");
    },
  );

  it("signs in for the tools alone from Connect tools", async () => {
    const page = await mountAtlassian({
      row: {
        jiraBots: { count: 2, siteUrls: [SITE] },
        tools: "disconnected",
        shared: "none",
      },
      world: worldWithBots([SITE, SITE]),
      role: "editor",
    });

    await press(ROW, "Connect tools");

    const body = await prepared(page.prepares);
    expect(body).toHaveProperty("selection.part", "tools");
    expect(body).not.toHaveProperty("selection.continueTo");
  });

  it.each([
    { scenario: "a failed usage read", usage: null, clause: "" },
    { scenario: "an older server", usage: {}, clause: "" },
    {
      scenario: "no triggers",
      usage: { jiraDisconnectTriggers: 0 },
      clause: "",
    },
    {
      scenario: "one trigger",
      usage: { jiraDisconnectTriggers: 1 },
      clause: ", and 1 trigger stops",
    },
    {
      scenario: "several triggers",
      usage: { jiraDisconnectTriggers: 3 },
      clause: ", and 3 triggers stop",
    },
  ])(
    "names the cost and disconnects once with $scenario",
    async ({ usage, clause }) => {
      const page = await mountAtlassian({
        row: {
          jiraBots: { count: 2, siteUrls: [SITE] },
          tools: "none",
          shared: "none",
        },
        world: worldWithBots([SITE, SITE]),
        role: "editor",
      });
      page.client.jiraUsage = usage;
      await act(() => page.harness.queryClient.invalidateQueries());
      const user = setupConnectorUser();
      page.harness.cloudResponses.set(disconnectRoute("atlassian"), () => ({
        status: 200,
        text: JSON.stringify({ status: "disconnected" }),
      }));
      await waitFor(() => {
        expect(menuOf(connectorNamed(ROW))).toContain("Open Jira's apps");
      });
      const disconnect = menuOf(connectorNamed(ROW)).find((label) =>
        label.startsWith("Disconnect"),
      );
      if (disconnect === undefined) throw new Error("no Disconnect");

      await press(ROW, disconnect);
      const asked = await screen.findByRole("dialog", {
        name: /^Disconnect Jira/u,
      });
      expect(asked.textContent).toContain(
        `Reviewer and Triage stop answering in Jira now${clause}. Their names stay in Jira's @ list until a Jira admin uninstalls them.`,
      );
      await user.dblClick(
        within(asked).getByRole("button", { name: "Disconnect" }),
      );

      await settled(page.harness);
      expect(
        page.harness.cloudRequests.filter(
          (request) =>
            request.method === "POST" && request.url.includes("disconnect"),
        ),
      ).toHaveLength(1);
    },
  );

  it("disables Add a bot while Atlassian is disconnecting", async () => {
    const page = await mountAtlassian({
      row: {
        jiraBots: { count: 2, siteUrls: [SITE] },
        tools: "none",
        shared: "none",
      },
      world: worldWithBots([SITE, SITE]),
      role: "editor",
    });
    const user = setupConnectorUser();
    const gate = Promise.withResolvers<void>();
    let reached = false;
    page.harness.cloudResponses.set(disconnectRoute("atlassian"), async () => {
      reached = true;
      await gate.promise;
      return {
        status: 200,
        text: JSON.stringify({ status: "disconnected" }),
      };
    });
    await waitFor(() => {
      expect(menuOf(connectorNamed(ROW))).toContain("Open Jira's apps");
    });
    const disconnect = menuOf(connectorNamed(ROW)).find((label) =>
      label.startsWith("Disconnect"),
    );
    if (disconnect === undefined) throw new Error("no Disconnect");

    await press(ROW, disconnect);
    const asked = await screen.findByRole("dialog", {
      name: /^Disconnect Jira/u,
    });
    await user.click(within(asked).getByRole("button", { name: "Disconnect" }));
    await waitFor(() => expect(reached).toBe(true));

    expect(rowButton(connectorNamed(ROW), "Add a bot")).toHaveProperty(
      "disabled",
      true,
    );

    gate.resolve();
    await settled(page.harness);
  });
});
