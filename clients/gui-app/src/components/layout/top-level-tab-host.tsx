import { useAnySystemOverlayActive } from "@/stores/tabs/use-system-tab-modal";
import { useStore } from "zustand";
import { OpeningConversation } from "@/stores/home/opening-conversation";
import { pendingTasks, type PendingTask } from "@/stores/home/pending-task";
import {
  openingConversations,
  PendingTaskHosted,
} from "@/stores/home/opening-registry";
import { PendingTaskSurface } from "@/components/home/pending-task-surface";
import { SoundtrackPlaybackControls } from "@/components/soundtrack/soundtrack-playback-controls";
import {
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type FocusEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { useDroppable } from "@dnd-kit/core";
import { useNavigate } from "@tanstack/react-router";
import { useShallow } from "zustand/react/shallow";
import { cn } from "@/lib/utils";
import { browserGuestCssSheetAnchorName } from "@/lib/browser-view/guest/persistent-browser-guest-host";
import {
  flattenStripItemRefs,
  tabRefKey,
  type SplitSide,
  type SplitSideName,
  type SplitStripItem,
  type StripItem,
} from "@/stores/tabs/layout";
import { tabSurfaceDescriptor } from "@/stores/tabs/registry";
import { useHeaderTabs } from "@/stores/tabs/use-header-tabs";
import { useTabsStore } from "@/stores/tabs/store";
import { useRegionShown } from "@/lib/layout-overrides";
import { homeHeaderTab } from "@/stores/tabs/kinds/home";
import { startNewTask } from "@/components/task-bots/new-conversation-actions";
import { draftTabIntent, navigateToTabIntent } from "@/lib/tab-navigation";
import { resumableLandingDraftId } from "@/stores/home/landing-draft-store";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import { subscribeTabStructuralLocks } from "@/stores/tabs/tab-structural-lock";
import { useActiveTileRef } from "@/stores/epics/canvas/canvas-selectors";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
// Side-effect import: installs renderer parking's open-tab mirror.
// Anchored HERE because this component is the retention pool - it is
// what unmounts a hidden tab's surface past `retainedTopLevelSurfaces`, leaving
// a still-open tab whose session goes warm with `epic.subscribe` held. Parking
// is keyed on the open tab precisely so that tab is still reachable, and the
// mirror has to be live whether or not any surface is currently mounted.
import "@/lib/epics/epic-parking-open-tabs";
import type { HeaderTab } from "@/stores/tabs/types";
import { SplitDivider } from "@/components/layout/tabs/split-divider";
import { SplitSlotChooser } from "@/components/layout/tabs/split-slot-chooser";
import {
  TOP_LEVEL_FILLABLE_TARGET,
  fillableSlotDropId,
  resolveValidatedTopLevelTabDrop,
  type TopLevelFillableTarget,
} from "@/components/layout/tabs/top-level-tab-dnd";
import { useEpicDndStore } from "@/components/epic-canvas/dnd/dnd-store";
import { DelayedRoutePendingScreen } from "@/components/loading/route-pending-screen";
import { PhaseMigrationControllerHost } from "@/components/epic-tabs/phase-migration-controller-host";
import { PhaseMigrationSurface } from "@/components/epic-tabs/phase-migration-surface";
import {
  PaneActivationFocusIntentContext,
  usePaneActivationOwnership,
  type PaneActivationFocusIntent,
} from "@/components/epic-canvas/pane-activation";
import { TabSurfaceActivityProvider } from "./tab-surface-activity";
import { SurfacePresentationBoundary } from "./surface-presentation-boundary";
import {
  TopLevelSurfaceOwnActivationContext,
  type TopLevelSurfaceActivator,
  useTopLevelSurfaceActivator,
} from "./top-level-surface-activation-context";
import {
  advanceTopLevelSurfaceRecency,
  retainedTopLevelSurfaceKeys,
} from "@/stores/tabs/top-level-surface-retention";
import { StableTileSurfaceHost } from "@/components/epic-canvas/surface-host/stable-tile-surface-host";
import { STABLE_TILE_SURFACE_HOST_ENABLED } from "@/components/epic-canvas/surface-host/stable-tile-surface-host-switch";
import { renderHostedChatSurfaceBody } from "@/components/epic-canvas/surface-host/hosted-chat-surface-body";
import { useRemeasureMovedSurfaces } from "@/components/epic-canvas/surface-host/use-remeasure-moved-surfaces";
import {
  activateHostedTopLevelSurface,
  refIsFocused,
  refsMatch,
  registerHostedTopLevelActivationClaims,
} from "@/components/epic-canvas/surface-host/hosted-top-level-activation";

export { MAX_RETAINED_TOP_LEVEL_SURFACES } from "@/stores/tabs/top-level-surface-retention";

type SurfacePlacement =
  | { readonly kind: "hidden" }
  | { readonly kind: "single" }
  | { readonly kind: "left"; readonly width: string }
  | { readonly kind: "right"; readonly left: string; readonly width: string };

/**
 * One keyed keep-alive layer for every top-level tab kind. Active split members
 * are pinned; all remaining capacity is global MRU across hidden surfaces.
 */
export function TopLevelTabHost() {
  const { items, activeItemId } = useTabsStore(
    useShallow((state) => ({
      items: state.items,
      activeItemId: state.activeItemId,
    })),
  );
  const headerTabs = useHeaderTabs();
  // Each mounted surface's focus intent, by tab ref key: a hosted claim marks
  // the surface it activates, so that surface's own focus restore yields.
  const surfaceFocusIntents = useRef(
    new Map<string, PaneActivationFocusIntent>(),
  );
  const homeTabEnabled = useRegionShown("homeTab");
  // Home holds the selection as `activeItemId === null`, so it is the one
  // surface whose visibility is not a question about `items`.
  const homeIsActive = homeTabEnabled && activeItemId === null;
  // Home mounts on its FIRST activation and stays mounted from then on. Its
  // surface reads live cross-task streams - running agents, pending prompts,
  // every mounted epic's projection - so it has to be warm the moment the user
  // comes back to it, which is why it is never unmounted once opened. But a
  // window that never opens Home should pay none of that, and mounting on the
  // flag alone charged every window for the life of the session. The latch is
  // adjusted during render rather than in an effect - the same pattern
  // `useMountedSurfaceKeys` uses below - so the activating render is the one
  // that mounts, with no empty frame in between.
  const [homeHasBeenActive, setHomeHasBeenActive] = useState(false);
  if (homeIsActive && !homeHasBeenActive) setHomeHasBeenActive(true);
  const homeIsMounted = homeTabEnabled && homeHasBeenActive;
  useHomeTabDisabledFallback(homeTabEnabled, activeItemId);
  const hostBoundsRef = useRef<HTMLDivElement | null>(null);
  const [previewRatio, setPreviewRatio] = useState<number | null>(null);
  const activeItem = items.find((item) => item.id === activeItemId) ?? null;
  const renderedActiveItem = useMemo(
    () =>
      activeItem?.kind === "split" && previewRatio !== null
        ? { ...activeItem, leftRatio: previewRatio }
        : activeItem,
    [activeItem, previewRatio],
  );
  const tabsByRefKey = useMemo(
    () => new Map(headerTabs.map((tab) => [tabRefKey(tab), tab])),
    [headerTabs],
  );
  const availableRefKeys = useMemo(
    () =>
      items
        .flatMap(flattenStripItemRefs)
        .map(tabRefKey)
        .filter((key, index, keys) => keys.indexOf(key) === index)
        .filter((key) => tabsByRefKey.has(key)),
    [items, tabsByRefKey],
  );
  const activeRefKeys = useMemo(
    () =>
      (renderedActiveItem === null
        ? []
        : flattenStripItemRefs(renderedActiveItem)
      )
        .map(tabRefKey)
        .filter((key) => tabsByRefKey.has(key)),
    [renderedActiveItem, tabsByRefKey],
  );
  const mountedRefKeys = useMountedSurfaceKeys(availableRefKeys, activeRefKeys);
  const homeMount = useMemo<MountedTopLevelSurface>(
    () => ({
      tab: homeHeaderTab(),
      placement: homeIsActive ? { kind: "single" } : { kind: "hidden" },
      activity: { visible: homeIsActive, focused: homeIsActive },
    }),
    [homeIsActive],
  );
  const activateSurface = useTopLevelSurfaceActivator();
  const mounts = mountedRefKeys.flatMap((key) => {
    const tab = tabsByRefKey.get(key);
    if (tab === undefined) return [];
    const placement = placementForRef(renderedActiveItem, tab);
    return [
      {
        tab,
        placement,
        activity: {
          visible: placement.kind !== "hidden",
          focused: refIsFocused(activeItem, tab),
        },
      },
    ];
  });
  useRemeasureMovedSurfaces(
    new Map(
      mounts.flatMap((mount) =>
        mount.placement.kind === "hidden"
          ? []
          : [
              [
                tabRefKey(mount.tab),
                surfacePlacementKey(mount.tab, mount.placement),
              ] as const,
            ],
      ),
    ),
  );

  return (
    <div
      ref={hostBoundsRef}
      // `overflow-clip`, not `overflow-hidden`: see the content viewport in
      // `app-shell.tsx`. Every box between the header and a surface must be
      // unscrollable, or a stray `focus()` / `scrollIntoView` can park it at a
      // non-zero offset and push the surface's top row under the header.
      className="relative flex min-h-0 min-w-0 flex-1 overflow-clip"
      data-testid="top-level-tab-host"
    >
      <PhaseMigrationControllerHost />
      {homeIsMounted ? (
        <TopLevelSurfaceMount
          mount={homeMount}
          activateSurface={activateSurface}
          surfaceFocusIntents={surfaceFocusIntents}
        />
      ) : null}
      {mounts.map((mount) => (
        <TopLevelSurfaceMount
          key={tabRefKey(mount.tab)}
          mount={mount}
          activateSurface={activateSurface}
          surfaceFocusIntents={surfaceFocusIntents}
        />
      ))}
      {STABLE_TILE_SURFACE_HOST_ENABLED ? (
        <HostedTileSurfaceHostMount
          tabsByRefKey={tabsByRefKey}
          activeItem={activeItem}
          activateSurface={activateSurface}
          surfaceFocusIntents={surfaceFocusIntents}
        />
      ) : null}
      <OpeningPanes mounts={mounts} activateSurface={activateSurface} />
      {renderedActiveItem?.kind === "split" ? (
        <>
          <FillableSplitSlots item={renderedActiveItem} />
          <SplitDivider
            splitId={renderedActiveItem.id}
            leftRatio={renderedActiveItem.leftRatio}
            hostBoundsRef={hostBoundsRef}
            onPreviewRatioChange={setPreviewRatio}
          />
        </>
      ) : null}
    </div>
  );
}

function HostedTileSurfaceHostMount(props: {
  readonly tabsByRefKey: ReadonlyMap<string, HeaderTab>;
  readonly activeItem: StripItem | null;
  readonly activateSurface: TopLevelSurfaceActivator | null;
  readonly surfaceFocusIntents: RefObject<
    Map<string, PaneActivationFocusIntent>
  >;
}): ReactNode {
  const { activateSurface, activeItem, surfaceFocusIntents, tabsByRefKey } =
    props;
  const pendingTabRef = useRef<HeaderTab | null>(null);
  // When a claim marks the hosted plane's focus intent, the surface it
  // activates gets the same mark, so that surface's own autofocus yields too.
  const markSurfaceFocusIntent = useCallback(
    (tab: HeaderTab, target: EventTarget | null, owner: EventTarget | null) => {
      surfaceFocusIntents.current.get(tabRefKey(tab))?.mark(target, owner);
    },
    [surfaceFocusIntents],
  );
  const activatePendingTab = useCallback(() => {
    const tab = pendingTabRef.current;
    if (tab === null) return;
    activateSurface?.(tab);
  }, [activateSurface]);
  const activation = usePaneActivationOwnership({
    active: false,
    activate: activatePendingTab,
  });
  const {
    claimFocus: claimActivationFocus,
    claimPointerDown: claimActivationPointerDown,
  } = activation;

  const claimFocusFromTarget = useCallback(
    (
      owner: EventTarget | null,
      target: EventTarget | null,
      defaultPrevented: boolean,
    ): void => {
      activateHostedTopLevelSurface(owner, defaultPrevented, {
        tabsByRefKey,
        activeItem,
        activate:
          activateSurface === null
            ? null
            : (tab) => {
                pendingTabRef.current = tab;
                if (
                  claimActivationFocus({
                    defaultPrevented: false,
                    scope: owner,
                    target,
                  })
                ) {
                  markSurfaceFocusIntent(tab, target, owner);
                }
              },
      });
    },
    [
      activeItem,
      activateSurface,
      claimActivationFocus,
      markSurfaceFocusIntent,
      tabsByRefKey,
    ],
  );
  const claimPointerDownFromTarget = useCallback(
    (
      owner: EventTarget | null,
      target: EventTarget | null,
      defaultPrevented: boolean,
    ): void => {
      activateHostedTopLevelSurface(owner, defaultPrevented, {
        tabsByRefKey,
        activeItem,
        activate:
          activateSurface === null
            ? null
            : (tab) => {
                pendingTabRef.current = tab;
                if (
                  claimActivationPointerDown({
                    defaultPrevented: false,
                    scope: owner,
                    target,
                  })
                ) {
                  markSurfaceFocusIntent(tab, target, owner);
                }
              },
      });
    },
    [
      activeItem,
      activateSurface,
      claimActivationPointerDown,
      markSurfaceFocusIntent,
      tabsByRefKey,
    ],
  );
  const claimFocus = useCallback(
    (event: FocusEvent<HTMLDivElement>): void => {
      claimFocusFromTarget(event.target, event.target, event.defaultPrevented);
    },
    [claimFocusFromTarget],
  );
  const claimPointerDown = useCallback(
    (event: PointerEvent<HTMLDivElement>): void => {
      claimPointerDownFromTarget(
        event.target,
        event.target,
        event.defaultPrevented,
      );
    },
    [claimPointerDownFromTarget],
  );

  useLayoutEffect(
    () =>
      registerHostedTopLevelActivationClaims({
        claimFocus: claimFocusFromTarget,
        claimPointerDown: claimPointerDownFromTarget,
      }),
    [claimFocusFromTarget, claimPointerDownFromTarget],
  );

  return (
    <PaneActivationFocusIntentContext.Provider value={activation.focusIntent}>
      <div
        className="contents"
        onFocusCapture={claimFocus}
        onPointerDownCapture={claimPointerDown}
        onPointerCancelCapture={activation.onPointerCancelCapture}
      >
        <StableTileSurfaceHost renderRecordBody={renderHostedChatSurfaceBody} />
      </div>
    </PaneActivationFocusIntentContext.Provider>
  );
}

interface MountedTopLevelSurface {
  readonly tab: HeaderTab;
  readonly placement: SurfacePlacement;
  readonly activity: {
    readonly visible: boolean;
    readonly focused: boolean;
  };
}

// Keep the follow-up editor under the same React key while the tab changes
// from a draft to a task. The live tile mounts and measures behind its pane.
function OpeningPanes({
  mounts,
  activateSurface,
}: {
  readonly activateSurface: TopLevelSurfaceActivator | null;
  readonly mounts: readonly MountedTopLevelSurface[];
}) {
  const drafts = useStore(pendingTasks);
  const openings = useStore(openingConversations);
  useLayoutEffect(() => {
    for (const [id, opening] of openings) {
      if (
        !mounts.some(
          ({ tab, activity }) =>
            tab.kind === "epic" && tab.id === id && activity.visible,
        )
      )
        opening.finish();
    }
  }, [mounts, openings]);
  return mounts.map((mount) => {
    const { tab, activity } = mount;
    if (!activity.visible) return null;
    const opening = tab.kind === "epic" ? openings.get(tab.id) : undefined;
    const task = tab.kind === "draft" ? drafts.get(tab.id) : opening;
    if (!task) return null;
    return (
      <OpeningPane
        key={opening?.destination.draftId ?? tab.id}
        task={task}
        mount={mount}
        activateSurface={activateSurface}
      />
    );
  });
}

function OpeningPane({
  task,
  mount,
  activateSurface,
}: {
  readonly mount: MountedTopLevelSurface;
  readonly activateSurface: TopLevelSurfaceActivator | null;
  readonly task: PendingTask | OpeningConversation;
}) {
  const modal = useAnySystemOverlayActive();
  const focused = mount.activity.focused && !modal;
  const opening = task instanceof OpeningConversation ? task : undefined;
  const activeTile = useActiveTileRef(opening?.destination.tabId);
  const selected = useRef(false);
  useLayoutEffect(() => {
    if (!opening) return;
    // Wait for the seeded tile to open once. Closing it or choosing another
    // tile keeps the task tab visible, but ends this conversation's opening.
    if (
      activeTile?.type === "chat" &&
      activeTile.id === opening.destination.chatId
    )
      selected.current = true;
    else if (selected.current) opening.finish();
  }, [activeTile, opening]);
  const pane = usePaneActivationOwnership({
    active: mount.activity.focused,
    activate: () => activateSurface?.(mount.tab),
  });
  return (
    <div
      className={cn(
        surfaceClassName(mount.placement),
        "z-10 task-ground-scope canvas-token-scope bg-canvas",
      )}
      style={surfaceStyle(mount.placement)}
      data-visible="true"
      data-primary-focus-scope="true"
      onFocusCapture={pane.onFocusCapture}
      onPointerDownCapture={pane.onPointerDownCapture}
      onPointerCancelCapture={pane.onPointerCancelCapture}
    >
      <PendingTaskSurface task={task} focused={focused} />
    </div>
  );
}

function TopLevelSurfaceMount(props: {
  readonly mount: MountedTopLevelSurface;
  readonly activateSurface: TopLevelSurfaceActivator | null;
  readonly surfaceFocusIntents: RefObject<
    Map<string, PaneActivationFocusIntent>
  >;
}): ReactNode {
  const { mount, activateSurface, surfaceFocusIntents } = props;
  const activate = useCallback(() => {
    activateSurface?.(mount.tab);
  }, [activateSurface, mount.tab]);
  const paneActivation = usePaneActivationOwnership({
    active: mount.activity.focused,
    activate,
  });
  const covered = useStore(
    openingConversations,
    (entries) => mount.tab.kind === "epic" && entries.has(mount.tab.id),
  );
  const surfaceKey = tabRefKey(mount.tab);
  const { focusIntent } = paneActivation;
  useLayoutEffect(() => {
    const intents = surfaceFocusIntents.current;
    intents.set(surfaceKey, focusIntent);
    return () => {
      if (intents.get(surfaceKey) === focusIntent) intents.delete(surfaceKey);
    };
  }, [focusIntent, surfaceFocusIntents, surfaceKey]);

  return (
    <PaneActivationFocusIntentContext.Provider value={focusIntent}>
      <div
        aria-hidden={!mount.activity.visible || covered}
        inert={covered}
        className={cn(
          surfaceClassName(mount.placement),
          mount.tab.kind === "epic" && "task-ground-scope canvas-token-scope",
        )}
        data-focused={mount.activity.focused ? "true" : "false"}
        data-shell-sheet={mount.tab.kind === "epic" ? undefined : "route"}
        data-surface-kind={mount.tab.kind}
        data-surface-ref={surfaceKey}
        data-testid={`top-level-surface-${mount.tab.kind}-${mount.tab.id}`}
        data-visible={mount.activity.visible ? "true" : "false"}
        onFocusCapture={paneActivation.onFocusCapture}
        onPointerDownCapture={paneActivation.onPointerDownCapture}
        onPointerCancelCapture={paneActivation.onPointerCancelCapture}
        style={{
          ...surfaceStyle(mount.placement),
          anchorName:
            mount.tab.kind === "epic"
              ? undefined
              : browserGuestCssSheetAnchorName(mount.tab.id),
        }}
      >
        <TopLevelSurfaceOwnActivationContext.Provider value={paneActivation}>
          <TabSurfaceActivityProvider activity={mount.activity}>
            <SurfacePresentationBoundary
              visible={mount.activity.visible}
              focused={mount.activity.focused}
            >
              {mount.tab.kind === "home" ||
              mount.tab.kind === "draft" ||
              mount.tab.kind === "settings" ? (
                <SoundtrackPlaybackControls placement="surface" />
              ) : null}
              {/* A retained hidden tab must start its loading delay only when
                the user actually opens it. */}
              <Suspense
                fallback={
                  mount.activity.visible ? <DelayedRoutePendingScreen /> : null
                }
              >
                <PendingTaskHosted value={mount.tab.kind === "draft"}>
                  <TabSurface tab={mount.tab} />
                </PendingTaskHosted>
              </Suspense>
            </SurfacePresentationBoundary>
          </TabSurfaceActivityProvider>
        </TopLevelSurfaceOwnActivationContext.Provider>
      </div>
    </PaneActivationFocusIntentContext.Provider>
  );
}

/**
 * Turning the Home tab off while Home is the selected surface would leave the
 * window with `activeItemId === null` and nothing rendering it. Start New is
 * where that selection goes: it is the other surface reachable with no task
 * open, and it is what `/` resolved to before Home existed.
 *
 * Keyed on the FLIP, not on the flag's value: an app that boots with Home off
 * and an empty strip is the ordinary pre-Home empty state and must be left
 * exactly alone.
 *
 * IDEMPOTENT, and for the same reason `resolveSteppedLanding`'s draft arm is:
 * the existing Start New page is named explicitly, so toggling the setting off,
 * on, and off again re-selects the one draft instead of stacking a fresh tab
 * per flip. Only a window that has never had one mints.
 */
function useHomeTabDisabledFallback(
  enabled: boolean,
  activeItemId: string | null,
): void {
  const navigate = useNavigate();
  const previouslyEnabledRef = useRef(enabled);
  useEffect(() => {
    const previouslyEnabled = previouslyEnabledRef.current;
    previouslyEnabledRef.current = enabled;
    if (enabled || !previouslyEnabled || activeItemId !== null) return;
    const existingDraftId = resumableLandingDraftId();
    // REPLACE, because the entry being left is Home's own and Home has just
    // stopped existing. Pushing over it puts a destination that renders
    // nothing one Back press away, and Back is the one gesture a user
    // reaches for when a surface changes under them.
    if (existingDraftId === null) {
      startNewTask({ replace: true, environmentId: null });
      return;
    }
    navigateToTabIntent(navigate, draftTabIntent(existingDraftId), {
      replace: true,
    });
  }, [activeItemId, enabled, navigate]);
}

/**
 * The MRU keep-alive set, and the one surface deliberately left out of it.
 *
 * Home is mounted by `TopLevelTabHost` itself - latched on its first activation
 * and kept for the rest of the session - instead of competing for a slot here.
 * Two reasons: it reads live cross-task streams (running agents, pending
 * prompts) whose whole value is being warm the moment the user looks at them,
 * so an eviction after a few tab switches would defeat the surface's purpose;
 * and it has no strip ref, so there is no key for it to occupy a slot with in
 * the first place - `availableRefKeys` derives from `items`, which Home is
 * never in. It therefore cannot displace a task surface from the cap.
 */
function useMountedSurfaceKeys(
  availableRefKeys: ReadonlyArray<string>,
  activeRefKeys: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const activeSignature = activeRefKeys.join("\u001f");
  const [seenActiveSignature, setSeenActiveSignature] =
    useState(activeSignature);
  const [recency, setRecency] = useState<ReadonlyArray<string>>(activeRefKeys);

  if (activeSignature !== seenActiveSignature) {
    setSeenActiveSignature(activeSignature);
    setRecency((previous) =>
      advanceTopLevelSurfaceRecency(activeRefKeys, previous),
    );
  }

  return useMemo(
    () => retainedTopLevelSurfaceKeys(availableRefKeys, activeRefKeys, recency),
    [activeRefKeys, availableRefKeys, recency],
  );
}

function FillableSplitSlots(props: {
  readonly item: SplitStripItem;
}): ReactNode {
  return (["left", "right"] as const).flatMap((side) => {
    const slot = side === "left" ? props.item.left : props.item.right;
    if (slot.kind === "tab") return [];
    const placement = splitSidePlacement(props.item, side);
    return (
      <FillableSplitSlot
        key={`${props.item.id}:${side}`}
        splitId={props.item.id}
        side={side}
        slot={slot}
        placement={placement}
        focused={props.item.focusedSide === side}
      />
    );
  });
}

function FillableSplitSlot(props: {
  readonly splitId: string;
  readonly side: SplitSideName;
  readonly slot: Exclude<SplitSide, { readonly kind: "tab" }>;
  readonly placement: SurfacePlacement;
  readonly focused: boolean;
}): ReactNode {
  const dropData: TopLevelFillableTarget = {
    kind: TOP_LEVEL_FILLABLE_TARGET,
    splitId: props.splitId,
    side: props.side,
  };
  const { setNodeRef, isOver } = useDroppable({
    id: fillableSlotDropId(props.splitId, props.side),
    data: dropData,
  });
  const dropActive = useFillableSlotDropActive(dropData, isOver);
  return (
    <div
      ref={setNodeRef}
      aria-label="Fillable split slot"
      className={cn(
        surfaceClassName(props.placement),
        dropActive && "ring-2 ring-inset ring-primary",
      )}
      data-slot-kind={props.slot.kind}
      data-slot-side={props.side}
      data-drop-active={dropActive ? "true" : "false"}
      data-testid={`top-level-fillable-slot-${props.side}`}
      style={surfaceStyle(props.placement)}
      onFocusCapture={() => {
        tabCommandCoordinator.focusSplitSide({
          splitId: props.splitId,
          side: props.side,
        });
      }}
      onPointerDownCapture={() => {
        tabCommandCoordinator.focusSplitSide({
          splitId: props.splitId,
          side: props.side,
        });
      }}
    >
      <TabSurfaceActivityProvider
        activity={{ visible: true, focused: props.focused }}
      >
        <SurfacePresentationBoundary visible focused={props.focused}>
          <SplitSlotChooser
            splitId={props.splitId}
            side={props.side}
            slot={props.slot}
            dropActive={dropActive}
          />
        </SurfacePresentationBoundary>
      </TabSurfaceActivityProvider>
    </div>
  );
}

/**
 * Whether releasing the current drag here would actually commit.
 *
 * `isOver` on its own is not enough: it reports pure hit geometry, so it would
 * light the slot up for a drag the live guard will refuse - a tab that is
 * already a group member, a structurally locked tab, or a suppressed command
 * ledger - promising a drop that then silently does nothing. Routing through
 * the same resolver the commit uses keeps the highlight and the outcome in
 * agreement.
 */
function useFillableSlotDropActive(
  target: TopLevelFillableTarget,
  isOver: boolean,
): boolean {
  const activeHeaderTab = useEpicDndStore((state) => state.activeHeaderTab);
  const layout = useTabsStore(
    useShallow((state) => ({
      version: state.version,
      items: state.items,
      activeItemId: state.activeItemId,
      systemTabs: state.systemTabs,
    })),
  );
  // `resolveValidatedTopLevelTabDrop` consults the structural-lock registry,
  // which lives outside both stores above. The answer is read as the
  // registry's snapshot, so a lock taken or released mid-drag reaches the
  // highlight: the compiler memoizes a render-time call on its arguments, and
  // none of them change when the registry does.
  return useSyncExternalStore(
    subscribeTabStructuralLocks,
    () =>
      isOver &&
      activeHeaderTab !== null &&
      resolveValidatedTopLevelTabDrop(activeHeaderTab, target, layout) !== null,
    () => false,
  );
}

function TabSurface(props: { readonly tab: HeaderTab }): ReactNode {
  switch (props.tab.kind) {
    case "epic":
      return <EpicTabSurface tab={props.tab} />;
    case "sample-workspace":
      return tabSurfaceDescriptor("sample-workspace").render(props.tab);
    case "draft":
      return tabSurfaceDescriptor("draft").render(props.tab);
    case "history":
      return tabSurfaceDescriptor("history").render(props.tab);
    case "settings":
      return tabSurfaceDescriptor("settings").render(props.tab);
    case "home":
      return tabSurfaceDescriptor("home").render(props.tab);
  }
}

function EpicTabSurface(props: {
  readonly tab: Extract<HeaderTab, { kind: "epic" }>;
}): ReactNode {
  const surfaceMode = useEpicCanvasStore(
    (state) => state.tabsById[props.tab.id]?.surfaceMode,
  );
  if (surfaceMode?.kind === "phase-migration") {
    return (
      <PhaseMigrationSurface
        phaseId={surfaceMode.phaseId}
        tabId={props.tab.id}
      />
    );
  }
  return tabSurfaceDescriptor("epic").render(props.tab);
}

function placementForRef(
  activeItem: StripItem | null,
  tab: HeaderTab,
): SurfacePlacement {
  if (activeItem === null) return { kind: "hidden" };
  if (activeItem.kind === "tab") {
    return refsMatch(activeItem.ref, tab)
      ? { kind: "single" }
      : { kind: "hidden" };
  }
  if (refsMatch(activeItem.left, tab)) {
    return splitSidePlacement(activeItem, "left");
  }
  if (refsMatch(activeItem.right, tab)) {
    return splitSidePlacement(activeItem, "right");
  }
  return { kind: "hidden" };
}

function splitSidePlacement(
  item: SplitStripItem,
  side: SplitSideName,
): SurfacePlacement {
  const leftWidth = `${item.leftRatio * 100}%`;
  if (side === "left") return { kind: "left", width: leftWidth };
  return {
    kind: "right",
    left: leftWidth,
    width: `${(1 - item.leftRatio) * 100}%`,
  };
}

function surfacePlacementKey(
  tab: HeaderTab,
  placement: SurfacePlacement,
): string {
  switch (placement.kind) {
    case "hidden":
    case "single":
      return `${tabRefKey(tab)}:${placement.kind}`;
    case "left":
      return `${tabRefKey(tab)}:left:${placement.width}`;
    case "right":
      return `${tabRefKey(tab)}:right:${placement.left}:${placement.width}`;
  }
}

function surfaceClassName(placement: SurfacePlacement): string {
  return cn(
    // `overflow-clip`, not `overflow-hidden` - same reason as the host above:
    // a surface mount that can scroll programmatically never scrolls back.
    "absolute inset-y-0 flex h-full min-h-0 min-w-0 flex-col overflow-clip",
    placement.kind === "single" && "inset-x-0",
    placement.kind === "hidden" && "hidden pointer-events-none",
  );
}

function surfaceStyle(placement: SurfacePlacement): CSSProperties | undefined {
  switch (placement.kind) {
    case "hidden":
    case "single":
      return undefined;
    case "left":
      return { left: "0%", width: placement.width };
    case "right":
      return { left: placement.left, width: placement.width };
  }
}
