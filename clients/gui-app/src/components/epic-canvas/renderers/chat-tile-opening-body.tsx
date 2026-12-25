import {
  use,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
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
import { CourierConversationBubblesContext } from "@/components/courier/use-courier-touch-line";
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
import {
  useOpeningReply,
  type OpeningReply,
} from "@/components/epic-canvas/renderers/opening-reply";
import {
  OpeningSessionContext,
  useOpeningEnded,
} from "@/components/epic-canvas/renderers/opening-session";
import {
  hurryOncePainted,
  LiveChatPaceContext,
} from "@/components/epic-canvas/surface-host/behind-opening-context";
import { HostWorkspaceSelector } from "@/components/home/host-workspace-selector/host-workspace-selector";
import { useIsAssistantTask } from "@/hooks/epic/use-is-assistant-task";
import { usePersonIdentityResolver } from "@/hooks/identity/use-person-identity";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { renderedMessagesDisplayContext } from "@/lib/chat/sender-display";
import {
  useArrangementValue,
  useReadingWidthStyle,
  useRegionShown,
} from "@/lib/layout-overrides";
import { cn } from "@/lib/utils";
import {
  MarkdownLinkContext,
  type MarkdownLinkPolicy,
} from "@/markdown/links/markdown-link-context";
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

/** Enter on a focused link is a click that no pointer rule stops. */
function keepLinkShut(event: MouseEvent): void {
  if (!(event.target instanceof Element)) return;
  if (event.target.closest("a") === null) return;
  event.preventDefault();
  event.stopPropagation();
}

/** The opening's transcript over the dock the hosted record owns. */
export function OpeningChatTranscript(props: {
  readonly chat: OpeningChat;
  readonly liveDrawn: boolean;
  /** Told once nothing is left to draw here (`useOpeningEnded`). */
  readonly onEnded: () => void;
}): ReactNode {
  const { onEnded } = props;
  const owner = use(RestoredComposerContext);
  const opening = useChatTileOpening(props.chat, true);
  // The live chat settles these messages as it mounts, and its list shows them
  // a few frames later.
  const [drawn, setDrawn] = useState(opening);
  if (!props.liveDrawn && opening !== null && opening !== drawn)
    setDrawn(opening);
  const ended = useOpeningEnded(props.chat, use(OpeningSessionContext));
  useLayoutEffect(() => {
    if (ended) onEnded();
  }, [ended, onEnded]);
  const { chatId } = props.chat;
  const waitedForSandbox = usePendingSandboxSendStore((state) =>
    Object.values(state.sends).some(
      (send) =>
        send.delivery?.chatId === chatId ||
        send.dispatch?.input.chatId === chatId,
    ),
  );
  return (
    // A link opens in a tab of the task's canvas, which takes none before the
    // task is open, so it waits for the live chat.
    <div
      className="contents [&_a]:pointer-events-none"
      onClickCapture={keepLinkShut}
    >
      <OpeningTranscript
        chat={props.chat}
        liveDrawn={props.liveDrawn}
        top={waitedForSandbox ? <SandboxReadyLineRoom /> : null}
        opening={drawn?.rows ?? null}
        dock={owner?.dock ?? null}
        dockRows={owner?.dockRows ?? null}
      />
    </div>
  );
}

/**
 * Has the live chat finished in one piece as soon as nothing is gained by
 * waiting: the reply's first words are on screen, or the chat holds something
 * the opening cannot draw.
 */
function useLiveChatHurried(reply: OpeningReply): void {
  const pace = use(LiveChatPaceContext);
  const { needsLiveChat } = reply;
  const begun = reply.rows !== null;
  useLayoutEffect(() => {
    if (needsLiveChat) pace?.hurry();
  }, [needsLiveChat, pace]);
  useEffect(() => {
    if (begun && pace !== null) return hurryOncePainted(pace.hurry);
  }, [begun, pace]);
}

/**
 * A new task's chat before its task opens: the tile's frame with the first
 * message, the messages queued behind it and the reply's text
 * (`useOpeningReply`), laid out where the live tile lays them out, painted
 * from the first frame, with the chat's view eye, its minimap's rail and its
 * working line in their places. The live chat replaces the eye, the rail and
 * the line in the commit it draws its own in (`liveDrawn`), and the transcript
 * once its list shows its rows (`HostedTileRecordBody`). The rail takes no
 * input here: it has no list to move.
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
  const drawnOpening = useMemo(
    () =>
      opening === null
        ? null
        : {
            message: opening.message,
            followUps: opening.followUps.filter((row) =>
              queued.every((item) => item.messageId !== row.messageId),
            ),
          },
    [opening, queued],
  );
  const reply = useOpeningReply({
    session: use(OpeningSessionContext),
    chat,
    opening: drawnOpening,
    courierSkin,
    displayContext,
  });
  useLiveChatHurried(reply);
  const rows = useMemo(
    () =>
      drawnOpening === null
        ? []
        : transcriptListRows({
            window: null,
            rendered:
              reply.rows ?? renderOpeningRows(drawnOpening, displayContext),
            splitLongTurns: true,
            oldHistory: null,
          }),
    [displayContext, drawnOpening, reply.rows],
  );
  // With a policy an artifact's path is the chip it is in the live chat, so
  // nothing moves as that takes over. The chip opens nothing before it does.
  const linkPolicy = useMemo<MarkdownLinkPolicy>(
    () => ({
      openFileLink: () => true,
      supersedePendingFileLink: () => undefined,
      taskArtifactFiles: { taskId: chat.epicId, find: () => null },
    }),
    [chat.epicId],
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
    <TabHostContext value={chat.hostId}>
      <MarkdownLinkContext value={linkPolicy}>
        <SeededChatTimeline
          rows={rows}
          contentInsetEndAdjustment={dockHeight}
        />
      </MarkdownLinkContext>
    </TabHostContext>
  );
  return (
    <div className="absolute inset-0 flex min-h-0 flex-col">
      <div className="flex h-full min-h-0 flex-col">
        {top}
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
                  <CourierConversationBubblesContext value>
                    {timeline}
                  </CourierConversationBubblesContext>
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
      usageChip={null}
    />
  );
}
