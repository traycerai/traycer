import type { RequiredHostMethodVersion } from "@traycer-clients/shared/host-transport/host-messenger";
import { readNegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";
import { use, useMemo, useState } from "react";
import { useHostNotificationsStore } from "@/stores/notifications/host-notifications-store";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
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
import {
  NotificationFeedModeContext,
  NotificationFeedModeSettlingContext,
} from "@/lib/notifications/notification-feed-mode-context";

export type NotificationFeedMode = "local" | "cloud" | "upgrade-required";

/** Undecided while a stream still owes an answer and no required input has failed. */
export type NegotiatedNotificationFeedMode = NotificationFeedMode | "undecided";

type StreamInputAnswer = "pass" | "fail" | "unanswered";

/**
 * A missing client or explicit `unsupported` wins even over a retained version.
 * A sibling reconnect can clear support while this stream retains its version.
 * With no version, INCOMPATIBLE means this feed has stopped trying.
 */
function answerStreamInput(
  support: StreamMethodSupport | null,
  version: SchemaVersion | null,
  refused: boolean,
  meetsFloor: (version: SchemaVersion) => boolean,
): StreamInputAnswer {
  if (support === null || support === "unsupported") return "fail";
  if (version === null) return refused ? "fail" : "unanswered";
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

export function markAllReadFloor(): RequiredHostMethodVersion {
  return {
    method: "host.notifications.markAllRead",
    version: { major: 1, minor: NOTIFICATIONS_PARTITIONED_MARK_ALL_READ_MINOR },
  };
}

export function canMarkNotificationEntityRead(hostId: string): boolean {
  const { method, version } = markAllReadFloor();
  return meetsNegotiatedFloor(
    readNegotiatedMethodVersion(hostId, method),
    version.major,
    version.minor,
  );
}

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

export interface HeldNotificationFeedModeResult {
  readonly mode: NotificationFeedMode;
  /**
   * Keep rendering mixed rows while the host renegotiates, but pause
   * pagination, bulk actions and indicator requests. A rolled-back host
   * could silently strip `home: "local"` and apply a clear to every row.
   */
  readonly settling: boolean;
}

/**
 * The session and its consumers need the same decision in the same render.
 * Switching to local even for one render resets the mixed rows and cursors.
 * A new host starts local until it qualifies for mixed mode on its own.
 *
 * A handshake can supply a missing version or rule out a required method.
 * A failed unary floor, loss of a required client or terminal incompatibility
 * on the unanswered feed also settles local.
 */
export function useHeldNotificationFeedMode(
  negotiated: NegotiatedNotificationFeedMode,
  servingHostId: string | null,
): HeldNotificationFeedModeResult {
  const [held, setHeld] = useState<{
    readonly servingHostId: string | null;
    readonly mode: NotificationFeedMode;
  }>({
    servingHostId,
    mode: negotiated === "undecided" ? "local" : negotiated,
  });
  const sameHost = held.servingHostId === servingHostId;
  const previous = sameHost ? held.mode : "local";
  const mode = negotiated === "undecided" ? previous : negotiated;
  if (!sameHost || held.mode !== mode) {
    setHeld({ servingHostId, mode });
  }
  return { mode, settling: negotiated === "undecided" && mode === "cloud" };
}

/**
 * With a computer, any failed floor settles local. Passing all floors
 * selects cloud. While a stream still owes an answer, the previous mode
 * can stand. An INCOMPATIBLE close stops retries for that feed until the
 * host version changes. It ends a wait for a missing answer without
 * invalidating a known version or changing the client's shared manifest.
 *
 * A cloud-capable host is mixed-plane only once all durable-home projections
 * negotiated. An older host may advertise the relay but still expose whole
 * origin summaries; selecting both there would double-count replicas. In that
 * case local remains the single safe view until the host upgrades.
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
 * The replica's `cachedCloudFeedVersion` can answer the cloud floor while
 * live support is unknown and no version is available, so a cached page
 * can paint at startup. The computer's five floors require live evidence.
 */
export function useNotificationFeedModeFor(
  client: IHostStreamClient<HostStreamRpcRegistry> | null,
  cloudFeedClient: IHostStreamClient<HostStreamRpcRegistry> | null,
  {
    hostId,
    cloudOnly,
  }: { readonly hostId: string | null; readonly cloudOnly: boolean },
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
  const localFeedSupport = useStreamMethodSupportFor(
    client,
    "host.notifications.feed.subscribe",
  );
  const localFeedVersion = useStreamMethodSchemaVersionFor(
    client,
    "host.notifications.feed.subscribe",
  );
  const localRefused = useHostNotificationsStore(
    (state) => state.refusedFeedClientId === client?.instanceId,
  );
  const cloudRefused = useCloudNotificationsStore(
    (state) => state.refusedFeedClientId === cloudFeedClient?.instanceId,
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
  // With no computer the cloud feed stands alone. No partition selector
  // is sent, so support or a cached page suffices without the mixed floors.
  if (cloudOnly) {
    if (liveCloudFeedSupport === "supported") return "cloud";
    if (liveCloudFeedSupport !== "unknown") return "local";
    if (cachedCloudFeedVersion !== null) return "cloud";
    return cloudRefused ? "local" : "undecided";
  }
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
      liveCloudFeedSupport,
      cloudFeedVersion,
      cloudRefused,
      servesCloudNotificationPartition,
    ),
    answerStreamInput(
      localFeedSupport,
      localFeedVersion,
      localRefused,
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
