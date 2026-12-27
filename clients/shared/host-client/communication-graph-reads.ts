import {
  hostCommunicationGraphPairPageResponseSchemaV20,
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
  params: RequestOfMethod<HostRpcRegistry, Method>,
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
  if (answer.success && leadsBack(answer.data, params.before)) {
    return answer.data;
  }
  throw new HostRpcError({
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
