import { publishMountedSidebarTask } from "./mount-projected-sidebar-task";
import { WHOLE_LIST_MODE } from "@/stores/epics/open-epic/test-support/whole-list-mode";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SIDEBAR_NODE_DND_TYPE,
  type EpicCanvasSidebarNodeDragData,
} from "@/components/epic-canvas/dnd/dnd";
import {
  resolveOverlayTileForSource,
  sourceToTileRef,
} from "@/components/epic-canvas/dnd/root-dnd-commits";
import { displayTitle } from "@/lib/display-title";
import {
  __getOpenEpicRegistryForTests,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { isPublishedChatTileRef } from "@/stores/epics/canvas/types";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";

const refusal = vi.hoisted(() => ({ refuses: false }));

vi.mock("@/hooks/chats/use-host-refuses-epic-store", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/chats/use-host-refuses-epic-store")
    >();
  return {
    ...actual,
    readHostRefusesEpicStore: () => refusal.refuses,
  };
});

const EPIC_ID = "epic-task-chat-drag";
const VIEW_TAB_ID = "task-chat-view";
const HOST_ID = "host-h";
const OWNER_ID = "owner-u";
const CHAT_ID = "bot-1";

function chat(title: string, chatKind: "bot" | "thread"): ChatProjection {
  return {
    id: CHAT_ID,
    title,
    parentId: chatKind === "thread" ? "parent-bot" : null,
    threadOf: chatKind === "thread" ? "parent-bot" : undefined,
    chatKind,
    createdAt: 1,
    updatedAt: 1,
    userId: OWNER_ID,
    ownedByViewer: false,
    hostId: HOST_ID,
    isTitleEditedByUser: false,
    docResident: false,
    pendingMove: false,
    settings: null,
    archivedAt: null,
  };
}

function rowSource(): EpicCanvasSidebarNodeDragData {
  return {
    kind: SIDEBAR_NODE_DND_TYPE,
    epicId: EPIC_ID,
    viewTabId: VIEW_TAB_ID,
    hostId: HOST_ID,
    nodeId: CHAT_ID,
    ownerUserId: OWNER_ID,
    chatRow: true,
    rowKind: "bot",
    title: null,
    mentionOnly: false,
  };
}

function rowSourceWith(
  overrides: Partial<EpicCanvasSidebarNodeDragData>,
): EpicCanvasSidebarNodeDragData {
  return { ...rowSource(), ...overrides };
}

function openTask(): void {
  const handle = openStoreForTest({
    epicId: EPIC_ID,
    userId: OWNER_ID,
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  handleHostIds.set(handle, HOST_ID);
  __getOpenEpicRegistryForTests().acquireMounted(EPIC_ID, () => handle);
  handle.store.setState((state) => ({
    chats: {
      ...state.chats,
      byId: {
        ...state.chats.byId,
        "parent-bot": { ...chat("Parent bot", "bot"), id: "parent-bot" },
        [CHAT_ID]: chat("Build runner", "bot"),
      },
      allIds: [...state.chats.allIds, "parent-bot", CHAT_ID],
    },
  }));
}

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  refusal.refuses = false;
  openTask();
});

afterEach(() => {
  __getOpenEpicRegistryForTests().disposeAll();
});

describe("sourceToTileRef for task chat rows", () => {
  it("uses click titles and refuses a chat whose live identity changed", () => {
    expect(sourceToTileRef(rowSource())).toMatchObject({
      type: "chat",
      id: CHAT_ID,
      hostId: HOST_ID,
      name: "Build runner",
    });
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("task session was not opened");
    handle.store.setState((state) => ({
      chats: {
        ...state.chats,
        byId: { ...state.chats.byId, [CHAT_ID]: chat("", "bot") },
      },
    }));
    expect(sourceToTileRef(rowSource())).toMatchObject({
      name: displayTitle("", "bot"),
    });
    handle.store.setState((state) => ({
      chats: {
        ...state.chats,
        byId: { ...state.chats.byId, [CHAT_ID]: chat("", "thread") },
      },
    }));
    expect(sourceToTileRef(rowSource())).toMatchObject({
      name: displayTitle("", "thread"),
    });
    expect(sourceToTileRef(rowSourceWith({ nodeId: "gone" }))).toBeNull();
    expect(sourceToTileRef(rowSourceWith({ hostId: "host-other" }))).toBeNull();
    expect(
      sourceToTileRef(rowSourceWith({ ownerUserId: "owner-other" })),
    ).toBeNull();
  });

  it("stands for the chat's tab already open in the dragged view", () => {
    const canvas = useEpicCanvasStore.getState();
    const tabId = canvas.openEpicTab(EPIC_ID, "Task");
    canvas.openTileInTab(tabId, {
      id: CHAT_ID,
      instanceId: "already-open-instance",
      type: "chat",
      name: "Build runner",
      hostId: HOST_ID,
    });
    expect(sourceToTileRef(rowSourceWith({ viewTabId: tabId }))).toEqual({
      id: CHAT_ID,
      instanceId: "already-open-instance",
      type: "chat",
      name: "Build runner",
      hostId: HOST_ID,
    });
  });

  it("does not reuse a chat open only in another task view", () => {
    const canvas = useEpicCanvasStore.getState();
    const draggedViewTabId = canvas.openEpicTab(EPIC_ID, "Dragged view");
    const otherViewTabId = canvas.openEpicTab(EPIC_ID, "Other view");
    canvas.openTileInTab(otherViewTabId, {
      id: CHAT_ID,
      instanceId: "other-view-instance",
      type: "chat",
      name: "Build runner",
      hostId: HOST_ID,
      ownerUserId: OWNER_ID,
    });

    const ref = sourceToTileRef(rowSourceWith({ viewTabId: draggedViewTabId }));
    expect(ref).toMatchObject({
      id: CHAT_ID,
      type: "chat",
      hostId: HOST_ID,
      name: "Build runner",
    });
    if (ref === null) return;
    expect(ref.instanceId).not.toBe("other-view-instance");
  });

  it("returns a published copy when the owner's computer refuses the store", () => {
    refusal.refuses = true;
    const tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
    const ref = sourceToTileRef(rowSourceWith({ viewTabId: tabId }));
    expect(ref).not.toBeNull();
    expect(ref === null ? false : isPublishedChatTileRef(ref)).toBe(true);
  });

  it("leaves an artifact row on the existing artifact branch", () => {
    expect(sourceToTileRef(rowSourceWith({ hostId: "host-other" }))).toBeNull();
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("task session was not opened");
    handle.store.setState((state) => ({
      snapshotLoaded: true,
      artifactRecordMode: WHOLE_LIST_MODE,
      artifacts: {
        ...state.artifacts,
        byId: {
          ...state.artifacts.byId,
          "artifact-1": {
            id: "artifact-1",
            kind: "ticket",
            title: "Existing artifact",
            folderName: "existing-artifact",
            parentId: null,
            artifactRoomId: null,
            status: null,
            createdAt: 1,
            updatedAt: 1,
            createdManually: false,
          },
        },
      },
    }));
    publishMountedSidebarTask(EPIC_ID, rowSource().viewTabId);
    expect(
      sourceToTileRef(
        rowSourceWith({
          nodeId: "artifact-1",
          ownerUserId: undefined,
          chatRow: false,
          rowKind: null,
          title: null,
        }),
      ),
    ).toMatchObject({
      id: "artifact-1",
      type: "ticket",
      name: "Existing artifact",
    });
  });

  it("draws a teammate bot as its published chat chip but never opens it", () => {
    const source = rowSourceWith({
      rowKind: "teammate-bot",
      title: "Shared builder",
    });
    const chip = resolveOverlayTileForSource(source);
    expect(chip).not.toBeNull();
    expect(chip === null ? null : isPublishedChatTileRef(chip)).toBe(true);
    expect(chip).toMatchObject({ name: "Shared builder" });
    expect(sourceToTileRef(source)).toBeNull();
  });
});
