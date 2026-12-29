import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import {
  bubbleRow,
  cleanUpOldHistoryEnvironment,
  installOldHistoryEnvironment,
  mount,
  rowOf,
  scene,
  settle,
} from "./chat-messages-old-history-helpers";
import {
  advanceLegendListTime,
  setLegendListMessageRowHeightOverrides,
  setLegendListScrollContainerScrollHeightOverride,
  ITEM_HEIGHT_PX,
} from "./legend-list-test-environment";

import type { ChatMessage } from "@/stores/composer/chat-store";
import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import {
  applySkeletonChunk,
  emptyTranscriptWindow,
  installTurnPublication,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import type {
  TurnPublication,
  TurnSelection,
} from "@/stores/chats/turn-records";
import {
  transcriptListRows,
  type OldHistoryFold,
} from "@/stores/chats/transcript-list-rows";
import {
  model,
  skeletonEntry,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import { turnMessage } from "@/stores/chats/__tests__/range-record-fixtures";
import {
  forgetChatScreens,
  rememberDrawnScreen,
  retireDrawnRows,
  screenFor,
} from "@/stores/chats/drawn-screen";
import { heldPresentation } from "../drawn-transcript-screen";

const identity = { epicId: "e", chatId: "c", tileInstanceId: "manifest-tile" };
function group(
  id: string,
  afterRowId: string | null,
  rows: [string, number | null][],
): TurnSelection {
  const entry = {
    record: turnMessage(id, id),
    bytes: 100,
    tag: "10",
    servedAt: 1,
    touchedAt: 1,
  };
  return {
    manifest: {
      turnId: "t/" + id,
      terminal: false,
      state: "present",
      order: [{ kind: "message", id, tag: entry.tag }],
      placement: {
        epoch: 0,
        indexRevision: null,
        afterRowId,
        rows: rows.map(([rowId, ordinal]) => ({
          rowId,
          ordinal,
          hidden: false,
          context: {},
        })),
      },
    },
    entries: () => [entry],
    get: (key) => (key.kind === "message" && key.id === id ? entry : undefined),
  };
}
function publish(groups: TurnSelection[], frozen: string[]): TurnPublication {
  return {
    published: new Map(groups.map((g) => [g.manifest.turnId, g])),
    frozen: new Set(frozen),
    linked: new Map(),
    staged: [],
    transferBytes: 0,
  };
}
function draw(
  window: TranscriptWindow,
  rendered: ChatMessage[],
  oldHistory: OldHistoryFold | null,
) {
  return transcriptListRows({
    window,
    rendered,
    splitLongTurns: true,
    oldHistory,
  });
}
const a = group("a", null, [["a", 0]]);
const b = group("b", "a", [["b", 1]]);
const pending = {
  ...model("pending"),
  role: "user" as const,
  persistentMessageId: null,
  statusLabel: "Sending",
};
afterEach(() => forgetChatScreens("e", "c"));

describe("published transcript screen", () => {
  it("seats unindexed slices at their anchor before pending sends and leaves them there when pending disappears", () => {
    const split = group("split", "a", [
      ["p0", null],
      ["steer", null],
      ["p1", null],
    ]);
    const window = installTurnPublication(
      { ...emptyTranscriptWindow(), rowCount: 2 },
      publish([b, split, a], []),
    );
    const models = ["a", "b", "p0", "steer", "p1"].map(model);
    const rows = draw(window, [pending, ...models], null);
    expect(rows.map((row) => row.key)).toEqual([
      "a",
      "p0",
      "steer",
      "p1",
      "b",
      "pending",
    ]);
    expect(draw(window, models, null).map((row) => row.key)).toEqual([
      "a",
      "p0",
      "steer",
      "p1",
      "b",
    ]);
    expect(rows.map((row) => row.ordinal)).toEqual([
      0,
      null,
      null,
      null,
      1,
      null,
    ]);
  });

  it("keeps the exact picture through final index and releases it on publication even when text is equal", () => {
    const owner = {};
    const start = installTurnPublication(
      { ...emptyTranscriptWindow(), screenScope: owner, rowCount: 2 },
      publish([a, b], []),
    );
    const original = model("a");
    const initial = draw(start, [original, model("b"), pending], null);
    rememberDrawnScreen({
      window: start,
      owner,
      identity,
      rows: initial,
      first: 0,
      last: 2,
      epoch: 0,
      atEnd: true,
    });
    const repairing = installTurnPublication(start, publish([a, b], ["t/a"]));
    const indexed = applySkeletonChunk(repairing, {
      epoch: 0,
      fromOrdinal: 0,
      isFinal: true,
      entries: [skeletonEntry("new"), skeletonEntry("b")],
    });
    retireDrawnRows(owner, (id) => id === "a");
    const currentB = model("b");
    const rendered = [model("a"), currentB];
    const project = (
      window: TranscriptWindow,
      oldHistory: OldHistoryFold | null,
    ) =>
      heldPresentation({
        owner,
        identity,
        window,
        rows: draw(window, rendered, oldHistory),
        rendered,
      });
    const held = project(indexed, null);
    expect(indexed.skeletonComplete).toBe(true);
    expect(held?.rows.map((row) => row.key)).toEqual(["a", "b"]);
    const first = held?.rows[0];
    const second = held?.rows[1];
    expect(first?.kind === "hydrated" && first.model).toBe(original);
    expect(second?.kind === "hydrated" && second.model).toBe(currentB);
    const omitted = heldPresentation({
      owner,
      identity,
      window: indexed,
      rows: draw(indexed, [currentB], null),
      rendered: [currentB],
    });
    expect(omitted?.rows.map((row) => row.key)).toEqual(["a", "b"]);
    expect(
      project(indexed, { cut: { kind: "fold", before: 2000 }, open: false }),
    ).toBeNull();
    const replacement = group("a", null, [["new", 0]]);
    const done = installTurnPublication(indexed, publish([replacement, b], []));
    expect(project(done, null)).toBeNull();
    expect(
      draw(done, [model("new"), currentB], null).map((row) => row.key),
    ).toEqual(["new", "b"]);
    const again = installTurnPublication(
      done,
      publish([replacement, b], ["t/a"]),
    );
    expect(project(again, null)).toBeNull();
    forgetChatScreens("e", "c");
    expect(screenFor(owner, identity)).toBeUndefined();
    expect(project(indexed, null)).toBeNull();
  });
});
describe("mounted manifest timeline", () => {
  beforeEach(installOldHistoryEnvironment);
  afterEach(() => {
    cleanup();
    cleanUpOldHistoryEnvironment();
    vi.restoreAllMocks();
  });
  it.each([true, false])(
    "preserves the row top through a repair with follow=%s",
    async (following) => {
      const messages = Array.from({ length: 20 }, (_, i) =>
        bubbleRow(i, "reply " + String(i), 1000 + i, false),
      );
      const ids = messages.map((message) => message.id);
      const groups = ids.map((id, i) =>
        group(id, ids[i - 1] ?? null, [[id, i]]),
      );
      const height = messages.length * ITEM_HEIGHT_PX + 80;
      setLegendListScrollContainerScrollHeightOverride(height);
      const start = installTurnPublication(
        {
          ...emptyTranscriptWindow(),
          rowCount: ids.length,
          skeleton: ids.map(skeletonEntry),
          skeletonComplete: true,
        },
        publish(groups, []),
      );
      const mounted = mount({
        ...scene(null, messages),
        transcriptWindow: start,
      });
      await settle();
      await act(async () => {
        await advanceLegendListTime(1500);
      });
      const node = screen.getByTestId("chat-messages-scroll");
      const readTop = () => {
        const el = rowOf("message-16");
        if (!el) throw new Error("Lost reading row");
        return (
          el.getBoundingClientRect().top - node.getBoundingClientRect().top
        );
      };
      const repair = installTurnPublication(
        start,
        publish(groups, ["t/message-16"]),
      );
      const before = readTop();
      mounted.update({ transcriptWindow: repair });
      await settle();
      expect(readTop()).toBe(before);
      const click = () => {
        const row = rowOf("message-16");
        if (!row) throw new Error("No action target");
        const action = document.createElement("button");
        row.append(action);
        const pressed = vi.fn();
        action.addEventListener("click", pressed);
        fireEvent.click(action);
        action.remove();
        return pressed.mock.calls.length;
      };
      expect(click()).toBe(0);
      if (!following) {
        await act(async () => {
          fireEvent.wheel(node, { deltaY: -95 });
          node.scrollTop -= 95;
          fireEvent.scroll(node);
          await advanceLegendListTime(100);
        });
        await settle();
        expect(readTop()).toBeGreaterThan(before);
      }
      const top = readTop();
      expect(top).toBeGreaterThanOrEqual(0);
      expect(top).toBeLessThan(node.clientHeight);
      const replaced = installTurnPublication(repair, publish(groups, []));
      mounted.update({ transcriptWindow: replaced });
      await settle();
      expect(readTop()).toBe(top);
      expect(click()).toBe(1);
      const above = rowOf("message-10");
      if (!above) throw new Error("Expected an overscanned row");
      expect(above.getBoundingClientRect().bottom).toBeLessThanOrEqual(
        node.getBoundingClientRect().top,
      );
      const initialScroll = node.scrollTop;
      setLegendListMessageRowHeightOverrides(
        new Map([["message-10", ITEM_HEIGHT_PX + 120]]),
      );
      setLegendListScrollContainerScrollHeightOverride(height + 120);
      mounted.update({
        messages: messages.map((m, i) =>
          i === 10 ? bubbleRow(i, "reply expanded", m.createdAt, false) : m,
        ),
      });
      await settle();
      expect(node.dataset.scrollMode).toBe(
        following ? "following-end" : "free-scrolling",
      );
      expect(node.scrollTop - initialScroll).toBeCloseTo(120, 0);
      expect(readTop()).toBeCloseTo(top, 0);
    },
  );
});
