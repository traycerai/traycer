import {
  useLayoutEffect,
  type HTMLAttributes,
  type RefObject,
  type SyntheticEvent,
} from "react";

/**
 * The controls that respond while the box takes text only: its editor, the
 * button that queues what the editor holds, Stop, a Send that says why it is off,
 * and the controls of an existing call.
 */
const RESPONDER_ATTRIBUTES = [
  "data-composer-editor",
  "data-queues-follow-up",
  "data-stop-turn",
  "data-send-off",
  "data-call-bar-control",
];
const RESPONDS = RESPONDER_ATTRIBUTES.map((name) => "[" + name + "]").join(
  ", ",
);

export type TextOnlyAllowListProps = Pick<
  HTMLAttributes<HTMLElement>,
  | "onPointerDownCapture"
  | "onMouseDownCapture"
  | "onTouchStartCapture"
  | "onClickCapture"
  | "onDoubleClickCapture"
  | "onAuxClickCapture"
  | "onContextMenuCapture"
  | "onDragStartCapture"
  | "onKeyDownCapture"
  | "onKeyUpCapture"
>;

/**
 * While `on`, nothing in the box (`box`, and the banners it draws above
 * itself in `banners`) responds but what `RESPONDS` names. Every other element
 * there is inert, one drawn later included, and a press, click or key aimed at
 * what holds those is stopped before anything there hears it: the returned
 * handlers go on `box`.
 */
export function useTextOnlyAllowList(
  on: boolean,
  box: RefObject<HTMLElement | null>,
  banners: HTMLElement | null,
): TextOnlyAllowListProps {
  useLayoutEffect(() => {
    if (!on) return;
    const roots = [box.current, banners].filter((root) => root !== null);
    return inertExcept(roots, RESPONDS, RESPONDER_ATTRIBUTES, false);
  }, [banners, box, on]);
  return on ? STOP_OUTSIDE_RESPONDERS : ALLOW_ALL;
}

/** The live dock is read-only while the task connects. Its local Stop alone
 * acts on the sender’s pending message, without requiring a session write. */
export function useStopOnlyDock(
  dock: HTMLElement | null,
  enabled: boolean,
): void {
  useLayoutEffect(() => {
    if (!enabled || !dock) return;
    const undo = inertExcept(
      [dock],
      "[data-stop-turn]",
      ["data-stop-turn"],
      true,
    );
    const refuseDrop = (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
    };
    const events = ["dragenter", "dragover", "dragleave", "drop"];
    for (const event of events) dock.addEventListener(event, refuseDrop, true);
    return () => {
      for (const event of events)
        dock.removeEventListener(event, refuseDrop, true);
      undo();
    };
  }, [dock, enabled]);
}

function inertExcept(
  roots: HTMLElement[],
  selector: string,
  attributes: string[],
  rootOwnedByReact: boolean,
): () => void {
  let inert = new Set<Element>();
  const apply = (): void => {
    const next = new Set<Element>();
    for (const root of roots) {
      if (rootOwnedByReact) {
        for (const child of root.children)
          collectInert(child, inert, next, selector);
      } else collectInert(root, inert, next, selector);
    }
    for (const element of inert)
      if (!next.has(element)) element.removeAttribute("inert");
    for (const element of next)
      if (!inert.has(element)) element.setAttribute("inert", "");
    inert = next;
  };
  apply();
  const observer = new MutationObserver((records) => {
    if (
      records.some(
        (record) =>
          record.type === "attributes" ||
          !insideResponder(record.target, selector),
      )
    )
      apply();
  });
  for (const root of roots)
    observer.observe(root, {
      childList: true,
      subtree: true,
      attributeFilter: attributes,
    });
  return () => {
    observer.disconnect();
    for (const element of inert) element.removeAttribute("inert");
  };
}

/**
 * Adds to `into` the elements under `element` that hold nothing that
 * responds, at the highest level each is found. One made inert by its own
 * owner is left to that owner.
 */
function collectInert(
  element: Element,
  ours: ReadonlySet<Element>,
  into: Set<Element>,
  selector: string,
): void {
  if (element.matches(selector)) return;
  if (element.querySelector(selector) === null) {
    if (ours.has(element) || !element.hasAttribute("inert")) into.add(element);
    return;
  }
  for (const child of element.children)
    collectInert(child, ours, into, selector);
}

/** A change inside what responds moves nothing around it. */
function insideResponder(node: Node, selector: string): boolean {
  const element = node instanceof Element ? node : node.parentElement;
  return (element?.closest(selector) ?? null) !== null;
}

function aimedAtResponder(event: SyntheticEvent): boolean {
  return (
    event.target instanceof Element && event.target.closest(RESPONDS) !== null
  );
}

function refuse(event: SyntheticEvent): void {
  if (aimedAtResponder(event)) return;
  event.stopPropagation();
  event.preventDefault();
}

const STOP_OUTSIDE_RESPONDERS: TextOnlyAllowListProps = {
  onPointerDownCapture: refuse,
  onMouseDownCapture: refuse,
  // Listened to passively, so only stopped.
  onTouchStartCapture: (event) => {
    if (!aimedAtResponder(event)) event.stopPropagation();
  },
  onClickCapture: refuse,
  onDoubleClickCapture: refuse,
  onAuxClickCapture: refuse,
  onContextMenuCapture: refuse,
  onDragStartCapture: refuse,
  onKeyDownCapture: refuse,
  onKeyUpCapture: refuse,
};

const ALLOW_ALL: TextOnlyAllowListProps = {};
