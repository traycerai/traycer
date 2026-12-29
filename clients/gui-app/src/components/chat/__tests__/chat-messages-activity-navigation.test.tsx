import {
  act,
  cleanup,
  fireEvent,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import {
  skeletonEntry,
  span,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { evictActivityGroupOpenStores } from "@/stores/chats/activity-group-open-store-core";
import {
  advanceLegendListFrames,
  advanceLegendListTime,
  setLegendListMessageRowHeightOverrides,
  setLegendListViewportSize,
  setLegendListScrollContainerScrollHeightOverride,
  ITEM_HEIGHT_PX,
} from "./legend-list-test-environment";
import {
  activityArrival,
  activityNote,
  activityPost,
  indexedIssue,
  ROWS_BEFORE_ACTIVITY,
} from "./chat-activity-navigation-fixtures";
import {
  BOT,
  CUT_AT,
  FOLDED,
  EPIC_ID,
  cleanUpOldHistoryEnvironment,
  installOldHistoryEnvironment,
  mount,
  railEntries,
  rowOf,
  scene,
  sceneIdentity,
  scrollAwayFromEnd,
  settle,
  sendTool,
  userRow,
} from "./chat-messages-old-history-helpers";

beforeEach(installOldHistoryEnvironment);
afterEach(() => {
  cleanup();
  useThreadReadStore.setState({ byChatId: {} });
  cleanUpOldHistoryEnvironment();
  evictActivityGroupOpenStores([sceneIdentity(null).tileInstanceId]);
});

describe("revealing activity inside the chat", () => {
  const arrivals = Array.from({ length: 6 }, (_, index) =>
    activityArrival(index),
  );

  it.each(
    [
      { width: 390, height: 844 },
      { width: 1440, height: 900 },
    ].flatMap((size) => [1, 2, 598].map((count) => ({ ...size, count }))),
  )(
    "fills a $width x $height screen and scrolls both ways after the index folds the tail ($count last)",
    async ({ width, height, count }) => {
      setLegendListViewportSize(width, height);
      const earlier = Array.from({ length: 598 }, (_, i) =>
        activityArrival(i + 30),
      );
      const events = Array.from({ length: count }, (_, i) =>
        activityArrival(i + 700),
      );
      const question = userRow(650, "What changed?", 750);
      const all = [...ROWS_BEFORE_ACTIVITY, ...earlier, question, ...events];
      const skeleton = all.map((row): RowSkeletonEntry => ({
        ...(row.externalMessage ? indexedIssue(row) : skeletonEntry(row.id)),
        role: "user",
        createdAt: row.createdAt,
        focusedClass: "drawn",
      }));
      const tail = all.slice(-20);
      const tailSpan = span(
        all.length - tail.length,
        tail.map((row) => row.id),
      );
      const base = { rowCount: all.length, invalidated: false };
      const focused = { ruleVersion: 1 };
      const view = mount({
        ...scene(null, tail),
        heightCap: 16777216,
        transcriptWindow: {
          ...windowOf({
            ...base,
            spans: [tailSpan],
            skeleton: [],
            skeletonComplete: false,
          }),
          focused,
        },
      });
      await settle();
      setLegendListScrollContainerScrollHeightOverride(
        (ROWS_BEFORE_ACTIVITY.length + 3) * ITEM_HEIGHT_PX,
      );
      view.update({
        messages: [
          ...ROWS_BEFORE_ACTIVITY,
          ...(tail.includes(question) ? [] : [question]),
          ...tail,
        ],
        transcriptWindow: {
          ...windowOf({
            ...base,
            spans: [
              span(
                0,
                ROWS_BEFORE_ACTIVITY.map((row) => row.id),
              ),
              ...(tail.includes(question)
                ? []
                : [
                    span(ROWS_BEFORE_ACTIVITY.length + earlier.length, [
                      question.id,
                    ]),
                  ]),
              tailSpan,
            ],
            skeleton,
            skeletonComplete: true,
          }),
          focused,
        },
      });
      await settle();
      expect(rowOf("message-21")).not.toBeNull();
      expect(rowOf(question.id)).not.toBeNull();
      fireEvent.wheel(screen.getByTestId("chat-messages-scroll"), {
        deltaY: -2000,
      });
      await scrollAwayFromEnd();
      await settle();
      expect(rowOf("message-0")).not.toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Jump to latest" }));
      await settle();
      expect(rowOf(question.id)).not.toBeNull();
      expect(
        screen.getAllByTestId("outside-fold").at(-1)?.textContent,
      ).toContain(String(count));
    },
  );

  it("holds a reader inside the same row when the line above opens, grows and gains older history", async () => {
    const reading = userRow(12, "Reading here", 200);
    setLegendListMessageRowHeightOverrides(new Map([[reading.id, 1_200]]));
    const tail = Array.from({ length: 12 }, (_, index) =>
      userRow(20 + index, "Later", 300 + index),
    );
    const view = mount(scene(null, [arrivals[1], reading, ...tail]));
    await settle();
    const node = screen.getByTestId("chat-messages-scroll");
    await act(async () => {
      fireEvent.wheel(node, { deltaY: -400 });
      node.scrollTop = 212;
      fireEvent.scroll(node);
      await advanceLegendListTime(100);
    });
    await settle();
    const readingTop = () => {
      const row = rowOf(reading.id);
      if (!row) throw new Error("The reading row was lost");
      return row.getBoundingClientRect().top - node.getBoundingClientRect().top;
    };
    const offset = readingTop();
    expect(node.dataset.scrollMode).toBe("free-scrolling");
    expect(offset).toBeLessThan(0);
    expect(offset).toBeGreaterThan(-1_200);
    fireEvent.click(
      within(screen.getByTestId("outside-fold")).getByRole("button"),
    );
    await settle();
    expect(Math.abs(readingTop() - offset)).toBeLessThanOrEqual(2);
    view.update({ messages: [arrivals[1], arrivals[2], reading, ...tail] });
    await settle();
    expect(Math.abs(readingTop() - offset)).toBeLessThanOrEqual(2);
    view.update({
      messages: [userRow(10, "Older", 80), ...arrivals, reading, ...tail],
    });
    await settle();
    expect(Math.abs(readingTop() - offset)).toBeLessThanOrEqual(2);
    // The expanded line can now be outside the list's mounted window.
    await scrollAwayFromEnd();
    await settle();
    expect(
      within(screen.getByTestId("outside-fold"))
        .getByRole("button")
        .getAttribute("aria-expanded"),
    ).toBe("true");
  });

  it("opens the conversation beyond the preview for a message link", async () => {
    const tail = Array.from({ length: 22 }, (_, i) =>
      userRow(i + 6, "Later", 200 + i),
    );
    const view = mount(scene(null, [...arrivals, ...tail]));
    await settle();
    const scroller = screen.getByTestId("chat-messages-scroll");
    const start = scroller.scrollTop;
    expect(rowOf("message-0")).toBeNull();
    view.update({
      scrollRequest: {
        kind: "message",
        messageId: "message-0",
        blockId: null,
        requestId: 1,
      },
    });
    await settle();
    expect(scroller.scrollTop).toBeLessThan(start);
    expect(rowOf("message-0")?.textContent).toContain("Incident 0");
    expect(rowOf("message-1")).toBeNull();
  });

  it("opens old history before resolving activity for a link", async () => {
    const view = mount(
      scene(FOLDED, [arrivals[0], activityNote(1), userRow(2, "Now", CUT_AT)]),
    );
    await settle();
    expect(screen.getByTestId("old-history-fold")).toBeTruthy();
    expect(rowOf("message-0")).toBeNull();
    view.update({
      scrollRequest: {
        kind: "message",
        messageId: "message-0",
        blockId: null,
        requestId: 4,
      },
    });
    await settle();
    expect(rowOf("message-0")?.textContent).toContain("Incident 0");
  });

  it("opens the answer's conversation for a quote", async () => {
    const view = mount(scene(null, [...arrivals, activityNote(6)]));
    await settle();
    expect(rowOf("message-6")).toBeNull();
    view.update({
      scrollRequest: {
        kind: "message",
        messageId: "message-6",
        blockId: "diagnosis",
        requestId: 2,
        glide: "conversation",
      },
    });
    await settle();
    expect(rowOf("message-6")?.textContent).toContain("A note for you");
    expect(rowOf("message-0")).not.toBeNull();
  });

  it("lists what people wrote, not events, and reveals a folded message", async () => {
    mount(
      scene(null, [
        arrivals[0],
        activityPost(1),
        ...arrivals.slice(2),
        userRow(6, "My question", 200),
      ]),
    );
    await settle();
    expect(railEntries()).toEqual(["Incident 1", "My question"]);
    const rail = within(screen.getByTestId("chat-turn-minimap-card"));
    fireEvent.click(rail.getByText("Incident 1"));
    await settle();
    expect(rowOf("message-1")).not.toBeNull();
    expect(rowOf("message-0")).toBeNull();
  });

  it.each(["bot", "agent"])(
    "opens the hidden %s reply from New only when requested",
    async (kind) => {
      const view = mount({
        ...scene(null, [
          activityArrival(0),
          activityNote(1),
          userRow(2, "Later", 150),
        ]),
        visible: false,
      });
      const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
      if (!handle) throw new Error("Expected an open task");
      handle.store.setState((state) => ({
        chats: {
          ...state.chats,
          byId: {
            ...state.chats.byId,
            [BOT]: {
              ...state.chats.byId[BOT],
              updatedAt: 200,
              chatKind: kind === "bot" ? "bot" : "agent",
            },
          },
        },
      }));
      useThreadReadStore.setState({ byChatId: { [BOT]: { lastSeenAt: 105 } } });
      view.update({ courierSkin: kind === "agent" });
      await settle();
      view.update({ courierSkin: kind === "bot", visible: true });
      await settle();
      expect(screen.getByRole("button", { name: "New" })).toBeTruthy();
      fireEvent.click(
        within(screen.getByTestId("outside-fold")).getByRole("button"),
      );
      await settle();
      expect(rowOf("message-1")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "New" }));
      await settle();
      expect(rowOf("message-1")?.textContent).toContain("A note for you");
      expect(screen.queryByRole("button", { name: "New" })).toBeNull();
    },
  );

  it.each(["minimap", "link", "old-history link"])(
    "holds a cold %s target until its own row mounts, then releases it",
    async (source) => {
      const tail = userRow(6, "My question", CUT_AT);
      const target = activityPost(0);
      const skeleton = [target, ...arrivals.slice(1)].map(indexedIssue);
      skeleton.push({
        ...skeletonEntry(tail.id),
        createdAt: CUT_AT,
        role: "user",
        outside: { kind: "end" },
      });
      const window = (loaded: boolean) =>
        windowOf({
          rowCount: skeleton.length,
          skeleton,
          skeletonComplete: true,
          invalidated: false,
          spans: loaded
            ? [span(0, [target.id]), span(6, [tail.id])]
            : [span(6, [tail.id])],
        });
      const release = vi.fn();
      const hold = vi.fn(() => release);
      const view = mount({
        ...scene(
          source === "old-history link"
            ? { version: 1, state: "folded", messageId: tail.id, at: CUT_AT }
            : null,
          [tail],
        ),
        transcriptWindow: window(false),
        holdTranscriptOrdinal: hold,
      });
      await settle();
      if (source === "old-history link")
        expect(screen.getByTestId("old-history-fold")).toBeTruthy();
      if (source !== "minimap") {
        view.update({
          scrollRequest: {
            kind: "message",
            messageId: "message-0",
            blockId: null,
            requestId: 5,
          },
        });
      } else {
        expect(railEntries()).toContain("Incident 0");
        fireEvent.click(
          within(screen.getByTestId("chat-turn-minimap-card")).getByText(
            "Incident 0",
          ),
        );
      }
      await settle();
      expect(hold).toHaveBeenCalledWith(0);
      expect(release).not.toHaveBeenCalled();
      expect(rowOf("message-0")).toBeNull();
      view.update({
        messages: [target, tail],
        transcriptWindow: window(true),
      });
      await settle();
      expect(rowOf("message-0")?.textContent).toContain("Incident 0");
      for (let i = 0; i < 90 && release.mock.calls.length === 0; i++)
        await advanceLegendListFrames(1);
      expect(release).toHaveBeenCalledTimes(1);
    },
  );

  it("targets only the second note across a visible send in one turn", async () => {
    const twoNotes = {
      ...activityNote(1),
      segments: [
        ...activityNote(1).segments,
        { ...sendTool("important", "Please review"), startedAt: 111 },
        ...activityNote(1).segments.map((segment) => ({
          ...segment,
          id: "second",
        })),
      ],
    };
    const view = mount(scene(null, [activityArrival(0), twoNotes]));
    await settle();
    expect(screen.getAllByTestId("outside-fold")).toHaveLength(2);
    view.update({
      scrollRequest: {
        kind: "message",
        messageId: twoNotes.id,
        blockId: "second",
        requestId: 3,
      },
    });
    await settle();
    expect(
      screen
        .getAllByTestId("outside-fold")
        .map((head) =>
          within(head).getByRole("button").getAttribute("aria-expanded"),
        ),
    ).toEqual(["false", "true"]);
    expect(screen.getByText("A note for you")).toBeTruthy();
  });
});
