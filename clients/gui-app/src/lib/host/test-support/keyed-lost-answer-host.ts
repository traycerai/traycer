import { QueryClient } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  POOL_HOST_ID,
  poolHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  MockHostMessenger,
  type MockHandlerMap,
} from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  HostTransportFailureError,
  RetryableTransportError,
  type HostRequestOptions,
  type IHostMessenger,
  type RequestOfMethod,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { createRetryingMessenger } from "@traycer-clients/shared/host-transport/retrying-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import type { HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";

/**
 * What happens to the answer of one request the host applied:
 * - `answered`: it reaches the app.
 * - `dropped-keyed`: the connection drops after the host applied the request,
 *   as the transport reports a keyed send (`replaySafetyFromKey`), so the
 *   retrying messenger sends it again.
 * - `dropped-ambiguous`: the connection drops after the host applied the
 *   request and nothing retries it, so the app is left with an unknown
 *   outcome.
 */
export type AnswerFate = "answered" | "dropped-keyed" | "dropped-ambiguous";

export interface KeyedArrival {
  readonly method: string;
  readonly key: string | null;
}

/**
 * Wraps a method's effect for the recording host: a second arrival of a key
 * answers the first answer and applies nothing; every other arrival applies
 * once and then meets the next queued {@link AnswerFate}.
 */
export type KeyedHandler = <Params, Response>(
  method: string,
  apply: (params: Params) => Response,
) => (params: Params) => Response;

/**
 * A host that records every request it receives and deduplicates keys, behind
 * the real retrying messenger and a real `HostClient`. `fates` is consumed one
 * per applied request, in order; once empty, answers arrive.
 */
export interface KeyedLostAnswerHost {
  readonly requester: HostClient<HostRpcRegistry>;
  readonly arrivals: KeyedArrival[];
  readonly fates: AnswerFate[];
  dispose(): void;
}

const POOL_ENTRY = poolHostDirectoryEntry("wss://pool.test/rpc");
if (POOL_ENTRY === null) throw new Error("pool fixture must build");

export function createKeyedLostAnswerHost(
  addressing: "local" | "pool",
  buildHandlers: (keyed: KeyedHandler) => MockHandlerMap<HostRpcRegistry>,
): KeyedLostAnswerHost {
  const queryClient = new QueryClient();
  const arrivals: KeyedArrival[] = [];
  const fates: AnswerFate[] = [];
  // The mock's handlers see only the params, so the key of the request being
  // dispatched is read from here; the handler runs synchronously inside
  // `request`.
  let currentKey: string | null = null;

  const keyed: KeyedHandler = <Params, Response>(
    method: string,
    apply: (params: Params) => Response,
  ): ((params: Params) => Response) => {
    const answersByKey = new Map<string, Response>();
    return (params: Params): Response => {
      const key = currentKey;
      arrivals.push({ method, key });
      const first = key === null ? undefined : answersByKey.get(key);
      if (first !== undefined) return first;
      const response = apply(params);
      if (key !== null) answersByKey.set(key, response);
      const fate = fates.shift() ?? "answered";
      if (fate === "dropped-keyed") {
        throw new RetryableTransportError({
          replaySafetyFromKey: true,
          code: "RPC_ERROR",
          message: "The connection dropped after the host applied the write.",
          requestId: "dropped-keyed",
          method,
          fatalDetails: null,
        });
      }
      if (fate === "dropped-ambiguous") {
        throw new HostTransportFailureError({
          code: "RPC_ERROR",
          message: "The connection dropped after the request was sent.",
          requestId: "dropped-ambiguous",
          method,
          fatalDetails: null,
        });
      }
      return response;
    };
  };

  const mock = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "keyed-request",
    handlers: buildHandlers(keyed),
  });
  const recording: IHostMessenger<HostRpcRegistry> = {
    request: <Method extends keyof HostRpcRegistry & string>(
      method: Method,
      params: RequestOfMethod<HostRpcRegistry, Method>,
      options: HostRequestOptions,
    ): Promise<ResponseOfMethod<HostRpcRegistry, Method>> => {
      currentKey = options.idempotencyKey;
      return mock.request(method, params, options);
    },
    requestWithResponseTimeout: <Method extends keyof HostRpcRegistry & string>(
      method: Method,
      params: RequestOfMethod<HostRpcRegistry, Method>,
      responseTimeoutMs: number,
      options: HostRequestOptions,
    ): Promise<ResponseOfMethod<HostRpcRegistry, Method>> => {
      currentKey = options.idempotencyKey;
      return mock.requestWithResponseTimeout(
        method,
        params,
        responseTimeoutMs,
        options,
      );
    },
  };

  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) => {
      if (hostId === POOL_HOST_ID) return POOL_ENTRY;
      return hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null;
    },
    messenger: createRetryingMessenger(recording, {
      maxRetries: 2,
      initialDelayMs: 0,
      maxDelayMs: 0,
      sleep: () => Promise.resolve(),
      random: () => 0,
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  return {
    requester:
      addressing === "pool"
        ? spine.createRequesterForHostId(POOL_HOST_ID)
        : spine.createRequester(mockLocalHostEntry),
    arrivals,
    fates,
    dispose: () => {
      queryClient.clear();
    },
  };
}
