import { closeTileModal } from "@/lib/canvas/close-tile-modal";
import { mayCloseTaskTab, mayCloseTiles } from "@/lib/canvas/may-close-tiles";
import { notePersonTileOpening } from "@/lib/browser-view/tiles/person-tile-opening";
import { cssEscape } from "@/lib/dom/css-escape";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { requestPaneOpenerFocus } from "@/lib/canvas/focus-pane-opener";
import { isAssistantTab } from "@/lib/bots-in-tasks/assistant-screen";
import { reopenClosedTab } from "@/lib/tab-recovery/reopen";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { findPaneById } from "@/stores/epics/canvas/tile-tree";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { inVisualOrder } from "@/stores/tabs/tab-visual-order-store";
import { getHeaderTabs } from "@/stores/tabs/use-header-tabs";
import type { HeaderTab } from "@/stores/tabs/types";
import { getSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { isSettingsPath } from "@/stores/tabs/kinds/settings";
import { useKeybindingStore } from "@/stores/settings/keybinding-store";
import { duplicateEpicTab, openNewEpic } from "@/lib/commands/actions";
import {
  advanceActiveTileFind,
  openActiveTileFind,
  openActiveTileFindWithReplace,
} from "@/lib/commands/tile-find";
import { toggleActiveModelPicker } from "@/lib/commands/active-model-picker-registry";
import { openActiveDraftsControl } from "@/lib/commands/active-drafts-control-registry";
import { focusActiveComposer } from "@/lib/composer/composer-focus-registry";
import { closeLayoutEditorForCloseTabChord } from "@/lib/layout/editor-session";
import { tabMatchesPath, tabResolveIntent } from "@/stores/tabs/registry";
import {
  flattenMobileTiles,
  selectMobileTile,
} from "@/components/epic-canvas/mobile/mobile-tile-selection";
import { selectHostFocusedRef } from "@/stores/tabs/selectors";
import { readEpicTabInTopLevelSplit } from "@/stores/tabs/tab-split-mode";
import { useTabsStore } from "@/stores/tabs/store";
import { isHomeTabEnabled } from "@/stores/layout/layout-store";
import type { TabActivationIntent } from "@/lib/tab-navigation/intents";
import type {
  NavigateNestedFocus,
  PrepareNestedFocusTarget,
} from "@/lib/epic-nested-focus-navigation";
import type { EpicViewTab } from "@/stores/epics/canvas/types";
import {
  ACTION_IDS,
  ACTION_META,
  resolveActionDefaultChord,
  resolveActionSecondaryChord,
  type ActionId,
  type TerminalPolicy,
  effectiveBinding,
} from "@/lib/keybindings/actions";
import {
  digitFromCode,
  modifierMaskFromEvent,
  modifierMaskMatches,
  type ChordString,
  type ModifierMask,
} from "@/lib/keybindings/chord";
import {
  LEADER_SCOPE_CANVAS_TABS,
  LEADER_SCOPE_HEADER_TABS,
  LEADER_SCOPE_SETTINGS,
  type LeaderDigitSequenceState,
  getLeaderScopesTopDown,
  registerLeaderScopeAtBottom,
} from "@/lib/keybindings/leader-scope";
import {
  findNeighbor,
  readTileRects,
  type FocusDirection,
} from "@/lib/keybindings/tile-geometry";
import {
  visibleSettingsSections,
  type SettingsSectionId,
} from "@/lib/settings-sections";
import { findHostedTileElement } from "@/components/epic-canvas/surface-host/hosted-tile-resolver";

const SELECTED_GROUP_TAB_SELECTOR =
  '[data-tab-instance-id][data-selected="true"]';
const PRIMARY_CHAT_COMPOSER_SELECTOR =
  "[data-chat-composer] [data-composer-editor]";
const ARTIFACT_EDITOR_SELECTOR = "[data-artifact-editor]";

// ---------------------------------------------------------------------------
// Narrow router adapter - decouples dispatch from `@tanstack/react-router`'s
// full `AppRouter` type so tests can supply a tiny fake without reaching for
// `as unknown as AppRouter`.
// ---------------------------------------------------------------------------

export interface KeybindingRouter {
  readonly getPathname: () => string;
  readonly navigateHome: () => void;
  readonly navigateSettings: () => void;
  readonly navigateToEpic: (epicId: string) => void;
  readonly navigateToEpicTab: (
    tab: Pick<EpicViewTab, "tabId" | "epicId">,
  ) => void;
  readonly navigateToEpicList: () => void;
  readonly navigateSettingsSection: (sectionId: SettingsSectionId) => void;
  /**
   * Canonical tab activation seam. Routes a `TabActivationIntent`
   * through `navigateToTabIntent` so every keybinding-triggered tab
   * switch performs the same activate-then-navigate dance as a UI
   * click - see `lib/tab-navigation.ts`.
   */
  readonly navigateToTabIntent: (intent: TabActivationIntent) => void;
  readonly navigateNestedFocus?: NavigateNestedFocus;
  readonly navigateNestedFocusToPrimaryEditor?: NavigateNestedFocus;
  /**
   * In-app history back/forward. Delegate to the shared
   * `goBack`/`goForward` actions on the CURRENT router (the live
   * instance in `<RouterProvider>`), so keybinding, mouse, header, and
   * palette all walk the same persistent history. No-op when the current
   * history carries no controller brand (browser/web build).
   */
  readonly goBack: () => void;
  readonly goForward: () => void;
  /**
   * History-navigation availability + boundary state, read off the
   * CURRENT router's persistent-history controller. The palette source
   * gates on `isHistoryNavAvailable` (desktop-only feature signal) and
   * reads through this seam instead of TanStack `useRouter()`, since the
   * palette mounts ABOVE `<RouterProvider>` where router context is null.
   */
  readonly isHistoryNavAvailable: () => boolean;
  readonly canGoBack: () => boolean;
  readonly canGoForward: () => boolean;
}

// ---------------------------------------------------------------------------
// Dynamic handler registry - context-bound actions (e.g. sidebar toggle)
// can only be dispatched from inside the component tree that owns their
// state. A bridge registers on mount and unregisters on unmount; if no
// handler is registered when the chord fires, the action no-ops.
// ---------------------------------------------------------------------------

type ActionHandler = () => void;

const dynamicHandlerRegistry = new Map<ActionId, ActionHandler>();

export function registerDynamicActionHandler(
  id: ActionId,
  handler: ActionHandler,
): () => void {
  dynamicHandlerRegistry.set(id, handler);
  return () => {
    if (dynamicHandlerRegistry.get(id) === handler) {
      dynamicHandlerRegistry.delete(id);
    }
  };
}

// ---------------------------------------------------------------------------
// Chord lookup
// ---------------------------------------------------------------------------

export interface ActionChordMatch {
  readonly actionId: ActionId;
  readonly terminalPolicy: TerminalPolicy;
}

export function findActionMatchForChord(
  chord: ChordString,
): ActionChordMatch | null {
  const bindings = useKeybindingStore.getState().bindings;
  let defaultMatch: ActionChordMatch | null = null;
  for (const id of ACTION_IDS) {
    const meta = ACTION_META[id];
    if (meta.kind !== "chord") continue;
    const binding = effectiveBinding(bindings, id);
    if (binding === null) continue;
    if (binding === chord) {
      // A newly added default must not displace an existing custom binding.
      if (binding !== resolveActionDefaultChord(meta)) {
        return { actionId: id, terminalPolicy: "app" };
      }
      defaultMatch ??= { actionId: id, terminalPolicy: meta.terminalPolicy };
    }
  }
  if (defaultMatch !== null) return defaultMatch;

  for (const id of ACTION_IDS) {
    const meta = ACTION_META[id];
    if (meta.kind !== "chord" || effectiveBinding(bindings, id) === null) {
      continue;
    }
    const secondaryChord = resolveActionSecondaryChord(meta);
    if (secondaryChord === chord) {
      return {
        actionId: id,
        terminalPolicy: meta.secondaryTerminalPolicy ?? meta.terminalPolicy,
      };
    }
  }
  return null;
}

export function findActionForChord(chord: ChordString): ActionId | null {
  return findActionMatchForChord(chord)?.actionId ?? null;
}

// ---------------------------------------------------------------------------
// Digit action lookup - a `kind: "digit"` action fires when its modifier-only
// chord mask matches the current modifiers AND a digit key is the event's
// primary key. Resolution walks the leader-scope stack top-down: the first
// ACTIVE action (across the topmost scopes first) whose bound chord matches the
// event's modifier mask wins, and the match carries thunks for single-digit or
// sequence dispatch. Because every scope binds modifier-specific chords,
// suppression is automatically per-modifier (an `alt` event falls through a
// scope that only claims `mod`).
// ---------------------------------------------------------------------------

export interface DigitActionMatch {
  readonly actionId: ActionId;
  readonly digit: number;
  readonly run: () => boolean;
  readonly dispatchSequence:
    | ((digits: ReadonlyArray<number>) => boolean)
    | null;
  readonly sequenceState:
    | ((digits: ReadonlyArray<number>) => LeaderDigitSequenceState)
    | null;
}

export function matchDigitAction(
  event: KeyboardEvent,
): DigitActionMatch | null {
  const digit = digitFromCode(event.code);
  if (digit === null) return null;
  const mask = modifierMaskFromEvent(event);
  // Require at least one modifier - a bare digit must not hijack typing.
  if (!mask.mod && !mask.shift && !mask.alt) return null;

  const bindings = useKeybindingStore.getState().bindings;
  for (const scope of getLeaderScopesTopDown()) {
    for (const action of scope.actions) {
      if (!action.isActive()) continue;
      const chord = bindings[action.actionId];
      if (chord === null) continue;
      if (modifierMaskMatches(chord, mask)) {
        return {
          actionId: action.actionId,
          digit,
          // Fast is a toggle: reserve repeated keydowns without flipping it
          // again. Other digit actions keep their existing repeat behavior.
          run: () =>
            event.repeat &&
            action.actionId === "model.reasoning.byDigit" &&
            digit === 0
              ? true
              : action.dispatch(digit),
          dispatchSequence: action.dispatchSequence,
          sequenceState: action.sequenceState,
        };
      }
    }
  }
  return null;
}

// The exact mask each hint dimension matches - `"mod"` is mod-only (no shift,
// no alt), `"alt"` is alt-only, `"modShift"` is mod+shift-only (no alt) - so a
// scope binding one dimension (e.g. the model picker's `⌘⇧` profile digit)
// never bleeds into another's hint pass (`⌘` rail, `⌥` reasoning).
const EXACT_LEADER_MASKS: Readonly<
  Record<"mod" | "alt" | "modShift", ModifierMask>
> = {
  mod: { mod: true, shift: false, alt: false },
  alt: { mod: false, shift: false, alt: true },
  modShift: { mod: true, shift: true, alt: false },
};

/**
 * The scope id that currently OWNS `modifier` for visual hints, or null when no
 * active scope binds it. Mirrors `matchDigitAction`'s top-down walk but keys off
 * the modifier-only chord, so consumer badges can scope themselves to their own
 * scope (e.g. header-tab badges only light up when the header scope owns `alt`).
 */
export function resolveLeaderOwner(
  modifier: "mod" | "alt" | "modShift",
): string | null {
  const targetMask = EXACT_LEADER_MASKS[modifier];
  const bindings = useKeybindingStore.getState().bindings;
  for (const scope of getLeaderScopesTopDown()) {
    for (const action of scope.actions) {
      if (!action.isActive()) continue;
      const chord = bindings[action.actionId];
      if (chord === null) continue;
      if (modifierMaskMatches(chord, targetMask)) return scope.id;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Base leader scopes: always-present app surfaces registered once at provider
// mount with the live router so their handlers can navigate. Later registrations
// sit higher, so settings can claim `alt` above the header when active, and
// overlays (model picker) can claim `mod`/`alt` above every base scope.
// ---------------------------------------------------------------------------

export function registerBaseLeaderScope(router: KeybindingRouter): () => void {
  const unregisterSettings = registerLeaderScopeAtBottom({
    id: LEADER_SCOPE_SETTINGS,
    actions: [
      {
        actionId: "app.settings.section.byDigit",
        isActive: () => isSettingsScope(router.getPathname()),
        dispatch: (digit) =>
          switchToSettingsSection(router, digitToIndex(digit)),
        dispatchSequence: null,
        sequenceState: null,
      },
    ],
  });
  const unregisterCanvasTabs = registerLeaderScopeAtBottom({
    id: LEADER_SCOPE_CANVAS_TABS,
    actions: [
      {
        actionId: "tab.switch.byDigit",
        isActive: () =>
          getActiveTab(router) !== null &&
          activeAssistantTabId(router) === null,
        dispatch: (digit) =>
          switchActivePaneTabByIndex(router, singleDigitToTabIndex(digit)),
        dispatchSequence: null,
        sequenceState: null,
      },
    ],
  });
  const unregisterHeaderTabs = registerLeaderScopeAtBottom({
    id: LEADER_SCOPE_HEADER_TABS,
    actions: [
      {
        actionId: "epic.switch.byDigit",
        isActive: () => true,
        dispatch: (digit) =>
          switchToTabByIndex(router, singleDigitToTabIndex(digit)),
        dispatchSequence: (digits) =>
          switchToTabByIndex(router, digitsToIndex(digits)),
        sequenceState: tabDigitSequenceState,
      },
    ],
  });
  return () => {
    unregisterSettings();
    unregisterCanvasTabs();
    unregisterHeaderTabs();
  };
}

function isSettingsScope(pathname: string): boolean {
  // The settings overlay owns the whole screen regardless of strip layout, so
  // its section digits stay live.
  if (getSystemTabModalApi()?.isOverlayActive("settings") ?? false) return true;
  if (!isSettingsPath(pathname)) return false;
  // Otherwise gate on the ACTUAL focused ref, not just the pathname. With
  // `[Settings | empty]` focused on the empty side, `routeBackingSide` keeps the
  // URL on /settings but the Settings tab does not own focus - an Alt-digit
  // section command must no-op instead of stealing focus back to Settings.
  return selectHostFocusedRef(useTabsStore.getState())?.kind === "settings";
}

function digitToIndex(digit: number): number {
  return digit === 0 ? 9 : digit - 1;
}

function singleDigitToTabIndex(digit: number): number {
  return digit - 1;
}

function digitsToIndex(digits: ReadonlyArray<number>): number {
  const slot = Number.parseInt(
    digits.map((digit) => String(digit)).join(""),
    10,
  );
  return slot - 1;
}

function tabDigitSequenceState(
  digits: ReadonlyArray<number>,
): LeaderDigitSequenceState {
  if (digits.length === 0 || digits[0] === 0) return "invalid";
  const tabCount = numberedHeaderTabs().length;
  const index = digitsToIndex(digits);
  if (index < 0 || index >= tabCount) return "invalid";
  return hasLongerTabSlotWithPrefix(digits, tabCount) ? "ambiguous" : "exact";
}

function hasLongerTabSlotWithPrefix(
  digits: ReadonlyArray<number>,
  tabCount: number,
): boolean {
  const prefix = digits.map((digit) => String(digit)).join("");
  return Array.from({ length: tabCount }, (_, index) => String(index + 1)).some(
    (slot) => slot.length > prefix.length && slot.startsWith(prefix),
  );
}

// ---------------------------------------------------------------------------
// Dispatch
// ---------------------------------------------------------------------------

type StaticHandler = (router: KeybindingRouter) => boolean;

const STATIC_HANDLERS: Readonly<Partial<Record<ActionId, StaticHandler>>> = {
  "epic.new": () => {
    openNewEpic();
    return true;
  },
  "epic.duplicate-tab": (r) => duplicateActiveEpicTab(r),
  "epic.next": (r) => moveHeaderTabFocus(r, 1),
  "epic.prev": (r) => moveHeaderTabFocus(r, -1),
  "epic.close": (r) => closeActiveEpic(r),
  "tab.reopen": (r) => {
    void reopenClosedTab(r);
    return true;
  },
  "tab.new": (r) => openBlankTabInActiveGroup(r),
  "tab.close": (r) => closeActiveTab(r),
  "tab.close-others": (r) => closeOtherTabsInActive(r),
  "tab.close-right": (r) => closeRightTabsInActive(r),
  "tab.close-all": (r) => closeAllTabsInActive(r),
  "tab.next": (r) => moveTabFocus(r, 1),
  "tab.prev": (r) => moveTabFocus(r, -1),
  "group.split.horizontal": (r) => splitActiveGroup(r, "horizontal"),
  "group.split.vertical": (r) => splitActiveGroup(r, "vertical"),
  "group.split-right": (r) => splitActiveGroupRight(r),
  "group.focus.up": (r) => focusGroupInDirection(r, "up"),
  "group.focus.down": (r) => focusGroupInDirection(r, "down"),
  "group.focus.left": (r) => focusGroupInDirection(r, "left"),
  "group.focus.right": (r) => focusGroupInDirection(r, "right"),
  "group.focus-editor": (r) => focusActiveGroupEditor(r),
  "tile.find.open": () => openActiveTileFind(),
  "tile.find.next": () => advanceActiveTileFind(1),
  "tile.find.replace": () => openActiveTileFindWithReplace(),
  "nav.back": (r) => {
    if (!r.isHistoryNavAvailable() || !r.canGoBack()) return false;
    r.goBack();
    return true;
  },
  "nav.forward": (r) => {
    if (!r.isHistoryNavAvailable() || !r.canGoForward()) return false;
    r.goForward();
    return true;
  },
  "app.history.open": (r) => {
    r.navigateToEpicList();
    return true;
  },
  // Reports `false` while the Home tab is off, so the provider leaves the chord
  // unhandled rather than swallowing it for a surface this build has not got.
  "app.home.open": (r) => {
    if (!isHomeTabEnabled()) return false;
    r.navigateHome();
    return true;
  },
  "app.settings.open": (r) => {
    r.navigateSettings();
    return true;
  },
  // Composer-scoped, but routed centrally (not externally-handled): the active
  // composer's picker registers a controller; here we just toggle the top one.
  // No-op (false) when no composer is active, matching the "hidden/disabled"
  // surfaces.
  "composer.model-picker.toggle": () => toggleActiveModelPicker(),
  "composer.drafts": () => openActiveDraftsControl("shortcut"),
};

/**
 * What acts on a task's sidebar, panes and their tabs. The assistant's screen
 * is one chat with none of them, so there each does nothing, but that
 * `tab.close` closes the modal over the chat. It leaves the chat itself alone:
 * the screen would be empty without it, and `epic.close` closes the whole tab.
 */
const PANE_ACTIONS: ReadonlySet<ActionId> = new Set([
  "app.sidebar.toggle",
  "tab.new",
  "tab.close",
  "tab.close-others",
  "tab.close-right",
  "tab.close-all",
  "tab.next",
  "tab.prev",
  "group.split.horizontal",
  "group.split.vertical",
  "group.split-right",
  "group.focus.up",
  "group.focus.down",
  "group.focus.left",
  "group.focus.right",
]);

/** Whether `id` has nothing to act on in the header tab `tabId`. */
export function isInertOnTab(id: ActionId, tabId: string): boolean {
  return PANE_ACTIONS.has(id) && isAssistantTab(tabId);
}

function activeAssistantTabId(router: KeybindingRouter): string | null {
  const tabId = getActiveEpicTabId(router);
  return tabId !== null && isAssistantTab(tabId) ? tabId : null;
}

function closeOpenTileModal(tabId: string): boolean {
  const { modalCanvasByTabId } = useEpicCanvasStore.getState();
  if (modalCanvasByTabId[tabId] === undefined) return false;
  closeTileModal(tabId);
  return true;
}

export function openDrafts(entryPoint: "palette"): boolean {
  if (openActiveDraftsControl(entryPoint)) return true;
  useDesktopDialogStore.getState().openDrafts(entryPoint);
  return true;
}

export function dispatchAction(
  id: ActionId,
  router: KeybindingRouter,
): boolean {
  if (
    (id === "tab.close" || id === "epic.close") &&
    closeLayoutEditorForCloseTabChord()
  )
    return true;
  const oneChatTabId = PANE_ACTIONS.has(id)
    ? activeAssistantTabId(router)
    : null;
  if (oneChatTabId !== null) {
    return id === "tab.close" && closeOpenTileModal(oneChatTabId);
  }
  const dynamic = dynamicHandlerRegistry.get(id);
  if (dynamic !== undefined) {
    dynamic();
    return true;
  }
  const handler = STATIC_HANDLERS[id];
  return handler === undefined ? false : handler(router);
}

// Actions that are listed/rebindable here but dispatched OUTSIDE this central
// dispatcher (owned by a capture-phase hook). The provider must NOT reserve
// (preventDefault/stopPropagation) their chords, or it would swallow the key
// when the external owner is inactive. Note: this is NOT the same as "has no
// handler right now" - dynamic-handler actions (palette/sidebar) legitimately
// have no handler while their bridge is unmounted yet must still be reserved.
const EXTERNALLY_HANDLED_ACTIONS: ReadonlySet<ActionId> = new Set([
  "composer.dictation.toggle",
]);

export function isExternallyHandled(id: ActionId): boolean {
  return EXTERNALLY_HANDLED_ACTIONS.has(id);
}

// Actions whose chord must fire once per physical press, never on OS key-repeat.
// A toggle (the model picker, the terminal panel's open and maximize states)
// would otherwise flip rapidly while the chord is held and settle in a
// timing-dependent state; a spawner (new terminal) would open one shell per
// repeat event. The provider still reserves the chord on repeat
// (preventDefault) but skips re-dispatch. `tab.new` is repeat-safe on the epic
// canvas (the store reuses an active blank tab), but on the landing page it
// shares the new-terminal handler, so it needs the same protection.
const REPEAT_SENSITIVE_ACTIONS: ReadonlySet<ActionId> = new Set([
  "composer.drafts",
  "composer.model-picker.toggle",
  "app.terminal.toggle",
  "app.terminal.new",
  "app.browser.new",
  "app.terminal.maximize",
  "tab.new",
  // Unbound by default, so only a user-chosen chord can be held - and holding
  // it would walk the status bar between header and footer once per repeat.
  "app.status-bar.toggle",
  // Unbound by default too; a held chord would flip the tabs between the top
  // and the side once per repeat.
  "app.tabs.vertical.toggle",
  // A held chord would walk the strip between the rail and expanded.
  "app.tabs.vertical.collapse",
  // A held chord would open and close the audio device once per repeat.
  "soundtrack.toggle",
]);

export function isRepeatSensitiveAction(id: ActionId): boolean {
  return REPEAT_SENSITIVE_ACTIONS.has(id);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// A digit opens the tab its badge is on, and next/previous step to the row
// drawn beside the current one: both follow the strip's drawn order.
function numberedHeaderTabs(): ReadonlyArray<HeaderTab> {
  return inVisualOrder(getHeaderTabs());
}

function switchToTabByIndex(router: KeybindingRouter, index: number): boolean {
  const allTabs = numberedHeaderTabs();
  if (index < 0 || index >= allTabs.length) return false;
  const tab = allTabs[index];
  router.navigateToTabIntent(tabResolveIntent(tab));
  return true;
}

function moveHeaderTabFocus(router: KeybindingRouter, delta: -1 | 1): boolean {
  const allTabs = numberedHeaderTabs();
  if (allTabs.length === 0) return false;
  const pathname = router.getPathname();
  const activeIndex = allTabs.findIndex((tab) => tabMatchesPath(tab, pathname));
  if (activeIndex === -1) return false;
  const next = allTabs[(activeIndex + delta + allTabs.length) % allTabs.length];
  router.navigateToTabIntent(tabResolveIntent(next));
  return true;
}

// Indexes the OFFERED sections, which is the same list the sidebar renders and
// badges - a digit means "the nth row of the rail", so a build that offers
// fewer sections must resolve the digit against the shorter list or the badge
// and the shortcut name different rows.
function switchToSettingsSection(
  router: KeybindingRouter,
  index: number,
): boolean {
  const sections = visibleSettingsSections();
  if (index < 0 || index >= sections.length) return false;
  router.navigateSettingsSection(sections[index].id);
  return true;
}

function getActiveEpicTabId(router: KeybindingRouter): string | null {
  const systemTabModal = getSystemTabModalApi();
  if (
    systemTabModal?.isOverlayActive("settings") === true ||
    systemTabModal?.isOverlayActive("history") === true
  ) {
    return null;
  }
  if (useLandingDraftStore.getState().activeDraftId !== null) return null;
  const focusedRef = selectHostFocusedRef(useTabsStore.getState());
  if (focusedRef?.kind !== "epic") return null;
  const parts = router.getPathname().split("/");
  if (parts.length !== 4) return null;
  const [_root, scope, epicId, tabId] = parts;
  if (scope !== "epics" || epicId === "" || tabId === "") return null;
  const tab = useEpicCanvasStore.getState().tabsById[tabId];
  if (
    tab === undefined ||
    tab.epicId !== epicId ||
    tab.tabId !== focusedRef.id ||
    isPhaseMigrationSurface(tab)
  ) {
    return null;
  }
  return tab.tabId;
}

function isPhaseMigrationSurface(tab: EpicViewTab): boolean {
  return tab.surfaceMode?.kind === "phase-migration";
}

function getActiveTab(router: KeybindingRouter): EpicViewTab | null {
  const tabId = getActiveEpicTabId(router);
  if (tabId === null) return null;
  return useEpicCanvasStore.getState().tabsById[tabId] ?? null;
}

function runNestedFocus(
  router: KeybindingRouter,
  tab: { readonly epicId: string; readonly tabId: string },
  prepare: PrepareNestedFocusTarget,
) {
  if (router.navigateNestedFocus === undefined) return prepare();
  // A keybinding is a keypress: the person asked.
  return router.navigateNestedFocus(tab.epicId, tab.tabId, prepare, "user");
}

function duplicateActiveEpicTab(router: KeybindingRouter): boolean {
  const tabId = getActiveEpicTabId(router);
  if (tabId === null) return false;
  const duplicated = duplicateEpicTab(tabId);
  if (duplicated === null) return false;
  router.navigateToEpicTab(duplicated);
  return true;
}

function getActiveGroupId(tabId: string): string | null {
  return (
    useEpicCanvasStore.getState().canvasByTabId[tabId]?.activePaneId ?? null
  );
}

function getActiveGroupAndTab(tabId: string): {
  groupId: string;
  tabId: string | null;
  tabInstanceIds: readonly string[];
} | null {
  const state = useEpicCanvasStore.getState();
  const canvas = state.modalCanvasByTabId[tabId] ?? state.canvasByTabId[tabId];
  if (canvas === undefined) return null;
  if (canvas.activePaneId === null) return null;
  const group = findPaneById(canvas.root, canvas.activePaneId);
  if (group === null) return null;
  return {
    groupId: group.id,
    tabId: group.activeTabId,
    tabInstanceIds: group.tabInstanceIds,
  };
}

function closeActiveEpic(router: KeybindingRouter): boolean {
  const tabId = getActiveEpicTabId(router);
  if (tabId === null) return false;
  if (!mayCloseTaskTab(tabId)) return true;
  const state = useEpicCanvasStore.getState();
  state.closeTab(tabId);
  const next = useEpicCanvasStore.getState().activeTabId;
  const nextTab =
    next === null ? null : useEpicCanvasStore.getState().tabsById[next];
  if (nextTab !== null && nextTab !== undefined) {
    router.navigateToEpicTab(nextTab);
  } else {
    router.navigateHome();
  }
  return true;
}

function closeActiveTab(router: KeybindingRouter): boolean {
  const tab = getActiveTab(router);
  if (tab === null) return false;
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tab.tabId];
  if (canvas === undefined || canvas.root === null) return false;
  if (readEpicTabInTopLevelSplit(tab.tabId)) {
    const selected = selectMobileTile(canvas);
    if (selected === null) return false;
    if (!mayCloseTiles(tab.tabId, [selected.ref.instanceId])) return true;
    runNestedFocus(router, tab, () =>
      useEpicCanvasStore
        .getState()
        .prepareCloseCanvasTabFocusTarget(
          tab.tabId,
          selected.paneId,
          selected.ref.instanceId,
        ),
    );
    return true;
  }
  if (canvas.activePaneId === null) return false;
  const root = canvas.root;
  const target = findPaneById(root, canvas.activePaneId);
  if (target === null) return false;
  if (target.activeTabId === null) {
    if (target.tabInstanceIds.length > 0) return false;
    if (root.kind !== "group") return false;
    runNestedFocus(router, tab, () =>
      useEpicCanvasStore
        .getState()
        .prepareCloseCanvasPaneFocusTarget(tab.tabId, target.id),
    );
    return true;
  }
  const activeTabId = target.activeTabId;
  if (!mayCloseTiles(tab.tabId, [activeTabId])) return true;
  runNestedFocus(router, tab, () =>
    useEpicCanvasStore
      .getState()
      .prepareCloseCanvasTabFocusTarget(tab.tabId, target.id, activeTabId),
  );
  return true;
}

function closeOtherTabsInActive(router: KeybindingRouter): boolean {
  const tab = getActiveTab(router);
  if (tab === null) return false;
  if (readEpicTabInTopLevelSplit(tab.tabId)) {
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tab.tabId];
    if (canvas === undefined) return false;
    const selected = selectMobileTile(canvas);
    if (selected === null) return false;
    const otherIds = flattenMobileTiles(canvas)
      .filter((entry) => entry.instanceId !== selected.ref.instanceId)
      .map((entry) => entry.instanceId);
    if (otherIds.length === 0) return false;
    if (!mayCloseTiles(tab.tabId, otherIds)) return true;
    runNestedFocus(router, tab, () =>
      useEpicCanvasStore
        .getState()
        .prepareCloseCanvasTabsFocusTarget(tab.tabId, otherIds),
    );
    return true;
  }
  const target = getActiveGroupAndTab(tab.tabId);
  if (target === null || target.tabId === null) return false;
  const targetTabId = target.tabId;
  const others = target.tabInstanceIds.filter((id) => id !== targetTabId);
  if (!mayCloseTiles(tab.tabId, others)) return true;
  runNestedFocus(router, tab, () =>
    useEpicCanvasStore
      .getState()
      .prepareCloseOtherCanvasTabsFocusTarget(
        tab.tabId,
        target.groupId,
        targetTabId,
      ),
  );
  return true;
}

function closeRightTabsInActive(router: KeybindingRouter): boolean {
  const tab = getActiveTab(router);
  if (tab === null) return false;
  if (readEpicTabInTopLevelSplit(tab.tabId)) {
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tab.tabId];
    if (canvas === undefined) return false;
    const selected = selectMobileTile(canvas);
    if (selected === null) return false;
    const all = flattenMobileTiles(canvas);
    const index = all.findIndex(
      (entry) => entry.instanceId === selected.ref.instanceId,
    );
    if (index === -1 || index >= all.length - 1) return false;
    const rightIds = all.slice(index + 1).map((entry) => entry.instanceId);
    if (!mayCloseTiles(tab.tabId, rightIds)) return true;
    runNestedFocus(router, tab, () =>
      useEpicCanvasStore
        .getState()
        .prepareCloseCanvasTabsFocusTarget(tab.tabId, rightIds),
    );
    return true;
  }
  const target = getActiveGroupAndTab(tab.tabId);
  if (target === null || target.tabId === null) return false;
  const targetTabId = target.tabId;
  const toTheRight = target.tabInstanceIds.slice(
    target.tabInstanceIds.indexOf(targetTabId) + 1,
  );
  if (!mayCloseTiles(tab.tabId, toTheRight)) return true;
  runNestedFocus(router, tab, () =>
    useEpicCanvasStore
      .getState()
      .prepareCloseRightCanvasTabsFocusTarget(
        tab.tabId,
        target.groupId,
        targetTabId,
      ),
  );
  return true;
}

function closeAllTabsInActive(router: KeybindingRouter): boolean {
  const tab = getActiveTab(router);
  if (tab === null) return false;
  if (readEpicTabInTopLevelSplit(tab.tabId)) {
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tab.tabId];
    if (canvas === undefined) return false;
    const allIds = flattenMobileTiles(canvas).map((entry) => entry.instanceId);
    if (allIds.length === 0) return false;
    if (!mayCloseTiles(tab.tabId, allIds)) return true;
    runNestedFocus(router, tab, () =>
      useEpicCanvasStore
        .getState()
        .prepareCloseCanvasTabsFocusTarget(tab.tabId, allIds),
    );
    return true;
  }
  const target = getActiveGroupAndTab(tab.tabId);
  if (target === null) return false;
  if (!mayCloseTiles(tab.tabId, target.tabInstanceIds)) return true;
  runNestedFocus(router, tab, () =>
    useEpicCanvasStore
      .getState()
      .prepareCloseAllCanvasTabsFocusTarget(tab.tabId, target.groupId),
  );
  return true;
}

function moveTabFocus(router: KeybindingRouter, delta: number): boolean {
  const tab = getActiveTab(router);
  if (tab === null) return false;
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tab.tabId];
  if (canvas === undefined) return false;
  if (readEpicTabInTopLevelSplit(tab.tabId)) {
    const all = flattenMobileTiles(canvas);
    if (all.length === 0) return false;
    const selected = selectMobileTile(canvas);
    const currentIndex =
      selected === null
        ? 0
        : all.findIndex(
            (entry) => entry.instanceId === selected.ref.instanceId,
          );
    if (currentIndex === -1) return false;
    const next = all[(currentIndex + delta + all.length) % all.length];
    notePersonTileOpening(next.instanceId);
    runNestedFocus(router, tab, () =>
      useEpicCanvasStore
        .getState()
        .prepareSetActiveTileTabFocusTarget(
          tab.tabId,
          next.paneId,
          next.instanceId,
        ),
    );
    return true;
  }
  if (canvas.activePaneId === null) return false;
  const pane = findPaneById(canvas.root, canvas.activePaneId);
  if (pane === null || pane.tabInstanceIds.length === 0) return false;
  const idx =
    pane.activeTabId === null
      ? 0
      : pane.tabInstanceIds.indexOf(pane.activeTabId);
  if (idx === -1) return false;
  const count = pane.tabInstanceIds.length;
  const nextInstanceId = pane.tabInstanceIds[(idx + delta + count) % count];
  notePersonTileOpening(nextInstanceId);
  runNestedFocus(router, tab, () =>
    useEpicCanvasStore
      .getState()
      .prepareSetActiveTileTabFocusTarget(tab.tabId, pane.id, nextInstanceId),
  );
  return true;
}

function switchActivePaneTabByIndex(
  router: KeybindingRouter,
  index: number,
): boolean {
  const tab = getActiveTab(router);
  if (tab === null) return false;
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tab.tabId];
  if (canvas === undefined) return false;
  if (readEpicTabInTopLevelSplit(tab.tabId)) {
    const all = flattenMobileTiles(canvas);
    if (index < 0 || index >= all.length) return false;
    const next = all[index];
    notePersonTileOpening(next.instanceId);
    runNestedFocus(router, tab, () =>
      useEpicCanvasStore
        .getState()
        .prepareSetActiveTileTabFocusTarget(
          tab.tabId,
          next.paneId,
          next.instanceId,
        ),
    );
    return true;
  }
  if (canvas.activePaneId === null) return false;
  const pane = findPaneById(canvas.root, canvas.activePaneId);
  if (pane === null) return false;
  if (index < 0 || index >= pane.tabInstanceIds.length) return false;
  const nextInstanceId = pane.tabInstanceIds[index];
  notePersonTileOpening(nextInstanceId);
  runNestedFocus(router, tab, () =>
    useEpicCanvasStore
      .getState()
      .prepareSetActiveTileTabFocusTarget(tab.tabId, pane.id, nextInstanceId),
  );
  return true;
}

function openBlankTabInActiveGroup(router: KeybindingRouter): boolean {
  const tab = getActiveTab(router);
  if (tab === null) return false;
  const groupId = getActiveGroupId(tab.tabId);
  if (groupId === null) return false;
  // Reuse-if-active-is-blank is handled in the store action, so repeated
  // presses just re-focus the existing blank tab.
  runNestedFocus(router, tab, () =>
    useEpicCanvasStore
      .getState()
      .prepareOpenBlankTabInPaneFocusTarget(tab.tabId, groupId),
  );
  requestPaneOpenerFocus(tab.tabId, groupId);
  return true;
}

function splitActiveGroup(
  router: KeybindingRouter,
  axis: "horizontal" | "vertical",
): boolean {
  const tab = getActiveTab(router);
  if (tab === null || readEpicTabInTopLevelSplit(tab.tabId)) return false;
  const groupId = getActiveGroupId(tab.tabId);
  if (groupId === null) return false;
  // The new empty pane self-renders the inline opener (PaneOpener); no trigger.
  runNestedFocus(router, tab, () =>
    useEpicCanvasStore
      .getState()
      .prepareSplitPaneEmptyFocusTarget(tab.tabId, groupId, axis),
  );
  return true;
}

function splitActiveGroupRight(router: KeybindingRouter): boolean {
  const tab = getActiveTab(router);
  if (tab === null || readEpicTabInTopLevelSplit(tab.tabId)) return false;
  const groupId = getActiveGroupId(tab.tabId);
  if (groupId === null) return false;
  runNestedFocus(router, tab, () =>
    useEpicCanvasStore
      .getState()
      .prepareSplitPaneEmptyFocusTarget(tab.tabId, groupId, "horizontal"),
  );
  return true;
}

function focusGroupInDirection(
  router: KeybindingRouter,
  dir: FocusDirection,
): boolean {
  const tab = getActiveTab(router);
  if (tab === null || readEpicTabInTopLevelSplit(tab.tabId)) return false;
  const groupId = getActiveGroupId(tab.tabId);
  if (groupId === null) return false;
  if (typeof document === "undefined") return false;
  const rects = readTileRects(document);
  const active = rects.find((r) => r.id === groupId);
  if (active === undefined) return false;
  const nextId = findNeighbor(active, rects, dir);
  if (nextId === null) return false;
  const prepare = () =>
    useEpicCanvasStore
      .getState()
      .prepareSetActiveTilePaneFocusTarget(tab.tabId, nextId);
  if (router.navigateNestedFocusToPrimaryEditor === undefined) {
    runNestedFocus(router, tab, prepare);
  } else {
    router.navigateNestedFocusToPrimaryEditor(
      tab.epicId,
      tab.tabId,
      prepare,
      "user",
    );
  }
  focusGroupEditor(nextId);
  return true;
}

function focusGroupEditor(groupId: string): boolean {
  if (typeof document === "undefined") return false;
  const group = document.querySelector<HTMLElement>(groupIdSelector(groupId));
  const selectedTab = group?.querySelector<HTMLElement>(
    SELECTED_GROUP_TAB_SELECTOR,
  );
  const editor =
    findComposerOrArtifactEditor(selectedTab) ??
    findComposerOrArtifactEditor(hostedRecordForSelectedTab(selectedTab));
  if (editor === null) return false;
  editor.focus({ preventScroll: true });
  return true;
}

function findComposerOrArtifactEditor(
  scope: HTMLElement | null | undefined,
): HTMLElement | null {
  if (scope === null || scope === undefined) return null;
  return (
    scope.querySelector<HTMLElement>(PRIMARY_CHAT_COMPOSER_SELECTOR) ??
    scope.querySelector<HTMLElement>(ARTIFACT_EDITOR_SELECTOR)
  );
}

/**
 * A hosted chat's own composer/editor lives in `StableTileSurfaceHost`'s
 * plane - `selectedTab` (the pane's tab-body wrapper) only ever contains
 * `TileSurfaceSlot`'s empty geometry anchor for it. `selectedTab` still
 * carries the tab's own `data-tab-instance-id`, so no extra plumbing is
 * needed to locate the hosted record for the same instance.
 */
function hostedRecordForSelectedTab(
  selectedTab: HTMLElement | null | undefined,
): HTMLElement | null {
  const instanceId = selectedTab?.dataset.tabInstanceId;
  if (instanceId === undefined) return null;
  return findHostedTileElement(document, instanceId);
}

function focusActiveGroupEditor(router: KeybindingRouter): boolean {
  const tab = getActiveTab(router);
  if (tab !== null) {
    const target = getActiveGroupAndTab(tab.tabId);
    if (target !== null && focusGroupEditor(target.groupId)) return true;
  }
  return focusActiveComposer();
}

function groupIdSelector(groupId: string): string {
  return `[data-group-id="${cssEscape(groupId)}"]`;
}
