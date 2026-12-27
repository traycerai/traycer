import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  localEntry,
  remoteEntry,
  sandboxFacts,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type {
  EnvironmentHostBinding,
  EnvironmentListResponse,
} from "@traycer/protocol/host/environment/contracts";
import type { ChatContinueHereResponse } from "@traycer/protocol/host/chat-serving/index";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { HostRpcRegistry } from "@/lib/host";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import {
  chatMoveOfTab,
  type ChatLiveMoveState,
} from "@/lib/chats/chat-live-move-state";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

/** The accounts, environments and hosts the chat move tests are written over. */

export const VIEWER_ID = "viewer-1";
export const TEAM_ID = "team-1";
export const PERSONAL_ENVIRONMENT_ID = "env-personal";
export const TEAM_ENVIRONMENT_ID = "env-team";
export const SOURCE_HOST_ID = "host-source";
export const TARGET_HOST_ID = "host-target";
export const SANDBOX_HOST_ID = "host-sandbox";

const [PERSONAL_ENVIRONMENT, TEAM_ENVIRONMENT] = [
  {
    environmentId: PERSONAL_ENVIRONMENT_ID,
    ownerKind: "user",
    ownerId: VIEWER_ID,
    roomId: "room-personal",
    label: "Personal",
  },
  {
    environmentId: TEAM_ENVIRONMENT_ID,
    ownerKind: "organization",
    ownerId: TEAM_ID,
    roomId: "room-team",
    label: "Alpha",
  },
] satisfies EnvironmentListResponse["environments"];

export const ENVIRONMENTS: EnvironmentListResponse["environments"] = [
  PERSONAL_ENVIRONMENT,
  TEAM_ENVIRONMENT,
];

/** The move of `chat-1`, as its tab on the computer it leaves has it. */
export function moveOfSourceTab(): ChatLiveMoveState | null {
  return chatMoveOfTab({
    epicId: "epic-1",
    chatId: "chat-1",
    hostId: SOURCE_HOST_ID,
    instanceId: null,
    ownerUserId: undefined,
  });
}

/** A host client that answers every request with `request`. */
export function chatMoveClient(
  request: () => Promise<ChatContinueHereResponse>,
): HostClient<HostRpcRegistry> {
  return Object.assign({} as HostClient<HostRpcRegistry>, { request });
}

export function personalBinding(hostId: string): EnvironmentHostBinding {
  return {
    hostId,
    environment: PERSONAL_ENVIRONMENT,
    explicit: false,
    enrolledByUserId: VIEWER_ID,
    canUnbind: false,
  };
}

/** A computer of the signed-in person, named `label`. */
export function computer(hostId: string, label: string): HostDirectoryEntry {
  return {
    ...remoteEntry(hostId, null),
    label,
    owner: { kind: "user", id: VIEWER_ID },
  };
}

/** `host` as the list holds one that does not answer: no route to it. */
export function offline(host: HostDirectoryEntry): HostDirectoryEntry {
  return {
    ...host,
    websocketUrl: null,
    transportDialability: "not-dialable",
  };
}

export function teamComputer(
  hostId: string,
  teamId: string,
): HostDirectoryEntry {
  return {
    ...remoteEntry(hostId, null),
    owner: { kind: "team", id: teamId, name: "Alpha" },
  };
}

export function teamSandbox(
  hostId: string,
  teamId: string,
): HostDirectoryEntry {
  return {
    ...remoteEntry(hostId, { ...sandboxFacts(teamId), state: "awake" }),
    owner: { kind: "team", id: teamId, name: "Alpha" },
  };
}

export function personalSandbox(
  hostId: string,
  label: string,
  state: "awake" | "suspended" | "destroyed" | "failed",
): HostDirectoryEntry {
  return {
    ...remoteEntry(hostId, { ...sandboxFacts(null), state }),
    label,
    owner: { kind: "user", id: VIEWER_ID },
  };
}

/**
 * The account's registry rows for `directory`'s computers, which is what has a
 * picker list one up front.
 */
export function registryRows(
  directory: readonly HostDirectoryEntry[],
): HostListItem[] {
  return directory.flatMap((entry) =>
    isRemoteHostDirectoryEntry(entry) && entry.sandbox === null
      ? [
          {
            hostId: entry.hostId,
            displayName: entry.label,
            platform: "darwin",
            kind: "personal",
            publicKey: entry.publicKey,
            createdAt: "2026-01-01T00:00:00Z",
            updatePolicy: "manual",
            status: entry.remoteStatus,
            ...(entry.owner === null ? {} : { owner: entry.owner }),
          },
        ]
      : [],
  );
}

/** The server's row for a sandbox; a picker offers none without it. */
export function sandboxRow(
  hostId: string,
  overrides: Partial<SandboxSummary>,
): SandboxSummary {
  return sandboxSummaryFixture({
    id: `sbx-${hostId}`,
    hostId,
    ...overrides,
  });
}

/** The runner host `useHostOptions` reads this machine's service from. */
export function chatMoveRunnerHost(): MockRunnerHost {
  return new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "http://localhost:5005",
    localHost: {
      hostId: localEntry.hostId,
      websocketUrl: "ws://127.0.0.1:4917/rpc",
      version: "0.0.0-mock",
      pid: 1,
      systemHostName: "test-mac",
      displayName: "test-mac",
      availability: "available",
    },
    hosts: [localEntry],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
    hostManagement: null,
  });
}

/** The chat's tab on a task tab's canvas, which the Change host dialog needs. */
export function openMovedChatTab(input: {
  readonly tabId: string;
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
}): void {
  const { tabId, epicId, chatId, hostId } = input;
  const canvas = useEpicCanvasStore.getState();
  canvas.openEpicTabWithId(tabId, epicId, "Task");
  canvas.openTileInTab(tabId, {
    id: chatId,
    instanceId: `tile-${chatId}`,
    type: "chat",
    name: "Agent",
    hostId,
  });
}
