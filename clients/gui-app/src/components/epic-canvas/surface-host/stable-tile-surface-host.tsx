import {
  FirstChatSurface,
  CalmChatWait,
  ChatWaitLine,
} from "../first-chat-wait";
import { useGuardedComposerFocus } from "./use-guarded-composer-focus";
import { useFirstChatHidden } from "../first-chat-pending";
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
 * tab selected while it is merely retained) is `aria-hidden` and hidden in
 * one of two ways. Both keep the box's layout - and this module's own
 * geometry-coordinator-applied `transform`/`width`/`height` - so a later
 * re-show needs no re-measure or reflow, which `display:none` would force.
 *
 * - It RESTS (`data-resting`): it is covered, not drawn and out of reach of
 *   the pointer, and the boxes that take text in it aren't visible
 *   (`tile-surface-rest.css`). The rest of its content inherits nothing from
 *   that, so a switch restyles the record and these few boxes instead of the
 *   whole transcript. For the same reason no class changes on a record that
 *   goes to rest or returns: a rule that names an ancestor's class would
 *   restyle the transcript under it. `tile-surface-rest.ts` keeps Tab, focus
 *   and selections out.
 * - A record that holds a live frame, and every record in the phone app, is
 *   `inert` and `invisible` instead. A page under a cover is told that it is
 *   out of view, and an app or a player that pauses on that would stop with
 *   its chat; and the phones' engines are not known to keep focus, taps and
 *   scroll through a rest.
 *
 * The explicit focus-relinquishment protocol (`runPresentationLossBlur`) is
 * the "presentation-loss blur" - neither way of hiding reliably makes a
 * browser blur a focused descendant, so this module does not claim it does.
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
import { isMobileApp } from "@/lib/mobile-app";
import { getNativeKeyboardState } from "@/lib/native-keyboard";
import { useAuthStore } from "@/stores/auth/auth-store";
import { cn } from "@/lib/utils";
import { useMessageBoxOnlyGuard } from "@/components/epic-tabs/task-create-pending";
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
  hasTileSurfaceLiveFrame,
  subscribeTileSurfaceLiveFrames,
} from "@/components/epic-canvas/surface-host/tile-surface-holds";
import {
  isUsableTileSurfaceRect,
  registerTileSurfaceGeometryHost,
  registerTileSurfaceGeometryPassSentinel,
  registerTileSurfaceGeometrySlot,
  remeasureTileSurfaceGeometrySlot,
  requestTileSurfaceGeometryPass,
  type TileSurfaceRect,
} from "@/components/epic-canvas/surface-host/tile-surface-geometry-coordinator";
import { RecordRestsContext } from "@/components/epic-canvas/surface-host/record-rests-context";
import {
  hostTileSurface,
  restTileSurface,
} from "@/components/epic-canvas/surface-host/tile-surface-rest";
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

export function StableTileSurfaceHost(
  props: StableTileSurfaceHostProps,
): ReactNode {
  const recordInstanceIds = useSyncExternalStore(
    subscribeTileSurfaceMembership,
    getTileSurfaceMembership,
    getTileSurfaceMembership,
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
        />
      ))}
    </div>
  );
}

function applyRectToElement(element: HTMLElement, rect: TileSurfaceRect): void {
  element.style.transform = `translate(${rect.left}px, ${rect.top}px)`;
  element.style.width = `${rect.width}px`;
  element.style.height = `${rect.height}px`;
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

interface RecordHiding {
  readonly resting: boolean;
  readonly unpainted: boolean;
}

/** Which of the two ways, named at the top of this module, hides the record. */
function useRecordHiding(
  instanceId: string,
  hidden: boolean,
  elementRef: RefObject<HTMLElement | null>,
): RecordHiding {
  const resting = useRecordRests(instanceId, hidden);
  // At the record's own mount, which its body's follows: a host made later
  // would style and lay out all that is in it anew.
  useLayoutEffect(() => {
    const element = elementRef.current;
    if (element !== null && !isMobileApp()) hostTileSurface(element);
  }, [elementRef]);
  useLayoutEffect(() => {
    const element = elementRef.current;
    if (element === null || !resting) return undefined;
    return restTileSurface(element);
  }, [elementRef, resting]);
  return { resting, unpainted: hidden && !resting };
}

function useRecordRests(instanceId: string, hidden: boolean): boolean {
  const subscribe = useCallback(
    (listener: () => void) =>
      subscribeTileSurfaceLiveFrames(instanceId, listener),
    [instanceId],
  );
  // A frame that comes or goes in a record on screen changes nothing here,
  // so it renders nothing.
  const holdsLiveFrame = (): boolean =>
    hidden && hasTileSurfaceLiveFrame(instanceId);
  const live = useSyncExternalStore(subscribe, holdsLiveFrame, holdsLiveFrame);
  return hidden && !live && !isMobileApp();
}

const TileSurfaceRecord = memo(function TileSurfaceRecord(props: {
  readonly instanceId: string;
  readonly renderBody: (environment: ReadyTileSurfaceEnvironment) => ReactNode;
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
  // A read-only session makes the record inert, and an inert ancestor ends
  // the input method's composition in the message box (Chromium moves focus
  // out with no blur): the word in it waits as the tile's other swaps do.
  const composing = useChatTileComposing(instanceId);
  const covered = useFirstChatHidden(instanceId);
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
  const opening = useRecordOpening(environment);
  const slotElement = environment?.services.geometryAnchorElement ?? null;
  const presented = isTileSurfacePresented(environment);
  const visible = presented;
  const hiding = useRecordHiding(instanceId, !visible, elementRef);

  useReadOnlyFocus(elementRef, environment, composing);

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
  //
  // A record that moves from one pane's slot to another's has none for one
  // commit. It is shown again within the same task, and a person who types in
  // it keeps typing.
  useEffect(() => {
    if (visible) return;
    let hidden = true;
    queueMicrotask(() => {
      if (!hidden) return;
      const element = elementRef.current;
      const active = document.activeElement;
      if (
        element !== null &&
        active instanceof HTMLElement &&
        element.contains(active)
      ) {
        runPresentationLossBlur(() => active.blur());
      }
    });
    return () => {
      hidden = false;
    };
  }, [visible]);

  const guarded = heldReadOnly(environment, opening === null, composing);
  useGuardedComposerFocus(
    elementRef,
    visible && !covered && ownsPaneFocus(environment),
    guarded,
  );
  const messageBoxOnly = useMessageBoxOnlyGuard(viewTabIdOf(environment));

  return (
    <div
      ref={elementRef}
      aria-hidden={!visible || covered}
      data-resting={hiding.resting || undefined}
      inert={covered || hiding.unpainted || guarded}
      onFocusCapture={messageBoxOnly.onFocusCapture}
      className={cn(
        "absolute left-0 top-0 overflow-hidden",
        opening !== null && "[anchor-scope:--opening-chat-pane]",
        pointerClassName(environment, presented || hiding.resting),
        // `visibility: hidden` can leave independently composited descendant
        // layers painted for several frames in Electron. Opacity makes the
        // retained record an atomic invisible compositor group while keeping
        // its last usable geometry available to the mounted body.
        (covered || hiding.unpainted) && "invisible opacity-0",
        // A held paint only skips drawing: the record stays visible, focusable
        // and readable so its body lays out under it. It sets nothing a
        // descendant inherits: an inherited value (`pointer-events`) restyles
        // every element of the transcript each time the hold is taken and
        // released.
        "data-[paint-held]:opacity-0",
        messageBoxOnly.className,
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
      {canMountBody && environment !== null ? (
        <RecordRestsContext value={hiding.resting}>
          <HostedTileRecordBody
            instanceId={instanceId}
            environment={environment}
            opening={opening}
            presented={presented}
            composing={composing}
            appliedRectHasArea={appliedRectHasArea}
            renderBody={props.renderBody}
          />
        </RecordRestsContext>
      ) : null}
    </div>
  );
});

// Chromium drops focus to the body when the surface becomes inert.
// Remember the focused element for this freeze until another focus choice.
function useReadOnlyFocus(
  ref: RefObject<HTMLElement | null>,
  environment: TileSurfaceEnvironment,
  composing: boolean,
): void {
  const heldFocus = useRef<HTMLElement | null>(null);
  const active =
    hasLiveTileEnvironment(environment) &&
    isTileSurfacePresented(environment) &&
    environment.presentation.topLevelFocused &&
    environment.canvasActivity.canvasPaneActive;
  const readOnly = environment?.presentation.readOnly === true;
  useLayoutEffect(
    () => () => {
      heldFocus.current = null;
    },
    [environment?.placement.viewTabId, environment?.placement.paneId],
  );
  useLayoutEffect(() => {
    const saved = heldFocus.current;
    heldFocus.current = null;
    if (!active) return;
    if (!readOnly) {
      if (saved) restoreRecordFocus(ref.current, saved);
      return;
    }
    const target = document.activeElement;
    if (composing || !(target instanceof HTMLElement)) return;
    if (!ref.current?.contains(target) || !target.closest("[inert]")) return;
    if (
      isMobileApp() &&
      !getNativeKeyboardState().open &&
      target.matches("input, textarea, [contenteditable]")
    )
      return;
    const account = useAuthStore.getState().contextMetadata?.userId;
    if (!account) return;
    heldFocus.current = target;
    const cancel = () => {
      heldFocus.current = null;
    };
    const controller = new AbortController();
    const options = { capture: true, signal: controller.signal };
    for (const event of ["pointerdown", "click", "focus"])
      document.addEventListener(event, cancel, options);
    window.addEventListener("popstate", cancel, options);
    window.addEventListener("blur", cancel, { signal: controller.signal });
    const unsubscribe = useAuthStore.subscribe((state) => {
      if (state.contextMetadata?.userId !== account) cancel();
    });
    return () => {
      unsubscribe();
      controller.abort();
    };
  }, [active, composing, readOnly, ref]);
}

function restoreRecordFocus(
  record: HTMLElement | null,
  saved: HTMLElement,
): void {
  if (document.activeElement !== document.body || !saved.isConnected) return;
  if (
    !record?.contains(saved) ||
    saved.closest('[inert], [aria-hidden="true"]')
  )
    return;
  saved.focus({ preventScroll: true });
}

function pointerClassName(
  environment: TileSurfaceEnvironment,
  presentedOrResting: boolean,
): string {
  return presentedOrResting && hasLiveTileEnvironment(environment)
    ? "pointer-events-auto"
    : "pointer-events-none";
}

/**
 * A read-only session makes the record inert, a word being composed first
 * finishing. During a new task's opening, the dock and the body each go inert themselves.
 */
function heldReadOnly(
  environment: TileSurfaceEnvironment,
  undocked: boolean,
  composing: boolean,
): boolean {
  return undocked && environment?.presentation.readOnly === true && !composing;
}

function ownsPaneFocus(environment: TileSurfaceEnvironment): boolean {
  return (
    environment !== null &&
    environment.presentation.topLevelFocused &&
    environment.canvasActivity.canvasPaneActive
  );
}

interface HostedTileRecordBodyProps {
  readonly instanceId: string;
  readonly environment: TileSurfaceEnvironment;
  /** The new task's opening this record drew before its task opened. */
  readonly opening: OpeningRecord | null;
  readonly presented: boolean;
  readonly composing: boolean;
  readonly appliedRectHasArea: () => boolean;
  readonly renderBody: StableTileSurfaceHostProps["renderRecordBody"];
}

function useHostedDockPresentation(props: HostedTileRecordBodyProps) {
  const { environment, presented } = props;
  const focused =
    presented &&
    environment?.presentation.topLevelFocused === true &&
    environment.canvasActivity.canvasPaneActive;
  return {
    activity: {
      visible: presented,
      focused,
    },
    ...useHostedDockContexts(presented ? environment : null),
  };
}

function useHostedDockContexts(environment: TileSurfaceEnvironment) {
  const inheritedFocusIntent = use(PaneActivationFocusIntentContext);
  const inheritedFocusProbe = use(PaneFocusProbeContext);
  return {
    focusProbe: environment?.services.isPaneFocusedNow ?? inheritedFocusProbe,
    panePortal: environment?.services.panePortalContainer ?? null,
    focusIntent:
      environment?.paneActivation.focusIntent ?? inheritedFocusIntent,
  };
}

// Updating the cover changes the record's inert state. Its measured body
// already has the right contents and must not draw twice for this change.
const HostedTileRecordBody = memo(function HostedTileRecordBody(
  props: HostedTileRecordBodyProps,
): ReactNode {
  const { environment, instanceId, presented, opening } = props;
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
  // Catch failures in lazy bodies and reset only when their anchor changes.
  const body = hasLiveTileEnvironment(environment) ? (
    <FirstChatSurface instanceId={instanceId}>
      <HostedTileBodyBoundary
        instanceId={instanceId}
        resetKey={environment.services.geometryAnchorElement}
      >
        <ConcealmentKeepsBoxContext value={props.appliedRectHasArea}>
          <Suspense fallback={<CalmChatWait />}>
            <TranscriptShownContext
              value={
                opening === null || opening.returning !== null
                  ? null
                  : liveTranscriptListener
              }
            >
              {props.renderBody(environment)}
            </TranscriptShownContext>
          </Suspense>
        </ConcealmentKeepsBoxContext>
      </HostedTileBodyBoundary>
    </FirstChatSurface>
  ) : null;
  if (opening === null) return body;
  const readOnly = environment?.presentation.readOnly === true;
  const unpainted = !presented && !use(RecordRestsContext);
  const inert = unpainted || (readOnly && !props.composing);
  const surface = (
    <div
      className={cn("relative h-full min-h-0", unpainted && "invisible")}
      inert={inert}
    >
      {body}
      {opening.returning !== null && body === null ? <ChatWaitLine /> : null}
      {opening.returning !== null || liveTranscript === "shown" ? null : (
        <OpeningChatTranscript
          chat={opening.chat}
          liveDrawn={liveTranscript === "mounted"}
        />
      )}
    </div>
  );
  return (
    <PaneVisibilityContext value={paneVisible ? dock.activity.visible : false}>
      <PaneSurfaceActivityContext value={dock.activity}>
        <PaneFocusProbeContext value={dock.focusProbe}>
          <PanePortalContainerContext value={dock.panePortal}>
            <PaneActivationFocusIntentContext value={dock.focusIntent}>
              <OpeningChatRecordDock
                opening={opening}
                environment={environment}
                presented={presented}
                focused={dock.activity.focused}
                composing={props.composing}
              >
                {surface}
              </OpeningChatRecordDock>
            </PaneActivationFocusIntentContext>
          </PanePortalContainerContext>
        </PaneFocusProbeContext>
      </PaneSurfaceActivityContext>
    </PaneVisibilityContext>
  );
});
