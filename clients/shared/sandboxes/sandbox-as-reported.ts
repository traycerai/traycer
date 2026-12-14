import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";

/**
 * A sandbox as a surface reads it. A sandbox is a host on on-demand hardware,
 * so while its host is offline nothing that host last reported about its
 * guest stands (configured or the failure, the phase, the routes), exactly as
 * a computer whose host stopped reporting shows nothing it last said. Only an
 * affirmative `offline` withholds: a host this window has no verdict on keeps
 * its report.
 */
export function sandboxAsReported(
  summary: SandboxSummary,
  hostOffline: boolean,
): SandboxSummary {
  return hostOffline
    ? {
        ...summary,
        guestConfigured: null,
        guestConfigFailureReason: null,
        phase: null,
        routes: null,
      }
    : summary;
}
