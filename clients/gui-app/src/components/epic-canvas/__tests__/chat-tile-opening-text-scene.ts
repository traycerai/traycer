/**
 * A chat's tile between the text its host sends ahead of the first snapshot
 * and that snapshot, for `chat-tile-opening-text*.test.tsx`.
 */
import { installTilePaint } from "./tile-paint-support";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { expect, vi } from "vitest";
import { act, screen } from "@testing-library/react";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import * as mobileViewport from "@/hooks/ui/use-mobile-viewport";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { BOX_LISTS, watchHostCalls } from "./chat-tile-box-lists";
import {
  emitPaged,
  type PagedChat,
  type PagedStream,
} from "./chat-tile-focused-jump-scene";
import {
  botChat,
  emitTextAhead,
  loadingState,
  NEWEST,
  openPagedTile,
  resetPagedTileTest,
  type TileStream,
} from "./chat-tile-paged-scene";
import { CHAT_ARTIFACT, EPIC_ID } from "./chat-tile-queue-edit-harness";

/** The oldest row the host sends at first: enough for a screen of short rows. */
const TAIL_FROM = NEWEST - 19;
export const TYPED = "Please also check the dates";

export const VIEWS = [
  { view: "focused", on: "a computer" },
  { view: "focused", on: "a phone" },
  { view: "detailed", on: "a computer" },
  { view: "detailed", on: "a phone" },
] as const;
export type Shown = (typeof VIEWS)[number];

export function sendText(stream: PagedStream, chat: PagedChat): void {
  emitTextAhead(stream, chat, TAIL_FROM, []);
}

/** The host's yes: the chat's first snapshot, and its index. */
export function sayYes(stream: PagedStream, chat: PagedChat): void {
  emitPaged(stream, chat, TAIL_FROM, []);
}

export function sayNo(stream: PagedStream): void {
  act(() => {
    stream.callbacks.onConnectionStatus(
      "closed",
      {
        kind: "fatalError",
        signInVerdict: null,
        details: {
          code: "FORBIDDEN",
          reason: "You no longer have access to this chat.",
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
      },
      null,
      null,
    );
  });
}

export interface Opened {
  readonly chat: PagedChat;
  readonly stream: TileStream;
  /** What the tile asks its host's client for, by method. */
  readonly asked: readonly string[];
}

/** The tile on `shown`, whose host answers `BOX_LISTS` once `lists` is done. */
export async function open(
  shown: Shown,
  lists: Promise<void>,
): Promise<Opened> {
  vi.spyOn(mobileViewport, "useIsMobileViewport").mockReturnValue(
    shown.on === "a phone",
  );
  setCourierDetailedView(CHAT_ARTIFACT.id, shown.view === "detailed");
  const asked = watchHostCalls(BOX_LISTS, lists);
  return {
    asked,
    chat: botChat(shown.view === "focused"),
    stream: await openPagedTile(),
  };
}

/** {@link open}, with the text on screen. */
export async function openOnText(shown: Shown): Promise<Opened> {
  const opened = await open(shown, Promise.resolve());
  sendText(opened.stream, opened.chat);
  await settleLegendList();
  expect(loadingState()).toBeNull();
  return opened;
}

export const box = (): HTMLElement => screen.getByTestId("composer-editor");

export const ADDRESS = { epicId: EPIC_ID, chatId: CHAT_ARTIFACT.id };

export function resetOpeningTile() {
  resetPagedTileTest();
  watchHostCalls(BOX_LISTS, Promise.resolve());
  installTilePaint();
}

export function task() {
  const handle = __getOpenEpicRegistryForTests().get(EPIC_ID);
  if (!handle) throw new Error("expected the open task");
  return handle;
}
