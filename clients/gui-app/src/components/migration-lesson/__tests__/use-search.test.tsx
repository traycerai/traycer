import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import {
  beforeNowPairs,
  type BeforeNowChat,
} from "@/components/migration-lesson/before-now-pairs";
import { NOTHING_LIT_OR_OPEN } from "@/components/migration-lesson/before-now-state";
import { useSearch } from "@/components/migration-lesson/use-search";
import type { ChatTitleSearch } from "@/hooks/chats/use-chat-title-search";

const remote = vi.hoisted(() => ({
  current: null as ChatTitleSearch | null,
}));
vi.mock("@/hooks/chats/use-chat-title-search", () => ({
  useChatTitleSearch: () => remote.current,
}));

it("keeps a held archived title once and leaves an unplaced archive result on the Now side", () => {
  const held: BeforeNowChat = {
    id: "held",
    name: "Held planner",
    appearance: null,
    wasUnder: null,
    kind: "bot",
    isUnder: null,
    threadOf: null,
    isNew: false,
    isArchived: true,
  };
  const hits = [
    { chatId: "held", title: "Held planner" },
    { chatId: "remote", title: "Unplaced planner" },
  ].map(({ chatId, title }) => ({
    chatId,
    title,
    originHostId: "computer",
    ownerUserId: "viewer",
    role: "bot" as const,
    match: "contains" as const,
    createdAt: 1,
    updatedAt: 1,
    parentChatId: "unavailable",
    threadOf: null,
    archived: true,
  }));
  const search: ChatTitleSearch = {
    supported: true,
    status: "loading",
    hits: [],
    hasMore: false,
    retry: vi.fn(),
    loadMore: vi.fn(),
  };
  remote.current = search;
  const chats = [held];
  const props = {
    pairs: beforeNowPairs(chats),
    chats,
    showBefore: true,
    view: NOTHING_LIT_OR_OPEN,
    onViewChange: vi.fn(),
  };
  const { result, rerender } = renderHook(() => useSearch(props));
  act(() => result.current.onTextChange("planner"));
  expect(result.current.found?.both.searchStatus).toBe("loading");
  expect(result.current.found?.pairs).toEqual([]);
  remote.current = { ...search, status: "ready", hits };
  rerender();
  expect(
    result.current.found?.pairs.flatMap((pair) =>
      pair.now.map(({ top }) => top.name),
    ),
  ).toEqual(["Held planner", "Unplaced planner"]);
  expect(
    result.current.found?.pairs.flatMap((pair) =>
      pair.before.map(({ chat }) => chat.name),
    ),
  ).toEqual(["Held planner"]);
});
