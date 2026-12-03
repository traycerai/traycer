import type {
  InstalledSchemaVersion,
  SchemaVersion,
  VersionedRpcRegistry,
} from "@traycer/protocol/framework/index";
import type {
  RequestOfMethodVersion,
  ResponseOfMethodVersion,
} from "@traycer/protocol/host-transport/remote/rpc-types";
import type {
  SettingsShownCopy,
  SettingsShownRows,
} from "@traycer/protocol/host/environment/settings-shown-copy";
import {
  HostRpcError,
  HostRequestAbortedError,
  HostTransportFailureError,
  RetryableTransportError,
  type HostRequestAuthority,
  type HostRequestOptions,
  type RequiredHostMethodVersion,
  type IHostMessenger,
  type RequestOfMethod,
  type ResponseOfMethod,
} from "../../host-transport/host-messenger";

/**
 * Resolver for a single method in the mock host runtime.
 *
 * Handlers receive the canonical request params and return the canonical
 * response body. Throwing inside a handler surfaces as a `HostRpcError`
 * with code `RPC_ERROR`, matching what a real host dispatcher would emit.
 */
export type MockFixtureResponse<
  Method extends string,
  Response,
> = Method extends "config.env.list" | "config.shell.get" | "providers.list"
  ? Omit<Response, "shownCopy" | "shownRows"> & {
      readonly shownCopy?: SettingsShownCopy;
      readonly shownRows?: SettingsShownRows;
    }
  : Method extends "environment.proposals"
    ? Response extends { readonly proposals: readonly (infer Proposal)[] }
      ? Omit<Response, "proposals"> & {
          readonly proposals: readonly (Omit<Proposal, "copy"> & {
            readonly copy?: SettingsShownCopy;
          })[];
        }
      : Response
    : Response extends { readonly shownCopy: SettingsShownCopy }
      ? Omit<Response, "shownCopy"> & {
          readonly shownCopy?: SettingsShownCopy;
        }
      : Response;

export type MockMethodHandler<
  Registry extends VersionedRpcRegistry,
  Method extends keyof Registry & string,
> = (
  params: RequestOfMethod<Registry, Method>,
) =>
  | Promise<MockFixtureResponse<Method, ResponseOfMethod<Registry, Method>>>
  | MockFixtureResponse<Method, ResponseOfMethod<Registry, Method>>;

export type MockHandlerMap<Registry extends VersionedRpcRegistry> = {
  readonly [Method in keyof Registry & string]?: MockMethodHandler<
    Registry,
    Method
  >;
};

/**
 * Discriminated trace event mirroring the per-request WebSocket lifecycle so
 * tests and dev tooling can assert that the simulated messenger walks the same
 * `open → auth → manifest → request → response → close` phases as the real
 * `WsRpcClient`.
 *
 * Every event carries `method` and `requestId` so multi-call traces remain
 * attributable. `request` carries the canonical params; `response` carries
 * either the canonical result or the surfaced `HostRpcError` so callers can
 * inspect both happy and error paths without subscribing to handler internals.
 */
export type MockPhaseEvent =
  | {
      readonly kind: "open";
      readonly method: string;
      readonly requestId: string;
    }
  | {
      readonly kind: "auth";
      readonly method: string;
      readonly requestId: string;
    }
  | {
      readonly kind: "manifest";
      readonly method: string;
      readonly requestId: string;
    }
  | {
      readonly kind: "request";
      readonly method: string;
      readonly requestId: string;
      readonly params: unknown;
    }
  | {
      readonly kind: "response";
      readonly method: string;
      readonly requestId: string;
      readonly result: unknown;
      readonly error: HostRpcError | null;
    }
  | {
      readonly kind: "close";
      readonly method: string;
      readonly requestId: string;
    };

export type MockPhaseListener = (event: MockPhaseEvent) => void;

export type MockPhaseUnsubscribe = () => void;

export interface MockHostMessengerOptions<
  Registry extends VersionedRpcRegistry,
> {
  readonly registry: Registry;
  readonly handlers: MockHandlerMap<Registry>;
  readonly requestId: () => string;
}

/**
 * In-memory `IHostMessenger` used by dev, preview, and shared tests.
 *
 * Keeps the same typed surface as `WsRpcClient` so `gui-app` can bind to
 * either without branching in UI code. The mock only implements the unary
 * request path - streaming/push is deferred at the interface level.
 *
 * The `phases` log and `subscribe()` listener mirror the lifecycle of the
 * real WebSocket client so observability assertions work identically across
 * mock and prod transports.
 */
export class MockHostMessenger<
  Registry extends VersionedRpcRegistry,
> implements IHostMessenger<Registry> {
  private handlers: MockHandlerMap<Registry>;
  private readonly versionedHandlers = new Map<
    string,
    (params: unknown) => unknown
  >();
  private readonly requestIdProvider: () => string;
  private readonly listeners: Set<MockPhaseListener> = new Set();
  readonly calls: Array<{
    readonly method: string;
    readonly params: unknown;
    readonly requestId: string;
    readonly idempotencyKey: string | null;
    readonly authority: HostRequestAuthority;
    /**
     * Recorded, not enforced. The mock has no handshake to check a floor
     * against, so honouring one here would be a fiction; what a test CAN pin
     * on this seam is that the caller attached the requirement it claims to.
     * Enforcement is pinned where it lives, against a real negotiated
     * manifest (`ws-rpc-client.test.ts`).
     */
    readonly requiredHostMethodVersion: RequiredHostMethodVersion | null;
  }> = [];
  readonly phases: MockPhaseEvent[] = [];

  constructor(options: MockHostMessengerOptions<Registry>) {
    this.handlers = options.handlers;
    this.requestIdProvider = options.requestId;
  }

  setHandlers(handlers: MockHandlerMap<Registry>): void {
    this.handlers = handlers;
  }

  setHandlerAtVersion<
    Method extends keyof Registry & string,
    const Version extends InstalledSchemaVersion<Registry[Method]>,
  >(
    method: Method,
    version: Version,
    handler: (
      params: RequestOfMethodVersion<Registry[Method], NoInfer<Version>>,
    ) =>
      | ResponseOfMethodVersion<Registry[Method], NoInfer<Version>>
      | Promise<ResponseOfMethodVersion<Registry[Method], NoInfer<Version>>>,
  ): void {
    this.versionedHandlers.set(methodVersionKey(method, version), (params) =>
      handler(params as RequestOfMethodVersion<Registry[Method], Version>),
    );
  }

  /**
   * Subscribes to lifecycle phase events. Returns an unsubscribe function so
   * callers (typically tests) can scope a listener to a single block without
   * leaking subscriptions across cases.
   */
  subscribe(listener: MockPhaseListener): MockPhaseUnsubscribe {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  requestWithResponseTimeout<Method extends keyof Registry & string>(
    method: Method,
    params: RequestOfMethod<Registry, Method>,
    responseTimeoutMs: number,
    options: HostRequestOptions,
  ): Promise<ResponseOfMethod<Registry, Method>> {
    // The mock runs handlers inline with no transport timers, so the extended
    // response budget has nothing to bound - the call delegates unchanged.
    void responseTimeoutMs;
    return this.request(method, params, options);
  }

  async request<Method extends keyof Registry & string>(
    method: Method,
    params: RequestOfMethod<Registry, Method>,
    options: HostRequestOptions,
  ): Promise<ResponseOfMethod<Registry, Method>> {
    const { idempotencyKey, authority, requiredHostMethodVersion } = options;
    const requestId = this.requestIdProvider();
    this.calls.push({
      method,
      params,
      requestId,
      idempotencyKey,
      authority,
      requiredHostMethodVersion,
    });

    this.emit({ kind: "open", method, requestId });
    this.emit({ kind: "auth", method, requestId });
    this.emit({ kind: "manifest", method, requestId });
    this.emit({ kind: "request", method, requestId, params });

    const versionedHandler =
      options.callerContract?.callerVersion === undefined
        ? undefined
        : this.versionedHandlers.get(
            methodVersionKey(method, options.callerContract?.callerVersion),
          );
    const handler = versionedHandler ?? this.handlers[method];
    if (handler === undefined) {
      const error = new HostRpcError({
        code: "RPC_ERROR",
        message: `No mock handler registered for method '${method}'`,
        requestId,
        method,
        fatalDetails: null,
      });
      this.emit({
        kind: "response",
        method,
        requestId,
        result: null,
        error,
      });
      this.emit({ kind: "close", method, requestId });
      throw error;
    }

    let result: ResponseOfMethod<Registry, Method>;
    let detachAbortListener = (): void => undefined;
    try {
      result = (await awaitAbortableHandler(
        handler(params),
        authority,
        requestId,
        method,
        (detach) => {
          detachAbortListener = detach;
        },
      )) as ResponseOfMethod<Registry, Method>;
    } catch (cause) {
      if (cause instanceof HostRequestAbortedError) {
        this.emit({
          kind: "response",
          method,
          requestId,
          result: null,
          error: cause,
        });
        this.emit({ kind: "close", method, requestId });
        throw cause;
      }
      if (cause instanceof HostRpcError) {
        const error = restampHostRpcError(cause, requestId, method);
        this.emit({
          kind: "response",
          method,
          requestId,
          result: null,
          error,
        });
        this.emit({ kind: "close", method, requestId });
        throw error;
      }
      const error = new HostRpcError({
        code: "RPC_ERROR",
        message: cause instanceof Error ? cause.message : String(cause),
        requestId,
        method,
        fatalDetails: null,
      });
      this.emit({
        kind: "response",
        method,
        requestId,
        result: null,
        error,
      });
      this.emit({ kind: "close", method, requestId });
      throw error;
    } finally {
      detachAbortListener();
    }

    this.emit({
      kind: "response",
      method,
      requestId,
      result,
      error: null,
    });
    this.emit({ kind: "close", method, requestId });
    return result;
  }

  private emit(event: MockPhaseEvent): void {
    this.phases.push(event);
    for (const listener of this.listeners) {
      listener(event);
    }
  }
}

function methodVersionKey(method: string, version: SchemaVersion): string {
  return `${method}@${version.major}.${version.minor}`;
}

/**
 * Re-stamp a handler-thrown `HostRpcError` with THIS request's id/method while
 * preserving its class.
 *
 * The class is part of the contract, not decoration: `HostTransportFailureError`
 * is what tells a caller the host never answered, and `RetryableTransportError`
 * is what the retrying messenger and the compat gate branch on. Rebuilding
 * every throw as a plain `HostRpcError` silently downgraded those to
 * "the host answered with an error", so no test could reach the code paths that
 * exist precisely to tell the two apart.
 */
function restampHostRpcError(
  cause: HostRpcError,
  requestId: string,
  method: string,
): HostRpcError {
  const details = {
    code: cause.code,
    message: cause.message,
    requestId,
    method,
    fatalDetails: cause.fatalDetails,
    doorRefusal: cause.doorRefusal,
    holders: cause.holders,
    staleWrite: cause.staleWrite,
  };
  if (cause instanceof RetryableTransportError) {
    // Carried from the cause, not re-decided: the whole point of this restamp
    // is to preserve the contract the caller's error already states, and
    // `replaySafetyFromKey` is the part of it that decides whether a retry of
    // this call may go out unkeyed.
    return new RetryableTransportError({
      ...details,
      replaySafetyFromKey: cause.replaySafetyFromKey,
    });
  }
  if (cause instanceof HostTransportFailureError) {
    return new HostTransportFailureError(details);
  }
  return new HostRpcError(details);
}

function awaitAbortableHandler<Response>(
  handlerResult: Promise<Response> | Response,
  authority: HostRequestAuthority,
  requestId: string,
  method: string,
  setDetachAbortListener: (detach: () => void) => void,
): Promise<Response> {
  // The caller has already invoked the handler - the mock's host - so an
  // abort from here on may follow a write it applied, as a socket abort after
  // the send may.
  const abortError = (): HostRequestAbortedError =>
    new HostRequestAbortedError({
      message: "Mock host request authority was aborted",
      requestId,
      method,
      mayHaveDispatched: true,
    });
  if (authority.abortSignal.aborted) {
    return Promise.reject(abortError());
  }
  return new Promise<Response>((resolve, reject) => {
    const abort = (): void => reject(abortError());
    authority.abortSignal.addEventListener("abort", abort, { once: true });
    setDetachAbortListener(() => {
      authority.abortSignal.removeEventListener("abort", abort);
    });
    Promise.resolve(handlerResult).then(resolve, reject);
  });
}
