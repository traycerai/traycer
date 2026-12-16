import * as Y from "yjs";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { EpicStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-stream-client";
import type { MockMethodHandler } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import type { HostRpcRegistry } from "@/lib/host";
import { DEFAULT_RAIL, railStackId } from "@/lib/layout/rail";
import { applyRail } from "@/lib/layout/rail-view";
import { useLayoutStore } from "@/stores/layout/layout-store";
import {
  getOpenEpicRegistry,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import type {
  EpicStreamClientFactory,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";
import { openStoreForTestAtHost } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  subscribeTaskReservations,
  taskReservationsSnapshot,
} from "@/stores/home/pending-task";
import { setDesktopEpicOwnershipBridge } from "@/lib/windows/desktop-epic-ownership";
import { createDesktopWindowsBridgeForTests } from "@/lib/windows/test-support/desktop-windows-bridge";
import type { DesktopPerWindowStatePatch } from "@/lib/windows/types";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import { __setChatStreamClientFactoryForTests } from "@/lib/registries/chat-session-registry";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import { plainTextParagraphs } from "@/lib/composer/plain-text-paragraphs";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { fixtureTreeSlice } from "./chat-tree-fixture-session";

/**
 * The host side of a new task's first moments on the Start Page fixture
 * (`?ack=held`), released by the spec one step at a time:
 *
 * - `acknowledge()` answers the held `epic.create`. The host registers the
 *   task's session with no snapshot yet just before it answers, as a host that
 *   opened the task would;
 * - `grantOwnership()` answers the desktop ownership claim the placed tab
 *   sends to the main process. Every claim is recorded (`claimsFor`) and every
 *   other task's is answered at once; the reserved task's is held, so until it
 *   is granted the app's session controller acquires nothing, and once it is
 *   it adopts the warm handle. It refuses to grant a claim that has not
 *   arrived, so an early claim cannot be answered ahead of its time;
 * - `deliverSnapshot()` delivers the first snapshot: the bot the create named,
 *   and no artifacts, or with `&artifact=1` one spec, `SNAPSHOT_ARTIFACT_ID`;
 *
 * The bot's chat is the spec's too (`window.__newTaskChat`).
 *
 * Nothing else about the task is answered, so until the grant the tab has no
 * session handle.
 */
export interface NewTaskRealScreenApi {
  /** The ids the held `epic.create` named, once it reached the host. */
  readonly created: () => { epicId: string; chatId: string } | null;
  readonly acknowledge: () => void;
  /** Whether the held `epic.create` has been answered. */
  readonly answered: () => boolean;
  /** Claims the window has made for `tabId` and `epicId`, held or not. */
  readonly claimsFor: (tabId: string, epicId: string) => number;
  /** The task the Send reserved: its epic and its tab. */
  readonly reserved: () => { epicId: string; tabId: string } | null;
  readonly grantOwnership: () => void;
  readonly deliverSnapshot: () => void;
}

/**
 * The new task's bot chat, as the spec drives it:
 *
 * - `deliverChatSnapshot()` opens the chat: idle, and the person may act.
 *   It holds no messages, or under `&started=1` (the host answered
 *   `initialTurnStarted`) the one first message the create named. Every
 *   message the chat is asked to send is accepted at once;
 * - `transport()` is the chat's transport in order: `stream:chat.subscribe`
 *   for each time its stream opens, `chat.snapshot` where its snapshot was
 *   delivered, and `chat.send <text>` for each message it was asked to send,
 *   one line per paragraph, an empty one a blank line;
 * - `storeChatDraft(text)` stores a draft for the chat, as another window
 *   would.
 */
export interface NewTaskChatApi {
  readonly deliverChatSnapshot: () => void;
  readonly transport: () => readonly string[];
  readonly storeChatDraft: (text: string) => void;
}

declare global {
  interface Window {
    __newTaskRealScreen?: NewTaskRealScreenApi;
    __newTaskChat?: NewTaskChatApi;
  }
}

/**
 * `?stack=terminals`: Terminals joins Bots and Artifacts in their one stack,
 * a rail the person arranged, not the shipped one (Terminals alone).
 */
export function stackTerminalsUnderBots(): void {
  const stack = railStackId(["railBots", "railArtifacts", "railTerminals"]);
  applyRail(
    DEFAULT_RAIL.map((entry) =>
      entry.kind === "stack" &&
      entry.id === railStackId(["railBots", "railArtifacts"])
        ? { ...entry, id: stack }
        : entry,
    ),
  );
  useLayoutStore
    .getState()
    .setRegionValues("railTerminals", { shown: "shown" });
}

/** The one artifact a first snapshot holds under `&artifact=1`. */
export const SNAPSHOT_ARTIFACT_ID = "new-task-artifact";

/**
 * `priorDraft` (`&prior=<text>`): another window stores this draft for the
 * new task's chat as the Send reserves it, so it is there before the task's
 * message box is drawn.
 */
export function installNewTaskRealScreen(input: {
  readonly hostId: string;
  readonly userId: string;
  readonly snapshotArtifact: boolean;
  readonly priorDraft: string | null;
  /** The draft chose no folder: the chat's snapshot reports none too. */
  readonly noFolder: boolean;
}): {
  readonly createHandler: MockMethodHandler<HostRpcRegistry, "epic.create">;
  /** A chat image read the host never answers. */
  readonly readChatAttachmentHandler: MockMethodHandler<
    HostRpcRegistry,
    "epic.readChatAttachment"
  >;
} {
  const { priorDraft } = input;
  const initialTurnStarted =
    new URLSearchParams(window.location.search).get("started") === "1";
  if (priorDraft !== null) {
    const stop = subscribeTaskReservations(() => {
      const [reserved = null] = taskReservationsSnapshot().values();
      if (reserved === null) return;
      stop();
      useComposerDraftStore
        .getState()
        .replaceDraft(
          { epicId: reserved.epicId, chatId: reserved.chatId },
          { type: "doc", content: plainTextParagraphs(priorDraft) },
          null,
        );
    });
  }
  const acknowledged = Promise.withResolvers<void>();
  const granted = Promise.withResolvers<void>();
  let answered = false;
  let heldClaim = false;
  let created: { epicId: string; chatId: string } | null = null;
  let firstMessage: {
    readonly messageId: string;
    readonly content: JsonContent;
  } | null = null;
  const claims: string[] = [];
  // On desktop the controller acquires a tab's session only once the main
  // process grants the window its claim; the spec holds the reserved task's
  // grant and every other claim is answered at once.
  setDesktopEpicOwnershipBridge(
    createDesktopWindowsBridgeForTests(
      {
        claims,
        releases: [],
        focusRequests: [],
        perWindowUpdates: [] as DesktopPerWindowStatePatch[],
      },
      (_tabId, epicId) => {
        if (created === null || epicId !== created.epicId)
          return Promise.resolve({ ok: true as const });
        heldClaim = true;
        return granted.promise.then(() => ({ ok: true as const }));
      },
    ),
  );
  let session: {
    readonly handle: OpenEpicStoreHandle;
    readonly callbacks: EpicStreamCallbacks;
  } | null = null;

  const openSession = (epicId: string): void => {
    const captured: { value: EpicStreamCallbacks | null } = { value: null };
    const factory: EpicStreamClientFactory = (_id, callbacks) => {
      captured.value = callbacks;
      return {
        applyUpdate: () => undefined,
        awareness: () => undefined,
        applyArtifactRoomUpdate: () => undefined,
        artifactRoomAwareness: () => undefined,
        retryMigration: () => undefined,
        close: () => undefined,
      };
    };
    const handle = openStoreForTestAtHost(
      {
        epicId,
        userId: input.userId,
        factories: { streamClientFactory: factory, laneSelection: null },
        writeCommand: null,
      },
      input.hostId,
    );
    if (captured.value === null) throw new Error("stream factory not invoked");
    handleHostIds.set(handle, input.hostId);
    getOpenEpicRegistry().acquire(epicId, () => handle);
    session = { handle, callbacks: captured.value };
  };

  const requireCreated = (): { epicId: string; chatId: string } => {
    if (created === null) throw new Error("no epic.create reached the host");
    return created;
  };

  const chatTransport: string[] = [];
  let chatCallbacks: ChatStreamCallbacks | null = null;
  __setChatStreamClientFactoryForTests((epicId, chatId, callbacks) => {
    chatTransport.push("stream:chat.subscribe");
    chatCallbacks = callbacks;
    return {
      sendAction: (frame) => {
        if (frame.kind !== "send") return;
        chatTransport.push(`chat.send ${sentLines(frame.content)}`);
        queueMicrotask(() => {
          callbacks.onActionAck({
            kind: "actionAck",
            hasBinaryPayload: false,
            epicId,
            chatId,
            clientActionId: frame.clientActionId,
            action: "send",
            status: "accepted",
            reason: null,
            code: null,
            backgroundStopTaskIds: [],
            token: null,
          });
        });
      },
      sameTurnSteeringProtocolSupported: () => true,
      queuedWorktreeIntentProtocolSupported: () => true,
      draftBlobBridgeSupported: () => false,
      heldRecordsLine: () => null,
      requestTranscriptRange: () => undefined,
      requestResnapshot: () => undefined,
      close: () => undefined,
    };
  });

  window.__newTaskRealScreen = {
    created: () => created,
    acknowledge: () => {
      acknowledged.resolve();
    },
    answered: () => answered,
    reserved: () => {
      const [reservation = null] = taskReservationsSnapshot().values();
      return reservation === null
        ? null
        : { epicId: reservation.epicId, tabId: reservation.tabId };
    },
    claimsFor: (tabId, epicId) =>
      claims.filter((claim) => claim === `${tabId}:${epicId}`).length,
    grantOwnership: () => {
      if (!heldClaim)
        throw new Error("the reserved task's ownership claim has not arrived");
      granted.resolve();
    },
    deliverSnapshot: () => {
      const { epicId, chatId } = requireCreated();
      if (session === null) throw new Error("the session is not open");
      const now = Date.now();
      session.callbacks.onConnectionStatus("open", null, false, null);
      session.callbacks.onSnapshot(
        snapshotMeta(epicId, input.userId),
        Y.encodeStateAsUpdate(new Y.Doc()),
      );
      const artifacts: ReadonlyArray<ArtifactProjection> =
        input.snapshotArtifact
          ? [
              {
                id: SNAPSHOT_ARTIFACT_ID,
                kind: "spec",
                title: "Project plan",
                layout: "file",
                folderName: SNAPSHOT_ARTIFACT_ID,
                parentId: null,
                artifactRoomId: `${SNAPSHOT_ARTIFACT_ID}-room`,
                createdAt: now,
                updatedAt: now,
                status: null,
                createdManually: false,
              },
            ]
          : [];
      session.handle.store.setState({
        tree: fixtureTreeSlice([
          {
            id: chatId,
            parentId: null,
            title: "Inspect project",
            type: "chat",
            createdAt: now,
            updatedAt: now,
          },
          ...artifacts.map((artifact) => ({
            id: artifact.id,
            parentId: null,
            title: artifact.title,
            type: artifact.kind,
            createdAt: now,
            updatedAt: now,
          })),
        ]),
        artifacts: {
          allIds: artifacts.map((artifact) => artifact.id),
          byId: Object.fromEntries(
            artifacts.map((artifact) => [artifact.id, artifact]),
          ),
        },
        chats: {
          allIds: [chatId],
          byId: {
            [chatId]: {
              id: chatId,
              title: "Inspect project",
              parentId: null,
              createdAt: now,
              updatedAt: now,
              userId: input.userId,
              ownedByViewer: true,
              hostId: input.hostId,
              isTitleEditedByUser: false,
              // A task's first chat is its bot, as the host that made it says.
              chatKind: "bot",
              docResident: false,
              pendingMove: false,
              archivedAt: null,
              settings: null,
            },
          },
        },
      });
    },
  };

  window.__newTaskChat = {
    transport: () => chatTransport,
    storeChatDraft: (text) => {
      useComposerDraftStore
        .getState()
        .replaceDraft(
          requireCreated(),
          { type: "doc", content: plainTextParagraphs(text) },
          null,
        );
    },
    deliverChatSnapshot: () => {
      const { epicId, chatId } = requireCreated();
      if (chatCallbacks === null) throw new Error("the chat has no stream");
      chatTransport.push("chat.snapshot");
      const now = Date.now();
      chatCallbacks.onConnectionStatus("open", null, null, null);
      chatCallbacks.onSnapshot({
        kind: "snapshot",
        hasBinaryPayload: false,
        epicId,
        chatId,
        snapshot: {
          chat: {
            id: chatId,
            parentId: null,
            userId: input.userId,
            hostId: input.hostId,
            title: "Inspect project",
            createdAt: now,
            updatedAt: now,
            isTitleEditedByUser: false,
            settings: null,
            activeSessionChain: null,
            claudePendingWakes: [],
            messages:
              initialTurnStarted && firstMessage !== null
                ? [
                    {
                      role: "user",
                      messageId: firstMessage.messageId,
                      sender: { type: "user", userId: input.userId },
                      message: {
                        kind: "user",
                        content: firstMessage.content,
                        browserAnnotations: [],
                      },
                      timestamp: now,
                      sessionAnchor: null,
                    },
                  ]
                : [],
            events: [],
            archivedAt: null,
            pinnedUserProviderHandle: null,
          },
          access: { role: "owner", ownerUserId: input.userId, canAct: true },
          queue: { status: "idle", items: [] },
          runStatus: "idle",
          turnInProgress: false,
          sendWouldQueue: false,
          activeTurn: null,
          pendingApprovals: [],
          pendingInterviews: [],
          pendingRequests: [],
          // The folder choice the Start Page sent the task with, none included.
          worktreeBinding: {
            entries: input.noFolder
              ? []
              : [
                  {
                    workspacePath: "/home/fixture/project",
                    mode: "local",
                    worktreePath: null,
                    repoIdentifier: null,
                    branch: null,
                    isPrimary: true,
                    isImported: false,
                    setupState: "not_required",
                    setupTerminalSessionId: null,
                    setupExitCode: null,
                    setupFailedAt: null,
                    createdAt: 1,
                    ownedSubmodules: [],
                  },
                ],
          },
          missingWorktreePaths: [],
          pendingFileEditApprovals: [],
          accumulatedFileChanges: [],
          managedCommands: [],
          heldUpdates: [],
          portForwards: [],
        },
      });
    },
  };

  return {
    readChatAttachmentHandler: () => new Promise<never>(() => undefined),
    createHandler: async (request) => {
      if (request.chat === null || request.chat === undefined) {
        throw new Error("the Start Page create named no chat");
      }
      created = { epicId: request.epic.id, chatId: request.chat.chatId };
      const { initialMessage } = request.chat;
      firstMessage =
        initialMessage === null
          ? null
          : {
              messageId: initialMessage.messageId,
              content: initialMessage.content,
            };
      await acknowledged.promise;
      openSession(request.epic.id);
      answered = true;
      return { roomInfo: null, task: null, initialTurnStarted };
    },
  };
}

function snapshotMeta(epicId: string, userId: string): SnapshotMetaEpic {
  return {
    schemaVersion: "1.0",
    epicLight: {
      id: epicId,
      title: "Untitled task",
      initialUserPrompt: "",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "open",
      createdAt: 0,
      updatedAt: 0,
      createdBy: userId,
      version: "1",
    },
    permissionRole: "editor",
    repos: [],
    workspaces: [],
    repoMapping: [],
    workspaceFolders: [],
    unresolvedRepos: [],
    hostStateVectorBase64: btoa(
      String.fromCharCode(...Y.encodeStateVector(new Y.Doc())),
    ),
  };
}

/** A sent document's text, one line per paragraph, an empty one included. */
function sentLines(content: JsonContent): string {
  return (content.content ?? [])
    .map((block) =>
      extractPlainTextFromComposerJSONContent({
        type: "doc",
        content: [block],
      }),
    )
    .join("\n");
}
