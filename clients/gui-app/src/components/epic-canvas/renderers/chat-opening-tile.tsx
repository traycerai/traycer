import {
  use,
  useCallback,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useShallow } from "zustand/react/shallow";
import { pendingSandboxSendMessageId } from "@traycer-clients/shared/sandboxes/pending-sandbox-send-ids";
import { ChatDockStatus } from "@/components/chat/chat-lower-dock";
import {
  ComposerCompositionContext,
  reportChatTileComposing,
} from "@/components/chat/composer/composer-composition";
import {
  OpeningChatComposerOwner,
  type OpeningComposerPreLive,
} from "@/components/chat/composer/restored-chat-composer";
import { RestoredComposerContext } from "@/components/chat/composer/restored-chat-composer-context";
import { SandboxReadyLineRoom } from "@/components/composer/sandbox-setup-line";
import { OpeningBotContext } from "@/components/courier/use-courier-chat";
import { ChatEndedView } from "@/components/epic-canvas/renderers/chat-ended-view";
import {
  openingPreviews,
  type OpeningChat,
} from "@/components/epic-canvas/renderers/chat-tile-opening";
import { OpeningTranscript } from "@/components/epic-canvas/renderers/chat-tile-opening-body";
import { OpeningSendHostRow } from "@/components/sandboxes/opening-send-host-row";
import { PendingSendStatus } from "@/components/sandboxes/pending-sandbox-sends";
import type { RestoredChatDraft } from "@/lib/composer/restored-chat-draft";
import type { StartupChatTile } from "@/lib/composer/startup-keys";
import { buildAttachmentsFromJSONContent } from "@/lib/composer/tiptap-json-content";
import { EpicSessionPresentationContext } from "@/lib/registries/epic-session-registry";
import { retireOpeningTile } from "@/lib/sandboxes/opening-tile-place";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { OpeningRows } from "@/stores/chats/rendered-messages";
import type { ChatOpeningTileRef } from "@/stores/epics/canvas/types";
import {
  holdOpeningSelection,
  holdOpeningText,
  readOpeningSend,
  useOpeningSendStore,
  type OpeningSend,
} from "@/stores/sandboxes/opening-send-store";
import {
  readPendingSandboxSend,
  usePendingSandboxSendStore,
} from "@/stores/sandboxes/pending-sandbox-send-store";

const EMPTY_BOX_PLACEHOLDER = "Write your next message";
const SEND_OFF_REASON = "You can send once your first message is delivered";

interface ChatOpeningTileProps {
  readonly node: ChatOpeningTileRef;
  readonly epicId: string;
  readonly viewTabId: string;
  readonly paneId: string;
  readonly isActive: boolean;
}

/** The record without what the box writes to it: a key must not redraw the tile. */
type SentOpening = Pick<
  OpeningSend,
  "sendId" | "content" | "settings" | "createdAt"
>;

/**
 * A new task's first chat while its first message waits for a computer: the
 * message, what is happening to it, and a box to write the next one in, each
 * where the delivered chat draws its own. Where no computer took the message,
 * the task's New bot box with the message in it.
 *
 * One tile draws an opening, the one its record names. A copy of it, or one
 * whose record is gone, has nothing to draw and leaves its pane.
 */
export function ChatOpeningTile(props: ChatOpeningTileProps): ReactNode {
  const { node, epicId, viewTabId, paneId } = props;
  const sent = useOpeningSendStore(
    useShallow((state): SentOpening | null => {
      if (!Object.hasOwn(state.byChatId, node.id)) return null;
      const opening = state.byChatId[node.id];
      if (opening.instanceId !== node.instanceId) return null;
      const { sendId, content, settings, createdAt } = opening;
      return { sendId, content, settings, createdAt };
    }),
  );
  const ended = useOpeningSendStore((state) =>
    Object.hasOwn(state.byChatId, node.id)
      ? state.byChatId[node.id].ended
      : null,
  );
  const userId = useAuthStore((state) => state.profile?.userId ?? null);
  if (sent === null)
    return (
      <LeavePane
        epicId={epicId}
        viewTabId={viewTabId}
        paneId={paneId}
        instanceId={node.instanceId}
      />
    );
  if (userId === null) return null;
  if (ended !== null && ended !== "returning")
    return (
      <ChatEndedView
        chatId={node.id}
        sendId={sent.sendId}
        ended={ended}
        viewTabId={viewTabId}
        isActive={props.isActive}
      />
    );
  return (
    <OpeningChatBody
      {...props}
      sent={sent}
      userId={userId}
      returning={ended !== null}
    />
  );
}

function LeavePane(props: {
  readonly epicId: string;
  readonly viewTabId: string;
  readonly paneId: string;
  readonly instanceId: string;
}): ReactNode {
  const { epicId, viewTabId, paneId, instanceId } = props;
  useLayoutEffect(() => {
    retireOpeningTile({ epicId, tabId: viewTabId, paneId, instanceId });
  }, [epicId, instanceId, paneId, viewTabId]);
  return null;
}

function OpeningChatBody(
  props: ChatOpeningTileProps & {
    readonly sent: SentOpening;
    readonly userId: string;
    readonly returning: boolean;
  },
): ReactNode {
  const { node, epicId, viewTabId, isActive, sent, userId } = props;
  const { id: chatId, instanceId, hostId } = node;
  const { sendId, settings } = sent;
  const chat = useMemo<OpeningChat>(
    () => ({ userId, hostId, epicId, chatId }),
    [chatId, epicId, hostId, userId],
  );
  const tile = useMemo<StartupChatTile>(
    () => ({ epicId, chatId, viewTabId, tileInstanceId: instanceId }),
    [chatId, epicId, instanceId, viewTabId],
  );
  const rows = useFirstMessage(sent, userId);
  const [previews] = useState(() => openingPreviews(rows.message));
  const openingBot = useMemo(
    () => ({ chatId, hostId, previews }),
    [chatId, hostId, previews],
  );
  const reportComposing = useCallback(
    (composing: boolean) => reportChatTileComposing(instanceId, composing),
    [instanceId],
  );
  const nextMessage = useNextMessageDraft(chatId);
  const stillGoesOut = useStillGoesOut(sendId);
  const preLive = useMemo<OpeningComposerPreLive>(
    () => ({
      isActive,
      settingsSeed: settings,
      workspaceControls: <OpeningSendHostRow sendId={sendId} />,
      onSubmitMessage: null,
      topSpacing: "normal",
      restoredDraft: nextMessage,
      sendDisabled: true,
      sendDisabledHint: stillGoesOut ? SEND_OFF_REASON : null,
      sendDisabledNotice: "tooltip",
      activeTurnStatus: null,
      stopDisabled: true,
    }),
    [isActive, nextMessage, sendId, settings, stillGoesOut],
  );
  return (
    // `contain-layout`: the box's sheet for a long message is laid out against
    // this tile, as a chat's is.
    <div
      className="relative h-full min-h-0 contain-layout [anchor-scope:--restored-chat-pane]"
      data-testid="chat-opening-tile"
    >
      <OpeningBotContext value={openingBot}>
        <ComposerCompositionContext value={reportComposing}>
          <OpeningChatComposerOwner
            tile={tile}
            hostId={hostId}
            preLive={preLive}
            topJoin={null}
            routeMatches
            presented
            liveReadOnly={false}
            composing={false}
          >
            <OpeningMessage
              chat={chat}
              rows={rows}
              sendId={sendId}
              viewTabId={viewTabId}
              returning={props.returning}
            />
          </OpeningChatComposerOwner>
        </ComposerCompositionContext>
      </OpeningBotContext>
    </div>
  );
}

/** The message at the top of the tile, and its state in the dock on the box. */
function OpeningMessage(props: {
  readonly chat: OpeningChat;
  readonly rows: OpeningRows;
  readonly sendId: string;
  readonly viewTabId: string;
  readonly returning: boolean;
}): ReactNode {
  const { chat, rows, sendId, viewTabId, returning } = props;
  const owner = use(RestoredComposerContext);
  const dockRows = owner?.dockRows ?? null;
  const presentation = use(EpicSessionPresentationContext);
  // The state's buttons act on the task, as they do in the strip.
  const readOnly =
    presentation?.kind === "establishing" || presentation?.kind === "failed";
  return (
    <>
      <OpeningTranscript
        chat={chat}
        opening={rows}
        liveDrawn={false}
        top={<SandboxReadyLineRoom />}
        dock={owner?.dock ?? null}
        dockRows={null}
      />
      {dockRows === null
        ? null
        : createPortal(
            <ChatDockStatus>
              <div inert={readOnly}>
                <PendingSendStatus
                  id={sendId}
                  tabId={viewTabId}
                  returning={returning}
                />
              </div>
            </ChatDockStatus>,
            dockRows,
          )}
    </>
  );
}

/** The first message, drawn from here as the delivered chat will draw it. */
function useFirstMessage(sent: SentOpening, userId: string): OpeningRows {
  const { sendId, content, settings, createdAt } = sent;
  // Kept past the held send, whose end leaves the tile standing for a moment.
  const [annotations] = useState(() => {
    const request = readPendingSandboxSend(sendId)?.request;
    return request?.kind === "chat" ? (request.browserAnnotations ?? []) : [];
  });
  return useMemo(
    () => ({
      message: {
        messageId: pendingSandboxSendMessageId(sendId),
        content,
        attachments: [
          ...buildAttachmentsFromJSONContent(content),
          ...annotations,
        ],
        settings,
        timestamp: createdAt,
        sender: { type: "user", userId },
      },
      followUps: [],
    }),
    [annotations, content, createdAt, sendId, settings, userId],
  );
}

const mayAlwaysEdit = (): boolean => true;

/** The box's text and caret, kept with the held send and not with the tile. */
function useNextMessageDraft(chatId: string): RestoredChatDraft {
  return useMemo<RestoredChatDraft>(() => {
    const opening = readOpeningSend(chatId);
    return {
      mayEdit: mayAlwaysEdit,
      unsent: {
        start: opening?.typed ?? null,
        startSelection: opening?.selection ?? null,
        hold: (content) => holdOpeningText(chatId, content),
        holdSelection: (selection) => holdOpeningSelection(chatId, selection),
        placeholder: EMPTY_BOX_PLACEHOLDER,
        sendOnly: true,
      },
    };
  }, [chatId]);
}

/**
 * Whether the first message is still to be delivered. Once it was, or the
 * person stopped it, or it is on its way back, no delivery is left to wait for.
 */
function useStillGoesOut(sendId: string): boolean {
  return usePendingSandboxSendStore((state) => {
    if (!Object.hasOwn(state.sends, sendId)) return false;
    const send = state.sends[sendId];
    return (
      send.delivery === null &&
      send.stopRequested !== true &&
      send.ended !== true &&
      send.returnRequested === undefined
    );
  });
}
