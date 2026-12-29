import { heldActivityCases, heldArrivals } from "./held-activity-cases";
import {
  fakeStreams,
  storeOptions,
  streamAt,
} from "@/stores/chats/__tests__/chat-transcript-views-harness";
import {
  answerAsk,
  deliver,
  hostChat,
} from "@/stores/chats/__tests__/focused-exchange-chat-fixtures";
import { CHAT_SUBSCRIBE_OUTSIDE_ACTIVITY_MINOR } from "@traycer/protocol/host/agent/gui/chat-subscribe-connector-minors";
import {
  activityTabOrdinals,
  activityTabWaiting,
  activityTabDemand,
  conversationDemand,
  orderedConversations,
} from "../outside-activity";
import {
  transcriptListRows,
  activityOrdinalRange,
} from "@/stores/chats/transcript-list-rows";
import {
  buildRowSkeleton,
  transcriptPreviewProjection,
} from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import {
  drawRun,
  IDLE,
  ownerRow,
  DAY_ONE,
  asListed,
  turn,
  outsideRow,
  priya,
  post,
  reply,
} from "./courier-outside-folds-support";
import { event } from "./courier-webhook-folds-support";
import {
  foldOutsideActivity,
  type FoldedOutsideRows,
} from "../courier-outside-folds";
import { outsideTurnEvents } from "../outside-events";
import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import {
  parseTileRef,
  serializeTileRef,
} from "@/stores/epics/canvas/tile-schema";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NavigateNestedFocus } from "@/lib/epic-nested-focus-navigation";
import type { ActivityLine } from "@/components/courier/outside-activity";
import {
  activityTabLine,
  useOpenActivityTab,
  useOpenPlaceActivityTab,
  usePublishActivityLines,
  useVisibleActivityLine,
} from "@/components/courier/outside-activity-tab";
import { ActivityTabContext } from "@/components/courier/outside-activity-context";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { ChatOwnerContext } from "@/components/chat/chat-transcript-context";
import { ChatTileSessionContext } from "@/components/chat/chat-tile-session-context";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TranscriptOnScreenContext } from "@/stores/chats/use-transcript-on-screen";
import { createLegacyChatSessionHarness } from "@/stores/chats/__tests__/chat-session-test-support";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import {
  CHAT_A,
  SPEC_A,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { makeOutsideActivityTileRef } from "@/stores/epics/canvas/tile-schema/outside-activity-tile";
import {
  DEFAULT_TILE_PLACEMENT_SETTINGS,
  useSettingsStore,
} from "@/stores/settings/settings-store";

const EPIC_ID = "activity-tab-epic";
const TAB_NAME = "Activity task";
const CHAT_TILE = { ...CHAT_A, id: "reviewer", name: "Reviewer" };
const mobileViewport = vi.hoisted(() => vi.fn(() => false));
const chatHandles: Array<ChatSessionStoreHandle> = [];

const navigateNested = vi.fn<NavigateNestedFocus>((_epicId, _tabId, prepare) =>
  prepare(),
);

vi.mock("@/hooks/epic/use-epic-nested-focus-navigation", () => ({
  useEpicNestedFocusNavigation: () => navigateNested,
}));
vi.mock("@/lib/nested-focus-navigation-ref", () => ({
  readNestedFocusNavigation: () => navigateNested,
}));
vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  isMobileViewport: () => mobileViewport(),
}));

const LINE: ActivityLine = {
  id: "line-one",
  day: 0,
  providers: ["slack"],
  name: "#eng",
  counts: [],
  conversations: [],
  answered: 2,
  unanswered: 5,
  count: 7,
  active: 0,
  failed: 0,
  complete: true,
  replySearchAfter: null,
};

function wrapper(tabId: string) {
  return function ActivityTabProviders(props: {
    readonly children: ReactNode;
  }) {
    return (
      <ActivityTabContext
        value={{
          epicId: EPIC_ID,
          chatId: CHAT_TILE.id,
          instanceId: CHAT_TILE.instanceId,
          hostId: CHAT_TILE.hostId,
        }}
      >
        <EpicViewTabContext value={tabId}>
          <ChatOwnerContext value="viewer-a">
            <CourierSkinContext value>{props.children}</CourierSkinContext>
          </ChatOwnerContext>
        </EpicViewTabContext>
      </ActivityTabContext>
    );
  };
}

function activityPublisherWrapper(
  store: ChatSessionStoreHandle["store"],
  courier: boolean,
) {
  return function ActivityPublisherProviders(props: {
    readonly children: ReactNode;
  }) {
    return (
      <ChatTileSessionContext
        value={{
          epicId: EPIC_ID,
          address: CHAT_TILE.id,
          hostId: CHAT_TILE.hostId,
        }}
      >
        <TranscriptOnScreenContext value={store}>
          <CourierSkinContext value={courier}>
            {props.children}
          </CourierSkinContext>
        </TranscriptOnScreenContext>
      </ChatTileSessionContext>
    );
  };
}

beforeEach(() => {
  window.localStorage.clear();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useSettingsStore.setState({ tilePlacement: DEFAULT_TILE_PLACEMENT_SETTINGS });
  navigateNested.mockClear();
  mobileViewport.mockReturnValue(false);
});

afterEach(() => {
  cleanup();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  for (const handle of chatHandles.splice(0)) handle.dispose();
});

describe("useOpenActivityTab", () => {
  it.each(heldActivityCases)(
    "reopens $scope on a surviving message only from the saved line ($layout, cancel $cancel)",
    async (scenario) => {
      const { before, after, place, rest } = await heldArrivals(scenario);
      const tabId = useEpicCanvasStore
        .getState()
        .openEpicTab(EPIC_ID, TAB_NAME);
      useEpicCanvasStore.getState().openTileInTab(tabId, CHAT_TILE);
      const { result } = renderHook(
        () => ({ all: useOpenActivityTab(), place: useOpenPlaceActivityTab() }),
        {
          wrapper: wrapper(tabId),
        },
      );
      function draw(waitingPersonSends: typeof before) {
        return drawRun([], { ...IDLE, waitingPersonSends }, [], asListed);
      }
      const line = [...draw(before).lines.values()][0];
      expect(line.held).toBe(before.length);
      expect(new Set(line.conversations.map((group) => group.place)).size).toBe(
        scenario.layout === "one channel" ? 1 : 2,
      );
      act(() =>
        place === null
          ? result.current.all(line, "all")
          : result.current.place(line, line.conversations[0]),
      );
      const tile = Object.values(
        useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId ??
          {},
      ).find((item) => item?.type === "outside-activity");
      if (!tile) throw new Error("expected a saved tab");
      const restored = parseTileRef(serializeTileRef(tile));
      if (restored?.type !== "outside-activity")
        throw new Error("expected an activity tab");
      expect(restored.place).toBe(place);
      expect(restored.memberKey).toBe("message-outside-held");
      const found = activityTabLine(draw(after), restored);
      if (rest.length) expect(found?.held).toBe(after.length);
      else expect(found).toBeUndefined();
      const unrelated = draw([{ ...before[0], messageId: "unrelated" }]);
      expect(activityTabLine(unrelated, restored)).toBeUndefined();
    },
  );

  it("opens beside its chat and restores the same scoped tab with the latest filter", () => {
    const tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, TAB_NAME);
    useEpicCanvasStore.getState().openTileInTab(tabId, CHAT_TILE);
    const { result } = renderHook(() => useOpenActivityTab(), {
      wrapper: wrapper(tabId),
    });

    act(() => result.current(LINE, "unanswered"));

    const expected = makeOutsideActivityTileRef({
      epicId: EPIC_ID,
      chatId: "reviewer",
      hostId: CHAT_TILE.hostId,
      ownerUserId: "viewer-a",
      courier: true,
      lineId: LINE.id,
      day: LINE.day,
      place: null,
      name: LINE.name,
      filter: "unanswered",
    });
    const firstCanvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    const firstTile = Object.values(firstCanvas?.tilesByInstanceId ?? {}).find(
      (tile) => tile?.id === expected.id,
    );
    expect(
      collectPanes(firstCanvas?.root ?? null).map((pane) => pane.activeTabId),
    ).toEqual([CHAT_TILE.instanceId, firstTile?.instanceId]);
    expect(firstTile).toMatchObject({ filter: "unanswered", courier: true });

    act(() => result.current(LINE, "answered"));

    const restoredCanvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    const activityTiles = Object.values(
      restoredCanvas?.tilesByInstanceId ?? {},
    ).filter((tile) => tile?.id === expected.id);
    expect(activityTiles).toHaveLength(1);
    expect(activityTiles[0]).toMatchObject({
      id: expected.id,
      filter: "answered",
      ownerUserId: "viewer-a",
      courier: true,
    });
    expect(navigateNested).toHaveBeenCalledTimes(2);
  });

  it("opens another line alongside the list even after its tab moves", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab(EPIC_ID, TAB_NAME);
    store.openTileInTab(tabId, CHAT_TILE);
    const { result } = renderHook(() => useOpenActivityTab(), {
      wrapper: wrapper(tabId),
    });
    const panes = () =>
      collectPanes(
        useEpicCanvasStore.getState().canvasByTabId[tabId]?.root ?? null,
      );
    store.openSidePaneTileInTab(tabId, SPEC_A);
    act(() => result.current(LINE, "all"));
    const [chat, list] = panes();
    expect(list.tabInstanceIds).toHaveLength(2);
    const moved = store.splitPaneEmptyInTab(tabId, chat.id, "horizontal");
    if (!moved || !list.activeTabId)
      throw new Error("Missing list or destination");
    store.moveTabOnTabStrip(tabId, {
      sourcePaneId: list.id,
      tabId: list.activeTabId,
      targetPaneId: moved,
      targetIndex: 0,
    });
    act(() => result.current({ ...LINE, id: "later-line" }, "all"));
    expect(panes()).toHaveLength(3);
    const destination = panes().find((pane) => pane.id === moved);
    expect(destination?.tabInstanceIds).toHaveLength(2);
    expect(destination?.activeTabId).not.toBe(list.activeTabId);
    act(() => result.current(LINE, "all"));
    expect(panes().find((pane) => pane.id === moved)?.activeTabId).toBe(
      list.activeTabId,
    );
  });

  it("keeps the chat visible after a list moves into the chat pane", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab(EPIC_ID, TAB_NAME);
    store.openTileInTab(tabId, CHAT_TILE);
    store.openSidePaneTileInTab(tabId, SPEC_A);
    const { result } = renderHook(() => useOpenActivityTab(), {
      wrapper: wrapper(tabId),
    });
    act(() => result.current(LINE, "all"));
    const [chat, side] = collectPanes(
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.root ?? null,
    );
    if (!side.activeTabId) throw new Error("Missing list");
    store.moveTabOnTabStrip(tabId, {
      sourcePaneId: side.id,
      tabId: side.activeTabId,
      targetPaneId: chat.id,
      targetIndex: 1,
    });
    store.setActiveTileTab(tabId, chat.id, CHAT_TILE.instanceId);
    act(() => result.current({ ...LINE, id: "another-line" }, "all"));
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    const panes = collectPanes(canvas?.root ?? null);
    expect(panes).toHaveLength(2);
    expect(panes[0].activeTabId).toBe(CHAT_TILE.instanceId);
    expect(panes[0].tabInstanceIds).toContain(side.activeTabId);
    expect(canvas?.tilesByInstanceId[panes[1].activeTabId ?? ""]).toMatchObject(
      {
        lineId: "another-line",
      },
    );
  });

  it("uses a single-tile canvas for the phone activity screen", () => {
    mobileViewport.mockReturnValue(true);
    const tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, TAB_NAME);
    useEpicCanvasStore.getState().openTileInTab(tabId, CHAT_TILE);
    const { result } = renderHook(() => useOpenActivityTab(), {
      wrapper: wrapper(tabId),
    });

    act(() => result.current(LINE, "all"));

    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    const panes = collectPanes(canvas?.root ?? null);
    expect(panes).toHaveLength(1);
    const active = panes[0].activeTabId;
    if (!active) throw new Error("The phone has no active tab");
    expect(canvas?.tilesByInstanceId[active]).toMatchObject({
      type: "outside-activity",
      chatId: "reviewer",
      lineId: LINE.id,
      filter: "all",
    });
  });

  it("shares the unchanged matching line only with the same transcript store and view", () => {
    const identity = {
      epicId: EPIC_ID,
      chatId: CHAT_TILE.id,
      hostId: CHAT_TILE.hostId,
      snapshotHostId: CHAT_TILE.hostId,
      userId: "viewer-a",
    };
    const shared = createLegacyChatSessionHarness(identity);
    const other = createLegacyChatSessionHarness({
      ...identity,
      chatId: "different-chat",
    });
    chatHandles.push(shared.handle, other.handle);

    const original = LINE;
    const unrelated: ActivityLine = {
      ...LINE,
      id: "unrelated-live-line",
      name: "#random",
    };
    const publisher = renderHook(
      ({ lines }: { readonly lines: ReadonlyMap<string, ActivityLine> }) =>
        usePublishActivityLines(CHAT_TILE.instanceId, lines, new Map()),
      {
        initialProps: { lines: new Map([[original.id, original]]) },
        wrapper: activityPublisherWrapper(shared.handle.store, true),
      },
    );
    const matchingView = renderHook(() =>
      useVisibleActivityLine(shared.handle.store, true, {
        lineId: original.id,
      }),
    );
    const otherView = renderHook(() =>
      useVisibleActivityLine(shared.handle.store, false, {
        lineId: original.id,
      }),
    );
    const otherStore = renderHook(() =>
      useVisibleActivityLine(other.handle.store, true, { lineId: original.id }),
    );

    expect(matchingView.result.current).toBe(original);
    expect(otherView.result.current).toBeUndefined();
    expect(otherStore.result.current).toBeUndefined();

    publisher.rerender({
      lines: new Map([
        [original.id, original],
        [unrelated.id, unrelated],
      ]),
    });

    expect(matchingView.result.current).toBe(original);
    expect(otherView.result.current).toBeUndefined();
    expect(otherStore.result.current).toBeUndefined();

    publisher.unmount();
    expect(matchingView.result.current).toBeUndefined();
  });
});

function pageActivity(mixed: boolean) {
  const t = DAY_ONE;
  const messages = [
    outsideRow(priya("prev", t)),
    ...(mixed
      ? [
          turn("mixed", t + 1, [
            {
              ...reply("posted-copy", t + 1, "prev"),
              reading: "skippable",
              externalReply: { sendId: "posted-copy", status: "posted" },
            },
          ]),
        ]
      : []),
    ...["ask1", "ask2", "ask3", "ask4"].map((id, i) =>
      outsideRow(priya(id, t + 4 + i)),
    ),
    turn("send", t + 10, [
      post("post", t + 10, "ask4", {
        status: "failed",
        cause: "no_answer",
        dismissed: false,
      }),
    ]),
  ];
  const events = [
    ...(mixed
      ? [
          event("turn.started", "mixed", "prev", t + 1),
          event("turn.completed", "mixed", null, t + 2),
        ]
      : []),
    event("turn.started", "send", "ask4", t + 10),
    event("turn.completed", "send", null, t + 11),
  ];
  const index = buildRowSkeleton(
    { messages, events, chatId: "chat", activeTurnId: null },
    transcriptPreviewProjection,
    null,
  );
  const skeleton = mixed
    ? index
    : index.map(({ outside: _outside, ...entry }) => entry);
  const { listed, rendered } = drawRun(
    messages,
    { events, activeTurn: null },
    [],
    asListed,
  );
  const project = (gap: boolean, opened: ReadonlySet<string>) =>
    foldOutsideActivity({
      rows: listed.map((row, ordinal) => {
        if (gap && ordinal === (mixed ? 1 : 0)) {
          const entry = skeleton[ordinal];
          return {
            kind: "placeholder",
            entry,
            ordinal,
            key: entry.rowId,
            provenance: "index",
          };
        }
        return row.kind === "hydrated" ? { ...row, ordinal } : row;
      }),
      skeleton,
      focused: true,
      turnEvents: outsideTurnEvents(rendered),
      opened,
    });
  const before = project(true, new Set());
  const line = [...before.lines.values()].at(-1);
  if (!line || line.complete) throw new Error("Expected a line after a gap");
  return { line, project };
}

describe.each([false, true])("earlier page with mixed index = %s", (mixed) => {
  it("keeps a failed answer visible without totals on an incomplete line", () => {
    const { line } = pageActivity(mixed);
    expect([line.name, ...line.counts]).toEqual(["#eng", "Not sent"]);
  });

  it("keeps Show all on the same messages when an earlier row joins the line", () => {
    const { line, project } = pageActivity(mixed);
    const before = project(true, new Set([line.id]));
    expect(
      before.rows.some(
        (row) =>
          row.kind === "hydrated" &&
          row.activity?.content.kind === "preview" &&
          row.activity.content.more,
      ),
    ).toBe(true);
    const tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, TAB_NAME);
    useEpicCanvasStore.getState().openTileInTab(tabId, CHAT_TILE);
    const open = renderHook(() => useOpenActivityTab(), {
      wrapper: wrapper(tabId),
    });
    act(() => open.result.current(line, "failed"));
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    const tile = Object.values(canvas?.tilesByInstanceId ?? {}).find(
      (tile) => tile?.type === "outside-activity",
    );
    if (!tile) throw new Error("Expected the activity tab");
    const shared = createLegacyChatSessionHarness({
      epicId: EPIC_ID,
      chatId: CHAT_TILE.id,
      hostId: CHAT_TILE.hostId,
      snapshotHostId: CHAT_TILE.hostId,
      userId: "viewer-a",
    });
    chatHandles.push(shared.handle);
    const publisher = renderHook(
      (view: FoldedOutsideRows) =>
        usePublishActivityLines(CHAT_TILE.instanceId, view.lines, view.targets),
      {
        initialProps: before,
        wrapper: activityPublisherWrapper(shared.handle.store, true),
      },
    );
    const saved = parseTileRef(serializeTileRef(tile));
    if (saved?.type !== "outside-activity")
      throw new Error("Expected a restored activity tab");
    const reader = renderHook(() =>
      useVisibleActivityLine(shared.handle.store, true, saved),
    );
    expect(reader.result.current?.count).toBe(4);
    const after = project(false, new Set());
    publisher.rerender(after);
    const joined = reader.result.current;
    if (!joined) throw new Error("Expected the joined activity");
    expect(joined.count).toBe(5);
    act(() => open.result.current(joined, "all"));
    const reopened = useEpicCanvasStore.getState().canvasByTabId[tabId];
    expect(
      Object.values(reopened?.tilesByInstanceId ?? {}).filter(
        (entry) => entry?.type === "outside-activity",
      ),
    ).toMatchObject([{ instanceId: tile.instanceId, filter: "all" }]);
  });
});

it.each([
  { count: 4, member: 3, tail: 100 },
  { count: 95, member: 94, tail: 100 },
  { count: 95, member: 0, tail: 96 },
])(
  "restores $count arrivals from legacy member $member in bounded pages with only the last twenty bodies",
  ({ count, member, tail }) => {
    const messages = Array.from({ length: tail + 20 }, (_, i) =>
      i === count
        ? ownerRow("u-" + String(i), DAY_ONE + i)
        : outsideRow(priya("u-" + String(i), DAY_ONE + i)),
    );
    const base = hostChat(messages, () => false);
    const chat = {
      ...base,
      entries: base.entries.map(({ outside: _outside, ...entry }) => entry),
    };
    const minor = CHAT_SUBSCRIBE_OUTSIDE_ACTIVITY_MINOR - 1;
    const session = fakeStreams(true, minor);
    const handle = createChatSessionStore({
      ...storeOptions(session),
      transcriptViews: {
        opensIn: "focused",
        streamClientFactory: fakeStreams(true, minor).factory,
      },
    });
    chatHandles.push(handle);
    const stream = streamAt(session, 0);
    deliver(stream, "focused", chat, tail);
    const node = { memberKey: "u-" + String(member), lineId: "" };
    function restore() {
      const { transcriptWindow: window } = handle.store.getState();
      const skeleton = window.skeleton;
      const { rendered } = drawRun(
        window.spans.flatMap((span) =>
          messages.slice(
            span.fromOrdinal,
            span.fromOrdinal + span.rowIds.length,
          ),
        ),
        IDLE,
        [],
        asListed,
      );
      const rows = transcriptListRows({
        window,
        rendered,
        projected: rendered,
        splitLongTurns: true,
        oldHistory: null,
      });
      const folded = foldOutsideActivity({
        rows,
        skeleton,
        focused: true,
        turnEvents: new Map(),
        opened: new Set(),
      });
      const line = activityTabLine(folded, node);
      const demand = activityTabOrdinals(
        line,
        folded.rows,
        skeleton,
        node.memberKey,
      );
      return {
        line,
        waiting:
          !line && activityTabWaiting(rows, demand, window.skeletonComplete),
        demand,
      };
    }
    let current = restore();
    expect(current.waiting).toBe(true);
    expect(current.demand).toEqual([member]);
    let served = 0;
    while (served < messages.length) {
      const release = handle.store
        .getState()
        .holdTranscriptOrdinals(current.demand);
      const request = stream.ranges.at(served);
      if (!request) {
        release();
        break;
      }
      answerAsk(stream, chat, request);
      served++;
      release();
      current = restore();
    }
    expect(current.line).toMatchObject({ count, complete: true });
    expect(stream.ranges.length).toBeLessThanOrEqual(7);
    expect(Math.max(...stream.ranges.map((range) => range.toOrdinal))).toBe(
      count,
    );
    node.lineId = current.line?.id ?? "";
    node.memberKey = "removed";
    expect(restore()).toEqual({ line: undefined, demand: [], waiting: false });
  },
);

function discordActivity() {
  const count = 2500;
  const messages = Array.from({ length: count }, (_, i) =>
    outsideRow({
      ...priya("u-" + String(i), DAY_ONE + i),
      provider: "discord",
    }),
  );
  const chat = hostChat(messages, () => false);
  const minor = CHAT_SUBSCRIBE_OUTSIDE_ACTIVITY_MINOR;
  const session = fakeStreams(true, minor);
  const handle = createChatSessionStore({
    ...storeOptions(session),
    transcriptViews: {
      opensIn: "focused",
      streamClientFactory: fakeStreams(true, minor).factory,
    },
  });
  chatHandles.push(handle);
  const stream = streamAt(session, 0);
  deliver(stream, "focused", chat, count - 20);
  const state = handle.store.getState();
  const skeleton = state.transcriptWindow.skeleton;
  const { rendered } = drawRun(messages.slice(-20), IDLE, [], asListed);
  const rows = transcriptListRows({
    window: state.transcriptWindow,
    rendered,
    projected: rendered,
    splitLongTurns: true,
    oldHistory: null,
  });
  const project = (opened: ReadonlySet<string>) =>
    foldOutsideActivity({
      rows,
      skeleton,
      turnEvents: new Map(),
      opened,
      focused: true,
    });
  const line = [...project(new Set()).lines.values()][0];
  const groups = orderedConversations(line.conversations);
  expect(groups).toHaveLength(count);
  const opened = project(new Set([line.id]));
  const cards = activityOrdinalRange(opened.rows, 0, opened.rows.length);
  expect(cards?.runs).toEqual([{ fromOrdinal: 2497, toOrdinal: 2500 }]);
  state.reportVisibleTranscriptRange(cards);
  expect(stream.ranges).toHaveLength(0);
  return { store: handle.store, groups, stream, chat };
}

describe("Show all with a 1.76 index", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["queueMicrotask"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  it("reads each Discord arrival once in pages while scrolling from newest to oldest", () => {
    const { store, groups, stream, chat } = discordActivity();
    const hold = activityTabDemand(store.getState().holdTranscriptOrdinals);
    let served = 0;
    for (let i = 0; i < groups.length; i += 20) {
      const releases = groups
        .slice(i, i + 20)
        .map((group) => hold(conversationDemand(group, false)));
      vi.runAllTicks();
      if (i > 0) {
        expect(stream.ranges).toHaveLength(served + 1);
        const request = stream.ranges[served++];
        expect(request).toMatchObject({
          fromOrdinal: 2480 - i,
          toOrdinal: 2499 - i,
        });
        answerAsk(stream, chat, request);
      }
      for (const release of releases) release();
      vi.runAllTicks();
    }
    expect(stream.ranges).toHaveLength(124);
    expect(store.getState().heldReadOrdinals).toEqual([]);
  });

  it("waits for adjacent pages, shares a jump across tabs and forgets offscreen rows before late replies", () => {
    const { store, groups, stream, chat } = discordActivity();
    const tab = activityTabDemand(store.getState().holdTranscriptOrdinals);
    const other = activityTabDemand(store.getState().holdTranscriptOrdinals);
    const release = other([1249, 1250]);
    vi.runAllTicks();
    expect(stream.ranges).toMatchObject([
      { fromOrdinal: 1240, toOrdinal: 1259 },
    ]);
    for (let i = 1240; i < groups.length; i++) {
      const leave = tab(conversationDemand(groups[i], false));
      vi.runAllTicks();
      if (i === 1260) expect(stream.ranges).toHaveLength(1);
      leave();
    }
    release();
    vi.runAllTicks();
    expect(store.getState().heldReadOrdinals).toEqual([]);
    expect(stream.ranges).toMatchObject([
      { fromOrdinal: 1240, toOrdinal: 1259 },
      { fromOrdinal: 1200, toOrdinal: 1219 },
    ]);
    for (const request of [...stream.ranges]) answerAsk(stream, chat, request);
    expect(stream.ranges).toHaveLength(2);
  });
});
