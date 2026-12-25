import { resetCloudEntityReadDriver } from "@/lib/notifications/cloud-entity-read-driver";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import {
  openCloudNotificationsStream,
  selectCloudLaneServing,
  useCloudNotificationsStore,
} from "@/stores/notifications/cloud-notifications-store";
import {
  openHostNotificationsStream,
  useHostNotificationsStore,
  type HostNotificationFeedEntry,
  type HostNotificationsFeedFrame,
} from "@/stores/notifications/host-notifications-store";
import { subscribeNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { HostNotificationsCloudFeedRowV114 } from "@traycer/protocol/host/notifications/contracts";
import type { ComputerClient } from "../../../client";
import { onAccountLeft } from "../../../ui/auth/account-scope";
import { reconnectEngine } from "../lane";
import { createPlane, type Readable } from "../plane";
import { linkOf, type Remote } from "../rpc";
import { CLOUD_FEED, cloudPeer, negotiatedMode, type FeedMode } from "./mode";
import { followOtherCopies } from "./other-copies";
import { hasSavedNotices, saveNotices, showSavedNotices } from "./saved";

/** The feed as it is being read now. A new object each time any of it changes. */
export interface NoticeSession {
  readonly remote: Remote;
  /** Who serves the account's feed in `cloud` mode. */
  readonly cloud: Remote;
  readonly mode: FeedMode;
  /**
   * The computer is saying again what it serves. Rows stay, and nothing that
   * depends on `home: "local"` may be sent until it has.
   */
  readonly settling: boolean;
}

const WINDOW_ID = `phone:${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

interface Owner {
  readonly userId: string;
  readonly hostId: string;
  readonly mode: FeedMode;
}

/** Whose rows the stores hold. They outlive a connection, never a sign-in. */
let owner: Owner | null = null;

const current = createPlane<NoticeSession | null>(null, () => () => undefined);

export const noticeSession: Readable<NoticeSession | null> = current;

const frameListeners = new Set<(frame: HostNotificationsFeedFrame) => void>();

/** Each change the connected computer reports to its own rows. */
export function onHostFeedFrame(
  listener: (frame: HostNotificationsFeedFrame) => void,
): () => void {
  const entry = (frame: HostNotificationsFeedFrame) => listener(frame);
  frameListeners.add(entry);
  return () => {
    frameListeners.delete(entry);
  };
}

/** Notices that just came, each once, for a banner or a sound. */
export type NoticeArrivals =
  | {
      readonly lane: "cloud";
      readonly rows: readonly HostNotificationsCloudFeedRowV114[];
    }
  | {
      readonly lane: "host";
      readonly hostId: string;
      readonly entries: readonly HostNotificationFeedEntry[];
    };

const arrivalListeners = new Set<(arrivals: NoticeArrivals) => void>();

/** Everything that arrives, whether or not the person wants to be told. */
export function onNoticeArrivals(
  listener: (arrivals: NoticeArrivals) => void,
): () => void {
  const entry = (arrivals: NoticeArrivals) => listener(arrivals);
  arrivalListeners.add(entry);
  return () => {
    arrivalListeners.delete(entry);
  };
}

function arrived(arrivals: NoticeArrivals): void {
  for (const listener of [...arrivalListeners]) listener(arrivals);
}

function resetCloud(): void {
  useCloudNotificationsStore.getState().reset();
  resetCloudEntityReadDriver();
}

function keepCloudRows(): void {
  useCloudNotificationsStore.getState().retainRowsForNewSession();
  resetCloudEntityReadDriver();
}

function forget(): void {
  owner = null;
  useHostNotificationsStore.getState().reset();
  resetCloud();
  useAppLocalNotificationsStore.getState().deactivateIdentity();
}

/** Carries over what the last connection held, as far as it is still true. */
function adopt(remote: Remote): FeedMode {
  const held = owner;
  if (held?.userId !== remote.userId) {
    if (held !== null) forget();
    useAppLocalNotificationsStore.getState().activateIdentity(remote.userId);
    return "local";
  }
  keepCloudRows();
  if (held.hostId !== remote.hostId) {
    useHostNotificationsStore.getState().reset();
    return "local";
  }
  useHostNotificationsStore.getState().setConnectionStatus("connecting");
  useCloudNotificationsStore.getState().setConnectionState("reconnecting");
  return held.mode;
}

function openStreams(
  computer: ComputerClient,
  { remote, cloud, mode }: NoticeSession,
): () => void {
  const stops: (() => void)[] = [];
  if (mode === "cloud")
    stops.push(
      followOtherCopies(computer),
      saveNotices(remote.userId, () =>
        cloud.streamClient.getMethodSchemaVersion(CLOUD_FEED),
      ),
      openCloudNotificationsStream(
        reconnectEngine(cloud),
        cloud.streamClient,
        remote.userId,
        null,
        ({ arrivals }) => {
          if (arrivals.length > 0) arrived({ lane: "cloud", rows: arrivals });
        },
      ),
    );
  stops.push(
    openHostNotificationsStream(
      reconnectEngine(remote),
      remote.streamClient,
      null,
      {
        windowId: WINDOW_ID,
        now: () => Date.now(),
        displayChannelEmission: (entries) =>
          arrived({ lane: "host", hostId: remote.hostId, entries }),
        onFeedFrame(frame) {
          for (const listener of [...frameListeners]) listener(frame);
        },
        onPresenceChanged: () => undefined,
        onStreamOpened: () => undefined,
        cloudLane: {
          // The computer watches a feed it serves itself.
          serving: () =>
            cloud === remote
              ? null
              : selectCloudLaneServing(useCloudNotificationsStore.getState()),
          copyVersion: () =>
            mode === "cloud"
              ? useCloudNotificationsStore.getState().copyVersion
              : null,
          subscribe: (listener) =>
            useCloudNotificationsStore.subscribe(listener),
        },
        role: { kind: "notificationHost", hostId: remote.hostId },
      },
    ),
  );
  return () => {
    for (const stop of stops) stop();
  };
}

let endActive: (() => void) | null = null;

/** Reads the feed through `computer` until the returned end. */
export function runNoticeSession(computer: ComputerClient): () => void {
  endActive?.();
  const remote = linkOf(computer);
  const saved = hasSavedNotices(remote.userId);
  let state: NoticeSession = {
    remote,
    cloud: remote,
    mode: adopt(remote),
    settling: false,
  };
  let close: (() => void) | null = null;
  let watchedCloud: Remote | null = null;
  let stopWatchingCloud: (() => void) | null = null;
  let asked = false;
  let ended = false;

  function reopen(next: NoticeSession): void {
    const last = state;
    const first = close === null;
    close?.();
    state = next;
    owner = { userId: remote.userId, hostId: remote.hostId, mode: next.mode };
    if (!first) {
      if (last.mode === next.mode) keepCloudRows();
      else {
        // Each mode counts a different set of the computer's rows.
        useHostNotificationsStore.getState().reset();
        resetCloud();
      }
    }
    current.set(next);
    close = openStreams(computer, next);
    if (next.mode === "cloud") showSavedNotices(remote.userId);
  }

  /** Its own connection says what it serves, when it is not this computer. */
  function watchCloud(cloud: Remote): void {
    if (watchedCloud === cloud) return;
    stopWatchingCloud?.();
    watchedCloud = cloud;
    stopWatchingCloud =
      cloud === remote ? null : cloud.streamClient.subscribeMethodSupport(soon);
  }

  /** Never from inside the callback of a stream this may close. */
  function soon(): void {
    if (asked) return;
    asked = true;
    queueMicrotask(() => {
      asked = false;
      evaluate();
    });
  }

  function evaluate(): void {
    if (ended) return;
    const cloud = cloudPeer(computer, remote);
    watchCloud(cloud);
    const answer = negotiatedMode(remote, cloud, saved);
    const mode = answer ?? state.mode;
    const settling = answer === null && mode === "cloud";
    if (
      close === null ||
      mode !== state.mode ||
      (mode === "cloud" && cloud !== state.cloud)
    ) {
      reopen({ remote, cloud, mode, settling });
      return;
    }
    if (settling === state.settling) return;
    state = { ...state, settling };
    current.set(state);
  }

  const stops = [
    subscribeNegotiatedManifests(soon),
    remote.streamClient.subscribeMethodSupport(soon),
    useHostNotificationsStore.subscribe((next, last) => {
      if (next.refusedFeedClientId !== last.refusedFeedClientId) soon();
    }),
    useCloudNotificationsStore.subscribe((next, last) => {
      if (next.refusedFeedClientId !== last.refusedFeedClientId) soon();
    }),
  ];

  function end(): void {
    if (ended) return;
    ended = true;
    for (const stop of stops) stop();
    stopWatchingCloud?.();
    remote.signal.removeEventListener("abort", end);
    if (endActive === end) endActive = null;
    close?.();
    resetCloudEntityReadDriver();
    if (current.get() === state) current.set(null);
  }

  endActive = end;
  remote.signal.addEventListener("abort", end, { once: true });
  evaluate();
  return end;
}

onAccountLeft(forget);
