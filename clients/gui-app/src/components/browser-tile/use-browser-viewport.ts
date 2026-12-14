import {
  use,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
  type SyntheticEvent,
} from "react";
import {
  TaskPresentationContext,
  type TaskPresentation,
} from "@/lib/registries/task-presentation";
import { useMutation } from "@tanstack/react-query";
import { toHostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { BrowserViewGuestViewportRequested } from "@traycer-clients/shared/platform/browser-view";
import {
  browserViewportSizeSchema,
  type BrowserViewportGeometry,
  type BrowserViewportIntent,
  type BrowserViewportState,
} from "@traycer/protocol/host/browser/viewport";
import {
  useMaybeBrowserSessionsContext,
  useMaybeBrowserSessionsCoordinatorKey,
  type BrowserSessionsState,
} from "@/components/epic-canvas/renderers/browser-sessions-context";
import { browserSessionsCoordinatorState } from "@/lib/browser-view/sessions/browser-sessions-coordinator";
import { browserMutationKeys } from "@/lib/query-keys/browser-mutation-keys";
import { useBrowserViewerId } from "./use-browser-viewer-id";
import { isWindowBackWithoutInput } from "@/lib/browser-view/tiles/window-focus-restore";
import { toastFromHostError } from "@/lib/host-error-toast";
import { usePaneFocused } from "@/components/epic-tabs/pane-visibility-context";
import { useCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import { isMobileApp } from "@/lib/mobile-app";
import {
  getNativeKeyboardState,
  readNativeKeyboardHeight,
  subscribeNativeKeyboardState,
} from "@/lib/native-keyboard";
import {
  readVirtualKeyboardInset,
  subscribeToViewportChanges,
} from "@/hooks/ui/use-virtual-keyboard-inset";
import {
  confirmBrowserGuestViewport,
  readBrowserGuestViewport,
  subscribeBrowserGuestViewport,
  type BrowserGuestViewportPresentation,
} from "@/lib/browser-view/guest/persistent-browser-guest-host";

export interface BrowserViewportOrigin {
  readonly x: number;
  readonly anchor: 0 | 0.5 | 1;
  readonly scrollLeft: number;
  readonly scrollTop: number;
  readonly availableWidth: number;
  readonly availableHeight: number;
}

export interface BrowserViewportController {
  readonly state: BrowserViewportState;
  readonly size: { readonly width: number; readonly height: number } | null;
  readonly expanded: boolean;
  readonly pending: boolean;
  readonly disabled: boolean;
  readonly error: string | null;
  readonly dismissError: () => void;
  readonly previewScale: number;
  readonly previewScaleSetting: number | null;
  readonly setPreviewScale: (scale: number | null) => void;
  readonly previewOrigin: BrowserViewportOrigin | null;
  readonly ratioLocked: boolean;
  readonly ratio: number | null;
  readonly resizeScale: number;
  readonly setRatio: (ratio: number) => void;
  readonly fitOwnedHere: boolean;
  readonly open: () => void;
  readonly reset: () => Promise<void>;
  readonly resize: (
    width: number,
    height: number,
    origin: BrowserViewportOrigin | null,
  ) => Promise<void>;
  readonly setRatioLocked: (locked: boolean) => void;
  readonly claim: () => void;
  readonly setTrigger: (element: HTMLButtonElement | null) => void;
}

export interface BrowserViewportPresentation {
  readonly controller: BrowserViewportController | null;
  readonly areaRef: RefObject<HTMLDivElement | null>;
  readonly scrollRef: RefObject<HTMLDivElement | null>;
  readonly guestViewport: {
    readonly width: number;
    readonly height: number;
    readonly scale: number;
    readonly autoFit: boolean;
    readonly requestId: string | null;
  } | null;
  readonly paintedSize: {
    readonly width: number;
    readonly height: number;
  } | null;
  readonly claim: () => void;
  readonly onInteraction: (event: SyntheticEvent) => void;
  readonly takeoverRequired: boolean;
  readonly claimRequired: boolean;
  readonly canRelease: boolean;
  readonly nativeShape: boolean;
  readonly watchOnly: boolean;
  readonly inputDisabled: boolean;
  readonly locked?: boolean;
  readonly takeOver: () => void;
  readonly release: () => void;
}

// An armed screencast can also release its own input independently of Fit.
export function isViewportReleaseDisabled(
  viewport: BrowserViewportPresentation,
): boolean {
  return viewport.canRelease && viewport.controller?.disabled !== false;
}

function taskPermitsViewportAction(
  task: TaskPresentation | null | undefined,
): boolean {
  if (task === undefined) return true;
  return (
    task !== null &&
    task.ready &&
    !task.task.signal.aborted &&
    task.task.opening.permits() &&
    task.task.opening.canAct()
  );
}

function canEditViewport(
  disabled: boolean,
  lifecycle: BrowserSessionsState["lifecycle"] | undefined,
  task: TaskPresentation | null | undefined,
): boolean {
  return !disabled && lifecycle === "live" && taskPermitsViewportAction(task);
}

function viewportAccessState(input: {
  readonly disabled: boolean;
  readonly lifecycle: BrowserSessionsState["lifecycle"] | undefined;
  readonly task: TaskPresentation | null | undefined;
  readonly canRelease: boolean;
  readonly watchOnly: boolean;
}): {
  readonly locked: boolean;
  readonly canChange: boolean;
  readonly canRelease: boolean;
  readonly inputDisabled: boolean;
  readonly controllerDisabled: boolean;
} {
  const locked = input.disabled || !taskPermitsViewportAction(input.task);
  const canChange = !locked && input.lifecycle === "live";
  return {
    locked,
    canChange,
    // A held coordinator keeps the same owner. Keep Release mounted but
    // disabled during reconnect. A lost task grant still removes it.
    canRelease: !locked && input.canRelease,
    inputDisabled: locked || input.watchOnly,
    controllerDisabled: !canChange || input.watchOnly,
  };
}

interface ViewportFailure {
  readonly error: Error;
  readonly revision: number;
  readonly connectionGeneration: number;
}

interface WidthMeasurement {
  readonly width: number;
  readonly height: number;
  readonly keyboardHeight: number;
  readonly transitioning: boolean;
}

type ViewportShape = BrowserViewportGeometry & { readonly touch: boolean };

function sameWidthMeasurement(
  left: WidthMeasurement | null,
  right: WidthMeasurement,
): boolean {
  return (
    left !== null &&
    left.width === right.width &&
    left.height === right.height &&
    left.keyboardHeight === right.keyboardHeight &&
    left.transitioning === right.transitioning
  );
}

function needsSettledWidth(input: {
  readonly coarsePointer: boolean;
  readonly native: boolean;
  readonly transitioning: boolean;
  readonly previousWidth: number | null;
  readonly measuredWidth: number;
}): boolean {
  if (!input.coarsePointer) return false;
  return (
    (input.native && input.transitioning) ||
    input.measuredWidth !== input.previousWidth
  );
}

/** The host owns layout; this hook owns only this surface's presentation. */
export function useBrowserViewport(input: {
  readonly boundViewerId?: string | undefined;
  readonly hostId: string;
  readonly sessionId: string;
  readonly tabId: string;
  readonly instanceId: string;
  readonly visible: boolean;
  readonly disabled: boolean;
  readonly pageZoom: number;
  readonly native: boolean;
  readonly registrationId: string | null;
}): BrowserViewportPresentation {
  const sessions = useMaybeBrowserSessionsContext();
  const task = use(TaskPresentationContext);
  const coordinatorKey = useMaybeBrowserSessionsCoordinatorKey();
  const viewerId = useBrowserViewerId(input.instanceId, input.boundViewerId);
  const {
    state,
    nativeShape,
    takeoverRequired,
    claimRequired,
    canRelease,
    ownedHere,
    watchOnly,
  } = viewportOwnership(sessions, input.sessionId, input.tabId, viewerId);
  const nativeViewport = useNativeViewportPresentation(
    input.registrationId,
    state,
    input.pageZoom,
  );
  const paneFocused = usePaneFocused();
  const [opened, setOpened] = useState(false);
  const [previewScaleSetting, setPreviewScale] = useState<number | null>(null);
  const [previewOrigin, setPreviewOrigin] =
    useState<BrowserViewportOrigin | null>(null);
  const [ratio, setRatio] = useState<number | null>(null);
  const [area, setArea] = useState({ width: 0, height: 0 });
  const [failure, setFailure] = useState<ViewportFailure | null>(null);
  const areaRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const geometryRef = useRef<
    (BrowserViewportGeometry & { readonly touch?: boolean }) | null
  >(null);
  const heldWidthRef = useRef(false);
  const pendingClaimRef = useRef<"claim" | "takeover" | null>(null);
  const lastShapeReportRef = useRef<{
    readonly generation: number | undefined;
    readonly viewerId: string;
    readonly geometry: ViewportShape;
  } | null>(null);
  const actionRevision = useRef(0);
  const activationPending = useRef(false);
  const { reportViewport: report, takeOverTab } = sessions ?? {};
  const supported = state !== null;
  const connectionGeneration = sessions?.connectionGeneration;
  const lifecycle = sessions?.lifecycle;
  const access = viewportAccessState({
    disabled: input.disabled,
    lifecycle,
    task,
    canRelease,
    watchOnly,
  });
  const { locked, canChange } = access;
  const coarsePointer = useCoarsePointer();
  const { expanded, nativePending, resetPreferences, clearAgentOrigin } =
    viewportControlState(state, nativeViewport, {
      opened,
      scale: previewScaleSetting,
      origin: previewOrigin,
      retainPreview: nativeShape,
    });

  // Preview preferences belong to the responsive controls' lifetime, including
  // when another viewer or agent exits that mode. Reset before children paint.
  if (resetPreferences) {
    setPreviewScale(null);
    setPreviewOrigin(null);
  }

  useEffect(() => {
    geometryRef.current = null;
    heldWidthRef.current = false;
    lastShapeReportRef.current = null;
  }, [viewerId, input.hostId, input.sessionId, input.tabId]);

  useEffect(() => {
    if (!input.visible || !canChange) pendingClaimRef.current = null;
    return () => {
      pendingClaimRef.current = null;
    };
  }, [
    viewerId,
    input.hostId,
    input.sessionId,
    input.tabId,
    input.visible,
    canChange,
    connectionGeneration,
  ]);

  useEffect(() => {
    // Activation can precede the first nonzero measurement. Keep it pending
    // across geometry changes without treating those changes as new activity.
    activationPending.current =
      input.visible && paneFocused && document.hasFocus();
  }, [input.visible, paneFocused, viewerId]);

  useEffect(() => {
    if (nativeShape) return;
    heldWidthRef.current = false;
    const element = areaRef.current;
    if (element === null || !input.visible) return;
    // Local to this subscription: reconnect and ownership/lifecycle changes
    // still resend, but ResizeObserver's initial delivery need not repeat it.
    let lastReported: BrowserViewportGeometry | null = null;
    const measure = (): void => {
      const width = element.clientWidth - (expanded ? 48 : 0);
      const height = element.clientHeight - (expanded ? 48 : 0);
      if (width <= 0 || height <= 0) return;
      setArea((current) =>
        current.width === width && current.height === height
          ? current
          : { width, height },
      );
      const geometry = {
        width: Math.max(1, Math.round(width / input.pageZoom)),
        height: Math.max(1, Math.round(height / input.pageZoom)),
        dpr: Math.min(8, window.devicePixelRatio),
      };
      geometryRef.current = geometry;
      if (
        supported &&
        canEditViewport(input.disabled, lifecycle, task) &&
        (lastReported?.width !== geometry.width ||
          lastReported.height !== geometry.height ||
          lastReported.dpr !== geometry.dpr)
      ) {
        lastReported = geometry;
        report?.({
          sessionId: input.sessionId,
          tabId: input.tabId,
          viewerId,
          geometry,
          // A window coming back is not an activation: nobody opened the
          // tile, whatever focus the window hands around on its return.
          claim:
            activationPending.current &&
            document.hasFocus() &&
            !isWindowBackWithoutInput(),
        });
        activationPending.current = false;
      }
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, [
    input.visible,
    input.disabled,
    input.pageZoom,
    input.hostId,
    input.sessionId,
    input.tabId,
    report,
    supported,
    viewerId,
    connectionGeneration,
    canChange,
    lifecycle,
    task,
    expanded,
    paneFocused,
    nativeShape,
  ]);

  useEffect(() => {
    if (!nativeShape || !input.visible) return;
    const element = areaRef.current;
    if (element === null) return;
    const previousReport = lastShapeReportRef.current;
    let lastGeometry =
      previousReport !== null &&
      previousReport.generation === connectionGeneration &&
      previousReport.viewerId === viewerId
        ? previousReport.geometry
        : null;
    let timer: number | null = null;
    let pendingMeasurement: WidthMeasurement | null = null;
    const emit = (geometry: ViewportShape): void => {
      if (!supported || !canEditViewport(input.disabled, lifecycle, task))
        return;
      lastGeometry = geometry;
      lastShapeReportRef.current = {
        generation: connectionGeneration,
        viewerId,
        geometry,
      };
      report?.({
        sessionId: input.sessionId,
        tabId: input.tabId,
        viewerId,
        geometry,
        claim: false,
      });
    };
    const flushPendingClaim = (geometry: ViewportShape): void => {
      const pending = pendingClaimRef.current;
      if (
        pending === null ||
        !supported ||
        !canEditViewport(input.disabled, lifecycle, task)
      )
        return;
      pendingClaimRef.current = null;
      if (ownedHere) return;
      if (takeoverRequired) {
        if (pending !== "takeover" || takeOverTab === undefined) return;
        takeOverTab(input.sessionId, input.tabId, viewerId);
      }
      report?.({
        sessionId: input.sessionId,
        tabId: input.tabId,
        viewerId,
        geometry,
        claim: true,
      });
    };
    const applyMeasurement = (): void => {
      const width = element.clientWidth - (expanded ? 48 : 0);
      const height = element.clientHeight - (expanded ? 48 : 0);
      if (width <= 0 || height <= 0) return;
      const measuredWidth = Math.max(1, Math.round(width / input.pageZoom));
      if (
        coarsePointer &&
        isMobileApp() &&
        getNativeKeyboardState().transitioning
      ) {
        heldWidthRef.current = true;
        return;
      }
      heldWidthRef.current = false;
      const fullHeight = measuredViewportHeight({
        previous: lastShapeReportRef.current?.geometry,
        measuredWidth,
        height,
        pageZoom: input.pageZoom,
        coarsePointer,
      });
      setArea((current) =>
        current.width === width && current.height === fullHeight
          ? current
          : { width, height: fullHeight },
      );
      const geometry = {
        width: measuredWidth,
        height: Math.max(1, Math.round(fullHeight / input.pageZoom)),
        dpr: Math.min(8, window.devicePixelRatio),
        touch: coarsePointer,
      };
      geometryRef.current = geometry;
      if (coarsePointer) {
        // At a stable phone width only a pointer-mode change needs a report.
        // A new DPR can ride the next width, subscription or deliberate claim.
        if (!lastGeometry?.touch || lastGeometry.width !== geometry.width)
          emit(geometry);
        flushPendingClaim(geometry);
        return;
      }
      if (lastGeometry === null) {
        emit(geometry);
        flushPendingClaim(geometry);
        return;
      }
      flushPendingClaim(geometry);
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        if (
          lastGeometry?.touch !== geometry.touch ||
          lastGeometry.width !== geometry.width ||
          lastGeometry.height !== geometry.height ||
          lastGeometry.dpr !== geometry.dpr
        )
          emit(geometry);
      }, 250);
    };
    const measure = (): void => {
      const width = element.clientWidth - (expanded ? 48 : 0);
      if (width <= 0) return;
      const measuredWidth = Math.max(1, Math.round(width / input.pageZoom));
      const keyboard = getNativeKeyboardState();
      const native = isMobileApp();
      const previous = lastGeometry ?? geometryRef.current;
      if (
        needsSettledWidth({
          coarsePointer,
          native,
          transitioning: keyboard.transitioning,
          previousWidth: previous?.touch ? previous.width : null,
          measuredWidth,
        })
      ) {
        heldWidthRef.current = true;
        const pending = {
          width,
          height: element.clientHeight,
          keyboardHeight: native
            ? readNativeKeyboardHeight()
            : (readWebVirtualKeyboard()?.height ?? 0),
          transitioning: native && keyboard.transitioning,
        };
        if (sameWidthMeasurement(pendingMeasurement, pending)) return;
        pendingMeasurement = pending;
        if (timer !== null) window.clearTimeout(timer);
        timer = null;
        if (!pending.transitioning)
          timer = window.setTimeout(() => {
            timer = null;
            pendingMeasurement = null;
            applyMeasurement();
          }, 350);
        return;
      }
      window.clearTimeout(timer ?? undefined);
      timer = null;
      pendingMeasurement = null;
      applyMeasurement();
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    let unsubscribeKeyboard = (): void => {};
    if (coarsePointer) {
      const unsubscribeNative = subscribeNativeKeyboardState(measure);
      const unsubscribeViewport = subscribeToViewportChanges(measure);
      const virtualKeyboard = readWebVirtualKeyboard();
      virtualKeyboard?.target.addEventListener("geometrychange", measure);
      unsubscribeKeyboard = () => {
        unsubscribeNative();
        unsubscribeViewport();
        virtualKeyboard?.target.removeEventListener("geometrychange", measure);
      };
    }
    return () => {
      observer.disconnect();
      unsubscribeKeyboard();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [
    nativeShape,
    input.visible,
    input.pageZoom,
    input.hostId,
    input.sessionId,
    input.tabId,
    expanded,
    coarsePointer,
    supported,
    canChange,
    input.disabled,
    lifecycle,
    task,
    report,
    viewerId,
    connectionGeneration,
    takeOverTab,
    takeoverRequired,
    ownedHere,
  ]);

  const mayClaim = !nativeShape || !ownedHere;
  const claim = useCallback(() => {
    const geometry = geometryRef.current;
    if (
      !supported ||
      !canEditViewport(input.disabled, lifecycle, task) ||
      !input.visible ||
      !mayClaim
    )
      return;
    if (geometry === null || heldWidthRef.current) {
      if (nativeShape && pendingClaimRef.current === null)
        pendingClaimRef.current = "claim";
      return;
    }
    report?.({
      sessionId: input.sessionId,
      tabId: input.tabId,
      viewerId,
      geometry,
      claim: true,
    });
  }, [
    input.sessionId,
    input.tabId,
    input.visible,
    input.disabled,
    report,
    supported,
    lifecycle,
    task,
    viewerId,
    mayClaim,
    nativeShape,
  ]);

  const mutation = useMutation({
    mutationKey: browserMutationKeys.setViewport(
      input.hostId,
      input.sessionId,
      input.tabId,
    ),
    retry: false,
    mutationFn: async (action: {
      readonly intent: BrowserViewportIntent;
      readonly origin: BrowserViewportOrigin | null;
      readonly revision: number;
      readonly connectionGeneration: number | undefined;
    }): Promise<void> => {
      const { intent } = action;
      const current =
        browserSessionsCoordinatorState(coordinatorKey) ?? sessions;
      if (
        !canEditViewport(input.disabled, lifecycle, task) ||
        watchOnly ||
        viewportOwnership(current, input.sessionId, input.tabId, viewerId)
          .watchOnly
      )
        throw new Error(
          "Viewport controls are unavailable for this browser view.",
        );
      if (sessions === null || !supported)
        throw new Error("Update this host to change browser dimensions.");
      if (intent.mode === "fixed") {
        const checked = browserViewportSizeSchema.safeParse({
          width: intent.width,
          height: intent.height,
        });
        if (!checked.success)
          throw new Error(
            checked.error.issues[0]?.message ??
              "Enter a supported viewport size.",
          );
      }
      // Invalid drafts must never take Fit ownership or reflow the page.
      setPreviewOrigin(action.origin);
      claim();
      await sessions.setViewport(input.sessionId, input.tabId, intent);
    },
    onError: (error, action) => {
      // Rollback can publish before the RPC rejects. Anchor the failure to
      // that confirmed state, rather than hiding it against its own rollback.
      const current =
        browserSessionsCoordinatorState(coordinatorKey) ?? sessions;
      if (
        action.revision !== actionRevision.current ||
        action.connectionGeneration !== current?.connectionGeneration
      )
        return;
      setFailure({
        error,
        revision: current?.viewports[input.tabId]?.revision ?? 0,
        connectionGeneration: current?.connectionGeneration ?? 0,
      });
      if (!expanded)
        toastFromHostError(
          toHostRpcError(error, "browser.sessions"),
          error.message,
        );
    },
  });
  if (clearAgentOrigin && !mutation.isPending) setPreviewOrigin(null);
  const apply = (
    intent: BrowserViewportIntent,
    origin: BrowserViewportOrigin | null,
  ): Promise<void> =>
    mutation.mutateAsync({
      intent,
      origin,
      revision: ++actionRevision.current,
      connectionGeneration,
    });
  const resize = async (
    width: number,
    height: number,
    origin: BrowserViewportOrigin | null,
  ): Promise<void> => {
    await apply({ mode: "fixed", width, height }, origin);
  };
  const reset = async (): Promise<void> => {
    const applied = apply({ mode: "fit" }, null);
    const revision = actionRevision.current;
    await applied;
    if (actionRevision.current !== revision) return;
    setPreviewScale(null);
    setOpened(false);
    triggerRef.current?.focus();
  };
  const open = (): void => {
    if (state === null || expanded || !canChange || watchOnly) return;
    const applied = apply(state.intent, previewOrigin);
    const revision = actionRevision.current;
    // The native apply path preserves annotations before the row can reflow Fit.
    void applied
      .then(() => {
        if (actionRevision.current === revision) setOpened(true);
      })
      .catch(() => undefined);
  };
  const onInteraction = (event: SyntheticEvent): void => {
    if (nativeShape) return;
    // Toolbar mutations claim when applied. Inspecting presets or changing
    // preview scale must not reflow another viewer's Fit.
    if (
      event.target === scrollRef.current ||
      (event.target instanceof Element &&
        event.target.closest("[data-viewport-controls]") !== null)
    )
      return;
    claim();
  };
  const takeOver = (): void => {
    if (!input.visible || !canEditViewport(input.disabled, lifecycle, task))
      return;
    if (takeoverRequired) {
      if (takeOverTab === undefined) return;
      if (geometryRef.current === null || heldWidthRef.current) {
        pendingClaimRef.current = "takeover";
        return;
      }
      takeOverTab(input.sessionId, input.tabId, viewerId);
    }
    claim();
  };
  const release = (): void => {
    if (!canEditViewport(input.disabled, lifecycle, task)) return;
    if (nativeShape && ownedHere)
      sessions?.releaseTab?.(input.sessionId, input.tabId, viewerId);
  };
  if (state === null)
    return {
      areaRef,
      scrollRef,
      claim,
      onInteraction,
      guestViewport: null,
      paintedSize: null,
      controller: null,
      takeoverRequired,
      claimRequired,
      canRelease: access.canRelease,
      nativeShape,
      watchOnly,
      inputDisabled: access.inputDisabled,
      locked,
      takeOver,
      release,
    };
  const { size, scale, resizeScale, fitOwnedHere, guestViewport, paintedSize } =
    viewportLayout({
      state,
      area,
      pageZoom: input.pageZoom,
      native: input.native,
      viewerId,
      expanded,
      previewScaleSetting,
      nativeViewport,
      forceFit: takeoverRequired || claimRequired,
    });
  return {
    areaRef,
    scrollRef,
    claim,
    onInteraction,
    guestViewport,
    paintedSize,
    takeoverRequired,
    claimRequired,
    canRelease: access.canRelease,
    nativeShape,
    watchOnly,
    inputDisabled: access.inputDisabled,
    locked,
    takeOver,
    release,
    controller: {
      state:
        nativeViewport === null
          ? state
          : { ...state, intent: nativeViewport.intent },
      size,
      expanded,
      pending: mutation.isPending || nativePending,
      disabled: access.controllerDisabled,
      error: viewportFailureMessage(
        failure,
        mutation.error,
        state.revision,
        connectionGeneration,
      ),
      dismissError: () => setFailure(null),
      previewScale: scale,
      previewScaleSetting,
      setPreviewScale: (nextScale) => {
        if (nextScale === null) setPreviewOrigin(null);
        setPreviewScale(nextScale);
      },
      previewOrigin,
      ratioLocked: ratio !== null,
      ratio,
      resizeScale,
      setRatio: (nextRatio) => {
        if (ratio !== null) setRatio(nextRatio);
      },
      fitOwnedHere,
      open,
      reset,
      resize,
      setRatioLocked: (locked) =>
        setRatio(locked && size !== null ? size.width / size.height : null),
      claim,
      setTrigger: (element) => {
        triggerRef.current = element;
      },
    },
  };
}

function measuredViewportHeight(input: {
  readonly previous: ViewportShape | undefined;
  readonly measuredWidth: number;
  readonly height: number;
  readonly pageZoom: number;
  readonly coarsePointer: boolean;
}): number {
  if (!input.coarsePointer) return input.height;
  // Only the current layout's keyboard-free height survives. Returning to a
  // previous width after rotation can leave a different amount of space.
  if (input.previous?.touch && input.previous.width === input.measuredWidth)
    return input.previous.height * input.pageZoom;
  if (isMobileApp())
    return (
      input.height +
      (getNativeKeyboardState().open ? readNativeKeyboardHeight() : 0)
    );
  const keyboard = readWebVirtualKeyboard();
  if (
    keyboard === null ||
    keyboard.overlaysContent ||
    readVirtualKeyboardInset() > 0
  )
    return input.height;
  return input.height + keyboard.height;
}

function readWebVirtualKeyboard(): {
  readonly target: EventTarget;
  readonly height: number;
  readonly overlaysContent: boolean;
} | null {
  if ("virtualKeyboard" in navigator) {
    const keyboard = navigator.virtualKeyboard;
    if (!(keyboard instanceof EventTarget) || !("boundingRect" in keyboard))
      return null;
    const bounds = keyboard.boundingRect;
    if (
      typeof bounds !== "object" ||
      bounds === null ||
      !("height" in bounds) ||
      typeof bounds.height !== "number"
    )
      return null;
    return {
      target: keyboard,
      height: bounds.height,
      overlaysContent:
        "overlaysContent" in keyboard && keyboard.overlaysContent === true,
    };
  }
  return null;
}

export function viewportOwnership(
  sessions: BrowserSessionsState | null,
  sessionId: string,
  tabId: string,
  viewerId: string,
): {
  readonly state: BrowserViewportState | null;
  readonly nativeShape: boolean;
  readonly takeoverRequired: boolean;
  readonly claimRequired: boolean;
  readonly canRelease: boolean;
  readonly ownedHere: boolean;
  readonly watchOnly: boolean;
} {
  const observed = sessions?.viewports[tabId];
  const state = observed?.sessionId === sessionId ? observed : null;
  const nativeShape = sessions?.supportsNativeBrowserShape === true;
  const tab = sessions?.items
    .find((item) => item.sessionId === sessionId)
    ?.tabs.find((item) => item.tabId === tabId);
  const agentDriven = tab?.agentDriven === true;
  const ownedHere = state?.fitOwnerId === viewerId;
  return {
    state,
    nativeShape,
    takeoverRequired: nativeShape && agentDriven && !ownedHere,
    claimRequired: nativeShape && !agentDriven && !ownedHere,
    canRelease: nativeShape && agentDriven && ownedHere,
    ownedHere,
    watchOnly: nativeShape && !ownedHere,
  };
}

function viewportControlState(
  state: BrowserViewportState | null,
  nativeViewport: BrowserGuestViewportPresentation | null,
  preferences: {
    readonly opened: boolean;
    readonly scale: number | null;
    readonly origin: BrowserViewportOrigin | null;
    readonly retainPreview: boolean;
  },
): {
  readonly expanded: boolean;
  readonly nativePending: boolean;
  readonly resetPreferences: boolean;
  readonly clearAgentOrigin: boolean;
} {
  const expanded =
    preferences.opened ||
    state?.intent.mode === "fixed" ||
    nativeViewport?.intent.mode === "fixed";
  return {
    expanded,
    nativePending: nativeViewport?.confirmed === false,
    resetPreferences:
      !expanded &&
      !preferences.retainPreview &&
      (preferences.scale !== null || preferences.origin !== null),
    clearAgentOrigin: state?.source === "agent" && preferences.origin !== null,
  };
}

function viewportFailureMessage(
  failure: ViewportFailure | null,
  error: Error | null,
  revision: number,
  connectionGeneration: number | undefined,
): string | null {
  return failure !== null &&
    failure.error === error &&
    failure.revision === revision &&
    failure.connectionGeneration === connectionGeneration
    ? failure.error.message
    : null;
}

function viewportLayout(input: {
  readonly state: BrowserViewportState;
  readonly area: { readonly width: number; readonly height: number };
  readonly pageZoom: number;
  readonly native: boolean;
  readonly viewerId: string;
  readonly expanded: boolean;
  readonly previewScaleSetting: number | null;
  readonly nativeViewport: BrowserViewGuestViewportRequested | null;
  readonly forceFit: boolean;
}): {
  readonly size: BrowserViewportController["size"];
  readonly scale: number;
  readonly resizeScale: number;
  readonly fitOwnedHere: boolean;
  readonly guestViewport: BrowserViewportPresentation["guestViewport"];
  readonly paintedSize: BrowserViewportPresentation["paintedSize"];
} {
  const { state, area } = input;
  const request = input.nativeViewport;
  const { size, intrinsic, zoom } = viewportDimensions(
    state,
    input.pageZoom,
    request,
  );
  const scale =
    input.previewScaleSetting ??
    (intrinsic === null || area.width === 0 || area.height === 0
      ? 1
      : Math.min(
          1,
          area.width / intrinsic.width,
          area.height / intrinsic.height,
        ));
  const fitOwnedHere =
    state.fitOwnerId === null || state.fitOwnerId === input.viewerId;
  const layout = {
    size,
    scale,
    resizeScale: scale * zoom,
    fitOwnedHere,
    guestViewport: null,
    paintedSize: null,
  };
  if (
    input.native &&
    request === null &&
    state.intent.mode === "fit" &&
    fitOwnedHere &&
    !input.forceFit &&
    input.previewScaleSetting === null
  ) {
    return { ...layout, paintedSize: input.expanded ? area : null };
  }
  if (intrinsic === null) return layout;
  return {
    ...layout,
    guestViewport: {
      ...intrinsic,
      scale,
      autoFit: input.previewScaleSetting === null,
      requestId: request?.requestId ?? null,
    },
    paintedSize: {
      width: intrinsic.width * scale,
      height: intrinsic.height * scale,
    },
  };
}

function viewportDimensions(
  state: BrowserViewportState,
  zoom: number,
  request: BrowserViewGuestViewportRequested | null,
): {
  readonly size: BrowserViewportController["size"];
  readonly intrinsic: BrowserViewportController["size"];
  readonly zoom: number;
} {
  if (request !== null)
    return {
      size: nativeViewportSize(request),
      intrinsic: { width: request.width, height: request.height },
      zoom: request.zoom,
    };
  const size =
    state.applied ?? (state.intent.mode === "fixed" ? state.intent : null);
  return {
    size,
    intrinsic:
      size === null
        ? null
        : { width: size.width * zoom, height: size.height * zoom },
    zoom,
  };
}

function nativeViewportSize(request: BrowserViewGuestViewportRequested): {
  readonly width: number;
  readonly height: number;
} {
  if (request.intent.mode === "fixed") return request.intent;
  return {
    width: Math.max(1, Math.round(request.width / request.zoom)),
    height: Math.max(1, Math.round(request.height / request.zoom)),
  };
}

function useNativeViewportPresentation(
  registrationId: string | null,
  state: BrowserViewportState | null,
  zoom: number,
): BrowserGuestViewportPresentation | null {
  const request = useSyncExternalStore(subscribeBrowserGuestViewport, () =>
    readBrowserGuestViewport(registrationId),
  );
  useEffect(() => {
    confirmBrowserGuestViewport({ registrationId, state, zoom });
  }, [registrationId, state, zoom, request]);
  return request;
}
