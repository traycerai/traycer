import { useLayoutEffect, type ReactNode } from "react";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import type { EarlyMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { ChatMessages } from "@/components/chat/chat-messages";
import {
  ChatDiffTargetContext,
  type ChatSnapshotDiffOpener,
  type ChatSnapshotHashDiffRequest,
} from "@/components/chat/chat-diff-target";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { useSubagentDrillIn } from "@/components/chat/segments/subagent-open-as-chat";
import { TranscriptQueuePauseReasonSupportContext } from "@/components/chat/use-transcript-queue-pause-reason-support";
import {
  CourierChatScopeContext,
  type CourierChatScope,
} from "@/components/courier/courier-chat-scope";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TileMinimapScope } from "@/components/epic-canvas/tile-minimap/tile-minimap-scope";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { readCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { settingsEnvironmentListKey } from "@/hooks/environment/use-environment-list-query";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useSettingsStore } from "@/stores/settings/settings-store";
import type {
  ArtifactOperationSegment,
  ChatMessage,
  MessageSegment,
  ToolSegment,
} from "@/stores/composer/chat-store";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  mountFixturePage,
  openFixtureSession,
} from "./chat-tree-fixture-session";
import { setInstanceLive } from "./chat-scroll-model-support";
import "@/lib/theme-applier";
import "@/index.css";
import "@/components/layout/shell/mobile-shell-touch-targets.css";
import { createPageQueryClient } from "./page-query-client";

const EPIC_ID = "documents-line-epic";
const CHAT_ID = "documents-line-bot";
const HOST_ID = "test-host";
const VIEW_TAB_ID = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
const INSTANCE_ID = "documents-line-instance";
const CASE = new URLSearchParams(window.location.search).get("case") ?? "scene";
const TODAY_DATE = new Date();
const TODAY = new Date(
  TODAY_DATE.getFullYear(),
  TODAY_DATE.getMonth(),
  TODAY_DATE.getDate(),
  10,
  0,
  0,
).getTime();
const MINUTE = 60_000;

interface DocumentSeed {
  readonly id: string;
  readonly title: string;
  readonly operation: ArtifactOperationSegment["operation"];
}

function sceneDocuments(): ReadonlyArray<DocumentSeed> {
  switch (CASE) {
    case "deleted":
      return [
        { id: "created", title: "Document created", operation: "create" },
        { id: "edited-a", title: "Document edited A", operation: "update" },
        { id: "edited-b", title: "Document edited B", operation: "update" },
        { id: "deleted", title: "Document removed", operation: "delete" },
      ];
    case "one-edited":
      return [{ id: "edited", title: "Document edited", operation: "update" }];
    case "created-and-one-edited":
      return [
        {
          id: "created-a",
          title: "Launch checklist · Review before Friday",
          operation: "create",
        },
        {
          id: "edited-a",
          title: "R1 · Pricing page copy and links",
          operation: "update",
        },
      ];
    case "many-created":
      return [
        {
          id: "created-a",
          title: "Document created alpha",
          operation: "create",
        },
        {
          id: "created-b",
          title: "Document created beta",
          operation: "create",
        },
        {
          id: "created-c",
          title: "Document created gamma",
          operation: "create",
        },
        {
          id: "created-d",
          title: "Document created delta",
          operation: "create",
        },
      ];
    case "deleted-many":
      return [
        {
          id: "deleted-a",
          title: "Document removed alpha",
          operation: "delete",
        },
        {
          id: "deleted-b",
          title: "Document removed beta",
          operation: "delete",
        },
      ];
    case "scene":
    default:
      return [
        {
          id: "db1",
          title: "R1 · Pricing page copy and links",
          operation: "update",
        },
        {
          id: "db4",
          title: "R2 · Changelog layout",
          operation: "update",
        },
        {
          id: "db5",
          title: "R3 · Signup errors and retries",
          operation: "update",
        },
        {
          id: "cloud",
          title: "Launch checklist · Review before Friday",
          operation: "create",
        },
        {
          id: "db3",
          title: "R4 · Docs search ranking",
          operation: "update",
        },
        {
          id: "db5",
          title: "R3 · Signup errors and retries",
          operation: "update",
        },
        {
          id: "db5",
          title: "R3 · Signup errors and retries",
          operation: "update",
        },
      ];
  }
}

const DOCUMENT_SEEDS = sceneDocuments();
const recordedFullDiffRequests: ChatSnapshotHashDiffRequest[] = [];

const DOCUMENT_DIFF_OPENER: ChatSnapshotDiffOpener = {
  segment: () => ({
    onClick: () => undefined,
    onDoubleClick: () => undefined,
    dragData: null,
  }),
  cumulative: () => ({
    onClick: () => undefined,
    onDoubleClick: () => undefined,
    dragData: null,
  }),
  cumulativeBundle: () => ({ onClick: () => undefined, dragData: null }),
  text: () => ({
    onClick: () => undefined,
    onDoubleClick: () => undefined,
    dragData: null,
  }),
  hash: (request) => ({
    onClick: () => {
      window.__documentsLineProbe?.recordFullDiffRequest(request);
    },
    onDoubleClick: () => {
      window.__documentsLineProbe?.recordFullDiffRequest(request);
    },
    dragData: null,
  }),
};

function operation(
  seed: DocumentSeed,
  index: number,
): ArtifactOperationSegment {
  const change = {
    beforeHash: seed.operation === "create" ? null : `before-${String(index)}`,
    afterHash: seed.operation === "delete" ? null : `after-${String(index)}`,
  };
  return {
    id: `operation-${seed.id}-${String(index)}`,
    kind: "artifact_operation",
    operation: seed.operation,
    artifactKind: "ticket",
    artifactId: seed.id,
    title: seed.title,
    change,
    changedAt: TODAY + index * 60_000,
  };
}

function sendBubble(): ToolSegment {
  return {
    id: "records-backup-message",
    kind: "tool",
    toolName: "mcp__traycer_a2a__traycer_send_message",
    inputSummary: null,
    inputDetail: null,
    taskTodoItems: null,
    error: null,
    managedCommand: null,
    agentMessageSend: {
      receiverAgentId: COURIER_PERSON_RECIPIENT,
      message:
        "I went through the release notes and fixed the three pages that still named the old plan. Copies are in `notes/release-review`.",
      responseId: "records-backup-response",
      expectReply: false,
    },
    agentMessageReceipt: null,
    agentMessageDelivery: null,
    botSendReceipt: null,
    status: "completed",
    isStreaming: false,
    endState: null,
    stopped: false,
    progress: null,
    backgroundOutput: null,
    backgroundTask: false,
    imageResults: [],
    artifact: null,
    mcpApp: null,
    feedbackDraft: null,
    startedAt: TODAY,
    durationMs: null,
    parentId: null,
  };
}

function hiddenRead(): ToolSegment {
  return {
    ...sendBubble(),
    id: "hidden-read",
    toolName: "Read",
    agentMessageSend: null,
  };
}

function skillChange(skillId: string, version: string): ToolSegment {
  return {
    ...hiddenRead(),
    id: `skill-${skillId}-${version}`,
    skillChange: {
      operation: "update",
      environmentId: "documents-line-environment",
      skillId,
      version,
      name: skillId,
      waiting: false,
    },
  };
}

/** Changes to three skills, which the chat draws as one line that counts them. */
function skillChanges(): ReadonlyArray<ToolSegment> {
  return ["notes", "drafts", "guide"].map((skillId) =>
    skillChange(skillId, "v2"),
  );
}

/** Three changes to two skills by two workers, which the Detailed view draws as one row. */
function workerSkillChanges(): ReadonlyArray<ToolSegment> {
  const [reword, tidy] = ["Reword steps", "Tidy folders"].map((name) => ({
    chatId: name,
    name,
    deleted: false,
  }));
  return [
    { ...skillChange("notes", "v2"), skillChangeBy: reword },
    { ...skillChange("drafts", "v2"), skillChangeBy: tidy },
    { ...skillChange("notes", "v3"), skillChangeBy: tidy },
  ];
}

/** A turn that only settled what waited on a skill, and the person's next message. */
function undecidedSkillTurns(): ReadonlyArray<ChatMessage> {
  return [
    {
      ...makeMessageAt(2, "assistant", TODAY + 2 * MINUTE),
      completedAt: TODAY + 3 * MINUTE,
      segments: [
        {
          ...skillChange("notes", "v2"),
          toolName: "traycer_reconcile_skill",
        },
      ],
    },
    {
      ...makeMessageAt(3, "user", TODAY + 4 * MINUTE),
      content: "Thanks. Anything else to look at?",
    },
  ];
}

function changes(): ReadonlyArray<MessageSegment> {
  const operations = DOCUMENT_SEEDS.map(operation);
  const bubble = sendBubble();
  if (CASE === "skills") return [...skillChanges(), bubble];
  if (CASE === "worker-skills") return [...workerSkillChanges(), bubble];
  if (CASE !== "scene") return [bubble, ...operations];
  return [
    bubble,
    ...operations.slice(0, 3),
    hiddenRead(),
    ...operations.slice(3),
  ];
}

const MESSAGES: ReadonlyArray<ChatMessage> = [
  {
    ...makeMessageAt(0, "user", TODAY - MINUTE),
    content: "Can you check the release notes and update the open items?",
  },
  {
    ...makeMessageAt(1, "assistant", TODAY),
    completedAt: TODAY + MINUTE,
    segments: [...changes()],
  },
  ...(CASE === "undecided-skill" ? undecidedSkillTurns() : []),
];

function artifact(seed: DocumentSeed): ArtifactProjection {
  return {
    id: seed.id,
    kind: "ticket",
    title: seed.title,
    folderName: seed.id,
    parentId: null,
    artifactRoomId: null,
    createdAt: TODAY,
    updatedAt: TODAY,
    status: 0,
    createdManually: false,
  };
}

const META: EarlyMetaEpic = {
  epicLight: {
    id: EPIC_ID,
    title: "Documents",
    initialUserPrompt: "",
    ticketCount: 0,
    specCount: 0,
    storyCount: 0,
    reviewCount: 0,
    status: "open",
    createdAt: TODAY,
    updatedAt: TODAY,
    createdBy: "viewer",
    version: "1",
  },
  permissionRole: "editor",
  repos: [],
  workspaces: [],
  repoMapping: [],
  workspaceFolders: [],
  unresolvedRepos: [],
};

const SESSION = openFixtureSession({
  epicId: EPIC_ID,
  userId: null,
  context: META,
});
handleHostIds.set(SESSION, HOST_ID);
const liveArtifacts = DOCUMENT_SEEDS.filter(
  (seed) => seed.operation !== "delete",
);
SESSION.store.setState((state) => ({
  artifacts: {
    ...state.artifacts,
    allIds: [...new Set(liveArtifacts.map((seed) => seed.id))],
    byId: Object.fromEntries(
      liveArtifacts.map((seed) => [seed.id, artifact(seed)]),
    ),
  },
  chats: {
    allIds: [CHAT_ID],
    byId: {
      [CHAT_ID]: chatProjection(CHAT_ID, {
        title: "Records bot",
        hostId: HOST_ID,
        userId: null,
        chatKind: "bot",
        parentId: null,
        createdAt: TODAY,
        updatedAt: TODAY,
      }),
    },
  },
}));

useEpicCanvasStore.getState().openBotsPaneTileInTab(VIEW_TAB_ID, {
  id: CHAT_ID,
  instanceId: INSTANCE_ID,
  type: "chat",
  name: "Records bot",
  hostId: HOST_ID,
});

declare global {
  interface Window {
    __documentsLineProbe?: {
      readonly tiles: () => ReadonlyArray<{
        readonly id: string;
        readonly type: string;
      }>;
      readonly fullDiffRequests: () => ReadonlyArray<ChatSnapshotHashDiffRequest>;
      readonly recordFullDiffRequest: (
        request: ChatSnapshotHashDiffRequest,
      ) => void;
    };
  }
}

window.__documentsLineProbe = {
  tiles: () =>
    Object.values(useEpicCanvasStore.getState().canvasByTabId).flatMap(
      (canvas) =>
        canvas === undefined
          ? []
          : Object.values(canvas.tilesByInstanceId).flatMap((tile) =>
              tile === undefined ? [] : [{ id: tile.id, type: tile.type }],
            ),
    ),
  fullDiffRequests: () => recordedFullDiffRequests,
  recordFullDiffRequest: (request) => {
    recordedFullDiffRequests.push(request);
  },
};

useSettingsStore
  .getState()
  .setTheme(
    new URLSearchParams(window.location.search).get("theme") === "light"
      ? "light"
      : "dark",
  );

const queryClient = createPageQueryClient();
// While the person's environments are read, how a skill's wait was settled is
// not known yet. This page's read of them never ends.
if (CASE === "undecided-skill")
  void queryClient.prefetchQuery({
    queryKey: settingsEnvironmentListKey(readCloudChatViewerId(), []),
    queryFn: () => new Promise<never>(() => {}),
  });
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "documents-line",
  extra: {},
});

const SCOPE: CourierChatScope = {
  taskId: EPIC_ID,
  chatId: CHAT_ID,
  hostId: HOST_ID,
  botChatId: CHAT_ID,
  botName: "Records bot",
  botTitle: "Records bot",
  canCreateThread: false,
};

function Transcript(): ReactNode {
  const subagentDrillIn = useSubagentDrillIn(true);
  useLayoutEffect(() => {
    setInstanceLive(INSTANCE_ID, true);
  }, []);
  return (
    <ChatDiffTargetContext value={DOCUMENT_DIFF_OPENER}>
      <CourierSkinContext value={CASE !== "worker-skills"}>
        <CourierChatScopeContext value={SCOPE}>
          <TranscriptQueuePauseReasonSupportContext value={false}>
            <div
              className="flex min-h-0 flex-1 flex-col"
              data-chat-keyboard-scroll-scope=""
              data-active="true"
            >
              <TileMinimapScope tileInstanceId={INSTANCE_ID}>
                <ChatMessages
                  taskTitle="Records bot"
                  taskId={CHAT_ID}
                  epicId={EPIC_ID}
                  hostId={null}
                  payerHostId={null}
                  messages={MESSAGES}
                  transcriptWindow={null}
                  onVisibleOrdinalRangeChange={() => undefined}
                  onFindReadOrdinalChange={() => undefined}
                  baselineEpoch={0}
                  hydrationSequence={0}
                  coldRewrittenMessageIds={new Set()}
                  backgroundItems={undefined}
                  getMessageActions={() => null}
                  nextStepActions={null}
                  instanceId={INSTANCE_ID}
                  visible
                  systemOverlayActive={false}
                  scrollRequest={null}
                  onScrollRequestSettled={null}
                  onReaderMoved={null}
                  layoutHandleRef={null}
                  composerOverlayHeight={0}
                  subagentDrillIn={subagentDrillIn}
                />
              </TileMinimapScope>
            </div>
          </TranscriptQueuePauseReasonSupportContext>
        </CourierChatScopeContext>
      </CourierSkinContext>
    </ChatDiffTargetContext>
  );
}

export function CourierDocumentsLineFixture(): ReactNode {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <EpicSessionContext value={SESSION}>
        <EpicViewTabContext value={VIEW_TAB_ID}>
          <TabHostContext value={HOST_ID}>
            <main className="flex h-safe-dvh w-full flex-col bg-canvas text-canvas-foreground">
              <Transcript />
            </main>
          </TabHostContext>
        </EpicViewTabContext>
      </EpicSessionContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <CourierDocumentsLineFixture />);
