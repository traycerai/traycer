import {
  windowDialog,
  tab,
  selected,
  nameField,
  typeName,
  pickOtherColour,
  readsAnswered,
  open,
  openDirty,
} from "./bot-settings-dialog-frame-support";
import { setupConnectorUser } from "@/__tests__/connector-user";
import {
  BOT_ID,
  EPIC_ID,
  KEY,
  OWNER_ID,
  deferred,
  dialogState,
  host,
  openDialogAtTab,
  openWindow,
  openWindowWith,
  saveButton,
  DISCORD_ONLY,
} from "./bot-settings-dialog-channels-support";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  DISABLED_SLACK,
  ENABLED_SLACK,
  UNCONNECTED_GITHUB,
  buttonOf,
  createServer,
  opsOf,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { openBotTriggers } from "@/components/task-bots/bot-settings-dialog-store";
import type { ConnectorTriggerDescriptor } from "@traycer/protocol/environment/connector-trigger-descriptors";
import type { OwnTeamsAppState } from "@/components/task-bots/bot-channels/teams-row";
import { TEAMS_PAGE_STATES } from "@/__tests__/browser/bot-teams-app-states";
import type { BotChannelsRead } from "@/hooks/bot-connectors/use-bot-channels-query";
import { botConnectorQueryKeys } from "@/lib/query-keys";

function cancelButton(): HTMLButtonElement {
  return buttonOf(screen.getByRole("button", { name: "Cancel" }));
}

function unsavedMark(): HTMLElement | null {
  return within(tab("Profile")).queryByRole("img", { name: "Unsaved" });
}

function descriptionField(): HTMLElement {
  return screen.getByRole("textbox", { name: "Description" });
}

const JIRA_MENTIONS: ConnectorTriggerDescriptor = {
  provider: "jira",
  bindingSchema: {
    triggers: [],
    scopeKinds: ["project"],
    mentionScope: { key: "all", label: "All projects", narrowKind: "project" },
  },
  installs: [{ installKey: "J1", accountDisplayName: "Traycer" }],
};

describe("the footer of the Edit bot window", () => {
  it("draws Cancel and Save on Profile only, off while nothing is unsaved", async () => {
    const server = createServer({ channels: [ENABLED_SLACK] });
    const user = setupConnectorUser();
    openWindow(server, OWNER_ID);
    await readsAnswered(server);

    expect(cancelButton().disabled).toBe(true);
    expect(saveButton().disabled).toBe(true);

    for (const name of ["Channels", "Triggers"] as const) {
      await user.click(tab(name));
      expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    }
  });

  it("has Close and no Save for a person who cannot edit the task", async () => {
    dialogState.role = null;
    const server = createServer({ channels: [ENABLED_SLACK] });
    const user = setupConnectorUser();
    openWindow(server, OWNER_ID);
    await readsAnswered(server);

    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    // The footer's Close, not the X in the corner.
    const footer = windowDialog().querySelector('[data-slot="dialog-footer"]');
    if (!(footer instanceof HTMLElement)) throw new Error("no footer");
    await user.click(within(footer).getByRole("button", { name: "Close" }));

    expect(open()).toBe(false);
  });
});

describe("the Unsaved mark on the Profile tab", () => {
  it("is there while the name differs, emptied too, and not for stray spaces", async () => {
    const server = createServer({ channels: [ENABLED_SLACK] });
    openDialogAtTab(server, OWNER_ID, false, "profile");
    await readsAnswered(server);
    expect(unsavedMark()).toBeNull();

    typeName("Release Bot");
    expect(unsavedMark()).not.toBeNull();
    expect(saveButton().disabled).toBe(false);

    for (const text of ["", "   "]) {
      typeName(text);
      expect(unsavedMark()).not.toBeNull();
      expect(saveButton().disabled).toBe(true);
    }
    for (const text of ["  Triage Bot  ", "Triage Bot"]) {
      typeName(text);
      expect(unsavedMark()).toBeNull();
      expect(saveButton().disabled).toBe(true);
    }
  });

  it("is there for a description, and not for spaces around the stored one", async () => {
    const server = createServer({ channels: [ENABLED_SLACK] });
    openDialogAtTab(server, OWNER_ID, false, "profile");
    await readsAnswered(server);

    fireEvent.change(descriptionField(), { target: { value: "   " } });
    expect(unsavedMark()).toBeNull();

    fireEvent.change(descriptionField(), { target: { value: "Triage" } });
    expect(unsavedMark()).not.toBeNull();
  });
});

describe("Save and Cancel on Profile", () => {
  it("sends only what changed, keeps the window open and goes off again", async () => {
    const server = createServer({ channels: [ENABLED_SLACK] });
    const user = await openDirty(server);

    await user.click(saveButton());

    await waitFor(() => expect(unsavedMark()).toBeNull());
    expect(host.renames).toEqual(["Release Bot"]);
    expect(host.descriptions).toEqual([]);
    expect(host.appearanceWrites).toBe(0);
    expect(saveButton().disabled).toBe(true);
    expect(cancelButton().disabled).toBe(true);
    expect(nameField().value).toBe("Release Bot");
    expect(open()).toBe(true);
  });

  it("keeps a field that did not land typed, says so, and leaves Save on", async () => {
    host.appearanceUpdated = false;
    const server = createServer({ channels: [ENABLED_SLACK] });
    const user = setupConnectorUser();
    openDialogAtTab(server, OWNER_ID, false, "profile");
    await readsAnswered(server);
    await pickOtherColour(user);

    await user.click(saveButton());

    expect(
      await screen.findByText("Couldn't save Mascot. Save again to retry."),
    ).not.toBeNull();
    expect(unsavedMark()).not.toBeNull();
    await waitFor(() => expect(saveButton().disabled).toBe(false));
    expect(open()).toBe(true);
  });

  it("puts the stored values back on Cancel, sending nothing", async () => {
    const server = createServer({ channels: [ENABLED_SLACK] });
    const user = await openDirty(server);
    fireEvent.change(descriptionField(), { target: { value: "Triage" } });

    await user.click(cancelButton());

    expect(nameField().value).toBe("Triage Bot");
    expect(descriptionField()).toHaveProperty("value", "");
    expect(unsavedMark()).toBeNull();
    expect(host.renames).toEqual([]);
    expect(host.descriptions).toEqual([]);
    expect(open()).toBe(true);
  });
});

describe("the stored name and mascot", () => {
  it("stay in the header and under Channels until Save lands", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      descriptors: [JIRA_MENTIONS],
      mentions: [
        {
          provider: "jira",
          state: "everywhere",
          scopes: [],
          names: [
            {
              installKey: "J1",
              scopeKey: null,
              mentionName: "Triage Bot",
              workspaceKey: "1".repeat(64),
              workspaceLabel: "Traycer",
              followsDisplayName: true,
            },
          ],
        },
      ],
    });
    const gate = deferred();
    host.appearanceGate = gate.promise;
    const user = await openDirty(server);
    const heading = () =>
      within(windowDialog()).getByRole("heading", { name: /settings$/ });
    const before = heading().innerHTML;
    await pickOtherColour(user);
    expect(heading().innerHTML).toBe(before);

    await user.click(tab("Channels"));
    await user.click(await screen.findByRole("button", { name: "Jira" }));
    const menu = await screen.findByRole("dialog", { name: "Jira" });
    // A mention name can be edited here only when it is not the bot's name.
    expect(
      within(menu).getByRole("button", { name: "Copy @traycerai Triage Bot" }),
    ).not.toBeNull();
    expect(
      within(menu).queryByRole("button", { name: "Edit mention name" }),
    ).toBeNull();
    await user.click(within(menu).getByRole("button", { name: "Close Jira" }));
    await user.click(tab("Profile"));

    await user.click(saveButton());
    expect(heading().innerHTML).toBe(before);
    gate.resolve();

    await waitFor(() => expect(heading().innerHTML).not.toBe(before));
  });
});

/** The bot's own Teams app, connected and in one team. */
function teamsAppInOneTeam(): OwnTeamsAppState {
  const { app } = TEAMS_PAGE_STATES.on;
  if (app.state !== "connected") throw new Error("Teams app not connected");
  return { ...app, teams: app.teams.slice(0, 1) };
}

describe("the tab the window opens on", () => {
  it("is Channels for a bot in no chat service, once the reads answer", async () => {
    const reads = deferred();
    const server = createServer({
      channels: [DISABLED_SLACK],
      descriptorsGate: reads.promise,
    });
    openWindow(server, OWNER_ID);
    for (const name of ["Profile", "Channels", "Triggers"] as const) {
      expect(selected(name)).toBe(false);
    }
    expect(screen.queryByRole("textbox", { name: "Name" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Slack" })).toBeNull();
    expect(windowDialog().contains(document.activeElement)).toBe(true);

    reads.resolve();

    await waitFor(() => expect(selected("Channels")).toBe(true));
  });

  it("uses a cached channel answer while its refresh is still pending", async () => {
    const refresh = deferred();
    const server = createServer({
      channels: [DISABLED_SLACK],
      channelsGate: refresh.promise,
    });
    const signIn = server.client.signIn();
    if (signIn === null) throw new Error("Connector fixture is signed out");
    const scope = {
      client: server.client,
      signIn,
    };
    dialogState.queryClient.setQueryData<BotChannelsRead>(
      botConnectorQueryKeys.channels(scope, KEY),
      { channels: [DISABLED_SLACK], mayChange: true },
    );

    openWindow(server, OWNER_ID);

    await waitFor(() => {
      expect(opsOf(server, "channels.list")).toHaveLength(1);
      expect(dialogState.queryClient.isFetching()).toBe(1);
    });
    await waitFor(() => expect(selected("Channels")).toBe(true));
    expect(windowDialog().contains(document.activeElement)).toBe(true);

    refresh.resolve();
    await readsAnswered(server);

    expect(selected("Channels")).toBe(true);
  });

  it("is Channels for a bot whose own Teams app is in no team yet", async () => {
    const server = createServer({
      channels: [],
      teamsApp: TEAMS_PAGE_STATES["each-approved"].app,
    });
    openWindow(server, OWNER_ID);

    await waitFor(() => expect(selected("Channels")).toBe(true));
  });

  it.each([
    {
      name: "whose Telegram channel status is unread",
      init: { channels: [DISABLED_SLACK], channelsFailed: ["telegram"] },
    },
    { name: "in Slack", init: { channels: [ENABLED_SLACK] } },
    {
      name: "whose Slack status is unread",
      init: {
        channels: [DISABLED_SLACK],
        slackApp: { state: "sign_in" as const },
        chatServices: [],
        chatServicesFailed: ["slack"],
      },
    },
    {
      name: "whose Teams channel is unread",
      init: { channels: [DISABLED_SLACK], channelsFailed: ["teams"] },
    },
    {
      name: "whose Teams mention is unread",
      init: { channels: [DISABLED_SLACK], mentionsFailed: ["teams"] },
    },
    {
      name: "in Discord",
      init: {
        channels: [DISABLED_SLACK],
        descriptors: [UNCONNECTED_GITHUB],
        onDiscord: () => Promise.resolve(DISCORD_ONLY),
      },
    },
    {
      name: "whose channels read fails",
      init: { channelsFailure: { kind: "unavailable" as const } },
    },
    {
      name: "whose mentions read is forbidden with no descriptors",
      init: {
        channels: [DISABLED_SLACK],
        descriptors: [],
        mentionsFailure: { kind: "forbidden" as const },
      },
    },
    {
      name: "whose mentions read fails",
      init: {
        channels: [DISABLED_SLACK],
        descriptors: [UNCONNECTED_GITHUB],
        mentionsFailure: { kind: "unavailable" as const },
      },
    },
    {
      name: "in Teams with its own app",
      init: { channels: [DISABLED_SLACK], teamsApp: teamsAppInOneTeam() },
    },
    {
      name: "whose Teams app read fails",
      init: {
        channels: [DISABLED_SLACK],
        teamsAppFailure: { kind: "unavailable" as const },
      },
    },
  ])("is Profile for a bot $name", async ({ init }) => {
    const server = createServer(init);
    openWindow(server, OWNER_ID);
    await readsAnswered(server);

    await waitFor(() => expect(selected("Profile")).toBe(true));
  });

  it.each([
    {
      name: "the channel list says changes are forbidden",
      gate: "mentionsGate",
      init: { channels: [DISABLED_SLACK], mayChange: false },
    },
    {
      name: "the mentions list says changes are forbidden",
      gate: "channelsGate",
      init: { channels: [DISABLED_SLACK], canEditMentions: false },
    },
    {
      name: "no chat service is offered",
      init: { channels: [], chatServices: [] },
      gate: "mentionsGate",
    },
    {
      name: "Telegram is reported as failed",
      init: { channels: [DISABLED_SLACK], channelsFailed: ["telegram"] },
      gate: "mentionsGate",
    },
  ])(
    "chooses Profile immediately when $name while the other read is held",
    async ({ init, gate }) => {
      const held = deferred();
      const server = createServer({ ...init, [gate]: held.promise });
      openWindow(server, OWNER_ID);

      try {
        await waitFor(
          () => {
            expect(opsOf(server, "channels.list")).not.toHaveLength(0);
            expect(opsOf(server, "mentions.list")).not.toHaveLength(0);
            expect(dialogState.queryClient.isFetching()).toBe(1);
            expect(selected("Profile")).toBe(true);
          },
          // The 1.5 s fallback must not be what selected Profile.
          { timeout: 1_000 },
        );
      } finally {
        held.resolve();
        await readsAnswered(server);
      }
    },
  );

  it("keeps tabs and Profile fields quiet until the Teams app read answers", async () => {
    const read = deferred();
    const server = createServer({
      channels: [DISABLED_SLACK],
      teamsApp: teamsAppInOneTeam(),
      teamsAppGetGate: read.promise,
    });
    openWindow(server, OWNER_ID);
    await waitFor(() => {
      expect(opsOf(server, "channels.list")).not.toHaveLength(0);
      expect(opsOf(server, "teams-app.get")).not.toHaveLength(0);
      // The held read is the only one still out.
      expect(dialogState.queryClient.isFetching()).toBe(1);
    });
    for (const name of ["Profile", "Channels", "Triggers"] as const) {
      expect(selected(name)).toBe(false);
    }
    expect(screen.queryByRole("textbox", { name: "Name" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Slack" })).toBeNull();
    expect(windowDialog().contains(document.activeElement)).toBe(true);

    read.resolve();
    await readsAnswered(server);

    await waitFor(() => expect(selected("Profile")).toBe(true));
  });

  it("is Profile for a person who cannot edit the bot", async () => {
    dialogState.role = null;
    const server = createServer({ channels: [DISABLED_SLACK] });
    openWindow(server, OWNER_ID);
    await readsAnswered(server);

    expect(selected("Profile")).toBe(true);
  });

  it("is the one asked for", async () => {
    const server = createServer({ channels: [DISABLED_SLACK] });
    const opener = document.createElement("button");
    openWindowWith(server, OWNER_ID, () => openBotTriggers(KEY, opener, null));
    await readsAnswered(server);

    expect(selected("Triggers")).toBe(true);
  });

  it("closes without a local read when the stale bot chat id belongs to another owner", async () => {
    const server = createServer({ channels: [DISABLED_SLACK] });
    const staleKey = { ...KEY, botOwnerKey: "teammate-owner" };
    const opener = document.createElement("button");
    openWindowWith(server, OWNER_ID, () =>
      openBotTriggers(staleKey, opener, null),
    );

    await waitFor(() => expect(open()).toBe(false));

    expect(opsOf(server, "bindings.list")).toHaveLength(0);
    expect(dialogState.queryClient.isFetching()).toBe(0);
  });

  it("does not move from a person in a Profile field when the reads answer", async () => {
    const reads = deferred();
    const server = createServer({
      channels: [DISABLED_SLACK],
      descriptorsGate: reads.promise,
    });
    const user = setupConnectorUser();
    openWindow(server, OWNER_ID);
    await user.click(tab("Profile"));
    await user.click(nameField());

    reads.resolve();
    await readsAnswered(server);

    expect(selected("Profile")).toBe(true);
    expect(document.activeElement).toBe(nameField());
  });

  it("does not move from a tab the person picked before the reads answered", async () => {
    const reads = deferred();
    const server = createServer({
      channels: [DISABLED_SLACK],
      descriptorsGate: reads.promise,
    });
    const user = setupConnectorUser();
    openWindow(server, OWNER_ID);
    await user.click(tab("Triggers"));

    reads.resolve();
    await readsAnswered(server);

    expect(selected("Triggers")).toBe(true);
  });
});

describe("focus after a pressed control was off", () => {
  it("goes to the window when Save stays off", async () => {
    const gate = deferred();
    host.appearanceGate = gate.promise;
    const server = createServer({ channels: [ENABLED_SLACK] });
    const user = setupConnectorUser();
    openDialogAtTab(server, OWNER_ID, false, "profile");
    await readsAnswered(server);
    await pickOtherColour(user);
    await user.click(saveButton());
    expect(saveButton().disabled).toBe(true);

    gate.resolve();

    await waitFor(() => expect(document.activeElement).toBe(windowDialog()));
  });

  it("goes to the window when Cancel turns off", async () => {
    const server = createServer({ channels: [ENABLED_SLACK] });
    const user = await openDirty(server);

    await user.click(cancelButton());

    expect(document.activeElement).toBe(windowDialog());
  });

  it("returns to a switch once its write settles", async () => {
    const gate = deferred();
    const server = createServer({
      channels: [ENABLED_SLACK],
      channelUpdateGate: gate.promise,
    });
    const user = setupConnectorUser();
    openDialogAtTab(server, OWNER_ID, false, "channels");
    const slack = await screen.findByRole("switch", { name: "Slack" });
    await user.click(slack);
    await waitFor(() => expect(buttonOf(slack).disabled).toBe(true));

    gate.resolve();

    await waitFor(() => expect(buttonOf(slack).disabled).toBe(false));
    expect(document.activeElement).toBe(slack);
  });
});

/** Another window writes the bot's record. */
function writeElsewhere(title: string, description: string): void {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  act(() => {
    handle.store.setState((state) => ({
      chats: {
        ...state.chats,
        byId: {
          ...state.chats.byId,
          [BOT_ID]: { ...state.chats.byId[BOT_ID], title, description },
        },
      },
    }));
  });
}

describe("the Profile fields and the bot's record", () => {
  it("follow another person's rename where untouched, and keep what was typed", async () => {
    const server = createServer({ channels: [ENABLED_SLACK] });
    openDialogAtTab(server, OWNER_ID, false, "profile");
    await readsAnswered(server);

    writeElsewhere("Ops Bot", "Runs ops.");
    expect(nameField().value).toBe("Ops Bot");
    expect(descriptionField()).toHaveProperty("value", "Runs ops.");
    expect(unsavedMark()).toBeNull();

    typeName("Release Bot");
    writeElsewhere("Night Bot", "Runs nights.");
    expect(nameField().value).toBe("Release Bot");
    expect(descriptionField()).toHaveProperty("value", "Runs nights.");
    expect(unsavedMark()).not.toBeNull();
    expect(saveButton().disabled).toBe(false);
  });

  it("drops the line of a Description that did not land once it reads as stored", async () => {
    host.descriptionUpdated = false;
    const server = createServer({ channels: [ENABLED_SLACK] });
    const user = setupConnectorUser();
    openDialogAtTab(server, OWNER_ID, false, "profile");
    await readsAnswered(server);
    fireEvent.change(descriptionField(), { target: { value: "Triage" } });
    await user.click(saveButton());
    const line = "Couldn't save Description. Save again to retry.";
    expect(await screen.findByText(line)).not.toBeNull();

    fireEvent.change(descriptionField(), { target: { value: "" } });

    expect(screen.queryByText(line)).toBeNull();
  });

  it("asks for a name once it is emptied, and Cancel brings it back", async () => {
    const server = createServer({ channels: [ENABLED_SLACK] });
    const user = setupConnectorUser();
    openDialogAtTab(server, OWNER_ID, false, "profile");
    await readsAnswered(server);

    typeName("");

    expect(screen.getByText("Enter a name.")).not.toBeNull();
    expect(unsavedMark()).not.toBeNull();
    expect(saveButton().disabled).toBe(true);
    expect(cancelButton().disabled).toBe(false);
    await user.click(cancelButton());

    expect(nameField().value).toBe("Triage Bot");
    expect(screen.queryByText("Enter a name.")).toBeNull();
  });
});
