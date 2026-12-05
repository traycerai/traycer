import { useStore } from "zustand";
import {
  useIndicatorsVisible,
  useVisibleIndicatorStore,
} from "@/components/notifications/indicator-visibility-context";
import { useMemo } from "react";
import {
  useNotificationFeedMode,
  useNotificationFeedModeSettling,
} from "@/lib/notifications/notification-feed-mode";
import {
  useHostNotificationIndicators,
  type IndicatorFreshnessMode,
  type HostNotificationIndicatorsQuery,
} from "@/hooks/notifications/use-host-notification-indicators-query";
import { useNotificationsServingHostIdWhen } from "@/hooks/host/use-notifications-serving-host-entry";
import {
  cloudNotificationsStore,
  type CloudNotificationsState,
} from "@/stores/notifications/cloud-notifications-store";
import { useCloudIndicatorRowsWhenVisible } from "@/stores/notifications/host-copy-delta";
import {
  cloudFeedLiveElsewhere,
  EMPTY_INDICATOR_STATE_RESPONSE,
  mergeHostPendingForkIntoCloudIndicators,
  mergeLocalPartitionIntoCloudIndicators,
  selectCloudNotificationIndicatorProjection,
  type SurfaceNotificationIndicators,
} from "@/stores/notifications/notification-indicator-state";

const NO_SURFACE_INDICATORS: SurfaceNotificationIndicators = {
  ...EMPTY_INDICATOR_STATE_RESPONSE,
  byOriginHostId: {},
};

/**
 * Per-entity indicator flags for one surface, from whichever feeds are
 * authoritative - mirroring how the notification center itself is mode-aware.
 *
 * ## Mixed mode: one plane serves at a time
 *
 * The mode label is still `cloud`, and its inputs are the host's
 * `indicatorState` response under `home: "local"` and the cloud snapshot.
 * While the cloud lane serves, the host answers an EMPTY local partition and
 * the cloud rows are the whole answer; while it does not, the host answers
 * its whole origin and the cloud rows are what this client last received.
 * Flags OR across the two either way, which drops no lit flag and invents
 * none. Counts take each origin from one plane, chosen by the host's answer
 * itself (`complete`, `mergeLocalPartitionIntoCloudIndicators`), because
 * adding the two would count a notification held by both twice.
 *
 * `pendingFork` comes from the host in both modes, as one flag of its answer:
 * fork truth lives on the connected host's notice board, which is part of
 * that host's local plane.
 *
 * While a host serves this client a copy delta (`host-copy-delta.ts`) - the
 * notification host on its feed stream, or, while this client's cloud lane
 * does not serve, any other host on a stream opened for its delta alone -
 * the cloud rows here are the merged set: the copy under every accepted
 * delta plus those deltas' own rows. That host's answer then gives
 * `pendingFork` alone, whether or not the cloud feed is live: its whole
 * origin would light rows the copy let go of. Its fresh answer attests its
 * delta's rows and `pendingFork`, not the copy's rows beside them. A host
 * below `feed.subscribe@1.9` keeps the fold above.
 *
 * The cloud store keeps owning optimistic cloud-row reads, so its visible row
 * and its contribution to the indicator stay coherent while a mark-read
 * mutation is in flight.
 *
 * ## Local mode
 *
 * The whole-origin host path, for old/methodless hosts and the local-only
 * product. Only mixed mode asks the host to restrict itself to `home: local`.
 *
 * App-local failure rows contribute in BOTH modes - they are client-side
 * state, neither host nor cloud state - and are folded in downstream by
 * `selectNotificationIndicatorState`, not here.
 *
 * ## `hostId` is the caller's to name
 *
 * This hook used to reach for the app-wide active client, which is right for a
 * surface listing TASKS and wrong for every surface listing chats. A chat is
 * bound to a host for life; the host RPC answers only about its own rows; and
 * `chatId` is host-minted, so two hosts can legitimately mint the same one. An
 * active-host read therefore both missed a retained tab's `pendingFork` and
 * could light it from an unrelated chat of the same name on the connected
 * machine.
 *
 * `null` means the NOTIFICATION host - the machine whose feed the centre
 * renders - and it is the right answer for exactly one shape of caller: one
 * whose ids are EPIC ids, which are shared cloud entities rather than
 * host-owned ones. Callers whose chat ids span several hosts cannot use this
 * hook at all - one hook call is one host - and reach for
 * `ChatIndicatorHostScopes` instead.
 */
export interface UseNotificationIndicatorsArgs {
  /** The host that OWNS these ids; `null` for the notification host. */
  readonly hostId: string | null;
  readonly epicIds: ReadonlyArray<string>;
  readonly chatIds: ReadonlyArray<string>;
  /** Chat ids do not encode durable home; callers that select a home provide
   * their owning epic for exact partitioning. */
  readonly chatEpicIds?: Readonly<Record<string, string>>;
  readonly enabled: boolean;
}

export function useNotificationIndicators(
  args: UseNotificationIndicatorsArgs,
): SurfaceNotificationIndicators {
  return useNotificationIndicatorsBase(args, "base").indicators;
}

export function useNotificationIndicatorsWithFreshness(
  args: UseNotificationIndicatorsArgs,
): {
  readonly fresh: boolean;
  readonly positiveFresh: boolean;
  readonly cloudPositiveIndicators: SurfaceNotificationIndicators;
  readonly hostPositiveIndicators: SurfaceNotificationIndicators;
  readonly hostId: string | null;
} {
  return useNotificationIndicatorsBase(args, "activity");
}

function useNotificationIndicatorsBase(
  args: UseNotificationIndicatorsArgs,
  freshnessMode: IndicatorFreshnessMode,
): {
  readonly indicators: SurfaceNotificationIndicators;
  readonly fresh: boolean;
  readonly positiveFresh: boolean;
  readonly cloudPositiveIndicators: SurfaceNotificationIndicators;
  readonly hostPositiveIndicators: SurfaceNotificationIndicators;
  readonly hostId: string | null;
} {
  const visible = useIndicatorsVisible();
  const shouldRead = visible && args.enabled;
  const feedMode = useNotificationFeedMode();
  const isMixed = feedMode === "cloud";
  // A held `cloud` whose host is re-negotiating sends no `home: "local"`
  // request: an older host coming back drops the optional selector and
  // answers for the whole origin, which the per-flag OR below would then
  // read as an exact local partition. The query resumes when the mode
  // settles either way; its last data stays rendered meanwhile.
  const feedModeSettling = useNotificationFeedModeSettling();
  const hostIndicators = useHostNotificationIndicators({
    freshnessMode,
    hostId: args.hostId,
    epicIds: args.epicIds,
    chatIds: args.chatIds,
    chatEpicIds: args.chatEpicIds,
    home: isMixed ? "local" : undefined,
    enabled: shouldRead && !(isMixed && feedModeSettling),
  });
  // The SAME owner as the RPC, read off the response rather than looked up
  // again: the query resolved the host it ASKED (the caller-named owner, or
  // the notification host for `null`), so the answer must be filed under that
  // host. Keying it by the ACTIVE host put host A's local-only indicators in
  // host B's `byOriginHostId` bucket whenever the two differed - host-bound
  // consumers then hid A's approval/failure indicators and could decorate B's
  // same-id tabs with them. Taking the id from the query instead of asking a
  // second hook is what makes the two unable to disagree.
  const readHostId = hostIndicators.hostId;
  const servingHostId = useNotificationsServingHostIdWhen(visible);
  const {
    rows: cloudRows,
    deltaRows,
    forkOnlyHostIds,
  } = useCloudIndicatorRowsWhenVisible(shouldRead);
  const cloudStore = useVisibleIndicatorStore(cloudNotificationsStore, visible);
  const cloudFresh = useStore(cloudStore, cloudFeedIsFresh);
  const cloudIndicators = useMemo<SurfaceNotificationIndicators>(() => {
    if (!isMixed || !args.enabled) return EMPTY_INDICATOR_STATE_RESPONSE;
    return projectIndicators(cloudRows, args.epicIds, args.chatIds);
  }, [isMixed, args.enabled, cloudRows, args.epicIds, args.chatIds]);
  // The answering host's copy-delta rows alone, which its stream attests
  // while the copy beside them is stale (`cloudFresh` is false through the
  // outage), with or without a fresh answer.
  const readHostServesDelta = servesDeltaTo(forkOnlyHostIds, readHostId);
  const deltaIndicators = useMemo<SurfaceNotificationIndicators>(() => {
    if (
      !isMixed ||
      !args.enabled ||
      !servesDeltaTo(forkOnlyHostIds, readHostId)
    ) {
      return NO_SURFACE_INDICATORS;
    }
    const projected = projectIndicators(deltaRows, args.epicIds, args.chatIds);
    return scopeIndicatorsToOrigin(
      projected.byOriginHostId?.[readHostId] ?? EMPTY_INDICATOR_STATE_RESPONSE,
      readHostId,
    );
  }, [
    isMixed,
    args.enabled,
    forkOnlyHostIds,
    readHostId,
    deltaRows,
    args.epicIds,
    args.chatIds,
  ]);
  const hostForkOnly =
    isMixed &&
    answerGivesForkOnly({
      cloudFresh,
      servingHostId,
      readHostId,
      readHostServesDelta,
    });
  const mixedIndicators = hostForkOnly
    ? mergeHostPendingForkIntoCloudIndicators(
        cloudIndicators,
        hostIndicators.displayData,
        readHostId,
      )
    : mergeLocalPartitionIntoCloudIndicators(
        cloudIndicators,
        hostIndicators.displayData,
        readHostId,
        { epicIds: args.epicIds, chatIds: args.chatIds },
      );
  const indicators = isMixed
    ? mixedIndicators
    : scopeIndicatorsToOrigin(hostIndicators.displayData, readHostId);
  const positiveFresh = hostAnswerIsFresh({
    enabled: args.enabled,
    feedModeSettling,
    feedMode,
    readHostId,
    hostIndicators,
  });
  const fresh = positiveFresh && isMixed && cloudFresh;
  return {
    indicators,
    ...attestedPositivePartitions({
      cloudFresh: isMixed && cloudFresh,
      cloud: cloudIndicators,
      hostFresh: positiveFresh,
      host: hostIndicators.data,
      hostId: readHostId,
      hostForkOnly,
      hostDelta: deltaIndicators,
    }),
    fresh,
    positiveFresh,
    hostId: readHostId,
  };
}

/** Whether `hostId` serves this client a copy delta (`forkOnlyHostIds`). */
function servesDeltaTo(
  forkOnlyHostIds: ReadonlySet<string>,
  hostId: string | null,
): hostId is string {
  return hostId !== null && forkOnlyHostIds.has(hostId);
}

/**
 * Whether the answering host's `indicatorState` gives `pendingFork` alone:
 * the cloud feed is live through another host (`cloudFeedLiveElsewhere`), or
 * the answering host serves this client a copy delta, whose rows the cloud
 * indicators already hold (`useCloudIndicatorRowsWhenVisible`' `forkOnlyHostIds`).
 */
function answerGivesForkOnly(input: {
  readonly cloudFresh: boolean;
  readonly servingHostId: string | null;
  readonly readHostId: string | null;
  readonly readHostServesDelta: boolean;
}): boolean {
  return (
    input.readHostServesDelta ||
    cloudFeedLiveElsewhere(
      input.cloudFresh,
      input.servingHostId,
      input.readHostId,
    )
  );
}

/** Positive facts contribute independently from each attested source. */
function attestedPositivePartitions({
  cloudFresh,
  cloud,
  hostFresh,
  host,
  hostId,
  hostForkOnly,
  hostDelta,
}: {
  cloudFresh: boolean;
  cloud: SurfaceNotificationIndicators;
  hostFresh: boolean;
  host: SurfaceNotificationIndicators;
  hostId: string | null;
  /** The answer attests `pendingFork` alone (`answerGivesForkOnly`). */
  hostForkOnly: boolean;
  /** The answering host's copy-delta rows, which its stream attests on its
   * own (empty unless it serves this client a delta). */
  hostDelta: SurfaceNotificationIndicators;
}): {
  cloudPositiveIndicators: SurfaceNotificationIndicators;
  hostPositiveIndicators: SurfaceNotificationIndicators;
} {
  return {
    cloudPositiveIndicators: cloudFresh
      ? cloud
      : EMPTY_INDICATOR_STATE_RESPONSE,
    hostPositiveIndicators: hostPositivePartition(
      hostFresh,
      host,
      hostId,
      hostForkOnly,
      hostDelta,
    ),
  };
}

// eslint-disable-next-line max-params -- each is one attested input of the host's partition.
function hostPositivePartition(
  hostFresh: boolean,
  host: SurfaceNotificationIndicators,
  hostId: string | null,
  forkOnly: boolean,
  hostDelta: SurfaceNotificationIndicators,
): SurfaceNotificationIndicators {
  // The delta rows stand without the answer: only `pendingFork` waits on it.
  if (!hostFresh) return hostDelta;
  if (forkOnly) {
    // A fork-only answer attests `pendingFork` beside the delta rows.
    return mergeHostPendingForkIntoCloudIndicators(hostDelta, host, hostId);
  }
  return scopeIndicatorsToOrigin(host, hostId);
}

function projectIndicators(
  rows: Parameters<typeof selectCloudNotificationIndicatorProjection>[0],
  epicIds: ReadonlyArray<string>,
  chatIds: ReadonlyArray<string>,
): SurfaceNotificationIndicators {
  const projection = selectCloudNotificationIndicatorProjection(
    rows,
    epicIds,
    chatIds,
  );
  return {
    ...projection.aggregate,
    byOriginHostId: projection.byOriginHostId,
  };
}

function scopeIndicatorsToOrigin(
  indicators: SurfaceNotificationIndicators,
  originHostId: string | null,
): SurfaceNotificationIndicators {
  if (originHostId === null) return indicators;
  return {
    ...indicators,
    byOriginHostId: { [originHostId]: indicators },
  };
}

function cloudFeedIsFresh(state: CloudNotificationsState): boolean {
  return state.hasSnapshot && state.connectionState === "connected";
}

function hostAnswerIsFresh(input: {
  readonly enabled: boolean;
  readonly feedModeSettling: boolean;
  readonly feedMode: string;
  readonly readHostId: string | null;
  readonly hostIndicators: HostNotificationIndicatorsQuery;
}): boolean {
  return (
    input.enabled &&
    !input.feedModeSettling &&
    input.feedMode !== "upgrade-required" &&
    input.readHostId !== null &&
    input.hostIndicators.hasAnswer &&
    !input.hostIndicators.isPending &&
    input.hostIndicators.error === null
  );
}
