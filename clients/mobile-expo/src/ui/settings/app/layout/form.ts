import {
  readControlValue,
  type RegionControlValue,
} from "@/components/layout-editor/inspector/region-control-io";
import {
  regionShownOnValue,
  setRegionShown,
} from "@/components/layout-editor/layout-gestures";
import { LAYOUT_REGIONS } from "@/components/layout-editor/regions/layout-regions";
import {
  ACCESS_DISPLAY_OPTIONS,
  AUTO_SHOWN_HIDDEN_OPTIONS,
  DISCLOSURE_HIDDEN_OPTIONS,
  DISCLOSURE_OPTIONS,
  DOCK_DISPLAY_OPTIONS,
  SHOWN_HIDDEN_OPTIONS,
  type SegmentOption,
} from "@/components/layout-editor/regions/region-grammar";
import {
  regionFacts,
  regionHasDisplayControl,
  type AnyGrammarRow,
} from "@/components/layout-editor/regions/region-facts";
import {
  INDEPENDENT,
  orderedRows,
  type LayoutFormContext,
  type OrderedRow,
  type RowDependency,
} from "@/components/layout-editor/regions/row-availability";
import { revertedRegionRow } from "@/components/layout-editor/regions/surface-diff";
import type { LayoutArrangement } from "@/lib/layout/layout-arrangement";
import {
  effectiveLayoutValues,
  PRESET_VALUES,
} from "@/lib/layout/layout-presets";
import {
  regionValuesHidden,
  type LayoutValues,
  type RegionValueKey,
} from "@/lib/layout/layout-values";
import {
  isAutoRailRegionId,
  railPanelLockReason,
  railPanelShownByValue,
  RAIL_REGION_IDS,
} from "@/lib/layout/rail";
import type { RegionId } from "@/lib/layout/region-id";
import { useLayoutEditorStore } from "@/stores/layout/layout-editor-store";
import {
  getLayoutSnapshot,
  useLayoutSnapshot,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { availability } from "../../sections";

/** What every row of the layout form reads, on the phone layout. */
export function useLayoutForm() {
  const snapshot = useLayoutSnapshot();
  const voiceInputEnabled = useSettingsStore(
    (state) => state.voiceInputEnabled,
  );
  const context: LayoutFormContext = {
    values: effectiveLayoutValues(snapshot.basePreset, snapshot.overrides),
    arrangement: snapshot.arrangement,
    shell: availability,
    facts: { voiceInputEnabled },
  };
  return { snapshot, context };
}

export interface Display {
  readonly options: readonly SegmentOption[];
  readonly value: string;
  /** Why it cannot be changed, or null. */
  readonly locked: string | null;
  readonly choose: (next: string) => void;
}

function write(change: () => void) {
  useLayoutEditorStore.getState().recordGesture(change);
}

/** A region's one display control: shown or hidden, and its size. */
export function regionDisplay(
  region: RegionId,
  values: LayoutValues,
): Display | null {
  if (!regionHasDisplayControl(region)) return null;
  const hidden = regionValuesHidden(values[region]);
  const rail = RAIL_REGION_IDS.find((id) => id === region) ?? null;
  const locked =
    rail === null
      ? null
      : railPanelLockReason(rail, (id) => railPanelShownByValue(values, id));
  const inMore = (options: readonly SegmentOption[]) =>
    rail === null
      ? options
      : options.map((option) =>
          option.value === "hidden" ? { ...option, label: "In More" } : option,
        );
  if (isAutoRailRegionId(region))
    return {
      options: inMore(AUTO_SHOWN_HIDDEN_OPTIONS),
      value: String(readControlValue(values[region], "shown")),
      locked,
      choose: (next) => {
        if (next !== "auto" && next !== "shown" && next !== "hidden") return;
        write(() =>
          useLayoutStore.getState().setRegionValues(region, { shown: next }),
        );
      },
    };
  const shipped = PRESET_VALUES.default[region];
  if ("size" in shipped) {
    const hides = "shown" in shipped;
    const folds = region === "thinking" || region === "toolActivity";
    return {
      options: folds
        ? hides
          ? DISCLOSURE_HIDDEN_OPTIONS
          : DISCLOSURE_OPTIONS
        : hides
          ? DOCK_DISPLAY_OPTIONS
          : ACCESS_DISPLAY_OPTIONS,
      value: hidden
        ? "hidden"
        : String(readControlValue(values[region], "size")),
      locked,
      choose: (next) => {
        if (next === "hidden") return setRegionShown(region, false);
        write(() => {
          const patch: Partial<LayoutValues[typeof region]> = {};
          Reflect.set(patch, "size", next);
          if (hides) Reflect.set(patch, "shown", regionShownOnValue(region));
          useLayoutStore.getState().setRegionValues(region, patch);
        });
      },
    };
  }
  const shown = rail === null ? !hidden : railPanelShownByValue(values, rail);
  return {
    options: inMore(SHOWN_HIDDEN_OPTIONS),
    value: shown ? "shown" : "hidden",
    locked,
    choose: (next) => setRegionShown(region, next === "shown"),
  };
}

export type DetailControl =
  | { readonly kind: "switch"; readonly key: RegionValueKey }
  | {
      readonly kind: "options";
      readonly key: RegionValueKey;
      readonly options: readonly SegmentOption[];
    }
  | {
      readonly kind: "checks";
      readonly options: readonly {
        readonly key: RegionValueKey;
        readonly label: string;
      }[];
    }
  | {
      readonly kind: "fields";
      readonly key: RegionValueKey;
      readonly options: readonly SegmentOption[];
    }
  | { readonly kind: "profiles" };

export interface DetailRow {
  readonly id: string;
  readonly label: string;
  readonly description: string | null;
  readonly depends: RowDependency;
  readonly control: DetailControl;
}

type StyleRow = Extract<AnyGrammarRow, { readonly kind: "style" }>;

/** A style row's examples as options of the one value each of them writes. */
export function styleControl(
  key: StyleRow["key"],
  examples: readonly {
    readonly label: string;
    readonly patch: Partial<LayoutValues[RegionId]>;
  }[],
): DetailControl {
  return {
    kind: "options",
    key,
    options: examples.map((example) => ({
      value: String(Reflect.get(example.patch, key)),
      label: example.label,
    })),
  };
}

function rowsOf(row: AnyGrammarRow): readonly DetailRow[] {
  switch (row.kind) {
    case "style":
      return [
        {
          id: row.key,
          label: row.label,
          description: row.description,
          depends: row.depends,
          control: styleControl(row.key, row.examples),
        },
      ];
    case "fine-tune":
      return row.rows.map(({ id, label, description, depends, control }) => ({
        id,
        label,
        description,
        depends,
        control:
          control.kind === "segment"
            ? { kind: "options", key: control.key, options: control.options }
            : control.kind === "field-checks"
              ? { kind: "fields", key: control.key, options: control.options }
              : control,
      }));
    case "children":
      return [
        {
          id: row.level,
          label: "Profiles",
          description: null,
          depends: INDEPENDENT,
          control: { kind: "profiles" },
        },
      ];
    // The phone layout has one place and one side for everything.
    case "position-host":
    case "position-side":
    case "position-order":
      return [];
  }
}

/** The settings under a region's own row, in the form's order. */
export function regionDetails(
  region: RegionId,
  context: LayoutFormContext,
): readonly OrderedRow<DetailRow>[] {
  const declared: readonly AnyGrammarRow[] = LAYOUT_REGIONS[region].rows;
  return orderedRows(declared.flatMap(rowsOf), context);
}

/** Puts back everything a region's row counts as changed. */
export function revertRegion(region: RegionId) {
  const next = revertedRegionRow(getLayoutSnapshot(), region);
  write(() => useLayoutStore.getState().replaceAll(next));
}

export function regionName(region: RegionId): string {
  return regionFacts(region).name;
}

export function checkedFields(value: RegionControlValue): readonly string[] {
  return typeof value === "object" ? value : [];
}

/** The pinned breakdown's rows in the person's order, unlisted ones last. */
export function orderedFields(
  options: readonly SegmentOption[],
  arrangement: LayoutArrangement,
): readonly SegmentOption[] {
  const order: readonly string[] = arrangement.pinnedContextFieldOrder;
  const place = (value: string) => {
    const index = order.indexOf(value);
    return index < 0 ? order.length : index;
  };
  return [...options].sort((a, b) => place(a.value) - place(b.value));
}
