import {
  act,
  cleanup,
  fireEvent,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { outsideArrival } from "@traycer/protocol/persistence/chat-transcript/outside-activity";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import {
  skeletonEntry,
  span,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import type { ChatMessage } from "@/stores/composer/chat-store";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { evictActivityGroupOpenStores } from "@/stores/chats/activity-group-open-store-core";
import {
  asListed,
  DAY_ONE,
  drawRun,
  outsideRow,
  post,
  priya,
  turn,
} from "@/components/courier/__tests__/courier-outside-folds-support";
import { event } from "@/components/courier/__tests__/courier-webhook-folds-support";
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
} from "./chat-activity-navigation-fixtures";
import {
  BOT,
  CUT_AT,
  FOLDED,
  EPIC_ID,
  cleanUpOldHistoryEnvironment,
  installOldHistoryEnvironment,
  mount,
  newReplyPillShown,
  railEntries,
  bubbleRow,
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

function indexedIssue(row: ChatMessage): RowSkeletonEntry {
  if (!row.externalMessage) throw new Error("Missing issue");
  const outside = outsideArrival(row.externalMessage, row.id, "unknown");
  if (!outside) throw new Error("Missing arrival");
  return {
    ...skeletonEntry(row.id),
    role: "user",
    preview: row.content,
    outside,
  };
}

describe("revealing activity inside the chat", () => {
  const arrivals = Array.from({ length: 6 }, (_, index) =>
    activityArrival(index),
  );

  const beforeActivity = Array.from({ length: 22 }, (_, index) =>
    userRow(index, "Before", index),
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
      const all = [...beforeActivity, ...earlier, question, ...events];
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
        (beforeActivity.length + 3) * ITEM_HEIGHT_PX,
      );
      view.update({
        messages: [
          ...beforeActivity,
          ...(tail.includes(question) ? [] : [question]),
          ...tail,
        ],
        transcriptWindow: {
          ...windowOf({
            ...base,
            spans: [
              span(
                0,
                beforeActivity.map((row) => row.id),
              ),
              ...(tail.includes(question)
                ? []
                : [
                    span(beforeActivity.length + earlier.length, [question.id]),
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

  it.each(["checking", "failed", "posted"] as const)(
    "announces a channel answer only after delivery (%s)",
    async (status) => {
      const view = mount(scene(null, beforeActivity));
      await settle();
      await scrollAwayFromEnd();
      await settle();
      const arrival = outsideRow(priya("ask", DAY_ONE));
      function completed(delivery: "posted" | "checking" | "failed") {
        const answer = post("answer", DAY_ONE + 1, "ask", {
          status: delivery,
          cause: delivery === "failed" ? "no_answer" : null,
          dismissed: false,
        });
        return drawRun(
          [arrival, turn("a", DAY_ONE + 1, [answer])],
          {
            events: [
              event("turn.started", "a", "ask", DAY_ONE + 1),
              event("turn.completed", "a", null, DAY_ONE + 2),
            ],
            activeTurn: null,
          },
          [],
          asListed,
        ).rendered;
      }
      const rendered = completed(status);
      view.update({ messages: [...beforeActivity, rendered[0]] });
      await settle();
      const activity = "New activity, jump to latest";
      expect(screen.getByRole("button", { name: activity })).toBeTruthy();
      view.update({ messages: [...beforeActivity, ...rendered] });
      await settle();
      const name = status === "posted" ? "New reply, jump to latest" : activity;
      expect(screen.getByRole("button", { name })).toBeTruthy();
      if (status === "checking") {
        view.update({ messages: [...beforeActivity, ...completed("posted")] });
        await settle();
        expect(newReplyPillShown()).toBe(true);
      }
    },
  );

  it("marks arrivals as activity until a reply arrives, then keeps the reply visible", async () => {
    const view = mount(scene(null, beforeActivity));
    await settle();
    await scrollAwayFromEnd();
    expect(screen.getByRole("button", { name: "Jump to latest" })).toBeTruthy();

    const one = [...beforeActivity, activityArrival(30)];
    view.update({ messages: one });
    await settle();
    expect(newReplyPillShown()).toBe(false);
    fireEvent.click(
      screen.getByRole("button", { name: "New activity, jump to latest" }),
    );
    await settle();
    await scrollAwayFromEnd();
    expect(newReplyPillShown()).toBe(false);

    expect(screen.getByRole("button", { name: "Jump to latest" })).toBeTruthy();
    const ten = Array.from({ length: 10 }, (_, index) =>
      activityArrival(31 + index),
    );
    view.update({ messages: [...one, ...ten] });
    await settle();
    expect(newReplyPillShown()).toBe(false);
    expect(
      screen.getByRole("button", { name: "New activity, jump to latest" }),
    ).toBeTruthy();
    expect(screen.getByTestId("scroll-to-end-pill-new-reply-dot")).toBeTruthy();
    expect(screen.queryByTestId("outside-activity-cards")).toBeNull();
    const later = [...one, ...ten, userRow(50, "Later", 160)];
    view.update({ messages: later });
    await settle();
    expect(newReplyPillShown()).toBe(false);
    expect(
      screen.getByRole("button", { name: "New activity, jump to latest" }),
    ).toBeTruthy();
    const answered = [...later, bubbleRow(51, "A reply for you", 170, false)];
    view.update({ messages: answered });
    await settle();
    expect(newReplyPillShown()).toBe(true);
    view.update({ messages: [...answered, activityArrival(80)] });
    await settle();
    expect(newReplyPillShown()).toBe(true);
  });

  it("keeps the dot when a closed last line grows by ten indexed events and the bot is working", async () => {
    const issues = Array.from({ length: 17 }, (_, index) =>
      activityArrival(index + 30),
    );
    const working = bubbleRow(60, "Checking", 180, true);
    const window = (count: number, ready: boolean, running: boolean) => {
      const skeleton: RowSkeletonEntry[] = beforeActivity.map((row) => ({
        ...skeletonEntry(row.id),
        role: "user",
        createdAt: row.createdAt,
        outside: { kind: "end" },
      }));
      skeleton.push(...issues.slice(0, count).map(indexedIssue));
      const spans = [
        span(
          0,
          beforeActivity.map((row) => row.id),
        ),
      ];
      if (running) {
        spans.push(span(skeleton.length, [working.id]));
        skeleton.push({
          ...skeletonEntry(working.id),
          role: "assistant",
          createdAt: working.createdAt,
        });
      }
      return windowOf({
        rowCount: skeleton.length,
        skeleton,
        skeletonComplete: ready,
        invalidated: !ready,
        spans,
      });
    };
    const view = mount({
      ...scene(null, beforeActivity),
      transcriptWindow: window(7, true, false),
    });
    await settle();
    await scrollAwayFromEnd();
    expect(newReplyPillShown()).toBe(false);
    view.update({ transcriptWindow: window(0, false, false) });
    await settle();
    view.update({ transcriptWindow: window(17, true, false) });
    await settle();
    expect(newReplyPillShown()).toBe(false);
    expect(
      screen.getByRole("button", { name: "New activity, jump to latest" }),
    ).toBeTruthy();
    view.update({
      messages: [...beforeActivity, working],
      transcriptWindow: window(17, true, true),
    });
    await settle();
    expect(newReplyPillShown()).toBe(false);
    expect(
      screen.getByRole("button", { name: "New activity, jump to latest" }),
    ).toBeTruthy();
  });

  it("does not signal an older event loaded above or an event already seen at the end", async () => {
    const start = Array.from({ length: 14 }, (_, index) =>
      userRow(index + 1, "Before", index + 101),
    );
    const view = mount(scene(null, start));
    await settle();
    const atEnd = [...start, activityArrival(20)];
    view.update({ messages: atEnd });
    await settle();
    await scrollAwayFromEnd();
    expect(newReplyPillShown()).toBe(false);
    view.update({ messages: [activityArrival(0), ...atEnd] });
    await settle();
    expect(screen.getByRole("button", { name: "Jump to latest" })).toBeTruthy();
  });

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

  it("keeps original minimap entries and reveals the selected arrival", async () => {
    mount(scene(null, [...arrivals, userRow(6, "My question", 200)]));
    await settle();
    expect(railEntries()).toEqual([
      ...arrivals.map((row) => row.content),
      "My question",
    ]);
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
      const skeleton = arrivals.map(indexedIssue);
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
            ? [span(0, [arrivals[0].id]), span(6, [tail.id])]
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
        messages: [arrivals[0], tail],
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
