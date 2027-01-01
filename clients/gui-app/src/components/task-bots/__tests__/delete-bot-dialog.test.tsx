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
import type { ReactNode } from "react";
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
import { DeleteBotDialog } from "@/components/task-bots/delete-bot-dialog";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  signIn,
  signOut,
} from "@/components/task-bots/bot-triggers/__tests__/bot-triggers-test-support";
import {
  TELEGRAM_IN_USE,
  BOT_OWNER,
  createRulesServer,
  createSpine,
  emptyChatRecords,
  IN_USE_LIST,
  mountBotTask,
  nameOnly,
  REVIEWER_ROWS,
  reviewerServer,
  rulesQueryClient,
  unaskedPress,
  webhookRule,
  type MountedBotTask,
  type RulesServer,
  linearChannelRule,
  ownJiraApp,
} from "@/components/task-bots/__tests__/bot-rules-test-support";
import { __setAgentActivityStateForTests } from "@/stores/agent-activity-store";
import { useBotLeavingStore } from "@/stores/task-bots/bot-leaving-store";
import {
  botConfirmSkipped,
  useBotRulesListStore,
} from "@/stores/task-bots/bot-rules-list-store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import type { UnaskedBotLeave } from "@/stores/task-bots/unasked-bot-leave-store";

/**
 * The Delete bot confirm: what it says goes with the bot, and "Don't ask
 * again", after which it deletes with no window.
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

const TASK_ID = "delete-bot-task";
const BOT_ID = "delete-bot-bot";
const WORKER_ID = "delete-bot-worker";
const THREAD_ID = "delete-bot-thread";
const HOST_ID = mockLocalHostEntry.hostId;

const BOT = chatProjection(BOT_ID, {
  title: "Release helper",
  hostId: HOST_ID,
  userId: BOT_OWNER,
  chatKind: "bot",
});
const WORKER = chatProjection(WORKER_ID, {
  title: "Notes worker",
  hostId: HOST_ID,
  userId: BOT_OWNER,
  parentId: BOT_ID,
});
const THREAD = chatProjection(THREAD_ID, {
  title: "Changelog thread",
  hostId: HOST_ID,
  userId: BOT_OWNER,
  parentId: BOT_ID,
  threadOf: BOT_ID,
  chatKind: "thread",
});
const THREAD_TWO = chatProjection("delete-bot-thread-two", {
  title: "Test thread",
  hostId: HOST_ID,
  userId: BOT_OWNER,
  parentId: BOT_ID,
  threadOf: BOT_ID,
  chatKind: "thread",
});
const THREAD_THREE = chatProjection("delete-bot-thread-three", {
  title: "Review thread",
  hostId: HOST_ID,
  userId: BOT_OWNER,
  parentId: BOT_ID,
  threadOf: BOT_ID,
  chatKind: "thread",
});

/** The host refuses every delete. */
let deleteRefused = false;

beforeEach(() => {
  signIn(BOT_OWNER);
});

afterEach(() => {
  cleanup();
  signOut();
  deleteRefused = false;
  useBotLeavingStore.setState({ leaving: {} });
  useBotRulesListStore.setState({ skipped: {} });
  window.localStorage.clear();
  __setAgentActivityStateForTests({}, "local", null);
  act(() => {
    toast.dismiss();
  });
});

interface Mounted extends MountedBotTask {
  readonly onOpenChange: Mock<(open: boolean) => void>;
  /** The window again, as the one `mountDialog` drew. */
  readonly dialog: ReactNode;
}

function mountDialog(
  chats: ReadonlyArray<ChatProjection>,
  server: RulesServer,
  onDeleted: () => void,
): Mounted {
  return mountDelete(chats, server, onDeleted, null);
}

/** A press on the bot's Delete by a person who skips the window. */
function pressedAt(time: number): UnaskedBotLeave {
  return unaskedPress({
    taskId: TASK_ID,
    botChatId: BOT_ID,
    view: "delete",
    pressedAt: time,
  });
}

function mountDelete(
  chats: ReadonlyArray<ChatProjection>,
  server: RulesServer,
  onDeleted: () => void,
  unasked: UnaskedBotLeave | null,
): Mounted {
  const bot = chats.find((chat) => chat.id === BOT_ID);
  if (bot === undefined) throw new Error("no bot among the chats");
  const queryClient = rulesQueryClient();
  const spine = createSpine(queryClient, {
    "epic.deleteChat": (request) => {
      if (deleteRefused) throw new Error("refused");
      server.events.push(`delete:${request.chatId}`);
      return {
        deleted: true,
        publicationChatId: null,
        outcome: "applied" as const,
      };
    },
    "epic.listChatRecords": emptyChatRecords,
  });
  spineRef.value = spine;
  const onOpenChange = vi.fn<(open: boolean) => void>();
  const dialog = (
    <DeleteBotDialog
      epicId={TASK_ID}
      bot={bot}
      unasked={unasked}
      onOpenChange={onOpenChange}
      onDeleted={onDeleted}
      returnFocusTo={null}
      onFocusReturnComplete={undefined}
      onPresent={undefined}
    />
  );
  const mounted = mountBotTask({
    taskId: TASK_ID,
    chats,
    queryClient,
    spine,
    server,
    dialog,
  });
  render(<Toaster />);
  return { ...mounted, onOpenChange, dialog };
}

function dontAskBox(): HTMLElement {
  return screen.getByRole("checkbox", { name: "Don't ask again" });
}

function expectNoWindow(): void {
  expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
}

/** What the host was asked to delete, in order. */
function deletes(server: RulesServer): string[] {
  return server.events.filter((event) => event.startsWith("delete:"));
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

describe("<DeleteBotDialog /> what goes with the bot", () => {
  it("lists a bot's GitHub triggers, and no name it answers to there", async () => {
    mountDialog([BOT], reviewerServer(), () => undefined);
    await screen.findByText("Repo One · New pull requests");
    await screen.findByText("Repo One · New issues");
    await screen.findByText("Repo One · Failed check suites");
    expect(removedRows("Triggers").sort()).toEqual(REVIEWER_ROWS);
    expect(screen.queryByRole("list", { name: "Channels" })).toBeNull();
    expect(screen.queryByText(/Comment naming the bot|@traycerai/u)).toBeNull();
  });

  it("labels the one deletion row as chat history when the bot has no children", async () => {
    mountDialog([BOT], createRulesServer([]), () => undefined);
    const dialog = screen.getByTestId("confirm-destructive-dialog");

    await waitFor(() => expect(confirmButton().disabled).toBe(false));
    expect(within(dialog).getAllByText("Deleted with it")).toHaveLength(1);
    expect(dialog.textContent).toContain("Chat history");
    expect(dialog.textContent).not.toMatch(/Shared connection|Stays/u);
  });

  it("counts its threads and its worker, and lists what is removed", async () => {
    mountDialog(
      [BOT, THREAD, THREAD_TWO, THREAD_THREE, WORKER],
      createRulesServer([
        webhookRule("rule-1", "Alerts"),
        webhookRule("rule-2", "Deploys"),
        nameOnly("@releasebot"),
      ]),
      () => undefined,
    );
    await screen.findByRole("list", { name: "Triggers" });
    expect(
      within(screen.getByTestId("confirm-destructive-dialog")).getAllByText(
        "Deleted with it",
      ),
    ).toHaveLength(1);
    expect(
      screen.getByText("Deleted with it").parentElement?.textContent,
    ).toContain("Chat history, 3 threads, 1 worker");
    expect(screen.queryByText("Shared connection")).toBeNull();
    expect(screen.queryByText("Stays")).toBeNull();
    expect(removedRows("Triggers")).toEqual([
      "WebhookAlerts",
      "WebhookDeploys",
    ]);
    expect(removedRows("Channels")).toEqual(["Slack@releasebot"]);
    expect(screen.getByText("This can't be undone.")).not.toBeNull();
  });

  it("names the bot’s own Linear app under Channels", async () => {
    const server = createRulesServer([linearChannelRule(BOT_ID)]);
    server.linearApp = Promise.resolve({
      kind: "ok",
      answer: { op: "linear-app.get", ...linearApp("Reviewer") },
    });
    mountDialog([BOT], server, () => undefined);
    await waitFor(() =>
      expect(removedRows("Channels")).toEqual(["LinearReviewer"]),
    );
    expect(server.requests).toContainEqual({
      op: "linear-app.get",
      bot: { taskId: TASK_ID, botOwnerKey: BOT_OWNER, botChatId: BOT_ID },
    });
  });

  it("lists a bot's name in Jira as a channel, and no trigger", async () => {
    mountDialog(
      [BOT],
      createRulesServer(ownJiraApp("@Reviewer", [])),
      () => undefined,
    );
    await screen.findByRole("list", { name: "Channels" });
    expect(removedRows("Channels")).toEqual(["Jira@Reviewer"]);
    expect(screen.queryByRole("list", { name: "Triggers" })).toBeNull();
  });

  it("says that a Telegram bot stays in Telegram", async () => {
    mountDialog([BOT], createRulesServer(TELEGRAM_IN_USE), () => undefined);
    expect(
      await screen.findByText(
        "@release_notes_bot stays in your Telegram until you delete it there.",
      ),
    ).not.toBeNull();
  });

  it.each([
    { chats: [BOT, WORKER], counts: "Chat history, 1 worker" },
    { chats: [BOT], counts: "Chat history" },
  ])(
    "lists history and only the children that exist: $counts",
    async ({ chats, counts }) => {
      mountDialog(chats, createRulesServer([]), () => undefined);
      await waitFor(() => expect(confirmButton().disabled).toBe(false));
      expect(
        screen.queryByText("Deleted with it")?.nextElementSibling?.textContent,
      ).toBe(counts);
      expect(screen.getByText("This can't be undone.")).not.toBeNull();
      expect(screen.queryByText("Removed for good")).toBeNull();
      expect(dontAskBox()).not.toBeNull();
    },
  );

  it("removes nothing itself", async () => {
    const server = createRulesServer([webhookRule("rule-1", "Alerts")]);
    const onDeleted = vi.fn<() => void>();
    mountDialog([BOT], server, onDeleted);
    await screen.findByRole("list", { name: "Triggers" });
    fireEvent.click(confirmButton());
    await waitFor(() => expect(onDeleted).toHaveBeenCalled());
    expect(server.removals()).toEqual([]);
  });

  it("says the triggers are deleted too when the list can't be read", async () => {
    const server = createRulesServer([webhookRule("rule-1", "Alerts")]);
    server.inUseFailure = { kind: "unavailable" };
    const onDeleted = vi.fn<() => void>();
    mountDialog([BOT], server, onDeleted);
    expect(
      await screen.findByText("Its triggers are deleted too."),
    ).not.toBeNull();
    expect(screen.queryByText("Removed for good")).toBeNull();
    await waitFor(() => expect(confirmButton().disabled).toBe(false));
    fireEvent.click(confirmButton());
    await waitFor(() => expect(onDeleted).toHaveBeenCalled());
    expect(server.removals()).toEqual([]);
  });
});

describe("<DeleteBotDialog /> Don't ask again", () => {
  it("is kept for Delete alone once ticked and confirmed", async () => {
    const onDeleted = vi.fn<() => void>();
    mountDialog([BOT], createRulesServer([]), onDeleted);
    await waitFor(() => expect(confirmButton().disabled).toBe(false));
    fireEvent.click(dontAskBox());
    fireEvent.click(confirmButton());
    await waitFor(() => expect(onDeleted).toHaveBeenCalled());
    expect(botConfirmSkipped(BOT_OWNER, "delete")).toBe(true);
    expect(botConfirmSkipped(BOT_OWNER, "archive")).toBe(false);
  });

  it("keeps nothing when the ticked window is cancelled", async () => {
    const server = createRulesServer([]);
    const mounted = mountDialog([BOT], server, () => undefined);
    await waitFor(() => expect(confirmButton().disabled).toBe(false));
    fireEvent.click(dontAskBox());
    fireEvent.click(screen.getByTestId("confirm-cancel"));
    mounted.show(null);
    mounted.show(mounted.dialog);
    expect(dontAskBox().getAttribute("aria-checked")).toBe("false");
    expect(botConfirmSkipped(BOT_OWNER, "delete")).toBe(false);
    expect(deletes(server)).toEqual([]);
  });
});

describe("<DeleteBotDialog /> with no window", () => {
  it("deletes once, only after what services keep in it is read", async () => {
    const hold = Promise.withResolvers<void>();
    const server = createRulesServer(TELEGRAM_IN_USE);
    server.inUseHold = hold.promise;
    const onDeleted = vi.fn<() => void>();
    const mounted = mountDelete(
      [BOT, WORKER],
      server,
      onDeleted,
      pressedAt(Date.now()),
    );
    await waitFor(() => expect(server.count(IN_USE_LIST)).toBe(1));
    expectNoWindow();
    expect(deletes(server)).toEqual([]);
    await act(() => {
      hold.resolve();
      return Promise.resolve();
    });
    expect(
      await screen.findByText(
        "@release_notes_bot stays in your Telegram until you delete it there.",
      ),
    ).not.toBeNull();
    mounted.show(mounted.dialog);
    expect(deletes(server)).toEqual([
      `delete:${WORKER_ID}`,
      `delete:${BOT_ID}`,
    ]);
    expect(onDeleted).toHaveBeenCalledTimes(1);
  });

  it("deletes where that can't be read", async () => {
    const server = createRulesServer([]);
    server.inUseFailure = { kind: "not_found" };
    const onDeleted = vi.fn<() => void>();
    mountDelete([BOT], server, onDeleted, pressedAt(Date.now()));
    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
    expect(deletes(server)).toEqual([`delete:${BOT_ID}`]);
  });

  it.each([
    {
      name: "something is working",
      bot: BOT,
      working: [BOT_ID],
      age: 0,
      reason: "“Release helper” is working. Stop it first.",
    },
    {
      name: "the viewer is not the owner",
      bot: { ...BOT, ownedByViewer: false },
      working: [],
      age: 0,
      reason: "Only the bot's owner can delete it.",
    },
    {
      name: "the press is older than a minute",
      bot: BOT,
      working: [],
      age: 61_000,
      reason: "Couldn't delete Release helper. Try again.",
    },
  ])(
    "toasts why and closes, deleting nothing, where $name",
    async ({ bot, working, age, reason }) => {
      __setAgentActivityStateForTests(
        { [TASK_ID]: { working, turn: [] } },
        "local",
        null,
      );
      const server = createRulesServer([]);
      const onDeleted = vi.fn<() => void>();
      const { onOpenChange } = mountDelete(
        [bot],
        server,
        onDeleted,
        pressedAt(Date.now() - age),
      );
      expect(await screen.findByText(reason)).not.toBeNull();
      expect(onOpenChange).toHaveBeenCalledWith(false);
      expect(onDeleted).not.toHaveBeenCalled();
      expect(deletes(server)).toEqual([]);
      expectNoWindow();
    },
  );

  it("toasts the step a delete failed at, and closes", async () => {
    deleteRefused = true;
    const onDeleted = vi.fn<() => void>();
    const { onOpenChange } = mountDelete(
      [BOT],
      createRulesServer([]),
      onDeleted,
      pressedAt(Date.now()),
    );
    expect(
      await screen.findByText(/stopped at “Release helper”/),
    ).not.toBeNull();
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onDeleted).not.toHaveBeenCalled();
    expectNoWindow();
  });
});
