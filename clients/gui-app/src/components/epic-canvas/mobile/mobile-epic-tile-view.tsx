import { useLandingHeader } from "../first-landing-state";
import { useMobileEngagement } from "../first-chat-pending";
import { FirstChatControls, FirstChatPane } from "../first-chat-wait";
import { EpicSessionPresentationContext } from "@/lib/registries/epic-session-registry";
import {
  use,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { ActiveTabBody } from "@/components/epic-canvas/canvas/tab-group-view";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { PaneOpener } from "@/components/epic-canvas/canvas/pane-opener";
import { MobileCurrentTileBar } from "@/components/epic-canvas/mobile/mobile-current-tile-bar";
import { MobileTerminalKeyBar } from "@/components/epic-canvas/mobile/mobile-terminal-key-bar";
import { MobileEmptyPaneLevel2 } from "@/components/epic-canvas/mobile/mobile-empty-pane-level2";
import { MobileTabSwitcherMount } from "@/components/epic-canvas/mobile/mobile-tab-switcher-mount";
import { MobileTileChooserPane } from "@/components/epic-canvas/mobile/mobile-tile-chooser-pane";
import {
  MobilePrimaryTileClose,
  MobileSecondaryTileClose,
  MobileTileSplitButton,
} from "@/components/epic-canvas/mobile/mobile-tile-header-actions";
import {
  TileBarLeadingSlotContext,
  TileBarSlotContext,
  TileSlotContext,
} from "@/components/epic-canvas/mobile/tile-bar-slot-context";
import { TileDockContext } from "@/components/epic-canvas/mobile/tile-dock-context";
import { TileScreenContext } from "@/components/epic-canvas/mobile/tile-screen-context";
import { MobileTaskPanelDrawer } from "@/components/epic-canvas/mobile/mobile-task-panel-drawer";
import {
  tileChatId,
  type MobileTileSelection,
} from "@/components/epic-canvas/mobile/mobile-tile-selection";
import {
  useMobileTileReading,
  type MobileTileListForm,
} from "@/components/epic-canvas/mobile/use-mobile-tile-level2-form";
import { resolveHostedTileOwnership } from "@/components/epic-canvas/surface-host/hosted-tile-resolver";
import { usePaneVisible } from "@/components/epic-tabs/pane-visibility-context";
import { MobileDrawerTaskPaintReporter } from "@/components/layout/shell/mobile-drawer-history-gate";
import { isEpicArtifactKind } from "@/lib/artifacts/node-display";
import { holdsItselfReadOnly } from "@/components/epic-canvas/canvas/tile-read-only";
import type { MobileTileSlot } from "@/lib/canvas/tile-open/intent";
import { MobileTileOpenTargetContext } from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useEpicHostTransportStatus, useEpicShown } from "@/lib/epic-selectors";
import { usePublishSurfaceSync } from "@/hooks/sync/use-publish-surface-sync";
import { SURFACE_SYNC_RANK } from "@/stores/sync/surface-sync-store";
import { useStreamSyncingSpell } from "@/hooks/sync/use-stream-syncing-spell";
import {
  KEYBOARD_FOCUS_OWNER_PROPS,
  useShortKeyboardViewport,
} from "@/hooks/ui/use-keyboard-focus-layout";
import {
  endMobileQuestionEditingForTile,
  useMobileQuestionEditingForTile,
} from "@/hooks/ui/use-mobile-question-editing";
import { useShortLandscape } from "@/hooks/ui/use-short-landscape";
import { useVirtualKeyboardInset } from "@/hooks/ui/use-virtual-keyboard-inset";
import { useNativeKeyboardOpen } from "@/hooks/ui/use-native-keyboard-open";
import { isMobileApp } from "@/lib/mobile-app";
import { TakesSystemBackContext } from "@/lib/system-back-claims";
import { cn } from "@/lib/utils";
import { useEpicCanvas } from "@/stores/epics/canvas/store";
import { useEngagedMobileTileStore } from "@/stores/engaged-mobile-tile-store";
import { useMobileTaskPanelStore } from "@/stores/layout/mobile-task-panel-store";
import { useFillScreen } from "@/stores/layout/screen-filling-tile-store";
import { firstPaneId } from "@/stores/epics/canvas/tile-tree";
import type { TileLayoutNode } from "@/stores/epics/canvas/types";
import "@/components/layout/shell/mobile-shell-touch-targets.css";

interface MobileEpicTileViewProps {
  readonly epicId: string;
  readonly tabId: string;
}

/**
 * Phone (<768px) epic view: renders one canvas tile, or two side by side where
 * the width rule has room and the person has a second open, in place of the
 * desktop split canvas. The task's list is a drawer in every form:
 * opened from the app header on a phone, and from each tile's own header
 * everywhere wider, where a Split opens the second pane with the list in it
 * for the person to choose what reads beside the first. Mounted only from the
 * `useIsMobileViewport()` branch in
 * `TileCanvasLive` (non-null root), so the desktop tiling layer is never built
 * here. The first tile is chosen by `selectMobileTile`, which reads but never
 * writes the split tree; the second is named by its own slot in the same store,
 * off the persisted canvas.
 *
 * Each shown tile renders through the shared `ActiveTabBody` (identical
 * remote-deleted guard + `isActive` derivation as the desktop tab group),
 * wrapped in `TabBodySelectedContext value` because it is a shown surface. Pane
 * visibility still comes from `EpicTabHost`, so a hidden keep-alive epic pane
 * stays non-visible.
 *
 * v1 keep-alive tradeoff (user-approved): only the shown tiles mount, so
 * switching tiles remounts the body - chat scroll position and terminal
 * scrollback reset, though the host PTY session itself survives. A later
 * iteration can mount hidden sibling layers like `TabGroupView` if per-tile
 * view state must persist across switches.
 */
function useRepointReadOnly(): boolean {
  const presentation = use(EpicSessionPresentationContext);
  return presentation !== null && presentation.kind !== "ready";
}

export function MobileEpicTileView(props: MobileEpicTileViewProps) {
  const { epicId, tabId } = props;
  const readOnly = useRepointReadOnly();
  const canvas = useEpicCanvas(tabId);
  const reading = useMobileTileReading(tabId);
  const { form, splitFits, primary: selection } = reading;
  // A second tile the width has no room for keeps its slot: it comes back with
  // the width, and the list names it meanwhile.
  const secondary = reading.tiles === 2 ? reading.secondary : null;
  // Which tile the person last touched is the one the epic's focused surface
  // follows; with one tile on screen, it is that one.
  const { engagedSlot, setEngagedSlot } = useMobileEngagement(
    secondary !== null,
  );
  const chooser = useSplitChooser(secondary, splitFits);
  useHostedTileEngagement({
    tabId,
    primary: selection,
    secondary,
    onEngage: setEngagedSlot,
  });
  usePublishEngagedTile({
    tabId,
    engagedSlot,
    primary: selection,
    secondary,
  });
  // Must be called before the empty-pane early return (hooks are
  // unconditional); it is 0 everywhere except an overlay-keyboard browser.
  const keyboardInset = useVirtualKeyboardInset();
  // The installed app runs the keyboard in native-resize mode, where the
  // measured inset above is 0 even while the keyboard is up - the plugin-fed
  // native state is the only live "keyboard open" signal there.
  const nativeKeyboardOpen = useNativeKeyboardOpen();
  // The Epic's own leg, RAW. `useEpicConnectionStatus` is a lossy blend of this
  // and the host's cloud link (see `epic-sync-pill-state.ts`), and a cloud-only
  // drop is not this strip's subject: the canvas, the tab list and the sidebar
  // panels are all served by the GUI↔host stream, so that is the one whose
  // absence makes what they are showing stale.
  const epicTransportStatus = useEpicHostTransportStatus();
  const epicShown = useEpicShown();
  const paneVisible = usePaneVisible();
  // Before the empty-pane early return, like the insets above: hooks are
  // unconditional, and this one owns a clock that must not be re-timed by a
  // render path changing under it.
  const epicSpell = useStreamSyncingSpell({
    status: epicTransportStatus,
    hasContent: epicShown,
    identity: epicId,
  });
  // The session's own wake, not the app-wide one - this view always sits under
  // a live session, and the handle is what names this Epic's socket.
  const epicHandle = useMaybeOpenEpicHandle();
  const wakeEpicTransport = useCallback(() => {
    epicHandle?.wakeTransport();
  }, [epicHandle]);
  // REPORTED, not rendered. The one indicator lives in the app shell so it
  // neither moves nor restarts its animation when the surface speaking for it
  // changes; ordering against the session and chat legs is the store's rank.
  usePublishSurfaceSync({
    // Host-scoped: an epic id is host-minted, so the bare id names a different
    // Epic on another machine.
    key: `epic:${epicHandle?.hostId ?? "unresolved"}:${epicId}`,
    rank: SURFACE_SYNC_RANK.epic,
    label: "Task",
    spell: epicSpell,
    wake: epicHandle === null ? null : wakeEpicTransport,
  });

  // Non-null root with no resolvable tile = an empty pane (e.g. the user closed
  // the last tab). Desktop renders the inline `PaneOpener` for this; do the
  // same on mobile instead of a blank dead-end. `PaneOpener` is fully fluid
  // (flex column, no fixed widths), so it is usable at phone width as-is. The
  // switcher mounts alongside it: on an empty pane the list's create row is how
  // the user gets a tab back, so it has to stay reachable.
  if (selection === null) {
    const emptyPanePainted = paneVisible && epicShown;
    return (
      <>
        <MobileDrawerTaskPaintReporter ready={emptyPanePainted} />
        <div inert={readOnly} className="flex h-full min-h-0 flex-1">
          <MobileEmptyPaneLevel2 epicId={epicId} tabId={tabId}>
            <MobileEmptyEpicPane
              epicId={epicId}
              tabId={tabId}
              root={canvas.root}
            />
          </MobileEmptyPaneLevel2>
        </div>
      </>
    );
  }

  // Chat and artifact tiles report once their own payload commits; for every
  // other kind the selected tile's chrome is the first content.
  const tileChromePainted =
    paneVisible &&
    epicShown &&
    selection.ref.type !== "chat" &&
    selection.ref.type !== "published-chat" &&
    !isEpicArtifactKind(selection.ref.type);
  const keyboardOpen = keyboardInset > 0 || nativeKeyboardOpen;

  return (
    // The row is drawn in every form, and the first tile holds its slot in it,
    // so a rotation that changes the form does not remount it.
    <div className="flex h-full min-h-0 w-full bg-canvas">
      <MobileTilePane
        epicId={epicId}
        tabId={tabId}
        slot="primary"
        selection={selection}
        form={form}
        keyboardInset={keyboardInset}
        keyboardOpen={keyboardOpen}
        alone={chooser.oneTile}
        engaged={secondary === null || engagedSlot === "primary"}
        onEngage={setEngagedSlot}
        trailing={
          <PrimaryTileTrailing
            epicId={epicId}
            tabId={tabId}
            secondary={secondary}
            onSplit={chooser.onSplit}
          />
        }
      >
        <MobileDrawerTaskPaintReporter ready={tileChromePainted} />
        {/* No bar here. The Epic's stream reports upward and the app shell renders
          the only one, so a hand-off between surfaces changes what it says
          rather than which element is saying it.

          This view is mounted from `TileCanvasLive`'s `useIsMobileViewport()`
          branch, which a narrow DESKTOP window also satisfies - so publishing
          is not by itself a decision to show anything. Whether a report is
          ever presented is the strip's call, and it gates on `isMobileApp()`
          so the row stays absent on desktop exactly as it always has been. */}
        <MobileTabSwitcherMount tabId={tabId} />
      </MobileTilePane>
      {secondary === null ? null : (
        <MobileTilePane
          epicId={epicId}
          tabId={tabId}
          slot="secondary"
          selection={secondary}
          form={form}
          keyboardInset={keyboardInset}
          keyboardOpen={keyboardOpen}
          alone={false}
          engaged={engagedSlot === "secondary"}
          onEngage={setEngagedSlot}
          trailing={<MobileSecondaryTileClose tabId={tabId} />}
        >
          {null}
        </MobileTilePane>
      )}
      <div inert={readOnly} className="contents">
        <SplitChooserPane epicId={epicId} tabId={tabId} chooser={chooser} />
      </div>
    </div>
  );
}

/**
 * A chat paints in the stable surface host, outside its pane in both the DOM and
 * the React tree, so the pane's capture handlers never see it. Both slots can
 * share a pane id, so `claimHostedPaneActivation`'s pane-keyed claim cannot tell
 * them apart either; the record's own instance can. Only while two tiles show:
 * with one, it is the engaged tile whatever is touched.
 */
function useHostedTileEngagement(args: {
  readonly tabId: string;
  readonly primary: MobileTileSelection | null;
  readonly secondary: MobileTileSelection | null;
  readonly onEngage: (slot: MobileTileSlot) => void;
}): void {
  const { tabId, primary, secondary, onEngage } = args;
  const engageFrom = useEffectEvent((target: EventTarget | null) => {
    if (!(target instanceof Element)) return;
    const owner = resolveHostedTileOwnership(target);
    if (owner === null || owner.viewTabId !== tabId) return;
    if (owner.instanceId === primary?.ref.instanceId) onEngage("primary");
    if (owner.instanceId === secondary?.ref.instanceId) onEngage("secondary");
  });
  const twoTiles = secondary !== null;
  useEffect(() => {
    if (!twoTiles) return undefined;
    // What holds focus as two tiles start to show already engaged its tile.
    engageFrom(document.activeElement);
    const listener = (event: Event): void => engageFrom(event.target);
    document.addEventListener("pointerdown", listener, true);
    document.addEventListener("focusin", listener, true);
    return () => {
      document.removeEventListener("pointerdown", listener, true);
      document.removeEventListener("focusin", listener, true);
    };
  }, [twoTiles]);
}

/**
 * Publishes the tile the person is using in this tab
 * (`useEngagedMobileTileStore`), so the phone's crash reports name the one in
 * use of two side by side, and takes it back when the view unmounts.
 */
function usePublishEngagedTile(args: {
  readonly tabId: string;
  readonly engagedSlot: MobileTileSlot;
  readonly primary: MobileTileSelection | null;
  readonly secondary: MobileTileSelection | null;
}): void {
  const { tabId, engagedSlot, primary, secondary } = args;
  const tile = (engagedSlot === "secondary" ? secondary : primary)?.ref ?? null;
  useEffect(() => {
    if (tile === null) return undefined;
    useEngagedMobileTileStore.setState((state) => ({
      byTabId: new Map(state.byTabId).set(tabId, tile),
    }));
    return () => {
      useEngagedMobileTileStore.setState((state) => {
        const byTabId = new Map(state.byTabId);
        byTabId.delete(tabId);
        return { byTabId };
      });
    };
  }, [tabId, tile]);
}

interface SplitChooser {
  /** Whether the second pane shows the list right now. */
  readonly drawn: boolean;
  /** Whether the first tile has the row to itself. */
  readonly oneTile: boolean;
  /** Opens it; `null` where it is not offered: two tiles show, or only one fits. */
  readonly onSplit: (() => void) | null;
  readonly close: () => void;
}

/**
 * A Split asks for a second pane with the list in it. It draws while the width
 * fits two and the slot is empty, and is spent once a tile lands there, from
 * the list or from the first tile's body alike: closing that tile later goes
 * back to one tile, not to the list.
 */
function useSplitChooser(
  secondary: MobileTileSelection | null,
  splitFits: boolean,
): SplitChooser {
  const [choosing, setChoosing] = useState(false);
  if (secondary !== null && choosing) {
    setChoosing(false);
  }
  const open = useCallback(() => setChoosing(true), []);
  const close = useCallback(() => setChoosing(false), []);
  const offered = splitFits && secondary === null;
  const drawn = choosing && offered;
  return {
    drawn,
    oneTile: secondary === null && !drawn,
    onSplit: offered && !drawn ? open : null,
    close,
  };
}

function SplitChooserPane(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly chooser: SplitChooser;
}): ReactNode {
  const { epicId, tabId, chooser } = props;
  if (!chooser.drawn) return null;
  return (
    <MobileTileChooserPane
      epicId={epicId}
      tabId={tabId}
      slot="secondary"
      onClose={chooser.close}
    />
  );
}

/**
 * What ends the first tile's header: the Split while a second tile would fit
 * and none shows and, while a second tile shows, the close that leaves the
 * second alone on screen.
 */
function PrimaryTileTrailing(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly secondary: MobileTileSelection | null;
  readonly onSplit: (() => void) | null;
}): ReactNode {
  const { epicId, tabId, secondary, onSplit } = props;
  return (
    <>
      {onSplit === null ? null : <MobileTileSplitButton onSplit={onSplit} />}
      {secondary === null ? null : (
        <MobilePrimaryTileClose
          epicId={epicId}
          tabId={tabId}
          secondary={secondary}
        />
      )}
    </>
  );
}

/** What an open from inside each slot's tile lands in: the other one. */
const OTHER_SLOT: Record<MobileTileSlot, MobileTileSlot> = {
  primary: "secondary",
  secondary: "primary",
};

/**
 * One tile on screen: its header, its body and a terminal's key bar. The two
 * panes split the row equally, with nothing to drag.
 */
function MobileTilePane(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly slot: MobileTileSlot;
  readonly selection: MobileTileSelection;
  readonly form: MobileTileListForm;
  readonly keyboardInset: number;
  readonly keyboardOpen: boolean;
  /** Whether no other tile, nor the list for a second one, shows beside it. */
  readonly alone: boolean;
  readonly engaged: boolean;
  readonly onEngage: (slot: MobileTileSlot) => void;
  readonly trailing: ReactNode;
  readonly children: ReactNode;
}) {
  const { epicId, tabId, slot, selection, form, engaged, onEngage } = props;
  const { keyboardInset, keyboardOpen, trailing, children } = props;
  const readOnly = useRepointReadOnly();
  const paneVisible = usePaneVisible();
  const isTerminalTile = selection.ref.type === "terminal";
  const shortKeyboardViewport = useShortKeyboardViewport();
  const openTarget = useMemo(
    () => ({ tabId, slot: OTHER_SLOT[slot] }),
    [slot, tabId],
  );
  const chatId = tileChatId(selection.ref);
  const frontChat =
    chatId === null
      ? null
      : {
          chatId,
          hostId: selection.ref.hostId,
          instanceId: selection.ref.instanceId,
        };
  const openTaskPanel = useCallback(
    () => useMobileTaskPanelStore.getState().openFrom(tabId, slot),
    [slot, tabId],
  );
  const { tile, tileRef, takesSystemBack } = useTakesSystemBack(engaged);
  const questionEditing = useTileQuestionEditing(
    selection.ref.instanceId,
    chatId,
    tile,
    paneVisible,
  );
  // State, not a ref: what is portalled into it is published during render.
  const [dock, setDock] = useState<HTMLElement | null>(null);
  const dockFilled = useHasChildren(dock);
  const coveredPx = coveredByBrowserKeyboard(
    isTerminalTile || dockFilled,
    keyboardInset,
  );
  const { dockFillsScreen, barHidden, askForWholeScreen } = useWholeScreenOwner(
    { dockFilled, form, alone: props.alone, questionEditing },
  );
  const headerProps = useLandingHeader(selection.ref.instanceId, readOnly);
  const [barLeadingSlot, setBarLeadingSlot] = useState<HTMLElement | null>(
    null,
  );
  const [barSlot, setBarSlot] = useState<HTMLElement | null>(null);
  return (
    <div
      ref={tileRef}
      data-mobile-tile=""
      className={cn(
        "group/tile relative flex h-full min-h-0 min-w-0 flex-1 flex-col",
        slot === "secondary" && "border-l border-canvas-border/70",
      )}
      data-testid={
        slot === "primary" ? "mobile-epic-tile-view" : "mobile-epic-second-tile"
      }
      data-dock-fills-screen={dockFillsScreen}
      onPointerDownCapture={() => onEngage(slot)}
      onFocusCapture={() => onEngage(slot)}
      style={coveredPx > 0 ? { paddingBottom: coveredPx } : undefined}
    >
      <FirstChatControls instanceId={selection.ref.instanceId} inert={readOnly}>
        {children}
      </FirstChatControls>
      <div {...headerProps} hidden={barHidden}>
        <MobileCurrentTileBar
          epicId={epicId}
          tabId={tabId}
          tile={selection.ref}
          inHeader={false}
          onSwitch={form === "pane" ? openTaskPanel : null}
          railEngaged={paneVisible && !readOnly ? engaged : undefined}
          onLeadingSlotElement={setBarLeadingSlot}
          onSlotElement={setBarSlot}
          // Split and close stay with the tile they affect.
          trailing={trailing}
        />
      </div>
      {/* The tile bar draws it in the `bar` form. */}
      {form === "pane" ? (
        <MobileTaskPanelDrawer
          epicId={epicId}
          tabId={tabId}
          slot={slot}
          frontInstanceId={selection.ref.instanceId}
          frontChat={frontChat}
        />
      ) : null}
      <div
        // A tile keeps its own padding however little height it is left, and
        // clipped, that padding cannot reach over the dock below.
        className="relative min-h-0 flex-1 overflow-clip"
        inert={readOnly ? !holdsItselfReadOnly(selection.ref.type) : undefined}
        {...(isTerminalTile ? KEYBOARD_FOCUS_OWNER_PROPS : null)}
      >
        <FirstChatPane
          slot={slot}
          tile={selection.ref}
          paneId={selection.paneId}
          engaged={engaged}
        />
        <FirstChatControls
          instanceId={selection.ref.instanceId}
          className="contents"
        >
          <TakesSystemBackContext value={takesSystemBack}>
            <TabBodySelectedContext.Provider value>
              <MobileTileOpenTargetContext value={openTarget}>
                <TileDockContext value={dock}>
                  <TileSlotContext value={slot}>
                    <TileBarLeadingSlotContext value={barLeadingSlot}>
                      <TileBarSlotContext value={barSlot}>
                        <TileScreenContext value={askForWholeScreen}>
                          <ActiveTabBody
                            activeTab={selection.ref}
                            epicId={epicId}
                            groupId={selection.paneId}
                            tabId={tabId}
                            selected
                            // The tile the person is in IS the epic's active surface, so it is
                            // globally active (drives focused-composer registration). Unlike
                            // desktop it is not gated on `activePaneId`, which can lag the
                            // shown tile in the fallback-pane case. This is a pure render prop
                            // - no store write - so flipping back to desktop re-derives
                            // activation from the real `activePaneId`.
                            globallyActive={engaged}
                          />
                        </TileScreenContext>
                      </TileBarSlotContext>
                    </TileBarLeadingSlotContext>
                  </TileSlotContext>
                </TileDockContext>
              </MobileTileOpenTargetContext>
            </TabBodySelectedContext.Provider>
          </TakesSystemBackContext>
        </FirstChatControls>
      </div>
      <div
        ref={setDock}
        data-mobile-shell-touch-scope=""
        className="shrink-0 bg-popover text-popover-foreground not-empty:border-t not-empty:pb-[calc(max(0px,var(--safe-area-inset-bottom)-var(--keyboard-inset))+0.5rem)]"
      />
      {/* Terminal TUIs are driven by keys phone keyboards don't have; the key
        bar injects them. Rendered as a shrink-0 sibling so its height comes
        out of the terminal box above, which drives the existing
        ResizeObserver -> host resize sync automatically. A terminal the keyboard
        is not for gives it up altogether on a short viewport. */}
      {isTerminalTile && (engaged || !shortKeyboardViewport) ? (
        <div inert={readOnly}>
          <MobileTerminalKeyBar
            instanceId={selection.ref.instanceId}
            keyboardOpen={keyboardOpen}
          />
        </div>
      ) : null}
    </div>
  );
}

function useTileQuestionEditing(
  tileInstanceId: string,
  chatId: string | null,
  tile: HTMLElement | null,
  paneVisible: boolean,
): boolean {
  const editing =
    useMobileQuestionEditingForTile(tileInstanceId, chatId, tile) !== null;
  useEffect(() => {
    if (!paneVisible) endMobileQuestionEditingForTile(tileInstanceId, chatId);
  }, [paneVisible, tileInstanceId, chatId]);
  return editing;
}

/**
 * What takes the phone's whole screen from the app's header and the tile's own
 * bar, if anything does:
 *
 * - The dock, on a phone held sideways with the keyboard up. That can leave as
 *   little as 110 px: room for what the dock holds and a few lines of what it
 *   is about, and no row more.
 * - What the tile shows, where it asks for it. A phone shows one tile and has
 *   no height to spare for the rows above it. A wider pane keeps them.
 */
function useWholeScreenOwner(tile: {
  readonly questionEditing: boolean;
  readonly dockFilled: boolean;
  readonly form: MobileTileListForm;
  readonly alone: boolean;
}) {
  const [asked, askForWholeScreen] = useState(false);
  const shortLandscape = useShortLandscape();
  const shortKeyboardViewport = useShortKeyboardViewport();
  const paneVisible = usePaneVisible();
  const dockFillsScreen =
    tile.dockFilled && shortLandscape && shortKeyboardViewport;
  const onPhone = tile.form === "bar" || shortLandscape;
  const barHidden = dockFillsScreen || (asked && tile.alone && onPhone);
  useFillScreen(barHidden && paneVisible);
  return {
    dockFillsScreen,
    barHidden: barHidden || tile.questionEditing,
    askForWholeScreen,
  };
}

/**
 * Whether the phone's Back is for this tile. A tap that goes from one tile's
 * page straight into the other's is heard by neither tile, since both pages
 * are documents of their own. Which of them has the focus is known all the
 * same, so that is asked first.
 */
function useTakesSystemBack(engaged: boolean) {
  const [tile, tileRef] = useState<HTMLElement | null>(null);
  const takesSystemBack = useCallback((): boolean => {
    const focused = document.activeElement;
    const tileOfPage =
      focused instanceof HTMLIFrameElement
        ? focused.closest("[data-mobile-tile]")
        : null;
    return tileOfPage === null ? engaged : tileOfPage === tile;
  }, [engaged, tile]);
  return { tile, tileRef, takesSystemBack };
}

function useHasChildren(element: HTMLElement | null): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const observer = new MutationObserver(onChange);
      if (element !== null) observer.observe(element, { childList: true });
      return () => observer.disconnect();
    },
    [element],
  );
  return useSyncExternalStore(
    subscribe,
    () => element !== null && element.childElementCount > 0,
    () => false,
  );
}

/**
 * How much of a tile the keyboard covers, for a tile with something at its
 * foot: a terminal's key bar, or what its dock holds. iOS Safari overlays the
 * soft keyboard instead of resizing the page, so the covered strip is padded,
 * which lifts them to the visible bottom and shrinks the terminal through the
 * normal resize sync. Browser-only: the installed app also overlays (iOS
 * `resize: none`), but there the shell's safe-height tokens already subtract
 * `--keyboard-inset`, so padding here again would double it.
 */
function coveredByBrowserKeyboard(
  hasFoot: boolean,
  keyboardInset: number,
): number {
  return hasFoot && !isMobileApp() ? keyboardInset : 0;
}

interface MobileEmptyEpicPaneProps {
  readonly epicId: string;
  readonly tabId: string;
  readonly root: TileLayoutNode | null;
}

function MobileEmptyEpicPane(props: MobileEmptyEpicPaneProps) {
  const { epicId, tabId, root } = props;
  const paneVisible = usePaneVisible();
  // Defensive: this component is only reached with a non-null root (the mobile
  // branch in TileCanvasLive gates on it), but guard rather than assert.
  if (root === null) return null;
  return (
    <div
      data-mobile-shell-touch-scope=""
      className="flex h-full min-h-0 w-full flex-col bg-canvas"
      data-testid="mobile-epic-empty-pane"
    >
      <PaneOpener
        epicId={epicId}
        tabId={tabId}
        groupId={firstPaneId(root)}
        active={paneVisible}
      />
    </div>
  );
}
