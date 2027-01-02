import type { NestedFocusTarget } from "@/lib/epic-nested-focus-route";
import type { TilePlacement } from "@/stores/epics/canvas/actions";
import { TRANSCRIPT_JUMP_TTL_MS } from "@/stores/chats/chat-transcript-jump-store";
import { deferDraftUntilBound } from "@/lib/drafts/defer-draft-until-bound";
import { desktopSavedTabsPending } from "@/stores/tabs/desktop-landing-admission";
import { noteNewDraftOpened } from "@/lib/drafts/new-draft-opened";
import { v4 as uuidv4 } from "uuid";
import {
  desktopLandingDraftPresentation,
  desktopLandingSends,
} from "@/lib/persist/landing-sends-port";
import type {
  NavigateOptions,
  UseNavigateResult,
} from "@tanstack/react-router";
import {
  readDraftIdFromPath,
  readActiveEpicIdFromPath,
  readActiveEpicTabIdFromPath,
} from "@/lib/routes";
import {
  SETTINGS_SECTIONS,
  type SettingsSectionId,
} from "@/lib/settings-sections";
import {
  draftTabIntent,
  existingEpicTabIntent,
  existingEpicTabIntentWithNestedFocus,
  historyTabIntent,
  newMarkedDraftTabIntent,
  openEpicTabIntent,
  settingsTabIntent,
  type EpicRouteFocus,
  type TabActivationIntent,
  type TabNavigationIntent,
} from "@/lib/tab-navigation/intents";
import {
  buildNestedFocusSearchPatch,
  parseNestedFocusTargetFromSearch,
} from "@/lib/epic-nested-focus-route";
import {
  commitWithoutNavigation,
  MANUAL_TILE_OPEN,
  openTileReportingPlacement,
} from "@/lib/canvas/tile-open/open-tile";
import { hasRestoredTabs } from "@/lib/has-restored-tabs";
import { isWebApp } from "@/lib/mobile-app";
import {
  resolveTabIdForEpic,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import {
  isOpenLandingDraft,
  replacedSiblingId,
  resumableLandingDraftId,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { tabRouteOptions } from "@/stores/tabs/registry";
import { useLandingPanelStore } from "@/stores/home/landing-panel-store";
import {
  tabCommandCoordinator,
  type CoordinatedTabActivation,
  type CoordinatedTabActivationTarget,
  type PairTabsCommand,
} from "@/stores/tabs/tab-command-coordinator";
import { useTabsStore } from "@/stores/tabs/store";
import {
  findStripItemForRef,
  flattenStripItemRefs,
  tabRefKey,
  type PersistedTabStripLayout,
} from "@/stores/tabs/layout";
import type { TabRef } from "@/stores/tabs/types";
import {
  isRouteBookkeepingState,
  ROUTE_BOOKKEEPING_KEY,
} from "@/lib/tab-navigation/route-bookkeeping";
import { normalizeEpicFocusSearch } from "@/routes/epic-route-search";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import { isMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import {
  parseSystemTabOverlayView,
  withOverlayCleared,
  type SystemOverlayParamKey,
} from "@/lib/system-tab-overlay-search";
import {
  areSystemModalsAvailable,
  noteSystemModalRequest,
} from "@/stores/tabs/system-tab-modal-bridge";
import { useHistorySearchStore } from "@/stores/home/history-search-store";
import { appliedClearCount } from "@/lib/persist/preference-storage";
import {
  clearHistorySearchParams,
  historySearchToParams,
  parseHistorySearch,
} from "@/lib/history-search";
import {
  historyStamp,
  isStaleHistory,
  type HistoryStamp,
} from "@/lib/history-search-admission";
import { revealSandboxesSetup } from "@/lib/settings-search/reveal-sandboxes-setup";
import { useHostsPageStore } from "@/stores/settings/hosts-page-store";
import { openRetiredLayout } from "@/stores/settings/appearance-page-store";
import {
  askAddressedPage,
  retireAskedAccount,
  standingAsk,
} from "@/stores/settings/settings-scope-store";
import {
  ACCOUNT_PARAM,
  addressAccount,
  addressedPage,
  addressedPath,
} from "@/lib/settings/account-address";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";

export {
  completeEpicMigrationIntent,
  draftTabIntent,
  existingEpicTabIntent,
  existingEpicTabIntentWithNestedFocus,
  historyTabIntent,
  newDraftTabIntent,
  openEpicFromListIntent,
  openExactEpicTabIntent,
  openEpicTabIntent,
  openPhaseMigrationIntent,
  promoteHistoryTabIntent,
  promoteSettingsTabIntent,
  resourceEpicTabIntent,
  settingsTabIntent,
  type EpicRouteFocus,
  type EpicPostResolvePreparation,
  type TabActivationIntent,
  type TabNavigationIntent,
} from "@/lib/tab-navigation/intents";

type NavigateFn = UseNavigateResult<string>;
type HistoryAction = "PUSH" | "REPLACE" | "BACK" | "FORWARD" | "GO";

function isHistoryStepAction(action: HistoryAction): boolean {
  return action === "BACK" || action === "FORWARD" || action === "GO";
}
type CorrectionKind = "repair-replace" | "external-replace" | "landing-replace";

export type TabNavigationDestination =
  | { readonly kind: "tab"; readonly refKey: string }
  | { readonly kind: "route"; readonly pathname: string };

export interface TabNavigationEnvelope {
  readonly sessionId: string;
  readonly token: string;
  readonly serial: number;
  readonly destination: TabNavigationDestination;
  /** Compatibility projection for diagnostics and older entry-shape assertions. */
  readonly targetRefKey: string;
  readonly intentKind:
    | "activate-push"
    | "focus-replace"
    | "repair-replace"
    | "external-replace"
    | "landing-replace";
}

export interface TabNavigationLocation {
  readonly pathname: string;
  readonly state: unknown;
  readonly search: Readonly<Record<string, unknown>> | undefined;
  /** Without its `#`. Only a page's address that asks for a row reads it. */
  readonly hash?: string;
}

export type TabNavigationOptions = Pick<
  NavigateOptions,
  "replace" | "search"
> & {
  /** Rejected before navigate runs, including a superseded hydration queue entry. */
  readonly onRejected?: (error: Error) => void;
};

let queuedRecordPlacement: {
  readonly tabId: string;
  readonly focusedAt: number | undefined;
  readonly chatId: string | undefined;
  readonly onPlacement: (placement: TilePlacement) => void;
  readonly dispose: () => void;
} | null = null;

function cancelRecordPlacement(): void {
  queuedRecordPlacement?.dispose();
  queuedRecordPlacement = null;
}

export function reportRecordPlacement(
  tabId: string,
  focusedAt: number | undefined,
  chatId: string | undefined,
  placement: TilePlacement,
): void {
  const queued = queuedRecordPlacement;
  if (
    queued?.tabId !== tabId ||
    queued.focusedAt !== focusedAt ||
    queued.chatId !== chatId
  )
    return;
  cancelRecordPlacement();
  queued.onPlacement(placement);
}

function awaitRecordPlacement(
  requested: TabActivationIntent,
  resolved: TabNavigationIntent,
): void {
  if (
    requested.kind !== "open-epic" ||
    requested.preparation?.kind !== "await-record" ||
    resolved.kind !== "epic"
  )
    return;

  const { tabId } = resolved;
  const stop = useEpicCanvasStore.subscribe(({ openTabOrder }) => {
    if (!openTabOrder.includes(tabId)) cancelRecordPlacement();
  });
  const timer = setTimeout(cancelRecordPlacement, TRANSCRIPT_JUMP_TTL_MS);
  queuedRecordPlacement = {
    tabId,
    focusedAt: resolved.focus.focusedAt,
    chatId: resolved.focus.focusArtifactId,
    onPlacement: requested.preparation.onPlacement,
    dispose: () => {
      stop();
      clearTimeout(timer);
    },
  };
}

export interface TabNavigationDiagnostics {
  readonly pendingTokenCount: number;
  readonly repairCount: number;
  readonly authoritySerial: number;
  readonly sessionId: string;
  readonly resolutionFailure: boolean;
}

export interface TabNavigationResolutionFailure {
  readonly key: string | null;
  readonly pathname: string;
}

export type TabNavigationLocationReader = () => TabNavigationLocation;

interface RepairRoute {
  readonly intent: TabNavigationIntent;
  readonly committedSearch: Readonly<Record<string, unknown>> | undefined;
}

interface PreparedDraftSwap {
  readonly draftId: string;
  readonly epicId: string;
  readonly epicTabId: string;
  readonly epicName: string | undefined;
}

interface PreparedPairRestore {
  readonly splitId: string;
  readonly left: TabRef;
  readonly right: TabRef;
  readonly priorRef: TabRef;
  readonly focusedRef: TabRef;
}

interface PendingNavigation {
  readonly envelope: TabNavigationEnvelope;
  readonly destination: TabNavigationDestination;
  readonly expectedRef: TabRef | null;
  readonly intent: TabNavigationIntent | null;
  readonly routeOptions: NavigateOptions;
  readonly historyOriginStamp: HistoryStamp | null;
  readonly activation: CoordinatedTabActivation | null;
  readonly reportPlacement?: (() => void) | undefined;
  readonly preparedSwap: PreparedDraftSwap | null;
  readonly preparedPair: PreparedPairRestore | null;
  readonly correctionKind: CorrectionKind | null;
  readonly correctionAttempt: 0 | 1;
  readonly correctionKey: string | null;
  placementCommitted: boolean;
}

interface QueuedActivation {
  readonly navigate: NavigateFn;
  readonly intent: TabActivationIntent;
  readonly options: TabNavigationOptions | undefined;
}

interface QueuedExternal {
  readonly location: TabNavigationLocation;
  readonly key: string | null;
  readonly preserveStartupFocus: boolean;
  readonly navigate: NavigateFn;
}

interface RoutedTabTarget {
  readonly ref: TabRef;
  readonly epicId: string | null;
}

interface BackingNavigation {
  readonly destination: TabNavigationDestination;
  readonly intent: TabNavigationIntent | null;
  readonly ref: TabRef | null;
  readonly options: NavigateOptions;
  readonly reportPlacement?: PendingNavigation["reportPlacement"];
}

interface CorrectionRequest {
  readonly navigation: BackingNavigation;
  readonly kind: CorrectionKind;
  readonly attempt: 0 | 1;
  readonly correctionKey: string;
  readonly historyOriginStamp: HistoryStamp | null | undefined;
}

const HISTORY_ENVELOPE_KEY = "__traycerTabNavigation";
const DEFAULT_HISTORY_TAB_NAME = "History";
const DEFAULT_SETTINGS_TAB_NAME = "Settings";
const SETTINGS_PATH_PREFIX = "/settings";
const LEGACY_SERVICE_PATH = "/settings/service";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function locationKey(state: unknown): string | null {
  if (!isRecord(state)) return null;
  const routerKey = state.__TSR_key;
  if (typeof routerKey === "string") return routerKey;
  const legacyKey = state.key;
  return typeof legacyKey === "string" ? legacyKey : null;
}

function destinationFromValue(value: unknown): TabNavigationDestination | null {
  if (!isRecord(value)) return null;
  if (value.kind === "tab") {
    const refKey = value.refKey;
    return typeof refKey === "string" && refKey.length > 0
      ? { kind: "tab", refKey }
      : null;
  }
  if (value.kind === "route") {
    const pathname = value.pathname;
    return typeof pathname === "string" && pathname.startsWith("/")
      ? { kind: "route", pathname }
      : null;
  }
  return null;
}

function intentKindFromValue(
  value: unknown,
): TabNavigationEnvelope["intentKind"] | null {
  switch (value) {
    case "activate-push":
    case "focus-replace":
    case "repair-replace":
    case "external-replace":
    case "landing-replace":
      return value;
    default:
      return null;
  }
}

function envelopeFromState(state: unknown): TabNavigationEnvelope | null {
  if (!isRecord(state)) return null;
  const value = state[HISTORY_ENVELOPE_KEY];
  if (!isRecord(value)) return null;
  const sessionId = value.sessionId;
  const token = value.token;
  const serial = value.serial;
  const destination = destinationFromValue(value.destination);
  const targetRefKey = value.targetRefKey;
  const intentKind = intentKindFromValue(value.intentKind);
  if (typeof sessionId !== "string" || sessionId.length === 0) return null;
  if (typeof token !== "string" || token.length === 0) return null;
  if (!Number.isSafeInteger(serial) || Number(serial) < 0) return null;
  if (destination === null) return null;
  if (typeof targetRefKey !== "string" || targetRefKey.length === 0) {
    return null;
  }
  if (intentKind === null) return null;
  return {
    sessionId,
    token,
    serial: Number(serial),
    destination,
    targetRefKey,
    intentKind,
  };
}

function intentRef(intent: TabNavigationIntent): TabRef {
  switch (intent.kind) {
    case "epic":
      return { kind: "epic", id: intent.tabId };
    case "draft":
      return { kind: "draft", id: intent.draftId };
    case "history":
      return { kind: "history", id: "history" };
    case "settings":
      return { kind: "settings", id: "settings" };
    case "sample-workspace":
      return { kind: "sample-workspace", id: "sample-workspace" };
  }
}

function refsEqual(left: TabRef | null, right: TabRef): boolean {
  return left !== null && tabRefKey(left) === tabRefKey(right);
}

function currentLayout(): PersistedTabStripLayout {
  const state = useTabsStore.getState();
  return {
    version: 2,
    items: state.items,
    activeItemId: state.activeItemId,
    systemTabs: state.systemTabs,
    activationHistory: state.activationHistory,
  };
}

function backingRefOfLayout(layout: PersistedTabStripLayout): TabRef | null {
  const active = layout.items.find((item) => item.id === layout.activeItemId);
  if (active === undefined) return null;
  if (active.kind === "tab") return active.ref;
  const side = active.routeBackingSide === "left" ? active.left : active.right;
  return side.kind === "tab" ? side.ref : null;
}

/**
 * The ref the active item is FOCUSED on, which is what an activation of that
 * ref would already have produced. It differs from `backingRefOfLayout` in
 * exactly one state - a split focused on its EMPTY side, where the route is
 * still backed by the populated one - and there an activation is a real move,
 * not a no-op.
 */
function focusedRefOfLayout(layout: PersistedTabStripLayout): TabRef | null {
  const active = layout.items.find((item) => item.id === layout.activeItemId);
  if (active === undefined) return null;
  if (active.kind === "tab") return active.ref;
  const side = active.focusedSide === "left" ? active.left : active.right;
  return side.kind === "tab" ? side.ref : null;
}

function activeItemContainsRef(
  layout: PersistedTabStripLayout,
  ref: TabRef,
): boolean {
  const active = layout.items.find((item) => item.id === layout.activeItemId);
  if (active === undefined) return false;
  if (active.kind === "tab") return refsEqual(active.ref, ref);
  return flattenStripItemRefs(active).some((candidate) =>
    refsEqual(candidate, ref),
  );
}

function activeEmptyFocusKeepsBackingRef(ref: TabRef): boolean {
  const layout = currentLayout();
  const active = layout.items.find((item) => item.id === layout.activeItemId);
  if (active?.kind !== "split") return false;
  const focused = active.focusedSide === "left" ? active.left : active.right;
  if (focused.kind === "tab") return false;
  return refsEqual(backingRefOfLayout(layout), ref);
}

function isSettingsPath(pathname: string): boolean {
  return (
    pathname === SETTINGS_PATH_PREFIX ||
    pathname === `${SETTINGS_PATH_PREFIX}/` ||
    pathname.startsWith(`${SETTINGS_PATH_PREFIX}/`)
  );
}

function isHistoryPath(pathname: string): boolean {
  return pathname === "/epics" || pathname === "/epics/";
}

function isLandingPath(pathname: string): boolean {
  return pathname === "/" || pathname === "/onboarding";
}

/**
 * Whether a system modal (Settings, History) opened on a wide window while
 * `pathname` shows REPLACES it with the page beneath and the modal over that,
 * instead of opening over it: the phone's Settings and History pages, the
 * landing, and the signed-out quit surface handing off once admitted are no
 * page to keep under the modal. A Settings or History tab the person opened
 * (`systemTabHeldAsTab`) is a page like any other.
 */
export function systemModalReplacesPath(pathname: string): boolean {
  return (
    (isSettingsPath(pathname) && !systemTabHeldAsTab("settings")) ||
    (isHistoryPath(pathname) && !systemTabHeldAsTab("history")) ||
    isLandingPath(pathname) ||
    pathname === "/when-you-quit"
  );
}

export function settingsSectionFromPath(
  pathname: string | null,
): SettingsSectionId {
  if (pathname === null) return "general";
  if (pathname === LEGACY_SERVICE_PATH) return "host";
  const match = SETTINGS_SECTIONS.find(
    (section) => `${SETTINGS_PATH_PREFIX}/${section.id}` === pathname,
  );
  return match === undefined ? "general" : match.id;
}

function routedTabTarget(pathname: string): RoutedTabTarget | null {
  if (pathname === "/sample-workspace")
    return {
      ref: { kind: "sample-workspace", id: "sample-workspace" },
      epicId: null,
    };
  const epicId = readActiveEpicIdFromPath(pathname);
  const epicTabId = readActiveEpicTabIdFromPath(pathname);
  if (epicId !== null && epicTabId !== null) {
    return { ref: { kind: "epic", id: epicTabId }, epicId };
  }
  const draftId = readDraftIdFromPath(pathname);
  if (draftId !== null) {
    return { ref: { kind: "draft", id: draftId }, epicId: null };
  }
  if (isSettingsPath(pathname)) {
    return { ref: { kind: "settings", id: "settings" }, epicId: null };
  }
  if (isHistoryPath(pathname)) {
    return { ref: { kind: "history", id: "history" }, epicId: null };
  }
  return null;
}

function isOpenLandingDraftId(draftId: string): boolean {
  return useLandingDraftStore
    .getState()
    .drafts.some((draft) => draft.id === draftId && isOpenLandingDraft(draft));
}

function intentForRef(
  ref: TabRef,
  pathname: string,
  search: Readonly<Record<string, unknown>> | undefined,
): TabNavigationIntent | null {
  if (ref.kind === "epic") {
    const tab = useEpicCanvasStore.getState().tabsById[ref.id];
    if (tab === undefined || tab.epicId.length === 0) return null;
    const normalizedSearch = normalizeEpicFocusSearch(search ?? {});
    return existingEpicTabIntentWithNestedFocus({
      epicId: tab.epicId,
      tabId: tab.tabId,
      focus: {
        focusedAt: normalizedSearch.focusedAt,
        focusArtifactId: normalizedSearch.focusArtifactId,
        focusAgentPublicId: normalizedSearch.focusAgentPublicId,
        focusThreadId: normalizedSearch.focusThreadId,
        migrationSource: normalizedSearch.migrationSource,
      },
      nestedFocus: parseNestedFocusTargetFromSearch(search ?? {}),
    });
  }
  if (ref.kind === "draft") {
    return isOpenLandingDraftId(ref.id) ? draftTabIntent(ref.id) : null;
  }
  if (ref.kind === "history") return historyTabIntent();
  if (ref.kind === "sample-workspace") return { kind: "sample-workspace" };
  return settingsTabIntent(settingsSectionFromPath(pathname));
}

/**
 * The pathname `intentForRef` should read when deriving an intent from the REF
 * alone - the tab's own route, never whatever the caller happens to be looking
 * at. Settings keeps view state in its path (the section), and the strip
 * remembers it; every other kind derives its intent from the ref and its
 * source store, so the pathname it is handed is inert.
 */
function refOwnPathname(ref: TabRef): string {
  if (ref.kind !== "settings") return "/";
  const tab = useTabsStore.getState().systemTabs.settings;
  const lastPath = tab === null ? null : tab.lastPath;
  // Same guard the settings kind module applies before reading a section off a
  // remembered path: one that is not a settings path names no section.
  return lastPath !== null && isSettingsPath(lastPath)
    ? lastPath
    : SETTINGS_PATH_PREFIX;
}

function destinationForRef(ref: TabRef): TabNavigationDestination {
  return { kind: "tab", refKey: tabRefKey(ref) };
}

function destinationKey(destination: TabNavigationDestination): string {
  return destination.kind === "tab"
    ? destination.refKey
    : `route:${destination.pathname}`;
}

function destinationMatches(
  destination: TabNavigationDestination,
  location: TabNavigationLocation,
): boolean {
  if (destination.kind === "route") {
    return location.pathname === destination.pathname;
  }
  const target = routedTabTarget(location.pathname);
  if (target === null || tabRefKey(target.ref) !== destination.refKey) {
    return false;
  }
  if (target.ref.kind !== "epic") return true;
  const tab = useEpicCanvasStore.getState().tabsById[target.ref.id];
  return tab === undefined || tab.epicId === target.epicId;
}

function refIsMaterialized(ref: TabRef): boolean {
  if (ref.kind === "epic") {
    return useEpicCanvasStore.getState().tabsById[ref.id] !== undefined;
  }
  if (ref.kind === "draft") {
    return isOpenLandingDraftId(ref.id);
  }
  if (ref.kind === "sample-workspace")
    return findStripItemForRef(currentLayout(), ref) !== null;
  return useTabsStore.getState().systemTabs[ref.kind] !== null;
}

function pendingDestinationMatches(
  pending: PendingNavigation,
  location: TabNavigationLocation,
): boolean {
  if (!destinationMatches(pending.destination, location)) return false;
  if (pending.expectedRef === null || pending.preparedSwap !== null)
    return true;
  return refIsMaterialized(pending.expectedRef);
}

function currentBackingMatches(destination: TabNavigationDestination): boolean {
  if (destination.kind === "route") return isLandingPath(destination.pathname);
  const ref = backingRefOfLayout(currentLayout());
  return ref !== null && tabRefKey(ref) === destination.refKey;
}

function hasHistoryStamp(
  location: { readonly state: unknown } | undefined,
): boolean {
  return (
    location !== undefined &&
    isRecord(location.state) &&
    "historySearchScope" in location.state
  );
}

function originHistoryStamp(
  intent: TabNavigationIntent | null,
  routeOptions: NavigateOptions,
): HistoryStamp | null {
  return intent?.kind === "history" || routeOptions.to === "/epics"
    ? historyStamp()
    : null;
}

function applyEnvelope(
  options: NavigateOptions,
  envelope: TabNavigationEnvelope,
  originStamp: HistoryStamp | null,
): NavigateOptions {
  const stamp =
    options.to === "/epics" ? (originStamp ?? historyStamp()) : undefined;
  return {
    ...options,
    state: (previous) => ({
      ...previous,
      ...(stamp ?? {}),
      [ROUTE_BOOKKEEPING_KEY]: undefined,
      [HISTORY_ENVELOPE_KEY]: envelope,
    }),
  };
}

function locationIdentity(location: TabNavigationLocation): string {
  return locationKey(location.state) ?? `path:${location.pathname}`;
}

function sameQueuedLocation(
  queued: QueuedExternal,
  current: TabNavigationLocation,
): boolean {
  const currentKey = locationKey(current.state);
  if (queued.key !== null || currentKey !== null)
    return queued.key === currentKey;
  return queued.location.pathname === current.pathname;
}

/**
 * Whether Settings and History show as modals rather than routed pages: on a
 * window wider than a phone, once the app is up past the host-readiness gate
 * (`areSystemModalsAvailable`). A gated startup keeps the routed pages, the
 * form of Settings the gate lets through.
 */
export function systemModalsShowAsModals(): boolean {
  return !isMobileViewport() && areSystemModalsAvailable();
}

/**
 * Whether this window holds the `kind` tab the person opened from its modal
 * ("Open as a tab"). That tab is `kind`'s form on every width: opening `kind`
 * selects it, and its route shows it rather than the modal.
 */
export function systemTabHeldAsTab(kind: SystemModalKind): boolean {
  return useTabsStore.getState().systemTabs[kind]?.openedAsTab === true;
}

export function systemShowsAsModal(kind: SystemModalKind): boolean {
  return systemModalsShowAsModals() && !systemTabHeldAsTab(kind);
}

/**
 * Removes the `kind` tab, a split's pane included (the split collapses to its
 * other side): a wide window shows Settings and History as modals, so a page
 * of either it still holds (restored from the phone width, or from a gated
 * startup) is dropped. Never called for a tab the person opened as one.
 */
export function dropSystemTab(kind: SystemModalKind): void {
  if (!tabCommandCoordinator.closeRef({ kind, id: kind }))
    useTabsStore.getState().closeSystemTab(kind);
}

export type SystemModalKind = "settings" | "history";

const SYSTEM_MODAL_FLAG = {
  settings: "settingsOverlay",
  history: "historyOverlay",
} as const satisfies Record<SystemModalKind, SystemOverlayParamKey>;

function onlySystemOverlayChanged(
  previous: TabNavigationLocation | null,
  next: TabNavigationLocation,
): boolean {
  if (previous?.pathname !== next.pathname) return false;
  const before = parseSystemTabOverlayView(previous.search);
  const after = parseSystemTabOverlayView(next.search);
  if (
    before.settingsOverlay === after.settingsOverlay &&
    before.historyOverlay === after.historyOverlay
  )
    return false;
  return (
    stableSearchKey(withOverlayCleared(previous.search ?? {})) ===
    stableSearchKey(withOverlayCleared(next.search ?? {}))
  );
}

function stableSearchKey(search: Readonly<Record<string, unknown>>): string {
  return JSON.stringify(
    Object.keys(search)
      .filter((key) => search[key] !== undefined)
      .sort()
      .map((key) => [key, search[key]]),
  );
}

/**
 * `search` (a route's own search option: kept, reduced or replaced) with the
 * `kind` modal open over it and no other overlay.
 */
function withSystemModal(
  kind: SystemModalKind,
  search: NavigateOptions["search"],
): NavigateOptions["search"] {
  return (prev: Readonly<Record<string, unknown>>) => ({
    ...withOverlayCleared(routeSearch(search, prev)),
    [SYSTEM_MODAL_FLAG[kind]]: true,
  });
}

/**
 * Sets what the modal replacing the Settings or History page at `location`
 * shows (Settings' section; History's search), and returns which
 * modal that is. Done before any navigation, so what the page itself keeps as
 * it unmounts (History's typed but unwritten query) lands after it.
 */
export function prepareSystemPageModal(
  location: TabNavigationLocation,
): SystemModalKind {
  if (isHistoryPath(location.pathname)) {
    seedHistoryModalFrom(
      isStaleHistory(location, undefined) ? undefined : location.search,
    );
    return "history";
  }
  useSettingsSectionStore
    .getState()
    .setSection(settingsSectionFromPath(location.pathname));
  return "settings";
}

/**
 * Selects the tab a retired settings page became. Both the phone page and the
 * wide-window modal start at its committed redirect. Internal activations
 * spread the previous entry's state, so neither those nor a history step should
 * replay its one-shot tab hint.
 */
function applyRetiredSectionHint(location: TabNavigationLocation): void {
  const { pathname, state } = location;
  if (!isRecord(state) || HISTORY_ENVELOPE_KEY in state) return;
  if (pathname === "/settings/sandboxes" && state.retiredMachineSetup === true)
    revealSandboxesSetup();
  if (pathname !== "/settings/host") return;
  const tab = state.retiredHostTab;
  if (tab !== "diagnostics") return;
  const hosts = useHostsPageStore.getState();
  hosts.selectTab(tab);
  if (isMobileViewport()) hosts.openMobileDetail();
}

/** The system modal `search` has open, if any. */
function openSystemModal(
  search: Readonly<Record<string, unknown>> | undefined,
): SystemModalKind | null {
  const view = parseSystemTabOverlayView(search);
  if (view.settingsOverlay) return "settings";
  if (view.historyOverlay) return "history";
  return null;
}

/**
 * A `/epics` link's search, carried into the History modal: the page reads it
 * from its URL, the modal from its store. A link with none, or with only the
 * retired `historyScope`, keeps the search the modal remembers.
 */
function seedHistoryModalFrom(
  search: Readonly<Record<string, unknown>> | undefined,
): void {
  const params = search ?? {};
  if (
    Object.keys(params).some(
      (key) => key.startsWith("history") && key !== "historyScope",
    )
  )
    useHistorySearchStore.getState().update(parseHistorySearch(params));
}

/** The search a navigation with `search` lands on, from `prev`. */
function routeSearch(
  search: NavigateOptions["search"],
  prev: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  if (search === undefined) return {};
  if (search === true) return prev;
  if (typeof search === "function") return search(prev);
  return search;
}

function systemActivationTarget(
  intent: Extract<
    TabActivationIntent,
    {
      kind: "history" | "settings" | "promote-settings" | "promote-history";
    }
  >,
): CoordinatedTabActivationTarget {
  if (intent.kind === "history" || intent.kind === "promote-history") {
    return {
      kind: "system",
      systemKind: "history",
      name: DEFAULT_HISTORY_TAB_NAME,
      lastPath: "/epics",
      ...(intent.kind === "promote-history"
        ? { openedAsTab: true as const }
        : {}),
    };
  }
  return {
    kind: "system",
    systemKind: "settings",
    name: DEFAULT_SETTINGS_TAB_NAME,
    lastPath: `/settings/${intent.section}`,
    ...(intent.kind === "promote-settings"
      ? { openedAsTab: true as const }
      : {}),
  };
}

export function openOrFocusEpicIntent(input: {
  readonly epicId: string;
  readonly focus: EpicRouteFocus | undefined;
}): Extract<TabActivationIntent, { kind: "open-epic" }> {
  return openEpicTabIntent(input);
}

export class TabNavigationController {
  private sessionId = uuidv4();
  private clock = 0;
  private authoritySerial = 0;
  private repairCount = 0;
  private hydrationReady = false;
  private currentLocation: TabNavigationLocation | null = null;
  private lastObservedKey: string | null = null;
  private locationReader: TabNavigationLocationReader | null = null;
  private navigator: NavigateFn | null = null;
  private queuedActivation: QueuedActivation | null = null;
  private queuedExternal: QueuedExternal | null = null;
  /** Set around a rewrite of the current entry's state, which is no visit. */
  private rewritingEntry = false;
  private resolutionFailure: TabNavigationResolutionFailure | null = null;
  private readonly pending = new Map<string, PendingNavigation>();
  private readonly latestRouteByRef = new Map<string, RepairRoute>();
  private stopHistoryClears: (() => void) | undefined;
  private readonly correctionKeys = new Set<string>();
  private readonly failureListeners = new Set<() => void>();
  private readonly hydrationListeners = new Set<() => void>();

  activate(
    navigate: NavigateFn,
    intent: TabActivationIntent,
    options: TabNavigationOptions | undefined,
  ): boolean {
    if (
      intent.kind === "new-draft" &&
      deferDraftUntilBound(() => this.activate(navigate, intent, options))
    )
      return true;
    this.navigator = navigate;
    if (!this.hydrationReady) {
      const superseded = this.queuedActivation;
      this.queuedActivation = { navigate, intent, options };
      superseded?.options?.onRejected?.(
        new Error("Another task was opened before this task could open."),
      );
      return true;
    }
    const accepted = this.executeActivation(navigate, intent, options, false);
    if (!accepted) {
      options?.onRejected?.(
        new Error("The task could not be opened. Try again."),
      );
    }
    return accepted;
  }

  /** Start a new task from a held landing route without queuing an activation. */
  activatePendingLandingNewTask(navigate: NavigateFn): boolean {
    if (!this.hydrationReady) return false;
    this.navigator = navigate;
    return this.executeActivation(
      navigate,
      newMarkedDraftTabIntent(),
      { replace: true },
      true,
    );
  }

  /**
   * Commits a structural pair while the navigation controller still has the
   * pre-pair selection. The ordinary activation path deliberately samples the
   * layout itself; doing that after `pairTabs` would turn a cross-item visit
   * into a focus-replace and make Back skip the original item.
   */
  activatePreparedPair(
    navigate: NavigateFn,
    command: PairTabsCommand,
    intent: TabActivationIntent,
    options: TabNavigationOptions | undefined,
  ): boolean {
    this.navigator = navigate;
    if (!this.hydrationReady) {
      options?.onRejected?.(
        new Error("The tabs could not be paired. Try again."),
      );
      return false;
    }
    const layoutBefore = currentLayout();
    const focusedRef = command.focusedRef;
    const prepared = this.prepareEpicTarget(intent, focusedRef);
    const canonical = this.canonicalIntent(intent, focusedRef, prepared.target);
    if (canonical === null) {
      options?.onRejected?.(
        new Error("The tabs could not be paired. Try again."),
      );
      return false;
    }
    const priorRef = backingRefOfLayout(layoutBefore);
    if (priorRef === null || !tabCommandCoordinator.pairTabs(command)) {
      options?.onRejected?.(
        new Error("The tabs could not be paired. Try again."),
      );
      return false;
    }
    const replace =
      options?.replace === true ||
      activeItemContainsRef(layoutBefore, focusedRef);
    const search = this.activationSearch(
      canonical,
      focusedRef,
      options?.search,
    );
    this.supersedeAll(null);
    const envelope = this.createAuthorityEnvelope(
      destinationForRef(focusedRef),
      replace ? "focus-replace" : "activate-push",
    );
    const routeOptions = {
      ...tabRouteOptions(canonical),
      ...(search === undefined ? {} : { search }),
      replace,
    } satisfies NavigateOptions;
    const pending: PendingNavigation = {
      envelope,
      destination: envelope.destination,
      expectedRef: focusedRef,
      intent: canonical,
      routeOptions,
      historyOriginStamp: originHistoryStamp(canonical, routeOptions),
      activation: null,
      reportPlacement: prepared.report,
      preparedSwap: null,
      preparedPair: {
        splitId: command.splitId,
        left: command.left,
        right: command.right,
        priorRef,
        focusedRef,
      },
      correctionKind: null,
      correctionAttempt: 0,
      correctionKey: null,
      placementCommitted: true,
    };
    this.issueUserNavigation(navigate, pending);
    return true;
  }

  observeLocation(
    location: TabNavigationLocation,
    action: HistoryAction,
    navigate: NavigateFn,
  ): void {
    if (isHistoryPath(location.pathname) && isStaleHistory(location, undefined))
      return;
    this.navigator = navigate;
    const previous = this.currentLocation;
    this.currentLocation = location;
    this.clearResolutionFailureFor(location);
    const key = locationKey(location.state);
    this.lastObservedKey = key;
    if (this.rewritingEntry) return;

    if (!this.hydrationReady) {
      this.establishExternalAuthority();
      this.queuedExternal = {
        location,
        key,
        preserveStartupFocus: false,
        navigate,
      };
      return;
    }

    if (isHistoryStepAction(action)) {
      this.establishExternalAuthority();
      this.resolveExternalLocation(location, false, true, navigate);
      return;
    }

    // Opening or closing a system modal over the page changes only its flag:
    // the page, its tab and the focused pane stay what they were, so the
    // commit is not a visit to resolve.
    if (onlySystemOverlayChanged(previous, location)) return;

    // Bookkeeping commits carry no activation envelope, so they must be told
    // apart BEFORE the external split - and a bookkeeping replace of an entry
    // that carried an envelope inherits that stale envelope through its
    // `state` spread, so this check also has to precede envelope matching.
    if (isRouteBookkeepingState(location.state)) {
      this.resolveBookkeepingLocation(location, navigate);
      return;
    }

    const envelope = envelopeFromState(location.state);
    if (envelope === null || envelope.sessionId !== this.sessionId) {
      this.establishExternalAuthority();
      this.resolveExternalLocation(location, false, false, navigate);
      return;
    }

    const pending = this.pending.get(envelope.token);
    if (pending !== undefined) {
      if (pendingDestinationMatches(pending, location)) {
        this.acknowledge(pending, location, navigate);
        return;
      }
      this.establishExternalAuthority();
      this.resolveExternalLocation(location, false, false, navigate);
      return;
    }

    if (envelope.serial < this.authoritySerial) {
      this.repairStaleLocation(location, navigate);
      return;
    }
    if (envelope.serial === this.authoritySerial) {
      if (
        destinationMatches(envelope.destination, location) &&
        currentBackingMatches(envelope.destination)
      ) {
        this.refreshCurrentAuthorityRoute(location, envelope.destination);
        return;
      }
      this.establishExternalAuthority();
      this.resolveExternalLocation(location, false, false, navigate);
      return;
    }

    this.establishExternalAuthority();
    this.resolveExternalLocation(location, false, false, navigate);
  }

  /** Clears pre-replay history tracking when the restored route replaces the startup entry. */
  noteRestoredRouteReplay(): void {
    this.lastObservedKey = null;
    this.queuedExternal = null;
  }

  private hasPreHydrationNavigationAt(
    location: TabNavigationLocation,
  ): boolean {
    return (
      !this.hydrationReady &&
      this.queuedExternal !== null &&
      !this.queuedExternal.preserveStartupFocus &&
      sameQueuedLocation(this.queuedExternal, location)
    );
  }

  /** A sibling Send can rekey the selected tab without a navigation.
   * Replace its history entry without activating a tab or stealing a pending visit. */
  followKeptDraftRoutes(): () => void {
    return useTabsStore.subscribe((next, previous) => {
      if (
        next.items === previous.items ||
        !this.hydrationReady ||
        this.pending.size > 0
      )
        return;
      const from = backingRefOfLayout(previous);
      const to = backingRefOfLayout(next);
      if (from?.kind !== "draft" || to?.kind !== "draft" || from.id === to.id)
        return;
      const row = useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === to.id);
      if (!row || replacedSiblingId(row) !== from.id) return;
      const location = this.readCurrentLocation();
      if (
        !location ||
        !this.navigator ||
        readDraftIdFromPath(location.pathname) !== from.id
      )
        return;
      const backing = this.backingNavigation();
      if (!refsEqual(backing.ref, to)) return;
      this.issueCorrection(this.navigator, {
        navigation: {
          ...backing,
          options: { ...backing.options, search: true },
        },
        kind: "repair-replace",
        attempt: 0,
        correctionKey: locationIdentity(location),
        historyOriginStamp: undefined,
      });
    });
  }

  synchronizeInitialLocation(): void {
    const location = this.readCurrentLocation();
    const navigate = this.navigator;
    if (location === null || navigate === null) return;
    const key = locationKey(location.state);
    const previousKey = this.lastObservedKey;
    const synchronizationOnly =
      previousKey !== null && key !== null && previousKey === key;
    const preserveStartupFocus =
      (previousKey === null || synchronizationOnly) &&
      !this.hasPreHydrationNavigationAt(location);
    this.currentLocation = location;
    this.lastObservedKey = key;
    if (!this.hydrationReady) {
      if (!synchronizationOnly) this.establishExternalAuthority();
      this.queuedExternal = {
        location,
        key,
        preserveStartupFocus,
        navigate,
      };
      return;
    }
    if (this.takeFrontTabAddress(location, navigate)) return;
    const envelope = envelopeFromState(location.state);
    if (
      synchronizationOnly &&
      (envelope === null || envelope.sessionId !== this.sessionId)
    ) {
      this.resolveExternalLocation(location, true, false, navigate);
      return;
    }
    this.classifySynchronizedLocation(location, preserveStartupFocus, navigate);
  }

  /**
   * The website arriving at its bare address, by opening there or by a sign-in
   * there, shows its saved tabs: the address bar takes the address of the one
   * in front. With none, the route itself moves on. The desktop app replays its
   * own route, and the phone app draws no address.
   */
  private takeFrontTabAddress(
    location: TabNavigationLocation,
    navigate: NavigateFn,
  ): boolean {
    if (
      !isWebApp() ||
      location.pathname !== "/" ||
      backingRefOfLayout(currentLayout()) === null
    ) {
      return false;
    }
    this.issueLandingCorrection(location, navigate);
    return true;
  }

  setHydrationReady(
    ready: boolean,
    navigate: NavigateFn,
    deferCurrentLocation: boolean,
  ): void {
    this.navigator = navigate;
    if (!ready || this.hydrationReady) return;
    this.hydrationReady = true;
    const current = this.readCurrentLocation();
    const queuedExternal = this.queuedExternal;
    this.queuedExternal = null;
    if (
      current !== null &&
      queuedExternal !== null &&
      !deferCurrentLocation &&
      !this.takeFrontTabAddress(current, navigate)
    ) {
      if (sameQueuedLocation(queuedExternal, current)) {
        this.resolveExternalLocation(
          current,
          queuedExternal.preserveStartupFocus,
          false,
          navigate,
        );
      } else {
        this.establishExternalAuthority();
        this.resolveExternalLocation(current, false, false, navigate);
      }
    }
    const queuedActivation = this.queuedActivation;
    this.queuedActivation = null;
    if (queuedActivation !== null) {
      const accepted = this.executeActivation(
        queuedActivation.navigate,
        queuedActivation.intent,
        queuedActivation.options,
        false,
      );
      if (!accepted) {
        queuedActivation.options?.onRejected?.(
          new Error("The task could not be opened. Try again."),
        );
      }
    }
    this.hydrationListeners.forEach((listener) => listener());
  }

  /** Notified once, when this window's tabs hydrate (`hasHydrated`). */
  subscribeHydration(listener: () => void): () => void {
    this.hydrationListeners.add(listener);
    return () => this.hydrationListeners.delete(listener);
  }

  setLocationReader(reader: TabNavigationLocationReader | null): void {
    this.locationReader = reader;
  }

  /**
   * Whether this window's tabs have ever hydrated. Only
   * `TabNavigationRouteBridge` sets it, and that bridge mounts only in an
   * admitted shell, so `false` means this window has not been admitted since
   * it loaded. It never goes back to `false` outside tests.
   */
  hasHydrated(): boolean {
    return this.hydrationReady;
  }

  setNavigator(navigate: NavigateFn | null): void {
    this.navigator = navigate;
  }

  subscribeResolutionFailure(listener: () => void): () => void {
    this.failureListeners.add(listener);
    return () => this.failureListeners.delete(listener);
  }

  hasResolutionFailure(state: unknown): boolean {
    if (this.resolutionFailure === null) return false;
    const key = locationKey(state);
    return this.resolutionFailure.key === key;
  }

  getDiagnostics(): TabNavigationDiagnostics {
    const pending = [...this.pending.values()];
    return {
      pendingTokenCount: pending.length,
      repairCount: this.repairCount,
      authoritySerial: this.authoritySerial,
      sessionId: this.sessionId,
      resolutionFailure: this.resolutionFailure !== null,
    };
  }

  resetForTesting(): void {
    this.sessionId = uuidv4();
    this.clock = 0;
    this.authoritySerial = 0;
    this.repairCount = 0;
    this.hydrationReady = true;
    this.currentLocation = null;
    this.lastObservedKey = null;
    this.locationReader = null;
    this.navigator = null;
    this.queuedActivation = null;
    this.queuedExternal = null;
    this.resolutionFailure = null;
    this.pending.clear();
    this.stopHistoryClears?.();
    this.stopHistoryClears = undefined;
    this.latestRouteByRef.clear();
    this.correctionKeys.clear();
    this.notifyFailureListeners();
  }

  resetHydrationForTesting(): void {
    this.hydrationReady = false;
    this.queuedActivation = null;
    this.queuedExternal = null;
  }

  private executeActivation(
    navigate: NavigateFn,
    requestedIntent: TabActivationIntent,
    options: TabNavigationOptions | undefined,
    noteNewTask: boolean,
  ): boolean {
    if (this.openSystemModalFor(navigate, requestedIntent)) return true;
    const layoutBefore = currentLayout();
    if (requestedIntent.kind === "open-epic") {
      const prepared = this.prepareDraftSwap(requestedIntent, layoutBefore);
      if (prepared !== null) {
        this.issuePreparedSwap(navigate, requestedIntent, prepared, options);
        return true;
      }
    }

    const activationTarget = this.activationTarget(requestedIntent);
    // Same convention as `activateExternalTarget` below: `activateTab` can
    // throw for a migrated-epic target whose identity resolution was raced
    // out from under it (see `resolveMigratedEpicActivation` in
    // tab-command-coordinator.ts) - treat that the same as a `null` result.
    let activation: CoordinatedTabActivation | null;
    try {
      activation = tabCommandCoordinator.activateTab(activationTarget);
    } catch {
      return false;
    }
    if (activation === null) return false;
    const prepared = this.prepareEpicTarget(requestedIntent, activation.ref);
    const intent = this.canonicalIntent(
      requestedIntent,
      activation.ref,
      prepared.target,
    );
    if (intent === null) {
      tabCommandCoordinator.restoreTabActivation(activation);
      return false;
    }
    // Re-activating what the active item shows replaces the entry.
    const replace =
      options?.replace === true ||
      activeItemContainsRef(layoutBefore, activation.ref);
    const search = this.activationSearch(
      intent,
      activation.ref,
      options?.search,
    );
    this.supersedeAll(null);
    awaitRecordPlacement(requestedIntent, intent);

    const envelope = this.createAuthorityEnvelope(
      destinationForRef(activation.ref),
      replace ? "focus-replace" : "activate-push",
    );
    const routeOptions = {
      ...tabRouteOptions(intent),
      ...(search === undefined ? {} : { search }),
      replace,
    } satisfies NavigateOptions;
    const pending: PendingNavigation = {
      envelope,
      destination: envelope.destination,
      expectedRef: activation.ref,
      intent,
      routeOptions,
      historyOriginStamp: originHistoryStamp(intent, routeOptions),
      activation,
      reportPlacement: prepared.report,
      preparedSwap: null,
      preparedPair: null,
      correctionKind: null,
      correctionAttempt: 0,
      correctionKey: null,
      placementCommitted: true,
    };
    if (noteNewTask && activation.ref.kind === "draft")
      noteNewDraftOpened(activation.ref.id);
    this.issueUserNavigation(navigate, pending);
    return true;
  }

  private activationTarget(
    intent: TabActivationIntent,
  ): CoordinatedTabActivationTarget {
    if (intent.kind === "complete-epic-migration") {
      return {
        kind: "migrated-epic",
        sourceEpicId: intent.sourceEpicId,
        epicId: intent.epicId,
        tabId: intent.tabId,
      };
    }
    if (intent.kind === "new-draft") {
      return {
        kind: "draft",
        draftId: null,
        settings: intent.settings,
        create: true,
        ...(intent.forMarker === true ? { forMarker: true } : {}),
      };
    }
    if (intent.kind === "open-epic") {
      return {
        kind: "epic",
        epicId: intent.epicId,
        tabId: intent.tabId,
        name: intent.name,
      };
    }
    if (intent.kind === "open-phase-migration") {
      return {
        kind: "phase-migration",
        phaseId: intent.phaseId,
        name: intent.name,
      };
    }
    if (
      intent.kind === "history" ||
      intent.kind === "settings" ||
      intent.kind === "promote-settings" ||
      intent.kind === "promote-history"
    ) {
      return systemActivationTarget(intent);
    }
    return { kind: "ref", ref: intentRef(intent) };
  }

  private canonicalIntent(
    requested: TabActivationIntent,
    ref: TabRef,
    nestedFocus: NestedFocusTarget | null,
  ): TabNavigationIntent | null {
    if (requested.kind === "complete-epic-migration") {
      return ref.kind === "epic" && ref.id === requested.tabId
        ? existingEpicTabIntentWithNestedFocus({
            epicId: requested.epicId,
            tabId: requested.tabId,
            focus: requested.focus,
            nestedFocus: requested.nestedFocus,
          })
        : null;
    }
    if (requested.kind === "new-draft") {
      if (ref.kind !== "draft") return null;
      // New Task must expose the composer even when the inherited panel
      // layout fills the Start Page. Existing-draft navigation keeps its layout.
      useLandingPanelStore.getState().setPanelMaximized(ref.id, false);
      return draftTabIntent(ref.id);
    }
    if (requested.kind === "open-epic") {
      if (ref.kind !== "epic") return null;
      return existingEpicTabIntentWithNestedFocus({
        epicId: requested.epicId,
        tabId: ref.id,
        focus: requested.focus,
        nestedFocus: requested.includeNestedFocus ? nestedFocus : null,
      });
    }
    if (requested.kind === "promote-settings") {
      return ref.kind === "settings"
        ? settingsTabIntent(requested.section)
        : null;
    }
    if (requested.kind === "promote-history") {
      return ref.kind === "history" ? historyTabIntent() : null;
    }
    if (requested.kind === "open-phase-migration") {
      if (ref.kind !== "epic") return null;
      return existingEpicTabIntentWithNestedFocus({
        epicId: requested.phaseId,
        tabId: ref.id,
        focus: requested.focus ?? {
          focusedAt: undefined,
          focusArtifactId: undefined,
          focusAgentPublicId: undefined,
          focusThreadId: undefined,
          migrationSource: "phase",
        },
        nestedFocus: null,
      });
    }
    return requested;
  }

  /**
   * History is the only top-level tab whose view state is carried in route
   * search. Reactivating it must start from its last committed search, not the
   * unrelated route we are leaving. A caller reducer (for example, clearing a
   * modal overlay) is therefore applied to that committed snapshot.
   */
  private activationSearch(
    intent: TabNavigationIntent,
    ref: TabRef,
    requestedSearch: TabNavigationOptions["search"],
  ): TabNavigationOptions["search"] {
    const committedHistorySearch =
      intent.kind === "history"
        ? this.latestRouteByRef.get(tabRefKey(ref))?.committedSearch
        : undefined;
    // Memory can be ahead of the URL when the person leaves while typing.
    // Rebinding an account with no saved search resets the store to defaults,
    // which must not erase the same account's committed tab search.
    const memory =
      committedHistorySearch !== undefined && systemTabHeldAsTab("history")
        ? useHistorySearchStore.getState()
        : null;
    const rememberedHistorySearch = memory?.hasMemory
      ? { ...committedHistorySearch, ...historySearchToParams(memory.search) }
      : committedHistorySearch;
    if (
      typeof requestedSearch === "function" &&
      rememberedHistorySearch !== undefined
    ) {
      return requestedSearch(rememberedHistorySearch);
    }
    return requestedSearch ?? rememberedHistorySearch;
  }

  private prepareEpicTarget(requested: TabActivationIntent, ref: TabRef) {
    if (requested.kind !== "open-epic" || ref.kind !== "epic")
      return { target: null, report: undefined };
    const { preparation } = requested;
    if (preparation === null || preparation.kind === "await-record")
      return { target: null, report: undefined };
    const tabId = ref.id;
    const { onPlacement } = preparation;
    if (preparation.kind === "open-tile") {
      // `commitWithoutNavigation`: this target is folded into the tab
      // navigation envelope being built here, so the open must not issue a
      // route write of its own.
      const { target, placement } = openTileReportingPlacement(
        {
          ...tileIntent(
            preparation.node,
            { tabId },
            preparation.gesture,
            "direct_ui",
          ),
          landsOnCanvas: preparation.landsOnCanvas === true,
        },
        commitWithoutNavigation,
        // Tab activation is a gesture; the envelope being built here owns the
        // route write, so this claim reaches no commit of its own.
        { ...MANUAL_TILE_OPEN, provenance: "user" },
      );
      return { target, report: onPlacement && (() => onPlacement(placement)) };
    }
    const target = useEpicCanvasStore
      .getState()
      .prepareSetActiveTileTabFocusTarget(
        tabId,
        preparation.paneId,
        preparation.tileTabId,
      );
    const instanceId = target?.tileInstanceId;
    return {
      target,
      report:
        onPlacement &&
        instanceId !== undefined &&
        instanceId === preparation.tileTabId
          ? () => onPlacement({ kind: "focused-existing", instanceId })
          : undefined,
    };
  }

  private prepareDraftSwap(
    intent: Extract<TabActivationIntent, { kind: "open-epic" }>,
    layout: PersistedTabStripLayout,
  ): PreparedDraftSwap | null {
    const draftId = intent.replaceEmptyDraftId;
    if (draftId === null) return null;
    const draftRef: TabRef = { kind: "draft", id: draftId };
    if (findStripItemForRef(layout, draftRef) === null) return null;
    const canvas = useEpicCanvasStore.getState();
    const existingId = resolveTabIdForEpic(canvas, intent.epicId);
    if (
      existingId !== null &&
      findStripItemForRef(layout, { kind: "epic", id: existingId }) !== null
    ) {
      return null;
    }
    return {
      draftId,
      epicId: intent.epicId,
      epicTabId: existingId ?? uuidv4(),
      epicName: intent.name,
    };
  }

  private issuePreparedSwap(
    navigate: NavigateFn,
    requested: Extract<TabActivationIntent, { kind: "open-epic" }>,
    swap: PreparedDraftSwap,
    options: TabNavigationOptions | undefined,
  ): void {
    const intent = existingEpicTabIntent({
      epicId: swap.epicId,
      tabId: swap.epicTabId,
      focus: requested.focus,
    });
    this.supersedeAll(null);
    const ref: TabRef = { kind: "epic", id: swap.epicTabId };
    const envelope = this.createAuthorityEnvelope(
      destinationForRef(ref),
      "focus-replace",
    );
    const routeOptions = {
      ...tabRouteOptions(intent),
      ...(options?.search === undefined ? {} : { search: options.search }),
      replace: true,
    } satisfies NavigateOptions;
    const pending: PendingNavigation = {
      envelope,
      destination: envelope.destination,
      expectedRef: ref,
      intent,
      routeOptions,
      historyOriginStamp: originHistoryStamp(intent, routeOptions),
      activation: null,
      preparedSwap: swap,
      preparedPair: null,
      correctionKind: null,
      correctionAttempt: 0,
      correctionKey: null,
      placementCommitted: false,
    };
    this.issueUserNavigation(navigate, pending);
  }

  private issueUserNavigation(
    navigate: NavigateFn,
    pending: PendingNavigation,
  ): void {
    this.pending.set(pending.envelope.token, pending);
    try {
      void navigate(
        applyEnvelope(
          pending.routeOptions,
          pending.envelope,
          pending.historyOriginStamp,
        ),
      ).then(
        () => this.settle(pending.envelope.token, navigate),
        () => this.cancelUserNavigation(pending.envelope.token, navigate),
      );
    } catch {
      this.cancelUserNavigation(pending.envelope.token, navigate);
    }
  }

  private createAuthorityEnvelope(
    destination: TabNavigationDestination,
    intentKind: TabNavigationEnvelope["intentKind"],
  ): TabNavigationEnvelope {
    const serial = this.nextAuthoritySerial();
    return {
      sessionId: this.sessionId,
      token: uuidv4(),
      serial,
      destination,
      targetRefKey: destinationKey(destination),
      intentKind,
    };
  }

  private nextAuthoritySerial(): number {
    this.clock += 1;
    this.authoritySerial = this.clock;
    return this.authoritySerial;
  }

  private establishExternalAuthority(): void {
    this.supersedeAll(null);
    this.nextAuthoritySerial();
  }

  private classifySynchronizedLocation(
    location: TabNavigationLocation,
    preserveStartupFocus: boolean,
    navigate: NavigateFn,
  ): void {
    const envelope = envelopeFromState(location.state);
    if (envelope !== null && envelope.sessionId === this.sessionId) {
      this.observeLocation(location, "REPLACE", navigate);
      return;
    }
    this.establishExternalAuthority();
    this.resolveExternalLocation(
      location,
      preserveStartupFocus,
      false,
      navigate,
    );
  }

  private acknowledge(
    pending: PendingNavigation,
    location: TabNavigationLocation,
    navigate: NavigateFn,
  ): void {
    this.authoritySerial = Math.max(
      this.authoritySerial,
      pending.envelope.serial,
    );
    if (pending.correctionKey !== null) {
      this.correctionKeys.delete(pending.correctionKey);
      this.clearResolutionFailureFor(location);
    }
    if (pending.preparedSwap !== null && !pending.placementCommitted) {
      pending.placementCommitted = true;
      const swap = pending.preparedSwap;
      let replaced: TabRef | null = null;
      try {
        replaced = tabCommandCoordinator.replaceDraftWithEpic({
          draftId: swap.draftId,
          epicId: swap.epicId,
          epicTabId: swap.epicTabId,
          epicName: swap.epicName,
        });
      } catch {
        replaced = null;
      }
      if (replaced === null) {
        const backing = this.backingNavigation();
        this.issueCorrection(navigate, {
          navigation: backing,
          kind: "repair-replace",
          attempt: 0,
          correctionKey: locationIdentity(location),
          historyOriginStamp: undefined,
        });
        return;
      }
    }
    this.rememberAcknowledgedRoute(pending, location);
    // Once the exact entry is acknowledged, rollback and one-shot placement
    // are complete. The session+serial envelope classifies any later delivery,
    // so the full record can compact even if TanStack's promise settles later.
    this.pending.delete(pending.envelope.token);
    pending.reportPlacement?.();
  }

  private rememberAcknowledgedRoute(
    pending: PendingNavigation,
    location: TabNavigationLocation,
  ): void {
    const ref = pending.expectedRef;
    if (ref === null) return;
    const intent =
      intentForRef(ref, location.pathname, location.search) ?? pending.intent;
    if (intent !== null)
      this.rememberRoute(ref, intent, location.search, {
        state: pending.historyOriginStamp ?? location.state,
      });
    if (ref.kind === "history" || ref.kind === "settings") {
      useTabsStore
        .getState()
        .rememberSystemTabPath(ref.kind, location.pathname);
    }
  }

  private settle(token: string, navigate: NavigateFn): void {
    const pending = this.pending.get(token);
    if (pending === undefined) return;
    const location = this.readCurrentLocation();
    if (
      location !== null &&
      envelopeFromState(location.state)?.token === token &&
      pendingDestinationMatches(pending, location)
    ) {
      this.acknowledge(pending, location, navigate);
    }
  }

  private cancelUserNavigation(token: string, navigate: NavigateFn): void {
    const pending = this.pending.get(token);
    if (pending === undefined) return;
    cancelRecordPlacement();
    if (pending.correctionKind !== null) {
      this.handleCorrectionFailure(pending, navigate);
      return;
    }
    this.pending.delete(token);
    if (pending.activation !== null) {
      tabCommandCoordinator.restoreTabActivation(pending.activation);
    }
    if (pending.preparedPair !== null) {
      this.restorePreparedPair(pending.preparedPair);
    }
    this.nextAuthoritySerial();
    const current = this.readCurrentLocation();
    const backing = this.backingNavigation();
    if (current !== null && !destinationMatches(backing.destination, current)) {
      this.issueCorrection(navigate, {
        navigation: backing,
        kind: "repair-replace",
        attempt: 0,
        correctionKey: locationIdentity(current),
        historyOriginStamp: undefined,
      });
    }
  }

  private supersedeAll(retainedIntent: TabNavigationIntent | null): void {
    const waiting = queuedRecordPlacement;
    if (
      waiting !== null &&
      (retainedIntent?.kind !== "epic" ||
        retainedIntent.tabId !== waiting.tabId ||
        retainedIntent.focus.focusedAt !== waiting.focusedAt ||
        retainedIntent.focus.focusArtifactId !== waiting.chatId)
    )
      cancelRecordPlacement();
    this.pending.forEach((pending, token) => {
      if (pending.correctionKey !== null) {
        this.correctionKeys.delete(pending.correctionKey);
      }
      this.pending.delete(token);
    });
  }

  private restorePreparedPair(pair: PreparedPairRestore): void {
    const layout = currentLayout();
    const item = layout.items.find(
      (candidate) => candidate.id === pair.splitId,
    );
    if (
      layout.activeItemId !== pair.splitId ||
      item?.kind !== "split" ||
      !refsEqual(item.left.kind === "tab" ? item.left.ref : null, pair.left) ||
      !refsEqual(item.right.kind === "tab" ? item.right.ref : null, pair.right)
    ) {
      return;
    }
    const focused = item.focusedSide === "left" ? item.left : item.right;
    const backing = item.routeBackingSide === "left" ? item.left : item.right;
    if (
      focused.kind !== "tab" ||
      backing.kind !== "tab" ||
      !refsEqual(focused.ref, pair.focusedRef) ||
      !refsEqual(backing.ref, pair.focusedRef)
    ) {
      return;
    }
    tabCommandCoordinator.activateTab({ kind: "ref", ref: pair.priorRef });
  }

  private repairStaleLocation(
    location: TabNavigationLocation,
    navigate: NavigateFn,
  ): void {
    const key = locationIdentity(location);
    if (this.correctionKeys.has(key)) return;
    const backing = this.backingNavigation();
    this.issueCorrection(navigate, {
      navigation: backing,
      kind: "repair-replace",
      attempt: 0,
      correctionKey: key,
      historyOriginStamp: undefined,
    });
  }

  private backingNavigation(): BackingNavigation {
    const ref = backingRefOfLayout(currentLayout());
    if (ref === null) {
      return {
        destination: { kind: "route", pathname: "/" },
        intent: null,
        ref: null,
        options: { to: "/", replace: true },
      };
    }
    const route = this.latestRouteByRef.get(tabRefKey(ref));
    const pendingRoute = [...this.pending.values()].find(
      (entry) =>
        entry.expectedRef !== null && refsEqual(entry.expectedRef, ref),
    );
    const intent =
      pendingRoute?.intent ?? route?.intent ?? this.canonicalRefIntent(ref);
    if (intent === null) {
      return {
        destination: { kind: "route", pathname: "/" },
        intent: null,
        ref: null,
        options: { to: "/", replace: true },
      };
    }
    const base = pendingRoute?.routeOptions ?? tabRouteOptions(intent);
    const options =
      pendingRoute === undefined && route?.committedSearch !== undefined
        ? { ...base, search: route.committedSearch, replace: true }
        : { ...base, replace: true };
    return {
      destination: destinationForRef(ref),
      intent,
      ref,
      options,
      reportPlacement: pendingRoute?.reportPlacement,
    };
  }

  /**
   * The intent for `ref` when no remembered or pending route named one.
   *
   * `intentForRef` derives part of its answer from the pathname and search it
   * is handed - the Settings SECTION comes from the path, an Epic's `focus*`
   * from the search - so seeding it with a location that routes SOMEWHERE ELSE
   * copies one tab's view state onto another tab's route. Every correction
   * reaches here holding the location that just failed to resolve, so that
   * seed is trusted only while it actually routes to `ref`; otherwise the
   * intent is built from the ref and its source stores alone.
   */
  private canonicalRefIntent(ref: TabRef): TabNavigationIntent | null {
    const location = this.currentLocation;
    if (location !== null) {
      const routed = routedTabTarget(location.pathname);
      if (routed !== null && refsEqual(routed.ref, ref)) {
        return intentForRef(ref, location.pathname, location.search);
      }
    }
    return intentForRef(ref, refOwnPathname(ref), undefined);
  }

  private issueCorrection(
    navigate: NavigateFn,
    request: CorrectionRequest,
  ): void {
    const { navigation, kind, attempt, correctionKey } = request;
    if (this.correctionKeys.has(correctionKey)) return;
    this.supersedeAll(kind === "repair-replace" ? navigation.intent : null);
    this.correctionKeys.add(correctionKey);
    const envelope = this.createAuthorityEnvelope(navigation.destination, kind);
    const routeOptions = {
      ...navigation.options,
      replace: true,
      ignoreBlocker: true,
    } satisfies NavigateOptions;
    const pending: PendingNavigation = {
      envelope,
      destination: navigation.destination,
      expectedRef: navigation.ref,
      intent: navigation.intent,
      routeOptions,
      historyOriginStamp:
        request.historyOriginStamp !== undefined
          ? request.historyOriginStamp
          : originHistoryStamp(navigation.intent, routeOptions),
      activation: null,
      reportPlacement: navigation.reportPlacement,
      preparedSwap: null,
      preparedPair: null,
      correctionKind: kind,
      correctionAttempt: attempt,
      correctionKey,
      placementCommitted: true,
    };
    this.pending.set(envelope.token, pending);
    if (kind === "repair-replace") this.repairCount += 1;
    try {
      void navigate(
        applyEnvelope(routeOptions, envelope, pending.historyOriginStamp),
      ).then(
        () => this.settle(envelope.token, navigate),
        () => this.handleCorrectionFailure(pending, navigate),
      );
    } catch {
      this.handleCorrectionFailure(pending, navigate);
    }
  }

  private handleCorrectionFailure(
    pending: PendingNavigation,
    navigate: NavigateFn,
  ): void {
    const live = this.pending.get(pending.envelope.token);
    if (live === undefined) return;
    this.pending.delete(live.envelope.token);
    const correctionKey = live.correctionKey;
    if (correctionKey !== null) this.correctionKeys.delete(correctionKey);
    if (live.correctionAttempt === 0 && live.correctionKind !== null) {
      this.issueCorrection(navigate, {
        navigation: {
          destination: live.destination,
          intent: live.intent,
          ref: live.expectedRef,
          options: live.routeOptions,
          reportPlacement: live.reportPlacement,
        },
        kind: live.correctionKind,
        attempt: 1,
        correctionKey:
          correctionKey ?? locationIdentity(this.currentLocationOrLanding()),
        historyOriginStamp: live.historyOriginStamp,
      });
      return;
    }
    cancelRecordPlacement();
    const current = this.currentLocationOrLanding();
    this.resolutionFailure = {
      key: locationKey(current.state),
      pathname: current.pathname,
    };
    this.notifyFailureListeners();
  }

  /**
   * @param historyStep - whether this location was reached by the user STEPPING
   * through their own history (back, forward, or a controller `go`), as opposed
   * to the app arriving somewhere: a launch, a synchronization, or an external
   * commit. Only the landing branch reads it, and only because those two cases
   * want opposite things from the same pathname.
   */
  private resolveExternalLocation(
    arrival: TabNavigationLocation,
    preserveStartupFocus: boolean,
    historyStep: boolean,
    navigate: NavigateFn,
  ): void {
    if (historyStep) retireAskedAccount();
    const location = this.takeAskedAccount(arrival, navigate);
    if (location.pathname === "/draft/new") {
      this.resolveDraftEntry(location, navigate);
      return;
    }
    // The signed-out quit surface answers for itself: admitted, it hands off
    // to Settings ▸ General through `activate`. A landing correction here
    // would race that hand-off and mint a draft on the way.
    if (location.pathname === "/when-you-quit") return;
    const routed = routedTabTarget(location.pathname);
    if (routed === null) {
      if (isLandingPath(location.pathname)) {
        if (historyStep) this.resolveSteppedLanding(location, navigate);
        return;
      }
      this.issueLandingCorrection(location, navigate);
      return;
    }
    const ref = routed.ref;
    if (!historyStep) {
      applyRetiredSectionHint(location);
      this.takeLayoutHint(location, navigate);
    }
    if (preserveStartupFocus && activeEmptyFocusKeepsBackingRef(ref)) {
      const intent = intentForRef(ref, location.pathname, location.search);
      if (intent !== null)
        this.rememberRoute(ref, intent, location.search, {
          state: location.state,
        });
      return;
    }
    this.resolveExternalRoutedRef(location, routed, navigate);
  }

  /**
   * Takes the account out of an address that can name one, and the row or tab
   * its `#` part names, and asks the page for them, so a reload, a step back or
   * a remembered tab does not ask again over a pick the person has made since.
   * Returns the location without them. A value that names no account leaves the
   * address too and asks for nothing. Any other `#` part stays.
   */
  private takeAskedAccount(
    location: TabNavigationLocation,
    navigate: NavigateFn,
  ): TabNavigationLocation {
    const { pathname, state } = location;
    const page = addressedPage(pathname);
    if (page === null) return location;
    const asked = location.search ?? {};
    const part = location.hash === page.part ? page.part : null;
    if (!(ACCOUNT_PARAM in asked) && part === null) return location;
    const { [ACCOUNT_PARAM]: value, ...search } = asked;
    askAddressedPage(page.section, addressAccount(value), part);
    const hash = part === null ? (location.hash ?? "") : "";
    this.rewriteEntry(navigate, {
      to: addressedPath(page.section),
      search,
      hash,
      state: isRecord(state) ? state : {},
    });
    return { ...location, search, hash };
  }

  /**
   * Puts what the open page is still asked for back into the address. The
   * website signs in on another page, which comes back to the address alone.
   */
  returnAskedAccount(navigate: NavigateFn): void {
    const ask = standingAsk();
    if (ask === null) return;
    const { section, payer, part } = ask;
    const account = payer?.type === "TEAM" ? payer.teamId : "personal";
    const search: Readonly<Record<string, unknown>> =
      payer === null ? {} : { [ACCOUNT_PARAM]: account };
    this.rewriteEntry(navigate, {
      to: addressedPath(section),
      search,
      hash: part ?? "",
    });
  }

  /**
   * {@link applyRetiredSectionHint} for the retired Layout page, whose hint is
   * taken out of the entry as it is applied.
   */
  private takeLayoutHint(
    location: TabNavigationLocation,
    navigate: NavigateFn,
  ): void {
    const { pathname, state } = location;
    if (pathname !== "/settings/appearance") return;
    if (!isRecord(state) || HISTORY_ENVELOPE_KEY in state) return;
    if (state.retiredLayout !== true) return;
    openRetiredLayout();
    // A Settings tab that still remembers the retired page would follow it
    // again once another tab has the route.
    useTabsStore.getState().rememberSystemTabPath("settings", pathname);
    this.dropLayoutHint(state, navigate);
  }

  /**
   * Rewrites the current entry without its Layout hint: a browser keeps an
   * entry's state across a reload, which would follow the link again.
   */
  private dropLayoutHint(
    { retiredLayout: _taken, ...state }: Readonly<Record<string, unknown>>,
    navigate: NavigateFn,
  ): void {
    this.rewriteEntry(navigate, { to: "/settings/appearance", state });
  }

  /**
   * Rewrites the current entry without what was just taken from it. The visit
   * is still the one being resolved, with whatever focus a launch asked it to
   * leave alone, so the rewrite is recorded but resolves nothing of its own.
   */
  private rewriteEntry(
    navigate: NavigateFn,
    entry: Pick<NavigateOptions, "to" | "search" | "hash" | "state">,
  ): void {
    this.rewritingEntry = true;
    try {
      void navigate({ ...entry, replace: true, ignoreBlocker: true });
    } finally {
      this.rewritingEntry = false;
    }
  }

  /** The per-kind arm of {@link resolveExternalLocation}. */
  private resolveExternalRoutedRef(
    location: TabNavigationLocation,
    routed: RoutedTabTarget,
    navigate: NavigateFn,
  ): void {
    const ref = routed.ref;
    switch (ref.kind) {
      case "epic":
        this.resolveExternalEpic(location, routed, navigate);
        return;
      case "draft":
        this.resolveExternalDraft(location, ref.id, navigate);
        return;
      case "history":
      case "settings":
        this.resolveExternalSystem(location, ref.kind, navigate);
        return;
      case "sample-workspace":
        if (refIsMaterialized(ref))
          this.activateExternalTarget({ kind: "ref", ref });
        else this.issueLandingCorrection(location, navigate);
        return;
    }
  }

  /**
   * A commit `use-epic-route-synchronization` marked as same-tab bookkeeping:
   * a replace recording tile-focus search onto the route its tab was already
   * showing. While that tab is still the focused one this IS the ordinary
   * external fast path, so it is delegated verbatim. But the replace is
   * issued fire-and-forget from an effect, so it can commit LATE - after the
   * user activated another tab - and then it is stale by construction, never
   * user intent. Treating it as external can supersede a pending activation
   * and cause its commit to be discarded as stale.
   */
  private resolveBookkeepingLocation(
    location: TabNavigationLocation,
    navigate: NavigateFn,
  ): void {
    const routed = routedTabTarget(location.pathname);
    if (
      routed !== null &&
      refsEqual(focusedRefOfLayout(currentLayout()), routed.ref)
    ) {
      // Bookkeeping for the focused tab only remembers the route. Take
      // authority only when nothing is pending. Otherwise a same-tab
      // focus-replace would arrive with a lower serial and be repaired away,
      // losing the search or nested focus it carried.
      if (this.pending.size === 0) {
        this.supersedeAll(
          intentForRef(routed.ref, location.pathname, location.search),
        );
        this.nextAuthoritySerial();
      }
      this.resolveExternalLocation(location, false, false, navigate);
      return;
    }
    // Stale. A pending user navigation will re-assert the URL when its own
    // commit lands, so touching the authority here would only supersede it -
    // the exact failure this branch exists to prevent. With nothing pending,
    // the URL is left naming a tab the layout is not showing; repair it back
    // toward what the strip renders, the same aim every correction takes.
    if (this.pending.size > 0) return;
    const backing = this.backingNavigation();
    if (destinationMatches(backing.destination, location)) return;
    this.issueCorrection(navigate, {
      navigation: backing,
      kind: "repair-replace",
      attempt: 0,
      correctionKey: locationIdentity(location),
      historyOriginStamp: undefined,
    });
  }

  private resolveExternalEpic(
    location: TabNavigationLocation,
    routed: RoutedTabTarget,
    navigate: NavigateFn,
  ): void {
    const ref = routed.ref;
    if (ref.kind !== "epic") return;
    const tab = useEpicCanvasStore.getState().tabsById[ref.id];
    if (tab !== undefined && tab.epicId === routed.epicId) {
      // The layout is already focused on this exact tab, so there is nothing
      // to activate - this is the same tab committing a new `search` (a
      // tile-focus replace, say), which is the highest-traffic external path
      // there is. Taking it through the command coordinator anyway is what
      // makes it fail while a transaction is open ("Tab commands cannot be
      // re-entered"), and a failure here corrects the URL away from a
      // perfectly good epic route. Deliberately keyed on the FOCUSED ref
      // rather than the backing one: a split focused on its empty side still
      // backs this route, and re-focusing it there is a real move.
      if (refsEqual(focusedRefOfLayout(currentLayout()), ref)) {
        const intent = intentForRef(ref, location.pathname, location.search);
        if (intent !== null)
          this.rememberRoute(ref, intent, location.search, {
            state: location.state,
          });
        return;
      }
      const activation = this.activateExternalTarget({ kind: "ref", ref });
      if (activation === null) {
        this.issueLandingCorrection(location, navigate);
        return;
      }
      const intent = intentForRef(ref, location.pathname, location.search);
      if (intent !== null)
        this.rememberRoute(ref, intent, location.search, {
          state: location.state,
        });
      return;
    }
    if (routed.epicId === null) {
      this.issueLandingCorrection(location, navigate);
      return;
    }
    const activation = this.activateExternalTarget({
      kind: "epic",
      epicId: routed.epicId,
      tabId: null,
      name: undefined,
    });
    if (activation === null || activation.ref.kind !== "epic") {
      this.issueLandingCorrection(location, navigate);
      return;
    }
    // The address names a tab of another window, whose panes are not here.
    const routeSearch = {
      ...location.search,
      ...buildNestedFocusSearchPatch(null),
    };
    const search = normalizeEpicFocusSearch(routeSearch);
    const intent = existingEpicTabIntent({
      epicId: routed.epicId,
      tabId: activation.ref.id,
      focus: {
        focusedAt: search.focusedAt,
        focusArtifactId: search.focusArtifactId,
        focusAgentPublicId: search.focusAgentPublicId,
        focusThreadId: search.focusThreadId,
        migrationSource: search.migrationSource,
      },
    });
    if (activation.ref.id === ref.id) {
      this.rememberRoute(activation.ref, intent, routeSearch, {
        state: location.state,
      });
      return;
    }
    this.issueCorrection(navigate, {
      navigation: {
        destination: destinationForRef(activation.ref),
        intent,
        ref: activation.ref,
        options: {
          ...tabRouteOptions(intent),
          search: routeSearch,
          replace: true,
        },
      },
      kind: "external-replace",
      attempt: 0,
      correctionKey: locationIdentity(location),
      historyOriginStamp: undefined,
    });
  }

  private resolveExternalDraft(
    location: TabNavigationLocation,
    draftId: string,
    navigate: NavigateFn,
  ): void {
    if (
      useLandingDraftStore.getState().pendingLandingDraftId === draftId ||
      (desktopLandingSends() &&
        desktopLandingDraftPresentation(draftId, undefined) === "unavailable")
    )
      return;
    const ref: TabRef = { kind: "draft", id: draftId };
    if (!isOpenLandingDraftId(draftId)) {
      this.issueLandingCorrection(location, navigate);
      return;
    }
    const activation = this.activateExternalTarget({ kind: "ref", ref });
    if (activation === null) this.issueLandingCorrection(location, navigate);
    else
      this.rememberRoute(ref, draftTabIntent(draftId), location.search, {
        state: location.state,
      });
  }

  /**
   * The phone's Settings or History page, shown on a window that is no longer
   * a phone's while the app is up, becomes that modal
   * (`useSystemPageBecomesModal`): Settings on the page's section, History
   * with the page's search and scope. Only once hydrated, so a navigation
   * made while hydration was held is never replayed over a later page.
   */
  showSystemPageAsModal(
    navigate: NavigateFn,
    location: TabNavigationLocation,
  ): void {
    if (!this.hydrationReady) return;
    this.navigator = navigate;
    this.showSystemPageAsModalAt(navigate, location);
  }

  /**
   * Opens the `kind` modal that `prepareSystemPageModal` already set up, for a
   * page left by a step back through history before the modal opens.
   */
  showPreparedSystemModal(navigate: NavigateFn, kind: SystemModalKind): void {
    if (!this.hydrationReady) return;
    this.navigator = navigate;
    this.showSystemModal(navigate, kind);
  }

  /**
   * Opens the modal a Settings or History intent asks for while they show as
   * modals (`systemShowsAsModal`); `false` for any other intent, or while
   * that one shows as its page or as the tab the person opened.
   */
  private openSystemModalFor(
    navigate: NavigateFn,
    intent: TabActivationIntent,
  ): boolean {
    if (intent.kind !== "settings" && intent.kind !== "history") return false;
    if (!systemShowsAsModal(intent.kind)) {
      if (systemModalsShowAsModals()) noteSystemModalRequest();
      return false;
    }
    if (intent.kind === "settings") {
      noteSystemModalRequest();
      useSettingsSectionStore.getState().setSection(intent.section);
      this.showSystemModal(navigate, "settings");
      return true;
    }
    noteSystemModalRequest();
    this.showSystemModal(navigate, "history");
    return true;
  }

  private showSystemPageAsModalAt(
    navigate: NavigateFn,
    location: TabNavigationLocation,
  ): void {
    this.showSystemModal(navigate, prepareSystemPageModal(location));
  }

  /**
   * Settings or History while the app is up on a window wider than a phone
   * (`systemModalsShowAsModals`): only ever the modal, over the page the
   * window shows. The page form (`/settings/<section>` or `/epics`, the
   * system tab) is the phone's, and for Settings the routed page a gated
   * startup shows. A wide window that reaches it once the app is up (a deep
   * link, a restored route, a window widened past the phone width, a caller
   * that activates the intent) drops the tab and opens the modal instead.
   * The caller has already set what the modal shows (Settings' section,
   * History's search and scope).
   *
   * Opening it never adds a history entry. Over a page the flag is REPLACED
   * onto the current entry. On a system page, on the signed-out quit surface
   * handing off once admitted, or on the landing, the entry is replaced by
   * the page beneath with the modal over it, so Back and Forward never land
   * on an empty page. The page beneath is the strip's backing tab; with an
   * empty strip it is the new draft a window with nothing to show opens on,
   * minted here: the landing's own redirect to it would drop the modal on the
   * way.
   */
  private showSystemModal(navigate: NavigateFn, kind: SystemModalKind): void {
    dropSystemTab(kind);
    const location = this.currentLocationOrLanding();
    if (!systemModalReplacesPath(location.pathname)) {
      void navigate({
        to: ".",
        replace: true,
        search: withSystemModal(kind, true),
      });
      return;
    }
    const backing =
      backingRefOfLayout(currentLayout()) === null
        ? (this.mintLandingDraftNavigation() ?? this.backingNavigation())
        : this.backingNavigation();
    this.issueCorrection(navigate, {
      navigation: {
        ...backing,
        options: {
          ...backing.options,
          search: withSystemModal(kind, backing.options.search),
        },
      },
      kind: "landing-replace",
      attempt: 0,
      correctionKey: locationIdentity(location),
      historyOriginStamp: undefined,
    });
  }

  private resolveExternalSystem(
    location: TabNavigationLocation,
    kind: "history" | "settings",
    navigate: NavigateFn,
  ): void {
    if (systemModalsShowAsModals()) noteSystemModalRequest();
    if (systemShowsAsModal(kind)) {
      this.showSystemPageAsModalAt(navigate, location);
      return;
    }
    const ref: TabRef = { kind, id: kind };
    const systemIntent =
      kind === "history"
        ? historyTabIntent()
        : settingsTabIntent(settingsSectionFromPath(location.pathname));
    const activation = this.activateExternalTarget(
      systemActivationTarget(systemIntent),
    );
    if (activation === null) {
      this.issueLandingCorrection(location, navigate);
      return;
    }
    this.rememberRoute(ref, systemIntent, location.search, {
      state: location.state,
    });
    useTabsStore.getState().rememberSystemTabPath(kind, location.pathname);
  }

  /**
   * The landing, reached because the user STEPPED here rather than because the
   * app arrived here.
   *
   * IDEMPOTENT, which is what makes it safe to run on every step. The existing
   * landing draft is named explicitly, so repeated steps back to `/` re-activate
   * that draft instead of stacking a new draft per press; only a session that
   * has never had one mints, through the same activation `/draft/new` runs.
   */
  private resolveSteppedLanding(
    location: TabNavigationLocation,
    navigate: NavigateFn,
  ): void {
    const activation = this.activateExternalTarget({
      kind: "draft",
      draftId: resumableLandingDraftId(),
      // Same as `/draft/new`: a minted draft reads its settings from the
      // composer's placement, the host its folders come from.
      settings: null,
      create: true,
    });
    // Desktop can only persist a populated strip at its backing tab's URL.
    if (activation !== null) this.issueLandingCorrection(location, navigate);
  }

  private resolveDraftEntry(
    location: TabNavigationLocation,
    navigate: NavigateFn,
  ): void {
    // Keep /draft/new in place until the bridge can synchronize it with
    // this account's tabs. Redirecting to / would send us straight back.
    if (desktopSavedTabsPending()) return;
    // A modal opened over a held `/draft/new` stays open over whatever the
    // landing resolves to.
    const keepModal = openSystemModal(location.search);
    const resolved = hasRestoredTabs()
      ? null
      : this.mintLandingDraftNavigation();
    const navigation = resolved ?? this.backingNavigation();
    this.issueCorrection(navigate, {
      navigation:
        keepModal === null
          ? navigation
          : {
              ...navigation,
              options: {
                ...navigation.options,
                search: withSystemModal(keepModal, navigation.options.search),
              },
            },
      kind: resolved === null ? "landing-replace" : "external-replace",
      attempt: 0,
      correctionKey: locationIdentity(location),
      historyOriginStamp: undefined,
    });
  }

  /**
   * Mints the new draft a window with nothing to show opens on, and returns
   * the navigation to it; `null` when the strip refused it.
   */
  private mintLandingDraftNavigation(): BackingNavigation | null {
    const activation = this.activateExternalTarget({
      kind: "draft",
      draftId: null,
      // A minted draft reads its settings from the composer's placement, the
      // host its folders come from, which a pinned surface may not share with
      // the app-wide host.
      settings: null,
      create: true,
      // Reported below as a new task, which marks it.
      forMarker: true,
    });
    if (activation === null || activation.ref.kind !== "draft") return null;
    // A window opening on a new draft opens on a new task, whose bot speaks
    // first, as every New task control opens one.
    noteNewDraftOpened(activation.ref.id);
    const intent = draftTabIntent(activation.ref.id);
    return {
      destination: destinationForRef(activation.ref),
      intent,
      ref: activation.ref,
      options: { ...tabRouteOptions(intent), replace: true },
    };
  }

  private activateExternalTarget(
    target: CoordinatedTabActivationTarget,
  ): CoordinatedTabActivation | null {
    try {
      return tabCommandCoordinator.activateTab(target);
    } catch {
      return null;
    }
  }

  /**
   * The correction for a location the resolver could not land on. It aims at
   * what the strip is actually SHOWING, not at the literal landing: the tab
   * strip renders from the layout, so replacing a live tab route with `/` over
   * a populated layout moves the URL somewhere nothing on screen agrees with,
   * and the drift stays invisible until the next thing to read the URL - a
   * modal push and its `history.back()` - resolves against it.
   *
   * `backingNavigation()` already degrades to `/` when the layout has no
   * backing ref or no intent for it, so a genuinely empty state still lands
   * on the start page.
   */
  private issueLandingCorrection(
    location: TabNavigationLocation,
    navigate: NavigateFn,
  ): void {
    this.issueCorrection(navigate, {
      navigation: this.backingNavigation(),
      kind: "landing-replace",
      attempt: 0,
      correctionKey: locationIdentity(location),
      historyOriginStamp: undefined,
    });
  }

  private refreshCurrentAuthorityRoute(
    location: TabNavigationLocation,
    destination: TabNavigationDestination,
  ): void {
    if (destination.kind !== "tab") return;
    const routed = routedTabTarget(location.pathname);
    if (routed === null || tabRefKey(routed.ref) !== destination.refKey) {
      return;
    }
    const intent = intentForRef(routed.ref, location.pathname, location.search);
    if (intent !== null)
      this.rememberRoute(routed.ref, intent, location.search, {
        state: location.state,
      });
  }

  /**
   * Records the route `ref` shows now: on an acknowledged navigation, and on
   * an arrival from outside.
   */
  private rememberRoute(
    ref: TabRef,
    intent: TabNavigationIntent,
    committedSearch: Readonly<Record<string, unknown>> | undefined,
    historyLocation: { readonly state: unknown } | undefined,
  ): void {
    // A system modal open over the tab is not part of its route: a later
    // return to the tab must not reopen it.
    let search = committedSearch && withOverlayCleared(committedSearch);
    const key = tabRefKey(ref);
    if (intent.kind !== "history") {
      this.latestRouteByRef.set(key, { intent, committedSearch: search });
      return;
    }

    this.stopHistoryClears?.();
    this.stopHistoryClears = undefined;
    if (isStaleHistory(historyLocation, undefined)) {
      this.latestRouteByRef.delete(key);
      return;
    }
    const history = hasHistoryStamp(historyLocation)
      ? historyLocation
      : { state: historyStamp() };
    const clears = appliedClearCount();
    // A clear from another window can arrive while this tab is inactive.
    // Apply it before sign-out resets the account's search memory.
    this.stopHistoryClears = useHistorySearchStore.subscribe((memory) => {
      if (
        memory.hasMemory &&
        memory.search.query === "" &&
        search !== undefined &&
        systemTabHeldAsTab("history") &&
        !isStaleHistory(history, undefined)
      )
        search = { ...search, ...historySearchToParams(memory.search) };
    });
    this.latestRouteByRef.set(key, {
      intent,
      get committedSearch() {
        if (isStaleHistory(history, undefined)) return undefined;
        // Local-data Clear also covers a History tab that was inactive.
        if (search !== undefined && clears !== appliedClearCount())
          return clearHistorySearchParams(search);
        return search;
      },
    });
  }

  private currentLocationOrLanding(): TabNavigationLocation {
    return (
      this.readCurrentLocation() ?? {
        pathname: "/",
        state: {},
        search: undefined,
      }
    );
  }

  private readCurrentLocation(): TabNavigationLocation | null {
    if (this.locationReader !== null) {
      this.currentLocation = this.locationReader();
    }
    return this.currentLocation;
  }

  private clearResolutionFailureFor(location: TabNavigationLocation): void {
    const failure = this.resolutionFailure;
    if (failure === null) return;
    if (
      failure.key === locationKey(location.state) &&
      failure.pathname === location.pathname
    ) {
      return;
    }
    this.resolutionFailure = null;
    this.notifyFailureListeners();
  }

  private notifyFailureListeners(): void {
    this.failureListeners.forEach((listener) => listener());
  }
}

export const tabNavigationController = new TabNavigationController();

export function activateTabIntent(
  navigate: NavigateFn,
  intent: TabActivationIntent,
  options: TabNavigationOptions | undefined,
): boolean {
  return tabNavigationController.activate(navigate, intent, options);
}

export function navigateToTabIntent(
  navigate: NavigateFn,
  intent: TabActivationIntent,
  options: Pick<NavigateOptions, "replace"> | undefined,
): void {
  activateTabIntent(navigate, intent, options);
}

/** Additive structural-activation seam for header pairing gestures. */
export function activatePreparedPairTabIntent(
  navigate: NavigateFn,
  command: PairTabsCommand,
  intent: TabActivationIntent,
  options: TabNavigationOptions | undefined,
): boolean {
  return tabNavigationController.activatePreparedPair(
    navigate,
    command,
    intent,
    options,
  );
}

export function __resetTabNavigationControllerForTesting(): void {
  tabNavigationController.resetForTesting();
}

export function __resetTabNavigationHydrationForTesting(): void {
  tabNavigationController.resetHydrationForTesting();
}

export function getTabNavigationDiagnostics(): TabNavigationDiagnostics {
  return tabNavigationController.getDiagnostics();
}

export function subscribeTabNavigationResolutionFailure(
  listener: () => void,
): () => void {
  return tabNavigationController.subscribeResolutionFailure(listener);
}

export function tabNavigationResolutionFailed(state: unknown): boolean {
  return tabNavigationController.hasResolutionFailure(state);
}
