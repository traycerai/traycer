/**
 * Keep context fixtures platform-neutral by avoiding host transports and
 * core auth controllers.
 */
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import {
  createRequestContext,
  identityFromAuthenticatedUser,
  type AuthenticatedIdentity,
  type RequestContext,
  type RequestContextOrigin,
} from "@traycer/protocol/auth/request-context";
import { createAuthenticatedUserFixture } from "./authenticated-user";

export interface RequestContextFixtureOverrides {
  readonly user: AuthenticatedUser | undefined;
  readonly userOverrides: Partial<AuthenticatedUser> | undefined;
  readonly identity: AuthenticatedIdentity | undefined;
  readonly bearerToken: string | undefined;
  readonly origin: RequestContextOrigin | undefined;
  readonly connectionId: string | undefined;
  readonly operationId: string | undefined;
  readonly externalAbortSignal: AbortSignal | undefined;
  /**
   * Pass `false` for an unverified context. Like `createRequestContext`,
   * the fixture treats omission and `undefined` as authorized for peers
   * without verdicts. The resulting context has only two states.
   */
  readonly cloudAuthorized: boolean | undefined;
}

const DEFAULT_BEARER = "test-bearer-token";

function resolveIdentity(
  overrides: Partial<RequestContextFixtureOverrides>,
): AuthenticatedIdentity {
  if (overrides.identity !== undefined) {
    return overrides.identity;
  }
  if (overrides.user !== undefined) {
    return identityFromAuthenticatedUser(overrides.user);
  }
  return identityFromAuthenticatedUser(
    createAuthenticatedUserFixture(overrides.userOverrides),
  );
}

/**
 * Generic builder that allows callers to override every input. Defaults
 * to a `"test"` origin context with a deterministic bearer.
 */
export function createRequestContextFixture(
  overrides: Partial<RequestContextFixtureOverrides>,
): RequestContext {
  const identity = resolveIdentity(overrides);
  return createRequestContext({
    identity,
    bearerToken: overrides.bearerToken ?? DEFAULT_BEARER,
    origin: overrides.origin ?? "test",
    connectionId: overrides.connectionId,
    operationId: overrides.operationId,
    externalAbortSignal: overrides.externalAbortSignal,
    cloudAuthorized: overrides.cloudAuthorized ?? true,
  });
}

/**
 * Host unary RPC fixture. Every host WS open frame mints exactly
 * one of these per accepted connection at the boundary.
 */
export function createHostRpcContextFixture(
  overrides: Partial<RequestContextFixtureOverrides>,
): RequestContext {
  return createRequestContextFixture({
    ...overrides,
    origin: "host-rpc",
    connectionId: overrides.connectionId ?? "test-rpc-connection",
  });
}

/**
 * Host stream fixture. The dispatcher mints `connectionId` per WS
 * accept; tests should mirror that by supplying one (or accepting the
 * default).
 */
export function createHostStreamContextFixture(
  overrides: Partial<RequestContextFixtureOverrides>,
): RequestContext {
  return createRequestContextFixture({
    ...overrides,
    origin: "host-stream",
    connectionId: overrides.connectionId ?? "test-stream-connection",
  });
}

/**
 * Renderer fixture. Renderer/extension flows are single-user and have no
 * connection id; the context is built at the renderer auth boundary.
 */
export function createRendererContextFixture(
  overrides: Partial<RequestContextFixtureOverrides>,
): RequestContext {
  return createRequestContextFixture({
    ...overrides,
    origin: "renderer",
    connectionId: undefined,
  });
}

/**
 * Extension fixture. Same single-user shape as the renderer; the origin
 * tag exists so guard tests can distinguish them when needed.
 */
export function createExtensionContextFixture(
  overrides: Partial<RequestContextFixtureOverrides>,
): RequestContext {
  return createRequestContextFixture({
    ...overrides,
    origin: "extension",
    connectionId: undefined,
  });
}
