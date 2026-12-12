import {
  MIDDLE_OFFSET_PX,
  ROOT_COUNT,
  activeTile,
  cleanUpChatTreeWindow,
  focus,
  mountTree,
  must,
  resetChatTreeWindow,
  rowButton,
  session,
  tileNavigation,
} from "./chat-tree-window-test-support";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { CHAT_PENDING_MOVE_LINE } from "@/lib/chats/chat-pending-move-copy";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useEpicSidebarExpansionStore } from "@/stores/epics/epic-sidebar-expansion-store";
import {
  requestLocalChatReveal,
  requestSidebarNodeReveal,
  useSidebarNodeRevealStore,
} from "@/stores/epics/sidebar-node-reveal-store";
import { chatTreeLayout } from "@/__tests__/chat-tree-virtual-layout";
import { setCloudChats } from "./chat-tree-host-mocks";
import {
  EPIC_ID,
  TAB_ID,
  mountedItems,
  applyPendingChatRecord,
  rootChats,
  type SeedChat,
} from "./chat-tree-test-support";
import { cloudSummary } from "./chat-tree-row-fixtures";

/**
 * The virtualised chat tree's rows for a screen reader, a row moving into the
 * chat record plane, and revealing a row that is not drawn. Only a window of
 * the rows is in the DOM: reveal has to work for the rows outside it as it did
 * when every row was drawn.
 */

const ALL_ROWS_VIEWPORT_PX = 100_000;

beforeEach(resetChatTreeWindow);
afterEach(cleanUpChatTreeWindow);

interface Aria {
  readonly level: string | null;
  readonly pos: string | null;
  readonly size: string | null;
  readonly expanded: string | null;
  readonly selected: string | null;
}

function ariaOf(testId: string): Aria {
  const item = must(
    screen.getByTestId(testId).closest<HTMLElement>('[role="treeitem"]'),
  );
  return {
    level: item.getAttribute("aria-level"),
    pos: item.getAttribute("aria-posinset"),
    size: item.getAttribute("aria-setsize"),
    expanded: item.getAttribute("aria-expanded"),
    selected: item.getAttribute("aria-selected"),
  };
}

const LOCAL_ROOTS: SeedChat[] = [
  { id: "r0", parentId: null, updatedAt: 900_000 },
  { id: "k0", parentId: "r0", updatedAt: 800_000 },
  { id: "k1", parentId: "r0", updatedAt: 700_000 },
  { id: "r1", parentId: null, updatedAt: 600_000 },
  { id: "r2", parentId: null, updatedAt: 500_000 },
];

function mixedTree(): void {
  setCloudChats([
    cloudSummary("cl0", null, "cl0"),
    cloudSummary("cc0", "cl0", "cc0"),
    cloudSummary("cc1", "cl0", "cc1"),
    cloudSummary("cl1", null, "cl1"),
  ]);
  useEpicCanvasStore.setState({
    pendingRootCreatesByEpic: { [EPIC_ID]: [{ id: "pending-1", name: "New" }] },
  });
  chatTreeLayout.setViewport(ALL_ROWS_VIEWPORT_PX);
  mountTree(LOCAL_ROOTS);
}

describe("screen reader structure of the rendered rows", () => {
  it("numbers interleaved local, cloud and pending roots as one set of six at level 1", () => {
    mixedTree();
    const roots = mountedItems().filter(
      (item) => item.getAttribute("aria-level") === "1",
    );
    expect(roots).toHaveLength(6);
    expect(roots.map((item) => item.getAttribute("aria-posinset"))).toEqual([
      "1",
      "2",
      "3",
      "4",
      "5",
      "6",
    ]);
    expect(roots.map((item) => item.getAttribute("aria-setsize"))).toEqual(
      Array(6).fill("6"),
    );
    expect(
      roots
        .at(-1)
        ?.querySelector("[data-testid='epic-sidebar-pending-create']"),
    ).not.toBeNull();
  });

  it("sets aria-expanded on branches only, and flips it when a branch collapses", () => {
    mixedTree();
    expect(ariaOf("epic-sidebar-item-r0").expanded).toBe("true");
    expect(ariaOf("epic-sidebar-cloud-item-cl0").expanded).toBe("true");
    expect(ariaOf("epic-sidebar-item-r1").expanded).toBeNull();
    expect(ariaOf("epic-sidebar-item-k0").expanded).toBeNull();
    expect(ariaOf("epic-sidebar-cloud-item-cl1").expanded).toBeNull();

    act(() => {
      useEpicSidebarExpansionStore.getState().collapse(TAB_ID, "chats", "r0");
    });

    expect(ariaOf("epic-sidebar-item-r0").expanded).toBe("false");
    expect(screen.queryByTestId("epic-sidebar-item-k0")).toBeNull();
  });

  it("marks only the row whose tile is active as selected", () => {
    activeTile.artifactId = "r1";
    mixedTree();
    expect(ariaOf("epic-sidebar-item-r1").selected).toBe("true");
    expect(ariaOf("epic-sidebar-item-r0").selected).toBe("false");
    expect(ariaOf("epic-sidebar-item-k0").selected).toBe("false");
  });
});

function revealNode(nodeId: string): void {
  act(() => {
    requestSidebarNodeReveal(TAB_ID, nodeId);
  });
}

function pendingRequest(): unknown {
  return useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB_ID];
}

function highlighted(testId: string): boolean {
  return screen.getByTestId(testId).dataset.sidebarRevealHighlighted === "true";
}

describe("reveal of a row outside the window", () => {
  it("scrolls to a local root far below, renders it, flashes it and clears the request", async () => {
    mountTree(rootChats(ROOT_COUNT));
    expect(screen.queryByTestId("epic-sidebar-item-c45")).toBeNull();
    const before = chatTreeLayout.scrollOffset();

    revealNode("c45");

    await waitFor(() => {
      expect(highlighted("epic-sidebar-item-c45")).toBe(true);
    });
    expect(pendingRequest()).toBeUndefined();
    expect(chatTreeLayout.scrollOffset()).not.toBe(before);
  });

  it("scrolls to a cloud row far below and flashes it by its chat id", async () => {
    setCloudChats(
      ["cl-a", "cl-b", "cl-c", "cl-d"].map((id) => cloudSummary(id, null, id)),
    );
    mountTree(rootChats(ROOT_COUNT));
    const target = must(
      ["cl-a", "cl-b", "cl-c", "cl-d"].find(
        (id) => screen.queryByTestId(`epic-sidebar-cloud-item-${id}`) === null,
      ),
    );
    const before = chatTreeLayout.scrollOffset();

    revealNode(target);

    await waitFor(() => {
      expect(highlighted(`epic-sidebar-cloud-item-${target}`)).toBe(true);
    });
    expect(pendingRequest()).toBeUndefined();
    expect(chatTreeLayout.scrollOffset()).not.toBe(before);
  });

  it("flashes the task's own row, not a teammate's row drawn above it that has the same chat id", async () => {
    const own = cloudSummary("shared", null, "Teammate's fork");
    setCloudChats([
      {
        ...own,
        identity: { ...own.identity, ownerUserId: "teammate-user" },
        isOwnedByViewer: false,
        metadataUpdatedAt: 900_000,
      },
    ]);
    chatTreeLayout.setViewport(ALL_ROWS_VIEWPORT_PX);
    mountTree([{ id: "shared", parentId: null, updatedAt: 100 }]);
    const teammateRow = screen.getByTestId("epic-sidebar-cloud-item-shared");
    expect(
      teammateRow.compareDocumentPosition(
        screen.getByTestId("epic-sidebar-item-shared"),
      ) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);

    act(() => {
      requestLocalChatReveal(TAB_ID, "shared");
    });

    await waitFor(() => {
      expect(highlighted("epic-sidebar-item-shared")).toBe(true);
    });
    expect(teammateRow.dataset.sidebarRevealHighlighted).toBeUndefined();
    expect(pendingRequest()).toBeUndefined();
  });

  it("expands a collapsed ancestor, then reveals and flashes the off-screen nested row", async () => {
    const chats: SeedChat[] = [{ id: "f", parentId: null, updatedAt: 900_000 }];
    for (let index = 0; index < 40; index += 1) {
      chats.push({
        id: `f${index}`,
        parentId: "f",
        updatedAt: 800_000 - index,
      });
    }
    chats.push(...rootChats(ROOT_COUNT));
    mountTree(chats);
    act(() => {
      useEpicSidebarExpansionStore.getState().collapse(TAB_ID, "chats", "f");
    });
    chatTreeLayout.scrollTo(1800);
    expect(screen.queryByTestId("epic-sidebar-item-f39")).toBeNull();

    revealNode("f39");

    await waitFor(() => {
      expect(highlighted("epic-sidebar-item-f39")).toBe(true);
    });
    expect(ariaOf("epic-sidebar-item-f").expanded).toBe("true");
    expect(chatTreeLayout.scrollOffset()).toBeLessThan(1800);
    expect(pendingRequest()).toBeUndefined();
  });

  it("keeps a reveal pending for a pinned row in a hidden tab", async () => {
    mountTree(rootChats(ROOT_COUNT));
    const item = rowButton("c0");
    focus(item);
    chatTreeLayout.scrollTo(MIDDLE_OFFSET_PX);
    expect(rowButton("c0")).toBe(item);

    // CSS visibility changes before the virtualizer receives the resize.
    const region = screen.getByTestId("epic-chat-tree-region");
    let visible = false;
    Object.defineProperty(region, "checkVisibility", {
      value: () => visible,
    });

    revealNode("c0");
    expect(pendingRequest()).toBeDefined();
    expect(item.dataset.sidebarRevealHighlighted).toBeUndefined();

    chatTreeLayout.hide();
    visible = true;
    chatTreeLayout.show();
    await waitFor(() => {
      expect(highlighted("epic-sidebar-item-c0")).toBe(true);
    });
    expect(pendingRequest()).toBeUndefined();
  });

  it("waits while the tab is hidden and reveals once it shows", async () => {
    mountTree(rootChats(ROOT_COUNT));
    chatTreeLayout.hide();

    revealNode("c45");

    expect(pendingRequest()).toBeDefined();
    expect(screen.queryByTestId("epic-sidebar-item-c45")).toBeNull();
    expect(
      document.querySelector("[data-sidebar-reveal-highlighted]"),
    ).toBeNull();

    chatTreeLayout.show();

    await waitFor(() => {
      expect(highlighted("epic-sidebar-item-c45")).toBe(true);
    });
    expect(pendingRequest()).toBeUndefined();
  });
});

describe("a chat while it is moving into the chat record plane", () => {
  it("shows the title, spinner and tooltip", async () => {
    vi.useFakeTimers();
    const user = userEvent.setup({
      delay: null,
      advanceTimers: vi.advanceTimersByTimeAsync,
    });
    mountTree(rootChats(1));
    const opened = session;
    if (opened === null) throw new Error("expected an open chat session");
    act(() => applyPendingChatRecord(opened, "c0"));

    const row = screen.getByTestId("epic-sidebar-pending-move-c0");
    expect(within(row).getByText("Title c0")).toBeTruthy();
    expect(
      within(row).getByTestId("epic-sidebar-pending-move-spinner-c0"),
    ).toBeTruthy();
    expect(row.getAttribute("aria-label")).toBe(
      `Title c0, ${CHAT_PENDING_MOVE_LINE}`,
    );

    const hovered = user.hover(row);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });
    await hovered;
    expect(screen.getByRole("tooltip").textContent).toContain(
      CHAT_PENDING_MOVE_LINE,
    );
  });

  it("ignores click, double-click, Enter, context menu and offers no menu", async () => {
    mountTree(rootChats(1));
    const opened = session;
    if (opened === null) throw new Error("expected an open chat session");
    act(() => applyPendingChatRecord(opened, "c0"));
    const row = screen.getByTestId("epic-sidebar-pending-move-c0");
    const user = userEvent.setup();

    await user.click(row);
    await user.dblClick(row);
    row.focus();
    await user.keyboard("{Enter}");
    fireEvent.contextMenu(row);

    expect(row.getAttribute("aria-disabled")).toBe("true");
    expect(tileNavigation.openTile).not.toHaveBeenCalled();
    expect(screen.queryByRole("menu")).toBeNull();
    expect(row.tagName).toBe("BUTTON");
    expect(row.querySelectorAll("button")).toHaveLength(0);
  });
});
