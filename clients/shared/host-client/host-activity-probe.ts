// The host's unauthenticated, loopback-only `GET /activity` side-channel:
// "is any work in progress?" Both restart paths probe it before tearing a
// running host down on a desktop update - the CLI before it reinstalls the
// bytes, and the desktop before its SMAppService unregister->register cycle on
// the macOS host-owned path (where the actual teardown happens after the CLI
// has already returned) - so neither drops in-progress chat/terminal/CLI work.
//
// Fail-safe: any reachable-but-unprobeable outcome (a pre-feature host's 404,
// a malformed body, a connect error, or a timeout) counts as BUSY, so an
// indeterminate answer never green-lights a teardown. Only an explicit
// `busy:false` is treated as idle. This is a plain HTTP GET - no WsRpcClient,
// manifest, or bearer - so an unauthenticated caller can always make the call.

import { timeoutSignal } from "./timeout-signal";

export const ACTIVITY_PROBE_TIMEOUT_MS = 1_500;

/**
 * Returns `true` when the host at `websocketUrl` reports work in progress, or
 * when its idle/busy state can't be determined (fail-safe). Returns `false`
 * only on an explicit `{ "busy": false }`. Callers must already know the host
 * is live (a stale/absent host has nothing to protect and should not be
 * probed).
 */
export async function probeHostActivityBusy(
  websocketUrl: string,
): Promise<boolean> {
  try {
    const response = await fetch(toActivityUrl(websocketUrl), {
      signal: timeoutSignal(ACTIVITY_PROBE_TIMEOUT_MS),
    });
    if (!response.ok) {
      return true;
    }
    const body: unknown = await response.json();
    if (
      typeof body === "object" &&
      body !== null &&
      "busy" in body &&
      typeof body.busy === "boolean"
    ) {
      return body.busy;
    }
    return true;
  } catch {
    return true;
  }
}

/**
 * What one `GET /activity` read says, for a caller that needs more than the
 * busy boolean and has to tell a host that did not say from one that could
 * not be asked.
 *
 * `answered`: something served the request. `busy` follows
 * `probeHostActivityBusy`'s rule exactly - `false` only on an explicit
 * `{ "busy": false }`, `true` for every other answer (a pre-feature host's
 * 404, a malformed body). `terminalsInUse` is the host's count of plain
 * terminals whose shell is alive and that a person has entered a line in, or
 * `null` when the host does not report it: an older host, a host with no
 * terminal subsystem, a non-OK answer, or a value that is not a non-negative
 * integer. `null` is never zero - "not reported" must not read as "none".
 *
 * `unreachable`: nothing answered - a connect error, a malformed URL, or the
 * timeout.
 */
export type HostActivityProbe =
  | {
      readonly kind: "answered";
      readonly busy: boolean;
      readonly terminalsInUse: number | null;
    }
  | { readonly kind: "unreachable" };

/**
 * One `GET /activity` read as a {@link HostActivityProbe}. Resolves, never
 * rejects.
 *
 * Deliberately NOT `probeHostActivityBusy`, whose callers gate a teardown on
 * one boolean and need "can't tell" folded into busy. This reader's caller is
 * a quit deciding whether to ASK before an idle-only stop: it needs the count
 * the host reports beside `busy`, and must not ask on a host that reports
 * none, so "not reported" and "unreachable" each stay distinct from zero.
 */
export async function probeHostActivity(
  websocketUrl: string,
): Promise<HostActivityProbe> {
  let response: Response;
  try {
    response = await fetch(toActivityUrl(websocketUrl), {
      signal: timeoutSignal(ACTIVITY_PROBE_TIMEOUT_MS),
    });
  } catch {
    return { kind: "unreachable" };
  }
  if (!response.ok) {
    return { kind: "answered", busy: true, terminalsInUse: null };
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return { kind: "answered", busy: true, terminalsInUse: null };
  }
  if (typeof body !== "object" || body === null) {
    return { kind: "answered", busy: true, terminalsInUse: null };
  }
  const busy =
    "busy" in body && typeof body.busy === "boolean" ? body.busy : true;
  const terminalsInUse =
    "terminalsInUse" in body &&
    typeof body.terminalsInUse === "number" &&
    Number.isSafeInteger(body.terminalsInUse) &&
    body.terminalsInUse >= 0
      ? body.terminalsInUse
      : null;
  return { kind: "answered", busy, terminalsInUse };
}

/**
 * Returns `true` when SOMETHING is serving HTTP on the host's loopback
 * endpoint - any status code counts, including a pre-feature host's 404.
 * Connect errors, malformed URLs, and timeouts return `false`.
 *
 * Deliberately NOT `probeHostActivityBusy`: that one folds "unreachable"
 * into "busy" so an indeterminate answer can never green-light a teardown.
 * Reachability needs the opposite bias - callers use it to decide whether an
 * incumbent host is really there, and treating an unreachable host as
 * present would strand the machine with no host at all.
 */
export async function probeHostReachable(
  websocketUrl: string,
): Promise<boolean> {
  try {
    await fetch(toActivityUrl(websocketUrl), {
      signal: timeoutSignal(ACTIVITY_PROBE_TIMEOUT_MS),
    });
    return true;
  } catch {
    return false;
  }
}

// Restoration requires the runtime's positive activity answer. The busy
// value says whether it has work, independently of whether it is serving.
export async function probeHostReady(
  websocketUrl: string,
  remainingMs: number,
): Promise<boolean> {
  const budgetMs = Math.floor(Math.min(remainingMs, ACTIVITY_PROBE_TIMEOUT_MS));
  if (budgetMs <= 0) return false;
  try {
    const response = await fetch(toActivityUrl(websocketUrl), {
      redirect: "error",
      signal: timeoutSignal(budgetMs),
    });
    if (response.status !== 200) return false;
    const body: unknown = await response.json();
    return (
      typeof body === "object" &&
      body !== null &&
      "busy" in body &&
      typeof body.busy === "boolean"
    );
  } catch {
    return false;
  }
}

// `ws://127.0.0.1:<port>/rpc` -> `http://127.0.0.1:<port>/activity`. The host
// binds loopback HTTP (not TLS). A malformed URL throws and is caught above as
// the busy fail-safe (`probeHostActivity`: as unreachable).
function toActivityUrl(websocketUrl: string): string {
  const url = new URL(websocketUrl);
  return `http://${url.host}/activity`;
}

/** Suppression only. Caller has validated the running local host's WS URL.
 * A minimal listener can say it is recovering even on a 404. No bearing
 * on readiness, ownership, admission or the restart decision. */
export async function probeTeamRecovery(
  websocketUrl: string,
): Promise<boolean> {
  try {
    const response = await fetch(toActivityUrl(websocketUrl), {
      signal: timeoutSignal(ACTIVITY_PROBE_TIMEOUT_MS),
      redirect: "error",
      cache: "no-store",
    });
    const held = response.headers.get("x-traycer-team-recovery") === "pending";
    void response.body?.cancel().catch(() => {});
    return held && (response.status === 200 || response.status === 404);
  } catch {
    return false;
  }
}
