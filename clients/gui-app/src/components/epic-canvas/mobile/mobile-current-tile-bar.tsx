import type { ReactNode } from "react";
import { ContentMinimapButton } from "@/components/minimap/content-minimap-button";
import { MobileFrontTabInHeader } from "@/components/epic-canvas/mobile/mobile-front-tab-header";
import {
  MobileTileLabel,
  type MobileTileLabelParts,
} from "@/components/epic-canvas/mobile/mobile-tile-label";
import type { TerminalTabControl } from "@/components/epic-canvas/canvas/use-terminal-tab-control";
import { useRenameCanvasTab } from "@/components/epic-canvas/canvas/use-rename-canvas-tab";
import { InlineTitleField } from "@/components/epic-canvas/mobile/inline-title-field";
import { tileRenameKind } from "@/components/epic-canvas/mobile/use-switcher-rename";
import { Button } from "@/components/ui/button";
import { SquareStack } from "lucide-react";
import { useChatWriteRoute } from "@/hooks/epic/use-chat-write-route";
import { useTerminalRenameFor } from "@/hooks/terminal/use-terminal-rename-for-mutation";
import { useChatStreamSyncState } from "@/hooks/chats/use-chat-stream-sync-state";
import { usePublishSurfaceSync } from "@/hooks/sync/use-publish-surface-sync";
import { useStreamSyncingSpell } from "@/hooks/sync/use-stream-syncing-spell";
import { SURFACE_SYNC_RANK } from "@/stores/sync/surface-sync-store";
import { NO_STREAM_SYNCING_SPELL } from "@/lib/sync/stream-syncing-state";
import "@/components/layout/shell/mobile-shell-touch-targets.css";
import { useEpicNodeHostId, useEpicPermissionRole } from "@/lib/epic-selectors";
import { isEditableRole } from "@/lib/epic-permissions";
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
   * Opens the task's list for this tile, from the Switch tab control and from
   * the tile's name. `null` in the phone's `bar` form, where the app header's
   * trigger opens it and the bar is a label.
   */
  readonly onSwitch: (() => void) | null;
  /** What the pane's header carries past the tile's own controls. */
  readonly trailing: ReactNode;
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
 * Everywhere wider it is the pane's header, and the sheet is opened from here:
 * a Switch tab control past the minimap, and the name itself. Renaming there
 * stays in the sheet row's actions menu.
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
  const { epicId, tabId, tile, onSwitch, trailing, label } = props;

  // A chat is the one tile kind whose own stream can be away while its content
  // stays on screen with nothing said about it. Terminals already overlay
  // theirs, a shell window already banners its own, and every artifact kind is
  // served by the Epic stream the outer strip covers. `null` for the rest, so
  // the hook is unconditional and simply resolves no session.
  const isChat = tile.type === "chat";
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
    label: "Chat",
    spell: isChat ? chatSpell : NO_STREAM_SYNCING_SPELL,
    wake: isChat ? chatSync.wake : null,
  });

  if (props.inHeader) {
    return (
      <MobileFrontTabInHeader
        epicId={epicId}
        tabId={tabId}
        tile={tile}
        icon={label.icon}
        title={label.title}
      />
    );
  }
  const { icon } = label;
  const titleClassName =
    "min-w-0 flex-1 truncate text-ui-sm font-medium text-foreground";

  return (
    <div
      data-mobile-shell-touch-scope=""
      className="shrink-0 border-b border-canvas-border/70 bg-canvas"
    >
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
        {trailing}
      </div>
    </div>
  );
}

/**
 * The bar's title, renamed in place on a hold: the canvas tab rename for agents
 * and artifacts, the host authority for a raw terminal (nothing while it is
 * still deciding, the legacy `terminal.rename` only off a capable host). Its
 * own component so the pane header, which never renames, reads none of it.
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
  const { epicId, tabId, tile, terminalControl, terminalHostClient } = props;
  const canMutate = isEditableRole(useEpicPermissionRole());
  // A chat the host's chat store cannot address must not become EDITABLE:
  // refusing at commit would discard what was typed. A same-id row on another
  // host cannot decide this tile's editability; its owning host validates.
  const projectedHostId = useEpicNodeHostId(tile.id);
  const matchesProjection =
    projectedHostId === null || projectedHostId === tile.hostId;
  const chatWriteRoute = useChatWriteRoute(
    tile.type === "chat" && matchesProjection,
    tile.id,
  );
  const terminalRenamable =
    terminalControl === null ||
    terminalControl.mode === "legacy" ||
    (terminalControl.mode === "capable" && terminalControl.canMutate);
  const rename = useRenameCanvasTab(epicId, tabId);
  const { mutate: renameLegacyTerminal } =
    useTerminalRenameFor(terminalHostClient);
  const commit = (next: string): void => {
    if (tile.type !== "terminal") {
      rename(tile, next);
      return;
    }
    if (terminalControl?.mode === "capable") {
      terminalControl.rename(next);
      return;
    }
    if (terminalControl?.mode === "unknown") return;
    renameLegacyTerminal({ sessionId: tile.id, title: next });
  };
  const editable =
    tileRenameKind(tile) !== null &&
    canMutate &&
    chatWriteRoute !== "unavailable" &&
    terminalRenamable;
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
