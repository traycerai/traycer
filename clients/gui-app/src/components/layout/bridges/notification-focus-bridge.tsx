import { useEffect, useMemo, useRef } from "react";
import { useShallow } from "zustand/react/shallow";
import { accountBucketHash } from "@traycer-clients/shared/auth/account-bucket-hash";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  isNotificationPayloadRoutable,
  type NotificationPayload,
} from "@/lib/notifications";
import {
  feedIdFromEnvelopeFeed,
  parseNotificationActivationPayload,
  type NotificationActivationEnvelopeFeed,
  type NotificationActivationEnvelopeFeedSource,
  type ParsedNotificationActivationPayload,
} from "@/lib/notifications/notification-activation-envelope";
import {
  notificationPayloadRequiresOriginHost,
  useNotificationActivation,
} from "@/hooks/notifications/use-notification-activation";
import { useChatLinkOpening } from "@/hooks/notifications/use-chat-link-opening";
import { useConnectorLinkOpening } from "@/hooks/notifications/use-connector-link-opening";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useHostDiscoveryConcluded } from "@/hooks/host/use-host-discovery-concluded";
import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import { dialableHostEndpoint } from "@/lib/host/transport-key";
import {
  useMergedNotificationRow,
  useNotificationReadActions,
  type MergedNotificationsActions,
} from "@/stores/notifications/merged-notifications";
import {
  useNotificationEventsStore,
  type NotificationClickEvent,
} from "@/stores/notifications/notification-events-store";
import { useNotificationsPopoverStore } from "@/stores/notifications/notifications-popover-store";
import { activationResultHandler } from "@/lib/notifications/notification-activation-result";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { useNotificationFeedMode } from "@/lib/notifications/notification-feed-mode";
import {
  cloudNotificationFeedId,
  selectCloudServingKey,
  useCloudNotificationsStore,
} from "@/stores/notifications/cloud-notifications-store";

/**
 * Mounted consumer of `useNotificationEventsStore.notificationEvent` - the
 * native-notification click sink surfaced by `IRunnerHost`.
 *
 * A click payload is parsed as, in order: the versioned V1 activation
 * envelope (route + feed correlation + nullable origin host), a legacy raw
 * route payload (no feed identity), or unknown.
 *
 * - V1 with a non-null `originHostId` that no longer matches the EFFECTIVE
 *   host: never routes or acknowledges - the center opens once in the
 *   origin-unavailable state instead. It does not move the app either
 *   (redesign P1.2): a notification click is not the user answering "which
 *   host do you work on", and this bridge has no write path to the selection
 *   authority at all.
 * - V1 (origin-valid or host-less) or legacy, and the route actually goes
 *   somewhere (`isNotificationPayloadRoutable`): activate directly through
 *   the shared success-only path and leave the center closed. A V1 click
 *   acknowledges its correlated row on success; a legacy click has no feed
 *   identity to acknowledge.
 * - A task or chat link: `useChatLinkOpening` takes it.
 * - A connector link: `useConnectorLinkOpening` takes it.
 * - Anything left (unknown payload, or a known payload with nowhere to
 *   route) opens the center so the user can inspect it there instead.
 *
 * A host-bound route whose origin this window's directory has not listed yet
 * waits for the directory's first read to conclude rather than refusing: a
 * push tap can start the app before it has heard of any host. A read that
 * concludes without the origin refuses as above. A click made in one account
 * is dropped once another is signed in, whether it was waiting or not.
 *
 * A push names the person it was sent to, who may be another than the one
 * signed in on this phone. Its tap waits for an account, and opens the center
 * unless that is theirs.
 */
export function NotificationFocusBridge(): null {
  const notificationEvent = useNotificationEventsStore(
    (state) => state.notificationEvent,
  );
  const effectiveHostId = useEffectiveHostId();
  const { activate } = useNotificationActivation();
  const actions = useNotificationReadActions();
  useOccurrenceReadDelivery(actions.markCloudEntryRead);

  const press = useMemo(
    () =>
      notificationEvent === null
        ? null
        : parseNotificationActivationPayload(notificationEvent.payload),
    [notificationEvent],
  );
  const signedInUserId = useAuthStore(
    (state) => state.contextMetadata?.userId ?? null,
  );
  const isForSignedIn = isPushForAccount(press, signedInUserId);
  const { taskOrChat, connectorLink, parsed } = splitPress(
    isForSignedIn === false ? UNKNOWN_PRESS : press,
  );
  useChatLinkOpening(notificationEvent, taskOrChat, activate);
  useConnectorLinkOpening(notificationEvent, connectorLink, activate);
  // Read unconditionally at the top level (Rules of Hooks) even though it is
  // only consulted on the origin-mismatch branch below.
  const candidateOriginHostId =
    parsed?.kind === "v1" ? parsed.envelope.originHostId : null;
  const originHostEntry = useHostDirectoryEntry(candidateOriginHostId ?? "");
  // Same top-level-read pattern as `originHostEntry` above, for the
  // activation-completed analytics call in the V1 branch below - a legacy
  // click carries no feed identity and is intentionally left unanalyzed.
  const candidateFeedId =
    parsed?.kind === "v1" ? feedIdFromEnvelopeFeed(parsed.envelope.feed) : null;
  const candidateRow = useMergedNotificationRow(candidateFeedId ?? "");
  const discoveryConcluded = useHostDiscoveryConcluded();
  const awaitingOrigin =
    parsed?.kind === "v1" &&
    candidateOriginHostId !== null &&
    originHostEntry === null &&
    !discoveryConcluded &&
    notificationPayloadRequiresOriginHost(parsed.envelope.route);
  const isAwaited = isForSignedIn === null || awaitingOrigin;

  // `activate`'s identity is not guaranteed stable across renders (it closes
  // over the host client/navigate function), so this effect legitimately
  // reruns on a dependency change alone while the store still holds the click
  // it has just consumed. Track which event object this bridge has already
  // dispatched so such a rerun can never redispatch it.
  const processedEventRef = useRef<NotificationClickEvent | null>(null);

  useEffect(() => {
    if (notificationEvent === null || parsed === null) return;
    if (processedEventRef.current === notificationEvent) return;
    const { consume } = useNotificationEventsStore.getState();
    const otherAccount = madeInAnotherAccount(
      notificationEvent,
      signedInUserId,
    );
    if (isAwaited && !otherAccount) return;
    processedEventRef.current = notificationEvent;
    consume(notificationEvent);
    if (otherAccount) return;

    if (parsed.kind === "unknown") {
      useNotificationsPopoverStore.getState().setOpen(true);
      return;
    }

    if (parsed.kind === "legacy") {
      if (!isNotificationPayloadRoutable(parsed.payload)) {
        useNotificationsPopoverStore.getState().setOpen(true);
        return;
      }
      if (notificationPayloadRequiresOriginHost(parsed.payload)) {
        useNotificationsPopoverStore.getState().setOpen(true);
        return;
      }
      activate({
        payload: parsed.payload,
        receivedAt: notificationEvent.receivedAt,
        feedId: null,
        originHostId: null,
        onResult: null,
      });
      return;
    }

    const { envelope } = parsed;
    if (!isNotificationPayloadRoutable(envelope.route)) {
      useNotificationsPopoverStore.getState().setOpen(true);
      return;
    }
    const requiresOriginHost = notificationPayloadRequiresOriginHost(
      envelope.route,
    );
    if (
      isOriginUnavailable({
        route: envelope.route,
        feedSource: envelope.feed.source,
        originHostId: envelope.originHostId,
        originHostRoutable: isOriginHostRoutable(originHostEntry),
        effectiveHostId,
        requiresOriginHost,
      })
    ) {
      useNotificationsPopoverStore
        .getState()
        .openWithOriginUnavailable(originHostEntry?.label ?? null);
      return;
    }
    const feedId = feedIdFromEnvelopeFeed(envelope.feed);
    const occurrenceRead = cloudOccurrenceAcknowledgement(
      envelope.feed,
      notificationEvent.userId,
    );
    activate({
      payload: envelope.route,
      receivedAt: notificationEvent.receivedAt,
      feedId,
      originHostId: envelope.originHostId,
      onResult: activationResultHandler({
        row: candidateRow,
        feedId,
        surface: "native",
        markAsRead:
          occurrenceRead === null ? actions.markAsRead : leaveToOccurrenceQueue,
        onSuccess: occurrenceRead,
      }),
    });
  }, [
    notificationEvent,
    parsed,
    isAwaited,
    signedInUserId,
    effectiveHostId,
    originHostEntry,
    candidateRow,
    activate,
    actions,
  ]);

  return null;
}

/** A link opens through its own hook; `parsed` holds any other press. */
function splitPress(press: ParsedNotificationActivationPayload | null) {
  const link = press !== null && "link" in press ? press.link : null;
  return {
    taskOrChat: link?.kind === "connectorLink" ? null : link,
    connectorLink: link?.kind === "connectorLink" ? link : null,
    parsed: press !== null && "link" in press ? null : press,
  };
}

const UNKNOWN_PRESS: ParsedNotificationActivationPayload = { kind: "unknown" };

/**
 * Whether a push was sent to the account signed in, `null` while none is. A
 * press that names no recipient is for anyone.
 */
function isPushForAccount(
  press: ParsedNotificationActivationPayload | null,
  signedInUserId: string | null,
): boolean | null {
  const recipient = press?.kind === "v1" ? press.envelope.recipient : null;
  if (recipient === null) return true;
  if (signedInUserId === null) return null;
  return accountBucketHash(signedInUserId) === recipient;
}

/** A click stamped with one account while another is signed in now. */
function madeInAnotherAccount(
  event: NotificationClickEvent,
  signedInUserId: string | null,
): boolean {
  return (
    event.userId !== null &&
    signedInUserId !== null &&
    event.userId !== signedInUserId
  );
}

/**
 * A cloud click's read mark goes through the occurrence queue whether or not
 * this window paints its row: a painted row may be the replica's copy before
 * the relay serves, which a single optimistic write cannot be sure to reach.
 * The entry id names the occurrence, so a successful activation queues a mark
 * owed to the account the click was made in, which `useOccurrenceReadDelivery`
 * sends once the lane serves that account. A click made before any account
 * was known (a cold start replays the tap before sign-in settles) is owed to
 * none: it is never credited to whichever account signs in next. Navigation
 * never waits on it. `null` when the click names no cloud entry.
 */
function cloudOccurrenceAcknowledgement(
  feed: NotificationActivationEnvelopeFeed,
  accountId: string | null,
): (() => void) | null {
  if (feed.source !== "cloud") return null;
  return () =>
    useCloudNotificationsStore
      .getState()
      .queueOccurrenceRead(feed.id, accountId);
}

function leaveToOccurrenceQueue(): void {
  // The occurrence queue owes this click's mark; see
  // `cloudOccurrenceAcknowledgement`.
}

/**
 * Sends the queued occurrence read marks (`occurrenceReads`) while the cloud
 * lane serves the account each is owed to. A mark settles only on the server
 * applying it. Each attempt records the serving generation it went out in: a
 * failure answered after the lane already serves a newer one goes out again
 * at once, and any other failure waits for the lane to serve anew (it stops
 * serving, or serves another session or account). Marks go out only while
 * the feed is cloud and the lane's account is the one signed in and
 * authorized, the gate `markCloudEntryRead` applies: one that failed while
 * that gate was closed goes out again once it opens. One owed to another
 * account is dropped once a different account is served, and one owed to no
 * known account goes only once the served feed holds its row, which is the
 * proof the entry is that account's.
 */
function useOccurrenceReadDelivery(
  markCloudEntryRead: MergedNotificationsActions["markCloudEntryRead"],
): void {
  const occurrenceReads = useCloudNotificationsStore(
    (state) => state.occurrenceReads,
  );
  // Only clicks received before the account was known need ownership proof.
  // Wake delivery when one of those entries appears or leaves the feed.
  const provenEntries = useCloudNotificationsStore(
    useShallow((state) => {
      let proven: Set<string> | null = null;
      for (const id in state.occurrenceReads) {
        if (
          state.occurrenceReads[id]?.accountId === null &&
          state.rows[cloudNotificationFeedId(id)] !== undefined
        ) {
          proven ??= new Set<string>();
          proven.add(id);
        }
      }
      return proven;
    }),
  );
  const laneKey = useCloudNotificationsStore(selectCloudServingKey);
  const servedAccountId = useCloudNotificationsStore(
    (state) => state.accountId,
  );
  const feedMode = useNotificationFeedMode();
  const authorizedAccountId = useAuthStore((state) =>
    authorizesCloudCapability(state.status)
      ? (state.contextMetadata?.userId ?? null)
      : null,
  );
  const servingKey =
    feedMode === "cloud" &&
    servedAccountId !== null &&
    authorizedAccountId === servedAccountId
      ? laneKey
      : null;
  useEffect(() => {
    useCloudNotificationsStore.getState().observeOccurrenceDelivery(servingKey);
    if (servingKey === null || servedAccountId === null) return;
    const store = useCloudNotificationsStore.getState();
    const settled: string[] = [];
    for (const [entryId, read] of Object.entries(store.occurrenceReads)) {
      if (read === undefined) continue;
      if (read.accountId !== null && read.accountId !== servedAccountId) {
        settled.push(entryId);
        continue;
      }
      const ownerUnproven =
        read.accountId === null && !provenEntries?.has(entryId);
      if (ownerUnproven) continue;
      const attempt = store.beginOccurrenceReadAttempt(entryId);
      if (attempt === null) continue;
      void markCloudEntryRead(entryId, servedAccountId).then((outcome) => {
        useCloudNotificationsStore.getState().finishOccurrenceReadAttempt({
          entryId,
          attempt,
          applied: outcome === "applied",
        });
      });
    }
    store.dropOccurrenceReads(settled);
  }, [
    occurrenceReads,
    provenEntries,
    servingKey,
    servedAccountId,
    markCloudEntryRead,
  ]);
  // Unmounted, this sender delivers nothing: its successor starts a new
  // generation, so an answer to one of its attempts is judged by that.
  useEffect(
    () => () =>
      useCloudNotificationsStore.getState().observeOccurrenceDelivery(null),
    [],
  );
}

/**
 * DERIVATION, not the coarse bit. A `true` here reroutes a click that was
 * already made into the "originating host is unavailable" centre instead of
 * opening what the person asked for, so it must not fire on the cloud merely
 * failing to read liveness — that turned a healthy approval prompt into a dead
 * end for as long as one degraded Redis read persisted.
 *
 * Routable therefore means "the transport would attempt this", which is exactly
 * `dialableHostEndpoint`: `indeterminate` dials, a CONFIRMED refusal
 * (`offline`) does not, and a directory-absent host has
 * nothing to dial at all.
 */
function isOriginHostRoutable(entry: HostDirectoryEntry | null): boolean {
  return dialableHostEndpoint(entry) !== null;
}

function isOriginUnavailable(input: {
  readonly route: NotificationPayload;
  readonly feedSource: NotificationActivationEnvelopeFeedSource;
  readonly originHostId: string | null;
  readonly originHostRoutable: boolean;
  readonly effectiveHostId: string | null;
  readonly requiresOriginHost: boolean;
}): boolean {
  if (input.requiresOriginHost) {
    return input.originHostId === null || !input.originHostRoutable;
  }
  if (input.feedSource === "cloud" && input.route.kind !== "hostSurface") {
    return false;
  }
  if (
    input.originHostId === null ||
    input.originHostId === input.effectiveHostId
  ) {
    return false;
  }
  // The notification center explains why this origin cannot be reached.
  return true;
}
