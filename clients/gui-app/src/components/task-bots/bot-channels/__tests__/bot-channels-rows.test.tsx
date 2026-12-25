import type { QueryClient } from "@tanstack/react-query";
import { screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { BotChannel } from "@traycer/protocol/environment/connector-bot-settings";
import type {
  ConnectorChatMention,
  ConnectorMentionChoice,
} from "@traycer/protocol/environment/connector-mentions";
import type { ConnectorTriggerDescriptor } from "@traycer/protocol/environment/connector-trigger-descriptors";
import {
  addTile,
  BOT,
  chatMention,
  connectRequests,
  createServer,
  DISABLED_SLACK,
  EDITABLE,
  ENABLED_SLACK,
  GITLAB_CONNECTION,
  gitlabBot,
  isChecked,
  mount,
  NOT_CONNECTED_SLACK,
  opsOf,
  pendingFields,
  sectionLoaded,
  UNCONNECTED_GITHUB,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { setupBotChannelsHooks } from "./bot-channels-support";

setupBotChannelsHooks();

const GITHUB_INSTALL = "account-a";
const GITHUB_DESCRIPTOR: ConnectorTriggerDescriptor = {
  ...UNCONNECTED_GITHUB,
  installs: [{ installKey: GITHUB_INSTALL, accountDisplayName: "Alpha" }],
};
const GITHUB_CHOICE: ConnectorMentionChoice = {
  provider: "github",
  state: "everywhere",
  scopes: [],
};
const TELEGRAM: BotChannel = {
  provider: "telegram",
  state: "connected",
  installKey: "TG1",
  enabled: true,
  handle: "triage_bot",
};

/** Discord connected, with a name that can be read for editing. */
const EDITABLE_DISCORD = {
  channels: [],
  descriptors: [UNCONNECTED_GITHUB],
  chatMentions: [chatMention("discord")],
  mentionName: {
    mentionName: "Triage Bot",
    version: "00000000-0000-4000-8000-000000000031",
    workspaceKey: chatMention("discord").names.at(0)?.workspaceKey ?? "",
    workspaceLabel: "Traycer",
    followsDisplayName: false,
  },
};

/** The channels read's entry for a Discord or Teams connection. */
function connectedChat(provider: ConnectorChatMention["provider"]): BotChannel {
  return {
    provider,
    state: "connected",
    installKey: `${provider}-install`,
    enabled: true,
  };
}

function switchNamed(name: string): HTMLElement {
  return screen.getByRole("switch", { name });
}

function mentionWrites(server: Server) {
  return opsOf(server, "mentions.update").map(({ write }) => write);
}

/** Saves, then reads again as the dialog does, so the rows show what is stored. */
async function saveAndReread(
  server: Server,
  queryClient: QueryClient,
  user: UserEvent,
  writes: number,
): Promise<void> {
  await user.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(mentionWrites(server)).toHaveLength(writes));
  await queryClient.invalidateQueries();
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
}

describe("the channel list", () => {
  it("draws the services the bot is in as rows in one order, and the rest as tiles to add", async () => {
    const server = createServer({
      channels: [
        TELEGRAM,
        connectedChat("teams"),
        { provider: "discord", state: "not_connected" },
        NOT_CONNECTED_SLACK,
      ],
      descriptors: [
        { ...UNCONNECTED_GITHUB, provider: "jira" },
        { ...GITHUB_DESCRIPTOR, provider: "linear" },
        { ...UNCONNECTED_GITHUB, provider: "gitlab" },
        UNCONNECTED_GITHUB,
      ],
      mentions: [{ ...GITHUB_CHOICE, provider: "linear" }],
      gitlab: { connection: GITLAB_CONNECTION, bot: gitlabBot({}) },
      chatMentions: [chatMention("teams")],
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);
    const section = await sectionLoaded();
    await screen.findByRole("button", { name: "Teams" });

    expect(
      within(section)
        .getAllByText(
          /^(Slack|Discord|Teams|Telegram|GitHub|GitLab|Linear|Jira)$/,
        )
        .map((title) => title.textContent),
    ).toEqual(["Teams", "Telegram", "GitLab", "Linear"]);
    await addTile(user, "Slack");
    expect(
      within(screen.getByRole("group", { name: "Add" }))
        .getAllByRole("button")
        .map((tile) => tile.getAttribute("aria-label")),
    ).toEqual([
      "Add to Slack",
      "Add to GitHub",
      "Add to Jira",
      "Add to Discord",
    ]);
    expect(screen.queryByRole("switch", { name: "Telegram" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Add to Discord" }));

    expect(connectRequests).toEqual(["discord"]);
  });

  it.each([
    {
      answer: "draws neither on an older server",
      chatMentions: null,
      offered: false,
    },
    {
      answer:
        "offers a tile for both when answered, off for a person who cannot edit",
      chatMentions: [],
      offered: true,
    },
  ])("$answer", async ({ chatMentions, offered }) => {
    const server = createServer({
      channels: [
        { provider: "discord", state: "not_connected" },
        { provider: "teams", state: "not_connected" },
      ],
      descriptors: [UNCONNECTED_GITHUB],
      chatMentions,
    });
    mount(server, { ...EDITABLE, canEdit: false });
    await sectionLoaded();
    await screen.findByRole("button", { name: "Add to GitHub" });

    for (const name of ["Discord", "Teams"]) {
      expect(screen.queryByText(name) !== null).toBe(offered);
      const tile = screen.queryByRole("button", { name: `Add to ${name}` });
      expect(tile !== null).toBe(offered);
      expect(tile?.hasAttribute("disabled") ?? true).toBe(true);
    }
  });

  it("draws one Discord row while the channels read is behind the mentions read", async () => {
    const server = createServer({
      channels: [
        NOT_CONNECTED_SLACK,
        { provider: "discord", state: "not_connected" },
      ],
      descriptors: [UNCONNECTED_GITHUB],
      chatMentions: [chatMention("discord")],
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);
    const section = await sectionLoaded();

    await screen.findByRole("switch", { name: "Discord" });
    expect(within(section).getAllByText("Discord")).toHaveLength(1);
    await addTile(user, "Slack");
    expect(screen.queryByRole("button", { name: "Add to Discord" })).toBeNull();
  });

  it("takes a tile press and a switch press while a mention name is being checked", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createServer({
      ...EDITABLE_DISCORD,
      nameCheckGate: gate.promise,
      descriptors: [
        { ...UNCONNECTED_GITHUB, provider: "jira" },
        UNCONNECTED_GITHUB,
      ],
    });
    const user = userEvent.setup();
    mount(server, { ...EDITABLE, botName: "Other profile" });
    await sectionLoaded();
    await user.click(await screen.findByRole("button", { name: "Discord" }));
    const panel = screen.getByRole("dialog", { name: "Discord" });
    await user.click(
      within(panel).getByRole("button", { name: "Edit mention name" }),
    );
    const input = await within(panel).findByRole("textbox", {
      name: "Mention name",
    });
    await user.clear(input);
    await user.type(input, "Helper{Enter}");
    await waitFor(() => expect(input.hasAttribute("disabled")).toBe(true));

    await user.click(await addTile(user, "Jira"));
    expect(connectRequests).toEqual(["jira"]);
    await user.click(switchNamed("Discord"));
    expect(isChecked(switchNamed("Discord"))).toBe(true);
    gate.resolve();

    await waitFor(() => expect(isChecked(switchNamed("Discord"))).toBe(false));
    expect(opsOf(server, "mention-name.check")).toHaveLength(1);
  });

  it("locks a switch while a mention name is read for editing", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createServer({
      ...EDITABLE_DISCORD,
      nameReadGate: gate.promise,
    });
    const user = userEvent.setup();
    mount(server, { ...EDITABLE, botName: "Other profile" });
    await sectionLoaded();
    await user.click(await screen.findByRole("button", { name: "Discord" }));
    await user.click(screen.getByRole("button", { name: "Edit mention name" }));

    await waitFor(() =>
      expect(switchNamed("Discord").hasAttribute("disabled")).toBe(true),
    );
    gate.resolve();

    await screen.findByRole("textbox", { name: "Mention name" });
    expect(switchNamed("Discord").hasAttribute("disabled")).toBe(false);
  });

  it("keeps Slack and Telegram when the mentions read fails", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK, TELEGRAM],
      descriptors: [UNCONNECTED_GITHUB],
      mentionsFailure: { kind: "unavailable" },
    });
    mount(server, EDITABLE);
    await sectionLoaded();
    await screen.findByText("Couldn't load Channels.");

    expect(switchNamed("Slack")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Telegram" })).toBeTruthy();
    expect(screen.queryByText("GitHub")).toBeNull();
  });

  it.each([
    {
      name: "says nothing to a person who may not change the bot",
      canEdit: false,
      mayChange: undefined,
      failure: { kind: "not_found" as const },
      line: false,
    },
    {
      name: "says nothing to a person whose changes the server refuses",
      canEdit: true,
      mayChange: false,
      failure: { kind: "not_found" as const },
      line: false,
    },
    {
      name: "says nothing to a person the server refuses the mentions",
      canEdit: true,
      mayChange: false,
      failure: { kind: "forbidden" as const },
      line: false,
    },
    {
      name: "says so to a person who may change the bot",
      canEdit: true,
      mayChange: true,
      failure: { kind: "not_found" as const },
      line: true,
    },
    {
      name: "says so to a person who may not when the read failed",
      canEdit: false,
      mayChange: undefined,
      failure: { kind: "unavailable" as const },
      line: true,
    },
  ])(
    "$name, where the mentions can't be read",
    async ({ canEdit, mayChange, failure, line }) => {
      const server = createServer({
        channels: [ENABLED_SLACK],
        mayChange,
        descriptorsFailure: failure,
      });
      const { queryClient } = mount(server, { ...EDITABLE, canEdit });
      await sectionLoaded();
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));

      expect(screen.queryAllByText("Couldn't load Channels.")).toHaveLength(
        line ? 1 : 0,
      );
      expect(screen.queryAllByRole("button", { name: "Retry" })).toHaveLength(
        line ? 1 : 0,
      );
    },
  );

  it("keeps Discord, Teams and GitHub when the channels read fails", async () => {
    const server = createServer({
      channelsFailure: { kind: "unavailable" },
      descriptors: [GITHUB_DESCRIPTOR],
      mentions: [GITHUB_CHOICE],
      chatMentions: [chatMention("discord"), chatMention("teams")],
    });
    mount(server, EDITABLE);
    await screen.findByText("channels failed");
    await screen.findByRole("switch", { name: "Discord" });

    expect(switchNamed("Teams")).toBeTruthy();
    expect(switchNamed("GitHub")).toBeTruthy();
    expect(screen.getByText("Couldn't load Channels.")).toBeTruthy();
    expect(screen.queryByText("Slack")).toBeNull();
  });
});

describe("an owner who may not change the connectors", () => {
  it("locks the connected switches and opens no row, but leaves the ways to ask", async () => {
    const server = createServer({
      channels: [
        DISABLED_SLACK,
        { provider: "telegram", state: "not_connected" },
      ],
      slackApp: { state: "none", refusal: null },
      descriptors: [UNCONNECTED_GITHUB],
      chatMentions: [chatMention("discord")],
      canEditMentions: false,
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await sectionLoaded();

    await screen.findByRole("switch", { name: "Discord" });
    expect(switchNamed("Discord").hasAttribute("disabled")).toBe(true);
    expect(screen.queryByRole("button", { name: "Discord" })).toBeNull();
    expect((await addTile(user, "Slack")).disabled).toBe(false);
    expect((await addTile(user, "GitHub")).disabled).toBe(false);
    expect((await addTile(user, "Telegram")).disabled).toBe(true);
  });
});

describe("Discord and Teams rows", () => {
  it.each([
    {
      provider: "discord" as const,
      label: "Discord",
      text: "/traycer, then pick Triage Bot",
      copy: "/traycer",
    },
    {
      provider: "teams" as const,
      label: "Teams",
      text: "@Traycer Triage Bot",
      copy: "@Traycer Triage Bot",
    },
  ])(
    "shows what to type on $label, copies it, and saves it off and on",
    async ({ provider, label, text, copy }) => {
      const server = createServer({
        channels: [connectedChat(provider)],
        descriptors: [UNCONNECTED_GITHUB],
        chatMentions: [chatMention(provider)],
      });
      const user = userEvent.setup();
      const { queryClient } = mount(server, EDITABLE);
      await sectionLoaded();
      await screen.findByText(text);
      expect(
        screen.queryByRole("button", { name: `Add to ${label}` }),
      ).toBeNull();
      await user.click(screen.getByRole("button", { name: `Copy ${copy}` }));
      expect(await navigator.clipboard.readText()).toBe(copy);

      await user.click(switchNamed(label));
      // A row that is off shows no text and opens nothing.
      expect(screen.queryByText(text)).toBeNull();
      expect(screen.queryByRole("button", { name: label })).toBeNull();
      await saveAndReread(server, queryClient, user, 1);
      expect(isChecked(switchNamed(label))).toBe(false);

      await user.click(switchNamed(label));
      await saveAndReread(server, queryClient, user, 2);
      expect(isChecked(switchNamed(label))).toBe(true);
      expect(screen.getByText(text)).toBeTruthy();
      const write = { ...BOT, provider, installKey: `${provider}-install` };
      expect(mentionWrites(server)).toEqual([
        { ...write, scopeKeys: [] },
        { ...write, scopeKeys: ["all"] },
      ]);
    },
  );

  it("renames the bot on Discord through a check, then shows the new name on the row", async () => {
    const workspaceKey =
      chatMention("discord").names.at(0)?.workspaceKey ?? null;
    if (workspaceKey === null) throw new Error("no Discord workspace");
    const version = "00000000-0000-4000-8000-000000000031";
    const server = createServer({
      channels: [],
      descriptors: [UNCONNECTED_GITHUB],
      chatMentions: [chatMention("discord")],
      // Newer than the listing: the row follows what Edit reads.
      mentionName: {
        mentionName: "Night Triage",
        version,
        workspaceKey,
        workspaceLabel: "Traycer",
        followsDisplayName: false,
      },
    });
    const user = userEvent.setup();
    const { queryClient } = mount(server, {
      ...EDITABLE,
      botName: "Other profile",
    });
    await sectionLoaded();
    await screen.findByText("/traycer, then pick Triage Bot");
    await user.click(screen.getByRole("button", { name: "Discord" }));
    const panel = screen.getByRole("dialog", { name: "Discord" });
    expect(within(panel).queryByRole("group", { name: "Where" })).toBeNull();

    await user.click(
      within(panel).getByRole("button", { name: "Edit mention name" }),
    );
    const input = within(panel).getByRole("textbox", { name: "Mention name" });
    await waitFor(() =>
      expect(input.getAttribute("value")).toBe("Night Triage"),
    );
    expect(screen.getByText("/traycer, then pick Night Triage")).toBeTruthy();
    await user.clear(input);
    await user.type(input, "Helper{Enter}");

    // The row and its panel both name the checked text before any write.
    await waitFor(() =>
      expect(screen.getAllByText("/traycer, then pick Helper")).toHaveLength(2),
    );
    expect(opsOf(server, "mention-name.update")).toHaveLength(0);
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Mention name:true");

    const write = {
      ...BOT,
      provider: "discord",
      installKey: "discord-install",
      scopeKey: null,
      version,
      mentionName: "Helper",
    };
    expect(
      opsOf(server, "mention-name.check").map((request) => request.write),
    ).toEqual([write]);
    expect(
      opsOf(server, "mention-name.update").map((request) => request.write),
    ).toEqual([write]);
    await queryClient.invalidateQueries();
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(screen.getByText("/traycer, then pick Helper")).toBeTruthy();
  });
});

describe("an unsaved switch", () => {
  it("writes nothing when a narrowed GitHub is switched off and on again", async () => {
    const server = createServer({
      channels: [],
      descriptors: [GITHUB_DESCRIPTOR],
      mentions: [
        {
          ...GITHUB_CHOICE,
          state: "narrowed",
          scopes: [
            { installKey: GITHUB_INSTALL, scopeKey: "repo:alpha/service" },
          ],
        },
      ],
      options: [{ key: "repo:alpha/service", label: "Alpha repo" }],
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await sectionLoaded();
    await screen.findByText("Alpha repo");

    await user.click(switchNamed("GitHub"));
    expect(pendingFields()).toBe("Channels");
    await user.click(switchNamed("GitHub"));

    expect(pendingFields()).toBe("");
    expect(screen.getByText("Alpha repo")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(mentionWrites(server)).toEqual([]);
  });

  it("stays as the person left it when the mentions are read again", async () => {
    const discord = chatMention("discord");
    const teams = chatMention("teams");
    const server = createServer({
      channels: [],
      descriptors: [UNCONNECTED_GITHUB],
      chatMentions: [discord, teams],
    });
    const user = userEvent.setup();
    const { queryClient } = mount(server, EDITABLE);
    await sectionLoaded();
    await screen.findByText("@Traycer Triage Bot");
    await user.click(switchNamed("Discord"));

    server.state.chatMentions = [
      discord,
      {
        ...teams,
        names: teams.names.map((name) => ({
          ...name,
          mentionName: "Night Triage",
        })),
      },
    ];
    await queryClient.invalidateQueries();
    await screen.findByText("@Traycer Night Triage");

    expect(isChecked(switchNamed("Discord"))).toBe(false);
    expect(pendingFields()).toBe("Channels");
  });
});
