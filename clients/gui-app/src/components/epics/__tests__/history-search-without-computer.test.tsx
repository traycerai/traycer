import "fake-indexeddb/auto";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import {
  historyPanelElement,
  settledPoolHistoryPage,
} from "@/lib/history-composition/test-support/history-answering-peer-integration";
import {
  heldReply,
  historyServerWithoutComputer,
  onePage,
  row,
  tick,
} from "@/lib/history-composition/test-support/history-on-screen";
import {
  HISTORY_SEARCH_DEBOUNCE_MS,
  parseHistorySearch,
} from "@/lib/history-search";
import { viewReplicaStore } from "@/lib/view-replica/view-replica-store";

describe("A History search with no computer", () => {
  afterEach(async () => {
    cleanup();
    vi.useRealTimers();
    await viewReplicaStore.evict({ kind: "identity-retired" });
  });

  // Digits also ask a computer which tasks have that pull request.
  it.each([
    { query: "29", found: ["task-029"] },
    { query: "#29", found: [] },
  ])("shows what the list answers for $query", async ({ query, found }) => {
    const server = await historyServerWithoutComputer(onePage);
    render(
      createElement(
        PaneVisibilityContext.Provider,
        { value: true },
        historyPanelElement(
          server.queryClient,
          server.binding,
          parseHistorySearch({}),
        ),
      ),
    );
    await server.settle();
    const answer = heldReply(() =>
      Promise.resolve(settledPoolHistoryPage(found.map(row), false, undefined)),
    );
    server.serve(answer.reply);

    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: query },
    });
    await tick(HISTORY_SEARCH_DEBOUNCE_MS);
    expect(server.reads().at(-1)?.filters?.query).toBe(query);
    expect(screen.queryByText(/^\d+ tasks?$/)).toBeNull();
    await answer.release(() => expect(server.queryClient.isFetching()).toBe(0));

    expect(screen.queryByTestId("epics-list-error")).toBeNull();
    const rows = screen.queryAllByTestId("epics-list-row");
    expect(rows).toHaveLength(found.length);
    expect(screen.queryAllByText("No tasks match this search")).toHaveLength(
      found.length === 0 ? 1 : 0,
    );
    for (const [index, title] of found.entries()) {
      expect(rows[index].textContent).toContain(title);
    }
  });
});
