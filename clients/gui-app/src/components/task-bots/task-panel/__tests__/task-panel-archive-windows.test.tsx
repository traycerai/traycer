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
  thread,
  worker,
} from "./task-panel-bots-list-test-fixture";

const mocks = vi.hoisted(() => ({
  archiveReads: [] as ArchivedChatPagesRequest[],
  capable: true,
  held: [] as ReadonlySet<string>[],
  botIds: ["removed"],
  threadIds: ["older"],
  rename: vi.fn<(input: unknown) => Promise<void>>(),
  deleteChat: vi.fn<(input: unknown) => Promise<{ deleted: boolean }>>(),
  countFails: false,
  windowFails: false,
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
      const kind = { bots: "bot", threads: "thread", workers: "worker" }[
        group.kind
      ];
      return {
        data: mocks.windowFails
          ? { kind: "incomplete", group }
          : {
              kind: "window",
              group,
              rows: ids.map((chatId) => ({
                chatId,
                ownerUserId: OWNER,
                originHostId: HOST,
                kind,
                title: "Older chat",
                createdAt: 1,
                updatedAt: 2,
                archivedAt: 5,
              })),
              next: null,
            },
        isError: false,
        refetch: mocks.refetch,
      };
    },
  };
});

function idsForGroup(group: ArchivedChatGroup): string[] {
  if (group.kind === "bots") return mocks.botIds;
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

  async function openArchivedThreadActions(action: "Rename" | "Delete") {
    mocks.threadIds = ["older", "newer"];
    const mounted = mountBotsList([
      bot("root", 1),
      archived(thread("older", "root", 2)),
      archived(thread("newer", "root", 3)),
    ]);
    setShowArchived(true);
    const panel = within(screen.getByTestId("task-panel-bots"));
    fireEvent.click(
      await panel.findByRole("button", { name: "2 archived threads" }),
    );
    const user = userEvent.setup();
    await user.click(await panel.findByTestId("epic-sidebar-more-older"));
    await user.click(await screen.findByRole("menuitem", { name: action }));
    return { ...mounted, user, panel };
  }

  it("keeps a rename draft with its chat across an archive reorder", async () => {
    const { view, panelTree, user } = await openArchivedThreadActions("Rename");
    const input = await screen.findByTestId(
      "task-panel-thread-rename-input-older",
    );
    await user.clear(input);
    await user.type(input, "Renamed older chat");

    mocks.threadIds = ["newer", "older"];
    view.rerender(panelTree("visible"));
    await waitFor(() => {
      const rows = screen.getAllByTestId("task-panel-archived-thread-row");
      expect(rows[0].getAttribute("data-chat-id")).toBe("newer");
      expect(screen.getByTestId("task-panel-thread-rename-input-older")).toBe(
        input,
      );
    });
    await user.type(input, "{Enter}");
    await waitFor(() =>
      expect(mocks.rename).toHaveBeenCalledExactlyOnceWith({
        epicId: EPIC_ID,
        chatId: "older",
        hostId: HOST,
        title: "Renamed older chat",
      }),
    );
  });

  it("keeps a delete confirmation with the same chat across an archive reorder", async () => {
    const { view, panelTree, user, panel } =
      await openArchivedThreadActions("Delete");
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByText(/Thread older/)).toBeTruthy();

    mocks.threadIds = ["newer", "older"];
    view.rerender(panelTree("visible"));
    await waitFor(() => {
      const rows = panel.getAllByTestId("task-panel-archived-thread-row");
      expect(rows[0].getAttribute("data-chat-id")).toBe("newer");
    });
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

  it.each(["Rename", "Delete"] as const)(
    "closes %s without sending it when the archived chat leaves the list",
    async (action) => {
      const { view, panelTree, user } = await openArchivedThreadActions(action);
      if (action === "Rename") {
        const input = await screen.findByTestId(
          "task-panel-thread-rename-input-older",
        );
        await user.type(input, " unfinished");
      } else {
        expect(await screen.findByRole("dialog")).toBeTruthy();
      }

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
