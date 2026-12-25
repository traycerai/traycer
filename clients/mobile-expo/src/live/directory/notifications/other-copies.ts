import {
  hostTransportKey,
  remoteAwareOwnerIdentityKey,
} from "@/lib/host/transport-key";
import {
  selectCloudLaneServing,
  useCloudNotificationsStore,
  type CloudNotificationsState,
} from "@/stores/notifications/cloud-notifications-store";
import {
  openHostNotificationsStream,
  useHostNotificationsStore,
  type HostNotificationsCloudLane,
} from "@/stores/notifications/host-notifications-store";
import {
  isOriginStreamNotServed,
  noteOriginStreamNotServed,
  subscribeOriginStreamNotServed,
} from "@/stores/notifications/origin-stream-not-served";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { isConfirmedHostDeath } from "@traycer-clients/shared/host-client/remote-fetcher";
import { hasReadyRemoteSession } from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import { HOST_NOTIFICATIONS_FEED_COPY_DELTA_MINOR } from "@traycer/protocol/host/notifications/contracts";
import type { ComputerClient } from "../../../client";
import { hostDirectory } from "../hosts";
import { reconnectEngine } from "../lane";
import { linkOf, type Remote } from "../rpc";

const FEED = "host.notifications.feed.subscribe";
/** A phone waking or changing network has the account's feed back by then. */
const OUTAGE_AFTER_MS = 10_000;
/** Connections being made at once. */
const DIAL_LIMIT = 4;
const REDIAL_MS = 30_000;

/** The copy the phone still shows, while the account's feed is not serving. */
function copyHeld(state: CloudNotificationsState): number | null {
  return selectCloudLaneServing(state) ? null : state.copyVersion;
}

const DOWN_LANE: HostNotificationsCloudLane = {
  serving: () => false,
  copyVersion: () => copyHeld(useCloudNotificationsStore.getState()),
  subscribe: (listener) => useCloudNotificationsStore.subscribe(listener),
};

/** Whether this computer is known to be too old to say what changed. */
function tooOld({ streamClient }: Remote): boolean {
  if (streamClient.getMethodSupport(FEED) === "unsupported") return true;
  const version = streamClient.getMethodSchemaVersion(FEED);
  return (
    version !== null &&
    (version.major !== 1 ||
      version.minor < HOST_NOTIFICATIONS_FEED_COPY_DELTA_MINOR)
  );
}

/** Reads one computer's changes. `notServed` runs once it says it has none. */
function openCopy(remote: Remote, notServed: () => void): () => void {
  if (tooOld(remote)) {
    notServed();
    return () => undefined;
  }
  const stopSupport = remote.streamClient.subscribeMethodSupport(() => {
    if (tooOld(remote)) notServed();
  });
  const closeStream = openHostNotificationsStream(
    reconnectEngine(remote),
    remote.streamClient,
    null,
    {
      // The person's presence stays with the connected computer's stream.
      windowId: "",
      now: () => Date.now(),
      displayChannelEmission: () => undefined,
      onFeedFrame: () => undefined,
      onPresenceChanged: () => undefined,
      onStreamOpened: () => undefined,
      cloudLane: DOWN_LANE,
      role: {
        kind: "otherOrigin",
        hostId: remote.hostId,
        onNotServed: notServed,
      },
    },
  );
  return () => {
    stopSupport();
    closeStream();
  };
}

interface Followed {
  dialing: boolean;
  stop: () => void;
}

/**
 * While the account's feed is down, what each of the person's other computers
 * changed since. Their notices go on arriving that way.
 */
export function followOtherCopies(computer: ComputerClient): () => void {
  const home = linkOf(computer);
  const directory = hostDirectory(computer);
  const followed = new Map<string, Followed>();
  let down = false;
  let starting: ReturnType<typeof setTimeout> | undefined;
  let stops: readonly (() => void)[] = [];

  /** The computers to follow, each with the identity a refusal is kept by. */
  function wanted(): ReadonlyMap<string, string> {
    const identities = new Map<string, string>();
    for (const { hostId, entry } of directory.getSnapshot().hosts) {
      if (
        hostId === home.hostId ||
        hostId === POOL_HOST_ID ||
        entry === null ||
        hostTransportKey(entry) === null ||
        isConfirmedHostDeath(entry, hasReadyRemoteSession(hostId))
      )
        continue;
      const identity = remoteAwareOwnerIdentityKey(entry, home.userId);
      if (identity !== null && !isOriginStreamNotServed(identity))
        identities.set(hostId, identity);
    }
    return identities;
  }

  function drop(hostId: string): void {
    const held = followed.get(hostId);
    followed.delete(hostId);
    held?.stop();
  }

  function update(): void {
    if (stops.length === 0) return;
    const identities = wanted();
    for (const hostId of [...followed.keys()])
      if (!identities.has(hostId)) drop(hostId);
    let dialing = [...followed.values()].filter((held) => held.dialing).length;
    for (const [hostId, identity] of identities) {
      if (dialing >= DIAL_LIMIT) return;
      if (followed.has(hostId)) continue;
      dialing += 1;
      void dial(hostId, identity);
    }
  }

  async function dial(hostId: string, identity: string): Promise<void> {
    const mine: Followed = { dialing: true, stop: () => undefined };
    followed.set(hostId, mine);
    const current = () => followed.get(hostId) === mine;

    function redial(): void {
      mine.stop();
      const timer = setTimeout(() => {
        drop(hostId);
        update();
      }, REDIAL_MS);
      mine.stop = () => clearTimeout(timer);
    }

    try {
      if (computer.borrow === undefined) throw new Error("No peers.");
      const { computer: other, release } = await computer.borrow(hostId);
      if (!current()) {
        release();
        return;
      }
      mine.stop = release;
      const remote = linkOf(other);
      const closeCopy = openCopy(remote, () =>
        noteOriginStreamNotServed(identity, hostId),
      );
      const stopLink = remote.connection.subscribe(() => {
        if (current() && remote.connection.get().state === "lost") redial();
      });
      const stop = () => {
        stopLink();
        closeCopy();
        release();
      };
      if (current()) mine.stop = stop;
      else stop();
    } catch {
      if (current()) redial();
    } finally {
      mine.dialing = false;
      update();
    }
  }

  function begin(): void {
    stops = [
      directory.subscribe(update),
      subscribeOriginStreamNotServed(update),
    ];
    update();
  }

  function end(): void {
    clearTimeout(starting);
    for (const stop of stops) stop();
    stops = [];
    for (const hostId of [...followed.keys()]) drop(hostId);
    useHostNotificationsStore.getState().forgetDeltaOrigins();
  }

  function watch(state: CloudNotificationsState): void {
    const next = copyHeld(state) !== null;
    if (next === down) return;
    down = next;
    if (down) starting = setTimeout(begin, OUTAGE_AFTER_MS);
    else end();
  }

  const stopWatching = useCloudNotificationsStore.subscribe(watch);
  watch(useCloudNotificationsStore.getState());
  return () => {
    stopWatching();
    end();
  };
}
