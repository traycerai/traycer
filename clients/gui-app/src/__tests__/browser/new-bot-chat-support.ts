import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { MINIMUM_HOST_VERSION } from "@traycer-clients/shared/host-client/minimum-host-version";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  guiAgentModelOptionSchema,
  guiHarnessOptionSchema,
} from "@traycer/protocol/host/agent/gui/unary-schemas";
import type {
  CreateChatRequestV18,
  CreateChatResponseV18,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { Chat } from "@traycer/protocol/persistence/epic/schemas";
import type { HostRpcRegistry, MessengerFactory } from "@/lib/host";
import { __setChatStreamClientFactoryForTests } from "@/lib/registries/chat-session-registry";
import {
  getOpenEpicRegistry,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { useInitialChatHandoffStore } from "@/stores/epics/initial-chat-handoff-store";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

/**
 * What a fixture of a NEW BOT's first send, in real Chrome, shares: a task
 * whose session is open over the real draft, canvas, task and chat session
 * stores, and the computer's answers and the chat's stream, each given when
 * the spec asks (`window.__newBotProbe`). A fixture mounts the real draft tile,
 * and the real chat in its place, through `ShownTile`.
 */

interface NewBotProbe {
  readonly createRequested: () => boolean;
  /** The create request's permission mode, once it is asked for. */
  readonly createdWithPermission: () => string | null;
  /** The text of the message the create request sends first. */
  readonly createdWithText: () => string | null;
  readonly answerCreate: () => void;
  readonly refuseCreate: () => void;
  readonly streamConnected: () => boolean;
  readonly deliverFirstSnapshot: () => void;
  /** The same chat, longer by one message for each text. */
  readonly deliverMoreMessages: (texts: ReadonlyArray<string>) => void;
  /** The chat draws the message from its own records, not as just sent. */
  readonly openingRetired: () => boolean;
}

declare global {
  interface Window {
    __newBotProbe?: NewBotProbe;
  }
}

export const EPIC_ID = "epic-new-bot";
export const HOST_ID = "host-new-bot";
export const USER = createAuthenticatedUserFixture(undefined);
export const OWNER_ID = USER.user.id;

const RUN_SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "claude-sonnet-4-5",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

const HARNESS = guiHarnessOptionSchema.parse({
  id: "claude",
  label: "Claude",
  available: true,
  error: null,
  modes: ["gui"],
  requiresApiKey: false,
});

const MODEL = guiAgentModelOptionSchema.parse({
  harnessId: "claude",
  slug: "claude-sonnet-4-5",
  label: "Sonnet",
  description: null,
  contextWindow: null,
  maxOutputTokens: null,
  defaultReasoningEffort: null,
  supportedReasoningEfforts: [],
  defaultServiceTier: null,
  supportedServiceTiers: [],
  metadata: {},
});

useAuthStore.setState({
  status: "signed-in",
  profile: {
    userId: OWNER_ID,
    userName: "Owner",
    email: "owner@example.com",
  },
  contextMetadata: { userId: OWNER_ID, username: "Owner" },
});
useComposerRunSettingsStore
  .getState()
  .setEpicRunSettings(EPIC_ID, HOST_ID, RUN_SETTINGS, Date.now());

/** A chat stream's client, which sends nothing anywhere. */
export const stubChatStreamClient = {
  sendAction: () => undefined,
  sameTurnSteeringProtocolSupported: () => true,
  queuedWorktreeIntentProtocolSupported: () => true,
  accessPublicationProtocolSupported: () => true,
  draftBlobBridgeSupported: () => false,
  requestTranscriptRange: () => undefined,
  requestResnapshot: () => undefined,
  heldRecordsLine: () => null,
  close: () => undefined,
};

let liveCallbacks: ChatStreamCallbacks | null = null;
__setChatStreamClientFactoryForTests((_epicId, _chatId, callbacks) => {
  liveCallbacks = callbacks;
  return stubChatStreamClient;
});

export const OPEN_SESSION = openStoreForTest({
  epicId: EPIC_ID,
  userId: OWNER_ID,
  factories: silentLaneFactories(),
  writeCommand: null,
});
handleHostIds.set(OPEN_SESSION, HOST_ID);
OPEN_SESSION.store.setState({
  snapshotLoaded: true,
  chatRecordListAuthoritative: true,
});
getOpenEpicRegistry().acquire(EPIC_ID, () => OPEN_SESSION);

let createRequest: CreateChatRequestV18 | null = null;
let createAnswer = Promise.withResolvers<CreateChatResponseV18>();

function firstMessage(request: CreateChatRequestV18): Chat["messages"] {
  const { initialMessage } = request;
  if (initialMessage === null || initialMessage === undefined) return [];
  return [
    {
      role: "user",
      messageId: initialMessage.messageId,
      sender: { type: "user", userId: OWNER_ID },
      message: {
        kind: "user",
        content: initialMessage.content,
        browserAnnotations: [],
      },
      timestamp: Date.now(),
      sessionAnchor: null,
    },
  ];
}

export function moreMessages(texts: ReadonlyArray<string>): Chat["messages"] {
  return texts.map((text, index) => ({
    role: "user",
    messageId: `message-more-${String(index)}`,
    sender: { type: "user", userId: OWNER_ID },
    message: {
      kind: "user",
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text }] }],
      },
      browserAnnotations: [],
    },
    timestamp: Date.now(),
    sessionAnchor: null,
  }));
}

/** Sends an open chat's first snapshot, or a later one in its place. */
export function deliverChatSnapshot(
  callbacks: ChatStreamCallbacks,
  chat: {
    readonly id: string;
    readonly title: string;
    readonly messages: Chat["messages"];
  },
): void {
  const now = Date.now();
  callbacks.onConnectionStatus("open", null, null, null);
  callbacks.onSnapshot({
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: chat.id,
    snapshot: {
      pendingRequests: [],
      chat: {
        id: chat.id,
        parentId: null,
        userId: OWNER_ID,
        hostId: HOST_ID,
        title: chat.title,
        createdAt: now,
        updatedAt: now,
        isTitleEditedByUser: false,
        settings: RUN_SETTINGS,
        activeSessionChain: null,
        claudePendingWakes: [],
        messages: chat.messages,
        events: [],
        archivedAt: null,
        pinnedUserProviderHandle: null,
      },
      access: { role: "owner", ownerUserId: OWNER_ID, canAct: true },
      chatRole: { kind: "bot" },
      accessVerdict: { kind: "allowed" },
      publication: { kind: "published" },
      queue: { status: "idle", items: [] },
      runStatus: "running",
      turnInProgress: true,
      sendWouldQueue: false,
      activeTurn: null,
      pendingApprovals: [],
      pendingInterviews: [],
      worktreeBinding: { entries: [] },
      missingWorktreePaths: [],
      pendingFileEditApprovals: [],
      accumulatedFileChanges: [],
      managedCommands: [],
      heldUpdates: [],
      portForwards: [],
    },
  });
}

function deliverSnapshot(moreTexts: ReadonlyArray<string>): void {
  if (createRequest === null || liveCallbacks === null)
    throw new Error("the new bot's chat is not open yet");
  deliverChatSnapshot(liveCallbacks, {
    id: createRequest.chatId,
    title: createRequest.title,
    messages: [...firstMessage(createRequest), ...moreMessages(moreTexts)],
  });
}

recordNegotiatedHostManifest(HOST_ID, {
  "epic.createChat": { major: 1, minor: 9, supportedMajors: [1] },
  "drafts.putBlob": { major: 1, minor: 2, supportedMajors: [1] },
});

export const runnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: {
    hostId: HOST_ID,
    websocketUrl: "ws://127.0.0.1:9/rpc",
    version: MINIMUM_HOST_VERSION,
    pid: 1,
    systemHostName: "fixture",
    displayName: "This computer",
    availability: "available",
  },
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: true,
  traycerCli: undefined,
});

/** The computer's answers a new bot's first send needs, and a fixture's own. */
export function newBotMessengerFactory(
  requestIdPrefix: string,
  more: MockHandlerMap<HostRpcRegistry>,
): MessengerFactory<HostRpcRegistry> {
  let requestCounter = 0;
  return ({ registry }) =>
    new MockHostMessenger<HostRpcRegistry>({
      registry,
      requestId: () => `${requestIdPrefix}-${String(++requestCounter)}`,
      handlers: {
        "agent.gui.listHarnesses": () => ({ harnesses: [HARNESS] }),
        "agent.gui.listModels": () => ({
          harnessId: "claude",
          models: [MODEL],
        }),
        "providers.list": () => ({ providers: [], native: null }),
        "worktree.listBindingsForEpic": () => ({
          rows: [],
          folderlessCwd: null,
        }),
        "epic.createChat": (request) => {
          createRequest = request;
          return createAnswer.promise;
        },
        ...more,
      },
    });
}

export const newBotProbe: NewBotProbe = {
  createRequested: () => createRequest !== null,
  createdWithPermission: () => createRequest?.settings?.permissionMode ?? null,
  createdWithText: () => {
    const initial = createRequest?.initialMessage;
    if (initial === null || initial === undefined) return null;
    return JSON.stringify(initial.content);
  },
  answerCreate: () => {
    if (createRequest === null) throw new Error("no create to answer");
    createAnswer.resolve({
      chatId: createRequest.chatId,
      resolution: "created",
      initialTurnStarted: false,
    });
  },
  refuseCreate: () => {
    const refused = createAnswer;
    createAnswer = Promise.withResolvers<CreateChatResponseV18>();
    if (createRequest === null) throw new Error("no create to refuse");
    refused.resolve({
      chatId: createRequest.chatId,
      refusal: {
        kind: "local-store-unavailable",
        message: "The store is closed.",
        remedy: "Reopen it.",
      },
    });
    createRequest = null;
  },
  streamConnected: () => liveCallbacks !== null,
  deliverFirstSnapshot: () => deliverSnapshot([]),
  deliverMoreMessages: deliverSnapshot,
  openingRetired: () =>
    useInitialChatHandoffStore.getState().sentDrafts.size === 0,
};
