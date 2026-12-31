import { setupConnectorUser } from "@/__tests__/connector-user";
import type { QueryClient } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BotChannel } from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorMentionChoice } from "@traycer/protocol/environment/connector-mentions";
import type { ConnectorTriggerDescriptor } from "@traycer/protocol/environment/connector-trigger-descriptors";
import {
  BOT,
  createServer,
  chatMention,
  pendingFields,
  EDITABLE,
  ENABLED_SLACK,
  mount,
  NOT_CONNECTED_SLACK,
  opsOf,
  sectionLoaded,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { setPhoneLayoutOnly } from "@/lib/mobile-app";
import { useBotRenameStore } from "@/stores/task-bots/bot-rename-store";
import { setupBotChannelsHooks } from "./bot-channels-support";

setupBotChannelsHooks();

const JIRA_INSTALL = "jira-install-1";
const WORKSPACE_KEY = "a".repeat(64);
const MENTION_DESCRIPTOR: ConnectorTriggerDescriptor = {
  provider: "jira",
  bindingSchema: {
    triggers: [],
    scopeKinds: ["project"],
    mentionScope: { key: "all", label: "All projects", narrowKind: "project" },
  },
  installs: [{ installKey: JIRA_INSTALL, accountDisplayName: "Traycer" }],
};
const JIRA_CHOICE: ConnectorMentionChoice = {
  provider: "jira",
  state: "everywhere",
  scopes: [],
  names: [
    {
      installKey: JIRA_INSTALL,
      scopeKey: null,
      mentionName: "Triage Bot 2",
      workspaceKey: WORKSPACE_KEY,
      workspaceLabel: "Traycer",
      followsDisplayName: false,
    },
  ],
};
const PAIR_INSTALL_Z = {
  installKey: "account-z",
  accountDisplayName: "Zulu",
};
const PAIR_INSTALL_A = {
  installKey: "account-a",
  accountDisplayName: "Alpha",
};
const PAIR_INSTALLS = [PAIR_INSTALL_Z, PAIR_INSTALL_A];
const PAIR_NAME_ZULU = {
  installKey: "account-z",
  scopeKey: null,
  mentionName: "Triage Bot",
  workspaceKey: "1".repeat(64),
  workspaceLabel: "Zulu",
  followsDisplayName: true,
};
const PAIR_NAME_ALPHA = {
  installKey: "account-a",
  scopeKey: null,
  mentionName: "Triage Bot",
  workspaceKey: "2".repeat(64),
  workspaceLabel: "Alpha",
  followsDisplayName: true,
};
const PAIR_DESCRIPTOR: ConnectorTriggerDescriptor = {
  provider: "jira",
  bindingSchema: {
    triggers: [],
    scopeKinds: ["project"],
    mentionScope: { key: "all", label: "All projects", narrowKind: "project" },
  },
  installs: PAIR_INSTALLS,
};
const PAIR_ALPHA_DESCRIPTOR: ConnectorTriggerDescriptor = {
  ...PAIR_DESCRIPTOR,
  installs: [PAIR_INSTALL_A],
};
const PAIR_CHOICE: ConnectorMentionChoice = {
  provider: "jira",
  state: "everywhere",
  scopes: [],
  names: [PAIR_NAME_ZULU, PAIR_NAME_ALPHA],
};
function serverFor(choice: ConnectorMentionChoice | undefined) {
  const selected = choice ?? JIRA_CHOICE;
  return createServer({
    channels: [NOT_CONNECTED_SLACK],
    descriptors: [MENTION_DESCRIPTOR],
    mentions: [selected],
    mentionName: {
      mentionName: selected.names?.[0]?.mentionName ?? "Triage Bot",
      version: "00000000-0000-4000-8000-000000000001",
      workspaceLabel: "Traycer",
      workspaceKey: WORKSPACE_KEY,
      followsDisplayName: selected.names?.[0]?.followsDisplayName ?? true,
    },
  });
}

const ALPHA_NAME = {
  ...PAIR_NAME_ALPHA,
  mentionName: "Alpha Reviewer",
  followsDisplayName: false,
};
const ALPHA_CHOICE: ConnectorMentionChoice = {
  ...PAIR_CHOICE,
  names: [ALPHA_NAME],
};
// The same install, whose only workspace is another one: a name edit held
// for ALPHA_NAME has no target here.
const OTHER_WORKSPACE_CHOICE: ConnectorMentionChoice = {
  ...PAIR_CHOICE,
  names: [
    { ...ALPHA_NAME, workspaceKey: "9".repeat(64), workspaceLabel: "Other" },
  ],
};

function alphaServer(channels: BotChannel[]) {
  return createServer({
    channels,
    descriptors: [PAIR_ALPHA_DESCRIPTOR],
    mentions: [ALPHA_CHOICE],
    mentionNameByInstall: {
      "account-a": {
        mentionName: "Alpha Reviewer",
        version: "00000000-0000-4000-8000-000000000021",
        workspaceLabel: "Alpha",
        workspaceKey: ALPHA_NAME.workspaceKey,
        followsDisplayName: false,
      },
    },
  });
}

/** Answers the mention list as `choice` and waits for the refresh to settle. */
async function refreshMentions(
  server: Server,
  queryClient: QueryClient,
  choice: ConnectorMentionChoice,
): Promise<void> {
  const before = opsOf(server, "mentions.list").length;
  server.state.mentions = [choice];
  await queryClient.invalidateQueries();
  await waitFor(() => {
    expect(opsOf(server, "mentions.list").length).toBeGreaterThan(before);
    expect(queryClient.isFetching()).toBe(0);
  });
}

async function typeAlphaName(
  user: UserEvent,
  dialog: HTMLElement,
  text: string,
): Promise<void> {
  await user.click(
    within(dialog).getByRole("button", { name: "Edit mention name" }),
  );
  const input = within(dialog).getByRole("textbox", { name: "Mention name" });
  await waitFor(() =>
    expect(input.getAttribute("value")).toBe("Alpha Reviewer"),
  );
  await user.clear(input);
  await user.type(input, text);
}

function pairServer() {
  return createServer({
    channels: [NOT_CONNECTED_SLACK],
    descriptors: [PAIR_DESCRIPTOR],
    mentions: [PAIR_CHOICE],
    optionsByInstall: {
      "account-a": [{ key: "project:alpha-service", label: "Alpha project" }],
      "account-z": [{ key: "project:zulu-other", label: "Zulu project" }],
    },
  });
}

async function openService(provider: string): Promise<HTMLElement> {
  const service = await screen.findByRole("button", { name: provider });
  await setupConnectorUser().click(service);
  return screen.getByRole("dialog", { name: provider });
}

describe("one unread service in Channels", () => {
  it("keeps a late name read from reopening Jira after Retry", async () => {
    const gate = Promise.withResolvers<void>();
    const server = alphaServer([]);
    server.state.nameReadGate = gate.promise;
    const user = setupConnectorUser();
    const { queryClient } = mount(server, EDITABLE);
    await sectionLoaded();
    await user.click(
      within(await openService("Jira")).getByRole("button", {
        name: "Edit mention name",
      }),
    );
    await waitFor(() =>
      expect(opsOf(server, "mention-name.get")).toHaveLength(1),
    );
    server.state.mentions = [];
    server.state.mentionsFailed = ["jira"];
    await act(() =>
      queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("mentions"),
      }),
    );
    await screen.findByText("Couldn't load Jira.");
    server.state.mentions = [ALPHA_CHOICE];
    server.state.mentionsFailed = [];
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByRole("switch", { name: "Jira" });
    await act(async () => {
      gate.resolve();
      await gate.promise;
    });
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(screen.queryByRole("dialog", { name: "Jira" })).toBeNull();
    expect(pendingFields()).toBe("");
  });

  it.each(["accepted", "refused"])(
    "ignores a late %s check after retrying Jira",
    async (result) => {
      const gate = Promise.withResolvers<void>();
      const server = alphaServer([]);
      server.state.chatMentions = [chatMention("teams")];
      server.state.nameCheckGate = gate.promise;
      if (result === "refused")
        server.state.mentionNameCheckFailureByInstall["account-a"] = {
          kind: "mention_taken",
        };
      const user = setupConnectorUser();
      const { queryClient } = mount(server, EDITABLE);
      await sectionLoaded();
      await typeAlphaName(user, await openService("Jira"), "Another reviewer");
      await user.keyboard("{Enter}");
      await waitFor(() =>
        expect(opsOf(server, "mention-name.check")).toHaveLength(1),
      );
      server.state.mentions = [];
      server.state.mentionsFailed = ["jira"];
      await act(() => queryClient.invalidateQueries());
      await screen.findByText("Couldn't load Jira.");
      server.state.mentions = [ALPHA_CHOICE];
      server.state.mentionsFailed = [];
      await user.click(screen.getByRole("button", { name: "Retry" }));
      await screen.findByRole("switch", { name: "Jira" });
      await user.click(screen.getByRole("switch", { name: "Teams" }));
      await act(async () => {
        gate.resolve();
        await gate.promise;
      });
      await waitFor(() => expect(queryClient.isMutating()).toBe(0));
      expect(screen.queryByRole("dialog", { name: "Jira" })).toBeNull();
      await user.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() =>
        expect(opsOf(server, "mentions.update")).toHaveLength(1),
      );
      expect(opsOf(server, "mention-name.update")).toEqual([]);
      await screen.findByText("Mention name:false,Channels:true");
      expect(pendingFields()).toBe("");
    },
  );

  it.each(["switch", "open name", "accepted name"])(
    "retires a Jira %s once and saves Teams",
    async (edit) => {
      const server = alphaServer([]);
      server.state.chatMentions = [chatMention("teams")];
      const user = setupConnectorUser();
      const { queryClient } = mount(server, EDITABLE);
      await sectionLoaded();
      if (edit === "switch") {
        await user.click(await screen.findByRole("switch", { name: "Jira" }));
      } else {
        await typeAlphaName(
          user,
          await openService("Jira"),
          "Another reviewer",
        );
        if (edit === "accepted name") {
          await user.keyboard("{Enter}");
          await waitFor(() =>
            expect(
              screen.queryByRole("textbox", { name: "Mention name" }),
            ).toBeNull(),
          );
        }
      }
      server.state.mentions = [];
      server.state.mentionsFailed = ["jira"];
      await act(() => queryClient.invalidateQueries());
      await screen.findByText("Couldn't load Jira.");
      expect(screen.queryByRole("switch", { name: "Jira" })).toBeNull();
      expect(screen.queryByRole("dialog", { name: "Jira" })).toBeNull();
      await user.click(screen.getByRole("switch", { name: "Teams" }));
      await user.click(screen.getByRole("button", { name: "Save" }));
      const field = edit === "switch" ? "Channels" : "Mention name";
      await screen.findByText(field + ":false,Channels:true");
      expect(
        opsOf(server, "mentions.update").map(({ write }) => write.provider),
      ).toEqual(["teams"]);
      expect(opsOf(server, "mention-name.update")).toHaveLength(0);
      expect(pendingFields()).toBe("");

      server.state.mentions = [ALPHA_CHOICE];
      server.state.mentionsFailed = [];
      const descriptors = opsOf(server, "descriptors.list").length;
      const mentions = opsOf(server, "mentions.list").length;
      const channels = opsOf(server, "channels.list").length;
      await user.click(screen.getByRole("button", { name: "Retry" }));
      await screen.findByRole("switch", { name: "Jira" });
      expect(opsOf(server, "mentions.list")).toHaveLength(mentions + 1);
      expect(opsOf(server, "descriptors.list")).toHaveLength(descriptors);
      expect(opsOf(server, "channels.list")).toHaveLength(channels);
      expect(pendingFields()).toBe("");
    },
  );

  it("keeps Teams beside two unread providers on the first read and retries both sources of one", async () => {
    const server = createServer({
      channels: [],
      linearAppFailure: { kind: "unavailable" },
      descriptorsFailed: ["jira"],
      mentionsFailed: ["jira"],
      chatMentions: [chatMention("teams")],
    });
    mount(server, EDITABLE);
    await screen.findByRole("switch", { name: "Teams" });
    await screen.findByText("Couldn't load Linear.");
    await screen.findByText("Couldn't load Jira.");
    expect(screen.getAllByRole("button", { name: "Retry" })).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Add to Linear" })).toBeNull();
    const descriptors = opsOf(server, "descriptors.list").length;
    const mentions = opsOf(server, "mentions.list").length;
    server.state.descriptorsFailed = [];
    server.state.mentionsFailed = [];
    server.state.descriptors = [MENTION_DESCRIPTOR];
    server.state.mentions = [JIRA_CHOICE];
    await userEvent
      .setup()
      .click(screen.getAllByRole("button", { name: "Retry" })[1]);
    await screen.findByRole("switch", { name: "Jira" });
    expect(opsOf(server, "mentions.list")).toHaveLength(mentions + 1);
    expect(opsOf(server, "descriptors.list")).toHaveLength(descriptors + 1);
    expect(screen.getByText("Couldn't load Linear.")).toBeTruthy();
  });
});

describe("bot mention settings", () => {
  it("loads a workspace name only after Edit, validates it, then saves its new value", async () => {
    const server = serverFor(undefined);
    const user = setupConnectorUser();
    mount(server, EDITABLE);
    await sectionLoaded();

    await waitFor(() => expect(opsOf(server, "mentions.list")).toHaveLength(1));
    expect(screen.getByText("@traycerai Triage Bot 2")).toBeTruthy();
    expect(opsOf(server, "mention-name.get")).toHaveLength(0);

    const submenu = await openService("Jira");
    expect(
      within(submenu).getByRole("button", {
        name: "Copy @traycerai Triage Bot 2",
      }),
    ).toBeTruthy();
    expect(within(submenu).getByText("All projects")).toBeTruthy();
    await user.click(
      within(submenu).getByRole("button", { name: "Edit mention name" }),
    );
    const input = within(submenu).getByRole("textbox", {
      name: "Mention name",
    });
    await waitFor(() =>
      expect(input.getAttribute("value")).toBe("Triage Bot 2"),
    );
    expect(opsOf(server, "mention-name.get")).toHaveLength(1);

    await user.clear(input);
    await user.type(input, "Triage Bot 3");
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(opsOf(server, "mention-name.check")).toHaveLength(1),
    );
    // The row and its panel both show the checked name.
    expect(screen.getAllByText("@traycerai Triage Bot 3")).toHaveLength(2);
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(opsOf(server, "mention-name.update")).toHaveLength(1),
    );
    expect(opsOf(server, "mention-name.update")[0]).toMatchObject({
      op: "mention-name.update",
      write: {
        ...BOT,
        provider: "jira",
        installKey: JIRA_INSTALL,
        mentionName: "Triage Bot 3",
      },
    });
    expect(opsOf(server, "channels.update")).toHaveLength(0);
  });

  it("switches a mention off through its own update and never writes a channel connection", async () => {
    const server = serverFor(undefined);
    const user = setupConnectorUser();
    mount(server, EDITABLE);
    await sectionLoaded();

    await user.click(await screen.findByRole("switch", { name: "Jira" }));
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(opsOf(server, "mentions.update")).toHaveLength(1),
    );
    expect(opsOf(server, "mentions.update")[0]).toMatchObject({
      op: "mentions.update",
      write: {
        ...BOT,
        provider: "jira",
        installKey: JIRA_INSTALL,
        scopeKeys: [],
      },
    });
    expect(opsOf(server, "channels.update")).toHaveLength(0);
  });

  it("isolates workspace name-read failures between two accounts", async () => {
    const server = pairServer();
    const names = [
      {
        ...PAIR_NAME_ZULU,
        mentionName: "Zulu Reviewer",
        followsDisplayName: false,
      },
      {
        ...PAIR_NAME_ALPHA,
        mentionName: "Alpha Reviewer",
        followsDisplayName: false,
      },
    ];
    server.state.mentions = [{ ...PAIR_CHOICE, names }];
    server.state.mentionNameFailureByInstall["account-z"] = {
      kind: "unavailable",
    };
    server.state.mentionNameByInstall["account-a"] = {
      mentionName: "Alpha Reviewer",
      version: "00000000-0000-4000-8000-000000000002",
      workspaceLabel: "Alpha",
      workspaceKey: "2".repeat(64),
      followsDisplayName: false,
    };
    const user = setupConnectorUser();
    mount(server, EDITABLE);
    await sectionLoaded();
    await waitFor(() => expect(opsOf(server, "mentions.list")).toHaveLength(1));
    const submenu = await openService("Jira");
    const editButtons = within(submenu).getAllByRole("button", {
      name: "Edit mention name",
    });
    const zuluEdit = editButtons.at(0);
    if (zuluEdit === undefined) throw new Error("Zulu editor was not rendered");
    await user.click(zuluEdit);
    await within(submenu).findByText("Name unavailable");
    expect(
      within(submenu).getAllByRole("button", { name: /^Copy / }),
    ).toHaveLength(1);
    const alphaEdit = within(submenu)
      .getAllByRole("button", { name: "Edit mention name" })
      .at(1);
    if (alphaEdit === undefined)
      throw new Error("Alpha editor was not rendered");
    await user.click(alphaEdit);

    const input = within(submenu).getByRole("textbox", {
      name: "Mention name",
    });
    await waitFor(() =>
      expect(input.getAttribute("value")).toBe("Alpha Reviewer"),
    );
    expect(
      opsOf(server, "mention-name.get").map(
        (request) => request.query.installKey,
      ),
    ).toEqual(["account-z", "account-a"]);
  });

  it("keeps an account A name conflict through a failed list read and retry with B, then rejects a replacement A", async () => {
    const alphaOnly = {
      ...PAIR_CHOICE,
      names: [{ ...PAIR_NAME_ALPHA, mentionName: "Alpha Reviewer" }],
    };
    const server = createServer({
      channels: [NOT_CONNECTED_SLACK],
      descriptors: [PAIR_ALPHA_DESCRIPTOR],
      mentions: [alphaOnly],
      mentionNameByInstall: {
        "account-a": {
          mentionName: "Alpha Reviewer",
          version: "00000000-0000-4000-8000-000000000011",
          workspaceLabel: "Alpha",
          workspaceKey: PAIR_NAME_ALPHA.workspaceKey,
          followsDisplayName: false,
        },
      },
    });
    const user = setupConnectorUser();
    const mounted = mount(server, EDITABLE);
    await sectionLoaded();
    await waitFor(() => expect(opsOf(server, "mentions.list")).toHaveLength(1));
    const submenu = await openService("Jira");
    await user.click(
      within(submenu).getByRole("button", { name: "Edit mention name" }),
    );
    const input = within(submenu).getByRole("textbox", {
      name: "Mention name",
    });
    await waitFor(() =>
      expect(input.getAttribute("value")).toBe("Alpha Reviewer"),
    );
    server.state.mentionNameFailure = { kind: "mention_taken" };
    await user.clear(input);
    await user.type(input, "New Alpha Reviewer");
    await user.keyboard("{Enter}");
    await within(submenu).findByText("Taken in Jira · Alpha");

    server.state.mentionsFailure = { kind: "unavailable" };
    await mounted.queryClient.invalidateQueries();
    await screen.findByRole("button", { name: "Retry" });
    const failedListReads = opsOf(server, "mentions.list").length;
    expect(failedListReads).toBeGreaterThan(1);

    server.state.mentionsFailure = null;
    server.state.descriptors = [{ ...PAIR_DESCRIPTOR }];
    server.state.mentions = [
      {
        ...PAIR_CHOICE,
        names: [PAIR_NAME_ALPHA, PAIR_NAME_ZULU],
      },
    ];
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(opsOf(server, "mentions.list").length).toBeGreaterThan(
        failedListReads,
      ),
    );
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull(),
    );
    const recovered = screen.getByRole("textbox", { name: "Mention name" });
    expect(recovered.getAttribute("value")).toBe("New Alpha Reviewer");
    await screen.findByText("Taken in Jira · Alpha");

    const replacementName = {
      ...PAIR_NAME_ALPHA,
      installKey: "account-a-replacement",
      workspaceKey: "3".repeat(64),
      workspaceLabel: "Replacement Alpha",
    };
    server.state.descriptors = [
      {
        ...PAIR_DESCRIPTOR,
        installs: [
          { ...PAIR_INSTALL_A, installKey: "account-a-replacement" },
          PAIR_INSTALL_Z,
        ],
      },
    ];
    server.state.mentions = [
      {
        ...PAIR_CHOICE,
        names: [replacementName, PAIR_NAME_ZULU],
      },
    ];
    const readsBeforeReplacement = opsOf(server, "mentions.list").length;
    await mounted.queryClient.invalidateQueries();
    await waitFor(() =>
      expect(opsOf(server, "mentions.list").length).toBeGreaterThan(
        readsBeforeReplacement,
      ),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("textbox", { name: "Mention name" }),
      ).toBeNull(),
    );
    await user.keyboard("{Escape}");
    const replacement = await openService("Jira");
    expect(
      within(replacement).getByText("Mention changes unavailable"),
    ).toBeTruthy();
    expect(
      within(replacement).getByRole("button", { name: "Discard changes" }),
    ).toBeTruthy();
    expect(within(replacement).queryByText("New Alpha Reviewer")).toBeNull();
  });

  it("uses the versioned workspace name and followsDisplayName returned by the name read", async () => {
    const stale = {
      ...JIRA_CHOICE,
      names: [
        {
          installKey: JIRA_INSTALL,
          scopeKey: null,
          mentionName: "Reviewer 2",
          workspaceKey: WORKSPACE_KEY,
          workspaceLabel: "Traycer",
          followsDisplayName: false,
        },
      ],
    };
    const server = serverFor(stale);
    server.state.mentionName = {
      mentionName: "Reviewer 3",
      version: "00000000-0000-4000-8000-000000000003",
      workspaceLabel: "Traycer",
      workspaceKey: WORKSPACE_KEY,
      followsDisplayName: true,
    };
    const user = setupConnectorUser();
    mount(server, { ...EDITABLE, botName: "Reviewer 3" });
    await sectionLoaded();
    await waitFor(() => expect(opsOf(server, "mentions.list")).toHaveLength(1));
    expect(screen.getByText("@traycerai Reviewer 2")).toBeTruthy();
    const submenu = await openService("Jira");
    await user.click(
      within(submenu).getByRole("button", { name: "Edit mention name" }),
    );
    const input = within(submenu).getByRole("textbox", {
      name: "Mention name",
    });
    await waitFor(() => expect(input.getAttribute("value")).toBe("Reviewer 3"));
    await user.keyboard("{Enter}");

    expect(opsOf(server, "mention-name.check")).toHaveLength(0);
    expect(opsOf(server, "mention-name.update")).toHaveLength(0);
    expect(screen.queryByText("@traycerai Reviewer 2")).toBeNull();
    await user.keyboard("{Escape}");
    const reopened = await openService("Jira");
    expect(within(reopened).getByText("@traycerai Reviewer 3")).toBeTruthy();
  });

  it("keeps a taken name open with the reason, and drops it when left again", async () => {
    const server = serverFor(undefined);
    const user = setupConnectorUser();
    mount(server, EDITABLE);
    await sectionLoaded();
    await waitFor(() => expect(opsOf(server, "mentions.list")).toHaveLength(1));
    const submenu = await openService("Jira");
    await user.click(
      within(submenu).getByRole("button", { name: "Edit mention name" }),
    );
    const input = within(submenu).getByRole("textbox", {
      name: "Mention name",
    });
    await waitFor(() =>
      expect(input.getAttribute("value")).toBe("Triage Bot 2"),
    );
    server.state.mentionNameFailure = { kind: "mention_taken" };
    await user.clear(input);
    await user.type(input, "Occupied");
    await user.keyboard("{Escape}");
    await screen.findByText("Taken in Jira · Traycer");
    expect(screen.getByRole("dialog", { name: "Jira" })).toBeTruthy();

    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Jira" })).toBeNull(),
    );
    const reopened = await openService("Jira");
    expect(within(reopened).getByText("@traycerai Triage Bot 2")).toBeTruthy();
    expect(opsOf(server, "mention-name.check")).toHaveLength(1);
    expect(opsOf(server, "mention-name.update")).toHaveLength(0);
  });

  it("closes an untouched name editor without checking or pinning the automatic name", async () => {
    const server = serverFor(undefined);
    const user = setupConnectorUser();
    mount(server, EDITABLE);
    await sectionLoaded();
    await waitFor(() => expect(opsOf(server, "mentions.list")).toHaveLength(1));
    const submenu = await openService("Jira");
    await user.click(
      within(submenu).getByRole("button", { name: "Edit mention name" }),
    );
    await within(submenu).findByRole("textbox", { name: "Mention name" });
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Jira" })).toBeNull(),
    );
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(opsOf(server, "mention-name.get")).toHaveLength(1);
    expect(opsOf(server, "mention-name.check")).toHaveLength(0);
    expect(opsOf(server, "mention-name.update")).toHaveLength(0);
  });

  it("does not check or write when a normalized draft equals the loaded name", async () => {
    const server = serverFor(undefined);
    const user = setupConnectorUser();
    mount(server, EDITABLE);
    await sectionLoaded();
    await waitFor(() => expect(opsOf(server, "mentions.list")).toHaveLength(1));
    const submenu = await openService("Jira");
    await user.click(
      within(submenu).getByRole("button", { name: "Edit mention name" }),
    );
    const input = within(submenu).getByRole("textbox", {
      name: "Mention name",
    });
    await waitFor(() =>
      expect(input.getAttribute("value")).toBe("Triage Bot 2"),
    );
    await user.clear(input);
    await user.type(input, "  Triage   Bot 2  ");
    await user.keyboard("{Enter}");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(opsOf(server, "mention-name.check")).toHaveLength(0);
    expect(opsOf(server, "mention-name.update")).toHaveLength(0);
  });

  it("retains an accepted edit on reopen and clears it when reverted to the loaded value", async () => {
    const server = serverFor(undefined);
    const user = setupConnectorUser();
    mount(server, EDITABLE);
    await sectionLoaded();
    await waitFor(() => expect(opsOf(server, "mentions.list")).toHaveLength(1));
    const submenu = await openService("Jira");
    await user.click(
      within(submenu).getByRole("button", { name: "Edit mention name" }),
    );
    let input = within(submenu).getByRole("textbox", { name: "Mention name" });
    await user.clear(input);
    await user.type(input, "Reviewer");
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(opsOf(server, "mention-name.check")).toHaveLength(1),
    );
    await user.click(
      within(submenu).getByRole("button", { name: "Edit mention name" }),
    );
    input = within(submenu).getByRole("textbox", { name: "Mention name" });
    expect(input.getAttribute("value")).toBe("Reviewer");
    await user.clear(input);
    await user.type(input, "Triage Bot 2");
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(within(submenu).getByText("@traycerai Triage Bot 2")).toBeTruthy(),
    );
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(opsOf(server, "mention-name.check")).toHaveLength(1);
    expect(opsOf(server, "mention-name.update")).toHaveLength(0);
  });

  it("keeps a second-page scope label on the row after closing Where", async () => {
    const server = createServer({
      channels: [NOT_CONNECTED_SLACK],
      descriptors: [MENTION_DESCRIPTOR],
      mentions: [JIRA_CHOICE],
      options: [{ key: "project:core", label: "Core" }],
      moreOptions: [{ key: "project:operations", label: "Operations team" }],
    });
    const user = setupConnectorUser();
    mount(server, EDITABLE);
    await sectionLoaded();
    await waitFor(() => expect(opsOf(server, "mentions.list")).toHaveLength(1));
    const submenu = await openService("Jira");
    await user.click(
      await within(submenu).findByRole("button", { name: "Show more" }),
    );
    await user.click(
      await within(submenu).findByRole("button", { name: "Operations team" }),
    );
    await user.keyboard("{Escape}");

    await waitFor(() =>
      expect(screen.getByText("Operations team")).toBeTruthy(),
    );
    expect(
      opsOf(server, "options.list").map(
        (request) => request.query.cursor ?? null,
      ),
    ).toEqual([null, "page-2"]);
  });

  it("retains a second-page label after All is chosen and the original scope is reselected and saved", async () => {
    const server = createServer({
      channels: [NOT_CONNECTED_SLACK],
      descriptors: [MENTION_DESCRIPTOR],
      mentions: [JIRA_CHOICE],
      options: [{ key: "project:core", label: "Core" }],
      moreOptions: [{ key: "project:operations", label: "Operations team" }],
    });
    const user = setupConnectorUser();
    mount(server, EDITABLE);
    await sectionLoaded();
    await waitFor(() => expect(opsOf(server, "mentions.list")).toHaveLength(1));
    const submenu = await openService("Jira");
    await user.click(
      await within(submenu).findByRole("button", { name: "Show more" }),
    );
    await within(submenu).findByRole("button", { name: "Operations team" });
    await user.click(
      within(submenu).getByRole("button", { name: "Operations team" }),
    );
    await user.click(
      within(submenu).getByRole("button", { name: "All projects" }),
    );
    await waitFor(() =>
      expect(
        within(submenu)
          .getByRole("button", { name: "All projects" })
          .getAttribute("aria-pressed"),
      ).toBe("true"),
    );
    await user.keyboard("{Escape}");
    const reopened = await openService("Jira");
    const showMore = within(reopened).queryByRole("button", {
      name: "Show more",
    });
    if (showMore) await user.click(showMore);
    await within(reopened).findByRole("button", { name: "Operations team" });
    const operation = within(reopened).getByRole("button", {
      name: "Operations team",
    });
    await user.click(operation);
    await waitFor(() =>
      expect(
        within(reopened)
          .getByRole("button", { name: "Operations team" })
          .getAttribute("aria-pressed"),
      ).toBe("true"),
    );
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(opsOf(server, "mentions.update")).toHaveLength(1),
    );

    expect(opsOf(server, "mentions.update")[0]).toMatchObject({
      write: {
        provider: "jira",
        installKey: JIRA_INSTALL,
        scopeKeys: ["project:operations"],
      },
    });
  });

  it("keeps account A's second-page label when account B changes", async () => {
    const server = createServer({
      channels: [NOT_CONNECTED_SLACK],
      descriptors: [PAIR_DESCRIPTOR],
      mentions: [PAIR_CHOICE],
      optionsByProvider: {
        jira: {
          root: [{ key: "project:alpha-first", label: "Alpha first project" }],
          "page-2": [
            { key: "project:alpha-second", label: "Alpha second project" },
          ],
        },
      },
      moreOptions: [
        { key: "project:alpha-second", label: "Alpha second project" },
      ],
    });
    const user = setupConnectorUser();
    const mounted = mount(server, EDITABLE);
    await sectionLoaded();
    await waitFor(() => expect(opsOf(server, "mentions.list")).toHaveLength(1));
    const submenu = await openService("Jira");
    await user.click(within(submenu).getByRole("button", { name: "Alpha" }));
    await user.click(
      await within(submenu).findByRole("button", { name: "Show more" }),
    );
    await user.click(
      await within(submenu).findByRole("button", {
        name: "Alpha second project",
      }),
    );
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(opsOf(server, "mentions.update")).toHaveLength(1),
    );
    // The write reads the mentions again itself.
    await waitFor(() => expect(opsOf(server, "mentions.list")).toHaveLength(2));

    server.state.mentions = [
      {
        provider: "jira",
        state: "narrowed",
        scopes: [{ installKey: "account-a", scopeKey: "project:alpha-second" }],
        names: [
          PAIR_NAME_ALPHA,
          {
            ...PAIR_NAME_ZULU,
            mentionName: "Changed Zulu Name",
            workspaceLabel: "Zulu Updated",
          },
        ],
      },
    ];
    await mounted.queryClient.invalidateQueries();
    await waitFor(() => expect(opsOf(server, "mentions.list")).toHaveLength(3));

    expect(screen.getByText("Alpha second project")).toBeTruthy();
    expect(screen.queryByText("project:alpha-second")).toBeNull();
  });
});

describe("one editor menu at a time", () => {
  afterEach(() => setPhoneLayoutOnly(false));

  it.each([
    { layout: "desktop submenu", phone: false },
    { layout: "phone sheet", phone: true },
  ])(
    "$layout: a refresh that restores a held name edit retires Slack, and Slack never waits for that name",
    async ({ phone }) => {
      setPhoneLayoutOnly(phone);
      const server = alphaServer([ENABLED_SLACK]);
      const user = setupConnectorUser();
      const mounted = mount(server, EDITABLE);
      await sectionLoaded();
      await waitFor(() =>
        expect(opsOf(server, "mentions.list")).toHaveLength(1),
      );
      const pair = await openService("Jira");
      await typeAlphaName(user, pair, "Fresh Reviewer");

      await refreshMentions(
        server,
        mounted.queryClient,
        OTHER_WORKSPACE_CHOICE,
      );
      await within(pair).findByText("Mention changes unavailable");
      // A check of the held name would be refused; Slack must not ask for it.
      server.state.mentionNameFailure = { kind: "mention_taken" };

      const openSlack = async (): Promise<HTMLElement> => {
        const region = screen.getByRole("region", { name: "Channels" });
        await user.click(within(region).getByRole("button", { name: "Slack" }));
        return screen.findByRole("dialog", { name: "Slack" });
      };
      const closeSlack = async (slack: HTMLElement): Promise<void> => {
        if (phone) await user.keyboard("{Escape}");
        else
          await user.click(
            within(slack).getByRole("button", { name: "Close Slack" }),
          );
        await waitFor(() =>
          expect(screen.queryByRole("dialog", { name: "Slack" })).toBeNull(),
        );
      };
      // The held name has no target left, so leaving its menu asks no check.
      // A phone sheet is modal, so it is closed before the Slack row is
      // reachable; a desktop submenu is left by pressing the row itself.
      if (phone) {
        await user.click(within(pair).getByRole("button", { name: "Done" }));
        await waitFor(() =>
          expect(screen.queryByRole("dialog", { name: "Jira" })).toBeNull(),
        );
      }
      const slack = await openSlack();
      await closeSlack(slack);
      const reopened = await openSlack();
      expect(
        within(reopened).queryByText(/Taken in|Couldn’t verify/),
      ).toBeNull();
      expect(opsOf(server, "mention-name.check")).toHaveLength(0);

      await refreshMentions(server, mounted.queryClient, ALPHA_CHOICE);
      const restored = await screen.findByRole("dialog", { name: "Jira" });
      expect(
        within(restored)
          .getByRole("textbox", { name: "Mention name" })
          .getAttribute("value"),
      ).toBe("Fresh Reviewer");
      // A modal Jira sheet hides a Slack sheet still open behind it.
      await waitFor(() =>
        expect(screen.getAllByRole("dialog", { hidden: true })).toEqual([
          restored,
        ]),
      );
      expect(opsOf(server, "mention-name.check")).toHaveLength(0);
    },
  );
});

describe("leaving a mention submenu for a chat row", () => {
  it("checks the held name once and opens Slack on a single click", async () => {
    const server = alphaServer([ENABLED_SLACK]);
    const user = setupConnectorUser();
    mount(server, EDITABLE);
    await sectionLoaded();
    await waitFor(() => expect(opsOf(server, "mentions.list")).toHaveLength(1));
    const pair = await openService("Jira");
    await typeAlphaName(user, pair, "Fresh Reviewer");

    const region = screen.getByRole("region", { name: "Channels" });
    await user.click(within(region).getByRole("button", { name: "Slack" }));

    await screen.findByRole("dialog", { name: "Slack" });
    expect(screen.queryByRole("dialog", { name: "Jira" })).toBeNull();
    expect(opsOf(server, "mention-name.check")).toHaveLength(1);
  });

  it("keeps the menu open on a refused check, then returns focus to its row when the menu closes itself", async () => {
    const server = alphaServer([ENABLED_SLACK]);
    const user = setupConnectorUser();
    mount(server, EDITABLE);
    await sectionLoaded();
    await waitFor(() => expect(opsOf(server, "mentions.list")).toHaveLength(1));
    const pair = await openService("Jira");
    await typeAlphaName(user, pair, "Taken Reviewer");
    server.state.mentionNameFailure = { kind: "mention_taken" };

    const region = screen.getByRole("region", { name: "Channels" });
    await user.click(within(region).getByRole("button", { name: "Slack" }));

    await within(pair).findByText("Taken in Jira · Alpha");
    expect(screen.queryByRole("dialog", { name: "Slack" })).toBeNull();

    server.state.mentionNameFailure = null;
    const input = within(pair).getByRole("textbox", { name: "Mention name" });
    await user.clear(input);
    await user.type(input, "Free Reviewer");
    await user.click(within(pair).getByRole("button", { name: "Close Jira" }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Jira" })).toBeNull();
      expect(document.activeElement).toBe(
        within(region).getByRole("button", { name: "Jira" }),
      );
    });
  });
});

describe("switching a service off while its name is edited", () => {
  it("drops a refused name and saves only the removal", async () => {
    const server = alphaServer([ENABLED_SLACK]);
    const user = setupConnectorUser();
    mount(server, EDITABLE);
    await sectionLoaded();
    const pair = await openService("Jira");
    await typeAlphaName(user, pair, "Taken Reviewer");
    server.state.mentionNameFailure = { kind: "mention_taken" };
    await user.keyboard("{Escape}");
    await within(pair).findByText("Taken in Jira · Alpha");

    const region = screen.getByRole("region", { name: "Channels" });
    const toggle = within(region).getByRole("switch", { name: "Jira" });
    await user.click(toggle);
    await waitFor(() =>
      expect(toggle.getAttribute("aria-checked")).toBe("false"),
    );
    expect(screen.queryByRole("dialog", { name: "Jira" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(opsOf(server, "mentions.update")).toHaveLength(1),
    );
    expect(opsOf(server, "mentions.update")[0]).toMatchObject({
      write: { ...BOT, provider: "jira", scopeKeys: [] },
    });
    expect(opsOf(server, "mention-name.update")).toHaveLength(0);
  });
});

describe("a failed channels read leaves the mention part drawn", () => {
  it("draws mention rows and their panel beside Retry when the first channels read fails", async () => {
    const server = alphaServer([NOT_CONNECTED_SLACK]);
    server.state.channelsFailure = { kind: "unavailable" };
    const user = setupConnectorUser();
    mount(server, EDITABLE);
    await screen.findByText("channels failed");
    await screen.findByText("Couldn't load Channels.");

    const region = screen.getByRole("region", { name: "Channels" });
    expect(within(region).getByText("@traycerai Alpha Reviewer")).toBeTruthy();
    expect(within(region).getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add to Slack" })).toBeNull();
    const pair = await openService("Jira");
    expect(within(pair).getByText("All projects")).toBeTruthy();

    await user.keyboard("{Escape}");
    server.state.channelsFailure = null;
    await user.click(within(region).getByRole("button", { name: "Retry" }));
    await sectionLoaded();
    expect(screen.queryByText("Couldn't load Channels.")).toBeNull();
    expect(screen.getByRole("button", { name: "Add to Slack" })).toBeTruthy();
  });

  it("keeps the mention part and Discard changes when a refetch fails over cached channels", async () => {
    const server = alphaServer([ENABLED_SLACK]);
    const user = setupConnectorUser();
    const mounted = mount(server, EDITABLE);
    await sectionLoaded();
    await waitFor(() => expect(opsOf(server, "mentions.list")).toHaveLength(1));
    const pair = await openService("Jira");
    await typeAlphaName(user, pair, "Fresh Reviewer");

    server.state.channelsFailure = { kind: "unavailable" };
    await refreshMentions(server, mounted.queryClient, OTHER_WORKSPACE_CHOICE);
    await screen.findByText("Couldn't load Channels.");
    await within(pair).findByText("Mention changes unavailable");
    await user.click(within(pair).getByRole("button", { name: "Close Jira" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Jira" })).toBeNull(),
    );

    const region = screen.getByRole("region", { name: "Channels" });
    expect(within(region).getByRole("button", { name: "Jira" })).toBeTruthy();
    expect(within(region).getByText("@traycerai Alpha Reviewer")).toBeTruthy();
    expect(within(region).getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(
      within(region).getByRole("button", { name: "Discard changes" }),
    ).toBeTruthy();
    expect(within(region).queryByRole("button", { name: "Slack" })).toBeNull();
  });
});

describe("mention names after a rename", () => {
  const CUSTOM_NAME = {
    ...PAIR_NAME_ZULU,
    mentionName: "Reviewer",
    followsDisplayName: false,
  };
  const names = (alpha: string): ConnectorMentionChoice => ({
    ...PAIR_CHOICE,
    names: [CUSTOM_NAME, { ...PAIR_NAME_ALPHA, mentionName: alpha }],
  });
  const GAP: ConnectorMentionChoice = { ...PAIR_CHOICE, names: [] };
  const renamedOptions = { ...EDITABLE, botName: "Release Bot" };

  beforeEach(() => {
    useBotRenameStore.setState({ renames: new Map() });
    vi.useFakeTimers();
  });

  const advance = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  const reads = (server: Server) => opsOf(server, "mentions.list").length;
  const rename = () =>
    act(() => {
      useBotRenameStore
        .getState()
        .note(BOT.taskId, BOT.botChatId, renamedOptions.botName);
    });

  /** The section with the panel open, before any rename. */
  async function openPair(choice: ConnectorMentionChoice) {
    const server = pairServer();
    server.state.mentions = [choice];
    const view = mount(server, renamedOptions);
    await advance(100);
    fireEvent.click(screen.getByRole("button", { name: "Jira" }));
    const panel = within(screen.getByRole("dialog", { name: "Jira" }));
    return { server, view, panel };
  }

  it("reads each second until the new name is back, then stops", async () => {
    const { server, panel } = await openPair(GAP);
    expect(panel.getByText("Mention name unavailable")).toBeTruthy();
    const before = reads(server);
    rename();
    await advance(2_100);
    expect(reads(server)).toBe(before + 3);
    expect(screen.queryByText("Loading mentions…")).toBeNull();

    server.state.mentions = [names("Release Bot 2")];
    await advance(1_000);
    expect(panel.getByText("@traycerai Release Bot 2")).toBeTruthy();
    expect(panel.queryByText("Mention name unavailable")).toBeNull();
    const settled = reads(server);
    await advance(20_000);
    expect(reads(server)).toBe(settled);
  });

  it("hides only the retired name, and after 15 seconds shows what the server has", async () => {
    const { server, panel } = await openPair(names("Triage Bot"));
    expect(panel.getByText("@traycerai Triage Bot")).toBeTruthy();
    rename();
    expect(panel.queryByText("@traycerai Triage Bot")).toBeNull();
    await advance(14_000);
    expect(panel.queryByText("@traycerai Triage Bot")).toBeNull();
    expect(panel.getByText("@traycerai Reviewer")).toBeTruthy();

    await advance(1_100);
    expect(panel.getByText("@traycerai Triage Bot")).toBeTruthy();
    const stopped = reads(server);
    await advance(20_000);
    expect(reads(server)).toBe(stopped);
  });

  it("does not read again without a rename, or once the settings are closed", async () => {
    const { server, view } = await openPair(GAP);
    const opened = reads(server);
    await advance(20_000);
    expect(reads(server)).toBe(opened);

    rename();
    await advance(1_100);
    view.unmount();
    const closed = reads(server);
    expect(closed).toBeGreaterThan(opened);
    await advance(20_000);
    expect(reads(server)).toBe(closed);
  });
});
