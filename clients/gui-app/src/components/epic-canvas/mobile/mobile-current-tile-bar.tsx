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
import type { TerminalTabControl } from "@/components/epic-canvas/canvas/use-terminal-tab-control";
import { InlineTitleField } from "@/components/epic-canvas/mobile/inline-title-field";
import { useTileTitleRename } from "@/components/epic-canvas/mobile/use-tile-title-rename";
import { Button } from "@/components/ui/button";
import { SquareStack } from "lucide-react";
import { usePublishChatSync } from "@/components/epic-canvas/mobile/use-publish-tile-sync";
import "@/components/layout/shell/mobile-shell-touch-targets.css";
import type { HostRpcRegistry } from "@/lib/host";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";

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
  const { epicId, tabId, tile, onSwitch, label, onSlotElement } = props;

  usePublishChatSync(epicId, tile);

  if (props.inHeader) {
    return (
      <MobileFrontTabInHeader
        epicId={epicId}
        tabId={tabId}
        tile={tile}
        icon={label.icon}
        title={label.title}
        terminalControl={label.terminalControl}
        terminalHostClient={label.terminalHostClient}
      />
    );
  }
  const { icon } = label;
  const titleClassName =
    "min-w-0 flex-1 truncate text-ui-sm font-medium text-foreground";
  const chatId = tileChatId(tile);
  return (
    <div
      data-mobile-shell-touch-scope=""
      className="shrink-0 border-b border-canvas-border/70 bg-canvas"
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
      <div
        data-testid={
          onSwitch === null
            ? "mobile-current-tile-bar"
            : "mobile-tile-pane-header"
        }
        className="flex min-h-11 w-full items-center gap-2 px-3"
      >
        {onSwitch === null ? (
          <>
            {icon}
            <MobileTileTitleField
              // Per tile: a draft must never commit to the tile selected next.
              key={tile.instanceId}
              epicId={epicId}
              tabId={tabId}
              tile={tile}
              title={label.title}
              terminalControl={label.terminalControl}
              terminalHostClient={label.terminalHostClient}
              className={titleClassName}
            />
          </>
        ) : (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-testid="mobile-tile-title-trigger"
            // `shrink` undoes the button's own `shrink-0`, and the cap gives a
            // long name a width to truncate at, so what trails it stays in the
            // row.
            className="mr-auto min-w-0 max-w-full shrink justify-start"
            onClick={onSwitch}
          >
            {icon}
            <span
              data-testid="mobile-current-tile-title"
              className={titleClassName}
            >
              {label.title}
            </span>
          </Button>
        )}
        <div
          ref={onSlotElement}
          className="flex shrink-0 items-center gap-1 empty:hidden"
        />
        <MobileTileActions {...props} />
        {props.trailing}
      </div>
    </div>
  );
}

function MobileTileActions(props: MobileCurrentTileBarProps): ReactNode {
  const { tabId, tile, onSwitch, railEngaged } = props;
  const rail = useMobileHeaderStore((state) =>
    state.railSlot?.dataset.tabId === tabId ? state.railSlot : null,
  );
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
  const { editable, commit } = useTileTitleRename(props);
  return (
    <InlineTitleField
      value={props.title}
      editable={editable}
      onCommit={commit}
      inputLabel="Tab title"
      testId="mobile-current-tile-title"
      className={props.className}
    />
  );
}
