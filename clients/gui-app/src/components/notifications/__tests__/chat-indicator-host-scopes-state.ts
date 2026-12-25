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

/** Hosts the directory lists as not dialable, though a requester exists for them. */
export const notDialableHosts: Set<string> = new Set();

/** The user a harness host's requester is signed in as; a host not named keeps the fixture user. */
export const harnessRequestUsers: Map<string, string> = new Map();

export type TaskIndicatorChatsReply =
  | { readonly kind: "chats"; readonly chatIds: string[] }
  | { readonly kind: "overflow" };

/**
 * What each harness host answers `host.notifications.taskIndicatorChats` with,
 * and every ask it was sent. A host with no answer says it lights no chat.
 */
export const taskIndicatorChatsHosts: {
  readonly requests: Array<{
    readonly hostId: string;
    readonly epicId: string;
  }>;
  readonly answers: Map<
    string,
    (
      epicId: string,
    ) => TaskIndicatorChatsReply | Promise<TaskIndicatorChatsReply>
  >;
} = { requests: [], answers: new Map() };

export function resetTaskIndicatorChatsHosts(): void {
  taskIndicatorChatsHosts.requests.length = 0;
  taskIndicatorChatsHosts.answers.clear();
  harnessRequestUsers.clear();
  notDialableHosts.clear();
}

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
    directory: null,
  };
}

export function fixtureDirectoryReading() {
  const entries = [...clientsByHostId.value.keys()].map((hostId) => {
    const entry = entryForHostId(hostId);
    return notDialableHosts.has(hostId)
      ? { ...entry, transportDialability: "not-dialable" as const }
      : entry;
  });
  observedDirectories.value.push(entries);
  return { entries, loading: false };
}

export function fixtureClientForHostId(hostId: string | null): unknown {
  return hostId === null ? null : (clientsByHostId.value.get(hostId) ?? null);
}
