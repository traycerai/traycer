import { userEvent } from "@testing-library/user-event";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  ArchivedChatGroup,
  ArchivedChatPagesRequest,
} from "@traycer/protocol/host/epic/archived-chat-pages";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import { BotListStatusContext } from "../task-rail-context";
import { teammateTaskBots } from "../teammate-task-chats";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  archived,
  bot,
  botsListState,
  cleanupBotsListAfterEach,
  EPIC_ID,
  HOST,
  mountBotsList,
  OWNER,
  resetBotsListBeforeEach,
  setShowArchived,
  TEAMMATE,
  thread,
  worker,
} from "./task-panel-bots-list-test-fixture";

const mocks = vi.hoisted(() => ({
  archiveReads: [] as ArchivedChatPagesRequest[],
  capable: true,
  held: [] as ReadonlySet<string>[],
  botIds: ["removed"],
  threadIds: ["older"],
  removedThreadIds: [] as string[],
  otherThreadIds: [] as string[],
  directThreadWorkerIds: [] as string[],
  threadPages: new Map<number, string[]>(),
  pendingThreadOffsets: new Set<number>(),
  rename: vi.fn<(input: unknown) => Promise<void>>(),
  deleteChat: vi.fn<(input: unknown) => Promise<{ deleted: boolean }>>(),
  countFails: false,
  windowFails: false,
  failedOffset: null as number | null,
  refetch: vi.fn(),
}));

vi.mock("@/hooks/epic/use-epic-chat-mutations", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/epic/use-epic-chat-mutations")
    >();
  const { useMutation } = await import("@tanstack/react-query");
  return {
    ...actual,
    useEpicRenameChat: () =>
      useMutation({ mutationFn: (input: unknown) => mocks.rename(input) }),
    useEpicDeleteChat: () =>
      useMutation({ mutationFn: (input: unknown) => mocks.deleteChat(input) }),
  };
});

vi.mock("@/hooks/chats/use-chat-lookups", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@/hooks/chats/use-chat-lookups")>();
  return {
    ...original,
    useHoldChats: (ids: ReadonlySet<string>) => {
      mocks.held.push(ids);
      original.useHoldChats(ids);
    },
  };
});

vi.mock(
  "@/hooks/host/use-host-negotiated-method-version",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/host/use-host-negotiated-method-version")
      >();
    return {
      ...actual,
      useHostNegotiatedMethodVersion: (
        ...args: Parameters<typeof actual.useHostNegotiatedMethodVersion>
      ) =>
        args[1] === "epic.listArchivedChatRecords"
          ? mocks.capable && { major: 1, minor: 0 }
          : actual.useHostNegotiatedMethodVersion(...args),
    };
  },
);

vi.mock("@/hooks/host/use-host-query", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/host/use-host-query")>();
  return {
    ...actual,
    useHostQuery: (...args: Parameters<typeof actual.useHostQuery>) => {
      if (args[0].method !== "epic.listArchivedChatRecords")
        return actual.useHostQuery(...args);
      const request = args[0].params as ArchivedChatPagesRequest;
      mocks.archiveReads.push(request);
      if (request.kind === "counts") {
        return {
          data: {
            kind: "counts",
            counts: request.groups.map((group) =>
              mocks.countFails
                ? { kind: "incomplete", group }
                : {
                    kind: "count",
                    group,
                    count: countOfGroup(group),
                  },
            ),
          },
          isError: false,
          refetch: mocks.refetch,
        };
      }
      const { group } = request;
      const ids = idsForGroup(group);
      const offset =
        request.position.kind === "offset" ? request.position.offset : 0;
      if (group.kind === "threads" && mocks.pendingThreadOffsets.has(offset))
        return { data: undefined, isError: false, refetch: mocks.refetch };
      const page =
        (group.kind === "threads" && group.parent.chatId === "root"
          ? mocks.threadPages.get(offset)
          : undefined) ?? ids.slice(offset, offset + request.limit);
      const kind = { bots: "bot", threads: "thread", workers: "worker" }[
        group.kind
      ];
      return {
        data:
          mocks.windowFails || mocks.failedOffset === offset
            ? { kind: "incomplete", group }
            : {
                kind: "window",
                group,
                rows: page.map((chatId) => ({
                  chatId,
                  ownerUserId: OWNER,
                  originHostId: HOST,
                  kind,
                  title: "Older chat",
                  createdAt: 1,
                  updatedAt: 2,
                  archivedAt: 5,
                })),
                next: offset + page.length < ids.length ? "next-page" : null,
              },
        isError: false,
        refetch: mocks.refetch,
      };
    },
  };
});

function idsForGroup(group: ArchivedChatGroup): string[] {
  if (group.kind === "bots") return mocks.botIds;
  if (group.kind === "threads" && group.parent.chatId === "removed")
    return mocks.removedThreadIds;
  if (group.kind === "threads" && group.parent.chatId === "other")
    return mocks.otherThreadIds;
  if (group.kind === "workers" && group.parent.chatId === "thread-root")
    return mocks.directThreadWorkerIds;
  if (group.parent.chatId !== "root") return [];
  return group.kind === "threads" ? mocks.threadIds : ["restored"];
}

function countOfGroup(group: ArchivedChatGroup): number {
  return idsForGroup(group).length;
}

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (await import("./task-panel-virtual-layout")).mockReactVirtual(
    importOriginal,
  ),
);

beforeEach(() => {
  resetBotsListBeforeEach();
  mocks.capable = true;
  mocks.archiveReads.length = 0;
  mocks.held.length = 0;
  mocks.botIds = ["removed"];
  mocks.threadIds = ["older"];
  mocks.removedThreadIds = [];
  mocks.otherThreadIds = [];
  mocks.directThreadWorkerIds = [];
  mocks.threadPages.clear();
  mocks.pendingThreadOffsets.clear();
  mocks.failedOffset = null;
  mocks.rename.mockReset().mockResolvedValue(undefined);
  mocks.deleteChat.mockReset().mockResolvedValue({ deleted: true });
  mocks.countFails = false;
  mocks.windowFails = false;
  mocks.refetch.mockClear();
});

afterEach(cleanupBotsListAfterEach);

describe("archived threads from the addressed sidebar reader", () => {
  it("uses counts while closed and shows the window copy once even with a whole list", async () => {
    mountBotsList([bot("root", 1), archived(thread("older", "root", 2))]);
    setShowArchived(true);
    const panel = within(screen.getByTestId("task-panel-bots"));
    const disclosure = await panel.findByRole("button", {
      name: "1 archived thread",
    });
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");
    expect(panel.queryByTestId("task-panel-archived-thread-row")).toBeNull();
    expect(
      mocks.archiveReads.every((request) => request.kind === "counts"),
    ).toBe(true);
    fireEvent.click(disclosure);
    expect(
      await panel.findAllByTestId("task-panel-archived-thread-row"),
    ).toHaveLength(1);
    expect(mocks.held.some((ids) => ids.has("older"))).toBe(true);
    expect(mocks.archiveReads).toContainEqual(
      expect.objectContaining({
        kind: "window",
        group: {
          kind: "threads",
          parent: { chatId: "root", ownerUserId: OWNER, originHostId: HOST },
        },
        position: { kind: "offset", offset: 0 },
      }),
    );
  });

  it("closes a row menu when a refresh gives its measured slot to another chat", async () => {
    const { view, panelTree } = mountBotsList([
      bot("root", 1),
      archived(bot("removed", 2)),
      archived(bot("other", 3)),
    ]);
    setShowArchived(true);
    const panel = within(screen.getByTestId("task-panel-bots"));
    fireEvent.click(
      await panel.findByRole("button", { name: /^Archived\s*1$/i }),
    );
    await userEvent
      .setup()
      .click(await panel.findByTestId("epic-sidebar-more-removed"));
    expect(
      await screen.findByRole("menuitem", { name: "Unarchive" }),
    ).toBeTruthy();

    mocks.botIds = ["other"];
    view.rerender(panelTree("visible"));
    await waitFor(() => {
      const row = panel.getByTestId("task-panel-archived-bot-row");
      expect(row.getAttribute("data-chat-id")).toBe("other");
      expect(screen.queryByRole("menu")).toBeNull();
    });
  });

  async function openArchivedThreadActions(
    action: "Rename" | "Delete",
    ids: string[],
  ) {
    mocks.threadIds = ids;
    const mounted = mountBotsList([
      bot("root", 1),
      ...[...new Set([...ids, "newer"])].map((id, index) =>
        archived(thread(id, "root", index + 2)),
      ),
    ]);
    setShowArchived(true);
    const panel = within(screen.getByTestId("task-panel-bots"));
    fireEvent.click(
      await panel.findByRole("button", {
        name: `${ids.length} archived threads`,
      }),
    );
    const user = userEvent.setup();
    await user.click(await panel.findByTestId("epic-sidebar-more-older"));
    await user.click(await screen.findByRole("menuitem", { name: action }));
    return { ...mounted, user, panel };
  }

  it("keeps a rename draft with its chat across an archive reorder", async () => {
    const { view, panelTree, user } = await openArchivedThreadActions(
      "Rename",
      ["older", "newer"],
    );
    const input = await screen.findByTestId(
      "task-panel-thread-rename-input-older",
    );
    await user.clear(input);
    await user.type(input, "Renamed older chat");

    mocks.threadIds = ["newer", "older"];
    view.rerender(panelTree("visible"));
    expect(archiveRowOrder()).toEqual(["older", "newer"]);
    expect(screen.getByTestId("task-panel-thread-rename-input-older")).toBe(
      input,
    );
    await user.type(input, "{Enter}");
    await waitFor(() =>
      expect(mocks.rename).toHaveBeenCalledExactlyOnceWith({
        epicId: EPIC_ID,
        chatId: "older",
        hostId: HOST,
        title: "Renamed older chat",
      }),
    );
    expect(
      screen
        .getAllByTestId("task-panel-archived-thread-row")[0]
        .getAttribute("data-chat-id"),
    ).toBe("newer");
  });

  it("keeps an archived thread's rename draft when a teammate bot has the same chat ID", async () => {
    const { view, panelTree, user, panel } = await openArchivedThreadActions(
      "Rename",
      ["older", "newer"],
    );
    const input = await screen.findByTestId<HTMLInputElement>(
      "task-panel-thread-rename-input-older",
    );
    await user.clear(input);
    await user.type(input, "My archived thread draft");

    botsListState.teammates = teammateTaskBots(
      [{ ...TEAMMATE, identity: { ...TEAMMATE.identity, chatId: "older" } }],
      new Set(),
    );
    view.rerender(panelTree("visible"));

    const teammate = await panel.findByTestId("task-panel-teammate-bot-row");
    expect(within(teammate).getByText("Teammate bot")).toBeTruthy();
    expect(archiveRowOrder()).toEqual(["older", "newer"]);
    expect(panel.getByTestId("task-panel-thread-rename-input-older")).toBe(
      input,
    );
    expect(input.value).toBe("My archived thread draft");
    expect(mocks.rename).not.toHaveBeenCalled();
  });

  function archiveRowOrder() {
    return Array.from(
      screen
        .getByTestId("task-panel-bots")
        .querySelectorAll("[data-archive-chat]"),
      (row) => row.getAttribute("data-archive-chat"),
    );
  }

  it("keeps a delete confirmation with the same chat across an archive reorder", async () => {
    const { view, panelTree, user, panel } = await openArchivedThreadActions(
      "Delete",
      ["older", "newer"],
    );
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByText(/Thread older/)).toBeTruthy();

    mocks.threadIds = ["newer", "older"];
    view.rerender(panelTree("visible"));
    expect(
      panel
        .getAllByTestId("task-panel-archived-thread-row")[0]
        .getAttribute("data-chat-id"),
    ).toBe("older");
    expect(dialog.getByText(/Thread older/)).toBeTruthy();
    await user.click(dialog.getByRole("button", { name: "Delete thread" }));
    await waitFor(() =>
      expect(mocks.deleteChat).toHaveBeenCalledExactlyOnceWith({
        epicId: EPIC_ID,
        chatId: "older",
        hostId: HOST,
      }),
    );
  });

  it.each([
    ["Rename", 0, 24],
    ["Rename", 24, 0],
    ["Delete", 0, 24],
    ["Delete", 24, 0],
  ] as const)(
    "holds both pages during %s when offset %s replies before %s",
    async (action, firstReply, secondReply) => {
      const ids = [
        ...Array.from({ length: 23 }, (_, index) => `thread-${index}`),
        "older",
        "tail",
      ];
      const { view, panelTree, user, panel } = await openArchivedThreadActions(
        action,
        ids,
      );
      const input =
        action === "Rename"
          ? await screen.findByRole<HTMLInputElement>("textbox", {
              name: "Rename Thread older",
            })
          : null;
      const dialog =
        action === "Delete" ? await screen.findByRole("dialog") : null;
      if (input) {
        await user.clear(input);
        await user.type(input, "Kept draft");
      }

      const updated = ["newer", ...ids];
      mocks.threadIds = updated;
      // Hold the old answer on each page until that particular reply arrives.
      mocks.threadPages.set(0, ids.slice(0, 24));
      mocks.threadPages.set(24, ids.slice(24, 48));
      for (const offset of [firstReply, secondReply]) {
        mocks.threadPages.set(offset, updated.slice(offset, offset + 24));
        view.rerender(panelTree("visible"));
        expect(archiveRowOrder()).toEqual(ids);
        if (input) expect(input.value).toBe("Kept draft");
        if (dialog)
          expect(within(dialog).getByText(/Thread older/)).toBeTruthy();
      }

      if (input) {
        await user.type(input, "{Enter}");
        await waitFor(() =>
          expect(mocks.rename).toHaveBeenCalledExactlyOnceWith({
            epicId: EPIC_ID,
            chatId: "older",
            hostId: HOST,
            title: "Kept draft",
          }),
        );
      } else if (dialog) {
        await user.click(
          within(dialog).getByRole("button", { name: "Delete thread" }),
        );
        await waitFor(() =>
          expect(mocks.deleteChat).toHaveBeenCalledExactlyOnceWith({
            epicId: EPIC_ID,
            chatId: "older",
            hostId: HOST,
          }),
        );
      }
      await waitFor(() => {
        expect(
          panel
            .getAllByTestId("task-panel-archived-thread-row")
            .map((row) => row.getAttribute("data-chat-id")),
        ).toEqual(updated);
      });
    },
  );

  it("keeps the draft when an unrelated archived thread enters the retained worker outline", async () => {
    const { view, panelTree } = mountBotsList([
      bot("root", 1),
      archived(thread("older", "root", 2)),
      archived(thread("newer", "root", 3)),
      worker("unread-worker", "newer", 4),
    ]);
    setShowArchived(true);
    act(() =>
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
    );
    const panel = within(screen.getByTestId("task-panel-bots"));
    fireEvent.click(
      await panel.findByRole("button", { name: "1 archived thread" }),
    );
    const user = userEvent.setup();
    await user.click(await panel.findByTestId("epic-sidebar-more-older"));
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
    const input = await panel.findByRole<HTMLInputElement>("textbox", {
      name: "Rename Thread older",
    });
    await user.clear(input);
    await user.type(input, "Still here");
    mocks.threadIds = ["newer", "older"];
    view.rerender(panelTree("visible"));
    expect(
      panel.getByRole("button", { name: "1 archived thread" }),
    ).toBeTruthy();

    botsListState.unreadFailures = new Set(["unread-worker"]);
    view.rerender(panelTree("visible"));
    expect(
      (await panel.findByRole("button", { name: "Thread newer" })).closest(
        "[data-archive-chat]",
      ),
    ).toBeNull();
    expect(archiveRowOrder()).toEqual(["older"]);
    expect(
      panel.getByRole("button", { name: "1 archived thread" }),
    ).toBeTruthy();
    expect(panel.getByRole("textbox", { name: "Rename Thread older" })).toBe(
      input,
    );
    expect(input.value).toBe("Still here");
    await user.type(input, "{Enter}");
    await waitFor(() =>
      expect(mocks.rename).toHaveBeenCalledExactlyOnceWith({
        epicId: EPIC_ID,
        chatId: "older",
        hostId: HOST,
        title: "Still here",
      }),
    );
  });

  it("can fill a previously unloaded offset without displacing an edited row", async () => {
    const ids = [
      ...Array.from({ length: 24 }, (_, index) => `thread-${index}`),
      "older",
    ];
    mocks.pendingThreadOffsets.add(0);
    const { view, panelTree, panel, user } = await openArchivedThreadActions(
      "Rename",
      ids,
    );
    const input = await panel.findByRole<HTMLInputElement>("textbox", {
      name: "Rename Thread older",
    });
    await user.clear(input);
    await user.type(input, "Draft on the second page");
    expect(archiveRowOrder()).toEqual(["older"]);

    mocks.failedOffset = 0;
    mocks.pendingThreadOffsets.delete(0);
    view.rerender(panelTree("visible"));
    expect(panel.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(panel.queryByTestId("task-panel-archive-window-loading")).toBeNull();
    expect(panel.getByRole("textbox", { name: "Rename Thread older" })).toBe(
      input,
    );

    const firstPage = ["older", ...ids.slice(0, 23)];
    mocks.failedOffset = null;
    mocks.threadPages.set(0, firstPage);
    view.rerender(panelTree("visible"));
    expect(archiveRowOrder()).toEqual([...firstPage.slice(1), "older"]);
    expect(panel.getByRole("textbox", { name: "Rename Thread older" })).toBe(
      input,
    );
    expect(input.value).toBe("Draft on the second page");
    await user.type(input, "{Escape}");
    expect(archiveRowOrder()).toEqual(firstPage);
    expect(mocks.rename).not.toHaveBeenCalled();
  });

  it("uses the saved count for an archived bot subtitle and its thread disclosure", async () => {
    mocks.threadIds = [];
    mocks.removedThreadIds = ["nested-thread"];
    const { view, panelTree } = mountBotsList([
      archived(bot("removed", 1)),
      archived(thread("nested-thread", "removed", 2)),
      archived(thread("second-thread", "removed", 3)),
    ]);
    setShowArchived(true);
    const panel = within(screen.getByTestId("task-panel-bots"));
    fireEvent.click(
      await panel.findByRole("button", { name: /^Archived\s*1$/i }),
    );
    fireEvent.click(
      await panel.findByRole("button", { name: "1 archived thread" }),
    );
    const user = userEvent.setup();
    await user.click(
      await panel.findByTestId("epic-sidebar-more-nested-thread"),
    );
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
    const input = await panel.findByRole("textbox", {
      name: "Rename Thread nested-thread",
    });
    mocks.removedThreadIds = ["second-thread", "nested-thread"];
    view.rerender(panelTree("visible"));
    const parent = within(panel.getByTestId("task-panel-archived-bot-row"));
    expect(parent.getByText("1 thread", { exact: true })).toBeTruthy();
    expect(
      panel.getByRole("button", { name: "1 archived thread" }),
    ).toBeTruthy();
    await user.type(input, "{Escape}");
    expect(parent.getByText("2 threads", { exact: true })).toBeTruthy();
    expect(
      panel.getByRole("button", { name: "2 archived threads" }),
    ).toBeTruthy();
  });

  it("draws a newly retained archived bot once while another bot's draft stays open", async () => {
    mocks.botIds = ["removed", "other"];
    mocks.threadIds = [];
    mocks.removedThreadIds = ["nested-thread"];
    mocks.otherThreadIds = ["other-thread"];
    const { view, panelTree } = mountBotsList([
      archived(bot("removed", 1)),
      archived(thread("nested-thread", "removed", 2)),
      archived(bot("other", 3)),
      archived(thread("other-thread", "other", 4)),
      worker("other-worker", "other-thread", 5),
    ]);
    setShowArchived(true);
    act(() =>
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
    );
    const botsPanel = screen.getByTestId("task-panel-bots");
    const panel = within(botsPanel);
    fireEvent.click(
      await panel.findByRole("button", { name: /^Archived\s*2$/i }),
    );
    const aDisclosure = await waitFor(() => {
      const button = botsPanel.querySelector(
        '[data-row-key="archive-window:threads:removed:disclosure"] button',
      );
      if (button === null)
        throw new Error("Expected the first bot’s disclosure");
      return button;
    });
    fireEvent.click(aDisclosure);
    const user = userEvent.setup();
    await user.click(
      await panel.findByTestId("epic-sidebar-more-nested-thread"),
    );
    await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
    const input = await panel.findByRole<HTMLInputElement>("textbox", {
      name: "Rename Thread nested-thread",
    });
    await user.clear(input);
    await user.type(input, "Draft under the first bot");
    for (const needsAttention of [true, false]) {
      botsListState.unreadFailures = new Set(
        needsAttention ? ["other-worker"] : [],
      );
      view.rerender(panelTree("visible"));
      const other = panel
        .getAllByTestId("task-panel-archived-bot-row")
        .filter((row) => row.getAttribute("data-chat-id") === "other");
      expect(other).toHaveLength(1);
      expect(other[0].closest("[data-archive-chat]") === null).toBe(
        needsAttention,
      );
      const keys = Array.from(
        botsPanel.querySelectorAll("[data-row-key]"),
        (row) => row.getAttribute("data-row-key"),
      );
      expect(
        keys.filter((key) => key?.startsWith("archive-window:threads:other")),
      ).toHaveLength(1);
      expect(new Set(keys).size).toBe(keys.length);
      expect(
        panel.getByRole("textbox", { name: "Rename Thread nested-thread" }),
      ).toBe(input);
      expect(input.value).toBe("Draft under the first bot");
    }
  });

  it.each(["Rename", "Delete"] as const)(
    "closes %s without sending it when the archived chat leaves the list",
    async (action) => {
      const { view, panelTree, user } = await openArchivedThreadActions(
        action,
        ["older", "newer"],
      );
      if (action === "Rename") {
        const input = await screen.findByTestId(
          "task-panel-thread-rename-input-older",
        );
        await user.type(input, " unfinished");
      } else {
        expect(await screen.findByRole("dialog")).toBeTruthy();
      }

      const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
      if (handle === null) throw new Error("Expected a mounted task");
      act(() => {
        if (action === "Delete") {
          handle.store.setState({
            chatRetractions: { older: { [HOST]: { [OWNER]: "deleted" } } },
          });
        } else {
          handle.store.setState(({ chats }) => ({
            chats: {
              ...chats,
              byId: { ...chats.byId, older: thread("older", "root", 2) },
            },
          }));
        }
      });
      mocks.threadIds = ["newer"];
      view.rerender(panelTree("visible"));
      await waitFor(() => {
        const row = screen.getByTestId("task-panel-archived-thread-row");
        expect(row.getAttribute("data-chat-id")).toBe("newer");
        expect(
          screen.queryByTestId("task-panel-thread-rename-input-older"),
        ).toBeNull();
        expect(screen.queryByRole("dialog")).toBeNull();
      });
      expect(mocks.rename).not.toHaveBeenCalled();
      expect(mocks.deleteChat).not.toHaveBeenCalled();
    },
  );

  it("releases a nested group reader when its parent closes and remembers the fold", async () => {
    mocks.threadIds = [];
    mocks.removedThreadIds = ["nested-thread"];
    const { view, panelTree } = mountBotsList([
      bot("root", 1),
      archived(bot("removed", 2)),
      archived(thread("nested-thread", "removed", 3)),
    ]);
    setShowArchived(true);
    const panel = within(screen.getByTestId("task-panel-bots"));
    const shelf = await panel.findByRole("button", { name: /^Archived\s*1$/i });
    fireEvent.click(shelf);
    fireEvent.click(
      await panel.findByRole("button", { name: "1 archived thread" }),
    );
    const nestedReads = () =>
      mocks.archiveReads.filter((request) =>
        request.kind === "counts"
          ? request.groups.some(
              (group) =>
                group.kind === "threads" && group.parent.chatId === "removed",
            )
          : request.group.kind === "threads" &&
            request.group.parent.chatId === "removed",
      );
    expect(
      (await panel.findByTestId("task-panel-archived-thread-row")).getAttribute(
        "data-chat-id",
      ),
    ).toBe("nested-thread");
    fireEvent.click(shelf);
    expect(panel.queryByTestId("task-panel-archived-thread-row")).toBeNull();
    const stoppedAt = nestedReads().length;
    view.rerender(panelTree("visible"));
    expect(nestedReads()).toHaveLength(stoppedAt);
    fireEvent.click(shelf);
    expect(
      (await panel.findByTestId("task-panel-archived-thread-row")).getAttribute(
        "data-chat-id",
      ),
    ).toBe("nested-thread");
    expect(nestedReads().length).toBeGreaterThan(stoppedAt);
  });

  it("reads a replacement when the closed group's only old chat has moved to the live list", async () => {
    const older = thread("older", "root", 2);
    const newer = thread("newer", "root", 3);
    mountBotsList([bot("root", 1), archived(older), newer]);
    setShowArchived(true);
    const panel = within(screen.getByTestId("task-panel-bots"));
    const disclosure = await panel.findByRole("button", {
      name: "1 archived thread",
    });
    fireEvent.click(disclosure);
    expect(
      (await panel.findByTestId("task-panel-archived-thread-row")).getAttribute(
        "data-chat-id",
      ),
    ).toBe("older");
    fireEvent.click(disclosure);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("Expected a mounted task");
    mocks.threadIds = ["newer"];
    act(() =>
      handle.store.setState(({ chats }) => ({
        chats: {
          ...chats,
          byId: { ...chats.byId, older, newer: archived(newer) },
        },
      })),
    );
    fireEvent.click(disclosure);
    expect(
      (await panel.findByTestId("task-panel-archived-thread-row")).getAttribute(
        "data-chat-id",
      ),
    ).toBe("newer");
    expect(
      within(panel.getByTestId("task-panel-thread-row")).getByText(
        "Thread older",
        { exact: true },
      ),
    ).toBeTruthy();
  });

  it("keeps own archived bots when teammate discovery fails", async () => {
    const { view, panelTree } = mountBotsList([
      bot("root", 1),
      archived(bot("removed", 2)),
    ]);
    view.rerender(
      <BotListStatusContext value="failed">
        {panelTree("visible")}
      </BotListStatusContext>,
    );
    setShowArchived(true);
    const panel = within(screen.getByTestId("task-panel-bots"));
    fireEvent.click(
      await panel.findByRole("button", { name: /^Archived\s*1$/i }),
    );
    expect(
      await panel.findAllByTestId("task-panel-archived-bot-row"),
    ).toHaveLength(1);
  });

  it("keeps an incomplete count distinct from zero and gives an open page a retry", async () => {
    mocks.countFails = true;
    const { view, panelTree, queryClient } = mountBotsList([
      bot("root", 1),
      archived(thread("older", "root", 2)),
    ]);
    setShowArchived(true);
    const panel = within(screen.getByTestId("task-panel-bots"));
    expect(
      (
        await panel.findByRole("button", { name: "Archived threads" })
      ).getAttribute("aria-expanded"),
    ).toBe("false");

    mocks.countFails = false;
    view.rerender(panelTree("visible"));
    const disclosure = await panel.findByRole("button", {
      name: "1 archived thread",
    });
    mocks.countFails = true;
    mocks.windowFails = true;
    fireEvent.click(disclosure);
    expect(await panel.findByText("Couldn’t load all bots.")).toBeTruthy();
    expect(disclosure.getAttribute("aria-expanded")).toBe("true");
    const retry = vi.spyOn(queryClient, "refetchQueries");
    fireEvent.click(panel.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledOnce();
  });

  it("draws a restored worker once while the opened archive still includes its old row", async () => {
    const current = worker("restored", "root", 2);
    mountBotsList([bot("root", 1), archived(current)]);
    setShowArchived(true);
    act(() =>
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
    );
    const panel = within(screen.getByTestId("task-panel-bots"));
    fireEvent.click(
      await panel.findByRole("button", { name: "1 archived worker" }),
    );
    expect(await panel.findAllByTestId("task-panel-worker-row")).toHaveLength(
      1,
    );

    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("Expected a mounted task");
    act(() =>
      handle.store.setState(({ chats }) => ({
        chats: { ...chats, byId: { ...chats.byId, restored: current } },
      })),
    );
    expect(await panel.findAllByTestId("task-panel-worker-row")).toHaveLength(
      1,
    );
    expect(
      panel
        .getByRole("button", { name: current.title })
        .closest("[data-archive-chat]"),
    ).toBeNull();
  });

  it("excludes a worker kept for attention even when its ordinary fold is closed", async () => {
    mocks.threadIds = [];
    mocks.directThreadWorkerIds = ["kept", "quiet"];
    botsListState.unreadFailures = new Set(["unread-child"]);
    mountBotsList([
      bot("root", 1),
      thread("thread-root", "root", 2),
      archived(worker("kept", "thread-root", 3)),
      archived(worker("quiet", "thread-root", 4)),
      worker("unread-child", "kept", 5),
    ]);
    setShowArchived(true);
    act(() =>
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
    );

    const botsPanel = screen.getByTestId("task-panel-bots");
    const panel = within(botsPanel);
    const ordinaryFold = await panel.findByRole("button", {
      name: "Show workers of Thread thread-root",
    });
    expect(ordinaryFold.getAttribute("aria-expanded")).toBe("false");
    const archiveFold = await waitFor(() => {
      const button = botsPanel.querySelector(
        '[data-row-key="archive-window:workers:thread-root:disclosure"] button',
      );
      if (button === null)
        throw new Error("Expected the archived worker group");
      return button;
    });
    expect(archiveFold.textContent).toBe("1 archived worker");
    fireEvent.click(archiveFold);
    expect(archiveRowOrder()).toEqual(["quiet"]);

    fireEvent.click(ordinaryFold);
    expect(ordinaryFold.getAttribute("aria-expanded")).toBe("true");
    expect(archiveRowOrder()).toEqual(["quiet"]);
  });

  it("keeps loaded rows visible when a different archive page fails", async () => {
    const ids = Array.from({ length: 25 }, (_, index) => `thread-${index}`);
    mocks.threadIds = ids;
    mocks.failedOffset = 24;
    mountBotsList([
      bot("root", 1),
      ...ids.map((id, index) => archived(thread(id, "root", index + 2))),
    ]);
    setShowArchived(true);
    const panel = within(screen.getByTestId("task-panel-bots"));
    fireEvent.click(
      await panel.findByRole("button", { name: "25 archived threads" }),
    );
    expect(
      await panel.findByRole("button", { name: "Try again" }),
    ).toBeTruthy();
    expect(panel.getAllByTestId("task-panel-archived-thread-row")).toHaveLength(
      24,
    );
  });

  it("keeps the existing sidebar rows on a peer without the method", () => {
    mocks.capable = false;
    mountBotsList([bot("root", 1), archived(thread("older", "root", 2))]);
    setShowArchived(true);
    const panel = within(screen.getByTestId("task-panel-bots"));
    expect(panel.getAllByTestId("task-panel-archived-thread-row")).toHaveLength(
      1,
    );
    expect(mocks.archiveReads).toHaveLength(0);
  });
});
