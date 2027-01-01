import { sameBotsOrdering } from "@/lib/bots-in-tasks/bots-ordering";
import {
  DEFAULT_ARRANGEMENT,
  isAutomaticLimitSelection,
  USAGE_PROVIDER_IDS,
  ORDER_GROUP_IDS,
  type BarHost,
  type EdgeSide,
  type LayoutArrangement,
  type OrderGroupId,
  type StatusBarProviderLimitSelection,
  type TabStripPlacement,
} from "@/lib/layout/layout-arrangement";
import { isRailRegionId } from "@/lib/layout/rail";
import {
  overrideKeys,
  sameFieldList,
  isStringList,
  sameRegionValue,
  type LayoutValues,
  type RegionValueKey,
} from "@/lib/layout/layout-values";
import { resolvePersistedOverrides } from "@/lib/layout/layout-values-persist";
import {
  effectiveLayoutValues,
  PRESET_VALUES,
  type LayoutPresetId,
} from "@/lib/layout/layout-presets";
import type { RegionId } from "@/lib/layout/region-id";
import type { LayoutSnapshot } from "@/lib/layout/layout-snapshot";
import type { RateLimitProviderId } from "@/lib/rate-limit-providers";

// Compare styles against the last applied preset and arrangement against
// shipped defaults. Rail panel visibility is stored with values but listed
// separately under panels because changing presets preserves it.
// Only style changes count toward the preset's Modified status.

/** Keys differing from the applied preset, in patch order. */
function changedKeys<K extends RegionId>(
  snapshot: LayoutSnapshot,
  region: K,
): ReadonlyArray<keyof LayoutValues[K] & string> {
  const patch = snapshot.overrides[region];
  if (patch === undefined) return [];
  const base = PRESET_VALUES[snapshot.basePreset][region];
  return overrideKeys(patch).filter(
    (key) => !sameRegionValue(key, patch[key], base[key]),
  );
}

/**
 * Which keys of one region's bag differ from the last-applied preset.
 *
 * Every key in the bag: which row OWNS a key - a region row or an area row
 * that happens to store its value there - is a fact about the form, so the
 * form's dots scope it (`regions/surface-diff.ts`, T4).
 */
export function regionChangedKeys(
  snapshot: LayoutSnapshot,
  region: RegionId,
): ReadonlyArray<string> {
  return changedKeys(snapshot, region);
}

/**
 * Every region id, from the one object that has to name them all.
 *
 * `PRESET_VALUES.default` is typed as `LayoutValues`, so adding a region
 * widens that interface and this list follows without being written twice.
 * Avoid the registry here because regions/region-position-rows.ts
 * imports this module.
 */
function layoutRegionIds(): ReadonlyArray<RegionId> {
  return Object.keys(PRESET_VALUES.default) as ReadonlyArray<RegionId>;
}

export function reorderedGroups(
  arrangement: LayoutArrangement,
): ReadonlyArray<OrderGroupId> {
  return ORDER_GROUP_IDS.filter(
    (group) =>
      !sameFieldList(orderIds(arrangement, group), defaultOrderIds(group)),
  );
}

/**
 * Whether one provider's stored selection differs from the shipped default.
 *
 * Older records can explicitly store Automatic. Treat it like no entry
 * so an unchanged layout never offers a destructive reset.
 */
function limitsChanged(
  selection: StatusBarProviderLimitSelection | undefined,
): boolean {
  return selection !== undefined && !isAutomaticLimitSelection(selection);
}

export function providerChanged(
  arrangement: LayoutArrangement,
  providerId: RateLimitProviderId,
): boolean {
  return (
    arrangement.hiddenProviders.includes(providerId) ||
    limitsChanged(arrangement.providerLimits[providerId])
  );
}

/** That provider back to shown, on Automatic, leaving every other one alone. */
function revertProvider(
  arrangement: LayoutArrangement,
  providerId: RateLimitProviderId,
): LayoutArrangement {
  const providerLimits = { ...arrangement.providerLimits };
  delete providerLimits[providerId];
  return {
    ...arrangement,
    hiddenProviders: arrangement.hiddenProviders.filter(
      (entry) => entry !== providerId,
    ),
    providerLimits,
  };
}

/**
 * Whether the Profiles list differs from what shipped: a hidden provider or a
 * reorder. A provider's picked limits are not counted: they are edited in
 * Settings ▸ Providers, so neither the list nor the section it sits in can
 * revert them.
 */
export function usageProvidersChanged(arrangement: LayoutArrangement): boolean {
  return (
    arrangement.hiddenProviders.length > 0 ||
    reorderedGroups(arrangement).includes("usageProviders")
  );
}

/** Compare the mobile footer preference with its shipped default. */
export function mobileFooterChanged(arrangement: LayoutArrangement): boolean {
  return arrangement.mobileFooter !== DEFAULT_ARRANGEMENT.mobileFooter;
}

/**
 * Compare against either session entry or shipped defaults. Position dots
 * and their reverts use the latter.
 */
export function tabStripPlacementChanged(
  a: LayoutArrangement,
  b: LayoutArrangement,
): boolean {
  return a.tabStripPlacement !== b.tabStripPlacement;
}

export function sidebarSideChanged(
  a: LayoutArrangement,
  b: LayoutArrangement,
): boolean {
  return a.sidebarSide !== b.sidebarSide;
}

export function taskTitleActionsChanged(
  a: LayoutArrangement,
  b: LayoutArrangement,
): boolean {
  return !sameFieldList(a.taskTitleActions, b.taskTitleActions);
}

// ── The change list ─────────────────────────────────────────────────────────

/** Any one leaf some region's value bag holds. */
export type LayoutValueLeaf = boolean | string | ReadonlyArray<string>;

/** One value that differs from the value it is measured against. */
export interface StyleChange {
  readonly kind: "value";
  readonly region: RegionId;
  readonly key: RegionValueKey;
  readonly current: LayoutValueLeaf;
  /**
   * The last-applied preset's value on the change list, which the line's
   * revert restores; the session's entry value on the session list.
   */
  readonly baseline: LayoutValueLeaf;
}

/** The arrangement's fields a change line can name, each set by one row. */
export type ArrangementField =
  | "tabStripPlacement"
  | "sideTabView"
  | "taskTabLayout"
  | "readingWidth"
  | "wideReadingWidthPx"
  | "highlightUnread"
  | "sidebarSide"
  | "sidebarStartCollapsed"
  | "showWorkers"
  | "botsOrdering"
  | "taskTitleActions"
  | "minimapSide"
  | "usageHost"
  | "usageSide"
  | "resourceHost"
  | "resourceSide"
  | "mobileFooter";

const ARRANGEMENT_FIELDS: ReadonlyArray<ArrangementField> = [
  "tabStripPlacement",
  "sideTabView",
  "taskTabLayout",
  "readingWidth",
  "wideReadingWidthPx",
  "highlightUnread",
  "sidebarSide",
  "sidebarStartCollapsed",
  "showWorkers",
  "botsOrdering",
  "taskTitleActions",
  "minimapSide",
  "usageHost",
  "usageSide",
  "resourceHost",
  "resourceSide",
  "mobileFooter",
];

function fieldChanged(
  a: LayoutArrangement,
  b: LayoutArrangement,
  field: ArrangementField,
): boolean {
  if (field === "botsOrdering")
    return !sameBotsOrdering(a.botsOrdering, b.botsOrdering);
  return field === "taskTitleActions"
    ? taskTitleActionsChanged(a, b)
    : a[field] !== b[field];
}

/**
 * One piece of where things live that differs from the arrangement it is
 * measured against.
 *
 * A reordered group and a changed provider carry no value pair: an order and
 * a provider's hidden state plus limits are not one value, and the line reads
 * the same whatever they are.
 */
export type ArrangementChange =
  | {
      readonly kind: "field";
      readonly field: ArrangementField;
      readonly current: LayoutArrangement[ArrangementField];
      /**
       * The shipped value on the change list, which the line's revert
       * restores; the session's entry value on the session list.
       */
      readonly baseline: LayoutArrangement[ArrangementField];
    }
  | { readonly kind: "order"; readonly group: OrderGroupId }
  | { readonly kind: "provider"; readonly providerId: RateLimitProviderId }
  /**
   * The pinned context breakdown's field order (C2): an order like a group's,
   * but of fields rather than regions, written by Breakdown rows.
   */
  | { readonly kind: "pinnedFieldOrder" };

export type LayoutChange = StyleChange | ArrangementChange;

export interface LayoutChanges {
  readonly styles: ReadonlyArray<StyleChange>;
  /** Panels shown or hidden, which an apply keeps. No preset differs on them. */
  readonly panels: ReadonlyArray<StyleChange>;
  readonly arrangement: ReadonlyArray<ArrangementChange>;
}

/**
 * Everything that differs: values against the last-applied preset, the
 * arrangement against the shipped one.
 *
 * Which profiles the usage popover shows and the status bar's parked set are
 * left out: each is picked where it is drawn rather than in the layout form,
 * so no row could show it. `resetLayout` still puts them back. The pinned
 * breakdown's field order is IN since Breakdown rows writes it (C2).
 */
export function layoutChanges(snapshot: LayoutSnapshot): LayoutChanges {
  const values = effectiveLayoutValues(snapshot.basePreset, snapshot.overrides);
  const arrangement = snapshot.arrangement;
  const regions = layoutRegionIds();
  return {
    styles: regions
      .filter((region) => !isRailRegionId(region))
      .flatMap((region) => regionStyleChanges(snapshot, values, region)),
    panels: regions
      .filter(isRailRegionId)
      .flatMap((region) => regionStyleChanges(snapshot, values, region)),
    arrangement: [
      ...ARRANGEMENT_FIELDS.filter((field) =>
        fieldChanged(arrangement, DEFAULT_ARRANGEMENT, field),
      ).map((field): ArrangementChange => ({
        kind: "field",
        field,
        current: arrangement[field],
        baseline: DEFAULT_ARRANGEMENT[field],
      })),
      ...reorderedGroups(arrangement).map((group): ArrangementChange => ({
        kind: "order",
        group,
      })),
      ...USAGE_PROVIDER_IDS.filter((providerId) =>
        providerChanged(arrangement, providerId),
      ).map((providerId): ArrangementChange => ({
        kind: "provider",
        providerId,
      })),
      ...(pinnedFieldOrderChanged(arrangement, DEFAULT_ARRANGEMENT)
        ? [PINNED_FIELD_ORDER_CHANGE]
        : []),
    ],
  };
}

const PINNED_FIELD_ORDER_CHANGE: ArrangementChange = {
  kind: "pinnedFieldOrder",
};

export function pinnedFieldOrderChanged(
  a: LayoutArrangement,
  b: LayoutArrangement,
): boolean {
  return !sameFieldList(a.pinnedContextFieldOrder, b.pinnedContextFieldOrder);
}

/**
 * Whether the status reads `<Preset> · Modified` rather than the name alone,
 * which also controls the Layout presets dot. Reapplying a preset keeps
 * arrangement and panel visibility changes. They count toward View changes
 * and their own areas' dots, but leave the preset status alone.
 */
export function layoutModified(snapshot: LayoutSnapshot): boolean {
  return layoutChanges(snapshot).styles.length > 0;
}

/** What an editor session has changed so far. */
export interface SessionLayoutChanges {
  /** The last-applied preset, when the session has applied a different one. */
  readonly preset: {
    readonly current: LayoutPresetId;
    readonly baseline: LayoutPresetId;
  } | null;
  readonly styles: ReadonlyArray<StyleChange>;
  readonly arrangement: ReadonlyArray<ArrangementChange>;
}

/**
 * Everything that differs between the layout a session opened on and the one
 * it has now: values compared EFFECTIVE against effective, so a preset switch
 * reads as the values it visibly moved, and the arrangement field by field.
 *
 * The same scope as {@link layoutChanges}: the choices made where they are
 * drawn (shown accounts, the parked set) are left out, and so is
 * `dividerSeq`, which is bookkeeping.
 */
export function sessionLayoutChanges(
  entry: LayoutSnapshot,
  current: LayoutSnapshot,
): SessionLayoutChanges {
  const entryValues = effectiveLayoutValues(entry.basePreset, entry.overrides);
  const values = effectiveLayoutValues(current.basePreset, current.overrides);
  const before = entry.arrangement;
  const after = current.arrangement;
  return {
    preset:
      entry.basePreset === current.basePreset
        ? null
        : { current: current.basePreset, baseline: entry.basePreset },
    styles: layoutRegionIds().flatMap((region) => {
      const keys: ReadonlyArray<string> = Object.keys(
        PRESET_VALUES.default[region],
      );
      return keys
        .filter(isRegionValueKey)
        .filter(
          (key) =>
            !sameRegionValue(
              key,
              regionSettingValue(values[region], key),
              regionSettingValue(entryValues[region], key),
            ),
        )
        .map((key): StyleChange => ({
          kind: "value",
          region,
          key,
          current: regionLeaf(values[region], key),
          baseline: regionLeaf(entryValues[region], key),
        }));
    }),
    arrangement: [
      ...ARRANGEMENT_FIELDS.filter((field) =>
        fieldChanged(after, before, field),
      ).map((field): ArrangementChange => ({
        kind: "field",
        field,
        current: after[field],
        baseline: before[field],
      })),
      ...ORDER_GROUP_IDS.filter(
        (group) =>
          !sameFieldList(orderIds(after, group), orderIds(before, group)),
      ).map((group): ArrangementChange => ({ kind: "order", group })),
      ...USAGE_PROVIDER_IDS.filter(
        (providerId) => !sameProviderState(before, after, providerId),
      ).map((providerId): ArrangementChange => ({
        kind: "provider",
        providerId,
      })),
      ...(pinnedFieldOrderChanged(after, before)
        ? [PINNED_FIELD_ORDER_CHANGE]
        : []),
    ],
  };
}

/** Whether one provider is hidden the same way and draws the same limits in both. */
function sameProviderState(
  left: LayoutArrangement,
  right: LayoutArrangement,
  providerId: RateLimitProviderId,
): boolean {
  return (
    left.hiddenProviders.includes(providerId) ===
      right.hiddenProviders.includes(providerId) &&
    sameFieldList(
      providerLimitKeys(left, providerId),
      providerLimitKeys(right, providerId),
    )
  );
}

/**
 * Reverting the preset restores the opening preset and its style overrides.
 * The current rail visibility and arrangement survive the revert.
 */
export type SessionRevert =
  | { readonly kind: "preset" }
  | { readonly kind: "changes"; readonly changes: ReadonlyArray<LayoutChange> };

/** One session line put back to what it was when the session opened, and nothing else. */
export function revertSessionLine(
  current: LayoutSnapshot,
  entry: LayoutSnapshot,
  revert: SessionRevert,
): LayoutSnapshot {
  if (revert.kind === "preset")
    return {
      ...current,
      basePreset: entry.basePreset,
      overrides: Object.fromEntries([
        ...Object.entries(entry.overrides).filter(
          ([id]) => !isRailRegionId(id),
        ),
        ...Object.entries(current.overrides).filter(([id]) =>
          isRailRegionId(id),
        ),
      ]),
    };
  return revert.changes.reduce(
    (snapshot, change) => revertSessionChange(snapshot, entry, change),
    current,
  );
}

/**
 * The whole layout back to where the session opened, as a step Undo can take
 * back - unlike Discard, which also ends the session. `dividerSeq` keeps the
 * higher count for the reason `resetLayout` gives.
 */
export function revertSession(
  current: LayoutSnapshot,
  entry: LayoutSnapshot,
): LayoutSnapshot {
  return {
    ...entry,
    arrangement: {
      ...entry.arrangement,
      dividerSeq: Math.max(
        entry.arrangement.dividerSeq,
        current.arrangement.dividerSeq,
      ),
    },
  };
}

function revertSessionChange(
  current: LayoutSnapshot,
  entry: LayoutSnapshot,
  change: LayoutChange,
): LayoutSnapshot {
  const arrangement = current.arrangement;
  const before = entry.arrangement;
  switch (change.kind) {
    case "value": {
      // Written against the CURRENT preset: the entry's value as an override,
      // or no override at all where the current preset already has it.
      const entryValues = effectiveLayoutValues(
        entry.basePreset,
        entry.overrides,
      );
      const target = regionLeaf(entryValues[change.region], change.key);
      const base = regionSettingValue(
        PRESET_VALUES[current.basePreset][change.region],
        change.key,
      );
      const overrides: Record<string, unknown> = { ...current.overrides };
      const kept: Record<string, unknown> = {
        ...current.overrides[change.region],
      };
      if (sameRegionValue(change.key, base, target)) delete kept[change.key];
      else kept[change.key] = target;
      overrides[change.region] = kept;
      return { ...current, overrides: resolvePersistedOverrides(overrides) };
    }
    case "field":
      return {
        ...current,
        arrangement: { ...arrangement, [change.field]: before[change.field] },
      };
    case "order":
      // Every order group is the arrangement field of the same name.
      // `dividerSeq` stays: it only ever increases.
      return {
        ...current,
        arrangement: { ...arrangement, [change.group]: before[change.group] },
      };
    case "provider": {
      const providerId = change.providerId;
      const providerLimits = { ...arrangement.providerLimits };
      const selection = before.providerLimits[providerId];
      if (selection === undefined) delete providerLimits[providerId];
      else providerLimits[providerId] = selection;
      return {
        ...current,
        arrangement: {
          ...arrangement,
          hiddenProviders: withHidden(
            arrangement.hiddenProviders,
            providerId,
            before.hiddenProviders.includes(providerId),
          ),
          providerLimits,
        },
      };
    }
    case "pinnedFieldOrder":
      return {
        ...current,
        arrangement: {
          ...arrangement,
          pinnedContextFieldOrder: before.pinnedContextFieldOrder,
        },
      };
  }
}

/** The hidden list with one provider in or out of it, untouched when it already is. */
function withHidden(
  hidden: ReadonlyArray<RateLimitProviderId>,
  providerId: RateLimitProviderId,
  hide: boolean,
): ReadonlyArray<RateLimitProviderId> {
  if (hidden.includes(providerId) === hide) return hidden;
  return hide
    ? [...hidden, providerId]
    : hidden.filter((entryId) => entryId !== providerId);
}

/** A provider's picked limits; none is Automatic, stored or not. */
export function providerLimitKeys(
  arrangement: LayoutArrangement,
  providerId: RateLimitProviderId,
): ReadonlyArray<string> {
  return arrangement.providerLimits[providerId]?.limitKeys ?? [];
}

/** Revert just this change. */
export function revertLayoutChange(
  snapshot: LayoutSnapshot,
  change: LayoutChange,
): LayoutSnapshot {
  const arrangement = snapshot.arrangement;
  switch (change.kind) {
    case "value": {
      // Taken OUT of the delta, so the value is the last-applied preset's.
      const overrides: Record<string, unknown> = { ...snapshot.overrides };
      const kept: Record<string, unknown> = {
        ...snapshot.overrides[change.region],
      };
      delete kept[change.key];
      overrides[change.region] = kept;
      return {
        ...snapshot,
        overrides: resolvePersistedOverrides(overrides),
      };
    }
    case "field":
      return {
        ...snapshot,
        arrangement: {
          ...arrangement,
          [change.field]: DEFAULT_ARRANGEMENT[change.field],
        },
      };
    case "order":
      // Every order group is the arrangement field of the same name.
      // `dividerSeq` stays: it only ever increases.
      return {
        ...snapshot,
        arrangement: {
          ...arrangement,
          [change.group]: DEFAULT_ARRANGEMENT[change.group],
        },
      };
    case "provider":
      return {
        ...snapshot,
        arrangement: revertProvider(arrangement, change.providerId),
      };
    case "pinnedFieldOrder":
      return {
        ...snapshot,
        arrangement: {
          ...arrangement,
          pinnedContextFieldOrder: DEFAULT_ARRANGEMENT.pinnedContextFieldOrder,
        },
      };
  }
}

function regionStyleChanges(
  snapshot: LayoutSnapshot,
  values: LayoutValues,
  region: RegionId,
): ReadonlyArray<StyleChange> {
  const baseline = PRESET_VALUES[snapshot.basePreset][region];
  const keys: ReadonlyArray<string> = changedKeys(snapshot, region);
  return keys.filter(isRegionValueKey).map((key): StyleChange => ({
    kind: "value",
    region,
    key,
    current: regionLeaf(values[region], key),
    baseline: regionLeaf(baseline, key),
  }));
}

function isRegionValueKey(key: string): key is RegionValueKey {
  return layoutRegionIds().some((region) =>
    Object.hasOwn(PRESET_VALUES.default[region], key),
  );
}

/**
 * One leaf off a region's bag, read by a key known to be in it; `Reflect.get`
 * for the reason `regionSettingValue` gives, and narrowed rather than cast.
 */
function regionLeaf(
  regionValues: LayoutValues[RegionId],
  key: RegionValueKey,
): LayoutValueLeaf {
  const leaf: unknown = Reflect.get(regionValues, key);
  if (typeof leaf === "boolean" || typeof leaf === "string") return leaf;
  return isStringList(leaf) ? leaf : [];
}

/**
 * Everything back to what shipped: the Default preset, no value overrides and
 * the shipped arrangement - `Reset layout…`.
 *
 * `dividerSeq` is the one field that does NOT go back. It is the rail's
 * "only ever increases" counter, and handing out an id a removed divider once
 * held is the one way two entries in a list keyed by id can collide.
 */
export function resetLayout(snapshot: LayoutSnapshot): LayoutSnapshot {
  return {
    ...snapshot,
    basePreset: "default",
    overrides: {},
    arrangement: {
      ...DEFAULT_ARRANGEMENT,
      dividerSeq: Math.max(
        snapshot.arrangement.dividerSeq,
        DEFAULT_ARRANGEMENT.dividerSeq,
      ),
    },
  };
}

/**
 * Whether `resetLayout` would change anything at all - including the stored
 * choices the change list leaves out (selected accounts, the parked set).
 * `dividerSeq` is bookkeeping and never counts.
 */
export function resetWouldChange(snapshot: LayoutSnapshot): boolean {
  const reset = resetLayout(snapshot);
  return !sameData(
    { ...snapshot, arrangement: { ...snapshot.arrangement, dividerSeq: 0 } },
    { ...reset, arrangement: { ...reset.arrangement, dividerSeq: 0 } },
  );
}

/** Plain-data equality that ignores key order. */
function sameData(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((entry, index) => sameData(entry, right[index]))
    );
  }
  if (
    left === null ||
    right === null ||
    typeof left !== "object" ||
    typeof right !== "object"
  )
    return false;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every(
      (key) =>
        Object.hasOwn(right, key) &&
        sameData(Reflect.get(left, key), Reflect.get(right, key)),
    )
  );
}

/**
 * One order group's ids.
 *
 * A rail divider stands in as a mark rather than as its own id: divider ids are
 * issued from a counter that only ever increases, so a divider removed and
 * added back would leave the rail permanently "reordered" against a rail it
 * draws identically to.
 */
function orderIds(
  arrangement: LayoutArrangement,
  group: OrderGroupId,
): ReadonlyArray<string> {
  switch (group) {
    case "dock":
      return arrangement.dock;
    case "toolbarLeft":
      return arrangement.toolbarLeft;
    case "toolbarRight":
      return arrangement.toolbarRight;
    case "rail":
      return arrangement.rail.map((entry) =>
        entry.kind === "divider" ? DIVIDER_MARK : entry.id,
      );
    case "usageProviders":
      return arrangement.usageProviders;
  }
}

/** Stands for a divider in the rail's comparable order. Not a panel id. */
const DIVIDER_MARK = "|";

function defaultOrderIds(group: OrderGroupId): ReadonlyArray<string> {
  return orderIds(DEFAULT_ARRANGEMENT, group);
}

// ── Analytics (L-46, L-54, L-55) ────────────────────────────────────────────
// Build analytics from snapshots here so all entry points share a testable
// event shape.

function snakeCase(value: string): string {
  return value.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
}

function layoutSettingPropertyName(region: string, key: string): string {
  return `layout_${snakeCase(region)}_${snakeCase(key)}`;
}

/**
 * Derive analytics keys from the typed default so new region settings
 * join the payload when LayoutValues expands.
 */
function layoutSettingEntries(): ReadonlyArray<{
  readonly region: RegionId;
  readonly key: string;
}> {
  return layoutRegionIds().flatMap((region) =>
    Object.keys(PRESET_VALUES.default[region]).map((key) => ({ region, key })),
  );
}

/**
 * Region interfaces lack a string index signature. Reflect.get supports
 * runtime keys without an incompatible Record cast.
 */
function regionSettingValue(regionValues: object, key: string): unknown {
  return Reflect.get(regionValues, key);
}

/**
 * Every `layout_<region>_<key>` property name `layout_snapshot` declares, in
 * the order {@link layoutSettingEntries} walks them. `lib/analytics.ts`
 * allowlists exactly this list, so the declared property set and the
 * registry it is built from cannot name a different set of settings.
 */
export const LAYOUT_SETTING_PROPERTY_KEYS: ReadonlyArray<string> =
  layoutSettingEntries().map(({ region, key }) =>
    layoutSettingPropertyName(region, key),
  );

/**
 * One setting's reported value (L-54, L-55): `"default"` at the shipped
 * Default, the literal value otherwise, `"true"`/`"false"` for a boolean leaf
 * and `"changed"` for the one list leaf (`pinnedFields`) - a scalar either
 * way, and never the list itself.
 */
function settingPropertyValue(
  key: string,
  value: unknown,
  defaultValue: unknown,
): string {
  if (sameRegionValue(key, value, defaultValue)) return "default";
  if (key === "pinnedFields") return "changed";
  if (typeof value === "boolean") return value ? "true" : "false";
  return String(value);
}

/**
 * Include every setting or STRICT_EVENTS drops the snapshot. Count changes
 * against shipped defaults. layoutSnapshotProperties selects arrangement
 * fields explicitly to exclude shownProfiles, providerLimits, hiddenProviders
 * and limitKeys from this event.
 */
export interface LayoutSnapshotProperties {
  // Generated settings are strings. The index covers the fields below too and
  // cannot restrict names. sanitizeAnalyticsProperties checks names and count.
  // layout-analytics.test.ts checks declared settings and catches extra
  // arrangement fields by count.
  readonly [key: string]: string | number | boolean;
  readonly base_preset: LayoutPresetId;
  readonly changed_from_default_count: number;
  readonly layout_usage_host: BarHost;
  readonly layout_usage_side: EdgeSide;
  readonly layout_minimap_side: EdgeSide;
  readonly layout_resource_host: BarHost;
  readonly layout_resource_side: EdgeSide;
  readonly layout_tab_strip_placement: TabStripPlacement;
  readonly layout_sidebar_side: EdgeSide;
  readonly layout_dock_reordered: boolean;
  readonly layout_toolbar_left_reordered: boolean;
  readonly layout_toolbar_right_reordered: boolean;
  readonly layout_rail_reordered: boolean;
  readonly layout_usage_providers_reordered: boolean;
}

export function layoutSnapshotProperties(
  snapshot: LayoutSnapshot,
): LayoutSnapshotProperties {
  const values = effectiveLayoutValues(snapshot.basePreset, snapshot.overrides);
  const defaults = PRESET_VALUES.default;
  let changedFromDefaultCount = 0;
  const settingEntries = layoutSettingEntries().map(({ region, key }) => {
    const propertyValue = settingPropertyValue(
      key,
      regionSettingValue(values[region], key),
      regionSettingValue(defaults[region], key),
    );
    if (propertyValue !== "default") changedFromDefaultCount += 1;
    return [layoutSettingPropertyName(region, key), propertyValue] as const;
  });
  const reordered = new Set(reorderedGroups(snapshot.arrangement));
  return {
    // Use the same walk as LAYOUT_SETTING_PROPERTY_KEYS.
    ...(Object.fromEntries(settingEntries) as Record<string, string>),
    base_preset: snapshot.basePreset,
    changed_from_default_count: changedFromDefaultCount,
    layout_usage_host: snapshot.arrangement.usageHost,
    layout_usage_side: snapshot.arrangement.usageSide,
    layout_minimap_side: snapshot.arrangement.minimapSide,
    layout_resource_host: snapshot.arrangement.resourceHost,
    layout_resource_side: snapshot.arrangement.resourceSide,
    layout_tab_strip_placement: snapshot.arrangement.tabStripPlacement,
    layout_sidebar_side: snapshot.arrangement.sidebarSide,
    layout_dock_reordered: reordered.has("dock"),
    layout_toolbar_left_reordered: reordered.has("toolbarLeft"),
    layout_toolbar_right_reordered: reordered.has("toolbarRight"),
    layout_rail_reordered: reordered.has("rail"),
    layout_usage_providers_reordered: reordered.has("usageProviders"),
  };
}

export type LayoutDurationBucket =
  | "under_10s"
  | "10s_to_1m"
  | "1m_to_5m"
  | "over_5m";

/**
 * Buckets a millisecond duration for `layout_editor_session`'s two duration
 * properties. Its own scale rather than the app-wide `duration_bucket`
 * allowlist (`under_10s | 10_to_30s | over_30s`): an editor session routinely
 * outruns that ceiling.
 */
export function layoutDurationBucket(durationMs: number): LayoutDurationBucket {
  if (durationMs < 10_000) return "under_10s";
  if (durationMs < 60_000) return "10s_to_1m";
  if (durationMs < 300_000) return "1m_to_5m";
  return "over_5m";
}

/**
 * Every region whose EFFECTIVE value bag differs between two snapshots -
 * what a session actually touched, independent of which base preset each
 * snapshot carries (a preset switch mid-session still counts as touching
 * whatever it visibly changed).
 */
function touchedRegionIds(
  from: LayoutSnapshot,
  to: LayoutSnapshot,
): ReadonlyArray<RegionId> {
  const fromValues = effectiveLayoutValues(from.basePreset, from.overrides);
  const toValues = effectiveLayoutValues(to.basePreset, to.overrides);
  return layoutRegionIds().filter(
    (region) =>
      JSON.stringify(fromValues[region]) !== JSON.stringify(toValues[region]),
  );
}

export interface LayoutEditorSessionChangeSummary {
  readonly changedCount: number;
  readonly regionsTouchedCount: number;
}

/**
 * `layout_editor_session`'s value-change facts (L-46, L-54, L-57):
 * `changedCount` is the number of value changes on the change list at exit,
 * and `regionsTouchedCount` is the distinct regions that
 * moved between the session's entry snapshot and its exit snapshot.
 */
export function layoutEditorSessionChangeSummary(
  entrySnapshot: LayoutSnapshot,
  exitSnapshot: LayoutSnapshot,
): LayoutEditorSessionChangeSummary {
  const changes = layoutChanges(exitSnapshot);
  return {
    changedCount: changes.styles.length + changes.panels.length,
    regionsTouchedCount: touchedRegionIds(entrySnapshot, exitSnapshot).length,
  };
}
