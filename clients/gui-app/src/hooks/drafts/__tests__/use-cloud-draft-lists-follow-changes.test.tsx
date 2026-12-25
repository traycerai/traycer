import {
  QueryClient,
  QueryClientProvider,
  QueryObserver,
  type QueryKey,
} from "@tanstack/react-query";
import { cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import { useCloudDraftListsFollowChanges } from "@/hooks/drafts/use-pool-drafts";
import { cloudDraftChanges } from "@/lib/drafts/cloud-draft-changes";
import { setPoolDraftsCloudScopeId } from "@/lib/drafts/draft-mirror-coordinator";
import { cloudChatListQueryKey } from "@/lib/chats/cloud-chat-list-cache";
import { hostQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";

const VIEWER = "viewer";
const SCOPE = "scope-a";

describe("useCloudDraftListsFollowChanges", () => {
  let visibility: DocumentVisibilityState;
  let queryClient: QueryClient;
  let stream: FakeStreamClient;
  const stops: Array<() => void> = [];

  beforeEach(() => {
    visibility = "visible";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(
      () => visibility,
    );
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: VIEWER, username: VIEWER },
    });
    queryClient = new QueryClient();
    // The stream's count of changes outlives a case. Level this client before
    // attaching a stream so cases start with an empty subscribe list.
    follow(true).unmount();
    stream = new FakeStreamClient(true);
    cloudDraftChanges.setStreamClient(stream, VIEWER);
  });

  afterEach(() => {
    cleanup();
    for (const stop of stops.splice(0)) stop();
    cloudDraftChanges.setStreamClient(null, null);
    queryClient.clear();
    setPoolDraftsCloudScopeId(VIEWER, null);
    useAuthStore.setState({ status: "signed-out", contextMetadata: null });
    vi.restoreAllMocks();
  });

  function poolKey(): QueryKey {
    return [...hostQueryKeys.methodScope(POOL_HOST_ID, "drafts.list"), VIEWER];
  }

  function directoryKey(): QueryKey {
    return cloudChatListQueryKey({
      hostId: POOL_HOST_ID,
      taskId: SCOPE,
      viewerUserId: VIEWER,
    });
  }

  /** A list a surface has on screen, counting how often it is read. */
  async function onScreenList(queryKey: QueryKey) {
    const read = vi.fn<() => Promise<readonly string[]>>(() =>
      Promise.resolve([]),
    );
    const observer = new QueryObserver(queryClient, {
      queryKey,
      queryFn: read,
      staleTime: Infinity,
      retry: false,
    });
    stops.push(observer.subscribe(() => undefined));
    await vi.waitFor(() =>
      expect(observer.getCurrentResult().isSuccess).toBe(true),
    );
    read.mockClear();
    return read;
  }

  async function lists() {
    return {
      pool: await onScreenList(poolKey()),
      directory: await onScreenList(directoryKey()),
    };
  }

  function follow(onScreen: boolean) {
    return renderHook(
      ({ active }: { readonly active: boolean }) =>
        useCloudDraftListsFollowChanges(active),
      {
        initialProps: { active: onScreen },
        wrapper: ({ children }: { readonly children: ReactNode }) => (
          <QueryClientProvider client={queryClient}>
            {children}
          </QueryClientProvider>
        ),
      },
    );
  }

  function change(seq: number): void {
    stream.sessions
      .at(-1)
      ?.emit(
        { kind: "changed", hasBinaryPayload: false, scopeId: SCOPE, seq },
        null,
      );
  }

  function fetchesSettled(): Promise<void> {
    return new Promise((resolve) => {
      let unsubscribe: (() => void) | null = null;
      const check = (): void => {
        if (queryClient.isFetching() > 0) return;
        unsubscribe?.();
        resolve();
      };
      unsubscribe = queryClient.getQueryCache().subscribe(check);
      check();
    });
  }

  /**
   * The hook gives no handle on what it does after a read's answer. That is
   * promise work alone, and all of it is done before a timer runs.
   */
  function afterReadAnswers(): Promise<void> {
    return new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  }

  it("holds the stream while on screen, reads both lists at a change, and closes it on unmount", async () => {
    const { pool, directory } = await lists();
    const hook = follow(true);

    expect(stream.subscribes).toEqual([
      { method: "drafts.subscribeChanges", params: {} },
    ]);

    change(1);
    expect(pool).toHaveBeenCalledTimes(1);
    expect(directory).toHaveBeenCalledTimes(1);

    hook.unmount();
    expect(stream.sessions.at(-1)?.closed).toBe(true);
  });

  it("opens no stream while off screen from the start", () => {
    follow(false);

    expect(stream.subscribes).toEqual([]);
  });

  it("catches up once when brought back on screen after a change while off screen", async () => {
    const { pool, directory } = await lists();
    stops.push(cloudDraftChanges.follow(() => undefined));
    const hook = follow(true);

    hook.rerender({ active: false });
    change(1);
    expect(pool).not.toHaveBeenCalled();
    expect(directory).not.toHaveBeenCalled();

    hook.rerender({ active: true });
    expect(pool).toHaveBeenCalledTimes(1);
    expect(directory).toHaveBeenCalledTimes(1);

    hook.rerender({ active: false });
    hook.rerender({ active: true });
    expect(pool).toHaveBeenCalledTimes(1);
    expect(directory).toHaveBeenCalledTimes(1);
  });

  it("reads once when a hidden window is shown, however many changes came", async () => {
    const { pool, directory } = await lists();
    follow(true);
    visibility = "hidden";

    change(1);
    change(2);
    expect(pool).not.toHaveBeenCalled();
    expect(directory).not.toHaveBeenCalled();

    visibility = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    expect(pool).toHaveBeenCalledTimes(1);
    expect(directory).toHaveBeenCalledTimes(1);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(pool).toHaveBeenCalledTimes(1);
    expect(directory).toHaveBeenCalledTimes(1);
  });

  it("refreshes both lists when shown after the stream drops while hidden", async () => {
    const { pool, directory } = await lists();
    setPoolDraftsCloudScopeId(VIEWER, SCOPE);
    follow(true);
    visibility = "hidden";

    change(1);
    stream.sessions.at(-1)?.emitStatus("reconnecting");
    expect(cloudDraftChanges.scopeId()).toBeNull();
    expect(pool).not.toHaveBeenCalled();
    expect(directory).not.toHaveBeenCalled();

    visibility = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    expect(pool).toHaveBeenCalledTimes(1);
    expect(directory).toHaveBeenCalledTimes(1);
  });

  it.each([{ changes: 1 }, { changes: 2 }])(
    "reads once more after a first load finishes when $changes change(s) arrived during it",
    async ({ changes }) => {
      const first = Promise.withResolvers<readonly string[]>();
      const second = Promise.withResolvers<readonly string[]>();
      const read = vi
        .fn<() => Promise<readonly string[]>>()
        .mockReturnValueOnce(first.promise)
        .mockReturnValueOnce(second.promise)
        .mockResolvedValue(["third"]);
      const observer = new QueryObserver(queryClient, {
        queryKey: poolKey(),
        queryFn: read,
        staleTime: Infinity,
        retry: false,
      });
      stops.push(observer.subscribe(() => undefined));
      expect(read).toHaveBeenCalledTimes(1);

      follow(true);
      for (let seq = 1; seq <= changes; seq += 1) change(seq);
      expect(read).toHaveBeenCalledTimes(1);

      first.resolve(["first"]);
      await afterReadAnswers();
      expect(read).toHaveBeenCalledTimes(2);
      second.resolve(["second"]);
      await fetchesSettled();
      await afterReadAnswers();

      expect(read).toHaveBeenCalledTimes(2);
      expect(observer.getCurrentResult().data).toEqual(["second"]);
    },
  );

  it("reads each list once for two surfaces on screen at a change", async () => {
    const { pool, directory } = await lists();
    follow(true);
    follow(true);

    change(1);

    expect(pool).toHaveBeenCalledTimes(1);
    expect(directory).toHaveBeenCalledTimes(1);
  });

  it("reads each list once for two surfaces on screen when a hidden window is shown", async () => {
    const { pool, directory } = await lists();
    follow(true);
    follow(true);
    visibility = "hidden";

    change(1);
    change(2);
    expect(pool).not.toHaveBeenCalled();
    expect(directory).not.toHaveBeenCalled();

    visibility = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    expect(pool).toHaveBeenCalledTimes(1);
    expect(directory).toHaveBeenCalledTimes(1);
  });

  it("tries a failed read again when the surface is next shown, and not after it succeeds", async () => {
    const read = vi
      .fn<() => Promise<readonly string[]>>()
      .mockResolvedValueOnce(["initial"])
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(["recovered"]);
    const observer = new QueryObserver(queryClient, {
      queryKey: poolKey(),
      queryFn: read,
      staleTime: Infinity,
      retry: false,
    });
    stops.push(observer.subscribe(() => undefined));
    await vi.waitFor(() =>
      expect(observer.getCurrentResult().isSuccess).toBe(true),
    );
    read.mockClear();

    const hook = follow(true);
    change(1);
    expect(read).toHaveBeenCalledTimes(1);

    await fetchesSettled();
    expect(observer.getCurrentResult().isError).toBe(true);
    await afterReadAnswers();
    expect(read).toHaveBeenCalledTimes(1);

    hook.rerender({ active: false });
    hook.rerender({ active: true });
    expect(read).toHaveBeenCalledTimes(2);
    await fetchesSettled();
    expect(observer.getCurrentResult().data).toEqual(["recovered"]);

    hook.rerender({ active: false });
    hook.rerender({ active: true });
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("retries after a change was told while signed out once signed in and shown", async () => {
    const { pool, directory } = await lists();
    follow(true);
    useAuthStore.setState({ status: "signed-out", contextMetadata: null });

    change(1);
    await afterReadAnswers();
    expect(pool).not.toHaveBeenCalled();
    expect(directory).not.toHaveBeenCalled();

    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: VIEWER, username: VIEWER },
    });
    visibility = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
    visibility = "visible";
    document.dispatchEvent(new Event("visibilitychange"));

    expect(pool).toHaveBeenCalledTimes(1);
    expect(directory).toHaveBeenCalledTimes(1);
  });
});
