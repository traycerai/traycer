import { act, fireEvent, screen, within } from "@testing-library/react";
import type { ArchivedChatPagesRequest } from "@traycer/protocol/host/epic/archived-chat-pages";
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
  countFails: false,
  windowFails: false,
  refetch: vi.fn(),
}));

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
                    count:
                      group.kind === "bots" || group.parent.chatId === "root"
                        ? 1
                        : 0,
                  },
            ),
          },
          isError: false,
        };
      }
      const { group } = request;
      const id = { bots: "removed", threads: "older", workers: "restored" }[
        group.kind
      ];
      const kind = { bots: "bot", threads: "thread", workers: "worker" }[
        group.kind
      ];
      return {
        data: mocks.windowFails
          ? { kind: "incomplete", group }
          : {
              kind: "window",
              group,
              rows: [
                {
                  chatId: id,
                  ownerUserId: OWNER,
                  originHostId: HOST,
                  kind,
                  title: "Older chat",
                  createdAt: 1,
                  updatedAt: 2,
                  archivedAt: 5,
                },
              ],
              next: null,
            },
        isError: false,
        refetch: mocks.refetch,
      };
    },
  };
});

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
    const { view, panelTree } = mountBotsList([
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
    fireEvent.click(panel.getByRole("button", { name: "Try again" }));
    expect(mocks.refetch).toHaveBeenCalledOnce();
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
