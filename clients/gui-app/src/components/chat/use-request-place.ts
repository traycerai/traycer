import {
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  type RefObject,
} from "react";
import { useChatAttachmentScope } from "@/components/chat/chat-attachment-scope-context";
import { queryMountedChatBlock } from "@/components/chat/chat-find-highlighter";
import {
  currentPlace,
  firstOpen,
  leaveRequests,
  OpenRequestsShownContext,
  placeIndex,
  stayAfterAnswer,
  updatePlace,
  useOpenRequestPlace,
  useRequestsSheetOpen,
  type OpenRequestPlace,
  type OpenRequestsShownSlot,
} from "@/components/chat/open-requests-shown";
import {
  entryBlockId,
  type OpenRequestEntry,
} from "@/components/chat/open-requests-text";
import { useRequestJump } from "@/components/chat/use-open-chat-requests";
import { HOSTED_TILE_RECORD_SELECTOR } from "@/components/epic-canvas/surface-host/hosted-tile-dom";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { isEditableEventTarget } from "@/lib/keybindings/editable-target";
import { useExistingChatSessionHandle } from "@/lib/registries/chat-session-registry";
import {
  chatDockKey,
  useChatDockOpenStore,
} from "@/stores/chats/chat-dock-open-store";
import {
  existingApprovalActionId,
  existingRequestActionId,
  type ChatSessionState,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import type { TakeBackJump } from "@/stores/chats/chat-transcript-jump-store";

/** How long the answered card stays before the chat goes on to the next. */
const ANSWER_SHOWN_MS = 1_200;

/** How long after a scroll its rows are measured and the card stands still. */
const SCROLL_RESTS_MS = 200;

/** How long focus waits for a card far up the transcript to be drawn. */
const CARD_DRAWN_WAIT_MS = 2_000;

/**
 * Takes the chat to an open request, which becomes the current one. Our own is
 * scrolled to in the transcript; a child's card opens above the message box
 * (`ChildRequestSlot`), since it has no place here, and leaves no jump to take
 * back.
 */
function useGoToRequest(): (
  entries: ReadonlyArray<OpenRequestEntry>,
  at: number,
) => TakeBackJump | null {
  const slot = useContext(OpenRequestsShownContext);
  const jumpToBlock = useRequestJump();
  return (entries, at) => {
    if (slot === null) return null;
    const entry = entries[at];
    const { place } = slot.store.getState();
    const stopJump =
      entry.child === null ? jumpToBlock(entry.request.blockId) : null;
    // A child's card replaces no jump: one still on its way to the request
    // before it would scroll the conversation after the person had gone on.
    if (stopJump === null) place?.stopJump?.();
    slot.store.setState({
      place: {
        entry,
        among: entries,
        at,
        landing: place === null ? 1 : place.landing + 1,
        phase: "open",
        answer: null,
        scrolled: false,
        takeBack: null,
        stopJump,
      },
    });
    return stopJump;
  };
}

/**
 * Takes the person to the open request they picked. Any list open closes, so
 * nothing covers what they land on.
 */
export function useLandOnRequest(): (
  entries: ReadonlyArray<OpenRequestEntry>,
  at: number,
) => void {
  const slot = useContext(OpenRequestsShownContext);
  const goTo = useGoToRequest();
  return (entries, at) => {
    if (slot === null) return;
    slot.store.setState({ sheetOpen: false });
    useChatDockOpenStore
      .getState()
      .closeList(chatDockKey(slot.epicId, slot.chatId));
    goTo(entries, at);
  };
}

/** Whether a list stands over the conversation: one of the dock's, or the
 *  phone's sheet of open requests. */
function isListOpen(slot: OpenRequestsShownSlot): boolean {
  return (
    slot.store.getState().sheetOpen ||
    useChatDockOpenStore
      .getState()
      .openByChat.has(chatDockKey(slot.epicId, slot.chatId))
  );
}

/**
 * Puts the keyboard's focus on the current request's card in the chat's
 * `pane`, once it is there: a request far up may still be on its way in. It
 * gives up when the person has put focus elsewhere, opened a list, or gone on
 * to or away from a request by then.
 */
export function focusCurrentCard(
  slot: OpenRequestsShownSlot,
  pane: HTMLElement,
): void {
  const placeNow = (): OpenRequestPlace | null =>
    currentPlace(slot.store.getState().place);
  const landing = placeNow()?.landing;
  const focused = document.activeElement;
  const giveUpAt = performance.now() + CARD_DRAWN_WAIT_MS;
  const focus = (): void => {
    const place = placeNow();
    if (place === null || place.landing !== landing) return;
    if (document.activeElement !== focused || isListOpen(slot)) return;
    const card = queryMountedChatBlock(
      pane,
      entryBlockId(place.entry),
    )?.querySelector<HTMLElement>("[data-request-card]");
    if (card) {
      card.tabIndex = -1;
      card.focus({ preventScroll: true });
    } else if (performance.now() < giveUpAt) {
      requestAnimationFrame(focus);
    }
  };
  focus();
}

function paneOf(mark: HTMLElement | null): HTMLElement | null {
  return mark === null ? null : mark.closest<HTMLElement>("[data-chat-pane]");
}

const LOWER_SURFACES = "[data-chat-lower-surfaces-overlay]";

/**
 * Where the conversation in `pane` ends on the screen: the top of the dock and
 * the message box, which stand over its foot. The first chat of a new task
 * keeps those beside its pane, in the same tile.
 */
export function conversationFoot(pane: Element): number {
  const tile = pane.closest(HOSTED_TILE_RECORD_SELECTOR) ?? pane;
  return (
    tile.querySelector(LOWER_SURFACES)?.getBoundingClientRect().top ??
    pane.getBoundingClientRect().bottom
  );
}

/** The most of a card that can show while it still counts as out of view: its
 *  edge, with no line or button on it whole. */
const CARD_EDGE_PX = 40;

/** Whether a request's card shows between the pane's top and what stands over
 *  the conversation's foot. */
function isRequestInView(pane: HTMLElement, entry: OpenRequestEntry): boolean {
  const box = queryMountedChatBlock(
    pane,
    entryBlockId(entry),
  )?.getBoundingClientRect();
  if (box === undefined) return false;
  const { top } = pane.getBoundingClientRect();
  return (
    Math.min(box.bottom, conversationFoot(pane)) - Math.max(box.top, top) >
    CARD_EDGE_PX
  );
}

/**
 * Whether the person may be typing: focus is in a text field, or in a page of
 * its own (an artifact, a browser), whose fields this window cannot see.
 */
function isPersonTyping(): boolean {
  let focused = document.activeElement;
  while (focused?.shadowRoot?.activeElement) {
    focused = focused.shadowRoot.activeElement;
  }
  return (
    isEditableEventTarget(focused) ||
    focused?.tagName === "IFRAME" ||
    focused?.tagName === "WEBVIEW"
  );
}

/** The person's own answer to `entry`, in flight or taken by the host, or
 *  `null`. */
function ownAnswerId(
  state: Pick<ChatSessionState, "pendingActions" | "acceptedActions">,
  entry: OpenRequestEntry,
): string | null {
  return entry.request === null
    ? existingApprovalActionId(state, entry.child.card.approvalId)
    : existingRequestActionId(state, entry.id);
}

/**
 * The request the chat goes on to by itself as an answer's moment ends, or -1
 * to stay. Nothing else decides it, and it is asked only then: the host took
 * this window's own answer, the person has done nothing else since they sent
 * it, no list is open, no field has focus, and a request that followed the
 * answered one is open.
 */
function nextByItself(
  slot: OpenRequestsShownSlot,
  session: ChatSessionStoreHandle | null,
  entries: ReadonlyArray<OpenRequestEntry>,
): number {
  const { place } = slot.store.getState();
  if (session === null || place === null) return -1;
  const { answer } = place;
  if (answer === null || answer.stay) return -1;
  // One still in flight may lose to somebody else's.
  const { acceptedActions } = session.store.getState();
  if (
    ownAnswerId({ pendingActions: {}, acceptedActions }, place.entry) === null
  )
    return -1;
  if (isListOpen(slot) || isPersonTyping()) return -1;
  return firstOpen(entries, answer.next);
}

/**
 * Keeps the place in the open requests while the person goes through them.
 *
 * Answering the current one here takes the chat on to the next by itself,
 * after a moment that shows the answer landed (`goOn`). After the last one
 * nothing is current.
 *
 * Nor is anything once the person scrolls the current one out of view, or on
 * a phone taps in the chat beside it. Escape on the arrows, the way to the
 * newest message and a sent message end it too, where they are pressed.
 *
 * `mark` is any element this draws in the chat's pane.
 */
export function useRequestPlaceUpkeep(
  entries: ReadonlyArray<OpenRequestEntry>,
  mark: RefObject<HTMLElement | null>,
): void {
  const slot = useContext(OpenRequestsShownContext);
  const place = useOpenRequestPlace();
  const phone = useIsMobileViewport();
  const goTo = useGoToRequest();
  const session = usePlaceSession(place);
  const sheetOpen = useRequestsSheetOpen();
  const dockListOpen = useChatDockOpenStore(
    (state) =>
      slot !== null &&
      state.openByChat.has(chatDockKey(slot.epicId, slot.chatId)),
  );
  const listOpen = sheetOpen || dockListOpen;
  const count = entries.length;
  const entry = place === null ? null : place.entry;
  const phase = place === null ? null : place.phase;
  const current = currentPlace(place) !== null;
  const scrolled = place !== null && place.scrolled;

  /** Nothing is current any more: a settled one still tells the next step
   *  where to go on from, unless it was the last. */
  const end = (): void => {
    if (slot === null || place === null) return;
    (place.takeBack ?? place.stopJump)?.();
    const after = place.among.slice(place.at + 1);
    if (placeIndex(entries, place) !== -1 || firstOpen(entries, after) === -1) {
      leaveRequests(slot);
    } else {
      updatePlace(slot, () => ({ phase: "past", answer: null }));
    }
  };

  // Layout, not passive: the line never shows a place that is out of date.
  const lastCount = useRef(count);
  const follow = useEffectEvent((opened: boolean): void => {
    if (slot === null || place === null) return;
    const at = placeIndex(entries, place);
    if (at !== -1) {
      if (place.among !== entries || place.phase !== "open") {
        updatePlace(slot, () => ({
          entry: entries[at],
          among: entries,
          at,
          phase: "open",
        }));
      }
    } else if (place.phase === "open") {
      if (place.answer === null) end();
      else updatePlace(slot, () => ({ phase: "answered" }));
    } else if (place.phase === "past" && (opened || count === 0)) {
      // One that opens later is not what followed the settled one.
      leaveRequests(slot);
    }
  });
  useLayoutEffect(() => {
    const opened = count > lastCount.current;
    lastCount.current = count;
    follow(opened);
  }, [place, entries, count]);

  // The answer counts from the moment it is sent, not from when it settles.
  useLayoutEffect(() => {
    if (slot === null || session === null || entry === null) return undefined;
    return session.store.subscribe((state, before) => {
      const sent = ownAnswerId(state, entry) !== null;
      if (sent === (ownAnswerId(before, entry) !== null)) return;
      // A scroll before it no longer decides anything: the answered card
      // folds up, which can carry it out of view.
      updatePlace(slot, ({ among, at }) =>
        sent
          ? {
              answer: { next: among.slice(at + 1), stay: false },
              scrolled: false,
            }
          : { answer: null },
      );
    });
  }, [slot, session, entry]);

  // Whether the keyboard gave the person's last input.
  const byKeyboard = useRef(false);
  const goOn = useEffectEvent((): void => {
    if (slot === null || place === null) return;
    const next = nextByItself(slot, session, entries);
    if (next === -1) {
      end();
      return;
    }
    const from = {
      ...place,
      phase: "past" as const,
      answer: null,
      takeBack: null,
    };
    const pane = paneOf(mark.current);
    const takeBackJump = goTo(entries, next);
    if (takeBackJump !== null) {
      const takeBack = (): void => {
        takeBackJump();
        const there = pane !== null && isRequestInView(pane, entries[next]);
        updatePlace(slot, ({ landing }) =>
          there ? { takeBack: null } : { ...from, landing },
        );
      };
      updatePlace(slot, () => ({ takeBack }));
    }
    // The answered card took its pressed button with it, and focus.
    const lost = document.activeElement === document.body;
    if (byKeyboard.current && lost && pane !== null)
      focusCurrentCard(slot, pane);
  });
  useEffect(() => {
    if (phase !== "answered") return undefined;
    const timer = window.setTimeout(() => goOn(), ANSWER_SHOWN_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [phase]);
  // The moment is over where the requests are no longer shown, as over a
  // subagent's conversation: nothing would take the answered card away there.
  useLayoutEffect(
    () => () => {
      if (slot?.store.getState().place?.phase === "answered")
        leaveRequests(slot);
    },
    [slot],
  );

  // Whatever the person does after they sent their answer keeps the chat
  // here, wherever in the window they do it, and so does leaving the window.
  useLayoutEffect(() => {
    if (slot !== null && listOpen) stayAfterAnswer(slot);
  }, [slot, listOpen]);
  useLayoutEffect(() => {
    if (slot === null || !current) return undefined;
    const onInput = (event: Event): void => {
      // The key that sent the answer may still be down.
      if (event instanceof KeyboardEvent && event.repeat) return;
      byKeyboard.current = event.type === "keydown";
      stayAfterAnswer(slot);
    };
    const onLeave = (): void => stayAfterAnswer(slot);
    const inputs = ["wheel", "pointerdown", "keydown"];
    const listening = { capture: true, passive: true };
    for (const type of inputs)
      window.addEventListener(type, onInput, listening);
    // Not captured: a field's own blur must not count as the window's.
    window.addEventListener("blur", onLeave);
    document.addEventListener("visibilitychange", onLeave);
    return () => {
      for (const type of inputs)
        window.removeEventListener(type, onInput, listening);
      window.removeEventListener("blur", onLeave);
      document.removeEventListener("visibilitychange", onLeave);
    };
  }, [slot, current]);

  const leaveOutOfView = useEffectEvent((pane: HTMLElement): void => {
    // A child's card is not in the conversation, so no scroll moves it.
    if (place === null || place.entry.child !== null) return;
    if (!isRequestInView(pane, place.entry)) end();
  });
  useEffect(() => {
    const pane = paneOf(mark.current);
    if (pane === null || !current || !scrolled) return undefined;
    let rest: number | undefined;
    const onScroll = (): void => {
      leaveOutOfView(pane);
      // Rows that come in are measured after the scroll, which moves the card
      // once more without another one.
      window.clearTimeout(rest);
      rest = window.setTimeout(() => leaveOutOfView(pane), SCROLL_RESTS_MS);
    };
    onScroll();
    const listening = { capture: true, passive: true };
    pane.addEventListener("scroll", onScroll, listening);
    return () => {
      window.clearTimeout(rest);
      pane.removeEventListener("scroll", onScroll, listening);
    };
  }, [mark, current, scrolled]);

  const tapped = useEffectEvent((pane: HTMLElement, on: Element): void => {
    // A tap beside an open list is that list's, which it closes.
    if (!phone || listOpen || place === null) return;
    if (on.closest(LOWER_SURFACES) !== null) return;
    const card = queryMountedChatBlock(pane, entryBlockId(place.entry));
    if (card?.contains(on) !== true) end();
  });
  useEffect(() => {
    const pane = paneOf(mark.current);
    if (pane === null || !current) return undefined;
    const onClick = (event: MouseEvent): void => {
      if (event.target instanceof Element) tapped(pane, event.target);
    };
    pane.addEventListener("click", onClick);
    return () => {
      pane.removeEventListener("click", onClick);
    };
  }, [mark, current]);
}

/** The session the request at `place` is answered in, a child's its own. */
function usePlaceSession(
  place: OpenRequestPlace | null,
): ChatSessionStoreHandle | null {
  const scope = useChatAttachmentScope();
  const child = place === null ? null : place.entry.child;
  return useExistingChatSessionHandle(
    scope?.epicId ?? "",
    (child === null ? scope?.chatId : child.chat.id) ?? "",
    (child === null ? scope?.hostId : child.chat.hostId) ?? null,
  );
}
