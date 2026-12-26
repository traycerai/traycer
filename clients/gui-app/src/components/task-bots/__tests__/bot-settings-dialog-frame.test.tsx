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
  setupDialogChannelsHooks,
  triggerInput,
  DISCORD_ONLY,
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
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { openService } from "@/components/task-bots/bot-triggers/__tests__/bot-triggers-test-support";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  DISABLED_SLACK,
  ENABLED_SLACK,
  UNCONNECTED_GITHUB,
  buttonOf,
  createServer,
  opsOf,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  openBotTriggers,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import {
  installPhoneViewport,
  restorePhoneViewport,
} from "@/components/settings/__tests__/phone-viewport";
import type { ConnectorTriggerDescriptor } from "@traycer/protocol/environment/connector-trigger-descriptors";
import type { OwnTeamsAppState } from "@/components/task-bots/bot-channels/teams-row";
import { savedChatAppearance } from "@/lib/task-bots/mascot-mark";
import { TEAMS_PAGE_STATES } from "@/__tests__/browser/bot-teams-app-states";

setupDialogChannelsHooks();

beforeEach(() => {
  host.methods.add("epic.setChatAppearance");
  host.methods.add("epic.setChatDescription");
  dialogState.storedAppearance = savedChatAppearance(BOT_ID, null);
});

const QUESTION = "Save changes to Triage Bot?";

const JIRA_MENTIONS: ConnectorTriggerDescriptor = {
  provider: "jira",
  bindingSchema: {
    triggers: [],
    scopeKinds: ["project"],
    mentionScope: { key: "all", label: "All projects", narrowKind: "project" },
  },
  installs: [{ installKey: "J1", accountDisplayName: "Traycer" }],
};

function windowDialog(): HTMLElement {
  return screen.getByRole("dialog", { name: /settings$/ });
}

function tab(name: "Profile" | "Channels" | "Triggers"): HTMLElement {
  return screen.getByRole("tab", { name: new RegExp(`^${name}`) });
}

function selected(name: "Profile" | "Channels" | "Triggers"): boolean {
  return tab(name).getAttribute("aria-selected") === "true";
}

function nameField(): HTMLInputElement {
  const field = screen.getByRole("textbox", { name: "Name" });
  if (!(field instanceof HTMLInputElement)) throw new Error("Name");
  return field;
}

function descriptionField(): HTMLElement {
  return screen.getByRole("textbox", { name: "Description" });
}

function typeName(text: string): void {
  fireEvent.change(nameField(), { target: { value: text } });
}

/** A default colour the bot does not wear now. */
async function pickOtherColour(user: UserEvent): Promise<void> {
  const swatch = screen
    .getAllByRole("button", { name: /^Mascot: / })
    .find((button) => button.getAttribute("aria-pressed") === "false");
  if (swatch === undefined) throw new Error("no other mascot colour");
  await user.click(swatch);
}

function cancelButton(): HTMLButtonElement {
  return buttonOf(screen.getByRole("button", { name: "Cancel" }));
}

function unsavedMark(): HTMLElement | null {
  return within(tab("Profile")).queryByRole("img", { name: "Unsaved" });
}

/** The window's reads have been asked and have all answered. */
async function readsAnswered(server: Server): Promise<void> {
  await waitFor(() => {
    expect(opsOf(server, "channels.list")).not.toHaveLength(0);
    expect(dialogState.queryClient.isFetching()).toBe(0);
  });
}

function open(): boolean {
  return useBotSettingsDialogStore.getState().target !== null;
}

function question(): HTMLElement | null {
  return screen.queryByRole("dialog", { name: QUESTION });
}

/** The window on Profile, with the bot's name typed over. */
async function openDirty(server: Server): Promise<UserEvent> {
  const user = userEvent.setup();
  openDialogAtTab(server, OWNER_ID, false, "profile");
  await readsAnswered(server);
  typeName("Release Bot");
  return user;
}

describe("the footer of the Edit bot window", () => {
  it("draws Cancel and Save on Profile only, off while nothing is unsaved", async () => {
    const server = createServer({ channels: [ENABLED_SLACK] });
    const user = userEvent.setup();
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
    const user = userEvent.setup();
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
    const user = userEvent.setup();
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

describe("closing the window with something unsaved", () => {
  const ways: ReadonlyArray<{
    readonly name: string;
    readonly phone: boolean;
    readonly close: (user: UserEvent) => Promise<void>;
  }> = [
    {
      name: "the X",
      phone: false,
      close: (user) =>
        user.click(
          within(windowDialog()).getByRole("button", { name: "Close" }),
        ),
    },
    {
      name: "Escape",
      phone: false,
      close: (user) => user.keyboard("{Escape}"),
    },
    {
      name: "a press outside",
      phone: false,
      close: async (user) => {
        const overlay = document.querySelector('[data-slot="dialog-overlay"]');
        if (overlay === null) throw new Error("no overlay");
        await user.click(overlay);
      },
    },
    {
      name: "the phone's sheet",
      phone: true,
      close: (user) =>
        user.click(
          within(windowDialog()).getByRole("button", { name: "Close" }),
        ),
    },
  ];

  it.each(ways)("asks once on $name", async ({ phone, close }) => {
    if (phone) {
      installPhoneViewport(390);
      onTestFinished(restorePhoneViewport);
    }
    const server = createServer({ channels: [ENABLED_SLACK] });
    const user = await openDirty(server);

    await close(user);

    const asked = await screen.findByRole("dialog", { name: QUESTION });
    expect(screen.getAllByRole("dialog", { hidden: true })).toHaveLength(2);
    for (const name of ["Cancel", "Discard", "Save"]) {
      expect(within(asked).getByRole("button", { name })).not.toBeNull();
    }
    await user.click(within(asked).getByRole("button", { name: "Cancel" }));
    expect(question()).toBeNull();
    expect(nameField().value).toBe("Release Bot");
    expect(open()).toBe(true);
  });

  it("closes on Discard and sends nothing", async () => {
    const server = createServer({ channels: [ENABLED_SLACK] });
    const user = await openDirty(server);
    await user.keyboard("{Escape}");

    await user.click(await screen.findByRole("button", { name: "Discard" }));

    expect(open()).toBe(false);
    expect(host.renames).toEqual([]);
  });

  it("sends on Save and closes", async () => {
    const server = createServer({ channels: [ENABLED_SLACK] });
    const user = await openDirty(server);
    await user.keyboard("{Escape}");
    const asked = await screen.findByRole("dialog", { name: QUESTION });

    await user.click(within(asked).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(open()).toBe(false));
    expect(host.renames).toEqual(["Release Bot"]);
  });

  it("drops the question and shows Profile when a Profile field does not land", async () => {
    host.appearanceUpdated = false;
    const server = createServer({ channels: [ENABLED_SLACK] });
    const user = userEvent.setup();
    openDialogAtTab(server, OWNER_ID, false, "profile");
    await readsAnswered(server);
    await pickOtherColour(user);
    await user.click(tab("Channels"));
    await user.keyboard("{Escape}");
    const asked = await screen.findByRole("dialog", { name: QUESTION });

    await user.click(within(asked).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(question()).toBeNull());
    expect(selected("Profile")).toBe(true);
    expect(
      screen.getByText("Couldn't save Mascot. Save again to retry."),
    ).not.toBeNull();
    expect(open()).toBe(true);
  });

  async function holdTriggerChange(server: Server): Promise<UserEvent> {
    const user = userEvent.setup();
    openDialogAtTab(server, OWNER_ID, false, "triggers");
    await user.click(await screen.findByRole("button", { name: /^Edit / }));
    fireEvent.change(triggerInput("bot-trigger-param-g1-push-branch"), {
      target: { value: "release" },
    });
    await user.click(tab("Profile"));
    await user.keyboard("{Escape}");
    return user;
  }

  function triggerServer(): Server {
    return createServer({
      channels: [ENABLED_SLACK],
      bindings: [G1_ROW],
      descriptors: [GITHUB_DESCRIPTOR],
      options: [{ key: "repo:1", label: "Repo One" }],
    });
  }

  it("asks for a held change to a trigger, and Save there sends it", async () => {
    const server = triggerServer();
    const user = await holdTriggerChange(server);
    const asked = await screen.findByRole("dialog", { name: QUESTION });
    expect(opsOf(server, "bindings.update")).toEqual([]);

    await user.click(within(asked).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(open()).toBe(false));
    expect(opsOf(server, "bindings.update")).toMatchObject([
      {
        binding: {
          id: "g1",
          triggers: [{ kind: "push", parameters: { branch: "release" } }],
        },
      },
    ]);
  });

  it("stays on Triggers when the held trigger change does not land", async () => {
    const server = triggerServer();
    server.state.bindingUpdateFailure = { kind: "unavailable" };
    const user = await holdTriggerChange(server);
    const asked = await screen.findByRole("dialog", { name: QUESTION });

    await user.click(within(asked).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(question()).toBeNull());
    expect(selected("Triggers")).toBe(true);
    expect(screen.getByText("Couldn't save")).not.toBeNull();
    expect(open()).toBe(true);
  });

  it("closes without asking when nothing is unsaved", async () => {
    const server = createServer({ channels: [ENABLED_SLACK] });
    const user = userEvent.setup();
    openDialogAtTab(server, OWNER_ID, false, "profile");
    await readsAnswered(server);

    await user.keyboard("{Escape}");

    expect(open()).toBe(false);
    expect(question()).toBeNull();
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
    expect(selected("Profile")).toBe(true);

    reads.resolve();

    await waitFor(() => expect(selected("Channels")).toBe(true));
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

    expect(selected("Profile")).toBe(true);
  });

  it("stays on Profile until the Teams app read answers", async () => {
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
    expect(selected("Profile")).toBe(true);

    read.resolve();
    await readsAnswered(server);

    expect(selected("Profile")).toBe(true);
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
    openWindowWith(server, OWNER_ID, () =>
      openBotTriggers(
        EPIC_ID,
        KEY.botChatId,
        document.createElement("button"),
        null,
      ),
    );
    await readsAnswered(server);

    expect(selected("Triggers")).toBe(true);
  });

  it("does not move from a person in a Profile field when the reads answer", async () => {
    const reads = deferred();
    const server = createServer({
      channels: [DISABLED_SLACK],
      descriptorsGate: reads.promise,
    });
    const user = userEvent.setup();
    openWindow(server, OWNER_ID);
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
    const user = userEvent.setup();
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
    const user = userEvent.setup();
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
    const user = userEvent.setup();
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

function pressX(user: UserEvent): Promise<void> {
  return user.click(
    within(windowDialog()).getByRole("button", { name: "Close" }),
  );
}

/** A write under way that the test lets through. */
interface HeldWrite {
  readonly user: UserEvent;
  readonly release: () => void;
}

describe("X while a write is being sent", () => {
  const writes: ReadonlyArray<{
    readonly name: string;
    readonly failsOn: "Profile" | "Channels" | "Triggers";
    readonly line: string;
    readonly send: (fails: boolean) => Promise<HeldWrite>;
  }> = [
    {
      name: "a Profile Save",
      failsOn: "Profile",
      line: "Couldn't save Mascot. Save again to retry.",
      send: async (fails) => {
        const gate = deferred();
        host.appearanceGate = gate.promise;
        host.appearanceUpdated = !fails;
        const server = createServer({ channels: [ENABLED_SLACK] });
        const user = userEvent.setup();
        openDialogAtTab(server, OWNER_ID, false, "profile");
        await readsAnswered(server);
        await pickOtherColour(user);
        await user.click(saveButton());
        await user.click(tab("Channels"));
        return { user, release: gate.resolve };
      },
    },
    {
      name: "a Channels change",
      failsOn: "Channels",
      line: "Couldn't save Channels.",
      send: async (fails) => {
        const gate = deferred();
        const server = createServer({
          channels: [ENABLED_SLACK],
          channelUpdateGate: gate.promise,
          channelUpdateFailure: fails ? { kind: "unavailable" } : null,
        });
        const user = userEvent.setup();
        openDialogAtTab(server, OWNER_ID, false, "channels");
        await user.click(await screen.findByRole("switch", { name: "Slack" }));
        await waitFor(() =>
          expect(opsOf(server, "channels.update")).toHaveLength(1),
        );
        await user.click(tab("Profile"));
        return { user, release: gate.resolve };
      },
    },
    {
      name: "Save on Triggers",
      failsOn: "Triggers",
      line: "Couldn't save",
      send: async (fails) => {
        const gate = deferred();
        const server = createServer({
          channels: [DISABLED_SLACK],
          bindings: [],
          descriptors: [GITHUB_DESCRIPTOR],
          options: [{ key: "repo:1", label: "Repo One" }],
          bindingCreateGate: gate.promise,
          bindingCreateFailure: fails ? { kind: "unavailable" } : null,
        });
        const user = userEvent.setup();
        openDialogAtTab(server, OWNER_ID, false, "triggers");
        const form = await openService("GitHub (acme-org)");
        const scope = await within(form).findByTestId(
          "bot-trigger-scope-github",
        );
        await waitFor(() => expect(scope.textContent).toBe("Repo One"));
        await user.click(within(form).getByRole("checkbox", { name: "Push" }));
        fireEvent.change(
          within(form).getByRole("textbox", { name: "Branch" }),
          {
            target: { value: "release" },
          },
        );
        await user.click(within(form).getByRole("button", { name: /^Save/ }));
        await waitFor(() =>
          expect(opsOf(server, "bindings.create")).toHaveLength(1),
        );
        await user.click(tab("Profile"));
        return { user, release: gate.resolve };
      },
    },
  ];

  it.each(writes)(
    "waits for $name, then closes, or shows its tab and the line",
    async ({ send, failsOn, line }) => {
      for (const fails of [false, true]) {
        const { user, release } = await send(fails);

        await pressX(user);
        expect(open()).toBe(true);
        expect(question()).toBeNull();
        release();

        if (fails) {
          await waitFor(() => expect(selected(failsOn)).toBe(true));
          expect(screen.getByText(line)).not.toBeNull();
          expect(open()).toBe(true);
          expect(question()).toBeNull();
        } else {
          await waitFor(() => expect(open()).toBe(false));
        }
      }
    },
  );

  it("sends a pause at the press, so X after it only waits for the Profile Save", async () => {
    const gate = deferred();
    host.appearanceGate = gate.promise;
    const server = createServer({
      channels: [ENABLED_SLACK],
      bindings: [G1_ROW],
      descriptors: [GITHUB_DESCRIPTOR],
      options: [{ key: "repo:1", label: "Repo One" }],
      supportsPause: true,
    });
    const user = userEvent.setup();
    openDialogAtTab(server, OWNER_ID, false, "triggers");
    await user.click(
      await screen.findByRole("switch", { name: /^GitHub \(acme-org\), / }),
    );
    await waitFor(() =>
      expect(opsOf(server, "bindings.state")).toHaveLength(1),
    );
    await user.click(tab("Profile"));
    await pickOtherColour(user);
    await user.click(saveButton());

    await pressX(user);
    expect(question()).toBeNull();
    gate.resolve();

    await waitFor(() => expect(open()).toBe(false));
    expect(question()).toBeNull();
    expect(opsOf(server, "bindings.state")).toHaveLength(1);
  });
});

describe("a new trigger with an event ticked and no place", () => {
  it("is asked about on X; Save shows it and sends nothing, Discard closes", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      bindings: [],
      descriptors: [GITHUB_DESCRIPTOR],
      options: [
        { key: "repo:1", label: "Repo One" },
        { key: "repo:2", label: "Repo Two" },
      ],
    });
    const user = userEvent.setup();
    openDialogAtTab(server, OWNER_ID, false, "triggers");
    const form = await openService("GitHub (acme-org)");
    await user.click(
      await within(form).findByRole("checkbox", { name: "Push" }),
    );
    await user.click(tab("Profile"));

    await pressX(user);
    const asked = await screen.findByRole("dialog", { name: QUESTION });
    await user.click(within(asked).getByRole("button", { name: "Save" }));

    expect(question()).toBeNull();
    expect(selected("Triggers")).toBe(true);
    expect(open()).toBe(true);
    expect(opsOf(server, "bindings.create")).toEqual([]);

    await pressX(user);
    await user.click(await screen.findByRole("button", { name: "Discard" }));

    expect(open()).toBe(false);
    expect(opsOf(server, "bindings.create")).toEqual([]);
  });
});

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
    const user = userEvent.setup();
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
    const user = userEvent.setup();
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
