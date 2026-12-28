import * as React from "react";
import {
  moveChatTimelineScroller,
  revealChatTimelineAnswer,
} from "@/components/chat/chat-timeline-follow-latch";
import { HOSTED_TILE_RECORD_SELECTOR } from "@/components/epic-canvas/surface-host/hosted-tile-dom";
import { resolveHostedTileOwnership } from "@/components/epic-canvas/surface-host/hosted-tile-resolver";
import { isWithinTextEntryPopup } from "@/components/layout/shell/shell-gestures";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import {
  readVirtualKeyboardInset,
  subscribeToViewportChanges,
} from "@/hooks/ui/use-virtual-keyboard-inset";
import { cssEscape } from "@/lib/dom/css-escape";
import {
  getNativeKeyboardState,
  subscribeNativeKeyboardState,
} from "@/lib/native-keyboard";

type MobileQuestionEditingKind = "transcript" | "interview";

interface MobileQuestionEditingSession {
  readonly kind: MobileQuestionEditingKind;
  readonly cardElement: HTMLElement;
  readonly scopeElement: HTMLElement;
  readonly chatId: string | null;
  readonly tileInstanceId: string | null;
}

const CARD_REVEAL_MARGIN_PX = 8;
const listeners = new Set<() => void>();
let activeSession: MobileQuestionEditingSession | null = null;
let detachSession: (() => void) | null = null;

function clearSession(): void {
  if (activeSession === null) return;
  detachSession?.();
  detachSession = null;
  activeSession.scopeElement.removeAttribute("data-mobile-question-editing");
  activeSession.cardElement.removeAttribute(
    "data-mobile-question-editing-card",
  );
  activeSession = null;
  for (const listener of listeners) listener();
}

function isWithinQuestionCardSurface(
  card: HTMLElement,
  target: EventTarget | null,
): boolean {
  if (!(target instanceof Node)) return false;
  if (card.contains(target)) return true;
  const element = target instanceof Element ? target : target.parentElement;
  if (element === null) return false;
  const menuOwner = element.closest<HTMLElement>("[data-composer-menu-owner]");
  if (menuOwner !== null) {
    const surfaceId = menuOwner.getAttribute("data-composer-menu-owner");
    if (
      surfaceId !== null &&
      card.querySelector(`[data-composer-shell="${cssEscape(surfaceId)}"]`) !==
        null
    ) {
      return true;
    }
  }
  return isWithinTextEntryPopup(element);
}

function dismissCard(card: HTMLElement): void {
  if (!hasMobileQuestionEditingCard(card)) return;
  const focused = document.activeElement;
  clearSession();
  if (focused instanceof HTMLElement && card.contains(focused)) focused.blur();
}

/** A jump belongs to the transcript, even while its answer has the caret. */
export function dismissQuestionForNavigation(
  scroller: HTMLElement | null,
): void {
  const card = activeSession?.cardElement;
  if (card && scroller?.contains(card)) dismissCard(card);
}

function keyboardOpen(): boolean {
  return getNativeKeyboardState().open || readVirtualKeyboardInset() > 0;
}

/**
 * A tap can blur the field and dismiss the keyboard before the browser
 * dispatches click. Keep the layout still until the target handles that tap.
 * Browsers cancel the pointer instead when a finger starts scrolling.
 */
function watchCard(card: HTMLElement): () => void {
  const controller = new AbortController();
  const capture = { capture: true, signal: controller.signal };
  let pressing = false;
  let sawKeyboard = keyboardOpen();
  let frame = 0;
  let fallback = 0;

  function checkFocus(): void {
    window.cancelAnimationFrame(frame);
    frame = window.requestAnimationFrame(() => {
      if (pressing) return;
      if (sawKeyboard && !keyboardOpen()) dismissCard(card);
      else if (!isWithinQuestionCardSurface(card, document.activeElement))
        clearSession();
    });
  }

  function finishPress(): void {
    window.clearTimeout(fallback);
    pressing = false;
    checkFocus();
  }

  function onKeyboardChange(): void {
    if (keyboardOpen()) {
      sawKeyboard = true;
    } else if (sawKeyboard && !pressing) {
      // Dismissing the keyboard can leave the editor focused. Blur it so
      // the next tap can enter the same card again.
      dismissCard(card);
    }
  }

  document.addEventListener(
    "focusout",
    (event) => {
      if (pressing) return;
      if (event.relatedTarget === null) {
        // Wait for the static answer to hand focus to its live editor.
        checkFocus();
      } else if (!isWithinQuestionCardSurface(card, event.relatedTarget)) {
        clearSession();
      }
    },
    capture,
  );
  document.addEventListener(
    "pointerdown",
    () => {
      window.clearTimeout(fallback);
      pressing = true;
    },
    capture,
  );
  document.addEventListener("pointercancel", finishPress, capture);
  document.addEventListener(
    "pointerup",
    () => {
      // Disabled buttons and long presses may never dispatch a click.
      if (pressing) fallback = window.setTimeout(finishPress, 200);
    },
    capture,
  );
  document.addEventListener(
    "click",
    (event) => {
      finishPress();
      if (!isWithinQuestionCardSurface(card, event.target)) {
        window.cancelAnimationFrame(frame);
        frame = window.requestAnimationFrame(() => dismissCard(card));
      }
    },
    capture,
  );

  const native = subscribeNativeKeyboardState(onKeyboardChange);
  const viewport = subscribeToViewportChanges(onKeyboardChange);
  return () => {
    controller.abort();
    native();
    viewport();
    window.clearTimeout(fallback);
    window.cancelAnimationFrame(frame);
  };
}

function editingScope(
  card: HTMLElement,
  tile: HTMLElement | null,
): HTMLElement | null {
  // An opening chat portals its interview and message box beside the tile.
  return (
    tile ??
    card.closest<HTMLElement>(HOSTED_TILE_RECORD_SELECTOR) ??
    card.closest<HTMLElement>("[data-chat-transcript], [data-chat-pane]") ??
    card.parentElement
  );
}

function focusAnswer(target: EventTarget | null): void {
  if (!(target instanceof Element)) return;
  const kind = target.closest<HTMLElement>("[data-question-answer-input]")
    ?.dataset.questionAnswerInput;
  if (kind !== "transcript" && kind !== "interview") return;
  const cardElement = target.closest<HTMLElement>(
    kind === "transcript"
      ? "[data-request-card]:not([data-settled])"
      : '[data-testid="interview-card"]',
  );
  if (cardElement === null || cardElement === activeSession?.cardElement)
    return;
  const tile = cardElement.closest<HTMLElement>('[data-testid="chat-tile"]');
  const scopeElement = editingScope(cardElement, tile);
  if (scopeElement === null) return;
  clearSession();
  activeSession = {
    kind,
    cardElement,
    scopeElement,
    chatId: tile?.dataset.nodeId ?? null,
    tileInstanceId: resolveHostedTileOwnership(cardElement)?.instanceId ?? null,
  };
  scopeElement.dataset.mobileQuestionEditing = kind;
  cardElement.dataset.mobileQuestionEditingCard = "";
  detachSession = watchCard(cardElement);
  for (const listener of listeners) listener();
}

function handleFocus(event: FocusEvent): void {
  focusAnswer(event.target);
}

function subscribeMobileQuestionEditing(onChange: () => void): () => void {
  if (listeners.size === 0) {
    document.addEventListener("focusin", handleFocus, true);
    focusAnswer(document.activeElement);
  }
  listeners.add(onChange);
  return () => {
    listeners.delete(onChange);
    if (listeners.size === 0) {
      document.removeEventListener("focusin", handleFocus, true);
      clearSession();
    }
  };
}

function subscribeToNothing(): () => void {
  return () => undefined;
}

function readSession(): MobileQuestionEditingSession | null {
  return activeSession;
}

function readNull(): null {
  return null;
}

export function hasMobileQuestionEditingCard(card: Element | null): boolean {
  return activeSession?.cardElement === card;
}

/** Ends the active mobile question-editing session if this tile owns it. */
export function endMobileQuestionEditingForTile(
  tileInstanceId: string,
  chatId: string | null,
): void {
  if (activeSession === null) return;
  if (matchesTileSession(activeSession, tileInstanceId, chatId, null)) {
    clearSession();
  }
}

function matchesTileSession(
  session: MobileQuestionEditingSession,
  tileInstanceId: string | null,
  chatId: string | null,
  tileElement: Element | null,
): boolean {
  if (tileElement !== null && tileElement.contains(session.cardElement)) {
    return true;
  }
  if (session.tileInstanceId !== null && tileInstanceId !== null) {
    return session.tileInstanceId === tileInstanceId;
  }
  if (session.tileInstanceId === null && chatId !== null) {
    return session.chatId === chatId;
  }
  return false;
}

/** Active transcript question-editing session for this chat transcript, if any. */
export function useMobileTranscriptQuestionEditing(
  tileInstanceId: string,
  chatId: string,
): MobileQuestionEditingSession | null {
  const session = useMobileQuestionEditing();
  if (session === null || session.kind !== "transcript") return null;
  if (session.tileInstanceId !== null) {
    return session.tileInstanceId === tileInstanceId ? session : null;
  }
  if (session.chatId !== null) {
    return session.chatId === chatId ? session : null;
  }
  return session;
}

/** Current mobile question-editing session, or `null` on desktop / at rest. */
function useMobileQuestionEditing(): MobileQuestionEditingSession | null {
  const isMobile = useIsMobileViewport();
  return React.useSyncExternalStore(
    isMobile ? subscribeMobileQuestionEditing : subscribeToNothing,
    isMobile ? readSession : readNull,
    readNull,
  );
}

/** Whether any mobile question answer is currently being edited. */
export function useMobileQuestionEditingActive(): boolean {
  return useMobileQuestionEditing() !== null;
}

/** Whether the tile identified by `tileInstanceId` / `chatId` owns the active session. */
export function useMobileQuestionEditingForTile(
  tileInstanceId: string | null,
  chatId: string | null,
  tileElement: Element | null,
): MobileQuestionEditingSession | null {
  const session = useMobileQuestionEditing();
  if (session === null) return null;
  return matchesTileSession(session, tileInstanceId, chatId, tileElement)
    ? session
    : null;
}

/**
 * Ends the mobile question-editing session when an open question card settles,
 * disables (sending/skipping), or unmounts.
 */
export function useMobileQuestionCardCleanup(
  ref: React.RefObject<HTMLElement | null>,
  activeEditable: boolean,
): void {
  React.useLayoutEffect(() => {
    if (!activeEditable) return;
    const element = ref.current;
    return () => {
      if (hasMobileQuestionEditingCard(element)) clearSession();
    };
  }, [ref, activeEditable]);
}

function revealQuestionCardInScroller(
  scroller: HTMLElement,
  card: HTMLElement,
): void {
  const bounds = scroller.getBoundingClientRect();
  const box = card.getBoundingClientRect();
  if (bounds.height <= 0 || box.height <= 0) return;

  const top = bounds.top + CARD_REVEAL_MARGIN_PX;
  const bottom = bounds.bottom - CARD_REVEAL_MARGIN_PX;
  const available = bottom - top;
  let start = box.top;
  let end = box.bottom;
  // On tall cards prefer the answer and footer together, then the field alone.
  if (box.height > available && card.contains(document.activeElement)) {
    const field = document.activeElement?.getBoundingClientRect();
    if (field !== undefined) {
      start = field.top;
      if (end - start > available) end = field.bottom;
    }
  }
  const delta = end > bottom ? end - bottom : Math.min(start - top, 0);
  if (Math.abs(delta) <= 1) return;
  const maxScrollTop = Math.max(
    0,
    scroller.scrollHeight - scroller.clientHeight,
  );
  const nextTop = Math.max(
    0,
    Math.min(maxScrollTop, scroller.scrollTop + delta),
  );
  if (Math.abs(nextTop - scroller.scrollTop) <= 1) return;
  revealChatTimelineAnswer(scroller, nextTop);
}

/**
 * Keeps an active mobile transcript question card (answer field + Send button)
 * visible above the keyboard as headers/composer hide and the keyboard resizes,
 * without fighting manual scrolling on long cards, and restores the reader's
 * free-scroll position when they dismiss or leave the card.
 */
export function useMobileTranscriptQuestionView(args: {
  readonly session: MobileQuestionEditingSession | null;
  readonly getScroller: () => HTMLElement | null;
  readonly isFollowingEndRef: React.RefObject<boolean>;
  readonly readerPositionGenerationRef: React.RefObject<number>;
}): void {
  const {
    session,
    getScroller,
    isFollowingEndRef,
    readerPositionGenerationRef,
  } = args;
  const card = session?.kind === "transcript" ? session.cardElement : null;

  React.useLayoutEffect(() => {
    if (card === null) return undefined;
    const scroller = getScroller();
    if (scroller === null || !scroller.contains(card)) return undefined;

    // Older history may load above the card while the keyboard is up.
    // Preserve the position of the same card in the reader's view.
    const cardOffset = (): number =>
      card.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    const savedOffset = cardOffset();
    const wasFollowingEnd = isFollowingEndRef.current;
    const initialGeneration = readerPositionGenerationRef.current;
    let focusGeneration = initialGeneration;
    const readerMoved = (since: number): boolean =>
      readerPositionGenerationRef.current !== since;
    let revealFrame: number | null = null;

    const scheduleReveal = (): void => {
      if (readerMoved(focusGeneration)) return;
      if (revealFrame !== null) window.cancelAnimationFrame(revealFrame);
      revealFrame = window.requestAnimationFrame(() => {
        revealFrame = null;
        if (readerMoved(focusGeneration) || !card.isConnected) return;
        revealQuestionCardInScroller(scroller, card);
      });
    };

    const handleCardFocusIn = (): void => {
      focusGeneration = readerPositionGenerationRef.current;
      scheduleReveal();
    };

    card.addEventListener("focusin", handleCardFocusIn, true);

    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => {
            scheduleReveal();
          });
    observer?.observe(scroller);
    observer?.observe(card);

    // Loading history can move the card without resizing it or the viewport.
    // Bring it back unless the reader deliberately scrolled away.
    const visibility =
      typeof IntersectionObserver === "undefined"
        ? null
        : new IntersectionObserver(
            ([entry]) => {
              if (
                !hasMobileQuestionEditingCard(card) ||
                entry.intersectionRatio === 1
              )
                return;
              if (!readerMoved(focusGeneration)) {
                revealQuestionCardInScroller(scroller, card);
              } else if (!entry.isIntersecting) {
                dismissCard(card);
              }
            },
            { root: scroller, threshold: [0, 1] },
          );
    visibility?.observe(card);

    // Reveal once now and once on the next frame after header/dock resize settles.
    revealQuestionCardInScroller(scroller, card);
    scheduleReveal();

    return () => {
      if (revealFrame !== null) window.cancelAnimationFrame(revealFrame);
      card.removeEventListener("focusin", handleCardFocusIn, true);
      observer?.disconnect();
      visibility?.disconnect();

      if (
        !wasFollowingEnd &&
        !readerMoved(initialGeneration) &&
        !card.hasAttribute("data-settled")
      ) {
        window.requestAnimationFrame(() => {
          const currentScroller = getScroller();
          if (
            activeSession !== null ||
            readerMoved(initialGeneration) ||
            currentScroller !== scroller ||
            !scroller.contains(card) ||
            !scroller.isConnected
          )
            return;
          const maxScrollTop = Math.max(
            0,
            currentScroller.scrollHeight - currentScroller.clientHeight,
          );
          const targetTop = Math.max(
            0,
            Math.min(
              maxScrollTop,
              scroller.scrollTop + cardOffset() - savedOffset,
            ),
          );
          if (Math.abs(currentScroller.scrollTop - targetTop) <= 1) return;
          moveChatTimelineScroller(currentScroller, targetTop, () => {
            currentScroller.scrollTop = targetTop;
          });
        });
      }
    };
  }, [card, getScroller, isFollowingEndRef, readerPositionGenerationRef]);
}
