import { removeFromConnectors } from "@/components/task-bots/bot-channels/__tests__/remove-from-connectors";
/**
 * Linear in a bot's Channels: its row, its tile, and what "Linear settings"
 * opens. Over the fake connector server.
 */
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConnectorMentionChoice } from "@traycer/protocol/environment/connector-mentions";
import type { SlackAppState } from "@traycer/protocol/environment/connector-slack-app";
import type { ConnectorTriggerDescriptor } from "@traycer/protocol/environment/connector-trigger-descriptors";
import {
  LINEAR_CONNECTED,
  linearService,
} from "@traycer/protocol/environment/__fixtures__/linear-service-fixture";
import {
  chatProjection,
  coolAllEpics,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { warmTask } from "@/components/task-bots/__tests__/chat-mark-fixture";
import {
  BOT,
  DISABLED_SLACK,
  EDITABLE,
  UNCONNECTED_GITHUB,
  buttonOf,
  connectRequests,
  chatMention,
  createServer,
  mountInTask,
  opsOf,
  pendingFields,
  slackService,
  sectionLoaded,
  type HarnessOptions,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  ADDED,
  ENGINEERING,
  EVERYWHERE,
  HANDLE,
  IN_ENGINEERING,
  INSTALLED,
  ISSUE,
  NOT_INSTALLED,
  REMOVED,
  linearServer,
  type Linear,
} from "@/components/task-bots/bot-channels/__tests__/linear-test-fixtures";
import {
  closeBotSettings,
  openBotListening,
} from "@/components/task-bots/bot-settings-dialog-store";
import { useBotRenameStore } from "@/stores/task-bots/bot-rename-store";
import {
  chooseOption,
  openCombobox,
} from "@/components/task-bots/bot-triggers/__tests__/bot-triggers-test-support";
import { setupBotChannelsHooks } from "./bot-channels-support";

const JIRA: ConnectorTriggerDescriptor = {
  provider: "jira",
  bindingSchema: {
    triggers: [],
    scopeKinds: ["project"],
    mentionScope: {
      key: "all",
      label: "All projects",
      narrowKind: "project",
    },
  },
  installs: [{ installKey: "jira-1", accountDisplayName: "Acme" }],
};

// Which environment the bot's computer is in, and what that environment's
// connector read answers.
const workspace = vi.hoisted(
  (): { key: string | null; allowed: boolean; read: boolean } => ({
    key: null,
    allowed: true,
    read: true,
  }),
);
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/hooks/environment/use-host-own-environment", () => ({
  useHostOwnEnvironment: () => ({ environmentId: "env-a", resolved: true }),
}));
vi.mock(
  "@/hooks/environment/use-connector-services",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/environment/use-connector-services")
    >()),
    useConnectorServices: () => ({
      answer: null,
      isViewAllowed: () => workspace.allowed,
      data: workspace.read
        ? {
            connectors: [
              {
                ...linearService(
                  {
                    environmentId: "env-a",
                    tools: {
                      serverId: "server-1",
                      updatedAt: "2026-12-12T08:30:00.000Z",
                    },
                    install: {
                      installKey: "linear-install-1",
                      ownershipGeneration: "generation-1",
                      credentialRevision: 1,
                    },
                  },
                  LINEAR_CONNECTED,
                ),
                linear: { workspaceUrlKey: workspace.key, adminWait: null },
              },
            ],
          }
        : undefined,
    }),
  }),
);

setupBotChannelsHooks();

const writeText = vi.fn<(text: string) => Promise<void>>();

afterEach(() => {
  closeBotSettings();
  vi.unstubAllGlobals();
  coolAllEpics();
  useBotRenameStore.setState({ renames: new Map() });
  workspace.key = null;
  workspace.allowed = true;
  workspace.read = true;
  writeText.mockReset();
  Reflect.deleteProperty(navigator, "clipboard");
});

function mountReviewer(server: Server, options: HarnessOptions) {
  const task = warmTask(BOT.taskId, [
    chatProjection(BOT.botChatId, { title: "Reviewer", chatKind: "bot" }),
    chatProjection("worker-1", {
      title: "Issue triage",
      chatKind: "agent",
      parentId: BOT.botChatId,
    }),
    chatProjection("thread-1", {
      title: "Checkout",
      chatKind: "thread",
      threadOf: BOT.botChatId,
    }),
  ]);
  return mountInTask(server, { ...options, botName: "Reviewer" }, task);
}

async function show(linear: Linear, options: HarnessOptions) {
  const server = linearServer(linear);
  const view = mountReviewer(server, options);
  await sectionLoaded();
  return { server, ...view };
}

async function openPanel(user: UserEvent): Promise<HTMLElement> {
  await user.click(
    await screen.findByRole("button", { name: "Linear settings" }),
  );
  const panel = await screen.findByRole("dialog", { name: "Linear" });
  await within(panel).findByRole("list", { name: "What it hears" });
  return panel;
}

function openMenu(): void {
  fireEvent.keyDown(screen.getByRole("button", { name: "More for Linear" }), {
    key: "Enter",
  });
}

function rowsOf(panel: HTMLElement): readonly string[] {
  return within(within(panel).getByRole("list", { name: "What it hears" }))
    .getAllByRole("listitem")
    .map((row) => row.textContent);
}

describe("Linear's row", () => {
  it("keeps the connected handle and retries just Linear status", async () => {
    const server = linearServer(ADDED);
    server.state.chatServices = [];
    server.state.chatServicesFailed = ["linear"];
    mountReviewer(server, EDITABLE);
    await screen.findByRole("button", { name: "Retry" });
    expect(screen.getByText(HANDLE)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open in Linear" })).toBeTruthy();
    const before = opsOf(server, "chat-services.list").length;
    const mentions = opsOf(server, "mentions.list").length;
    server.state.chatServicesFailed = [];
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull(),
    );
    expect(opsOf(server, "chat-services.list")).toHaveLength(before + 1);
    expect(opsOf(server, "mentions.list")).toHaveLength(mentions);
  });

  it("offers its settings, its page and its menu, and no switch", async () => {
    await show(ADDED, EDITABLE);

    expect(await screen.findByText(HANDLE)).not.toBeNull();
    expect(
      await screen.findByRole("button", { name: "Linear settings" }),
    ).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Open in Linear" }),
    ).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "More for Linear" }),
    ).not.toBeNull();
    expect(screen.queryByRole("switch", { name: "Linear" })).toBeNull();
  });

  it.each([
    {
      heard: "one team",
      services: [
        slackService({ provider: "linear", everything: ["Engineering"] }),
      ],
      line: `${HANDLE} · all comments in Engineering`,
    },
    {
      heard: "two teams",
      services: [
        slackService({
          provider: "linear",
          everything: ["Engineering", "Design"],
        }),
      ],
      line: `${HANDLE} · all comments in 2 teams`,
    },
    {
      heard: "a team with no name",
      services: [slackService({ provider: "linear", everything: [""] })],
      line: `${HANDLE} · all comments in a team`,
    },
    {
      heard: "no team",
      services: [slackService({ provider: "linear", everything: [] })],
      line: HANDLE,
    },
    { heard: "no such read", services: null, line: HANDLE },
  ])("says one line with $heard", async ({ services, line }) => {
    const { server } = await show({ ...ADDED, services }, EDITABLE);

    await waitFor(() =>
      expect(opsOf(server, "chat-services.list")).not.toHaveLength(0),
    );
    expect(await screen.findByText(line)).not.toBeNull();
  });

  it.each([
    {
      when: "the workspace is known",
      key: "acme",
      allowed: true,
      read: true,
      url: "https://linear.app/acme",
    },
    {
      when: "the workspace has no address",
      key: null,
      allowed: true,
      read: true,
      url: "https://linear.app/",
    },
    {
      when: "the viewer may not read the environment",
      key: "acme",
      allowed: false,
      read: true,
      url: "https://linear.app/",
    },
    {
      when: "the read has no data yet",
      key: "acme",
      allowed: true,
      read: false,
      url: "https://linear.app/",
    },
  ])("opens $url when $when", async ({ key, allowed, read, url }) => {
    Object.assign(workspace, { key, allowed, read });
    const user = userEvent.setup();
    const { runnerHost } = await show(ADDED, EDITABLE);

    await user.click(
      await screen.findByRole("button", { name: "Open in Linear" }),
    );

    await waitFor(() => expect(runnerHost.openedExternalLinks).toEqual([url]));
  });

  describe("while the bot's name there is still to come", () => {
    const UNNAMED = { ...EVERYWHERE, names: [] };
    const named = (mentionName: string) => ({
      ...EVERYWHERE,
      names: EVERYWHERE.names?.map((name) => ({
        ...name,
        mentionName,
        followsDisplayName: true,
      })),
    });

    const advance = (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    const reads = (server: Server) => opsOf(server, "mentions.list").length;

    async function showOnFakeTime(server: Server) {
      vi.useFakeTimers();
      const view = mountReviewer(server, EDITABLE);
      await advance(100);
      return view;
    }

    it("reads each second while the name is being registered, then shows it", async () => {
      const server = linearServer({ ...ADDED, choice: UNNAMED });
      server.state.waitingNames = ["linear"];
      await showOnFakeTime(server);
      const before = reads(server);
      await advance(2_100);
      expect(reads(server)).toBeGreaterThanOrEqual(before + 2);
      expect(screen.queryByText("Name unavailable")).toBeNull();
      expect(screen.queryByText(HANDLE)).toBeNull();

      server.state.mentions = [EVERYWHERE];
      server.state.waitingNames = [];
      await advance(1_000);
      expect(screen.getByText(HANDLE)).toBeTruthy();
      const settled = reads(server);
      await advance(20_000);
      expect(reads(server)).toBe(settled);
    });

    it("gives up after a minute, says the name is unavailable and reads no more", async () => {
      const server = linearServer({ ...ADDED, choice: UNNAMED });
      server.state.waitingNames = ["linear"];
      await showOnFakeTime(server);

      await advance(61_000);
      expect(screen.getByText("Name unavailable")).toBeTruthy();
      const settled = reads(server);
      await advance(20_000);
      expect(reads(server)).toBe(settled);
    });

    it("says the name is unavailable as soon as a read fails, and reads no more", async () => {
      const server = linearServer({ ...ADDED, choice: UNNAMED });
      server.state.waitingNames = ["linear"];
      await showOnFakeTime(server);
      expect(screen.queryByText("Name unavailable")).toBeNull();

      server.state.mentionsFailure = { kind: "unavailable" };
      await advance(1_000);
      expect(screen.getByText("Name unavailable")).toBeTruthy();
      const settled = reads(server);
      await advance(20_000);
      expect(reads(server)).toBe(settled);
    });

    it("keeps Teams marked through an unrelated registration timeout", async () => {
      const server = linearServer({ ...ADDED, choice: UNNAMED });
      server.state.waitingNames = ["linear"];
      const teams = chatMention("teams");
      server.state.chatMentions = [teams];
      const { queryClient } = await showOnFakeTime(server);
      expect(screen.getByRole("switch", { name: "Teams" })).toBeTruthy();
      server.state.chatMentions = [];
      server.state.mentionsFailed = ["teams"];
      await advance(61_000);
      expect(screen.getByText("Name unavailable")).toBeTruthy();
      expect(screen.getByText("Couldn't load Teams.")).toBeTruthy();
      expect(
        queryClient
          .getQueriesData({
            queryKey: ["bot-connector-settings", "mentions"],
            exact: false,
          })
          .map(([, data]) => data),
      ).toContainEqual(
        expect.objectContaining({
          chatMentions: [teams],
          failed: ["teams"],
          waitingNames: [],
        }),
      );
    });

    it("ends registration when the service being named alone fails", async () => {
      const server = linearServer({ ...ADDED, choice: UNNAMED });
      server.state.waitingNames = ["linear"];
      await showOnFakeTime(server);
      server.state.mentionsFailed = ["linear"];
      server.state.mentions = [];
      server.state.waitingNames = [];
      await advance(1_100);
      expect(screen.getByText("Name unavailable")).toBeTruthy();
      const settled = reads(server);
      await advance(20_000);
      expect(reads(server)).toBe(settled);
    });

    it("reads again for a name being registered right after a rename settled", async () => {
      const server = linearServer({ ...ADDED, choice: named("Reviewer") });
      const view = await showOnFakeTime(server);
      act(() => {
        useBotRenameStore
          .getState()
          .note(BOT.taskId, BOT.botChatId, "Release Bot");
      });
      await advance(2_100);
      server.state.mentions = [named("Release Bot")];
      await advance(1_000);
      expect(screen.getByText("@traycerai Release Bot")).toBeTruthy();

      server.state.mentions = [UNNAMED];
      server.state.waitingNames = ["linear"];
      // Only the settings' own read learns of it.
      act(
        () =>
          void view.queryClient.invalidateQueries({
            predicate: (query) => !query.queryKey.includes("renamed"),
          }),
      );
      await advance(1_000);
      expect(screen.queryByText("@traycerai Release Bot")).toBeNull();
      expect(screen.queryByText("Name unavailable")).toBeNull();

      server.state.mentions = [named("Release Bot")];
      server.state.waitingNames = [];
      await advance(2_000);
      expect(screen.getByText("@traycerai Release Bot")).toBeTruthy();
    });

    it("reads the services again when another service connects during the wait", async () => {
      const server = linearServer({ ...ADDED, choice: UNNAMED });
      server.state.descriptors = [INSTALLED, UNCONNECTED_GITHUB];
      server.state.waitingNames = ["linear"];
      await showOnFakeTime(server);

      server.state.descriptors = [
        INSTALLED,
        {
          ...UNCONNECTED_GITHUB,
          installs: [{ installKey: "gh-1", accountDisplayName: "acme" }],
        },
      ];
      server.state.mentions = [
        EVERYWHERE,
        { provider: "github", state: "everywhere", scopes: [], names: [] },
      ];
      server.state.waitingNames = [];
      await advance(1_000);

      expect(screen.queryByText("Couldn't load Channels.")).toBeNull();
      expect(
        screen.getByRole("button", {
          name: "Linear settings",
          description: HANDLE,
        }),
      ).toBeTruthy();
    });

    it("reads the services again when the service moves to another install during the wait", async () => {
      const server = linearServer({ ...ADDED, choice: UNNAMED });
      server.state.waitingNames = ["linear"];
      await showOnFakeTime(server);

      const installKey = "linear-install-2";
      server.state.descriptors = [
        {
          ...INSTALLED,
          installs: [{ installKey, accountDisplayName: "Acme" }],
        },
      ];
      server.state.mentions = [
        {
          ...EVERYWHERE,
          names: EVERYWHERE.names?.map((name) => ({ ...name, installKey })),
        },
      ];
      server.state.waitingNames = [];
      await advance(1_000);

      expect(screen.queryByText("Couldn't load Channels.")).toBeNull();
      expect(screen.getByText(HANDLE)).toBeTruthy();
    });

    it("says the name is unavailable when none is being registered", async () => {
      const server = linearServer({ ...ADDED, choice: UNNAMED });
      await showOnFakeTime(server);
      expect(screen.getByText("Name unavailable")).toBeTruthy();
      const before = reads(server);
      await advance(20_000);
      expect(reads(server)).toBe(before);
    });

    it("accepts Linear's new name when Jira fails after its name settled", async () => {
      const jira = (name: string): ConnectorMentionChoice => ({
        ...named(name),
        provider: "jira",
        names: named(name).names?.map((entry) => ({
          ...entry,
          installKey: "jira-1",
        })),
      });
      const server = createServer({
        channels: [],
        descriptors: [JIRA, INSTALLED],
        mentions: [jira("Reviewer"), named("Reviewer")],
      });
      await showOnFakeTime(server);
      server.state.mentions = [jira("Release Bot"), named("Reviewer")];
      act(() => {
        useBotRenameStore
          .getState()
          .note(BOT.taskId, BOT.botChatId, "Release Bot");
      });
      await advance(1_100);

      server.state.mentionsFailed = ["jira"];
      server.state.mentions = [named("Release Bot")];
      await advance(1_000);

      expect(screen.getByText("Couldn't load Jira.")).toBeTruthy();
      expect(screen.getByText("@traycerai Release Bot")).toBeTruthy();
      const settled = reads(server);
      await advance(3_000);
      expect(reads(server)).toBe(settled);
    });

    it("still reads the new name after one read fails following a rename", async () => {
      const server = linearServer({ ...ADDED, choice: named("Reviewer") });
      await showOnFakeTime(server);
      act(() => {
        useBotRenameStore
          .getState()
          .note(BOT.taskId, BOT.botChatId, "Release Bot");
      });
      await advance(1_100);
      const before = reads(server);
      server.state.mentionsFailure = { kind: "unavailable" };
      await advance(1_000);
      expect(reads(server)).toBeGreaterThan(before);

      server.state.mentionsFailure = null;
      server.state.mentions = [named("Release Bot")];
      await advance(2_000);
      expect(screen.getByText("@traycerai Release Bot")).toBeTruthy();
    });

    it("waits for the new name after a rename of the bot", async () => {
      const server = linearServer({ ...ADDED, choice: named("Reviewer") });
      await showOnFakeTime(server);
      expect(screen.getByText(HANDLE)).toBeTruthy();

      act(() => {
        useBotRenameStore
          .getState()
          .note(BOT.taskId, BOT.botChatId, "Release Bot");
      });
      await advance(2_100);
      expect(screen.queryByText(HANDLE)).toBeNull();
      expect(screen.queryByText("Name unavailable")).toBeNull();

      server.state.mentions = [named("Release Bot")];
      await advance(1_000);
      expect(screen.getByText("@traycerai Release Bot")).toBeTruthy();
    });
  });

  it("waits for the mentions read of a service just connected", async () => {
    const server = linearServer({ ...ADDED, choice: null });
    const view = mountReviewer(server, EDITABLE);
    await sectionLoaded();
    await waitFor(() =>
      expect(screen.queryByText("Loading mentions…")).toBeNull(),
    );

    let release = (): void => {};
    server.state.mentionsGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.state.descriptors = [INSTALLED];
    server.state.mentions = [EVERYWHERE];
    act(() => void view.queryClient.invalidateQueries());

    expect(await screen.findByText("Loading mentions…")).toBeTruthy();
    expect(screen.queryByText("Couldn't load Channels.")).toBeNull();

    release();
    expect(await screen.findByText(HANDLE)).toBeTruthy();
  });

  it("copies the bot's name there", async () => {
    await show(ADDED, EDITABLE);
    await screen.findByText(HANDLE);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: writeText.mockResolvedValue(undefined) },
    });
    openMenu();

    fireEvent.click(screen.getByRole("menuitem", { name: `Copy ${HANDLE}` }));

    await waitFor(() => expect(writeText.mock.calls).toEqual([[HANDLE]]));
  });

  it("can only be looked at by someone who may not change it", async () => {
    const user = userEvent.setup();
    const { runnerHost } = await show(
      { ...ADDED, rows: [ENGINEERING] },
      { ...EDITABLE, canEdit: false },
    );
    await screen.findByText(HANDLE);

    await user.click(screen.getByRole("button", { name: "Open in Linear" }));
    await waitFor(() => expect(runnerHost.openedExternalLinks).toHaveLength(1));
    openMenu();
    expect(
      screen
        .getByRole("menuitem", { name: "Remove from Linear" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    expect(
      screen
        .getByRole("menuitem", { name: `Copy ${HANDLE}` })
        .getAttribute("aria-disabled"),
    ).toBeNull();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    const panel = await openPanel(user);

    expect(
      within(panel)
        .getByRole("combobox", { name: "What it hears in Engineering" })
        .matches(":disabled"),
    ).toBe(true);
  });

  it.each([
    {
      who: "someone who may not change it",
      options: { ...EDITABLE, canEdit: false },
      choice: EVERYWHERE,
      chosen: "All teams",
      teams: [
        ["All teams", "true"],
        ["Engineering", "false"],
        ["Design", "false"],
      ],
    },
    {
      who: "the owner once the bot's sandbox is gone",
      options: { ...EDITABLE, sandboxRemoved: true },
      choice: IN_ENGINEERING,
      chosen: "Engineering",
      teams: [
        ["All teams", "false"],
        ["Engineering", "true"],
        ["Design", "false"],
      ],
    },
  ])(
    "lists the teams, locked, for $who",
    async ({ options, choice, chosen, teams }) => {
      const user = userEvent.setup();
      const { server } = await show({ ...ADDED, choice }, options);
      const panel = await openPanel(user);

      await user.click(
        within(panel).getByRole("button", { name: `Teams ${chosen}` }),
      );
      const list = await screen.findByRole("dialog", { name: "Teams" });
      await within(list).findByRole("button", { name: "Design" });

      const places = within(list).getAllByRole("button");
      expect(
        places.map((place) => [
          place.textContent,
          place.getAttribute("aria-pressed"),
        ]),
      ).toEqual(teams);
      expect(places.filter((place) => !place.matches(":disabled"))).toEqual([]);

      for (const place of places) await user.click(place);

      expect(pendingFields()).toBe("");
      expect(opsOf(server, "mentions.update")).toEqual([]);
    },
  );

  it.each(["menuitem", "button"] as const)(
    "opens Linear's menu from Connectors and focuses the Remove %s after the read",
    async (role) => {
      await removeFromConnectors("linear", null);
      if (role === "button") vi.stubGlobal("innerWidth", 390);
      const server = linearServer(ADDED);
      const gate = Promise.withResolvers<void>();
      server.state.chatServicesGate = gate.promise;
      const { queryClient } = mountReviewer(server, EDITABLE);
      await screen.findByRole("button", { name: "More for Linear" });
      await waitFor(() =>
        expect(opsOf(server, "chat-services.list")).toHaveLength(1),
      );
      await waitFor(() => expect(queryClient.isFetching()).toBe(1));
      expect(screen.queryByRole("menu")).toBeNull();
      await act(() => {
        gate.resolve();
        return gate.promise;
      });
      const remove = await screen.findByRole(role, {
        name: "Remove from Linear",
      });
      await waitFor(() => expect(document.activeElement).toBe(remove));
      await userEvent.keyboard("{Escape}");
      await waitFor(() => expect(remove.isConnected).toBe(false));
      expect(pendingFields()).toBe("");
      expect(opsOf(server, "mentions.update")).toEqual([]);
    },
  );

  it("does not offer Add after Remove while Linear status is unread", async () => {
    const { server, queryClient } = await show(ADDED, EDITABLE);
    await screen.findByText(HANDLE);
    server.state.chatServices = [];
    server.state.chatServicesFailed = ["linear"];
    await act(() => queryClient.invalidateQueries());
    await screen.findByRole("button", { name: "Retry" });
    openMenu();
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Remove from Linear" }),
    );
    await waitFor(() => expect(screen.queryByText(HANDLE)).toBeNull());
    expect(screen.queryByRole("button", { name: "Add to Linear" })).toBeNull();
    expect(screen.getByText("Couldn't load Linear.")).toBeTruthy();
    await userEvent.setup().click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(
        opsOf(server, "mentions.update").map(({ write }) => write.scopeKeys),
      ).toEqual([[]]),
    );
  });

  it("stays removable once the bot's sandbox is gone, and offers no tile after", async () => {
    await show(ADDED, { ...EDITABLE, sandboxRemoved: true });
    await screen.findByText(HANDLE);
    openMenu();

    fireEvent.click(
      screen.getByRole("menuitem", { name: "Remove from Linear" }),
    );

    await waitFor(() => expect(screen.queryByText(HANDLE)).toBeNull());
    expect(screen.queryByRole("button", { name: "Add to Linear" })).toBeNull();
  });
});

describe("Linear's tile", () => {
  it("skips a held Add when Linear status fails", async () => {
    const { server, queryClient } = await show(
      { ...ADDED, choice: REMOVED },
      EDITABLE,
    );
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "Add to Linear" }),
    );
    await screen.findByText(HANDLE);
    server.state.chatServices = [];
    server.state.chatServicesFailed = ["linear"];
    await act(() => queryClient.invalidateQueries());
    await screen.findByText("Couldn't load Linear.");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(pendingFields()).toBe(""));
    expect(opsOf(server, "mentions.update")).toEqual([]);
    await screen.findByText("Channels:false");
  });

  it("asks to connect Linear where it isn't, and sends nothing", async () => {
    const user = userEvent.setup();
    const { server } = await show(
      { choice: null, services: [], rows: null },
      EDITABLE,
    );

    await user.click(
      await screen.findByRole("button", { name: "Add to Linear" }),
    );

    expect(connectRequests).toEqual(["linear"]);
    expect(opsOf(server, "mentions.update")).toEqual([]);
  });

  it("waits behind Add once the bot is in a chat service", async () => {
    const server = createServer({
      channels: [DISABLED_SLACK],
      slackApp: {
        state: "connected",
        installKey: "22222222-2222-4222-8222-222222222222",
        name: "Triage Bot",
        openUrl: "https://slack.com/app_redirect?app=A1&team=T1",
      } satisfies SlackAppState,
      descriptors: [NOT_INSTALLED],
    });
    const user = userEvent.setup();
    mountInTask(server, EDITABLE, warmTask(BOT.taskId, []));
    await sectionLoaded();
    const add = await screen.findByRole("button", { name: "Add" });
    expect(screen.queryByRole("button", { name: "Add to Linear" })).toBeNull();

    await user.click(add);

    expect(
      screen.getByRole("button", { name: "Add to Linear" }),
    ).not.toBeNull();
  });

  it("shows below the list without Add when only GitHub is connected", async () => {
    const server = createServer({
      channels: [],
      descriptors: [
        {
          ...UNCONNECTED_GITHUB,
          installs: [{ installKey: "github-1", accountDisplayName: "Acme" }],
        },
        NOT_INSTALLED,
      ],
      mentions: [{ provider: "github", state: "everywhere", scopes: [] }],
    });
    mountInTask(server, EDITABLE, warmTask(BOT.taskId, []));
    await sectionLoaded();

    expect(
      await screen.findByRole("button", { name: "Add to Linear" }),
    ).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Add" })).toBeNull();
  });

  async function askDana(requestText: string | null): Promise<void> {
    const user = userEvent.setup();
    const server = linearServer({
      choice: null,
      services: [
        slackService({
          provider: "linear",
          whoCanConnect: "Dana Reed",
          requestText,
        }),
      ],
      rows: null,
    });
    server.state.canEditMentions = false;
    mountReviewer(server, EDITABLE);
    await sectionLoaded();
    const tile = await screen.findByRole("button", { name: "Add to Linear" });
    await waitFor(() => expect(tile.matches(":disabled")).toBe(false));

    await user.click(tile);

    expect(
      await screen.findByText("Dana Reed can connect Linear"),
    ).not.toBeNull();
    expect(connectRequests).toEqual([]);
  }

  it("names who can connect Linear, with what to ask them", async () => {
    const requestText = "Please connect Linear for Acme.";
    await askDana(requestText);
    expect(
      screen.queryByRole("button", { name: "More for Linear" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Linear settings" }),
    ).toBeNull();
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: writeText.mockResolvedValue(undefined) },
    });

    fireEvent.click(screen.getByRole("button", { name: "Copy request" }));

    await waitFor(() => expect(writeText.mock.calls).toEqual([[requestText]]));
  });

  it("offers no request to copy where the server words none", async () => {
    await askDana(null);

    expect(screen.queryByRole("button", { name: "Copy request" })).toBeNull();
  });

  it.each([
    {
      whoCanConnect: "Dana Reed",
      line: "Dana Reed can let you add it to Linear.",
    },
    {
      whoCanConnect: null,
      line: "Ask a team admin to let you add it to Linear.",
    },
  ])(
    "says whom to ask where Linear is connected: $line",
    async ({ whoCanConnect, line }) => {
      const user = userEvent.setup();
      const server = linearServer({
        choice: REMOVED,
        services: [
          slackService({
            provider: "linear",
            canEdit: false,
            whoCanConnect,
            requestText: "Please",
          }),
        ],
        rows: [],
      });
      server.state.canEditMentions = false;
      mountReviewer(server, EDITABLE);
      await sectionLoaded();
      const tile = () =>
        screen.findByRole("button", { name: "Add to Linear" }).then(buttonOf);
      await waitFor(async () => expect((await tile()).disabled).toBe(false));

      await user.click(await tile());

      expect(await screen.findByText(line)).not.toBeNull();
      expect(
        screen.getByRole("button", { name: "Copy request" }),
      ).not.toBeNull();

      await user.click(screen.getByRole("button", { name: "Dismiss" }));

      expect((await tile()).disabled).toBe(false);
      expect(screen.queryByText(line)).toBeNull();
      expect(opsOf(server, "mentions.update")).toEqual([]);
      expect(connectRequests).toEqual([]);
    },
  );

  it("holds the tile of a connected Linear from someone who may not change it", async () => {
    const server = createServer({
      channels: [],
      descriptors: [
        {
          ...UNCONNECTED_GITHUB,
          installs: [{ installKey: "github-1", accountDisplayName: "Acme" }],
        },
        INSTALLED,
      ],
      mentions: [
        { provider: "github", state: "everywhere", scopes: [], names: [] },
        REMOVED,
      ],
      canEditMentions: false,
    });
    mountReviewer(server, EDITABLE);
    await screen.findByRole("button", { name: "GitHub settings" });

    expect(
      buttonOf(await screen.findByRole("button", { name: "Add to Linear" }))
        .disabled,
    ).toBe(true);
  });
});

describe("Linear, connected elsewhere while the bot's window is open", () => {
  const JIRA_CHOICE: ConnectorMentionChoice = {
    ...EVERYWHERE,
    provider: "jira",
    names: EVERYWHERE.names?.map((name) => ({ ...name, installKey: "jira-1" })),
  };

  /** A bot in Jira, whose environment has no Linear yet. */
  async function showWithJira() {
    const server = createServer({
      channels: [],
      descriptors: [JIRA, NOT_INSTALLED],
      mentions: [JIRA_CHOICE],
      chatServices: [],
    });
    const view = mountInTask(server, EDITABLE, warmTask(BOT.taskId, []));
    await tile();
    await waitFor(() => expect(view.queryClient.isFetching()).toBe(0));
    return { server, ...view };
  }

  const tile = () => screen.findByRole("button", { name: "Add to Linear" });
  const row = () => screen.findByRole("button", { name: "Linear settings" });

  function connectElsewhere({ state }: Server): void {
    state.descriptors = [JIRA, INSTALLED];
    state.mentions = [JIRA_CHOICE, EVERYWHERE];
  }

  const comeBack = (): void =>
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

  function reads(server: Server): number {
    return opsOf(server, "mentions.list").length;
  }

  it("turns once the person comes back, locking nothing while it reads", async () => {
    const user = userEvent.setup();
    const { server } = await showWithJira();
    connectElsewhere(server);
    const reading = Promise.withResolvers<void>();
    server.state.mentionsGate = reading.promise;
    const before = reads(server);

    comeBack();

    await waitFor(() => expect(reads(server)).toBe(before + 1));
    await user.click(await tile());
    expect(connectRequests).toEqual(["linear"]);
    server.state.mentionsGate = null;
    reading.resolve();
    await row();
    expect(screen.queryByRole("button", { name: "Add to Linear" })).toBeNull();
  });

  it.each([
    { when: "before the person comes back", typesFirst: true },
    { when: "while it is read", typesFirst: false },
  ])(
    "keeps a name typed $when, and turns once the field is left",
    async ({ typesFirst }) => {
      const user = userEvent.setup();
      const { server } = await showWithJira();
      const type = async (): Promise<void> => {
        await user.click(screen.getByRole("button", { name: "Jira" }));
        await user.click(
          await screen.findByRole("button", { name: "Edit mention name" }),
        );
        const field = await screen.findByRole("textbox", {
          name: "Mention name",
        });
        await waitFor(() => expect(field).toHaveProperty("value", "Reviewer"));
        await user.type(field, " 2");
      };
      connectElsewhere(server);
      const before = reads(server);
      const reading = Promise.withResolvers<void>();
      server.state.mentionsGate = reading.promise;

      if (typesFirst) await type();
      comeBack();
      if (!typesFirst) {
        await waitFor(() => expect(reads(server)).toBe(before + 1));
        await type();
      }
      server.state.mentionsGate = null;
      await act(async () => {
        reading.resolve();
        await reading.promise;
      });

      const field = screen.getByRole("textbox", { name: "Mention name" });
      expect(field).toHaveProperty("value", "Reviewer 2");
      expect(reads(server)).toBe(before + (typesFirst ? 0 : 1));
      expect(
        screen.getByRole("button", { name: "Add to Linear", hidden: true }),
      ).not.toBeNull();

      await user.clear(field);
      await user.type(field, "Reviewer{Enter}");

      await screen.findByRole("button", {
        name: "Linear settings",
        hidden: true,
      });
    },
  );

  it("asks once more when Linear is connected between the two answers", async () => {
    const { server } = await showWithJira();
    const reading = Promise.withResolvers<void>();
    server.state.mentionsGate = reading.promise;
    const before = reads(server);
    comeBack();
    await waitFor(() => expect(reads(server)).toBe(before + 1));

    connectElsewhere(server);
    server.state.mentionsGate = null;
    reading.resolve();

    await row();
    expect(reads(server)).toBe(before + 2);
  });

  it("stays as it is while the two answers don't fit, and turns on the next return", async () => {
    const { server } = await showWithJira();
    server.state.mentions = [JIRA_CHOICE, EVERYWHERE];
    const before = reads(server);
    comeBack();
    await waitFor(() => expect(reads(server)).toBe(before + 2));
    await act(async () => {
      await Promise.resolve();
    });
    expect(await tile()).toHaveProperty("disabled", false);

    connectElsewhere(server);
    comeBack();

    await row();
  });

  it("drops a partial pair without retrying it as mismatched", async () => {
    const { server } = await showWithJira();
    connectElsewhere(server);
    server.state.mentions = [EVERYWHERE];
    server.state.mentionsFailed = ["jira"];
    const before = reads(server);
    comeBack();
    await waitFor(() => expect(reads(server)).toBe(before + 1));
    expect(await tile()).toHaveProperty("disabled", false);
    expect(reads(server)).toBe(before + 1);
    server.state.mentionsFailed = [];
    connectElsewhere(server);
    comeBack();
    await row();
  });

  it("stays as it is after a failed read, and turns on the next return", async () => {
    const { server } = await showWithJira();
    connectElsewhere(server);
    server.state.mentionsFailure = { kind: "not_found" };
    const before = reads(server);
    comeBack();
    await waitFor(() => expect(reads(server)).toBe(before + 1));
    await act(async () => {
      await Promise.resolve();
    });
    expect(await tile()).toHaveProperty("disabled", false);

    server.state.mentionsFailure = null;
    comeBack();

    await row();
  });
});

describe("Linear's panel", () => {
  it("says, with nothing set, who hears what, then Teams, then who can message", async () => {
    const user = userEvent.setup();
    await show(ADDED, EDITABLE);
    const panel = await openPanel(user);

    expect(rowsOf(panel)).toEqual(["Mentions and repliesReviewer"]);
    const list = within(panel).getByRole("list", { name: "What it hears" });
    const teams = within(panel).getByRole("button", {
      name: "Teams All teams",
    });
    const people = within(panel).getByRole("heading", {
      name: "Who can message",
    });
    expect(list.compareDocumentPosition(teams)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(teams.compareDocumentPosition(people)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(panel.textContent).not.toContain("In no channels yet");
    expect(panel.textContent).not.toContain("Everywhere");
  });

  it("names a team and an issue, their receivers and levels", async () => {
    const user = userEvent.setup();
    await show({ ...ADDED, rows: [ENGINEERING, ISSUE] }, EDITABLE);
    const panel = await openPanel(user);

    expect(rowsOf(panel)).toEqual([
      "EngineeringIssue triage · 12 todayAll comments",
      "ENG-42 Checkout fails on expired cardsIts own threadEvery reply",
      "Everywhere elseReviewer · Mentions and replies",
    ]);
  });

  it.each([{ how: "set" as const }, { how: "asked" as const }])(
    "names nobody under a team or an issue whose level was $how",
    async ({ how }) => {
      const user = userEvent.setup();
      const setBy = { how, name: "Ana" };
      await show(
        {
          ...ADDED,
          rows: [
            { ...ENGINEERING, setBy },
            { ...ISSUE, setBy },
          ],
        },
        EDITABLE,
      );
      const panel = await openPanel(user);

      expect(rowsOf(panel)).toEqual([
        "EngineeringIssue triage · 12 todayAll comments",
        "ENG-42 Checkout fails on expired cardsIts own threadEvery reply",
        "Everywhere elseReviewer · Mentions and replies",
      ]);
    },
  );

  it.each([
    {
      shows: "that there were more posts",
      row: { ...ENGINEERING, posts: { count: 12, more: true } },
      text: "12+ today",
    },
    {
      shows: "an issue without a title",
      row: { ...ISSUE, name: "" },
      text: "An issue",
    },
  ])("says $shows", async ({ row, text }) => {
    const user = userEvent.setup();
    await show({ ...ADDED, rows: [row] }, EDITABLE);
    const panel = await openPanel(user);

    expect(rowsOf(panel)[0]).toContain(text);
  });

  it.each([
    {
      name: "Engineering",
      choices: ["All comments", "Mentions and replies"],
      picked: "Mentions and replies",
      row: ENGINEERING,
      level: "mentions",
    },
    {
      name: ISSUE.name,
      choices: ["All comments", "Every reply", "Mentions only"],
      picked: "Mentions only",
      row: ISSUE,
      level: "mentions",
    },
  ])(
    "saves the level picked for $name against the row it read",
    async ({ name, choices, picked, row, level }) => {
      const user = userEvent.setup();
      const { server } = await show({ ...ADDED, rows: [row] }, EDITABLE);
      await openPanel(user);

      openCombobox(`What it hears in ${name}`);
      expect(
        screen.getAllByRole("option").map((option) => option.textContent),
      ).toEqual(choices);
      chooseOption(picked);

      await waitFor(() =>
        expect(opsOf(server, "places.update")).toMatchObject([
          {
            write: {
              place: row.place,
              thread: row.thread,
              level,
              updatedAt: row.updatedAt,
            },
          },
        ]),
      );
    },
  );

  it("opens on a server without the list", async () => {
    const user = userEvent.setup();
    await show({ ...ADDED, rows: null }, EDITABLE);
    const panel = await openPanel(user);

    expect(rowsOf(panel)).toEqual(["Mentions and repliesReviewer"]);
    expect(
      within(panel).getByRole("button", { name: "Teams All teams" }),
    ).not.toBeNull();
    expect(within(panel).queryByRole("alert")).toBeNull();
  });

  it.each([
    {
      how: "Escape",
      close: (user: UserEvent) => user.keyboard("{Escape}"),
    },
    {
      how: "a press beside it",
      close: (user: UserEvent) =>
        user.click(screen.getByRole("heading", { name: "Who can message" })),
    },
  ])("stays open when $how closes the team list", async ({ close }) => {
    const user = userEvent.setup();
    await show(ADDED, EDITABLE);
    const panel = await openPanel(user);
    await user.click(
      within(panel).getByRole("button", { name: "Teams All teams" }),
    );
    await screen.findByRole("dialog", { name: "Teams" });

    await close(user);

    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Teams" })).toBeNull(),
    );
    expect(screen.getByRole("dialog", { name: "Linear" })).not.toBeNull();
  });

  it("is open when the bot's settings were opened for Linear", async () => {
    openBotListening(BOT.taskId, BOT.botChatId, "linear", document.body);

    await show(ADDED, EDITABLE);

    expect(
      await screen.findByRole("dialog", { name: "Linear" }),
    ).not.toBeNull();
  });
});
