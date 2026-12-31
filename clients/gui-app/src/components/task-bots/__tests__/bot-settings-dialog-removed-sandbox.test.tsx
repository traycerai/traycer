import {
  HOST_ID,
  MENTIONED_JIRA,
  OWNER_ID,
  STORED,
  dialogState,
  host,
  openDialogAtTab,
  setupDialogChannelsHooks,
  writesSettled,
} from "./bot-settings-dialog-channels-support";
import {
  G1_ROW,
  GITHUB_DESCRIPTOR,
} from "./bot-settings-dialog-trigger-support";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SlackAppState } from "@traycer/protocol/environment/connector-slack-app";
import type { TaskHostRow } from "@traycer/protocol/host/task-host-summary";
import {
  buttonOf,
  createServer,
  DISABLED_SLACK,
  ENABLED_SLACK,
  gitlabBot,
  isChecked,
  opsOf,
  type Server,
  addTile,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  GITLAB_EVENTS,
  onGitlab,
  openRowMenu,
} from "@/components/task-bots/bot-channels/gitlab/__tests__/gitlab-test-support";
import {
  ALERTS,
  webhookServer,
} from "@/components/task-bots/bot-triggers/webhook/__tests__/webhook-server";
import { openService } from "@/components/task-bots/bot-triggers/__tests__/bot-triggers-test-support";
import type { TaskHostsView } from "@/hooks/epic/use-task-hosts-view";

const REMOVED = "This bot's sandbox was removed.";
const NOT_FOUND = { kind: "not_found" } as const;
const UNAVAILABLE = { kind: "unavailable" } as const;

const taskHosts = vi.hoisted(() => ({
  /** Null: the real read, which has no computer to ask here. */
  view: null as TaskHostsView | null,
}));

vi.mock("@/hooks/epic/use-task-hosts-view", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/epic/use-task-hosts-view")>();
  return {
    ...actual,
    useTaskHostsView: (epicId: string) => {
      const real = actual.useTaskHostsView(epicId);
      return taskHosts.view ?? real;
    },
  };
});

setupDialogChannelsHooks();

beforeEach(() => {
  taskHosts.view = null;
});

const SANDBOX: TaskHostRow = {
  hostId: HOST_ID,
  label: "Review sandbox",
  principal: { kind: "team", id: "team-1" },
  reach: "same_principal",
  sandboxEnd: null,
};
const REMOVED_SANDBOX: TaskHostRow = {
  ...SANDBOX,
  sandboxEnd: {
    state: "destroyed",
    destroyedAt: 1,
    cause: "verb",
    actor: "you",
    idleMinutes: null,
  },
};

function listed(...hosts: readonly TaskHostRow[]): TaskHostsView {
  return { kind: "hosts", hosts };
}

function serverOf(
  channelsFailure: Server["state"]["channelsFailure"],
  descriptorsFailure: Server["state"]["descriptorsFailure"],
): Server {
  return createServer({
    channelsFailure,
    descriptorsFailure,
    bindingsFailure: descriptorsFailure,
    webhooks: {
      ...webhookServer([]),
      failures:
        descriptorsFailure === null
          ? {}
          : { "webhooks.list": descriptorsFailure },
    },
  });
}

const SLACK_APP_KEY = "22222222-2222-4222-8222-222222222222";
const TELEGRAM = {
  provider: "telegram",
  state: "connected",
  installKey: "TG1",
  enabled: true,
  handle: "triage_bot",
} as const;

/** Slack, Jira mentions and a GitHub trigger; Discord offered. */
function connectedServer(): Server {
  return createServer({
    channels: [
      ENABLED_SLACK,
      { provider: "discord", state: "not_connected" },
      TELEGRAM,
    ],
    bindings: [STORED, G1_ROW],
    descriptors: [
      { ...GITHUB_DESCRIPTOR, installs: [GITHUB_DESCRIPTOR.installs[0]] },
      MENTIONED_JIRA,
      { ...GITHUB_DESCRIPTOR, provider: "gitlab", installs: [] },
    ],
    mentions: [{ provider: "jira", state: "everywhere", scopes: [] }],
    chatMentions: [],
  });
}

/** The sandbox goes while the settings are open; every read is sent again. */
async function removeSandbox(): Promise<void> {
  taskHosts.view = listed(REMOVED_SANDBOX);
  await act(async () => {
    await dialogState.queryClient.invalidateQueries();
  });
}

/** Empties Jira's mention name while the sandbox still exists. */
async function emptyMentionName() {
  taskHosts.view = listed(SANDBOX);
  const server = connectedServer();
  server.state.mentions = [
    {
      provider: "jira",
      state: "everywhere",
      scopes: [],
      names: [
        {
          installKey: "L1",
          scopeKey: null,
          mentionName: "Reviewer",
          workspaceKey: "a".repeat(64),
          workspaceLabel: "Acme",
          followsDisplayName: false,
        },
      ],
    },
  ];
  openDialogAtTab(server, OWNER_ID, false, "channels");
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Jira" }));
  const jira = await screen.findByRole("dialog", { name: "Jira" });
  await user.click(
    within(jira).getByRole("button", { name: "Edit mention name" }),
  );
  const field = await within(jira).findByRole("textbox", {
    name: "Mention name",
  });
  await user.clear(field);
  return { server, user };
}

function buttonNames(panel: HTMLElement): readonly string[] {
  return within(panel)
    .queryAllByRole("button")
    .map((button) =>
      (button.getAttribute("aria-label") ?? button.textContent).trim(),
    );
}

function showTriggers(): HTMLElement {
  act(() => {
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Triggers" }), {
      button: 0,
      ctrlKey: false,
    });
  });
  return screen.getByRole("tabpanel", { name: "Triggers" });
}

describe("a bot whose sandbox was removed", () => {
  it("says so on Channels and Triggers, with nothing to retry", async () => {
    taskHosts.view = listed(REMOVED_SANDBOX);
    openDialogAtTab(
      serverOf(NOT_FOUND, NOT_FOUND),
      OWNER_ID,
      false,
      "channels",
    );

    const channels = screen.getByRole("tabpanel", { name: "Channels" });
    await waitFor(() => expect(channels.textContent).toContain(REMOVED));
    expect(channels.textContent).not.toContain("Couldn't load");
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();

    const triggers = showTriggers();
    expect(triggers.textContent).toContain(REMOVED);
    expect(triggers.textContent).not.toContain("Couldn't load");
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("says so when nothing is connected, and offers nothing", async () => {
    taskHosts.view = listed(REMOVED_SANDBOX);
    const server = createServer({ channels: [], descriptors: [] });
    openDialogAtTab(server, OWNER_ID, false, "channels");

    const channels = screen.getByRole("tabpanel", { name: "Channels" });
    await waitFor(() => expect(channels.textContent).toBe(REMOVED));
    const triggers = showTriggers();
    expect(triggers.textContent).toBe(`Event triggers${REMOVED}`);
    expect(buttonNames(triggers)).toEqual([]);
  });

  it("offers no Telegram tile for a bot that isn't there yet", async () => {
    taskHosts.view = listed(REMOVED_SANDBOX);
    const server = createServer({
      channels: [{ provider: "telegram", state: "not_connected" }],
      descriptors: [],
    });
    openDialogAtTab(server, OWNER_ID, false, "channels");

    await waitFor(() => {
      expect(opsOf(server, "telegram.get")).toHaveLength(1);
      expect(dialogState.queryClient.isFetching()).toBe(0);
    });

    const channels = screen.getByRole("tabpanel", { name: "Channels" });
    expect(channels.textContent).toBe(REMOVED);
    expect(buttonNames(channels)).toEqual([]);
  });

  it("keeps the line once the last connection is removed, without writing to the bot's computer", async () => {
    taskHosts.view = listed(REMOVED_SANDBOX);
    host.methods.add("epic.setChatAppearance");
    host.appearanceUpdated = false;
    const server = createServer({ channels: [ENABLED_SLACK] });
    openDialogAtTab(server, OWNER_ID, false, "channels");
    const user = userEvent.setup();

    const channels = screen.getByRole("tabpanel", { name: "Channels" });
    const slack = await within(channels).findByRole("switch", {
      name: "Slack",
    });
    await user.click(slack);

    await waitFor(() =>
      expect(opsOf(server, "channels.update")[0]?.write).toMatchObject({
        provider: "slack",
        enabled: false,
        handle: null,
      }),
    );
    await writesSettled();
    await waitFor(() =>
      expect(within(channels).queryByRole("switch")).toBeNull(),
    );
    expect(channels.textContent).toContain(REMOVED);
    expect(host.appearanceWrites).toBe(0);
  });

  it("lists what is connected to remove, and offers nothing to add", async () => {
    taskHosts.view = listed(REMOVED_SANDBOX);
    const server = connectedServer();
    openDialogAtTab(server, OWNER_ID, false, "channels");
    const user = userEvent.setup();

    const channels = screen.getByRole("tabpanel", { name: "Channels" });
    await within(channels).findByRole("button", { name: "Jira" });
    expect(channels.textContent).toContain(REMOVED);
    expect(buttonNames(channels)).toEqual([
      "Slack",
      "Copy @triage-bot",
      "More for Telegram",
      "Jira",
    ]);

    await user.click(
      within(channels).getByRole("switch", { name: "Telegram" }),
    );
    await waitFor(() =>
      expect(opsOf(server, "channels.update")).toHaveLength(1),
    );
    await writesSettled();

    fireEvent.click(within(channels).getByRole("button", { name: "Slack" }));
    const slack = await screen.findByRole("dialog", { name: "Slack" });
    for (const name of ["Add channel", "Edit handle", /^Starts on for/])
      expect(
        buttonOf(within(slack).getByRole("button", { name })).disabled,
      ).toBe(true);
    await user.click(
      await within(slack).findByRole("button", { name: "Remove #general" }),
    );
    await waitFor(() =>
      expect(opsOf(server, "bindings.remove")).toHaveLength(1),
    );
    await writesSettled();

    fireEvent.click(within(channels).getByRole("button", { name: "Jira" }));
    const jira = await screen.findByRole("dialog", { name: "Jira" });
    expect(
      buttonOf(
        within(jira).getByRole("button", {
          name: "All connected projects",
        }),
      ).disabled,
    ).toBe(true);
    const mentions = within(channels).getByRole("switch", { name: "Jira" });
    await user.click(mentions);
    await waitFor(() =>
      expect(opsOf(server, "mentions.update")).toHaveLength(1),
    );
    await writesSettled();

    const triggers = showTriggers();
    expect(triggers.textContent).toContain(REMOVED);
    const remove =
      "Remove GitHub (acme-org), 1 repository · Push, Branch: main";
    expect(buttonNames(triggers)).toEqual([remove]);
    expect(within(triggers).queryByRole("switch")).toBeNull();
    await user.click(within(triggers).getByRole("button", { name: remove }));

    await waitFor(() =>
      expect(
        opsOf(server, "bindings.remove").map((op) => op.query.bindingId),
      ).toEqual(expect.arrayContaining([STORED.id, G1_ROW.id])),
    );
    expect(opsOf(server, "mentions.update")).toHaveLength(1);
    expect(opsOf(server, "channels.update").map((op) => op.write)).toEqual([
      expect.objectContaining({ provider: "telegram", enabled: false }),
    ]);
  });

  it.each<SlackAppState>([
    {
      state: "connected",
      installKey: SLACK_APP_KEY,
      name: "Triage Bot",
      openUrl: "https://slack.com/app_redirect?app=A1&team=T1",
    },
    { state: "waiting", installKey: SLACK_APP_KEY },
  ])("removes its own Slack app while $state", async (slackApp) => {
    taskHosts.view = listed(REMOVED_SANDBOX);
    const server = createServer({
      channels: [DISABLED_SLACK],
      slackApp,
      onSlackAppDisconnect: () => ({ state: "unavailable" }),
    });
    openDialogAtTab(server, OWNER_ID, false, "channels");
    const user = userEvent.setup();

    const channels = screen.getByRole("tabpanel", { name: "Channels" });
    if (slackApp.state === "connected") {
      await user.click(
        await within(channels).findByRole("button", { name: "More for Slack" }),
      );
      await user.click(
        await screen.findByRole("menuitem", { name: "Remove from Slack" }),
      );
      await user.click(await screen.findByRole("button", { name: "Remove" }));
    } else {
      await user.click(
        await within(channels).findByRole("button", { name: "Cancel" }),
      );
    }

    await waitFor(() =>
      expect(
        opsOf(server, "slack-app.disconnect").map((op) => op.write.installKey),
      ).toEqual([SLACK_APP_KEY]),
    );
    await waitFor(() =>
      expect(within(channels).queryByText("Slack")).toBeNull(),
    );
    expect(channels.textContent).toContain(REMOVED);
    expect(within(channels).queryByRole("switch")).toBeNull();
  });

  it("still removes the bot from GitLab, and offers no new name", async () => {
    taskHosts.view = listed(REMOVED_SANDBOX);
    const server = createServer({
      channels: [],
      descriptors: [GITLAB_EVENTS],
      gitlab: onGitlab(gitlabBot({})),
    });
    openDialogAtTab(server, OWNER_ID, false, "channels");
    const user = userEvent.setup();

    const menu = await openRowMenu(user);
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual(["Copy @reviewer-acme", "Remove from GitLab"]);
    await user.click(
      within(menu).getByRole("menuitem", { name: "Remove from GitLab" }),
    );
    await user.click(await screen.findByRole("button", { name: "Remove" }));

    await waitFor(() => expect(opsOf(server, "gitlab.remove")).toHaveLength(1));
  });

  it("offers no Slack app to connect", async () => {
    taskHosts.view = listed(REMOVED_SANDBOX);
    const server = createServer({
      channels: [DISABLED_SLACK, TELEGRAM],
      slackApp: { state: "none", refusal: null },
    });
    openDialogAtTab(server, OWNER_ID, false, "channels");

    const channels = screen.getByRole("tabpanel", { name: "Channels" });
    await within(channels).findByRole("button", { name: "More for Telegram" });
    await waitFor(() =>
      expect(within(channels).queryByText("Slack")).toBeNull(),
    );
    expect(opsOf(server, "slack-app.get")).not.toHaveLength(0);
    expect(
      within(channels).queryByRole("switch", { name: "Slack" }),
    ).toBeNull();
  });

  it("leaves out a service that is off", async () => {
    taskHosts.view = listed(REMOVED_SANDBOX);
    const server = connectedServer();
    server.state.channels = [DISABLED_SLACK, TELEGRAM];
    server.state.mentions = [
      { provider: "jira", state: "removed", scopes: [] },
    ];
    openDialogAtTab(server, OWNER_ID, false, "channels");

    const channels = screen.getByRole("tabpanel", { name: "Channels" });
    await within(channels).findByRole("button", { name: "More for Telegram" });
    await waitFor(() => expect(dialogState.queryClient.isFetching()).toBe(0));
    expect(buttonNames(channels)).toEqual(["More for Telegram"]);
    expect(within(channels).getAllByRole("switch")).toHaveLength(1);
  });

  it("keeps Telegram that is off, to be removed, with no switch", async () => {
    taskHosts.view = listed(REMOVED_SANDBOX);
    openDialogAtTab(
      createServer({
        channels: [ENABLED_SLACK, { ...TELEGRAM, enabled: false }],
      }),
      OWNER_ID,
      false,
      "channels",
    );

    const channels = screen.getByRole("tabpanel", { name: "Channels" });
    await within(channels).findByRole("button", { name: "More for Telegram" });
    expect(
      within(channels).queryByRole("switch", { name: "Telegram" }),
    ).toBeNull();
  });

  it("removes a webhook, and offers no new one", async () => {
    taskHosts.view = listed(REMOVED_SANDBOX);
    const server = createServer({
      channels: [],
      webhooks: webhookServer([ALERTS]),
    });
    openDialogAtTab(server, OWNER_ID, false, "triggers");
    const user = userEvent.setup();

    const triggers = screen.getByRole("tabpanel", { name: "Triggers" });
    const row = await within(triggers).findByRole("region", { name: "Alerts" });
    expect(within(row).queryByRole("switch")).toBeNull();
    await user.click(
      within(row).getByRole("button", { name: "More for Alerts" }),
    );
    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual(["Remove"]);
    await user.click(screen.getByRole("menuitem", { name: "Remove" }));
    await user.click(screen.getByRole("button", { name: "Remove" }));

    await waitFor(() =>
      expect(opsOf(server, "webhooks.remove")).toHaveLength(1),
    );
    await waitFor(() =>
      expect(
        within(triggers).queryByRole("region", { name: "Alerts" }),
      ).toBeNull(),
    );
    expect(
      within(triggers).queryByRole("button", { name: "Add by hand" }),
    ).toBeNull();
  });

  it("still offers everything while the sandbox is only offline", async () => {
    taskHosts.view = listed(SANDBOX);
    openDialogAtTab(connectedServer(), OWNER_ID, false, "channels");

    const channels = screen.getByRole("tabpanel", { name: "Channels" });
    await within(channels).findByRole("button", { name: "Add" });
    const connect = await addTile(userEvent.setup(), "Discord");
    expect(buttonOf(connect).disabled).toBe(false);
    const triggers = showTriggers();
    fireEvent.click(
      await within(triggers).findByRole("button", { name: "Add by hand" }),
    );
    expect(
      within(triggers).getByRole("button", { name: "Webhook" }),
    ).not.toBeNull();
    expect(screen.queryByText(REMOVED)).toBeNull();
  });

  it.each<[string, TaskHostsView | null]>([
    ["the task's computers cannot be read", null],
    ["the sandbox still exists, offline", listed(SANDBOX)],
    ["the task's computers are still loading", { kind: "none", pending: true }],
    [
      "the computer was not a sandbox",
      listed({ ...SANDBOX, label: null, principal: { kind: "user", id: "u" } }),
    ],
    ["the computer is gone from the list", listed()],
    [
      "another bot's sandbox was removed",
      listed({ ...REMOVED_SANDBOX, hostId: "host-other" }),
    ],
  ])("changes nothing when %s", async (_name, view) => {
    taskHosts.view = view;
    const server = serverOf(NOT_FOUND, NOT_FOUND);
    openDialogAtTab(server, OWNER_ID, false, "channels");

    const channels = screen.getByRole("tabpanel", { name: "Channels" });
    await waitFor(() => {
      expect(opsOf(server, "channels.list")).not.toHaveLength(0);
      expect(dialogState.queryClient.isFetching()).toBe(0);
    });
    expect(channels.textContent).toBe("");
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(showTriggers().textContent).toBe("Event triggers");
    expect(screen.queryByText(REMOVED)).toBeNull();
  });

  it.each([
    ["Channels", UNAVAILABLE, NOT_FOUND],
    ["descriptors", NOT_FOUND, UNAVAILABLE],
  ])(
    "keeps Retry beside the line while the %s read fails for another reason",
    async (_name, channelsFailure, descriptorsFailure) => {
      taskHosts.view = listed(REMOVED_SANDBOX);
      const server = serverOf(channelsFailure, descriptorsFailure);
      openDialogAtTab(server, OWNER_ID, false, "channels");

      await waitFor(() => {
        const failed =
          channelsFailure === UNAVAILABLE
            ? "channels.list"
            : "descriptors.list";
        expect(opsOf(server, failed)).toHaveLength(3);
      });
      expect(
        (await screen.findAllByRole("button", { name: "Retry" })).length,
      ).toBeGreaterThan(0);
      const channels = screen.getByRole("tabpanel", { name: "Channels" });
      expect(channels.textContent).toContain(REMOVED);
      expect(showTriggers().textContent).toContain(REMOVED);
    },
  );

  it("shows Telegram's load failure and Retry when mentions fail with not_found", async () => {
    taskHosts.view = listed(REMOVED_SANDBOX);
    const server = createServer({
      channels: [{ provider: "telegram", state: "not_connected" }],
      descriptors: [GITHUB_DESCRIPTOR],
      mentionsFailure: NOT_FOUND,
      telegramReadFailure: UNAVAILABLE,
    });
    openDialogAtTab(server, OWNER_ID, false, "channels");

    const channels = screen.getByRole("tabpanel", { name: "Channels" });
    const retry = await within(channels).findByRole("button", {
      name: "Retry",
    });
    expect(channels.textContent).toContain(REMOVED);
    expect(channels.textContent).toContain("Couldn't load Channels.");

    const user = userEvent.setup();
    const readsBefore = opsOf(server, "telegram.get").length;
    server.state.telegramReadFailure = null;
    await user.click(retry);

    await waitFor(() => {
      expect(opsOf(server, "telegram.get").length).toBeGreaterThan(readsBefore);
      expect(channels.textContent).not.toContain("Couldn't load Channels.");
    });
  });

  it("closes recent requests when the sandbox is removed and keeps it closed after restore", async () => {
    taskHosts.view = listed(SANDBOX);
    const server = createServer({
      channels: [],
      webhooks: webhookServer([ALERTS]),
    });
    openDialogAtTab(server, OWNER_ID, false, "triggers");
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "More for Alerts" }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Recent requests" }));
    await screen.findByRole("region", { name: "Alerts: recent requests" });

    await removeSandbox();

    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: "Alerts: recent requests" }),
      ).toBeNull(),
    );
    taskHosts.view = listed(SANDBOX);
    await act(async () => {
      await dialogState.queryClient.invalidateQueries();
    });

    expect(
      screen.queryByRole("region", { name: "Alerts: recent requests" }),
    ).toBeNull();
    expect(
      await screen.findByRole("button", { name: "More for Alerts" }),
    ).not.toBeNull();
  });

  it("keeps the line and offers nothing when a refresh fails", async () => {
    taskHosts.view = listed(REMOVED_SANDBOX);
    const server = connectedServer();
    openDialogAtTab(server, OWNER_ID, false, "channels");
    const channels = screen.getByRole("tabpanel", { name: "Channels" });
    await within(channels).findByRole("button", { name: "Jira" });

    server.state.descriptorsFailure = UNAVAILABLE;
    await removeSandbox();

    await within(channels).findByRole("button", { name: "Retry" });
    expect(channels.textContent).toContain(REMOVED);
    expect(buttonNames(channels)).toEqual([
      "Retry",
      "Slack",
      "Copy @triage-bot",
      "More for Telegram",
    ]);
    const triggers = showTriggers();
    expect(triggers.textContent).toContain(REMOVED);
    // The known trigger stays, and can't be removed until the list is read.
    const remove = within(triggers).getByRole("button", {
      name: /^Remove GitHub \(acme-org\), /,
    });
    expect(remove.hasAttribute("disabled")).toBe(true);
    expect(buttonNames(triggers)).toEqual([
      "Retry",
      remove.getAttribute("aria-label"),
    ]);
  });

  it("drops an unfinished new trigger, and a removal after that still goes out", async () => {
    taskHosts.view = listed(SANDBOX);
    const server = connectedServer();
    openDialogAtTab(server, OWNER_ID, false, "triggers");
    const user = userEvent.setup();
    const draft = await openService("GitHub (acme-org)");
    // Its branch is still missing, so this trigger alone would hold back Save.
    await user.click(within(draft).getByRole("checkbox", { name: "Push" }));

    await removeSandbox();

    await waitFor(() => expect(draft.isConnected).toBe(false));
    const triggers = screen.getByRole("tabpanel", { name: "Triggers" });
    await user.click(
      within(triggers).getByRole("button", {
        name: /^Remove GitHub \(acme-org\), /,
      }),
    );

    await waitFor(() =>
      expect(opsOf(server, "bindings.remove")).toHaveLength(1),
    );
    await writesSettled();
    expect(
      opsOf(server, "bindings.remove").map((op) => op.query.bindingId),
    ).toEqual([G1_ROW.id]);
    expect(opsOf(server, "bindings.create")).toEqual([]);
  });

  it("removes mentions whose name was left empty", async () => {
    const { server, user } = await emptyMentionName();

    await removeSandbox();
    const jira = screen.getByRole("switch", { name: "Jira" });
    await waitFor(() => expect(jira.hasAttribute("disabled")).toBe(false));
    await user.click(jira);
    expect(isChecked(jira)).toBe(false);

    await waitFor(() =>
      expect(opsOf(server, "mentions.update")).toHaveLength(1),
    );
    await writesSettled();
    expect(opsOf(server, "mention-name.update")).toEqual([]);
  });

  it("opens no trigger form, and still removes a stored trigger from its row", async () => {
    taskHosts.view = listed(REMOVED_SANDBOX);
    const server = createServer({
      descriptors: connectedServer().state.descriptors,
      bindings: [G1_ROW],
    });
    openDialogAtTab(server, OWNER_ID, false, "triggers");
    const triggers = screen.getByRole("tabpanel", { name: "Triggers" });
    const user = userEvent.setup();

    const remove = await within(triggers).findByRole("button", {
      name: /^Remove /,
    });
    expect(
      within(triggers).queryByRole("button", { name: /^Edit / }),
    ).toBeNull();
    expect(
      within(triggers).queryByRole("button", { name: "Add by hand" }),
    ).toBeNull();

    await user.click(remove);

    await waitFor(() => {
      expect(opsOf(server, "bindings.remove")).toMatchObject([
        { query: { bindingId: "g1" } },
      ]);
    });
  });

  it("does not offer to take the events from a trigger that also has a mention", async () => {
    taskHosts.view = listed(REMOVED_SANDBOX);
    const [github] = connectedServer().state.descriptors;
    const mention = {
      ...github.bindingSchema.triggers[0],
      kind: "comment.mention",
      label: "Mention",
      addressesBot: true,
      parameters: [],
    };
    const server = createServer({
      descriptors: [
        {
          ...github,
          bindingSchema: {
            ...github.bindingSchema,
            triggers: [...github.bindingSchema.triggers, mention],
          },
        },
      ],
      bindings: [
        {
          ...G1_ROW,
          triggers: [
            ...G1_ROW.triggers,
            { kind: "comment.mention", parameters: {} },
          ],
        },
      ],
    });
    openDialogAtTab(server, OWNER_ID, false, "triggers");
    const triggers = screen.getByRole("tabpanel", { name: "Triggers" });

    const remove = await within(triggers).findByRole("button", {
      name: /^Remove /,
    });
    expect(buttonOf(remove).disabled).toBe(true);
    expect(
      within(triggers).queryByRole("button", { name: /^Edit / }),
    ).toBeNull();
  });
});
