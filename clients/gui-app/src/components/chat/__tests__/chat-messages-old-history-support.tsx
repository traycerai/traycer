import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { useMemo, type ReactElement } from "react";
import type { ChatOldHistory } from "@traycer/protocol/host/epic/chat-records";
import {
  ChatMessages,
  type ChatMessageScrollRequest,
} from "@/components/chat/chat-messages";
import type { ChatMessageActions } from "@/components/chat/chat-message";
import {
  withWorkerSkillChanges,
  workerSkillChangesByTurn,
} from "@/components/chat/worker-skill-changes";
import { WorkerSkillChangesContext } from "@/components/chat/worker-skill-changes-context";
import { ElementHeightCapOverrideContext } from "@/components/chat/element-height-cap";
import { useSubagentDrillIn } from "@/components/chat/segments/subagent-open-as-chat";
import { ChatUnreadScope } from "@/components/courier/courier-thread-provider";
import { CourierConversationScope } from "@/components/courier/courier-conversation-scope";
import {
  CourierOldHistoryContext,
  CourierSkinContext,
} from "@/components/courier/courier-skin-context";
import {
  CourierTeamChatContext,
  CourierTeammateChatContext,
} from "@/components/courier/courier-thread-context";
import {
  TileFindContext,
  type TileFindContextValue,
} from "@/components/epic-canvas/tile-find/tile-find-adapter-context";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { TooltipProvider } from "@/components/ui/tooltip";
import { PersonMembersContext } from "@/hooks/identity/use-person-identity";
import type { MemberResolver } from "@/lib/identity/member-directory";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import type { WorkerSkillChange } from "@/lib/skill-store/skill-store-answers";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type {
  OrdinalRange,
  TranscriptWindow,
} from "@/stores/chats/transcript-window";
import type { ChatMessage } from "@/stores/composer/chat-store";

/**
 * The components of the `chat-messages-old-history-*` suites; their helpers,
 * constants and transcript are in `chat-messages-old-history-helpers.ts`.
 */

/**
 * An old chat's conversation in the bubble view's list: the real `ChatMessages`
 * with its real rows, under the courier skin and the chat's recorded old
 * history. Unfolded, the whole old conversation is drawn classic; once the
 * person writes again it folds into one block, and every row from her message
 * down is a bubble.
 */

export interface SceneProps {
  readonly firstMessageHeader?: ReactElement;
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
  /** The host a windowed list is bound to; `null` binds none, so it asks none. */
  readonly windowedHostId: string | null;
  /** The row find asks to have hydrated, as the tile hands it to the session store. */
  readonly onFindReadOrdinalChange: (ordinal: number | null) => void;
  /** Whether a windowed list is bound to its host, which mounts find's index sources. */
  readonly boundWhenWindowed: boolean;
  readonly transcriptWindow: TranscriptWindow | null;
  readonly scrollRequest: ChatMessageScrollRequest | null;
  readonly holdTranscriptOrdinal?: (ordinal: number) => () => void;
  readonly oldHistory: ChatOldHistory | null;
  readonly messages: readonly ChatMessage[];
  /** What the bot's workers changed, laid into `messages` as the tile does. */
  readonly workerSkillChanges: readonly WorkerSkillChange[];
  /** The browser height cap the list slices a long chat under; `null` keeps it whole. */
  readonly heightCap: number | null;
  /** Whether the list draws the bots view; `false` is the Detailed view's transcript. */
  readonly courierSkin: boolean;
  /** Whether a team environment owns the chat, as its tile says. */
  readonly teamChat: boolean;
  /** Whether another person owns the chat, as its tile says. */
  readonly teammateChat: boolean;
  readonly visible: boolean;
  /** The message actions the list draws its rows with; `null` draws none. */
  readonly getMessageActions:
    | ((message: ChatMessage) => ChatMessageActions | null)
    | null;
  /** The tile find the list registers its search with; `null` offers none. */
  readonly tileFind: TileFindContextValue | null;
  /** The environment's members, whom the rows name people from. */
  readonly members: MemberResolver;
  /** The viewport report the list makes, as the tile hands it to the session store. */
  readonly onVisibleOrdinalRangeChange: (range: OrdinalRange | null) => void;
  /** Told when the list has drawn its rows, or has none; `null` asks nothing. */
  readonly onRowsDrawn: (() => void) | null;
}

function noMessageActions(): null {
  return null;
}

function Scene(props: SceneProps): ReactElement {
  const drillIn = useSubagentDrillIn(true);
  // The windowed line reads a host connection these tests do not provide.
  const unbound = props.transcriptWindow !== null && !props.boundWhenWindowed;
  const workerSkillChanges = useMemo(
    () =>
      workerSkillChangesByTurn(
        props.workerSkillChanges,
        props.messages,
        props.transcriptWindow,
        props.courierSkin,
      ),
    [
      props.courierSkin,
      props.messages,
      props.transcriptWindow,
      props.workerSkillChanges,
    ],
  );
  const messages = useMemo(
    () =>
      withWorkerSkillChanges(
        props.messages,
        workerSkillChanges,
        props.transcriptWindow,
        props.courierSkin,
      ),
    [
      props.courierSkin,
      props.messages,
      props.transcriptWindow,
      workerSkillChanges,
    ],
  );
  return (
    <CourierSkinContext value={props.courierSkin}>
      <CourierTeamChatContext value={props.teamChat}>
        <CourierTeammateChatContext value={props.teammateChat}>
          <CourierOldHistoryContext value={props.oldHistory}>
            <CourierConversationScope
              taskId={props.epicId}
              chatId={props.chatId}
              sessionHostId={props.hostId}
              messageInput
              loaded
              messages={messages}
              transcriptWindow={props.transcriptWindow}
            >
              <div
                data-chat-keyboard-scroll-scope
                data-active="true"
                data-group-id="pane-fold"
                style={{ height: 700, width: 800 }}
              >
                <WorkerSkillChangesContext value={workerSkillChanges}>
                  <ElementHeightCapOverrideContext value={props.heightCap}>
                    <ChatMessages
                      // As the chat tile keys it: the conversation and the full
                      // transcript list different rows, so a switch remounts the list.
                      key={props.courierSkin ? "courier" : "transcript"}
                      firstMessageHeader={props.firstMessageHeader}
                      taskTitle="Old bot"
                      taskId={props.chatId}
                      epicId={props.epicId}
                      hostId={unbound ? props.windowedHostId : props.hostId}
                      payerHostId={unbound ? null : props.hostId}
                      messages={messages}
                      transcriptWindow={props.transcriptWindow}
                      onVisibleOrdinalRangeChange={
                        props.onVisibleOrdinalRangeChange
                      }
                      onRowsDrawn={props.onRowsDrawn ?? undefined}
                      onFindReadOrdinalChange={props.onFindReadOrdinalChange}
                      baselineEpoch={0}
                      hydrationSequence={0}
                      coldRewrittenMessageIds={new Set()}
                      backgroundItems={undefined}
                      getMessageActions={
                        props.getMessageActions ?? noMessageActions
                      }
                      nextStepActions={null}
                      instanceId="instance-fold"
                      visible={props.visible}
                      systemOverlayActive={false}
                      scrollRequest={props.scrollRequest}
                      holdTranscriptOrdinal={props.holdTranscriptOrdinal}
                      onScrollRequestSettled={null}
                      onReaderMoved={null}
                      layoutHandleRef={null}
                      composerOverlayHeight={80}
                      subagentDrillIn={drillIn}
                    />
                  </ElementHeightCapOverrideContext>
                </WorkerSkillChangesContext>
              </div>
            </CourierConversationScope>
          </CourierOldHistoryContext>
        </CourierTeammateChatContext>
      </CourierTeamChatContext>
    </CourierSkinContext>
  );
}

export interface SceneProvidersProps {
  readonly client: QueryClient;
  readonly handle: OpenEpicStoreHandle;
  readonly scene: SceneProps;
}

/** The scene under the providers a list reads. */
export function SceneProviders(props: SceneProvidersProps): ReactElement {
  return (
    <QueryClientProvider client={props.client}>
      <TooltipProvider>
        <EpicSessionContext value={props.handle}>
          <TabHostContext value={props.scene.hostId}>
            <TileFindContext value={props.scene.tileFind}>
              <PersonMembersContext value={props.scene.members}>
                <ChatUnreadScope
                  key={props.scene.courierSkin ? "courier" : "transcript"}
                  chatId={props.scene.chatId}
                  bot
                >
                  <Scene {...props.scene} />
                </ChatUnreadScope>
              </PersonMembersContext>
            </TileFindContext>
          </TabHostContext>
        </EpicSessionContext>
      </TooltipProvider>
    </QueryClientProvider>
  );
}
