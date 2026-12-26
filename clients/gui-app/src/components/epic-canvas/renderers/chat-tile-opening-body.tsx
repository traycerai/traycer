import {
  use,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import type { LegendListRef } from "@legendapp/list/react";
import type { ChatDockRowLead } from "@/components/chat/chat-dock-compact-context";
import { useMeasuredElementHeight } from "@/hooks/ui/use-measured-element-height";
import { ChatDockLeadLine } from "@/components/chat/chat-lower-dock";
import { SeededChatTimeline } from "@/components/chat/chat-timeline";
import { CHAT_TRANSCRIPT_RAIL_ROOM_CLASS } from "@/components/chat/chat-transcript-column";
import { ChatTurnMinimap } from "@/components/chat/chat-turn-minimap";
import { shouldMountChatTurnMinimap } from "@/components/chat/chat-turn-minimap-logic";
import { RestoredComposerContext } from "@/components/chat/composer/restored-chat-composer-context";
import {
  CourierFloatingEye,
  CourierViewEyeScope,
} from "@/components/courier/courier-detailed-view-toggle";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { CourierThreadProvider } from "@/components/courier/courier-thread-provider";
import { CourierWorkingStatus } from "@/components/courier/courier-working-line";
import {
  useCourierChatSkin,
  useIsCourierChat,
} from "@/components/courier/use-courier-chat";
import { STARTING_CONTROLS_CLASS } from "@/components/chat/composer/composer-frame";
import { SandboxReadyLineRoom } from "@/components/composer/sandbox-setup-line";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { ChatDockWorkspaceControls } from "@/components/epic-canvas/renderers/chat-tile-lower-surfaces";
import {
  openingQueueItems,
  useOpeningBinding,
  useOpeningWorktreeIntent,
  useChatTileOpening,
  type OpeningChat,
} from "@/components/epic-canvas/renderers/chat-tile-opening";
import { useIsAssistantTask } from "@/hooks/epic/use-is-assistant-task";
import { HostWorkspaceSelector } from "@/components/home/host-workspace-selector/host-workspace-selector";
import { usePersonIdentityResolver } from "@/hooks/identity/use-person-identity";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { renderedMessagesDisplayContext } from "@/lib/chat/sender-display";
import {
  useArrangementValue,
  useReadingWidthStyle,
  useRegionShown,
} from "@/lib/layout-overrides";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  renderOpeningRows,
  type OpeningRows,
} from "@/stores/chats/rendered-messages";
import { transcriptListRows } from "@/stores/chats/transcript-list-rows";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";

const NO_LABELS = new Map<string, never>();
const selectNoTurn = (): void => undefined;
const noInViewRefresh = (): void => undefined;

/** A bot's working line while its first message is on its way. */
const OPENING_WORKING_LEAD: ChatDockRowLead = {
  status: <CourierWorkingStatus working workers={0} />,
  workerSections: [],
  list: null,
};

/** The opening's transcript over the dock the hosted record owns. */
export function OpeningChatTranscript(props: {
  readonly chat: OpeningChat;
  readonly liveDrawn: boolean;
}): ReactNode {
  const owner = use(RestoredComposerContext);
  const opening = useChatTileOpening(props.chat, true);
  const { chatId } = props.chat;
  const waitedForSandbox = usePendingSandboxSendStore((state) =>
    Object.values(state.sends).some(
      (send) =>
        send.delivery?.chatId === chatId ||
        send.dispatch?.input.chatId === chatId,
    ),
  );
  return (
    <OpeningTranscript
      {...props}
      top={waitedForSandbox ? <SandboxReadyLineRoom /> : null}
      opening={opening?.rows ?? null}
      dock={owner?.dock ?? null}
      dockRows={owner?.dockRows ?? null}
    />
  );
}

/**
 * A new task's chat before its task opens: the tile's frame with the first
 * message and the messages queued behind it, laid out where the live tile
 * lays them out, painted from the first frame, with the chat's view eye, its
 * minimap's rail and its working line in their places. The live chat
 * replaces the eye, the rail and the line in the commit it draws its own in
 * (`liveDrawn`), and the transcript once its list shows its rows
 * (`HostedTileRecordBody`). The rail takes no input here: it has no list to
 * move.
 */
export function OpeningTranscript(props: {
  readonly chat: OpeningChat;
  /** What to draw of the chat, or `null` to draw nothing. */
  readonly opening: OpeningRows | null;
  readonly liveDrawn: boolean;
  /** What stands above the messages, at the top of the tile. */
  readonly top: ReactNode;
  /** The box's dock, whose height the list keeps clear under its last row. */
  readonly dock: HTMLDivElement | null;
  /** Where in the dock the working line stands on the box. */
  readonly dockRows: HTMLDivElement | null;
}): ReactNode {
  const { chat, opening, liveDrawn, top, dock, dockRows } = props;
  const courierSkin = useCourierChatSkin(chat.chatId);
  // The follow-ups the chat's queue lists are drawn in the dock, not here.
  const queued = useMemo(
    () => openingQueueItems(opening?.followUps ?? [], courierSkin),
    [courierSkin, opening],
  );
  const profile = useAuthStore((state) => state.profile);
  const identifyPerson = usePersonIdentityResolver();
  const displayContext = useMemo(
    () =>
      renderedMessagesDisplayContext(
        {
          profile,
          collaborators: [],
          modelLabels: NO_LABELS,
          modelReasoningLabels: NO_LABELS,
          modelServiceTierLabels: NO_LABELS,
        },
        identifyPerson,
        null,
      ),
    [identifyPerson, profile],
  );
  const rows = useMemo(
    () =>
      transcriptListRows({
        window: null,
        rendered:
          opening === null
            ? []
            : renderOpeningRows(
                {
                  message: opening.message,
                  followUps: opening.followUps.filter((row) =>
                    queued.every((item) => item.messageId !== row.messageId),
                  ),
                },
                displayContext,
              ),
        splitLongTurns: false,
        oldHistory: null,
      }),
    [displayContext, opening, queued],
  );
  const courierChat = useIsCourierChat(chat.chatId);
  const readingWidth = useReadingWidthStyle();
  const { setElement: setInsetElement, height: dockHeight } =
    useMeasuredElementHeight(false);
  useLayoutEffect(() => {
    setInsetElement(dock);
  }, [dock, setInsetElement]);
  const transcriptRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<LegendListRef | null>(null);
  const listStartRef = useRef(0);
  const atEndRef = useRef(true);
  const topOffsetAdjustmentRef = useRef(0);
  const inViewRefreshRef = useRef(noInViewRefresh);
  const minimapSide = useArrangementValue("minimapSide");
  const minimapShown = useRegionShown("minimap");
  const mobileViewport = useIsMobileViewport();
  const [railDrawsTurns, setRailDrawsTurns] = useState(false);
  if (rows.length === 0) return null;
  const timeline = (
    <SeededChatTimeline rows={rows} contentInsetEndAdjustment={dockHeight} />
  );
  return (
    <div className="absolute inset-0 flex min-h-0 flex-col">
      <div className="flex h-full min-h-0 flex-col">
        {top === null ? null : (
          // The dock overlays the transcript. Leave the editor and part of
          // the message in view even with a long failure in a short pane.
          <div
            className="shrink-0 overflow-y-auto overscroll-contain"
            style={{
              maxHeight: `min(50%, max(2rem, 100% - ${dockHeight}px - 2rem))`,
            }}
          >
            {top}
          </div>
        )}
        <div
          data-chat-pane=""
          className="relative flex min-h-0 flex-1 flex-col [anchor-name:--restored-chat-pane] [container-type:size]"
        >
          <CourierSkinContext value={courierSkin}>
            <div
              ref={transcriptRef}
              data-chat-transcript=""
              className={cn(
                "relative flex-1 overflow-hidden",
                railDrawsTurns && CHAT_TRANSCRIPT_RAIL_ROOM_CLASS[minimapSide],
              )}
              style={
                readingWidth.maxWidth === undefined
                  ? undefined
                  : ({
                      "--chat-column-max": readingWidth.maxWidth,
                    } as CSSProperties)
              }
            >
              {courierSkin ? (
                <CourierThreadProvider rows={rows} chatId={chat.chatId}>
                  {timeline}
                </CourierThreadProvider>
              ) : (
                timeline
              )}
              {shouldMountChatTurnMinimap({
                hasContent: true,
                shown: minimapShown,
                mobileViewport,
              }) ? (
                // Kept, unseen, under the live rail until the transcript
                // goes: the room beside the column is the rail's.
                <div
                  className={cn(
                    "contents max-md:hidden",
                    liveDrawn && "invisible",
                  )}
                  inert
                >
                  <ChatTurnMinimap
                    rows={rows}
                    listStartRef={listStartRef}
                    transcriptWindow={null}
                    senderFirst={false}
                    inViewRefreshRef={inViewRefreshRef}
                    listRef={listRef}
                    atEndRef={atEndRef}
                    topOffsetAdjustmentRef={topOffsetAdjustmentRef}
                    viewportRef={transcriptRef}
                    bottomInset={dockHeight}
                    onSelect={selectNoTurn}
                    shown={minimapShown}
                    side={minimapSide}
                    onRailDrawsChange={setRailDrawsTurns}
                  />
                </div>
              ) : null}
            </div>
            {liveDrawn ? null : (
              <CourierViewEyeScope chatId={chat.chatId} loaded hasMessages>
                <CourierFloatingEye hidden={false} dock={dock} />
              </CourierViewEyeScope>
            )}
            {liveDrawn || dockRows === null
              ? null
              : createPortal(
                  <TabHostContext value={chat.hostId}>
                    <ChatDockLeadLine
                      lead={courierChat ? OPENING_WORKING_LEAD : null}
                      epicId={chat.epicId}
                      chatId={chat.chatId}
                      queued={queued}
                    />
                  </TabHostContext>,
                  dockRows,
                )}
          </CourierSkinContext>
        </div>
      </div>
    </div>
  );
}

/**
 * The message box's folder chips while a new task's chat is drawn before its
 * task opens: the folders its first message was sent with, as the live chat
 * shows them until its own binding.
 */
export function OpeningWorkspaceControls(props: {
  readonly usageChip: ReactNode;
  readonly chat: OpeningChat;
  readonly viewTabId: string;
}): ReactNode {
  const { chat, viewTabId } = props;
  const binding = useOpeningBinding(chat, true);
  const inFlightWorktreeIntent = useOpeningWorktreeIntent(chat, true);
  const assistantTask = useIsAssistantTask(chat.epicId);
  return (
    <ChatDockWorkspaceControls
      hostWorkspaceSelector={
        <div className={cn("contents", STARTING_CONTROLS_CLASS)}>
          <HostWorkspaceSelector
            disabled={false}
            surface={{
              kind: "chat",
              hostId: chat.hostId,
              epicId: chat.epicId,
              tabId: viewTabId,
              ownerId: chat.chatId,
              binding,
              isOwnerActive: true,
              hasActiveTurn: true,
              ownerLabel: "",
              inFlightWorktreeIntent,
              failedWorktreePaths: [],
              queueEdit: null,
              missingWorktreePaths: [],
              bindingResolved: binding !== null,
              onBindingCommitted: null,
              onMoveToHost: null,
              readOnly: false,
              folderless: assistantTask,
            }}
          />
        </div>
      }
      usageChip={props.usageChip}
    />
  );
}
