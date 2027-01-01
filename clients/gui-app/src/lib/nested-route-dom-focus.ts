import {
  areNestedFocusTargetsEqual,
  type NestedFocusTarget,
} from "@/lib/epic-nested-focus-route";

/**
 * What a move to another tile does with the keyboard focus: to the tile, to the
 * text it is written in, or nowhere while the person can see where they are.
 */
export type NestedRouteDomFocus = "tile" | "primary-editor" | "stays";

interface PendingDomFocus {
  readonly epicId: string;
  readonly tabId: string;
  readonly target: NestedFocusTarget;
  readonly focus: NestedRouteDomFocus;
}

let pendingDomFocus: PendingDomFocus | null = null;
let isFocusLeftAlone = false;

/**
 * Runs an opening that leaves the keyboard focus where the person is typing.
 * Only a move that `open` itself starts is meant, so nothing is left for a later
 * one where it starts none.
 */
export function leaveFocusWhile(open: () => void): void {
  isFocusLeftAlone = true;
  try {
    open();
  } finally {
    isFocusLeftAlone = false;
  }
}

/** Notes, as a move starts, what it does with the focus once it is applied. */
export function requestNestedRouteDomFocus(
  epicId: string,
  tabId: string,
  target: NestedFocusTarget,
  focus: Exclude<NestedRouteDomFocus, "stays">,
): void {
  pendingDomFocus = {
    epicId,
    tabId,
    target,
    focus: isFocusLeftAlone ? "stays" : focus,
  };
}

export function consumeNestedRouteDomFocus(
  epicId: string,
  tabId: string,
  target: NestedFocusTarget,
): NestedRouteDomFocus {
  const pending = pendingDomFocus;
  if (pending === null) return "tile";
  if (pending.epicId !== epicId || pending.tabId !== tabId) return "tile";
  pendingDomFocus = null;
  return areNestedFocusTargetsEqual(pending.target, target)
    ? pending.focus
    : "tile";
}

export function resetNestedRouteDomFocusForTests(): void {
  pendingDomFocus = null;
}
