import { createElement, type ReactNode } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import {
  QueryClient,
  QueryClientProvider,
  queryOptions,
  useQuery,
} from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import {
  resolveCloneSourceOwnerUserId,
  useCloneSourceOwner,
} from "@/hooks/chats/use-clone-source-owner";

interface CloudChatListResult {
  readonly chats: readonly CloudChatSummary[];
}

interface ListQueryControl {
  queryFn: () => Promise<CloudChatListResult | null>;
  retry: boolean;
}

const local = vi.hoisted(() => ({
  record: null as { readonly userId: string } | null,
}));
const listQuery = vi.hoisted(
  (): ListQueryControl & {
    readonly neverAnswer: () => Promise<CloudChatListResult | null>;
  } => {
    const neverAnswer = (): Promise<CloudChatListResult | null> =>
      new Promise<null>(() => undefined);
    return {
      neverAnswer,
      queryFn: neverAnswer,
      retry: false,
    };
  },
);

vi.mock("@/lib/epic-selectors", () => ({ useChatById: () => local.record }));
/** The list as a query whose reads and retries each test drives. */
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatList: (args: { readonly enabled: boolean }) =>
    useQuery(
      queryOptions({
        queryKey: ["cloud-chats"],
        queryFn: () => listQuery.queryFn(),
        retry: listQuery.retry,
        enabled: args.enabled,
      }),
    ),
}));

/**
 * The owner a clone surface sends with `forkSource`.
 *
 * The central case is the third one: no local record, but a
 * cloud row the surface already rendered from. Everything else here pins the
 * ordering and the two ways this must answer `null` rather than guess - the
 * host TRUSTS a value it is given when it holds no facts of its own, so a
 * fabricated owner is worse than an absent one.
 */

function cloudRow(
  chatId: string,
  ownerUserId: string,
  ownerHostId: string,
): CloudChatSummary {
  return {
    identity: { taskId: "epic-1", chatId, ownerUserId },
    ownerHostId,
    createdAt: 1,
    visibility: "task",
    title: null,
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 1,
    headSha256: null,
    publishedAt: null,
    throughRecordSeq: null,
    isOwnedByViewer: false,
  };
}

describe("resolveCloneSourceOwnerUserId", () => {
  it("takes the cloud row's owner when there is no local record - the case the clone used to lose its history on", () => {
    expect(
      resolveCloneSourceOwnerUserId({
        chatId: "chat-1",
        localRecordOwnerUserId: null,
        cloudChats: [
          cloudRow("chat-other", "owner-other", "owner-host"),
          cloudRow("chat-1", "owner-9", "owner-host"),
        ],
        sourceOwnerHostId: null,
      }),
    ).toBe("owner-9");
  });

  it("prefers the local record over the listing - this device's own projection outranks a list it rendered beside", () => {
    expect(
      resolveCloneSourceOwnerUserId({
        chatId: "chat-1",
        localRecordOwnerUserId: "owner-local",
        cloudChats: [cloudRow("chat-1", "owner-9", "owner-host")],
        sourceOwnerHostId: null,
      }),
    ).toBe("owner-local");
  });

  it('treats an empty local owner as no answer and falls through - `""` would fail the wire\'s min(1) and break the clone outright', () => {
    expect(
      resolveCloneSourceOwnerUserId({
        chatId: "chat-1",
        localRecordOwnerUserId: "",
        cloudChats: [cloudRow("chat-1", "owner-9", "owner-host")],
        sourceOwnerHostId: null,
      }),
    ).toBe("owner-9");
    expect(
      resolveCloneSourceOwnerUserId({
        chatId: "chat-1",
        localRecordOwnerUserId: "",
        cloudChats: null,
        sourceOwnerHostId: null,
      }),
    ).toBeNull();
  });

  it("never borrows another chat's owner: a listing without this chat answers null", () => {
    expect(
      resolveCloneSourceOwnerUserId({
        chatId: "chat-1",
        localRecordOwnerUserId: null,
        cloudChats: [cloudRow("chat-other", "owner-other", "owner-host")],
        sourceOwnerHostId: null,
      }),
    ).toBeNull();
  });

  it("answers null while the list is still unresolved, and for no chat at all", () => {
    expect(
      resolveCloneSourceOwnerUserId({
        chatId: "chat-1",
        localRecordOwnerUserId: null,
        cloudChats: null,
        sourceOwnerHostId: null,
      }),
    ).toBeNull();
    expect(
      resolveCloneSourceOwnerUserId({
        chatId: null,
        localRecordOwnerUserId: "owner-local",
        cloudChats: [cloudRow("chat-1", "owner-9", "owner-host")],
        sourceOwnerHostId: null,
      }),
    ).toBeNull();
  });

  // `chatId` is host-minted and NOT unique under a task (`cloud-chat.ts`:
  // identity is the triple), so a listing can carry two rows for one id. The
  // owner drives the host's anti-squat expectation AND, since the shared-chat
  // banner, whether the UI calls a chat the viewer's own - both are wrong to
  // guess at.
  it("disambiguates a colliding chat id by the source's bound host", () => {
    expect(
      resolveCloneSourceOwnerUserId({
        chatId: "chat-1",
        localRecordOwnerUserId: null,
        cloudChats: [
          cloudRow("chat-1", "owner-a", "host-a"),
          cloudRow("chat-1", "owner-b", "host-b"),
        ],
        sourceOwnerHostId: "host-b",
      }),
    ).toBe("owner-b");
  });

  it("answers null for a colliding chat id it cannot disambiguate, rather than taking the first row", () => {
    const colliding = [
      cloudRow("chat-1", "owner-a", "host-a"),
      cloudRow("chat-1", "owner-b", "host-b"),
    ];
    // No host in hand.
    expect(
      resolveCloneSourceOwnerUserId({
        chatId: "chat-1",
        localRecordOwnerUserId: null,
        cloudChats: colliding,
        sourceOwnerHostId: null,
      }),
    ).toBeNull();
    // A host that names neither row.
    expect(
      resolveCloneSourceOwnerUserId({
        chatId: "chat-1",
        localRecordOwnerUserId: null,
        cloudChats: colliding,
        sourceOwnerHostId: "host-c",
      }),
    ).toBeNull();
  });

  // The trap the fork dialog fell into: a published copy is read through the
  // host SERVING it, generally the viewer's own machine. Handed that host as
  // the tie-breaker, a colliding id resolves to the viewer's own unrelated row
  // - a wrong owner, which the host TRUSTS, rather than an absent one. Callers
  // that cannot name the OWNING host must pass `null` and take the degrade.
  it("resolves a collision to the viewer's own row when handed a serving host - why callers must pass the owning host or null", () => {
    const colliding = [
      cloudRow("chat-1", "viewer-user", "viewer-own-host"),
      cloudRow("chat-1", "collaborator-user", "collaborator-host"),
    ];
    // The serving host IS the viewer's own, so this picks the wrong owner...
    expect(
      resolveCloneSourceOwnerUserId({
        chatId: "chat-1",
        localRecordOwnerUserId: null,
        cloudChats: colliding,
        sourceOwnerHostId: "viewer-own-host",
      }),
    ).toBe("viewer-user");
    // ...whereas declining to name a host degrades honestly.
    expect(
      resolveCloneSourceOwnerUserId({
        chatId: "chat-1",
        localRecordOwnerUserId: null,
        cloudChats: colliding,
        sourceOwnerHostId: null,
      }),
    ).toBeNull();
  });

  // The tie-breaker must not become a filter: one row is already unambiguous,
  // and a caller whose bound host disagrees for a reason this function cannot
  // see must not lose the owner it used to resolve.
  it("keeps the single matching row even when the caller's host disagrees", () => {
    expect(
      resolveCloneSourceOwnerUserId({
        chatId: "chat-1",
        localRecordOwnerUserId: null,
        cloudChats: [cloudRow("chat-1", "owner-9", "owner-host")],
        sourceOwnerHostId: "some-other-host",
      }),
    ).toBe("owner-9");
  });
});

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason: Error) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve: ((value: T) => void) | undefined;
  let reject: ((reason: Error) => void) | undefined;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  if (resolve === undefined || reject === undefined) {
    throw new Error("Promise executor did not initialize handlers");
  }
  return { promise, resolve, reject };
}

describe("useCloneSourceOwner", () => {
  function renderOwner() {
    const queryClient = new QueryClient();
    const wrapper = (props: { readonly children: ReactNode }): ReactNode =>
      createElement(
        QueryClientProvider,
        { client: queryClient },
        props.children,
      );
    const hook = renderHook(
      () =>
        useCloneSourceOwner({
          client: null,
          epicId: "epic-1",
          chatId: "chat-1",
          sourceOwnerHostId: null,
        }),
      { wrapper },
    );
    return { queryClient, ...hook };
  }

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    local.record = null;
    listQuery.queryFn = listQuery.neverAnswer;
    listQuery.retry = false;
  });

  it("is loading only while the listing has to name the owner", () => {
    const { queryClient, result, rerender } = renderOwner();
    expect(result.current).toEqual({ ownerUserId: null, isLoading: true });

    // The local record arrives while that read is still under way.
    local.record = { userId: "owner-local" };
    rerender();

    expect(queryClient.isFetching()).toBe(1);
    expect(result.current).toEqual({
      ownerUserId: "owner-local",
      isLoading: false,
    });
  });

  it("stops loading after three failed reads and returns the owner once the list answers", async () => {
    vi.useFakeTimers();
    const attempts: Array<Deferred<CloudChatListResult | null>> = [];
    listQuery.queryFn = () => {
      const attempt = createDeferred<CloudChatListResult | null>();
      attempts.push(attempt);
      return attempt.promise;
    };
    listQuery.retry = true;

    const { result } = renderOwner();
    expect(attempts).toHaveLength(1);
    expect(result.current).toEqual({ ownerUserId: null, isLoading: true });

    await act(async () => {
      attempts[0].reject(new Error("offline"));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current).toEqual({ ownerUserId: null, isLoading: true });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(attempts).toHaveLength(2);
    await act(async () => {
      attempts[1].reject(new Error("offline"));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current).toEqual({ ownerUserId: null, isLoading: true });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(attempts).toHaveLength(3);
    await act(async () => {
      attempts[2].reject(new Error("offline"));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current).toEqual({ ownerUserId: null, isLoading: false });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_000);
    });
    expect(attempts).toHaveLength(4);
    await act(async () => {
      attempts[3].resolve({
        chats: [cloudRow("chat-1", "owner-9", "owner-host")],
      });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current).toEqual({
      ownerUserId: "owner-9",
      isLoading: false,
    });
  });
});
