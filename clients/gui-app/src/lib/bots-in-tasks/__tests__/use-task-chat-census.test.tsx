import type { ReactNode } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import type { EpicStreamClientFactory } from "@/stores/epics/open-epic/store";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { useTaskChatCensus } from "../use-task-chat-census";

const fakeStreamClientFactory: EpicStreamClientFactory = () => ({
  applyUpdate: () => undefined,
  awareness: () => undefined,
  applyArtifactRoomUpdate: () => undefined,
  artifactRoomAwareness: () => undefined,
  retryMigration: () => undefined,
  close: () => undefined,
});

const handles: OpenedStoreForTest[] = [];

function openEpic(): OpenedStoreForTest {
  const handle = openStoreForTest({
    epicId: "epic-census",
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

function chat(id: string): ChatProjection {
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
  };
}

function chatsOf(ids: readonly string[]) {
  return {
    allIds: ids,
    byId: Object.fromEntries(ids.map((id) => [id, chat(id)])),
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
  for (const handle of handles) handle.dispose();
  handles.length = 0;
});

describe("useTaskChatCensus", () => {
  it("is empty outside a task session, its artifacts unknown", () => {
    const { result } = renderHook(() => useTaskChatCensus());
    expect(result.current.chatIds.size).toBe(0);
    expect(result.current.artifactIds).toBeNull();
  });

  it("keeps one empty census across renders outside a session", () => {
    const { result, rerender } = renderHook(() => useTaskChatCensus());
    const first = result.current;
    rerender();
    expect(result.current).toBe(first);
  });

  it("reflects the store's chats and artifacts inside a session", () => {
    const handle = openEpic();
    handle.store.setState({
      chats: chatsOf(["a", "b"]),
      artifacts: { allIds: ["art-1"], byId: {} },
      deletedArtifacts: { allIds: ["art-gone"], byId: {} },
    });
    const { result } = renderHook(() => useTaskChatCensus(), {
      wrapper: wrapperFor(handle),
    });

    expect([...result.current.chatIds].sort()).toEqual(["a", "b"]);
    expect([...(result.current.artifactIds ?? [])].sort()).toEqual([
      "art-1",
      "art-gone",
    ]);
  });

  it("updates when the store's chats change", () => {
    const handle = openEpic();
    handle.store.setState({ chats: chatsOf(["a"]) });
    const { result } = renderHook(() => useTaskChatCensus(), {
      wrapper: wrapperFor(handle),
    });
    expect([...result.current.chatIds]).toEqual(["a"]);

    act(() => {
      handle.store.setState({ chats: chatsOf(["a", "b"]) });
    });
    expect([...result.current.chatIds].sort()).toEqual(["a", "b"]);
  });

  it("updates when the store's artifacts change", () => {
    const handle = openEpic();
    const { result } = renderHook(() => useTaskChatCensus(), {
      wrapper: wrapperFor(handle),
    });
    expect(result.current.artifactIds?.has("art-new")).toBe(false);

    act(() => {
      handle.store.setState({
        artifacts: { allIds: ["art-new"], byId: {} },
      });
    });
    expect(result.current.artifactIds?.has("art-new")).toBe(true);
  });

  it("keeps the same census while an unrelated slice changes", () => {
    const handle = openEpic();
    handle.store.setState({ chats: chatsOf(["a"]) });
    const { result } = renderHook(() => useTaskChatCensus(), {
      wrapper: wrapperFor(handle),
    });
    const before = result.current;

    act(() => {
      handle.store.setState({ bindingVersion: 7 });
    });
    expect(result.current).toBe(before);
  });
});
