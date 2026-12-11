import { rateLimitCapableProviderIdSchema } from "@traycer/protocol/host/rate-limit";
import { isRecord } from "@/lib/editor/prosemirror-json";
import {
  DEFAULT_ARRANGEMENT,
  USAGE_PROVIDER_IDS,
  type LayoutArrangement,
} from "@/lib/layout/layout-arrangement";
import { resolvePersistedArrangement } from "@/lib/layout/arrangement-persist";
import {
  DEFAULT_RAIL,
  BROWSERS_SIMULATORS_STACK_ID,
  GIT_DIFF_PULL_REQUESTS_STACK_ID,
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
 *   at the left edge, the task panel beside them on the left with Browsers
 *   stacked on Simulators, Git Diff stacked on Pull Requests and File Tree
 *   off, and the side strip listing agents, with `usageProviders` persisted
 *   in schema enum order (`opencode` ahead of `antigravity`). Every earlier
 *   version reads what its record does not say against the EARLIER defaults,
 *   so an install that exists keeps the layout it had. File Tree is a value,
 *   read through the record's delta, so no earlier record can leave it out:
 *   each is given it as shown. The arrangement is written whole, so a
 *   version-9 record from while the panel shipped on the right keeps the
 *   right.
 * - 10: current shape; upgrades v7–v9 records whose persisted `usageProviders`
 *   matches the former schema-order default to `USAGE_PROVIDER_IDS` while
 *   preserving genuine custom provider orders.
 *
 * 2 to 6 were written only by pre-release builds of this store and are
 * deliberately NOT reused: zustand skips `migrate` when the stored version
 * equals the current one, so reusing one would load a development record
 * as-is.
 */
const EARLIER_DEFAULTS_LAYOUT_VERSION = 7;

const FILE_TREE_ON_LAYOUT_VERSION = 8;

const SCHEMA_ORDER_USAGE_PROVIDERS_LAYOUT_VERSION = 9;

export const LAYOUT_PERSIST_VERSION = 10;

/**
 * The fields whose shipped default changed after a release wrote records, as
 * every build before the change shipped them: what an install from one of
 * those builds was looking at wherever its record says nothing. A record at
 * 0 or 1 says nothing about any of them.
 *
 * `DEFAULT_ARRANGEMENT` and `DEFAULT_RAIL` speak for a new install only, and
 * every reader of an earlier record falls back here instead.
 */
const EARLIER_INSTALL_ARRANGEMENT: Pick<
  LayoutArrangement,
  "tabStripPlacement" | "sidebarSide" | "sideStripView" | "rail"
> = {
  tabStripPlacement: "top",
  sidebarSide: "left",
  sideStripView: "layered",
  rail: DEFAULT_RAIL.filter(
    (entry) =>
      entry.id !== GIT_DIFF_PULL_REQUESTS_STACK_ID &&
      entry.id !== BROWSERS_SIMULATORS_STACK_ID,
  ),
};

/**
 * What an earlier install's delta starts from: File Tree on, as it drew it.
 * The record's own value for the panel, if it hid it, is laid over this.
 */
const EARLIER_INSTALL_OVERRIDES = { railFileTree: { shown: "shown" } };

/**
 * One translation per stored version, straight to this build's shape.
 *
 * A version-0 launch with no legacy record either is a fresh install, and
 * the only launch that gets the shipped defaults as they are. 0 with a legacy
 * record and 1 are the same translation: a missing record is a v1.4.0 record
 * with no layout data in it, and both take the values that shipped in the
 * settings and sidebar records alongside. 7 is this store's own record from
 * before `sidebarStartCollapsed`, and 8 adds that field. Both use the earlier
 * defaults when translating their records. Anything else - a pre-release 2 to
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
    return fromShippedRecords(stored, legacy);
  }
  if (
    version === EARLIER_DEFAULTS_LAYOUT_VERSION ||
    version === FILE_TREE_ON_LAYOUT_VERSION
  ) {
    return fromEarlierDefaultsRecord(stored);
  }
  if (version === SCHEMA_ORDER_USAGE_PROVIDERS_LAYOUT_VERSION) {
    return fromSchemaOrderUsageProvidersRecord(stored);
  }
  return DEFAULT_LAYOUT_SNAPSHOT;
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
 * A version-9 record: already on the modern chrome defaults, needing only
 * migration of a persisted schema-order `usageProviders` list.
 */
function fromSchemaOrderUsageProvidersRecord(
  stored: Record<string, unknown>,
): LayoutSnapshot {
  const basePreset = isLayoutPresetId(stored.basePreset)
    ? stored.basePreset
    : DEFAULT_LAYOUT_SNAPSHOT.basePreset;
  return {
    basePreset,
    overrides: resolvePersistedRecordOverrides(stored.overrides, basePreset),
    arrangement: resolvePersistedArrangement(
      withMigratedUsageProviders(recordOrEmpty(stored.arrangement)),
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
 * the shipped Default (`withoutShippedDefaults`): the old records hold every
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
      compactButton: hideableShown(composer.compactButton),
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
      sideStripView: EARLIER_INSTALL_ARRANGEMENT.sideStripView,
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
 * The delta with every value the shipped Default already has taken out, so
 * an untouched v1.4.0 field is not recorded as a pick nobody made.
 */
function withoutShippedDefaults(overrides: LayoutOverrides): LayoutOverrides {
  const defaults: Record<string, unknown> = { ...SHIPPED_DEFAULT_VALUES };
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
 * The rail's per-panel Hide/Show as the nine rail regions' tri-state `shown`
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
