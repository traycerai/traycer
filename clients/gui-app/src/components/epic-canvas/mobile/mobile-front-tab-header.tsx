import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, LayoutList } from "lucide-react";
import type { TerminalTabControl } from "@/components/epic-canvas/canvas/use-terminal-tab-control";
import { MobileTileTitleText } from "@/components/epic-canvas/mobile/mobile-current-tile-bar";
import { InlineTitleInput } from "@/components/epic-canvas/mobile/inline-title-field";
import { MobileOpenTabsMenu } from "@/components/epic-canvas/mobile/mobile-open-tabs-menu";
import { MobileTaskPanelDrawer } from "@/components/epic-canvas/mobile/mobile-task-panel-drawer";
import { tileChatId } from "@/components/epic-canvas/mobile/mobile-tile-selection";
import { useTabPresented } from "@/components/epic-canvas/mobile/use-tab-presented";
import { useTileTitleRename } from "@/components/epic-canvas/mobile/use-tile-title-rename";
import { Button } from "@/components/ui/button";
import { useLongPress } from "@/hooks/ui/use-long-press";
import type { HostRpcRegistry } from "@/lib/host";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { useMobileHeaderStore } from "@/stores/layout/mobile-header-store";
import { useMobileTaskPanelStore } from "@/stores/layout/mobile-task-panel-store";

/**
 * The tab in front, named in the phone's header in place of the task's name,
 * and after the bell the button for the task's panel. Drawn from inside the
 * task, so both read its state, and placed through the header's two slots
 * while this tab is the surface on screen. A tap on the name opens the task's
 * open tabs ({@link MobileOpenTabsMenu}), and a hold renames the tab in place;
 * the panel is a drawer ({@link MobileTaskPanelDrawer}), which holds what
 * else the task offers, the front chat's Detailed view included.
 */
export function MobileFrontTabInHeader(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly tile: EpicCanvasTileRef;
  /** The tile's own icon, for a tile that is not a bot's chat or a thread. */
  readonly icon: ReactNode;
  readonly title: string;
  readonly titlePending?: boolean;
  readonly terminalControl: TerminalTabControl | null;
  readonly terminalHostClient: HostClient<HostRpcRegistry> | null;
}): ReactNode {
  const { epicId, tabId, tile } = props;
  const registerFrontTab = useMobileHeaderStore(
    (state) => state.registerFrontTab,
  );
  const unregisterFrontTab = useMobileHeaderStore(
    (state) => state.unregisterFrontTab,
  );
  useEffect(() => {
    registerFrontTab(tabId);
    return () => {
      unregisterFrontTab(tabId);
    };
  }, [registerFrontTab, tabId, unregisterFrontTab]);
  const presented = useTabPresented(tabId);
  const titleSlot = useMobileHeaderStore((state) => state.frontTabSlot);
  const actionsSlot = useMobileHeaderStore((state) => state.taskActionsSlot);
  if (!presented) return null;
  const chatId = tileChatId(tile);
  return (
    <>
      {titleSlot === null
        ? null
        : createPortal(
            <FrontTabButton
              // Per tile: a draft must never commit to the tile in front next.
              key={tile.instanceId}
              epicId={epicId}
              tabId={tabId}
              tile={tile}
              icon={props.icon}
              title={props.title}
              titlePending={props.titlePending}
              terminalControl={props.terminalControl}
              terminalHostClient={props.terminalHostClient}
            />,
            titleSlot,
          )}
      {actionsSlot === null
        ? null
        : createPortal(<TaskPanelButton tabId={tabId} />, actionsSlot)}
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
    </>
  );
}

/**
 * The name of the tab in front: a tap opens the task's open tabs, and a hold
 * renames the tab in place, as the tile bar's title does where the header
 * does not carry it (#4588).
 */
function FrontTabButton(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly tile: EpicCanvasTileRef;
  readonly icon: ReactNode;
  readonly title: string;
  readonly titlePending?: boolean;
  readonly terminalControl: TerminalTabControl | null;
  readonly terminalHostClient: HostClient<HostRpcRegistry> | null;
}): ReactNode {
  const { title } = props;
  const pending = props.titlePending === true;
  const rename = useTileTitleRename(props);
  const canEdit = rename.editable && !pending;
  const { isOpen: editing, refusedDraft, setOpen } = rename.editor;
  const [menuOpen, setMenuOpen] = useState(false);
  // A press that began on the name while the menu was shut. The open menu
  // takes the page's presses, so a click with none before it is the one that
  // shut the menu, and must not open it again.
  const pressed = useRef(false);
  const longPress = useLongPress({
    onLongPress: () => {
      setMenuOpen(false);
      setOpen(true);
    },
    disabled: !canEdit || editing,
    acceptsMouse: true,
    acceptsPen: false,
  });
  const { icon } = props;
  if (editing && !pending) {
    return (
      <div className="flex min-h-9 min-w-0 flex-1 items-center gap-1.5 px-2.5">
        {icon}
        <InlineTitleInput
          value={title}
          draft={refusedDraft}
          onCommit={rename.commit}
          isBlocked={rename.isBlocked}
          onEnd={() => {
            setOpen(false);
          }}
          inputLabel="Tab title"
          testId="mobile-front-tab-title"
          className="min-w-0 flex-1 truncate font-semibold text-foreground"
        />
      </div>
    );
  }
  return (
    <MobileOpenTabsMenu
      epicId={props.epicId}
      tabId={props.tabId}
      // A name that renames opens its menu on the tap that ends, not on the
      // press that starts: the press may become the hold.
      control={{ open: menuOpen, onOpenChange: setMenuOpen }}
      trigger={
        <Button
          type="button"
          variant="ghost"
          aria-label={`${pending ? "Loading chat" : title}, switch tab`}
          data-testid="mobile-front-tab"
          // The platform's own hold (the iOS callout, a text selection) stays off
          // a button already, so the hold is the name's own.
          className="min-w-0 flex-1 shrink justify-start"
          onPointerDown={(event) => {
            if (!canEdit) return;
            longPress.handlers.onPointerDown(event);
            pressed.current = true;
            // Keeps the menu's own trigger from opening it on the press.
            event.preventDefault();
          }}
          onPointerMove={longPress.handlers.onPointerMove}
          onPointerUp={longPress.handlers.onPointerUp}
          onPointerCancel={longPress.handlers.onPointerCancel}
          // A press that leaves the name is abandoned: its release lands
          // elsewhere, where the hold would never hear of it.
          onPointerLeave={() => {
            longPress.cancel();
            pressed.current = false;
          }}
          onClick={() => {
            if (!canEdit) return;
            const tapped = pressed.current;
            pressed.current = false;
            if (longPress.consumedTap() || !tapped) return;
            setMenuOpen(true);
          }}
        >
          {icon}
          {pending ? (
            <MobileTileTitleText title="" pending inline />
          ) : (
            <span className="min-w-0 truncate font-semibold text-foreground">
              {title}
            </span>
          )}
          <ChevronDown
            className="size-3.5 shrink-0 text-muted-foreground"
            aria-hidden
          />
        </Button>
      }
    />
  );
}

/** Opens the task's panel. */
function TaskPanelButton(props: { readonly tabId: string }): ReactNode {
  const setOpen = useMobileTaskPanelStore((state) => state.setOpen);
  return (
    <Button
      type="button"
      variant="muted"
      size="icon-touch"
      aria-label="Show what is in this task"
      data-testid="mobile-task-panel-button"
      className="shrink-0"
      onClick={() => {
        setOpen(props.tabId, true);
      }}
    >
      <LayoutList className="size-4" />
    </Button>
  );
}
