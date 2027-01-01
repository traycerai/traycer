import {
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
  type SyntheticEvent,
} from "react";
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
import {
  BrowserTileRebuildContext,
  type BrowserTileHold,
} from "./browser-tile-rebuild";
import { useBrowserViewerId } from "./use-browser-viewer-id";
import {
  browserWindowHasFocus,
  endBrowserLinkOpening,
  isWindowBackWithoutInput,
  isWindowUnusedSinceLoad,
} from "@/lib/browser-view/tiles/window-focus-restore";
import { toastFromHostError } from "@/lib/host-error-toast";
import { shouldYieldPaneActivationRouteFocus } from "@/components/epic-canvas/pane-activation";
import { usePaneFocused } from "@/components/epic-tabs/pane-visibility-context";
import { useCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import { isMobileApp, isWebApp } from "@/lib/mobile-app";
import { useDesktopWindowId } from "@/lib/windows/desktop-window-id";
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
  ownsPhoneFit,
  readBrowserGuestViewport,
  subscribeBrowserGuestViewport,
  type BrowserGuestTilePlacement,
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
  readonly open: ((trigger: HTMLButtonElement | null) => void) | null;
  readonly close: () => void;
  readonly resetsToFit: boolean;
  readonly reset: () => Promise<void>;
  readonly resize: (
    width: number,
    height: number,
    origin: BrowserViewportOrigin | null,
  ) => Promise<void>;
  readonly setRatioLocked: (locked: boolean) => void;
  readonly claim: () => void;
  readonly setTrigger: (element: HTMLButtonElement | null) => void;
  /**
   * The value this viewport's size controls carry in `data-viewport-controls`,
   * which tells them from another tile's when a close asks where focus is.
   */
  readonly controlsId: string;
}

export interface BrowserViewportPresentation {
  readonly controller: BrowserViewportController | null;
  readonly captureArea: BrowserViewportGeometry | null;
  readonly areaRef: RefObject<HTMLDivElement | null>;
  readonly scrollRef: RefObject<HTMLDivElement | null>;
  readonly guestViewport: BrowserGuestTilePlacement["viewport"];
  readonly paintedSize: {
    readonly width: number;
    readonly height: number;
  } | null;
  readonly claim: () => void;
  readonly onInteraction: (event: SyntheticEvent) => void;
  readonly nativeShape: boolean;
  /** An agent is acting on the tab, whoever holds its size. */
  readonly agentActing: boolean;
  /**
   * An agent is acting on a tab this viewer does not hold. The page keeps the
   * agent's size, scaled into this pane, until the agent's step ends or the
   * host gives this viewer the tab; its input still reaches the page. A native
   * pane leaves the agent only a size it chose, and claims a default one at once.
   */
  readonly agentHoldsSize: boolean;
  /**
   * An agent is acting on a tab this viewer does not hold, on a host that
   * refuses this viewer's input meanwhile.
   */
  readonly agentHoldsInput: boolean;
  readonly inputDisabled: boolean;
  /** The page is covered until a streamed opening's Fit claim lands or ends. */
  readonly openingPending: boolean;
  /** The layout the list reports applied for that claim, once it has one. */
  readonly openingLayout: BrowserViewportGeometry | null;
  /** The tile saw the opening's picture, or lost its stream. */
  readonly endOpening: () => void;
  /** Explicitly repeat a still unconfirmed opening Fit for our headless tab. */
  readonly retryOpeningFit: {
    readonly settling: boolean;
    readonly send: () => boolean;
  } | null;
}

interface ViewportFailure {
  readonly error: Error;
  readonly revision: number;
  readonly connectionGeneration: number;
}

type ViewportShape = BrowserViewportGeometry & { readonly touch: boolean };

interface BrowserViewportInput {
  readonly hostId: string;
  readonly sessionId: string;
  readonly tabId: string;
  readonly instanceId: string;
  readonly visible: boolean;
  readonly disabled: boolean;
  readonly pageZoom: number;
  readonly native: boolean;
  readonly registrationId: string | null;
}

/** The host owns layout. This hook owns only this surface's presentation. */
export function useBrowserViewport(
  input: BrowserViewportInput,
): BrowserViewportPresentation {
  const sessions = useMaybeBrowserSessionsContext();
  const coordinatorKey = useMaybeBrowserSessionsCoordinatorKey();
  const viewerId = useBrowserViewerId(input.instanceId);
  const {
    state,
    nativeShape,
    ownedHere,
    agentActing,
    agentHoldsSize,
    agentHoldsInput,
    hostSizesPage,
    boundWindowId,
  } = viewportOwnership(sessions, input, viewerId);
  const nativeViewport = useNativeViewportPresentation(
    input.registrationId,
    state,
    input.pageZoom,
  );
  const paneFocused = usePaneFocused();
  const [opened, setOpened] = useState(false);
  const [ratio, setRatio] = useState<number | null>(null);
  const [area, setArea] = useState({ width: 0, height: 0 });
  const [captureArea, setCaptureArea] = useState<ViewportShape | null>(null);
  const [chromeHeight, setChromeHeight] = useState(0);
  const [failure, setFailure] = useState<ViewportFailure | null>(null);
  const areaRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const controlsId = useId();
  const editor = useRef<{ readonly trigger: HTMLButtonElement | null } | null>(
    null,
  );
  const [phoneSettling, setPhoneSettling] = useState(false);
  const phoneSettlingRef = useRef(false);
  const geometryRef = useRef<ViewportShape | null>(null);
  const lastShapeReportRef = useRef<{
    readonly generation: number | undefined;
    readonly geometry: ViewportShape;
  } | null>(null);
  const actionRevision = useRef(0);
  const {
    openingPending: activationPending,
    setOpening,
    resumeOpening,
    keepOpening,
    holdBackOpening,
    isOpeningHeldBack,
    dropLostOpening,
    owedOpening,
  } = useHeldOpening(state, openedByAgent(sessions, input.sessionId));
  const {
    afterLoss,
    readHold,
    noteHold,
    end: endRebuild,
  } = useContext(BrowserTileRebuildContext);
  const { reportViewport: report } = sessions ?? {};
  const supported = state !== null;
  const connectionGeneration = sessions?.connectionGeneration;
  const lifecycle = sessions?.lifecycle;
  const canChange = !input.disabled && lifecycle === "live";
  const coarsePointer = useCoarsePointer();
  const inDesktopApp = useDesktopWindowId() !== null;
  const asksDuringStep = asksFitDuringStep(inDesktopApp, agentHoldsSize, state);
  const { noteStepFit, wasFitAskedInStep } = useStepFit({
    viewerId,
    input,
    agentHoldsSize,
    connectionGeneration,
  });
  const { takingFit, noteReport } = useNativeFitClaim({
    paneFocused,
    input,
    nativeShape,
    canChange,
    viewerId,
    connectionGeneration,
    state,
    agentHoldsSize,
    afterLoss,
  });
  const {
    expanded,
    resetsToFit,
    keepPeerFit,
    startChoice,
    finishChoice,
    nativePending,
    clearAgentOrigin,
    previewOrigin,
    setPreviewOrigin,
    previewScaleSetting,
    setPreviewScale,
  } = useViewportPreview(state, nativeViewport, {
    target: JSON.stringify([
      input.hostId,
      input.sessionId,
      input.tabId,
      viewerId,
      connectionGeneration,
    ]),
    opened,
    agentHoldsSize,
    area,
  });

  useEffect(() => {
    geometryRef.current = null;
    lastShapeReportRef.current = null;
    setOpening(false);
  }, [viewerId, input.hostId, input.sessionId, input.tabId, setOpening]);

  const startOpening = useEffectEvent((opens: boolean) => {
    // A Fit held back by the agent's step stays owed while the person moves on
    // to another pane beside this one, such as the chat.
    if (!opens && input.visible && isOpeningHeldBack()) return;
    if (afterLoss) resumeOpening(opens ? readHold() : null);
    else setOpening(opens);
  });
  // The agent's size only qualifies an activation: a change of it is not one.
  const holdBackActivation = useEffectEvent(() => {
    if (agentHoldsSize) holdBackOpening();
  });
  useEffect(() => {
    // Activation can precede the first nonzero measurement. Keep it pending
    // across geometry changes without treating those changes as new activity.
    if (!input.visible) geometryRef.current = null;
    if (!input.visible || !paneFocused) endBrowserLinkOpening(input.instanceId);
    const area = areaRef.current;
    // Pressing the page in an already visible split also focuses that pane.
    // Its press handler owns the claim so Fit cannot get ahead of the click.
    startOpening(
      input.visible &&
        paneFocused &&
        browserWindowHasFocus(input.instanceId) &&
        !(inDesktopApp && !input.native && isWindowUnusedSinceLoad()) &&
        !(
          geometryRef.current !== null &&
          area !== null &&
          shouldYieldPaneActivationRouteFocus(area)
        ),
    );
    holdBackActivation();
  }, [
    input.visible,
    paneFocused,
    input.instanceId,
    viewerId,
    input.hostId,
    input.sessionId,
    input.tabId,
    input.native,
    inDesktopApp,
  ]);

  const sendGeometry = useCallback(
    (geometry: ViewportShape, claim: false | BrowserViewportIntent["mode"]) => {
      if (!input.visible) return;
      // Capture changes can retire an active input route. Publish only the
      // same settled measurement as the page, never an intermediate preview.
      if (!input.native) setCaptureArea(geometry);
      if (!supported || !canChange || !report) return;
      noteReport(claim === "fit");
      if (nativeShape)
        lastShapeReportRef.current = {
          generation: connectionGeneration,
          geometry,
        };
      if (claim === "fit") noteStepFit();
      const { width, height, dpr } = geometry;
      report({
        sessionId: input.sessionId,
        tabId: input.tabId,
        viewerId,
        geometry: nativeShape ? geometry : { width, height, dpr },
        claim: claim !== false,
      });
      if (input.native) endRebuild();
    },
    [
      supported,
      canChange,
      input.visible,
      input.native,
      input.sessionId,
      input.tabId,
      nativeShape,
      connectionGeneration,
      noteReport,
      noteStepFit,
      setCaptureArea,
      report,
      viewerId,
      endRebuild,
    ],
  );

  const openingClaim = useOpeningClaim({
    coordinatorKey,
    settling: phoneSettling,
    resend: () => {
      // Rotation events can precede the disabled button's render. A resize
      // can even precede rotation, so only reuse a reported phone shape.
      if (phoneSettlingRef.current) return false;
      const geometry =
        nativeShape && coarsePointer
          ? lastShapeReportRef.current?.geometry
          : geometryRef.current;
      if (!geometry) return false;
      sendGeometry(geometry, "fit");
      return true;
    },
    input,
    sessions,
    state,
    viewerId,
    agentHoldsSize,
    canChange,
    connectionGeneration,
  });
  const noteOpeningClaim = openingClaim.note;
  useNoteTileHold({
    noteHold,
    afterLoss,
    state,
    ownedHere,
    takingFit,
    claimPending: openingClaim.pending,
    owedOpening,
  });

  // Only the whole pane can report geometry. Rows inside it change the
  // preview, even while a splitter drag has suspended host measurements.
  useLayoutEffect(() => {
    const pane = areaRef.current;
    const scroll = scrollRef.current;
    if (pane === null || scroll === null || !input.visible) return;
    const measureChrome = (): void => {
      setChromeHeight(Math.max(0, pane.clientHeight - scroll.clientHeight));
    };
    const observer = new ResizeObserver(measureChrome);
    observer.observe(scroll);
    measureChrome();
    return () => observer.disconnect();
  }, [input.visible]);

  // A Fit owner echo changes how we report, but must not restart the
  // observer and discard a phone rotation's pending measurement.
  const sendMeasurement = useEffectEvent(sendGeometry);
  useEffect(() => {
    const element = areaRef.current;
    if (element === null || !input.visible) return;
    const phone = nativeShape && coarsePointer;
    const reporting = supported && canChange;
    const reportingShape = nativeShape && reporting;
    const reportingAtOnce = hostSizesPage && reporting;
    let timer: number | null = null;
    type MeasureReason = "layout" | "rotation" | "release";
    let lastReported = lastShapeReportRef.current?.geometry;
    const noteSettling = (pending: boolean): void => {
      if (phoneSettlingRef.current === pending) return;
      phoneSettlingRef.current = pending;
      setPhoneSettling(pending);
    };
    const cancelMeasurement = (): void => {
      noteSettling(false);
      if (timer !== null) window.clearTimeout(timer);
      timer = null;
    };
    const reportChange = (geometry: ViewportShape): void => {
      const previous = nativeShape
        ? lastShapeReportRef.current?.geometry
        : lastReported;
      if (sameShape(previous, geometry)) return;
      lastReported = geometry;
      sendMeasurement(geometry, false);
    };
    // A fresh subscription advertises the existing pane without taking it.
    const advertise = (
      reported: ViewportShape,
      measured: ViewportShape,
      reason: MeasureReason,
    ): void => {
      lastReported = reported;
      sendMeasurement(reported, false);
      // A phone turned while it was away gets no rotation event for it.
      if (
        phone &&
        reporting &&
        reason === "layout" &&
        reported.width !== measured.width
      )
        measure("rotation");
    };
    const endOpening = (): void => {
      if (!reporting) return;
      // A Fit held back by the agent's size waits for it.
      if (agentHoldsSize) holdBackOpening();
      else setOpening(false);
      endBrowserLinkOpening(input.instanceId);
    };
    const isOpening = (): boolean =>
      activationPending.current &&
      browserWindowHasFocus(input.instanceId) &&
      !isWindowBackWithoutInput() &&
      (!agentHoldsSize || asksDuringStep);
    const canAskFit = (): boolean => reporting && !wasFitAskedInStep();
    const publish = (
      geometry: ViewportShape,
      reason: MeasureReason,
      opening: boolean,
      settling: boolean,
    ): void => {
      const previous = lastShapeReportRef.current;
      const isWatched = isOpeningHeldBack();
      endOpening();
      cancelMeasurement();
      if (opening && canAskFit()) {
        lastReported = geometry;
        sendMeasurement(geometry, "fit");
        noteOpeningClaim(geometry, !isWatched);
        return;
      }
      if ((!nativeShape && reporting) || reason === "release") {
        reportChange(geometry);
        return;
      }
      if (previous && previous.generation !== connectionGeneration) {
        advertise(previous.geometry, geometry, reason);
        return;
      }
      if (reportingAtOnce) {
        reportChange(geometry);
        return;
      }
      if (phone && !settling) return;
      // A stream without a sessions inventory still needs capture bounds.
      if (!phone && lastReported === undefined) {
        reportChange(geometry);
        return;
      }
      if (reportingShape) lastReported = previous?.geometry;
      noteSettling(phone);
      timer = window.setTimeout(
        () => {
          timer = null;
          // A deliberate claim may have already supplied a newer measurement.
          if (previous === lastShapeReportRef.current) reportChange(geometry);
          noteSettling(false);
        },
        phone ? 350 : 250,
      );
    };
    const measure = (reason: MeasureReason): void => {
      const width = element.clientWidth;
      const height = element.clientHeight;
      if (width <= 0 || height <= 0) return;
      const previous = lastShapeReportRef.current?.geometry;
      dropLostOpening();
      const opening = isOpening();
      // Only a screen rotation can start a new phone measurement after open.
      // ResizeObserver also sees split views, keyboard insets and browser chrome.
      const settling =
        phone &&
        (reason === "rotation" ||
          (timer !== null && previous === lastReported) ||
          !previous?.touch);
      const measuredWidth = Math.max(1, Math.round(width / input.pageZoom));
      // Capture can start before the host advertises shape support. Even
      // then, reuse this pane's keyboard-free measurement at the same width.
      const priorShape = nativeShape ? previous : geometryRef.current;
      const fullHeight = measuredViewportHeight({
        previous: settling || opening ? undefined : (priorShape ?? undefined),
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
      publish(geometry, reason, opening, settling);
    };
    const onLayout = (): void => measure("layout");
    const observer = new ResizeObserver(onLayout);
    observer.observe(element);
    onLayout();
    const onRotation = (): void => measure("rotation");
    const onCapture = (event: PointerEvent): void => {
      if (
        !(event.target instanceof Element) ||
        !event.target.matches('[role="separator"]')
      )
        return;
      // SplitDivider previews even a paused drag until it releases capture.
      cancelMeasurement();
      observer.disconnect();
    };
    const onRelease = (event: PointerEvent): void => {
      if (
        !(event.target instanceof Element) ||
        !event.target.matches('[role="separator"]')
      )
        return;
      observer.observe(element);
      measure("release");
    };
    const orientation =
      "orientation" in window.screen ? window.screen.orientation : null;
    const virtualKeyboard = phone ? readWebVirtualKeyboard() : null;
    const unsubscribeNative = phone
      ? subscribeNativeKeyboardState(onLayout)
      : null;
    const unsubscribeViewport = phone
      ? subscribeToViewportChanges(onLayout)
      : null;
    if (phone) {
      if (orientation) orientation.addEventListener("change", onRotation);
      else window.addEventListener("orientationchange", onRotation);
      virtualKeyboard?.target.addEventListener("geometrychange", onLayout);
    } else if (nativeShape) {
      document.addEventListener("gotpointercapture", onCapture, true);
      document.addEventListener("lostpointercapture", onRelease, true);
    }
    return () => {
      observer.disconnect();
      cancelMeasurement();
      unsubscribeNative?.();
      unsubscribeViewport?.();
      orientation?.removeEventListener("change", onRotation);
      window.removeEventListener("orientationchange", onRotation);
      virtualKeyboard?.target.removeEventListener("geometrychange", onLayout);
      document.removeEventListener("gotpointercapture", onCapture, true);
      document.removeEventListener("lostpointercapture", onRelease, true);
    };
  }, [
    nativeShape,
    input.visible,
    input.pageZoom,
    input.hostId,
    input.sessionId,
    input.tabId,
    input.native,
    input.registrationId,
    viewerId,
    coarsePointer,
    supported,
    canChange,
    noteOpeningClaim,
    wasFitAskedInStep,
    connectionGeneration,
    paneFocused,
    input.instanceId,
    agentHoldsSize,
    asksDuringStep,
    hostSizesPage,
    activationPending,
    setOpening,
    holdBackOpening,
    isOpeningHeldBack,
    dropLostOpening,
  ]);

  const claimFor = useCallback(
    (mode: BrowserViewportIntent["mode"]) => {
      if (agentHoldsSize) {
        // The person used the page: it fits this pane once the agent's step
        // ends, with no second press.
        const isOwedAnew = keepOpening();
        if (!isOwedAnew || !asksDuringStep) return;
      }
      const geometry = geometryRef.current;
      if (geometry === null || (nativeShape && ownedHere)) return;
      sendGeometry(geometry, mode);
    },
    [
      agentHoldsSize,
      asksDuringStep,
      nativeShape,
      ownedHere,
      keepOpening,
      sendGeometry,
    ],
  );
  const claim = useCallback(() => claimFor("fit"), [claimFor]);

  useFitReclaim({
    ownedHere,
    takingFit,
    claimPending: openingClaim.pending,
    agentActing,
    agentHoldsSize,
    state,
    boundWindowId,
    claim,
    keepOpening,
  });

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
        !canChange ||
        agentHoldsSize ||
        viewportOwnership(current, input, viewerId).agentHoldsSize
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
      startChoice(intent, nativeShape && !ownedHere && !takingFit);
      setOpening(false);
      claimFor(intent.mode);
      await sessions.setViewport(input.sessionId, input.tabId, intent);
    },
    onSettled: (_result, _error, action) => finishChoice(action.intent),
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
  const close = (): void => {
    setPreviewScale(null);
    setOpened(false);
    const opening = editor.current;
    editor.current = null;
    if (opening && closingStrandsFocus(controlsId))
      (opening.trigger ?? triggerRef.current)?.focus();
  };
  const reset = async (): Promise<void> => {
    if (resetsToFit) {
      const opening = editor.current;
      const applied = apply({ mode: "fit" }, null);
      const revision = actionRevision.current;
      await applied;
      if (actionRevision.current !== revision || editor.current !== opening)
        return;
    }
    close();
  };
  const open = (trigger: HTMLButtonElement | null): void => {
    if (state === null || expanded) return;
    // The same button can reopen the editor while a previous Fit is pending.
    editor.current = { trigger };
    // Opening changes only the preview. Actual size changes still go
    // through the native apply path that preserves annotations first.
    setOpened(true);
  };
  const onInteraction = (event: SyntheticEvent): void => {
    if (nativeShape && event.type === "focus") return;
    // Toolbar mutations claim when applied. Inspecting presets or changing
    // preview scale must not reflow another viewer's Fit.
    if (
      event.target === scrollRef.current ||
      (event.target instanceof Element &&
        event.target.closest(
          "[data-viewport-controls], [data-viewport-action]",
        ) !== null)
    )
      return;
    claim();
  };
  const keptArea = useSizeAtAgentStart({
    hostSizesPage,
    target: pageInThisFit({
      ...input,
      canChange,
      ownedHere,
      takingFit,
      keepPeerFit,
      nativeViewport,
      state,
      connectionGeneration,
    }),
    state,
    area,
  });
  if (state === null)
    return {
      captureArea,
      areaRef,
      scrollRef,
      claim,
      onInteraction,
      guestViewport: null,
      paintedSize: null,
      controller: null,
      nativeShape,
      agentActing,
      agentHoldsSize,
      agentHoldsInput,
      inputDisabled: input.disabled || agentHoldsInput,
      openingPending: openingClaim.covers,
      openingLayout: openingClaim.layout,
      endOpening: openingClaim.end,
      retryOpeningFit: null,
    };
  const { size, scale, resizeScale, fitOwnedHere, guestViewport, paintedSize } =
    viewportLayout({
      state,
      area,
      chromeHeight,
      pageZoom: input.pageZoom,
      native: input.native,
      viewerId,
      expanded,
      previewScaleSetting,
      nativeViewport,
      followPeerFit: (nativeShape && !ownedHere) || keepPeerFit,
      takingFit,
      hostSizesPage,
      keptArea,
    });
  return {
    captureArea,
    areaRef,
    scrollRef,
    claim,
    onInteraction,
    guestViewport,
    paintedSize,
    nativeShape,
    agentActing,
    agentHoldsSize,
    agentHoldsInput,
    inputDisabled: input.disabled || agentHoldsInput,
    openingPending: openingClaim.covers,
    openingLayout: openingClaim.layout,
    endOpening: openingClaim.end,
    retryOpeningFit: openingClaim.retry,
    controller: {
      state:
        nativeViewport === null
          ? state
          : { ...state, intent: nativeViewport.intent },
      size,
      expanded,
      pending: mutation.isPending || nativePending,
      disabled: !canChange || agentHoldsSize,
      error: viewportFailureMessage(
        failure,
        mutation.error,
        state.revision,
        connectionGeneration,
      ),
      dismissError: () => setFailure(null),
      previewScale: scale,
      previewScaleSetting,
      setPreviewScale,
      previewOrigin,
      ratioLocked: ratio !== null,
      ratio,
      resizeScale,
      setRatio: (nextRatio) => {
        if (ratio !== null) setRatio(nextRatio);
      },
      fitOwnedHere,
      open: canChange ? open : null,
      close,
      resetsToFit,
      reset,
      resize,
      setRatioLocked: (locked) =>
        setRatio(locked && size !== null ? size.width / size.height : null),
      claim,
      setTrigger: (element) => {
        triggerRef.current = element;
      },
      controlsId,
    },
  };
}

/**
 * Whether closing the size controls leaves focus nowhere: it is inside them,
 * or already on nothing. Only then does it go back to the toggle. A press that
 * kept focus in the page's typing input leaves it there, so a phone's keyboard
 * stays up. Focus that moved into another tile's size controls while this
 * one's Fit was pending stays there too.
 */
function closingStrandsFocus(controlsId: string): boolean {
  const active = document.activeElement;
  return (
    active === null ||
    active === document.body ||
    active.closest(`[data-viewport-controls="${controlsId}"]`) !== null
  );
}

interface NativeFitClaim {
  readonly target: string;
  readonly previous: string | null;
}

function openingNativeFit(
  instanceId: string,
  target: string | null,
  focused: boolean,
  agentHoldsSize: boolean,
): boolean {
  return (
    target !== null &&
    focused &&
    !agentHoldsSize &&
    browserWindowHasFocus(instanceId) &&
    !isWindowBackWithoutInput()
  );
}

/**
 * Remembers the Fit asked for during the agent's step that is running. Nothing
 * answers a refusal, so it is asked for once per step and connection.
 */
function useStepFit({
  viewerId,
  input,
  agentHoldsSize,
  connectionGeneration,
}: {
  readonly viewerId: string;
  readonly input: BrowserViewportInput;
  readonly agentHoldsSize: boolean;
  readonly connectionGeneration: number | undefined;
}) {
  const asked = useRef<{
    readonly generation: number | undefined;
  } | null>(null);
  useEffect(() => {
    asked.current = null;
  }, [viewerId, input.hostId, input.sessionId, input.tabId, agentHoldsSize]);
  const noteStepFit = useCallback(() => {
    if (agentHoldsSize) asked.current = { generation: connectionGeneration };
  }, [agentHoldsSize, connectionGeneration]);
  const wasFitAskedInStep = useCallback(
    (): boolean =>
      agentHoldsSize &&
      asked.current !== null &&
      asked.current.generation === connectionGeneration,
    [agentHoldsSize, connectionGeneration],
  );
  return { noteStepFit, wasFitAskedInStep };
}

/**
 * A new guest can already fill this pane while the inventory still describes
 * the old window. Keep its Fit local from the claim through the holder echo.
 * This affects presentation only. Access follows the host.
 */
function useNativeFitClaim({
  paneFocused,
  input,
  nativeShape,
  canChange,
  viewerId,
  connectionGeneration,
  state,
  agentHoldsSize,
  afterLoss,
}: {
  readonly paneFocused: boolean;
  readonly input: BrowserViewportInput;
  readonly nativeShape: boolean;
  readonly canChange: boolean;
  readonly viewerId: string;
  readonly connectionGeneration: number | undefined;
  readonly state: BrowserViewportState | null;
  readonly agentHoldsSize: boolean;
  readonly afterLoss: boolean;
}) {
  const target =
    input.native && nativeShape && input.visible && canChange
      ? JSON.stringify([
          input.hostId,
          input.sessionId,
          input.tabId,
          input.registrationId,
          viewerId,
          connectionGeneration,
        ])
      : null;
  const owner = state?.fitOwnerId ?? null;
  const ownedHere = owner === viewerId;
  // Before the first report, the initial inventory can land in a layout
  // effect before the opening measurement runs. Don't pin it for that frame.
  const [claim, setClaim] = useState<NativeFitClaim | null>();
  if (claim) {
    if (
      claim.target !== target ||
      ownedHere ||
      agentHoldsSize ||
      (claim.previous !== null && owner !== claim.previous)
    ) {
      setClaim(null);
    } else if (owner !== claim.previous) {
      // The old holder's first snapshot can arrive after the claim.
      setClaim({ ...claim, previous: owner });
    }
  }
  const noteReport = useCallback(
    (taking: boolean) => {
      if (target === null) return;
      if (taking && !ownedHere) setClaim({ target, previous: owner });
      else setClaim((current) => current ?? null);
    },
    [target, ownedHere, owner],
  );
  return {
    takingFit:
      claim === undefined
        ? !afterLoss &&
          openingNativeFit(
            input.instanceId,
            target,
            paneFocused,
            agentHoldsSize,
          )
        : claim !== null,
    noteReport,
  };
}

/**
 * Whether an opening still owes its Fit claim. One the agent's size holds back
 * remembers who held the tab then, and a viewer that took it since keeps it.
 * Nothing here changes identity: the pane's measuring must not restart.
 */
function useHeldOpening(state: BrowserViewportState | null, agentTab: boolean) {
  const openingPending = useRef(false);
  // `undefined` for an opening nothing held back: it takes the tab from anyone.
  const heldFrom = useRef<string | null | undefined>(undefined);
  // What a surface built after a lost connection opens for; else `null`.
  const resumed = useRef<BrowserTileHold>(null);
  const latest = useRef<{
    readonly holderId: string | null;
    readonly keepsSize: boolean;
  }>({ holderId: null, keepsSize: false });
  const holderId = state?.fitOwnerId ?? null;
  // The host returns an agent's tab to the agent's size when its holder goes.
  // On a person's tab a fixed size was chosen meanwhile, and stays.
  const keepsSize = state?.intent.mode === "fixed" && !agentTab;
  useLayoutEffect(() => {
    latest.current = { holderId, keepsSize };
    // Another viewer took the tab, or the host gave it to this one. Seen as it
    // happens: that viewer can be gone again before the step ends.
    const isHeldBack = heldFrom.current !== undefined;
    if (isHeldBack && holderId !== null && holderId !== heldFrom.current)
      openingPending.current = false;
  }, [holderId, keepsSize]);
  const setOpening = useCallback((pending: boolean) => {
    openingPending.current = pending;
    heldFrom.current = undefined;
    resumed.current = null;
  }, []);
  const resumeOpening = useCallback((hold: BrowserTileHold) => {
    openingPending.current = hold !== null;
    heldFrom.current = undefined;
    resumed.current = hold;
  }, []);
  /** Returns whether it was not owed yet, or by the viewer that held the tab then. */
  const keepOpening = useCallback((): boolean => {
    const { holderId: holder } = latest.current;
    const isNew = !openingPending.current || heldFrom.current !== holder;
    openingPending.current = true;
    heldFrom.current = holder;
    resumed.current = null;
    return isNew;
  }, []);
  const holdBackOpening = useCallback(() => {
    if (heldFrom.current === undefined)
      heldFrom.current = latest.current.holderId;
  }, []);
  const isOpeningHeldBack = useCallback(
    (): boolean => openingPending.current && heldFrom.current !== undefined,
    [],
  );
  const dropLostOpening = useCallback(() => {
    const { holderId: holder } = latest.current;
    // The first state after a loss decides: nobody may hold the tab now.
    if (
      resumed.current !== null &&
      (holder !== null ||
        (resumed.current === "held" && latest.current.keepsSize))
    ) {
      openingPending.current = false;
    }
  }, []);
  const owedOpening = useCallback(
    (): BrowserTileHold =>
      openingPending.current ? (resumed.current ?? "owed") : null,
    [],
  );
  return {
    openingPending,
    setOpening,
    resumeOpening,
    keepOpening,
    holdBackOpening,
    isOpeningHeldBack,
    dropLostOpening,
    owedOpening,
  };
}

/**
 * Leaves the tile what this surface had, for the one built after a lost
 * connection. The loss empties the inventory, so only a known state counts.
 * After a loss a tab nobody holds changes nothing: a viewer built again by a
 * later update still has to find the hold this one came back for.
 */
function useNoteTileHold({
  noteHold,
  afterLoss,
  state,
  ownedHere,
  takingFit,
  claimPending,
  owedOpening,
}: {
  readonly noteHold: (hold: BrowserTileHold) => void;
  readonly afterLoss: boolean;
  readonly state: BrowserViewportState | null;
  readonly ownedHere: boolean;
  readonly takingFit: boolean;
  readonly claimPending: boolean;
  readonly owedOpening: () => BrowserTileHold;
}): void {
  const claimed = takingFit || claimPending ? "owed" : null;
  const held = state?.intent.mode === "fit" ? "held" : null;
  const hold = ownedHere ? held : claimed;
  const known =
    state !== null &&
    !(afterLoss && hold === null && state.fitOwnerId === null);
  const last = useRef<BrowserTileHold | undefined>(undefined);
  useLayoutEffect(() => {
    if (known) last.current = hold;
  }, [known, hold]);
  useLayoutEffect(
    () => () => {
      const left = last.current ?? owedOpening();
      // A surface that never saw the tab leaves what was there before it.
      if (left !== null || last.current === null) noteHold(left);
    },
    [noteHold, owedOpening],
  );
}

/** Sends a pane's Fit again where the first claim could not hold. */
function useFitReclaim({
  ownedHere,
  takingFit,
  claimPending,
  agentActing,
  agentHoldsSize,
  state,
  boundWindowId,
  claim,
  keepOpening,
}: {
  readonly ownedHere: boolean;
  readonly takingFit: boolean;
  readonly claimPending: boolean;
  readonly agentActing: boolean;
  readonly agentHoldsSize: boolean;
  readonly state: BrowserViewportState | null;
  readonly boundWindowId: string | null;
  readonly claim: () => void;
  readonly keepOpening: () => boolean;
}): void {
  // An agent's step can end this pane's own Fit with a size the agent chooses,
  // or begin before the host took its claim. The pane takes the Fit back once
  // the step ends, unless another viewer took the tab.
  const fitted = useRef<{ readonly from: string | null } | null>(null);
  const holderId = state?.fitOwnerId ?? null;
  useEffect(() => {
    if (ownedHere || takingFit || claimPending) {
      fitted.current = { from: ownedHere ? null : holderId };
      return;
    }
    const isTaken = holderId !== null && holderId !== fitted.current?.from;
    if (agentHoldsSize && fitted.current !== null && !isTaken) keepOpening();
    if (agentHoldsSize || holderId !== null) fitted.current = null;
  }, [
    ownedHere,
    takingFit,
    claimPending,
    agentHoldsSize,
    holderId,
    keepOpening,
  ]);

  // The host can refuse a native pane's claim while the tab's window is not
  // bound yet, and an older host while an agent acts. The claim stays unanswered,
  // so it goes out again once either changes.
  const reclaim = useEffectEvent(() => {
    if (takingFit) claim();
  });
  const claimedUnder = useRef({ agentActing, boundWindowId });
  useEffect(() => {
    const before = claimedUnder.current;
    if (
      before.agentActing === agentActing &&
      before.boundWindowId === boundWindowId
    )
      return;
    claimedUnder.current = { agentActing, boundWindowId };
    reclaim();
  }, [agentActing, boundWindowId]);
}

function canRetryOpeningFit(
  input: BrowserViewportInput,
  sessions: BrowserSessionsState | null,
  viewerId: string,
): boolean {
  if (
    sessions?.hostId !== input.hostId ||
    sessions.lifecycle !== "live" ||
    !sessions.inventoryReady
  )
    return false;
  const state = sessions.viewports[input.tabId];
  if (
    state?.sessionId !== input.sessionId ||
    state.tabId !== input.tabId ||
    state.fitOwnerId !== viewerId ||
    state.applied !== null
  )
    return false;
  const session = sessions.items.find(
    (item) => item.sessionId === input.sessionId,
  );
  if (session?.runtime.kind !== "headless" || session.hostId !== input.hostId)
    return false;
  const tab = session.tabs.find((item) => item.tabId === input.tabId);
  return tab?.status === "ready" && !tab.agentDriven;
}

interface OpeningClaim {
  readonly target: string;
  readonly holder: string | null;
  readonly revision: number;
  /** The layout applied when the claim went out. */
  readonly from: BrowserViewportGeometry | null;
  /** The size the claim asked for. */
  readonly sent: BrowserViewportGeometry;
  /**
   * Whether the tile covers the page until the claim lands. A Fit held back by
   * the agent's step does not: the person has been watching the page.
   */
  readonly covers: boolean;
}

interface OpeningClaimView {
  readonly coordinatorKey: string | null;
  readonly settling: boolean;
  readonly resend: () => boolean;
  readonly input: BrowserViewportInput;
  readonly sessions: BrowserSessionsState | null;
  readonly state: BrowserViewportState | null;
  readonly viewerId: string;
  readonly agentHoldsSize: boolean;
  readonly canChange: boolean;
  readonly connectionGeneration: number | undefined;
}

/**
 * A streamed opening's Fit claim, from its send until the tile shows the
 * layout applied for it, or until it ends without landing.
 */
function useOpeningClaim(view: OpeningClaimView): {
  readonly retry: BrowserViewportPresentation["retryOpeningFit"];
  readonly pending: boolean;
  readonly covers: boolean;
  readonly layout: BrowserViewportGeometry | null;
  readonly note: (sent: BrowserViewportGeometry, covers: boolean) => void;
  readonly end: () => void;
} {
  const [claim, setClaim] = useState<OpeningClaim | null>(null);
  const { state, viewerId } = view;
  const target = openingClaimTarget(view);
  // The claim is noted from the measuring effect, whose deps must not follow
  // every inventory revision.
  const stateRef = useRef(state);
  useLayoutEffect(() => {
    stateRef.current = state;
  }, [state]);
  const ended = claim !== null && openingClaimEnded(claim, view, target);
  if (ended) setClaim(null);
  const note = useCallback(
    (sent: BrowserViewportGeometry, covers: boolean) => {
      const current = stateRef.current;
      if (target === null || current === null) return;
      setClaim({
        target,
        holder: current.fitOwnerId,
        revision: current.revision,
        from: current.applied,
        sent,
        covers,
      });
    },
    [target],
  );
  const end = useCallback(() => {
    setClaim(null);
  }, []);
  if (claim === null || ended)
    return {
      pending: false,
      covers: false,
      layout: null,
      note,
      end,
      retry: null,
    };
  // A holder echo can precede a successful write or be followed by another
  // null layout on failure. Neither confirms a size. Explicit retry bypasses
  // size deduplication and the ordinary claim's already-owned check.
  const { input, sessions, coordinatorKey } = view;
  const retry =
    claim.from === null && canRetryOpeningFit(input, sessions, viewerId)
      ? {
          settling: view.settling,
          send: () => {
            const current =
              coordinatorKey === null
                ? sessions
                : browserSessionsCoordinatorState(coordinatorKey);
            if (
              current?.connectionGeneration === view.connectionGeneration &&
              canRetryOpeningFit(input, current, viewerId)
            )
              return view.resend();
            return false;
          },
        }
      : null;
  const applied = state?.fitOwnerId === viewerId ? state.applied : null;
  return {
    pending: true,
    covers: claim.covers,
    layout: claimedLayout(claim, applied),
    note,
    end,
    retry,
  };
}

/** The tile, viewer and connection an opening's claim is for, if any. */
function openingClaimTarget(view: OpeningClaimView): string | null {
  const { input } = view;
  if (input.native || view.state === null || !input.visible || !view.canChange)
    return null;
  return JSON.stringify([
    input.hostId,
    input.sessionId,
    input.tabId,
    view.viewerId,
    view.connectionGeneration,
  ]);
}

/**
 * Whether the claim ended without landing: the tile hidden, the list's
 * stream gone, an agent acting, the host moving on with another holder, or a
 * headless page's write failing.
 */
function openingClaimEnded(
  claim: OpeningClaim,
  view: OpeningClaimView,
  target: string | null,
): boolean {
  const { state } = view;
  if (claim.target !== target || view.agentHoldsSize || state === null)
    return true;
  // The tile ends a claim it covers the page for, once the layout is on screen.
  if (
    !claim.covers &&
    state.fitOwnerId === view.viewerId &&
    claimedLayout(claim, state.applied) !== null
  )
    return true;
  if (state.fitOwnerId !== view.viewerId)
    return (
      state.fitOwnerId !== claim.holder || state.revision !== claim.revision
    );
  // A headless page's layout gone under this holder is a failed write. A
  // desktop's is a Fit kept unconfirmed, which its next frame confirms.
  const session = view.sessions?.items.find(
    (item) => item.sessionId === view.input.sessionId,
  );
  return (
    session?.runtime.kind === "headless" &&
    claim.from !== null &&
    state.applied === null
  );
}

/**
 * `applied` when it is the claim's. The host names this viewer as holder
 * before it lays the page out, so the list first shows the old layout under
 * the new holder: only another layout, or the size asked for (a claim that
 * needed no relayout), is the claim's.
 */
function claimedLayout(
  claim: OpeningClaim,
  applied: BrowserViewportGeometry | null,
): BrowserViewportGeometry | null {
  if (
    applied === null ||
    (nearSize(applied, claim.from) && !nearSize(applied, claim.sent))
  )
    return null;
  return applied;
}

/** Whether two sizes are the same layout, to within a pixel of rounding. */
function nearSize(
  left: BrowserViewportGeometry,
  right: BrowserViewportGeometry | null,
): boolean {
  return (
    right !== null &&
    Math.abs(left.width - right.width) <= 1 &&
    Math.abs(left.height - right.height) <= 1
  );
}

/**
 * The desktop app asks for a size nobody chose while the agent still acts. A
 * host that refuses then is asked again once the step ends.
 */
function asksFitDuringStep(
  inDesktopApp: boolean,
  agentHoldsSize: boolean,
  state: BrowserViewportState | null,
): boolean {
  return inDesktopApp && agentHoldsSize && state?.intent.mode === "fit";
}

function sameShape(
  one: ViewportShape | undefined,
  other: ViewportShape,
): boolean {
  return (
    one?.width === other.width &&
    one.height === other.height &&
    one.dpr === other.dpr &&
    one.touch === other.touch
  );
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
  const covered = readVirtualKeyboardInset();
  // The website's shell gives the covered strip up, so the tile lost it.
  if (covered > 0) return input.height + (isWebApp() ? covered : 0);
  const keyboard = readWebVirtualKeyboard();
  if (keyboard === null || keyboard.overlaysContent) return input.height;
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

function tabRow(
  sessions: BrowserSessionsState | null,
  sessionId: string,
  tabId: string,
) {
  return sessions?.items
    .find((item) => item.sessionId === sessionId)
    ?.tabs.find((item) => item.tabId === tabId);
}

function openedByAgent(
  sessions: BrowserSessionsState | null,
  sessionId: string,
): boolean {
  return (
    sessions?.items.find((item) => item.sessionId === sessionId)?.openedBy ===
    "agent"
  );
}

function viewportOwnership(
  sessions: BrowserSessionsState | null,
  {
    sessionId,
    tabId,
    native,
  }: Pick<BrowserViewportInput, "sessionId" | "tabId" | "native">,
  viewerId: string,
): {
  readonly state: BrowserViewportState | null;
  readonly nativeShape: boolean;
  readonly ownedHere: boolean;
  readonly agentActing: boolean;
  readonly agentHoldsSize: boolean;
  readonly agentHoldsInput: boolean;
  /**
   * An agent acts on a native page: it keeps the size the host confirmed, and
   * the pane only reports. The host changes it between two of the agent's
   * pointer actions, never under one.
   */
  readonly hostSizesPage: boolean;
  readonly boundWindowId: string | null;
} {
  const observed = sessions?.viewports[tabId];
  const state = observed?.sessionId === sessionId ? observed : null;
  const nativeShape = sessions?.supportsNativeBrowserShape === true;
  const tab = tabRow(sessions, sessionId, tabId);
  const ownedHere = state?.fitOwnerId === viewerId;
  const agentActing = nativeShape && tab?.agentDriven === true;
  const agentHoldsTab = agentActing && !ownedHere;
  return {
    state,
    nativeShape,
    ownedHere,
    agentActing,
    // Fixed is a size the agent chose; Fit is the default nobody chose.
    agentHoldsSize:
      agentHoldsTab && (!native || state?.intent.mode === "fixed"),
    agentHoldsInput:
      agentHoldsTab && sessions.supportsSharedAgentInput !== true,
    hostSizesPage: native && agentActing,
    boundWindowId: tab?.boundWindowId ?? null,
  };
}

/** The page this pane's own Fit sizes, `null` for none. */
function pageInThisFit(
  input: Pick<BrowserViewportInput, "visible" | "registrationId"> & {
    readonly canChange: boolean;
    readonly ownedHere: boolean;
    readonly takingFit: boolean;
    readonly keepPeerFit: boolean;
    readonly nativeViewport: BrowserGuestViewportPresentation | null;
    readonly state: BrowserViewportState | null;
    readonly connectionGeneration: number | undefined;
  },
): string | null {
  const sizedHere =
    input.visible &&
    input.canChange &&
    input.ownedHere &&
    !input.takingFit &&
    !input.keepPeerFit &&
    input.nativeViewport === null &&
    input.state?.intent.mode === "fit";
  return sizedHere
    ? JSON.stringify([input.registrationId, input.connectionGeneration])
    : null;
}

interface AgentStep {
  readonly acting: boolean;
  readonly kept: {
    readonly target: string;
    readonly applied: BrowserViewportGeometry | null;
    readonly area: { readonly width: number; readonly height: number };
  } | null;
}

/**
 * The size a page in this pane's Fit has when an agent starts on it. Such a
 * page follows a resize at once, while `applied` stays the size before it
 * until the host confirms the new one. So the page keeps what it has until the
 * host applies another size; given up once, it is not kept again in that step.
 */
function useSizeAtAgentStart({
  hostSizesPage,
  target,
  state,
  area,
}: {
  readonly hostSizesPage: boolean;
  readonly target: string | null;
  readonly state: BrowserViewportState | null;
  readonly area: { readonly width: number; readonly height: number };
}): { readonly width: number; readonly height: number } | null {
  const [step, setStep] = useState<AgentStep>({
    acting: hostSizesPage,
    kept: null,
  });
  const current = agentStep(
    step,
    hostSizesPage,
    target === null || area.width === 0
      ? null
      : { target, applied: state?.applied ?? null, area },
  );
  if (current !== step) setStep(current);
  return current.kept?.area ?? null;
}

function agentStep(
  step: AgentStep,
  acting: boolean,
  now: AgentStep["kept"],
): AgentStep {
  if (step.acting !== acting) return { acting, kept: acting ? now : null };
  const { kept } = step;
  if (
    kept === null ||
    (kept.target === now?.target && sameGeometry(kept.applied, now.applied))
  )
    return step;
  return { acting, kept: null };
}

function sameGeometry(
  one: BrowserViewportGeometry | null,
  other: BrowserViewportGeometry | null,
): boolean {
  return (
    one?.width === other?.width &&
    one?.height === other?.height &&
    one?.dpr === other?.dpr
  );
}

function previewLayout(
  agentHoldsSize: boolean,
  state: BrowserViewportState | null,
  area: { readonly width: number; readonly height: number },
): string | null {
  // Only a viewer the agent's size holds can magnify the picture with the
  // controls closed.
  // A different holder can present a new layout at the same dimensions.
  if (!agentHoldsSize || state === null)
    return state?.source === "agent" ? state.intent.mode : null;
  return `${area.width}x${area.height}/${state.applied?.width}x${state.applied?.height}/${state.intent.mode}/${state.fitOwnerId ?? ""}`;
}

function useViewportChoice(target: string, fixed: boolean) {
  const [requested, setRequested] = useState<{
    readonly target: string;
    readonly intent: BrowserViewportIntent;
    readonly keepPeerFit: boolean;
  } | null>(null);
  const pending = requested?.target === target ? requested : null;
  // The next choice supersedes the last one sent, even while the inventory
  // still describes the previous size.
  const resetsToFit =
    pending !== null ? pending.intent.mode === "fixed" : fixed;
  return {
    resetsToFit,
    keepPeerFit: pending?.keepPeerFit === true,
    startChoice: (intent: BrowserViewportIntent, followingPeer: boolean) => {
      // The holder echo precedes the fixed apply. Keep the guest at its
      // existing intrinsic size until native preservation and layout run.
      setRequested({
        target,
        intent,
        keepPeerFit:
          intent.mode === "fixed" &&
          (followingPeer || pending?.keepPeerFit === true),
      });
    },
    finishChoice: (intent: BrowserViewportIntent) => {
      // An older acknowledgement must not retire a later choice.
      setRequested((current) => (current?.intent === intent ? null : current));
    },
  };
}

function useViewportPreview(
  state: BrowserViewportState | null,
  nativeViewport: BrowserGuestViewportPresentation | null,
  {
    target,
    opened: expanded,
    agentHoldsSize,
    area,
  }: {
    readonly target: string;
    readonly opened: boolean;
    readonly agentHoldsSize: boolean;
    readonly area: { readonly width: number; readonly height: number };
  },
) {
  const [preview, setPreview] = useState<{
    readonly scale: number;
    readonly layout: string | null;
  } | null>(null);
  const [previewOrigin, setPreviewOrigin] =
    useState<BrowserViewportOrigin | null>(null);
  const fixed =
    state?.intent.mode === "fixed" || nativeViewport?.intent.mode === "fixed";
  const choice = useViewportChoice(target, fixed);
  const layout = previewLayout(agentHoldsSize, state, area);
  if (
    preview !== null &&
    (preview.layout !== layout || (!agentHoldsSize && !expanded))
  ) {
    setPreview(null);
  }
  if (!expanded && previewOrigin !== null) setPreviewOrigin(null);
  return {
    expanded,
    ...choice,
    nativePending: nativeViewport?.confirmed === false,
    clearAgentOrigin: state?.source === "agent" && previewOrigin !== null,
    previewOrigin,
    setPreviewOrigin,
    previewScaleSetting: preview?.scale ?? null,
    setPreviewScale: (scale: number | null) => {
      if (scale === null) setPreviewOrigin(null);
      setPreview(scale === null ? null : { scale, layout });
    },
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

function autoPreviewScale(
  intrinsic: BrowserViewportPresentation["paintedSize"],
  area: { readonly width: number; readonly height: number },
  chromeHeight: number,
  expanded: boolean,
): number {
  if (intrinsic === null || area.width === 0 || area.height === 0) return 1;
  // The 24px handles on either edge live outside the page.
  const inset = expanded ? 48 : 0;
  return Math.min(
    1,
    Math.max(1, area.width - inset) / intrinsic.width,
    Math.max(1, area.height - chromeHeight - inset) / intrinsic.height,
  );
}

function fitsLocally(
  input: {
    readonly state: BrowserViewportState;
    readonly followPeerFit: boolean;
    readonly takingFit: boolean;
    readonly hostSizesPage: boolean;
  },
  fitOwnedHere: boolean,
): boolean {
  return (
    !input.hostSizesPage &&
    input.state.intent.mode === "fit" &&
    (input.takingFit || (fitOwnedHere && !input.followPeerFit))
  );
}

interface LayoutInput {
  readonly chromeHeight: number;
  readonly state: BrowserViewportState;
  readonly area: { readonly width: number; readonly height: number };
  readonly pageZoom: number;
  readonly native: boolean;
  readonly viewerId: string;
  readonly expanded: boolean;
  readonly previewScaleSetting: number | null;
  readonly nativeViewport: BrowserGuestViewportPresentation | null;
  readonly followPeerFit: boolean;
  readonly takingFit: boolean;
  readonly hostSizesPage: boolean;
  readonly keptArea: { readonly width: number; readonly height: number } | null;
}

function previewPresentation(
  {
    native,
    nativeViewport: request,
    area,
    chromeHeight,
    expanded,
    previewScaleSetting: setting,
  }: LayoutInput,
  intrinsic: BrowserViewportPresentation["paintedSize"],
): { readonly scale: number; readonly clipped: boolean } {
  const phone =
    native &&
    setting === null &&
    request?.phoneFit &&
    !request.fitBlocked &&
    !request.fitDeferred;
  if (phone && request.heldFit) return request.heldFit;
  const preview =
    setting ?? autoPreviewScale(intrinsic, area, chromeHeight, expanded);
  // Chromium clamps the divisor for compositor scroll deltas at 0.25.
  // Keep one displayed pixel per page pixel below that limit so the phone
  // retains its ordinary drag threshold and momentum as well as its density.
  const clipped =
    phone === true && preview / (request.densityScale ?? 1) < 0.25;
  return { scale: clipped ? 1 : preview, clipped };
}

function viewportLayout(input: LayoutInput): {
  readonly size: BrowserViewportController["size"];
  readonly scale: number;
  readonly resizeScale: number;
  readonly fitOwnedHere: boolean;
  readonly guestViewport: BrowserViewportPresentation["guestViewport"];
  readonly paintedSize: BrowserViewportPresentation["paintedSize"];
} {
  const { state, area } = input;
  const request = input.nativeViewport;
  const dimensions = viewportDimensions(state, input.pageZoom, request);
  const { size, zoom } = dimensions;
  const fitOwnedHere =
    state.fitOwnerId === null || state.fitOwnerId === input.viewerId;
  const localFit =
    input.native && request === null && fitsLocally(input, fitOwnedHere);
  // A local Fit normally follows its CSS anchor. While controls are visible,
  // pin the webview to the full pane and transform only its presentation.
  const intrinsic =
    localFit && area.width > 0
      ? area
      : (input.keptArea ?? dimensions.intrinsic);
  const { scale, clipped } = previewPresentation(input, intrinsic);
  const layout = {
    size,
    scale,
    resizeScale: scale * zoom,
    fitOwnedHere,
    guestViewport: null,
    paintedSize: null,
  };
  if (localFit && !input.expanded && input.previewScaleSetting === null)
    return layout;
  if (intrinsic === null) return layout;
  return {
    ...layout,
    guestViewport: {
      ...intrinsic,
      scale,
      autoFit: input.previewScaleSetting === null,
      ...(clipped && { clipped }),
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
  if (request !== null) {
    const size = nativeViewportSize(request);
    return {
      size,
      intrinsic:
        request.densityScale !== undefined
          ? size
          : { width: request.width, height: request.height },
      zoom: request.zoom,
    };
  }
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
  const scale = request.densityScale ?? request.zoom;
  return {
    width: Math.max(1, Math.round(request.width / scale)),
    height: Math.max(1, Math.round(request.height / scale)),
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
  if (request?.phoneFit && state && !ownsPhoneFit(request, state)) {
    return { ...request, phoneFit: false, heldFit: null };
  }
  return request;
}
