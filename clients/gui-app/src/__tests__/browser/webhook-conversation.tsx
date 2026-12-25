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
  readonly messages: ChatMessage[];
  /** The rows `window.__receive` adds for the nth incoming request. */
  readonly arrival: (nth: number) => ReadonlyArray<ChatMessage>;
}): ReactNode {
  const { epicId, chatId, hostId, messages } = props;
  const subagentDrillIn = useSubagentDrillIn(true);
  const [arrived, setArrived] = useState<ChatMessage[]>([]);
  const receivedCount = useRef(0);
  const arrival = useEffectEvent(props.arrival);
  useLayoutEffect(() => {
    setInstanceLive(INSTANCE_ID, true);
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
  }, []);
  const drawn = arrived.length === 0 ? messages : [...messages, ...arrived];
  return (
    <EpicViewTabContext value={INSTANCE_ID}>
      <TabHostContext value={hostId}>
        <CourierSkinContext value={props.bot}>
          <TileMinimapScope tileInstanceId={INSTANCE_ID}>
            <TileFindScope
              node={{ instanceId: INSTANCE_ID, id: chatId, type: "chat" }}
              viewTabId={INSTANCE_ID}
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
                  hostId={null}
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
        </CourierSkinContext>
      </TabHostContext>
    </EpicViewTabContext>
  );
}

const NONE: ReadonlySet<string> = new Set();
const noop = (): void => undefined;
