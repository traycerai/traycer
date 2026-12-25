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
  let unfollow: () => void;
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
    stream = new FakeStreamClient(true);
    cloudDraftChanges.setStreamClient(stream, VIEWER);
    unfollow = cloudDraftChanges.follow(() => undefined);
    // The stream's count of changes outlives a case. This client's lists
    // start level with it.
    follow(true).unmount();
  });

  afterEach(() => {
    cleanup();
    for (const stop of stops.splice(0)) stop();
    unfollow();
    cloudDraftChanges.setStreamClient(null, null);
    queryClient.clear();
    setPoolDraftsCloudScopeId(VIEWER, null);
    useAuthStore.setState({ status: "signed-out", contextMetadata: null });
    vi.restoreAllMocks();
  });

  /** A list a surface has on screen, counting how often it is read. */
  async function onScreenList(queryKey: QueryKey) {
    const read = vi.fn(() => Promise.resolve([]));
    const observer = new QueryObserver(queryClient, {
      queryKey,
      queryFn: read,
      staleTime: Infinity,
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
      pool: await onScreenList([
        ...hostQueryKeys.methodScope(POOL_HOST_ID, "drafts.list"),
        VIEWER,
      ]),
      directory: await onScreenList(
        cloudChatListQueryKey({
          hostId: POOL_HOST_ID,
          taskId: SCOPE,
          viewerUserId: VIEWER,
        }),
      ),
    };
  }

  function follow(onScreen: boolean) {
    return renderHook(() => useCloudDraftListsFollowChanges(onScreen), {
      wrapper: ({ children }: { readonly children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          {children}
        </QueryClientProvider>
      ),
    });
  }

  function change(seq: number): void {
    stream.sessions[0]?.emit(
      { kind: "changed", hasBinaryPayload: false, scopeId: SCOPE, seq },
      null,
    );
  }

  it.each([
    { onScreen: true, reads: 1 },
    { onScreen: false, reads: 0 },
  ])(
    "reads the pool's list and the cloud directory $reads time(s) at a change, on screen: $onScreen",
    async ({ onScreen, reads }) => {
      const { pool, directory } = await lists();
      follow(onScreen);

      change(1);

      expect(pool).toHaveBeenCalledTimes(reads);
      expect(directory).toHaveBeenCalledTimes(reads);
    },
  );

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
    stream.sessions[0]?.emitStatus("reconnecting");
    expect(cloudDraftChanges.scopeId()).toBeNull();
    expect(pool).not.toHaveBeenCalled();
    expect(directory).not.toHaveBeenCalled();

    visibility = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    expect(pool).toHaveBeenCalledTimes(1);
    expect(directory).toHaveBeenCalledTimes(1);
  });
});
