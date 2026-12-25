import { rateLimitCapableProviderIdSchema } from "@traycer/protocol/host/rate-limit";
import { isRecord } from "@/lib/editor/prosemirror-json";
import {
  DEFAULT_ARRANGEMENT,
  USAGE_PROVIDER_IDS,
  type LayoutArrangement,
} from "@/lib/layout/layout-arrangement";
import {
  readRailEntries,
  resolvePersistedArrangement,
} from "@/lib/layout/arrangement-persist";
import {
  areRailsEqual,
  DEFAULT_RAIL,
  normalizeRail,
  RAIL_REGION_BY_PANEL,
  railPanelEntriesFromIds,
  railStackId,
  railVisibilityFor,
  type RailEntry,
} from "@/lib/layout/rail";
import type { RailRegionId } from "@/lib/layout/region-id";
import {
  sameFieldList,
  sameRegionValue,
  type LayoutOverrides,
  type LayoutValues,
  type ReadingStyle,
  type RegionSize,
  type Visibility,
} from "@/lib/layout/layout-values";
import type { RateLimitProviderId } from "@/lib/rate-limit-providers";
import {
  LAYOUT_PRESET_IDS,
  SHIPPED_DEFAULT_VALUES,
  type LayoutPresetId,
} from "@/lib/layout/layout-presets";
import {
  resolvePersistedOverrides,
  resolvePersistedRecordOverrides,
} from "@/lib/layout/layout-values-persist";
import {
  MISSING_LAYOUT_VERSION,
  SHIPPED_LAYOUT_VERSION,
} from "@/lib/persist/layout-record-versions";
import type { LayoutSnapshot } from "@/lib/layout/layout-snapshot";

export const DEFAULT_LAYOUT_SNAPSHOT: LayoutSnapshot = {
  basePreset: "default",
  overrides: {},
  arrangement: DEFAULT_ARRANGEMENT,
};

/**
 * The versions a stored record can carry, each with exactly one translation
 * to this build's shape (`migrateLayoutPersistedState`).
 *
 * - 0: no layout record at all. Not a version anyone wrote: it is what the
 *   storage reads for a missing record (`layoutStorage`), so a fresh install
 *   and an install from before the layout store take the same translation as
 *   everyone else, rather than an implicit fallback. Which of the two it is, the
 *   legacy records tell.
 * - 1: desktop-v1.4.0's record, `{ statusBar, composer }`.
 * - 7: desktop-v1.5.0 to v1.5.3: this store's shape without
 *   `sidebarStartCollapsed`.
 * - 8: this store's shape, written only by builds before a release, with
 *   File Tree on by default.
 * - 9: this shape, whose shipped defaults differ for a NEW install: the tabs
 *   at the left edge, the task panel with Browsers
 *   stacked on Simulators, Git Diff stacked on Pull Requests and File Tree
 *   off, and the side strip listing agents, with `usageProviders` persisted
 *   in schema enum order (`opencode` ahead of `antigravity`). Every earlier
 *   version reads what its record does not say against the EARLIER defaults,
 *   so an install that exists keeps the layout it had. File Tree is a value,
 *   read through the record's delta, so no earlier record can leave it out:
 *   each is given it as shown. The arrangement is written whole, so a
 *   record from version 9 on keeps the side the task panel shipped on when it
 *   was written, left or right.
 * - 10: this shape; upgrades v7–v9 records whose persisted `usageProviders`
 *   matches the former schema-order default to `USAGE_PROVIDER_IDS` while
 *   preserving genuine custom provider orders.
 * - 11: current shape, whose rail has Bots. A record from any earlier version
 *   whose rail is still one an earlier build shipped
 *   (`FORMER_SHIPPED_STORED_RAILS`) moves to today's shipped rail; a rail the person
 *   arranged keeps every position, stack and divider, and gains the new panels
 *   where `normalizeRail` puts them. A later change to the shipped rail at
 *   this same version is tracked by `railDefaultRevision`
 *   ({@link railDefaultDue}), not by a new version.
 *
 * 2 to 6 were written only by pre-release builds of this store and are
 * deliberately NOT reused: zustand skips `migrate` when the stored version
 * equals the current one, so reusing one would load a development record
 * as-is.
 */
const EARLIER_DEFAULTS_LAYOUT_VERSION = 7;

const FILE_TREE_ON_LAYOUT_VERSION = 8;

const SCHEMA_ORDER_USAGE_PROVIDERS_LAYOUT_VERSION = 9;

const PRE_BOTS_RAIL_LAYOUT_VERSION = 10;

export const LAYOUT_PERSIST_VERSION = 11;

/**
 * A rail entry as an earlier build stored it. The frozen rails below stay in
 * this raw form, read the way a stored rail is (`readRailEntries`): they name
 * the Workers panel's `railAgents`, which this build drops.
 */
interface StoredRailEntry {
  readonly kind: "panel" | "stack";
  readonly id: string;
}

/**
 * The rail every desktop-v1.5 release shipped, frozen: Agents with
 * Artifacts stacked under it, then every other panel alone. desktop-v1.5.0's
 * rail had no Simulators, which `normalizeRail` puts back where this one has
 * it.
 */
const EARLIER_INSTALL_RAIL: ReadonlyArray<StoredRailEntry> = [
  { kind: "panel", id: "railAgents" },
  { kind: "stack", id: "stack:railAgents+railArtifacts" },
  { kind: "panel", id: "railArtifacts" },
  { kind: "panel", id: "railTerminals" },
  { kind: "panel", id: "railBrowsers" },
  { kind: "panel", id: "railSimulators" },
  { kind: "panel", id: "railGitDiff" },
  { kind: "panel", id: "railPullRequests" },
  { kind: "panel", id: "railFileTree" },
  { kind: "panel", id: "railSharing" },
  { kind: "panel", id: "railComments" },
];

/**
 * The first rail a new install got at version 9, frozen: the earlier rail with
 * Git Diff stacked on Pull Requests, and Browsers and Simulators alone.
 */
const VERSION_9_FIRST_RAIL: ReadonlyArray<StoredRailEntry> = [
  { kind: "panel", id: "railAgents" },
  { kind: "stack", id: "stack:railAgents+railArtifacts" },
  { kind: "panel", id: "railArtifacts" },
  { kind: "panel", id: "railTerminals" },
  { kind: "panel", id: "railBrowsers" },
  { kind: "panel", id: "railSimulators" },
  { kind: "panel", id: "railGitDiff" },
  { kind: "stack", id: "stack:railGitDiff+railPullRequests" },
  { kind: "panel", id: "railPullRequests" },
  { kind: "panel", id: "railFileTree" },
  { kind: "panel", id: "railSharing" },
  { kind: "panel", id: "railComments" },
];

/**
 * The rail a new install got later at version 9 and at version 10, frozen:
 * the first version-9 rail with Browsers stacked on Simulators as well.
 */
const VERSION_9_RAIL: ReadonlyArray<StoredRailEntry> = [
  { kind: "panel", id: "railAgents" },
  { kind: "stack", id: "stack:railAgents+railArtifacts" },
  { kind: "panel", id: "railArtifacts" },
  { kind: "panel", id: "railTerminals" },
  { kind: "panel", id: "railBrowsers" },
  { kind: "stack", id: "stack:railBrowsers+railSimulators" },
  { kind: "panel", id: "railSimulators" },
  { kind: "panel", id: "railGitDiff" },
  { kind: "stack", id: "stack:railGitDiff+railPullRequests" },
  { kind: "panel", id: "railPullRequests" },
  { kind: "panel", id: "railFileTree" },
  { kind: "panel", id: "railSharing" },
  { kind: "panel", id: "railComments" },
];

/**
 * Every rail an earlier build shipped, as this build reads it: with the panels
 * it adds placed by `normalizeRail`, exactly as a stored copy of one is read.
 * A translated rail equal to one of these is a rail nobody arranged.
 *
 * One shipped rail is deliberately missing: a pre-release build's rail with no
 * stacks at all. It is also exactly what a person gets by unstacking Agents
 * from Artifacts on the earlier rail, so treating it as unarranged would move
 * that person's choice to the new default.
 */
const FORMER_SHIPPED_STORED_RAILS: ReadonlyArray<
  ReadonlyArray<StoredRailEntry>
> = [EARLIER_INSTALL_RAIL, VERSION_9_FIRST_RAIL, VERSION_9_RAIL];

/**
 * A rail from a record at version 10 or before, as it compares with the rails
 * those builds shipped: with the retired Workers panel still in its place.
 * Reading it first would drop Workers and every stack naming it, and a rail
 * the person arranged around Workers (Workers unstacked from Artifacts) would
 * then match an untouched one. No such record names Bots, which joined the
 * rail at version 11, so Workers stands in as Bots for the comparison alone.
 */
function comparableStoredRail(
  rail: ReadonlyArray<unknown>,
): ReadonlyArray<RailEntry> {
  return normalizeRail(
    readRailEntries(
      rail.map((entry) =>
        isRecord(entry) && typeof entry.id === "string"
          ? { ...entry, id: entry.id.replaceAll("railAgents", "railBots") }
          : entry,
      ),
    ),
  );
}

const FORMER_SHIPPED_COMPARABLE_RAILS: ReadonlyArray<ReadonlyArray<RailEntry>> =
  FORMER_SHIPPED_STORED_RAILS.map(comparableStoredRail);

/** Whether a record's stored rail is one an earlier build shipped, untouched. */
function isFormerShippedStoredRail(stored: Record<string, unknown>): boolean {
  const rail = recordOrEmpty(stored.arrangement).rail;
  if (!Array.isArray(rail)) return false;
  const comparable = comparableStoredRail(rail);
  return FORMER_SHIPPED_COMPARABLE_RAILS.some((shipped) =>
    areRailsEqual(comparable, shipped),
  );
}

/**
 * The rail a new install got before `railDefaultRevision` existed, frozen:
 * Bots with Artifacts, Terminals with Browsers and Simulators, and Git Diff
 * with Pull Requests. Earlier version-11 builds also listed the Workers,
 * Threads and Skills panels alone; reading a stored rail drops them, so such a
 * copy compares equal.
 */
const VERSION_11_RAIL: ReadonlyArray<StoredRailEntry> = [
  { kind: "panel", id: "railBots" },
  { kind: "stack", id: "stack:railBots+railArtifacts" },
  { kind: "panel", id: "railArtifacts" },
  { kind: "panel", id: "railTerminals" },
  { kind: "stack", id: "stack:railTerminals+railBrowsers+railSimulators" },
  { kind: "panel", id: "railBrowsers" },
  { kind: "panel", id: "railSimulators" },
  { kind: "panel", id: "railGitDiff" },
  { kind: "stack", id: "stack:railGitDiff+railPullRequests" },
  { kind: "panel", id: "railPullRequests" },
  { kind: "panel", id: "railFileTree" },
  { kind: "panel", id: "railSharing" },
  { kind: "panel", id: "railComments" },
];

/**
 * A version-11 rail read as this build reads it. Unlike
 * {@link comparableStoredRail}, Workers does not stand in as Bots: a
 * version-11 record can name both, and Workers is simply dropped.
 */
function readVersion11Rail(
  rail: ReadonlyArray<unknown>,
): ReadonlyArray<RailEntry> {
  return normalizeRail(readRailEntries(rail));
}

const VERSION_11_COMPARABLE_RAIL = readVersion11Rail(VERSION_11_RAIL);

/**
 * The shipped rail's revision a record has been read against, stored beside
 * the record's arrangement rather than as a new record version.
 *
 * - absent: the record was written before the shipped rail stacked Browsers
 *   with Simulators (or by such a build since);
 * - 1: Terminals alone, Browsers stacked on Simulators.
 *
 * Why a field and not version 12: a build that writes version 11 treats any
 * higher version as unknown and resets the whole layout to its defaults, and on
 * the web two tabs on different builds share one record. A field the older
 * build does not know is ignored by its reader and dropped by its next write,
 * which leaves the record one that build reads as it is.
 */
export const RAIL_DEFAULT_REVISION = 1;

/** A record's own `railDefaultRevision`, or 0 for one that has none. */
export function storedRailDefaultRevision(
  stored: Record<string, unknown>,
): number {
  const revision = stored.railDefaultRevision;
  return typeof revision === "number" && Number.isFinite(revision)
    ? revision
    : 0;
}

/**
 * Whether a record's rail is drawn as today's shipped rail instead of as it
 * is stored: a record not yet read against {@link RAIL_DEFAULT_REVISION}
 * whose rail is still the earlier shipped one ({@link VERSION_11_RAIL}).
 * Nobody chose that one. Any other rail is the person's and is kept. A record
 * that already carries the revision is never moved again, so a person who
 * rebuilds the old stack on purpose keeps it.
 */
export function railDefaultDue(stored: Record<string, unknown>): boolean {
  if (storedRailDefaultRevision(stored) >= RAIL_DEFAULT_REVISION) return false;
  const rail = recordOrEmpty(stored.arrangement).rail;
  return (
    Array.isArray(rail) &&
    areRailsEqual(readVersion11Rail(rail), VERSION_11_COMPARABLE_RAIL)
  );
}

/**
 * The fields whose shipped default changed after a release wrote records, as
 * every build before the change shipped them: what an install from one of
 * those builds was looking at wherever its record says nothing. A record at
 * 0 or 1 says nothing about any of them.
 *
 * `DEFAULT_ARRANGEMENT` and `DEFAULT_RAIL` speak for a new install only, and
 * every reader of an earlier record falls back here instead. A rail read that
 * way is still the one that build shipped, so it then moves to `DEFAULT_RAIL`
 * with every other unarranged rail.
 */
const EARLIER_INSTALL_ARRANGEMENT: Pick<
  LayoutArrangement,
  "tabStripPlacement" | "sidebarSide" | "rail"
> = {
  tabStripPlacement: "top",
  sidebarSide: "left",
  rail: readRailEntries(EARLIER_INSTALL_RAIL),
};

/**
 * What an earlier install's delta starts from: File Tree on, as it drew it.
 * The record's own value for the panel, if it hid it, is laid over this.
 */
const EARLIER_INSTALL_OVERRIDES = { railFileTree: { shown: "shown" } };

/**
 * One translation per stored version, straight to this build's shape, and then
 * one step every translation shares: a rail still as an earlier build shipped
 * it moves to today's ({@link withFormerShippedRailMoved}).
 *
 * A version-0 launch with no legacy record either is a fresh install, and
 * the only launch that gets the shipped defaults as they are. 0 with a legacy
 * record and 1 are the same translation: a missing record is a v1.4.0 record
 * with no layout data in it, and both take the values that shipped in the
 * settings and sidebar records alongside. 7 is this store's own record from
 * before `sidebarStartCollapsed`, and 8 adds that field. Both use the earlier
 * defaults when translating their records. 9 and 10 are this shape before the
 * rail gained Bots and Threads. Anything else - a pre-release 2 to
 * 6, or a newer build's record after a downgrade - resets to the defaults
 * rather than guessing at a shape this build never defined.
 */
interface LegacyLayoutSources {
  readonly present: boolean;
  readonly settings: Record<string, unknown>;
  readonly leftPanel: Record<string, unknown>;
}

export function migrateLayoutPersistedState(
  persistedState: unknown,
  version: number,
  legacy: LegacyLayoutSources,
): LayoutSnapshot {
  const stored = isRecord(persistedState) ? persistedState : {};
  if (version === MISSING_LAYOUT_VERSION && !legacy.present) {
    return DEFAULT_LAYOUT_SNAPSHOT;
  }
  if (
    version === MISSING_LAYOUT_VERSION ||
    version === SHIPPED_LAYOUT_VERSION
  ) {
    return withFormerShippedRailMoved(
      fromShippedRecords(stored, legacy),
      isFormerShippedCarriedRail(legacy.leftPanel.panelGroups),
    );
  }
  if (
    version === EARLIER_DEFAULTS_LAYOUT_VERSION ||
    version === FILE_TREE_ON_LAYOUT_VERSION
  ) {
    return withFormerShippedRailMoved(
      fromEarlierDefaultsRecord(stored),
      isFormerShippedStoredRail(stored),
    );
  }
  if (version === SCHEMA_ORDER_USAGE_PROVIDERS_LAYOUT_VERSION) {
    return withFormerShippedRailMoved(
      fromModernDefaultsRecord(stored, "migrate"),
      isFormerShippedStoredRail(stored),
    );
  }
  if (version === PRE_BOTS_RAIL_LAYOUT_VERSION) {
    return withFormerShippedRailMoved(
      fromModernDefaultsRecord(stored, "as-stored"),
      isFormerShippedStoredRail(stored),
    );
  }
  return DEFAULT_LAYOUT_SNAPSHOT;
}

/**
 * What an earlier record's rail becomes for an install: one
 * whose rail is still one an earlier build shipped gets today's shipped rail
 * (Bots with Artifacts, Browsers with Simulators, Terminals alone), since nobody
 * chose the old one; a rail the person arranged is theirs, and keeps every
 * stack and divider with the new panels added beside it. Only the rail moves:
 * which panels are hidden are values, and stay as they were.
 */
function withFormerShippedRailMoved(
  snapshot: LayoutSnapshot,
  unarranged: boolean,
): LayoutSnapshot {
  return unarranged
    ? {
        ...snapshot,
        arrangement: { ...snapshot.arrangement, rail: DEFAULT_RAIL },
      }
    : snapshot;
}

/**
 * Whether the rail carried from the v1.4.0 sidebar groups is one an earlier
 * build shipped, compared as {@link comparableStoredRail} compares: with the
 * Workers panel (`chats`) still in its group, standing in as Bots, which
 * those records never name.
 */
function isFormerShippedCarriedRail(panelGroups: unknown): boolean {
  // No readable grouping: `carriedRail` falls back to the rail an earlier
  // install drew, which is a shipped rail by definition.
  const readable =
    Array.isArray(panelGroups) &&
    panelGroups.some(
      (group: unknown) =>
        isRecord(group) &&
        Array.isArray(group.panelIds) &&
        group.panelIds.some((panelId) => typeof panelId === "string"),
    );
  if (!readable) return true;
  const groups: unknown = Array.isArray(panelGroups)
    ? panelGroups.map((group: unknown): unknown => {
        if (!isRecord(group) || !Array.isArray(group.panelIds)) return group;
        const panelIds: unknown[] = group.panelIds;
        return {
          ...group,
          panelIds: panelIds.map((panelId): unknown =>
            panelId === "chats" ? "bots" : panelId,
          ),
        };
      })
    : panelGroups;
  const comparable = carriedRail(groups);
  return FORMER_SHIPPED_COMPARABLE_RAILS.some((shipped) =>
    areRailsEqual(comparable, shipped),
  );
}

/**
 * Unmodified builds persisted the full `usageProviders` array on every write,
 * in `rateLimitCapableProviderIdSchema.options` order (`opencode` before
 * `antigravity`). Migrate an exact schema-order list (full or earlier-release
 * subset) to canonical `USAGE_PROVIDER_IDS`, leaving any custom order intact.
 */
function migratedUsageProviders(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  const stored: RateLimitProviderId[] = [];
  for (const entry of value) {
    const parsed = rateLimitCapableProviderIdSchema.safeParse(entry);
    if (!parsed.success || stored.includes(parsed.data)) continue;
    stored.push(parsed.data);
  }
  if (stored.length === 0) return value;
  const formerDefault = rateLimitCapableProviderIdSchema.options.filter((id) =>
    stored.includes(id),
  );
  return sameFieldList(stored, formerDefault) ? USAGE_PROVIDER_IDS : value;
}

function withMigratedUsageProviders(
  arrangement: Record<string, unknown>,
): Record<string, unknown> {
  return "usageProviders" in arrangement
    ? {
        ...arrangement,
        usageProviders: migratedUsageProviders(arrangement.usageProviders),
      }
    : arrangement;
}

/**
 * A version-7 or version-8 record, read by the same validating resolvers a
 * rehydrate runs. Version 7 could not have written `sidebarStartCollapsed`,
 * so it reads as that build drew it: the sidebar open in a new task. A valid
 * version-8 choice is kept. File Tree starts from the earlier shown baseline,
 * with the record's own override laid over it.
 */
function fromEarlierDefaultsRecord(
  stored: Record<string, unknown>,
): LayoutSnapshot {
  const basePreset = isLayoutPresetId(stored.basePreset)
    ? stored.basePreset
    : DEFAULT_LAYOUT_SNAPSHOT.basePreset;
  return {
    basePreset,
    overrides: resolvePersistedRecordOverrides(
      { ...EARLIER_INSTALL_OVERRIDES, ...recordOrEmpty(stored.overrides) },
      basePreset,
    ),
    arrangement: resolvePersistedArrangement(
      withMigratedUsageProviders({
        ...EARLIER_INSTALL_ARRANGEMENT,
        ...recordOrEmpty(stored.arrangement),
      }),
    ),
  };
}

/**
 * A version-9 or version-10 record: already on the modern chrome defaults.
 * Version 9 also needs its persisted schema-order `usageProviders` list
 * migrated; version 10 already wrote the canonical order.
 */
function fromModernDefaultsRecord(
  stored: Record<string, unknown>,
  usageProviders: "migrate" | "as-stored",
): LayoutSnapshot {
  const basePreset = isLayoutPresetId(stored.basePreset)
    ? stored.basePreset
    : DEFAULT_LAYOUT_SNAPSHOT.basePreset;
  const arrangement = recordOrEmpty(stored.arrangement);
  return {
    basePreset,
    overrides: resolvePersistedRecordOverrides(stored.overrides, basePreset),
    arrangement: resolvePersistedArrangement(
      usageProviders === "migrate"
        ? withMigratedUsageProviders(arrangement)
        : arrangement,
    ),
  };
}

/**
 * Everything desktop-v1.4.0 persisted about the chrome, as this build's
 * snapshot: its own layout record (`{ statusBar, composer }`, empty for
 * version 0), the settings record and the sidebar record.
 *
 * Each value is renamed into its new home and handed UNPARSED to the same
 * total resolvers a rehydrate runs, so a corrupt field carries nothing rather
 * than something malformed. A value is then kept only where it differs from
 * what v1.4.0 drew by default (`withoutShippedDefaults`): the old records hold every
 * field whether or not anyone touched it, and the delta is the user's own
 * picks (L-133).
 *
 * What v1.4.0 had no setting for reads as v1.4.0 drew it
 * (`EARLIER_INSTALL_ARRANGEMENT`, `EARLIER_INSTALL_OVERRIDES`): this is an
 * install that exists, and the layout it had is the one it keeps.
 *
 * Two things do not survive, deliberately:
 * - A provider on Automatic AND explicit limits keeps only the explicit keys.
 * The two are exclusive now, and the explicit picks are the more
 *   specific answer.
 * - The resource monitor's Scope (host tree or this app) has no equivalent:
 *   the monitor always reads the host.
 */
function fromShippedRecords(
  layout: Record<string, unknown>,
  { settings, leftPanel }: LegacyLayoutSources,
): LayoutSnapshot {
  const statusBar = recordOrEmpty(layout.statusBar);
  const rateLimits = recordOrEmpty(statusBar.rateLimits);
  const composer = recordOrEmpty(layout.composer);
  const overrides = {
    homeTab: { shown: shownIf(settings.homeTabEnabled) },
    usageLimits: carriedUsageLimits(statusBar),
    resourceMonitor: carriedResourceMonitor(statusBar, settings),
    minimap: {
      shown: settings.chatTurnMinimapSide === "hide" ? "hidden" : undefined,
    },
    contextUsage: {
      style: settings.contextIndicatorStyle,
      pinBreakdown: settings.pinContextUsageBreakdown,
      pinnedFields: settings.pinnedContextBreakdownFields,
    },
    changedFiles: { size: compactableSize(composer.filesChanged) },
    runningAgents: { size: compactableSize(composer.activeAgents) },
    background: { size: compactableSize(composer.background) },
    access: { size: compactableSize(composer.access) },
    attachImage: { shown: hideableShown(composer.attachImage) },
    mic: { shown: hideableShown(composer.mic) },
    model: {
      style: composer.reasoningIndicator,
      reasoningControl: composer.reasoningFooterControl,
    },
    ...EARLIER_INSTALL_OVERRIDES,
    ...carriedRailVisibility(leftPanel.panelVisibilityOverrideById),
  };
  return {
    basePreset: DEFAULT_LAYOUT_SNAPSHOT.basePreset,
    overrides: withoutShippedDefaults(resolvePersistedOverrides(overrides)),
    arrangement: resolvePersistedArrangement({
      // One placement for both readings, which is exactly what a lone
      // `usageHost` means to the resolver (L-161): `header` puts the pair up
      // at the right end, where v1.4.0 drew it.
      usageHost: statusBar.placement,
      mobileFooter: statusBar.mobileFooter,
      hiddenProviders: rateLimits.hiddenProviders,
      // The resolver reads `limitKeys` alone, which IS the explicit-keys-win
      // rule above: an `automatic` beside a non-empty list is dropped, and a
      // selection with no keys is Automatic.
      providerLimits: rateLimits.providers,
      shownProfiles: rateLimits.shownProfiles,
      // `"hide"` is not a side, so the resolver falls back to the default one
      // and the minimap's Shown above is what carries the hidden state.
      minimapSide: settings.chatTurnMinimapSide,
      rail: carriedRail(leftPanel.panelGroups),
      taskTabLayout: settings.taskTabLayout,
      tabStripPlacement: EARLIER_INSTALL_ARRANGEMENT.tabStripPlacement,
      sidebarSide: EARLIER_INSTALL_ARRANGEMENT.sidebarSide,
    }),
  };
}

/**
 * The usage reading's display picks. `enabled` is carried only while the
 * readings lived in the strip: in the header, v1.4.0 drew the usage button
 * whatever it said, so there it never spoke for anything on screen. `reset`,
 * `amount` and the reading style are carried whichever placement drew them:
 * they describe what a reading says, not where it sits.
 */
function carriedUsageLimits(
  statusBar: Record<string, unknown>,
): Record<string, unknown> {
  const rateLimits = recordOrEmpty(statusBar.rateLimits);
  return {
    shown:
      statusBar.placement === "header"
        ? undefined
        : shownIf(rateLimits.enabled),
    reset: rateLimits.showTimer,
    amount: rateLimits.percentMode,
    readingStyle: carriedReadingStyle(rateLimits),
  };
}

/**
 * v1.4.0's `showBar` and `showModeWord` as the one reading style that replaced
 * them (`bar` | `percent` | `both` | `full`).
 *
 * v1.4.0 always drew the percent, so a reader who turned the bar off had chosen
 * a percent reading: `percent`. The mode word (the used/remaining word) has no
 * home outside `full`, so with the bar off `percent` is the closest reading
 * that exists. A bar with the word off is `both`: bar and percent, no word.
 *
 * Bar and word both on carries nothing, and that is a limit of the data, not a
 * choice: the old records store every field, so a user who never touched the
 * two cannot be told apart from one who set exactly this. It is left to the
 * shipped default rather than guessed at. A `showBar` that is not a boolean
 * says nothing either.
 */
function carriedReadingStyle(
  rateLimits: Record<string, unknown>,
): ReadingStyle | undefined {
  if (rateLimits.showBar === false) return "percent";
  if (rateLimits.showBar === true && rateLimits.showModeWord === false) {
    return "both";
  }
  return undefined;
}

/**
 * The monitor, from whichever switch drew it: v1.4.0 put the header's monitor
 * behind `showGlobalResourceMonitor` and the strip's behind the strip's own
 * `resources.enabled`. A record with no strip slice answers from the global
 * switch, the one a build before the strip had.
 *
 * Its readings are the strip's own list when there is one, except under the
 * header placement. There the strip's list was never on screen, so nobody
 * picked it: the only metrics that user saw and chose were the sidebar's
 * chips, and in this build the metric booleans are what the agent rows draw
 * (`useNavigatorResourceMetrics`). A non-empty chip list therefore wins under
 * the header. Under the status bar the strip's list stays the answer, and the
 * chips stand in only for a record with no strip list, written before the
 * strip existed. The chips themselves became `agentRows`, and an empty list,
 * the old default, is an answer: no readings on the rows.
 */
function carriedResourceMonitor(
  statusBar: Record<string, unknown>,
  settings: Record<string, unknown>,
): Record<string, unknown> {
  const resources = recordOrEmpty(statusBar.resources);
  const chips = Array.isArray(settings.navigatorResourceMetrics)
    ? settings.navigatorResourceMetrics
    : null;
  const chipMetrics = chips !== null && chips.length > 0 ? chips : null;
  const stripMetrics = Array.isArray(resources.metrics)
    ? resources.metrics
    : null;
  const metrics =
    statusBar.placement === "header" && chipMetrics !== null
      ? chipMetrics
      : (stripMetrics ?? chipMetrics);
  const stripDrawsIt =
    statusBar.placement !== "header" && typeof resources.enabled === "boolean";
  return {
    shown: shownIf(
      stripDrawsIt ? resources.enabled : settings.showGlobalResourceMonitor,
    ),
    ...(metrics === null
      ? {}
      : {
          cpu: metrics.includes("cpu"),
          memory: metrics.includes("memory"),
          processes: metrics.includes("processes"),
          ramShare: metrics.includes("ramShare"),
        }),
    agentRows: chips === null ? undefined : chips.length > 0,
  };
}

/**
 * What v1.4.0 drew where this build's Default now draws something else. Its
 * records hold every field, touched or not, so an untouched field is the one
 * that equals what v1.4.0 drew - not what today's Default draws. The context
 * usage chip was the sentence then, and the composer rows it could fold were
 * full; an install that never chose otherwise gets today's Default for each.
 */
const V140_DEFAULT_VALUES: LayoutValues = {
  ...SHIPPED_DEFAULT_VALUES,
  contextUsage: { ...SHIPPED_DEFAULT_VALUES.contextUsage, style: "text" },
  changedFiles: { ...SHIPPED_DEFAULT_VALUES.changedFiles, size: "full" },
  runningAgents: { ...SHIPPED_DEFAULT_VALUES.runningAgents, size: "full" },
  background: { ...SHIPPED_DEFAULT_VALUES.background, size: "full" },
  access: { size: "full" },
};

/**
 * The delta with every value v1.4.0 drew by default taken out, so an
 * untouched v1.4.0 field is not recorded as a pick nobody made.
 */
function withoutShippedDefaults(overrides: LayoutOverrides): LayoutOverrides {
  const defaults: Record<string, unknown> = { ...V140_DEFAULT_VALUES };
  const kept: Record<string, unknown> = {};
  for (const [region, patch] of Object.entries(overrides)) {
    const base = defaults[region];
    if (!isRecord(patch) || !isRecord(base)) continue;
    kept[region] = Object.fromEntries(
      Object.entries(patch).filter(
        ([key, value]) => !sameRegionValue(key, value, base[key]),
      ),
    );
  }
  return resolvePersistedOverrides(kept);
}

function shownIf(value: unknown): Visibility | undefined {
  if (typeof value !== "boolean") return undefined;
  return value ? "shown" : "hidden";
}

/** A v1.4.0 composer row that compacts: `compact` is the chip. */
function compactableSize(mode: unknown): RegionSize | undefined {
  if (mode === "visible") return "full";
  if (mode === "compact") return "chip";
  return undefined;
}

/** A v1.4.0 composer element that hides. */
function hideableShown(mode: unknown): Visibility | undefined {
  if (mode === "visible") return "shown";
  if (mode === "hidden") return "hidden";
  return undefined;
}

function recordOrEmpty(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

/**
 * The rail's per-panel Hide/Show as the rail regions' tri-state `shown`
 * (L-61). An absent entry is `auto`, which is the default, so it carries
 * nothing and the resolver drops it.
 */
function carriedRailVisibility(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) return {};
  const overrides: Record<string, unknown> = {};
  for (const [panelId, regionId] of Object.entries(RAIL_REGION_BY_PANEL)) {
    const override = value[panelId];
    if (typeof override !== "boolean") continue;
    overrides[regionId] = { shown: railVisibilityFor(override) };
  }
  return overrides;
}

/**
 * The sidebar's persisted grouping, as the rail's panel ORDER and its stacks
 * (L-155, L-166).
 *
 * The order is the user's and so is a group that actually drew two panels
 * together, which is what a stack IS. What does not come across is a group of
 * ONE: the shipped sidebar put every lone panel in a group of its own and a
 * divider between every pair, and neither of those was a thing anybody placed.
 *
 * A group becomes one stack of every member this build still has (L-181):
 * the shipped groups had no cap, and neither has a stack.
 *
 * A record with no readable grouping falls back to the rail v1.4.0 drew, not
 * to today's shipped rail: this is an install that exists.
 */
function carriedRail(value: unknown): ReadonlyArray<RailEntry> {
  if (!Array.isArray(value)) return EARLIER_INSTALL_ARRANGEMENT.rail;
  const groups = value.flatMap(
    (group): ReadonlyArray<ReadonlyArray<string>> => {
      if (!isRecord(group) || !Array.isArray(group.panelIds)) return [];
      return [
        group.panelIds.filter(
          (panelId): panelId is string => typeof panelId === "string",
        ),
      ];
    },
  );
  const panelIds = groups.flat();
  if (panelIds.length === 0) return EARLIER_INSTALL_ARRANGEMENT.rail;
  const rail = railPanelEntriesFromIds(panelIds);
  const links = groups.flatMap((group): RailEntry[] => {
    const members = group.flatMap((panelId) => {
      const regionId = carriedRailRegion(panelId);
      return regionId === null ? [] : [regionId];
    });
    return members.length < 2
      ? []
      : [{ kind: "stack", id: railStackId(members) }];
  });
  // Appended rather than threaded in: a stack IS the members its id names, so
  // `normalizeRail` puts each one where it belongs and keeps only the members
  // this build ended up placing side by side.
  return normalizeRail([...rail, ...links]);
}

/** One `panelGroups` id as a rail region, or `null` for one this build retired. */
function carriedRailRegion(panelId: string): RailRegionId | null {
  const match = Object.entries(RAIL_REGION_BY_PANEL).find(
    ([candidate]) => candidate === panelId,
  );
  return match === undefined ? null : match[1];
}

export function isLayoutPresetId(value: unknown): value is LayoutPresetId {
  return LAYOUT_PRESET_IDS.some((presetId) => presetId === value);
}
