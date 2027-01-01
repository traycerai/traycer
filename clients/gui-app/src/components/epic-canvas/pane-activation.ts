import {
  createContext,
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type FocusEvent,
  type PointerEvent,
} from "react";
import { HOSTED_TILE_INSTANCE_ID_ATTRIBUTE } from "@/components/epic-canvas/surface-host/hosted-tile-dom";
import { resolveHostedTileOwnership } from "@/components/epic-canvas/surface-host/hosted-tile-resolver";

/**
 * Pane roots normally activate on pointer-down capture. Mark controls with
 * {@link paneActivationDeferProps} to finish a click against the old layout.
 * Native document capture sees clicks across portals, stopped propagation
 * and target removal. Activate in the next task because a microtask can run
 * between capture listeners, before the target handles the click.
 * Derive marker and selector from one attribute to keep them in sync.
 */
const PANE_ACTIVATION_DEFER_ATTRIBUTE = "data-pane-activation-defer";

export const paneActivationDeferProps = {
  [PANE_ACTIVATION_DEFER_ATTRIBUTE]: "true",
} as const;

const PANE_ACTIVATION_DEFER_SELECTOR = `[${PANE_ACTIVATION_DEFER_ATTRIBUTE}="true"]`;

export function isPaneActivationDeferred(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return target.closest(PANE_ACTIVATION_DEFER_SELECTOR) !== null;
}

const FOCUS_OWNING_SELECTOR = [
  "a[href]",
  "button",
  "input",
  "select",
  "textarea",
  "summary",
  "[contenteditable]:not([contenteditable='false'])",
  "[tabindex]:not([tabindex='-1'])",
  "[role='button']",
  "[role='checkbox']",
  "[role='combobox']",
  "[role='link']",
  "[role='menuitem']",
  "[role='option']",
  "[role='radio']",
  "[role='slider']",
  "[role='switch']",
  "[role='tab']",
  "[role='textbox']",
].join(",");

export function ownsPaneActivationFocus(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return target.closest(FOCUS_OWNING_SELECTOR) !== null;
}

export interface PaneActivationFocusIntent {
  readonly mark: (
    target: EventTarget | null,
    scope: EventTarget | null,
  ) => void;
  readonly shouldYieldAutoFocus: () => boolean;
}

const DEFAULT_FOCUS_INTENT: PaneActivationFocusIntent = {
  mark: () => undefined,
  shouldYieldAutoFocus: () => false,
};

// Covers the complete pointer/focus/route stabilization window without making
// the intent sticky across a later non-pointer navigation. A new pointer
// gesture clears it immediately; this is only the keyboard/programmatic
// fallback for an activation whose route commit resolves asynchronously.
const PANE_ACTIVATION_FOCUS_INTENT_TTL_MS = 2_000;

interface PaneActivationControlFocusOrigin {
  readonly element: Element;
  readonly scope: Element;
  readonly expiresAt: number;
}

let paneActivationControlFocusOrigin: PaneActivationControlFocusOrigin | null =
  null;

function clearPaneActivationControlFocusOrigin(): void {
  paneActivationControlFocusOrigin = null;
}

function markPaneActivationControlFocusOrigin(
  target: EventTarget | null,
  scope: EventTarget | null,
  expiresAt: number,
): void {
  if (!(target instanceof Element) || !(scope instanceof Element)) return;
  paneActivationControlFocusOrigin = { element: target, scope, expiresAt };
}

/**
 * Route focus could dismiss a newly opened menu. During activation, use the
 * pointer origin to establish ownership even when focus moves into a portal.
 */
export function shouldYieldPaneActivationRouteFocus(
  routeTarget: Element,
): boolean {
  const origin = paneActivationControlFocusOrigin;
  if (origin === null) return false;
  if (
    Date.now() > origin.expiresAt ||
    !origin.element.isConnected ||
    !origin.scope.isConnected
  ) {
    clearPaneActivationControlFocusOrigin();
    return false;
  }
  return (
    routeTarget.contains(origin.scope) ||
    origin.scope.contains(routeTarget) ||
    routeTarget.contains(origin.element) ||
    hostsRouteTarget(origin.scope, routeTarget)
  );
}

/**
 * A hosted tile's page, and what the app draws over it, sit outside the
 * tile's record, so containment cannot show that a press there owns the
 * record or its pane. The scope's hosted ownership can.
 */
function hostsRouteTarget(scope: Element, routeTarget: Element): boolean {
  const ownership = resolveHostedTileOwnership(scope);
  if (ownership === null) return false;
  return (
    routeTarget.getAttribute(HOSTED_TILE_INSTANCE_ID_ATTRIBUTE) ===
      ownership.instanceId ||
    routeTarget.getAttribute("data-group-id") === ownership.paneId
  );
}

export function resetPaneActivationFocusIntentsForTests(): void {
  clearPaneActivationControlFocusOrigin();
}

export const PaneActivationFocusIntentContext =
  createContext<PaneActivationFocusIntent>(DEFAULT_FOCUS_INTENT);

export function usePaneActivationFocusIntent(): PaneActivationFocusIntent {
  return use(PaneActivationFocusIntentContext);
}

/**
 * Delay cleanup during activation so it cannot undo the triggering action.
 * A later deactivation without a focus intent runs cleanup immediately.
 */
export function runAfterPaneActivationFocusIntent(
  focusIntent: PaneActivationFocusIntent,
  callback: () => void,
): () => void {
  let cancelled = false;
  let timeout: number | null = null;

  const runWhenSettled = (): void => {
    if (cancelled) return;
    if (!focusIntent.shouldYieldAutoFocus()) {
      callback();
      return;
    }
    timeout = window.setTimeout(
      runWhenSettled,
      PANE_ACTIVATION_FOCUS_INTENT_TTL_MS,
    );
  };

  runWhenSettled();
  return () => {
    cancelled = true;
    if (timeout !== null) window.clearTimeout(timeout);
  };
}

export interface PaneActivationOwnership {
  /** Each claim returns whether it marked the pane's focus intent. */
  readonly claimFocus: (event: PaneActivationClaimEvent) => boolean;
  readonly claimPointerDown: (event: PaneActivationClaimEvent) => boolean;
  readonly focusIntent: PaneActivationFocusIntent;
  readonly onFocusCapture: (event: FocusEvent<HTMLElement>) => void;
  readonly onPointerCancelCapture: () => void;
  readonly onPointerDownCapture: (event: PointerEvent<HTMLElement>) => void;
}

export interface PaneActivationClaimEvent {
  readonly defaultPrevented: boolean;
  readonly scope: EventTarget | null;
  readonly target: EventTarget | null;
}

type HostedPaneActivationClaim = (event: PaneActivationClaimEvent) => void;

interface HostedPaneActivationClaims {
  readonly claimFocus: HostedPaneActivationClaim;
  readonly claimPointerDown: HostedPaneActivationClaim;
}

const hostedPaneActivationClaims = new Map<
  string,
  Map<string, HostedPaneActivationClaims>
>();

export function registerHostedPaneActivationClaim(
  viewTabId: string,
  paneId: string,
  claims: HostedPaneActivationClaims,
): () => void {
  let claimsByPane = hostedPaneActivationClaims.get(viewTabId);
  if (claimsByPane === undefined) {
    claimsByPane = new Map();
    hostedPaneActivationClaims.set(viewTabId, claimsByPane);
  }
  claimsByPane.set(paneId, claims);
  return () => {
    if (claimsByPane.get(paneId) !== claims) return;
    claimsByPane.delete(paneId);
    if (claimsByPane.size === 0) hostedPaneActivationClaims.delete(viewTabId);
  };
}

export function claimHostedPaneActivation(
  viewTabId: string,
  paneId: string,
  event: PaneActivationClaimEvent,
): void {
  hostedPaneActivationClaims
    .get(viewTabId)
    ?.get(paneId)
    ?.claimPointerDown(event);
}

export function claimHostedPaneActivationFocus(
  viewTabId: string,
  paneId: string,
  event: PaneActivationClaimEvent,
): void {
  hostedPaneActivationClaims.get(viewTabId)?.get(paneId)?.claimFocus(event);
}

interface PaneGestureSubscriber {
  readonly onClickCapture: () => void;
  readonly onPointerCancelCapture: () => void;
  readonly onPointerDownCapture: () => void;
}

const paneGestureSubscribers = new Set<PaneGestureSubscriber>();

function notifyPointerDownCapture(): void {
  clearPaneActivationControlFocusOrigin();
  paneGestureSubscribers.forEach((subscriber) =>
    subscriber.onPointerDownCapture(),
  );
}

function notifyPointerCancelCapture(): void {
  clearPaneActivationControlFocusOrigin();
  paneGestureSubscribers.forEach((subscriber) =>
    subscriber.onPointerCancelCapture(),
  );
}

function notifyClickCapture(): void {
  paneGestureSubscribers.forEach((subscriber) => subscriber.onClickCapture());
}

function subscribeToPaneGestures(
  subscriber: PaneGestureSubscriber,
): () => void {
  paneGestureSubscribers.add(subscriber);
  if (paneGestureSubscribers.size === 1) {
    document.addEventListener("pointerdown", notifyPointerDownCapture, true);
    document.addEventListener(
      "pointercancel",
      notifyPointerCancelCapture,
      true,
    );
    document.addEventListener("click", notifyClickCapture, true);
  }
  return () => {
    paneGestureSubscribers.delete(subscriber);
    if (paneGestureSubscribers.size !== 0) return;
    document.removeEventListener("pointerdown", notifyPointerDownCapture, true);
    document.removeEventListener(
      "pointercancel",
      notifyPointerCancelCapture,
      true,
    );
    document.removeEventListener("click", notifyClickCapture, true);
  };
}

/**
 * During route changes, yield autofocus to this pane's focus intent or
 * its parent's so controls and portals keep focus. Blank clicks still
 * allow editor or terminal focus.
 */
export function usePaneActivationOwnership(input: {
  readonly active: boolean;
  readonly activate: () => void;
}): PaneActivationOwnership {
  const { active, activate } = input;
  const activateRef = useRef(activate);
  const parentFocusIntent = usePaneActivationFocusIntent();
  const localFocusIntentExpiresAtRef = useRef(0);
  const localFocusIntentElementRef = useRef<Element | null>(null);
  const gestureEpochRef = useRef(0);
  const deferredGestureRef = useRef<number | null>(null);

  useLayoutEffect(() => {
    activateRef.current = activate;
  }, [activate]);

  const mark = useCallback(
    (target: EventTarget | null, scope: EventTarget | null) => {
      const expiresAt = Date.now() + PANE_ACTIVATION_FOCUS_INTENT_TTL_MS;
      localFocusIntentExpiresAtRef.current = expiresAt;
      localFocusIntentElementRef.current =
        target instanceof Element ? target : null;
      markPaneActivationControlFocusOrigin(target, scope, expiresAt);
    },
    [],
  );
  const shouldYieldAutoFocus = useCallback(() => {
    const localIntent =
      Date.now() <= localFocusIntentExpiresAtRef.current &&
      localFocusIntentElementRef.current?.isConnected === true;
    if (!localIntent) {
      localFocusIntentExpiresAtRef.current = 0;
      localFocusIntentElementRef.current = null;
    }
    const parentIntent = parentFocusIntent.shouldYieldAutoFocus();
    return localIntent || parentIntent;
  }, [parentFocusIntent]);
  const focusIntent = useMemo(
    () => ({ mark, shouldYieldAutoFocus }),
    [mark, shouldYieldAutoFocus],
  );

  const clearDeferredGesture = useCallback(() => {
    deferredGestureRef.current = null;
  }, []);

  const claimPointerDown = useCallback(
    (event: PaneActivationClaimEvent): boolean => {
      if (active || event.defaultPrevented) return false;
      const marks = ownsPaneActivationFocus(event.target);
      if (marks) mark(event.target, event.scope);
      if (isPaneActivationDeferred(event.target)) {
        deferredGestureRef.current = gestureEpochRef.current;
        return marks;
      }
      clearDeferredGesture();
      activate();
      return marks;
    },
    [activate, active, clearDeferredGesture, mark],
  );

  const claimFocus = useCallback(
    (event: PaneActivationClaimEvent): boolean => {
      if (active || event.defaultPrevented) return false;
      // Mouse focus inside a deferred subtree belongs to the in-flight action;
      // activation completes after its click, not midway through the gesture.
      if (deferredGestureRef.current !== null) return false;
      mark(event.target, event.scope);
      activate();
      return true;
    },
    [activate, active, mark],
  );

  const onPointerDownCapture = useCallback(
    (event: PointerEvent<HTMLElement>) => {
      claimPointerDown({
        defaultPrevented: event.defaultPrevented,
        scope: event.currentTarget,
        target: event.target,
      });
    },
    [claimPointerDown],
  );

  const onFocusCapture = useCallback(
    (event: FocusEvent<HTMLElement>) => {
      claimFocus({
        defaultPrevented: event.defaultPrevented,
        scope: event.currentTarget,
        target: event.target,
      });
    },
    [claimFocus],
  );

  useEffect(() => {
    const handleDocumentPointerDown = (): void => {
      // Native document capture runs before any pane's React capture handler,
      // so a new gesture clears stale ownership before its real pane can arm.
      gestureEpochRef.current += 1;
      localFocusIntentExpiresAtRef.current = 0;
      clearDeferredGesture();
    };
    const handleDocumentPointerCancel = (): void => {
      gestureEpochRef.current += 1;
      localFocusIntentExpiresAtRef.current = 0;
      clearDeferredGesture();
    };
    const handleDocumentClick = (): void => {
      const gestureEpoch = deferredGestureRef.current;
      if (gestureEpoch === null) return;
      deferredGestureRef.current = null;
      window.setTimeout(() => {
        // A later pointer gesture supersedes this one before its completion.
        if (gestureEpochRef.current !== gestureEpoch) return;
        activateRef.current();
      }, 0);
    };
    const unsubscribe = subscribeToPaneGestures({
      onClickCapture: handleDocumentClick,
      onPointerCancelCapture: handleDocumentPointerCancel,
      onPointerDownCapture: handleDocumentPointerDown,
    });
    return () => {
      gestureEpochRef.current += 1;
      localFocusIntentExpiresAtRef.current = 0;
      clearDeferredGesture();
      unsubscribe();
    };
  }, [clearDeferredGesture]);

  return useMemo(
    () => ({
      claimFocus,
      claimPointerDown,
      focusIntent,
      onFocusCapture,
      onPointerCancelCapture: clearDeferredGesture,
      onPointerDownCapture,
    }),
    [
      claimFocus,
      claimPointerDown,
      clearDeferredGesture,
      focusIntent,
      onFocusCapture,
      onPointerDownCapture,
    ],
  );
}
