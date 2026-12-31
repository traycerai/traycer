import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  useNextPages,
  type BotTriggerScopeOptions,
} from "@/hooks/bot-triggers/use-bot-connector-options";

type ListState = Pick<
  BotTriggerScopeOptions,
  "nextPage" | "loadingMore" | "moreFailed"
>;

const AT_2: ListState = {
  nextPage: "2",
  loadingMore: false,
  moreFailed: false,
};

function read(first: ListState) {
  const loadMore = vi.fn(() => Promise.resolve());
  const { rerender } = renderHook(
    (state: ListState) =>
      useNextPages(
        {
          ...state,
          status: "ready",
          options: [],
          whole: null,
          retry: null,
          hasMore: state.nextPage !== null,
          loadMore,
          manageUrl: null,
          refresh: () => undefined,
          refreshing: false,
        },
        true,
      ),
    { initialProps: first },
  );
  return { loadMore, rerender };
}

describe("useNextPages", () => {
  it("goes on after a page that came before its wait was drawn", () => {
    const { loadMore, rerender } = read(AT_2);
    expect(loadMore).toHaveBeenCalledTimes(1);

    rerender({ ...AT_2, nextPage: "3" });
    expect(loadMore).toHaveBeenCalledTimes(2);

    rerender({ ...AT_2, nextPage: null });
    expect(loadMore).toHaveBeenCalledTimes(2);
  });

  it("asks once for a page, and waits for a retry when it fails", () => {
    const { loadMore, rerender } = read(AT_2);

    rerender({ ...AT_2 });
    rerender({ ...AT_2, loadingMore: true });
    rerender({ ...AT_2, moreFailed: true });
    expect(loadMore).toHaveBeenCalledTimes(1);

    rerender({ ...AT_2, loadingMore: true });
    rerender({ ...AT_2, nextPage: "3" });
    expect(loadMore).toHaveBeenCalledTimes(2);
  });
});
