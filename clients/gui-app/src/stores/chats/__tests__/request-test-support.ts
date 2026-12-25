import {
  chatApprovalStateSchema,
  type ChatRequest,
  type ChatSubscribeClientFrame,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import type { ChatTranscriptDerived } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import type {
  ChatRequestInput,
  ChatRequestSettlement,
  ChatRequestStamp,
} from "@traycer/protocol/persistence/epic/content-blocks";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";

export type InputRequest = Extract<ChatRequest, { kind: "input" }>;
type RequestField = ChatRequestInput["fields"][number];

/** A choice field's option with nothing but its label. */
export function plainOption(
  id: string,
  label: string,
): RequestField["options"][number] {
  return { id, label, description: null, preview: null };
}

export function choiceField(
  fieldId: string,
  overrides: Partial<RequestField>,
): RequestField {
  return {
    fieldId,
    label: `Question ${fieldId}`,
    details: null,
    type: "choice",
    options: [plainOption("a", "Option A"), plainOption("b", "Option B")],
    allowsCustomAnswer: true,
    pick: { optionIds: ["a"], text: null },
    ...overrides,
  };
}

export function questionInput(
  title: string | null,
  fields: ReadonlyArray<RequestField>,
): ChatRequestInput {
  return { title, fields: [...fields] };
}

export function settlement(
  overrides: Partial<ChatRequestSettlement>,
): ChatRequestSettlement {
  return {
    outcome: "answered",
    at: 1_700_000_000_000,
    by: "owner",
    answers: [],
    note: null,
    ...overrides,
  };
}

export function stampOf(
  requestId: string,
  input: ChatRequestInput | null,
  settled: ChatRequestSettlement | null,
): ChatRequestStamp {
  return { requestId, input, secret: null, settlement: settled };
}

export function inputRequest(
  id: string,
  input: ChatRequestInput,
  overrides: Partial<Pick<InputRequest, "responders" | "settlement">>,
): InputRequest {
  return {
    id,
    blockId: `block-${id}`,
    kind: "input",
    responders: overrides.responders ?? "owner",
    settlement: overrides.settlement ?? null,
    payload: input,
  };
}

export type PermissionRequest = Extract<ChatRequest, { kind: "permission" }>;

/** An open or settled permission request for a `bash` call. */
export function permissionRequest(
  id: string,
  overrides: Partial<
    Pick<PermissionRequest["payload"], "allowScopes" | "linkedRequestId">
  > &
    Partial<Pick<PermissionRequest, "settlement" | "blockId">>,
): PermissionRequest {
  return {
    id,
    blockId: overrides.blockId ?? `block-${id}`,
    kind: "permission",
    responders: "owner",
    settlement: overrides.settlement ?? null,
    payload: {
      allowScopes: overrides.allowScopes ?? ["once", "chat", "always"],
      linkedRequestId: overrides.linkedRequestId ?? null,
      approval: {
        kind: "tool",
        card: chatApprovalStateSchema.parse({
          approvalId: `approval-${id}`,
          toolName: "bash",
          description: "Apply the migration",
          input: { command: "psql -f 0042.sql" },
          requestedAt: 1,
          kind: "tool",
          planId: null,
          actions: [],
          reason: null,
          reviewing: null,
        }),
      },
    },
  };
}

/** An open permission request for an edit of `paths`. */
export function fileEditPermissionRequest(
  id: string,
  paths: ReadonlyArray<string>,
  overrides: Partial<Pick<PermissionRequest, "blockId" | "settlement">>,
): PermissionRequest {
  const base = permissionRequest(id, overrides);
  return {
    ...base,
    payload: {
      ...base.payload,
      approval: {
        kind: "fileEdit",
        card: {
          approvalId: `approval-${id}`,
          toolName: "Edit",
          description: "Update the config",
          paths: [...paths],
          operation: "edit",
          input: null,
          requestedAt: 1,
        },
      },
    },
  };
}

const DERIVED: ChatTranscriptDerived = {
  latestAssistantUsage: null,
  pinnedTodo: null,
  pinnedTaskTodoItems: [],
  latestForkableAssistantMessageId: null,
  restorableSetupInterruption: null,
  interviewAnswerability: [],
  latestAssistantAuthFailureTurnKey: null,
  setupCardWindows: [],
};

export const REQUEST_IDS = {
  epicId: "epic-req",
  chatId: "chat-req",
  userId: "owner-req",
} as const;
export const OWNER_ACCESS = { role: "owner", canAct: true } as const;
export const VIEWER_ACCESS = { role: "viewer", canAct: false } as const;

export interface RequestSession {
  readonly handle: ChatSessionStoreHandle;
  /** Every frame the store put on the wire. */
  readonly sent: ChatSubscribeClientFrame[];
  /**
   * What the double's line says about saved secrets: whether it carries
   * `requestSecretSaved` (no until a test says so), and the snapshot's
   * `environmentSecretsUsable` (null leaves it out, as an older host does).
   */
  readonly line: { secretSaved: boolean; secretsUsable: boolean | null };
  callbacks(): ChatStreamCallbacks;
}

/** A real chat store on a stream double that records what it is sent. */
export function openRequestSession(requestsSupported: boolean): RequestSession {
  const sent: ChatSubscribeClientFrame[] = [];
  const line: RequestSession["line"] = {
    secretSaved: false,
    secretsUsable: null,
  };
  let callbacks: ChatStreamCallbacks | null = null;
  const handle = createChatSessionStore({
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    hostId: "host-a",
    epicId: REQUEST_IDS.epicId,
    chatId: REQUEST_IDS.chatId,
    userId: REQUEST_IDS.userId,
    onAuthError: null,
    onProviderAuthError: null,
    wakeTransport: null,
    streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
    streamClientFactory: (_epicId, _chatId, nextCallbacks) => {
      callbacks = nextCallbacks;
      return {
        sendAction: (frame) => {
          sent.push(frame);
        },
        sameTurnSteeringProtocolSupported: () => true,
        draftBlobBridgeSupported: () => false,
        requestsProtocolSupported: () => requestsSupported,
        secretSavedProtocolSupported: () => line.secretSaved,
        requestTranscriptRange: () => undefined,
        requestResnapshot: () => undefined,
        heldRecordsLine: () => null,
        close: () => undefined,
      };
    },
  });
  return {
    handle,
    sent,
    line,
    callbacks: () => {
      if (callbacks === null) throw new Error("Expected callbacks");
      return callbacks;
    },
  };
}

/** Opens the connection and seats a snapshot carrying `requests`. */
export function seatRequests(
  session: RequestSession,
  access: typeof OWNER_ACCESS | typeof VIEWER_ACCESS,
  requests: ReadonlyArray<ChatRequest>,
): void {
  session.callbacks().onConnectionStatus("open", null, null, null);
  const frame = windowedSnapshotWith(REQUEST_IDS, access, requests);
  const usable = session.line.secretsUsable;
  session.callbacks().onWindowedSnapshot(
    usable === null
      ? frame
      : {
          ...frame,
          snapshot: { ...frame.snapshot, environmentSecretsUsable: usable },
        },
  );
}

/** A hydrated, empty windowed snapshot carrying `pendingRequests`. */
export function windowedSnapshotWith(
  ids: {
    readonly epicId: string;
    readonly chatId: string;
    readonly userId: string;
  },
  access: { readonly role: "owner" | "viewer"; readonly canAct: boolean },
  pendingRequests: ReadonlyArray<ChatRequest>,
): Parameters<ChatStreamCallbacks["onWindowedSnapshot"]>[0] {
  return {
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: ids.epicId,
    chatId: ids.chatId,
    snapshot: {
      chat: {
        id: ids.chatId,
        parentId: null,
        userId: ids.userId,
        hostId: "host-a",
        title: "Chat",
        createdAt: 1,
        updatedAt: 1,
        isTitleEditedByUser: false,
        settings: null,
        archivedAt: null,
        activeSessionChain: null,
        claudePendingWakes: [],
        pinnedUserProviderHandle: null,
      },
      access: { ...access, ownerUserId: ids.userId },
      queue: { status: "idle", items: [] },
      runStatus: "idle",
      activeTurn: null,
      sendWouldQueue: undefined,
      turnInProgress: undefined,
      pendingApprovals: [],
      pendingInterviews: [],
      pendingRequests: [...pendingRequests],
      worktreeBinding: null,
      missingWorktreePaths: [],
      pendingFileEditApprovals: [],
      accumulatedFileChangeCount: 0,
      managedCommands: [],
      heldUpdates: [],
      portForwards: [],
      transcriptEpoch: 4,
      rowCount: 0,
      indexRevision: null,
      tail: { fromOrdinal: 0, messages: [], events: [] },
      derived: DERIVED,
      pendingFallback: undefined,
      pendingReturn: undefined,
      lastFallbackOutcome: undefined,
      messageDelivery: null,
    },
  };
}
