/**
 * An old chat in the chat tile keeps the transcript pane it already shows while
 * its history fact, a repeated snapshot or its role arrives late.
 */
import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, screen } from "@testing-library/react";
import { forgetChatCreatedHere } from "@/lib/bots-in-tasks/created-here";
import { setDefaultDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { installAnimationDouble } from "@/components/chat/__tests__/animation-double";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import {
  CHAT_ARTIFACT,
  chatHarness,
  cleanUpQueueEditTileTest,
  emitChatSnapshot,
  EPIC_ID,
  hostState,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";
import {
  openTile,
  PLAIN,
  publishBot,
  publishChat,
  snapshotWithEdits,
  storedViewChoice,
} from "./chat-tile-old-history-harness";

beforeEach(() => {
  resetQueueEditTileTest();
  hostState.turnRunning = false;
});
afterEach(() => {
  cleanUpQueueEditTileTest();
});

describe("an already readable old chat with no view pick", () => {
  const old = { version: 1, state: "unfolded" } as const;
  const pane = () => screen.getByTestId("chat-messages-scroll");

  function settledSnapshot() {
    const callbacks = chatHarness.callbacks();
    act(() =>
      emitChatSnapshot(
        {
          ...callbacks,
          onSnapshot: (frame) =>
            callbacks.onSnapshot({
              ...frame,
              snapshot: {
                ...frame.snapshot,
                history: { value: old, revision: 1 },
              },
            }),
        },
        "owner",
        [],
      ),
    );
  }

  function history(state: "pending" | "unfolded" | "new", revision: number) {
    act(() => {
      chatHarness.callbacks().onChatHistoryChanged({
        kind: "chatHistoryChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        history: { value: { version: 1, state }, revision },
      });
    });
  }

  it.each(["unfolded", "new"] as const)(
    "keeps the same pane without a switch fade when pending settles to %s",
    async (state) => {
      await openTile(undefined, PLAIN);
      await settleLegendList();
      expect(storedViewChoice(CHAT_ARTIFACT.id)).toBeNull();
      expect(
        screen
          .getByTestId("chat-history-issue-notice")
          .getAttribute("data-state"),
      ).toBe("pending");
      expect(screen.queryByTestId("courier-detailed-view-toggle")).toBeNull();
      const before = pane();
      expect(before.textContent).toContain("Host chat content");
      snapshotWithEdits(false, []);
      await settleLegendList();
      expect(pane() === before, "repeat full snapshot").toBe(true);

      const animations = installAnimationDouble();
      const fades: Element[] = [];
      Object.defineProperty(Element.prototype, "animate", {
        configurable: true,
        value(
          this: Element,
          frames: Keyframe[],
          options: KeyframeAnimationOptions,
        ) {
          if (
            this.hasAttribute("data-chat-transcript") &&
            options.duration === 150 &&
            frames[0]?.opacity === 0 &&
            frames[1]?.opacity === 1
          )
            fades.push(this);
          return {
            cancel: () => undefined,
            finished: Promise.resolve(),
            playState: "finished",
          };
        },
      });
      try {
        history(state, 1);
        await settleLegendList();
        const after = pane();
        expect(screen.queryByTestId("chat-history-issue-notice")).toBeNull();
        expect(storedViewChoice(CHAT_ARTIFACT.id)).toBeNull();
        expect(
          screen
            .getByTestId("courier-detailed-view-toggle")
            .getAttribute("aria-label"),
        ).toBe(
          state === "unfolded"
            ? "Send a message to switch to Focused view"
            : "Detailed view",
        );
        if (state === "unfolded") {
          expect(after.querySelector("[data-courier-row-box]")).toBeNull();
        }
        expect
          .soft({
            samePane: after === before,
            connected: before.isConnected,
            fadesFromZero: fades.filter((el) => el.contains(after)).length,
          })
          .toEqual({ samePane: true, connected: true, fadesFromZero: 0 });
        history(state, 2);
        await settleLegendList();
        expect(pane() === after, "repeat history at a higher revision").toBe(
          true,
        );
      } finally {
        animations.restore();
      }
    },
  );

  it("keeps the pane with a Detailed default", async () => {
    setDefaultDetailedView(true);
    try {
      await openTile(undefined, PLAIN);
      await settleLegendList();
      const before = pane();
      history("unfolded", 1);
      await settleLegendList();
      expect(pane() === before).toBe(true);
      expect(
        screen
          .getByTestId("courier-detailed-view-toggle")
          .getAttribute("aria-label"),
      ).toBe("Leave detailed view");
    } finally {
      act(() => setDefaultDetailedView(false));
    }
  });

  it("keeps a bot that opened settled in the same pane across another full snapshot carrying the same history", async () => {
    await openTile(old, PLAIN);
    history("unfolded", 1);
    await settleLegendList();
    const before = pane();
    settledSnapshot();
    await settleLegendList();
    expect(pane() === before).toBe(true);
    settledSnapshot();
    await settleLegendList();
    expect(pane() === before).toBe(true);
    expect(
      screen
        .getByTestId("courier-detailed-view-toggle")
        .getAttribute("aria-disabled"),
    ).toBe("true");
  });

  it.each([undefined, "agent"] as const)(
    "keeps the pane when an old chat initially labelled %s is identified as a bot",
    async (chatKind) => {
      forgetChatCreatedHere(CHAT_ARTIFACT.id);
      PLAIN.render();
      await screen.findByText("Host chat content");
      publishChat({ chatKind }, 3);
      settledSnapshot();
      await settleLegendList();
      const initial = pane();
      settledSnapshot();
      await settleLegendList();
      const before = pane();
      expect(screen.queryByTestId("chat-history-issue-notice")).toBeNull();
      expect(screen.queryByTestId("courier-detailed-view-toggle")).toBeNull();
      expect(initial === before, "two settled answers on the same role").toBe(
        true,
      );
      expect(storedViewChoice(CHAT_ARTIFACT.id)).toBeNull();
      publishBot(old, 4);
      await settleLegendList();
      expect(screen.queryByTestId("chat-history-issue-notice")).toBeNull();
      expect(
        screen
          .getByTestId("courier-detailed-view-toggle")
          .getAttribute("aria-disabled"),
      ).toBe("true");
      expect(pane() === before, "same pane on a late change of role").toBe(
        true,
      );
    },
  );
});
