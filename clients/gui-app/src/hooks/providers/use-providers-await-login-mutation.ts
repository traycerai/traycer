import { type UseMutationResult } from "@tanstack/react-query";
import {
  HostRpcError,
  HostMethodVersionUnsatisfiedError,
  type RequiredHostMethodVersion,
  type RequestOfMethod,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { useQueryClient } from "@tanstack/react-query";
import type { ProviderLoginSignInRequest } from "@traycer/protocol/host/provider-schemas";
import {
  providerProfileSchema,
  PROVIDERS_AWAIT_LOGIN_RESPONSE_BUDGET_MS,
  type ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import { type HostRpcRegistry } from "@/lib/host";
import { useHostClient } from "@/lib/host";
import {
  hostClientUnavailableError,
  type HostDispatchAdmission,
  withHostMutationLifecycleBoundary,
} from "@/hooks/host/use-host-query";
import { withHostQueryErrorBoundary } from "@/lib/query/host-query-error-boundary";
import { SettingsSaveSignInEndedError } from "@/lib/environment/settings-save-follow";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  sendOnPress,
  useWritePress,
  type WritePress,
} from "@/hooks/use-write-press";
import {
  useProviderSignInRecording,
  type SignInRequestRecorder,
} from "@/hooks/providers/use-provider-sign-in-recording";
import type { SignInRecording } from "@traycer-clients/shared/host-client/provider-sign-in-request";
import { hostRefusalOf } from "@traycer-clients/shared/host-transport/host-door-state";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { hostQueryKeys, providersMutationKeys } from "@/lib/query-keys";
import {
  isHostTransportFailure,
  toastFromHostError,
} from "@/lib/host-error-toast";
import {
  retireProfileUsage,
  retireProfileUsageForRecord,
} from "@/lib/rate-limits/retire-profile-usage";
import {
  ANTIGRAVITY_USAGE_REQUIREMENT,
  supportsAntigravityUsage,
} from "@/lib/rate-limits/antigravity-usage-capability";
import { readNegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";
import { commitAuthoritativeProvidersList } from "@/hooks/providers/commit-authoritative-providers-list";
import {
  selectMutationContext,
  useMutationStateOf,
} from "@/hooks/use-mutation-state-of";

type AwaitLoginRequest = RequestOfMethod<
  HostRpcRegistry,
  "providers.awaitLogin"
>;
type AwaitLoginResponse = ResponseOfMethod<
  HostRpcRegistry,
  "providers.awaitLogin"
>;
type AwaitLoginContext = { readonly hostId: string | null };

export type SignInRecordingEnd = Extract<
  SignInRecording,
  { readonly kind: "ended" }
>["reason"];

/** Never on the wire. `signInRecordingEnded` is null when nothing was recorded or the recording went through. */
export type AwaitLoginAnswer = AwaitLoginResponse & {
  readonly signInRecordingEnded: SignInRecordingEnd | null;
};

/**
 * One wait for a login: the wire request, and the caller's way to stop
 * waiting for it.
 *
 * The request names a provider and a profile and nothing else, and the client
 * shares one in-flight `providers.awaitLogin` between identical requests
 * (`host-method-policy-table.ts`, mode `join`). That is right while both
 * waiters wait on the same login, and wrong once one of them has let its
 * login go: its request stays in flight for the seconds the host spends
 * re-probing auth after the child exits, and a sign-in started again inside
 * that window would take that request's "not signed in" for its own answer.
 * Aborting `signal` detaches this wait, so the next one is asked afresh. It is
 * also the only end of a wait whose host has gone away: such a wait is asked
 * again when the host is back (`askAcrossHostAway`), so a caller aborts it
 * when it stops waiting, unmount included.
 *
 * `readsProfileOutcome` is true only for a caller that reads the answer's
 * `profileOutcome`: it alone has the list read again for an answer with no
 * state that names a profile.
 */
export type AwaitLoginVariables = {
  readonly request: AwaitLoginRequest;
  readonly signal: AbortSignal;
  readonly readsProfileOutcome: boolean;
};

// The provider state a login echo carries. Named rather than inlined so the
// capability-stripping helper below states its own contract.
type AwaitLoginProviderState = NonNullable<AwaitLoginResponse["state"]>;

/**
 * Drops `loginCapability` from a mutation state echo so an overlay cannot
 * narrow the cached capability. See the call site for why this one field is
 * different from every other field on the echo.
 *
 * The echo's rows are the frozen profile shape, so a cached row keeps every
 * field the echo does not carry (the list's own projection fields, and any
 * a later list answer adds) and takes the echo's value for every field it
 * does, except `enabled` and `launchCommand`, which only the list decides.
 */
function withoutLoginCapability(
  state: AwaitLoginProviderState,
  cachedProfiles: readonly ProviderProfile[],
  awaitedProfileId: string | null,
) {
  const { loginCapability: _dropped, ...rest } = state;
  return {
    ...rest,
    profiles: rest.profiles.map((profile) => {
      const parsed = providerProfileSchema.parse(profile);
      const cached = cachedProfiles.find(
        (candidate) => candidate.profileId === parsed.profileId,
      );
      return cached === undefined
        ? parsed
        : {
            ...cached,
            ...parsed,
            auth:
              parsed.kind === "managed" &&
              parsed.profileId === awaitedProfileId &&
              parsed.auth.status !== "authenticated"
                ? cached.auth
                : parsed.auth,
            enabled: cached.enabled,
            launchCommand: cached.launchCommand,
          };
    }),
  };
}

/** A final `profileOutcome` is the answer whatever else it carries. */
function signInRequestToRecord(
  data: AwaitLoginResponse,
): ProviderLoginSignInRequest | null {
  if ((data.profileOutcome ?? null) !== null) return null;
  return data.signInRequest ?? null;
}

/**
 * The ask ended with the host rather than by its answer: the connection
 * dropped or never came up (`isHostTransportFailure`), or the host closed it
 * with a fatal it marked retryable, which is how a host announces its own
 * restart or update to a request it was still holding.
 */
export function lostWithHost(error: unknown): error is HostRpcError {
  return (
    error instanceof HostRpcError &&
    (isHostTransportFailure(error) || hostRefusalOf(error)?.retryable === true)
  );
}

/**
 * Whether a sign-in wait is out on `hostId`: an await-login operation still
 * pending, parked waits included, whose operation started against that host.
 * A page that holds a sign-in dialog for the host keeps itself while one is.
 */
export function useSignInWaitingOnHost(hostId: string | null): boolean {
  const contexts = useMutationStateOf(
    { mutationKey: providersMutationKeys.awaitLogin(), status: "pending" },
    selectMutationContext,
  );
  return (
    hostId !== null &&
    contexts.some((context) => waitHostId(context) === hostId)
  );
}

/** The host an await-login operation recorded in `onMutate`, if it has yet. */
function waitHostId(context: unknown): string | null {
  if (typeof context !== "object" || context === null) return null;
  if (!("hostId" in context)) return null;
  return typeof context.hostId === "string" ? context.hostId : null;
}

// The first and the longest gap before a wait lost with its host is asked
// again without having heard that the host is back. Not every host announces
// its return to this window: a computer reached only through Settings' host
// picker, or a local host with no stream bound to it, reconnects silently.
const LOST_WAIT_FIRST_RETRY_MS = 5_000;
const LOST_WAIT_LONGEST_RETRY_MS = 60_000;

/**
 * Asks once, and asks the same question again after an ask was lost with its
 * host: the connection dropped or the host went away (a restart, an update)
 * before it answered. The question names the login, not the connection, so
 * the host answers it again from the state that login left, and the caller
 * gets the host's verdict rather than the lost connection.
 *
 * A lost ask is asked again when the host announces it is back, or after a
 * gap that doubles from {@link LOST_WAIT_FIRST_RETRY_MS} to
 * {@link LOST_WAIT_LONGEST_RETRY_MS}, whichever comes first. A recovery
 * announced while an ask is out counts for that ask, so a host that came back
 * before the lost ask reported in is asked again at once.
 *
 * Anything the host answered and any other failure end the operation. A lost
 * ask is never sent under another Traycer sign-in than the one it started
 * with: a replaced request context ends it too. While a lost ask waits to be
 * asked again, only `signal` and that replacement end it.
 */
async function askAcrossHostAway(
  client: HostClient<HostRpcRegistry>,
  hostId: string | null,
  signal: AbortSignal,
  ask: () => Promise<AwaitLoginResponse>,
): Promise<AwaitLoginResponse> {
  const context = client.getRequestContext();
  let retryMs = LOST_WAIT_FIRST_RETRY_MS;
  for (;;) {
    const recovery: { seen: boolean; wake: (() => void) | null } = {
      seen: false,
      wake: null,
    };
    const unsubscribe = client.onChange((event) => {
      if (event.reason === "auth-changed") {
        recovery.wake?.();
        return;
      }
      if (event.currentHostId !== hostId) return;
      recovery.seen = true;
      recovery.wake?.();
    });
    try {
      let lost: HostRpcError;
      try {
        return await ask();
      } catch (error) {
        if (
          hostId === null ||
          signal.aborted ||
          !lostWithHost(error) ||
          client.getRequestContext() !== context
        ) {
          throw error;
        }
        lost = error;
      }
      if (!recovery.seen) {
        const gapMs = retryMs;
        retryMs = Math.min(retryMs * 2, LOST_WAIT_LONGEST_RETRY_MS);
        await new Promise<void>((resolve, reject) => {
          if (signal.aborted) {
            reject(lost);
            return;
          }
          const finish = (): void => {
            window.clearTimeout(timer);
            signal.removeEventListener("abort", stop);
            recovery.wake = null;
          };
          const stop = (): void => {
            finish();
            reject(lost);
          };
          const askAgain = (): void => {
            finish();
            resolve();
          };
          const timer = window.setTimeout(askAgain, gapMs);
          signal.addEventListener("abort", stop, { once: true });
          recovery.wake = askAgain;
        });
      }
      if (client.getRequestContext() !== context) throw lost;
    } finally {
      unsubscribe();
    }
  }
}

interface PendingAmbientAwait {
  readonly hostId: string;
  timer: number | null;
  controller: AbortController | null;
}
const pendingAmbientAwaits = new WeakMap<AbortSignal, PendingAmbientAwait>();
const detachedAmbientAwaits = new Map<string, Set<AbortController>>();

/** Keep an already-dispatched banner wait alive for at most one response budget. */
export function retainPendingAmbientAwait(
  controller: AbortController,
): boolean {
  const pending = pendingAmbientAwaits.get(controller.signal);
  if (pending === undefined || controller.signal.aborted) return false;
  if (pending.timer === null) {
    pending.controller = controller;
    const detached = detachedAmbientAwaits.get(pending.hostId) ?? new Set();
    detached.add(controller);
    detachedAmbientAwaits.set(pending.hostId, detached);
    pending.timer = window.setTimeout(
      () => controller.abort(),
      PROVIDERS_AWAIT_LOGIN_RESPONSE_BUDGET_MS,
    );
  }
  return true;
}

function removeDetachedAmbientAwait(
  hostId: string,
  controller: AbortController,
): void {
  const detached = detachedAmbientAwaits.get(hostId);
  if (detached === undefined) return;
  detached.delete(controller);
  if (detached.size === 0) detachedAmbientAwaits.delete(hostId);
}

function discardAmbientRetention(signal: AbortSignal): boolean {
  const pending = pendingAmbientAwaits.get(signal);
  if (pending === undefined) return false;
  pendingAmbientAwaits.delete(signal);
  if (pending.timer !== null) window.clearTimeout(pending.timer);
  if (pending.controller === null) return false;
  removeDetachedAmbientAwait(pending.hostId, pending.controller);
  pending.controller.abort();
  return true;
}

function updateAmbientRetention(
  signal: AbortSignal,
  hostId: string | null,
): void {
  if (hostId === null) {
    discardAmbientRetention(signal);
  } else if (!pendingAmbientAwaits.has(signal)) {
    pendingAmbientAwaits.set(signal, { hostId, timer: null, controller: null });
  }
}

// Only a response from a dispatch that enforced the 6.1 host capability can
// prove the Antigravity ambient await used the fixed completion contract.
const guardedAmbientAnswers = new WeakSet<AwaitLoginAnswer>();

/**
 * Every ask and the recording go out only on the press's sign-in. Once it
 * has ended, the recording and the ask after it end as a refused session's
 * do (`session-ended`), and the answer already in hand stands.
 */
async function awaitWithRecording(
  client: HostClient<HostRpcRegistry>,
  variables: AwaitLoginVariables,
  recordSignInRequest: SignInRequestRecorder,
  call: {
    readonly targeted: boolean;
    readonly ambientReconnect: boolean;
    readonly press: WritePress;
    readonly hostId: string | null;
    readonly admitDispatch?: (() => Promise<HostDispatchAdmission>) | undefined;
  },
): Promise<AwaitLoginAnswer> {
  const { targeted, ambientReconnect, press } = call;
  let guardedAnswer = false;
  const ask = (request: AwaitLoginRequest): Promise<AwaitLoginResponse> =>
    askAcrossHostAway(client, call.hostId, variables.signal, async () => {
      const hostId = client.getActiveHostId();
      const guarded =
        ambientReconnect &&
        request.providerId === "antigravity" &&
        request.profileId === null &&
        hostId !== null &&
        supportsAntigravityUsage(
          readNegotiatedMethodVersion(hostId, "host.getRateLimitUsage"),
        );
      updateAmbientRetention(variables.signal, guarded ? hostId : null);
      function requirement(
        requireCapability: boolean,
      ): RequiredHostMethodVersion | null {
        if (requireCapability) return ANTIGRAVITY_USAGE_REQUIREMENT;
        if (targeted)
          return {
            method: "providers.awaitLogin",
            version: { major: 2, minor: 4 },
          };
        return null;
      }
      const send = async (
        requireCapability: boolean,
      ): Promise<AwaitLoginResponse> => {
        variables.signal.throwIfAborted();
        const admission =
          call.admitDispatch === undefined
            ? undefined
            : await call.admitDispatch();
        try {
          admission?.signal.throwIfAborted();
          return await sendOnPress(press, "providers.awaitLogin", null, () =>
            client.requestWithOptions("providers.awaitLogin", request, {
              responseTimeoutMs: PROVIDERS_AWAIT_LOGIN_RESPONSE_BUDGET_MS,
              idempotencyKey: null,
              requiredHostMethodVersion: requirement(requireCapability),
              signal: variables.signal,
              ...(admission === undefined
                ? {}
                : { dispatchSignal: admission.signal }),
            }),
          );
        } finally {
          admission?.release();
        }
      };
      try {
        const response = await send(guarded);
        guardedAnswer = guarded;
        return response;
      } catch (error) {
        if (!guarded || !(error instanceof HostMethodVersionUnsatisfiedError))
          throw error;
        guardedAnswer = false;
        if (discardAmbientRetention(variables.signal)) throw error;
        return send(false);
      }
    });
  function answerWithProof(
    answer: AwaitLoginResponse,
    reason: SignInRecordingEnd | null,
  ): AwaitLoginAnswer {
    const result = { ...answer, signInRecordingEnded: reason };
    if (guardedAnswer) guardedAmbientAnswers.add(result);
    return result;
  }
  const answer = await ask(variables.request);
  const signInRequest = signInRequestToRecord(answer);
  if (signInRequest === null) return answerWithProof(answer, null);
  const recording = await sendOnPress(
    press,
    "providers.recordSignInRequest",
    null,
    () => recordSignInRequest(signInRequest, variables.signal),
  ).catch((error: unknown): SignInRecording => {
    if (error instanceof SettingsSaveSignInEndedError)
      return { kind: "ended", reason: "session-ended" };
    throw error;
  });
  if (recording.kind === "ended") {
    return answerWithProof(answer, recording.reason);
  }
  const next = await ask({
    ...variables.request,
    recordedOperationId: recording.recordedOperationId,
  }).catch((error: unknown) => {
    if (error instanceof SettingsSaveSignInEndedError) return null;
    throw error;
  });
  if (next === null) return answerWithProof(answer, "session-ended");
  // Asked again for the id just recorded: the computer ignored it, so the
  // step ends here rather than recording or asking once more.
  const askedAgain =
    signInRequestToRecord(next)?.operationId === recording.recordedOperationId;
  return answerWithProof(next, askedAgain ? "already-recorded" : null);
}

function isCompletedAmbientReconnect(
  data: AwaitLoginAnswer,
  profileId: string | null,
): boolean {
  return (
    profileId === null &&
    (data.profileOutcome ?? null) === null &&
    data.existingProfileId === null &&
    (data.refusal ?? null) === null &&
    !data.codeRejected &&
    data.signInRecordingEnded === null &&
    (data.installation ?? null) === null &&
    data.state?.auth.status === "authenticated"
  );
}

function awaitAnswerNamesProfile(data: AwaitLoginResponse): boolean {
  const kind = data.profileOutcome?.kind;
  return kind === "signed-in" || kind === "already-signed-in";
}

/**
 * Awaits the honest login-completion edge for a provider on the CURRENT tab's
 * host: the host blocks the response until the `<cli> auth login` child
 * closes, then re-probes and returns that provider's fresh state. This replaces
 * the old 2s `forceAuthRefresh` poll - one request, resolving exactly when the
 * browser flow finishes, so there is no flaky-probe flicker mid-sign-in.
 *
 * On success the returned state is merged into the tab host's `providers.list`
 * cache, so the re-auth gate flips (and unmounts the banner) without a second
 * probe. A `null` state means nothing about the provider changed - nothing was
 * in flight to await, or the host could not install an approved sign-in - and
 * leaves the cache untouched, except that for a caller that reads outcomes
 * (`readsProfileOutcome`) an answer whose `profileOutcome` names a profile has
 * the list read again.
 */
export function useProvidersAwaitLogin(): UseMutationResult<
  AwaitLoginAnswer,
  HostRpcError,
  AwaitLoginVariables,
  AwaitLoginContext
> {
  const client = useTabHostClient();
  const tabHostId = useTabHostId();
  return useProvidersAwaitLoginCore(
    { client, getCacheHostId: () => tabHostId },
    false,
    true,
  );
}

/**
 * Settings-panel variant. It follows the selected host via
 * `HostRuntimeContext`, not a tab-bound host.
 */
export function useHostScopedProvidersAwaitLogin(
  admitDispatch: (() => Promise<HostDispatchAdmission>) | undefined,
): UseMutationResult<
  AwaitLoginAnswer,
  HostRpcError,
  AwaitLoginVariables,
  AwaitLoginContext
> {
  const client = useHostClient();
  return useProvidersAwaitLoginForClient({
    client,
    getCacheHostId: () => client.getActiveHostId(),
    admitDispatch,
  });
}

/** Client-scoped variant, keyed by a caller-supplied cache host id - lets a
 *  caller outside `HostRuntimeContext` (e.g. the picker's tab-scoped
 *  "Add a profile" flow) target an explicit host instead of the
 *  app-wide default. `getCacheHostId` is a separate parameter (not derived
 *  from `client.getActiveHostId()`) so the cache write lands under the
 *  caller's KNOWN host id even while `client` itself is still resolving
 *  (mirrors `useProvidersAwaitLogin`'s tab-scoped `getCacheHostId`). */
export function useProvidersAwaitLoginForClient(args: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly getCacheHostId: () => string | null;
  readonly admitDispatch?: (() => Promise<HostDispatchAdmission>) | undefined;
}): UseMutationResult<
  AwaitLoginAnswer,
  HostRpcError,
  AwaitLoginVariables,
  AwaitLoginContext
> {
  return useProvidersDestinationAwaitLoginForClient(args, false);
}

export function useProvidersDestinationAwaitLoginForClient(
  args: {
    readonly client: HostClient<HostRpcRegistry> | null;
    readonly getCacheHostId: () => string | null;
    readonly admitDispatch?: (() => Promise<HostDispatchAdmission>) | undefined;
  },
  targeted: boolean,
): UseMutationResult<
  AwaitLoginAnswer,
  HostRpcError,
  AwaitLoginVariables,
  AwaitLoginContext
> {
  return useProvidersAwaitLoginCore(args, targeted, false);
}

function useProvidersAwaitLoginCore(
  args: {
    readonly client: HostClient<HostRpcRegistry> | null;
    readonly getCacheHostId: () => string | null;
    readonly admitDispatch?: (() => Promise<HostDispatchAdmission>) | undefined;
  },
  targeted: boolean,
  ambientReconnect: boolean,
): UseMutationResult<
  AwaitLoginAnswer,
  HostRpcError,
  AwaitLoginVariables,
  AwaitLoginContext
> {
  const queryClient = useQueryClient();
  const recordSignInRequest = useProviderSignInRecording();
  const client = args.client;
  const capturePress = useWritePress();
  return usePressCapturedMutation<
    AwaitLoginAnswer,
    HostRpcError,
    AwaitLoginVariables,
    WritePress,
    AwaitLoginContext
  >(capturePress, {
    ...withHostMutationLifecycleBoundary<
      AwaitLoginAnswer,
      AwaitLoginVariables,
      AwaitLoginContext
    >("providers.awaitLogin", {
      mutationKey: providersMutationKeys.awaitLogin(),
      onMutate: () => ({ hostId: args.getCacheHostId() }),
      onSuccess: async (data: AwaitLoginAnswer, variables, context) => {
        if (context.hostId === null) return;
        if (data.profileOutcome?.kind === "signed-in") {
          retireProfileUsageForRecord(
            queryClient,
            context.hostId,
            variables.request.providerId,
            data.profileOutcome.profileId,
          );
        }
        if (targeted) return;
        if (
          !variables.signal.aborted &&
          guardedAmbientAnswers.has(data) &&
          isCompletedAmbientReconnect(data, variables.request.profileId)
        ) {
          retireProfileUsage(
            queryClient,
            context.hostId,
            variables.request.providerId,
            "ambient",
          );
        }
        const next = data.state;
        if (next === null) {
          // This re-read is the one the caller's lookup uses, and it finishes before the caller's handler.
          if (!variables.readsProfileOutcome || !awaitAnswerNamesProfile(data))
            return;
          await queryClient.invalidateQueries({
            queryKey: hostQueryKeys.methodScope(
              context.hostId,
              "providers.list",
            ),
          });
          return;
        }
        await commitAuthoritativeProvidersList({
          queryClient,
          hostId: context.hostId,
          update: (prev) => {
            if (prev === undefined) return prev;
            // Every envelope key the echo does not replace is kept as cached.
            return {
              ...prev,
              providers: prev.providers.map((p) =>
                p.providerId === next.providerId
                  ? // Overlay the echo onto the cached entry rather than
                    // replacing it. The echo is pinned to the frozen
                    // `providerMutationCliStateSchemaV21`, so it does not
                    // carry the provider-pack-registry fields
                    // (`managedInstallState`, `versionVisibility`,
                    // `advisory`) - only `providers.list@5.0` does. A
                    // straight replace would blank whatever the last list
                    // fetch established, since a login cannot change what is
                    // installed. The echo stays authoritative for every
                    // field it does model.
                    //
                    // `loginCapability` is the one field it must NOT be
                    // authoritative for. It is PRESENT on the echo but frozen
                    // at the v4.0 shape, so it lacks `terminalLogin` - and a
                    // present-but-narrower object overwrites wholesale. That
                    // would silently retract the terminal sign-in affordance
                    // the moment any login echo landed, which is exactly when
                    // the user is looking at it. Capability is a property of
                    // the installed CLI, not of a login attempt; only
                    // `providers.list` may set it.
                    {
                      ...p,
                      ...withoutLoginCapability(
                        next,
                        p.profiles,
                        variables.request.profileId,
                      ),
                      ...(prev.profileRecordsEnvironmentId === undefined
                        ? {}
                        : { profiles: p.profiles }),
                    }
                  : p,
              ),
              native: prev.native,
            };
          },
        });
        // The overlay above is optimistic-only, and deliberately cannot be
        // the last word. The echo is pinned to
        // `providerMutationCliStateSchemaV21`, whose field set is the
        // hand-frozen `providerCliStateBaseShapeV40` - strictly narrower than
        // the live `providers.list` row, and a login is exactly the moment the
        // rest of that row moves too (the profile list gains the new account,
        // its ambient identity resolves). Left at the overlay, the screens the
        // user is looking at would keep rendering pre-login values for every
        // field the echo does not model.
        //
        // `commitAuthoritativeProvidersList` invalidates every
        // `PROVIDER_INVALIDATIONS` entry EXCEPT `providers.list` (the one it
        // just wrote), which is right for the force-refresh callers - their
        // payload IS a full list response. It is wrong here, so this path adds
        // the one invalidation the helper withholds: without it the stale
        // fields stand for a full `staleTime` (15 minutes).
        //
        // Note what the refetch will NOT do: enable the provider. Signing in
        // never changes enablement - the row comes back with the same sticky
        // `enabled` it had. Onboarding, the one screen where a sign-in is
        // meant to enable, sends that toggle itself.
        await queryClient.invalidateQueries({
          queryKey: hostQueryKeys.methodScope(context.hostId, "providers.list"),
        });
      },
      onSettled: (_data, _error, variables) => {
        const pending = pendingAmbientAwaits.get(variables.signal);
        if (pending?.timer !== null && pending?.timer !== undefined)
          window.clearTimeout(pending.timer);
        pendingAmbientAwaits.delete(variables.signal);
        if (pending?.controller !== null && pending?.controller !== undefined) {
          removeDetachedAmbientAwait(pending.hostId, pending.controller);
        }
      },
      onError: (error, variables) => {
        // A wait the caller itself dropped is not a failure to confirm
        // anything: the caller already knows how its attempt ended.
        if (variables.signal.aborted) return;
        toastFromHostError(error, "Couldn't confirm sign-in.");
      },
    }),
    // Long-poll: the host holds the response until the OAuth child
    // terminates (bounded by its own 3-minute login timeout). The default
    // ~30 s frame timeout would abandon a healthy sign-in as soon as the
    // user takes longer than that in the browser.
    mutationFn: (variables, write) =>
      withHostQueryErrorBoundary("providers.awaitLogin", async () => {
        if (client === null) {
          return Promise.reject<AwaitLoginAnswer>(
            hostClientUnavailableError("providers.awaitLogin"),
          );
        }
        const retainable =
          ambientReconnect &&
          variables.request.providerId === "antigravity" &&
          variables.request.profileId === null;
        if (retainable) {
          const hostId = client.getActiveHostId();
          if (hostId !== null) {
            const detached = detachedAmbientAwaits.get(hostId);
            detachedAmbientAwaits.delete(hostId);
            if (detached !== undefined) {
              for (const controller of detached) controller.abort();
            }
          }
        }
        return awaitWithRecording(client, variables, recordSignInRequest, {
          targeted,
          ambientReconnect,
          press: write,
          hostId: client.getActiveHostId() ?? args.getCacheHostId(),
          admitDispatch: args.admitDispatch,
        });
      }),
  });
}
