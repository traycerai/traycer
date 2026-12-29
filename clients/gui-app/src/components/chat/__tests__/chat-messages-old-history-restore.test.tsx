import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import type { ComponentProps, ReactElement } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  onTestFinished,
} from "vitest";
import * as chatSessionRegistry from "@/lib/registries/chat-session-registry";
import { openRequestSession } from "@/stores/chats/__tests__/request-test-support";
import { HYDRATION_REQUEST_TIMEOUT_MS } from "@/stores/chats/chat-session-store";
import type { ChatOldHistory } from "@traycer/protocol/host/epic/chat-records";
import {
  skeletonEntry,
  span,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import {
  peekSavedChatTabState,
  savedPlaceNamesRow,
  saveChatTabState,
} from "@/stores/chats/chat-tab-state-cache";
import { pendingHydrationRestore } from "@/stores/chats/chat-tab-pending-hydration-restore";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { activityId } from "@/components/courier/outside-fold-open";
import { courierLocalDay } from "@/components/courier/courier-transcript-projection";
import { screenFor } from "@/stores/chats/drawn-screen";
import { activityArrival } from "./chat-activity-navigation-fixtures";
import {
  BOT,
  CUT_AT,
  HOST,
  UNFOLDED,
  bubbleRow,
  cleanUpOldHistoryEnvironment,
  foldToggle,
  installOldHistoryEnvironment,
  mount,
  proseRow,
  rowOf,
  scene,
  sceneIdentity,
  sendTool,
  settle,
  userRow,
} from "./chat-messages-old-history-helpers";
import {
  advanceLegendListTime,
  setLegendListMessageRowHeightOverrides,
  setLegendListViewportSize,
  setLegendListScrollContainerScrollHeightOverride,
  ITEM_HEIGHT_PX,
} from "./legend-list-test-environment";

vi.mock("@/stores/epics/canvas/tile-instance-liveness", () => ({
  isEpicCanvasTileInstanceLive: () => true,
}));

// The rows' own drawing is not the claim here, and the windowed line's rows
// need a host connection the real ones read.
vi.mock("@/components/chat/chat-message", () => ({
  ChatMessage: function MockChatMessage(props: {
    message: ChatMessage;
  }): ReactElement {
    return <div data-testid={`mock-message-${props.message.id}`} />;
  },
}));

/**
 * What the list hands its timeline on its first render, before any effect
 * has run: the real timeline, under a wrapper that records. Whether the mount
 * parks at the tail, and the rows it starts from, are decided there.
 */
const firstRender = vi.hoisted(() => ({
  seen: false,
  currentRowCount: 0,
  parkAtEnd: null as boolean | null,
  firstRowKind: null as string | null,
}));

vi.mock("@/components/chat/chat-timeline", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/components/chat/chat-timeline")>();
  return {
    ...actual,
    ChatTimeline: function RecordingChatTimeline(
      props: ComponentProps<typeof actual.ChatTimeline>,
    ): ReactElement {
      firstRender.currentRowCount = props.rows.length;
      if (!firstRender.seen) {
        firstRender.seen = true;
        firstRender.parkAtEnd = props.initialParkAtEnd ?? false;
        firstRender.firstRowKind = props.rows[0]?.kind ?? null;
      }
      return <actual.ChatTimeline {...props} />;
    },
  };
});

beforeEach(() => {
  firstRender.seen = false;
  firstRender.parkAtEnd = null;
  firstRender.firstRowKind = null;
  installOldHistoryEnvironment();
});

afterEach(() => {
  cleanup();
  cleanUpOldHistoryEnvironment();
  vi.restoreAllMocks();
});

/**
 * An old chat long enough to scroll: twenty old rows, then her first message
 * since (`message-20`, the cut) and ten bubble rows after it.
 */
const OLD_COUNT = 20;
const HER_ROW = `message-${String(OLD_COUNT)}`;
const FOLDED_AT_HER_ROW: ChatOldHistory = {
  version: 1,
  state: "folded",
  messageId: HER_ROW,
  at: CUT_AT,
};

function transcript(): readonly ChatMessage[] {
  const rows: ChatMessage[] = [];
  for (let index = 0; index < OLD_COUNT; index += 1) {
    rows.push(
      index % 2 === 0
        ? userRow(index, `Old question ${String(index)}`, 100 + index)
        : proseRow(index, `Old answer ${String(index)}`, 100 + index, false),
    );
  }
  rows.push(userRow(OLD_COUNT, "Her first message since", CUT_AT));
  for (let index = OLD_COUNT + 1; index < OLD_COUNT + 11; index += 1) {
    rows.push(
      index % 2 === 0
        ? userRow(index, `New question ${String(index)}`, CUT_AT + index)
        : bubbleRow(index, `New reply ${String(index)}`, CUT_AT + index, false),
    );
  }
  return rows;
}

const ROWS = transcript();

/**
 * A browser height cap the transcript's estimated height exceeds, so the list
 * holds a slice of it: a mount seats that slice at the tail, or at the head.
 */
const SLICING_HEIGHT_CAP = 1_500;

/** The windowed line with the skeleton complete: the old rows are named, not held. */
function windowedWithOldRowsCold(): TranscriptWindow {
  return windowOf({
    rowCount: ROWS.length,
    spans: [
      span(
        OLD_COUNT,
        ROWS.slice(OLD_COUNT).map((row) => row.id),
      ),
    ],
    skeleton: ROWS.map((row) => ({
      ...skeletonEntry(row.id),
      createdAt: row.createdAt,
    })),
    skeletonComplete: true,
    invalidated: false,
  });
}

function savePositionOn(
  messageId: string,
  index: number,
  hostId: string | null,
): void {
  saveChatTabState({
    identity: sceneIdentity(hostId),
    mode: "free-scrolling",
    anchorMessageId: messageId,
    anchorIndex: index,
    offset: -12,
  });
}

function scroller(): HTMLElement {
  return screen.getByTestId("chat-messages-scroll");
}

async function letTheRestoreRun(): Promise<void> {
  await settle();
  await settle();
  await act(async () => {
    await advanceLegendListTime(1_500);
  });
}

describe("reopening an old chat whose saved place is in the closed fold", () => {
  it("keeps the fold at the top when the list grows beyond the viewport during restore", async () => {
    savePositionOn("message-12", 12, HOST);
    setLegendListViewportSize(800, 700);
    setLegendListScrollContainerScrollHeightOverride(700);
    mount(scene(FOLDED_AT_HER_ROW, ROWS));
    expect(scroller().scrollHeight).toBe(scroller().clientHeight);

    setLegendListScrollContainerScrollHeightOverride(
      firstRender.currentRowCount * ITEM_HEIGHT_PX + 80,
    );
    await letTheRestoreRun();

    expect(scroller().dataset.scrollMode).toBe("free-scrolling");
    expect(scroller().scrollTop).toBeLessThanOrEqual(2);
    expect(foldToggle().getAttribute("data-state")).toBe("closed");
  });

  it("sets the reader down on the fold, not at the end, on a windowed transcript with a complete skeleton", async () => {
    savePositionOn("message-12", 12, null);

    mount({
      ...scene(FOLDED_AT_HER_ROW, ROWS.slice(OLD_COUNT)),
      transcriptWindow: windowedWithOldRowsCold(),
    });
    await letTheRestoreRun();

    expect(foldToggle().getAttribute("data-state")).toBe("closed");
    expect(scroller().dataset.scrollMode).toBe("free-scrolling");
    expect(scroller().scrollTop).toBeLessThanOrEqual(2);
  });

  it("stops waiting for the row on the legacy line, so opening the fold afterwards does not jump to it", async () => {
    savePositionOn("message-12", 12, HOST);

    mount(scene(FOLDED_AT_HER_ROW, ROWS));
    await letTheRestoreRun();
    expect(scroller().dataset.scrollMode).toBe("free-scrolling");
    expect(scroller().scrollTop).toBeLessThanOrEqual(2);

    fireEvent.click(foldToggle());
    await letTheRestoreRun();

    expect(foldToggle().getAttribute("data-state")).toBe("open");
    expect(scroller().scrollTop).toBeLessThanOrEqual(2);
  });

  it("still restores a saved place below the cut to its row", async () => {
    savePositionOn("message-25", 6, HOST);

    mount(scene(FOLDED_AT_HER_ROW, ROWS));
    await letTheRestoreRun();

    expect(scroller().dataset.scrollMode).toBe("free-scrolling");
    expect(scroller().scrollTop).toBeGreaterThan(400);
  });

  it("still restores a saved place below the cut to its row on the windowed line", async () => {
    savePositionOn("message-25", 6, null);

    mount({
      ...scene(FOLDED_AT_HER_ROW, ROWS.slice(OLD_COUNT)),
      transcriptWindow: windowedWithOldRowsCold(),
    });
    await letTheRestoreRun();

    expect(scroller().dataset.scrollMode).toBe("free-scrolling");
    expect(scroller().scrollTop).toBeGreaterThan(400);
  });
});

it("saves a hidden chat's live scroll position before unmount", async () => {
  savePositionOn("message-12", 12, HOST);

  const reopened = mount(scene(UNFOLDED, ROWS));
  await letTheRestoreRun();
  const node = scroller();
  expect(node.dataset.scrollMode).toBe("free-scrolling");

  reopened.update({ visible: false });
  await settle();
  const previous = peekSavedChatTabState(sceneIdentity(HOST));
  if (previous === null) throw new Error("missing hidden position");

  node.scrollTop += 5;
  cleanup();

  expect(peekSavedChatTabState(sceneIdentity(HOST))).toMatchObject({
    mode: "free-scrolling",
    anchorMessageId: previous.anchorMessageId,
    offset: previous.offset - 5,
  });
});

function completeIndex(
  rows: readonly ChatMessage[],
): Pick<
  TranscriptWindow,
  "rowCount" | "skeleton" | "skeletonComplete" | "invalidated"
> {
  const skeleton = rows.map((row) => ({
    ...skeletonEntry(row.id),
    role: row.role,
    createdAt: row.createdAt,
  }));
  return {
    rowCount: rows.length,
    skeleton,
    skeletonComplete: true,
    invalidated: false,
  };
}

function replacementWindow(
  rows: readonly ChatMessage[],
  complete: boolean,
): TranscriptWindow {
  return windowOf({
    ...completeIndex(rows),
    skeletonComplete: complete,
    invalidated: !complete,
    spans: [
      span(
        0,
        rows.map((row) => row.id),
      ),
    ],
  });
}

for (const width of [390, 1440]) {
  it.each([
    { detailed: true, late: false },
    { detailed: true, late: true },
    { detailed: false, late: false },
    { detailed: false, late: true },
  ])(
    `keeps the activity at the reading edge on a ${String(width)}px view switch (to Detailed=$detailed, late index=$late)`,
    async ({ detailed, late }) => {
      setLegendListViewportSize(width, width === 390 ? 844 : 960);
      const before = Array.from({ length: 20 }, (_, i) =>
        userRow(i, "Before", i),
      );
      const arrivals = Array.from({ length: 400 }, (_, i) => ({
        ...activityArrival(i + 20),
        createdAt: 100,
      }));
      const after = Array.from({ length: 40 }, (_, i) =>
        userRow(i + 420, "After", i + 600),
      );
      const rows = [...before, ...arrivals, ...after];
      setLegendListScrollContainerScrollHeightOverride(
        rows.length * ITEM_HEIGHT_PX + 120,
      );
      const line = activityId(
        courierLocalDay(arrivals[0].createdAt),
        before[19].id,
      );
      const raw = {
        ...sceneIdentity(null),
        tileInstanceId: "instance-fold",
        chatId: BOT,
      };
      const focused = sceneIdentity(null);
      const identity = detailed ? focused : raw;
      const destination = detailed ? raw : focused;
      const source = detailed ? line : arrivals[315].id;
      const key = detailed ? arrivals[0].id : line;
      const full = replacementWindow(rows, true);
      setCourierDetailedView(BOT, !detailed);
      saveChatTabState({
        identity,
        mode: "free-scrolling",
        anchorMessageId: source,
        anchorIndex: detailed ? 20 : 335,
        offset: 0,
      });
      const chat = mount({
        ...scene(null, rows),
        courierSkin: detailed,
        transcriptWindow: full,
      });
      await letTheRestoreRun();
      const top = (id: string) => {
        const el = scroller().querySelector(
          `[data-row-key="${CSS.escape(id)}"]`,
        );
        if (!el) throw new Error(`Missing reading row ${id}`);
        return (
          el.getBoundingClientRect().top -
          scroller().getBoundingClientRect().top
        );
      };
      expect(Math.abs(top(source))).toBeLessThanOrEqual(2);
      act(() => setCourierDetailedView(BOT, detailed));
      const initial = late ? before : rows;
      chat.update({
        courierSkin: !detailed,
        messages: initial,
        transcriptWindow: late ? replacementWindow(initial, false) : full,
      });
      await letTheRestoreRun();
      if (late) {
        chat.update({ messages: rows, transcriptWindow: full });
        await letTheRestoreRun();
      }
      expect(Math.abs(top(key))).toBeLessThanOrEqual(2);
      expect(pendingHydrationRestore(destination)).toBeNull();
      expect(scroller().dataset.scrollMode).toBe("free-scrolling");
    },
  );
}

it.each([
  { kind: "line", late: true, fresh: true },
  { kind: "line", late: false, fresh: false },
  { kind: "line", late: false, fresh: true },
  { kind: "plain message", late: true, fresh: false },
])(
  "restores the same offset in a $kind after a tab switch and a reload during ten arrivals (late=$late, fresh=$fresh)",
  async ({ kind, late, fresh }) => {
    const prefix = [userRow(1, "Start", 1), userRow(2, "Before", 2)];
    const target =
      kind === "line" ? activityArrival(3) : userRow(3, "Read here", 103);
    const tail = Array.from({ length: 14 }, (_, i) =>
      userRow(i + 4, "Later", 104 + i),
    );
    const rows = [...prefix, target, ...tail];
    const key =
      kind === "line"
        ? activityId(courierLocalDay(target.createdAt), prefix[1].id)
        : target.id;
    const identity = sceneIdentity(null);
    savePositionOn(key, prefix.length, null);
    const view = mount({
      ...scene(null, rows),
      transcriptWindow: replacementWindow(rows, true),
    });
    await letTheRestoreRun();
    const read = () =>
      kind === "line"
        ? screen.getAllByTestId("outside-fold")[0].closest("[data-row-key]")
        : rowOf(target.id);
    const top = () => {
      const row = read();
      if (!row) throw new Error("Missing the reading row");
      return (
        row.getBoundingClientRect().top - scroller().getBoundingClientRect().top
      );
    };
    const before = top();
    expect(Math.abs(before + 12)).toBeLessThanOrEqual(2);
    view.update({ visible: false });
    await settle();
    view.update({ visible: true });
    await letTheRestoreRun();
    expect(Math.abs(top() - before)).toBeLessThanOrEqual(2);
    cleanup();
    const saved = peekSavedChatTabState(identity);
    expect(saved?.anchorMessageId).toBe(key);
    expect(savedPlaceNamesRow(saved, target.id)).toBe(true);

    const partial = late ? prefix : rows;
    const screenScope = fresh ? {} : undefined;
    const reopened = mount({
      ...scene(null, partial),
      transcriptWindow: { ...replacementWindow(partial, false), screenScope },
    });
    await letTheRestoreRun();
    if (!late) {
      expect(Math.abs(top() - before)).toBeLessThanOrEqual(2);
      expect(pendingHydrationRestore(identity)).toBeNull();
    } else expect(pendingHydrationRestore(identity)?.anchorMessageId).toBe(key);
    const burst = Array.from({ length: 10 }, (_, i) => activityArrival(i + 40));
    const complete = [
      ...prefix,
      userRow(30, "Loaded boundary", 3),
      target,
      ...tail,
      ...burst,
    ];
    reopened.update({
      messages: complete,
      transcriptWindow: { ...replacementWindow(complete, true), screenScope },
    });
    await letTheRestoreRun();
    expect(Math.abs(top() - before)).toBeLessThanOrEqual(2);
    expect(pendingHydrationRestore(identity)).toBeNull();
  },
);

it.each(["complete", "deleted", "stalled", "disconnected", "moved"])(
  "starts at the saved neighbour while the activity row is missing (%s)",
  async (outcome) => {
    const session = openRequestSession(true);
    session.callbacks().onConnectionStatus("open", null, null, null);
    vi.spyOn(
      chatSessionRegistry,
      "useExistingChatSessionHandle",
    ).mockReturnValue(session.handle);
    onTestFinished(() => session.handle.dispose());
    const before = [userRow(1, "Start", 1), userRow(2, "Before", 2)];
    const target = activityArrival(3);
    const tail = Array.from({ length: 14 }, (_, index) =>
      userRow(index + 4, "Later", index + 110),
    );
    const rows = [...before, ...tail];
    const identity = sceneIdentity(null);
    const key = activityId(courierLocalDay(target.createdAt), before[1].id);
    saveChatTabState({
      identity,
      mode: "free-scrolling",
      anchorMessageId: key,
      anchorIndex: 2,
      offset: -12,
      activityAnchor: { rowId: target.id, part: target.id, cards: false },
      readerAnchorFallbacks: [{ key: tail[0].id, offset: 35 }],
    });
    const view = mount({
      ...scene(null, rows),
      transcriptWindow: replacementWindow(rows, false),
    });
    await letTheRestoreRun();
    const checkNeighbour = () => {
      const neighbour = rowOf(tail[0].id);
      if (!neighbour) throw new Error("Missing neighbour");
      expect(
        Math.abs(
          neighbour.getBoundingClientRect().top -
            scroller().getBoundingClientRect().top -
            35,
        ),
      ).toBeLessThanOrEqual(2);
    };
    checkNeighbour();
    expect(pendingHydrationRestore(identity)?.anchorMessageId).toBe(key);
    if (
      outcome === "disconnected" ||
      outcome === "stalled" ||
      outcome === "deleted"
    ) {
      if (outcome === "disconnected") {
        act(() =>
          session.callbacks().onConnectionStatus("closed", null, null, null),
        );
      } else if (outcome === "deleted") {
        view.update({ transcriptWindow: replacementWindow(rows, true) });
        await letTheRestoreRun();
      } else await advanceLegendListTime(HYDRATION_REQUEST_TIMEOUT_MS);
      checkNeighbour();
      expect(pendingHydrationRestore(identity)).toBeNull();
      return;
    }
    if (outcome === "moved") {
      const node = scroller();
      await act(async () => {
        fireEvent.wheel(node, { deltaY: -200 });
        node.scrollTop = 0;
        fireEvent.scroll(node);
        await advanceLegendListTime(100);
      });
    }
    const complete = [...before, target, ...tail];
    view.update({
      messages: complete,
      transcriptWindow: replacementWindow(complete, true),
    });
    await letTheRestoreRun();
    if (outcome === "moved")
      expect(scroller().scrollTop).toBeLessThanOrEqual(2);
    else {
      const line = screen.getByTestId("outside-fold").closest("[data-row-key]");
      if (!line) throw new Error("Missing line");
      expect(
        Math.abs(
          line.getBoundingClientRect().top -
            scroller().getBoundingClientRect().top +
            12,
        ),
      ).toBeLessThanOrEqual(2);
    }
    expect(pendingHydrationRestore(identity)).toBeNull();
  },
);

it.each(["primary", "fallback"])(
  "restores a bot reader inside a delayed %s reply after a replacement index",
  async (anchor) => {
    const reply = bubbleRow(
      31,
      "A long reply to the person",
      CUT_AT + 31,
      false,
    );
    const rows = [...ROWS, reply];
    const index = completeIndex(rows);
    setLegendListMessageRowHeightOverrides(new Map([[reply.id, 1_600]]));
    saveChatTabState({
      identity: sceneIdentity(null),
      mode: "free-scrolling",
      anchorMessageId: anchor === "primary" ? reply.id : "removed-message",
      anchorIndex: ROWS.length,
      offset: anchor === "primary" ? -240 : -12,
      readerAnchorFallbacks:
        anchor === "primary" ? [] : [{ key: reply.id, offset: -240 }],
    });
    const reopened = mount({
      ...scene(null, ROWS),
      transcriptWindow: windowOf({
        ...index,
        spans: [
          span(
            0,
            ROWS.map((row) => row.id),
          ),
        ],
      }),
    });
    await settle();
    expect(screen.getByTestId("mock-message-message-30")).not.toBeNull();
    expect(screen.queryByTestId(`mock-message-${reply.id}`)).toBeNull();
    expect(pendingHydrationRestore(sceneIdentity(null))?.anchorMessageId).toBe(
      reply.id,
    );

    reopened.update({
      messages: rows,
      transcriptWindow: windowOf({
        ...index,
        spans: [
          span(
            0,
            rows.map((row) => row.id),
          ),
        ],
      }),
    });
    await letTheRestoreRun();
    expect(screen.getByTestId(`mock-message-${reply.id}`)).not.toBeNull();
    const row = rowOf(reply.id);
    if (row === null) throw new Error("the restored reply is not mounted");
    const top =
      row.getBoundingClientRect().top - scroller().getBoundingClientRect().top;
    expect(Math.abs(top + 240)).toBeLessThanOrEqual(2);
    expect(scroller().dataset.scrollMode).toBe("free-scrolling");
  },
);

function coldReplyScene() {
  const ordinal = 28;
  const reply = bubbleRow(ordinal, "Delayed reply", CUT_AT + ordinal, false);
  const rows = [...ROWS.slice(0, ordinal), reply, ...ROWS.slice(ordinal + 1)];
  const withoutReply = rows.filter((row) => row.id !== reply.id);
  const index = completeIndex(rows);
  const before = span(
    0,
    rows.slice(0, ordinal).map((row) => row.id),
  );
  const after = span(
    ordinal + 1,
    rows.slice(ordinal + 1).map((row) => row.id),
  );
  return { ordinal, reply, rows, withoutReply, index, before, after };
}

it("restores a hidden bot reader on a cold reply when the eager gap grows over it", async () => {
  const { ordinal, reply, rows, withoutReply, index, before, after } =
    coldReplyScene();
  setLegendListMessageRowHeightOverrides(new Map([["message-29", 1_200]]));
  const view = mount({
    ...scene(null, withoutReply),
    transcriptWindow: windowOf({ ...index, spans: [before, after] }),
  });
  await letTheRestoreRun();
  expect(scroller().dataset.scrollMode).toBe("following-end");
  view.update({
    scrollRequest: {
      kind: "message",
      messageId: reply.id,
      blockId: null,
      requestId: 71,
    },
  });
  await letTheRestoreRun();
  view.update({ scrollRequest: null });
  expect(
    screen.getByTestId("chat-transcript-placeholder-row").dataset.ordinal,
  ).toBe(String(ordinal));
  await act(async () => {
    const node = scroller();
    fireEvent.wheel(node, { deltaY: 24 });
    node.scrollTop += 24;
    fireEvent.scroll(node);
    await advanceLegendListTime(100);
  });
  await settle();
  expect(scroller().dataset.scrollMode).toBe("free-scrolling");
  // A collapsed tab loses its geometry before the visibility handoff.
  act(() => {
    scroller().scrollTop = 0;
  });
  view.update({ visible: false });
  await settle();
  const saved = peekSavedChatTabState(sceneIdentity(null));
  expect(saved?.anchorMessageId).toBe(reply.id);
  expect(saved?.offset).not.toBe(0);

  view.update({
    transcriptWindow: {
      ...windowOf({
        ...index,
        spans: [before],
        staleSpans: [after],
      }),
      epoch: 2,
    },
  });
  await settle();
  view.update({ visible: true });
  await settle();
  expect(screen.queryByTestId(`mock-message-${reply.id}`)).toBeNull();
  view.update({
    messages: rows,
    transcriptWindow: {
      ...windowOf({
        ...index,
        spans: [
          span(
            0,
            rows.map((row) => row.id),
          ),
        ],
      }),
      epoch: 2,
    },
  });
  await letTheRestoreRun();
  const row = rowOf(reply.id);
  if (row === null || saved === null) {
    throw new Error("the saved reply is not restored");
  }
  const top =
    row.getBoundingClientRect().top - scroller().getBoundingClientRect().top;
  expect(Math.abs(top - saved.offset)).toBeLessThanOrEqual(2);
  expect(scroller().dataset.scrollMode).toBe("free-scrolling");
});

const tool: ChatMessage = {
  ...bubbleRow(31, "", CUT_AT + 31, false),
  segments: [
    { ...sendTool("tool-only", ""), toolName: "Bash", agentMessageSend: null },
  ],
};

async function scrollToLiveListEnd(
  node: HTMLElement,
  readingId: string,
): Promise<void> {
  // In jsdom the scroller normally has a fixed 36,000px content height.
  // Clamp to the live list plus its two 40px spacers, as a browser would.
  const content = rowOf(readingId)?.closest<HTMLElement>(
    '[style*="absolute"]',
  )?.parentElement;
  if (!content) throw new Error("no list content geometry");
  let position = node.scrollTop;
  Object.defineProperties(node, {
    scrollHeight: {
      configurable: true,
      get: () => Number.parseFloat(content.style.height) + 80,
    },
    scrollTop: {
      configurable: true,
      get: () => {
        position = Math.max(
          0,
          Math.min(position, node.scrollHeight - node.clientHeight),
        );
        return position;
      },
      set: (value: number) => {
        position = value;
      },
    },
  });
  await act(async () => {
    node.scrollTop = node.scrollHeight - node.clientHeight;
    fireEvent.scroll(node);
    await advanceLegendListTime(100);
  });
}

it("persists a settled following-end mirror on unmount without reading scroll geometry", async () => {
  mount(scene(null, ROWS));
  await letTheRestoreRun();
  const node = scroller();
  await scrollToLiveListEnd(node, "message-30");
  await settle();
  expect(node.dataset.scrollMode).toBe("following-end");

  let geometryReads = 0;
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
    function (this: HTMLElement): number {
      if (this === node) geometryReads += 1;
      return 500;
    },
  );
  cleanup();
  expect(geometryReads).toBe(0);
  expect(peekSavedChatTabState(sceneIdentity(HOST))?.mode).toBe(
    "following-end",
  );
});

it.each(["refresh", "direct rebase with a tool tail"])(
  "keeps a visible bot reader above a cold reply during a %s",
  async (transition) => {
    const rebase = transition !== "refresh";
    const { ordinal, reply, rows, withoutReply, index, before, after } =
      coldReplyScene();
    const readingId = "message-27";
    const deliveredRows = rebase ? [...rows, tool] : rows;
    setLegendListMessageRowHeightOverrides(new Map([[readingId, 1_200]]));
    const view = mount({
      ...scene(null, withoutReply),
      transcriptWindow: windowOf({ ...index, spans: [before, after] }),
    });
    await letTheRestoreRun();

    const node = scroller();
    const readingTop = (): number => {
      const row = rowOf(readingId);
      if (row === null) throw new Error("the reading reply is not mounted");
      return row.getBoundingClientRect().top - node.getBoundingClientRect().top;
    };
    view.update({
      scrollRequest: {
        kind: "message",
        messageId: readingId,
        blockId: null,
        requestId: 73,
      },
    });
    await letTheRestoreRun();
    view.update({ scrollRequest: null });
    await scrollToLiveListEnd(node, readingId);
    await act(async () => {
      fireEvent.wheel(node, { deltaY: -60 });
      node.scrollTop -= 60;
      fireEvent.scroll(node);
      await advanceLegendListTime(100);
    });
    await settle();
    const offset = readingTop();
    expect(offset).toBeLessThan(0);
    expect(offset).toBeGreaterThan(-1_200);
    expect(node.dataset.scrollMode).toBe("free-scrolling");
    expect(node.scrollHeight - node.clientHeight - node.scrollTop).toBe(60);
    const placeholder = screen.getByTestId("chat-transcript-placeholder-row");
    expect(placeholder.dataset.ordinal).toBe(String(ordinal));
    expect(placeholder.getBoundingClientRect().height).toBeGreaterThan(60);

    view.update({
      transcriptWindow: rebase
        ? {
            ...windowOf({
              rowCount: deliveredRows.length,
              skeleton: [],
              skeletonComplete: false,
              invalidated: false,
              spans: [],
              staleSpans: [before, after],
              carriedSkeleton: index.skeleton,
            }),
            epoch: 2,
          }
        : windowOf({ ...index, spans: [before], staleSpans: [after] }),
    });
    await settle();
    expect(Math.abs(readingTop() - offset)).toBeLessThanOrEqual(2);
    expect(node.dataset.scrollMode).toBe("free-scrolling");
    expect(
      screen
        .queryAllByTestId("chat-transcript-placeholder-row")
        .map((row) => row.dataset.ordinal),
    ).toEqual([String(ordinal)]);

    view.update({
      messages: deliveredRows,
      transcriptWindow: {
        ...windowOf({
          ...completeIndex(deliveredRows),
          spans: [
            span(
              0,
              deliveredRows.map((row) => row.id),
            ),
          ],
        }),
        epoch: rebase ? 2 : 1,
      },
    });
    await letTheRestoreRun();
    expect(screen.getByTestId(`mock-message-${reply.id}`)).not.toBeNull();
    if (rebase)
      expect(screen.queryByTestId(`mock-message-${tool.id}`)).toBeNull();
    expect(Math.abs(readingTop() - offset)).toBeLessThanOrEqual(2);
    expect(node.dataset.scrollMode).toBe("free-scrolling");
  },
);

it("keeps the visible bot tail steady through a void and empty replacement snapshot", async () => {
  const rows = [...ROWS, tool];
  const oldIndex = completeIndex(ROWS);
  const oldSpan = span(
    0,
    ROWS.map((row) => row.id),
  );
  const view = mount({
    ...scene(null, ROWS),
    transcriptWindow: windowOf({ ...oldIndex, spans: [oldSpan] }),
  });
  await letTheRestoreRun();
  const node = scroller();
  await scrollToLiveListEnd(node, "message-30");
  await settle();
  expect(node.dataset.scrollMode).toBe("following-end");
  const settledRow = rowOf("message-30");
  if (settledRow === null) throw new Error("the last row is not mounted");
  const lastRect = settledRow.getBoundingClientRect();
  const viewport = node.getBoundingClientRect();
  expect(lastRect.bottom).toBeGreaterThan(viewport.top);
  expect(lastRect.top).toBeLessThan(viewport.bottom);
  const top = lastRect.top - viewport.top;
  const frames: {
    top: number | null;
    placeholder: boolean;
    mode: string | undefined;
  }[] = [];
  let frameId: number;
  const sample = (): void => {
    const row = rowOf("message-30");
    frames.push({
      top:
        row === null
          ? null
          : row.getBoundingClientRect().top - node.getBoundingClientRect().top,
      placeholder: screen
        .queryAllByTestId("chat-transcript-placeholder-row")
        .some((element) => element.dataset.ordinal === "31"),
      mode: node.dataset.scrollMode,
    });
    frameId = requestAnimationFrame(sample);
  };
  frameId = requestAnimationFrame(sample);
  try {
    view.update({
      transcriptWindow: {
        ...windowOf({
          rowCount: rows.length,
          skeleton: [],
          skeletonComplete: false,
          invalidated: true,
          spans: [],
          staleSpans: [oldSpan],
          carriedSkeleton: oldIndex.skeleton,
        }),
        epoch: 2,
      },
    });
    await settle();
    view.update({
      transcriptWindow: {
        ...windowOf({
          ...completeIndex(rows),
          spans: [],
          staleSpans: [oldSpan],
        }),
        epoch: 2,
      },
    });
    await settle();
    view.update({
      messages: rows,
      transcriptWindow: {
        ...windowOf({
          ...completeIndex(rows),
          spans: [
            span(
              0,
              rows.map((row) => row.id),
            ),
          ],
        }),
        epoch: 2,
      },
    });
    await settle();
  } finally {
    cancelAnimationFrame(frameId);
  }
  expect(frames.length).toBeGreaterThan(1);
  expect(frames.filter((frame) => frame.placeholder)).toEqual([]);
  expect(
    frames.filter(
      (frame) =>
        frame.top === null ||
        Math.abs(frame.top - top) > 2 ||
        frame.mode !== "following-end",
    ),
  ).toEqual([]);
  expect(screen.queryByTestId(`mock-message-${tool.id}`)).toBeNull();
});

describe("the first render of a chat whose saved place is in the closed fold", () => {
  it("does not park at the tail and starts from the fold, on a windowed transcript", () => {
    savePositionOn("message-12", 12, null);

    mount({
      ...scene(FOLDED_AT_HER_ROW, ROWS.slice(OLD_COUNT)),
      transcriptWindow: windowedWithOldRowsCold(),
      heightCap: SLICING_HEIGHT_CAP,
    });

    expect(firstRender.parkAtEnd).toBe(false);
    expect(firstRender.firstRowKind).toBe("fold");
  });

  it("does not park at the tail and starts from the fold, on the legacy line", () => {
    savePositionOn("message-12", 12, HOST);

    mount({ ...scene(FOLDED_AT_HER_ROW, ROWS), heightCap: SLICING_HEIGHT_CAP });

    expect(firstRender.parkAtEnd).toBe(false);
    expect(firstRender.firstRowKind).toBe("fold");
  });

  it("still parks at the tail for a saved place no row names, which the fold does not hold", () => {
    saveChatTabState({
      identity: sceneIdentity(HOST),
      mode: "free-scrolling",
      anchorMessageId: "message-gone",
      anchorIndex: null,
      offset: 0,
    });

    mount(scene(FOLDED_AT_HER_ROW, ROWS));

    expect(firstRender.parkAtEnd).toBe(true);
  });
});

it("shows the first arrivals as one line while the original ordinary screen has a gap", async () => {
  const screenScope = {};
  const first = userRow(0, "First", 1);
  const last = userRow(1, "Last", 2);
  const prior = [first, last];
  const view = mount({
    ...scene(null, prior),
    transcriptWindow: { ...replacementWindow(prior, true), screenScope },
  });
  await letTheRestoreRun();
  expect(screenFor(screenScope, sceneIdentity(null))?.hasActivity).toBe(false);
  const arrivals = [activityArrival(2), activityArrival(3)];
  const next = [last, ...arrivals];
  view.update({
    messages: next,
    transcriptWindow: {
      ...windowOf({
        rowCount: 4,
        skeleton: [],
        spans: [
          span(
            1,
            next.map((row) => row.id),
          ),
        ],
        skeletonComplete: false,
        invalidated: true,
      }),
      screenScope,
    },
  });
  await letTheRestoreRun();
  expect(screen.queryAllByTestId("outside-fold")).toHaveLength(1);
  for (const arrival of arrivals) expect(rowOf(arrival.id)).toBeNull();
});

it.each([1, 10])(
  "keeps the timeline slice and fold position through %i arrivals under a height cap",
  async (count) => {
    const screenScope = {};
    const prefix = Array.from({ length: 200 }, (_, i) =>
      userRow(i, "Earlier", i),
    );
    const tail = userRow(222, "Last", 400);
    const first = activityArrival(201);
    const prior = [...prefix, first, tail];
    const burst = Array.from({ length: count }, (_, i) =>
      activityArrival(i + 202),
    );
    const next = [...prefix, first, ...burst, tail];
    const view = mount({
      ...scene(null, prior),
      heightCap: SLICING_HEIGHT_CAP,
      transcriptWindow: { ...replacementWindow(prior, true), screenScope },
    });
    await letTheRestoreRun();
    const saved = screenFor(screenScope, sceneIdentity(null));
    expect(saved?.hasActivity).toBe(true);
    const before = firstRender.currentRowCount;
    expect(before).toBeLessThan(prior.length);
    const top = () => {
      const row = screen.getByTestId("outside-fold").closest("[data-row-key]");
      if (!row) throw new Error("Missing activity line");
      return (
        row.getBoundingClientRect().top - scroller().getBoundingClientRect().top
      );
    };
    const y = top();
    // The first slice names the old line. The later one will identify
    // the arrivals placed between that line and the already loaded tail.
    const start = prefix.length + 1;
    view.update({
      transcriptWindow: {
        ...windowOf({
          rowCount: next.length,
          skeleton: completeIndex(prior).skeleton.slice(0, start),
          skeletonComplete: false,
          invalidated: false,
          spans: [
            span(
              0,
              prior.slice(0, start).map((row) => row.id),
            ),
            span(next.length - 1, [tail.id]),
          ],
        }),
        screenScope,
      },
    });
    await settle();
    expect(firstRender.currentRowCount).toBe(before);
    expect(Math.abs(top() - y)).toBeLessThanOrEqual(2);
    for (const complete of [false, true]) {
      view.update({
        messages: next,
        transcriptWindow: { ...replacementWindow(next, complete), screenScope },
      });
      await letTheRestoreRun();
      const current = screenFor(screenScope, sceneIdentity(null));
      expect(current?.token === saved?.token).toBe(!complete);
      expect(firstRender.currentRowCount).toBe(before);
      expect(Math.abs(top() - y)).toBeLessThanOrEqual(2);
    }
  },
);
