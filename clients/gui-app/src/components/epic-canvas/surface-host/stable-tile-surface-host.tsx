/**
 * The fixed connected overlay plane itself.
 *
 * One flat host, keyed by `instanceId`, above every retained top-level
 * surface and below the app-wide `DndContext` (mounted inside
 * `TopLevelTabHost`, itself inside `RootDndProvider`). A member's record is
 * a stable, permanently connected DOM container; structural moves reassign
 * its rect/environment, never its React parent or DOM parent, which is why
 * the host must be above EpicSurface.
 *
 * `renderRecordBody` is the seam the design calls a "synthetic ready
 * slot/body seam": nothing in production supplies a real one yet (the host
 * routes chats through it), so `TopLevelTabHost` passes a no-op and only
 * the permanent jsdom lifecycle suite - and a future dev-desktop
 * synthetic-body check - ever supply a real renderer.
 *
 * Layer contract (the permanent surface plane and geometry):
 * the plane is `pointer-events:none` at the root
 * auto/zero stacking layer; each record is `pointer-events:auto`,
 * `overflow:hidden`, and gets NO positive z-index of its own, so pane
 * drag shields/drop previews and document portals (which DO carry positive
 * z-index) always paint above every record without depending on DOM order.
 *
 * Presentation contract: the PLANE ROOT carries
 * no `aria-hidden` of its own - an aria-hidden ancestor hides every
 * descendant regardless of the descendant's own `aria-hidden` value, which
 * would erase every future visible hosted body from the accessibility tree.
 * Visibility is a per-RECORD concern only. A record that is not PRESENTED
 * (`isTileSurfacePresented`: its top level is hidden, or its pane has another
 * tab selected while it is merely retained) is `aria-hidden`, `inert`,
 * AND non-painted via `visibility:hidden` (Tailwind's `invisible`) rather
 * than `display:none`: `visibility:hidden` keeps the box's layout - and
 * this module's own geometry-coordinator-applied `transform`/`width`/
 * `height` - intact while hidden, so a later re-show needs no re-measure or
 * reflow; `display:none` would collapse the box out of layout entirely and
 * force one on re-show. The explicit focus-relinquishment protocol
 * (`runPresentationLossBlur`) is the
 * "presentation-loss blur" - `inert` alone does not reliably force a browser
 * to blur a focused descendant, so this module does not claim it does.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  use,
  memo,
  Suspense,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { cn } from "@/lib/utils";
import { useMessageBoxOnlyGuard } from "@/components/epic-tabs/task-create-pending";
import {
  SurfaceHoldContext,
  useSurfaceHold,
  type SurfaceHold,
} from "@/components/epic-canvas/surface-host/surface-hold";
import { HostedTileBodyBoundary } from "@/components/epic-canvas/surface-host/hosted-tile-body-boundary";
import { ConcealmentKeepsBoxContext } from "@/components/epic-canvas/surface-host/concealment-keeps-box-context";
import {
  PaneFocusProbeContext,
  PanePortalContainerContext,
  PaneSurfaceActivityContext,
  PaneVisibilityContext,
  runPresentationLossBlur,
  usePaneVisible,
} from "@/components/epic-tabs/pane-visibility-context";
import { PaneActivationFocusIntentContext } from "@/components/epic-canvas/pane-activation";
import { RestoredChatComposerOwner } from "@/components/chat/composer/restored-chat-composer";
import {
  SelectedRestoredChatDraftContext,
  type BoundRestoredChatDraft,
} from "@/lib/composer/restored-chat-draft";
import {
  getTileSurfaceMembership,
  subscribeTileSurfaceMembership,
} from "@/components/epic-canvas/surface-host/tile-surface-membership";
import {
  getTileSurfaceEnvironment,
  hasLiveTileEnvironment,
  isTileSurfacePaintHeld,
  isTileSurfacePresented,
  subscribeTileSurfaceEnvironment,
  subscribeTileSurfacePaintHold,
  type ReadyTileSurfaceEnvironment,
  type TileSurfaceEnvironment,
} from "@/components/epic-canvas/surface-host/tile-surface-environment-registry";
import {
  registerTileSurfaceGeometryHost,
  registerTileSurfaceGeometryPassSentinel,
  registerTileSurfaceGeometrySlot,
  remeasureTileSurfaceGeometrySlot,
  requestTileSurfaceGeometryPass,
  type TileSurfaceRect,
} from "@/components/epic-canvas/surface-host/tile-surface-geometry-coordinator";
import {
  HOSTED_TILE_RECORD_SELECTOR,
  HOSTED_TILE_INSTANCE_ID_ATTRIBUTE,
  HOSTED_TILE_PANE_ID_ATTRIBUTE,
  HOSTED_TILE_VIEW_TAB_ID_ATTRIBUTE,
  HOSTED_TILE_VIEW_TAB_KIND_ATTRIBUTE,
} from "@/components/epic-canvas/surface-host/hosted-tile-dom";
import { resolveHostedTileOwnership } from "@/components/epic-canvas/surface-host/hosted-tile-resolver";
import { claimHostedPaneActivation } from "@/components/epic-canvas/pane-activation";
import { useChatTileComposing } from "@/components/chat/composer/composer-composition";
import { isChatRemoteDeleted } from "@/components/epic-canvas/surface-host/remote-deleted-chat-registry";
import { useRestoredWindowChat } from "@/providers/windows-bridge-context";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { subscribeAccountPreferences } from "@/lib/persist/preference-storage";
import { HostRuntimeContext } from "@/lib/host/runtime";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useTabsStore } from "@/stores/tabs/store";
import { OpeningChatTranscript } from "@/components/epic-canvas/renderers/chat-tile-opening-body";
import { OpeningChatRecordDock } from "@/components/epic-canvas/surface-host/opening-chat-record";
import {
  useLiveTranscript,
  useRecordOpening,
  type OpeningRecord,
} from "@/components/epic-canvas/surface-host/opening-record";
import { TranscriptShownContext } from "@/components/chat/transcript-shown-context";
import {
  selectOpeningHandoff,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";

export interface StableTileSurfaceHostProps {
  readonly renderRecordBody: (
    environment: ReadyTileSurfaceEnvironment,
  ) => ReactNode;
}

function useRestoredRecordPin(
  claimedInstanceId: string | undefined,
  closedInstanceId: string | null,
) {
  const [restore, setRestore] = useState<{
    readonly instanceId: string;
    readonly settled: boolean;
  } | null>(null);
  if (restore?.settled === false && restore.instanceId === closedInstanceId) {
    setRestore({ instanceId: restore.instanceId, settled: true });
  } else if (
    claimedInstanceId !== undefined &&
    restore?.instanceId !== claimedInstanceId
  ) {
    setRestore({ instanceId: claimedInstanceId, settled: false });
  }
  const settle = useCallback((instanceId: string) => {
    setRestore((current) => {
      if (current?.instanceId !== instanceId || current.settled) return current;
      return { instanceId, settled: true };
    });
  }, []);
  return {
    settle,
    pendingId: restore?.settled === false ? restore.instanceId : null,
    settledId: restore?.settled === true ? restore.instanceId : null,
  };
}

export function StableTileSurfaceHost(
  props: StableTileSurfaceHostProps,
): ReactNode {
  const restored = use(SelectedRestoredChatDraftContext);
  const memberInstanceIds = useSyncExternalStore(
    subscribeTileSurfaceMembership,
    getTileSurfaceMembership,
    getTileSurfaceMembership,
  );
  const restoredTile = useRestoredWindowChat()?.tile;
  // A pending draft can outlive a parked or repointing hosted body. After
  // settlement the record follows normal membership, keeping its order if
  // it is still hosted so React does not move the editor's DOM node.
  const restoredInstanceId = useEpicCanvasStore((state) => {
    if (restoredTile === undefined) return null;
    const { epicId, viewTabId, tileInstanceId, chatId } = restoredTile;
    const tile =
      state.canvasByTabId[viewTabId]?.tilesByInstanceId[tileInstanceId];
    return state.openTabOrder.includes(viewTabId) &&
      state.tabsById[viewTabId]?.epicId === epicId &&
      tile?.type === "chat" &&
      tile.id === chatId
      ? tileInstanceId
      : null;
  });
  const closedRestoreId =
    restoredTile !== undefined &&
    (restoredInstanceId === null ||
      isChatRemoteDeleted(restoredTile.tileInstanceId))
      ? restoredTile.tileInstanceId
      : null;
  const restoredPin = useRestoredRecordPin(
    restored?.tile.tileInstanceId,
    closedRestoreId,
  );
  const recordInstanceIds = restoredRecordOrder(
    memberInstanceIds,
    restoredInstanceId,
    restoredPin.pendingId,
  );
  const registerHostElement = useCallback(
    (element: HTMLDivElement | null): (() => void) | undefined => {
      if (element === null) return undefined;
      return registerTileSurfaceGeometryHost(element);
    },
    [],
  );
  const registerPassSentinel = useCallback(
    (element: HTMLDivElement | null): (() => void) | undefined => {
      if (element === null) return undefined;
      return registerTileSurfaceGeometryPassSentinel(element);
    },
    [],
  );
  const claimHostedPointerDown = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      const { target } = event;
      if (!(target instanceof Element)) return;
      const ownership = resolveHostedTileOwnership(target);
      if (ownership === null) return;
      // Descendant preventDefault does not suppress claims, matching the
      // physical capture path; the deferred attribute is the opt-out.
      claimHostedPaneActivation(ownership.viewTabId, ownership.paneId, {
        defaultPrevented: event.defaultPrevented,
        scope: target.closest(HOSTED_TILE_RECORD_SELECTOR),
        target,
      });
    },
    [],
  );

  return (
    <div
      ref={registerHostElement}
      data-testid="stable-tile-surface-host"
      // Every hosted record is a task's tile, so the plane stands on the
      // task's ground with the canvas's tokens, as the tiles it lifts out of
      // the canvas did.
      className="task-ground-scope canvas-token-scope pointer-events-none absolute inset-0 z-0"
      onPointerDownCapture={claimHostedPointerDown}
    >
      <div
        ref={registerPassSentinel}
        aria-hidden
        className="invisible absolute left-0 top-0 h-0 w-0"
      />
      {Array.from(recordInstanceIds, (instanceId) => (
        <TileSurfaceRecord
          key={instanceId}
          instanceId={instanceId}
          renderBody={props.renderRecordBody}
          restored={
            restored?.tile.tileInstanceId === instanceId &&
            restoredPin.settledId !== instanceId
              ? restored
              : null
          }
          onRestoreSettled={restoredPin.settle}
        />
      ))}
    </div>
  );
}

function restoredRecordOrder(
  members: ReadonlySet<string>,
  restoredId: string | null,
  pinnedId: string | null,
): Iterable<string> {
  if (restoredId === null || isChatRemoteDeleted(restoredId)) return members;
  if (restoredId !== pinnedId && !members.has(restoredId)) return members;
  return [restoredId, ...Array.from(members).filter((id) => id !== restoredId)];
}

function applyRectToElement(element: HTMLElement, rect: TileSurfaceRect): void {
  element.style.transform = `translate(${rect.left}px, ${rect.top}px)`;
  element.style.width = `${rect.width}px`;
  element.style.height = `${rect.height}px`;
}

function isUsableTileSurfaceRect(rect: TileSurfaceRect): boolean {
  return rect.width > 0 && rect.height > 0;
}

function sameTileSurfaceRect(
  applied: TileSurfaceRect | null,
  rect: TileSurfaceRect,
): boolean {
  return (
    applied !== null &&
    applied.left === rect.left &&
    applied.top === rect.top &&
    applied.width === rect.width &&
    applied.height === rect.height
  );
}

function viewTabIdOf(environment: TileSurfaceEnvironment): string | null {
  return environment?.placement.viewTabId ?? null;
}

const TileSurfaceRecord = memo(function TileSurfaceRecord(props: {
  readonly instanceId: string;
  readonly renderBody: (environment: ReadyTileSurfaceEnvironment) => ReactNode;
  readonly restored: BoundRestoredChatDraft | null;
  readonly onRestoreSettled: (instanceId: string) => void;
}): ReactNode {
  const { instanceId } = props;
  const subscribe = useCallback(
    (listener: () => void) =>
      subscribeTileSurfaceEnvironment(instanceId, listener),
    [instanceId],
  );
  const getSnapshot = useCallback(
    () => getTileSurfaceEnvironment(instanceId),
    [instanceId],
  );
  const environment = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const composing = useChatTileComposing(instanceId);
  const elementRef = useRef<HTMLDivElement | null>(null);
  // A paint hold (`holdTileSurfacePaint`) is mirrored onto the element as
  // `data-paint-held` outside React: it is taken and released around a
  // reveal, and a re-render here would render the whole revealed body again.
  useLayoutEffect(() => {
    const element = elementRef.current;
    if (element === null) return undefined;
    const mirror = (): void => {
      if (isTileSurfacePaintHeld(instanceId)) {
        element.setAttribute("data-paint-held", "true");
      } else {
        element.removeAttribute("data-paint-held");
      }
    };
    mirror();
    return subscribeTileSurfacePaintHold(instanceId, mirror);
  }, [instanceId]);
  const appliedRectRef = useRef<TileSurfaceRect | null>(null);
  const appliedRectHasArea = useCallback((): boolean => {
    const applied = appliedRectRef.current;
    return applied !== null && isUsableTileSurfaceRect(applied);
  }, []);
  const [canMountBody, setCanMountBody] = useState(false);
  const {
    binding: restored,
    ownsDock,
    restoreFocused,
    restoreMayConfirm,
  } = useRecordRestoredDraft(props.restored, canMountBody);
  const opening = useRecordOpening(environment);
  const slotElement = environment?.services.geometryAnchorElement ?? null;
  const presented = isTileSurfacePresented(environment);
  const visible = presented || restoreFocused;

  useLayoutEffect(() => {
    if (slotElement === null) return undefined;
    const element = elementRef.current;
    if (element === null) return undefined;
    return registerTileSurfaceGeometrySlot(instanceId, slotElement, (rect) => {
      const hasUsableRect = isUsableTileSurfaceRect(rect);
      // A hidden top-level tab's slot lives below a display:none ancestor and
      // therefore reports 0x0 when any shared ResizeObserver target changes.
      // Keep this record's last usable geometry while hidden so its still-
      // mounted body cannot reflow at zero width and publish bogus item sizes.
      // Visible records must still accept a real zero rect (for example when a
      // pane is collapsed) so they do not leave an interactive stale overlay.
      // A retained-but-deselected chat is the same case arriving from the
      // pane instead of the header, hence the shared presented predicate
      // rather than `topLevelVisible` alone.
      const currentlyVisible = isTileSurfacePresented(
        getTileSurfaceEnvironment(instanceId),
      );
      if (!currentlyVisible && !hasUsableRect) return;
      // An unchanged rect is not written: the write would invalidate the
      // record's layout for nothing.
      if (!sameTileSurfaceRect(appliedRectRef.current, rect)) {
        applyRectToElement(element, rect);
        appliedRectRef.current = rect;
      }
      setCanMountBody(true);
    });
  }, [instanceId, slotElement]);

  // Showing a record moves nothing by itself, so a show reads no layout: the
  // slot either still has the rect this record holds, or the coordinator reads
  // it in its next delivery - after this frame's layout, before its paint -
  // and delivers the new one, including a slot that stayed 0x0. A body that has never mounted
  // is the exception: its mount latch opens on a rect read now, so it mounts
  // in this commit. Only records born hidden wait for usable geometry; once
  // mounted, the body stays mounted.
  const wasVisibleRef = useRef(visible);
  useLayoutEffect(() => {
    const wasVisible = wasVisibleRef.current;
    wasVisibleRef.current = visible;
    if (!visible || wasVisible) return;
    if (canMountBody) requestTileSurfaceGeometryPass(instanceId);
    else remeasureTileSurfaceGeometrySlot(instanceId);
  }, [canMountBody, instanceId, visible]);

  // A hosted record going hidden is a physically distant sibling of
  // `SurfacePresentationBoundary`'s own portal container, so that
  // boundary's own presentation-loss blur (scoped to ITS container) never
  // reaches a focused descendant here. Reuse the same protocol directly
  // rather than reimplementing it.
  useEffect(() => {
    if (visible) return;
    const element = elementRef.current;
    const active = document.activeElement;
    if (
      element !== null &&
      active instanceof HTMLElement &&
      element.contains(active)
    ) {
      runPresentationLossBlur(() => active.blur());
    }
  }, [visible]);

  const messageBoxOnly = useMessageBoxOnlyGuard(viewTabIdOf(environment));
  const { sessionHold, held } = useRecordHold(
    environment,
    composing,
    visible && restored === null && opening === null,
    elementRef,
  );

  return (
    <div
      ref={elementRef}
      aria-hidden={!visible}
      inert={!visible || held.inert}
      onFocusCapture={messageBoxOnly.onFocusCapture}
      className={cn(
        "absolute left-0 top-0 overflow-hidden",
        // The anchor gives the pane's border box. Match its Courier toggle
        // inset so panel height units resolve against the same content box.
        (ownsDock || opening !== null) &&
          "[anchor-scope:--restored-chat-pane] [&:has([data-chat-pane].pt-12)>[data-restored-chat-dock-pane]]:pt-12",
        presented && hasLiveTileEnvironment(environment)
          ? "pointer-events-auto"
          : "pointer-events-none",
        // `visibility: hidden` can leave independently composited descendant
        // layers painted for several frames in Electron. Opacity makes the
        // retained record an atomic invisible compositor group while keeping
        // its last usable geometry available to the mounted body.
        !visible && "invisible opacity-0",
        // A held paint only skips drawing: the record stays visible, focusable
        // and readable so its body lays out under it. It sets nothing a
        // descendant inherits: an inherited value (`pointer-events`) restyles
        // every element of the transcript each time the hold is taken and
        // released.
        "data-[paint-held]:opacity-0",
        messageBoxOnly.className,
        held.className,
      )}
      data-testid={`stable-tile-surface-record-${instanceId}`}
      {...{ [HOSTED_TILE_INSTANCE_ID_ATTRIBUTE]: instanceId }}
      {...(environment !== null
        ? {
            [HOSTED_TILE_PANE_ID_ATTRIBUTE]: environment.placement.paneId,
            [HOSTED_TILE_VIEW_TAB_ID_ATTRIBUTE]:
              environment.placement.viewTabId,
            [HOSTED_TILE_VIEW_TAB_KIND_ATTRIBUTE]: "epic",
          }
        : {})}
    >
      {canMountBody && (environment !== null || ownsDock) ? (
        <SurfaceHoldContext value={sessionHold}>
          <HostedTileRecordBody
            instanceId={instanceId}
            environment={environment}
            restored={restored}
            onRestoreSettled={props.onRestoreSettled}
            restoreRequested={props.restored !== null}
            ownsDock={ownsDock}
            opening={opening}
            presented={presented}
            restoreFocused={restoreFocused}
            restoreMayConfirm={restoreMayConfirm}
            sessionHold={sessionHold}
            composing={composing}
            appliedRectHasArea={appliedRectHasArea}
            renderBody={props.renderBody}
          />
        </SurfaceHoldContext>
      ) : null}
    </div>
  );
});

/**
 * What the task's session holds in a record. The record's own element is held
 * only while it is `undocked`: a dock that has the box for a restored draft or
 * a new task's opening, and the body above it, are each held themselves.
 */
function useRecordHold(
  environment: TileSurfaceEnvironment | null,
  composing: boolean,
  undocked: boolean,
  elementRef: RefObject<HTMLElement | null>,
) {
  const asked = environment?.presentation.hold ?? "none";
  // A word being composed finishes first: an inert field ends it.
  const sessionHold = asked === "all" && composing ? "acts" : asked;
  const held = useSurfaceHold(undocked ? sessionHold : "none", elementRef);
  return { sessionHold, held };
}

function useRecordRestoredDraft(
  candidate: BoundRestoredChatDraft | null,
  bodyMounted: boolean,
) {
  const [owned, setOwned] = useState<BoundRestoredChatDraft | "retired" | null>(
    null,
  );
  if (owned === null && !bodyMounted && candidate?.mayEdit() === true) {
    setOwned(candidate);
  }
  const binding = owned === "retired" ? null : owned;
  const directory =
    binding === null ? undefined : use(HostRuntimeContext)?.directory;
  const subscribeToOwner = useCallback(
    (notify: () => void) => {
      if (binding === null) return () => undefined;
      const draftKey = chatDraftKey(binding.tile);
      const directorySubscription = directory?.onChange(notify);
      const unsubscribe = [
        useTabsStore.subscribe(notify),
        useEpicCanvasStore.subscribe(notify),
        useAuthStore.subscribe(notify),
        subscribeAccountPreferences(notify),
        getEpicSessionController().subscribe(notify),
        useComposerDraftStore.subscribe((next, previous) => {
          if (next.drafts[draftKey] !== previous.drafts[draftKey]) notify();
        }),
      ];
      return () => {
        directorySubscription?.dispose();
        unsubscribe.forEach((dispose) => dispose());
      };
    },
    [binding, directory],
  );
  const readOwner = useCallback(() => {
    if (binding === null || !binding.canRetain()) return "retired";
    if (binding.mayEdit())
      return binding.mayConfirm() ? "focused" : "focused-pending";
    return binding.mayConfirm() ? "background" : "background-pending";
  }, [binding]);
  const owner = useSyncExternalStore(subscribeToOwner, readOwner, readOwner);
  if (binding !== null && owner === "retired") setOwned("retired");
  return {
    binding: owner === "retired" ? null : binding,
    ownsDock: owned !== null,
    restoreFocused: owner === "focused" || owner === "focused-pending",
    restoreMayConfirm: owner === "focused" || owner === "background",
  };
}

function matchesRestoredRoute(
  environment: TileSurfaceEnvironment,
  restored: BoundRestoredChatDraft,
): boolean {
  return (
    environment !== null &&
    environment.identity.contentId === restored.tile.chatId &&
    environment.identity.hostId === restored.hostId &&
    environment.placement.epicId === restored.tile.epicId &&
    environment.placement.viewTabId === restored.tile.viewTabId
  );
}

interface HostedTileRecordBodyProps {
  readonly instanceId: string;
  readonly environment: TileSurfaceEnvironment;
  readonly restored: BoundRestoredChatDraft | null;
  readonly onRestoreSettled: (instanceId: string) => void;
  readonly restoreRequested: boolean;
  readonly ownsDock: boolean;
  /** The new task's opening this record drew before its task opened. */
  readonly opening: OpeningRecord | null;
  readonly presented: boolean;
  readonly restoreFocused: boolean;
  readonly restoreMayConfirm: boolean;
  readonly sessionHold: SurfaceHold;
  readonly composing: boolean;
  readonly appliedRectHasArea: () => boolean;
  readonly renderBody: StableTileSurfaceHostProps["renderRecordBody"];
}

function useHostedDockPresentation(props: HostedTileRecordBodyProps) {
  const { environment, restored, presented, restoreFocused } = props;
  const liveRouteMatches =
    restored === null || matchesRestoredRoute(environment, restored);
  const liveEnvironment =
    presented &&
    liveRouteMatches &&
    (restored === null || props.restoreMayConfirm)
      ? environment
      : null;
  const focused =
    presented &&
    environment?.presentation.topLevelFocused === true &&
    environment.canvasActivity.canvasPaneActive;
  return {
    activity: {
      visible: presented || restoreFocused,
      focused: focused || restoreFocused,
    },
    ...useHostedDockContexts(liveEnvironment, restored?.mayEdit),
    liveRouteMatches,
  };
}

function useHostedDockContexts(
  environment: TileSurfaceEnvironment,
  restoreProbe: (() => boolean) | undefined,
) {
  const inheritedFocusIntent = use(PaneActivationFocusIntentContext);
  const inheritedFocusProbe = use(PaneFocusProbeContext);
  return {
    focusProbe:
      environment?.services.isPaneFocusedNow ??
      restoreProbe ??
      inheritedFocusProbe,
    panePortal: environment?.services.panePortalContainer ?? null,
    focusIntent:
      environment?.paneActivation.focusIntent ?? inheritedFocusIntent,
  };
}

function HostedTileRecordBody(props: HostedTileRecordBodyProps): ReactNode {
  const {
    environment,
    restored,
    instanceId,
    presented,
    ownsDock,
    opening,
    onRestoreSettled,
    restoreRequested,
  } = props;
  const dock = useHostedDockPresentation(props);
  const paneVisible = usePaneVisible();
  // The live chat draws its own transcript in place of the opening's, which
  // goes once the live list shows its rows, or once there is no opening left
  // to draw: the live list is then shown as it is.
  const [liveTranscript, liveTranscriptListener] = useLiveTranscript();
  const openingHandoffActive = useInitialChatHandoffStore(
    (state) =>
      opening !== null && selectOpeningHandoff(state, opening.chat) !== null,
  );
  useLayoutEffect(() => {
    if (opening !== null && !openingHandoffActive)
      liveTranscriptListener.shown();
  }, [liveTranscriptListener, opening, openingHandoffActive]);
  useLayoutEffect(() => {
    // The binding was retired, or its claim arrived after the ordinary
    // body mounted and could no longer own a startup editor.
    if (restored === null && (ownsDock || restoreRequested))
      onRestoreSettled(instanceId);
  }, [instanceId, onRestoreSettled, ownsDock, restoreRequested, restored]);
  // Catch failures in lazy bodies and reset only when their anchor changes.
  const body = hasLiveTileEnvironment(environment) ? (
    <HostedTileBodyBoundary
      instanceId={instanceId}
      resetKey={environment.services.geometryAnchorElement}
    >
      <ConcealmentKeepsBoxContext value={props.appliedRectHasArea}>
        <Suspense fallback={null}>
          <TranscriptShownContext
            value={opening === null ? null : liveTranscriptListener}
          >
            {props.renderBody(environment)}
          </TranscriptShownContext>
        </Suspense>
      </ConcealmentKeepsBoxContext>
    </HostedTileBodyBoundary>
  ) : null;
  // The record chose its placement before the live body mounted. Keep that
  // body's tree position even when the restored draft loses its binding.
  if (!ownsDock && opening === null) return body;
  const surface = (
    <DockedRecordSurface presented={presented} sessionHold={props.sessionHold}>
      {body}
      {opening === null || liveTranscript === "shown" ? null : (
        <OpeningChatTranscript
          chat={opening.chat}
          liveDrawn={liveTranscript === "mounted"}
        />
      )}
    </DockedRecordSurface>
  );
  // A dock whose chat is not presented is hidden, though it keeps its box:
  // what asks whether the chat is shown (a message box taking a drop, a
  // chat marked seen) reads it, also while a restore is pending and no live
  // body says so.
  return (
    <PaneVisibilityContext value={paneVisible ? dock.activity.visible : false}>
      <PaneSurfaceActivityContext value={dock.activity}>
        <PaneFocusProbeContext value={dock.focusProbe}>
          <PanePortalContainerContext value={dock.panePortal}>
            <PaneActivationFocusIntentContext value={dock.focusIntent}>
              {opening !== null && !ownsDock ? (
                <OpeningChatRecordDock
                  opening={opening}
                  environment={environment}
                  presented={presented}
                  focused={dock.activity.focused}
                  sessionHold={props.sessionHold}
                >
                  {surface}
                </OpeningChatRecordDock>
              ) : (
                <RestoredChatComposerOwner
                  binding={restored}
                  showPending={dock.activity.focused}
                  liveRouteMatches={dock.liveRouteMatches}
                  livePresented={presented}
                  maySettle={props.restoreMayConfirm}
                  sessionHold={props.sessionHold}
                  composing={props.composing}
                  onSettled={onRestoreSettled}
                >
                  {surface}
                </RestoredChatComposerOwner>
              )}
            </PaneActivationFocusIntentContext>
          </PanePortalContainerContext>
        </PaneFocusProbeContext>
      </PaneSurfaceActivityContext>
    </PaneVisibilityContext>
  );
}

/** What a record with a dock draws above it: the live body, or its opening. */
function DockedRecordSurface(props: {
  readonly presented: boolean;
  readonly sessionHold: SurfaceHold;
  readonly children: ReactNode;
}): ReactNode {
  const elementRef = useRef<HTMLDivElement | null>(null);
  const held = useSurfaceHold(
    props.presented ? props.sessionHold : "none",
    elementRef,
  );
  return (
    <div
      ref={elementRef}
      className={cn(
        "relative h-full min-h-0",
        !props.presented && "invisible",
        held.className,
      )}
      inert={!props.presented || held.inert}
    >
      {props.children}
    </div>
  );
}
