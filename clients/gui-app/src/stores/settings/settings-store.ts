import {
  isBrowserSearchEngine,
  type BrowserSearchEngine,
} from "@/lib/browser-view/browser-search";
import { create } from "zustand";
import { retainLegacyLayoutFields } from "@/lib/layout/legacy-layout-records";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";
import { createJSONStorage } from "zustand/middleware";
import { persistRouted } from "@/lib/persist/routed-persist";
import {
  preferenceStorage,
  withPreferenceOperation,
} from "@/lib/persist/preference-storage";
import {
  addToDeviceList,
  removeFromDeviceList,
} from "@/lib/persist/device-preference-lists";
import {
  basePersistOptions,
  installCrossWindowRehydrate,
  persistKey,
  STORE_KEYS,
} from "@/lib/persist";
import {
  DEFAULT_PERMISSION,
  DEFAULT_REASONING,
  DEFAULT_SELECTION,
  DEFAULT_SERVICE_TIER,
  isPermissionMode,
  normalizeProviderId,
  type PermissionMode,
  type HarnessModelSelection,
  type ReasoningLevel,
  type ServiceTier,
} from "@/components/home/data/landing-options";
import { isVoiceName } from "@traycer-clients/shared/host-client/voice-sessions";
import { toSelectablePermissionMode } from "@traycer/protocol/persistence/epic/foundation";
import {
  DEFAULT_EPIC_NODE_ICON_COLORS,
  normalizeEpicNodeIconColor,
  normalizeEpicNodeIconColors,
  type EpicNodeIconColors,
  type EpicNodeKind,
} from "@/lib/artifacts/node-display";
import { DEFAULT_THEME_PRESET, type ThemePreset } from "@/lib/theme-presets";
import {
  OFFICE_VIEW_CHOICES,
  type OfficeViewChoice,
} from "@/lib/comm-graph/office/office-view-vocabulary";
import {
  DEFAULT_DIFF_VIEWER_PREFERENCES,
  normalizeDiffViewerPreferences,
  type DiffViewerPreferences,
  type DiffViewerPreferencesPatch,
} from "@/lib/diff/diff-viewer-preferences";
import { worktreeBranchPrefixError } from "@/lib/worktree/worktree-branch-prefix-validation";
import {
  CHAT_DOCK_PANEL_DEFAULT_HEIGHT_RATIO,
  clampChatDockPanelHeightRatio,
} from "@/lib/chat/chat-dock-panel-height";
import {
  DEFAULT_NOTIFICATION_CHIME_SOUNDS,
  isNotificationChimeSound,
  NOTIFICATION_CHIME_EVENT_TYPES,
  type NotificationChimeEventType,
  type NotificationChimeSound,
  type NotificationChimeSoundsByEvent,
} from "@/lib/notifications/notification-chime";
import {
  DEFAULT_NOTIFICATION_NOTIFY,
  type NotificationNotifyByEvent,
} from "@/lib/notifications/notification-notify";
import {
  DEFAULT_MIX_DIRECTOR,
  isMixDirectorId,
  type MixDirectorId,
} from "@/lib/soundtrack/directors";
import { MIX_TUNING } from "@/lib/soundtrack/mix-tuning";
import {
  DEFAULT_RECORDING_LIMIT,
  DEFAULT_RECORDING_QUALITY,
  isRecordingLimitId,
  isRecordingQuality,
  type RecordingLimitId,
  type RecordingQuality,
} from "@/lib/soundtrack/recording";
import type { DefaultOpenTarget } from "@/lib/editor/editor-menu-catalog";
import type { TilePlacementCategory } from "@/lib/canvas/tile-open/intent";
export type ThemeMode = "system" | "light" | "dark";
export type EpicNodeIconColorMode = "byType" | "none";
export type LinkOpenMode = "in-app" | "external";
export type LinkKindSetting = "markdown" | "terminal" | "github" | "image";
/** Global default plus per-kind overrides for where an app link opens. */
export interface LinkOpenSettings {
  /** Distinguishes a deliberate return to the default from untouched settings. */
  chosen?: true;
  default: LinkOpenMode | "per-kind";
  markdown: LinkOpenMode;
  terminal: LinkOpenMode;
  github: LinkOpenMode;
  image: LinkOpenMode;
}
export type TilePlacement = "tab" | "split";
/** Browser tiles can additionally float picture-in-picture. */
export type BrowserTilePlacement = TilePlacement | "pip";
export interface TilePlacementSettings {
  default: TilePlacement | "per-category";
  content: TilePlacement;
  conversation: TilePlacement;
  browser: BrowserTilePlacement;
  /**
   * A `/btw` side chat, which is always placed relative to the chat it was
   * asked from: `split` opens it to that pane's right, `tab` as a tab of that
   * pane. Its own row rather than `conversation` because the aside is read
   * BESIDE its conversation - a user who tabs every new agent still wants
   * the aside next to the chat it is about.
   */
  sideChat: TilePlacement;
}
/**
 * Whether a tab the AGENT opens via its browser REPL (`openTab`) reaches the
 * canvas at all. `surface` places it using the browser tile placement; `off`
 * keeps it fully in the background (hidden view + sidebar listing).
 * Deliberately default-off: surfacing is opt-in, unlike the pre-setting
 * behavior which always split the canvas.
 */
export type AgentTabSurfacing = "off" | "surface";

const DEFAULT_LINK_OPEN_MODE: LinkOpenMode = "in-app";
export const DEFAULT_LINK_OPEN_SETTINGS: LinkOpenSettings = {
  default: DEFAULT_LINK_OPEN_MODE,
  markdown: DEFAULT_LINK_OPEN_MODE,
  terminal: DEFAULT_LINK_OPEN_MODE,
  github: DEFAULT_LINK_OPEN_MODE,
  image: DEFAULT_LINK_OPEN_MODE,
};
export const DEFAULT_TILE_PLACEMENT_SETTINGS: TilePlacementSettings = {
  default: "per-category",
  content: "tab",
  conversation: "tab",
  browser: "split",
  sideChat: "split",
};
const DEFAULT_AGENT_TAB_SURFACING: AgentTabSurfacing = "off";
// Mirrors xterm's `cursorStyle` union; kept as our own type so the settings
// surface doesn't take a value import from `@xterm/xterm`.
export type TerminalCursorStyle = "block" | "bar" | "underline";

export const DEFAULT_TERMINAL_CURSOR_STYLE: TerminalCursorStyle = "block";
export const DEFAULT_TERMINAL_CURSOR_BLINK = true;
/**
 * Auto, so a first-ever office opens on the view that actually fits the tile
 * it is in rather than on whichever one this build happens to list first.
 */
export const DEFAULT_AGENT_OFFICE_VIEW: OfficeViewChoice = "floor";

// Shape drawn when the terminal loses focus (xterm's `cursorInactiveStyle`,
// which never blinks). Bar/underline mirror the chosen shape so the cursor
// keeps its identity on blur; block falls back to a hollow outline so an
// unfocused pane stays visually distinct from a focused non-blinking block.
export type TerminalInactiveCursorStyle =
  | TerminalCursorStyle
  | "outline"
  | "none";

export function inactiveCursorStyleFor(
  style: TerminalCursorStyle,
): TerminalInactiveCursorStyle {
  return style === "block" ? "outline" : style;
}

/**
 * The readings a task navigator / sidebar row can print inline. Ordered as the
 * chip prints them; the stored list is always a subsequence of this one.
 */
export type NavigatorResourceMetric = "cpu" | "memory" | "processes";
/**
 * Every reading a row chip can draw, in chip order. Which of them draw is the
 * Resource monitor's Metrics selection, and whether any draw is its "Readings
 * on agent rows" switch (L-174) - see `useNavigatorResourceMetrics`.
 */
export const NAVIGATOR_RESOURCE_METRICS: ReadonlyArray<NavigatorResourceMetric> =
  ["cpu", "memory", "processes"];

// Default font sizes, shared with the Appearance panel so its reset-to-default
// affordance and the store's initial state stay a single source of truth.
export const DEFAULT_UI_FONT_SIZE = 15;
export const DEFAULT_CODE_FONT_SIZE = 12;

// Default worktree branch prefix, shared with the General panel so its
// reset-to-default affordance and the store's initial state stay a single
// source of truth.
export const DEFAULT_WORKTREE_BRANCH_PREFIX = "traycer/";

export const START_PAGE_WALLPAPER_STYLES = [
  "photo",
  "dither",
  "grain",
] as const;
export type StartPageWallpaperStyle =
  (typeof START_PAGE_WALLPAPER_STYLES)[number];
export const DEFAULT_START_PAGE_WALLPAPER_INTENSITY = 0.6;

/**
 * The personal start-page wallpaper's SETTINGS. `null` means no wallpaper. The
 * image bytes live in the appearance blob store
 * (`lib/appearance/start-page-wallpaper.ts`), never here.
 */
export interface StartPageWallpaper {
  readonly style: StartPageWallpaperStyle;
  /** 0..1. Applies to `dither` and `grain` only. */
  readonly intensity: number;
  /**
   * `dither` only: paint the tones from the accent ramp. Off dithers each RGB
   * channel on its own, so the image keeps its own colours.
   */
  readonly tintWithAccent: boolean;
  /**
   * The chosen file's name, or `null` when none is stored. Lives here rather
   * than beside the bytes (the appearance blob store) so metadata is all in
   * one place; `lib/appearance/start-page-wallpaper.ts` writes this row and
   * the blob together from a single entry point per user action, which is
   * what makes it safe to keep here without risking a name left over for an
   * image that is gone.
   */
  readonly name: string | null;
  /**
   * The curated catalog id this image came from, or `null` for a file the
   * user chose themselves. Only the gallery reads it - to ring the tile the
   * stored image came from - so an id whose entry has since left the manifest
   * simply rings nothing, and `name` keeps showing the title it was applied
   * under.
   */
  readonly curatedId: string | null;
}
export interface SettingsState {
  startPageWallpaper: StartPageWallpaper | null;
  showGreeting: boolean;
  showRecentHistory: boolean;
  setStartPageWallpaper: (wallpaper: StartPageWallpaper | null) => void;
  setShowGreeting: (visible: boolean) => void;
  setShowRecentHistory: (visible: boolean) => void;
  theme: ThemeMode;
  themePreset: ThemePreset;
  defaultSelection: HarnessModelSelection;
  defaultReasoning: ReasoningLevel;
  defaultServiceTier: ServiceTier;
  defaultPermission: PermissionMode;
  /**
   * Whether the saved default was Supervised or Auto-accept edits when this
   * install loaded it. Rehydration turns that default into Auto and sets this,
   * which keeps the one-time "removed" notice due until it is dismissed (the
   * `permission-modes-removed` announcement).
   */
  defaultPermissionWasRemoved: boolean;
  preventSleepWhileRunning: boolean;
  /**
   * Which office view an epic's agent office opens on when nobody has picked
   * one for that tile.
   *
   * A DEFAULT, not a setting the tiles follow: a tile that has been given a
   * view of its own keeps it, so changing this moves only the tiles nobody has
   * touched. `"auto"` measures the tile and picks by what fits.
   */
  agentOfficeDefaultView: OfficeViewChoice;
  /**
   * A monotonic counter bumped every time {@link agentOfficeDefaultView}
   * changes value. A following comm-graph tile records the generation its Auto
   * outcome was measured under, so a tile that was CLOSED while the default left
   * Auto and returned can tell a stale outcome from a still-current one on the
   * next mount - which a mounted-only witness cannot. Persisted, so a quiet
   * restart matches and does not force a re-measure.
   */
  agentOfficeDefaultViewGeneration: number;
  pointerCursors: boolean;
  uiFontSize: number;
  codeFontSize: number;
  /** Chosen UI font family name, or null to use the default (Figtree). */
  uiFontFamily: string | null;
  /** Chosen code font family name, or null to use the default mono stack. */
  codeFontFamily: string | null;
  /**
   * Chosen terminal font family name, or null to follow `codeFontFamily`
   * (which itself falls back to the default mono stack when unset).
   */
  terminalFontFamily: string | null;
  /** Chosen terminal font size, or null to follow `codeFontSize`. */
  terminalFontSize: number | null;
  /** Cursor shape drawn in the terminal (block/bar/underline). */
  terminalCursorStyle: TerminalCursorStyle;
  /** Whether the terminal cursor blinks while the terminal is focused. */
  terminalCursorBlink: boolean;
  artifactIconColorMode: EpicNodeIconColorMode;
  artifactIconColors: EpicNodeIconColors;
  /**
   * What the open-in-editor surfaces default to. Widened past `EditorId`
   * because Finder is a first-class choice in those menus; `"system"` is not,
   * being a PDF routing decision rather than something a user picks.
   */
  defaultEditor: DefaultOpenTarget | null;
  /**
   * Voice input (on-device dictation). Enabling it surfaces the mic button
   * and the dictation shortcut, and lets the host download the STT model.
   * The microphone stays closed until the user starts a dictation, and
   * `false` refuses capture even if a caller invokes start.
   */
  voiceInputEnabled: boolean;
  /** BCP-47-ish dictation language hint, or "auto". */
  voiceLanguage: string;
  /**
   * The voice calls speak in on this device, as the server names it, or null
   * to follow the server's default. Kept while the server does not offer it:
   * calls then use the default, and this voice again once it is back.
   */
  callVoice: string | null;
  /**
   * Prefix prepended verbatim to the branch name pre-filled when creating a
   * new worktree (no separator is auto-appended - the user types it, e.g.
   * `traycer/`, `anurag/`, `feat-`). Empty string means no prefix.
   */
  worktreeBranchPrefix: string;
  /**
   * Quote-to-composer affordance. Opt-out: enabling it (default) surfaces a
   * quote button when selecting assistant text, inserting the selection into
   * the chat composer as a blockquote.
   */
  quoteReplyEnabled: boolean;
  /** Whether Tracy, a Beta feature, has its place beside the person's tasks. */
  tracyEnabled: boolean;
  mobileSwipeHistory: boolean;
  /** Where app-rendered http(s) links open: default plus per-kind overrides. */
  linkOpen: LinkOpenSettings;
  browserSearchEngine: BrowserSearchEngine;
  /** Origins designated from terminal URL output for the host classifier. */
  browserDevOrigins: ReadonlyArray<string>;
  /** Where a tile lands on the canvas: default plus per-category overrides. */
  tilePlacement: TilePlacementSettings;
  /**
   * What happens visually when the agent opens a browser tab. The agent's
   * REPL tabs are a host capability, separate from link routing, and this
   * preference also governs suppressing them.
   */
  agentTabSurfacing: AgentTabSurfacing;
  /**
   * Cmd/Ctrl+Enter mid-turn steering. Opt-out (default ON): when enabled,
   * pressing Cmd+Enter while a turn is running on a steer-capable harness sends
   * the composer text as a same-turn steering message that jumps the pending
   * queue; plain Enter keeps queueing. Disabling it reverts Cmd+Enter to the
   * plain-Enter submit alias. Idle behavior is identical either way.
   */
  steerOnModEnterEnabled: boolean;
  /**
   * Whether a send that would end the running turn asks first. Turned off by
   * that question's "Don't ask again"; Settings turns it back on.
   */
  askBeforeEndingTurn: boolean;
  /**
   * Shared, user-level diff viewer configuration consumed by every git and
   * snapshot diff renderer. Persisted globally so the choice survives restarts
   * and live-updates all mounted viewers. Tile-local state (collapsed files)
   * is not part of this shape - it stays on the diff tile payload.
   */
  diffViewerPreferences: DiffViewerPreferences;
  /**
   * Line wrapping in the workspace file viewer. `null` means the user has made
   * no choice, and the render site resolves it from the pointer type instead -
   * a persisted boolean would carry one device's answer to every other device,
   * and whether wrapping is the right default is a fact about the input
   * hardware, not about the account.
   *
   * Deliberately separate from `diffViewerPreferences.wordWrap`: a file being
   * read is not a diff, and a wrap choice made while reading one must not
   * re-render every open diff.
   */
  workspaceFileWordWrap: boolean | null;
  /**
   * How tall an opened compact-dock pill panel stands, as a share of the chat
   * pane it is attached to (L-142, L-145).
   *
   * One value for every pill panel rather than one per section: the pills are
   * a switcher over a single slot attached to the composer, so a per-section
   * height would make the composer hop as you moved between them. Device-local
   * like the rest of this store, and one share rather than a per-pane size -
   * a tile and a full tab of the same conversation read the same way.
   */
  chatDockPanelHeight: number;
  /** App-wide audible cues selected for each notification event type. */
  notificationChimeSounds: NotificationChimeSoundsByEvent;
  /** Which kinds of notification interrupt on this computer. */
  notificationNotify: NotificationNotifyByEvent;
  /**
   * Whether the person wants the soundtrack on. A window's session follows it,
   * but not always at once: a launch or a sign-in opens the audio device on the
   * next gesture (`SoundtrackWarmupBridge`), and a sign-out ends the session and
   * leaves this set.
   */
  soundtrackEnabled: boolean;
  soundtrackDirector: MixDirectorId;
  /** A gain from 0 to 1. */
  soundtrackVolume: number;
  /** How long a music recording runs; the recording itself is never kept. */
  soundtrackRecordingLimit: RecordingLimitId;
  soundtrackRecordingQuality: RecordingQuality;
  /** Whether a task's status row carries previous, pause and next. */
  soundtrackPlaybackControls: boolean;
  /**
   * Whether the person has paused the music, across windows and restarts: a
   * launch with it set opens nothing at the first gesture, and Play does. It
   * can only be set where those controls can clear it, so turning Music on or
   * the controls off clears it too, and storage restores it only with them on.
   * The position in a track is not kept.
   */
  soundtrackPaused: boolean;
  setTheme: (theme: ThemeMode) => void;
  setThemePreset: (preset: ThemePreset) => void;
  /**
   * The permission mode a NEW conversation starts under when nothing more
   * specific applies.
   *
   * Deliberately NOT the only input to a new chat: a composer prefers the last
   * mode that host ran with (`composer-run-settings-store`, bucketed per host),
   * so this is the install's default - what a fresh host, or a fresh window with
   * no history, opens on. Session import reads the same ladder
   * (`newChatPermissionModeFor`) so an imported chat is no stricter and no
   * looser than one the user creates.
   *
   * Unclamped on write: this value is harness-agnostic, and the clamp against a
   * given harness's `supportedPermissionModes` belongs to the surface that
   * resolves one (`normalizePermissionMode`). Clamping here would let whichever
   * provider happened to be selected narrow an install-wide preference.
   */
  setDefaultPermission: (mode: PermissionMode) => void;
  setPreventSleepWhileRunning: (value: boolean) => void;
  setAgentOfficeDefaultView: (value: OfficeViewChoice) => void;
  setPointerCursors: (value: boolean) => void;
  setUiFontSize: (value: number) => void;
  setCodeFontSize: (value: number) => void;
  setUiFontFamily: (value: string | null) => void;
  setCodeFontFamily: (value: string | null) => void;
  setTerminalFontFamily: (value: string | null) => void;
  setTerminalFontSize: (value: number | null) => void;
  setTerminalCursorStyle: (value: TerminalCursorStyle) => void;
  setTerminalCursorBlink: (value: boolean) => void;
  setArtifactIconColorMode: (mode: EpicNodeIconColorMode) => void;
  setArtifactIconColor: (type: EpicNodeKind, color: string) => void;
  resetArtifactIconColors: () => void;
  setDefaultEditor: (id: DefaultOpenTarget | null) => void;
  setVoiceInputEnabled: (value: boolean) => void;
  setVoiceLanguage: (value: string) => void;
  setCallVoice: (value: string | null) => void;
  setWorktreeBranchPrefix: (value: string) => void;
  setQuoteReplyEnabled: (value: boolean) => void;
  setTracyEnabled: (value: boolean) => void;
  setMobileSwipeHistory: (value: boolean) => void;
  setLinkOpen: (patch: Partial<LinkOpenSettings>) => void;
  setBrowserSearchEngine: (engine: BrowserSearchEngine) => void;
  addBrowserDevOrigin: (origin: string) => void;
  removeBrowserDevOrigin: (origin: string) => void;
  setTilePlacement: (patch: Partial<TilePlacementSettings>) => void;
  setAgentTabSurfacing: (mode: AgentTabSurfacing) => void;
  setSteerOnModEnterEnabled: (value: boolean) => void;
  setAskBeforeEndingTurn: (value: boolean) => void;
  setDiffViewerPreferences: (preferences: DiffViewerPreferences) => void;
  patchDiffViewerPreferences: (patch: DiffViewerPreferencesPatch) => void;
  setWorkspaceFileWordWrap: (value: boolean | null) => void;
  setChatDockPanelHeight: (ratio: number) => void;
  setNotificationChimeSoundForEvent: (
    eventType: NotificationChimeEventType,
    value: NotificationChimeSound,
  ) => void;
  setNotificationNotifyForEvent: (
    eventType: NotificationChimeEventType,
    value: boolean,
  ) => void;
  setSoundtrackEnabled: (value: boolean) => void;
  setSoundtrackDirector: (value: MixDirectorId) => void;
  setSoundtrackVolume: (value: number) => void;
  setSoundtrackRecordingLimit: (value: RecordingLimitId) => void;
  setSoundtrackRecordingQuality: (value: RecordingQuality) => void;
  setSoundtrackPlaybackControls: (value: boolean) => void;
  setSoundtrackPaused: (value: boolean) => void;
}

type PersistedSettingsState = Pick<
  SettingsState,
  | "startPageWallpaper"
  | "showGreeting"
  | "showRecentHistory"
  | "theme"
  | "themePreset"
  | "defaultSelection"
  | "defaultReasoning"
  | "defaultServiceTier"
  | "defaultPermission"
  | "defaultPermissionWasRemoved"
  | "preventSleepWhileRunning"
  | "agentOfficeDefaultView"
  | "agentOfficeDefaultViewGeneration"
  | "pointerCursors"
  | "uiFontSize"
  | "codeFontSize"
  | "uiFontFamily"
  | "codeFontFamily"
  | "terminalFontFamily"
  | "terminalFontSize"
  | "terminalCursorStyle"
  | "terminalCursorBlink"
  | "artifactIconColorMode"
  | "artifactIconColors"
  | "defaultEditor"
  | "voiceInputEnabled"
  | "voiceLanguage"
  | "callVoice"
  | "worktreeBranchPrefix"
  | "quoteReplyEnabled"
  | "tracyEnabled"
  | "mobileSwipeHistory"
  | "linkOpen"
  | "browserSearchEngine"
  | "browserDevOrigins"
  | "tilePlacement"
  | "agentTabSurfacing"
  | "steerOnModEnterEnabled"
  | "askBeforeEndingTurn"
  | "diffViewerPreferences"
  | "workspaceFileWordWrap"
  | "chatDockPanelHeight"
  | "notificationChimeSounds"
  | "notificationNotify"
  | "soundtrackEnabled"
  | "soundtrackDirector"
  | "soundtrackVolume"
  | "soundtrackRecordingLimit"
  | "soundtrackRecordingQuality"
  | "soundtrackPlaybackControls"
  | "soundtrackPaused"
>;

type SetFn = (
  update: (state: SettingsState) => Partial<SettingsState> | SettingsState,
) => void;

function makeSetter<K extends keyof SettingsState>(
  set: SetFn,
  key: K,
): (value: SettingsState[K]) => void {
  return (value) => {
    set((s) => (s[key] === value ? s : { [key]: value }));
  };
}

function makeClampedFontSizeSetter<K extends "uiFontSize" | "codeFontSize">(
  set: SetFn,
  key: K,
  clamp: (value: number) => number,
): (value: number) => void {
  return (value) => {
    const next = clamp(value);
    set((s) => (s[key] === next ? s : { [key]: next }));
  };
}

// The UI font size scales the root font-size, so it is capped tighter than
// code/terminal sizes - anything above 20px starts breaking layout.
function clampUiFontSize(value: number): number {
  return Math.max(10, Math.min(20, Math.round(value)));
}

function clampCodeFontSize(value: number): number {
  return Math.max(10, Math.min(24, Math.round(value)));
}

function clampSoundtrackVolume(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function partializeSettingsState(state: SettingsState): PersistedSettingsState {
  return {
    ...retainLegacyLayoutFields("settings"),
    startPageWallpaper: state.startPageWallpaper,
    showGreeting: state.showGreeting,
    showRecentHistory: state.showRecentHistory,
    theme: state.theme,
    themePreset: state.themePreset,
    defaultSelection: state.defaultSelection,
    defaultReasoning: state.defaultReasoning,
    defaultServiceTier: state.defaultServiceTier,
    defaultPermission: state.defaultPermission,
    defaultPermissionWasRemoved: state.defaultPermissionWasRemoved,
    preventSleepWhileRunning: state.preventSleepWhileRunning,
    agentOfficeDefaultView: state.agentOfficeDefaultView,
    agentOfficeDefaultViewGeneration: state.agentOfficeDefaultViewGeneration,
    pointerCursors: state.pointerCursors,
    uiFontSize: state.uiFontSize,
    codeFontSize: state.codeFontSize,
    uiFontFamily: state.uiFontFamily,
    codeFontFamily: state.codeFontFamily,
    terminalFontFamily: state.terminalFontFamily,
    terminalFontSize: state.terminalFontSize,
    terminalCursorStyle: state.terminalCursorStyle,
    terminalCursorBlink: state.terminalCursorBlink,
    artifactIconColorMode: state.artifactIconColorMode,
    artifactIconColors: state.artifactIconColors,
    defaultEditor: state.defaultEditor,
    voiceInputEnabled: state.voiceInputEnabled,
    voiceLanguage: state.voiceLanguage,
    callVoice: state.callVoice,
    worktreeBranchPrefix: state.worktreeBranchPrefix,
    quoteReplyEnabled: state.quoteReplyEnabled,
    tracyEnabled: state.tracyEnabled,
    mobileSwipeHistory: state.mobileSwipeHistory,
    linkOpen: state.linkOpen,
    browserSearchEngine: state.browserSearchEngine,
    browserDevOrigins: state.browserDevOrigins,
    tilePlacement: state.tilePlacement,
    agentTabSurfacing: state.agentTabSurfacing,
    steerOnModEnterEnabled: state.steerOnModEnterEnabled,
    askBeforeEndingTurn: state.askBeforeEndingTurn,
    diffViewerPreferences: state.diffViewerPreferences,
    workspaceFileWordWrap: state.workspaceFileWordWrap,
    chatDockPanelHeight: state.chatDockPanelHeight,
    notificationChimeSounds: state.notificationChimeSounds,
    notificationNotify: state.notificationNotify,
    soundtrackEnabled: state.soundtrackEnabled,
    soundtrackDirector: state.soundtrackDirector,
    soundtrackVolume: state.soundtrackVolume,
    soundtrackRecordingLimit: state.soundtrackRecordingLimit,
    soundtrackRecordingQuality: state.soundtrackRecordingQuality,
    soundtrackPlaybackControls: state.soundtrackPlaybackControls,
    soundtrackPaused: state.soundtrackPaused,
  };
}

export const useSettingsStore = create<SettingsState>()(
  persistRouted(
    (set) => ({
      startPageWallpaper: null,
      showGreeting: true,
      showRecentHistory: true,
      setStartPageWallpaper: makeSetter(set, "startPageWallpaper"),
      setShowGreeting: makeSetter(set, "showGreeting"),
      setShowRecentHistory: makeSetter(set, "showRecentHistory"),
      theme: "system",
      themePreset: DEFAULT_THEME_PRESET,
      defaultSelection: DEFAULT_SELECTION,
      defaultReasoning: DEFAULT_REASONING,
      defaultServiceTier: DEFAULT_SERVICE_TIER,
      defaultPermission: DEFAULT_PERMISSION,
      defaultPermissionWasRemoved: false,
      preventSleepWhileRunning: false,
      agentOfficeDefaultView: DEFAULT_AGENT_OFFICE_VIEW,
      agentOfficeDefaultViewGeneration: 0,
      pointerCursors: true,
      uiFontSize: DEFAULT_UI_FONT_SIZE,
      codeFontSize: DEFAULT_CODE_FONT_SIZE,
      uiFontFamily: null,
      codeFontFamily: null,
      terminalFontFamily: null,
      terminalFontSize: null,
      terminalCursorStyle: DEFAULT_TERMINAL_CURSOR_STYLE,
      terminalCursorBlink: DEFAULT_TERMINAL_CURSOR_BLINK,
      artifactIconColorMode: "byType",
      artifactIconColors: DEFAULT_EPIC_NODE_ICON_COLORS,
      defaultEditor: "vscode",
      voiceInputEnabled: false,
      voiceLanguage: "auto",
      callVoice: null,
      worktreeBranchPrefix: DEFAULT_WORKTREE_BRANCH_PREFIX,
      quoteReplyEnabled: true,
      tracyEnabled: false,
      mobileSwipeHistory: false,
      linkOpen: DEFAULT_LINK_OPEN_SETTINGS,
      browserSearchEngine: "google",
      browserDevOrigins: [],
      tilePlacement: DEFAULT_TILE_PLACEMENT_SETTINGS,
      agentTabSurfacing: DEFAULT_AGENT_TAB_SURFACING,
      steerOnModEnterEnabled: true,
      askBeforeEndingTurn: true,
      diffViewerPreferences: DEFAULT_DIFF_VIEWER_PREFERENCES,
      workspaceFileWordWrap: null,
      chatDockPanelHeight: CHAT_DOCK_PANEL_DEFAULT_HEIGHT_RATIO,
      notificationChimeSounds: DEFAULT_NOTIFICATION_CHIME_SOUNDS,
      notificationNotify: DEFAULT_NOTIFICATION_NOTIFY,
      soundtrackEnabled: false,
      soundtrackDirector: DEFAULT_MIX_DIRECTOR,
      soundtrackVolume: MIX_TUNING.volume.initial,
      soundtrackRecordingLimit: DEFAULT_RECORDING_LIMIT,
      soundtrackRecordingQuality: DEFAULT_RECORDING_QUALITY,
      soundtrackPlaybackControls: false,
      soundtrackPaused: false,
      setTheme: makeSetter(set, "theme"),
      setThemePreset: (themePreset) => {
        void useThemeLibraryStore
          .getState()
          .clearSelection()
          .then((cleared) => {
            if (cleared) set({ themePreset });
          });
      },
      setDefaultPermission: makeSetter(set, "defaultPermission"),
      setPreventSleepWhileRunning: makeSetter(set, "preventSleepWhileRunning"),
      // Not `makeSetter`: a real change also rolls the generation to a fresh
      // collision-free stamp, so a tile closed across the change can tell a
      // stale Auto outcome from a current one on remount - even against another
      // window that changed the default at the same time.
      setAgentOfficeDefaultView: (value) =>
        set((s) =>
          s.agentOfficeDefaultView === value
            ? s
            : {
                agentOfficeDefaultView: value,
                agentOfficeDefaultViewGeneration:
                  nextAgentOfficeDefaultViewGeneration(),
              },
        ),
      setPointerCursors: makeSetter(set, "pointerCursors"),
      setUiFontSize: makeClampedFontSizeSetter(
        set,
        "uiFontSize",
        clampUiFontSize,
      ),
      setCodeFontSize: makeClampedFontSizeSetter(
        set,
        "codeFontSize",
        clampCodeFontSize,
      ),
      setUiFontFamily: makeSetter(set, "uiFontFamily"),
      setCodeFontFamily: makeSetter(set, "codeFontFamily"),
      setTerminalFontFamily: makeSetter(set, "terminalFontFamily"),
      setTerminalFontSize: (value) => {
        const next = value === null ? null : clampCodeFontSize(value);
        set((s) =>
          s.terminalFontSize === next ? s : { terminalFontSize: next },
        );
      },
      setTerminalCursorStyle: makeSetter(set, "terminalCursorStyle"),
      setTerminalCursorBlink: makeSetter(set, "terminalCursorBlink"),
      setArtifactIconColorMode: makeSetter(set, "artifactIconColorMode"),
      setArtifactIconColor: (type, color) => {
        const next = normalizeEpicNodeIconColor(color);
        if (next === null) return;
        set((s) =>
          s.artifactIconColors[type] === next
            ? s
            : {
                artifactIconColors: {
                  ...s.artifactIconColors,
                  [type]: next,
                },
              },
        );
      },
      resetArtifactIconColors: () => {
        set((s) =>
          s.artifactIconColors === DEFAULT_EPIC_NODE_ICON_COLORS
            ? s
            : { artifactIconColors: DEFAULT_EPIC_NODE_ICON_COLORS },
        );
      },
      setDefaultEditor: (id) => {
        set((s) => (s.defaultEditor === id ? s : { defaultEditor: id }));
      },
      setVoiceInputEnabled: makeSetter(set, "voiceInputEnabled"),
      setVoiceLanguage: makeSetter(set, "voiceLanguage"),
      setCallVoice: makeSetter(set, "callVoice"),
      setWorktreeBranchPrefix: makeSetter(set, "worktreeBranchPrefix"),
      setQuoteReplyEnabled: makeSetter(set, "quoteReplyEnabled"),
      setTracyEnabled: makeSetter(set, "tracyEnabled"),
      setMobileSwipeHistory: makeSetter(set, "mobileSwipeHistory"),
      setBrowserSearchEngine: (browserSearchEngine) =>
        set({ browserSearchEngine }),
      setLinkOpen: (patch) => {
        set((s) => ({ linkOpen: { ...s.linkOpen, ...patch, chosen: true } }));
      },
      addBrowserDevOrigin: (origin) => {
        withPreferenceOperation(
          { kind: "list-add", list: "browser-dev-origins", item: origin },
          () => {
            set((s) => {
              const added = addToDeviceList(
                s.browserDevOrigins,
                origin,
                "browser-dev-origins",
              );
              return added.kind === "applied"
                ? { browserDevOrigins: added.list }
                : s;
            });
          },
        );
      },
      removeBrowserDevOrigin: (origin) => {
        withPreferenceOperation(
          { kind: "list-remove", list: "browser-dev-origins", item: origin },
          () => {
            set((s) => {
              const browserDevOrigins = removeFromDeviceList(
                s.browserDevOrigins,
                origin,
              );
              return browserDevOrigins === s.browserDevOrigins
                ? s
                : { browserDevOrigins };
            });
          },
        );
      },
      setTilePlacement: (patch) => {
        set((s) => ({ tilePlacement: { ...s.tilePlacement, ...patch } }));
      },
      setAgentTabSurfacing: makeSetter(set, "agentTabSurfacing"),
      setSteerOnModEnterEnabled: makeSetter(set, "steerOnModEnterEnabled"),
      setAskBeforeEndingTurn: makeSetter(set, "askBeforeEndingTurn"),
      setDiffViewerPreferences: makeSetter(set, "diffViewerPreferences"),
      patchDiffViewerPreferences: (patch) => {
        set((s) => ({
          diffViewerPreferences: {
            ...s.diffViewerPreferences,
            ...patch,
          },
        }));
      },
      setWorkspaceFileWordWrap: makeSetter(set, "workspaceFileWordWrap"),
      // Clamped on write as well as on read. This setter is only the write
      // half: the persist middleware merges a stored value straight into
      // state, so a record rehydrated from another version of this app (or
      // hand-edited) reaches the store unclamped. What keeps it from burying
      // the transcript under a pane-high dock panel is the READ-side clamp in
      // `ChatDockAttachedPanelBody`, which is the half
      // `chat-dock-panel-height.ts` documents - do not delete it as
      // redundant.
      setChatDockPanelHeight: (ratio) => {
        set({ chatDockPanelHeight: clampChatDockPanelHeightRatio(ratio) });
      },
      setNotificationChimeSoundForEvent: (eventType, value) => {
        set((state) =>
          state.notificationChimeSounds[eventType] === value
            ? state
            : {
                notificationChimeSounds: {
                  ...state.notificationChimeSounds,
                  [eventType]: value,
                },
              },
        );
      },
      setNotificationNotifyForEvent: (eventType, value) => {
        set((state) =>
          state.notificationNotify[eventType] === value
            ? state
            : {
                notificationNotify: {
                  ...state.notificationNotify,
                  [eventType]: value,
                },
              },
        );
      },
      setSoundtrackEnabled: (value) => {
        set((s) => ({
          soundtrackEnabled: value,
          soundtrackPaused: !value && s.soundtrackPaused,
        }));
      },
      setSoundtrackDirector: makeSetter(set, "soundtrackDirector"),
      setSoundtrackPlaybackControls: (value) => {
        set((s) => ({
          soundtrackPlaybackControls: value,
          soundtrackPaused: value && s.soundtrackPaused,
        }));
      },
      setSoundtrackPaused: makeSetter(set, "soundtrackPaused"),
      setSoundtrackVolume: (value) => {
        const next = clampSoundtrackVolume(value);
        set((s) =>
          s.soundtrackVolume === next ? s : { soundtrackVolume: next },
        );
      },
      setSoundtrackRecordingLimit: makeSetter(set, "soundtrackRecordingLimit"),
      setSoundtrackRecordingQuality: makeSetter(
        set,
        "soundtrackRecordingQuality",
      ),
    }),
    {
      ...basePersistOptions(persistKey(STORE_KEYS.settings)),
      storage: createJSONStorage(() => preferenceStorage),
      partialize: partializeSettingsState,
      // Defensive re-derivation of `worktreeBranchPrefix` on every rehydration
      // (mirrors `workspace-folders-store.ts`'s `merge`): a hand-edited or
      // otherwise corrupted localStorage value would otherwise rehydrate
      // verbatim (the default shallow merge takes persisted fields as-is),
      // flow straight into branch composition, and still mount the editor
      // showing it as healthy. `workspaceFileWordWrap` is re-derived for a
      // narrower reason: its `null` carries meaning ("the user has not
      // chosen"), and any non-boolean that rehydrated verbatim would be
      // neither `true`, `false`, nor that third state - a truthy string would
      // read as "wrap on, chosen deliberately" and the pointer-type default
      // could never be reached again. `linkOpen`, `tilePlacement` and
      // `agentTabSurfacing` are resolved from the persisted record rather than
      // from `merged` because this is also where the one-shot migration off
      // their pre-refactor keys runs. `agentOfficeDefaultView` is re-derived
      // because its vocabulary is a REGISTRY: a blob written by a build that
      // ships more office views than this one names a view nothing here can
      // plan, and it has to come back as Auto - which always has an answer -
      // rather than as that name. `defaultSelection` is re-derived because
      // nothing writes it after first launch, so a blob saved before
      // `profileId` existed keeps that older shape forever (see
      // `resolvePersistedDefaultSelection`). `artifactIconColors` is
      // re-derived because a blob saved before a node kind existed (html,
      // canvas, file) has no colour for it, and that kind's glyph would render
      // untinted forever while every other kind is coloured.
      // `defaultPermission` is re-derived because Supervised and Auto-accept
      // edits were removed: a saved one becomes Auto, and
      // `defaultPermissionWasRemoved` remembers that it did. `callVoice` is
      // re-derived because the server refuses a call that asks for a voice by
      // a name it cannot be. Every other field keeps the default shallow merge
      // behavior.
      merge: (persistedState, currentState) => {
        const persisted: Record<string, unknown> = isRecord(persistedState)
          ? persistedState
          : {};
        const merged: SettingsState = { ...currentState, ...persisted };
        return {
          ...merged,
          mobileSwipeHistory: persisted.mobileSwipeHistory === true,
          callVoice: isVoiceName(persisted.callVoice)
            ? persisted.callVoice
            : null,
          ...resolvePersistedDefaultPermission(persisted),
          startPageWallpaper: parseStartPageWallpaper(
            persisted.startPageWallpaper,
          ),
          defaultSelection: resolvePersistedDefaultSelection(
            persisted.defaultSelection,
          ),
          artifactIconColors: normalizeEpicNodeIconColors(
            persisted.artifactIconColors,
          ),
          showGreeting:
            typeof persisted.showGreeting === "boolean"
              ? persisted.showGreeting
              : true,
          showRecentHistory:
            typeof persisted.showRecentHistory === "boolean"
              ? persisted.showRecentHistory
              : true,
          worktreeBranchPrefix:
            typeof merged.worktreeBranchPrefix === "string" &&
            worktreeBranchPrefixError(merged.worktreeBranchPrefix) === null
              ? merged.worktreeBranchPrefix
              : DEFAULT_WORKTREE_BRANCH_PREFIX,
          agentOfficeDefaultView: resolvePersistedAgentOfficeView(
            persisted.agentOfficeDefaultView,
          ),
          agentOfficeDefaultViewGeneration:
            resolvePersistedAgentOfficeGeneration(
              persisted.agentOfficeDefaultViewGeneration,
            ),
          agentTabSurfacing: resolvePersistedAgentTabSurfacing(persisted),
          linkOpen: resolvePersistedLinkOpen(persisted),
          browserSearchEngine: isBrowserSearchEngine(
            persisted.browserSearchEngine,
          )
            ? persisted.browserSearchEngine
            : "google",
          tilePlacement: resolvePersistedTilePlacement(persisted),
          browserDevOrigins: Array.isArray(merged.browserDevOrigins)
            ? merged.browserDevOrigins.filter(
                (origin) => typeof origin === "string",
              )
            : [],
          // Desktop writes individual fields. A first change to word wrap,
          // for example, has no other diff options in the saved record.
          diffViewerPreferences: normalizeDiffViewerPreferences(
            persisted.diffViewerPreferences,
            DEFAULT_DIFF_VIEWER_PREFERENCES,
          ),
          workspaceFileWordWrap:
            typeof merged.workspaceFileWordWrap === "boolean"
              ? merged.workspaceFileWordWrap
              : null,
          notificationChimeSounds: resolvePersistedNotificationChimeSounds(
            persisted.notificationChimeSounds,
            persisted.notificationChimeSound,
          ),
          notificationNotify: resolvePersistedNotificationNotify(
            persisted.notificationNotify,
          ),
          tracyEnabled: persisted.tracyEnabled === true,
          soundtrackEnabled: persisted.soundtrackEnabled === true,
          soundtrackDirector: isMixDirectorId(persisted.soundtrackDirector)
            ? persisted.soundtrackDirector
            : DEFAULT_MIX_DIRECTOR,
          soundtrackVolume:
            typeof persisted.soundtrackVolume === "number" &&
            Number.isFinite(persisted.soundtrackVolume)
              ? clampSoundtrackVolume(persisted.soundtrackVolume)
              : MIX_TUNING.volume.initial,
          soundtrackRecordingLimit: isRecordingLimitId(
            persisted.soundtrackRecordingLimit,
          )
            ? persisted.soundtrackRecordingLimit
            : DEFAULT_RECORDING_LIMIT,
          soundtrackRecordingQuality: isRecordingQuality(
            persisted.soundtrackRecordingQuality,
          )
            ? persisted.soundtrackRecordingQuality
            : DEFAULT_RECORDING_QUALITY,
          soundtrackPlaybackControls:
            persisted.soundtrackPlaybackControls === true,
          soundtrackPaused:
            persisted.soundtrackPlaybackControls === true &&
            persisted.soundtrackPaused === true,
        };
      },
    },
  ),
);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * The persisted `defaultSelection`, with `profileId` always a string or
 * `null`. A blob written before profiles existed holds only
 * `{ harnessId, modelSlug }`; spread as-is, that missing key reaches every
 * surface seeded from this default as `undefined`, and a request schema that
 * takes `string | null` refuses it (the bot create form did). A selection
 * whose harness or model is unreadable falls back to `DEFAULT_SELECTION`.
 */
function resolvePersistedDefaultSelection(
  value: unknown,
): HarnessModelSelection {
  if (!isRecord(value)) return DEFAULT_SELECTION;
  const harnessId =
    typeof value.harnessId === "string"
      ? normalizeProviderId(value.harnessId)
      : null;
  if (harnessId === null || typeof value.modelSlug !== "string") {
    return DEFAULT_SELECTION;
  }
  return {
    harnessId,
    modelSlug: value.modelSlug,
    profileId: typeof value.profileId === "string" ? value.profileId : null,
  };
}

function parseStartPageWallpaper(value: unknown): StartPageWallpaper | null {
  if (!isRecord(value)) return null;
  const style = START_PAGE_WALLPAPER_STYLES.find(
    (candidate) => candidate === value.style,
  );
  if (style === undefined) return null;
  const intensity = value.intensity;
  return {
    style,
    intensity:
      typeof intensity === "number" &&
      Number.isFinite(intensity) &&
      intensity >= 0 &&
      intensity <= 1
        ? intensity
        : DEFAULT_START_PAGE_WALLPAPER_INTENSITY,
    tintWithAccent:
      typeof value.tintWithAccent === "boolean" ? value.tintWithAccent : true,
    // Untrusted input (a chosen file's name): cap its length the way theme
    // names and other user-authored strings are capped elsewhere.
    name: typeof value.name === "string" ? value.name.slice(0, 256) : null,
    curatedId:
      typeof value.curatedId === "string" ? value.curatedId.slice(0, 64) : null,
  };
}

function resolvePersistedNotificationChimeSounds(
  value: unknown,
  legacyValue: unknown,
): NotificationChimeSoundsByEvent {
  const persisted = isRecord(value) ? value : {};
  const legacySound = isNotificationChimeSound(legacyValue)
    ? legacyValue
    : null;
  const resolved: Record<NotificationChimeEventType, NotificationChimeSound> = {
    ...DEFAULT_NOTIFICATION_CHIME_SOUNDS,
  };

  for (const eventType of NOTIFICATION_CHIME_EVENT_TYPES) {
    const eventSound = persisted[eventType];
    const collaborationSound =
      eventType === "info" ? persisted.collaboration : undefined;
    if (isNotificationChimeSound(eventSound)) {
      resolved[eventType] = eventSound;
    } else if (isNotificationChimeSound(collaborationSound)) {
      resolved[eventType] = collaborationSound;
    } else if (legacySound !== null) {
      resolved[eventType] = legacySound;
    }
  }

  return resolved;
}

/**
 * Per kind, the stored switch when it is a boolean and the default otherwise:
 * a blob written before the switches existed, or before a kind was added,
 * takes that kind's default rather than turning it on or off by accident.
 */
function resolvePersistedNotificationNotify(
  value: unknown,
): NotificationNotifyByEvent {
  const persisted = isRecord(value) ? value : {};
  const resolved: Record<NotificationChimeEventType, boolean> = {
    ...DEFAULT_NOTIFICATION_NOTIFY,
  };
  for (const eventType of NOTIFICATION_CHIME_EVENT_TYPES) {
    const stored = persisted[eventType];
    if (typeof stored === "boolean") resolved[eventType] = stored;
  }
  return resolved;
}

export function isLinkOpenMode(value: unknown): value is LinkOpenMode {
  return value === "in-app" || value === "external";
}

export function isLinkOpenDefault(
  value: unknown,
): value is LinkOpenSettings["default"] {
  return isLinkOpenMode(value) || value === "per-kind";
}

export function isTilePlacement(value: unknown): value is TilePlacement {
  return value === "tab" || value === "split";
}

export function isBrowserTilePlacement(
  value: unknown,
): value is BrowserTilePlacement {
  return isTilePlacement(value) || value === "pip";
}

export function isTilePlacementDefault(
  value: unknown,
): value is TilePlacementSettings["default"] {
  return isTilePlacement(value) || value === "per-category";
}

export function isAgentTabSurfacing(
  value: unknown,
): value is AgentTabSurfacing {
  return value === "off" || value === "surface";
}

/** The configured mode for one link kind; the global default wins unless it
 * defers to the per-kind overrides. */
export function linkOpenModeForKind(
  settings: LinkOpenSettings,
  kind: LinkKindSetting | "service",
): LinkOpenMode {
  if (kind === "service") {
    // Older clients persisted the defaults even without a choice. Any
    // non-default value is evidence the person set how links should open.
    if (settings.default === "per-kind") return settings.markdown;
    if (
      !settings.chosen &&
      settings.markdown === "in-app" &&
      settings.terminal === "in-app" &&
      settings.github === "in-app" &&
      settings.image === "in-app"
    )
      return "external";
    return settings.default;
  }
  return settings.default === "per-kind" ? settings[kind] : settings.default;
}

/** The setting row each placement category reads. Spelled out because the
 * category words are the resolver's and the keys are the store's; a total
 * record keeps the two in step when either side grows. */
const TILE_PLACEMENT_KEY_BY_CATEGORY: Record<
  TilePlacementCategory,
  Exclude<keyof TilePlacementSettings, "default">
> = {
  content: "content",
  conversation: "conversation",
  browser: "browser",
  "side-chat": "sideChat",
};

/** Same shape for tiles: the global default wins unless it defers per
 * category. Only `browser` can answer `pip`. */
export function tilePlacementForCategory(
  settings: TilePlacementSettings,
  category: TilePlacementCategory,
): BrowserTilePlacement {
  return settings.default === "per-category"
    ? settings[TILE_PLACEMENT_KEY_BY_CATEGORY[category]]
    : settings.default;
}

/**
 * Rehydration for the link/tile/agent settings, which doubles as the one-shot
 * migration off the pre-refactor keys (`browserLinkDefaultMode`,
 * `{terminal,markdown}BrowserLinkOpenMode`, `agentTabSurfacingMode`). The old
 * keys are read here and nowhere else; `partialize` does not list them, so the
 * next write drops them. `github` and `image` are new kinds with no legacy
 * value - they take the default.
 */
function resolvePersistedLinkOpen(
  persisted: Record<string, unknown>,
): LinkOpenSettings {
  const stored: Record<string, unknown> = isRecord(persisted.linkOpen)
    ? persisted.linkOpen
    : {};
  return {
    ...(stored.chosen === true ? { chosen: true } : {}),
    default: resolveLinkOpenDefault(
      stored.default,
      persisted.browserLinkDefaultMode,
    ),
    markdown: resolveLinkOpenMode(
      stored.markdown,
      persisted.markdownBrowserLinkOpenMode,
    ),
    terminal: resolveLinkOpenMode(
      stored.terminal,
      persisted.terminalBrowserLinkOpenMode,
    ),
    github: resolveLinkOpenMode(stored.github, null),
    image: resolveLinkOpenMode(stored.image, null),
  };
}

function resolveLinkOpenDefault(
  value: unknown,
  legacy: unknown,
): LinkOpenSettings["default"] {
  if (isLinkOpenDefault(value)) return value;
  if (isLinkOpenDefault(legacy)) return legacy;
  return DEFAULT_LINK_OPEN_SETTINGS.default;
}

function resolveLinkOpenMode(value: unknown, legacy: unknown): LinkOpenMode {
  if (isLinkOpenMode(value)) return value;
  if (isLinkOpenMode(legacy)) return legacy;
  return DEFAULT_LINK_OPEN_MODE;
}

/**
 * The retired `agentTabSurfacingMode` migrates into `agentTabSurfacing` ONLY
 * (see `resolvePersistedAgentTabSurfacing`). It described what an
 * AGENT-opened tab did, and the new browser placement governs every browser
 * open - so carrying `pip` across would float every link the user clicks,
 * which is not what the old setting ever said. Both legacy values leave the
 * browser placement at its default.
 */
function resolvePersistedTilePlacement(
  persisted: Record<string, unknown>,
): TilePlacementSettings {
  const stored: Record<string, unknown> = isRecord(persisted.tilePlacement)
    ? persisted.tilePlacement
    : {};
  return {
    default: isTilePlacementDefault(stored.default)
      ? stored.default
      : DEFAULT_TILE_PLACEMENT_SETTINGS.default,
    content: isTilePlacement(stored.content)
      ? stored.content
      : DEFAULT_TILE_PLACEMENT_SETTINGS.content,
    conversation: isTilePlacement(stored.conversation)
      ? stored.conversation
      : DEFAULT_TILE_PLACEMENT_SETTINGS.conversation,
    browser: isBrowserTilePlacement(stored.browser)
      ? stored.browser
      : DEFAULT_TILE_PLACEMENT_SETTINGS.browser,
    // Newer than the other rows: a blob written before it existed takes the
    // default, which is the split-beside-the-source the feature always did.
    sideChat: isTilePlacement(stored.sideChat)
      ? stored.sideChat
      : DEFAULT_TILE_PLACEMENT_SETTINGS.sideChat,
  };
}

/** Normalize retired choices; unknown defaults use Floor. */
function resolvePersistedAgentOfficeView(value: unknown): OfficeViewChoice {
  if (value === "towers" || value === "city") return "building";
  if (typeof value !== "string") return DEFAULT_AGENT_OFFICE_VIEW;
  return (
    OFFICE_VIEW_CHOICES.find((id) => id === value) ?? DEFAULT_AGENT_OFFICE_VIEW
  );
}

/**
 * The generation is a monotonic stamp a tile compares for equality to decide
 * whether an inherited Auto outcome still holds, and the setter reads it back
 * to increment. A blob with a non-number (a string increments as `"5" + 1 ->
 * "51"`), a negative, or a fractional generation would never match a tile's
 * stamp - every inherited office would remeasure on each reload - so anything
 * that is not already a finite non-negative integer resets to the baseline 0.
 */
function resolvePersistedAgentOfficeGeneration(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0
    ? value
    : 0;
}

function nextAgentOfficeDefaultViewGeneration(): number {
  // A collision-free revision stamp, NOT a per-window counter. The generation
  // is compared by EQUALITY - a tile trusts its Auto outcome only while its
  // stamp still equals the current generation - so two windows that change the
  // default before either sees the other's `storage` event must not land on the
  // same next value. `+1` guarantees they collide; a random draw over the
  // safe-integer range does not, and ordering is never read here.
  return Math.floor(Math.random() * Number.MAX_SAFE_INTEGER);
}

/**
 * The saved default as this build runs it: Supervised and Auto-accept edits
 * were removed and read as Auto, and the flag remembers that one was saved so
 * the one-time notice stays due across rehydrations.
 */
function resolvePersistedDefaultPermission(
  persisted: Record<string, unknown>,
): Pick<SettingsState, "defaultPermission" | "defaultPermissionWasRemoved"> {
  const saved = persisted.defaultPermission;
  if (typeof saved !== "string" || !isPermissionMode(saved)) {
    return {
      defaultPermission: DEFAULT_PERMISSION,
      defaultPermissionWasRemoved:
        persisted.defaultPermissionWasRemoved === true,
    };
  }
  const runsAs = toSelectablePermissionMode(saved);
  return {
    defaultPermission: runsAs,
    defaultPermissionWasRemoved:
      persisted.defaultPermissionWasRemoved === true || runsAs !== saved,
  };
}

function resolvePersistedAgentTabSurfacing(
  persisted: Record<string, unknown>,
): AgentTabSurfacing {
  if (isAgentTabSurfacing(persisted.agentTabSurfacing)) {
    return persisted.agentTabSurfacing;
  }
  const legacy = persisted.agentTabSurfacingMode;
  if (legacy === "pip" || legacy === "tile") return "surface";
  return DEFAULT_AGENT_TAB_SURFACING;
}

/**
 * Rehydrate this store when another window writes its persisted key (or
 * clears storage entirely - a `null` event key). Still exported under its own
 * name rather than inlined at the call below, so it is callable from app
 * bootstrap and from a test without relying on import order to have wired it
 * up; the mechanism itself now lives in `lib/persist` because the layout and
 * left-panel stores need exactly the same one.
 */
export function initSettingsCrossWindowSync(): void {
  installCrossWindowRehydrate(
    useSettingsStore,
    persistKey(STORE_KEYS.settings),
  );
}

initSettingsCrossWindowSync();
