import { useLayoutEffect, type ReactNode } from "react";
import { ChatMessages } from "@/components/chat/chat-messages";
import { useSubagentDrillIn } from "@/components/chat/segments/subagent-open-as-chat";
import { CourierConversationScope } from "@/components/courier/courier-conversation-scope";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { TileMinimapScope } from "@/components/epic-canvas/tile-minimap/tile-minimap-scope";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { setInstanceLive } from "./chat-scroll-model-support";

const INSTANCE_ID = "webhook-conversation";

/** The real message list of a bot's conversation, or of a worker's chat. */
export default function WebhookConversation(props: {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
  readonly bot: boolean;
  readonly messages: ChatMessage[];
}): ReactNode {
  const { epicId, chatId, hostId, messages } = props;
  const subagentDrillIn = useSubagentDrillIn(true);
  useLayoutEffect(() => {
    setInstanceLive(INSTANCE_ID, true);
  }, []);
  return (
    <EpicViewTabContext value={INSTANCE_ID}>
      <TabHostContext value={hostId}>
        <CourierSkinContext value={props.bot}>
          <TileMinimapScope tileInstanceId={INSTANCE_ID}>
            <CourierConversationScope
              taskId={epicId}
              chatId={chatId}
              sessionHostId={hostId}
              messageInput
              loaded
              messages={messages}
              transcriptWindow={null}
            >
              <ChatMessages
                taskTitle="On-call"
                taskId={chatId}
                epicId={epicId}
                hostId={null}
                payerHostId={null}
                messages={messages}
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
          </TileMinimapScope>
        </CourierSkinContext>
      </TabHostContext>
    </EpicViewTabContext>
  );
}

const NONE: ReadonlySet<string> = new Set();
const noop = (): void => undefined;
