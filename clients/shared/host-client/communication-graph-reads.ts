import type { z } from "zod";
import {
  answersEventDetailsRequest,
  hostCommunicationGraphEventDetailsResponseSchemaV10,
  hostCommunicationGraphFeedPageResponseSchemaV10,
  hostCommunicationGraphPairPageResponseSchemaV10,
  type HostCommunicationGraphEventDetailsResponseV10,
  type HostCommunicationGraphFeedPageResponseV10,
  type HostCommunicationGraphPairPageResponseV10,
} from "@traycer/protocol/host/epic/communication-graph";
import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import {
  HostRpcError,
  type RequestOfMethod,
} from "../host-transport/host-messenger";
import type { HostRequestDispatchOptions, HostRequester } from "./host-client";

/**
 * The only way for a view to read a page of a task's message history, the text
 * and origin of its rows, or a page of one pair's messages.
 *
 * Two peers of the same version hand an answer through as it came off the wire,
 * without parsing it. Here it is parsed whatever the peer's version, so a row
 * never has a key the contract leaves out, and an answer is checked against its
 * request before anything reads it. One that fails is the plain `RPC_ERROR` of
 * an answer this client cannot read: not sent again on its own, and safe to ask
 * again.
 */

type GraphReader = Pick<HostRequester<HostRpcRegistry>, "requestWithOptions">;
type GraphReadOptions = Pick<
  HostRequestDispatchOptions,
  "responseTimeoutMs" | "signal"
>;

type PageMethod =
  | "host.communicationGraph.readPage"
  | "environment.communicationGraph.readPage";
type PairPageMethod =
  | "host.communicationGraph.readPairPage"
  | "environment.communicationGraph.readPairPage";
type DetailsMethod =
  | "host.communicationGraph.readDetails"
  | "environment.communicationGraph.readDetails";

export function readCommunicationGraphPage<Method extends PageMethod>(
  reader: GraphReader,
  method: Method,
  params: RequestOfMethod<HostRpcRegistry, Method>,
  options: GraphReadOptions,
): Promise<HostCommunicationGraphFeedPageResponseV10> {
  return readParsed(
    reader,
    method,
    params,
    options,
    hostCommunicationGraphFeedPageResponseSchemaV10,
  );
}

export async function readCommunicationGraphDetails<
  Method extends DetailsMethod,
>(
  reader: GraphReader,
  method: Method,
  params: RequestOfMethod<HostRpcRegistry, Method>,
  options: GraphReadOptions,
): Promise<HostCommunicationGraphEventDetailsResponseV10> {
  const answer = await readParsed(
    reader,
    method,
    params,
    options,
    hostCommunicationGraphEventDetailsResponseSchemaV10,
  );
  if (!answersEventDetailsRequest(answer, params.eventIds)) {
    throw unreadable(method);
  }
  return answer;
}

export function readCommunicationGraphPairPage<Method extends PairPageMethod>(
  reader: GraphReader,
  method: Method,
  params: RequestOfMethod<HostRpcRegistry, Method>,
  options: GraphReadOptions,
): Promise<HostCommunicationGraphPairPageResponseV10> {
  return readParsed(
    reader,
    method,
    params,
    options,
    hostCommunicationGraphPairPageResponseSchemaV10,
  );
}

async function readParsed<
  Method extends PageMethod | PairPageMethod | DetailsMethod,
  Schema extends z.ZodType,
>(
  reader: GraphReader,
  method: Method,
  params: RequestOfMethod<HostRpcRegistry, Method>,
  { responseTimeoutMs, signal }: GraphReadOptions,
  schema: Schema,
): Promise<z.infer<Schema>> {
  const answer = schema.safeParse(
    await reader.requestWithOptions(method, params, {
      idempotencyKey: null,
      responseTimeoutMs,
      requiredHostMethodVersion: null,
      signal,
    }),
  );
  if (!answer.success) throw unreadable(method);
  return answer.data;
}

function unreadable(method: string): HostRpcError {
  return new HostRpcError({
    code: "RPC_ERROR",
    message: `${method}: the answer is not one this client can read`,
    requestId: "communication-graph-read",
    method,
    fatalDetails: null,
  });
}
