import {
  readsHostRefusal,
  type AuthorityBoundAuthRevalidator,
  type RevalidateOutcome,
} from "@traycer-clients/shared/auth/bearer-revalidator";
import type { OpenFrameBearerSource } from "@traycer-clients/shared/auth/bearer-source";
import type { VersionedRpcRegistry } from "@traycer/protocol/framework/index";
import { readDoorReason } from "@traycer/protocol/framework/door-reason";
import { isCredentialRefusal } from "@traycer/protocol/host-transport/door-refusal";
import { hostRefusalOf, isAdmittingAnswer } from "./host-door-state";
import {
  HostRpcError,
  HostAuthoritySupersededError,
  HostRequestAbortedError,
  mayHaveReachedHost,
  type HostRequestAuthority,
  type HostRequestOptions,
  type IHostMessenger,
  type RequestOfMethod,
  type ResponseOfMethod,
} from "./host-messenger";
import {
  HostUpdateRestartError,
  withEarlierAttemptDispatch,
  withEpisodeDispatch,
} from "./retrying-messenger";

/**
 * Reads the current bearer string for the retry gate, tolerating a released
 * or empty lease (whose `getBearerToken()` throws) by returning `null`. The
 * gate then compares before/after: when `after` is null, or `after` equals
 * `before`, no rotation happened, so don't retry.
 */
function readBearer(source: OpenFrameBearerSource): string | null {
  try {
    return source.getBearerToken();
  } catch {
    return null;
  }
}

/**
 * A retry refused again for a reason a fresh token answers goes to the revalidator
 * once more so the lease can raise a state; it is never sent a third time. With no
 * recognised reason it is not asked twice: that would renew the sign-in again.
 */
async function reportRefusedAgain(
  auth: AuthorityBoundAuthRevalidator,
  authority: HostRequestAuthority,
  retryCause: unknown,
): Promise<void> {
  if (!readsHostRefusal(auth) || !(retryCause instanceof HostRpcError)) return;
  const refusal = hostRefusalOf(retryCause);
  if (
    refusal === null ||
    refusal.retryable === true ||
    !isCredentialRefusal(refusal)
  )
    return;
  const reason = readDoorReason(refusal.doorReason);
  if (reason === "absent" || reason === "unrecognised") return;
  try {
    await auth.revalidateRefusedBearer(
      authority.bearer,
      authority.endpoint.hostId,
      refusal,
      authority.abortSignal,
    );
  } catch {
    // The retry's own refusal is what the caller is told.
  }
}

/**
 * Which UNAUTHORIZED failures a recovery refreshes and sends again after.
 * `"always"`: every one that is not a retryable transient. `"before-request"`:
 * only a host fatal that ended the call before its request frame (see
 * {@link hostRejectedBeforeRequest}), for a caller that reads a refusal as
 * proof that nothing was done - the second send's answer carries no trace of
 * a first that went out.
 */
export type AuthRecoveryScope = "always" | "before-request";

/**
 * True for a host fatal that ended the call before its request frame was
 * written, such as the host's refusal of the open frame's bearer. A fatal
 * after the send carries the same details but is marked as possibly reaching
 * the host, and a host error envelope carries no fatal details.
 */
export function hostRejectedBeforeRequest(error: unknown): boolean {
  return (
    error instanceof HostRpcError &&
    error.fatalDetails !== null &&
    !mayHaveReachedHost(error)
  );
}

/**
 * Wraps an `IHostMessenger` so a `HostRpcError` with `code ===
 * "UNAUTHORIZED"` triggers `auth.revalidateExpectedBearer(authority.bearer)`
 * before the error propagates. The host never refreshes tokens itself - it
 * only signals `UNAUTHORIZED` - so this wrapper is the single client-side
 * place that closes the refresh loop for unary RPC, shared by the renderer and
 * the CLI.
 *
 * Recovery is bound to the request's own authority, the bearer object that
 * produced the rejected `open`, not to whatever context is current: by the
 * time the refusal arrives the person may have switched account or signed
 * out, and refreshing or signing out that newer context on an old request's
 * say-so would act on a session the refusal says nothing about. A recovery
 * whose bearer is no longer current comes back `"superseded"`.
 *
 * A revalidation that rotated the bearer is followed by one more `request`
 * attempt, whose failure propagates. One that did not rotate rethrows the
 * original error; an abort during recovery rejects with
 * `HostRequestAbortedError`, and a superseded recovery with
 * `HostAuthoritySupersededError`.
 *
 * Recovery never hides that the first attempt may have reached the host (see
 * `mayHaveReachedHost`; a session that went fatal with the request pending is
 * the case that brings one here). After such an attempt an abort during
 * recovery says it may have dispatched, a superseded recovery is an unattested
 * transport failure, and the retry's failure carries the earlier send the way
 * a retry episode's does. A first attempt that never left ends every exit as
 * the paragraph above says.
 */
export function createAuthAwareMessenger<Registry extends VersionedRpcRegistry>(
  inner: IHostMessenger<Registry>,
  auth: AuthorityBoundAuthRevalidator,
  scope: AuthRecoveryScope,
): IHostMessenger<Registry> {
  const runWithAuthRecovery = async <Response>(
    options: HostRequestOptions,
    method: string,
    call: () => Promise<Response>,
  ): Promise<Response> => {
    const { authority } = options;
    // An answered call was admitted, so a later refusal of its token is news again:
    // a result, or the host's own error that refuses no token.
    const answered = async (): Promise<Response> => {
      const admitted = readsHostRefusal(auth)
        ? auth.admissionOf?.(authority.bearer, authority.endpoint.hostId)
        : undefined;
      let response: Response;
      try {
        response = await call();
      } catch (cause) {
        if (cause instanceof HostRpcError && isAdmittingAnswer(cause))
          admitted?.();
        throw cause;
      }
      admitted?.();
      return response;
    };
    try {
      return await answered();
    } catch (cause) {
      if (!(cause instanceof HostRpcError)) throw cause;
      const refusal = hostRefusalOf(cause);
      // A host-only token decides by `doorReason` whatever its code; the sign-in by
      // `UNAUTHORIZED` alone.
      const refused =
        readsHostRefusal(auth) && refusal !== null
          ? isCredentialRefusal(refusal)
          : cause.code === "UNAUTHORIZED";
      if (!refused) throw cause;
      // A transient, host-side rejection (e.g. a JWKS fetch timeout) rides in
      // as `code: "UNAUTHORIZED"` with `retryable === true`. Our bearer is
      // fine, so revalidating it can't help - rethrow the transient failure
      // and let the caller retry the request instead of churning authn.
      if (refusal?.retryable === true) {
        throw cause;
      }
      if (scope === "before-request" && !hostRejectedBeforeRequest(cause)) {
        throw cause;
      }
      // Every exit below that rethrows `cause` hands on this same object, so
      // its own mark already says so; the exits that build a new error state
      // it.
      const sentEarlier = mayHaveReachedHost(cause);
      if (authority.abortSignal.aborted) {
        throw new HostRequestAbortedError({
          message:
            "Host request authority was aborted before authentication recovery",
          requestId: "authority-aborted",
          method,
          mayHaveDispatched: sentEarlier,
        });
      }
      const before = readBearer(authority.bearer);
      let outcome: RevalidateOutcome | "superseded";
      try {
        // The call is the caller of any mint its recovery starts: once it is
        // aborted, that mint reports nothing.
        outcome = readsHostRefusal(auth)
          ? await auth.revalidateRefusedBearer(
              authority.bearer,
              authority.endpoint.hostId,
              refusal,
              authority.abortSignal,
            )
          : await auth.revalidateExpectedBearer(authority.bearer);
      } catch {
        throw cause;
      }
      if (outcome === "superseded") {
        throw withEpisodeDispatch(
          new HostAuthoritySupersededError(),
          method,
          sentEarlier,
        );
      }
      // Anything but a rotation rethrows, and that is the right answer for
      // `local-plane-retained` too: a unary call has no reconnect ladder to put
      // a retained local plane on, and the bearer in hand is the one the host
      // just refused. The caller sees the original failure and decides.
      if (outcome !== "rotated" || authority.abortSignal.aborted) {
        if (authority.abortSignal.aborted) {
          throw new HostRequestAbortedError({
            message:
              "Host request authority was aborted during authentication recovery",
            requestId: "authority-aborted",
            method,
            mayHaveDispatched: sentEarlier,
          });
        }
        throw cause;
      }
      const after = readBearer(authority.bearer);
      // A host-only token renews under an unchanged sign-in lease, so "rotated" is itself
      // the evidence of a new credential.
      if (after === null || (after === before && !readsHostRefusal(auth))) {
        throw cause;
      }
      if (
        options.updatePickWriteFence?.isWritten() === true ||
        options.watchUpdateRestart?.allowsCurrentIncarnation?.() === false
      ) {
        throw cause;
      }
      try {
        return await answered();
      } catch (retryCause) {
        if (
          retryCause instanceof HostUpdateRestartError ||
          options.watchUpdateRestart?.allowsCurrentIncarnation?.() === false
        ) {
          throw cause;
        }
        await reportRefusedAgain(auth, authority, retryCause);
        throw withEarlierAttemptDispatch(retryCause, method, sentEarlier);
      }
    }
  };

  return {
    request<Method extends keyof Registry & string>(
      method: Method,
      params: RequestOfMethod<Registry, Method>,
      options: HostRequestOptions,
    ): Promise<ResponseOfMethod<Registry, Method>> {
      return runWithAuthRecovery(options, method, () =>
        inner.request(method, params, options),
      );
    },
    requestWithResponseTimeout<Method extends keyof Registry & string>(
      method: Method,
      params: RequestOfMethod<Registry, Method>,
      responseTimeoutMs: number,
      options: HostRequestOptions,
    ): Promise<ResponseOfMethod<Registry, Method>> {
      return runWithAuthRecovery(options, method, () =>
        inner.requestWithResponseTimeout(
          method,
          params,
          responseTimeoutMs,
          options,
        ),
      );
    },
  };
}
