import { useLandingHeaderHidden } from "../first-landing-state";
import { createPortal } from "react-dom";
import { useMobileHeaderStore } from "@/stores/layout/mobile-header-store";
import type { ReactNode } from "react";
import { ContentMinimapButton } from "@/components/minimap/content-minimap-button";
import { MobileFrontTabInHeader } from "@/components/epic-canvas/mobile/mobile-front-tab-header";
import { MobileTaskPanelDrawer } from "@/components/epic-canvas/mobile/mobile-task-panel-drawer";
import { tileChatId } from "@/components/epic-canvas/mobile/mobile-tile-selection";
import {
  MobileTileLabel,
  type MobileTileLabelParts,
} from "@/components/epic-canvas/mobile/mobile-tile-label";
import { useRecordTitleWriteThrough } from "@/components/epic-canvas/canvas/use-record-title-write-through";
import type { TerminalTabControl } from "@/components/epic-canvas/canvas/use-terminal-tab-control";
import { InlineTitleField } from "@/components/epic-canvas/mobile/inline-title-field";
import { useTileTitleRename } from "@/components/epic-canvas/mobile/use-tile-title-rename";
import { BotAvatarMenu } from "@/components/task-bots/bot-avatar-menu";
import { Button } from "@/components/ui/button";
import { SquareStack } from "lucide-react";
import { useChatStreamSyncState } from "@/hooks/chats/use-chat-stream-sync-state";
import { usePublishSurfaceSync } from "@/hooks/sync/use-publish-surface-sync";
import { useIsAssistantTask } from "@/hooks/epic/use-is-assistant-task";
import { useStreamSyncingSpell } from "@/hooks/sync/use-stream-syncing-spell";
import { SURFACE_SYNC_RANK } from "@/stores/sync/surface-sync-store";
import { NO_STREAM_SYNCING_SPELL } from "@/lib/sync/stream-syncing-state";
import "@/components/layout/shell/mobile-shell-touch-targets.css";
import type { HostRpcRegistry } from "@/lib/host";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import {
  CHAT_TITLE_KIND_LABELS,
  type ChatTitleKind,
} from "@/lib/bots-in-tasks/chat-title-kind";
import { chatTitleKindIn } from "@/lib/bots-in-tasks/task-chat-census";

interface MobileCurrentTileBarProps {
  readonly epicId: string;
  /** The view (canvas) tab the tile is in. */
  readonly tabId: string;
  readonly tile: EpicCanvasTileRef;
  /**
   * Names the tile in the phone's header instead of in a row of its own: the
   * `bar` form's one tile, under the phone header.
   */
  readonly inHeader: boolean;
  /**
   * Opens the task's drawer for this tile, from the Switch tab control and from
   * the tile's name. `null` in the phone's `bar` form, where the app header's
   * trigger opens it and the bar is a label.
   */
  readonly onSwitch: (() => void) | null;
  /** Hands over the leading edge of the bar (`TileBarLeadingSlotContext`). */
  readonly onLeadingSlotElement:
    | ((element: HTMLDivElement | null) => void)
    | undefined;
  /** Hands over the place for a tile's own few controls (`TileBarSlotContext`). */
  readonly onSlotElement?: (element: HTMLDivElement | null) => void;
  /** What the pane's header carries past the tile's own controls. */
  readonly trailing: ReactNode;
  /** Only the engaged pane contributes navigation to the shared rail. */
  readonly railEngaged?: boolean | undefined;
}

/**
 * The row naming the tile on screen: live icon, the display title, and - for a
 * tile whose content has an outline - the minimap button at the trailing edge.
 * It is also what reports a chat's stream to the app shell, so it renders in
 * every form of level 2.
 *
 * In the `bar` form under the phone's header it draws no row: the header names
 * the tile, and the name opens the task's open tabs. In the `bar` form under
 * the desktop chrome it is the tile bar, with no BETWEEN-tile navigation; the
 * minimap moves within the tile already on screen. A tap on the title does
 * nothing, because a tap on this bar is almost always a reach for the tile
 * below it; press and hold renames the tile in place, as the task title above
 * it does, for every kind with a name of its own and an editor's permission.
 *
 * Everywhere wider it is the pane's header, and the task's drawer is opened
 * from here for this tile: a Switch tab control past the minimap, and the name
 * itself. Renaming there stays in the drawer row's actions menu.
 *
 * Its icon and title are the tile's {@link MobileTileLabel}.
 */
export function MobileCurrentTileBar(props: MobileCurrentTileBarProps) {
  return (
    <MobileTileLabel epicId={props.epicId} tile={props.tile}>
      {(label) => <MobileCurrentTileBarBody {...props} label={label} />}
    </MobileTileLabel>
  );
}

function MobileCurrentTileBarBody(
  props: MobileCurrentTileBarProps & {
    readonly label: MobileTileLabelParts;
  },
) {
  const {
    epicId,
    tabId,
    tile,
    onSwitch,
    label,
    onLeadingSlotElement,
    onSlotElement,
  } = props;

  // A chat is the one tile kind whose own stream can be away while its content
  // stays on screen with nothing said about it. Terminals already overlay
  // theirs, a shell window already banners its own, and every artifact kind is
  // served by the Epic stream the outer strip covers. `null` for the rest, so
  // the hook is unconditional and simply resolves no session.
  const isChat = tile.type === "chat";
  const assistantTask = useIsAssistantTask(epicId);
  // The chat's kind names the sync indicator: Bot, Thread or Agent.
  const chatTitleKind = useMaybeEpicStore<ChatTitleKind>(
    (state) => (isChat ? chatTitleKindIn(state, tile.id) : "chat"),
    "chat",
  );
  const chatSync = useChatStreamSyncState(
    epicId,
    tile.id,
    isChat ? tile.hostId : null,
  );
  // Run the clock on THIS chat's outage whether or not the strip is drawn. The
  // suppression below hides the strip while the Epic's is speaking, and the
  // Epic's stream typically returns first: a clock that lived inside the hidden
  // strip would start over at that hand-off, so one continuous chat outage
  // would read as a fresh "Syncing…" a minute in, and would set its animation
  // running again past the bound the escalation exists to impose. Keyed on the
  // tile's host and id, so swiping to a different chat starts a new spell
  // instead of inheriting this one's verdict.
  const chatSpell = useStreamSyncingSpell({
    status: chatSync.status,
    hasContent: chatSync.hasContent,
    identity: `chat:${tile.hostId}:${tile.id}`,
  });
  // REPORTED, not rendered. The one indicator lives in the app shell, which
  // orders this against the session and Epic legs by rank - so there is no
  // suppression to coordinate here, and a hand-off changes what the indicator
  // says rather than which element says it.
  //
  // A non-chat tile publishes a spell that never runs. Its stream is either
  // covered by the Epic's report (every artifact kind), or already narrated by
  // the tile itself (a terminal's overlay, a shell window's banner).
  usePublishSurfaceSync({
    // Host-scoped: a chat id is host-minted, so the same id names a different
    // conversation on another machine.
    key: `chat:${tile.hostId}:${tile.id}`,
    rank: SURFACE_SYNC_RANK.chat,
    label: CHAT_TITLE_KIND_LABELS[chatTitleKind],
    spell: isChat ? chatSpell : NO_STREAM_SYNCING_SPELL,
    wake: isChat ? chatSync.wake : null,
  });

  useRecordTitleWriteThrough(tile, epicId, tabId, label.saveableTitle);
  if (props.inHeader) {
    return (
      <MobileFrontTabInHeader
        epicId={epicId}
        tabId={tabId}
        tile={tile}
        icon={label.icon}
        title={label.title}
        titlePending={label.titlePending}
        terminalControl={label.terminalControl}
        terminalHostClient={label.terminalHostClient}
      />
    );
  }
  // The assistant's own chat: its avatar opens the bot's settings.
  const hasAvatarMenu = assistantTask && isChat && chatTitleKind === "bot";
  const icon = hasAvatarMenu ? null : label.icon;
  const chatId = tileChatId(tile);
  return (
    <TileBarFrame
      pane={onSwitch !== null}
      content={
        <>
          <div
            ref={onLeadingSlotElement}
            className="flex shrink-0 items-center empty:hidden"
          />
          {hasAvatarMenu ? (
            <BotAvatarMenu
              epicId={epicId}
              tile={tile}
              size="default"
              align="start"
            />
          ) : null}
          {onSwitch === null ? (
            <>
              {icon}
              {label.titlePending ? (
                <MobileTileTitleText title="" pending />
              ) : (
                <MobileTileTitleField
                  // Per tile: a draft must never commit to the tile selected next.
                  key={tile.instanceId}
                  epicId={epicId}
                  tabId={tabId}
                  tile={tile}
                  title={label.title}
                  terminalControl={label.terminalControl}
                  terminalHostClient={label.terminalHostClient}
                  className={MOBILE_TITLE_CLASS}
                />
              )}
            </>
          ) : (
            <PaneTitleButton
              onSwitch={onSwitch}
              icon={icon}
              title={label.title}
              titlePending={label.titlePending}
            />
          )}
          <div
            ref={onSlotElement}
            className="flex shrink-0 items-center gap-1 empty:hidden"
          />
          <MobileTileActions {...props} />
          {props.trailing}
        </>
      }
    >
      {/* The `bar` form under the desktop chrome has no phone header to draw
          the task's drawer, which the edge swipe and a comment tap open, so
          the bar draws it. */}
      {onSwitch === null ? (
        <MobileTaskPanelDrawer
          epicId={epicId}
          tabId={tabId}
          slot="primary"
          frontInstanceId={tile.instanceId}
          frontChat={
            chatId === null
              ? null
              : { chatId, hostId: tile.hostId, instanceId: tile.instanceId }
          }
        />
      ) : null}
    </TileBarFrame>
  );
}
export function TileBarFrame({
  pane,
  children,
  content,
}: {
  readonly pane: boolean;
  readonly children?: ReactNode;
  readonly content: ReactNode;
}) {
  return (
    <div
      data-mobile-shell-touch-scope=""
      className="shrink-0 border-b border-canvas-border/70 bg-canvas"
    >
      {children}
      <div
        data-testid={
          !pane ? "mobile-current-tile-bar" : "mobile-tile-pane-header"
        }
        className="flex min-h-11 w-full items-center gap-2 px-3"
      >
        {content}
      </div>
    </div>
  );
}

export function MobileTileActions(props: {
  readonly tabId: string;
  readonly tile: EpicCanvasTileRef;
  readonly railEngaged?: boolean | undefined;
  /** No control in bar mode. Reserve the button while its drawer is unavailable. */
  readonly onSwitch: (() => void) | null | undefined;
}): ReactNode {
  const { tabId, tile, onSwitch, railEngaged } = props;
  const rail = useMobileHeaderStore((state) =>
    state.railSlot?.dataset.tabId === tabId ? state.railSlot : null,
  );
  if (useLandingHeaderHidden(tile.instanceId)) return null;
  const actions = (
    <>
      <ContentMinimapButton tileInstanceId={tile.instanceId} />
      {onSwitch === null ? null : (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Switch tab"
          data-testid="mobile-tile-switch-button"
          className="shrink-0"
          disabled={onSwitch === undefined}
          onClick={onSwitch}
        >
          <SquareStack aria-hidden="true" />
        </Button>
      )}
    </>
  );

  if (rail === null || railEngaged === undefined) return actions;
  return railEngaged ? createPortal(actions, rail, tile.instanceId) : null;
}

/**
 * The bar's title, renamed in place on a hold ({@link useTileTitleRename}).
 * Its own component so the pane header, which never renames, reads none of it.
 */
function MobileTileTitleField(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly tile: EpicCanvasTileRef;
  readonly title: string;
  readonly terminalControl: TerminalTabControl | null;
  readonly terminalHostClient: HostClient<HostRpcRegistry> | null;
  readonly className: string;
}) {
  const { editable, commit, editor, isBlocked } = useTileTitleRename(props);
  return (
    <InlineTitleField
      value={props.title}
      editable={editable}
      onCommit={commit}
      isBlocked={isBlocked}
      editor={editor}
      inputLabel="Tab title"
      testId="mobile-current-tile-title"
      className={props.className}
    />
  );
}

const MOBILE_TITLE_CLASS =
  "min-w-0 flex-1 truncate text-ui-sm font-medium text-foreground";

export function MobileTileTitleText(p: {
  readonly title: string;
  readonly pending?: boolean;
  readonly inline?: boolean;
}): ReactNode {
  if (!p.pending) {
    return (
      <span
        data-testid="mobile-current-tile-title"
        className={MOBILE_TITLE_CLASS}
      >
        {p.title}
      </span>
    );
  }
  return (
    <span
      data-slot="skeleton"
      data-testid="mobile-current-tile-title"
      aria-busy="true"
      className={
        p.inline
          ? "inline-flex h-5 min-w-0 items-center"
          : "inline-flex h-5 min-w-0 flex-1 items-center"
      }
    >
      <span
        aria-hidden="true"
        className="h-3.5 w-24 max-w-full animate-pulse rounded-sm bg-foreground/10"
      />
      <span className="sr-only">Loading chat</span>
    </span>
  );
}

export function PaneTitleButton(props: {
  readonly onSwitch: (() => void) | undefined;
  readonly icon: ReactNode;
  readonly title: string;
  readonly titlePending?: boolean;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      data-testid="mobile-tile-title-trigger"
      // `shrink` undoes the button's own `shrink-0`, and the cap gives a
      // long name a width to truncate at, so what trails it stays in the
      // row.
      className="mr-auto min-w-0 max-w-full shrink justify-start disabled:opacity-100"
      disabled={props.onSwitch === undefined}
      onClick={props.onSwitch}
    >
      {props.icon}
      <MobileTileTitleText title={props.title} pending={props.titlePending} />
    </Button>
  );
}
