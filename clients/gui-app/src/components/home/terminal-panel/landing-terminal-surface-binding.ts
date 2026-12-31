import { useTabsStore, type TabsStoreState } from "@/stores/tabs/store";
import { selectHostFocusedRef } from "@/stores/tabs/selectors";

/**
 * Which start page currently HOSTS the landing terminal panel, given who is
 * focused and which panes are still mounted.
 *
 * Deliberately not "the focused draft": a start page that is merely retained
 * (backgrounded header tab, unfocused split side) keeps its anchor registered,
 * and the panel must keep living inside it. Anchor membership is the mount
 * signal - `LandingTerminalPaneAnchor` registers exactly while its surface is
 * mounted, so it tracks the top-level keep-alive set without reaching into it.
 *
 * Sticky against DEACTIVATION, not against another start page: once a page
 * hosts the panel it keeps hosting it while nothing else is focused, so leaving
 * the start page for an epic tab (or any non-draft surface) is not a move. A
 * second ANCHORED start page taking focus is - the panel follows it.
 *
 * Changing the portal container remounts the subtree and PTY attachment.
 * A draft survives a detour through a non-draft tab. Switching between
 * anchored drafts still remounts the panel. Preserving it across that
 * switch would require a stable container moved by layout.
 */
export function resolveHostedLandingDraftId(args: {
  readonly focusedDraftId: string | null;
  readonly hostedDraftId: string | null;
  readonly anchors: ReadonlyMap<string, HTMLElement>;
}): string | null {
  const { anchors, focusedDraftId, hostedDraftId } = args;
  if (focusedDraftId !== null && anchors.has(focusedDraftId)) {
    return focusedDraftId;
  }
  if (hostedDraftId !== null && anchors.has(hostedDraftId)) {
    return hostedDraftId;
  }
  // Neither is mounted (first paint, or the hosting page closed): adopt any
  // retained start page rather than tearing the panel down.
  return anchors.keys().next().value ?? null;
}

/**
 * Whether the landing surface is the top-level surface the keyboard is
 * currently aimed at.
 *
 * The landing terminal panel stays MOUNTED while its start page is merely
 * retained (backgrounded behind another header tab, or the unfocused side of a
 * split) — that is what keeps a PTY's scrollback alive across a tab switch.
 * Everything the panel does that reaches OUTSIDE its own box must therefore
 * gate on this instead of on being mounted:
 *
 * - Its dynamic chord registrations (`tab.new`, `tab.close`, `tab.close-all`,
 *   `tab.next`/`tab.prev`, mod-digit switching). `dispatchAction` gives a
 *   dynamic handler absolute precedence over the static one from a single
 *   global slot, so a mounted-but-backgrounded panel would answer the epic
 *   canvas's chords — and, because a registered handler always reports the
 *   chord as handled, a self-no-oping handler would SWALLOW them rather than
 *   fall through. The gate must therefore skip REGISTRATION, not just early-
 *   return inside the handler.
 * - Any focus grab, and reconciliation settlement's auto-spawn: a terminal
 *   created inside a `display:none` pane cannot be measured and would spawn at
 *   the 80x24 fallback grid. The panel HOLDS a settlement that lands while
 *   inactive and replays it on reactivation, because the reconciliation key
 *   does not change on the way back.
 *
 * Note this is a top-level-surface gate, not a pane-context one: the panel also
 * receives the hosting pane's real `{ visible, focused }` through
 * `LandingTerminalPresentationBridge`, which is what drives xterm's visibility
 * repair and the pane-aware portal guards. This selector answers the narrower
 * "does the landing surface own the keyboard" question, which is a property of
 * the tab layout rather than of any one pane.
 *
 * With no focused surface the panel shadows nobody. Otherwise the focused
 * ref decides, so an epic focused beside a draft keeps its own chords.
 */
export function selectLandingTerminalSurfaceActive(
  state: TabsStoreState,
): boolean {
  const focused = selectHostFocusedRef(state);
  return focused === null || focused.kind === "draft";
}

/** Reactive {@link selectLandingTerminalSurfaceActive} for the panel's gates. */
export function useLandingTerminalSurfaceActive(): boolean {
  return useTabsStore(selectLandingTerminalSurfaceActive);
}
