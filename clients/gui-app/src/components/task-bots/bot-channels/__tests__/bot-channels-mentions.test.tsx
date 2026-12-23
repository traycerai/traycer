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
import type {
  ConnectorGitlabConnected,
  ConnectorMentionChoice,
  ConnectorMentionProject,
} from "@traycer/protocol/environment/connector-mentions";
import type { ConnectorTriggerDescriptor } from "@traycer/protocol/environment/connector-trigger-descriptors";
import {
  BOT,
  createServer,
  EDITABLE,
  ENABLED_SLACK,
  GITLAB_DESCRIPTOR,
  GITLAB_INSTALL,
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

const LINEAR_INSTALL = "linear-install-1";
const WORKSPACE_KEY = "a".repeat(64);
const MENTION_DESCRIPTOR: ConnectorTriggerDescriptor = {
  provider: "linear",
  bindingSchema: {
    triggers: [],
    scopeKinds: ["team"],
    mentionScope: { key: "all", label: "All teams", narrowKind: "team" },
  },
  installs: [{ installKey: LINEAR_INSTALL, accountDisplayName: "Traycer" }],
};
const LINEAR_CHOICE: ConnectorMentionChoice = {
  provider: "linear",
  state: "everywhere",
  scopes: [],
  names: [
    {
      installKey: LINEAR_INSTALL,
      scopeKey: null,
      mentionName: "Triage Bot 2",
      workspaceKey: WORKSPACE_KEY,
      workspaceLabel: "Traycer",
      followsDisplayName: false,
    },
  ],
};
const GITHUB_INSTALL_Z = {
  installKey: "account-z",
  accountDisplayName: "Zulu",
};
const GITHUB_INSTALL_A = {
  installKey: "account-a",
  accountDisplayName: "Alpha",
};
const GITHUB_INSTALLS = [GITHUB_INSTALL_Z, GITHUB_INSTALL_A];
const GITHUB_NAME_ZULU = {
  installKey: "account-z",
  scopeKey: null,
  mentionName: "Triage Bot",
  workspaceKey: "1".repeat(64),
  workspaceLabel: "Zulu",
  followsDisplayName: true,
};
const GITHUB_NAME_ALPHA = {
  installKey: "account-a",
  scopeKey: null,
  mentionName: "Triage Bot",
  workspaceKey: "2".repeat(64),
  workspaceLabel: "Alpha",
  followsDisplayName: true,
};
const GITHUB_DESCRIPTOR: ConnectorTriggerDescriptor = {
  provider: "github",
  bindingSchema: {
    triggers: [],
    scopeKinds: ["repo"],
    mentionScope: { key: "all", label: "All repositories", narrowKind: "repo" },
  },
  installs: GITHUB_INSTALLS,
};
const GITHUB_ALPHA_DESCRIPTOR: ConnectorTriggerDescriptor = {
  ...GITHUB_DESCRIPTOR,
  installs: [GITHUB_INSTALL_A],
};
const GITHUB_CHOICE: ConnectorMentionChoice = {
  provider: "github",
  state: "everywhere",
  scopes: [],
  names: [GITHUB_NAME_ZULU, GITHUB_NAME_ALPHA],
};
const GITLAB_WORKSPACE = "d".repeat(64);
const GITLAB_NAME = {
  installKey: GITLAB_INSTALL,
  scopeKey: "project:42",
  mentionName: "Triage Bot",
  workspaceKey: GITLAB_WORKSPACE,
  workspaceLabel: "Acme Workspace",
  followsDisplayName: true,
};
const GITLAB_CHOICE: ConnectorMentionChoice = {
  provider: "gitlab",
  state: "everywhere",
  scopes: [],
  names: [GITLAB_NAME],
};

function serverFor(choice: ConnectorMentionChoice | undefined) {
  const selected = choice ?? LINEAR_CHOICE;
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
  ...GITHUB_NAME_ALPHA,
  mentionName: "Alpha Reviewer",
  followsDisplayName: false,
};
const ALPHA_CHOICE: ConnectorMentionChoice = {
  ...GITHUB_CHOICE,
  names: [ALPHA_NAME],
};
// The same install, whose only workspace is another one: a name edit held
// for ALPHA_NAME has no target here.
const OTHER_WORKSPACE_CHOICE: ConnectorMentionChoice = {
  ...GITHUB_CHOICE,
  names: [
    { ...ALPHA_NAME, workspaceKey: "9".repeat(64), workspaceLabel: "Other" },
  ],
};

function alphaServer(channels: BotChannel[]) {
  return createServer({
    channels,
    descriptors: [GITHUB_ALPHA_DESCRIPTOR],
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

function githubServer() {
  return createServer({
    channels: [NOT_CONNECTED_SLACK],
    descriptors: [GITHUB_DESCRIPTOR],
    mentions: [GITHUB_CHOICE],
    optionsByInstall: {
      "account-a": [{ key: "repo:alpha/service", label: "Alpha repo" }],
      "account-z": [{ key: "repo:zulu/other", label: "Zulu repo" }],
    },
  });
}

async function openService(provider: string): Promise<HTMLElement> {
  const service = await screen.findByRole("button", { name: provider });
  await userEvent.setup().click(service);
  return screen.getByRole("dialog", { name: provider });
}

describe("bot mention settings", () => {
  it("loads a workspace name only after Edit, validates it, then saves its new value", async () => {
    const server = serverFor(undefined);
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await sectionLoaded();

    await waitFor(() => expect(opsOf(server, "mentions.list")).toHaveLength(1));
    expect(screen.getByText("@traycerai Triage Bot 2")).toBeTruthy();
    expect(opsOf(server, "mention-name.get")).toHaveLength(0);

    const submenu = await openService("Linear");
    expect(
      within(submenu).getByRole("button", {
        name: "Copy @traycerai Triage Bot 2",
      }),
    ).toBeTruthy();
    expect(within(submenu).getByText("All teams")).toBeTruthy();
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
        provider: "linear",
        installKey: LINEAR_INSTALL,
        mentionName: "Triage Bot 3",
      },
    });
    expect(opsOf(server, "channels.update")).toHaveLength(0);
  });

  it("switches a mention off through its own update and never writes a channel connection", async () => {
    const server = serverFor(undefined);
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await sectionLoaded();

    await user.click(await screen.findByRole("switch", { name: "Linear" }));
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(opsOf(server, "mentions.update")).toHaveLength(1),
    );
    expect(opsOf(server, "mentions.update")[0]).toMatchObject({
      op: "mentions.update",
      write: {
        ...BOT,
        provider: "linear",
        installKey: LINEAR_INSTALL,
        scopeKeys: [],
      },
    });
    expect(opsOf(server, "channels.update")).toHaveLength(0);
  });

  it("uses the smallest GitHub install as the write witness with descriptors in reverse order", async () => {
    const server = githubServer();
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await sectionLoaded();
    await user.click(await screen.findByRole("switch", { name: "GitHub" }));
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(opsOf(server, "mentions.update")).toHaveLength(1),
    );
    expect(opsOf(server, "mentions.update")[0]).toMatchObject({
      op: "mentions.update",
      write: {
        ...BOT,
        provider: "github",
        installKey: "account-a",
        scopeKeys: [],
      },
    });
    expect(opsOf(server, "channels.update")).toHaveLength(0);
  });

  it("saves narrowed GitHub scopes for multiple installs in otherInstalls", async () => {
    const server = githubServer();
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await sectionLoaded();
    const submenu = await openService("GitHub");

    await user.click(within(submenu).getByRole("button", { name: "Alpha" }));
    await user.click(
      await within(submenu).findByRole("button", { name: "Alpha repo" }),
    );
    await user.click(within(submenu).getByRole("button", { name: "Zulu" }));
    await user.click(
      await within(submenu).findByRole("button", { name: "Zulu repo" }),
    );
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(opsOf(server, "mentions.update")).toHaveLength(1),
    );
    expect(opsOf(server, "mentions.update")[0]).toMatchObject({
      op: "mentions.update",
      write: {
        ...BOT,
        provider: "github",
        installKey: "account-a",
        scopeKeys: ["repo:alpha/service"],
        otherInstalls: [
          { installKey: "account-z", scopeKeys: ["repo:zulu/other"] },
        ],
      },
    });
  });

  it("isolates workspace name-read failures between GitHub accounts", async () => {
    const server = githubServer();
    const names = [
      {
        ...GITHUB_NAME_ZULU,
        mentionName: "Zulu Reviewer",
        followsDisplayName: false,
      },
      {
        ...GITHUB_NAME_ALPHA,
        mentionName: "Alpha Reviewer",
        followsDisplayName: false,
      },
    ];
    server.state.mentions = [{ ...GITHUB_CHOICE, names }];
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
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await sectionLoaded();
    await waitFor(() => expect(opsOf(server, "mentions.list")).toHaveLength(1));
    const submenu = await openService("GitHub");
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
      ...GITHUB_CHOICE,
      names: [{ ...GITHUB_NAME_ALPHA, mentionName: "Alpha Reviewer" }],
    };
    const server = createServer({
      channels: [NOT_CONNECTED_SLACK],
      descriptors: [GITHUB_ALPHA_DESCRIPTOR],
      mentions: [alphaOnly],
      mentionNameByInstall: {
        "account-a": {
          mentionName: "Alpha Reviewer",
          version: "00000000-0000-4000-8000-000000000011",
          workspaceLabel: "Alpha",
          workspaceKey: GITHUB_NAME_ALPHA.workspaceKey,
          followsDisplayName: false,
        },
      },
    });
    const user = userEvent.setup();
    const mounted = mount(server, EDITABLE);
    await sectionLoaded();
    await waitFor(() => expect(opsOf(server, "mentions.list")).toHaveLength(1));
    const submenu = await openService("GitHub");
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
    await within(submenu).findByText("Taken in GitHub · Alpha");

    server.state.mentionsFailure = { kind: "unavailable" };
    await mounted.queryClient.invalidateQueries();
    await screen.findByRole("button", { name: "Retry" });
    const failedListReads = opsOf(server, "mentions.list").length;
    expect(failedListReads).toBeGreaterThan(1);

    server.state.mentionsFailure = null;
    server.state.descriptors = [{ ...GITHUB_DESCRIPTOR }];
    server.state.mentions = [
      {
        ...GITHUB_CHOICE,
        names: [GITHUB_NAME_ALPHA, GITHUB_NAME_ZULU],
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
    await screen.findByText("Taken in GitHub · Alpha");

    const replacementName = {
      ...GITHUB_NAME_ALPHA,
      installKey: "account-a-replacement",
      workspaceKey: "3".repeat(64),
      workspaceLabel: "Replacement Alpha",
    };
    server.state.descriptors = [
      {
        ...GITHUB_DESCRIPTOR,
        installs: [
          { ...GITHUB_INSTALL_A, installKey: "account-a-replacement" },
          GITHUB_INSTALL_Z,
        ],
      },
    ];
    server.state.mentions = [
      {
        ...GITHUB_CHOICE,
        names: [replacementName, GITHUB_NAME_ZULU],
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
    const replacement = await openService("GitHub");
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
      ...LINEAR_CHOICE,
      names: [
        {
          installKey: LINEAR_INSTALL,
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
    const user = userEvent.setup();
    mount(server, { ...EDITABLE, botName: "Reviewer 3" });
    await sectionLoaded();
    await waitFor(() => expect(opsOf(server, "mentions.list")).toHaveLength(1));
    expect(screen.getByText("@traycerai Reviewer 2")).toBeTruthy();
    const submenu = await openService("Linear");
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
    const reopened = await openService("Linear");
    expect(within(reopened).getByText("@traycerai Reviewer 3")).toBeTruthy();
  });

  it("keeps a taken workspace name open on Escape and Save", async () => {
    const server = serverFor(undefined);
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await sectionLoaded();
    await waitFor(() => expect(opsOf(server, "mentions.list")).toHaveLength(1));
    const submenu = await openService("Linear");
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
    await user.keyboard("{Enter}");
    await screen.findByText("Taken in Linear · Traycer");
    await user.keyboard("{Escape}");
    await screen.findByText("Taken in Linear · Traycer");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Taken in Linear · Traycer");
    expect(screen.getByRole("dialog", { name: "Linear" })).toBeTruthy();
    expect(opsOf(server, "mention-name.check").length).toBeGreaterThanOrEqual(
      2,
    );
    expect(opsOf(server, "mention-name.update")).toHaveLength(0);
  });

  it("closes an untouched name editor without checking or pinning the automatic name", async () => {
    const server = serverFor(undefined);
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await sectionLoaded();
    await waitFor(() => expect(opsOf(server, "mentions.list")).toHaveLength(1));
    const submenu = await openService("Linear");
    await user.click(
      within(submenu).getByRole("button", { name: "Edit mention name" }),
    );
    await within(submenu).findByRole("textbox", { name: "Mention name" });
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Linear" })).toBeNull(),
    );
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(opsOf(server, "mention-name.get")).toHaveLength(1);
    expect(opsOf(server, "mention-name.check")).toHaveLength(0);
    expect(opsOf(server, "mention-name.update")).toHaveLength(0);
  });

  it("does not check or write when a normalized draft equals the loaded name", async () => {
    const server = serverFor(undefined);
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await sectionLoaded();
    await waitFor(() => expect(opsOf(server, "mentions.list")).toHaveLength(1));
    const submenu = await openService("Linear");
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
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await sectionLoaded();
    await waitFor(() => expect(opsOf(server, "mentions.list")).toHaveLength(1));
    const submenu = await openService("Linear");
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
      mentions: [LINEAR_CHOICE],
      options: [{ key: "team:core", label: "Core" }],
      moreOptions: [{ key: "team:operations", label: "Operations team" }],
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await sectionLoaded();
    await waitFor(() => expect(opsOf(server, "mentions.list")).toHaveLength(1));
    const submenu = await openService("Linear");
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
      mentions: [LINEAR_CHOICE],
      options: [{ key: "team:core", label: "Core" }],
      moreOptions: [{ key: "team:operations", label: "Operations team" }],
    });
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await sectionLoaded();
    await waitFor(() => expect(opsOf(server, "mentions.list")).toHaveLength(1));
    const submenu = await openService("Linear");
    await user.click(
      await within(submenu).findByRole("button", { name: "Show more" }),
    );
    await within(submenu).findByRole("button", { name: "Operations team" });
    await user.click(
      within(submenu).getByRole("button", { name: "Operations team" }),
    );
    await user.click(
      within(submenu).getByRole("button", { name: "All teams" }),
    );
    await waitFor(() =>
      expect(
        within(submenu)
          .getByRole("button", { name: "All teams" })
          .getAttribute("aria-pressed"),
      ).toBe("true"),
    );
    await user.keyboard("{Escape}");
    const reopened = await openService("Linear");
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
        provider: "linear",
        installKey: LINEAR_INSTALL,
        scopeKeys: ["team:operations"],
      },
    });
  });

  it("keeps account A's second-page label when account B changes", async () => {
    const server = createServer({
      channels: [NOT_CONNECTED_SLACK],
      descriptors: [GITHUB_DESCRIPTOR],
      mentions: [GITHUB_CHOICE],
      optionsByProvider: {
        github: {
          root: [{ key: "repo:alpha/first", label: "Alpha first repository" }],
          "page-2": [
            { key: "repo:alpha/second", label: "Alpha second repository" },
          ],
        },
      },
      moreOptions: [
        { key: "repo:alpha/second", label: "Alpha second repository" },
      ],
    });
    const user = userEvent.setup();
    const mounted = mount(server, EDITABLE);
    await sectionLoaded();
    await waitFor(() => expect(opsOf(server, "mentions.list")).toHaveLength(1));
    const submenu = await openService("GitHub");
    await user.click(within(submenu).getByRole("button", { name: "Alpha" }));
    await user.click(
      await within(submenu).findByRole("button", { name: "Show more" }),
    );
    await user.click(
      await within(submenu).findByRole("button", {
        name: "Alpha second repository",
      }),
    );
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(opsOf(server, "mentions.update")).toHaveLength(1),
    );

    server.state.mentions = [
      {
        provider: "github",
        state: "narrowed",
        scopes: [{ installKey: "account-a", scopeKey: "repo:alpha/second" }],
        names: [
          GITHUB_NAME_ALPHA,
          {
            ...GITHUB_NAME_ZULU,
            mentionName: "Changed Zulu Name",
            workspaceLabel: "Zulu Updated",
          },
        ],
      },
    ];
    await mounted.queryClient.invalidateQueries();
    await waitFor(() => expect(opsOf(server, "mentions.list")).toHaveLength(2));

    expect(screen.getByText("Alpha second repository")).toBeTruthy();
    expect(screen.queryByText("repo:alpha/second")).toBeNull();
  });

  it("requires discard before reading a replacement project in the same GitLab workspace", async () => {
    const server = createServer({
      channels: [NOT_CONNECTED_SLACK],
      descriptors: [GITLAB_DESCRIPTOR],
      mentions: [
        {
          ...GITLAB_CHOICE,
          names: [{ ...GITLAB_NAME, followsDisplayName: false }],
        },
      ],
      mentionName: {
        mentionName: "Triage Bot",
        version: "00000000-0000-4000-8000-000000000001",
        workspaceLabel: "Acme Workspace",
        workspaceKey: GITLAB_WORKSPACE,
        followsDisplayName: false,
      },
    });
    const user = userEvent.setup();
    const mounted = mount(server, { ...EDITABLE, botName: "Other profile" });
    await sectionLoaded();
    await waitFor(() => expect(opsOf(server, "mentions.list")).toHaveLength(1));
    const submenu = await openService("GitLab");
    await user.click(
      within(submenu).getByRole("button", { name: "Edit mention name" }),
    );
    const input = within(submenu).getByRole("textbox", {
      name: "Mention name",
    });
    await waitFor(() => expect(input.getAttribute("value")).toBe("Triage Bot"));
    server.state.mentions = [
      {
        ...GITLAB_CHOICE,
        names: [{ ...GITLAB_NAME, scopeKey: "project:43" }],
      },
    ];
    await mounted.queryClient.invalidateQueries();
    await waitFor(() => expect(opsOf(server, "mentions.list")).toHaveLength(2));

    expect(
      within(submenu).getByText("Mention changes unavailable"),
    ).toBeTruthy();
    await user.click(
      within(submenu).getByRole("button", { name: "Discard changes" }),
    );
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "GitLab" })).toBeNull(),
    );
    const reopened = await openService("GitLab");
    await user.click(
      within(reopened).getByRole("button", { name: "Edit mention name" }),
    );
    await waitFor(() =>
      expect(opsOf(server, "mention-name.get")).toHaveLength(2),
    );
    const get = opsOf(server, "mention-name.get").at(-1);
    expect(get?.op === "mention-name.get" ? get.query.scopeKey : null).toBe(
      "project:43",
    );
  });

  it("offers discard for a GitLab workspace that disappeared while its name is edited", async () => {
    const server = createServer({
      channels: [NOT_CONNECTED_SLACK],
      descriptors: [GITLAB_DESCRIPTOR],
      mentions: [
        {
          ...GITLAB_CHOICE,
          names: [{ ...GITLAB_NAME, followsDisplayName: false }],
        },
      ],
      mentionName: {
        mentionName: "Triage Bot",
        version: "00000000-0000-4000-8000-000000000001",
        workspaceLabel: "Acme Workspace",
        workspaceKey: GITLAB_WORKSPACE,
        followsDisplayName: false,
      },
    });
    const user = userEvent.setup();
    const mounted = mount(server, { ...EDITABLE, botName: "Other profile" });
    await sectionLoaded();
    await waitFor(() => expect(opsOf(server, "mentions.list")).toHaveLength(1));
    const submenu = await openService("GitLab");
    await user.click(
      within(submenu).getByRole("button", { name: "Edit mention name" }),
    );
    server.state.mentions = [
      {
        ...GITLAB_CHOICE,
        names: [
          {
            ...GITLAB_NAME,
            workspaceKey: "e".repeat(64),
            workspaceLabel: "Other Workspace",
          },
        ],
      },
    ];
    await mounted.queryClient.invalidateQueries();
    await waitFor(() => expect(opsOf(server, "mentions.list")).toHaveLength(2));

    expect(
      within(submenu).getByText("Mention changes unavailable"),
    ).toBeTruthy();
    await user.click(
      within(submenu).getByRole("button", { name: "Discard changes" }),
    );
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "GitLab" })).toBeNull(),
    );
    expect(opsOf(server, "mention-name.check")).toHaveLength(0);
  });
});

const PROJECT_ONE = { key: "project:42", label: "acme/one" };
const PROJECT_TWO = { key: "project:43", label: "acme/two" };
const PROJECT_THREE = { key: "project:44", label: "acme/three" };
const PROJECT_FOUR = { key: "project:45", label: "acme/four" };

function connected(scopeKey: string): ConnectorGitlabConnected {
  return { installKey: GITLAB_INSTALL, scopeKey, state: "ready" };
}

function gitlabServer(gitlabProjects: ConnectorMentionProject[] | null) {
  return createServer({
    channels: [NOT_CONNECTED_SLACK],
    descriptors: [GITLAB_DESCRIPTOR],
    mentions: [GITLAB_CHOICE],
    gitlabProjects,
    options: [PROJECT_ONE],
  });
}

async function openGitlab(server: Server): Promise<HTMLElement> {
  mount(server, EDITABLE);
  await sectionLoaded();
  const menu = await openService("GitLab");
  await within(menu).findByRole("button", { name: "acme/one" });
  return menu;
}

function place(menu: HTMLElement, name: string): HTMLElement {
  return within(menu).getByRole("button", { name });
}

/** Presses "Connect a project" and picks acme/two, which has no rule yet. */
async function pickSecondProject(
  server: Server,
  user: UserEvent,
  menu: HTMLElement,
): Promise<void> {
  server.state.options = [PROJECT_ONE, PROJECT_TWO];
  await user.click(place(menu, "Connect a project"));
  const second = await within(menu).findByRole("button", { name: "acme/two" });
  expect(
    within(menu).getAllByRole("button", { name: "acme/one" }),
  ).toHaveLength(1);
  await user.click(second);
}

function projectListReads(server: Server): number {
  return opsOf(server, "options.list").filter(
    (request) => request.query.scopeKind === "mention-project",
  ).length;
}

describe("Connect a project", () => {
  it("is not offered when the server cannot connect one", async () => {
    const menu = await openGitlab(gitlabServer(null));

    expect(
      within(menu).queryByRole("button", { name: "Connect a project" }),
    ).toBeNull();
  });

  it("saves one project beside All, then reads the project list again", async () => {
    const server = gitlabServer([]);
    const user = userEvent.setup();
    const menu = await openGitlab(server);
    await pickSecondProject(server, user, menu);

    expect(place(menu, "acme/two").getAttribute("aria-pressed")).toBe("true");
    expect(
      place(menu, "All connected projects").getAttribute("aria-pressed"),
    ).toBe("true");
    expect(place(menu, "Connect a project").hasAttribute("disabled")).toBe(
      true,
    );

    const reads = projectListReads(server);
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Save" }));

    await screen.findByText("Channels:true");
    expect(
      opsOf(server, "mentions.update").map(({ write }) => write.scopeKeys),
    ).toEqual([["all", "project:43"]]);
    const reopened = await openService("GitLab");
    await within(reopened).findByRole("button", { name: "acme/two" });
    expect(projectListReads(server)).toBe(reads + 1);
    expect(place(reopened, "Connect a project").hasAttribute("disabled")).toBe(
      false,
    );
  });

  it("marks a project Traycer can't reply in as soon as it is saved", async () => {
    const server = gitlabServer([]);
    server.state.optionsByScopeKind = {
      "mention-project": [PROJECT_ONE],
      project: [PROJECT_ONE, PROJECT_TWO],
    };
    const user = userEvent.setup();
    const menu = await openGitlab(server);
    await pickSecondProject(server, user, menu);
    server.state.gitlabProjects = [
      {
        installKey: GITLAB_INSTALL,
        scopeKey: "project:43",
        replies: "unavailable",
      },
    ];
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Channels:true");

    const reopened = await openService("GitLab");
    await within(reopened).findByText("Hears events, can't reply");
  });

  it("keeps the waiting project when All is narrowed", async () => {
    const server = gitlabServer([]);
    const user = userEvent.setup();
    const menu = await openGitlab(server);
    await pickSecondProject(server, user, menu);

    await user.click(place(menu, "acme/one"));

    expect(
      place(menu, "All connected projects").getAttribute("aria-pressed"),
    ).toBe("false");
    expect(place(menu, "acme/two").getAttribute("aria-pressed")).toBe("true");
    expect(place(menu, "Connect a project").hasAttribute("disabled")).toBe(
      true,
    );
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Channels:true");
    expect(
      opsOf(server, "mentions.update").map(({ write }) =>
        [...write.scopeKeys].sort(),
      ),
    ).toEqual([["project:42", "project:43"]]);
  });

  it.each([
    {
      answers: "everywhere",
      choice: GITLAB_CHOICE,
      saved: ["all", "project:43"],
    },
    {
      answers: "in one project",
      choice: {
        ...GITLAB_CHOICE,
        state: "narrowed" as const,
        scopes: [{ installKey: GITLAB_INSTALL, scopeKey: "project:42" }],
      },
      saved: ["project:42", "project:43"],
    },
  ])(
    "offers and saves only a project that is not connected yet, for a bot that answers $answers",
    async ({ choice, saved }) => {
      const server = gitlabServer([]);
      server.state.mentions = [choice];
      server.state.gitlabConnected = [
        { ...connected("project:42"), label: "acme/one" },
        connected("project:44"),
        { ...connected("project:45"), state: "setting-up" },
      ];
      // acme/three is connected, but on a page of places not loaded yet.
      server.state.optionsByScopeKind = {
        "mention-project": [PROJECT_ONE],
        project: [PROJECT_ONE, PROJECT_TWO, PROJECT_THREE, PROJECT_FOUR],
      };
      const user = userEvent.setup();
      const menu = await openGitlab(server);
      await user.click(place(menu, "Connect a project"));

      const second = await within(menu).findByRole("button", {
        name: "acme/two",
      });
      expect(within(menu).queryByRole("button", { name: "acme/three" })).toBe(
        null,
      );
      expect(
        within(menu).getAllByRole("button", { name: /^acme\/four/ }),
      ).toHaveLength(1);
      await user.click(second);
      await user.keyboard("{Escape}");
      await user.click(screen.getByRole("button", { name: "Save" }));

      await screen.findByText("Channels:true");
      expect(
        opsOf(server, "mentions.update").map(({ write }) => write),
      ).toEqual([
        {
          ...BOT,
          provider: "gitlab",
          installKey: GITLAB_INSTALL,
          scopeKeys: saved,
        },
      ]);
    },
  );

  it("marks each connected project Traycer can't reply in", async () => {
    const server = gitlabServer([
      { installKey: GITLAB_INSTALL, scopeKey: "project:42", replies: "ready" },
      {
        installKey: GITLAB_INSTALL,
        scopeKey: "project:43",
        replies: "unavailable",
      },
      { installKey: GITLAB_INSTALL, scopeKey: "project:44", replies: "plan" },
    ]);
    server.state.options = [PROJECT_ONE, PROJECT_TWO, PROJECT_THREE];
    server.state.optionsByScopeKind = { "mention-project": [PROJECT_ONE] };
    const menu = await openGitlab(server);

    for (const name of ["acme/two", "acme/three"]) {
      const project = await within(menu).findByRole("button", {
        name: new RegExp(`^${name}`),
      });
      expect(
        within(project).getByText("Hears events, can't reply"),
      ).toBeTruthy();
    }
    expect(within(menu).getAllByText("Hears events, can't reply")).toHaveLength(
      2,
    );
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
      const user = userEvent.setup();
      const mounted = mount(server, EDITABLE);
      await sectionLoaded();
      await waitFor(() =>
        expect(opsOf(server, "mentions.list")).toHaveLength(1),
      );
      const github = await openService("GitHub");
      await typeAlphaName(user, github, "Fresh Reviewer");

      await refreshMentions(
        server,
        mounted.queryClient,
        OTHER_WORKSPACE_CHOICE,
      );
      await within(github).findByText("Mention changes unavailable");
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
        await user.click(within(github).getByRole("button", { name: "Done" }));
        await waitFor(() =>
          expect(screen.queryByRole("dialog", { name: "GitHub" })).toBeNull(),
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
      const restored = await screen.findByRole("dialog", { name: "GitHub" });
      expect(
        within(restored)
          .getByRole("textbox", { name: "Mention name" })
          .getAttribute("value"),
      ).toBe("Fresh Reviewer");
      // A modal GitHub sheet hides a Slack sheet still open behind it.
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
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await sectionLoaded();
    await waitFor(() => expect(opsOf(server, "mentions.list")).toHaveLength(1));
    const github = await openService("GitHub");
    await typeAlphaName(user, github, "Fresh Reviewer");

    const region = screen.getByRole("region", { name: "Channels" });
    await user.click(within(region).getByRole("button", { name: "Slack" }));

    await screen.findByRole("dialog", { name: "Slack" });
    expect(screen.queryByRole("dialog", { name: "GitHub" })).toBeNull();
    expect(opsOf(server, "mention-name.check")).toHaveLength(1);
  });

  it("keeps the menu open on a refused check, then returns focus to its row when the menu closes itself", async () => {
    const server = alphaServer([ENABLED_SLACK]);
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await sectionLoaded();
    await waitFor(() => expect(opsOf(server, "mentions.list")).toHaveLength(1));
    const github = await openService("GitHub");
    await typeAlphaName(user, github, "Taken Reviewer");
    server.state.mentionNameFailure = { kind: "mention_taken" };

    const region = screen.getByRole("region", { name: "Channels" });
    await user.click(within(region).getByRole("button", { name: "Slack" }));

    await within(github).findByText("Taken in GitHub · Alpha");
    expect(screen.queryByRole("dialog", { name: "Slack" })).toBeNull();

    server.state.mentionNameFailure = null;
    const input = within(github).getByRole("textbox", { name: "Mention name" });
    await user.clear(input);
    await user.type(input, "Free Reviewer");
    await user.click(
      within(github).getByRole("button", { name: "Close GitHub" }),
    );

    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "GitHub" })).toBeNull();
      expect(document.activeElement).toBe(
        within(region).getByRole("button", { name: "GitHub" }),
      );
    });
  });
});

describe("switching a service off while its name is edited", () => {
  it("drops a refused name and saves only the removal", async () => {
    const server = alphaServer([ENABLED_SLACK]);
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await sectionLoaded();
    const github = await openService("GitHub");
    await typeAlphaName(user, github, "Taken Reviewer");
    server.state.mentionNameFailure = { kind: "mention_taken" };
    await user.keyboard("{Escape}");
    await within(github).findByText("Taken in GitHub · Alpha");

    const region = screen.getByRole("region", { name: "Channels" });
    const toggle = within(region).getByRole("switch", { name: "GitHub" });
    await user.click(toggle);
    await waitFor(() =>
      expect(toggle.getAttribute("aria-checked")).toBe("false"),
    );
    expect(screen.queryByRole("dialog", { name: "GitHub" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(opsOf(server, "mentions.update")).toHaveLength(1),
    );
    expect(opsOf(server, "mentions.update")[0]).toMatchObject({
      write: { ...BOT, provider: "github", scopeKeys: [] },
    });
    expect(opsOf(server, "mention-name.update")).toHaveLength(0);
  });
});

describe("a failed channels read leaves the mention part drawn", () => {
  it("draws mention rows and their panel beside Retry when the first channels read fails", async () => {
    const server = alphaServer([NOT_CONNECTED_SLACK]);
    server.state.channelsFailure = { kind: "unavailable" };
    const user = userEvent.setup();
    mount(server, EDITABLE);
    await screen.findByText("channels failed");
    await screen.findByText("Couldn't load Channels.");

    const region = screen.getByRole("region", { name: "Channels" });
    expect(within(region).getByText("@traycerai Alpha Reviewer")).toBeTruthy();
    expect(within(region).getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Connect Slack" })).toBeNull();
    const github = await openService("GitHub");
    expect(within(github).getByText("All repositories")).toBeTruthy();

    await user.keyboard("{Escape}");
    server.state.channelsFailure = null;
    await user.click(within(region).getByRole("button", { name: "Retry" }));
    await sectionLoaded();
    expect(screen.queryByText("Couldn't load Channels.")).toBeNull();
    expect(screen.getByRole("button", { name: "Connect Slack" })).toBeTruthy();
  });

  it("keeps the mention part and Discard changes when a refetch fails over cached channels", async () => {
    const server = alphaServer([ENABLED_SLACK]);
    const user = userEvent.setup();
    const mounted = mount(server, EDITABLE);
    await sectionLoaded();
    await waitFor(() => expect(opsOf(server, "mentions.list")).toHaveLength(1));
    const github = await openService("GitHub");
    await typeAlphaName(user, github, "Fresh Reviewer");

    server.state.channelsFailure = { kind: "unavailable" };
    await refreshMentions(server, mounted.queryClient, OTHER_WORKSPACE_CHOICE);
    await screen.findByText("Couldn't load Channels.");
    await within(github).findByText("Mention changes unavailable");
    await user.click(
      within(github).getByRole("button", { name: "Close GitHub" }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "GitHub" })).toBeNull(),
    );

    const region = screen.getByRole("region", { name: "Channels" });
    expect(within(region).getByRole("button", { name: "GitHub" })).toBeTruthy();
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
    ...GITHUB_NAME_ZULU,
    mentionName: "Reviewer",
    followsDisplayName: false,
  };
  const names = (alpha: string): ConnectorMentionChoice => ({
    ...GITHUB_CHOICE,
    names: [CUSTOM_NAME, { ...GITHUB_NAME_ALPHA, mentionName: alpha }],
  });
  const GAP: ConnectorMentionChoice = { ...GITHUB_CHOICE, names: [] };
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

  /** The section with GitHub's panel open, before any rename. */
  async function openGithub(choice: ConnectorMentionChoice) {
    const server = githubServer();
    server.state.mentions = [choice];
    const view = mount(server, renamedOptions);
    await advance(100);
    fireEvent.click(screen.getByRole("button", { name: "GitHub" }));
    const panel = within(screen.getByRole("dialog", { name: "GitHub" }));
    return { server, view, panel };
  }

  it("reads each second until the new name is back, then stops", async () => {
    const { server, panel } = await openGithub(GAP);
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
    const { server, panel } = await openGithub(names("Triage Bot"));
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
    const { server, view } = await openGithub(GAP);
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
