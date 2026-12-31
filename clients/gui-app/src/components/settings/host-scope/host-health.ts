import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { ServiceStatusSnapshot } from "@traycer-clients/shared/platform/runner-host";
import type {
  HostLeaseDeadState,
  HostLeaseSnapshot,
} from "@traycer-clients/shared/host-selection/selection-authority-contract";
import {
  deriveHostPresence,
  formatLastSeen,
} from "@/components/settings/panels/my-hosts-model";

export const HOST_UPDATE_REQUIRED_DETAIL =
  "This host is running an older version than this app supports.";

/**
 * ONE health vocabulary for every host, everywhere.
 *
 * Before this, a host could be described by two disjoint vocabularies that
 * never met: the registry-backed presence words ("Online", "Status unknown",
 * "Offline") and the local service words ("Running", "Stopped", "Not
 * installed"). The SAME machine — your own — was rendered with both, in two
 * different cards, and a reader had no way to know they described one thing.
 * That is the defect this type closed.
 *
 * It closed it one layer short, though, and this pass is the rest. The words
 * were unified while their EVIDENCE was not: everything below the local
 * service read came from the cloud DTO, so the app carried a status vocabulary
 * that no amount of firsthand knowledge could correct. Meanwhile the selection
 * authority — which aggregates every window's actual transport outcomes into
 * one verdict per host — was published, consumed by tiles, and invisible here.
 * `hooks/host/use-host-lease.ts` has stated the rule: *all status UI
 * derives from the lease vocabulary; no surface reads sockets, probe caches, or
 * the cloud DTO directly.* This file is what makes that sentence true rather
 * than aspirational.
 *
 * The split is by MEANING rather than by data source:
 *
 *   - `state` is the coarse thing a person acts on. They are mutually
 *     exclusive.
 *   - `detail` carries the honest nuance the old design spent a row of pills
 *     on ("last seen 3h ago"). It is a sentence fragment, never a status word
 *     competing with `state`.
 *
 * `stopped` and `not-installed` are THIS-MACHINE-ONLY: only a machine this
 * client can manage can be in them, and both are actionable rather than merely
 * informational — which is exactly why they must not be flattened into
 * "Offline". A remote host that is off simply reads `offline`.
 *
 * `reported-reachable` is the state that exists because the honest answer for
 * a host this app has no verdict about is neither "Online" nor "Offline". See
 * `deriveHostPresence`.
 */
export type HostHealthState =
  | "online"
  | "reported-reachable"
  | "restarting"
  | "unknown"
  | "offline"
  | "update-required"
  | "removed"
  | "stopped"
  | "not-installed"
  | "viewer-offline";

export type HostHealthTone = "live" | "warn" | "idle";

export interface HostHealth {
  readonly state: HostHealthState;
  /** Short status word. Never repeats `detail`. */
  readonly label: string;
  /** The nuance — a fragment, or `null` when the label already says it all. */
  readonly detail: string | null;
  readonly tone: HostHealthTone;
}

export const HOST_HEALTH_TONE: Record<HostHealthState, HostHealthTone> = {
  online: "live",
  // Not a fault and not a claim: nothing here has a verdict on this machine,
  // so it gets the same muted treatment as a host that is simply not running.
  "reported-reachable": "idle",
  // A restart we asked for or expect is not a failure in progress.
  restarting: "idle",
  unknown: "warn",
  offline: "idle",
  // Actionable, like `stopped`: something a person can fix, and the row offers
  // the fix where it is a fix this app can perform.
  "update-required": "warn",
  // Terminal but not broken — the same "it is simply not here" class as
  // `offline`, and a warning colour would imply a repair that does not exist.
  removed: "idle",
  stopped: "warn",
  "not-installed": "idle",
  "viewer-offline": "idle",
};

export interface DeriveHostHealthOptions {
  /** Registry row, or `null` for a host the registry has not listed. */
  readonly item: HostListItem | null;
  readonly isLocalMachine: boolean;
  readonly hasLiveSession: boolean;
  /**
   * The local service snapshot, for THIS machine only. It outranks every
   * other signal for a local host — a direct read of the process on this box
   * beats both the authority's aggregate and anything the cloud can say. It is
   * also the only source that can distinguish "installed but not running" from
   * "not installed" — a distinction every other layer erases into a single
   * `offline`, and the one that decides whether we can offer Start or must
   * offer Install.
   *
   * This is step 1 of the derivation precedence; `deriveHostHealth`'s own
   * doc-comment carries the rest.
   */
  readonly service: ServiceStatusSnapshot | undefined;
  /**
   * The selection authority's verdict for this host, or `null` when it has
   * published none.
   *
   * `null` is NOT death, and neither is `connecting` — see
   * {@link leaseHealth}. Both mean "no verdict yet", which is a different
   * fact from "the verdict is bad" and must fall through to the weaker
   * evidence below rather than terminate the derivation.
   */
  readonly lease: HostLeaseSnapshot | null;
  /**
   * Whether this window's selection kernel has attached at all.
   *
   * Without it a `null` lease is ambiguous in exactly the way that matters:
   * before the bridge mounts, EVERY host has a null lease, and a derivation
   * that read that as evidence would blank or kill the entire fleet on every
   * cold start.
   */
  readonly authorityAttached: boolean;
  readonly nowMs: number;
}

/**
 * One host's health, from the strongest evidence available.
 *
 * Precedence, and each step's claim to outrank the next:
 *
 *   1. **The local process read** — firsthand, about a process on this box.
 *   2. **The lease** — the selection authority's aggregate of what every
 *      window's transports actually observed. This is the app's own
 *      experience of the host, and it is why a host can read `Offline` here
 *      while the cloud still holds a `connectable` lease for it (the
 *      window, now narrowed by real evidence instead of waited out).
 *   3. **The cloud DTO** — the only thing known about a host neither of the
 *      steps above has a verdict on, and deliberately the weakest.
 *
 * Steps 2 and 3 are a FALL-THROUGH, not a switch. The lease step returns
 * `null` for "no verdict yet" so an unattached authority or a host still
 * connecting lands on the DTO answer rather than on a manufactured failure.
 * That direction is the load-bearing one: a fail-closed reading here would
 * render an entire fleet dead for the length of every bootstrap, and — because
 * the same store backs the pickers that let a person do anything about it —
 * would suppress the surfaces that could clear it.
 */
export function deriveHostHealth(options: DeriveHostHealthOptions): HostHealth {
  const local = localServiceHealth(options);
  if (local !== null) return local;
  const lease = leaseHealth(options);
  if (lease !== null) return lease;
  return registryHealth(options);
}

/**
 * The health of a computer Settings shows from its account row
 * (`hostRowDemotion`), by the reason it is shown that way:
 * (refused) only a health that claims serving (`online`) is replaced, by the
 * account's answer with no live session; (needs-update) a health that says
 * nothing firsthand about the computer (`online`, `reported-reachable`,
 * `unknown`) reads "Update required"; every other health the computer already
 * has stands.
 */
export function hostRowHealth(input: {
  readonly demotion: "needs-update" | "refused";
  /** The computer's own health, as its row was built. */
  readonly health: HostHealth;
  readonly item: HostListItem | null;
  readonly nowMs: number;
}): HostHealth {
  const { health, item, nowMs } = input;
  if (input.demotion === "refused") {
    return health.state === "online"
      ? registryHealth({ item, hasLiveSession: false, nowMs })
      : health;
  }
  return SAYS_NOTHING_FIRSTHAND.has(health.state)
    ? DEAD_HEALTH.incompatible({ item, nowMs })
    : health;
}

const SAYS_NOTHING_FIRSTHAND: ReadonlySet<HostHealthState> = new Set([
  "online",
  "reported-reachable",
  "unknown",
]);

/**
 * The local machine's health, or `null` when this is not the local machine (or
 * its service snapshot has not resolved yet, in which case the weaker answers
 * are still better than nothing).
 */
function localServiceHealth(
  options: DeriveHostHealthOptions,
): HostHealth | null {
  const { isLocalMachine, service } = options;
  if (!isLocalMachine || service === undefined) return null;
  if (service.state === "not-installed") {
    return {
      state: "not-installed",
      label: "Not installed",
      detail: "No Traycer host is installed on this computer yet.",
      tone: HOST_HEALTH_TONE["not-installed"],
    };
  }
  if (service.state === "stopped") {
    return {
      state: "stopped",
      label: "Stopped",
      detail: "Installed, but the host process isn't running.",
      tone: HOST_HEALTH_TONE.stopped,
    };
  }
  // Running. The process is right here, so this is firsthand and outranks
  // every derived signal - about LIVENESS. Incompatibility is not a liveness
  // claim: the process is running AND this app cannot speak to it, and
  // reading that as "Online" hides the one affordance that fixes it (the
  // update action gates on `update-required`, which only `leaseHealth` can
  // word). Fall through for exactly that lease; every other derived signal
  // stays outranked.
  const { lease, authorityAttached } = options;
  if (
    authorityAttached &&
    lease !== null &&
    lease.status === "dead" &&
    lease.dead.reason === "incompatible"
  ) {
    return null;
  }
  return {
    state: "online",
    label: "Online",
    detail: "Running on this computer.",
    tone: HOST_HEALTH_TONE.online,
  };
}

export function offlineHostDetail(
  item: HostListItem | null,
  nowMs: number,
): string | null {
  return capitalize(formatLastSeen(item?.status.lastSeenAt ?? null, nowMs));
}

/** The one health whose wording depends on the time it is read. */
export function offlineHostHealth(
  item: HostListItem | null,
  nowMs: number,
): HostHealth {
  return {
    state: "offline",
    label: "Offline",
    detail: offlineHostDetail(item, nowMs),
    tone: HOST_HEALTH_TONE.offline,
  };
}

/** What the dead-reason table needs to word an answer. */
interface DeadHealthContext {
  readonly item: HostListItem | null;
  readonly nowMs: number;
}

/**
 * Keyed on the CONTRACT's own `reason` union, not on a hand-written copy of
 * it — the same construction as `tile-host-load-copy.ts`'s `DEAD_MESSAGE`, and
 * for the same reason. A new dead reason added to `HostLeaseDeadState` fails
 * to compile HERE, naming its missing key, rather than arriving at runtime and
 * routing silently to whichever arm a `default` happened to point at.
 */
const DEAD_HEALTH: Record<
  HostLeaseDeadState["reason"],
  (context: DeadHealthContext) => HostHealth
> = {
  offline: (context) => offlineHostHealth(context.item, context.nowMs),
  removed: () => ({
    state: "removed",
    label: "Removed",
    detail: "This host was removed from your account.",
    tone: HOST_HEALTH_TONE.removed,
  }),
  incompatible: () => ({
    state: "update-required",
    label: "Update required",
    // The versions themselves are deliberately NOT here. This is a status
    // line on a row; the structured skew (host version, minimum supported,
    // reason code) belongs with the action that acts on it, which reads it
    // from the lease directly — see `host-update-required-action.tsx`.
    detail: HOST_UPDATE_REQUIRED_DETAIL,
    tone: HOST_HEALTH_TONE["update-required"],
  }),
};

/**
 * The authority's verdict, or `null` when it has not reached one.
 *
 * The two `null` arms are the fail-closed guard, and they are the reason this
 * function exists rather than being folded into the caller:
 *
 *   - **not attached** — the bridge mounts in a parent effect and React runs
 *     child effects first, so every consumer renders at least once before the
 *     authority has spoken. Reading that window as evidence would flash a dead
 *     fleet on every cold start.
 *   - **`connecting`** — the contract's non-committal state: neither usable
 *     nor dead. It is also what an unknown `status` parses to at the boundary
 *     and what every lease reads while evidence producers are still warming
 *     up, so treating it as a failure would turn "we have not found out yet"
 *     into "it is broken" for the whole fleet at once.
 *
 * `degraded` is the opposite case and is deliberately NOT a fall-through: it
 * is a live SERVING state (the lease is usable), so it renders as Online with
 * the impairment as nuance rather than demoting the host.
 */
function leaseHealth(options: DeriveHostHealthOptions): HostHealth | null {
  const { lease, authorityAttached } = options;
  if (!authorityAttached || lease === null) return null;
  switch (lease.status) {
    case "connecting":
      return null;
    case "ready":
      return {
        state: "online",
        label: "Online",
        detail: null,
        tone: HOST_HEALTH_TONE.online,
      };
    case "degraded":
      return {
        state: "online",
        label: "Online",
        detail: "Connection is unstable.",
        tone: HOST_HEALTH_TONE.online,
      };
    case "restarting-expected":
      return {
        state: "restarting",
        label: "Restarting…",
        detail: "Expected restart — reconnecting.",
        tone: HOST_HEALTH_TONE.restarting,
      };
    case "dead":
      if (
        lease.dead.reason === "incompatible" &&
        lease.dead.detail.clientCompatibility !== null
      ) {
        return {
          state: "update-required",
          label: "App update required",
          detail: "Update the Traycer app to connect to this computer.",
          tone: HOST_HEALTH_TONE["update-required"],
        };
      }
      return DEAD_HEALTH[lease.dead.reason]({
        item: options.item,
        nowMs: options.nowMs,
      });
  }
}

/**
 * The weakest answer: what the account's registry says, for a host this app has
 * reached no verdict about. Reached only when the two firsthand steps above
 * declined.
 */
function registryHealth(
  options: Pick<DeriveHostHealthOptions, "item" | "hasLiveSession" | "nowMs">,
): HostHealth {
  const { item, hasLiveSession, nowMs } = options;
  if (item === null) {
    // In the runtime directory but not the cloud registry, and no lease: we
    // can reach it, yet nothing vouches for its liveness. Claiming either
    // Online or Offline would be an invention.
    return {
      state: "unknown",
      label: "Status unknown",
      detail: "This host hasn't reported to your account yet.",
      tone: HOST_HEALTH_TONE.unknown,
    };
  }
  const presence = deriveHostPresence({
    status: item.status,
    hasLiveSession,
  });
  switch (presence.reading) {
    case "online":
      // Reached only through the live-session override, which is firsthand.
      return {
        state: "online",
        label: "Online",
        detail: null,
        tone: HOST_HEALTH_TONE.online,
      };
    case "reported-reachable":
      // The account heard from this host within the lease TTL and this app has
      // reached no verdict of its own, so the row says what is true — that the
      // report exists — instead of asserting a liveness no layer here has
      // observed. The label and the idle tone are what carry "not verified
      // from here"; that is the whole reason this state was coined instead of
      // Online or Offline.
      //
      // It asserts nothing about whether anything has DIALLED the host, in
      // either direction, because the three ways `leaseHealth` declines are
      // indistinguishable from here: `connecting` is both `deriveLease`'s
      // fall-through, derived for every registered host once the authority
      // attaches, and what a host reads while a dial or a re-dial is in
      // flight. SETTINGS.md records the two sentences this ruled out.
      return {
        state: "reported-reachable",
        label: "Reported reachable",
        detail: "Your account last heard from this host.",
        tone: HOST_HEALTH_TONE["reported-reachable"],
      };
    case "unknown":
      return {
        state: "unknown",
        label: "Status unknown",
        detail: "Live status is unavailable right now — this may be stale.",
        tone: HOST_HEALTH_TONE.unknown,
      };
    case "client-offline":
      return {
        state: "viewer-offline",
        label: "You're offline",
        detail: "Reconnect to see this host's status.",
        tone: HOST_HEALTH_TONE["viewer-offline"],
      };
    case "offline":
      return DEAD_HEALTH.offline({ item, nowMs });
  }
}

function capitalize(value: string | null): string | null {
  if (value === null) return null;
  return capitalizeString(value);
}

function capitalizeString(value: string): string {
  if (value.length === 0) return value;
  return `${value.charAt(0).toUpperCase()}${value.slice(1)}`;
}
