import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { ChatLocateRowResponse } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import {
  useChatLocateRowAnswer,
  type ChatLocateRowAnswer,
  type ChatLocateRowArgs,
  type FocusedLocate,
} from "@/hooks/chats/use-chat-locate-row";

/**
 * `chat.locateRow` answers with an ORDINAL, and an ordinal means nothing
 * without the coordinate space it was numbered in. This is a unary RPC on a
 * different connection from the stream, so a restore or a compaction between
 * the host numbering the row and this hook returning the number leaves the
 * client holding a position in a space it has left - in range, fetchable, and
 * pointing at a plausible wrong row, which nothing downstream can detect.
 *
 * These pin both halves of the guard: the epoch is part of the cache key, so a
 * re-base re-asks rather than being served the previous space's answer; and the
 * answer is compared before use, so one already in flight when the re-base
 * happened is discarded rather than jumped to.
 */
interface CapturedHostQuery {
  readonly client: object | null;
  readonly method: string;
  readonly params: {
    readonly epicId: string;
    readonly chatId: string;
    readonly target: { readonly kind: string };
    readonly focused: { readonly ruleVersion: number } | undefined;
  };
  readonly cacheKeyIdentity: ReadonlyArray<unknown> | undefined;
  readonly options: { readonly enabled: boolean | undefined } | null;
  readonly preflight: (() => void) | undefined;
}

const answer = vi.hoisted<{ value: ChatLocateRowResponse | undefined }>(() => ({
  value: undefined,
}));
const captured = vi.hoisted<{ value: CapturedHostQuery | null }>(() => ({
  value: null,
}));
/** What the query reports besides its data: a request in flight, a rejection. */
const status = vi.hoisted<{
  fetching: boolean;
  rejected: boolean;
  error: Error | null;
}>(() => ({
  fetching: false,
  rejected: false,
  error: null,
}));

// No directory entry and no witness: the chat is read from its own host.
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => null,
}));

vi.mock("@/hooks/host/use-host-query", () => ({
  useHostQuery: (args: CapturedHostQuery) => {
    captured.value = args;
    return {
      data: answer.value,
      isFetching: status.fetching,
      isError: status.rejected,
      error: status.error,
    };
  },
}));

function locate(input: {
  readonly epoch: number;
  readonly response: ChatLocateRowResponse | undefined;
  readonly focused: FocusedLocate | null;
  readonly poolStream: ChatLocateRowArgs["poolStream"];
}): ChatLocateRowAnswer {
  answer.value = input.response;
  const { result } = renderHook(() =>
    useChatLocateRowAnswer({
      // The hook only forwards the client; nothing here dispatches.
      client: null,
      epicId: "epic-1",
      chatId: "chat-1",
      target: { kind: "block", blockId: "b-1" },
      epoch: input.epoch,
      focused: input.focused,
      ...(input.poolStream === undefined
        ? {}
        : { poolStream: input.poolStream }),
    }),
  );
  return result.current;
}

function locateInEveryRow(
  epoch: number,
  response: ChatLocateRowResponse,
): ChatLocateRowAnswer {
  return locate({
    epoch,
    response,
    focused: null,
    poolStream: undefined,
  });
}

// Every case starts from a query with no answer, nothing in flight and no
// rejection, whichever describe it is in.
beforeEach(() => {
  answer.value = undefined;
  captured.value = null;
  status.fetching = false;
  status.rejected = false;
  status.error = null;
});

describe("useChatLocateRowAnswer for a window of every row", () => {
  it("takes an ordinal numbered in the epoch the caller is holding", () => {
    expect(locateInEveryRow(7, { found: true, ordinal: 42, epoch: 7 })).toEqual(
      { status: "found", ordinal: 42, row: null },
    );
  });

  it("discards an ordinal numbered in a superseded epoch", () => {
    // The in-flight case: the answer left the host before the re-base and
    // arrives after it. `waiting` puts the jump exactly where an unanswered one
    // already is, and it is re-asked under the new epoch.
    expect(locateInEveryRow(8, { found: true, ordinal: 42, epoch: 7 })).toEqual(
      { status: "waiting" },
    );
  });

  it("varies the cache key by epoch so a re-base re-asks", () => {
    // Without this a superseded answer is simply re-served from cache, and the
    // check above never gets to see it.
    locateInEveryRow(7, { found: true, ordinal: 42, epoch: 7 });
    expect(captured.value?.cacheKeyIdentity).toEqual([7]);
    locateInEveryRow(8, { found: true, ordinal: 42, epoch: 8 });
    expect(captured.value?.cacheKeyIdentity).toEqual([8]);
  });

  it("keys same-epoch pool locate requests by tile and subscription", () => {
    locate({
      epoch: 12,
      response: { found: true, ordinal: 17, epoch: 12 },
      focused: null,
      poolStream: {
        tileInstanceId: "tile-direct",
        subscriptionId: "pool-subscription-a",
        readCurrent: () => "pool-subscription-a",
      },
    });
    const firstKey = captured.value?.cacheKeyIdentity;

    locate({
      epoch: 12,
      response: { found: true, ordinal: 29, epoch: 12 },
      focused: null,
      poolStream: {
        tileInstanceId: "tile-secondary",
        subscriptionId: "pool-subscription-b",
        readCurrent: () => "pool-subscription-b",
      },
    });

    expect(firstKey).toEqual([12, "tile-direct", "pool-subscription-a"]);
    expect(captured.value?.cacheKeyIdentity).toEqual([
      12,
      "tile-secondary",
      "pool-subscription-b",
    ]);
  });

  it("drops an answer from the replaced pool subscription even when the epoch and target still match", () => {
    expect(
      locate({
        epoch: 12,
        response: { found: true, ordinal: 29, epoch: 12 },
        focused: null,
        poolStream: {
          tileInstanceId: "tile-direct",
          subscriptionId: "pool-subscription-old",
          readCurrent: () => "pool-subscription-new",
        },
      }),
    ).toEqual({ status: "missing", cause: "absent" });
    expect(captured.value?.options?.enabled).toBe(false);
    expect(captured.value?.cacheKeyIdentity).toEqual([
      12,
      "tile-direct",
      "pool-subscription-old",
    ]);
  });

  it("stays disabled while there is no unresolved jump", () => {
    answer.value = undefined;
    const { result } = renderHook(() =>
      useChatLocateRowAnswer({
        client: null,
        epicId: "epic-1",
        chatId: "chat-1",
        target: null,
        epoch: 7,
        focused: null,
      }),
    );

    expect(result.current).toEqual({ status: "waiting" });
    expect(captured.value?.options?.enabled).toBe(false);
  });

  function answerNow(epoch: number): ChatLocateRowAnswer {
    const { result } = renderHook(() =>
      useChatLocateRowAnswer({
        client: null,
        epicId: "epic-1",
        chatId: "chat-1",
        target: { kind: "block", blockId: "b-1" },
        epoch,
        focused: null,
      }),
    );
    return result.current;
  }

  it("keeps the difference between a miss and no answer yet", () => {
    answer.value = { found: false };
    expect(answerNow(7)).toEqual({ status: "missing", cause: "absent" });

    answer.value = undefined;
    status.rejected = true;
    status.error = new Error("the connection dropped");
    expect(answerNow(7)).toEqual({ status: "missing", cause: "failed" });

    status.rejected = false;
    expect(answerNow(7)).toEqual({ status: "waiting" });
  });

  it("reads waiting while a new request runs over a cached miss, and missing again if it ends in one", () => {
    answer.value = { found: false };
    status.fetching = true;
    expect(answerNow(7)).toEqual({ status: "waiting" });

    status.fetching = false;
    expect(answerNow(7)).toEqual({ status: "missing", cause: "absent" });
  });

  it("reads a host that does not locate rows as unsupported, which says nothing about the row", () => {
    answer.value = undefined;
    status.rejected = true;
    status.error = new HostRpcError({
      code: "E_HOST_UNSUPPORTED",
      message: "the host does not locate rows",
      requestId: "request-1",
      method: "chat.locateRow",
      fatalDetails: null,
    });
    expect(answerNow(7)).toEqual({ status: "missing", cause: "unsupported" });
  });

  it("reads any other host rejection as failed", () => {
    answer.value = undefined;
    status.rejected = true;
    status.error = new HostRpcError({
      code: "RPC_ERROR",
      message: "the host could not read the chat",
      requestId: "request-2",
      method: "chat.locateRow",
      fatalDetails: null,
    });
    expect(answerNow(7)).toEqual({ status: "missing", cause: "failed" });
  });

  it("reads a found row as found whether or not a request runs", () => {
    answer.value = { found: true, ordinal: 42, epoch: 7 };
    status.fetching = true;
    expect(answerNow(7)).toEqual({ status: "found", ordinal: 42, row: null });
  });
});

describe("useChatLocateRowAnswer for a window of the Focused index", () => {
  const RULE_VERSION = 3;
  const STREAM = 5;

  function entry(rowId: string): RowSkeletonEntry {
    return {
      rowId,
      createdAt: 1,
      role: "assistant",
      byteLength: 64,
      bodyDigest: `d-${rowId}`,
    };
  }

  /** Ordinal 2 is named `held`, or is still empty when `held` is `null`. */
  function focusedHolding(held: string | null): FocusedLocate {
    const skeleton: (RowSkeletonEntry | undefined)[] = [
      entry("row-0"),
      entry("row-1"),
      held === null ? undefined : entry(held),
    ];
    return { ruleVersion: RULE_VERSION, stream: STREAM, skeleton };
  }

  function locateFocused(
    response: ChatLocateRowResponse,
    held: string | null,
  ): ChatLocateRowAnswer {
    return locate({
      epoch: 7,
      response,
      focused: focusedHolding(held),
      poolStream: undefined,
    });
  }

  const LISTED: ChatLocateRowResponse = {
    found: true,
    ordinal: 2,
    epoch: 7,
    rowId: "row-2",
    blockId: "b-1",
  };
  const LISTED_ANSWER: ChatLocateRowAnswer = {
    status: "found",
    ordinal: 2,
    row: { rowId: "row-2", blockId: "b-1" },
  };

  it("asks for the Focused index and keys the request by the window's stream", () => {
    locateFocused(LISTED, "row-2");
    expect(captured.value?.params.focused).toEqual({
      ruleVersion: RULE_VERSION,
    });
    expect(captured.value?.cacheKeyIdentity).toEqual([7, STREAM]);

    locateInEveryRow(7, { found: true, ordinal: 2, epoch: 7 });
    expect(captured.value?.params).not.toHaveProperty("focused");
    expect(captured.value?.cacheKeyIdentity).toEqual([7]);
  });

  it("names the row and block of a listed position", () => {
    expect(locateFocused(LISTED, "row-2")).toEqual(LISTED_ANSWER);
  });

  it("reads a row Focused does not list as hidden, with the record's last listed row", () => {
    expect(
      locateFocused(
        {
          found: false,
          hiddenInFocused: {
            epoch: 7,
            rowId: "row-hidden",
            blockId: "b-1",
            lastListedOrdinal: 1,
          },
        },
        "row-2",
      ),
    ).toEqual({
      status: "hidden",
      row: { rowId: "row-hidden", blockId: "b-1" },
      lastListedOrdinal: 1,
    });
  });

  it("reads waiting while a new request runs over a cached hidden answer", () => {
    const hidden: ChatLocateRowResponse = {
      found: false,
      hiddenInFocused: {
        epoch: 7,
        rowId: "row-hidden",
        blockId: null,
        lastListedOrdinal: null,
      },
    };
    status.fetching = true;
    expect(locateFocused(hidden, "row-2")).toEqual({ status: "waiting" });
  });

  it("does not use an ordinal that names no row as a Focused position", () => {
    expect(
      locateFocused({ found: true, ordinal: 2, epoch: 7 }, "row-2"),
    ).toEqual({ status: "missing", cause: "absent" });
  });

  it("waits while the window names another row at the answered ordinal", () => {
    expect(locateFocused(LISTED, "row-other")).toEqual({ status: "waiting" });
  });

  it("takes a position the window has not named yet", () => {
    expect(locateFocused(LISTED, null)).toEqual(LISTED_ANSWER);
  });

  /** Ordinal 2 keeps its row, which has left the view since it was listed. */
  function locateAfterRowLeft(
    response: ChatLocateRowResponse,
  ): ChatLocateRowAnswer {
    const focused = focusedHolding("row-2");
    return locate({
      epoch: 7,
      response,
      focused: {
        ...focused,
        skeleton: focused.skeleton.map((held) =>
          held?.rowId === "row-2" ? { ...held, focusedClass: "none" } : held,
        ),
      },
      poolStream: undefined,
    });
  }

  it("reads a listed position whose row has left the view as hidden", () => {
    expect(locateAfterRowLeft(LISTED)).toEqual({
      status: "hidden",
      row: { rowId: "row-2", blockId: "b-1" },
      lastListedOrdinal: null,
    });
  });

  it("drops a hidden answer's last listed row once it has left the view", () => {
    expect(
      locateAfterRowLeft({
        found: false,
        hiddenInFocused: {
          epoch: 7,
          rowId: "row-hidden",
          blockId: null,
          lastListedOrdinal: 2,
        },
      }),
    ).toEqual({
      status: "hidden",
      row: { rowId: "row-hidden", blockId: null },
      lastListedOrdinal: null,
    });
  });

  it("discards a hidden answer numbered in another epoch", () => {
    expect(
      locateFocused(
        {
          found: false,
          hiddenInFocused: {
            epoch: 6,
            rowId: "row-hidden",
            blockId: null,
            lastListedOrdinal: null,
          },
        },
        "row-2",
      ),
    ).toEqual({ status: "waiting" });
  });
});
