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
  readonly guest: GuestResourceSnapshotWire;
}

interface State {
  readonly byHost: ReadonlyMap<string, GuestResourceReading>;
  readonly publishers: ReadonlyMap<string, object>;
  readonly claim: (hostId: string, token: object | null) => void;
  readonly put: (
    hostId: string,
    reading: GuestResourceReading | null,
    token: object,
  ) => void;
}

export const useGuestResourceReadings = create<State>((set) => ({
  byHost: new Map(),
  publishers: new Map(),
  claim: (hostId, token) =>
    set((state) => {
      const publishers = new Map(state.publishers);
      const byHost = new Map(state.byHost);
      if (token === null) publishers.delete(hostId);
      else publishers.set(hostId, token);
      byHost.delete(hostId);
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
