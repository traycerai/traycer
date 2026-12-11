import { create } from "zustand";
import type { GuestResourceSnapshotWire } from "@traycer/protocol/host/resources/subscribe";

export interface GuestResourceReading {
  readonly viewerId: string;
  readonly instanceId: string;
  readonly transportIdentity: string;
  readonly token: object;
  readonly trackedCount: number;
  /** Earlier of host sample and local receipt, so transit cannot extend freshness. */
  readonly receivedAt: number;
  /**
   * When a resumed stream's publisher took this reading over from before its
   * window's suspension (`claim`'s `carryReading`), or `null`. The reader ages
   * a carried reading from here, so the hide's own length does not expire it
   * before the resumed stream's first reading replaces it.
   */
  readonly carriedAt: number | null;
  readonly guest: GuestResourceSnapshotWire;
}

interface State {
  readonly byHost: ReadonlyMap<string, GuestResourceReading>;
  readonly publishers: ReadonlyMap<string, object>;
  /**
   * Hands the host's readings to `token`'s publisher, or to none. A new
   * publisher starts with no reading, unless `carryReading` hands it the one on
   * screen (a stream resumed after its window's suspension), which its own
   * first reading then replaces.
   */
  readonly claim: (
    hostId: string,
    token: object | null,
    carryReading: boolean,
  ) => void;
  readonly put: (
    hostId: string,
    reading: GuestResourceReading | null,
    token: object,
  ) => void;
}

export const useGuestResourceReadings = create<State>((set) => ({
  byHost: new Map(),
  publishers: new Map(),
  claim: (hostId, token, carryReading) =>
    set((state) => {
      const publishers = new Map(state.publishers);
      const byHost = new Map(state.byHost);
      const kept = byHost.get(hostId);
      if (token === null) publishers.delete(hostId);
      else publishers.set(hostId, token);
      if (token !== null && carryReading && kept !== undefined)
        byHost.set(hostId, { ...kept, token, carriedAt: Date.now() });
      else byHost.delete(hostId);
      return { publishers, byHost };
    }),
  put: (hostId, reading, token) =>
    set((state) => {
      const old = state.byHost.get(hostId);
      if (reading !== null && state.publishers.get(hostId) !== token)
        return state;
      if (reading === null && old?.token !== token) return state;
      const next = new Map(state.byHost);
      if (reading === null) next.delete(hostId);
      else next.set(hostId, reading);
      return { byHost: next };
    }),
}));
