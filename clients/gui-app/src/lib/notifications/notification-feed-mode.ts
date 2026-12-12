import { use, useMemo, useState } from "react";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { StreamMethodSupport } from "@traycer-clients/shared/host-transport/ws-stream-client";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import {
  useHostNegotiatedMethodVersions,
  type NegotiatedMethodVersion,
} from "@/hooks/host/use-host-negotiated-method-version";
import {
  useStreamMethodSchemaVersionFor,
  useStreamMethodSupportFor,
} from "@/lib/host/stream-runtime-context";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import { useHostNotificationsStore } from "@/stores/notifications/host-notifications-store";
import {
  NotificationFeedModeContext,
  NotificationFeedModeSettlingContext,
} from "@/lib/notifications/notification-feed-mode-context";

export type NotificationFeedMode = "local" | "cloud" | "upgrade-required";

/**
 * What the negotiation answers: a mode, or `undecided` while no input is known
 * to fail and a stream input has not been answered yet.
 */
export type NegotiatedNotificationFeedMode = NotificationFeedMode | "undecided";

type StreamInputAnswer = "pass" | "fail" | "unanswered";

/**
 * One stream projection's answer. A negotiated version is an answer whatever
 * the client-wide support map says, because a live session keeps its version
 * while a sibling's reconnect clears that map. With no version the input is
 * unanswered, unless the host said `unsupported`, which holds whatever version
 * the client predicts for the method, or the input's own feed session has
 * ended (`sessionEnded`): no acknowledgement is coming from it, so it is a
 * known failure. The session's status is read only for an unanswered input. `null` support (no client at all) is a
 * settled `fail`: no handshake is in flight to wait for.
 */
function answerStreamInput(
  sessionEnded: boolean,
  support: StreamMethodSupport | null,
  version: SchemaVersion | null,
  meetsFloor: (version: SchemaVersion) => boolean,
): StreamInputAnswer {
  if (support === null || support === "unsupported") return "fail";
  if (version === null) return sessionEnded ? "fail" : "unanswered";
  return meetsFloor(version) ? "pass" : "fail";
}

function meetsLocalFeedFloor(version: SchemaVersion): boolean {
  return version.major === 1 && version.minor >= 2;
}

const NO_HOST_IDS: readonly string[] = [];

/**
 * The versions that understand `home: "local"`, for every method whose older
 * peer STRIPS the selector instead of refusing it - which is all four.
 *
 * Named because TWO gates spend each of them and they must not drift: the
 * mixed-mode admission below, which decides whether the renderer offers the
 * partitioned feed at all, and the dispatch floors in `merged-notifications`
 * and the indicator query, which decide whether one selector-bearing frame may
 * land on the process that is actually there when it is written. A number
 * inlined twice is how those two answers diverge.
 *
 * `list` was once excluded here on the grounds that
 * `hostNotificationsListDowngradeV22ToV10` REFUSES a request carrying `home`,
 * so an older peer would fail loudly. That reading was wrong, and the way it
 * was wrong generalises: a downgrade path bridges MAJORS. A SAME-major minor
 * rollback never reaches one. `ws-rpc-client.ts` projects the params straight
 * through the older MINOR's own schema
 * (`olderEntry.contract.requestSchema.safeParse`), and every list line below
 * `@2.2` is a plain `z.object`, so the parse SUCCEEDS with `home` stripped and
 * the peer answers 200 over the whole origin. Only a `.strict()` line (which
 * is why `host.usage.summary` needed a major) makes that parse fail.
 *
 * So the test for membership is "does the older MINOR's schema strip it",
 * never "is there a refusing downgrade". The cross-major refusal is a control
 * that proves the loud path exists; it is not an exclusion.
 */
export const NOTIFICATIONS_PARTITIONED_LIST_MAJOR = 2;
export const NOTIFICATIONS_PARTITIONED_LIST_MINOR = 2;
export const NOTIFICATIONS_PARTITIONED_CLEAR_ALL_MINOR = 1;
export const NOTIFICATIONS_PARTITIONED_MARK_ALL_READ_MINOR = 1;
export const NOTIFICATIONS_PARTITIONED_INDICATOR_STATE_MINOR = 1;

/** The cloud feed's partitionSnapshot first appears at 1.2. */
export function servesCloudNotificationPartition(
  version: SchemaVersion | null,
): boolean {
  return version?.major === 1 && version.minor >= 2;
}

/**
 * Whether a negotiated UNARY version meets a floor on its own major line.
 *
 * Both non-version states answer `false`, and the difference between them does
 * not matter here: `false` is a host that did not advertise the method and
 * `null` is a host whose handshake has not been recorded yet, and mixed mode
 * is unsafe under either. That is the safe direction for this particular gate
 * only because `null` is self-correcting - the registry records every unary
 * ack, so a host that merely has not been asked yet resolves on its next RPC
 * and the mode flips `local` -> `cloud` through the transition the provider
 * already handles. Do not copy this collapse into a decision that could STRAND
 * data; see `useHostNegotiatedMethodVersion` for why those must keep the two
 * apart.
 *
 * Exact major, matching the stream reads below: these methods' majors are
 * separate contract lines rather than a monotonic scale.
 */
function meetsNegotiatedFloor(
  version: NegotiatedMethodVersion,
  major: number,
  minor: number,
): boolean {
  if (version === null || version === false) return false;
  return version.major === major && version.minor >= minor;
}

/**
 * The same floor, resolved for ONE host out of a per-host manifest map.
 *
 * `hostId === null` is `false` for the reason the map lookup is: with no host
 * there is no manifest to have negotiated anything, and mixed mode is unsafe
 * under an unknown just as under a refusal. Folded into one helper because
 * three call sites repeating `hostId !== null &&` is three chances to write the
 * fourth one without it.
 */
function meetsHostFloor(
  versions: ReadonlyMap<string, NegotiatedMethodVersion>,
  hostId: string | null,
  major: number,
  minor: number,
): boolean {
  if (hostId === null) return false;
  return meetsNegotiatedFloor(versions.get(hostId) ?? null, major, minor);
}

/**
 * The negotiated feed mode for the host the notification streams are OPEN on.
 *
 * Read from context rather than recomputed per call site. The capability read
 * has to name the exact client `NotificationsSessionProvider` opened the
 * streams against - `useReactiveLocalHostEntry()`, which is deliberately not
 * the app-wide active host - and `useHostStreamClientFor` builds a client per
 * hook instance, so recomputing it in each of the ~8 consumers would both dial
 * spare clients and, worse, read the wrong host's manifest.
 *
 * Defaults to `local` outside the provider: that is the single safe view, the
 * same answer an incomplete negotiation gives.
 */
export function useNotificationFeedMode(): NotificationFeedMode {
  return use(NotificationFeedModeContext);
}

/** See `NotificationFeedModeSettlingContext`. */
export function useNotificationFeedModeSettling(): boolean {
  return use(NotificationFeedModeSettlingContext);
}

interface HeldNotificationFeedMode {
  readonly servingHostId: string | null;
  readonly negotiated: NegotiatedNotificationFeedMode;
  readonly settled: NotificationFeedMode;
  readonly settling: boolean;
}

export interface HeldNotificationFeedModeResult {
  /** The mode consumers render and decide on. */
  readonly mode: NotificationFeedMode;
  /**
   * `true` while `mode` is a held `cloud` and the negotiation is undecided.
   * The hold keeps the rows and the lanes; it must NOT keep sending the
   * `home: "local"` partition selector, because the host coming back can be a
   * ROLLBACK to a release below the five-method floor - one that negotiates
   * lower per-method versions and strips the selector, so a `list` merges
   * whole-origin rows into the cloud lane and a mark-all reaches cloud-home
   * rows the user never saw. So partition-dependent unary calls
   * (`useMergedNotificationsActions`' pagination and mark-all, the mixed-mode
   * indicator queries) wait for this to clear; the answer either reconfirms
   * `cloud` or settles to `local`, and both resume them.
   */
  readonly settling: boolean;
}

/**
 * The negotiated mode, HELD exactly while the negotiation is `undecided`.
 *
 * An undecided answer is "not yet re-decided", not a capability downgrade, so
 * it keeps the previously published mode instead of dropping to `local` and
 * tearing the mixed projection down for a beat. The hold lives here, in the
 * value the shell publishes, so the session body and every context consumer
 * (`useMergedNotificationsActions`, the indicator hooks, the sidebar) agree.
 * Only a held `cloud` is a liability, so only it is `settling`; a held
 * `local` sends no selector.
 *
 * Held for the SAME serving host only. A switch from host A to B settles to
 * B's own answer - `local` while B is undecided - because carrying A's `cloud`
 * would send B the `home: "local"` selector before B negotiated it. A missing
 * client is a decided `local` and is never held.
 *
 * Every undecided state ends on the next event that answers the unanswered
 * input: an acknowledged open on that client (the provider's own feed
 * session, or any other session on it, which restores the client-wide support
 * and manifest versions), an explicit `unsupported`, that input's own feed
 * session closing (the stores' `closed` / `unavailable` status, which makes
 * the input a known failure and the answer `local`), or the client going away.
 * A retried refusal such as `UNAUTHORIZED` is a close until its reopen
 * acknowledges.
 *
 * Derived state, adjusted during render rather than in an effect, so the
 * settled mode is visible in the same commit as the negotiation change.
 */
export function useHeldNotificationFeedMode(
  negotiated: NegotiatedNotificationFeedMode,
  servingHostId: string | null,
): HeldNotificationFeedModeResult {
  const [held, setHeld] = useState<HeldNotificationFeedMode>({
    servingHostId,
    negotiated,
    settled: negotiated === "undecided" ? "local" : negotiated,
    settling: false,
  });
  if (held.servingHostId !== servingHostId || held.negotiated !== negotiated) {
    const sameHost = held.servingHostId === servingHostId;
    let settled: NotificationFeedMode;
    if (negotiated !== "undecided") settled = negotiated;
    else settled = sameHost ? held.settled : "local";
    const settling =
      negotiated === "undecided" && sameHost && settled === "cloud";
    setHeld({ servingHostId, negotiated, settled, settling });
    return { mode: settled, settling };
  }
  return { mode: held.settled, settling: held.settling };
}

/**
 * Negotiates the feed mode against ONE explicit stream client.
 *
 * The answer is three-valued. `local` as soon as any input is known to fail
 * (a missing client, an explicit `unsupported`, a negotiated version below its
 * floor, or an unmet unary floor), whatever else is unanswered. `cloud` when
 * every input is known to pass. `undecided` otherwise: no input fails and a
 * stream input has no version yet, which is "not yet re-negotiated" and not a
 * downgrade. A negotiated version answers regardless of the client-wide
 * support, so a sibling session's reconnect clearing that map never makes an
 * input unanswered while a live session retains its version.
 *
 * A cloud-capable host is mixed-plane only once all durable-home projections
 * negotiated. An older host may advertise the relay but still expose whole
 * origin summaries; selecting both there would double-count replicas. In that
 * case local remains the single safe view until the host upgrades.
 *
 * An unanswered stream input whose own feed session has closed is a known
 * failure too, so the answer is `local`; the status is read only for an
 * unanswered input.
 *
 * SIX methods are consulted, across BOTH transports, because RPC versions are
 * negotiated per method and the two stream minors do not imply the four unary
 * ones. Mixed mode is not only a subscription choice: it makes
 * `useMergedNotificationsActions` send `home: "local"` as a partition selector
 * on `host.notifications.list`, `host.notifications.markAllRead` and
 * `host.notifications.clearAll`, and `useNotificationIndicators` send it on
 * `host.notifications.indicatorState`.
 * A host below `list@2.2` / `markAllRead@1.1` / `clearAll@1.1` /
 * `indicatorState@1.1` parses those requests against its frozen schema and
 * STRIPS that selector, so pagination merges whole-origin cloud replicas into
 * the cloud lane, mark-all reaches cloud-home rows the user never saw, the
 * indicator flags answer for the whole origin - and clear-all DELETES the
 * whole origin. Selecting mixed mode on the stream minors alone is what
 * makes an unsupported selector look accepted.
 *
 * This floor is checked at RENDER, which closes the interval the renderer can
 * OBSERVE and not the one that matters at send. A host process can be replaced
 * between a settled render and the frame leaving - the gap
 * `use-host-query.ts` documents for `epic.create` - so `clearAll` additionally
 * carries {@link NOTIFICATIONS_PARTITIONED_CLEAR_ALL_MINOR} as a dispatch-bound
 * floor answered by the handshake of the connection carrying the frame. Same
 * number, two places, because they answer different questions: this one
 * decides whether to OFFER mixed mode, that one decides whether this
 * particular selector-bearing frame may LAND.
 *
 * `clearAll@1.1` is the least recoverable of the four and shipped a minor
 * after its siblings, which is precisely how it was missed: a mixed-mode
 * renderer was already sending `home: "local"` on the other three, so the feed
 * it was LOOKING AT was the local partition, while its clear silently took
 * everything. Like `indicatorState`, its selector is an optional field rather
 * than a refusing downgrade, so an `@1.0` peer drops it and answers 200.
 *
 * `indicatorState` is the quietest of the three and the reason this floor is
 * checked HERE rather than left to the wire. `list@2.2` refuses its own
 * downgrade (`hostNotificationsListDowngradeV22ToV10`), so a peer below it
 * fails loudly; `home` is merely an OPTIONAL field on the `@1.1` indicator
 * request, so an `@1.0` peer drops it and answers plausibly. Mixed mode then
 * ORs those whole-origin flags into the cloud projection as though they were an
 * exact local partition - and per-flag OR is licensed ONLY by the two
 * partitions being disjoint (see `useNotificationIndicators`). Stale cloud-home
 * read/action state keeps tabs and sidebar rows lit, with nothing to catch it.
 *
 * `hostId` names the host whose unary manifest to read and must be the SAME
 * host `client` is bound to - passing the app-wide host here would gate a
 * remote host's lanes on the local host's capabilities.
 *
 * `cloudFeedClient` is the client the cloud feed is opened on: in a build
 * with a pool, the bell computer's when it serves the feed for this
 * person and the pool's otherwise (the feed is account-wide), else `client`
 * itself. Only the cloud projection is read from it; the local
 * projection and the four partitioned unary methods are the serving host's.
 *
 * `cachedCloudFeedVersion` is the version the cloud feed's serving tier had
 * negotiated when the replica tier last stored its feed. While that tier's
 * client has no version and reports `unknown` - a cold start with the pool
 * unreachable, before any handshake - it answers the CLOUD-PROJECTION floor
 * in place of the live read, so the replica's cached feed can paint. Only that floor: the five
 * host floors are always the serving host's live negotiation, so no
 * partition selector reaches a host that has not negotiated it. `unsupported`
 * is never overridden, and the first handshake re-decides.
 */
export function useNotificationFeedModeFor(
  client: IHostStreamClient<HostStreamRpcRegistry> | null,
  cloudFeedClient: IHostStreamClient<HostStreamRpcRegistry> | null,
  hostId: string | null,
  cachedCloudFeedVersion: SchemaVersion | null,
): NegotiatedNotificationFeedMode {
  const liveCloudFeedSupport = useStreamMethodSupportFor(
    cloudFeedClient,
    "host.notifications.cloudFeed.subscribe",
  );
  const liveCloudFeedVersion = useStreamMethodSchemaVersionFor(
    cloudFeedClient,
    "host.notifications.cloudFeed.subscribe",
  );
  const cloudFeedVersion =
    liveCloudFeedVersion ??
    (liveCloudFeedSupport === "unknown" ? cachedCloudFeedVersion : null);
  // The stores' own connection status, which the provider's feed sessions
  // already keep: the host store says `closed` when its session closes, the
  // cloud store `unavailable` (its initial and post-close value).
  const localFeedSessionEnded = useHostNotificationsStore(
    (state) => state.connectionStatus === "closed",
  );
  const cloudFeedSessionEnded = useCloudNotificationsStore(
    (state) => state.connectionState === "unavailable",
  );
  const localFeedSupport = useStreamMethodSupportFor(
    client,
    "host.notifications.feed.subscribe",
  );
  const localFeedVersion = useStreamMethodSchemaVersionFor(
    client,
    "host.notifications.feed.subscribe",
  );
  const partitionHostIds = useMemo(
    (): readonly string[] => (hostId === null ? NO_HOST_IDS : [hostId]),
    [hostId],
  );
  const listVersions = useHostNegotiatedMethodVersions(
    partitionHostIds,
    "host.notifications.list",
  );
  const markAllReadVersions = useHostNegotiatedMethodVersions(
    partitionHostIds,
    "host.notifications.markAllRead",
  );
  const clearAllVersions = useHostNegotiatedMethodVersions(
    partitionHostIds,
    "host.notifications.clearAll",
  );
  const indicatorStateVersions = useHostNegotiatedMethodVersions(
    partitionHostIds,
    "host.notifications.indicatorState",
  );
  /**
   * `>= 2`, NOT `>= 1`: the cloud feed's `partitionSnapshot` arm lives on
   * `@1.2`. It was authored as `@1.1` and re-minted when mainline shipped its
   * own `@1.1` (the widened `entry` union), so `@1.1` is a whole-origin feed.
   *
   * The floor cannot be relaxed to "parses successfully", because a `@1.1`
   * peer's whole-origin `snapshot` DOES parse against the `@1.2` frame union -
   * that arm is still in it - and `cloud-notifications-store` applies it
   * through the same `applySnapshot` case as `partitionSnapshot`. So admitting
   * `@1.1` here puts every local-homed row in BOTH lanes and double-counts it
   * in the summary. The host is already correct on its side and serves such a
   * peer the whole relay feed; this is the half that decides whether to ask.
   */
  const streamAnswers = [
    answerStreamInput(
      cloudFeedSessionEnded,
      liveCloudFeedSupport,
      cloudFeedVersion,
      servesCloudNotificationPartition,
    ),
    answerStreamInput(
      localFeedSessionEnded,
      localFeedSupport,
      localFeedVersion,
      meetsLocalFeedFloor,
    ),
  ];
  const hasPartitionedList = meetsHostFloor(
    listVersions,
    hostId,
    NOTIFICATIONS_PARTITIONED_LIST_MAJOR,
    NOTIFICATIONS_PARTITIONED_LIST_MINOR,
  );
  const hasPartitionedMarkAllRead = meetsHostFloor(
    markAllReadVersions,
    hostId,
    1,
    NOTIFICATIONS_PARTITIONED_MARK_ALL_READ_MINOR,
  );
  const hasPartitionedClearAll = meetsHostFloor(
    clearAllVersions,
    hostId,
    1,
    NOTIFICATIONS_PARTITIONED_CLEAR_ALL_MINOR,
  );
  const hasPartitionedIndicatorState = meetsHostFloor(
    indicatorStateVersions,
    hostId,
    1,
    NOTIFICATIONS_PARTITIONED_INDICATOR_STATE_MINOR,
  );
  const unaryFloorsMet =
    hasPartitionedList &&
    hasPartitionedMarkAllRead &&
    hasPartitionedClearAll &&
    hasPartitionedIndicatorState;
  if (!unaryFloorsMet || streamAnswers.includes("fail")) return "local";
  return streamAnswers.includes("unanswered") ? "undecided" : "cloud";
}
