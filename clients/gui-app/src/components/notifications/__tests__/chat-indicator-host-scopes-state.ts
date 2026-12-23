import {
  mockLocalHostEntry,
  mockRemoteHostEntry,
} from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { HostNotificationsIndicatorStateResponse } from "@traycer/protocol/host/notifications/contracts";

/**
 * The state the indicator-scope suites' module mocks read. It imports no app
 * module, so a mock factory can load it while the module it replaces is still
 * being resolved.
 */
export const HOST_A = mockLocalHostEntry.hostId;
export const HOST_B = mockRemoteHostEntry.hostId;

export const clientsByHostId: { value: Map<string, unknown> } = {
  value: new Map(),
};
export const observedDirectories: {
  value: Array<ReadonlyArray<{ readonly hostId: string }>>;
} = { value: [] };
export const feedMode: { value: "local" | "cloud" } = { value: "local" };
export const indicatorReadBehavior: {
  hostId: string | null;
  mode: "normal" | "pending" | "failed";
} = { hostId: null, mode: "normal" };
export const servingHost: { value: string | null } = { value: null };
/** The next indicator read of `hostId` answers with `answer`, whenever the
 * test settles it. */
export const heldIndicatorRead: {
  hostId: string | null;
  answer: Promise<HostNotificationsIndicatorStateResponse> | null;
} = { hostId: null, answer: null };

export function entryForHostId(hostId: string) {
  if (hostId === HOST_A) return mockLocalHostEntry;
  if (hostId === HOST_B) return mockRemoteHostEntry;
  return { ...mockRemoteHostEntry, hostId };
}

export function fixtureHostBinding() {
  return {
    hostClient: {
      createRequesterForHostId: (hostId: string) =>
        clientsByHostId.value.get(hostId) ?? null,
    },
  };
}

export function fixtureDirectoryReading() {
  const entries = [...clientsByHostId.value.keys()].map(entryForHostId);
  observedDirectories.value.push(entries);
  return { entries, loading: false };
}

export function fixtureClientForHostId(hostId: string | null): unknown {
  return hostId === null ? null : (clientsByHostId.value.get(hostId) ?? null);
}
