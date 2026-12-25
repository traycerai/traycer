import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ChatRecordSummaryV116 } from "@traycer/protocol/host/epic/chat-records";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { useChatViewPending } from "@/components/courier/use-courier-chat";
import {
  useTaskLookups,
  useTaskSurfaceLookups,
} from "@/hooks/chats/use-task-chat-lookups";
import {
  classifiableChat,
  unresolvedTaskChatParent,
} from "@/lib/bots-in-tasks/classify-task-chat";
import { taskChatCensus } from "@/lib/bots-in-tasks/task-chat-census";
import {
  NO_CHAT_TITLE_OWNER,
  useEpicNodeArchived,
  useEpicTabDisplayTitle,
} from "@/lib/epic-selectors";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
} from "@/lib/registries/epic-session-registry";
import { openTileIntoTargetGroup } from "@/lib/commands/actions/open-into-target";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  makeOpenableNodeRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  createLookupHost,
  LOOKUP_VIEWER,
  lookupFailure,
  lookupRow,
  openLookupSession,
  signInLookupViewer,
  type LookupHost,
  type LookupReply,
} from "@/lib/chats/__tests__/chat-lookup-fixture";

const EPIC_ID = "epic-lookups";
const TAB_ID = "tab-lookups";

let session: OpenedStoreForTest;
let host: LookupHost;

function chatTile(id: string, hostId: string): EpicCanvasTileRef {
  return makeOpenableNodeRef({
    id,
    instanceId: `inst-${id}`,
    type: "chat",
    name: "Saved name",
    hostId,
  });
}

function openTile(tile: EpicCanvasTileRef): void {
  act(() => {
    useEpicCanvasStore.getState().openTileInTab(TAB_ID, tile);
  });
}

function wrapper({ children }: { readonly children: ReactNode }) {
  return (
    <QueryClientProvider client={host.queryClient}>
      <EpicSessionHostClientContext.Provider value={host.transport.client}>
        <EpicSessionContext.Provider value={session}>
          {children}
        </EpicSessionContext.Provider>
      </EpicSessionHostClientContext.Provider>
    </QueryClientProvider>
  );
}

/** Rows keyed by id, for ids not named an `absent` answer. */
function serve(rows: ReadonlyMap<string, ChatRecordSummaryV116>): void {
  host.answer = (ids): LookupReply => ({
    kind: "rows",
    chats: ids.flatMap((id) => rows.get(id) ?? []),
    absent: ids.filter((id) => !rows.has(id)),
    notChat: [],
  });
}

beforeEach(() => {
  signInLookupViewer(LOOKUP_VIEWER);
  session = openLookupSession();
  host = createLookupHost(17, LOOKUP_VIEWER);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useEpicCanvasStore.getState().openEpicTabWithId(TAB_ID, EPIC_ID, "Task");
});

afterEach(() => {
  cleanup();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  session.dispose();
  host.queryClient.clear();
  resetNegotiatedManifests();
  useAuthStore.getState().setSignedOut();
});

describe("the chats a tab of the task shows", () => {
  it("reads a restored tab's archived chat, so its tab shows the title and the archived mark", async () => {
    const tile = chatTile("archived-chat", "host-1");
    useEpicCanvasStore.getState().openTileInTab(TAB_ID, tile);
    serve(
      new Map([
        [
          "archived-chat",
          lookupRow("archived-chat", {
            title: "Archived title",
            archived: true,
            archivedAt: 5,
          }),
        ],
      ]),
    );

    const view = renderHook(
      () => {
        useTaskSurfaceLookups(TAB_ID);
        return {
          title: useEpicTabDisplayTitle(
            {
              id: tile.id,
              name: tile.name,
              type: tile.type,
              hostId: tile.hostId,
              titleOwner: NO_CHAT_TITLE_OWNER,
            },
            EPIC_ID,
            null,
          ).display,
          archived: useEpicNodeArchived(tile.id),
        };
      },
      { wrapper },
    );

    await waitFor(() => {
      expect(view.result.current).toEqual({
        title: "Archived title",
        archived: true,
      });
    });
  });

  it("reads a chat opened mid-session once, and sends nothing more when the tab re-renders", async () => {
    serve(new Map([["opened-later", lookupRow("opened-later", {})]]));
    const view = renderHook(() => useTaskSurfaceLookups(TAB_ID), { wrapper });

    openTile(chatTile("opened-later", "host-1"));
    await waitFor(() => {
      expect(session.store.getState().chats.byId["opened-later"]).toBeDefined();
    });
    view.rerender();
    openTile(chatTile("control", "host-1"));

    await waitFor(() => {
      expect(host.requests).toEqual([["opened-later"], ["control"]]);
    });
  });

  it("reads a chat the opener places in a pane once, holds its row without a reload, and sends nothing more when the tab re-renders", async () => {
    serve(
      new Map([
        [
          "opener-chat",
          lookupRow("opener-chat", {
            title: "Opened",
            archived: true,
            archivedAt: 5,
          }),
        ],
      ]),
    );
    const view = renderHook(() => useTaskSurfaceLookups(TAB_ID), { wrapper });
    let paneId: string | null = null;
    act(() => {
      useEpicCanvasStore.getState().ensureEmptyPaneInTab(TAB_ID);
      paneId =
        useEpicCanvasStore.getState().canvasByTabId[TAB_ID]?.activePaneId ??
        null;
    });

    act(() => {
      openTileIntoTargetGroup({
        tabId: TAB_ID,
        groupId: paneId,
        ref: chatTile("opener-chat", "host-1"),
        dedupe: false,
        navigateNestedFocus: undefined,
      });
    });

    await waitFor(() => {
      expect(session.store.getState().chats.byId["opener-chat"]?.title).toBe(
        "Opened",
      );
    });
    view.rerender();
    openTile(chatTile("control", "host-1"));
    await waitFor(() => {
      expect(host.requests).toEqual([["opener-chat"], ["control"]]);
    });
  });

  it("reads a chat for a tile bound to another host than the one whose copy this app deleted", async () => {
    session.store.getState().applyConfirmedChatMutation({
      kind: "remove",
      ownerUserId: LOOKUP_VIEWER,
      originHostId: "host-a",
      chatId: "shared-id",
    });
    await waitFor(() => {
      expect(session.store.getState().confirmedChatDeletions).toHaveLength(1);
    });
    serve(new Map([["shared-id", lookupRow("shared-id", {})]]));
    useEpicCanvasStore
      .getState()
      .openTileInTab(TAB_ID, chatTile("shared-id", "host-b"));

    renderHook(() => useTaskSurfaceLookups(TAB_ID), { wrapper });

    await waitFor(() => {
      expect(host.requests).toEqual([["shared-id"]]);
    });
  });

  it("leaves a tile pending while its read is refused, and ends the wait once the host says the chat is absent", async () => {
    session.store.setState({ chatRecordListReaders: 1 });
    host.answer = () => {
      throw lookupFailure("FORBIDDEN");
    };
    useEpicCanvasStore
      .getState()
      .openTileInTab(TAB_ID, chatTile("pending-chat", "host-1"));
    const view = renderHook(
      () => {
        useTaskSurfaceLookups(TAB_ID);
        return useChatViewPending("pending-chat", false);
      },
      { wrapper },
    );
    await waitFor(() => {
      expect(host.requests).toEqual([["pending-chat"]]);
    });
    expect(view.result.current).toBe(true);

    act(() => {
      session.store
        .getState()
        .recordAbsentChatIds(
          ["pending-chat"],
          session.store.getState().absentIdsGeneration,
        );
    });

    expect(view.result.current).toBe(false);
  });

  it("reads a mounted tile's chat again once the absent ids are forgotten, with no other fact moved", async () => {
    host.answer = () => {
      throw lookupFailure("FORBIDDEN");
    };
    useEpicCanvasStore
      .getState()
      .openTileInTab(TAB_ID, chatTile("refused-chat", "host-1"));
    renderHook(() => useTaskSurfaceLookups(TAB_ID), { wrapper });
    await waitFor(() => {
      expect(host.requests).toEqual([["refused-chat"]]);
    });

    act(() => {
      session.store.getState().forgetAbsentChatIds();
    });

    await waitFor(() => {
      expect(host.requests).toEqual([["refused-chat"], ["refused-chat"]]);
    });
  });

  it("reads a mounted tile's chat again once this app confirms the delete of the row its read carried", async () => {
    const releases: Array<(reply: LookupReply) => void> = [];
    let calls = 0;
    host.answer = (ids): LookupReply | Promise<LookupReply> => {
      calls += 1;
      if (calls > 1) {
        return { kind: "rows", chats: [], absent: [...ids], notChat: [] };
      }
      return new Promise<LookupReply>((resolve) => {
        releases.push(resolve);
      });
    };
    useEpicCanvasStore
      .getState()
      .openTileInTab(TAB_ID, chatTile("deleted-chat", "host-1"));
    renderHook(() => useTaskSurfaceLookups(TAB_ID), { wrapper });
    await waitFor(() => {
      expect(releases).toHaveLength(1);
    });

    act(() => {
      session.store.getState().applyConfirmedChatMutation({
        kind: "remove",
        ownerUserId: LOOKUP_VIEWER,
        originHostId: "host-1",
        chatId: "deleted-chat",
      });
    });
    releases[0]({
      kind: "rows",
      chats: [lookupRow("deleted-chat", {})],
      absent: [],
      notChat: [],
    });

    await waitFor(() => {
      expect(host.requests).toEqual([["deleted-chat"], ["deleted-chat"]]);
    });
  });

  it.each([
    [
      "the list read failed",
      { chatRecordListReaders: 1, chatRecordListFailed: true },
    ],
    [
      "no tab is reading the list",
      { chatRecordListReaders: 0, chatRecordListFailed: false },
    ],
  ])(
    "leaves an unheld chat pending when %s while only unarchived chats are listed, and not once every chat is listed",
    (_title, facts) => {
      session.store.setState(facts);
      const view = renderHook(() => useChatViewPending("unheld-chat", false), {
        wrapper,
      });
      expect(view.result.current).toBe(true);

      act(() => {
        session.store.setState({ chatListCoverage: "whole" });
      });

      expect(view.result.current).toBe(false);
    },
  );

  it("reads a chat whose id holds a newline exactly as it is", async () => {
    serve(new Map([["a\nb", lookupRow("a\nb", {})]]));
    useEpicCanvasStore
      .getState()
      .openTileInTab(TAB_ID, chatTile("a\nb", "host-1"));

    renderHook(() => useTaskSurfaceLookups(TAB_ID), { wrapper });

    await waitFor(() => {
      expect(session.store.getState().chats.byId["a\nb"]).toBeDefined();
    });
    expect(host.requests).toEqual([["a\nb"]]);
  });
});

describe("the parents a held chat's role waits on", () => {
  it("reads an archived parent of a held chat, and the role settles", async () => {
    session.store
      .getState()
      .applyChatRecords(
        [lookupRow("child", { parentChatId: "archived-parent" })],
        null,
      );
    serve(
      new Map([
        [
          "archived-parent",
          lookupRow("archived-parent", { archived: true, archivedAt: 5 }),
        ],
      ]),
    );
    const unresolved = () => {
      const state = session.store.getState();
      return unresolvedTaskChatParent(
        classifiableChat(state.chats.byId.child),
        taskChatCensus(state),
      );
    };
    await waitFor(() => {
      expect(session.store.getState().chats.byId.child).toBeDefined();
    });
    expect(unresolved()).toBe("archived-parent");

    renderHook(() => useTaskSurfaceLookups(TAB_ID), { wrapper });

    await waitFor(() => {
      expect(unresolved()).toBeNull();
    });
    expect(host.requests).toEqual([["archived-parent"]]);
  });

  it("reads at most nine levels of an unresolved chain, and still reads a tile for an id above the bound", async () => {
    const chain = Array.from(
      { length: 12 },
      (_, index) => `link-${String(index).padStart(2, "0")}`,
    );
    const rows = new Map(
      chain.map((id, index) => [
        id,
        lookupRow(id, {
          archived: true,
          archivedAt: 5,
          parentChatId: chain[index + 1] ?? null,
        }),
      ]),
    );
    serve(rows);
    useEpicCanvasStore
      .getState()
      .openTileInTab(TAB_ID, chatTile("link-00", "host-1"));
    renderHook(
      () => {
        useTaskSurfaceLookups(TAB_ID);
        useTaskLookups(session.store);
      },
      { wrapper },
    );
    await waitFor(() => {
      expect(host.requests).toHaveLength(9);
    });
    await waitFor(() => {
      expect(session.store.getState().chats.byId["link-08"]).toBeDefined();
    });

    openTile(chatTile("link-09", "host-1"));

    await waitFor(() => {
      expect(host.requests.slice(9)).toEqual([
        ["link-09"],
        ["link-10"],
        ["link-11"],
      ]);
    });
    expect(host.requests.slice(0, 9).flat()).toEqual(chain.slice(0, 9));
  });
});
