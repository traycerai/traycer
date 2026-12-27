import { linearAppNone } from "@/components/task-bots/bot-channels/__tests__/linear-test-fixtures";
import type { QueryClient } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { BotChannel } from "@traycer/protocol/environment/connector-bot-settings";
import type {
  ConnectorChatMention,
  ConnectorMentionChoice,
} from "@traycer/protocol/environment/connector-mentions";
import type { ConnectorTriggerDescriptor } from "@traycer/protocol/environment/connector-trigger-descriptors";
import {
  buttonNamed,
  addTile,
  binding,
  BOT,
  chatMention,
  connectRequests,
  createServer,
  DISABLED_SLACK,
  EDITABLE,
  ENABLED_SLACK,
  ENABLED_TELEGRAM,
  GITLAB_CONNECTION,
  gitlabBot,
  isChecked,
  mount,
  NOT_CONNECTED_SLACK,
  opsOf,
  pendingFields,
  buttonOf,
  telegramConnected,
  telegramRead,
  TELEGRAM_INSTALL_KEY,
  TELEGRAM_SETUP_ID,
  sectionLoaded,
  UNCONNECTED_GITHUB,
  type HarnessOptions,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { placesPage } from "@/components/task-bots/bot-channels/__tests__/bot-places-fixtures";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { setupBotChannelsHooks } from "./bot-channels-support";
import {
  PERSON_LINK,
  personLinkCloud,
  resetPersonLinkCloud,
} from "./person-link-cloud-mock";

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

setupBotChannelsHooks();

beforeEach(resetPersonLinkCloud);

const JIRA_INSTALL = "account-a";
const JIRA_DESCRIPTOR: ConnectorTriggerDescriptor = {
  ...UNCONNECTED_GITHUB,
  provider: "jira",
  installs: [{ installKey: JIRA_INSTALL, accountDisplayName: "Alpha" }],
};
const JIRA_CHOICE: ConnectorMentionChoice = {
  provider: "jira",
  state: "everywhere",
  scopes: [],
};

/** Teams connected, with a name that can be read for editing. */
const EDITABLE_TEAMS = {
  channels: [],
  descriptors: [UNCONNECTED_GITHUB],
  chatMentions: [chatMention("teams")],
  mentionName: {
    mentionName: "Triage Bot",
    version: "00000000-0000-4000-8000-000000000031",
    workspaceKey: chatMention("teams").names.at(0)?.workspaceKey ?? "",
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
  it("pauses and resumes the whole service through the real row menu", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createServer({
      channels: [ENABLED_SLACK],
      slackApp: {
        state: "connected",
        installKey: "slack-install",
        name: "Triage Bot",
        openUrl: "https://slack.com/app_redirect?app=A1&team=T1",
      },
      places: placesPage({ paused: null, canEdit: true }),
    });
    server.state.placePauseGate = gate.promise;
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await sectionLoaded();

    await user.click(screen.getByRole("button", { name: "More for Slack" }));
    await user.click(screen.getByRole("menuitem", { name: "Pause in Slack" }));
    await waitFor(() => expect(opsOf(server, "places.pause")).toHaveLength(1));
    expect(opsOf(server, "places.pause")[0]?.write).toMatchObject({
      ...BOT,
      provider: "slack",
      paused: true,
    });

    await user.click(screen.getByRole("button", { name: "More for Slack" }));
    expect(
      screen
        .getByRole("menuitem", { name: "Pause in Slack" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    expect(opsOf(server, "places.pause")).toHaveLength(1);
    await user.keyboard("{Escape}");
    gate.resolve();

    await user.click(await screen.findByRole("button", { name: "Resume" }));
    await waitFor(() => expect(opsOf(server, "places.pause")).toHaveLength(2));
    expect(opsOf(server, "places.pause")[1]?.write).toMatchObject({
      ...BOT,
      provider: "slack",
      paused: false,
    });
    await waitFor(() => expect(screen.queryByText("Paused")).toBeNull());
    expect(screen.getByText("@Triage Bot")).toBeTruthy();
    expect(opsOf(server, "places.pause")).toHaveLength(2);
  });

  it("shows Paused without Resume to someone who cannot change levels", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      slackApp: {
        state: "connected",
        installKey: "slack-install",
        name: "Triage Bot",
        openUrl: "https://slack.com/app_redirect?app=A1&team=T1",
      },
      places: placesPage({
        paused: { at: "2026-12-20T10:00:00.000Z", byName: "Ana" },
        canEdit: false,
      }),
    });
    mount(server, { ...EDITABLE, canEdit: false });
    await screen.findByText("Paused");
    expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
  });

  it("draws the services the bot is in as rows in one order, and the rest as tiles to add", async () => {
    const server = createServer({
      channels: [
        ENABLED_TELEGRAM,
        connectedChat("teams"),
        { provider: "discord", state: "not_connected" },
        NOT_CONNECTED_SLACK,
      ],
      linearApp: linearAppNone(),
      descriptors: [
        JIRA_DESCRIPTOR,
        { ...UNCONNECTED_GITHUB, provider: "linear" },
        { ...UNCONNECTED_GITHUB, provider: "gitlab" },
        UNCONNECTED_GITHUB,
      ],
      mentions: [JIRA_CHOICE],
      gitlab: { connection: GITLAB_CONNECTION, bot: gitlabBot({}) },
      chatMentions: [chatMention("teams")],
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);
    const section = await sectionLoaded();
    await screen.findByRole("button", { name: "Teams" });

    expect(
      within(section)
        .getAllByText(/^(Slack|Discord|Teams|Telegram|GitLab|Linear|Jira)$/)
        .map((title) => title.textContent),
    ).toEqual(["Teams", "Telegram", "GitLab", "Jira"]);
    await addTile(user, "Slack");
    expect(
      within(screen.getByRole("group", { name: "Add" }))
        .getAllByRole("button")
        .map((tile) => tile.getAttribute("aria-label")),
    ).toEqual(["Add to Slack", "Add to Linear", "Add to Discord"]);
    expect(screen.getByRole("switch", { name: "Telegram" })).toBeTruthy();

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
      descriptors: [
        { ...UNCONNECTED_GITHUB, provider: "jira" },
        UNCONNECTED_GITHUB,
      ],
      chatMentions,
    });
    mount(server, { ...EDITABLE, canEdit: false });
    await sectionLoaded();
    await screen.findByRole("button", { name: "Add to Jira" });

    for (const name of ["Discord", "Teams"]) {
      expect(screen.queryByText(name) !== null).toBe(offered);
      const tile = screen.queryByRole("button", { name: `Add to ${name}` });
      expect(tile !== null).toBe(offered);
      expect(tile?.hasAttribute("disabled") ?? true).toBe(true);
    }
  });

  it("draws one Teams row while the channels read is behind the mentions read", async () => {
    const server = createServer({
      channels: [
        NOT_CONNECTED_SLACK,
        { provider: "teams", state: "not_connected" },
      ],
      descriptors: [UNCONNECTED_GITHUB],
      chatMentions: [chatMention("teams")],
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);
    const section = await sectionLoaded();

    await screen.findByRole("switch", { name: "Teams" });
    expect(within(section).getAllByText("Teams")).toHaveLength(1);
    await addTile(user, "Slack");
    expect(screen.queryByRole("button", { name: "Add to Teams" })).toBeNull();
  });

  it("takes a tile press and a switch press while a mention name is being checked", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createServer({
      ...EDITABLE_TEAMS,
      nameCheckGate: gate.promise,
      descriptors: [
        { ...UNCONNECTED_GITHUB, provider: "jira" },
        UNCONNECTED_GITHUB,
      ],
    });
    const user = userEvent.setup();
    mount(server, { ...EDITABLE, botName: "Other profile" });
    await sectionLoaded();
    await user.click(await screen.findByRole("button", { name: "Teams" }));
    const panel = screen.getByRole("dialog", { name: "Teams" });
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
    await user.click(switchNamed("Teams"));
    expect(isChecked(switchNamed("Teams"))).toBe(true);
    gate.resolve();

    await waitFor(() => expect(isChecked(switchNamed("Teams"))).toBe(false));
    expect(opsOf(server, "mention-name.check")).toHaveLength(1);
  });

  it("locks a switch while a mention name is read for editing", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createServer({
      ...EDITABLE_TEAMS,
      nameReadGate: gate.promise,
    });
    const user = userEvent.setup();
    mount(server, { ...EDITABLE, botName: "Other profile" });
    await sectionLoaded();
    await user.click(await screen.findByRole("button", { name: "Teams" }));
    await user.click(screen.getByRole("button", { name: "Edit mention name" }));

    await waitFor(() =>
      expect(switchNamed("Teams").hasAttribute("disabled")).toBe(true),
    );
    gate.resolve();

    await screen.findByRole("textbox", { name: "Mention name" });
    expect(switchNamed("Teams").hasAttribute("disabled")).toBe(false);
  });

  it("keeps Slack and Telegram when the mentions read fails", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK, ENABLED_TELEGRAM],
      descriptors: [UNCONNECTED_GITHUB],
      mentionsFailure: { kind: "unavailable" },
    });
    mount(server, EDITABLE);
    await sectionLoaded();
    await screen.findByText("Couldn't load Channels.");
    expect(buttonNamed("Retry")).toBeTruthy();
    expect(switchNamed("Slack")).toBeTruthy();
    expect(
      await screen.findByRole("switch", { name: "Telegram" }),
    ).toBeTruthy();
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

  it("keeps Teams and Jira when the channels read fails", async () => {
    const server = createServer({
      channelsFailure: { kind: "unavailable" },
      descriptors: [JIRA_DESCRIPTOR],
      mentions: [JIRA_CHOICE],
      chatMentions: [chatMention("teams")],
    });
    mount(server, EDITABLE);
    await screen.findByText("channels failed");
    await screen.findByRole("switch", { name: "Teams" });
    expect(switchNamed("Jira")).toBeTruthy();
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
      chatMentions: [chatMention("teams")],
      canEditMentions: false,
      telegram: { canEdit: false, state: { kind: "none" }, notices: [] },
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await sectionLoaded();

    await screen.findByRole("switch", { name: "Teams" });
    expect(switchNamed("Teams").hasAttribute("disabled")).toBe(true);
    expect(screen.queryByRole("button", { name: "Teams" })).toBeNull();
    expect((await addTile(user, "Slack")).disabled).toBe(false);
    expect(
      screen.queryByRole("button", { name: "Add to Telegram" }),
    ).toBeNull();
  });
});

describe("a Teams row", () => {
  it("shows what to type, copies it, and saves it off and on", async () => {
    const server = createServer({
      channels: [connectedChat("teams")],
      descriptors: [UNCONNECTED_GITHUB],
      chatMentions: [chatMention("teams")],
    });
    const user = userEvent.setup();
    const { queryClient } = mount(server, EDITABLE);
    await sectionLoaded();
    const text = "@Traycer Triage Bot";
    await screen.findByText(text);
    expect(screen.queryByRole("button", { name: "Add to Teams" })).toBeNull();
    await user.click(screen.getByRole("button", { name: `Copy ${text}` }));
    expect(await navigator.clipboard.readText()).toBe(text);

    await user.click(switchNamed("Teams"));
    // A row that is off shows no text and opens nothing.
    expect(screen.queryByText(text)).toBeNull();
    expect(screen.queryByRole("button", { name: "Teams" })).toBeNull();
    await saveAndReread(server, queryClient, user, 1);
    expect(isChecked(switchNamed("Teams"))).toBe(false);

    await user.click(switchNamed("Teams"));
    await saveAndReread(server, queryClient, user, 2);
    expect(isChecked(switchNamed("Teams"))).toBe(true);
    expect(screen.getByText(text)).toBeTruthy();
    const write = { ...BOT, provider: "teams", installKey: "teams-install" };
    expect(mentionWrites(server)).toEqual([
      { ...write, scopeKeys: [] },
      { ...write, scopeKeys: ["all"] },
    ]);
  });

  it("renames the bot on Teams through a check, then shows the new name on the row", async () => {
    const workspaceKey = chatMention("teams").names.at(0)?.workspaceKey ?? null;
    if (workspaceKey === null) throw new Error("no Teams workspace");
    const version = "00000000-0000-4000-8000-000000000031";
    const server = createServer({
      channels: [],
      descriptors: [UNCONNECTED_GITHUB],
      chatMentions: [chatMention("teams")],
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
    await screen.findByText("@Traycer Triage Bot");
    await user.click(screen.getByRole("button", { name: "Teams" }));
    const panel = screen.getByRole("dialog", { name: "Teams" });
    expect(within(panel).queryByRole("group", { name: "Where" })).toBeNull();

    await user.click(
      within(panel).getByRole("button", { name: "Edit mention name" }),
    );
    const input = within(panel).getByRole("textbox", { name: "Mention name" });
    await waitFor(() =>
      expect(input.getAttribute("value")).toBe("Night Triage"),
    );
    expect(screen.getByText("@Traycer Night Triage")).toBeTruthy();
    await user.clear(input);
    await user.type(input, "Helper{Enter}");

    // The row and its panel both name the checked text before any write.
    await waitFor(() =>
      expect(screen.getAllByText("@Traycer Helper")).toHaveLength(2),
    );
    expect(opsOf(server, "mention-name.update")).toHaveLength(0);
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Mention name:true");

    const write = {
      ...BOT,
      provider: "teams",
      installKey: "teams-install",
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
    expect(screen.getByText("@Traycer Helper")).toBeTruthy();
  });
});

describe("an unsaved switch", () => {
  it("writes nothing when a narrowed Jira is switched off and on again", async () => {
    const server = createServer({
      channels: [],
      descriptors: [JIRA_DESCRIPTOR],
      mentions: [
        {
          ...JIRA_CHOICE,
          state: "narrowed",
          scopes: [{ installKey: JIRA_INSTALL, scopeKey: "project:alpha" }],
        },
      ],
      options: [{ key: "project:alpha", label: "Alpha project" }],
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await sectionLoaded();
    await screen.findByText("Alpha project");

    await user.click(switchNamed("Jira"));
    expect(pendingFields()).toBe("Channels");
    await user.click(switchNamed("Jira"));

    expect(pendingFields()).toBe("");
    expect(screen.getByText("Alpha project")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(mentionWrites(server)).toEqual([]);
  });

  it("stays as the person left it when the mentions are read again", async () => {
    const teams = chatMention("teams");
    const server = createServer({
      channels: [],
      descriptors: [JIRA_DESCRIPTOR],
      mentions: [JIRA_CHOICE],
      chatMentions: [teams],
    });
    const user = userEvent.setup();
    const { queryClient } = mount(server, EDITABLE);
    await sectionLoaded();
    await screen.findByText("@Traycer Triage Bot");
    await user.click(switchNamed("Jira"));

    server.state.chatMentions = [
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

    expect(isChecked(switchNamed("Jira"))).toBe(false);
    expect(pendingFields()).toBe("Channels");
  });
});

const NOT_IN_TELEGRAM: BotChannel = {
  provider: "telegram",
  state: "not_connected",
};
const TELEGRAM_WAITING = telegramRead({
  kind: "waiting",
  setupId: TELEGRAM_SETUP_ID,
  endsAt: Date.now() + 60 * 60_000,
  startedByMe: true,
  startedByName: "Sam",
});

function telegramTile(): HTMLElement | null {
  return screen.queryByRole("button", { name: "Add to Telegram" });
}

async function idle(queryClient: QueryClient): Promise<void> {
  await waitFor(() => {
    expect(queryClient.isMutating()).toBe(0);
    expect(queryClient.isFetching()).toBe(0);
  });
}

describe("Telegram's tile", () => {
  it("is in the group Add with the other services' tiles", async () => {
    mount(
      createServer({
        channels: [NOT_CONNECTED_SLACK, NOT_IN_TELEGRAM],
        descriptors: [{ ...UNCONNECTED_GITHUB, provider: "jira" }],
      }),
      EDITABLE,
    );
    await sectionLoaded();
    await screen.findByRole("button", { name: "Add to Telegram" });

    const group = within(screen.getByRole("group", { name: "Add" }));
    expect(
      group
        .getAllByRole("button")
        .map((tile) => tile.getAttribute("aria-label")),
    ).toEqual(["Add to Slack", "Add to Jira", "Add to Telegram"]);
    expect(screen.queryByRole("button", { name: "Add" })).toBeNull();
  });

  it("waits behind Add once the bot is in a chat service", async () => {
    const user = userEvent.setup();
    mount(
      createServer({ channels: [ENABLED_SLACK, NOT_IN_TELEGRAM] }),
      EDITABLE,
    );
    await sectionLoaded();
    const add = await screen.findByRole("button", { name: "Add" });
    expect(telegramTile()).toBeNull();

    await user.click(add);

    expect(telegramTile()).not.toBeNull();
  });

  it.each([
    ["while Telegram waits", { telegram: TELEGRAM_WAITING }, true],
    [
      "once it is connected",
      { telegram: telegramRead(telegramConnected({})) },
      true,
    ],
    ["for someone who can't edit", {}, false],
  ])("is not drawn %s", async (_name, init, canEdit) => {
    const server = createServer({ channels: [NOT_IN_TELEGRAM], ...init });
    const { queryClient } = mount(server, { ...EDITABLE, canEdit });
    await sectionLoaded();
    await waitFor(() => expect(opsOf(server, "telegram.get")).not.toEqual([]));
    await idle(queryClient);

    expect(telegramTile()).toBeNull();
  });
});

describe("Telegram's first read failing", () => {
  const FAILED = "Couldn't load Channels.";

  function retry(): HTMLButtonElement {
    return buttonOf(screen.getByRole("button", { name: /^Retry/ }));
  }

  it("says so with Retry, which keeps its place while it reads", async () => {
    const server = createServer({
      channels: [NOT_IN_TELEGRAM],
      telegramReadFailure: { kind: "unavailable" },
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await screen.findByText(FAILED);
    const gate = Promise.withResolvers<void>();
    server.state.telegramReadFailure = null;
    server.state.telegramReadGate = gate.promise;
    const button = retry();

    await user.click(button);

    expect(retry()).toBe(button);
    expect(button.disabled).toBe(true);
    expect(screen.getByText(FAILED)).not.toBeNull();
    await act(async () => {
      gate.resolve();
      await gate.promise;
    });
    expect(
      await screen.findByRole("button", { name: "Add to Telegram" }),
    ).not.toBeNull();
    expect(screen.queryByText(FAILED)).toBeNull();
  });

  it("draws nothing at all for a refusal", async () => {
    const server = createServer({
      channels: [NOT_IN_TELEGRAM],
      telegramReadFailure: { kind: "not_found" },
    });
    const { queryClient } = mount(server, EDITABLE);
    await sectionLoaded();
    await waitFor(() => expect(opsOf(server, "telegram.get")).not.toEqual([]));
    await idle(queryClient);

    expect(screen.queryByText(FAILED)).toBeNull();
    expect(screen.queryByRole("button", { name: /^Retry/ })).toBeNull();
    expect(telegramTile()).toBeNull();
  });

  it("says it once when the mentions failed too", async () => {
    const server = createServer({
      channels: [NOT_IN_TELEGRAM],
      descriptors: [UNCONNECTED_GITHUB],
      telegramReadFailure: { kind: "unavailable" },
      mentionsFailure: { kind: "unavailable" },
    });
    const { queryClient } = mount(server, EDITABLE);
    await screen.findByText(FAILED);
    await idle(queryClient);

    expect(screen.getAllByText(FAILED)).toHaveLength(1);
  });
});

describe.each([
  ["as the task says too", false],
  ["as only the server says", true],
])("a teammate who can't edit the bot, %s", (_name, canEdit) => {
  const NOT_FOUND = { kind: "not_found" } as const;
  const TEAMMATE: HarnessOptions = { ...EDITABLE, canEdit };

  /** Refuses them the channel list and the mention reads, as for any bot. */
  function teammateServer(telegram: Partial<Server["state"]>): Server {
    return createServer({
      channelsFailure: NOT_FOUND,
      descriptorsFailure: NOT_FOUND,
      mentionsFailure: NOT_FOUND,
      ...telegram,
    });
  }

  const IN_TELEGRAM = {
    telegram: { ...telegramRead(telegramConnected({})), canEdit: false },
    places: placesPage({}),
  };
  const IN_NOTHING = {
    telegram: { ...telegramRead({ kind: "none" }), canEdit: false },
  };

  it("reads that the channels couldn't load when the server is out", async () => {
    const out = { kind: "unavailable" } as const;
    mount(
      createServer({
        channelsFailure: out,
        descriptorsFailure: out,
        telegramReadFailure: out,
      }),
      TEAMMATE,
    );

    expect(
      await screen.findAllByText("Couldn't load Channels."),
    ).not.toHaveLength(0);
  });

  it("sees the bot's Telegram with Open in Telegram, and nothing to change", async () => {
    const server = teammateServer(IN_TELEGRAM);
    const { queryClient } = mount(server, TEAMMATE);
    await screen.findByText("@triage_bot");
    await idle(queryClient);

    const section = within(screen.getByRole("region", { name: "Channels" }));
    expect(section.getAllByRole("button")).toEqual([
      section.getByRole("button", { name: "Open in Telegram" }),
    ]);
    expect(section.queryByRole("switch")).toBeNull();
    expect(screen.queryByText("Couldn't load Channels.")).toBeNull();
    expect(opsOf(server, "places.list").map(({ query }) => query.view)).toEqual(
      ["set"],
    );
    expect(opsOf(server, "places.pause")).toEqual([]);
    expect(opsOf(server, "places.update")).toEqual([]);
  });

  it("opens their own link into the bot's Telegram", async () => {
    const installed = vi
      .spyOn(MockRunnerHost.prototype, "getRegisteredUrlSchemes")
      .mockResolvedValue(["tg"]);
    onTestFinished(() => {
      installed.mockRestore();
    });
    const user = userEvent.setup();
    const { queryClient, runnerHost } = mount(
      teammateServer(IN_TELEGRAM),
      TEAMMATE,
    );
    const open = await screen.findByRole("button", {
      name: "Open in Telegram",
    });
    await idle(queryClient);

    await user.click(open);

    await waitFor(() =>
      expect(runnerHost.openedExternalLinks).toEqual([PERSON_LINK]),
    );
    expect(personLinkCloud.requests.map((request) => request.body)).toEqual([
      { installKey: TELEGRAM_INSTALL_KEY },
    ]);
  });

  it.each([
    ["the bot isn't in Telegram", IN_NOTHING],
    ["Telegram answers not found too", { telegramReadFailure: NOT_FOUND }],
    [
      "Telegram alone would let them add it",
      { telegram: telegramRead({ kind: "none" }) },
    ],
  ])("sees nothing where %s", async (_case, telegram) => {
    const server = teammateServer(telegram);
    const { queryClient } = mount(server, TEAMMATE);
    await screen.findByText("channels failed");
    await waitFor(() => expect(opsOf(server, "telegram.get")).not.toEqual([]));
    await idle(queryClient);

    expect(screen.queryByRole("region", { name: "Channels" })).toBeNull();
    expect(telegramTile()).toBeNull();
    expect(screen.queryByText("Couldn't load Channels.")).toBeNull();
  });
});

describe("an editor whose bot was once not found", () => {
  const NOT_FOUND = { kind: "not_found" } as const;

  it("asks again on return only for someone who can edit the bot", async () => {
    const server = createServer({
      channelsFailure: NOT_FOUND,
      descriptorsFailure: NOT_FOUND,
    });
    const { queryClient } = mount(server, { ...EDITABLE, canEdit: false });
    await screen.findByText("channels failed");
    await idle(queryClient);
    const reads = opsOf(server, "channels.list").length;

    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    expect(screen.queryByText("Loading mentions…")).toBeNull();
    await waitFor(() =>
      expect(opsOf(server, "channels.list").length).toBeGreaterThan(reads),
    );
    await idle(queryClient);
    expect(opsOf(server, "descriptors.list")).toHaveLength(1);
  });

  it.each([
    ["from the start", true],
    ["after it had loaded", false],
  ])("has every row again on return, %s", async (_name, fromTheStart) => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [
        binding("b1", "channel:C1", [{ kind: "mention", parameters: {} }]),
      ],
      descriptors: [JIRA_DESCRIPTOR],
      mentions: [JIRA_CHOICE],
    });
    const refuse = (failure: typeof NOT_FOUND | null): void => {
      server.state.channelsFailure = failure;
      server.state.bindingsFailure = failure;
      server.state.descriptorsFailure = failure;
      server.state.mentionsFailure = failure;
    };
    if (fromTheStart) refuse(NOT_FOUND);
    const { queryClient } = mount(server, EDITABLE);
    if (!fromTheStart) {
      await screen.findByRole("switch", { name: "Jira" });
      await idle(queryClient);
      refuse(NOT_FOUND);
      await act(() => queryClient.invalidateQueries());
    }
    await screen.findByText("channels failed");
    await idle(queryClient);
    expect(screen.queryByRole("switch")).toBeNull();

    refuse(null);
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    expect(await screen.findByRole("switch", { name: "Jira" })).toBeTruthy();
    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: "Slack" }));
    expect(
      await screen.findByRole("button", { name: /^Starts on for #general:/ }),
    ).toBeTruthy();
  });
});

describe("Telegram while the channel list can't be read", () => {
  it.each([
    [
      "row",
      telegramRead(telegramConnected({})),
      { role: "switch", name: "Telegram" },
    ],
    [
      "tile",
      telegramRead({ kind: "none" }),
      { role: "button", name: "Add to Telegram" },
    ],
  ])("keeps its %s for an editor", async (_name, telegram, { role, name }) => {
    mount(
      createServer({ channelsFailure: { kind: "unavailable" }, telegram }),
      EDITABLE,
    );
    await screen.findByText("channels failed");

    expect(await screen.findByRole(role, { name })).not.toBeNull();
    expect(screen.getByText("Couldn't load Channels.")).not.toBeNull();
  });
});

describe("what a Telegram press reads again", () => {
  const WAITING = { telegram: TELEGRAM_WAITING };
  const RAN_OUT = {
    telegram: telegramRead({ kind: "ran_out", setupId: TELEGRAM_SETUP_ID }),
  };
  const UNFINISHED = {
    telegram: telegramRead({
      kind: "unfinished",
      setupId: TELEGRAM_SETUP_ID,
      username: "triage_bot",
    }),
  };
  const CONNECTED = { telegram: telegramRead(telegramConnected({})) };

  type Press = (user: UserEvent, server: Server) => Promise<void>;

  const press =
    (name: string): Press =>
    async (user) => {
      await user.click(await screen.findByRole("button", { name }));
    };

  async function pressCopyLink(user: UserEvent): Promise<void> {
    await press("Having trouble?")(user, createServer({}));
    await user.click(screen.getByRole("menuitem", { name: "Copy link" }));
  }

  async function confirmRemove(user: UserEvent): Promise<void> {
    await user.click(
      await screen.findByRole("button", { name: "More for Telegram" }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Remove" }));
    await user.click(screen.getByRole("button", { name: "Remove" }));
  }

  async function cancelAfterItConnected(
    user: UserEvent,
    server: Server,
  ): Promise<void> {
    const cancel = await screen.findByRole("button", { name: "Cancel" });
    server.state.telegram = CONNECTED.telegram;
    await user.click(cancel);
  }

  async function pressSwitch(user: UserEvent): Promise<void> {
    await user.click(await screen.findByRole("switch", { name: "Telegram" }));
  }

  async function opsAfter(init: Partial<Server["state"]>, act: Press) {
    const server = createServer({
      channels: [NOT_IN_TELEGRAM],
      descriptors: [JIRA_DESCRIPTOR],
      mentions: [JIRA_CHOICE],
      ...init,
    });
    const user = userEvent.setup();
    const { queryClient } = mount(server, EDITABLE);
    await sectionLoaded();
    await idle(queryClient);
    const before = server.requests.length;

    await act(user, server);
    await waitFor(() =>
      expect(
        server.requests.slice(before).map((request) => request.op),
      ).toContain("telegram.get"),
    );
    await idle(queryClient);
    return server.requests.slice(before).map((request) => request.op);
  }

  function otherReads(ops: readonly string[]): readonly string[] {
    return ops.filter(
      (op) => !op.startsWith("telegram.") && op !== "channels.update",
    );
  }

  it.each<[string, Partial<Server["state"]>, Press]>([
    ["a code", {}, press("Add to Telegram")],
    ["Copy link", WAITING, pressCopyLink],
    ["Cancel", WAITING, press("Cancel")],
    ["Dismiss", RAN_OUT, press("Dismiss")],
  ])("is Telegram's alone after %s", async (_name, init, act) => {
    expect(otherReads(await opsAfter(init, act))).toEqual([]);
  });

  it.each<[string, Partial<Server["state"]>, Press]>([
    ["Finish", UNFINISHED, press("Finish")],
    ["Remove", CONNECTED, confirmRemove],
    ["the switch", CONNECTED, pressSwitch],
    ["a Cancel answered with a connected bot", WAITING, cancelAfterItConnected],
  ])("is the bot's others too after %s", async (_name, init, act) => {
    expect(otherReads(await opsAfter(init, act))).toContain("channels.list");
  });
});

describe("coming back to the channel list", () => {
  it.each([
    ["not in Telegram", {}],
    ["waiting for Telegram", { telegram: TELEGRAM_WAITING }],
    ["in Telegram", { telegram: telegramRead(telegramConnected({})) }],
  ])(
    "reads it again on focus and on an unlocked resume, with a bot %s",
    async (_name, init) => {
      const server = createServer({ channels: [NOT_IN_TELEGRAM], ...init });
      const { queryClient, runnerHost } = mount(server, EDITABLE);
      await sectionLoaded();
      await idle(queryClient);
      const reads = () => opsOf(server, "channels.list").length;
      const first = reads();

      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await waitFor(() => expect(reads()).toBe(first + 1));
      await idle(queryClient);

      act(() => {
        runnerHost.emitSystemResumed({
          screenLocked: true,
          backgroundedForMs: null,
        });
      });
      await idle(queryClient);
      expect(reads()).toBe(first + 1);

      act(() => {
        runnerHost.emitSystemResumed({
          screenLocked: false,
          backgroundedForMs: null,
        });
      });
      await waitFor(() => expect(reads()).toBe(first + 2));
    },
  );
});
