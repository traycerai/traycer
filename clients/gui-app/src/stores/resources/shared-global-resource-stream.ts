import {
  ResourcesStreamClient,
  type ResourcesProjectionPayload,
  type ResourcesScopeSupport,
  type ResourcesStreamCallbacks,
} from "@traycer-clients/shared/host-transport/resources-stream-client";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { ResourcesSubscribeDemand } from "@traycer/protocol/host/resources/subscribe";
import type {
  StreamCloseReason,
  StreamConnectionStatus,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import {
  readStreamClientIdentity,
  readStreamClientViewer,
} from "@/lib/host/stream-runtime-context";
import { useGuestResourceReadings } from "@/stores/resources/guest-resource-readings";
import {
  areResourcesSuspended,
  subscribeResourcesSuspension,
} from "@/stores/resources/resources-window-suspension";

type Client = IHostStreamClient<HostStreamRpcRegistry>;
interface Holder {
  readonly callbacks: ResourcesStreamCallbacks;
  demand: ResourcesSubscribeDemand;
}
interface Entry {
  readonly client: Client;
  readonly hostId: string | null;
  readonly viewerId: string | null;
  readonly transportIdentity: string | null;
  readonly holders: Set<Holder>;
  stream: ResourcesStreamClient | null;
  generation: number;
  reconnecting: boolean;
  snapshot: ResourcesProjectionPayload | null;
  status: StreamConnectionStatus | null;
  reason: StreamCloseReason | null;
  support: ResourcesScopeSupport;
  guestSampledAt: number | null;
  guestReceivedAt: number | null;
  interactive: boolean;
  // Publishing a reading carried over from before its window's suspension,
  // until its own first reading replaces it.
  carried: boolean;
}
const entries = new WeakMap<Client, Map<string | null, Entry>>();
const guestPublishers = new Map<string, Entry[]>();
// Hosts whose reading a suspension kept on screen, for the resumed stream's
// publisher to take over.
const keptThroughSuspension = new Set<string>();
// Kept hosts not yet stamped as carried: each is stamped on the first resume
// edge after its keep, once, so a host no stream ever reclaims ages out.
const awaitingCarryStamp = new Set<string>();
let stampingOnResume = false;

/**
 * On the suspension's resume edge, a kept reading is stamped as carried at
 * once: a reader re-samples its clock the moment the window is seen again,
 * before the resumed stream has opened and its publisher has claimed it. The
 * closed entry is still the publisher, so its own token re-puts the reading.
 */
function stampKeptReadingsOnResume(): void {
  if (stampingOnResume) return;
  stampingOnResume = true;
  subscribeResourcesSuspension(() => {
    if (areResourcesSuspended()) return;
    const readings = useGuestResourceReadings.getState();
    for (const hostId of awaitingCarryStamp) {
      const reading = readings.byHost.get(hostId);
      const publisher = readings.publishers.get(hostId);
      if (reading === undefined || publisher === undefined) continue;
      readings.put(hostId, { ...reading, carriedAt: Date.now() }, publisher);
    }
    awaitingCarryStamp.clear();
  });
}

function updateDemand(entry: Entry): void {
  const requested = [...entry.holders].some(
    (holder) => holder.demand === "interactive",
  );
  const interactive = entry.status === "open" && requested;
  if (
    interactive &&
    !entry.interactive &&
    entry.hostId !== null &&
    entry.viewerId !== null
  ) {
    const publishers = guestPublishers.get(entry.hostId) ?? [];
    publishers.push(entry);
    guestPublishers.set(entry.hostId, publishers);
    entry.carried = keptThroughSuspension.delete(entry.hostId);
    useGuestResourceReadings
      .getState()
      .claim(entry.hostId, entry, entry.carried);
  }
  if (!interactive && entry.interactive) releasePublisher(entry, false);
  entry.interactive = interactive;
  entry.stream?.setDemand(requested ? "interactive" : "background");
}

function clearGuest(entry: Entry): void {
  if (entry.hostId !== null)
    useGuestResourceReadings.getState().put(entry.hostId, null, entry);
  entry.carried = false;
  entry.guestSampledAt = null;
  entry.guestReceivedAt = null;
}

/**
 * `keepReading` is for a close caused by the window's streams suspending: the
 * reading stays on screen, and the resumed stream's publisher takes it over
 * (`claim` keeps it) until that stream's own reading replaces it.
 */
function releasePublisher(entry: Entry, keepReading: boolean): void {
  if (entry.hostId !== null) {
    const publishers = guestPublishers.get(entry.hostId);
    if (publishers !== undefined) {
      const index = publishers.indexOf(entry);
      if (index >= 0) publishers.splice(index, 1);
      const current = useGuestResourceReadings
        .getState()
        .publishers.get(entry.hostId);
      if (publishers.length === 0) guestPublishers.delete(entry.hostId);
      const next = publishers.at(-1) ?? null;
      if (current === entry && (next !== null || !keepReading))
        useGuestResourceReadings.getState().claim(entry.hostId, next, false);
      if (keepReading && next === null) {
        keptThroughSuspension.add(entry.hostId);
        awaitingCarryStamp.add(entry.hostId);
        stampKeptReadingsOnResume();
      } else {
        keptThroughSuspension.delete(entry.hostId);
        awaitingCarryStamp.delete(entry.hostId);
      }
    }
  }
  if (!keepReading) clearGuest(entry);
}

function publishGuest(entry: Entry, value: ResourcesProjectionPayload): void {
  const guest = value.guest;
  if (
    entry.hostId === null ||
    entry.viewerId === null ||
    entry.transportIdentity === null ||
    !entry.interactive ||
    useGuestResourceReadings.getState().publishers.get(entry.hostId) !== entry
  )
    return;
  if (guest === undefined) {
    // A frame without a reading (a resumed stream's first snapshot) leaves a
    // carried reading on screen for the entry's own first one to replace.
    if (entry.carried) return;
    useGuestResourceReadings.getState().put(entry.hostId, null, entry);
    entry.guestSampledAt = null;
    entry.guestReceivedAt = null;
    return;
  }
  if (entry.guestSampledAt !== guest.sampledAt) {
    const now = Date.now();
    // A delayed frame or a host clock too far ahead cannot prove freshness.
    if (guest.sampledAt > now + 5_000 || now - guest.sampledAt > 60_000) {
      clearGuest(entry);
      return;
    }
    entry.guestSampledAt = guest.sampledAt;
    entry.guestReceivedAt = Math.min(now, guest.sampledAt);
  }
  if (entry.guestReceivedAt === null) return;
  entry.carried = false;
  useGuestResourceReadings.getState().put(
    entry.hostId,
    {
      viewerId: entry.viewerId,
      instanceId: entry.client.instanceId,
      transportIdentity: entry.transportIdentity,
      token: entry,
      receivedAt: entry.guestReceivedAt,
      carriedAt: null,
      guest,
      trackedCount: value.owners.filter((owner) => owner.processCount > 0)
        .length,
    },
    entry,
  );
}

function start(entry: Entry): void {
  let opened = false;
  const generation = ++entry.generation;
  const current = () =>
    entry.generation === generation && entry.holders.size > 0;
  entry.stream = new ResourcesStreamClient({
    wsStreamClient: entry.client,
    scope: { kind: "global" },
    callbacks: {
      onSnapshot: (value) => {
        if (!current()) return;
        entry.snapshot = value;
        publishGuest(entry, value);
        for (const holder of entry.holders) holder.callbacks.onSnapshot(value);
      },
      onUpdate: (value) => {
        if (!current()) return;
        entry.snapshot = value;
        publishGuest(entry, value);
        for (const holder of entry.holders) holder.callbacks.onUpdate(value);
      },
      onConnectionStatus: (status, reason) => {
        if (!current()) return;
        entry.status = status;
        entry.reason = reason;
        if (status === "reconnecting" || status === "closed") {
          entry.snapshot = null;
          releasePublisher(entry, false);
          entry.interactive = false;
          entry.reconnecting = status === "reconnecting";
        }
        for (const holder of entry.holders)
          holder.callbacks.onConnectionStatus(status, reason);
        if (status === "open" && entry.reconnecting && opened) {
          entry.reconnecting = false;
          const old = entry.stream;
          entry.generation += 1;
          entry.status = null;
          entry.reason = null;
          entry.support = "unknown";
          entry.snapshot = null;
          old?.close();
          start(entry);
        } else if (status === "open") {
          entry.reconnecting = false;
          opened = true;
          updateDemand(entry);
        }
      },
      onScopeSupport: (support) => {
        if (!current()) return;
        entry.support = support;
        for (const holder of entry.holders)
          holder.callbacks.onScopeSupport(support);
      },
    },
  });
  updateDemand(entry);
}

/** Lease a single global stream for this exact transport; cards never call this. */
export function acquireSharedGlobalResourceStream(
  client: Client,
  hostId: string | null,
  callbacks: ResourcesStreamCallbacks,
): {
  readonly setDemand: (demand: ResourcesSubscribeDemand) => void;
  readonly refreshNames: () => void;
  readonly close: () => void;
} {
  let byHost = entries.get(client);
  if (byHost === undefined) {
    byHost = new Map();
    entries.set(client, byHost);
  }
  let entry = byHost.get(hostId);
  const holder: Holder = { callbacks, demand: "background" };
  if (entry === undefined) {
    entry = {
      client,
      hostId,
      viewerId: readStreamClientViewer(client),
      transportIdentity: readStreamClientIdentity(client),
      holders: new Set([holder]),
      stream: null,
      generation: 0,
      reconnecting: false,
      snapshot: null,
      status: null,
      reason: null,
      support: "unknown",
      guestSampledAt: null,
      guestReceivedAt: null,
      interactive: false,
      carried: false,
    };
    byHost.set(hostId, entry);
    start(entry);
  } else {
    entry.holders.add(holder);
    const held = entry;
    if (held.status === "closed") {
      const old = held.stream;
      held.generation += 1;
      held.support = "unknown";
      held.status = null;
      held.reason = null;
      held.snapshot = null;
      clearGuest(held);
      old?.close();
      start(held);
    }
    queueMicrotask(() => {
      if (!held.holders.has(holder)) return;
      holder.callbacks.onScopeSupport(held.support);
      if (held.status !== null)
        holder.callbacks.onConnectionStatus(held.status, held.reason);
      if (held.snapshot !== null) holder.callbacks.onSnapshot(held.snapshot);
    });
  }
  const held = entry;
  const heldByHost = byHost;
  return {
    setDemand: (demand) => {
      if (held.holders.has(holder)) {
        holder.demand = demand;
        updateDemand(held);
      }
    },
    refreshNames: () => {
      if (held.holders.has(holder)) held.stream?.refreshNames();
    },
    close: () => {
      if (!held.holders.delete(holder)) return;
      if (held.holders.size === 0) {
        heldByHost.delete(hostId);
        if (heldByHost.size === 0) entries.delete(client);
        // Every holder closes when the window's streams suspend.
        releasePublisher(held, areResourcesSuspended());
        held.generation += 1;
        held.stream?.close();
        held.stream = null;
        held.snapshot = null;
      } else updateDemand(held);
    },
  };
}
