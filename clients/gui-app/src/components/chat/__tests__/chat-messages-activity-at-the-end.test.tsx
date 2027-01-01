import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import {
  skeletonEntry,
  span,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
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
  activityArrival,
  indexedIssue,
  ROWS_BEFORE_ACTIVITY,
} from "./chat-activity-navigation-fixtures";
import {
  cleanUpOldHistoryEnvironment,
  installOldHistoryEnvironment,
  mount,
  newReplyPillShown,
  bubbleRow,
  scene,
  sceneIdentity,
  scrollAwayFromEnd,
  settle,
  userRow,
} from "./chat-messages-old-history-helpers";

beforeEach(installOldHistoryEnvironment);
afterEach(() => {
  cleanup();
  useThreadReadStore.setState({ byChatId: {} });
  cleanUpOldHistoryEnvironment();
  evictActivityGroupOpenStores([sceneIdentity(null).tileInstanceId]);
});

describe("telling a reader further up about activity at the end", () => {
  it.each([true, false])(
    "does not announce a lone connector warning as a reply (courier %s)",
    async (courierSkin) => {
      const view = mount({ ...scene(null, ROWS_BEFORE_ACTIVITY), courierSkin });
      await settle();
      await scrollAwayFromEnd();
      const { rendered } = drawRun(
        [turn("a", DAY_ONE + 1, [])],
        {
          events: [
            {
              ...event("turn.started", "a", null, DAY_ONE + 1),
              metadata: {
                connectorOmissions: [{ reason: "name", keys: ["traycer_a2a"] }],
              },
            },
            event("turn.completed", "a", null, DAY_ONE + 2),
          ],
          activeTurn: null,
        },
        [],
        asListed,
      );
      expect(rendered[0].segments).toMatchObject([
        { connectorMark: { name: "traycer_a2a" } },
      ]);
      view.update({ messages: [...ROWS_BEFORE_ACTIVITY, ...rendered] });
      await settle();
      const showsReply = () =>
        courierSkin
          ? newReplyPillShown()
          : screen
              .getByRole("button", { name: "Scroll to end" })
              .textContent?.includes("New reply");
      expect(showsReply()).toBe(false);
      view.update({
        messages: [
          ...ROWS_BEFORE_ACTIVITY,
          ...rendered,
          bubbleRow(80, "Answer", DAY_ONE + 3, false),
        ],
      });
      await settle();
      expect(showsReply()).toBe(true);
    },
  );

  it.each(["checking", "failed", "posted"] as const)(
    "announces a channel answer only after delivery (%s)",
    async (status) => {
      const view = mount(scene(null, ROWS_BEFORE_ACTIVITY));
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
      view.update({ messages: [...ROWS_BEFORE_ACTIVITY, rendered[0]] });
      await settle();
      const activity = "New activity, jump to latest";
      expect(screen.getByRole("button", { name: activity })).toBeTruthy();
      view.update({ messages: [...ROWS_BEFORE_ACTIVITY, ...rendered] });
      await settle();
      const name = status === "posted" ? "New reply, jump to latest" : activity;
      expect(screen.getByRole("button", { name })).toBeTruthy();
      if (status === "checking") {
        view.update({
          messages: [...ROWS_BEFORE_ACTIVITY, ...completed("posted")],
        });
        await settle();
        expect(newReplyPillShown()).toBe(true);
      }
    },
  );

  it("marks arrivals as activity until a reply arrives, then keeps the reply visible", async () => {
    const view = mount(scene(null, ROWS_BEFORE_ACTIVITY));
    await settle();
    await scrollAwayFromEnd();
    expect(screen.getByRole("button", { name: "Jump to latest" })).toBeTruthy();

    const one = [...ROWS_BEFORE_ACTIVITY, activityArrival(30)];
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
      const skeleton: RowSkeletonEntry[] = ROWS_BEFORE_ACTIVITY.map((row) => ({
        ...skeletonEntry(row.id),
        role: "user",
        createdAt: row.createdAt,
        outside: { kind: "end" },
      }));
      skeleton.push(...issues.slice(0, count).map(indexedIssue));
      const spans = [
        span(
          0,
          ROWS_BEFORE_ACTIVITY.map((row) => row.id),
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
      ...scene(null, ROWS_BEFORE_ACTIVITY),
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
      messages: [...ROWS_BEFORE_ACTIVITY, working],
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
});
