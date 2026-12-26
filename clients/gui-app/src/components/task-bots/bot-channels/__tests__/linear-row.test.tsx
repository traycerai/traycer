/**
 * Linear in a bot's Channels: its row, its tile, and what "Linear settings"
 * opens. Over the fake connector server.
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SlackAppState } from "@traycer/protocol/environment/connector-slack-app";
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
  connectRequests,
  createServer,
  mountInTask,
  opsOf,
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
  ISSUE,
  NOT_INSTALLED,
  linearApp,
  linearAppNone,
  linearServer,
  type Linear,
} from "@/components/task-bots/bot-channels/__tests__/linear-test-fixtures";
import {
  closeBotSettings,
  openBotListening,
} from "@/components/task-bots/bot-settings-dialog-store";
import {
  chooseOption,
  openCombobox,
} from "@/components/task-bots/bot-triggers/__tests__/bot-triggers-test-support";
import { setupBotChannelsHooks } from "./bot-channels-support";

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/hooks/environment/use-host-own-environment", () => ({
  useHostOwnEnvironment: () => ({ environmentId: "env-a", resolved: true }),
}));

setupBotChannelsHooks();

const writeText = vi.fn<(text: string) => Promise<void>>();

afterEach(() => {
  closeBotSettings();
  coolAllEpics();
  writeText.mockReset();
  Reflect.deleteProperty(navigator, "clipboard");
  vi.unstubAllGlobals();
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
  it("reads the bot’s Linear app again when Retry is pressed", async () => {
    const server = linearServer({
      ...ADDED,
      appFailure: { kind: "unavailable" },
    });
    mountReviewer(server, EDITABLE);
    await screen.findByRole("button", { name: "Retry" });
    const before = opsOf(server, "linear-app.get").length;
    server.state.linearAppFailure = null;
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByRole("button", { name: "Open in Linear" });
    expect(opsOf(server, "linear-app.get").length).toBeGreaterThan(before);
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

  it("opens the workspace returned by the Linear app read", async () => {
    const app = linearApp("Reviewer");
    const { runnerHost, server } = await show(
      {
        ...ADDED,
        app: {
          linearApp: {
            ...app.linearApp,
            workspaceUrl: "https://linear.app/custom-workspace",
          },
        },
      },
      EDITABLE,
    );
    await screen.findByText(HANDLE);

    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Open in Linear" }));

    await waitFor(() =>
      expect(runnerHost.openedExternalLinks).toEqual([
        "https://linear.app/custom-workspace",
      ]),
    );
    expect(opsOf(server, "linear-app.get")).not.toHaveLength(0);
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
    const server = linearServer({ ...ADDED, rows: [ENGINEERING] });
    server.state.canEditMentions = false;
    const { runnerHost } = mountReviewer(server, {
      ...EDITABLE,
      canEdit: false,
    });
    await screen.findByRole("button", { name: "Linear settings" });

    await user.click(screen.getByRole("button", { name: "Open in Linear" }));
    await waitFor(() => expect(runnerHost.openedExternalLinks).toHaveLength(1));
    openMenu();
    expect(
      screen.queryByRole("menuitem", { name: "Remove from Linear" }),
    ).toBeNull();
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

  it("removes the app with its current ref without changing team mentions", async () => {
    const server = linearServer(ADDED);
    server.state.chatServices = [];
    server.state.chatServicesFailed = ["linear"];
    mountReviewer(server, EDITABLE);
    await screen.findByRole("button", { name: "Retry" });
    await screen.findByRole("button", { name: "Open in Linear" });
    openMenu();
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Remove from Linear" }),
    );

    await waitFor(() =>
      expect(opsOf(server, "linear-app.change")).toMatchObject([
        {
          action: "disconnect",
          write: {
            installKey: "11111111-1111-4111-8111-111111111111",
            ownershipGeneration: "22222222-2222-4222-8222-222222222222",
            stamp: "33333333-3333-4333-8333-333333333333",
          },
        },
      ]),
    );
    expect(opsOf(server, "mentions.update")).toEqual([]);
    expect(
      await screen.findByRole("button", { name: "Add to Linear" }),
    ).toBeTruthy();
  });

  it("removes the app after the bot's sandbox is gone", async () => {
    const { server } = await show(ADDED, { ...EDITABLE, sandboxRemoved: true });
    await screen.findByRole("button", { name: "More for Linear" });
    openMenu();
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Remove from Linear" }),
    );
    await waitFor(() =>
      expect(opsOf(server, "linear-app.change")).toMatchObject([
        { action: "disconnect" },
      ]),
    );
  });
});

describe("Linear's tile", () => {
  it("uses the Linear app Add action without changing mention settings", async () => {
    const server = linearServer({
      choice: null,
      services: [],
      rows: [],
      app: linearAppNone(),
    });
    const user = userEvent.setup();
    mountReviewer(server, EDITABLE);
    await sectionLoaded();

    await user.click(
      await screen.findByRole("button", { name: "Add to Linear" }),
    );

    await waitFor(() =>
      expect(opsOf(server, "linear-app.connect")).toMatchObject([
        { op: "linear-app.connect" },
      ]),
    );
    expect(opsOf(server, "mentions.update")).toEqual([]);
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
      linearApp: {
        linearApp: {
          state: "service",
          ref: null,
          workspaceName: null,
          workspaceUrl: null,
          name: null,
          number: null,
          expiresAt: null,
          actions: ["connect"],
        },
      },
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
      linearApp: linearAppNone(),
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

  it("shows Linear needs approval again and reconnects through the app action", async () => {
    const base = linearApp("Reviewer").linearApp;
    const server = linearServer({
      ...ADDED,
      app: {
        linearApp: {
          ...base,
          state: "needs_approval",
          name: null,
          actions: ["reconnect", "disconnect"],
        },
      },
    });
    mountReviewer(server, EDITABLE);
    await sectionLoaded();

    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: "Reconnect" }));

    await waitFor(() =>
      expect(opsOf(server, "linear-app.change")).toMatchObject([
        { action: "reconnect", write: { installKey: base.ref?.installKey } },
      ]),
    );
    expect(opsOf(server, "mentions.update")).toEqual([]);
  });

  it("repeats the admin link only for a waiting app", async () => {
    const base = linearApp("Reviewer").linearApp;
    const server = linearServer({
      choice: EVERYWHERE,
      services: [],
      rows: [],
      app: {
        linearApp: {
          ...base,
          state: "waiting_admin",
          expiresAt: "2099-12-26T12:00:00.000Z",
          actions: ["copy", "cancel", "disconnect"],
        },
      },
    });
    const { runnerHost } = mountReviewer(server, EDITABLE);
    const adminUrl = `${new URL(runnerHost.signInUrl).origin}/linear/approve#${"A".repeat(43)}`;
    server.state.onLinearApp = (request) => {
      if (request.op === "linear-app.change" && request.action === "copy")
        return {
          linearApp: {
            ...base,
            state: "waiting_admin",
            actions: ["copy", "cancel", "disconnect"],
          },
          adminLink: {
            url: adminUrl,
            expiresAt: "2099-12-26T12:00:00.000Z",
          },
        };
      return { kind: "not_found" };
    };
    await sectionLoaded();

    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: "Copy link again" }));

    await waitFor(() =>
      expect(opsOf(server, "linear-app.change")).toMatchObject([
        {
          action: "copy",
          write: {
            installKey: "11111111-1111-4111-8111-111111111111",
            ownershipGeneration: "22222222-2222-4222-8222-222222222222",
            stamp: "33333333-3333-4333-8333-333333333333",
          },
        },
      ]),
    );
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
