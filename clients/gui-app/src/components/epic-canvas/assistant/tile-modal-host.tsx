import { use, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, XIcon } from "lucide-react";
import { InTileModalContext } from "@/components/epic-canvas/assistant/in-tile-modal-context";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { ActiveTabBody } from "@/components/epic-canvas/canvas/tab-group-view";
import { holdsItselfReadOnly } from "@/components/epic-canvas/canvas/tile-read-only";
import { MobileTerminalKeyBar } from "@/components/epic-canvas/mobile/mobile-terminal-key-bar";
import { MobileTileLabel } from "@/components/epic-canvas/mobile/mobile-tile-label";
import { TileBarSlotContext } from "@/components/epic-canvas/mobile/tile-bar-slot-context";
import { TileDockContext } from "@/components/epic-canvas/mobile/tile-dock-context";
import {
  coveredByBrowserKeyboard,
  useHasChildren,
} from "@/components/epic-canvas/mobile/tile-foot";
import { PanePortalContainerContext } from "@/components/epic-tabs/pane-visibility-context";
import { ContentMinimapButton } from "@/components/minimap/content-minimap-button";
import { isHostSwitcherListInteraction } from "@/components/settings/host-scope/host-switcher-portal";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog";
import { useLeaderScopeAbsorber } from "@/hooks/keybindings/use-leader-scope-absorber";
import { KEYBOARD_FOCUS_OWNER_PROPS } from "@/hooks/ui/use-keyboard-focus-layout";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { useNativeKeyboardOpen } from "@/hooks/ui/use-native-keyboard-open";
import { useVirtualKeyboardInset } from "@/hooks/ui/use-virtual-keyboard-inset";
import {
  browserGuestCssModalAnchorName,
  browserGuestDialogContainer,
  browserGuestTileOf,
} from "@/lib/browser-view/guest/persistent-browser-guest-host";
import { backInTileModal, closeTileModal } from "@/lib/canvas/close-tile-modal";
import { TILE_MODAL_PROPS } from "@/lib/canvas/tile-modal-dom";
import { MobileTileOpenTargetContext } from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import { LEADER_SCOPE_TILE_MODAL } from "@/lib/keybindings/leader-scope";
import { EpicSessionPresentationContext } from "@/lib/registries/epic-session-registry";
import { DialogOverlayBoundaryContext } from "@/providers/dialog-overlay-boundary-context";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  tileModalView,
  type TileModalView,
} from "@/stores/epics/canvas/tile-modal";
import "@/components/layout/shell/mobile-shell-touch-targets.css";

interface TileModalHostProps {
  readonly epicId: string;
  readonly tabId: string;
}

/**
 * Shows the tile of a tab's modal (`modalCanvasByTabId`) over the tab's canvas:
 * most of the window, and the whole of a phone's screen. A tile opened from
 * inside takes the place of the one on show, and Back returns to it. Closing
 * closes them all, onto a canvas that was never unmounted.
 */
export function TileModalHost(props: TileModalHostProps): ReactNode {
  const { tabId } = props;
  const canvas = useEpicCanvasStore((state) => state.modalCanvasByTabId[tabId]);
  const view = useMemo(() => tileModalView(canvas), [canvas]);
  return view === null ? null : <TileModal {...props} view={view} />;
}

function TileModal(
  props: TileModalHostProps & { readonly view: TileModalView },
): ReactNode {
  const { epicId, tabId, view } = props;
  const onPhone = useIsMobileViewport();
  // The scroll lock lets a wheel through only inside the dialog, and what a
  // tile floats has to paint over it, so both portal into it. A browser's page
  // is painted over the dialog, so what its bar opens goes after the page.
  const [content, setContent] = useState<HTMLElement | null>(null);
  const [floats, setFloats] = useState<HTMLElement | null>(null);
  const [barSlot, setBarSlot] = useState<HTMLElement | null>(null);
  const [portalContainer] = useState(browserGuestDialogContainer);
  const frame = useRef<HTMLDivElement | null>(null);
  useLeaderScopeAbsorber(true, LEADER_SCOPE_TILE_MODAL);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) closeTileModal(tabId);
      }}
    >
      <DialogContent
        ref={setContent}
        appearance="screen"
        portalContainer={portalContainer}
        showCloseButton={false}
        aria-describedby={undefined}
        data-testid="tile-modal"
        data-leader-scope={LEADER_SCOPE_TILE_MODAL}
        {...TILE_MODAL_PROPS}
        // The tile takes the focus, not the header's first button, unless a
        // part of it already has.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          if (frame.current?.contains(document.activeElement) !== true) {
            frame.current?.focus({ preventScroll: true });
          }
        }}
        onInteractOutside={(event) => {
          if (
            isHostSwitcherListInteraction(event.target) ||
            isPageOf(content, event.target)
          ) {
            event.preventDefault();
          }
        }}
      >
        <DialogOverlayBoundaryContext
          value={view.tile.type === "browser-session" ? null : content}
        >
          <PanePortalContainerContext value={floats}>
            <div className="task-ground-scope canvas-token-scope flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl bg-canvas text-canvas-foreground max-md:rounded-none">
              <div
                data-mobile-shell-touch-scope=""
                className="flex min-h-11 shrink-0 items-center gap-2 border-b border-canvas-border/70 px-3"
              >
                {view.canGoBack ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Back"
                    onClick={() => backInTileModal(tabId)}
                  >
                    <ArrowLeft aria-hidden />
                  </Button>
                ) : null}
                <MobileTileLabel
                  key={view.tile.instanceId}
                  epicId={epicId}
                  tile={view.tile}
                >
                  {(label) => (
                    <>
                      {label.icon}
                      <DialogTitle
                        size="sm"
                        className="min-w-0 flex-1 truncate"
                      >
                        {label.title}
                      </DialogTitle>
                    </>
                  )}
                </MobileTileLabel>
                <div
                  ref={setBarSlot}
                  className="flex shrink-0 items-center gap-1 empty:hidden"
                />
                {onPhone ? (
                  <ContentMinimapButton tileInstanceId={view.tile.instanceId} />
                ) : null}
                <DialogClose asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Close"
                  >
                    <XIcon aria-hidden />
                  </Button>
                </DialogClose>
              </div>
              <div
                ref={frame}
                data-group-id={view.paneId}
                data-active="true"
                tabIndex={-1}
                style={{ anchorName: browserGuestCssModalAnchorName(tabId) }}
                className="flex min-h-0 flex-1 flex-col outline-none"
              >
                {onPhone ? (
                  <TileBarSlotContext value={barSlot}>
                    <PhoneModalTile
                      key={view.tile.instanceId}
                      epicId={epicId}
                      tabId={tabId}
                      view={view}
                    />
                  </TileBarSlotContext>
                ) : (
                  <ModalTile
                    key={view.tile.instanceId}
                    epicId={epicId}
                    tabId={tabId}
                    view={view}
                  />
                )}
              </div>
            </div>
            <div ref={setFloats} />
          </PanePortalContainerContext>
        </DialogOverlayBoundaryContext>
      </DialogContent>
    </Dialog>
  );
}

/** Whether `target` is the live page of a browser tile shown in `content`. */
function isPageOf(
  content: HTMLElement | null,
  target: EventTarget | null,
): boolean {
  if (content === null || !(target instanceof Element)) return false;
  return content.contains(browserGuestTileOf(target));
}

interface ModalTileProps {
  readonly epicId: string;
  readonly tabId: string;
  readonly view: TileModalView;
}

/** The tile, framed as a pane frames its tab, so the app's keys find it. */
function ModalTile(props: ModalTileProps): ReactNode {
  const { epicId, tabId, view } = props;
  const { tile } = view;
  const presentation = use(EpicSessionPresentationContext);
  const readOnly = presentation !== null && presentation.kind !== "ready";
  return (
    <div
      data-tab-instance-id={tile.instanceId}
      data-selected="true"
      tabIndex={-1}
      className="relative min-h-0 flex-1 overflow-clip"
      inert={readOnly ? !holdsItselfReadOnly(tile.type) : undefined}
      {...(tile.type === "terminal" ? KEYBOARD_FOCUS_OWNER_PROPS : null)}
    >
      <InTileModalContext value>
        <TabBodySelectedContext value>
          <ActiveTabBody
            activeTab={tile}
            epicId={epicId}
            groupId={view.paneId}
            tabId={tabId}
            selected
            globallyActive
            hosted={false}
          />
        </TabBodySelectedContext>
      </InTileModalContext>
    </div>
  );
}

/**
 * The tile on a phone, over what a phone's tile keeps at its foot: the row a
 * comment is written in, and a terminal's keys.
 */
function PhoneModalTile(props: ModalTileProps): ReactNode {
  const { tabId, view } = props;
  const isTerminal = view.tile.type === "terminal";
  // State, not a ref: what is portalled into it is published during render.
  const [dock, setDock] = useState<HTMLElement | null>(null);
  const dockFilled = useHasChildren(dock);
  const keyboardInset = useVirtualKeyboardInset();
  const nativeKeyboardOpen = useNativeKeyboardOpen();
  const coveredPx = coveredByBrowserKeyboard(
    isTerminal || dockFilled,
    keyboardInset,
  );
  const openTarget = useMemo(
    () => ({ tabId, slot: "primary" as const }),
    [tabId],
  );
  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      style={coveredPx > 0 ? { paddingBottom: coveredPx } : undefined}
    >
      <MobileTileOpenTargetContext value={openTarget}>
        <TileDockContext value={dock}>
          <ModalTile {...props} />
        </TileDockContext>
      </MobileTileOpenTargetContext>
      <div
        ref={setDock}
        data-mobile-shell-touch-scope=""
        className="shrink-0 bg-popover text-popover-foreground not-empty:border-t not-empty:pb-[calc(max(0px,var(--safe-area-inset-bottom)-var(--keyboard-inset))+0.5rem)]"
      />
      {isTerminal ? (
        <MobileTerminalKeyBar
          instanceId={view.tile.instanceId}
          keyboardOpen={keyboardInset > 0 || nativeKeyboardOpen}
        />
      ) : null}
    </div>
  );
}
