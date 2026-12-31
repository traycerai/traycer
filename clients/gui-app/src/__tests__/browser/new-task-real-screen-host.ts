import { storedComposerRows } from "./stored-composer-rows";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { MockMethodHandler } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { EarlyMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import type { HostRpcRegistry } from "@/lib/host";
import { DEFAULT_RAIL, railStackId } from "@/lib/layout/rail";
import { applyRail } from "@/lib/layout/rail-view";
import { useLayoutStore } from "@/stores/layout/layout-store";
import {
  getOpenEpicRegistry,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { openStoreForTestAtHost } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  laneArtifactRecord,
  laneTask,
  type LaneSessionDriver,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  subscribeTaskReservations,
  taskReservationsSnapshot,
} from "@/stores/home/pending-task";
import { setDesktopEpicOwnershipBridge } from "@/lib/windows/desktop-epic-ownership";
import { createDesktopWindowsBridgeForTests } from "@/lib/windows/test-support/desktop-windows-bridge";
import type { DesktopPerWindowStatePatch } from "@/lib/windows/types";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type { ChatSubscribeClientFrame } from "@traycer/protocol/host/agent/gui/subscribe";

type ChatSnapshotFrame = Parameters<ChatStreamCallbacks["onSnapshot"]>[0];
type ChatSendFrame = Extract<ChatSubscribeClientFrame, { kind: "send" }>;
import { __setChatStreamClientFactoryForTests } from "@/lib/registries/chat-session-registry";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import { plainTextParagraphs } from "@/lib/composer/plain-text-paragraphs";
import { runningTurn } from "./chat-tile-reindex-host";
import { bubbleReply } from "./courier-bubble-reply";
import {
  choiceField,
  inputRequest,
  questionInput,
} from "@/stores/chats/__tests__/request-test-support";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";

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
 *   and no artifacts, or with `&artifact=1` one spec, `SNAPSHOT_ARTIFACT_ID`.
 *   Under `&holdBot=1` the snapshot comes without the bot's record, which the
 *   spec delivers apart (`window.__newTaskChat.deliverBotRecord`);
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
 *   one line per paragraph, an empty one a blank line, and `chat.stop <turnId>`
 *   for each accepted Stop. `deliverRunningChat()` starts the first turn;
 * - `deliverChatReply(text)` answers the first message on the chat's stream:
 *   a new snapshot of the chat with the first message as it was (its id and
 *   time) and one courier reply, under `&started=1`, after the chat's own
 *   snapshot;
 * - `deliverWorkingChat(name, exchanges)` is a chat well under way: after the
 *   first message, `exchanges` messages of the person's, each answered by one
 *   courier reply, the replies ending in turn on every kind of content a
 *   bubble's time is placed for; with changed files and, under
 *   `&requests=1`, one open question, the chip pinned to the dock's line;
 * - `deliverBotRecord()` delivers the bot's record the task's snapshot held
 *   back under `&holdBot=1`, once, after the task's snapshot;
 * - `deliverFollowUpQueued()` is the host's queue echo of the one message the
 *   chat was asked to send after the first: a snapshot whose queue holds it,
 *   behind a running turn, with the chat's messages as they were;
 * - `deliverFollowUpStarted()` is its turn starting: a snapshot that stores
 *   it after the chat's messages, with nothing queued;
 * - `storeChatDraft(text)` stores a draft for the chat, as another window
 *   would.
 */
export interface NewTaskChatApi {
  readonly deliverChatSnapshot: () => void;
  readonly deliverRunningChat: () => void;
  readonly transport: () => readonly string[];
  readonly storeChatDraft: (text: string) => void;
  readonly storedComposerRows: (address: ChatDraftAddress) => Promise<{
    row: string | null;
    other: string[];
  }>;
  readonly deliverBotRecord: () => void;
  readonly deliverChatReply: (text: string) => void;
  readonly deliverWorkingChat: (name: string, exchanges: number) => void;
  readonly deliverFollowUpQueued: () => void;
  readonly deliverFollowUpStarted: () => void;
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
  const query = new URLSearchParams(window.location.search);
  const openingIntentProtocol = query.get("opening") === "1";
  const initialTurnStarted =
    openingIntentProtocol || query.get("started") === "1";
  const holdBot = query.get("holdBot") === "1";
  const requestsSupported = query.get("requests") === "1";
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
    readonly lanes: LaneSessionDriver;
  } | null = null;

  const openSession = (epicId: string): void => {
    const lanes = createLaneSessionDriver({
      onLanesOpened: null,
      unaries: answeringWorkspaceContext(
        workspaceContext(epicId, input.userId, input.snapshotArtifact ? 1 : 0),
      ),
    });
    const handle = openStoreForTestAtHost(
      {
        epicId,
        userId: input.userId,
        factories: lanes.factories,
        writeCommand: null,
      },
      input.hostId,
    );
    handleHostIds.set(handle, input.hostId);
    getOpenEpicRegistry().acquire(epicId, () => handle);
    session = { handle, lanes };
  };

  const requireCreated = (): { epicId: string; chatId: string } => {
    if (created === null) throw new Error("no epic.create reached the host");
    return created;
  };

  const chatTransport: string[] = [];
  /** What the chat was asked to send, for the host's echo of it. */
  const sentFrames: Array<ChatSendFrame> = [];
  let chatCallbacks: ChatStreamCallbacks | null = null;
  __setChatStreamClientFactoryForTests((epicId, chatId, callbacks) => {
    chatTransport.push("stream:chat.subscribe");
    chatCallbacks = callbacks;
    return {
      sendAction: (frame) => {
        if (frame.kind === "send") {
          sentFrames.push(frame);
          chatTransport.push(`chat.send ${sentLines(frame.content)}`);
        } else if (frame.kind === "stop") {
          chatTransport.push(`chat.stop ${frame.turnId}`);
        } else {
          chatTransport.push(frame.kind);
          return;
        }
        queueMicrotask(() => {
          callbacks.onActionAck({
            kind: "actionAck",
            hasBinaryPayload: false,
            epicId,
            chatId,
            clientActionId: frame.clientActionId,
            action: frame.kind,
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
      accessPublicationProtocolSupported: () => true,
      requestsProtocolSupported: () => requestsSupported,
      draftBlobBridgeSupported: () => false,
      heldRecordsLine: () => null,
      requestTranscriptRange: () => undefined,
      requestResnapshot: () => undefined,
      close: () => undefined,
    };
  });

  // A task's first chat is its bot, as the host that made it says; the doc has
  // no chats, so its record arrives as the host's records do.
  const applyBotRecord = (): void => {
    const { chatId } = requireCreated();
    if (session === null) throw new Error("the session is not open");
    const now = Date.now();
    session.handle.store.getState().applyChatRecords(
      [
        {
          chatId,
          ownerUserId: input.userId,
          originHostId: input.hostId,
          title: "Inspect project",
          isTitleEditedByUser: false,
          parentChatId: null,
          createdAt: now,
          updatedAt: now,
          archived: false,
          archivedAt: null,
          runSettingsSummary: null,
          revision: 1,
          visibility: "private",
          origin: "own",
          docResident: false,
          head: null,
          evicted: false,
          pendingMove: false,
          ownerEpoch: 0,
          chatKind: "bot",
          oldHistory: { version: 1, state: "new" },
        },
      ],
      null,
    );
  };

  // The host stores the prompt after any edits queued while opening.
  // Later snapshots preserve that time.
  let openedAt = 0;
  const firstMessageRow =
    (): ChatSnapshotFrame["snapshot"]["chat"]["messages"] => {
      return initialTurnStarted && firstMessage !== null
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
              timestamp: openedAt,
              sessionAnchor: null,
            },
          ]
        : [];
    };
  /** The one courier reply delivered to the open chat, if any. */
  let answer: ChatSnapshotFrame["snapshot"]["chat"]["messages"] = [];
  const idleQueue: ChatSnapshotFrame["snapshot"]["queue"] = {
    status: "idle",
    items: [],
  };
  const chatSnapshotFrame = (
    messages: ChatSnapshotFrame["snapshot"]["chat"]["messages"],
    queue: ChatSnapshotFrame["snapshot"]["queue"],
    changes: ChangedFiles,
  ): ChatSnapshotFrame => {
    const { epicId, chatId } = requireCreated();
    return {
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
          createdAt: openedAt,
          updatedAt: openedAt,
          isTitleEditedByUser: false,
          settings: null,
          activeSessionChain: null,
          claudePendingWakes: [],
          messages,
          events: [],
          archivedAt: null,
          pinnedUserProviderHandle: null,
        },
        access: { role: "owner", ownerUserId: input.userId, canAct: true },
        chatRole: { kind: "bot" },
        accessVerdict: { kind: "allowed" },
        publication: { kind: "published" },
        queue,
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
        accumulatedFileChanges: changes,
        managedCommands: [],
        heldUpdates: [],
        portForwards: [],
      },
    };
  };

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
      requireCreated();
      if (session === null) throw new Error("the session is not open");
      const now = Date.now();
      // What the host serves: the spec artifact, when there is one, is a
      // records-lane row that the session's own projector reads.
      session.lanes.serve(
        laneTask({
          title: "",
          permissionRole: "editor",
          artifactRecords: input.snapshotArtifact
            ? [
                {
                  ...laneArtifactRecord({
                    id: SNAPSHOT_ARTIFACT_ID,
                    kind: "spec",
                    title: "Project plan",
                    parentId: null,
                    revision: 1,
                  }),
                  layout: "file",
                  createdAt: now,
                  updatedAt: now,
                },
              ]
            : [],
        }),
      );
      if (!holdBot) applyBotRecord();
    },
  };

  const requireFollowUp = (): ChatSendFrame => {
    const [follow = null] = sentFrames;
    if (chatCallbacks === null || follow === null || sentFrames.length !== 1)
      throw new Error("the chat was not asked to send exactly one message");
    return follow;
  };

  window.__newTaskChat = {
    transport: () => chatTransport,
    storedComposerRows: (address) => storedComposerRows(input.userId, address),
    deliverFollowUpQueued: () => {
      const send = requireFollowUp();
      chatCallbacks?.onSnapshot(
        chatSnapshotFrame(
          [...firstMessageRow(), ...answer],
          {
            status: "running",
            items: [
              {
                kind: "prompt",
                queueItemId: `host-queue-${send.messageId}`,
                messageId: send.messageId,
                message: {
                  kind: "user",
                  content: send.content,
                  browserAnnotations: [],
                },
                sender: send.sender,
                settings: send.settings,
                accountContext: send.accountContext,
                sentFromHostId: null,
                delivery: "next_turn",
                status: "pending",
                targetTurnId: null,
                steerRequest: null,
                fallbackReason: null,
                createdAt: Date.now(),
                updatedAt: Date.now(),
              },
            ],
          },
          [],
        ),
      );
    },
    deliverFollowUpStarted: () => {
      const send = requireFollowUp();
      chatCallbacks?.onSnapshot(
        chatSnapshotFrame(
          [
            ...firstMessageRow(),
            ...answer,
            {
              role: "user",
              messageId: send.messageId,
              sender: send.sender,
              message: {
                kind: "user",
                content: send.content,
                browserAnnotations: [],
              },
              timestamp: Date.now(),
              sessionAnchor: null,
            },
          ],
          idleQueue,
          [],
        ),
      );
    },
    deliverBotRecord: () => {
      if (!holdBot)
        throw new Error("the bot's record was not held (&holdBot=1)");
      applyBotRecord();
    },
    storeChatDraft: (text) => {
      useComposerDraftStore
        .getState()
        .replaceDraft(
          requireCreated(),
          { type: "doc", content: plainTextParagraphs(text) },
          null,
        );
    },
    deliverRunningChat: () => {
      if (!chatCallbacks || !firstMessage || !initialTurnStarted)
        throw new Error("expected the first turn");
      openedAt = Date.now();
      chatTransport.push("chat.running");
      chatCallbacks.onConnectionStatus("open", null, null, null);
      const frame = chatSnapshotFrame(firstMessageRow(), idleQueue, []);
      chatCallbacks.onSnapshot({
        ...frame,
        snapshot: {
          ...frame.snapshot,
          runStatus: "running",
          turnInProgress: true,
          sendWouldQueue: true,
          activeTurn: runningTurn("turn-1", firstMessage.messageId, openedAt),
        },
      });
    },
    deliverChatSnapshot: () => {
      if (chatCallbacks === null) throw new Error("the chat has no stream");
      if (openedAt === 0) openedAt = Date.now();
      chatTransport.push("chat.snapshot");
      chatCallbacks.onConnectionStatus("open", null, null, null);
      chatCallbacks.onSnapshot(
        chatSnapshotFrame(firstMessageRow(), idleQueue, []),
      );
    },
    deliverChatReply: (text) => {
      if (chatCallbacks === null) throw new Error("the chat has no stream");
      const first = firstMessageRow();
      if (openedAt === 0 || first.length === 0)
        throw new Error("the chat holds no first message to answer");
      answer = [bubbleReply("new-task-first-reply", text, openedAt + 1)];
      chatCallbacks.onSnapshot(
        chatSnapshotFrame([...first, ...answer], idleQueue, []),
      );
    },
    deliverWorkingChat: (name, exchanges) => {
      if (chatCallbacks === null) throw new Error("the chat has no stream");
      if (openedAt === 0) openedAt = Date.now();
      answer = workingExchanges(name, exchanges, input.userId, openedAt);
      chatCallbacks.onSnapshot(
        chatSnapshotFrame(
          [...firstMessageRow(), ...answer],
          idleQueue,
          CHANGED_FILES,
        ),
      );
      if (!requestsSupported) return;
      const { epicId, chatId } = requireCreated();
      chatCallbacks.onRequestFrame({
        kind: "requestOpened",
        hasBinaryPayload: false,
        epicId,
        chatId,
        request: inputRequest(
          `${name}-question`,
          questionInput("Which computer should run the release?", [
            choiceField("computer", {}),
          ]),
          {},
        ),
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
      answer = [];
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
      if (!openingIntentProtocol || initialMessage === null)
        return { roomInfo: null, task: null, initialTurnStarted };
      const task = {
        epic: {
          light: request.epic,
          permission: null,
          repos: [],
          workspaces: [],
          roomInfo: null,
        },
      };
      return {
        roomInfo: null,
        task,
        initialTurnStarted,
        intent: {
          intentId: "intent-1",
          epicId: request.epic.id,
          chatId: request.chat.chatId,
          messageId: initialMessage.messageId,
          revision: 1,
          step: {
            kind: "delivered" as const,
            chatKind: "bot" as const,
            turnId: "turn-1",
            assistantMessageId: "assistant-1",
            task,
          },
        },
      };
    },
  };
}

type ChatMessages = ChatSnapshotFrame["snapshot"]["chat"]["messages"];

type ChangedFiles = ChatSnapshotFrame["snapshot"]["accumulatedFileChanges"];

const CHANGED_FILES: ChangedFiles = ["version", "changelog"].map((name) => ({
  filePath: `/home/fixture/project/${name}.md`,
  operation: "edit",
  diffSource: "snapshot",
  beforeContent: `${name} before\n`,
  afterContent: `${name} after\nand one line more\n`,
  reason: "snapshot",
  undoable: true,
}));

/** One reply per kind of ending a bubble's time is placed for. */
const REPLY_ENDINGS: ReadonlyArray<(name: string) => string> = [
  (name) => `${name}: the release branch is cut and the checks are running.`,
  (name) =>
    `${name}: three things changed.\n\n- the version\n- the changelog\n- the signing step, which now runs on its own computer`,
  (name) =>
    `${name}: run this first.\n\n\`\`\`sh\ngit fetch --all\ngit switch release\n\`\`\``,
  (name) =>
    `${name}: two ways to go.\n\nThe first keeps the old key until Friday. The second replaces it now, which means every computer signs in again, so it is better done in the evening.`,
  (name) => `${name}: as you wrote.\n\n> Ship it once the checks are green.`,
  (name) =>
    `${name}: the numbers.\n\n| Step | Time |\n| --- | --- |\n| Build | 4 min |\n| Sign | 1 min |`,
];

/** `count` messages of the person's, each with one reply, a minute apart. */
function workingExchanges(
  name: string,
  count: number,
  userId: string,
  from: number,
): ChatMessages {
  return Array.from({ length: count }, (_unused, index): ChatMessages => {
    const at = from + index * 60_000;
    const label = `${name} ${String(index + 1)}`;
    const ending = REPLY_ENDINGS[index % REPLY_ENDINGS.length];
    return [
      {
        role: "user",
        messageId: `${label}-asked`,
        sender: { type: "user", userId },
        message: {
          kind: "user",
          content: {
            type: "doc",
            content: plainTextParagraphs(`${label}: what is left to do?`),
          },
          browserAnnotations: [],
        },
        timestamp: at + 2,
        sessionAnchor: null,
      },
      bubbleReply(`${label}-answered`, ending(label), at + 3),
    ];
  }).flat();
}

function workspaceContext(
  epicId: string,
  userId: string,
  specCount: number,
): EarlyMetaEpic {
  return {
    epicLight: {
      id: epicId,
      title: "Untitled task",
      initialUserPrompt: "",
      ticketCount: 0,
      specCount,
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
