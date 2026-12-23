import { supportsAntigravityUsage } from "@/lib/rate-limits/antigravity-usage-capability";
import { readNegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";
import { hashKey, type QueryClient } from "@tanstack/react-query";
import type { AccountContext } from "@traycer/protocol/common/schemas";
import type { RequestOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import { stampHostRpcMethod } from "@/lib/host-rpc-policy/host-method-policy-table";
import { withHostQueryErrorBoundary } from "@/lib/query/host-query-error-boundary";
import { queryKeys } from "@/lib/query-keys";
import {
  PROVIDER_RATE_LIMITS_STALE_TIME_MS,
  type RateLimitProviderId,
} from "@/lib/rate-limit-providers";
import {
  buildProviderRateLimitEnvelope,
  convergeProvidersList,
  isProvidersListConvergingResponse,
  mapResponseToProviderRateLimitEnvelope,
  type ProviderRateLimitEnvelope,
  type RateLimitUsageResponse,
} from "@/lib/rate-limits/rate-limit-envelope";
import { isRateLimitReadStillRunningOnHost } from "@/lib/rate-limits/rate-limit-read-status";
import {
  RATE_LIMIT_READ_FOLLOW_UP_DELAY_MS,
  RATE_LIMIT_USAGE_RESPONSE_TIMEOUT_MS,
  RATE_LIMIT_WAVE_STAGGER_MS,
} from "@/lib/rate-limits/rate-limit-timing";

/**
 * The one way the GUI reads an `ephemeralProcess` provider's usage (codex,
 * claude-code, grok - the providers whose host-side read spawns a CLI). Every
 * trigger calls it: a surface mounting, the app-shell's background poll, a
 * turn completing, a person clicking Refresh, a Codex reset credit being spent.
 *
 * Each call is an independent request. Nothing here orders one target behind
 * another, one provider behind another, or one host behind another: how many
 * probes may run at once is the HOST's decision (`provider-probe-gates.ts`
 * there), because only the host sees every caller - every window, the agent
 * tool, the fallback ladder - and only it knows which reads it can answer from
 * its gauge without spawning anything. The one exception is the background
 * poll's own wave (`fetchProviderRateLimitsWave`), which asks for its accounts
 * one after another, each holding the next for at most
 * `RATE_LIMIT_WAVE_STAGGER_MS`, so a poll never starts a burst of probes by
 * itself.
 *
 * `force` is the whole difference between the triggers:
 *
 * - `false` (open, poll, turn completion): skips a key whose reading is younger
 *   than `PROVIDER_RATE_LIMITS_STALE_TIME_MS`, and otherwise asks the host with
 *   `force: false`, which lets it serve its gauge inside its own floors rather
 *   than spawn.
 * - `true` (a click, a spent reset credit): always asks, with `force: true`. A
 *   forced call that finds an AUTOMATIC fetch of the same key in flight waits
 *   for it and then asks again, forced: that automatic request may be answered
 *   from the host's gauge, and a person who clicked Refresh - or just spent a
 *   reset credit - must not be handed the reading from before it.
 *
 * A third trigger reads through `collectProviderRateLimits` below: unforced on
 * the wire like the automatic ones, and past the freshness skip, for a caller
 * whose cache entry is fresh and still worth nothing (a transient failure).
 *
 * `force` never enters the cache key, so every trigger reads and writes the one
 * `(host, provider, profile)` entry the surfaces observe. Those observers stay
 * disabled for this lane (`providerRateLimitQueryOptions`): an observer's own
 * fetch would send no `force` at all, which the wire reads as forced.
 */

type RateLimitUsageParams = RequestOfMethod<
  HostRpcRegistry,
  "host.getRateLimitUsage"
>;

/**
 * The transport call one read makes. `responseTimeoutMs` is this read's frame
 * budget (`RATE_LIMIT_USAGE_RESPONSE_TIMEOUT_MS`); the binding site forwards it
 * to `requestWithResponseTimeout`, since a CLI-backed read legitimately outruns
 * the transport's default frame timeout.
 */
export type ProviderRateLimitRequestFn = (
  method: "host.getRateLimitUsage",
  params: RateLimitUsageParams,
  responseTimeoutMs: number,
) => Promise<RateLimitUsageResponse>;

/**
 * Which host a read goes to and which cache it writes. Snapshotted by the
 * caller at call time, with a requester pinned to `hostId`, so a read that
 * outlives a host switch still answers for the host it asked and writes under
 * that host's key.
 */
export interface ProviderRateLimitFetchScope {
  readonly hostId: string;
  readonly queryClient: QueryClient;
  readonly request: ProviderRateLimitRequestFn;
}

export interface ProviderRateLimitFetchTarget {
  readonly providerId: RateLimitProviderId;
  readonly accountContext: AccountContext;
  readonly profileId: string | null;
}

/**
 * One read's two endings. `settled` is the whole read, including its one
 * delayed collection after a response budget spent on a read the host was
 * still running. `answered` is the read's own request: it settles when that
 * request has an answer, or has failed or spent its response budget
 * (`RATE_LIMIT_USAGE_RESPONSE_TIMEOUT_MS`) - never later than `settled`.
 */
interface ProviderRateLimitRead {
  readonly answered: Promise<void>;
  readonly settled: Promise<void>;
}

interface PendingProviderRateLimitFetch extends ProviderRateLimitRead {
  readonly force: boolean;
}

// One entry per cache key with a fetch of ours in flight. It lets a forced call
// tell an automatic fetch (wait, then ask again) from a forced one (join it),
// and lets a fetch that was cancelled while waiting to collect see that it no
// longer owns the key. Removed BEFORE the entry's `settled` resolves, so a
// forced call chained behind it always finds the slot empty and issues a real
// request. A newer entry can replace one whose fetch was cancelled, which is
// why removal checks identity.
const pendingFetches = new Map<string, PendingProviderRateLimitFetch>();

function waitFor(delayMs: number): Promise<void> {
  // `window.setTimeout`, not the ambient one: the fake-timer suites drive it.
  return new Promise<void>((resolve) => {
    window.setTimeout(resolve, delayMs);
  });
}

/**
 * Reads one target's usage and writes it into that target's cache entry.
 * Resolves when the read settles, never rejects: a failure is kept on the cache
 * entry for its observers, and one target's failure is nobody else's.
 *
 * A `null` scope (the host is not ready yet) resolves immediately and asks
 * nothing, the same readiness gate the observers have.
 */
export function fetchProviderRateLimits(
  scope: ProviderRateLimitFetchScope | null,
  target: ProviderRateLimitFetchTarget,
  opts: { readonly force: boolean },
): Promise<void> {
  return readProviderRateLimits(scope, target, {
    force: opts.force,
    respectRendererFreshness: true,
    onWaveResponse: null,
  }).settled;
}

/**
 * The background poll's wave: {@link fetchProviderRateLimits} with
 * `force: false` for each target in turn, so the accounts a wave reads start
 * their host probes one after another rather than together. The next account
 * starts when the one before has been answered, or once that read has gone
 * `RATE_LIMIT_WAVE_STAGGER_MS` unanswered: a slow read keeps running, within
 * its own response budget (`RATE_LIMIT_USAGE_RESPONSE_TIMEOUT_MS`), and lands
 * on its own while the wave moves on. A read the host is still running at the
 * end of that budget is collected later on its own, as any read's is.
 *
 * Then ONE `providers.list` convergence, once every read of the wave has been
 * answered or has spent its budget, if any of them brought back usage it
 * could change. It runs on its own: the wave itself is over once it has
 * started its last read, so a slow read never holds the next wave, and that
 * wave's read of an account still in flight joins the read already running.
 * A read of the wave converges nothing on its own, so a wave of
 * N accounts refetches `providers.list` once rather than N times; a late
 * collection, landing when the wave may be over, converges as any single read
 * does. A read the wave joins (another trigger's, already in flight)
 * converges as that trigger's does, and one this renderer read meanwhile is
 * skipped as fresh when its turn comes.
 *
 * Resolves once every target's read has started; never rejects.
 */
export async function fetchProviderRateLimitsWave(
  scope: ProviderRateLimitFetchScope | null,
  targets: ReadonlyArray<ProviderRateLimitFetchTarget>,
): Promise<void> {
  if (scope === null) return;
  const responses: RateLimitUsageResponse[] = [];
  const onWaveResponse = (response: RateLimitUsageResponse): void => {
    responses.push(response);
  };
  const answers: Promise<void>[] = [];
  for (const [index, target] of targets.entries()) {
    const answered = readProviderRateLimits(scope, target, {
      force: false,
      respectRendererFreshness: true,
      onWaveResponse,
    }).answered;
    answers.push(answered);
    if (index < targets.length - 1) await answeredOrStaggered(answered);
  }
  void Promise.all(answers).then(() => {
    if (responses.some(isProvidersListConvergingResponse))
      convergeProvidersList(scope.queryClient);
  });
}

/** Settles at `answered`, or `RATE_LIMIT_WAVE_STAGGER_MS` from now if sooner. */
function answeredOrStaggered(answered: Promise<void>): Promise<void> {
  return new Promise<void>((resolve) => {
    const stagger = setTimeout(resolve, RATE_LIMIT_WAVE_STAGGER_MS);
    void answered.then(() => {
      clearTimeout(stagger);
      resolve();
    });
  });
}

/**
 * One unforced read that skips THIS RENDERER's freshness guard, for the one
 * answer where that guard is the wrong default.
 *
 * The guard exists so an automatic trigger cannot re-ask for a reading this
 * renderer only just wrote. A transient failure is a reading by that measure -
 * it is as young as any other - and it says nothing at all about the account,
 * so the surface that promises to read it again (the strip's `transient`
 * segment) cannot get past the guard to the host without this.
 *
 * It stays `force: false` on the wire, which is the whole point: the HOST's
 * read floors still decide whether anything is read, per provider and per
 * reason, with no second opinion about them here. A `timeout` is past that
 * lane's floor and really reads again; a Claude `usage_fetch_failed` is inside
 * the long penalty floor its 429 window earned and is answered from the gauge.
 */
export function collectProviderRateLimits(
  scope: ProviderRateLimitFetchScope | null,
  target: ProviderRateLimitFetchTarget,
): Promise<void> {
  return readProviderRateLimits(scope, target, {
    force: false,
    respectRendererFreshness: false,
    onWaveResponse: null,
  }).settled;
}

function readProviderRateLimits(
  scope: ProviderRateLimitFetchScope | null,
  target: ProviderRateLimitFetchTarget,
  opts: {
    readonly force: boolean;
    readonly respectRendererFreshness: boolean;
    /**
     * A wave's sink for the read's own response, which then converges
     * `providers.list` once for the whole wave; `null` converges per
     * response. A delayed collection always converges per response.
     */
    readonly onWaveResponse:
      | ((response: RateLimitUsageResponse) => void)
      | null;
  },
): ProviderRateLimitRead {
  const done: ProviderRateLimitRead = {
    answered: Promise.resolve(),
    settled: Promise.resolve(),
  };
  if (scope === null) return done;
  const { hostId, queryClient, request } = scope;
  if (target.providerId === "antigravity") {
    const version = readNegotiatedMethodVersion(
      hostId,
      "host.getRateLimitUsage",
    );
    if (!supportsAntigravityUsage(version)) {
      return done;
    }
  }
  const params: RateLimitUsageParams = {
    accountContext: target.accountContext,
    providerId: target.providerId,
    profileId: target.profileId,
  };
  const queryKey = queryKeys.hostMethod<
    HostRpcRegistry,
    "host.getRateLimitUsage"
  >(hostId, "host.getRateLimitUsage", params);
  const pendingKey = hashKey(queryKey);

  const pending = pendingFetches.get(pendingKey);
  // An entry whose query has stopped fetching has nothing left to deliver: it
  // was cancelled (`cancelQueries` idles the query synchronously) or it has
  // just settled and is about to clear. Joining it would hand this caller no
  // read at all, so it is treated as absent.
  const queryState = queryClient.getQueryState(queryKey);
  if (
    pending !== undefined &&
    queryState !== undefined &&
    queryState.fetchStatus !== "idle"
  ) {
    if (!opts.force || pending.force) return pending;
    const forced = pending.settled.then(() =>
      fetchProviderRateLimits(scope, target, { force: true }),
    );
    return { answered: forced, settled: forced };
  }

  if (!opts.force && opts.respectRendererFreshness) {
    const updatedAt = queryClient.getQueryState(queryKey)?.dataUpdatedAt ?? 0;
    if (Date.now() - updatedAt < PROVIDER_RATE_LIMITS_STALE_TIME_MS) {
      return done;
    }
  }

  const force = opts.force;
  function requestUsage(forced: boolean): Promise<RateLimitUsageResponse> {
    // `force` rides the request only - never `params`, which is the cache key.
    return request(
      "host.getRateLimitUsage",
      { ...params, force: forced },
      RATE_LIMIT_USAGE_RESPONSE_TIMEOUT_MS,
    );
  }

  const answered = Promise.withResolvers<void>();
  const settled = Promise.withResolvers<void>();
  const entry: PendingProviderRateLimitFetch = {
    force,
    answered: answered.promise,
    settled: settled.promise,
  };

  // Named, so the host-scoped key stays the sole cache identity.
  // Boundary-wrapped because this writes the same entry the HostRpcError-typed
  // observers read.
  function queryFn(): Promise<ProviderRateLimitEnvelope> {
    return withHostQueryErrorBoundary("host.getRateLimitUsage", async () => {
      const answer = await requestUsage(force).then(
        (response) => ({ response, collected: false }),
        async (error: unknown) => {
          // We stopped waiting, but the host is still reading and will keep
          // what it reads in its gauge. Collect it once, a little later, from
          // that gauge (`force: false`) instead of reporting a failure now and
          // spawning a second probe for an answer already on its way. The
          // entry stays in its fetching state meanwhile, so nothing reads this
          // window as an error. The read's own request is over: a wave moves
          // on to its next account.
          if (!isRateLimitReadStillRunningOnHost(error)) throw error;
          answered.resolve();
          await waitFor(RATE_LIMIT_READ_FOLLOW_UP_DELAY_MS);
          // Cancelled meanwhile (`cancelQueries`): the fetch has settled and
          // left the registry, or a newer fetch of this key has taken its
          // slot. Nobody reads this result, so the host is not asked again.
          // Cancellation is read from our registry, not TanStack's `signal`:
          // reading the signal makes TanStack cancel the fetch when its last
          // observer unmounts, and these observers are passive, so closing
          // the popover would throw away a refresh the host already ran.
          if (pendingFetches.get(pendingKey) !== entry) throw error;
          return { response: await requestUsage(false), collected: true };
        },
      );
      if (opts.onWaveResponse === null || answer.collected) {
        return mapResponseToProviderRateLimitEnvelope({
          response: answer.response,
          queryClient,
          queryKey,
        });
      }
      opts.onWaveResponse(answer.response);
      return buildProviderRateLimitEnvelope(
        queryClient.getQueryData<ProviderRateLimitEnvelope>(queryKey),
        answer.response,
        Date.now(),
      );
    });
  }

  pendingFetches.set(pendingKey, entry);
  void queryClient
    .fetchQuery({
      queryKey,
      queryFn,
      // Freshness was decided above; once a read gets here it must run.
      staleTime: 0,
      // The collection above is the only retry. The app-wide default retries
      // every non-retryable transport error once, which here would re-send the
      // same probe while the first is still running on the host.
      retry: false,
      meta: stampHostRpcMethod(undefined, "host.getRateLimitUsage"),
      gcTime: Infinity,
    })
    .then(
      () => undefined,
      () => undefined,
    )
    .finally(() => {
      if (pendingFetches.get(pendingKey) === entry) {
        pendingFetches.delete(pendingKey);
      }
      answered.resolve();
      settled.resolve();
    });
  return entry;
}

/** Test-only: forget every in-flight fetch so each test starts clean. */
export function __resetProviderRateLimitFetchesForTests(): void {
  pendingFetches.clear();
}
