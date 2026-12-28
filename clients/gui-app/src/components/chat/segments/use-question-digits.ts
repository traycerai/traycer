import { useEffect, useRef } from "react";
import { conversationFoot } from "@/components/chat/use-request-place";
import { useTabBodySelected } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import {
  usePaneFocused,
  usePaneFocusProbe,
} from "@/components/epic-tabs/pane-visibility-context";
import { isEditableEventTarget } from "@/lib/keybindings/editable-target";

const CHAT = "[data-chat-keyboard-scroll-scope]";
const PAGE = "[data-open-question]";
const CURRENT_PAGE = `[data-current-request] ${PAGE}`;
const OVERLAY =
  'dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

// A click on a message focuses its bubble, and some cards and lines take focus
// the same way. They are boxes around text, with no use for a digit.
const TEXT_BOX =
  ':is(div, section, article, h2)[tabindex="-1"]:is(:not([role]), [role="group"])';

// The "needs you" chip and the arrows beside it. An open list covers the
// conversation, so a digit there is for no question.
const REQUEST_CONTROLS = '[data-dock-focus-key="requests"]';
const OPEN_LIST = "[data-dock-list-open]";

/** Read the current bounds at keydown. A scroll may have just moved a mounted
 * card off the transcript before an intersection observer can report it. */
function onScreen(node: Element, whole: boolean): boolean {
  if (node.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
  const bounds = node.getBoundingClientRect();
  let left = Math.max(0, bounds.left);
  let top = Math.max(0, bounds.top);
  let right = Math.min(window.innerWidth, bounds.right);
  let bottom = Math.min(window.innerHeight, bounds.bottom);
  for (let parent = node.parentElement; parent; parent = parent.parentElement) {
    if (left >= right || top >= bottom) return false;
    const style = getComputedStyle(parent);
    if (style.visibility === "hidden") return false;
    if (style.overflowX === "visible" && style.overflowY === "visible")
      continue;
    const box = parent.getBoundingClientRect();
    if (style.overflowX !== "visible") {
      left = Math.max(left, box.left);
      right = Math.min(right, box.right);
    }
    if (style.overflowY !== "visible") {
      top = Math.max(top, box.top);
      bottom = Math.min(bottom, box.bottom);
    }
  }
  if (whole && (right - left < bounds.width || bottom - top < bounds.height))
    return false;
  return right > left && bottom > top;
}

/** Whether the reader sees `node` of a question: it is on the screen, above the
 * dock and the message box. */
function inSight(node: Element, whole: boolean): boolean {
  if (!onScreen(node, whole)) return false;
  const pane = node.closest("[data-chat-pane]");
  if (pane === null) return true;
  const { top, bottom } = node.getBoundingClientRect();
  return (whole ? bottom : top) <= conversationFoot(pane);
}

// An edge of the card can be in view while every choice is still hidden.
// Select one page first, then require the numbered row itself to be visible.
// The request the person went to comes before a later one: it is the marked one.
function numberedPage(chat: Element): Element | undefined {
  const current = chat.querySelector(CURRENT_PAGE);
  if (current !== null && inSight(current, false)) return current;
  let latest: Element | undefined;
  let time = -Infinity;
  for (const page of chat.querySelectorAll<HTMLElement>(PAGE)) {
    const asked = Number(page.dataset.openQuestion);
    if (asked < time || !inSight(page, false)) continue;
    latest = page;
    time = asked;
  }
  return latest;
}

function mayAnswer(
  page: Element,
  card: Element,
  event: KeyboardEvent,
): boolean {
  const active = document.activeElement;
  if (!ownsFocus(event.composedPath()[0], card) || !ownsFocus(active, card))
    return false;
  const chat = card.closest(CHAT);
  if (chat?.getAttribute("data-active") !== "true") return false;
  if (
    Array.from(document.querySelectorAll(OVERLAY)).some((overlay) =>
      onScreen(overlay, false),
    )
  )
    return false;
  // From the chip or an arrow a digit is for the question they stand at, never
  // for another one in view.
  if (active?.closest(REQUEST_CONTROLS))
    return chat.querySelector(CURRENT_PAGE) === page;
  // Clicking a question's text focuses its bubble. Keep the digit there
  // even if the reader has since scrolled that question out of view.
  const scope =
    active && chat.contains(active) && active.querySelector(PAGE)
      ? active
      : chat;
  return card.contains(active) || numberedPage(scope) === page;
}

function bareDigit(event: KeyboardEvent): boolean {
  return (
    !event.defaultPrevented &&
    !event.repeat &&
    !event.isComposing &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey &&
    /^[1-9]$/.test(event.key)
  );
}

function ownsFocus(node: EventTarget | null, card: Element): boolean {
  if (!(node instanceof Element)) return true;
  if (
    isEditableEventTarget(node) ||
    node.closest(
      '[contenteditable], [role="textbox"], select, .xterm, [data-testid="interview-card"]',
    )
  )
    return false;
  if (card.contains(node) || node.contains(card)) return true;
  const chat = card.closest(CHAT);
  if (chat?.contains(node) !== true) return false;
  return (
    node.matches(TEXT_BOX) ||
    (node.closest(REQUEST_CONTROLS) !== null &&
      chat.querySelector(OPEN_LIST) === null)
  );
}

/** Only an explicit choice (including Other) may move focus. A digit activates
 * the same button as the pointer, with the same disabled and sending gates. */
export function useQuestionDigits(open: boolean) {
  const pageRef = useRef<HTMLDivElement>(null);
  const focused = usePaneFocused();
  const selected = useTabBodySelected();
  const paneFocusedNow = usePaneFocusProbe();
  useEffect(() => {
    if (!open || !selected) return;
    function keyDown(event: KeyboardEvent) {
      if (!bareDigit(event)) return;
      const page = pageRef.current;
      const card = page?.closest("[data-request-card]");
      if (!page || !card) return;
      if (!focused || !paneFocusedNow() || !mayAnswer(page, card, event))
        return;
      const button = page.querySelector<HTMLButtonElement>(
        `button[aria-keyshortcuts="${event.key}"]`,
      );
      // A tall row can show only a border or blank padding. The shortcut
      // belongs to its visible number, not the row's hit area.
      const hint = page.querySelector(`[data-question-number="${event.key}"]`);
      if (!button || button.disabled || !hint || !inSight(hint, true)) return;
      event.preventDefault();
      button.click();
    }
    window.addEventListener("keydown", keyDown);
    return () => window.removeEventListener("keydown", keyDown);
  }, [open, focused, selected, paneFocusedNow]);
  return pageRef;
}
