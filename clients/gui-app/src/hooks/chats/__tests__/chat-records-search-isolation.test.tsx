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
import { useHostQuery } from "@/hooks/host/use-host-query";
import { hostQueryKeys, isPrimaryChatRecordsRead } from "@/lib/query-keys";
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

// The switch is a constant of the build; title searches are sent only with it on.
vi.mock("@/hooks/chats/unarchived-first-list-switch", () => ({
  UNARCHIVED_FIRST_LIST_ENABLED: true,
}));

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
  negotiateListChatRecords(17);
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
        opening: 0,
        roles: null,
        scopes: ["exclude"],
        limit: 5,
      }),
    { wrapper },
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(250);
  });
  // A search that never left would leave the cases below comparing nothing.
  expect(recordedSearches(host)).toHaveLength(1);
}

const WHOLE_PARAMS = {
  epicId: "epic-1",
  hasDocReplica: false,
  knownRevision: null,
} as const;

/** A whole read with a live observer, as `useEpicChatRecords` holds it. */
async function mountWholeRead(): Promise<void> {
  renderHook(
    () =>
      useHostQuery({
        client: host.client,
        method: "epic.listChatRecords",
        params: WHOLE_PARAMS,
        cacheKeyIdentity: [TITLE_SEARCH_VIEWER_ID, FENCE],
        options: { enabled: true, staleTime: 60_000 },
      }),
    { wrapper },
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(250);
  });
}

/** How many whole reads, as against title searches, reached the host. */
function wholeReadsAsked(): number {
  return host.messenger.calls.length - recordedSearches(host).length;
}

/** The whole list, cached under the key `useEpicChatRecords` reads it under. */
function seedWholeRead(): readonly unknown[] {
  const key = [
    ...hostQueryKeys.method<HostRpcRegistry, "epic.listChatRecords">(
      TITLE_SEARCH_HOST_ID,
      "epic.listChatRecords",
      WHOLE_PARAMS,
    ),
    TITLE_SEARCH_VIEWER_ID,
    FENCE,
  ];
  host.queryClient.setQueryData(key, []);
  return key;
}

/** A selected read cached under the key of a whole read, fence and all. */
function seedSelectedRead(): readonly unknown[] {
  const key = [
    ...hostQueryKeys.method<HostRpcRegistry, "epic.listChatRecords">(
      TITLE_SEARCH_HOST_ID,
      "epic.listChatRecords",
      {
        ...WHOLE_PARAMS,
        select: {
          kind: "search",
          text: "sibling",
          roles: null,
          archived: "exclude",
          after: null,
          limit: 5,
        },
      },
    ),
    TITLE_SEARCH_VIEWER_ID,
    FENCE,
  ];
  host.queryClient.setQueryData(key, []);
  return key;
}

/** An archive page, with the select the archive browser sends, cached under the key of a whole read, fence and all. */
function seedArchivedPageRead(): readonly unknown[] {
  const key = [
    ...hostQueryKeys.method<HostRpcRegistry, "epic.listChatRecords">(
      TITLE_SEARCH_HOST_ID,
      "epic.listChatRecords",
      {
        ...WHOLE_PARAMS,
        select: { kind: "archived", after: null, limit: 5 },
      },
    ),
    TITLE_SEARCH_VIEWER_ID,
    FENCE,
  ];
  host.queryClient.setQueryData(key, []);
  return key;
}

/** A read by id cached under the key of a whole read, fence and all. */
function seedIdsRead(): readonly unknown[] {
  const key = [
    ...hostQueryKeys.method<HostRpcRegistry, "epic.listChatRecords">(
      TITLE_SEARCH_HOST_ID,
      "epic.listChatRecords",
      { ...WHOLE_PARAMS, select: { kind: "ids", ids: ["archived-chat"] } },
    ),
    TITLE_SEARCH_VIEWER_ID,
    FENCE,
  ];
  host.queryClient.setQueryData(key, { kind: "rows" });
  return key;
}

/** The unarchived read of a task, cached under the key of a whole read, fence and all. */
function seedUnarchivedRead(): readonly unknown[] {
  const key = [
    ...hostQueryKeys.method<HostRpcRegistry, "epic.listChatRecords">(
      TITLE_SEARCH_HOST_ID,
      "epic.listChatRecords",
      {
        ...WHOLE_PARAMS,
        select: { kind: "unarchived", knownRevision: null },
      },
    ),
    TITLE_SEARCH_VIEWER_ID,
    FENCE,
  ];
  host.queryClient.setQueryData(key, { kind: "unarchivedSnapshot" });
  return key;
}

function wholeKeys(): readonly (readonly unknown[])[] {
  return host.queryClient
    .getQueryCache()
    .findAll({ queryKey: ["host"] })
    .map((query) => query.queryKey)
    .filter((key) => isPrimaryChatRecordsRead(key));
}

describe("list-wide chat record invalidation", () => {
  it("tells a whole read from a title search read by its select", async () => {
    await mountSearch();
    await mountWholeRead();
    const selectedKey = seedSelectedRead();

    const keys = host.queryClient
      .getQueryCache()
      .findAll({ queryKey: ["host"] })
      .map((query) => query.queryKey);
    expect(wholeKeys()).toHaveLength(1);
    expect(keys.filter((key) => !isPrimaryChatRecordsRead(key))).toContainEqual(
      selectedKey,
    );
    expect(keys.length).toBeGreaterThan(2);
  });

  it("asks the host for the whole list again after a host-wide invalidation, and not for a title search", async () => {
    await mountSearch();
    await mountWholeRead();
    const searches = recordedSearches(host).length;
    const wholeBefore = wholeReadsAsked();
    expect(wholeBefore).toBeGreaterThan(0);

    act(() => {
      invalidateEpicChatRecords(host.queryClient, TITLE_SEARCH_HOST_ID);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });

    expect(wholeReadsAsked()).toBe(wholeBefore + 1);
    expect(recordedSearches(host)).toHaveLength(searches);
  });

  it("asks the host for one task's whole list again, and not for a title search", async () => {
    await mountSearch();
    await mountWholeRead();
    const searches = recordedSearches(host).length;
    const wholeBefore = wholeReadsAsked();

    act(() => {
      invalidateTaskChatRecords(host.queryClient, TITLE_SEARCH_HOST_ID, FENCE);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });

    expect(wholeReadsAsked()).toBe(wholeBefore + 1);
    expect(recordedSearches(host)).toHaveLength(searches);
  });

  it("leaves a selected read under the task's fence alone when that task's list is invalidated", () => {
    const wholeKey = seedWholeRead();
    const selectedKey = seedSelectedRead();

    act(() => {
      invalidateTaskChatRecords(host.queryClient, TITLE_SEARCH_HOST_ID, FENCE);
    });

    expect(host.queryClient.getQueryState(wholeKey)?.isInvalidated).toBe(true);
    expect(host.queryClient.getQueryState(selectedKey)?.isInvalidated).toBe(
      false,
    );
  });

  it("tells a read by id from a whole read, and leaves it alone when a task's or a host's lists are invalidated", () => {
    const wholeKey = seedWholeRead();
    const idsKey = seedIdsRead();
    expect(isPrimaryChatRecordsRead(wholeKey)).toBe(true);
    expect(isPrimaryChatRecordsRead(idsKey)).toBe(false);

    act(() => {
      invalidateTaskChatRecords(host.queryClient, TITLE_SEARCH_HOST_ID, FENCE);
      invalidateEpicChatRecords(host.queryClient, TITLE_SEARCH_HOST_ID);
    });

    expect(host.queryClient.getQueryState(wholeKey)?.isInvalidated).toBe(true);
    expect(host.queryClient.getQueryState(idsKey)?.isInvalidated).toBe(false);
  });

  it("leaves a selected read alone when a host's lists are invalidated", () => {
    const wholeKey = seedWholeRead();
    const selectedKey = seedSelectedRead();

    act(() => {
      invalidateEpicChatRecords(host.queryClient, TITLE_SEARCH_HOST_ID);
    });

    expect(host.queryClient.getQueryState(wholeKey)?.isInvalidated).toBe(true);
    expect(host.queryClient.getQueryState(selectedKey)?.isInvalidated).toBe(
      false,
    );
  });
});

describe("the task's unarchived read, which stands for its list", () => {
  it("is invalidated with a host's lists and with its task's, and a search, an archive page and a read by id beside it are not", () => {
    const unarchivedKey = seedUnarchivedRead();
    const selectedKey = seedSelectedRead();
    const archivedKey = seedArchivedPageRead();
    const idsKey = seedIdsRead();

    act(() => {
      invalidateEpicChatRecords(host.queryClient, TITLE_SEARCH_HOST_ID);
    });

    expect(host.queryClient.getQueryState(unarchivedKey)?.isInvalidated).toBe(
      true,
    );
    expect(host.queryClient.getQueryState(selectedKey)?.isInvalidated).toBe(
      false,
    );
    expect(host.queryClient.getQueryState(archivedKey)?.isInvalidated).toBe(
      false,
    );
    expect(host.queryClient.getQueryState(idsKey)?.isInvalidated).toBe(false);

    act(() => {
      host.queryClient.setQueryData(unarchivedKey, {
        kind: "unarchivedSnapshot",
      });
      invalidateTaskChatRecords(host.queryClient, TITLE_SEARCH_HOST_ID, FENCE);
    });

    expect(host.queryClient.getQueryState(unarchivedKey)?.isInvalidated).toBe(
      true,
    );
    expect(host.queryClient.getQueryState(selectedKey)?.isInvalidated).toBe(
      false,
    );
    expect(host.queryClient.getQueryState(archivedKey)?.isInvalidated).toBe(
      false,
    );
    expect(host.queryClient.getQueryState(idsKey)?.isInvalidated).toBe(false);
  });
});
