import { EPIC_REPLICAS_MAX_LIVE } from "./budget-limits";

/**
 * The caps that decide how much of the app stays RESIDENT while the user is
 * elsewhere, plus the byte allowances for image prefetch and caching, chosen
 * once per shell.
 *
 * All four used to be bare module constants with no platform branch, so the
 * phone ran the old desktop numbers (five mounted top-level surfaces, five
 * live epic runtimes, six warm chats, six lingering terminals). A desktop
 * renderer has a 4 GB ceiling for that; iOS kills the WebContent process at
 * 2 GB, and the 2026-09-03 field report reached it by opening tasks one after
 * another (lag by six, kill by eight). Both shells mount two top-level surfaces,
 * since each holds its whole DOM and React tree; the desktop's warm session
 * pools stay larger.
 *
 * The retained-surface count is the heavier lever and is lowered furthest.
 * The live-epic cap stays ABOVE it on purpose: a surface past the retention
 * window drops its DOM but its session stays warm, so re-entering re-mounts
 * against a live replica instead of taking a cold open. The chat and
 * terminal pools follow the same ratio.
 *
 * Read lazily by every consumer (registries resolve the cap on each walk,
 * the surface retention on each recompute), so the shell may select the
 * profile whenever its bootstrap runs - it does not have to beat module
 * evaluation of the registries.
 */
export interface RetentionProfile {
  /** Calibrated managed-data allowance; count caps remain a backstop. */
  readonly maxManagedDataBytes: number;
  /** Live epic sessions, mounted ones included (`OpenEpicSessionRegistry`). */
  readonly maxLiveEpics: number;
  /** How long unknown agent activity may defer epic cap eviction. */
  readonly unknownActivityCapGraceMs: number;
  /**
   * Top-level tabs kept mounted, the visible one included (`TopLevelTabHost`):
   * the tab on screen and the one before it.
   */
  readonly retainedTopLevelSurfaces: number;
  /**
   * Extra already-mounted top-level tabs allowed past
   * {@link retainedTopLevelSurfaces} while they hold an unsaved editor draft.
   * Bounded strictly below `maxLiveEpics - retainedTopLevelSurfaces` so draft
   * retention can never starve live-epic cap or byte-budget eviction (and 0 on
   * mobile, where iOS jetsam bounds total mounted surfaces).
   */
  readonly maxDraftRetainedSurfaces: number;
  /** Lease-free warm chat sessions (`ChatSessionRegistry`). */
  readonly maxWarmChatSessions: number;
  /** Lingering plain terminals (`TerminalSessionRegistry`). */
  readonly maxLingeringPlainTerminals: number;
  /** Raw draft bytes the visible composer's idle prefetch may plan to warm. */
  readonly visibleDraftImagePrefetchBytes: number;
  /**
   * Decoded-byte budget for the renderer-side transcript image store
   * (`lib/attachments/transcript-image-bytes-store.ts`). Chat and artifact
   * attachments re-enter as unary `bytesBase64` on every relaunch without it.
   */
  readonly transcriptImageCacheBytes: number;
  /**
   * Upper bound on the `@pierre/diffs` highlighter pool
   * (`DiffWorkerPoolProvider`). A cap, not the size: the provider still takes
   * the smaller of this and what the machine's core count justifies.
   *
   * A count like the four above, and the only one whose unit is a WORKER
   * ISOLATE rather than a JS object graph - an 834 KB bundle, an Oniguruma
   * WASM engine, both themes and every grammar that isolate has been asked
   * for, none of which a main-thread heap snapshot can see. The phone runs
   * ONE: a single visible diff is the only thing a phone-layout shell can
   * show, so the parallelism the desktop buys with two more isolates has
   * nothing to spend itself on there.
   */
  readonly maxDiffHighlightWorkers: number;
  /**
   * How long the diff highlighter pool may sit with NO diff surface on screen
   * before its worker isolates are terminated.
   *
   * The one TIME cap among the counts, and per-profile where
   * {@link PARK_HIDDEN_EPIC_AFTER_MS} is not, because it prices a rebuild
   * rather than a statement about attention: bringing the isolates back costs
   * a WASM engine and a grammar re-resolve each. Desktop can afford to wait
   * five minutes for a user who is plainly reading diffs; the phone, whose
   * process ceiling every resident isolate counts against, waits 45 s.
   *
   * Termination leaves every mounted diff body in place (see
   * `lib/diff/diff-worker-pool-demand.ts`), so the window only decides how
   * soon an idle isolate is given back - never what a hidden tab shows when
   * it comes back.
   */
  readonly diffWorkerPoolIdleMs: number;
}

/** Electron desktop and the browser: the numbers the app has always run. */
export const DESKTOP_RETENTION_PROFILE: RetentionProfile = Object.freeze({
  maxManagedDataBytes: 160 * 1024 * 1024,
  maxLiveEpics: EPIC_REPLICAS_MAX_LIVE,
  unknownActivityCapGraceMs: 60_000,
  retainedTopLevelSurfaces: 2,
  maxDraftRetainedSurfaces: 2,
  maxWarmChatSessions: 6,
  maxLingeringPlainTerminals: 6,
  visibleDraftImagePrefetchBytes: 16 * 1024 * 1024,
  transcriptImageCacheBytes: 64 * 1024 * 1024,
  maxDiffHighlightWorkers: 3,
  diffWorkerPoolIdleMs: 5 * 60_000,
});

/** The installed Capacitor app: a 2 GB process ceiling, one visible tab. */
export const MOBILE_RETENTION_PROFILE: RetentionProfile = Object.freeze({
  maxManagedDataBytes: 96 * 1024 * 1024,
  maxLiveEpics: 3,
  unknownActivityCapGraceMs: 60_000,
  retainedTopLevelSurfaces: 2,
  maxDraftRetainedSurfaces: 0,
  maxWarmChatSessions: 3,
  maxLingeringPlainTerminals: 3,
  visibleDraftImagePrefetchBytes: 8 * 1024 * 1024,
  transcriptImageCacheBytes: 16 * 1024 * 1024,
  maxDiffHighlightWorkers: 1,
  diffWorkerPoolIdleMs: 45_000,
});

/**
 * How long an epic must have had NO visible pane in ANY window before its tabs
 * are parked - every host subscription they cause released, the tabs themselves
 * left open (plan C, decision C6).
 *
 * A TIME cap beside the four count caps above, and it belongs with them: the
 * counts bound how much stays resident while the user is elsewhere, this bounds
 * how LONG the thing they are looking away from keeps paying for itself. The
 * counts only reclaim under pressure - five live epics is five live epics
 * whether or not anyone has looked at four of them in an hour - so nothing
 * above this line can free a hidden epic on a machine that never reaches a cap.
 *
 * NOT per-profile, unlike the counts. The window is a statement about attention
 * ("no pane of this epic has been on screen for five minutes"), which does not
 * change with the size of the device's memory; what a smaller profile changes
 * is how many epics may be resident at once, and it already says so above.
 *
 * Exported for tests, which pin both arms of the threshold.
 */
export const PARK_HIDDEN_EPIC_AFTER_MS = 5 * 60_000;

let activeProfile: RetentionProfile = DESKTOP_RETENTION_PROFILE;

/**
 * Selects the profile for this shell. Called by the Capacitor entry's
 * bootstrap next to `setMobileApp`; desktop and the browser never call it and
 * run the desktop profile. Tests may set and reset it.
 */
export function setRetentionProfile(profile: RetentionProfile): void {
  activeProfile = profile;
}

export function getRetentionProfile(): RetentionProfile {
  return activeProfile;
}
