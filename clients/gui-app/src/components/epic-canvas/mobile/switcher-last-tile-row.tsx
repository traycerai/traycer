import { useChatTitleOwner } from "@/lib/chats/chat-open-expectations";
import type { ReactNode } from "react";
import { ChatsAheadScope } from "@/components/epic-canvas/chats-ahead-scope";
import { TileStatusIcon } from "@/components/epic-canvas/canvas/tab-strip";
import { SwitcherListRow } from "@/components/epic-canvas/mobile/switcher-list-row";
import { useMobileTileReading } from "@/components/epic-canvas/mobile/use-mobile-tile-level2-form";
import type { MobileTileSelection } from "@/components/epic-canvas/mobile/mobile-tile-selection";
import { useEpicNestedFocusNavigation } from "@/hooks/epic/use-epic-nested-focus-navigation";
import { useEpicTabDisplayTitle } from "@/lib/epic-selectors";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

/**
 * The second tile, while the width has no room for it, at the head of the list
 * whatever its category: the lists enumerate content, and a tile with no row
 * there (a diff, a file) would otherwise be out of reach after a rotation.
 * Choosing it trades places with the current tile, so the same two come back
 * side by side when the width does.
 *
 * It brings back that exact tab, by its pane and instance, not the first tab
 * showing the same content: a task can hold two copies, and the trade must
 * leave the row's tile in front. The trade happens only once that tab is in
 * front; a tab closed meanwhile clears the slot instead, so the row goes.
 */
export function SwitcherLastTileRow(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly onClose: () => void;
}): ReactNode {
  const { epicId, tabId, onClose } = props;
  const { primary, secondary, tiles } = useMobileTileReading(tabId);
  if (secondary === null || tiles === 2) return null;
  return (
    <ChatsAheadScope>
      <SwitcherLastTileRowBody
        epicId={epicId}
        tabId={tabId}
        current={primary}
        last={secondary}
        onClose={onClose}
      />
    </ChatsAheadScope>
  );
}

function SwitcherLastTileRowBody(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly current: MobileTileSelection | null;
  readonly last: MobileTileSelection;
  readonly onClose: () => void;
}): ReactNode {
  const { epicId, tabId, current, last, onClose } = props;
  const navigateNested = useEpicNestedFocusNavigation();
  const setSecondary = useEpicCanvasStore((s) => s.setMobileSecondaryTile);
  const titleOwner = useChatTitleOwner(
    last.ref.type === "chat"
      ? { epicId, chatId: last.ref.id, hostId: last.ref.hostId }
      : null,
    last.ref.instanceId,
    last.ref.type === "chat" ? last.ref.ownerUserId : undefined,
  );
  const title = useEpicTabDisplayTitle(
    {
      id: last.ref.id,
      name: last.ref.name,
      type: last.ref.type,
      hostId: last.ref.hostId,
      titleOwner,
    },
    epicId,
    null,
  );
  return (
    <div
      className="shrink-0 border-b border-canvas-border/70 p-1"
      data-testid="switcher-last-tile"
    >
      <SwitcherListRow
        icon={
          <TileStatusIcon
            epicId={epicId}
            tab={last.ref}
            titleGenerationPending={false}
          />
        }
        label={title.display}
        secondaryLabel="Last open"
        badge={null}
        active={false}
        actions={null}
        disabled={false}
        selectTestId="switcher-last-tile-select"
        onSelect={() => {
          const shown = navigateNested(
            epicId,
            tabId,
            () =>
              useEpicCanvasStore
                .getState()
                .prepareSetActiveTileTabFocusTarget(
                  tabId,
                  last.paneId,
                  last.ref.instanceId,
                ),
            "user",
          );
          if (
            shown?.paneId !== last.paneId ||
            shown.tileInstanceId !== last.ref.instanceId
          ) {
            setSecondary(tabId, null);
            return;
          }
          setSecondary(
            tabId,
            current === null
              ? null
              : { instanceId: current.ref.instanceId, transient: false },
          );
          onClose();
        }}
      />
    </div>
  );
}
