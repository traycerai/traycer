import {
  rowId,
  botChat,
  streams,
  openOnNewestRow,
  rowsOnScreen,
  placeholdersOnScreen,
  answerAll,
  sendIndex,
  ordinalsOf,
} from "./chat-tile-first-screen-harness";
import { describe, expect, it, vi } from "vitest";
import { act } from "@testing-library/react";
import * as mobileViewport from "@/hooks/ui/use-mobile-viewport";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import {
  answerRange,
  scrollTop,
  wheelTo,
} from "./chat-tile-focused-jump-scene";
import { CHAT_ARTIFACT } from "./chat-tile-queue-edit-harness";

describe("a switch by a reader who is scrolled up", () => {
  /** Row 8 begins 40 px above the top, and row 15 is cut by the bottom. */
  const SCROLLED_TO = 8 * 90 + 40;
  const READING = [8, 9, 10, 11, 12, 13, 14, 15].map(rowId);

  it.each([
    { screenOf: "a computer", to: "Detailed", asked: [8, 17] },
    { screenOf: "a computer", to: "Focused", asked: [7, 25] },
    { screenOf: "a phone", to: "Detailed", asked: [8, 17] },
    { screenOf: "a phone", to: "Focused", asked: [7, 25] },
  ])(
    "asks for the rows being read, draws them first and stays there: $screenOf, to $to",
    async ({ screenOf, to, asked }) => {
      vi.spyOn(mobileViewport, "useIsMobileViewport").mockReturnValue(
        screenOf === "a phone",
      );
      const toFocused = to === "Focused";
      setCourierDetailedView(CHAT_ARTIFACT.id, toFocused);
      const from = botChat(!toFocused);
      const stream = await openOnNewestRow(from);
      await answerAll(stream, from);
      await wheelTo(SCROLLED_TO);
      await answerAll(stream, from);
      expect(rowsOnScreen().toSorted()).toEqual(READING.toSorted());
      const before = streams.length;

      act(() => {
        setCourierDetailedView(CHAT_ARTIFACT.id, !toFocused);
      });
      const picked = streams[before];
      const chat = botChat(toFocused);
      sendIndex(picked, chat);

      expect(picked.rangeRequests.map(ordinalsOf)).toEqual([asked]);
      answerRange(picked, chat, picked.rangeRequests[0]);
      expect(rowsOnScreen()).toEqual(READING);
      expect(placeholdersOnScreen()).toBe(0);
      expect(scrollTop()).toBe(SCROLLED_TO);

      picked.rangeRequests.length = 0;
      await answerAll(picked, chat);
      expect(rowsOnScreen().toSorted()).toEqual(READING.toSorted());
      expect(scrollTop()).toBe(SCROLLED_TO);
    },
  );
});
