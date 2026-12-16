import { useMemo, useRef, type CSSProperties, type ReactNode } from "react";
import type { LegendListRef } from "@legendapp/list/react";
import { ChatTimeline } from "@/components/chat/chat-timeline";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { CourierThreadProvider } from "@/components/courier/courier-thread-provider";
import { ChatDockWorkspaceControls } from "@/components/epic-canvas/renderers/chat-tile-lower-surfaces";
import {
  openingBindingOf,
  useChatTileOpening,
  type OpeningChat,
} from "@/components/epic-canvas/renderers/chat-tile-opening";
import { HostWorkspaceSelector } from "@/components/home/host-workspace-selector/host-workspace-selector";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { usePersonIdentityResolver } from "@/hooks/identity/use-person-identity";
import { useChatSendGateWorkspaceBindingsForClient } from "@/hooks/worktree/use-worktree-list-bindings-for-epic-query";
import {
  isNewTaskBotPending,
  useNewTaskBotsVersion,
} from "@/lib/bots-in-tasks/new-task-bot";
import { renderedMessagesDisplayContext } from "@/lib/chat/sender-display";
import { useReadingWidthStyle } from "@/lib/layout-overrides";
import { useAuthStore } from "@/stores/auth/auth-store";
import { renderOpeningRows } from "@/stores/chats/rendered-messages";
import { transcriptListRows } from "@/stores/chats/transcript-list-rows";
import { useCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";

const NO_LABELS = new Map<string, never>();
const NO_BLOCK_IDS: ReadonlySet<string> = new Set();
const noMessageActions = () => null;

/**
 * A new task's chat before its task opens: the tile's frame with the first
 * message and the messages queued behind it, through the transcript's own
 * list and rows, laid out where the live tile lays them out. The live chat
 * replaces it in the commit it first draws in (`OpeningChatRecordBody`).
 */
export function OpeningChatTranscript(props: {
  readonly chat: OpeningChat;
}): ReactNode {
  const { chat } = props;
  const opening = useChatTileOpening(chat, true);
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
            : renderOpeningRows(opening.rows, displayContext),
        splitLongTurns: false,
        oldHistory: null,
      }),
    [displayContext, opening],
  );
  const courierSkin = useOpeningCourierSkin(chat);
  const readingWidth = useReadingWidthStyle();
  const listRef = useRef<LegendListRef | null>(null);
  const timeline = (
    <ChatTimeline
      oldHistory={null}
      rows={rows}
      taskTitle=""
      backgroundToolBlockIds={NO_BLOCK_IDS}
      getMessageActions={noMessageActions}
      nextStepActions={null}
      listRef={listRef}
      initialScrollAtEnd
      isTranscriptWindowInvalidated={false}
    />
  );
  return (
    <div className="absolute inset-0 flex min-h-0 flex-col">
      <div className="flex h-full min-h-0 flex-col">
        <div
          data-chat-pane=""
          className="relative flex min-h-0 flex-1 flex-col [anchor-name:--restored-chat-pane] [container-type:size]"
        >
          <CourierSkinContext value={courierSkin}>
            <div
              data-chat-transcript=""
              className="relative flex-1 overflow-hidden"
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
            </div>
          </CourierSkinContext>
        </div>
      </div>
    </div>
  );
}

/**
 * The conversation view a new task's first chat opens in, which it is before
 * its record arrives (`useIsCourierChat`), unless the person keeps it in
 * Detailed view.
 */
function useOpeningCourierSkin(chat: OpeningChat): boolean {
  useNewTaskBotsVersion();
  const detailed = useCourierDetailedView(chat.chatId);
  return (
    isNewTaskBotPending(chat.hostId, chat.epicId, chat.chatId) && !detailed
  );
}

/**
 * The message box's folder chips while a new task's chat is drawn before its
 * task opens: the folders its first message was sent with, from the rows Send
 * seeds for the task, as the live chat shows them until its own binding.
 */
export function OpeningWorkspaceControls(props: {
  readonly chat: OpeningChat;
  readonly viewTabId: string;
}): ReactNode {
  const { chat, viewTabId } = props;
  const client = useHostClientForHostId(chat.hostId);
  const seededTaskBindings = useChatSendGateWorkspaceBindingsForClient({
    client,
    epicId: chat.epicId,
    enabled: client !== null,
  });
  const binding = useMemo(
    () => openingBindingOf(seededTaskBindings.data?.rows),
    [seededTaskBindings.data],
  );
  return (
    <ChatDockWorkspaceControls
      hostWorkspaceSelector={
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
            inFlightWorktreeIntent: null,
            failedWorktreePaths: [],
            queueEdit: null,
            missingWorktreePaths: [],
            bindingResolved: binding !== null,
            onBindingCommitted: null,
            onForkOnHost: null,
            onForkOnNewSandbox: null,
          }}
        />
      }
      usageChip={null}
    />
  );
}
