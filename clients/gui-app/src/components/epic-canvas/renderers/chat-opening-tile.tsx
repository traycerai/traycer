import { use, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { pendingSandboxSendMessageId } from "@traycer-clients/shared/sandboxes/pending-sandbox-send-ids";
import { ChatEndedView } from "@/components/epic-canvas/renderers/chat-ended-view";
import {
  OpeningChatView,
  type FirstMessage,
  type NextMessageBox,
} from "@/components/epic-canvas/renderers/opening-chat-view";
import { OpeningSendHostRow } from "@/components/sandboxes/opening-send-host-row";
import { PendingSendStatus } from "@/components/sandboxes/pending-sandbox-sends";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { EpicSessionPresentationContext } from "@/lib/registries/epic-session-registry";
import { retireOpeningTile } from "@/lib/sandboxes/opening-tile-place";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useAuthStore } from "@/stores/auth/auth-store";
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
  const hasSession = useMaybeOpenEpicHandle() !== null;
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
  if (ended !== null && ended !== "returning") {
    // The New bot box reads its task from the session. What is typed in it
    // stays in the task's New bot draft while the session is away.
    if (!hasSession)
      return (
        <div className="flex h-full items-center justify-center bg-canvas text-muted-foreground">
          <AgentSpinningDots
            className="shrink-0"
            testId="chat-ended-loading"
            variant={undefined}
          />
        </div>
      );
    return (
      <ChatEndedView
        chatId={node.id}
        sendId={sent.sendId}
        ended={ended}
        viewTabId={viewTabId}
        isActive={props.isActive}
      />
    );
  }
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
  const { sendId } = sent;
  const chat = useMemo(
    () => ({ userId, hostId, epicId, chatId }),
    [chatId, epicId, hostId, userId],
  );
  const nextMessage = useMemo<NextMessageBox>(
    () => ({
      read: () => readOpeningSend(chatId),
      hold: (typed) => holdOpeningText(chatId, typed),
      holdSelection: (selection) => holdOpeningSelection(chatId, selection),
    }),
    [chatId],
  );
  const computer = useMemo(
    () => <OpeningSendHostRow sendId={sendId} />,
    [sendId],
  );
  const presentation = use(EpicSessionPresentationContext);
  // The state's buttons act on the task, as they do in the strip.
  const readOnly =
    presentation?.kind === "establishing" || presentation?.kind === "failed";
  return (
    <OpeningChatView
      chat={chat}
      viewTabId={viewTabId}
      instanceId={instanceId}
      isActive={isActive}
      message={useFirstMessage(sent)}
      status={
        <div inert={readOnly}>
          <PendingSendStatus
            id={sendId}
            tabId={viewTabId}
            returning={props.returning}
          />
        </div>
      }
      notices={null}
      computer={computer}
      nextMessage={nextMessage}
      stillGoesOut={useStillGoesOut(sendId)}
      testId="chat-opening-tile"
    />
  );
}

function useFirstMessage(sent: SentOpening): FirstMessage {
  const { sendId, content, settings, createdAt } = sent;
  // Kept past the held send, whose end leaves the tile standing for a moment.
  const [annotations] = useState(() => {
    const request = readPendingSandboxSend(sendId)?.request;
    return request?.kind === "chat" ? (request.browserAnnotations ?? []) : [];
  });
  return useMemo(
    () => ({
      messageId: pendingSandboxSendMessageId(sendId),
      content,
      annotations,
      settings,
      createdAt,
    }),
    [annotations, content, createdAt, sendId, settings],
  );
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
