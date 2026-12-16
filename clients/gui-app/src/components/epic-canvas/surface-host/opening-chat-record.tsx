/**
 * A hosted chat record drawn before its task opens: a new task's first chat,
 * whose slot publishes geometry while the task's session handle is still on
 * its way (`TileSurfaceSlot`). The record draws the first message, the
 * message box and the chat's chrome from the handoff Send saved, and the live
 * chat takes each over as it draws its own: the box in place, the rest in
 * the commit the live chat first draws it in.
 */
import { useMemo, type ReactNode } from "react";
import {
  OpeningChatComposerOwner,
  type OpeningComposerPreLive,
} from "@/components/chat/composer/restored-chat-composer";
import {
  OpeningBotContext,
  useIsCourierChat,
} from "@/components/courier/use-courier-chat";
import {
  queueOpeningFollowUp,
  useChatTileOpening,
} from "@/components/epic-canvas/renderers/chat-tile-opening";
import { OpeningWorkspaceControls } from "@/components/epic-canvas/renderers/chat-tile-opening-body";
import {
  namesOpeningTile,
  type OpeningRecord,
} from "@/components/epic-canvas/surface-host/opening-record";
import type { TileSurfaceEnvironment } from "@/components/epic-canvas/surface-host/tile-surface-environment-registry";

interface OpeningChatRecordDockProps {
  readonly opening: OpeningRecord;
  readonly environment: TileSurfaceEnvironment;
  readonly presented: boolean;
  readonly focused: boolean;
  readonly composing: boolean;
  readonly children: ReactNode;
}

export function OpeningChatRecordDock(
  props: OpeningChatRecordDockProps,
): ReactNode {
  const { chatId, hostId } = props.opening.chat;
  const openingBot = useMemo(() => ({ chatId, hostId }), [chatId, hostId]);
  return (
    <OpeningBotContext value={openingBot}>
      <OpeningChatDockOwner {...props} />
    </OpeningBotContext>
  );
}

function OpeningChatDockOwner(props: OpeningChatRecordDockProps): ReactNode {
  const { opening, environment, focused } = props;
  const { chat, tile } = opening;
  const settings = useChatTileOpening(chat, true)?.settings ?? null;
  // A bot's working line stands on the box (`OpeningChatTranscript`).
  const lineDrawn = useIsCourierChat(chat.chatId);
  // The box's own settings, folders and Enter, from the first message, until
  // the live chat's composer takes the box over.
  const preLive = useMemo<OpeningComposerPreLive | null>(
    () =>
      settings === null
        ? null
        : {
            isActive: focused,
            settingsSeed: settings,
            workspaceControls: (
              <OpeningWorkspaceControls
                chat={chat}
                viewTabId={tile.viewTabId}
              />
            ),
            onSubmitMessage: (input) =>
              queueOpeningFollowUp(chat, input.content),
            topSpacing: lineDrawn ? "connected" : "normal",
          },
    [chat, focused, lineDrawn, settings, tile.viewTabId],
  );
  return (
    <OpeningChatComposerOwner
      tile={tile}
      hostId={chat.hostId}
      preLive={preLive}
      routeMatches={namesOpeningTile(environment, tile)}
      presented={props.presented}
      liveReadOnly={environment?.presentation.readOnly === true}
      composing={props.composing}
    >
      {props.children}
    </OpeningChatComposerOwner>
  );
}
