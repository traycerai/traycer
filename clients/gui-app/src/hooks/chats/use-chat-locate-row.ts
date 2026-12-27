import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import { useMemo } from "react";
import { HostRequestControlFlowError } from "@traycer-clients/shared/host-client/host-request-coordinator";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  ChatLocateRowResponse,
  TranscriptRowLocator,
} from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import type { ChatTranscriptReader } from "@/stores/chats/use-transcript-on-screen";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";

/**
 * Where a cross-tile jump target sits, when only the host can say.
 *
 * The client resolves some jump targets itself and reads the ordinal off the
 * skeleton it already holds. Five kinds it cannot. A `block` anchor, a
 * `sent-message` anchor, a `receipt` anchor and an `approval` anchor (the
 * inline plan card) are all found by walking RENDERED models, and a cold
 * row has none. A `message` anchor naming an ASSISTANT record has no row
 * id to look up either way: those rows are turn-keyed, and the durable id
 * survives only as the rendered model's `persistentMessageId` - so the
 * skeleton read misses and the rendered read needs the very hydration
 * being waited on.
 *
 * Waiting for such a row is a deadlock rather than a delay - the scroll drives
 * hydration and the scroll is what the unresolved jump is holding back - so the
 * host is asked where the row is and the answer feeds the same
 * `requestTranscriptOrdinal` channel every other cold target uses.
 *
 * Disabled by passing `target: null`, which is the ordinary state: the query
 * exists only for the beat between an unresolved jump and the row landing.
 *
 * ## The answer is a coordinate, so it is checked against the space
 *
 * This is a unary RPC on a different connection from the stream. Between the
 * host numbering the row and this hook returning the number the transcript can
 * be re-based - a restore, a checkpoint, a compaction - and an ordinal from a
 * superseded epoch is in-range, fetchable, and points at the wrong row. So the
 * caller passes the epoch its window is holding, the answer is discarded unless
 * the two agree, and the epoch is part of the cache key so a re-base re-asks
 * rather than re-serving. It is the same rule a `loadRange` response is subject
 * to, deliberately: one coordinate, one notion of when it is usable.
 *
 * ## The Focused index
 *
 * A window that counts in the Focused index asks for a position in it. The
 * host finds the row among ALL the chat's rows, as for the other index, and
 * then says where Focused lists it - or that Focused does not (`hidden`). Both
 * answers name the row and the block the target resolved to, because a reduced
 * turn can have left that block out of the records the client holds.
 *
 * ## Not retried, and not an error surface
 *
 * `retry: false` and no `onError` toast. `found: false` is an ordinary answer -
 * the block may belong to a turn a checkpoint removed - and an older host
 * rejects the method outright with `E_HOST_UNSUPPORTED`, which is the correct
 * degrade rather than a fault: that host serves the whole transcript, so the
 * row is never cold and the jump resolves on its own. Both cases land on the
 * same behavior the jump already has for a target that never arrives, which is
 * to time out quietly. `waiting` and `missing` stay apart for the caller that
 * must give up on a target the moment the host does (chat find's index read).
 */
export function useChatLocateRowAnswer(
  args: ChatLocateRowArgs,
): ChatLocateRowAnswer {
  const { chatId, epicId, epoch, focused, target, poolStream } = args;
  const client = useChatTranscriptRequester(args);
  const fence = chatQueryFence(poolStream);
  const query = useHostQuery<HostRpcRegistry, "chat.locateRow">({
    client,
    method: "chat.locateRow",
    // The disabled shape still needs well-typed params. A `block` locator with
    // an empty id is never dispatched - `enabled` is false in exactly that
    // case - and it keeps the key stable while no jump is outstanding.
    params: {
      epicId,
      chatId,
      target: target ?? { kind: "block", blockId: "" },
      ...(focused === null
        ? {}
        : { focused: { ruleVersion: focused.ruleVersion } }),
    },
    cacheKeyIdentity: [
      epoch,
      ...fence.identity,
      ...(focused === null ? [] : [focused.stream]),
    ],
    ...fence.dispatchGuard,
    options: {
      enabled: target !== null && fence.open,
      // A row's ordinal is not immutable - an earlier row appearing shifts it -
      // but the answer is consumed within the same jump, and a jump re-issued
      // later advances `requestId` and asks again. Caching across the tile's
      // life would hand a stale position to a much later jump.
      staleTime: 0,
      gcTime: 0,
      retry: false,
    },
  });
  const { data, error, isError, isFetching } = query;
  const located = useMemo(() => {
    if (data === undefined) return null;
    return focused === null
      ? locatedInEveryRow(data, epoch)
      : locatedInFocused(data, epoch, focused);
  }, [data, epoch, focused]);
  if (target === null) return WAITING;
  if (!fence.open) return ABSENT;
  if (located === null) {
    if (!isError) return WAITING;
    return error instanceof HostRpcError && error.code === "E_HOST_UNSUPPORTED"
      ? UNSUPPORTED
      : FAILED;
  }
  // "No row to land on" stands only once no new ask is in flight: a reader
  // mounted to ask again finds the earlier answer still cached while its own
  // request runs, and the row may have come into the view since. (A rejection
  // needs no such guard: asking again puts the query back to pending, out of
  // its error.)
  return located.status !== "found" && isFetching ? WAITING : located;
}

export type ChatReadPeer = Pick<
  ChatTranscriptReader,
  "servingHostId" | "poolStream"
>;

export interface ChatLocateRowArgs extends ChatReadPeer {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly epicId: string;
  readonly chatId: string;
  readonly target: TranscriptRowLocator | null;
  /**
   * The transcript epoch this caller's window is in. An answer numbered in any
   * other one is discarded.
   */
  readonly epoch: number;
  /** The Focused index the caller's window counts in, or `null`. */
  readonly focused: FocusedLocate | null;
}

/** What a position in the Focused index is asked for and checked against. */
export interface FocusedLocate {
  readonly ruleVersion: number;
  /** The subscription the window came from: two can share an epoch. */
  readonly stream: number;
  readonly skeleton: TranscriptWindow["skeleton"];
}

export function useFocusedLocate(
  transcriptWindow: TranscriptWindow | null,
  stream: number,
): FocusedLocate | null {
  const ruleVersion = transcriptWindow?.focused?.ruleVersion ?? null;
  const skeleton = transcriptWindow?.skeleton ?? null;
  return useMemo(
    () =>
      ruleVersion === null || skeleton === null
        ? null
        : { ruleVersion, stream, skeleton },
    [ruleVersion, skeleton, stream],
  );
}

/** The row a target is in, and the block it resolved to, by the host's word. */
export interface LocatedRow {
  readonly rowId: string;
  readonly blockId: string | null;
}

/**
 * What the host has said about the row so far.
 *
 * - `waiting`: nothing usable yet - disabled, in flight, or answered in an
 *   epoch this window has left (the key change re-asks).
 * - `found`: the ordinal, in this window's epoch. `row` is set for a window of
 *   the Focused index only.
 * - `hidden`: the row exists and Focused does not list it. `lastListedOrdinal`
 *   is the last row Focused does list of the same record, if any. Like
 *   `missing`, it reads `waiting` while the row is asked for again.
 * - `missing`: settled without a row. Final for this target and epoch until
 *   it is asked again: while a new ask is in flight the earlier miss is not
 *   its answer, and it reads `waiting`. `cause` says how it settled: the
 *   host answered that it has no such row (`absent`), the host does not
 *   locate rows at all (`unsupported`, `E_HOST_UNSUPPORTED`), which says
 *   nothing about the row, or the RPC was rejected otherwise (`failed`).
 */
export type ChatLocateRowAnswer =
  | { readonly status: "waiting" }
  | {
      readonly status: "found";
      readonly ordinal: number;
      readonly row: LocatedRow | null;
    }
  | {
      readonly status: "hidden";
      readonly row: LocatedRow;
      readonly lastListedOrdinal: number | null;
    }
  | {
      readonly status: "missing";
      readonly cause: "absent" | "unsupported" | "failed";
    };

const WAITING: ChatLocateRowAnswer = { status: "waiting" };
const ABSENT: ChatLocateRowAnswer = { status: "missing", cause: "absent" };
const UNSUPPORTED: ChatLocateRowAnswer = {
  status: "missing",
  cause: "unsupported",
};
const FAILED: ChatLocateRowAnswer = { status: "missing", cause: "failed" };

// The epoch check is load-bearing rather than belt-and-braces: the cache key
// stops a SUPERSEDED answer being re-served, and this stops an in-flight one
// landing after the re-base that voided it. Falling back to `waiting` puts the
// jump exactly where an unanswered one already is - waiting, and re-asked under
// the new epoch by the key change.
function locatedInEveryRow(
  data: ChatLocateRowResponse,
  epoch: number,
): ChatLocateRowAnswer {
  if (!data.found) return ABSENT;
  if (data.epoch !== epoch) return WAITING;
  return { status: "found", ordinal: data.ordinal, row: null };
}

function locatedInFocused(
  data: ChatLocateRowResponse,
  epoch: number,
  focused: FocusedLocate,
): ChatLocateRowAnswer {
  // A row can leave the view after the host answered. It keeps its ordinal, and
  // there is nothing to load at it.
  const leftOut = (ordinal: number): boolean =>
    focused.skeleton.at(ordinal)?.focusedClass === "none";
  if (!data.found) {
    const hidden = data.hiddenInFocused;
    if (hidden === undefined) return ABSENT;
    if (hidden.epoch !== epoch) return WAITING;
    const { rowId, blockId, lastListedOrdinal: last } = hidden;
    return {
      status: "hidden",
      row: { rowId, blockId },
      lastListedOrdinal: last === null || leftOut(last) ? null : last,
    };
  }
  // Without a row id the ordinal counts every row, not the Focused ones.
  if (data.rowId === undefined) return ABSENT;
  const held = focused.skeleton.at(data.ordinal);
  if (
    data.epoch !== epoch ||
    (held !== undefined && held.rowId !== data.rowId)
  ) {
    return WAITING;
  }
  const row = { rowId: data.rowId, blockId: data.blockId ?? null };
  return leftOut(data.ordinal)
    ? { status: "hidden", row, lastListedOrdinal: null }
    : { status: "found", ordinal: data.ordinal, row };
}

export function useChatTranscriptRequester(
  args: Pick<ChatLocateRowArgs, "client" | "servingHostId" | "poolStream">,
): ChatLocateRowArgs["client"] {
  const chatHostClient = args.client;
  // Asked of the peer that serves this chat's transcript, the same one its
  // stream is open on: an ordinal is only meaningful in that peer's window.
  const chatHostId = useRequesterHostId(chatHostClient) ?? "";
  const servingHostId =
    args.poolStream === undefined
      ? (args.servingHostId ?? chatHostId)
      : POOL_HOST_ID;
  return useMemo(
    () =>
      chatHostClient === null || servingHostId === chatHostId
        ? chatHostClient
        : chatHostClient.createRequesterForHostId(servingHostId),
    [chatHostClient, chatHostId, servingHostId],
  );
}

export function currentChatStream(
  poolStream: ChatReadPeer["poolStream"],
): boolean {
  return (
    poolStream === undefined ||
    (poolStream.subscriptionId !== null &&
      poolStream.readCurrent() === poolStream.subscriptionId)
  );
}

export function chatQueryFence(poolStream: ChatLocateRowArgs["poolStream"]) {
  if (poolStream === undefined)
    return { identity: [], open: true, dispatchGuard: {} };
  const { tileInstanceId, subscriptionId } = poolStream;
  return {
    identity: [tileInstanceId, subscriptionId],
    open: currentChatStream(poolStream),
    dispatchGuard: {
      dispatchIsCurrent: () => currentChatStream(poolStream),
      preflight: () => {
        if (!currentChatStream(poolStream))
          throw new HostRequestControlFlowError("request-superseded");
      },
    },
  };
}
