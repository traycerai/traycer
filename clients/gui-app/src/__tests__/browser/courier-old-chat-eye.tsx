import { useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { LazyMotion, domAnimation } from "motion/react";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  guiAgentModelOptionSchema,
  guiHarnessOptionSchema,
} from "@traycer/protocol/host/agent/gui/unary-schemas";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { MobileHeaderChatContext } from "@/components/epic-canvas/mobile/mobile-header-chat-context";
import { DetailedViewMenuItem } from "@/components/epic-canvas/canvas/tab-strip";
import {
  DropdownMenu,
  DropdownMenuContent,
} from "@/components/ui/dropdown-menu";
import { ChatTile } from "@/components/epic-canvas/renderers/chat-tile";
import { TileFindScope } from "@/components/epic-canvas/tile-find/tile-find-scope";
import { SampleSceneProvider } from "@/components/sample-workspace/sample-scene-provider";
import { Toaster } from "@/components/ui/sonner";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  useHostBinding,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { __setChatStreamClientFactoryForTests } from "@/lib/registries/chat-session-registry";
import {
  EpicSessionContext,
  getOpenEpicRegistry,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { hostQueryKeys } from "@/lib/query-keys";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { ThemeProvider } from "@/providers/theme-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import { messageSchema } from "@traycer/protocol/persistence/epic/messages";
import type { Chat } from "@traycer/protocol/persistence/epic/schemas";
import type {
  ChatHistoryFact,
  ChatOldHistory,
} from "@traycer/protocol/host/epic/chat-records";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { useLayoutEditorStore } from "@/stores/layout/layout-editor-store";
import { useLayoutStore } from "@/stores/layout/layout-store";
import { useTileFindStore } from "@/stores/tile-find";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import "@/lib/theme-applier";
import "@/index.css";
import { BRANCH_COMPUTER_METHODS } from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { createPageQueryClient } from "./page-query-client";

/**
 * AN OLD BOT CHAT'S TILE, in real Chrome.
 *
 * The real `ChatTile` over the real chat session store and a real task store;
 * only the stream and the host's RPCs are fakes. The chat is the viewer's own
 * bot, made long ago, holding a few classic exchanges (or a fresh `new` bot).
 * `?history=new|unfolded|folded|none` is what its host states about its
 * history (`oldHistory`; none = absent/pending), `unfolded` by default.
 *
 * `?thread=1` makes the tile a thread of that bot, and `?theme=dark` the dark
 * theme.
 *
 * `window.__eyeProbe` is the driver: `hostRecordsSend` is the host after her
 * first message since the migration (the chat folds and the message and a reply
 * join the transcript); `chooseView` is a stored view choice on this device.
 * `browser-tests/courier-old-chat-eye.spec.ts` drives it.
 */

interface EyeProbe {
  readonly ready: boolean;
  readonly hostRecordsSend: (text: string) => void;
  readonly chooseView: (detailed: boolean) => void;
  readonly beginLayoutSession: () => void;
  readonly endLayoutSession: () => void;
  readonly setTileHidden: (hidden: boolean) => void;
  readonly openFind: () => void;
  readonly closeFind: () => void;
  readonly setMinimapSide: (side: "left" | "right") => void;
  readonly insertLineAbove: () => void;
}

declare global {
  interface Window {
    __eyeProbe?: EyeProbe;
  }
}

const EPIC_ID = "epic-old-chat-eye";
const BOT_ID = "chat-old-chat-eye";
const OWNER_ID = "owner-old-chat-eye";
const HOST_ID = "host-old-chat-eye";

type HistoryParam = "new" | "unfolded" | "folded" | "none";
const HISTORY_PARAM = new URLSearchParams(window.location.search).get(
  "history",
);
const HISTORY: HistoryParam =
  HISTORY_PARAM === "new" ||
  HISTORY_PARAM === "folded" ||
  HISTORY_PARAM === "none"
    ? HISTORY_PARAM
    : "unfolded";

const PARAMS = new URLSearchParams(window.location.search);
/** `?thread=1`: the tile is a thread of the bot, a second chat the task lists. */
const THREAD = PARAMS.get("thread") === "1";
const CHAT_ID = THREAD ? "chat-old-chat-eye-thread" : BOT_ID;
/** `?empty`: the chat's host lists no message yet, as for a new bot. */
const EMPTY = PARAMS.has("empty");
/** `?header=bot`: this tile is the one the phone's header is drawn for. */
const HEADER_CHAT = PARAMS.get("header") === "bot" ? CHAT_ID : null;
/** `?menu`: the phone drawer's Detailed view row, drawn open beside the tile. */
const MENU = PARAMS.has("menu");
/** `?host=`: display name for the local host in the footer's host picker. */
const HOST_NAME = PARAMS.get("host") ?? "This computer";
/** `?w=`: fixes the tile's container width in px (e.g. a narrow pane). */
const TILE_WIDTH = PARAMS.get("w") === null ? null : Number(PARAMS.get("w"));
/** `?folders=0`: no attached folders, so the footer shows Add folder. */
const NO_FOLDERS = PARAMS.get("folders") === "0";
/** `?sampleScene=1`: wraps the tile in the real `SampleSceneProvider`. */
const SAMPLE_SCENE = PARAMS.get("sampleScene") === "1";
/** `?find=1`: wraps the tile in the real `TileFindScope` for its instance. */
const FIND = PARAMS.get("find") === "1";
/** `?long=1`: repeats exchanges so both views scroll. */
const LONG = PARAMS.get("long") === "1";
/** `?subagent=1`: includes a subagent card that can be opened as a chat. */
const SUBAGENT = PARAMS.get("subagent") === "1";
/**
 * `?unsent=1`: the bot's one reply is text it did not send to the person.
 * `?unsent=tools`: that text is one line, with a pane of tool calls after it.
 */
const UNSENT_PARAM = PARAMS.get("unsent");
const UNSENT = UNSENT_PARAM === "1" || UNSENT_PARAM === "tools";
const SUBAGENT_BLOCK_ID = "subagent-block-1";
const TILE_INSTANCE_ID = "inst-old-chat-eye";

/** When the new message was accepted: after every old exchange. */
const NEW_AT = Date.UTC(2026, 11, 12, 9, 0);
const NEW_MESSAGE_ID = "message-new";

function oldHistoryValueFor(state: HistoryParam): ChatOldHistory | null {
  if (state === "none") return null;
  if (state === "new") return { version: 1, state: "new" };
  if (state === "unfolded") return { version: 1, state: "unfolded" };
  return {
    version: 1,
    state: "folded",
    messageId: NEW_MESSAGE_ID,
    at: NEW_AT,
  };
}

function oldHistoryFor(
  state: HistoryParam,
): { oldHistory: ChatOldHistory } | Record<string, never> {
  const oldHistory = oldHistoryValueFor(state);
  return oldHistory === null ? {} : { oldHistory };
}

function liveHistoryFactFor(state: HistoryParam): ChatHistoryFact {
  return oldHistoryValueFor(state) ?? { version: 1, state: "pending" };
}

function userMessage(
  messageId: string,
  text: string,
  timestamp: number,
): Chat["messages"][number] {
  return {
    role: "user",
    messageId,
    sender: { type: "user", userId: OWNER_ID },
    message: {
      kind: "user",
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text }] }],
      },
      browserAnnotations: [],
    },
    timestamp,
    sessionAnchor: null,
  };
}

function assistantMessage(
  messageId: string,
  text: string,
  timestamp: number,
): Chat["messages"][number] {
  return {
    role: "assistant",
    messageId,
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "claude",
      displayName: "Claude",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [
      {
        type: "text",
        blockId: `${messageId}-text`,
        status: "completed",
        timestamp,
        text,
        providerNotice: null,
      },
    ],
    startedAt: timestamp,
    timestamp,
    turnId: `${messageId}-turn`,
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

/** A reply sent to the person: what the bots view draws as a bubble. */
function bubbleReply(
  messageId: string,
  text: string,
  timestamp: number,
): Chat["messages"][number] {
  const base = assistantMessage(messageId, "", timestamp);
  // Parsed, so the host's tool block is filled in the way the wire fills it.
  return messageSchema.parse({
    ...base,
    blocks: [
      {
        type: "tool_call",
        blockId: `${messageId}-send`,
        status: "completed",
        timestamp,
        toolName: "mcp__traycer_a2a__traycer_send_message",
        agentMessageSend: {
          receiverAgentId: COURIER_PERSON_RECIPIENT,
          message: text,
          responseId: null,
          expectReply: false,
        },
        agentMessageReceipt: null,
        error: null,
      },
    ],
  });
}

const OLD_EXCHANGES: ReadonlyArray<readonly [string, string]> = [
  [
    "How do I rename a branch?",
    "Run `git branch -m old-name new-name`. If it is already pushed, push the new name and delete the old one on the remote.",
  ],
  [
    "And undo my last commit but keep the changes?",
    "Use `git reset --soft HEAD~1`. The changes stay staged, ready to commit again.",
  ],
  [
    "Thanks. Summarise what we did.",
    "We renamed a branch and learned how to undo the last commit while keeping its changes.",
  ],
];

function oldMessages(): Chat["messages"] {
  const repeats = LONG ? 6 : 1;
  const result: Chat["messages"] = [];
  for (let cycle = 0; cycle < repeats; cycle += 1) {
    for (const [offset, [question, answer]] of OLD_EXCHANGES.entries()) {
      const index = cycle * OLD_EXCHANGES.length + offset;
      result.push(
        userMessage(
          `message-old-user-${String(index)}`,
          question,
          100 + index * 10,
        ),
        assistantMessage(
          `message-old-assistant-${String(index)}`,
          answer,
          101 + index * 10,
        ),
      );
    }
  }
  return result;
}

function sendRows(text: string): Chat["messages"] {
  return [
    userMessage(NEW_MESSAGE_ID, text, NEW_AT),
    bubbleReply("message-new-reply", `Noted: ${text}`, NEW_AT + 1),
  ];
}

function extraFoldedRows(): Chat["messages"] {
  if (!LONG) return [];
  const result: Chat["messages"] = [];
  for (let i = 1; i <= 8; i += 1) {
    const at = NEW_AT + i * 10;
    result.push(
      userMessage(
        `message-new-extra-${String(i)}`,
        `Follow-up step ${String(i)}: verify the tag and branch list.`,
        at,
      ),
      bubbleReply(
        `message-new-extra-reply-${String(i)}`,
        `Checked step ${String(i)}: branch and tag are both in place.`,
        at + 1,
      ),
    );
  }
  return result;
}

function subagentMessage(): Chat["messages"][number] {
  return messageSchema.parse({
    role: "assistant",
    messageId: "message-subagent",
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "claude",
      displayName: "Claude",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [
      {
        type: "subagent",
        blockId: SUBAGENT_BLOCK_ID,
        agentType: null,
        name: "Mendel",
        task: "Check the branch history.",
        progressUpdates: [],
        result: null,
        status: "completed",
        timestamp: NEW_AT + 2,
        startedAt: NEW_AT + 2,
        spawnToolCallId: null,
        stopped: false,
        workflowMeta: null,
      },
      {
        type: "text",
        blockId: "subagent-child-text",
        parentBlockId: SUBAGENT_BLOCK_ID,
        text: "Branch history checked.",
        status: "completed",
        timestamp: NEW_AT + 3,
        providerNotice: null,
      },
    ],
    startedAt: NEW_AT + 2,
    timestamp: NEW_AT + 3,
    turnId: "message-subagent-turn",
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  });
}

let currentHistory: HistoryParam = HISTORY;
let currentHistoryRevision = 1;

function unsentRows(): Chat["messages"] {
  const lines = Array.from(
    { length: 40 },
    (_, index) => `Line ${String(index + 1)} of the report.`,
  );
  return [
    userMessage(
      NEW_MESSAGE_ID,
      // Tall enough to read off its end in a short pane.
      Array.from(
        { length: 30 },
        (_, index) => `Point ${String(index + 1)} to check in the retry file.`,
      ).join(" "),
      NEW_AT,
    ),
    UNSENT_PARAM === "tools"
      ? replyThenTools("message-unsent", NEW_AT + 1)
      : assistantMessage("message-unsent", lines.join("\n\n"), NEW_AT + 1),
  ];
}

/** A one-line reply, and after it more tool activity than a short pane holds. */
function replyThenTools(
  messageId: string,
  timestamp: number,
): Chat["messages"][number] {
  const base = assistantMessage(messageId, "The answer is 42.", timestamp);
  return messageSchema.parse({
    ...base,
    blocks: [
      ...(base.role === "assistant" ? base.blocks : []),
      // Subagent cards, which stay drawn: a run of tool calls folds into a row.
      ...Array.from({ length: 12 }, (_, index) => ({
        type: "subagent",
        blockId: `${messageId}-agent-${String(index)}`,
        agentType: null,
        name: `Helper ${String(index + 1)}`,
        task: "Check the branch history.",
        progressUpdates: [],
        result: null,
        status: "completed",
        timestamp,
        startedAt: timestamp,
        spawnToolCallId: null,
        stopped: false,
        workflowMeta: null,
      })),
    ],
  });
}

function firstTranscript(): Chat["messages"] {
  if (EMPTY) return [];
  if (UNSENT) return unsentRows();
  return [
    ...(HISTORY === "new" ? [] : oldMessages()),
    ...(HISTORY === "folded" || HISTORY === "new"
      ? [...sendRows("Now add a tag to it"), ...extraFoldedRows()]
      : []),
    ...(SUBAGENT ? [subagentMessage()] : []),
  ];
}

let transcript: Chat["messages"] = firstTranscript();

let liveCallbacks: ChatStreamCallbacks | null = null;

function sendSnapshot(callbacks: ChatStreamCallbacks): void {
  callbacks.onConnectionStatus("open", null, null, null);
  callbacks.onSnapshot({
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    snapshot: {
      pendingRequests: [],
      chat: {
        id: CHAT_ID,
        parentId: null,
        userId: OWNER_ID,
        hostId: HOST_ID,
        title: "An old bot",
        createdAt: 1,
        updatedAt: 1,
        isTitleEditedByUser: false,
        settings: {
          ultracode: false,
          harnessId: "claude",
          model: "claude-sonnet-4-5",
          permissionMode: "supervised",
          reasoningEffort: null,
          serviceTier: null,
          agentMode: "regular",
          profileId: null,
        },
        activeSessionChain: null,
        claudePendingWakes: [],
        messages: transcript,
        events: [],
        archivedAt: null,
        pinnedUserProviderHandle: null,
      },
      access: { role: "owner", ownerUserId: OWNER_ID, canAct: true },
      chatRole: { kind: THREAD ? "thread" : "bot" },
      accessVerdict: { kind: "allowed" },
      publication: { kind: "published" },
      history: {
        value: liveHistoryFactFor(currentHistory),
        revision: currentHistoryRevision,
      },
      queue: { status: "idle", items: [] },
      runStatus: "idle",
      turnInProgress: false,
      sendWouldQueue: false,
      activeTurn: null,
      pendingApprovals: [],
      pendingInterviews: [],
      worktreeBinding: {
        entries: NO_FOLDERS
          ? []
          : [
              {
                workspacePath: "/fixture/project",
                mode: "local",
                worktreePath: null,
                repoIdentifier: null,
                branch: "main",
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
}

useAuthStore.setState({
  status: "signed-in",
  profile: {
    userId: OWNER_ID,
    userName: "Owner",
    email: "owner@example.com",
  },
  contextMetadata: { userId: OWNER_ID, username: "Owner" },
});

__setChatStreamClientFactoryForTests((_epicId, _chatId, callbacks) => {
  liveCallbacks = callbacks;
  setTimeout(() => sendSnapshot(callbacks), 0);
  return {
    sendAction: () => undefined,
    sameTurnSteeringProtocolSupported: () => true,
    queuedWorktreeIntentProtocolSupported: () => true,
    accessPublicationProtocolSupported: () => true,
    historyFactProtocolSupported: () => true,
    draftBlobBridgeSupported: () => false,
    requestTranscriptRange: () => undefined,
    requestResnapshot: () => undefined,
    heldRecordsLine: () => null,
    close: () => undefined,
  };
});

const SESSION = openStoreForTest({
  epicId: EPIC_ID,
  userId: OWNER_ID,
  factories: silentLaneFactories(),
  writeCommand: null,
});
handleHostIds.set(SESSION, HOST_ID);
getOpenEpicRegistry().acquire(EPIC_ID, () => SESSION);

const BOT_KIND = { chatKind: "bot" } as const;

// The chat as the task lists it: the viewer's own bot.
function chatRecord(
  chatId: string,
  title: string,
  revision: number,
  extra: { readonly threadOf?: string; readonly oldHistory?: ChatOldHistory },
) {
  return {
    chatId,
    ownerUserId: OWNER_ID,
    originHostId: HOST_ID,
    title,
    isTitleEditedByUser: false,
    parentChatId: null,
    createdAt: 1,
    updatedAt: 1,
    archived: false,
    archivedAt: null,
    runSettingsSummary: null,
    revision,
    visibility: "private" as const,
    origin: "own" as const,
    docResident: false,
    head: null,
    evicted: false,
    pendingMove: false,
    ownerEpoch: 0,
    ...extra,
  };
}

function listChat(state: HistoryParam, revision: number): void {
  const history = oldHistoryFor(state);
  const records = THREAD
    ? [
        {
          ...chatRecord(BOT_ID, "An old bot", revision, {
            oldHistory: { version: 1, state: "new" },
          }),
          ...BOT_KIND,
        },
        {
          ...chatRecord(CHAT_ID, "A thread", revision, {
            threadOf: BOT_ID,
            ...history,
          }),
          chatKind: "thread" as const,
        },
      ]
    : [
        {
          ...chatRecord(CHAT_ID, "An old bot", revision, history),
          ...BOT_KIND,
        },
      ];
  SESSION.store.getState().applyChatRecords(records, null);
}
listChat(HISTORY, 1);

if (PARAMS.get("theme") === "dark")
  useSettingsStore.getState().setTheme("dark");

recordNegotiatedHostMethods(HOST_ID, BRANCH_COMPUTER_METHODS);
useDesktopDialogStore.setState({ reportIssueAvailable: true });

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

const queryClient = createPageQueryClient();

// The mock host never reports ready, so the composer's catalog reads stay
// disabled; seed the rows they would fetch, for a model to send with.
queryClient.setQueryData(
  hostQueryKeys.method(HOST_ID, "agent.gui.listHarnesses", {}),
  { harnesses: [HARNESS] },
);
queryClient.setQueryData(
  hostQueryKeys.method(HOST_ID, "providers.list", { native: null }),
  { providers: [], native: null },
);
queryClient.setQueryData(
  hostQueryKeys.method(HOST_ID, "agent.gui.listModels", {
    harnessId: "claude",
    workingDirectory: null,
  }),
  { harnessId: "claude", models: [MODEL] },
);

const runnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: {
    hostId: HOST_ID,
    websocketUrl: "ws://127.0.0.1:9/rpc",
    version: "0.0.0-fixture",
    pid: 1,
    systemHostName: "fixture",
    displayName: HOST_NAME,
    availability: "available",
  },
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: true,
  traycerCli: undefined,
});
let requestCounter = 0;
const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => `chat-old-chat-eye-${String(++requestCounter)}`,
    handlers: {},
  });

/** Holds the page back until the host client can send a request. */
export function RequestContext(props: {
  readonly children: ReactNode;
}): ReactNode {
  const binding = useHostBinding();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (ready || binding === null) return;
    const unsubscribe = binding.hostClient.onChange(() => setReady(true));
    binding.hostClient.setRequestContext(
      createRendererContextFixture({ bearerToken: "fixture" }),
    );
    return unsubscribe;
  }, [binding, ready]);
  return ready ? props.children : null;
}

let setTileHiddenState: ((hidden: boolean) => void) | null = null;

function RetainedTileShell(props: { readonly children: ReactNode }): ReactNode {
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    setTileHiddenState = setHidden;
    return () => {
      setTileHiddenState = null;
    };
  }, []);
  const content = (
    <div
      className="flex h-safe-dvh w-full flex-col bg-canvas text-foreground"
      style={{
        ...(TILE_WIDTH === null ? {} : { width: `${String(TILE_WIDTH)}px` }),
        ...(hidden ? { display: "none" } : {}),
      }}
    >
      {props.children}
    </div>
  );
  return SAMPLE_SCENE ? (
    <SampleSceneProvider>{content}</SampleSceneProvider>
  ) : (
    content
  );
}

const chatTileElement = (
  <ChatTile
    node={{
      id: CHAT_ID,
      instanceId: TILE_INSTANCE_ID,
      type: "chat",
      name: THREAD ? "A thread" : "An old bot",
      hostId: HOST_ID,
    }}
    viewTabId="tab-old-chat-eye"
    tileId="pane-old-chat-eye"
    isActive
  />
);

const container = document.querySelector("#root");
if (container === null) throw new Error("probe root missing");
const rootRoute = createRootRoute({
  component: () => (
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <HostRuntimeProvider
          registry={hostRpcRegistry}
          messengerFactory={messengerFactory}
          invalidator={null}
          requestId={null}
          remoteFetcher={() => Promise.resolve({ kind: "hosts", entries: [] })}
          fallback={<div data-fixture-runtime-fallback />}
        >
          <ThemeProvider>
            <RequestContext>
              <LazyMotion features={domAnimation}>
                <TooltipProvider>
                  <EpicSessionContext value={SESSION}>
                    <TabHostProvider hostId={HOST_ID}>
                      <RetainedTileShell>
                        <MobileHeaderChatContext value={HEADER_CHAT}>
                          {FIND ? (
                            <TileFindScope
                              node={{
                                id: CHAT_ID,
                                instanceId: TILE_INSTANCE_ID,
                                type: "chat",
                              }}
                              viewTabId="tab-old-chat-eye"
                              tileId="pane-old-chat-eye"
                              epicId={EPIC_ID}
                              isActive
                            >
                              {chatTileElement}
                            </TileFindScope>
                          ) : (
                            chatTileElement
                          )}
                        </MobileHeaderChatContext>
                        {MENU ? (
                          <DropdownMenu open>
                            <DropdownMenuContent>
                              <DetailedViewMenuItem
                                chat={{
                                  chatId: CHAT_ID,
                                  hostId: HOST_ID,
                                  instanceId: TILE_INSTANCE_ID,
                                }}
                                onSwitched={() => undefined}
                              />
                            </DropdownMenuContent>
                          </DropdownMenu>
                        ) : null}
                      </RetainedTileShell>
                      <Toaster />
                    </TabHostProvider>
                  </EpicSessionContext>
                </TooltipProvider>
              </LazyMotion>
            </RequestContext>
          </ThemeProvider>
        </HostRuntimeProvider>
      </RunnerHostProvider>
    </QueryClientProvider>
  ),
});
const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: () => null,
});
const router = createRouter({
  routeTree: rootRoute.addChildren([indexRoute]),
  history: createMemoryHistory({ initialEntries: ["/"] }),
});
createRoot(container).render(<RouterProvider router={router} />);

window.__eyeProbe = {
  ready: true,
  hostRecordsSend: (text) => {
    transcript = [...transcript, ...sendRows(text)];
    if (currentHistory === "unfolded") currentHistory = "folded";
    currentHistoryRevision += 1;
    listChat(currentHistory, currentHistoryRevision);
    if (liveCallbacks !== null) sendSnapshot(liveCallbacks);
  },
  chooseView: (detailed) => {
    setCourierDetailedView(CHAT_ID, detailed);
  },
  beginLayoutSession: () => {
    useLayoutEditorStore.getState().beginSession({
      entry: "pointer",
      source: "direct_ui",
      startedAt: 0,
      origin: { kind: "tab" },
    });
  },
  endLayoutSession: () => {
    useLayoutEditorStore.getState().endSession();
  },
  setTileHidden: (hidden) => {
    setTileHiddenState?.(hidden);
  },
  openFind: () => {
    useTileFindStore.getState().openForTile(TILE_INSTANCE_ID);
  },
  closeFind: () => {
    useTileFindStore.getState().close(TILE_INSTANCE_ID);
  },
  setMinimapSide: (side) => {
    const layout = useLayoutStore.getState();
    layout.setArrangement({ ...layout.arrangement, minimapSide: side });
  },
  insertLineAbove: () => {
    const transcript = document.querySelector("[data-chat-transcript]");
    const parent = transcript?.parentElement;
    if (
      !(transcript instanceof HTMLElement) ||
      !(parent instanceof HTMLElement)
    ) {
      throw new Error("missing transcript container");
    }
    const line = document.createElement("div");
    line.dataset.testid = "line-above-transcript";
    line.style.height = "40px";
    line.style.flexShrink = "0";
    parent.insertBefore(line, transcript);
  },
};
