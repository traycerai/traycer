import type { Mock } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  HostRpcError,
  HostTransportFailureError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { RpcErrorCode } from "@traycer/protocol/framework";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import {
  resolveAgentReferenceResponseSchema,
  type ReferencedAgent,
} from "@traycer/protocol/host/agent/reference";
import type {
  GetTaskContextsResponse,
  ListTaskLight,
} from "@traycer/protocol/host/epic/unary-schemas";
import { handleHostIds } from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { ChatRecordDelta } from "@traycer-clients/shared/host-transport/chat-records-stream-client";
import type { ChatRecordRefRow } from "@/stores/epics/open-epic/chat-record-refs";
import type {
  EpicStreamClientFactory,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type {
  ArtifactProjection,
  ChatProjection,
  TuiAgentProjection,
} from "@/stores/epics/open-epic/types";

/**
 * What the agent-reference chip suites share: ids and the open task's list,
 * the stub host's `agent.resolveReference` and task-context answers, and the
 * open-epic store behind the markdown.
 */

export const HOST_ID = "host-test";
export const USER_ID = "user-test";
export const AGENT_ID = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
/** The task the agent lives in, which the window does not hold. */
export const OTHER_TASK_ID = "9e8d7c6b-5a49-4382-9170-6f5e4d3c2b1a";
/** The task a real open epic is opened on. */
export const OPEN_TASK_ID = "5b4a3c2d-1e0f-4a9b-8c7d-6e5f4a3b2c1d";
/** The storage id tiles are keyed by: not the public id the text names. */
export const STORAGE_CHAT_ID = "chat-storage-1";
export const OWNER_KEY = "owner-key-1";

export const noopStreamClientFactory: EpicStreamClientFactory = () => ({
  applyUpdate: () => undefined,
  awareness: () => undefined,
  applyArtifactRoomUpdate: () => undefined,
  artifactRoomAwareness: () => undefined,
  retryMigration: () => undefined,
  close: () => undefined,
});

export function listTaskLight(id: string, title: string): ListTaskLight {
  return {
    epic: {
      light: {
        id,
        title,
        initialUserPrompt: "",
        ticketCount: 0,
        specCount: 0,
        storyCount: 0,
        reviewCount: 0,
        status: "draft",
        createdAt: 0,
        updatedAt: 0,
        createdBy: USER_ID,
        version: "1.0.0",
      },
      permission: null,
      repos: [],
      workspaces: [],
      roomInfo: null,
    },
    pinned: false,
  };
}

export function lookupAnswer(
  titles: Readonly<Record<string, string>>,
  params: unknown,
): GetTaskContextsResponse {
  const { taskIds } = params as { readonly taskIds: readonly string[] };
  const tasks: GetTaskContextsResponse["tasks"] = {};
  for (const id of taskIds) {
    tasks[id] = Object.hasOwn(titles, id)
      ? { status: "found", task: listTaskLight(id, titles[id]) }
      : { status: "confirmed-absent" };
  }
  return { tasks };
}

interface AgentFields {
  readonly taskId: string;
  readonly chatId: string;
  readonly ownerUserId: string;
  readonly ownerHostId: string;
  readonly publicId: string | null;
  readonly title: string | null;
}

/** The one place `agent.resolveReference`'s answer is spelled. */
export function referencedAgent(
  overrides: Partial<AgentFields>,
): ReferencedAgent {
  const fields: AgentFields = {
    taskId: OTHER_TASK_ID,
    chatId: STORAGE_CHAT_ID,
    ownerUserId: OWNER_KEY,
    ownerHostId: HOST_ID,
    publicId: AGENT_ID,
    title: "Fix the build",
    ...overrides,
  };
  return {
    identity: {
      taskId: fields.taskId,
      chatId: fields.chatId,
      ownerUserId: fields.ownerUserId,
    },
    ownerHostId: fields.ownerHostId,
    publicId: fields.publicId,
    title: fields.title,
  };
}

export type ReferenceAnswer =
  | ReferencedAgent
  | "none"
  | "unchecked"
  | "timeout"
  | "unauthorized";

type HostRequest = Mock<(method: string, params: unknown) => Promise<unknown>>;

function failure(code: RpcErrorCode, method: string): HostRpcError {
  return new HostRpcError({
    code,
    message: "refused",
    requestId: "req-1",
    method,
    fatalDetails: null,
  });
}

/**
 * Answers `request` as a host would: task contexts from `titles`, and
 * `agent.resolveReference` with `reference.current` as it stands when asked,
 * so a test can change it between the draw and the click.
 */
export function createReferenceHost(request: HostRequest): {
  readonly reference: { current: ReferenceAnswer };
  readonly answerReference: (
    answer: ReferenceAnswer,
    titles: Readonly<Record<string, string>>,
  ) => void;
} {
  const reference: { current: ReferenceAnswer } = { current: "none" };
  return {
    reference,
    answerReference: (answer, titles) => {
      reference.current = answer;
      request.mockImplementation((method, params) => {
        if (method === "epic.getTaskContexts") {
          return Promise.resolve(lookupAnswer(titles, params));
        }
        if (method === "agent.resolveReference") {
          const now = reference.current;
          if (now === "unchecked") {
            return Promise.reject(failure("AGENT_REFERENCE_UNCHECKED", method));
          }
          if (now === "unauthorized") {
            return Promise.reject(failure("UNAUTHORIZED", method));
          }
          if (now === "timeout") {
            return Promise.reject(
              new HostTransportFailureError({
                code: "RPC_ERROR",
                message: "Lost the connection to this computer.",
                requestId: "req-1",
                method,
                fatalDetails: null,
              }),
            );
          }
          return Promise.resolve({
            result:
              now === "none"
                ? { match: "none" }
                : { match: "agent", agent: now },
          });
        }
        return Promise.reject(new Error(`unexpected method: ${method}`));
      });
    },
  };
}

/** How many times the host was asked to resolve the reference so far. */
export function resolveCalls(request: HostRequest): number {
  return request.mock.calls.filter(
    ([method]) => method === "agent.resolveReference",
  ).length;
}

/** The texts asked of the reference lookup, each once: StrictMode may repeat a read. */
export function askedTexts(request: HostRequest): ReadonlyArray<string> {
  const asked = request.mock.calls
    .filter(([method]) => method === "agent.resolveReference")
    .map(([, params]) => (params as { readonly text: string }).text);
  return [...new Set(asked)];
}

/** The params of the reference lookups, each once. */
export function askedParams(request: HostRequest): ReadonlyArray<unknown> {
  const asked = request.mock.calls
    .filter(([method]) => method === "agent.resolveReference")
    .map(([, params]) => JSON.stringify(params));
  return [...new Set(asked)].map((p): unknown => JSON.parse(p));
}

/** A chat of the open task, owned by `OWNER_KEY` and served from `HOST_ID`. */
export function chatProjection(id: string, title: string): ChatProjection {
  return {
    id,
    title,
    parentId: null,
    createdAt: 0,
    updatedAt: 0,
    userId: OWNER_KEY,
    ownedByViewer: true,
    hostId: HOST_ID,
    isTitleEditedByUser: false,
    docResident: false,
    archivedAt: null,
    settings: null,
  };
}

export const LISTED_CHAT = chatProjection(STORAGE_CHAT_ID, "Fix the build");

export function listedTuiAgent(id: string): TuiAgentProjection {
  return {
    id,
    docResident: false,
    origin: "registry",
    harnessId: "claude",
    title: id,
    parentId: null,
    createdAt: 0,
    updatedAt: 0,
    userId: OWNER_KEY,
    hostId: HOST_ID,
    harnessSessionId: null,
    terminalAgentArgs: null,
    terminalShellCommand: "claude",
    terminalShellArgs: [],
    sessionState: null,
    lastExit: null,
    workspaceFolders: [],
    workspaceMode: undefined,
    archivedAt: null,
    model: null,
    reasoningEffort: null,
    agentMode: "regular",
    profileId: null,
  };
}

/** A real client of `hostId` whose `agent.resolveReference` is `request`'s answer. */
export function createReferenceHostClient(
  request: HostRequest,
  hostId: string,
): HostClient<HostRpcRegistry> {
  const entry: HostDirectoryEntry = { ...mockLocalHostEntry, hostId };
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (id) => (id === hostId ? entry : null),
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "reference",
      handlers: {
        "agent.resolveReference": async (params) =>
          resolveAgentReferenceResponseSchema.parse(
            await request("agent.resolveReference", params),
          ),
      },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "token" }),
  );
  return spine.createRequester(entry);
}

const openedListings: OpenEpicStoreHandle[] = [];

/** Disposes every epic `openEpicListing` opened, for a suite's `afterEach`. */
export function disposeOpenEpicListings(): void {
  for (const handle of openedListings.splice(0)) handle.dispose();
}

/** An open epic on the agent's task, listing `chats` and `tuiAgents` as given. */
export function openEpicListing(listing: {
  readonly chats: ReadonlyArray<ChatProjection>;
  readonly tuiAgents: ReadonlyArray<TuiAgentProjection>;
}): OpenEpicStoreHandle {
  const handle = openStoreForTest({
    epicId: OPEN_TASK_ID,
    userId: null,
    factories: {
      streamClientFactory: noopStreamClientFactory,
      laneSelection: null,
    },
    writeCommand: null,
  });
  openedListings.push(handle);
  handleHostIds.set(handle, HOST_ID);
  handle.store.setState({
    hostTransportStatus: "open",
    chats: {
      allIds: listing.chats.map((chat) => chat.id),
      byId: Object.fromEntries(listing.chats.map((c) => [c.id, c])),
    },
    tuiAgents: {
      allIds: listing.tuiAgents.map((agent) => agent.id),
      byId: Object.fromEntries(listing.tuiAgents.map((a) => [a.id, a])),
    },
  });
  return handle;
}

/** An artifact of the open task, which a chat id may collide with. */
export function artifactProjection(id: string): ArtifactProjection {
  return {
    id,
    kind: "spec",
    title: "A spec",
    folderName: "",
    parentId: null,
    artifactRoomId: null,
    createdAt: 0,
    updatedAt: 0,
    status: null,
    createdManually: false,
  };
}

/** One row of the record list: `chatId` under `ownerUserId`, served from `HOST_ID`. */
export function listedRefRow(row: {
  readonly chatId: string;
  readonly ownerUserId: string;
  readonly publicId: string | null;
  readonly title: string;
}): ChatRecordRefRow {
  return {
    chatId: row.chatId,
    ownerUserId: row.ownerUserId,
    originHostId: HOST_ID,
    title: row.title,
    publicId: row.publicId,
  };
}

/** The list answers with exactly these rows, as a snapshot issued with no delta since. */
export function answerListWith(
  handle: OpenEpicStoreHandle,
  rows: ReadonlyArray<ChatRecordRefRow>,
): void {
  handle.store
    .getState()
    .applyChatRecordRefs(rows, null, true, signedInViewerId());
}

/** The viewer a list request asked now would be keyed by, which the store checks its answer against. */
export function signedInViewerId(): string {
  return useAuthStore.getState().contextMetadata?.userId ?? "";
}

/** A stream upsert's chat row: `chatId` under `ownerUserId`, served from `HOST_ID`, stating no public id. */
export function streamedChatRecord(
  chatId: string,
  ownerUserId: string,
  title: string,
): Extract<ChatRecordDelta, { readonly kind: "upsert" }>["record"] {
  return {
    chatId,
    ownerUserId,
    originHostId: HOST_ID,
    title,
    isTitleEditedByUser: false,
    parentChatId: null,
    createdAt: 1,
    updatedAt: 2,
    archived: false,
    archivedAt: null,
    runSettingsSummary: "claude",
    revision: 1,
    visibility: "private",
    origin: "own",
  };
}
