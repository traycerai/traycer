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
  leaveRequests,
  OpenRequestsShownContext,
  placeIndex,
  stayAfterAnswer,
  useOpenRequestPlace,
  type OpenRequestPlace,
} from "@/components/chat/open-requests-shown";
import type { OpenRequestEntry } from "@/components/chat/open-requests-text";
import { useRequestJump } from "@/components/chat/use-open-chat-requests";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { isEditableEventTarget } from "@/lib/keybindings/editable-target";
import { useExistingChatSessionHandle } from "@/lib/registries/chat-session-registry";
import {
  chatDockKey,
  useChatDockOpenStore,
} from "@/stores/chats/chat-dock-open-store";
import { existingRequestActionId } from "@/stores/chats/chat-session-store";

/** How long the answered card stays before the chat goes on to the next. */
const ANSWER_SHOWN_MS = 1_200;

/** How long after a scroll its rows are measured and the card stands still. */
const SCROLL_RESTS_MS = 200;

/** How long focus waits for a card far up the transcript to be drawn. */
const CARD_DRAWN_WAIT_MS = 2_000;

/**
 * Takes the person to an open request: any list open above the message box
 * closes, so nothing covers what they land on, and the request becomes the
 * current one. Our own is scrolled to in the transcript; a child's card opens
 * above the message box (`ChildRequestSlot`), since it has no place here.
 */
export function useLandOnRequest(): (
  entries: ReadonlyArray<OpenRequestEntry>,
  at: number,
) => void {
  const slot = useContext(OpenRequestsShownContext);
  const jumpToBlock = useRequestJump();
  return (entries, at) => {
    if (slot === null) return;
    const entry = entries[at];
    slot.store.setState((state) => ({
      place: {
        entry,
        at,
        of: entries.length,
        landing: state.place === null ? 1 : state.place.landing + 1,
        phase: "open",
      },
    }));
    useChatDockOpenStore
      .getState()
      .closeList(chatDockKey(slot.epicId, slot.chatId));
    if (entry.child === null) jumpToBlock(entry.request.blockId);
  };
}

/**
 * Puts the keyboard's focus on a request's card in the chat's `pane`, once it
 * is there: a request far up may still be on its way in.
 */
export function focusRequestCard(
  pane: HTMLElement,
  entry: OpenRequestEntry,
): void {
  const giveUpAt = performance.now() + CARD_DRAWN_WAIT_MS;
  const focus = (): void => {
    const card = queryMountedChatBlock(
      pane,
      entry.request.blockId,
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

/** The most of a card that can show while it still counts as out of view:
 *  its edge and padding, with nothing on them to read or press. */
const CARD_EDGE_PX = 24;

/** Whether a request's card shows between the pane's top and what stands over
 *  the conversation's foot. */
function isRequestInView(pane: HTMLElement, entry: OpenRequestEntry): boolean {
  const box = queryMountedChatBlock(
    pane,
    entry.request.blockId,
  )?.getBoundingClientRect();
  if (box === undefined) return false;
  const view = pane.getBoundingClientRect();
  const foot =
    pane.querySelector(LOWER_SURFACES)?.getBoundingClientRect().top ??
    view.bottom;
  return (
    Math.min(box.bottom, foot) - Math.max(box.top, view.top) > CARD_EDGE_PX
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

/**
 * Keeps the place in the open requests while the person goes through them.
 *
 * Answering the current one here takes the chat on to the next by itself,
 * after a moment that shows the answer landed. It stays where it is when
 * somebody else settled the request, and when the person has turned to
 * something else in that moment: a list opened, a text field, the chat
 * scrolled. After the last one nothing is current.
 *
 * Nor is anything once the person scrolls the current one out of view, or on
 * a phone taps in the chat beside it. Escape on the arrows and a sent message
 * end it too, where they are pressed and sent.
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
  const land = useLandOnRequest();
  const answeredHere = useAnsweredHere(place);
  const listOpen = useChatDockOpenStore(
    (state) =>
      slot !== null &&
      state.openByChat.has(chatDockKey(slot.epicId, slot.chatId)),
  );
  const at = placeIndex(entries, place);
  const count = entries.length;
  const phase = place === null ? null : place.phase;
  const landing = place === null ? 0 : place.landing;
  const leave = (): void => leaveRequests(slot);
  const moveTo = (next: Partial<OpenRequestPlace>): void => {
    if (slot === null || place === null) return;
    slot.store.setState({ place: { ...place, ...next } });
  };

  // Layout, not passive: the line never shows a place that is out of date.
  const lastCount = useRef(count);
  const follow = useEffectEvent((opened: boolean): void => {
    if (place === null) return;
    if (at !== -1) {
      const entry = entries[at];
      const same =
        place.entry === entry && place.at === at && place.of === count;
      if (!same || place.phase !== "open") {
        moveTo({ entry, at, of: count, phase: "open" });
      }
      return;
    }
    if (place.phase === "open") {
      if (answeredHere()) moveTo({ phase: "answered" });
      else if (place.at >= count) leave();
      else moveTo({ phase: "past" });
      return;
    }
    // One that opens later is not what followed the settled one.
    if (place.phase === "past" && (opened || count === 0)) leave();
  });
  useLayoutEffect(() => {
    const opened = count > lastCount.current;
    lastCount.current = count;
    follow(opened);
  }, [place, entries, at, count]);

  // Whether the keyboard gave the last input in the pane.
  const byKeyboard = useRef(false);
  const goOn = useEffectEvent((): void => {
    if (place === null) return;
    if (place.at >= count) {
      leave();
      return;
    }
    if (isPersonTyping() || !answeredHere()) {
      moveTo({ phase: "past" });
      return;
    }
    const next = entries[place.at];
    land(entries, place.at);
    // The answered card took its pressed button with it, and focus.
    const pane = paneOf(mark.current);
    const lost = document.activeElement === document.body;
    if (byKeyboard.current && lost && pane !== null) {
      focusRequestCard(pane, next);
    }
  });
  useEffect(() => {
    if (phase !== "answered") return undefined;
    if (listOpen) {
      stayAfterAnswer(slot);
      return undefined;
    }
    const timer = window.setTimeout(() => goOn(), ANSWER_SHOWN_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [slot, phase, listOpen]);

  const scrolled = useEffectEvent((pane: HTMLElement): void => {
    if (place === null) return;
    if (place.phase === "answered") stayAfterAnswer(slot);
    // A child's card is not in the conversation, so no scroll moves it.
    else if (place.entry.child === null && !isRequestInView(pane, place.entry))
      leave();
  });
  const tapped = useEffectEvent((pane: HTMLElement, on: Element): void => {
    // A tap beside an open list is that list's, which it closes.
    if (!phone || listOpen || place === null) return;
    if (
      queryMountedChatBlock(pane, place.entry.request.blockId)?.contains(on) !==
      true
    )
      leave();
  });
  useEffect(() => {
    const pane = paneOf(mark.current);
    if (pane === null || phase === null || phase === "past") return undefined;
    // The chat also scrolls by itself, as an answer streams in: only a scroll
    // after the person's own input in the conversation is theirs.
    let acted = false;
    let rest: number | undefined;
    const conversationTarget = (event: Event): Element | null =>
      event.target instanceof Element &&
      event.target.closest(LOWER_SURFACES) === null
        ? event.target
        : null;
    const onInput = (event: Event): void => {
      byKeyboard.current = event.type === "keydown";
      if (conversationTarget(event) !== null) acted = true;
    };
    const onScroll = (): void => {
      if (!acted) return;
      scrolled(pane);
      // Rows that come in are measured after the scroll, which moves the card
      // once more without another one.
      window.clearTimeout(rest);
      rest = window.setTimeout(() => scrolled(pane), SCROLL_RESTS_MS);
    };
    const onClick = (event: MouseEvent): void => {
      const on = conversationTarget(event);
      if (on !== null) tapped(pane, on);
    };
    const inputs = ["wheel", "pointerdown", "keydown"];
    const listening = { capture: true, passive: true };
    for (const type of inputs) pane.addEventListener(type, onInput, listening);
    pane.addEventListener("scroll", onScroll, listening);
    pane.addEventListener("click", onClick);
    return () => {
      window.clearTimeout(rest);
      for (const type of inputs) {
        pane.removeEventListener(type, onInput, listening);
      }
      pane.removeEventListener("scroll", onScroll, listening);
      pane.removeEventListener("click", onClick);
    };
  }, [mark, phase, landing]);
}

/**
 * Reads whether this window sent the answer that settled the request at
 * `place`. One the computer turned down, as when somebody else was first, is
 * not among the session's answers.
 */
function useAnsweredHere(place: OpenRequestPlace | null): () => boolean {
  const scope = useChatAttachmentScope();
  const child = place === null ? null : place.entry.child;
  const session = useExistingChatSessionHandle(
    scope?.epicId ?? "",
    (child === null ? scope?.chatId : child.chat.id) ?? "",
    (child === null ? scope?.hostId : child.chat.hostId) ?? null,
  );
  return () =>
    place !== null &&
    session !== null &&
    existingRequestActionId(
      session.store.getState(),
      place.entry.request.id,
    ) !== null;
}
