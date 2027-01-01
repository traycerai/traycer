import {
  session,
  taskHosts,
  TASK_ID,
  BOT_ID,
  OWNER_ID,
  SIBLING_ID,
  THREAD_ID,
  WORKER_ID,
  NEW_CHAT_ID,
  localHostId as HOST_ID,
  botChat,
  NOT_THEIRS,
  botFamily,
  type Scenario,
  type Mounted,
  seedTask,
  mountScenario,
  scenarioOf,
} from "./bot-settings-dialog-support";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  waitForElementToBeRemoved,
  within,
} from "@testing-library/react";
import { toast } from "sonner";
import { userEvent } from "@testing-library/user-event";
import { AgentDeleteConfirmDialog } from "@/components/epic-canvas/sidebar/agent-delete-confirm-dialog";
import { signIn } from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  closeBotSettings,
  openBotConfirm,
  openBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import { __setAgentActivityStateForTests } from "@/stores/agent-activity-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import {
  beginBotLeaving,
  endBotLeaving,
  useBotLeavingStore,
} from "@/stores/task-bots/bot-leaving-store";
import type { BotConnectorSettingsResult } from "@traycer-clients/shared/host-client/bot-connector-settings";
import {
  setBotConfirmSkipped,
  useBotRulesListStore,
  type BotLeaveWindow,
} from "@/stores/task-bots/bot-rules-list-store";
import { persistKey, STORE_KEYS } from "@/lib/persist/keys";
import { CURRENT_PERSIST_VERSION } from "@/lib/persist/persist-options";
import { useUnaskedBotLeaveStore } from "@/stores/task-bots/unasked-bot-leave-store";

/** Opens a confirm as the bot's row menu does, in place of what is open. */
function openConfirm(
  view: "archive" | "delete",
  botId: string,
  opener: HTMLElement | null,
): void {
  act(() => {
    closeBotSettings();
  });
  act(() => {
    openBotConfirm({
      taskId: TASK_ID,
      botChatId: botId,
      view,
      opener,
      releaseAnchor: null,
    });
  });
}

/** The delete confirm says why it cannot run, and Delete is off. */
function expectDeleteOff(confirm: HTMLElement, reason: string): void {
  expect(
    within(confirm).getByTestId("confirm-blocked-reason").textContent,
  ).toBe(reason);
  expect(
    within(confirm)
      .getByRole("button", { name: "Delete" })
      .hasAttribute("disabled"),
  ).toBe(true);
}

async function openDeleteConfirm(): Promise<HTMLElement> {
  openConfirm("delete", BOT_ID, null);
  return screen.findByRole("dialog", { name: "Delete Release helper?" });
}

/** Presses Delete in the confirm while the host holds its answer for `chatId`, the first it is asked. */
async function pressDeleteHolding(
  mounted: Mounted,
  chatId: string,
): Promise<{ readonly confirm: HTMLElement; readonly release: () => void }> {
  const release = mounted.hold(chatId);
  const confirm = await openDeleteConfirm();
  fireEvent.click(within(confirm).getByRole("button", { name: "Delete" }));
  await waitFor(() => {
    expect(mounted.deletes).toEqual([chatId]);
  });
  return { confirm, release };
}

/** A chat just created under `parentId`, its record not landed: no kind yet. */
function newChat(parentId: string): ChatProjection {
  return chatProjection(NEW_CHAT_ID, {
    title: "New helper",
    hostId: HOST_ID,
    userId: OWNER_ID,
    parentId,
  });
}

const pendingCreation = (
  state: OpenEpicState,
  pendingChatIds: readonly string[],
) => ({
  recordStandIns: { ...state.recordStandIns, pendingChatIds },
});

/** A second bot, filed under `parentId`. */
function nestedBot(parentId: string): ChatProjection {
  return botChat({
    id: "bot-settings-nested",
    title: "Inner helper",
    parentId,
  });
}

describe("a bot's Archive bot", () => {
  const ownFamily = botFamily({ bot: {}, thread: {} });

  async function openArchiveConfirm(): Promise<HTMLElement> {
    openConfirm("archive", BOT_ID, null);
    return screen.findByRole("dialog", { name: "Archive Release helper?" });
  }

  it("names what goes with the bot, and archives the worker, the thread and then the bot, with no panel row for the worker", async () => {
    const mounted = mountScenario(scenarioOf(ownFamily, {}));

    const confirm = await openArchiveConfirm();

    expect(within(confirm).getByText("Archived with it")).toBeTruthy();
    expect(within(confirm).getByText("1 thread, 1 worker")).toBeTruthy();
    fireEvent.click(within(confirm).getByRole("button", { name: "Archive" }));

    await waitFor(() => {
      expect(mounted.archives).toEqual([WORKER_ID, THREAD_ID, BOT_ID]);
    });
  });

  it.each([
    { held: WORKER_ID, sent: [WORKER_ID] },
    { held: THREAD_ID, sent: [WORKER_ID, THREAD_ID] },
  ])(
    "starts no further archive phase when the sign-in ends during $held",
    async ({ held, sent }) => {
      const mounted = mountScenario(scenarioOf(ownFamily, {}));
      const release = mounted.holdArchive(held);
      const confirm = await openArchiveConfirm();
      fireEvent.click(within(confirm).getByRole("button", { name: "Archive" }));
      await mounted.whenArchiveRequested(held);
      session.generation++;
      release();
      await mounted.writesSettled();
      expect(mounted.archives).toEqual(sent);
    },
  );

  it("keeps the bot and thread when a worker refuses and leaves queued workers alone", async () => {
    const more = Array.from({ length: 5 }, (_, index) =>
      chatProjection(`extra-worker-${index}`, {
        hostId: HOST_ID,
        userId: OWNER_ID,
        parentId: THREAD_ID,
        parentKind: "chat",
      }),
    );
    const mounted = mountScenario(
      scenarioOf([...ownFamily, ...more], { failedArchives: [WORKER_ID] }),
    );
    const confirm = await openArchiveConfirm();
    fireEvent.click(within(confirm).getByRole("button", { name: "Archive" }));

    const alert = await within(confirm).findByRole("alert");
    expect(mounted.archives).toHaveLength(4);
    expect(mounted.archives).toContain(WORKER_ID);
    expect(mounted.archives).not.toContain(THREAD_ID);
    expect(mounted.archives).not.toContain(BOT_ID);
    expect(alert.textContent).toBe(
      "Couldn't archive 3 of its workers. Release helper stays. Try again.",
    );
  });

  it("archives the task's only bot and its workers", async () => {
    const mounted = mountScenario(
      scenarioOf(
        [
          botChat({}),
          chatProjection(WORKER_ID, {
            title: "Notes worker",
            hostId: HOST_ID,
            userId: OWNER_ID,
            parentId: BOT_ID,
          }),
        ],
        {},
      ),
    );
    const release = mounted.holdArchive(BOT_ID);
    const confirm = await openArchiveConfirm();
    const archiveRequested = mounted.whenArchiveRequested(BOT_ID);
    fireEvent.click(within(confirm).getByRole("button", { name: "Archive" }));
    await archiveRequested;
    release();
    await waitForElementToBeRemoved(confirm);
    expect(mounted.archives).toEqual([WORKER_ID, BOT_ID]);
  });
});

describe("closing a confirmation opened from a bot's row", () => {
  const ownFamily = botFamily({ bot: {}, thread: {} });

  it.each([
    { view: "archive" as const, confirm: "Archive Release helper?" },
    { view: "delete" as const, confirm: "Delete Release helper?" },
  ])(
    "returns focus to the $view confirm's opener, on Cancel and Escape",
    async ({ view, confirm }) => {
      mountScenario(
        scenarioOf(ownFamily, {
          alongside: <button type="button">Row actions</button>,
        }),
      );
      await screen.findByRole("dialog");
      const user = userEvent.setup();
      for (const close of [
        () => user.click(screen.getByRole("button", { name: "Cancel" })),
        () => user.keyboard("{Escape}"),
      ]) {
        act(() => {
          closeBotSettings();
        });
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        const opener = screen.getByRole("button", { name: "Row actions" });
        openConfirm(view, BOT_ID, opener);
        const dialog = await screen.findByRole("dialog", { name: confirm });
        await close();
        await waitFor(() => expect(dialog.isConnected).toBe(false));
        await waitFor(() => expect(document.activeElement).toBe(opener));
      }
    },
  );
});

describe("deleting a thread with workers", () => {
  const ownFamily = botFamily({ bot: {}, thread: {} });

  async function openThreadDelete() {
    const mounted = mountScenario(
      scenarioOf(ownFamily, {
        alongside: (
          <AgentDeleteConfirmDialog
            nodeId={THREAD_ID}
            open
            onOpenChange={() => undefined}
            title='Delete thread "Changelog thread"?'
            actionLabel="Delete thread"
            isPending={false}
            blockedReason={null}
            onConfirm={() => undefined}
          />
        ),
      }),
    );
    act(() => closeBotSettings());
    const confirm = await screen.findByRole("dialog", {
      name: 'Delete thread "Changelog thread"?',
    });
    expect(within(confirm).getByText(/the worker "Notes worker"/)).toBeTruthy();
    return { mounted, confirm };
  }

  it.each<{ change: string; thread: Partial<ChatProjection> }>([
    {
      change: "becomes a bot",
      thread: { chatKind: "bot", threadOf: undefined, parentId: null },
    },
    {
      change: "moves to another bot",
      thread: { threadOf: SIBLING_ID, parentId: SIBLING_ID },
    },
    { change: "changes owner", thread: NOT_THEIRS },
    { change: "changes computer", thread: { hostId: "another-computer" } },
  ])(
    "stops if the thread $change while its worker is being deleted",
    async ({ thread }) => {
      const { mounted, confirm } = await openThreadDelete();
      const release = mounted.hold(WORKER_ID);
      fireEvent.click(
        within(confirm).getByRole("button", { name: "Delete both" }),
      );
      await waitFor(() => expect(mounted.deletes).toEqual([WORKER_ID]));
      act(() => seedTask(mounted.store, botFamily({ bot: {}, thread }), []));
      release();
      expect((await within(confirm).findByRole("alert")).textContent).toContain(
        "Review the thread and try again.",
      );
      expect(mounted.deletes).toEqual([WORKER_ID]);
    },
  );

  it("blocks a moving worker until its role settles", async () => {
    const { mounted, confirm } = await openThreadDelete();
    act(() =>
      seedTask(
        mounted.store,
        ownFamily.map((chat) =>
          chat.id === WORKER_ID ? { ...chat, pendingMove: true } : chat,
        ),
        [],
      ),
    );
    expect(
      within(confirm).getByText("“Notes worker” is still moving."),
    ).toBeTruthy();
    expect(
      within(confirm).getByTestId("confirm-action").hasAttribute("disabled"),
    ).toBe(true);
    expect(within(confirm).queryByRole("checkbox")).toBeNull();
    act(() => seedTask(mounted.store, ownFamily, []));
    expect(
      within(confirm)
        .getByRole("button", { name: "Delete both" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });

  it("allows keeping a worker only after the registry confirms its computer is gone", async () => {
    signIn(OWNER_ID);
    const { mounted, confirm } = await openThreadDelete();
    const remote = "former-computer";
    const authority = mountTestSelectionAuthority({
      accountId: OWNER_ID,
      localHostId: HOST_ID,
      hosts: [
        { hostId: HOST_ID, kind: "local", teamOwned: false, route: "relay" },
      ],
      readyComputers: [HOST_ID],
    });
    act(() => {
      authority.publishRegistry(null);
      seedTask(
        mounted.store,
        ownFamily.map((chat) =>
          chat.id === WORKER_ID ? { ...chat, hostId: remote } : chat,
        ),
        [],
      );
    });
    const action = () => within(confirm).getByTestId("confirm-action");
    expect(action().hasAttribute("disabled")).toBe(true);
    act(() => {
      authority.publishRegistry([HOST_ID, remote]);
    });
    expect(action().hasAttribute("disabled")).toBe(true);
    expect(within(confirm).queryByRole("checkbox")).toBeNull();
    act(() => {
      authority.publishRegistry([HOST_ID]);
    });
    expect(
      within(confirm).getByRole("checkbox").getAttribute("aria-checked"),
    ).toBe("false");
    expect(action().textContent).toBe("Delete thread");
    expect(action().hasAttribute("disabled")).toBe(false);
    act(() => {
      authority.publishRegistry([HOST_ID, remote]);
    });
    expect(action().hasAttribute("disabled")).toBe(true);
  });

  it("drops the focused delete action even when the single thread gains its first worker", async () => {
    const { mounted, confirm } = await openThreadDelete();
    act(() =>
      seedTask(
        mounted.store,
        ownFamily.filter((chat) => chat.id !== WORKER_ID),
        [],
      ),
    );
    const button = within(confirm).getByRole("button", {
      name: "Delete thread",
    });
    button.focus();
    act(() => seedTask(mounted.store, ownFamily, []));
    expect(button.isConnected).toBe(false);
    expect(mounted.deletes).toEqual([]);
  });

  it("rejects a stale press if a second worker arrived before the dialog redrew", async () => {
    const { mounted, confirm } = await openThreadDelete();
    const button = within(confirm).getByRole("button", { name: "Delete both" });
    act(() => {
      seedTask(mounted.store, [...ownFamily, newChat(THREAD_ID)], []);
      fireEvent.click(button);
    });
    expect((await within(confirm).findByRole("alert")).textContent).toBe(
      "The nested agents changed. Review the updated count and try again.",
    );
    expect(mounted.deletes).toEqual([]);
    expect(within(confirm).getByText(/1 thread and 2 workers/)).toBeTruthy();
    expect(
      within(confirm).getByRole("button", { name: "Delete all 3" }),
    ).toBeTruthy();
  });

  it("restores the unchecked choice if a bot appears under a worker", async () => {
    const { mounted, confirm } = await openThreadDelete();
    act(() =>
      seedTask(mounted.store, [...ownFamily, nestedBot(WORKER_ID)], []),
    );
    const choice = within(confirm).getByRole("checkbox", {
      name: "Also delete all 2 nested agents",
    });
    expect(choice.getAttribute("aria-checked")).toBe("false");
    expect(
      within(confirm).getByRole("button", { name: "Delete thread" }),
    ).toBeTruthy();
    expect(mounted.deletes).toEqual([]);
  });

  it("stops before the thread and shows the new worker when one arrives during deletion", async () => {
    const { mounted, confirm } = await openThreadDelete();
    const release = mounted.hold(WORKER_ID);
    fireEvent.click(
      within(confirm).getByRole("button", { name: "Delete both" }),
    );
    await waitFor(() => expect(mounted.deletes).toEqual([WORKER_ID]));
    const late = newChat(THREAD_ID);
    act(() => seedTask(mounted.store, [...ownFamily, late], []));
    release();
    expect((await within(confirm).findByRole("alert")).textContent).toContain(
      "Deleted 1 of 2 agents; stopped at “Changelog thread”",
    );
    expect(mounted.deletes).toEqual([WORKER_ID]);
    act(() =>
      seedTask(
        mounted.store,
        [...ownFamily.filter((chat) => chat.id !== WORKER_ID), late],
        [],
      ),
    );
    expect(within(confirm).getByText(/the worker "New helper"/)).toBeTruthy();
    expect(within(confirm).queryByRole("checkbox")).toBeNull();
  });
});

describe("a bot's Delete bot", () => {
  const ownFamily = botFamily({ bot: {}, thread: {} });

  it("names what goes with the bot, deletes the worker, the thread and then the bot, and closes the confirm", async () => {
    const mounted = mountScenario(scenarioOf(ownFamily, {}));

    const confirm = await openDeleteConfirm();

    expect(within(confirm).getByText("Deleted with it")).toBeTruthy();
    expect(
      within(confirm).getByText("Chat history, 1 thread, 1 worker"),
    ).toBeTruthy();
    fireEvent.click(within(confirm).getByRole("button", { name: "Delete" }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(mounted.deletes).toEqual([WORKER_ID, THREAD_ID, BOT_ID]);
  });

  it("says a destroyed sandbox leaves nothing to remove there, and still deletes", async () => {
    taskHosts.view = {
      kind: "hosts",
      hosts: [
        {
          hostId: HOST_ID,
          label: "build-box",
          principal: { kind: "user", id: OWNER_ID },
          reach: "same_principal",
          sandboxEnd: {
            state: "destroyed",
            destroyedAt: 1,
            cause: "verb",
            actor: "you",
            idleMinutes: null,
          },
        },
      ],
    };
    const mounted = mountScenario(scenarioOf([botChat({})], {}));

    const confirm = await openDeleteConfirm();

    expect(confirm.textContent).toContain(
      "Its sandbox is already destroyed, so nothing is left to remove there. This can't be undone.",
    );
    fireEvent.click(within(confirm).getByRole("button", { name: "Delete" }));
    await waitFor(() => {
      expect(mounted.deletes).toEqual([BOT_ID]);
    });
  });

  it("stops at a refused thread: the bot is not requested, the confirm stays open and says how far it got", async () => {
    const mounted = mountScenario(
      scenarioOf(ownFamily, { refusedDeletes: [THREAD_ID] }),
    );

    const confirm = await openDeleteConfirm();
    fireEvent.click(within(confirm).getByRole("button", { name: "Delete" }));

    expect((await within(confirm).findByRole("alert")).textContent).toBe(
      "Deleted 1 of 3 agents; stopped at “Changelog thread”: Deletion was refused.",
    );
    expect(mounted.deletes).toEqual([WORKER_ID, THREAD_ID]);
    expect(
      screen.queryByRole("dialog", { name: "Delete Release helper?" }),
    ).not.toBeNull();
  });

  it("is blocked while a chat under the bot is working", async () => {
    mountScenario(scenarioOf(ownFamily, {}));
    act(() => {
      __setAgentActivityStateForTests(
        { [TASK_ID]: { working: [WORKER_ID], turn: [] } },
        "local",
        null,
      );
    });

    const confirm = await openDeleteConfirm();

    expect(
      within(confirm).getByText("“Notes worker” is working. Stop it first."),
    ).toBeTruthy();
    expect(
      within(confirm)
        .getByRole("button", { name: "Delete" })
        .hasAttribute("disabled"),
    ).toBe(true);
  });

  it("is blocked while a thread is still moving", async () => {
    mountScenario(
      scenarioOf(botFamily({ bot: {}, thread: { pendingMove: true } }), {}),
    );

    const confirm = await openDeleteConfirm();

    expect(
      within(confirm).getByText("“Changelog thread” is still moving."),
    ).toBeTruthy();
  });

  it("is blocked while a chat is on a computer that cannot take the delete, when Traycer cloud serves", async () => {
    mountScenario(scenarioOf(ownFamily, {}));
    act(() => {
      mountTestSelectionAuthority({
        hosts: [
          {
            hostId: HOST_ID,
            kind: "remote",
            teamOwned: false,
            route: "relay-refused",
          },
        ],
      });
    });

    expect(useSelectionAuthorityStore.getState().servingPeer).toEqual({
      kind: "pool",
    });
    expect(useSelectionAuthorityStore.getState().leases).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ hostId: HOST_ID, status: "connecting" }),
      ]),
    );
    expect(useSelectionAuthorityStore.getState().returnWatchHostIds).toContain(
      HOST_ID,
    );

    const confirm = await openDeleteConfirm();

    expect(
      within(confirm).getByText(
        "“Notes worker” is on a computer that isn't available. Wait for it to connect.",
      ),
    ).toBeTruthy();
  });

  it.each([
    {
      why: "a thread under the bot is someone else's",
      chats: botFamily({ bot: {}, thread: NOT_THEIRS }),
      notInTree: [] as string[],
      reason: "Someone else has a chat under this bot.",
    },
    {
      why: "the bot has no row in the task's tree yet",
      chats: ownFamily,
      notInTree: [BOT_ID],
      reason: "It is still loading.",
    },
    {
      why: "another bot is directly under it",
      chats: [...ownFamily, nestedBot(BOT_ID)],
      notInTree: [] as string[],
      reason: "Another bot is under this one.",
    },
    {
      why: "another bot is under its worker",
      chats: [...ownFamily, nestedBot(WORKER_ID)],
      notInTree: [] as string[],
      reason: "Another bot is under this one.",
    },
  ])("is off, with the confirm saying why, when $why", async (row) => {
    const mounted = mountScenario(
      scenarioOf(row.chats, { notInTree: row.notInTree }),
    );

    const confirm = await openDeleteConfirm();

    expectDeleteOff(confirm, row.reason);
    expect(mounted.deletes).toEqual([]);
  });

  it("deletes the task's only bot", async () => {
    const mounted = mountScenario(scenarioOf([botChat({})], {}));
    const confirm = await openDeleteConfirm();

    expect(
      within(confirm)
        .getByRole("button", { name: "Delete" })
        .hasAttribute("disabled"),
    ).toBe(false);
    fireEvent.click(within(confirm).getByRole("button", { name: "Delete" }));

    await waitForElementToBeRemoved(confirm);
    expect(mounted.deletes).toEqual([BOT_ID]);
  });

  it("releases an archived bot when its task session ends before the archive arrives", async () => {
    const first = mountScenario(scenarioOf([botChat({})], {}));
    const releaseFirstArchive = first.holdArchive(BOT_ID);
    openConfirm("archive", BOT_ID, null);
    const firstConfirm = await screen.findByRole("dialog", {
      name: "Archive Release helper?",
    });
    const firstArchiveRequested = first.whenArchiveRequested(BOT_ID);
    fireEvent.click(
      within(firstConfirm).getByRole("button", { name: "Archive" }),
    );
    await firstArchiveRequested;
    releaseFirstArchive();
    await waitForElementToBeRemoved(firstConfirm);

    expect(useBotLeavingStore.getState().leaving).toEqual({
      [`${TASK_ID}\u0000${BOT_ID}`]: "archive",
    });
    first.endSession();
    expect(useBotLeavingStore.getState().leaving).toEqual({});

    cleanup();
    closeBotSettings();
    const reopened = mountScenario(scenarioOf([botChat({})], {}));
    const deleteConfirm = await openDeleteConfirm();
    expect(
      within(deleteConfirm)
        .getByRole("button", { name: "Delete" })
        .hasAttribute("disabled"),
    ).toBe(false);

    openConfirm("archive", BOT_ID, null);
    const secondConfirm = await screen.findByRole("dialog", {
      name: "Archive Release helper?",
    });
    const secondArchiveRequested = reopened.whenArchiveRequested(BOT_ID);
    fireEvent.click(
      within(secondConfirm).getByRole("button", { name: "Archive" }),
    );
    await secondArchiveRequested;
    await waitForElementToBeRemoved(secondConfirm);
    expect(reopened.archives).toEqual([BOT_ID]);
  });

  it.each([
    {
      what: "the thread is moved under another bot",
      change: (chats: ReadonlyArray<ChatProjection>) =>
        chats.map((chat) =>
          chat.id === THREAD_ID ? { ...chat, parentId: SIBLING_ID } : chat,
        ),
      reason: "One of its threads is under another chat.",
    },
    {
      what: "the thread is removed",
      change: (chats: ReadonlyArray<ChatProjection>) =>
        chats.filter((chat) => chat.id !== THREAD_ID),
      reason: "Its threads or workers changed. Review them and try again.",
    },
    {
      what: "the thread stops being the viewer's",
      change: (chats: ReadonlyArray<ChatProjection>) =>
        chats.map((chat) =>
          chat.id === THREAD_ID ? { ...chat, ...NOT_THEIRS } : chat,
        ),
      reason: "Someone else has a chat under this bot.",
    },
  ])(
    "stops before the next request when $what while the worker's delete is in flight",
    async ({ change, reason }) => {
      const mounted = mountScenario(scenarioOf(ownFamily, {}));
      const { confirm, release } = await pressDeleteHolding(mounted, WORKER_ID);

      act(() => {
        seedTask(mounted.store, change(ownFamily), []);
      });
      release();

      expect((await within(confirm).findByRole("alert")).textContent).toBe(
        `Deleted 1 of 3 agents; stopped at “Changelog thread”: ${reason}`,
      );
      expect(mounted.deletes).toEqual([WORKER_ID]);
    },
  );

  it("is off while a delete of the bot runs, even in a reopened confirm, and each chat is requested once", async () => {
    const mounted = mountScenario(scenarioOf(ownFamily, {}));
    const { release } = await pressDeleteHolding(mounted, WORKER_ID);

    act(() => {
      closeBotSettings();
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    const reopened = await openDeleteConfirm();

    expectDeleteOff(reopened, "It is being deleted.");
    release();

    await waitFor(() => {
      expect(mounted.deletes).toEqual([WORKER_ID, THREAD_ID, BOT_ID]);
    });
  });
  describe("while a chat under the bot is still being created", () => {
    const pair = [
      botChat({}),
      botChat({ id: SIBLING_ID, title: "Docs helper" }),
    ];

    it("is off until its record lands, and then because it is a bot under this one", async () => {
      const mounted = mountScenario(scenarioOf([...pair, newChat(BOT_ID)], {}));
      act(() => {
        mounted.store.setState((state) =>
          pendingCreation(state, [NEW_CHAT_ID]),
        );
      });
      const confirm = await openDeleteConfirm();

      expectDeleteOff(confirm, "“New helper” is still being created.");

      act(() => {
        seedTask(
          mounted.store,
          [...pair, { ...newChat(BOT_ID), chatKind: "bot" }],
          [],
        );
        mounted.store.setState((state) => pendingCreation(state, []));
      });

      expectDeleteOff(confirm, "Another bot is under this one.");
      expect(mounted.deletes).toEqual([]);
    });

    it("stops the delete before the next request when one starts under the thread", async () => {
      const mounted = mountScenario(scenarioOf(ownFamily, {}));
      const { confirm, release } = await pressDeleteHolding(mounted, WORKER_ID);

      act(() => {
        seedTask(mounted.store, [...ownFamily, newChat(THREAD_ID)], []);
        mounted.store.setState((state) =>
          pendingCreation(state, [NEW_CHAT_ID]),
        );
      });
      release();

      expect((await within(confirm).findByRole("alert")).textContent).toBe(
        "Deleted 1 of 3 agents; stopped at “Changelog thread”: “New helper” is still being created.",
      );
      expect(mounted.deletes).toEqual([WORKER_ID]);
    });
  });

  describe("when a bot is already leaving", () => {
    const pair = [
      botChat({}),
      botChat({ id: SIBLING_ID, title: "Docs helper" }),
    ];

    it("refuses an Archive confirmation when that same bot starts deleting", async () => {
      const mounted = mountScenario(scenarioOf(pair, {}));
      openConfirm("archive", SIBLING_ID, null);
      const confirm = await screen.findByRole("dialog", {
        name: "Archive Docs helper?",
      });

      // Before the form redraws: the press itself has to ask again.
      act(() => {
        beginBotLeaving(TASK_ID, SIBLING_ID, "delete");
        fireEvent.click(
          within(confirm).getByRole("button", { name: "Archive" }),
        );
      });

      expect(
        await screen.findByText(
          "Docs helper is already being deleted or archived.",
        ),
      ).toBeTruthy();
      expect(mounted.archives).toEqual([]);
      endBotLeaving(TASK_ID, SIBLING_ID);
      fireEvent.click(within(confirm).getByRole("button", { name: "Archive" }));
      await waitForElementToBeRemoved(confirm);
      expect(mounted.archives).toEqual([SIBLING_ID]);
    });

    it("allows an independent bot to archive", async () => {
      const mounted = mountScenario(scenarioOf(pair, {}));
      openConfirm("archive", SIBLING_ID, null);
      const confirm = await screen.findByRole("dialog", {
        name: "Archive Docs helper?",
      });

      fireEvent.click(within(confirm).getByRole("button", { name: "Archive" }));

      await waitFor(() => {
        expect(mounted.archives).toEqual([SIBLING_ID]);
      });
    });
  });

  describe("while a bot is being archived", () => {
    const pair = [
      botChat({}),
      botChat({ id: SIBLING_ID, title: "Docs helper" }),
    ];

    /** Presses Archive in the Docs helper's confirm. */
    async function archiveDocsHelper(): Promise<HTMLElement> {
      openConfirm("archive", SIBLING_ID, null);
      const confirm = await screen.findByRole("dialog", {
        name: "Archive Docs helper?",
      });
      fireEvent.click(within(confirm).getByRole("button", { name: "Archive" }));
      return confirm;
    }

    const projectArchived = (mounted: Mounted): void => {
      act(() => {
        seedTask(mounted.store, [pair[0], { ...pair[1], archivedAt: 1 }], []);
      });
    };

    async function expectOtherBotAvailable(): Promise<void> {
      const deletion = await openDeleteConfirm();
      expect(
        within(deletion)
          .getByRole("button", { name: "Delete" })
          .hasAttribute("disabled"),
      ).toBe(false);
      openConfirm("archive", BOT_ID, null);
      const archive = await screen.findByRole("dialog", {
        name: "Archive Release helper?",
      });
      expect(
        within(archive)
          .getByRole("button", { name: "Archive" })
          .hasAttribute("disabled"),
      ).toBe(false);
    }

    it("keeps another bot available while this bot is being archived", async () => {
      const mounted = mountScenario(scenarioOf(pair, {}));
      const release = mounted.holdArchive(SIBLING_ID);
      await archiveDocsHelper();
      await waitFor(() => {
        expect(mounted.archives).toEqual([SIBLING_ID]);
      });

      await expectOtherBotAvailable();

      release();
      projectArchived(mounted);

      await waitFor(() => {
        expect(useBotLeavingStore.getState().leaving).toEqual({});
      });
      await expectOtherBotAvailable();
    });

    it("keeps the archived bot recorded as leaving until the task shows it archived", async () => {
      const mounted = mountScenario(scenarioOf(pair, {}));
      const release = mounted.holdArchive(SIBLING_ID);
      await archiveDocsHelper();
      await waitFor(() => {
        expect(mounted.archives).toEqual([SIBLING_ID]);
      });

      release();
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });
      expect(useBotLeavingStore.getState().leaving).toEqual({
        [`${TASK_ID}\u0000${SIBLING_ID}`]: "archive",
      });
      await expectOtherBotAvailable();

      projectArchived(mounted);

      await waitFor(() => {
        expect(useBotLeavingStore.getState().leaving).toEqual({});
      });
    });

    it("releases the same bot after the host fails its archive", async () => {
      const failedArchives = [SIBLING_ID];
      const mounted = mountScenario(scenarioOf(pair, { failedArchives }));
      const release = mounted.holdArchive(SIBLING_ID);
      const confirm = await archiveDocsHelper();
      await waitFor(() => {
        expect(mounted.archives).toEqual([SIBLING_ID]);
      });
      expect(Object.keys(useBotLeavingStore.getState().leaving)).toHaveLength(
        1,
      );

      release();

      expect((await within(confirm).findByRole("alert")).textContent).toBe(
        "Couldn't archive Docs helper. Docs helper stays. Try again.",
      );
      expect(useBotLeavingStore.getState().leaving).toEqual({});
      failedArchives.length = 0;
      openConfirm("archive", SIBLING_ID, null);
      const retryConfirm = await screen.findByRole("dialog", {
        name: "Archive Docs helper?",
      });
      fireEvent.click(
        within(retryConfirm).getByRole("button", { name: "Archive" }),
      );
      await waitForElementToBeRemoved(retryConfirm);
      expect(mounted.archives).toEqual([SIBLING_ID, SIBLING_ID]);
    });

    it("refuses an Archive when another bot came to sit under the bot after the confirm opened, and stops and archives nothing", async () => {
      const mounted = mountScenario(scenarioOf(pair, {}));
      openConfirm("archive", BOT_ID, null);
      const confirm = await screen.findByRole("dialog", {
        name: "Archive Release helper?",
      });

      act(() => {
        seedTask(mounted.store, [...pair, nestedBot(BOT_ID)], []);
      });
      fireEvent.click(within(confirm).getByRole("button", { name: "Archive" }));

      expect((await within(confirm).findByRole("alert")).textContent).toBe(
        "Another bot is under this one. Release helper stays.",
      );
      expect(mounted.requested).toEqual([]);
      act(() => seedTask(mounted.store, pair, []));
      fireEvent.click(within(confirm).getByRole("button", { name: "Archive" }));
      await waitForElementToBeRemoved(confirm);
      expect(mounted.archives).toEqual([BOT_ID]);
    });

    it("keeps a bot deleted under a thread recorded as leaving when the run stops at the thread, until the task drops it", async () => {
      // A bot filed under a thread of the surviving bot. The thread's nested
      // delete takes the bot first.
      const other = botChat({ id: SIBLING_ID, title: "Docs helper" });
      const thread = chatProjection(THREAD_ID, {
        title: "Changelog thread",
        hostId: HOST_ID,
        userId: OWNER_ID,
        chatKind: "thread",
        parentId: SIBLING_ID,
        threadOf: SIBLING_ID,
      });
      const botUnderThread = botChat({ parentId: THREAD_ID });
      const mounted = mountScenario(
        scenarioOf([other, thread, botUnderThread], {
          refusedDeletes: [THREAD_ID],
          alongside: (
            <AgentDeleteConfirmDialog
              nodeId={THREAD_ID}
              open
              onOpenChange={() => undefined}
              title='Delete agent "Changelog thread"?'
              actionLabel="Delete"
              isPending={false}
              blockedReason={null}
              onConfirm={() => undefined}
            />
          ),
        }),
      );
      act(() => {
        closeBotSettings();
      });
      const confirm = await screen.findByRole("dialog", {
        name: 'Delete agent "Changelog thread"?',
      });
      fireEvent.click(
        within(confirm).getByRole("checkbox", {
          name: "Also delete all 1 nested agent",
        }),
      );
      fireEvent.click(
        within(confirm).getByRole("button", { name: "Delete both" }),
      );

      // The bot's delete went through; the thread's was refused.
      expect(
        await within(confirm).findByText(
          /stopped at “Changelog thread”: Deletion was refused\./,
        ),
      ).toBeTruthy();
      expect(mounted.deletes).toEqual([BOT_ID, THREAD_ID]);
      const leavingKey = `${TASK_ID}\u0000${BOT_ID}`;
      expect(useBotLeavingStore.getState().leaving).toEqual({
        [leavingKey]: "delete",
      });

      expectDeleteOff(await openDeleteConfirm(), "It is being deleted.");
      expect(mounted.deletes).toEqual([BOT_ID, THREAD_ID]);
      expect(mounted.archives).toEqual([]);

      act(() => {
        seedTask(mounted.store, [other, thread], []);
      });

      expect(useBotLeavingStore.getState().leaving).toEqual({});
    });

    it("says the bot is being archived when its delete confirm is opened", async () => {
      const mounted = mountScenario(scenarioOf(pair, {}));
      mounted.holdArchive(SIBLING_ID);
      await archiveDocsHelper();
      await waitFor(() => {
        expect(mounted.archives).toEqual([SIBLING_ID]);
      });

      openConfirm("delete", SIBLING_ID, null);
      const confirm = await screen.findByRole("dialog", {
        name: "Delete Docs helper?",
      });

      expectDeleteOff(confirm, "It is being archived.");
    });
  });
});

describe("a press on Archive or Delete bot with no window", () => {
  const ownFamily = botFamily({ bot: {}, thread: {} });
  const THIRD_ID = "bot-settings-third";
  const UNREAD = "Couldn't check its triggers.";
  const listed: BotConnectorSettingsResult = {
    kind: "ok",
    answer: {
      op: "in-use.list",
      items: [
        {
          botChatId: BOT_ID,
          provider: "webhook",
          bindingId: "rule-1",
          name: "Alerts",
          kind: "trigger",
        },
      ],
    },
  };

  const removalsOf = (mounted: Mounted) =>
    mounted.connectorRequests.filter(
      (request) => request.op === "in-use.remove",
    );

  /** As `openConfirm`, with nothing closed first: a press beside what is up. */
  function press(view: BotLeaveWindow, botId: string): void {
    act(() => {
      openBotConfirm({
        taskId: TASK_ID,
        botChatId: botId,
        view,
        opener: null,
        releaseAnchor: null,
      });
    });
  }

  async function mountClosed(rest: Partial<Scenario>): Promise<Mounted> {
    const mounted = mountScenario(scenarioOf(ownFamily, rest));
    act(() => closeBotSettings());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    return mounted;
  }

  it("archives each of two bots once, and lets another bot's settings open meanwhile", async () => {
    signIn(OWNER_ID);
    setBotConfirmSkipped(OWNER_ID, "archive", true);
    const answer: { release: () => void } = { release: () => undefined };
    const held = new Promise<void>((resolve) => {
      answer.release = resolve;
    });
    const mounted = mountScenario(
      scenarioOf(
        [...ownFamily, botChat({ id: THIRD_ID, title: "Ops helper" })],
        { inUseRead: () => held.then(() => listed) },
      ),
    );
    act(() => closeBotSettings());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    press("archive", BOT_ID);
    press("archive", BOT_ID);
    press("archive", SIBLING_ID);
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => openBotSettings(TASK_ID, THIRD_ID, null, null));
    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(mounted.archives).toEqual([]);

    await act(() => {
      answer.release();
      return Promise.resolve();
    });
    await waitFor(() => {
      expect(useUnaskedBotLeaveStore.getState().leaves).toEqual([]);
    });
    expect([...mounted.archives].sort()).toEqual(
      [BOT_ID, SIBLING_ID, THREAD_ID, WORKER_ID].sort(),
    );
    expect(removalsOf(mounted)).toHaveLength(2);
    expect(useBotSettingsDialogStore.getState().target?.botChatId).toBe(
      THIRD_ID,
    );
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it.each([
    {
      name: "never answers",
      signedIn: true,
      reads: 1,
    },
    { name: "never starts", signedIn: false, reads: 0 },
  ])(
    "archives after ten seconds where the read $name, and removes nothing",
    async ({ signedIn, reads }) => {
      if (signedIn) signIn(OWNER_ID);
      setBotConfirmSkipped(OWNER_ID, "archive", true);
      const mounted = await mountClosed({
        inUseRead: () => new Promise<never>(() => undefined),
      });
      vi.useFakeTimers();
      onTestFinished(() => {
        vi.useRealTimers();
      });

      press("archive", BOT_ID);
      await act(() => vi.advanceTimersByTimeAsync(9_900));
      expect(mounted.archives).toEqual([]);
      await act(() => vi.advanceTimersByTimeAsync(200));
      vi.useRealTimers();

      await waitFor(() => {
        expect(mounted.archives).toEqual([WORKER_ID, THREAD_ID, BOT_ID]);
      });
      await waitFor(() => {
        expect(toast.error).toHaveBeenCalledWith(UNREAD);
      });
      expect(
        mounted.connectorRequests.filter(({ op }) => op === "in-use.list"),
      ).toHaveLength(reads);
      expect(removalsOf(mounted)).toEqual([]);
    },
  );

  it("keeps a press while its task still loads, and ends it once the bot isn't there", async () => {
    signIn(OWNER_ID);
    setBotConfirmSkipped(OWNER_ID, "archive", true);
    const mounted = await mountClosed({
      inUseRead: () => Promise.resolve(listed),
    });
    const { chats } = mounted.store.getState();
    const leaves = () => useUnaskedBotLeaveStore.getState().leaves;
    const load = (part: Partial<OpenEpicState>) => {
      act(() => mounted.store.setState(part));
    };
    load({
      chats: { ...chats, byId: {}, allIds: [] },
      chatRecordListAuthoritative: false,
      snapshotLoaded: false,
      permissionRole: null,
      confirmedPermissionRole: null,
    });

    press("archive", BOT_ID);
    expect(leaves()).toHaveLength(1);
    load({ chats, chatRecordListAuthoritative: true });
    expect(leaves()).toHaveLength(1);
    expect(mounted.archives).toEqual([]);
    load({ permissionRole: "owner", snapshotLoaded: true });
    await waitFor(() => {
      expect(mounted.archives).toEqual([WORKER_ID, THREAD_ID, BOT_ID]);
    });
    await waitFor(() => expect(leaves()).toEqual([]));

    load({ chats: { ...chats, byId: {}, allIds: [] } });
    press("archive", SIBLING_ID);
    expect(leaves()).toEqual([]);
  });

  it.each([
    { skipped: "archive" as const, asked: "delete" as const, name: "Delete" },
    { skipped: "delete" as const, asked: "archive" as const, name: "Archive" },
  ])(
    "still asks before $asked for a person who skips only the $skipped window",
    async ({ skipped, asked, name }) => {
      signIn(OWNER_ID);
      setBotConfirmSkipped(OWNER_ID, skipped, true);
      const mounted = await mountClosed({
        inUseRead: () => Promise.resolve(listed),
      });

      press(asked, BOT_ID);
      expect(
        await screen.findByRole("dialog", { name: `${name} Release helper?` }),
      ).toBeTruthy();
      expect(mounted.archives).toEqual([]);
      expect(mounted.deletes).toEqual([]);

      act(() => closeBotSettings());
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      press(skipped, BOT_ID);
      expect(screen.queryByRole("dialog")).toBeNull();
      await waitFor(() => {
        expect(
          skipped === "archive" ? mounted.archives : mounted.deletes,
        ).toEqual([WORKER_ID, THREAD_ID, BOT_ID]);
      });
    },
  );

  it.each(["archive" as const, "delete" as const])(
    "asks before %s again once the person's switch is back on",
    async (view) => {
      signIn(OWNER_ID);
      setBotConfirmSkipped(OWNER_ID, view, true);
      setBotConfirmSkipped(OWNER_ID, view, false);
      const mounted = await mountClosed({});
      press(view, BOT_ID);
      expect(await screen.findByRole("dialog")).toBeTruthy();
      expect(mounted.archives).toEqual([]);
      expect(mounted.deletes).toEqual([]);
    },
  );

  it.each(["archive" as const, "delete" as const])(
    "asks before %s where only the old choice for both windows is stored",
    async (view) => {
      localStorage.setItem(
        persistKey(STORE_KEYS.botRulesListHidden),
        JSON.stringify({
          state: { seen: { [`${OWNER_ID}\u0000archive-and-delete`]: 1 } },
          version: CURRENT_PERSIST_VERSION,
        }),
      );
      await useBotRulesListStore.persist.rehydrate();
      await mountClosed({});
      press(view, BOT_ID);
      expect(await screen.findByRole("dialog")).toBeTruthy();
      expect(useUnaskedBotLeaveStore.getState().leaves).toEqual([]);
    },
  );
});
