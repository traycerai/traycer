import { linearApp } from "@/components/task-bots/bot-channels/__tests__/linear-test-fixtures";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { toast, Toaster } from "sonner";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type {
  ConnectorInUseItem,
  ConnectorInUseRemove,
} from "@traycer/protocol/environment/connector-in-use";
import { ArchiveBotDialog } from "@/components/task-bots/archive-bot-dialog";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  GITLAB_NAME,
  gitlabBot,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { onGitlab } from "@/components/task-bots/bot-channels/gitlab/__tests__/gitlab-test-support";
import {
  deferred,
  GITHUB_ROW,
  PUSH_WITH_MENTION_DESCRIPTOR,
  signIn,
  signOut,
} from "@/components/task-bots/bot-triggers/__tests__/bot-triggers-test-support";
import {
  PROJECTS,
  SENTRY_EVENTS,
  sentryRow,
} from "@/components/task-bots/bot-triggers/__tests__/sentry-trigger-test-support";
import {
  TELEGRAM_IN_USE,
  BOT_OWNER,
  createRulesServer,
  createSpine,
  emptyChatRecords,
  githubRule,
  IN_USE_LIST,
  IN_USE_REMOVE,
  mountBotTask,
  nameOnly,
  linearChannelRule,
  ownJiraApp,
  removedItems,
  REVIEWER_ROWS,
  reviewerServer,
  rulesQueryClient,
  unaskedPress,
  webhookRule,
  type MountedBotTask,
  type RulesServer,
} from "@/components/task-bots/__tests__/bot-rules-test-support";
import { useBotLeavingStore } from "@/stores/task-bots/bot-leaving-store";
import {
  botConfirmSkipped,
  useBotRulesListStore,
} from "@/stores/task-bots/bot-rules-list-store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import type { UnaskedBotLeave } from "@/stores/task-bots/unasked-bot-leave-store";
import { __setAgentActivityStateForTests } from "@/stores/agent-activity-store";

/**
 * The Archive bot confirm: its "Still working" list, what it says and removes
 * of the rules services keep in the bot, and "Don't ask again", after which
 * the same is done with no window.
 */

const spineRef = vi.hoisted<{ value: HostClient<HostRpcRegistry> | null }>(
  () => ({ value: null }),
);

// These dialog cases supply an already-answered chat list by hand.
vi.mock("@/hooks/chats/use-whole-chat-list-confirmation", () => ({
  useWholeChatListConfirmation: () => ({ ready: true, canConfirm: () => true }),
}));

vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostClient: () => {
    if (spineRef.value === null) throw new Error("no host client");
    return spineRef.value;
  },
  useHostBinding: () =>
    spineRef.value === null
      ? null
      : { hostClient: spineRef.value, hostId: null },
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () =>
    spineRef.value === null
      ? null
      : { hostClient: spineRef.value, hostId: null },
}));

const TASK_ID = "archive-bot-task";
const BOT_ID = "archive-bot-bot";
const SIBLING_ID = "archive-bot-sibling";
const THREAD_ID = "archive-bot-thread";
const WORKER_ID = "archive-bot-worker";
const HOST_ID = mockLocalHostEntry.hostId;

const CHATS: ReadonlyArray<ChatProjection> = [
  chatProjection(BOT_ID, {
    title: "Release helper",
    hostId: HOST_ID,
    userId: BOT_OWNER,
    chatKind: "bot",
  }),
  chatProjection(SIBLING_ID, {
    title: "Docs helper",
    hostId: HOST_ID,
    userId: BOT_OWNER,
    chatKind: "bot",
  }),
  chatProjection(THREAD_ID, {
    title: "Changelog thread",
    hostId: HOST_ID,
    userId: BOT_OWNER,
    parentId: BOT_ID,
    threadOf: BOT_ID,
    chatKind: "thread",
  }),
  chatProjection(WORKER_ID, {
    title: "Notes worker",
    hostId: HOST_ID,
    userId: BOT_OWNER,
    parentId: THREAD_ID,
    parentKind: "chat",
  }),
];

const TWO_WEBHOOKS = [
  webhookRule("rule-1", "Alerts"),
  webhookRule("rule-2", "Deploys"),
];

/** Chats the host refuses to archive. */
let refused: ReadonlySet<string> = new Set();
/** Runs while the host is archiving the bot itself. */
let onBotArchiving: () => void = () => undefined;

beforeEach(() => {
  signIn(BOT_OWNER);
});

afterEach(() => {
  cleanup();
  signOut();
  refused = new Set();
  onBotArchiving = () => undefined;
  useBotRulesListStore.setState({ skipped: {} });
  useBotLeavingStore.setState({ leaving: {} });
  window.localStorage.clear();
  __setAgentActivityStateForTests({}, "local", null);
  act(() => {
    toast.dismiss();
  });
});

interface Mounted extends MountedBotTask {
  readonly server: RulesServer;
  readonly onArchived: Mock<() => void>;
  readonly onOpenChange: Mock<(open: boolean) => void>;
}

function archiveDialog(
  botId: string,
  onArchived: () => void,
  onOpenChange: (open: boolean) => void,
  unasked: UnaskedBotLeave | null,
) {
  const bot = CHATS.find((chat) => chat.id === botId);
  if (bot === undefined) throw new Error(`no chat ${botId}`);
  return (
    <ArchiveBotDialog
      key={botId}
      epicId={TASK_ID}
      bot={bot}
      hostId={HOST_ID}
      unasked={unasked}
      onOpenChange={onOpenChange}
      onArchived={onArchived}
      returnFocusTo={null}
      onFocusReturnComplete={undefined}
      onPresent={undefined}
    />
  );
}

function mountDialog(
  server: RulesServer,
  working: ReadonlyArray<string>,
): Mounted {
  return mountArchive(server, working, null);
}

function mountArchive(
  server: RulesServer,
  working: ReadonlyArray<string>,
  unasked: UnaskedBotLeave | null,
): Mounted {
  const queryClient = rulesQueryClient();
  const spine = createSpine(queryClient, {
    "agent.stop": (request) => {
      server.events.push(`stop:${request.agentId}`);
      __setAgentActivityStateForTests(
        { [TASK_ID]: { working: [], turn: [] } },
        "local",
        null,
      );
      return { stoppedAgentIds: [request.agentId] };
    },
    "epic.listChatRecords": emptyChatRecords,
    "epic.setChatArchived": (request) => {
      if (request.chatId === BOT_ID) onBotArchiving();
      if (refused.has(request.chatId)) throw new Error("refused");
      server.events.push(`archive:${request.chatId}`);
      return { updated: true, outcome: "applied" as const };
    },
  });
  spineRef.value = spine;
  const onArchived = vi.fn<() => void>();
  const onOpenChange = vi.fn<(open: boolean) => void>();
  const mounted = mountBotTask({
    taskId: TASK_ID,
    chats: CHATS,
    queryClient,
    spine,
    server,
    dialog: archiveDialog(BOT_ID, onArchived, onOpenChange, unasked),
  });
  render(<Toaster />);
  act(() => {
    __setAgentActivityStateForTests(
      { [TASK_ID]: { working: [...working], turn: [] } },
      "local",
      null,
    );
  });
  return { ...mounted, server, onArchived, onOpenChange };
}

function workingRow(name: string): HTMLElement {
  const list = screen.getByTestId("archive-bot-working");
  const row = within(list).getByText(name).closest("li");
  if (row === null) throw new Error(`no working row for ${name}`);
  return row;
}

function confirmButton(): HTMLButtonElement {
  return screen.getByTestId<HTMLButtonElement>("confirm-action");
}

/** The rows of one group of what is removed, each as it reads. */
function removedRows(group: "Channels" | "Triggers"): string[] {
  return within(screen.getByRole("list", { name: group }))
    .getAllByRole("listitem")
    .map((item) => item.textContent);
}

function findTriggers(): Promise<HTMLElement> {
  return screen.findByRole("list", { name: "Triggers" });
}

/** What stands at the right of a line that has a title at its left. */
function beside(title: string): string | undefined {
  return screen.getByText(title).nextElementSibling?.textContent;
}

function expectNoList(): void {
  expect(screen.queryByRole("list", { name: "Channels" })).toBeNull();
  expect(screen.queryByRole("list", { name: "Triggers" })).toBeNull();
}

function dontAskBox(): HTMLElement {
  return screen.getByRole("checkbox", { name: "Don't ask again" });
}

function expectNoWindow(): void {
  expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
}

/** What the host and the server were asked to change, in order. */
function changes(server: RulesServer): string[] {
  return server.events.filter((event) => event !== IN_USE_LIST);
}

const ARCHIVE_ALL = [
  `archive:${WORKER_ID}`,
  `archive:${THREAD_ID}`,
  `archive:${BOT_ID}`,
];

/** Waits for the first read to answer, then presses the confirm. */
async function confirm(): Promise<void> {
  await waitFor(() => expect(confirmButton().disabled).toBe(false));
  fireEvent.click(confirmButton());
}

/** What a removal from `botId` writes for `items`. */
function botWrite(
  botId: string,
  items: ReadonlyArray<ConnectorInUseItem>,
): ConnectorInUseRemove {
  return {
    taskId: TASK_ID,
    botOwnerKey: BOT_OWNER,
    botChatId: botId,
    items: removedItems(items),
  };
}

const BRING_BACK = "You can bring back the bot, its thread and its worker.";
const UNREAD = "Couldn't check its triggers.";
const ALERT_ROWS = ["WebhookAlerts", "WebhookDeploys"];

describe("<ArchiveBotDialog /> still-working rows", () => {
  it("keeps the spinner and draws the bot's mascot beside its name", () => {
    mountDialog(createRulesServer([]), [BOT_ID]);
    const row = workingRow("Release helper");
    expect(row.querySelector('[data-testid^="bot-mascot-"]')).not.toBeNull();
    expect(within(row).getByTestId(`bot-mascot-${BOT_ID}`)).not.toBeNull();
    expect(row.querySelector(".working-dots")).not.toBeNull();
  });

  it("draws a thread's mark and a worker's mark on their rows, each with its spinner", () => {
    mountDialog(createRulesServer([]), [BOT_ID, THREAD_ID, WORKER_ID]);
    const thread = workingRow("Changelog thread");
    expect(within(thread).getByTestId("thread-mark")).not.toBeNull();
    expect(thread.querySelector(".working-dots")).not.toBeNull();
    const worker = workingRow("Notes worker");
    expect(within(worker).getByTestId("worker-mark")).not.toBeNull();
    expect(worker.querySelector(".working-dots")).not.toBeNull();
    expect(
      within(workingRow("Release helper")).queryByTestId("thread-mark"),
    ).toBeNull();
  });
});

describe("<ArchiveBotDialog /> what it removes", () => {
  it("lists two webhooks under Triggers, and says what can be brought back", async () => {
    mountDialog(createRulesServer(TWO_WEBHOOKS), []);
    await findTriggers();
    expect(removedRows("Triggers")).toEqual(ALERT_ROWS);
    expect(screen.queryByRole("list", { name: "Channels" })).toBeNull();
    expect(beside("Archived with it")).toBe("1 thread, 1 worker");
    expect(screen.getByText(BRING_BACK)).not.toBeNull();
    expect(dontAskBox()).not.toBeNull();
  });

  it("lists nothing and removes nothing when nothing is in use", async () => {
    const { server, onArchived } = mountDialog(createRulesServer([]), []);
    await confirm();
    await waitFor(() => expect(onArchived).toHaveBeenCalled());
    expect(screen.getByText(BRING_BACK)).not.toBeNull();
    expect(screen.queryByText("Removed for good")).toBeNull();
    expectNoList();
    expect(dontAskBox()).not.toBeNull();
    expect(server.removals()).toEqual([]);
  });

  it("takes a bot's GitHub triggers and leaves the repository it answers in", async () => {
    const server = reviewerServer();
    const { onArchived } = mountDialog(server, []);
    await screen.findByText("Repo One · New pull requests");
    await screen.findByText("Repo One · New issues");
    await screen.findByText("Repo One · Failed check suites");
    expect(removedRows("Triggers").sort()).toEqual(REVIEWER_ROWS);
    expect(screen.queryByRole("list", { name: "Channels" })).toBeNull();
    expect(screen.queryByText(/Comment naming the bot|@traycerai/u)).toBeNull();
    await confirm();
    await waitFor(() => expect(onArchived).toHaveBeenCalled());
    await waitFor(() =>
      expect(server.removals()).toEqual([botWrite(BOT_ID, server.rules)]),
    );
  });

  it("lists and removes a name that has no rule", async () => {
    const { server, onArchived } = mountDialog(
      createRulesServer([nameOnly("releasebot")]),
      [],
    );
    await screen.findByRole("list", { name: "Channels" });
    expect(removedRows("Channels")).toEqual(["Slackreleasebot"]);
    expect(screen.queryByRole("list", { name: "Triggers" })).toBeNull();
    await confirm();
    await waitFor(() => expect(onArchived).toHaveBeenCalled());
    await waitFor(() =>
      expect(server.removals()).toEqual([
        botWrite(BOT_ID, [nameOnly("releasebot")]),
      ]),
    );
  });

  it("lists Jira's own name under Channels and each of its triggers", async () => {
    // A rule on the shared connection that is limited to projects answers as a
    // channel too, and is no app of the bot's own.
    const shared: ConnectorInUseItem = {
      ...nameOnly("Comment mentioning the bot"),
      provider: "jira",
      bindingId: "jira-shared",
    };
    const items = [
      nameOnly("releasebot"),
      shared,
      ...ownJiraApp("@Reviewer", ["jira-1", "jira-2"]),
    ];
    const { server, onArchived } = mountDialog(createRulesServer(items), []);
    await findTriggers();
    await waitFor(() =>
      expect(removedRows("Channels")).toEqual([
        "Slackreleasebot",
        "JiraComment mentioning the bot",
        "Jira@Reviewer",
      ]),
    );
    expect(removedRows("Triggers")).toEqual(["Jirajira-1", "Jirajira-2"]);
    await confirm();
    await waitFor(() => expect(onArchived).toHaveBeenCalled());
    await waitFor(() =>
      expect(server.removals()).toEqual([botWrite(BOT_ID, items)]),
    );
  });

  it("says that a Telegram bot stays in Telegram, and takes it from the bot", async () => {
    const server = createRulesServer(TELEGRAM_IN_USE);
    server.channels = [
      {
        provider: "telegram",
        state: "connected",
        installKey: "T1",
        enabled: true,
        handle: "release_notes_bot",
      },
    ];
    const { onArchived } = mountDialog(server, []);
    await screen.findByText("@release_notes_bot");
    screen.getByText(
      "@release_notes_bot stays in your Telegram until you delete it there.",
    );
    expect(removedRows("Channels")).toEqual(["Telegram@release_notes_bot"]);
    expect(removedRows("Triggers")).toEqual([
      "TelegramLaunch team · All messages",
    ]);
    await confirm();
    await waitFor(() => expect(onArchived).toHaveBeenCalled());
    await waitFor(() =>
      expect(server.removals()).toEqual([botWrite(BOT_ID, TELEGRAM_IN_USE)]),
    );
  });

  it("holds Archive until the first answer", async () => {
    const answer: { release: () => void } = { release: () => undefined };
    const server = createRulesServer(TWO_WEBHOOKS);
    server.inUseHold = new Promise<void>((resolve) => {
      answer.release = resolve;
    });
    mountDialog(server, []);
    await waitFor(() => expect(server.count(IN_USE_LIST)).toBe(1));
    expect(confirmButton().disabled).toBe(true);
    await act(() => {
      answer.release();
      return Promise.resolve();
    });
    await waitFor(() => expect(confirmButton().disabled).toBe(false));
  });

  it.each([
    { kind: "unavailable" as const, reads: 3 },
    { kind: "not_found" as const, reads: 1 },
  ])(
    "can be confirmed when the read answers $kind, promising nothing about what stays, and removes nothing",
    async ({ kind, reads }) => {
      const server = createRulesServer(TWO_WEBHOOKS);
      server.inUseFailure = { kind };
      const { onArchived } = mountDialog(server, []);
      await waitFor(() => expect(server.count(IN_USE_LIST)).toBe(reads));
      expect(await screen.findByText(UNREAD)).not.toBeNull();
      expect(screen.getByText(BRING_BACK)).not.toBeNull();
      expect(screen.queryByText("Removed for good")).toBeNull();
      expectNoList();
      await confirm();
      await waitFor(() => expect(onArchived).toHaveBeenCalled());
      expect(server.removals()).toEqual([]);
    },
  );

  it("reads again each time the window opens", async () => {
    const mounted = mountDialog(
      createRulesServer([webhookRule("rule-1", "Alerts")]),
      [],
    );
    await findTriggers();
    expect(removedRows("Triggers")).toEqual(["WebhookAlerts"]);
    mounted.show(null);
    mounted.server.rules = TWO_WEBHOOKS;
    mounted.show(
      archiveDialog(BOT_ID, mounted.onArchived, mounted.onOpenChange, null),
    );
    await waitFor(() => expect(removedRows("Triggers")).toEqual(ALERT_ROWS));
  });

  it("removes the listed items once, only after the bot's own archive", async () => {
    const { server, onArchived } = mountDialog(
      createRulesServer(TWO_WEBHOOKS),
      [],
    );
    await findTriggers();
    await confirm();
    await waitFor(() => expect(onArchived).toHaveBeenCalled());
    await waitFor(() => expect(server.removals()).toHaveLength(1));
    expect(server.removals()).toEqual([botWrite(BOT_ID, TWO_WEBHOOKS)]);
    expect(changes(server)).toEqual([...ARCHIVE_ALL, IN_USE_REMOVE]);
  });

  it("removes nothing when archiving the bot fails", async () => {
    refused = new Set([BOT_ID]);
    const { server } = mountDialog(createRulesServer(TWO_WEBHOOKS), []);
    await findTriggers();
    await confirm();
    expect(await screen.findByTestId("archive-bot-failed")).not.toBeNull();
    expect(server.removals()).toEqual([]);
  });

  it("still removes when the window goes away as the bot is archived", async () => {
    const mounted = mountDialog(createRulesServer(TWO_WEBHOOKS), []);
    onBotArchiving = () => mounted.show(null);
    await findTriggers();
    await confirm();
    await waitFor(() =>
      expect(mounted.server.removals()).toEqual([
        botWrite(BOT_ID, TWO_WEBHOOKS),
      ]),
    );
    expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
  });

  it("retries a removal through an outage without a toast", async () => {
    const server = createRulesServer(TWO_WEBHOOKS);
    server.removeFailures = [{ kind: "unavailable" }];
    mountDialog(server, []);
    await findTriggers();
    await confirm();
    await waitFor(() => expect(server.removals()).toHaveLength(2));
    expect(screen.queryByText(/Couldn't remove/)).toBeNull();
  });

  it("toasts a removal that keeps failing, and Try again sends the same items", async () => {
    const server = createRulesServer(TWO_WEBHOOKS);
    // The first send and both of its retries.
    server.removeFailures = [
      { kind: "unavailable" },
      { kind: "unavailable" },
      { kind: "unavailable" },
    ];
    mountDialog(server, []);
    await findTriggers();
    await confirm();
    await screen.findByText("Couldn't remove 2 webhooks from Release helper.");
    const sent = server.removals().length;
    fireEvent.click(screen.getByText("Try again"));
    await waitFor(() => expect(server.removals()).toHaveLength(sent + 1));
    expect(server.removals().at(-1)).toEqual(botWrite(BOT_ID, TWO_WEBHOOKS));
  });

  it("keeps Stop & archive and the working list beside what it removes", async () => {
    const { server, onArchived } = mountDialog(
      createRulesServer(TWO_WEBHOOKS),
      [BOT_ID],
    );
    await findTriggers();
    expect(confirmButton().textContent).toBe("Stop & archive");
    expect(removedRows("Triggers")).toEqual(ALERT_ROWS);
    expect(workingRow("Release helper").textContent).toContain("is working");
    await confirm();
    await waitFor(() => expect(onArchived).toHaveBeenCalled());
    expect(server.events).toContain(`stop:${BOT_ID}`);
  });
});

const SENTRY_ITEM: ConnectorInUseItem = {
  botChatId: BOT_ID,
  provider: "sentry",
  bindingId: "sn1",
  name: "Sentry issues",
  kind: "trigger",
};

/** A server that answers what Sentry's trigger words are read from. */
function sentryServer(items: ConnectorInUseItem[]): RulesServer {
  const server = createRulesServer(items);
  server.descriptors = {
    providers: [
      {
        provider: "sentry",
        bindingSchema: SENTRY_EVENTS,
        installs: [{ installKey: "S1", accountDisplayName: null }],
      },
    ],
  };
  server.places = PROJECTS;
  return server;
}

describe("<ArchiveBotDialog /> the words of each removed item", () => {
  it("writes a Sentry trigger as the bot's trigger list does", async () => {
    const server = sentryServer([
      SENTRY_ITEM,
      { ...SENTRY_ITEM, bindingId: "sn2" },
    ]);
    server.bindings = [
      sentryRow("all", [{ kind: "issue.created", parameters: {} }]),
      {
        ...sentryRow("project:123", [
          { kind: "issue.created", parameters: { levels: ["fatal"] } },
        ]),
        id: "sn2",
      },
    ];
    mountDialog(server, []);
    await screen.findByText("Inbox · Issue created · Fatal");
    await screen.findByText("All projects · Issue created · All levels");
    expect(removedRows("Triggers")).toEqual([
      "SentryAll projects · Issue created · All levels",
      "SentryInbox · Issue created · Fatal",
    ]);
  });

  it.each([
    {
      provider: "github" as const,
      says: "leaves out the mention",
      row: "GitHubRepo One · Push · Branch: main",
    },
    {
      provider: "gitlab" as const,
      says: "names the mention",
      row: "GitLabRepo One · Push · Branch: mainMention",
    },
  ])(
    "$says of a $provider rule beside the events it also listens to",
    async ({ provider, row }) => {
      const server = createRulesServer([
        { ...githubRule("g1", "Pushes"), provider },
      ]);
      server.descriptors = {
        providers: [
          {
            provider,
            bindingSchema: PUSH_WITH_MENTION_DESCRIPTOR,
            installs: [{ installKey: "G1", accountDisplayName: null }],
          },
        ],
      };
      server.places = [{ key: "repo:1", label: "Repo One" }];
      server.bindings = [
        {
          ...GITHUB_ROW,
          provider,
          triggers: [
            { kind: "push", parameters: { branch: "main" } },
            { kind: "mention", parameters: {} },
          ],
        },
      ];
      mountDialog(server, []);
      await screen.findByText("Repo One · Push · Branch: main");
      expect(removedRows("Triggers")).toEqual([row]);
    },
  );

  it("shows the server's name where the trigger's binding can't be read", async () => {
    const server = sentryServer([SENTRY_ITEM]);
    server.bindingsFailure = { kind: "unavailable" };
    mountDialog(server, []);
    await screen.findByText("Sentry issues");
    expect(removedRows("Triggers")).toEqual(["SentrySentry issues"]);
  });

  it("can archive while the Linear app name loads and then lists its applied name", async () => {
    const server = createRulesServer([linearChannelRule(BOT_ID)]);
    const gate = deferred();
    server.linearApp = gate.promise.then(() => ({
      kind: "ok",
      answer: { op: "linear-app.get", ...linearApp("Reviewer") },
    }));
    const { onArchived } = mountDialog(server, []);
    await waitFor(() => expect(server.count("linear-app.get")).toBe(1));
    expect(removedRows("Channels")).toEqual(["Linear"]);
    expect(confirmButton().disabled).toBe(false);
    gate.resolve();
    await waitFor(() =>
      expect(removedRows("Channels")).toEqual(["LinearReviewer"]),
    );
    expect(server.count("mentions.list")).toBe(0);
    await confirm();
    await waitFor(() => expect(onArchived).toHaveBeenCalled());
    await waitFor(() =>
      expect(server.removals()).toEqual([botWrite(BOT_ID, server.rules)]),
    );
  });

  it("keeps Archive available if the Linear app cannot be read", async () => {
    const server = createRulesServer([linearChannelRule(BOT_ID)]);
    server.linearApp = Promise.resolve({ kind: "not_found" });
    const { onArchived } = mountDialog(server, []);
    await waitFor(() => expect(server.count("linear-app.get")).toBe(1));
    expect(removedRows("Channels")).toEqual(["Linear"]);
    expect(server.count("mentions.list")).toBe(0);
    await confirm();
    await waitFor(() => expect(onArchived).toHaveBeenCalled());
  });

  it("shows just Linear for an older shared channel without reading either name", async () => {
    const server = createRulesServer([
      {
        ...linearChannelRule(BOT_ID),
        bindingId: "22222222-2222-4222-8222-222222222222",
      },
    ]);
    mountDialog(server, []);
    await screen.findByRole("list", { name: "Channels" });
    expect(removedRows("Channels")).toEqual(["Linear"]);
    expect(server.count("linear-app.get")).toBe(0);
    expect(server.count("mentions.list")).toBe(0);
  });

  it("puts a shared Slack handle under Channels and a webhook under Triggers", async () => {
    mountDialog(
      createRulesServer([
        nameOnly("@releasebot"),
        webhookRule("rule-1", "Alerts"),
        webhookRule("rule-2", "Webhook"),
      ]),
      [],
    );
    await findTriggers();
    expect(removedRows("Channels")).toEqual(["Slack@releasebot"]);
    expect(removedRows("Triggers")).toEqual(["WebhookAlerts", "Webhook"]);
  });

  it("shows a Telegram channel by its handle", async () => {
    const server = createRulesServer([
      {
        botChatId: BOT_ID,
        provider: "telegram",
        bindingId: null,
        name: "Release bot",
        kind: "channel",
      },
    ]);
    server.channels = [
      {
        provider: "telegram",
        state: "connected",
        installKey: "T1",
        enabled: true,
        handle: "release_helper_bot",
      },
    ];
    mountDialog(server, []);
    await screen.findByText("@release_helper_bot");
    expect(removedRows("Channels")).toEqual(["Telegram@release_helper_bot"]);
  });

  it.each([
    {
      read: "each of its names once",
      gitlab: onGitlab(
        gitlabBot({
          names: [
            GITLAB_NAME,
            { ...GITLAB_NAME, scopeId: "8", scopeLabel: "acme-labs" },
            { ...GITLAB_NAME, scopeId: "9", username: "reviewer-ops" },
          ],
        }),
      ),
      row: "GitLab@reviewer-acme@reviewer-ops",
    },
    {
      read: "the server's name where they can't be read",
      gitlab: null,
      row: "GitLabRelease bot",
    },
  ])("shows GitLab by $read", async ({ gitlab, row }) => {
    const server = createRulesServer([
      {
        botChatId: BOT_ID,
        provider: "gitlab",
        bindingId: null,
        name: "Release bot",
        kind: "channel",
      },
    ]);
    server.gitlab = gitlab;
    mountDialog(server, []);
    await waitFor(() => expect(removedRows("Channels")).toEqual([row]));
  });
});

/** A press on the bot's Archive by a person who skips the window. */
function pressedAt(time: number): UnaskedBotLeave {
  return unaskedPress({
    taskId: TASK_ID,
    botChatId: BOT_ID,
    view: "archive",
    pressedAt: time,
  });
}

describe("Don't ask again", () => {
  it("is kept for Archive alone once ticked and confirmed, across a reload", async () => {
    const { onArchived } = mountDialog(createRulesServer(TWO_WEBHOOKS), []);
    await findTriggers();
    fireEvent.click(dontAskBox());
    await confirm();
    await waitFor(() => expect(onArchived).toHaveBeenCalled());
    vi.resetModules();
    const reloaded = await import("@/stores/task-bots/bot-rules-list-store");
    expect(reloaded.botConfirmSkipped(BOT_OWNER, "archive")).toBe(true);
    expect(reloaded.botConfirmSkipped(BOT_OWNER, "delete")).toBe(false);
    expect(reloaded.botConfirmSkipped("owner-2", "archive")).toBe(false);
  });

  it("is not what a key pressed right after the open lands on", async () => {
    mountDialog(createRulesServer(TWO_WEBHOOKS), []);
    await findTriggers();
    expect(document.activeElement).toBe(screen.getByTestId("confirm-cancel"));
  });

  it("keeps nothing when the ticked window is cancelled", async () => {
    const mounted = mountDialog(createRulesServer(TWO_WEBHOOKS), []);
    await findTriggers();
    fireEvent.click(dontAskBox());
    fireEvent.click(screen.getByTestId("confirm-cancel"));
    mounted.show(null);
    mounted.show(
      archiveDialog(BOT_ID, mounted.onArchived, mounted.onOpenChange, null),
    );
    await findTriggers();
    expect(dontAskBox().getAttribute("aria-checked")).toBe("false");
    expect(botConfirmSkipped(BOT_OWNER, "archive")).toBe(false);
    expect(changes(mounted.server)).toEqual([]);
  });
});

describe("<ArchiveBotDialog /> with no window", () => {
  it("acts once, only after the list is read, stopping what works first", async () => {
    const answer: { release: () => void } = { release: () => undefined };
    const server = createRulesServer(TWO_WEBHOOKS);
    server.inUseHold = new Promise<void>((resolve) => {
      answer.release = resolve;
    });
    const press = pressedAt(Date.now());
    const mounted = mountArchive(server, [BOT_ID], press);
    await waitFor(() => expect(server.count(IN_USE_LIST)).toBe(1));
    expectNoWindow();
    expect(changes(server)).toEqual([]);
    await act(() => {
      answer.release();
      return Promise.resolve();
    });
    await waitFor(() => expect(server.removals()).toHaveLength(1));
    mounted.show(
      archiveDialog(BOT_ID, mounted.onArchived, mounted.onOpenChange, press),
    );
    expect(changes(server)).toEqual([
      `stop:${BOT_ID}`,
      ...ARCHIVE_ALL,
      IN_USE_REMOVE,
    ]);
    expect(mounted.onArchived).toHaveBeenCalledTimes(1);
    expect(server.removals()).toEqual([botWrite(BOT_ID, TWO_WEBHOOKS)]);
  });

  it("waits out the read's retries, then archives and says the triggers stay", async () => {
    const server = createRulesServer(TWO_WEBHOOKS);
    server.inUseFailure = { kind: "unavailable" };
    const { onArchived } = mountArchive(server, [], pressedAt(Date.now()));
    expect(await screen.findByText(UNREAD)).not.toBeNull();
    expect(server.events).toEqual([
      IN_USE_LIST,
      IN_USE_LIST,
      IN_USE_LIST,
      ...ARCHIVE_ALL,
    ]);
    expect(onArchived).toHaveBeenCalledTimes(1);
    expect(server.removals()).toEqual([]);
    expectNoWindow();
  });

  it("toasts that a Telegram bot stays in Telegram, once archived", async () => {
    const { onArchived } = mountArchive(
      createRulesServer(TELEGRAM_IN_USE),
      [],
      pressedAt(Date.now()),
    );
    expect(
      await screen.findByText(
        "@release_notes_bot stays in your Telegram until you delete it there.",
      ),
    ).not.toBeNull();
    expect(onArchived).toHaveBeenCalledTimes(1);
    expectNoWindow();
  });

  it("toasts why an archive failed and closes, removing nothing", async () => {
    refused = new Set([BOT_ID]);
    const { server, onArchived, onOpenChange } = mountArchive(
      createRulesServer(TWO_WEBHOOKS),
      [],
      pressedAt(Date.now()),
    );
    expect(
      await screen.findByText(
        "Couldn't archive Release helper. Release helper stays. Try again.",
      ),
    ).not.toBeNull();
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onArchived).not.toHaveBeenCalled();
    expect(server.removals()).toEqual([]);
    expectNoWindow();
  });

  it("does nothing with a press older than a minute, and says so", async () => {
    const { server, onArchived, onOpenChange } = mountArchive(
      createRulesServer(TWO_WEBHOOKS),
      [BOT_ID],
      pressedAt(Date.now() - 61_000),
    );
    expect(
      await screen.findByText(
        "Couldn't archive Release helper. Release helper stays. Try again.",
      ),
    ).not.toBeNull();
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onArchived).not.toHaveBeenCalled();
    expect(changes(server)).toEqual([]);
  });
});
