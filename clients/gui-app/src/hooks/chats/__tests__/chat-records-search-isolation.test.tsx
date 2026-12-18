import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, type ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  invalidateEpicChatRecords,
  invalidateTaskChatRecords,
} from "@/hooks/chats/use-epic-chat-records";
import { useChatTitleSearch } from "@/hooks/chats/use-chat-title-search";
import { hostQueryKeys, isWholeChatRecordsRead } from "@/lib/query-keys";
import type { HostRpcRegistry } from "@/lib/host";
import {
  chatRow,
  createTitleSearchHost,
  negotiateListChatRecords,
  recordedSearches,
  TITLE_SEARCH_HOST_ID,
  TITLE_SEARCH_VIEWER_ID,
  type TitleSearchHost,
} from "@/hooks/chats/__tests__/title-search-host-fixture";

const FENCE = 7;

let host: TitleSearchHost;

function wrapper(props: { readonly children: ReactNode }): ReactNode {
  return createElement(
    QueryClientProvider,
    { client: host.queryClient },
    props.children,
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  negotiateListChatRecords(13);
  host = createTitleSearchHost();
  host.rows = [chatRow({ chatId: "live", title: "alpha live" })];
});

afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
});

/** A mounted title search that has delivered its page. */
async function mountSearch(): Promise<void> {
  renderHook(
    () =>
      useChatTitleSearch({
        client: host.client,
        epicId: "epic-1",
        viewerUserId: TITLE_SEARCH_VIEWER_ID,
        sessionFence: FENCE,
        text: "alpha",
        listsEmptyText: false,
        roles: null,
        scopes: ["exclude"],
        limit: 5,
      }),
    { wrapper },
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(250);
  });
}

/** The whole list, cached under the key `useEpicChatRecords` reads it under. */
function seedWholeRead(): readonly unknown[] {
  const key = [
    ...hostQueryKeys.method<HostRpcRegistry, "epic.listChatRecords">(
      TITLE_SEARCH_HOST_ID,
      "epic.listChatRecords",
      { epicId: "epic-1", hasDocReplica: false, knownRevision: null },
    ),
    TITLE_SEARCH_VIEWER_ID,
    FENCE,
  ];
  host.queryClient.setQueryData(key, []);
  return key;
}

describe("list-wide chat record invalidation", () => {
  it("tells a whole read from a title search read by its select", async () => {
    await mountSearch();
    const wholeKey = seedWholeRead();

    const keys = host.queryClient
      .getQueryCache()
      .findAll({ queryKey: ["host"] })
      .map((query) => query.queryKey);
    const whole = keys.filter((key) => isWholeChatRecordsRead(key));
    expect(whole).toEqual([wholeKey]);
    expect(keys.length).toBeGreaterThan(1);
  });

  it("refreshes the whole list of a host without refetching a title search", async () => {
    await mountSearch();
    const wholeKey = seedWholeRead();
    expect(recordedSearches(host)).toHaveLength(1);

    act(() => {
      invalidateEpicChatRecords(host.queryClient, TITLE_SEARCH_HOST_ID);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });

    expect(host.queryClient.getQueryState(wholeKey)?.isInvalidated).toBe(true);
    expect(recordedSearches(host)).toHaveLength(1);
    const searchQuery = host.queryClient
      .getQueryCache()
      .findAll()
      .find((query) => !isWholeChatRecordsRead(query.queryKey));
    expect(searchQuery?.state.isInvalidated).toBe(false);
  });

  it("refreshes one task's list without refetching a title search", async () => {
    await mountSearch();
    const wholeKey = seedWholeRead();

    act(() => {
      invalidateTaskChatRecords(host.queryClient, TITLE_SEARCH_HOST_ID, FENCE);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });

    expect(host.queryClient.getQueryState(wholeKey)?.isInvalidated).toBe(true);
    expect(recordedSearches(host)).toHaveLength(1);
  });
});
