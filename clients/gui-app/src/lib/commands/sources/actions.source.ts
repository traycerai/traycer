import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { useServingPeerHostId } from "@/lib/host/serving-decision";
import { useLandingNewTabAvailability } from "@/components/home/terminal-panel/landing-new-tab-availability";
import { useTabRecoveryHistory } from "@/lib/tab-recovery/history";
/**
 * One flat row per `chord`-kind action in `ACTION_META`. Runs as
 * a React source so rebinding a chord in the settings UI updates
 * the palette's shortcut column live; the items themselves still
 * dispatch through `dispatchAction` via `runCommandItem`, so the
 * keybinding registry remains the single source of truth for the
 * action's behavior.
 *
 * Skips:
 *   - `digit`-kind actions (modifier-only chords resolved at
 *     runtime; their concrete targets already live in other
 *     surfaces);
 *   - `app.palette.open` (the opener itself would loop);
 *   - `composer.dictation.toggle` (no `dispatchAction` handler - it's a
 *     press-and-hold action owned by a capture-phase hook, so a palette
 *     entry would be inert; toggling it is the mic button's job);
 *   - actions this app cannot run (`isActionAvailable`): `desktopOnly` ones in
 *     the installed mobile app, where the surface they act on is never drawn,
 *     and the soundtrack's in a build with nothing to play;
 *   - `nav.back` / `nav.forward` where the app has no history of its own to
 *     move through (the browser build);
 *   - `app.home.open` while the Home tab setting is off;
 *   - `app.tabs.vertical.collapse` while this window's tabs are at the top.
 */
import { useLayoutEffect, useMemo, useRef } from "react";
import { useHostReadinessController } from "@/components/layout/host-readiness-controller-context";
import {
  ACTION_IDS,
  ACTION_META,
  isActionAvailable,
  type ActionId,
  type ActionMeta,
} from "@/lib/keybindings/actions";
import { advertisedChord } from "@/lib/keybindings/shortcut-hints";
import { useSideStripCollapseOffered } from "@/components/layout/tabs/mobile-strip-form-context";
import { useTabStripPlacement } from "@/components/layout/tabs/use-tab-strip-placement";
import { useKeybindingStore } from "@/stores/settings/keybinding-store";
import { isHomeTabEnabled } from "@/stores/layout/layout-store";
import type { CommandItem, ReactCommandSource } from "@/lib/commands/types";
import { readServingPeerSnapshot } from "@/stores/host/selection-authority-store";
import { useTabsStore } from "@/stores/tabs/store";
import {
  selectLandingTerminalSurfaceActive,
  useLandingTerminalSurfaceActive,
} from "@/components/home/terminal-panel/landing-terminal-surface-binding";

export const actionsSource: ReactCommandSource = {
  id: "actions",
  useItems: (ctx) => {
    // Static per app lifetime: a history is branded for its whole session.
    const historyNavAvailable = ctx.router.isHistoryNavAvailable();
    const bindings = useKeybindingStore((state) => state.bindings);
    const canRecover = useTabRecoveryHistory(
      (state) => state.ready && state.entries.length > 0,
    );
    const homeTabEnabled = isHomeTabEnabled();
    const placement = useTabStripPlacement();
    const collapseOffered = useSideStripCollapseOffered();
    const onPool = useServingPeerHostId() === POOL_HOST_ID;
    // Only the Start page waits on its host: a restored tab on another host
    // reached meanwhile keeps its new terminal and browser.
    const awaitingHost = useHostReadinessController().startPageAwaitingHost;
    const startPageActive = useLandingTerminalSurfaceActive();
    const hostStarting = awaitingHost && startPageActive;
    const awaitingHostRef = useRef(awaitingHost);
    useLayoutEffect(() => {
      awaitingHostRef.current = awaitingHost;
    }, [awaitingHost]);
    const availability = useLandingNewTabAvailability();
    const terminalDisabled =
      hostStarting || (onPool && (availability?.terminalDisabled ?? true));
    const browserDisabled =
      hostStarting || (onPool && (availability?.browserDisabled ?? true));
    const stripCollapsible = placement !== "top" && collapseOffered;
    return useMemo<ReadonlyArray<CommandItem>>(() => {
      const items: Array<CommandItem> = [];
      for (const id of ACTION_IDS) {
        const meta = ACTION_META[id];
        if (
          !isPaletteEligible(meta, homeTabEnabled, stripCollapsible) ||
          (!startPageActive && START_PAGE_ACTIONS.has(id)) ||
          (id === "tab.reopen" && !canRecover) ||
          ((id === "nav.back" || id === "nav.forward") && !historyNavAvailable)
        )
          continue;
        const item = buildActionItem(
          meta,
          advertisedChord(bindings[id] ?? null),
        );
        if (START_PAGE_ACTIONS.has(id)) {
          const kind =
            id === "app.terminal.new" ? "terminalDisabled" : "browserDisabled";
          const disabled =
            id === "app.terminal.new" ? terminalDisabled : browserDisabled;
          items.push({
            ...item,
            ...(disabled ? { disabled: true } : {}),
            readDisabled: () =>
              (awaitingHostRef.current &&
                selectLandingTerminalSurfaceActive(useTabsStore.getState())) ||
              (readServingPeerSnapshot()?.kind === "pool" &&
                (useLandingNewTabAvailability.getState()?.[kind] ?? true)),
          });
        } else {
          items.push(item);
        }
      }
      return items;
    }, [
      bindings,
      browserDisabled,
      canRecover,
      historyNavAvailable,
      homeTabEnabled,
      startPageActive,
      stripCollapsible,
      terminalDisabled,
    ]);
  },
};

/** Listed with the other ways to get around, not with what acts on a page. */
const NAVIGATION_ACTIONS: ReadonlySet<ActionId> = new Set<ActionId>([
  "nav.back",
  "nav.forward",
  "app.history.open",
]);

/** Run by the start page's panel (`landing-terminal-panel`), so only there. */
const START_PAGE_ACTIONS: ReadonlySet<ActionId> = new Set<ActionId>([
  "app.terminal.new",
  "app.browser.new",
]);

function isPaletteEligible(
  meta: ActionMeta,
  homeTabEnabled: boolean,
  stripCollapsible: boolean,
): boolean {
  if (meta.kind !== "chord") return false;
  // Nothing registers the handler of an action this app cannot run, so the row
  // would offer a command that does nothing. Both of its facts are fixed before
  // the first render, so reading it inside the memo is stable for the app's
  // lifetime.
  if (!isActionAvailable(meta.id)) return false;
  // Its handler no-ops while the Home tab is off, and a palette row that does
  // nothing is worse than no row.
  if (meta.id === "app.home.open" && !homeTabEnabled) return false;
  // Only the vertical strip registers its handler (`side-tab-strip.tsx`).
  if (meta.id === "app.tabs.vertical.collapse" && !stripCollapsible)
    return false;
  if (meta.id === "app.palette.open") return false;
  // No dispatchAction handler; handled by the capture-phase dictation hook.
  if (meta.id === "composer.dictation.toggle") return false;
  // The composer source emits a context-gated "Change model…" entry (with the
  // active model as its subtitle); a second generic row here would duplicate it.
  if (meta.id === "composer.model-picker.toggle") return false;
  if (meta.id === "composer.drafts") return false;
  // The navigation source's "Open settings…" opens the section list and shows
  // this chord.
  if (meta.id === "app.settings.open") return false;
  return true;
}

/** Other names a person may type: the strip's drawer was "Inbox". */
const ACTION_SYNONYMS: Partial<Record<ActionId, ReadonlyArray<string>>> = {
  "app.history.open": ["tasks", "epics", "list", "browse"],
  "app.notifications.open": ["inbox"],
  "app.terminal.new": ["create new terminal"],
};

function buildActionItem(
  meta: ActionMeta,
  shortcut: string | null,
): CommandItem {
  const actionId: ActionId = meta.id;
  return {
    id: `action:${actionId}`,
    label: meta.label,
    description: meta.description,
    keywords: [meta.category, ...(ACTION_SYNONYMS[actionId] ?? [])],
    group: NAVIGATION_ACTIONS.has(actionId) ? "navigation" : "actions",
    scope: "actions",
    shortcut,
    actionId,
    subpage: null,
    // Never reached from the palette: `runCommandItem` short-
    // circuits to `dispatchAction` whenever `actionId !== null`.
    run: () => undefined,
  };
}
