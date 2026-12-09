import type { VersionedRpcRegistry } from "@traycer/protocol/framework/index";
import type {
  SchemaVersion,
  VersionedStreamRpcRegistry,
} from "@traycer/protocol/framework/versioned-stream-rpc";
import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import { hostRpcRouteOf } from "../../host-client/host-rpc-routing";
import type { IStreamSession, StatusChangeHandler } from "../i-stream-session";
import type { StreamParamsProvider } from "../i-stream-client";
import type { ParamsOf } from "../ws-stream-client";
import { RemoteStreamClient } from "./remote-stream-client";

/**
 * Whether Traycer cloud refuses a stream of `method`: it runs on a computer
 * (`target-host` or `sender-host`), so the pool has nothing to answer it with.
 */
export function poolRefusesStream(method: string): boolean {
  const route = hostRpcRouteOf(method);
  return route === "target-host" || route === "sender-host";
}

/**
 * The pool's stream client. A computer-only stream is refused before any
 * frame is sent, with `E_COMPUTER_NEEDED`, the answer dispatch gives a unary
 * call of the same kind; every other stream is the remote session's own.
 */
export class PoolStreamClient<
  RpcRegistry extends VersionedRpcRegistry,
  StreamRegistry extends VersionedStreamRpcRegistry,
> extends RemoteStreamClient<RpcRegistry, StreamRegistry> {
  override subscribeAtVersion<Method extends keyof StreamRegistry & string>(
    method: Method,
    schemaVersion: SchemaVersion,
    params: ParamsOf<StreamRegistry, Method>,
  ): IStreamSession {
    if (poolRefusesStream(method)) return new RefusedStreamSession(method);
    return super.subscribeAtVersion(method, schemaVersion, params);
  }

  override subscribeWithParamsProvider<
    Method extends keyof StreamRegistry & string,
  >(
    method: Method,
    paramsProvider: StreamParamsProvider<StreamRegistry, Method>,
  ): IStreamSession {
    if (poolRefusesStream(method)) return new RefusedStreamSession(method);
    return super.subscribeWithParamsProvider(method, paramsProvider);
  }

  override subscribeWithParamsProviderAtVersion<
    Method extends keyof StreamRegistry & string,
  >(
    method: Method,
    schemaVersion: SchemaVersion,
    paramsProvider: StreamParamsProvider<StreamRegistry, Method>,
  ): IStreamSession {
    if (poolRefusesStream(method)) return new RefusedStreamSession(method);
    return super.subscribeWithParamsProviderAtVersion(
      method,
      schemaVersion,
      paramsProvider,
    );
  }
}

/**
 * A subscription that was never sent: it reports one terminal fatal close,
 * to the handler installed after it is returned, and does nothing else.
 */
class RefusedStreamSession implements IStreamSession {
  private readonly details: FatalErrorDetails;
  private closed = false;

  constructor(method: string) {
    this.details = {
      code: "E_COMPUTER_NEEDED",
      reason: `${method} needs one of your computers`,
      incompatibleMethods: null,
      upgradeGuidance: null,
    };
  }

  sendClientFrame(): void {}

  onServerFrame(): void {}

  onStatusChange(handler: StatusChangeHandler): void {
    // After the caller has finished installing its handlers, as a real
    // session's first transition is.
    queueMicrotask(() => {
      if (this.closed) return;
      this.closed = true;
      handler(
        "closed",
        { kind: "fatalError", details: this.details, signInVerdict: null },
        null,
        null,
      );
    });
  }

  requestReconnect(): void {}

  hasSentOpenRequest(): boolean {
    return false;
  }

  getNegotiatedSchemaVersion(): SchemaVersion | null {
    return null;
  }

  close(): void {
    this.closed = true;
  }
}
