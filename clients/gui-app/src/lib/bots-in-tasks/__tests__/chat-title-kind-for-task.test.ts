import { afterEach, describe, expect, it } from "vitest";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { EpicStreamClientFactory } from "@/stores/epics/open-epic/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { chatTitleKindForTask } from "../chat-title-kind-for-task";

const fakeStreamClientFactory: EpicStreamClientFactory = () => ({
  applyUpdate: () => undefined,
  awareness: () => undefined,
  applyArtifactRoomUpdate: () => undefined,
  artifactRoomAwareness: () => undefined,
  retryMigration: () => undefined,
  close: () => undefined,
});

const handles: OpenedStoreForTest[] = [];

function openEpic(epicId: string): OpenedStoreForTest {
  const handle = openStoreForTest({
    epicId,
    userId: null,
    factories: {
      streamClientFactory: fakeStreamClientFactory,
      laneSelection: null,
    },
    writeCommand: null,
  });
  handles.push(handle);
  return handle;
}

function chat(id: string, overrides: Partial<ChatProjection>): ChatProjection {
  return {
    id,
    title: "",
    parentId: null,
    createdAt: 0,
    updatedAt: 0,
    userId: null,
    ownedByViewer: true,
    hostId: "host-a",
    isTitleEditedByUser: false,
    docResident: false,
    pendingMove: false,
    archivedAt: null,
    settings: null,
    ...overrides,
  };
}

afterEach(() => {
  __getOpenEpicRegistryForTests().disposeAll();
  for (const handle of handles) handle.dispose();
  handles.length = 0;
});

describe("chatTitleKindForTask", () => {
  it("reads `chat` when the task is not open here", () => {
    expect(chatTitleKindForTask("epic-closed", "chat-1")).toBe("chat");
  });

  it("reads the kind of a chat of an open task", () => {
    const handle = openEpic("epic-open");
    handle.store.setState({
      chats: {
        allIds: ["root", "child", "thr"],
        byId: {
          root: chat("root", {}),
          child: chat("child", { parentId: "root", parentKind: "chat" }),
          thr: chat("thr", { chatKind: "thread" }),
        },
      },
    });
    __getOpenEpicRegistryForTests().acquire("epic-open", () => handle);

    expect(chatTitleKindForTask("epic-open", "root")).toBe("bot");
    expect(chatTitleKindForTask("epic-open", "child")).toBe("agent");
    expect(chatTitleKindForTask("epic-open", "thr")).toBe("thread");
  });

  it("reads `chat` for a chat the open task holds no row for", () => {
    const handle = openEpic("epic-open-2");
    __getOpenEpicRegistryForTests().acquire("epic-open-2", () => handle);

    expect(chatTitleKindForTask("epic-open-2", "nope")).toBe("chat");
  });

  it("reads the open task's own chats, not another task's", () => {
    const first = openEpic("epic-a");
    const second = openEpic("epic-b");
    first.store.setState({
      chats: { allIds: ["x"], byId: { x: chat("x", { chatKind: "thread" }) } },
    });
    second.store.setState({
      chats: { allIds: ["x"], byId: { x: chat("x", { chatKind: "agent" }) } },
    });
    const registry = __getOpenEpicRegistryForTests();
    registry.acquire("epic-a", () => first);
    registry.acquire("epic-b", () => second);

    expect(chatTitleKindForTask("epic-a", "x")).toBe("thread");
    expect(chatTitleKindForTask("epic-b", "x")).toBe("agent");
  });
});
