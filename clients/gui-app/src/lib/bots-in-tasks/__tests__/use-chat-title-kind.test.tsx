import type { ReactNode } from "react";
import { act, cleanup, render, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import type { EpicStreamClientFactory } from "@/stores/epics/open-epic/store";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { useChatTitleKind } from "../use-chat-title-kind";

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
    epicId: "epic-title-kind",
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
  for (const handle of handles) handle.dispose();
  handles.length = 0;
});

describe("useChatTitleKind", () => {
  it("reads chat outside a task session", () => {
    const { result } = renderHook(() => useChatTitleKind("a"));
    expect(result.current).toBe("chat");
  });

  it("reads chat for a null id, even for a chat the task holds", () => {
    const handle = openEpic();
    handle.store.setState({ chats: chatsOf([chat("a", {})]) });
    const { result } = renderHook(() => useChatTitleKind(null), {
      wrapper: wrapperFor(handle),
    });
    expect(result.current).toBe("chat");
  });

  it("reads chat for a chat the task holds no row for", () => {
    const handle = openEpic();
    const { result } = renderHook(() => useChatTitleKind("missing"), {
      wrapper: wrapperFor(handle),
    });
    expect(result.current).toBe("chat");
  });

  it("reads a bot, a thread and an agent of the task by their kinds", () => {
    const handle = openEpic();
    handle.store.setState({
      chats: chatsOf([
        chat("bot", {}),
        chat("thread", { chatKind: "thread" }),
        chat("agent", { parentId: "bot", parentKind: "chat" }),
      ]),
    });
    const read = (id: string) =>
      renderHook(() => useChatTitleKind(id), { wrapper: wrapperFor(handle) })
        .result.current;
    expect(read("bot")).toBe("bot");
    expect(read("thread")).toBe("thread");
    expect(read("agent")).toBe("agent");
  });

  describe("re-rendering", () => {
    function Probe(props: {
      readonly chatId: string;
      readonly renders: { count: number };
    }): ReactNode {
      props.renders.count += 1;
      return <span data-testid="kind">{useChatTitleKind(props.chatId)}</span>;
    }

    function renderProbe(handle: OpenedStoreForTest) {
      const renders = { count: 0 };
      const view = render(<Probe chatId="a" renders={renders} />, {
        wrapper: wrapperFor(handle),
      });
      return { renders, view };
    }

    it("does not re-render when another chat's row changes", () => {
      const handle = openEpic();
      handle.store.setState({
        chats: chatsOf([chat("a", {}), chat("b", { updatedAt: 1 })]),
      });
      const { renders, view } = renderProbe(handle);
      expect(view.getByTestId("kind").textContent).toBe("bot");
      const before = renders.count;

      act(() => {
        handle.store.setState((state) => ({
          chats: {
            allIds: state.chats.allIds,
            byId: {
              ...state.chats.byId,
              b: chat("b", { updatedAt: 99, title: "Renamed" }),
            },
          },
        }));
      });
      expect(renders.count).toBe(before);
      expect(view.getByTestId("kind").textContent).toBe("bot");
    });

    it("re-renders when its own kind changes", () => {
      const handle = openEpic();
      handle.store.setState({ chats: chatsOf([chat("a", {}), chat("b", {})]) });
      const { renders, view } = renderProbe(handle);
      const before = renders.count;

      act(() => {
        handle.store.setState((state) => ({
          chats: {
            allIds: state.chats.allIds,
            byId: {
              ...state.chats.byId,
              a: chat("a", { chatKind: "thread" }),
            },
          },
        }));
      });
      expect(renders.count).toBeGreaterThan(before);
      expect(view.getByTestId("kind").textContent).toBe("thread");
    });
  });
});
