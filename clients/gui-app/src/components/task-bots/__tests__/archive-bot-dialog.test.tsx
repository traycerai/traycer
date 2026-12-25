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
import { DeleteBotDialog } from "@/components/task-bots/delete-bot-dialog";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  signIn,
  signOut,
} from "@/components/task-bots/bot-triggers/__tests__/bot-triggers-test-support";
import {
  BOT_OWNER,
  createRulesServer,
  createSpine,
  emptyChatRecords,
  githubRule,
  IN_USE_LIST,
  IN_USE_REMOVE,
  mountBotTask,
  nameOnly,
  ownJiraApp,
  removedItems,
  rulesQueryClient,
  webhookRule,
  type MountedBotTask,
  type RulesServer,
} from "@/components/task-bots/__tests__/bot-rules-test-support";
import { useBotLeavingStore } from "@/stores/task-bots/bot-leaving-store";
import {
  hideBotRulesList,
  useBotRulesListStore,
} from "@/stores/task-bots/bot-rules-list-store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { __setAgentActivityStateForTests } from "@/stores/agent-activity-store";

/**
 * The Archive bot confirm: its "Still working" list, what it says and removes
 * of the rules services keep in the bot, and "Don't ask again".
 */

const spineRef = vi.hoisted<{ value: HostClient<HostRpcRegistry> | null }>(
  () => ({ value: null }),
);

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
  useBotRulesListStore.setState({ seen: {} });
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
}

function archiveDialog(botId: string, onArchived: () => void) {
  const bot = CHATS.find((chat) => chat.id === botId);
  if (bot === undefined) throw new Error(`no chat ${botId}`);
  return (
    <ArchiveBotDialog
      key={botId}
      epicId={TASK_ID}
      bot={bot}
      hostId={HOST_ID}
      onOpenChange={() => undefined}
      onArchived={onArchived}
      returnFocusTo={null}
      onFocusReturnComplete={undefined}
      onPresent={undefined}
    />
  );
}

function deleteDialog(botId: string) {
  const bot = CHATS.find((chat) => chat.id === botId);
  if (bot === undefined) throw new Error(`no chat ${botId}`);
  return (
    <DeleteBotDialog
      key={`delete-${botId}`}
      epicId={TASK_ID}
      bot={bot}
      onOpenChange={() => undefined}
      onDeleted={() => undefined}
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
  const mounted = mountBotTask({
    taskId: TASK_ID,
    chats: CHATS,
    queryClient,
    spine,
    server,
    dialog: archiveDialog(BOT_ID, onArchived),
  });
  render(<Toaster />);
  act(() => {
    __setAgentActivityStateForTests(
      { [TASK_ID]: { working: [...working], turn: [] } },
      "local",
      null,
    );
  });
  return { ...mounted, server, onArchived };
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

function dialogText(): string {
  return screen.getByTestId("confirm-destructive-dialog").textContent;
}

function listedNames(): string[] {
  return within(screen.getByTestId("bot-rules-list"))
    .getAllByRole("listitem")
    .map((item) => item.textContent);
}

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

const BRING_BACK =
  "You can bring the bot back from the Bots filter, Show archived.";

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
  it("counts and lists two webhooks, and says how to bring the bot back", async () => {
    mountDialog(createRulesServer(TWO_WEBHOOKS), []);
    expect(
      await screen.findByText("2 webhooks are removed for good."),
    ).not.toBeNull();
    expect(listedNames()).toEqual(["Alerts", "Deploys"]);
    expect(screen.getByText(BRING_BACK)).not.toBeNull();
    expect(dialogText()).not.toContain("Nothing is deleted");
  });

  it("says one webhook in the singular", async () => {
    mountDialog(createRulesServer([webhookRule("rule-1", "Alerts")]), []);
    expect(
      await screen.findByText("1 webhook is removed for good."),
    ).not.toBeNull();
  });

  it("says triggers once another service has a rule", async () => {
    mountDialog(
      createRulesServer([
        webhookRule("rule-1", "Alerts"),
        githubRule("rule-2", "Pushes"),
      ]),
      [],
    );
    expect(
      await screen.findByText("2 triggers are removed for good."),
    ).not.toBeNull();
  });

  it("keeps today's sentence and removes nothing when nothing is in use", async () => {
    const { server, onArchived } = mountDialog(createRulesServer([]), []);
    await confirm();
    await waitFor(() => expect(onArchived).toHaveBeenCalled());
    expect(
      screen.getByText(
        "Nothing is deleted. You can bring it all back from the Bots filter, Show archived.",
      ),
    ).not.toBeNull();
    expect(screen.queryByTestId("bot-rules-list")).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(server.removals()).toEqual([]);
  });

  it("lists, counts and removes a name that has no rule", async () => {
    const { server, onArchived } = mountDialog(
      createRulesServer([nameOnly("releasebot")]),
      [],
    );
    await screen.findByText("1 trigger is removed for good.");
    expect(listedNames()).toEqual(["releasebot"]);
    await confirm();
    await waitFor(() => expect(onArchived).toHaveBeenCalled());
    await waitFor(() =>
      expect(server.removals()).toEqual([
        botWrite(BOT_ID, [nameOnly("releasebot")]),
      ]),
    );
  });

  it("lists Jira's name and counts its triggers on one line", async () => {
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
    await screen.findByText("Removed for good");
    expect(listedNames()).toEqual([
      "releasebot",
      "Jira@Reviewer",
      "3 triggersJira",
    ]);
    await confirm();
    await waitFor(() => expect(onArchived).toHaveBeenCalled());
    await waitFor(() =>
      expect(server.removals()).toEqual([botWrite(BOT_ID, items)]),
    );
  });

  it("counts Jira's name apart from triggers once the list is hidden", async () => {
    hideBotRulesList(BOT_OWNER);
    mountDialog(
      createRulesServer(ownJiraApp("@Reviewer", ["jira-1", "jira-2"])),
      [],
    );
    expect(
      await screen.findByText("2 triggers and Jira name are removed for good."),
    ).not.toBeNull();
    expect(screen.queryByTestId("bot-rules-list")).toBeNull();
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
    "can be confirmed with today's sentence when the read answers $kind, and removes nothing",
    async ({ kind, reads }) => {
      const server = createRulesServer(TWO_WEBHOOKS);
      server.inUseFailure = { kind };
      const { onArchived } = mountDialog(server, []);
      await waitFor(() => expect(server.count(IN_USE_LIST)).toBe(reads));
      expect(
        await screen.findByText(
          "Nothing is deleted. You can bring it all back from the Bots filter, Show archived.",
        ),
      ).not.toBeNull();
      expect(
        screen.getByText(
          "Couldn't check its triggers. They stay with the bot.",
        ),
      ).not.toBeNull();
      expect(screen.queryByTestId("bot-rules-list")).toBeNull();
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
    await screen.findByText("1 webhook is removed for good.");
    mounted.show(null);
    mounted.server.rules = TWO_WEBHOOKS;
    mounted.show(archiveDialog(BOT_ID, mounted.onArchived));
    expect(
      await screen.findByText("2 webhooks are removed for good."),
    ).not.toBeNull();
  });

  it("removes the listed items once, only after the bot's own archive", async () => {
    const { server, onArchived } = mountDialog(
      createRulesServer(TWO_WEBHOOKS),
      [],
    );
    await screen.findByText("2 webhooks are removed for good.");
    await confirm();
    await waitFor(() => expect(onArchived).toHaveBeenCalled());
    await waitFor(() => expect(server.removals()).toHaveLength(1));
    expect(server.removals()).toEqual([botWrite(BOT_ID, TWO_WEBHOOKS)]);
    expect(server.events.filter((event) => event !== IN_USE_LIST)).toEqual([
      `archive:${WORKER_ID}`,
      `archive:${THREAD_ID}`,
      `archive:${BOT_ID}`,
      IN_USE_REMOVE,
    ]);
  });

  it("removes nothing when archiving the bot fails", async () => {
    refused = new Set([BOT_ID]);
    const { server } = mountDialog(createRulesServer(TWO_WEBHOOKS), []);
    await screen.findByText("2 webhooks are removed for good.");
    await confirm();
    expect(await screen.findByTestId("archive-bot-failed")).not.toBeNull();
    expect(server.removals()).toEqual([]);
  });

  it("still removes when the window goes away as the bot is archived", async () => {
    const mounted = mountDialog(createRulesServer(TWO_WEBHOOKS), []);
    onBotArchiving = () => mounted.show(null);
    await screen.findByText("2 webhooks are removed for good.");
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
    await screen.findByText("2 webhooks are removed for good.");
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
    await screen.findByText("2 webhooks are removed for good.");
    await confirm();
    expect(
      await screen.findByText(
        "Couldn't remove 2 webhooks from Release helper.",
      ),
    ).not.toBeNull();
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
    await screen.findByText("2 webhooks are removed for good.");
    expect(confirmButton().textContent).toBe("Stop & archive");
    expect(workingRow("Release helper")).not.toBeNull();
    expect(listedNames()).toEqual(["Alerts", "Deploys"]);
    await confirm();
    await waitFor(() => expect(onArchived).toHaveBeenCalled());
    expect(server.events).toContain(`stop:${BOT_ID}`);
  });
});

describe("Don't ask again", () => {
  async function tickAndArchive(mounted: Mounted): Promise<void> {
    await screen.findByText("2 webhooks are removed for good.");
    fireEvent.click(screen.getByRole("checkbox", { name: "Don't ask again" }));
    await confirm();
    await waitFor(() => expect(mounted.onArchived).toHaveBeenCalled());
    mounted.show(null);
  }

  function expectNoList(): void {
    expect(screen.queryByTestId("bot-rules-list")).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
  }

  it("drops the list from any bot's next archive and delete, keeping the count and the removal", async () => {
    const mounted = mountDialog(createRulesServer(TWO_WEBHOOKS), []);
    await tickAndArchive(mounted);

    mounted.show(archiveDialog(SIBLING_ID, mounted.onArchived));
    await screen.findByText("2 webhooks are removed for good.");
    expectNoList();
    const sent = mounted.server.removals().length;
    await confirm();
    await waitFor(() =>
      expect(mounted.server.removals()).toHaveLength(sent + 1),
    );
    expect(mounted.server.removals().at(-1)).toEqual(
      botWrite(SIBLING_ID, TWO_WEBHOOKS),
    );

    mounted.show(deleteDialog(SIBLING_ID));
    await waitFor(() =>
      expect(dialogText()).toContain(
        "It is deleted for good, with its 2 webhooks.",
      ),
    );
    expectNoList();
  });

  it("keeps the list when the ticked window is cancelled", async () => {
    const mounted = mountDialog(createRulesServer(TWO_WEBHOOKS), []);
    await screen.findByText("2 webhooks are removed for good.");
    fireEvent.click(screen.getByRole("checkbox", { name: "Don't ask again" }));
    fireEvent.click(screen.getByTestId("confirm-cancel"));
    mounted.show(null);
    mounted.show(archiveDialog(BOT_ID, mounted.onArchived));
    await screen.findByText("2 webhooks are removed for good.");
    expect(listedNames()).toEqual(["Alerts", "Deploys"]);
  });

  it("still lists for another person signed in on this device", async () => {
    const mounted = mountDialog(createRulesServer(TWO_WEBHOOKS), []);
    await tickAndArchive(mounted);
    signOut();
    signIn("owner-2");
    mounted.show(archiveDialog(SIBLING_ID, mounted.onArchived));
    await screen.findByText("2 webhooks are removed for good.");
    expect(listedNames()).toEqual(["Alerts", "Deploys"]);
  });

  it("is kept in this device's storage across a reload", async () => {
    const mounted = mountDialog(createRulesServer(TWO_WEBHOOKS), []);
    await tickAndArchive(mounted);
    vi.resetModules();
    const reloaded = await import("@/stores/task-bots/bot-rules-list-store");
    expect(
      reloaded.botRulesListHidden(
        reloaded.useBotRulesListStore.getState().seen,
        BOT_OWNER,
      ),
    ).toBe(true);
  });
});
