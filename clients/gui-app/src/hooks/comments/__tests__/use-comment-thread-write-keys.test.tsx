import type { ReactNode } from "react";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import { createAppQueryClient } from "@/lib/query-client";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { useCreateCommentThreadForClient } from "@/hooks/comments/use-comment-thread-mutations";
import {
  createKeyedLostAnswerHost,
  type KeyedLostAnswerHost,
} from "@/lib/host/test-support/keyed-lost-answer-host";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  type EpicStreamClientFactory,
  type OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

const toastMocks = vi.hoisted(() => ({
  toast: vi.fn<(message: unknown, options: unknown) => string>(),
  error: vi.fn<(message: unknown) => string>(),
}));

vi.mock("sonner", () => ({
  toast: Object.assign(toastMocks.toast, { error: toastMocks.error }),
}));

/**
 * A comment is posted through the real create hook, a real `HostClient` and the
 * real retrying messenger, to a host that records each request and answers a
 * repeated key with the first answer.
 */
const EPIC_ID = "epic-comment-keys";

const noopEpicStreamClientFactory: EpicStreamClientFactory = () => ({
  applyUpdate: () => undefined,
  awareness: () => undefined,
  applyArtifactRoomUpdate: () => undefined,
  artifactRoomAwareness: () => undefined,
  retryMigration: () => undefined,
  close: () => undefined,
});

// A new object per press, as the composer builds one: a key follows the
// request, not an object left over from an earlier test.
function comment() {
  return {
    epicId: EPIC_ID,
    artifactType: "spec" as const,
    artifactId: "artifact-1",
    content: { type: "doc", content: [] },
    quotedText: "quoted",
  };
}

let queryClient: QueryClient;
let epicHandle: OpenEpicStoreHandle;
let host: KeyedLostAnswerHost | null;
let threads: CommentThreadWire[];

function openHost(addressing: "local" | "pool"): KeyedLostAnswerHost {
  const opened = createKeyedLostAnswerHost(addressing, (keyed) => ({
    "epic.createCommentThread": keyed(
      "epic.createCommentThread",
      (): { threadId: string } => {
        const threadId = `thread-${String(threads.length + 1)}`;
        threads.push({
          threadId,
          resolved: false,
          createdAt: 1,
          comments: [],
          data: { createdByUserId: "user-1", quotedText: "quoted" },
        });
        return { threadId };
      },
    ),
    "epic.listCommentThreads": () => ({ threads }),
  }));
  host = opened;
  return opened;
}

beforeEach(() => {
  threads = [];
  host = null;
  toastMocks.toast.mockReset();
  toastMocks.error.mockReset();
  queryClient = createAppQueryClient();
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "user-1", userName: "user-1", email: "user-1@example.test" },
      { userId: "user-1", username: "user-1" },
      [],
    );
  epicHandle = openStoreForTest({
    epicId: EPIC_ID,
    userId: "user-1",
    factories: {
      streamClientFactory: noopEpicStreamClientFactory,
      laneSelection: null,
    },
    writeCommand: null,
  });
  epicHandle.store.setState({ durabilityStatus: "local" });
});

afterEach(() => {
  cleanup();
  epicHandle.dispose();
  host?.dispose();
  queryClient.clear();
  useAuthStore.getState().setSignedOut();
});

function wrapper(props: { readonly children: ReactNode }): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      <EpicSessionContext.Provider value={epicHandle}>
        {props.children}
      </EpicSessionContext.Provider>
    </QueryClientProvider>
  );
}

function renderCreate(opened: KeyedLostAnswerHost) {
  return renderHook(() => useCreateCommentThreadForClient(opened.requester), {
    wrapper,
  });
}

function keysOf(opened: KeyedLostAnswerHost): ReadonlyArray<string | null> {
  return opened.arrivals.map((arrival) => arrival.key);
}

describe("a comment is posted once", () => {
  it("a comment create whose answer was lost is re-sent with the same key and posts one thread", async () => {
    const opened = openHost("local");
    opened.fates.push("dropped-keyed");
    const { result } = renderCreate(opened);

    const response = await act(() => result.current.mutateAsync(comment()));

    expect(response).toEqual({ threadId: "thread-1" });
    expect(opened.arrivals).toHaveLength(2);
    const [first, second] = keysOf(opened);
    expect(first).not.toBeNull();
    expect(second).toBe(first);
    expect(threads).toHaveLength(1);
    expect(toastMocks.toast).not.toHaveBeenCalled();
    expect(toastMocks.error).not.toHaveBeenCalled();
  });

  it("a comment's Retry after an unknown outcome reuses its key", async () => {
    const opened = openHost("pool");
    opened.fates.push("dropped-ambiguous");
    const { result } = renderCreate(opened);

    await act(async () => {
      await expect(result.current.mutateAsync(comment())).rejects.toThrow();
    });
    // The person is told the outcome is unknown, and the host holds the thread.
    expect(toastMocks.toast).toHaveBeenCalledTimes(1);
    expect(threads).toHaveLength(1);

    // Post pressed again on the same draft.
    const response = await act(() => result.current.mutateAsync(comment()));

    expect(response).toEqual({ threadId: "thread-1" });
    const [first, second] = keysOf(opened);
    expect(first).not.toBeNull();
    expect(second).toBe(first);
    expect(threads).toHaveLength(1);
  });

  it("posting an identical comment after a successful post sends a new key and makes a second comment", async () => {
    const opened = openHost("pool");
    const { result } = renderCreate(opened);

    await act(() => result.current.mutateAsync(comment()));
    await act(() => result.current.mutateAsync(comment()));

    const [first, second] = keysOf(opened);
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(second).not.toBe(first);
    expect(threads).toHaveLength(2);
  });
});

describe("the unknown-outcome notice", () => {
  it("the unknown-outcome notice reads the owner's words", async () => {
    const opened = openHost("pool");
    opened.fates.push("dropped-ambiguous");
    const { result } = renderCreate(opened);

    await act(async () => {
      await expect(result.current.mutateAsync(comment())).rejects.toThrow();
    });

    await waitFor(() => {
      expect(toastMocks.toast).toHaveBeenCalledTimes(1);
    });
    expect(toastMocks.toast.mock.calls[0]?.[0]).toBe(
      "No reply came back, so this may or may not have gone through.",
    );
  });
});
