import type { VersionedRpcRegistry } from "@traycer/protocol/framework/index";
import type { VersionedStreamRpcRegistry } from "@traycer/protocol/framework/versioned-stream-rpc";
import type {
  HostRequestOptions,
  IHostMessenger,
  RequestOfMethod,
  ResponseOfMethod,
} from "../host-messenger";
import { HostCapabilityMissingError } from "../host-messenger";
import type { IRemoteSession } from "./remote-session";

/**
 * `IHostMessenger` over the persistent remote session — the unary sibling of
 * `WsRpcClient`, selected by `HostDirectoryEntry.kind === "remote"`.
 *
 * sendUnary waits for an in-progress attach instead of spending retries
 * while it dials. A failed attach is pre-send. After send, retries need
 * evidence of no dispatch or a negotiated idempotency key.
 */
export class RemoteHostMessenger<
  RpcRegistry extends VersionedRpcRegistry,
  StreamRegistry extends VersionedStreamRpcRegistry,
> implements IHostMessenger<RpcRegistry> {
  private readonly session: IRemoteSession<RpcRegistry, StreamRegistry>;

  constructor(session: IRemoteSession<RpcRegistry, StreamRegistry>) {
    this.session = session;
  }

  request<Method extends keyof RpcRegistry & string>(
    method: Method,
    params: RequestOfMethod<RpcRegistry, Method>,
    options: HostRequestOptions,
  ): Promise<ResponseOfMethod<RpcRegistry, Method>> {
    // The authority's abort signal releases reads waiting for attach.
    // The session supplies its own relay endpoint and credentials.
    return this.send(method, params, undefined, options);
  }

  /**
   * Applies the caller's response budget to the remote unary timer.
   * The session owns resume and backoff. Slow probes such as
   * `host.getRateLimitUsage` can wait minutes for the config directory
   * lock and need a longer response budget than the 30 s default.
   */
  requestWithResponseTimeout<Method extends keyof RpcRegistry & string>(
    method: Method,
    params: RequestOfMethod<RpcRegistry, Method>,
    responseTimeoutMs: number,
    options: HostRequestOptions,
  ): Promise<ResponseOfMethod<RpcRegistry, Method>> {
    return this.send(method, params, responseTimeoutMs, options);
  }

  private send<Method extends keyof RpcRegistry & string>(
    method: Method,
    params: RequestOfMethod<RpcRegistry, Method>,
    responseTimeoutMs: number | undefined,
    options: HostRequestOptions,
  ): Promise<ResponseOfMethod<RpcRegistry, Method>> {
    const {
      callerContract,
      requiredHostMethodVersion,
      requiredLocalHostCapability,
    } = options;
    if (requiredLocalHostCapability !== undefined) {
      return Promise.reject(
        new HostCapabilityMissingError(requiredLocalHostCapability, "", method),
      );
    }
    return this.session.sendUnary(
      method,
      params,
      options.idempotencyKey,
      options.authority.abortSignal,
      null,
      responseTimeoutMs,
      options.replayMustBeKeyed,
      callerContract === undefined
        ? requiredHostMethodVersion
        : { ...callerContract, requiredHostMethodVersion },
    );
  }
}
