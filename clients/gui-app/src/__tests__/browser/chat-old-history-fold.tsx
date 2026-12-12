import { useLayoutEffect, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { QueryClient } from "@tanstack/react-query";
import * as Y from "yjs";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import type { ChatOldHistory } from "@traycer/protocol/host/epic/chat-records";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { assistantRowId } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import { ChatMessages } from "@/components/chat/chat-messages";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { useSubagentDrillIn } from "@/components/chat/segments/subagent-open-as-chat";
import {
  CourierOldHistoryContext,
  CourierSkinContext,
} from "@/components/courier/courier-skin-context";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TileMinimapScope } from "@/components/epic-canvas/tile-minimap/tile-minimap-scope";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import type { ChatMessage, ToolSegment } from "@/stores/composer/chat-store";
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

/**
 * AN OLD CHAT'S FOLD, in real Chrome.
 *
 * The real `ChatMessages` list, under the bubble view's skin, over a transcript
 * of a bot made before bots in tasks: forty old exchanges, then her first
 * message since and a bubble reply, then, as the page asks (`?after=`), further exchanges after it. `window.__foldProbe.setOldHistory` is what
 * the chat's host records: `unfolded` while nothing has been sent since,
 * `folded` once her message was accepted. The list, its fold and its rows are
 * the product's own; `browser-tests/chat-old-history-fold.spec.ts` drives it.
 */

interface FoldProbe {
  readonly ready: true;
  readonly setOldHistory: (state: "unfolded" | "folded") => void;
  /**
   * Closes the chat and opens it again, recorded as `state` the second time:
   * the list unmounts, which saves the reading position, and mounts anew
   * under the same tab, which reads it.
   */
  readonly reopen: (state: "unfolded" | "folded") => void;
  /**
   * Shows or hides the pane the chat lives in, as a kept-alive tab is: the
   * pane context, the list's `visible` and `display: none` change together.
   */
  readonly setPaneVisible: (visible: boolean) => void;
}

declare global {
  interface Window {
    __foldProbe?: FoldProbe;
  }
}

const EPIC_ID = "old-history-fold-epic";
const CHAT_ID = "old-history-fold-chat";
const HOST_ID = "old-history-fold-host";
const VIEW_TAB_ID = "old-history-fold-tab";
const INSTANCE_ID = "old-history-fold-instance";
const OLD_EXCHANGES = 40;
/**
 * Exchanges after her first message, each a question with a bubble reply:
 * none by default, `?after=14` for a chat the person has gone on with.
 */
const NEW_EXCHANGES = Number(
  new URLSearchParams(window.location.search).get("after") ?? "0",
);
const CUT_AT = 1_000_000;
/** Her first message since the update: the row the fold stops before. */
const HER_MESSAGE_ID = `message-${String(OLD_EXCHANGES * 2)}`;

function bubbleSend(id: string, message: string): ToolSegment {
  return {
    id,
    kind: "tool",
    toolName: "mcp__traycer_a2a__traycer_send_message",
    inputSummary: null,
    inputDetail: null,
    taskTodoItems: null,
    error: null,
    agentMessageSend: {
      receiverAgentId: COURIER_PERSON_RECIPIENT,
      message,
      responseId: `${id}-response`,
      expectReply: false,
    },
    managedCommand: null,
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
    startedAt: 1,
    durationMs: null,
    parentId: null,
  };
}

/**
 * An agent row as the transcript projection names it (`assistant:<turn>`), so
 * the fold counts each as a reply turn.
 */
function assistantAt(index: number, createdAt: number): ChatMessage {
  return {
    ...makeMessageAt(index, "assistant", createdAt),
    id: assistantRowId(`turn-${String(index)}`),
  };
}

function transcript(): ChatMessage[] {
  const rows: ChatMessage[] = [];
  for (let exchange = 0; exchange < OLD_EXCHANGES; exchange += 1) {
    const at = 100 + exchange * 10;
    rows.push({
      ...makeMessageAt(exchange * 2, "user", at),
      content: `Old question ${String(exchange)}`,
    });
    rows.push({
      ...assistantAt(exchange * 2 + 1, at + 1),
      completedAt: at + 2,
      segments: [
        {
          id: `prose-${String(exchange)}`,
          kind: "text",
          markdown: `Old answer ${String(exchange)}, written before bots in tasks, in the classic view.`,
          isStreaming: false,
        },
        // The last old answer also holds a message to the person, which the
        // classic Detailed view draws as plain text, not as a card.
        ...(exchange === OLD_EXCHANGES - 1
          ? [
              bubbleSend(
                "old-message-to-person",
                "Old message to you, sent before bots in tasks.",
              ),
            ]
          : []),
      ],
    });
  }
  rows.push({
    ...makeMessageAt(OLD_EXCHANGES * 2, "user", CUT_AT),
    content: "Her first message since the update",
  });
  rows.push({
    ...assistantAt(OLD_EXCHANGES * 2 + 1, CUT_AT + 100),
    completedAt: CUT_AT + 200,
    segments: [bubbleSend("reply", "The new bubble reply")],
  });
  for (let exchange = 1; exchange <= NEW_EXCHANGES; exchange += 1) {
    const index = OLD_EXCHANGES * 2 + exchange * 2;
    const at = CUT_AT + exchange * 1_000;
    rows.push({
      ...makeMessageAt(index, "user", at),
      content: `New question ${String(exchange)}`,
    });
    rows.push({
      ...assistantAt(index + 1, at + 100),
      completedAt: at + 200,
      segments: [
        bubbleSend(
          `reply-${String(exchange)}`,
          `New reply ${String(exchange)}`,
        ),
      ],
    });
  }
  return rows;
}

const MESSAGES = transcript();

function oldHistoryOf(state: "unfolded" | "folded"): ChatOldHistory {
  return state === "unfolded"
    ? { version: 1, state: "unfolded" }
    : { version: 1, state: "folded", messageId: HER_MESSAGE_ID, at: CUT_AT };
}

function encodeBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function makeMeta(): SnapshotMetaEpic {
  return {
    schemaVersion: "1.0",
    epicLight: {
      id: EPIC_ID,
      title: "Task",
      initialUserPrompt: "",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "open",
      createdAt: 0,
      updatedAt: 0,
      createdBy: "u",
      version: "1",
    },
    permissionRole: "editor",
    repos: [],
    workspaces: [],
    repoMapping: [],
    workspaceFolders: [],
    unresolvedRepos: [],
    hostStateVectorBase64: encodeBase64(Y.encodeStateVector(new Y.Doc())),
  };
}

const SESSION = openFixtureSession({
  epicId: EPIC_ID,
  userId: null,
  meta: makeMeta(),
  seedDoc: Y.encodeStateAsUpdate(new Y.Doc()),
});
handleHostIds.set(SESSION, HOST_ID);

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "chat-old-history-fold",
  extra: {},
});

function Transcript(): ReactNode {
  const [state, setState] = useState<"unfolded" | "folded">("unfolded");
  const [closed, setClosed] = useState(false);
  const [paneVisible, setPaneVisible] = useState(true);
  const subagentDrillIn = useSubagentDrillIn(true);
  useLayoutEffect(() => {
    setInstanceLive(INSTANCE_ID, true);
    window.__foldProbe = {
      ready: true,
      setOldHistory: setState,
      setPaneVisible,
      reopen: (next) => {
        flushSync(() => {
          setClosed(true);
        });
        flushSync(() => {
          setState(next);
          setClosed(false);
        });
      },
    };
    return () => {
      window.__foldProbe = undefined;
    };
  }, []);
  return (
    <CourierSkinContext value>
      <CourierOldHistoryContext value={oldHistoryOf(state)}>
        <div
          className="flex min-h-0 flex-1 flex-col"
          style={paneVisible ? undefined : { display: "none" }}
          data-chat-keyboard-scroll-scope=""
          data-active="true"
        >
          <PaneVisibilityContext value={paneVisible}>
            {closed ? null : (
              <TileMinimapScope tileInstanceId={INSTANCE_ID}>
                <ChatMessages
                  taskTitle="An old bot"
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
                  visible={paneVisible}
                  systemOverlayActive={false}
                  scrollRequest={null}
                  onScrollRequestSettled={null}
                  onReaderMoved={null}
                  layoutHandleRef={null}
                  composerOverlayHeight={0}
                  subagentDrillIn={subagentDrillIn}
                />
              </TileMinimapScope>
            )}
          </PaneVisibilityContext>
        </div>
      </CourierOldHistoryContext>
    </CourierSkinContext>
  );
}

export function ChatOldHistoryFoldFixture(): ReactNode {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <EpicSessionContext value={SESSION}>
        <EpicViewTabContext value={VIEW_TAB_ID}>
          <TabHostContext value={HOST_ID}>
            <div className="flex h-dvh w-full flex-col bg-canvas text-canvas-foreground">
              <Transcript />
            </div>
          </TabHostContext>
        </EpicViewTabContext>
      </EpicSessionContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <ChatOldHistoryFoldFixture />);
