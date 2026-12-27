import type { OutsideActivityTileRef } from "@/stores/epics/canvas/types";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import {
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ChatMessages } from "@/components/chat/chat-messages";
import { useSubagentDrillIn } from "@/components/chat/segments/subagent-open-as-chat";
import { CourierConversationScope } from "@/components/courier/courier-conversation-scope";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { TileFindScope } from "@/components/epic-canvas/tile-find/tile-find-scope";
import { TileMinimapScope } from "@/components/epic-canvas/tile-minimap/tile-minimap-scope";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { useTileFindStore } from "@/stores/tile-find";
import { useVisibleActivityLine } from "@/components/courier/outside-activity-tab";
import { OutsideActivityView } from "@/components/courier/outside-activity-view";
import { ActivityGroupOpenStoreProvider } from "@/stores/chats/activity-group-open-store";
import { createLegacyChatSessionHarness } from "@/stores/chats/__tests__/chat-session-test-support";
import { TranscriptOnScreenContext } from "@/stores/chats/use-transcript-on-screen";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { setInstanceLive } from "./chat-scroll-model-support";

const INSTANCE_ID = "webhook-conversation";

declare global {
  interface Window {
    /** Opens the tile's find bar, which no keybinding reaches in a fixture. */
    __openFind: () => void;
    /** Receives that many more requests, as a running webhook would. */
    __receive: (count: number) => void;
  }
}

/** The real message list of a bot's conversation, or of a worker's chat. */
export default function WebhookConversation(props: {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
  readonly bot: boolean;
  readonly history: boolean;
  readonly userId: string;
  readonly messages: ChatMessage[];
  /** The rows `window.__receive` adds for the nth incoming request. */
  readonly arrival: (nth: number) => ReadonlyArray<ChatMessage>;
}): ReactNode {
  const { epicId, chatId, hostId, messages } = props;
  const [history] = useState(() => {
    if (!props.history) return null;
    const canvas = useEpicCanvasStore.getState();
    const tabId = canvas.openEpicTab(epicId, "On-call");
    canvas.openTileInTab(tabId, {
      type: "chat",
      id: chatId,
      instanceId: INSTANCE_ID,
      name: "On-call",
      hostId,
    });
    const { handle } = createLegacyChatSessionHarness({
      epicId,
      chatId,
      hostId,
      snapshotHostId: hostId,
      userId: props.userId,
    });
    return { tabId, handle };
  });
  const tabId = history?.tabId ?? INSTANCE_ID;
  const subagentDrillIn = useSubagentDrillIn(true);
  const [arrived, setArrived] = useState<ChatMessage[]>([]);
  const receivedCount = useRef(0);
  const arrival = useEffectEvent(props.arrival);
  useLayoutEffect(() => {
    if (!history) setInstanceLive(INSTANCE_ID, true);
    window.__openFind = () => {
      useTileFindStore.getState().openForTile(INSTANCE_ID);
    };
    window.__receive = (count) => {
      const start = receivedCount.current;
      receivedCount.current = start + count;
      const added = Array.from({ length: count }, (_, index) =>
        arrival(start + index + 1),
      ).flat();
      setArrived((was) => [...was, ...added]);
    };
    return () => history?.handle.dispose();
  }, [history]);
  const drawn = arrived.length === 0 ? messages : [...messages, ...arrived];
  return (
    <EpicViewTabContext value={tabId}>
      <TabHostContext value={hostId}>
        <CourierSkinContext value={props.bot}>
          <ChatAndActivity history={history}>
            <TileMinimapScope tileInstanceId={INSTANCE_ID}>
              <TileFindScope
                node={{ instanceId: INSTANCE_ID, id: chatId, type: "chat" }}
                viewTabId={tabId}
                tileId={INSTANCE_ID}
                epicId={epicId}
                isActive
              >
                <CourierConversationScope
                  taskId={epicId}
                  chatId={chatId}
                  sessionHostId={hostId}
                  messageInput
                  loaded
                  messages={drawn}
                  transcriptWindow={null}
                >
                  <ChatMessages
                    taskTitle="On-call"
                    taskId={chatId}
                    epicId={epicId}
                    hostId={history ? hostId : null}
                    payerHostId={null}
                    messages={drawn}
                    transcriptWindow={null}
                    onVisibleOrdinalRangeChange={noop}
                    onFindReadOrdinalChange={noop}
                    baselineEpoch={0}
                    hydrationSequence={0}
                    coldRewrittenMessageIds={NONE}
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
                </CourierConversationScope>
              </TileFindScope>
            </TileMinimapScope>
          </ChatAndActivity>
        </CourierSkinContext>
      </TabHostContext>
    </EpicViewTabContext>
  );
}

interface History {
  readonly tabId: string;
  readonly handle: ChatSessionStoreHandle;
}

// Draw the panes the canvas actually opened. On a phone its single pane
// changes tabs, while the original chat keeps publishing the line.
function ChatAndActivity({
  history,
  children,
}: {
  history: History | null;
  children: ReactNode;
}): ReactNode {
  const tabId = history?.tabId ?? INSTANCE_ID;
  const canvas = useEpicCanvasStore((state) => state.canvasByTabId[tabId]);
  const panes = collectPanes(canvas?.root ?? null);
  const activity = panes
    .flatMap((pane) => {
      const tile =
        pane.activeTabId && canvas?.tilesByInstanceId[pane.activeTabId];
      return tile && tile.type === "outside-activity" ? [tile] : [];
    })
    .at(0);

  if (!history) return children;
  return (
    <TranscriptOnScreenContext value={history.handle.store}>
      <div className="flex min-h-0 flex-1">
        <div
          className={
            activity && panes.length === 1
              ? "hidden"
              : "flex min-w-0 flex-1 flex-col"
          }
        >
          {children}
        </div>
        {activity ? (
          <section aria-label="Webhook activity" className="min-w-0 flex-1">
            <ActivityGroupOpenStoreProvider store={null}>
              <Activity node={activity} history={history} />
            </ActivityGroupOpenStoreProvider>
          </section>
        ) : null}
      </div>
    </TranscriptOnScreenContext>
  );
}

function Activity({
  node,
  history,
}: {
  node: OutsideActivityTileRef;
  history: History;
}): ReactNode {
  const { store } = history.handle;
  const line = useVisibleActivityLine(store, node.courier, node.lineId);
  return (
    <OutsideActivityView
      node={node}
      line={line ?? null}
      onDemand={store.getState().holdTranscriptOrdinals}
      onFilter={(filter) =>
        useEpicCanvasStore
          .getState()
          .updateOutsideActivityFilterInTab(
            history.tabId,
            node.instanceId,
            filter,
          )
      }
    />
  );
}

const NONE: ReadonlySet<string> = new Set();
const noop = (): void => undefined;
