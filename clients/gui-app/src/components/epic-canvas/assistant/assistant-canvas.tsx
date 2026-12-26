import { use, useEffect, useEffectEvent, type ReactNode } from "react";
import { AssistantMenu } from "@/components/epic-canvas/assistant/assistant-menu";
import { TileModalHost } from "@/components/epic-canvas/assistant/tile-modal-host";
import { PaneEmphasis } from "@/components/epic-canvas/canvas/pane-emphasis";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { ActiveTabBody } from "@/components/epic-canvas/canvas/tab-group-view";
import { holdsItselfReadOnly } from "@/components/epic-canvas/canvas/tile-read-only";
import {
  selectMobileTile,
  type MobileTileSelection,
} from "@/components/epic-canvas/mobile/mobile-tile-selection";
import {
  usePublishChatSync,
  usePublishTaskSync,
} from "@/components/epic-canvas/mobile/use-publish-tile-sync";
import { CanvasSkeleton } from "@/components/epic-canvas/skeletons/canvas-skeleton";
import { usePaneFocused } from "@/components/epic-tabs/pane-visibility-context";
import { useEpicNestedFocusNavigation } from "@/hooks/epic/use-epic-nested-focus-navigation";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import {
  assistantBotChatId,
  assistantChatTile,
} from "@/lib/bots-in-tasks/assistant-screen";
import { landingBotTiles } from "@/lib/bots-in-tasks/bot-tabs";
import { taskChatCensus } from "@/lib/bots-in-tasks/task-chat-census";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import {
  MANUAL_TILE_OPEN,
  openTileWithNavigation,
} from "@/lib/canvas/tile-open/open-tile";
import { EpicSessionPresentationContext } from "@/lib/registries/epic-session-registry";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useEpicCanvas, useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { tileModalView } from "@/stores/epics/canvas/tile-modal";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";

interface AssistantCanvasProps {
  readonly epicId: string;
  readonly tabId: string;
}

/**
 * The assistant's canvas, in place of panes and tabs: its bot's chat, its menu,
 * and the modal over them that shows whatever the person opens. The other tiles
 * a saved layout holds stay in it undrawn.
 */
export function AssistantCanvas(props: AssistantCanvasProps): ReactNode {
  const { epicId, tabId } = props;
  const canvas = useEpicCanvas(tabId);
  const botChatId = useMaybeEpicStore(assistantBotChatId, null);
  const chat = assistantChatTile(canvas, botChatId);
  const modal = useEpicCanvasStore((state) => state.modalCanvasByTabId[tabId]);
  const shown = tileModalView(modal)?.tile ?? chat?.ref;
  const front = selectMobileTile(canvas);
  useBotChatInFront({
    epicId,
    tabId,
    botChatId,
    inFront: chat !== null && chat.ref.instanceId === front?.ref.instanceId,
  });
  const onPhone = useIsMobileViewport();
  const sessionReady = useMaybeOpenEpicHandle() !== null;
  return (
    <div className="relative h-full min-h-0 w-full bg-canvas">
      {chat === null ? (
        <CanvasSkeleton />
      ) : (
        <AssistantChat epicId={epicId} tabId={tabId} chat={chat} />
      )}
      {sessionReady ? (
        <AssistantMenu
          epicId={epicId}
          tabId={tabId}
          botChatId={botChatId}
          tileInstanceId={chat?.ref.instanceId ?? null}
        />
      ) : null}
      {onPhone && shown !== undefined ? (
        <PhoneSync epicId={epicId} tile={shown} />
      ) : null}
      <TileModalHost epicId={epicId} tabId={tabId} />
    </div>
  );
}

/** The chat, framed as a pane frames its tab, so the app's keys find it. */
function AssistantChat(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly chat: MobileTileSelection;
}): ReactNode {
  const { epicId, tabId, chat } = props;
  const presentation = use(EpicSessionPresentationContext);
  const readOnly = presentation !== null && presentation.kind !== "ready";
  // Under the modal the chat goes on, and the modal's tile is the active one.
  const covered = useEpicCanvasStore(
    (state) => state.modalCanvasByTabId[tabId] !== undefined,
  );
  return (
    <div
      data-testid="assistant-chat"
      data-group-id={chat.paneId}
      data-active={covered ? "false" : "true"}
      tabIndex={-1}
      className="absolute inset-0 flex min-h-0 flex-col overflow-hidden"
    >
      <div
        key={chat.ref.instanceId}
        data-tab-instance-id={chat.ref.instanceId}
        data-selected="true"
        tabIndex={-1}
        className="absolute inset-0 min-h-0"
        inert={readOnly ? !holdsItselfReadOnly(chat.ref.type) : undefined}
      >
        <TabBodySelectedContext value>
          <ActiveTabBody
            activeTab={chat.ref}
            epicId={epicId}
            groupId={chat.paneId}
            tabId={tabId}
            selected
            globallyActive={!covered}
            hosted
          />
        </TabBodySelectedContext>
      </div>
      <PaneEmphasis activeInstanceId={chat.ref.instanceId} />
    </div>
  );
}

/** What a phone's tile view reports to the app's one sync indicator. */
function PhoneSync(props: {
  readonly epicId: string;
  readonly tile: EpicCanvasTileRef;
}): null {
  usePublishTaskSync(props.epicId);
  usePublishChatSync(props.epicId, props.tile);
  return null;
}

/**
 * Opens the bot's chat where the canvas has no tab for it, and brings that tab
 * to the front where a saved layout left another one there: the tab in front is
 * what the task's address and its notifications go by.
 */
function useBotChatInFront(args: {
  readonly epicId: string;
  readonly tabId: string;
  readonly botChatId: string | null;
  readonly inFront: boolean;
}): void {
  const { epicId, tabId, botChatId, inFront } = args;
  const handle = useMaybeOpenEpicHandle();
  const navigateNested = useEpicNestedFocusNavigation();
  // An open moves the address, which is the focused surface's.
  const focused = usePaneFocused();
  const open = useEffectEvent(() => {
    if (handle === null) return;
    const state = handle.store.getState();
    const tile = landingBotTiles({
      taskId: epicId,
      chats: state.chats,
      census: taskChatCensus(state),
      sessionHostId: handle.hostId,
    }).at(0);
    if (tile === undefined) return;
    openTileWithNavigation(
      tileIntent(tile, { tabId }, "explicit", "direct_ui"),
      navigateNested,
      { ...MANUAL_TILE_OPEN, createTab: false, provenance: "automatic" },
    );
  });
  useEffect(() => {
    if (focused && botChatId !== null && !inFront) open();
  }, [botChatId, focused, inFront]);
}
