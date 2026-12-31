import type {
  AuthEra,
  RequestContextListener,
} from "@traycer-clients/shared/auth/request-context-provider";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  personalSandboxEntry,
  poolEntry,
  teamSandboxEntry,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { ListCloudChatsResponseV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { EnvironmentListResponseV11 } from "@traycer/protocol/host/environment/contracts";
import type { DraftsFindFilesResponse } from "@traycer/protocol/host/drafts/schemas";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { useAuthStore } from "@/stores/auth/auth-store";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { teamSubscription } from "@/lib/sandboxes/__tests__/auth-user-fixture";

export const HOST_ID = "host-test";
export const SAVED_CREATOR_USER_ID = "owner-1";
export const TEAM_ENVIRONMENT_OWNER_ID = "env-team-1";

export const environmentListTestState: {
  data: EnvironmentListResponseV11 | undefined;
  readonly listeners: Set<() => void>;
} = {
  data: undefined,
  listeners: new Set(),
};

/**
 * Run in the layout phase of every commit of a component that reads the
 * environment list, which the chat tile's session view does just above its
 * send effect. A layout effect runs before that commit's passive effects, so a
 * case acts here to land between a render and its effect without any timing.
 */
export const layoutPhaseProbe: { current: (() => void) | null } = {
  current: null,
};

export const originSignInTestState = {
  userId: "owner-1",
  generation: 0,
  listeners: new Set<RequestContextListener>(),
};

export const cloudChatListTestState: {
  data: ListCloudChatsResponseV13 | undefined;
  requestCount: number;
} = { data: undefined, requestCount: 0 };

export type RunningSandbox = "personal" | "team";

export const hostDirectoryTestState: {
  teamSandboxForCurrentChat: boolean;
  /** The chat's host as a sandbox with a ready session; `null` is a computer. */
  runningSandbox: RunningSandbox | null;
  /** Whether the directory's list answers, which names the chat's host. */
  listAnswers: boolean;
} = {
  teamSandboxForCurrentChat: false,
  runningSandbox: null,
  listAnswers: false,
};

function requestContextFor(userId: string | null) {
  return userId === null
    ? null
    : createRequestContextFixture({
        identity: { userId, username: userId, providerHandle: null },
        origin: "renderer",
        bearerToken: `test-bearer-${userId}`,
      });
}

export function emitOriginSignInChange(): void {
  const context = requestContextFor(originSignInTestState.userId);
  const era: AuthEra = {
    identity: originSignInTestState.userId,
    credentialGeneration: originSignInTestState.generation,
  };
  for (const listener of [...originSignInTestState.listeners]) {
    listener(context, era);
  }
}

export const hydrateBoundary: { client: HostClient<HostRpcRegistry> | null } = {
  client: null,
};

/** How the chat's computer answers which of a message's files it lacks. */
export const findFilesTestState: {
  answer: (() => Promise<DraftsFindFilesResponse>) | null;
} = { answer: null };

export const MOCK_HOST_CLIENT = {
  request: () => new Promise(() => {}),
  requestWithOptions: (method: string) =>
    method === "drafts.findFiles" && findFilesTestState.answer !== null
      ? findFilesTestState.answer()
      : new Promise(() => {}),
  requestWithSignal: (method: string) => {
    if (method === "epic.listCloudChats") {
      cloudChatListTestState.requestCount += 1;
      const data = cloudChatListTestState.data;
      return data === undefined ? new Promise(() => {}) : Promise.resolve(data);
    }
    return new Promise(() => {});
  },
  createRequesterForHostId: (hostId: string) => ({
    ...MOCK_HOST_CLIENT,
    getActiveHostId: () => hostId,
    getActiveHost: () => MOCK_HOST_DIRECTORY.findById(hostId),
  }),
  getActiveHostId: () => HOST_ID,
  getActiveHost: () => MOCK_HOST_DIRECTORY.findById(HOST_ID),
  getRequestContextUserId: () =>
    useAuthStore.getState().profile?.userId ?? SAVED_CREATOR_USER_ID,
  onChange: () => () => undefined,
};
const MOCK_HOST_ENTRY = {
  hostId: HOST_ID,
  label: "Test host",
  kind: "local" as const,
  websocketUrl: "ws://127.0.0.1:1/rpc",
  streamUrl: "ws://127.0.0.1:1/stream",
  version: null,
  transportDialability: "dialable" as const,
};
const MOCK_TEAM_SANDBOX_ENTRY = {
  ...teamSandboxEntry,
  hostId: HOST_ID,
};
const RUNNING_SANDBOX_ENTRIES = {
  personal: { ...personalSandboxEntry, hostId: HOST_ID },
  team: MOCK_TEAM_SANDBOX_ENTRY,
};
const mockHostDirectoryListeners = new Set<() => void>();
export const MOCK_HOST_DIRECTORY = {
  awaitsFirstListing: () => false,
  refresh: () => Promise.resolve(),
  list: () => {
    if (!hostDirectoryTestState.listAnswers) {
      return Promise.reject(new Error("No host list fixture is active"));
    }
    const entry = MOCK_HOST_DIRECTORY.findById(HOST_ID);
    return Promise.resolve(entry === null ? [] : [entry]);
  },
  hasConcludedDiscovery: () => true,
  hasFailedDiscovery: () => false,
  snapshot: () => [MOCK_HOST_ENTRY, poolEntry],
  onChange: (listener: () => void) => {
    mockHostDirectoryListeners.add(listener);
    return { dispose: () => mockHostDirectoryListeners.delete(listener) };
  },
  knownHostIds: () => [MOCK_HOST_ENTRY.hostId, poolEntry.hostId],
  getLocalEntry: () =>
    hostDirectoryTestState.teamSandboxForCurrentChat ? null : MOCK_HOST_ENTRY,
  getLocalHostId: () =>
    hostDirectoryTestState.teamSandboxForCurrentChat
      ? null
      : MOCK_HOST_ENTRY.hostId,
  findById: (hostId: string): HostDirectoryEntry | null => {
    if (hostId === MOCK_HOST_ENTRY.hostId) {
      const { runningSandbox } = hostDirectoryTestState;
      if (runningSandbox !== null) {
        return RUNNING_SANDBOX_ENTRIES[runningSandbox];
      }
      return hostDirectoryTestState.teamSandboxForCurrentChat
        ? MOCK_TEAM_SANDBOX_ENTRY
        : MOCK_HOST_ENTRY;
    }
    return hostId === poolEntry.hostId ? poolEntry : null;
  },
};

export function publishMockHostDirectoryChange(): void {
  for (const listener of [...mockHostDirectoryListeners]) listener();
}

// Enumerated: the barrel's un-overridden residue is provider-coupled and throws.
export const MOCK_HOST_BINDING = {
  directory: MOCK_HOST_DIRECTORY,
  hostClient: {
    ...MOCK_HOST_CLIENT,
    resolveHostById: (hostId: string) => MOCK_HOST_DIRECTORY.findById(hostId),
  },
  auth: {
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
    // Nobody for the connector settings, which then read nothing.
    currentAuthEra: () => ({ identity: null, credentialGeneration: 1 }),
    getRequestContextProvider: () => ({
      current: () => requestContextFor(originSignInTestState.userId),
      onChange: (listener: RequestContextListener) => {
        originSignInTestState.listeners.add(listener);
        return () => {
          originSignInTestState.listeners.delete(listener);
        };
      },
      onBearerRotated: () => () => undefined,
    }),
    environmentCloud: () => {
      const generation = originSignInTestState.generation;
      return {
        onOriginSignIn: () => generation === originSignInTestState.generation,
      };
    },
    fetchAuthenticatedUser: () => {
      if (!hostDirectoryTestState.teamSandboxForCurrentChat) {
        return Promise.reject(new Error("No TeamSandbox fixture is active"));
      }
      const user = createAuthenticatedUserFixture(undefined);
      return Promise.resolve({
        ...user,
        user: { ...user.user, id: SAVED_CREATOR_USER_ID },
        teamSubscriptions: [
          {
            ...teamSubscription(0),
            userID: SAVED_CREATOR_USER_ID,
          },
        ],
      });
    },
    getTeamEnvironment: () =>
      Promise.resolve(
        hostDirectoryTestState.teamSandboxForCurrentChat
          ? { kind: "ok" as const, environmentId: TEAM_ENVIRONMENT_OWNER_ID }
          : { kind: "not-a-member" as const },
      ),
    listSandboxes: () =>
      Promise.resolve({
        ...(hostDirectoryTestState.teamSandboxForCurrentChat
          ? {
              kind: "ok" as const,
              response: {
                sandboxes: [
                  sandboxSummaryFixture({
                    hostId: HOST_ID,
                    displayName: "Team sandbox",
                    environmentId: TEAM_ENVIRONMENT_OWNER_ID,
                    state:
                      hostDirectoryTestState.runningSandbox === null
                        ? "suspended"
                        : "awake",
                  }),
                ],
              },
            }
          : {
              kind: "unavailable" as const,
              reason: "No TeamSandbox fixture is active",
            }),
      }),
  },
};
