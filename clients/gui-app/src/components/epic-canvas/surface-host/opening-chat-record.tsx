/**
 * A hosted chat record drawn before its task opens: a new task's first chat,
 * whose slot publishes geometry while the task's session handle is still on
 * its way (`TileSurfaceSlot`). The record draws the first message and the
 * message box from the handoff Send saved, and the live chat takes both over
 * when the handle arrives: the box in place, the transcript in the commit the
 * live chat first draws in.
 */
import { useLayoutEffect, useMemo, type ReactNode } from "react";
import {
  OpeningChatComposerOwner,
  type OpeningComposerPreLive,
} from "@/components/chat/composer/restored-chat-composer";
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

export function OpeningChatRecordDock(props: {
  readonly opening: OpeningRecord;
  readonly environment: TileSurfaceEnvironment;
  readonly liveCommitted: boolean;
  readonly presented: boolean;
  readonly focused: boolean;
  readonly composing: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const { opening, environment, focused } = props;
  const { chat, tile } = opening;
  const settings = useChatTileOpening(chat, true)?.settings ?? null;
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
          },
    [chat, focused, settings, tile.viewTabId],
  );
  return (
    <OpeningChatComposerOwner
      tile={tile}
      hostId={chat.hostId}
      preLive={preLive}
      liveCommitted={props.liveCommitted}
      routeMatches={namesOpeningTile(environment, tile)}
      presented={props.presented}
      liveReadOnly={environment?.presentation.readOnly === true}
      composing={props.composing}
    >
      {props.children}
    </OpeningChatComposerOwner>
  );
}

/** Reports the commit the live chat first draws in, from inside its Suspense. */
export function LiveBodyCommitted(props: {
  readonly onCommitted: () => void;
}): null {
  const { onCommitted } = props;
  useLayoutEffect(() => {
    onCommitted();
  }, [onCommitted]);
  return null;
}
