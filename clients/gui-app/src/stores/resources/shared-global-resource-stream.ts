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
}
const entries = new WeakMap<Client, Map<string | null, Entry>>();
const guestPublishers = new Map<string, Entry[]>();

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
    useGuestResourceReadings.getState().claim(entry.hostId, entry);
  }
  if (!interactive && entry.interactive) releasePublisher(entry);
  entry.interactive = interactive;
  entry.stream?.setDemand(requested ? "interactive" : "background");
}

function clearGuest(entry: Entry): void {
  if (entry.hostId !== null)
    useGuestResourceReadings.getState().put(entry.hostId, null, entry);
  entry.guestSampledAt = null;
  entry.guestReceivedAt = null;
}

function releasePublisher(entry: Entry): void {
  if (entry.hostId !== null) {
    const publishers = guestPublishers.get(entry.hostId);
    if (publishers !== undefined) {
      const index = publishers.indexOf(entry);
      if (index >= 0) publishers.splice(index, 1);
      const current = useGuestResourceReadings
        .getState()
        .publishers.get(entry.hostId);
      if (publishers.length === 0) guestPublishers.delete(entry.hostId);
      if (current === entry)
        useGuestResourceReadings
          .getState()
          .claim(entry.hostId, publishers.at(-1) ?? null);
    }
  }
  clearGuest(entry);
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
  useGuestResourceReadings.getState().put(
    entry.hostId,
    {
      viewerId: entry.viewerId,
      instanceId: entry.client.instanceId,
      transportIdentity: entry.transportIdentity,
      token: entry,
      receivedAt: entry.guestReceivedAt,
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
          releasePublisher(entry);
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
    close: () => {
      if (!held.holders.delete(holder)) return;
      if (held.holders.size === 0) {
        heldByHost.delete(hostId);
        if (heldByHost.size === 0) entries.delete(client);
        releasePublisher(held);
        held.generation += 1;
        held.stream?.close();
        held.stream = null;
        held.snapshot = null;
      } else updateDemand(held);
    },
  };
}
