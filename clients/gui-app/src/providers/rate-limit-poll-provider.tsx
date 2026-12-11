import { useEffect, useEffectEvent, useMemo, useRef } from "react";
import { useAddressableHostId } from "@/hooks/host/use-addressable-host-id";
import { useRefreshProviderRateLimitsOnTurn } from "@/hooks/host/use-refresh-provider-rate-limits-on-turn";
import { useConfiguredRateLimitProviders } from "@/hooks/rate-limits/use-configured-rate-limit-providers";
import { useProviderRateLimitFetchScope } from "@/hooks/rate-limits/use-provider-rate-limit-fetch-scope";
import { fetchProviderRateLimitsWave } from "@/lib/rate-limits/provider-rate-limit-fetch";
import {
  startRateLimitPollSchedule,
  type RateLimitPollSchedule,
} from "@/lib/rate-limits/rate-limit-poll-schedule";
import {
  rateLimitPollCandidates,
  rateLimitPollMembershipKey,
  rateLimitPollTargets,
} from "@/lib/rate-limits/rate-limit-poll-targets";
import { EPHEMERAL_RATE_LIMIT_POLL_INTERVAL_MS } from "@/lib/rate-limits/rate-limit-timing";

/**
 * The long-lived app-shell owner of background usage freshness for the
 * `ephemeralProcess` providers (codex, claude-code, grok), on the app-wide
 * host. It renders nothing and owns two things for the lifetime of the window:
 *
 * 1. The poll: once when the target set is first known or changes, on each
 *    `EPHEMERAL_RATE_LIMIT_POLL_INTERVAL_MS` boundary, and when the window is
 *    shown again (`startRateLimitPollSchedule`), it asks for every
 *    fetch-eligible target whose persisted reading is stale
 *    (`rateLimitPollTargets`), with `force: false`, one read at a time, and
 *    refreshes `providers.list` once when every read of the wave has answered
 *    (`fetchProviderRateLimitsWave`). The host serves what its gauge already
 *    holds and bounds the probes it does run; a target whose reading is still
 *    fresh in this renderer is skipped before it reaches the wire.
 * 2. OpenCode's HTTP-lane turn refresh, kept mounted even while its popover
 *    and Settings surfaces are closed.
 *
 * The timer PAUSES while `isDocumentVisible()` is false (Page Visibility AND
 * the desktop shell's on-screen bit) and resumes, on its own phase, when the
 * window is shown again. It deliberately does NOT key off window focus
 * (`blur` / `document.hasFocus()`): the core scenario this feature exists for
 * is glancing at the icon while Traycer sits visible-but-unfocused on a second
 * monitor, and pausing on mere focus-loss would break exactly that.
 *
 * `httpFetch` providers are intentionally absent here - their observers opt
 * into table-owned polling directly.
 */
export function RateLimitPollProvider(): null {
  const hostId = useAddressableHostId();
  const fetchScope = useProviderRateLimitFetchScope();
  const configuredProviders = useConfiguredRateLimitProviders();
  useRefreshProviderRateLimitsOnTurn(
    "opencode",
    null,
    configuredProviders.some(({ providerId }) => providerId === "opencode"),
  );

  const candidates = useMemo(
    () => rateLimitPollCandidates(configuredProviders),
    [configuredProviders],
  );
  const membershipKey = rateLimitPollMembershipKey(candidates);

  // Staleness is judged when the wave starts, not when the list last rendered.
  const readDueTargets = useEffectEvent((): Promise<void> =>
    fetchProviderRateLimitsWave(
      fetchScope,
      rateLimitPollTargets(candidates, Date.now()),
    ),
  );

  // The schedule, gated on host presence. Surfaces still populate their own
  // targets on mount; this only does the background refresh. Declared before
  // the membership effect so a host change starts the schedule that effect
  // then asks.
  const schedule = useRef<RateLimitPollSchedule | null>(null);
  useEffect(() => {
    if (hostId === null) return;
    const started = startRateLimitPollSchedule({
      wave: readDueTargets,
      intervalMs: EPHEMERAL_RATE_LIMIT_POLL_INTERVAL_MS,
    });
    schedule.current = started;
    return () => {
      started.dispose();
      if (schedule.current === started) schedule.current = null;
    };
  }, [hostId]);

  useEffect(() => {
    if (hostId === null) return;
    schedule.current?.pollNow();
  }, [hostId, membershipKey]);

  return null;
}
