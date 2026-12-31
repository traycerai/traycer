import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { act, fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OrganizationView } from "@traycer/protocol/host/organization/contracts";
import { OrganizationBotOrderFixture } from "@/__tests__/organization-bot-order-fixtures";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  EPIC_ID,
  HOST,
  OWNER,
  TEAMMATE,
  bot,
  botsListState,
  cleanupBotsListAfterEach,
  mountBotsList,
  openSentFirstMessage,
  resetBotsListBeforeEach,
  type MountedPanel,
} from "@/components/task-bots/task-panel/__tests__/task-panel-bots-list-test-fixture";
import { teammateTaskBots } from "@/components/task-bots/task-panel/teammate-task-chats";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type { ChatDraftTileRef } from "@/stores/epics/canvas/types";
import {
  closeSentDraft,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import { projectTreeSlice } from "@/stores/epics/open-epic/projection-helpers";
import { useSidebarNodeRevealStore } from "@/stores/epics/sidebar-node-reveal-store";
import {
  createChatDraft,
  useChatDrafts,
  type ChatDraft,
} from "@/stores/task-bots/chat-draft-store";

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);

function createDraft(
  target: Partial<Pick<ChatDraft, "userId" | "epicId" | "thread">>,
): Promise<ChatDraft> {
  return createChatDraft(
    {
      userId: OWNER,
      epicId: EPIC_ID,
      hostId: HOST,
      thread: null,
      fork: null,
      anchorTitle: null,
      anchorText: null,
      startMessage: null,
      ...target,
    },
    null,
  );
}

function openDraftTab(draft: ChatDraft): ChatDraftTileRef {
  const tile: ChatDraftTileRef = {
    type: "chat-draft",
    id: draft.id,
    instanceId: `instance-${draft.id}`,
    hostId: HOST,
    name: "New bot",
  };
  act(() => {
    useEpicCanvasStore
      .getState()
      .openBotsPaneTileInTab(botsListState.tabId, tile);
  });
  return tile;
}

function canvasPanes() {
  return collectPanes(
    useEpicCanvasStore.getState().canvasByTabId[botsListState.tabId]?.root ??
      null,
  );
}

/** Two bots of the person's and one of a teammate's, as `botOrders` ranks them. */
function mountPanel(botOrders: OrganizationView["botOrders"]): MountedPanel {
  botsListState.teammates = teammateTaskBots([TEAMMATE], new Set());
  const mounted = mountBotsList([bot("own-first", 3), bot("own-last", 2)]);
  mounted.view.rerender(
    <OrganizationBotOrderFixture botOrders={botOrders}>
      {mounted.panelTree("visible")}
    </OrganizationBotOrderFixture>,
  );
  return mounted;
}

function rowOrder(): string[] {
  return [
    ...screen
      .getByTestId("task-panel-bots")
      .querySelectorAll<HTMLElement>(
        '[data-testid="task-panel-bot-row"], [data-testid="task-panel-draft-bot-row"], [data-testid="task-panel-teammate-bot-row"]',
      ),
  ].map((row) =>
    row.dataset.testid === "task-panel-teammate-bot-row"
      ? "teammate"
      : (row.dataset.chatId ?? ""),
  );
}

function botCount(): string | null | undefined {
  return screen.getByText("Bots", { exact: true }).nextElementSibling
    ?.textContent;
}

function draftRow(): HTMLElement {
  return screen.getByTestId("task-panel-draft-bot-row");
}

/** The row the panel was last asked to reveal, served or not. */
function revealed(): string | undefined {
  const { requestsByViewTabId, visibleByViewTabId } =
    useSidebarNodeRevealStore.getState();
  return (
    requestsByViewTabId[botsListState.tabId] ??
    visibleByViewTabId[botsListState.tabId]
  )?.nodeId;
}

function send(draft: ChatDraft): void {
  openSentFirstMessage({ draftId: draft.id, chatId: draft.chatId });
}

function recordArrives(chatId: string): void {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  act(() => {
    const { chats, artifacts } = handle.store.getState();
    const next = {
      allIds: [...chats.allIds, chatId],
      // Added after the person's other bots, as a new record is.
      byId: { ...chats.byId, [chatId]: { ...bot(chatId, 4), createdAt: 4 } },
    };
    handle.store.setState({
      chats: next,
      tree: projectTreeSlice(artifacts, next),
    });
  });
}

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  resetBotsListBeforeEach();
});
afterEach(() => {
  cleanupBotsListAfterEach();
  useChatDrafts.setState(new Map(), true);
  useInitialChatHandoffStore.getState().resetForTests();
});

describe("a New bot tab's row in the Bots list", () => {
  it("keeps workers out of a draft row when Show workers is on", async () => {
    mountPanel([]);
    const draft = await createDraft({});
    openDraftTab(draft);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    const workers = [
      chatProjection("draft-child-worker", {
        title: "Draft child worker",
        userId: OWNER,
        hostId: HOST,
        chatKind: "agent",
        parentId: draft.chatId,
        createdAt: 2,
        updatedAt: 2,
      }),
      chatProjection("listed-bot-worker", {
        title: "Listed bot worker",
        userId: OWNER,
        hostId: HOST,
        chatKind: "agent",
        parentId: "own-first",
        createdAt: 3,
        updatedAt: 3,
      }),
    ];
    act(() => {
      const { chats, artifacts } = handle.store.getState();
      const next = {
        allIds: [...chats.allIds, ...workers.map((worker) => worker.id)],
        byId: {
          ...chats.byId,
          ...Object.fromEntries(workers.map((worker) => [worker.id, worker])),
        },
      };
      handle.store.setState({
        chats: next,
        tree: projectTreeSlice(artifacts, next),
      });
    });
    const user = userEvent.setup();
    await user.click(screen.getByTestId("task-panel-bots-filter"));
    await user.click(
      screen.getByRole("menuitemcheckbox", { name: "Show workers" }),
    );

    expect(draftRow()).toBeTruthy();
    expect(
      screen
        .getAllByTestId("task-panel-worker-row")
        .map((row) => row.getAttribute("data-chat-id")),
    ).toEqual(["listed-bot-worker"]);
  });

  it("stands after the person's own bots with no order served, counted, until its tab closes", async () => {
    mountPanel([]);
    const draft = await createDraft({});
    const tile = openDraftTab(draft);

    expect(rowOrder()).toEqual([
      "own-first",
      "own-last",
      draft.chatId,
      "teammate",
    ]);
    expect(
      within(draftRow()).getByRole("button", {
        name: "New bot",
        description: "",
      }).localName,
    ).toBe("button");
    expect(draftRow().textContent).toContain("Draft");
    expect(botCount()).toBe("4");

    const pane = canvasPanes().find((candidate) =>
      candidate.tabInstanceIds.includes(tile.instanceId),
    );
    if (pane === undefined) throw new Error("the draft tab is not open");
    act(() => {
      useEpicCanvasStore
        .getState()
        .closeCanvasTab(botsListState.tabId, pane.id, tile.instanceId);
    });

    expect(rowOrder()).toEqual(["own-first", "own-last", "teammate"]);
    expect(botCount()).toBe("3");
  });

  it("stands after every bot of a served order", async () => {
    mountPanel([{ taskId: EPIC_ID, version: "0", entries: [] }]);
    const draft = await createDraft({});
    openDraftTab(draft);

    expect(rowOrder().at(-1)).toBe(draft.chatId);
    expect(rowOrder()).toHaveLength(4);
  });

  it("reads Working once sent, and its bot's record takes its place still Working", async () => {
    mountPanel([]);
    const draft = await createDraft({});
    openDraftTab(draft);

    send(draft);
    expect(draftRow().textContent).toContain("Working");
    expect(draftRow().classList.contains("bg-foreground/6")).toBe(true);
    const before = rowOrder();

    recordArrives(draft.chatId);

    expect(screen.queryByTestId("task-panel-draft-bot-row")).toBeNull();
    expect(rowOrder()).toEqual(before);
    const row = within(screen.getByTestId("task-panel-bots"))
      .getAllByTestId("task-panel-bot-row")
      .filter((candidate) => candidate.dataset.chatId === draft.chatId);
    expect(row).toHaveLength(1);
    expect(row[0].textContent).toContain("Working");
    expect(row[0].classList.contains("bg-foreground/6")).toBe(true);

    openDraftTab(await createDraft({}));
    expect(row[0].classList.contains("bg-foreground/6")).toBe(false);
    expect(draftRow().classList.contains("bg-foreground/6")).toBe(true);
  });

  it("follows the chat chosen at Send before the draft write, then forgets it on refusal", async () => {
    mountPanel([]);
    const draft = await createDraft({});
    openDraftTab(draft);
    const chatId = "prestarted-chat";
    openSentFirstMessage({ draftId: draft.id, chatId });
    recordArrives(chatId);
    expect(screen.queryByTestId("task-panel-draft-bot-row")).toBeNull();
    const lit = () =>
      screen
        .getAllByTestId("task-panel-bot-row")
        .filter((row) => row.classList.contains("bg-foreground/6"))
        .map((row) => row.dataset.chatId);
    expect(lit()).toEqual([chatId]);
    act(() => {
      closeSentDraft(draft.id);
    });
    expect(lit()).toEqual([]);
    expect(draftRow().dataset.chatId).toBe(draft.chatId);
  });

  it.each([
    { hostId: "another-host" },
    { userId: "another-person" },
    { epicId: "another-task" },
  ])("ignores a sent draft outside the row's scope (%o)", async (other) => {
    mountPanel([]);
    const draft = await createDraft({});
    openDraftTab(draft);
    send(draft);
    const sent = useInitialChatHandoffStore.getState().sentDrafts.get(draft.id);
    if (!sent) throw new Error("expected the sent draft");
    act(() => {
      useInitialChatHandoffStore.setState({
        sentDrafts: new Map([[draft.id, { ...sent, ...other }]]),
      });
    });
    recordArrives(draft.chatId);
    expect(
      screen
        .getAllByTestId("task-panel-bot-row")
        .some((row) => row.classList.contains("bg-foreground/6")),
    ).toBe(false);
  });

  it("reads Draft again when the send fails", async () => {
    mountPanel([]);
    const draft = await createDraft({});
    openDraftTab(draft);
    send(draft);

    act(() => {
      closeSentDraft(draft.id);
    });

    expect(draftRow().textContent).toContain("Draft");
    expect(draftRow().textContent).not.toContain("Working");
  });

  it("brings its tab to the front when pressed, without opening another", async () => {
    mountPanel([]);
    const draft = await createDraft({});
    const tile = openDraftTab(draft);
    const other = openDraftTab(await createDraft({}));
    expect(canvasPanes().map((pane) => pane.activeTabId)).toContain(
      other.instanceId,
    );
    const open = canvasPanes().flatMap((pane) => pane.tabInstanceIds);

    const rows = screen.getAllByTestId("task-panel-draft-bot-row");
    const row = rows.find(
      (candidate) => candidate.dataset.chatId === draft.chatId,
    );
    if (row === undefined) throw new Error("no row for the draft");
    fireEvent.click(within(row).getByRole("button", { name: "New bot" }));

    expect(canvasPanes().map((pane) => pane.activeTabId)).toContain(
      tile.instanceId,
    );
    expect(canvasPanes().flatMap((pane) => pane.tabInstanceIds)).toEqual(open);
  });

  it("is only for a new bot of this task and this account", async () => {
    mountPanel([]);
    const thread = await createDraft({
      thread: { botChatId: "own-first", anchorMessageId: null, anchorAt: null },
    });
    const elsewhere = await createDraft({ epicId: "another-task" });
    const theirs = await createDraft({ userId: "another-account" });
    const mine = await createDraft({});

    for (const draft of [thread, elsewhere, theirs, mine]) openDraftTab(draft);

    expect(
      screen
        .getAllByTestId("task-panel-draft-bot-row")
        .map((row) => row.dataset.chatId),
    ).toEqual([mine.chatId]);
  });

  it("appears once a draft this window has not read yet is read from the device", async () => {
    mountPanel([]);
    const draft = await createDraft({});
    useChatDrafts.setState(new Map(), true);

    openDraftTab(draft);

    const row = await screen.findByTestId("task-panel-draft-bot-row");
    expect(row.dataset.chatId).toBe(draft.chatId);
  });

  it("is revealed for a tab opened now, not for a saved one read after the list mounts", async () => {
    const { view, panelTree } = mountPanel([]);
    const saved = await createDraft({});
    useChatDrafts.setState(new Map(), true);
    view.rerender(panelTree("unmounted"));
    openDraftTab(saved);

    view.rerender(panelTree("visible"));
    await screen.findByTestId("task-panel-draft-bot-row");

    expect(revealed()).toBeUndefined();

    const opened = await createDraft({});
    openDraftTab(opened);

    expect(revealed()).toBe(opened.chatId);
  });

  it("is not revealed later for a tab opened while the list is filtered", async () => {
    botsListState.unreadReplies = new Set(["own-first"]);
    mountPanel([]);
    const user = userEvent.setup();
    await user.click(screen.getByTestId("task-panel-bots-filter"));
    await user.click(
      await screen.findByRole("menuitemcheckbox", { name: "Unread · 1" }),
    );
    openDraftTab(await createDraft({}));
    expect(screen.queryByTestId("task-panel-draft-bot-row")).toBeNull();

    await user.click(
      screen.getByRole("menuitemcheckbox", { name: "Unread · 1" }),
    );

    expect(draftRow()).toBeTruthy();
    expect(revealed()).toBeUndefined();
  });
});
