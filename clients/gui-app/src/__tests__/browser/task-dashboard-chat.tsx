import { useMemo, type ReactNode } from "react";
import { ChatMessages } from "@/components/chat/chat-messages";
import { dashboardPreviewConversation } from "@/components/chat/__tests__/dashboard-preview-conversation";
import { useSubagentDrillIn } from "@/components/chat/segments/subagent-open-as-chat";
import { CourierConversationScope } from "@/components/courier/courier-conversation-scope";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";

const NONE_REWRITTEN: ReadonlySet<string> = new Set();

/**
 * The chat of the bot that made the preview of `request-1`, as people see it
 * by default: the real list, its Detailed view off.
 */
export function PreviewingBotChat(props: {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
  readonly at: number;
}): ReactNode {
  const { at, chatId, epicId, hostId } = props;
  const drillIn = useSubagentDrillIn(true);
  const messages = useMemo(
    () => dashboardPreviewConversation({ requestId: "request-1" }, at),
    [at],
  );
  return (
    <CourierSkinContext value>
      <CourierConversationScope
        taskId={epicId}
        chatId={chatId}
        sessionHostId={hostId}
        messageInput
        loaded
        messages={messages}
        transcriptWindow={null}
      >
        <div
          data-chat-keyboard-scroll-scope
          data-active="true"
          className="h-safe-dvh bg-canvas"
        >
          <ChatMessages
            taskTitle="Boot time"
            taskId={chatId}
            epicId={epicId}
            hostId={hostId}
            payerHostId={hostId}
            messages={messages}
            transcriptWindow={null}
            onVisibleOrdinalRangeChange={() => undefined}
            onFindReadOrdinalChange={() => undefined}
            baselineEpoch={0}
            hydrationSequence={0}
            coldRewrittenMessageIds={NONE_REWRITTEN}
            backgroundItems={undefined}
            getMessageActions={() => null}
            nextStepActions={null}
            instanceId="dashboard-chat"
            visible
            systemOverlayActive={false}
            scrollRequest={null}
            onScrollRequestSettled={null}
            onReaderMoved={null}
            layoutHandleRef={null}
            composerOverlayHeight={0}
            subagentDrillIn={drillIn}
          />
        </div>
      </CourierConversationScope>
    </CourierSkinContext>
  );
}
