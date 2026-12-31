import {
  hostCommunicationGraphPairPageResponseSchemaV20,
  hostCommunicationGraphPairPageResponseSchemaV21,
  type HostCommunicationGraphPairPageResponseV21,
  type HostCommunicationGraphPairPageAnchor,
  type HostCommunicationGraphPairPageResponseV20,
} from "@traycer/protocol/host/epic/communication-graph";
import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import {
  HostRpcError,
  type RequestOfMethod,
} from "../host-transport/host-messenger";
import type { HostRequestDispatchOptions, HostRequester } from "./host-client";

type PairPageMethod =
  | "host.communicationGraph.readPairPage"
  | "environment.communicationGraph.readPairPage";

/**
 * The only way for a view to read a page of one pair's messages.
 *
 * Two peers of the same version hand an answer through as it came off the wire,
 * without parsing it. Here it is parsed whatever the peer's version, so a row
 * never has a key the contract leaves out. An answer that fails, or whose `next`
 * is not older than the `before` asked from, is the plain `RPC_ERROR` of an
 * answer this client cannot read: not sent again on its own, and safe to ask
 * again.
 */
export async function readCommunicationGraphPairPage<
  Method extends PairPageMethod,
>(
  reader: Pick<HostRequester<HostRpcRegistry>, "requestWithOptions">,
  method: Method,
  params: RequestOfMethod<HostRpcRegistry, Method> & {
    readonly after?: never;
    readonly around?: never;
  },
  {
    responseTimeoutMs,
    signal,
  }: Pick<HostRequestDispatchOptions, "responseTimeoutMs" | "signal">,
): Promise<HostCommunicationGraphPairPageResponseV20> {
  const answer = hostCommunicationGraphPairPageResponseSchemaV20.safeParse(
    await reader.requestWithOptions(method, params, {
      idempotencyKey: null,
      responseTimeoutMs,
      requiredHostMethodVersion: null,
      signal,
    }),
  );
  if (answer.success) {
    if (!leadsBack(answer.data, params.before))
      throw new NonAdvancingPairPageError(method);
    return answer.data;
  }
  throw unreadablePairPage(method);
}

/** A readable page whose continuation would repeat or reverse the read. */
export class NonAdvancingPairPageError extends HostRpcError {
  constructor(method: PairPageMethod) {
    super({
      code: "RPC_ERROR",
      message: `${method}: the answer is not one this client can read`,
      requestId: "communication-graph-read",
      method,
      fatalDetails: null,
    });
  }
}

function unreadablePairPage(method: PairPageMethod): HostRpcError {
  return new HostRpcError({
    code: "RPC_ERROR",
    message: `${method}: the answer is not one this client can read`,
    requestId: "communication-graph-read",
    method,
    fatalDetails: null,
  });
}

/** Whether a reader who goes on from the answer gets further back than `before`. */
function leadsBack(
  answer: HostCommunicationGraphPairPageResponseV20,
  before: RequestOfMethod<HostRpcRegistry, PairPageMethod>["before"],
): boolean {
  if (answer.result !== "page" || answer.next === null || before === null) {
    return true;
  }
  const { next } = answer;
  return next.capturedAt === before.capturedAt
    ? next.eventId < before.eventId
    : next.capturedAt < before.capturedAt;
}

type PairPosition = NonNullable<
  RequestOfMethod<HostRpcRegistry, PairPageMethod>["before"]
>;

export type CommunicationGraphPairWindow =
  | {
      readonly around: HostCommunicationGraphPairPageAnchor;
      readonly after?: null;
    }
  | { readonly after: PairPosition; readonly around?: null };

export async function readCommunicationGraphPairWindow<
  Method extends PairPageMethod,
>(
  reader: Pick<HostRequester<HostRpcRegistry>, "requestWithOptions">,
  method: Method,
  params: RequestOfMethod<HostRpcRegistry, Method> &
    CommunicationGraphPairWindow,
  signal: AbortSignal,
): Promise<HostCommunicationGraphPairPageResponseV21> {
  const answer = hostCommunicationGraphPairPageResponseSchemaV21.safeParse(
    await reader.requestWithOptions(method, params, {
      idempotencyKey: null,
      responseTimeoutMs: null,
      requiredHostMethodVersion: {
        method,
        version: {
          major: method === "host.communicationGraph.readPairPage" ? 2 : 1,
          minor: 1,
        },
      },
      signal,
    }),
  );
  if (answer.success) {
    const page = answer.data;
    if (
      page.result === "page" &&
      page.newer &&
      params.after &&
      comparePlace(page.newer, params.after) <= 0
    )
      throw new NonAdvancingPairPageError(method);
    if (coversPairWindow(page, params)) return page;
  }
  throw unreadablePairPage(method);
}

function comparePlace(left: PairPosition, right: PairPosition): number {
  return (
    left.capturedAt - right.capturedAt ||
    (left.eventId < right.eventId ? -1 : Number(left.eventId > right.eventId))
  );
}

function coversPairWindow(
  answer: HostCommunicationGraphPairPageResponseV21,
  window: CommunicationGraphPairWindow,
): boolean {
  if (answer.result === "unavailable") return true;
  const { after, around } = window;
  if (after !== null && after !== undefined) {
    return (
      answer.result === "page" &&
      answer.next === null &&
      answer.anchor === null &&
      answer.events.every(
        (row) =>
          comparePlace(row, after) > 0 &&
          (answer.newer === null || comparePlace(row, answer.newer) <= 0),
      )
    );
  }
  if (around === null || around === undefined) return false;
  if (answer.result === "not-found") return around.kind === "receipt";
  const { anchor, next, newer, events } = answer;
  if (anchor === null) return false;
  if (next !== null && comparePlace(next, anchor) > 0) return false;
  if (newer !== null && comparePlace(newer, anchor) < 0) return false;
  if (
    events.some(
      (row) =>
        (next !== null && comparePlace(next, row) > 0) ||
        (newer !== null && comparePlace(newer, row) < 0),
    )
  )
    return false;
  return around.kind === "position"
    ? comparePlace(around, anchor) === 0
    : events.some(
        (row) =>
          comparePlace(row, anchor) === 0 &&
          row.senderAgentId === around.senderAgentId &&
          row.receiverAgentId === around.receiverAgentId &&
          row.originRefId === around.messageId,
      );
}
