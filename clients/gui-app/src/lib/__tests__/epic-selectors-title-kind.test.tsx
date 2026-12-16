import type { ReactNode } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import {
  epicTreeRecordForNodeId,
  useEpicArtifactRecords,
} from "@/lib/epic-selectors";
import type { EpicStreamClientFactory } from "@/stores/epics/open-epic/store";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => "host-addressable",
}));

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

function chatsOf(rows: readonly ChatProjection[]) {
  return {
    allIds: rows.map((row) => row.id),
    byId: Object.fromEntries(rows.map((row) => [row.id, row])),
  };
}

function wrapperFor(handle: OpenedStoreForTest) {
  return function Wrapper(props: { readonly children: ReactNode }): ReactNode {
    return (
      <EpicSessionContext.Provider value={handle}>
        {props.children}
      </EpicSessionContext.Provider>
    );
  };
}

afterEach(() => {
  cleanup();
  __getOpenEpicRegistryForTests().disposeAll();
  for (const handle of handles) handle.dispose();
  handles.length = 0;
});

describe("useEpicArtifactRecords names an untitled chat by its kind", () => {
  it("reads New bot, New thread, Untitled worker and Untitled agent", () => {
    const handle = openEpic("epic-records-kinds");
    handle.store.setState({
      chats: chatsOf([
        chat("bot", {}),
        chat("thread", { chatKind: "thread" }),
        chat("threadOf", { threadOf: "bot" }),
        chat("child", { parentId: "bot", parentKind: "chat" }),
        chat("stated-agent", { chatKind: "agent" }),
        chat("orphan", { parentId: "not-in-task", parentKind: "none" }),
      ]),
    });
    const { result } = renderHook(() => useEpicArtifactRecords(), {
      wrapper: wrapperFor(handle),
    });
    const nameOf = (id: string): string | undefined =>
      result.current.find((row) => row.id === id)?.name;

    expect(nameOf("bot")).toBe("New bot");
    expect(nameOf("thread")).toBe("New thread");
    expect(nameOf("threadOf")).toBe("New thread");
    expect(nameOf("child")).toBe("Untitled worker");
    expect(nameOf("stated-agent")).toBe("Untitled worker");
    // Its parent is not (yet) a chat of the task: not settled.
    expect(nameOf("orphan")).toBe("Untitled agent");
  });

  it("keeps a real title as it is whatever the kind", () => {
    const handle = openEpic("epic-records-titled");
    handle.store.setState({
      chats: chatsOf([chat("bot", { title: "Fix the build" })]),
    });
    const { result } = renderHook(() => useEpicArtifactRecords(), {
      wrapper: wrapperFor(handle),
    });

    expect(result.current.find((row) => row.id === "bot")?.name).toBe(
      "Fix the build",
    );
  });

  it("follows a chat whose stated kind changes", () => {
    const handle = openEpic("epic-records-arrival");
    handle.store.setState({
      chats: chatsOf([chat("late", { chatKind: "bot" })]),
    });
    const { result } = renderHook(() => useEpicArtifactRecords(), {
      wrapper: wrapperFor(handle),
    });
    expect(result.current.find((row) => row.id === "late")?.name).toBe(
      "New bot",
    );

    act(() => {
      handle.store.setState({
        chats: chatsOf([chat("late", { chatKind: "agent" })]),
      });
    });
    expect(result.current.find((row) => row.id === "late")?.name).toBe(
      "Untitled worker",
    );
  });
});

describe("epicTreeRecordForNodeId names an untitled chat by its kind", () => {
  it("reads the kind of the chat in the task's state", () => {
    const handle = openEpic("epic-node-kinds");
    handle.store.setState({
      chats: chatsOf([
        chat("bot", {}),
        chat("thread", { chatKind: "thread" }),
        chat("child", { parentId: "bot", parentKind: "chat" }),
      ]),
    });
    const state = handle.store.getState();

    expect(epicTreeRecordForNodeId(state, "bot", "host-a")?.name).toBe(
      "New bot",
    );
    expect(epicTreeRecordForNodeId(state, "thread", "host-a")?.name).toBe(
      "New thread",
    );
    expect(epicTreeRecordForNodeId(state, "child", "host-a")?.name).toBe(
      "Untitled worker",
    );
  });

  it("serves a cached record for the same chat object and name", () => {
    const handle = openEpic("epic-node-cache");
    const held = chat("bot", {});
    handle.store.setState({ chats: chatsOf([held]) });
    const first = epicTreeRecordForNodeId(
      handle.store.getState(),
      "bot",
      "host-a",
    );

    // Another chat arrives; the held chat object is the same.
    handle.store.setState({
      chats: chatsOf([
        held,
        chat("other", { parentId: "bot", parentKind: "chat" }),
      ]),
    });
    const second = epicTreeRecordForNodeId(
      handle.store.getState(),
      "bot",
      "host-a",
    );

    expect(first?.name).toBe("New bot");
    expect(second).toBe(first);
  });

  it("names the record anew when the chat is retitled", () => {
    const handle = openEpic("epic-node-retitle");
    handle.store.setState({ chats: chatsOf([chat("bot", {})]) });
    const before = epicTreeRecordForNodeId(
      handle.store.getState(),
      "bot",
      "host-a",
    );
    handle.store.setState({
      chats: chatsOf([chat("bot", { title: "Release notes" })]),
    });
    const after = epicTreeRecordForNodeId(
      handle.store.getState(),
      "bot",
      "host-a",
    );

    expect(before?.name).toBe("New bot");
    expect(after?.name).toBe("Release notes");
  });
});
