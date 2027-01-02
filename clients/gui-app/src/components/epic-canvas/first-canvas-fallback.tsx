import { cn } from "@/lib/utils";
import { createContext, use } from "react";
import { ResolvedTaskChatMarkIcon } from "@/components/task-bots/task-chat-mark-icon";
import { useEpicNestedFocusNavigation } from "@/hooks/epic/use-epic-nested-focus-navigation";
import { mayCloseTiles } from "@/lib/canvas/may-close-tiles";
import { notePersonTileOpening } from "@/lib/browser-view/tiles/person-tile-opening";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

import { useIsAssistantTask } from "@/hooks/epic/use-is-assistant-task";
import { findFixedPane } from "@/stores/epics/canvas/tile-tree";
import { layoutBesideFixedChat } from "./canvas/first-layout";
import { FixedPaneBar } from "./canvas/tab-group-view";
import { SavedTabStrip } from "./canvas/tab-strip";
import { useSavedTileLabel } from "./canvas/use-saved-tile-label";
import {
  MobileTileTitleText,
  TileBarFrame,
  PaneTitleButton,
  MobileTileActions,
} from "./mobile/mobile-current-tile-bar";
import {
  MobileTileSplitButton,
  MobilePrimaryTileClose,
  MobileSecondaryTileClose,
} from "./mobile/mobile-tile-header-actions";
import { usePaneVisible } from "@/components/epic-tabs/pane-visibility-context";
import type { ReactNode } from "react";

import type { MobileTileSlot } from "@/lib/canvas/tile-open/intent";

import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { useEpicTabInTopLevelSplit } from "@/stores/tabs/tab-split-mode";
import { useEpicCanvas } from "@/stores/epics/canvas/canvas-selectors";
import {
  collectPanes,
  resolveActivePaneTab,
} from "@/stores/epics/canvas/tile-tree";
import type {
  EpicCanvasState,
  TilePane,
  EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import { CanvasSkeleton } from "./skeletons/canvas-skeleton";
import { useMobileTileReading } from "./mobile/use-mobile-tile-level2-form";
import {
  SplitContainer,
  type SplitPaneComponentProps,
} from "./canvas/split-container";
import {
  ScopeContext,
  usePanelWait,
  useFirstSelection,
  useMobileEngagement,
} from "./first-chat-pending";
import {
  useMergedActivePane,
  resolveMergedActiveSelection,
} from "./canvas/merged-active-selection";
import { ChatWaitLine } from "./first-chat-wait";
import { useReturningBox } from "./hooks/use-returning-box";
import { TileSurfaceSlot } from "./surface-host/tile-surface-slot";

function selected(canvas: EpicCanvasState, pane: TilePane) {
  const id = resolveActivePaneTab(pane.activeTabId, pane.tabInstanceIds);
  return (
    (id ? canvas.tilesByInstanceId[id] : undefined) ??
    pane.tabInstanceIds
      .map((key) => canvas.tilesByInstanceId[key])
      .find(Boolean)
  );
}

export function SavedPane(props: {
  readonly tile: EpicCanvasTileRef | null;
  readonly paneId: string;
  readonly slot?: MobileTileSlot;
  readonly engaged: boolean;
}) {
  const scope = use(ScopeContext);
  const selection = useFirstSelection(
    props.tile,
    props.paneId,
    props.slot,
    false,
  );
  const pending = selection !== null;
  usePanelWait(
    scope?.epicId ?? "",
    scope?.tabId ?? "",
    pending && props.engaged,
  );
  const returning = useReturningBox(scope?.epicId ?? null, props.tile) !== null;
  if (!pending) return <CanvasSkeleton />;
  if (!returning || props.tile === null || scope === null)
    return <ChatWaitLine />;
  // The next pane's own slot takes the message box over where it stands. Both
  // stand in their first commit: a box hidden for one frame loses its focus,
  // and the letter typed in it.
  return (
    <TileSurfaceSlot
      node={props.tile}
      epicId={scope.epicId}
      paneId={props.paneId}
      viewTabId={scope.tabId}
      tabSelected
      canvasPaneActive={props.engaged}
    />
  );
}

const MergedContext = createContext<EpicCanvasState | null>(null);

function PendingPane({ pane }: SplitPaneComponentProps) {
  const scope = use(ScopeContext);
  const merged = use(MergedContext);
  const canvas = useEpicCanvas(scope?.tabId);
  if (merged && !pane.fixed)
    return <MergedFallback canvas={merged} besideFixed />;
  const tabs = pane.tabInstanceIds
    .map((key) => canvas.tilesByInstanceId[key])
    .filter((tab): tab is EpicCanvasTileRef => !!tab);
  return (
    <SavedGroup
      tile={selected(canvas, pane) ?? null}
      pane={pane}
      tabs={tabs}
      engaged={pane.id === canvas.activePaneId}
      panes={[pane]}
      merged={false}
    />
  );
}

function SavedGroup({
  tile,
  pane,
  tabs,
  engaged,
  panes,
  merged,
}: {
  readonly tile: EpicCanvasTileRef | null;
  readonly pane: TilePane;
  readonly tabs: readonly EpicCanvasTileRef[];
  readonly engaged: boolean;
  readonly panes: readonly TilePane[];
  readonly merged: boolean;
}) {
  const scope = use(ScopeContext);
  const navigate = useEpicNestedFocusNavigation();
  if (!scope) return <CanvasSkeleton />;
  const { epicId, tabId } = scope;
  const canvas = useEpicCanvasStore.getState;
  const groupOf = (id: string) =>
    panes.find((p) => p.tabInstanceIds.includes(id))?.id ?? pane.id;
  const activate = () => {
    if (!engaged)
      navigate(
        epicId,
        tabId,
        () => canvas().prepareSetActiveTilePaneFocusTarget(tabId, pane.id),
        "user",
      );
  };
  return (
    <div
      className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-canvas"
      data-testid="tab-group"
      data-group-id={pane.id}
      onFocusCapture={activate}
      onPointerDownCapture={activate}
    >
      {pane.fixed ? (
        <FixedPaneBar
          epicId={epicId}
          tabId={tabId}
          chat={tile}
          savedAvatar={
            tile ? <SavedAvatar epicId={epicId} tile={tile} /> : null
          }
          onOpenBlankTab={() =>
            navigate(
              epicId,
              tabId,
              () =>
                canvas().prepareOpenBlankTabInPaneFocusTarget(tabId, pane.id),
              "user",
            )
          }
        />
      ) : (
        <SavedTabStrip
          epicId={epicId}
          tabId={tabId}
          groupId={pane.id}
          tabs={tabs}
          active={tile?.instanceId ?? null}
          engaged={engaged}
          preview={pane.previewTabId}
          taskPane={panes.some(
            (p) => p.role === "bots" || p.role === "threads",
          )}
          onSelect={(id) => {
            notePersonTileOpening(id);
            navigate(
              epicId,
              tabId,
              () =>
                canvas().prepareSetActiveTileTabFocusTarget(
                  tabId,
                  groupOf(id),
                  id,
                ),
              "user",
            );
          }}
          onClose={(id) => {
            if (mayCloseTiles(tabId, [id]))
              navigate(
                epicId,
                tabId,
                () =>
                  canvas().prepareCloseCanvasTabFocusTarget(
                    tabId,
                    groupOf(id),
                    id,
                  ),
                "user",
              );
          }}
          onSplit={
            merged
              ? null
              : (id, direction) =>
                  navigate(
                    epicId,
                    tabId,
                    () =>
                      canvas().prepareSplitPaneEmptyFocusTarget(
                        tabId,
                        id,
                        direction,
                      ),
                    "user",
                  )
          }
          onCloseGroup={
            merged
              ? null
              : (id) => {
                  if (mayCloseTiles(tabId, pane.tabInstanceIds))
                    navigate(
                      epicId,
                      tabId,
                      () =>
                        canvas().prepareCloseCanvasPaneFocusTarget(tabId, id),
                      "user",
                    );
                }
          }
          onOpenTaskPanel={merged ? undefined : null}
        />
      )}
      <div className="relative min-h-0 flex-1">
        <SavedPane tile={tile} paneId={pane.id} engaged={engaged} />
      </div>
    </div>
  );
}

// The avatar has its final footprint before there is a session. Only the
// live bar mounts the actions, permissions and write-through for this bot.
function SavedAvatar({
  epicId,
  tile,
}: {
  readonly epicId: string;
  readonly tile: EpicCanvasTileRef;
}) {
  const { mark } = useSavedTileLabel(epicId, tile);
  return (
    <ResolvedTaskChatMarkIcon
      mark={mark}
      taskId={epicId}
      className="size-3.5"
      mascotSize="lg"
      fallback={null}
    />
  );
}

function SavedPhone(props: {
  readonly tile: EpicCanvasTileRef;
  readonly paneId: string;
  readonly slot: MobileTileSlot;
  readonly pane: boolean;
  readonly trailing: ReactNode;
  readonly engaged: boolean;
  readonly engage: () => void;
}) {
  const scope = use(ScopeContext);
  const epicId = scope?.epicId ?? "";
  const saved = useSavedTileLabel(epicId, props.tile);
  const assistant = useIsAssistantTask(epicId);
  const avatar = assistant && saved.mark?.kind === "bot";
  const icon = avatar ? null : saved.icon;
  const visible = usePaneVisible();
  return (
    <div
      className={cn(
        "flex h-full min-h-0 min-w-0 flex-1 flex-col bg-canvas",
        props.slot === "secondary" && "border-l border-canvas-border/70",
      )}
      onFocusCapture={props.engage}
      onPointerDownCapture={props.engage}
    >
      <TileBarFrame
        pane={props.pane}
        content={
          <>
            {avatar ? (
              <span className="flex size-10 shrink-0 items-center justify-center">
                <ResolvedTaskChatMarkIcon
                  mark={saved.mark}
                  taskId={epicId}
                  className="size-3.5"
                  mascotSize="default"
                  fallback={null}
                />
              </span>
            ) : null}
            {props.pane ? (
              <PaneTitleButton
                onSwitch={undefined}
                icon={icon}
                title={saved.title}
                titlePending={saved.pending}
              />
            ) : (
              <>
                {icon}
                <MobileTileTitleText
                  title={saved.title}
                  pending={saved.pending}
                />
              </>
            )}
            <MobileTileActions
              tabId={scope?.tabId ?? ""}
              tile={props.tile}
              railEngaged={visible ? props.engaged : undefined}
              onSwitch={props.pane ? undefined : null}
            />
            {props.trailing}
          </>
        }
      />
      <div className="min-h-0 flex-1">
        <SavedPane
          slot={props.slot}
          tile={props.tile}
          paneId={props.paneId}
          engaged={props.engaged}
        />
      </div>
    </div>
  );
}

function MobileFallback(props: { readonly tabId: string }) {
  const { primary, secondary, tiles, form, splitFits } = useMobileTileReading(
    props.tabId,
  );
  const scope = use(ScopeContext);
  const paired = tiles === 2 && secondary !== null;
  const { engagedSlot, setEngagedSlot } = useMobileEngagement(paired);
  let trailing: ReactNode = null;
  if (paired)
    trailing = (
      <MobilePrimaryTileClose
        epicId={scope?.epicId ?? ""}
        tabId={props.tabId}
        secondary={secondary}
      />
    );
  else if (splitFits) trailing = <MobileTileSplitButton onSplit={undefined} />;
  return (
    <div className="flex h-full w-full">
      {primary ? (
        <SavedPhone
          pane={form === "pane"}
          slot="primary"
          trailing={trailing}
          engaged={engagedSlot === "primary"}
          engage={() => setEngagedSlot("primary")}
          tile={primary.ref}
          paneId={primary.paneId}
        />
      ) : (
        <CanvasSkeleton />
      )}
      {tiles === 2 && secondary ? (
        <SavedPhone
          pane={form === "pane"}
          slot="secondary"
          trailing={<MobileSecondaryTileClose tabId={props.tabId} />}
          engaged={engagedSlot === "secondary"}
          engage={() => setEngagedSlot("secondary")}
          tile={secondary.ref}
          paneId={secondary.paneId}
        />
      ) : null}
    </div>
  );
}

export function MergedFallback({
  canvas,
  besideFixed = false,
}: {
  readonly besideFixed?: boolean;
  readonly canvas: EpicCanvasState;
}) {
  const panes = canvas.root ? collectPanes(canvas.root) : [];
  const { shownPaneId, globallyActive } = useMergedActivePane(
    canvas.activePaneId,
    new Set(panes.map((p) => p.id)),
    besideFixed,
  );
  const byId = new Map<string, string>();
  const tabs: EpicCanvasTileRef[] = [];
  for (const pane of panes)
    for (const id of pane.tabInstanceIds) {
      const tab = canvas.tilesByInstanceId[id];
      if (tab) {
        tabs.push(tab);
        byId.set(id, pane.id);
      }
    }
  const selection = resolveMergedActiveSelection(
    panes,
    tabs,
    shownPaneId,
    byId,
  );
  return selection ? (
    <SavedGroup
      pane={selection.pane}
      panes={panes}
      tile={selection.tab}
      tabs={tabs}
      merged
      engaged={globallyActive}
    />
  ) : (
    <CanvasSkeleton />
  );
}

function SavedCanvas(props: { readonly tabId: string }) {
  const { tabId } = props;
  const mobile = useIsMobileViewport();
  const merged = useEpicTabInTopLevelSplit(tabId);
  const canvas = useEpicCanvas(tabId);
  const scope = use(ScopeContext);
  const assistant = useIsAssistantTask(scope?.epicId ?? "");
  if (!canvas.root || (assistant && !findFixedPane(canvas.root)))
    return <CanvasSkeleton />;
  if (mobile) return <MobileFallback {...props} />;
  const layout = merged
    ? layoutBesideFixedChat(canvas.root, canvas.sizesByGroupId)
    : null;
  if (merged && !layout) return <MergedFallback canvas={canvas} />;
  return (
    <MergedContext
      value={layout?.merged ? { ...canvas, root: layout.merged } : null}
    >
      <div className="h-full w-full">
        <SplitContainer
          root={layout?.root ?? canvas.root}
          sizesByGroupId={layout?.sizesByGroupId ?? canvas.sizesByGroupId}
          PaneComponent={PendingPane}
          onResizeGroup={(id, sizes) =>
            useEpicCanvasStore
              .getState()
              .resizeSplitInTab(tabId, id, layout?.storedSizes(sizes) ?? sizes)
          }
        />
      </div>
    </MergedContext>
  );
}

export function FirstCanvasFallback() {
  const scope = use(ScopeContext);
  return scope?.initial ? (
    <SavedCanvas tabId={scope.tabId} />
  ) : (
    <CanvasSkeleton />
  );
}
