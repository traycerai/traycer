import "./chat-tile-queue-edit-stubs";
import type { ReactNode } from "react";
import { createStore, useStore } from "zustand";
import { act, screen, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { useOpeningText } from "../renderers/use-opening-text";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import * as epicSessions from "@/lib/registries/epic-session-registry";
import { emitPaged } from "./chat-tile-focused-jump-scene";
import { laneHostId } from "./chat-tile-old-history-harness";
import {
  answerAll,
  listRows,
  loadingState,
  NEWEST,
  openPagedTile,
  openWrappedTile,
  streams,
  rowId,
  rowsOnScreen,
} from "./chat-tile-paged-scene";
import { CHAT_ARTIFACT, EPIC_ID } from "./chat-tile-queue-edit-harness";
import { paintFrame } from "./tile-paint-support";
import { resetOpeningTile, task } from "./chat-tile-opening-text-scene";
import {
  TAIL_FROM,
  CHAT_ROWS,
  row,
  asBot,
  chatsShown,
  openOnText,
  sendText,
  sayState,
  cleanUpChatsAhead,
} from "./chat-tile-chats-ahead-scene";

beforeEach(resetOpeningTile);
afterEach(cleanUpChatsAhead);

describe("before the task says which chats it has", () => {
  it.each(["same", "different"])(
    "draws a prewarmed chat only for its host when the task opens on the %s computer",
    async (where) => {
      const show = createStore<boolean>(() => false);
      function Pane({ children }: { children: ReactNode }) {
        if (!useStore(show)) return null;
        const handle = task();
        const current =
          where === "same" ? handle : { ...handle, hostId: "other-host" };
        return (
          <epicSessions.EpicSessionContext value={current}>
            {children}
          </epicSessions.EpicSessionContext>
        );
      }
      const stream = await openWrappedTile((tile) => <Pane>{tile}</Pane>);
      const host = laneHostId();
      const rows = asBot();
      epicSessions.handleHostIds.set(task(), null);
      expect(stream.callbacks.openingTranscript?.wanted()).toBe(true);
      await sendText(stream, rows);
      expect(chatsShown()).toEqual([]);
      const handle = getChatSessionRegistry().peek(
        EPIC_ID,
        CHAT_ARTIFACT.id,
        host,
      );
      expect(handle?.store.getState().openingTranscript).toBeTruthy();
      epicSessions.handleHostIds.set(
        task(),
        where === "same" ? host : "other-host",
      );
      act(() => show.setState(true));
      await settleLegendList();
      paintFrame();
      expect(streams).toHaveLength(1);
      if (where === "same") {
        expect(rowsOnScreen()).toContain(rowId(NEWEST));
        expect(chatsShown()).toEqual([CHAT_ARTIFACT.id]);
        expect(screen.queryByTestId("composer-editor")).not.toBeNull();
      } else {
        expect(loadingState()).not.toBeNull();
        expect(screen.queryByTestId("chat-messages-scroll")).toBeNull();
        expect(chatsShown()).toEqual([]);
        expect(screen.queryByTestId("composer-editor")).toBeNull();
      }
    },
  );

  it("waits for the snapshot when the opened bot runs on a different computer from the task", async () => {
    const stream = await openPagedTile();
    epicSessions.handleHostIds.set(task(), "task-host");
    expect(stream.callbacks.openingTranscript?.wanted()).toBe(false);
    await sendText(stream, asBot());
    expect(loadingState()).not.toBeNull();
    expect(chatsShown()).toEqual([]);
    expect(screen.queryByTestId("composer-editor")).toBeNull();
    emitPaged(stream, CHAT_ROWS, TAIL_FROM, []);
    await answerAll(stream, CHAT_ROWS);
    expect(rowsOnScreen()).toContain(rowId(NEWEST));
  });

  it.each(["before drawing", "once drawn", "while hidden"])(
    "leaves the opening text behind when the task moves %s",
    async (when) => {
      await openOnText(asBot);
      const handle = getChatSessionRegistry().peek(
        EPIC_ID,
        CHAT_ARTIFACT.id,
        laneHostId(),
      );
      if (!handle) throw new Error("Expected a chat session");
      const text = handle.store.getState().openingTranscript;
      expect(text).not.toBeNull();
      let current = task();
      const { result, rerender } = renderHook(
        () =>
          useOpeningText({
            tabId: "tab",
            handle,
            jumpInstanceId: "tile",
            tileInstanceId: "tile",
            wanted: "focused",
            opening: { savedPlace: null, oldHistory: null },
            carried: false,
            drawn: when === "before drawing" ? null : text,
            visible: when !== "while hidden",
          }),
        {
          wrapper: ({ children }: { children: ReactNode }) => (
            <epicSessions.EpicSessionContext value={current}>
              {children}
            </epicSessions.EpicSessionContext>
          ),
        },
      );
      expect(result.current).toBe(text);
      current = { ...current, hostId: "new-task-host" };
      rerender();
      expect(result.current).toBeNull();
    },
  );

  it("shows remote bots with the text and box and takes them all away together", async () => {
    const stream = await openOnText(() => [
      ...asBot(),
      row("away", "Remote", { origin: "foreign", originHostId: "other-host" }),
    ]);
    expect(chatsShown()).toEqual([CHAT_ARTIFACT.id, "away"]);
    expect(rowsOnScreen()).toContain(rowId(NEWEST));
    expect(screen.queryByTestId("composer-editor")).not.toBeNull();
    sayState(stream, "ended");
    await settleLegendList();
    expect(chatsShown()).toEqual([]);
    expect(listRows()).toBe(0);
    expect(screen.queryByTestId("composer-editor")).toBeNull();
  });
});
