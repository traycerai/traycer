import { createContext, use, useCallback, useMemo } from "react";
import type {
  BarPlacement,
  BarRegionId,
  LayoutArrangement,
} from "@/lib/layout/layout-arrangement";
import {
  type HideableRegionId,
  type LayoutOverrides,
  type LayoutValues,
} from "@/lib/layout/layout-values";
import { PRESET_VALUES } from "@/lib/layout/layout-presets";
import type { ReadingDensity } from "@/lib/layout/reading-density";
import type { RailRegionId, RegionId } from "@/lib/layout/region-id";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { useLayoutEditorStore } from "@/stores/layout/layout-editor-store";
import { useLayoutStore } from "@/stores/layout/layout-store";
import { cn } from "@/lib/utils";

/**
 * Preview styles and presets with the same components that render them in
 * the app. Merge overrides shallowly within each region. Each value,
 * including `pinnedFields`, is replaced as a whole.
 *
 * ## The passivity contract - the part that is easy to get wrong
 *
 * Wrap only passive visual leaves that draw from props and layout hooks.
 * Previews must never fetch from a host, open a stream, register keyboard
 * handlers, activate a picker or write to a store. Mounting a live
 * `HarnessModelPicker` would run a second copy.
 *
 * ## Ancestor seams an override cannot reach
 *
 * Several values decide whether a child is rendered at all, and they are read
 * by ancestors a depiction is nowhere near:
 *
 * - `AppShell` mounts the status-bar strip;
 * - `AppStatusBar` decides the usage cluster and the resource segment exist;
 * - `chat-messages` mounts the turn minimap;
 * - the chat tile decides its dock exists.
 *
 * Those read the same values through the same hooks, which is what makes a
 * region's `shown` one answer rather than two - but they are never WRAPPED: an
 * override above a mount decision would make a depiction mount real chrome.
 */
export interface LayoutOverride {
  /** Per region, then per leaf inside that region's value bag. */
  readonly values?: LayoutOverrides;
  /** Whole fields: an order, a side, a host. Each one is a leaf. */
  readonly arrangement?: Partial<LayoutArrangement>;
}

/** Shared default for consumers outside a provider. */
const NO_OVERRIDE: LayoutOverride = Object.freeze({});

/**
 * Exported for `providers/layout-override-provider.tsx` and nothing else. The
 * provider lives in its own file because a module that exports both a component
 * and hooks breaks fast refresh (`react-refresh/only-export-components`), which
 * is the same three-file split `providers/runner-host-*` uses.
 */
export const LayoutOverrideContext = createContext<LayoutOverride>(NO_OVERRIDE);

/**
 * One override's regions onto another's, per region AND per leaf inside it.
 *
 * Two levels rather than one: the value under a region id is that region's
 * whole value bag, so `{...parent, ...child}` at the region level would let an
 * inner override about the model chip's style drop an outer override of the
 * chip's `shown` beside it.
 *
 * Used by `LayoutOverrideProvider`; not part of the read API.
 */
export function mergeOverrides(
  parent: LayoutOverride,
  child: LayoutOverride,
): LayoutOverride {
  return {
    values: mergeValues(parent.values, child.values),
    arrangement:
      parent.arrangement === undefined && child.arrangement === undefined
        ? undefined
        : { ...parent.arrangement, ...child.arrangement },
  };
}

function mergeValues(
  parent: LayoutOverrides | undefined,
  child: LayoutOverrides | undefined,
): LayoutOverrides | undefined {
  if (parent === undefined) return child;
  if (child === undefined) return parent;
  const merged: Record<string, object> = { ...parent };
  for (const [regionId, patch] of Object.entries(child)) {
    merged[regionId] = { ...merged[regionId], ...patch };
  }
  return merged;
}

/**
 * One region's whole value bag as this subtree should draw it.
 */
export function useRegionValues<K extends RegionId>(
  regionId: K,
): LayoutValues[K] {
  const { base, stored } = useRegionBase(regionId);
  const override = use(LayoutOverrideContext).values?.[regionId];
  return useMemo(
    () => layered(base, stored, override),
    [base, stored, override],
  );
}

/** What a region's values rest on: the last-applied preset and the stored delta. */
function useRegionBase<K extends RegionId>(
  regionId: K,
): {
  readonly base: LayoutValues[K];
  readonly stored: Partial<LayoutValues[K]> | undefined;
} {
  const basePreset = useLayoutStore((state) => state.basePreset);
  const stored = useLayoutStore((state) => state.overrides[regionId]);
  return { base: PRESET_VALUES[basePreset][regionId], stored };
}

/**
 * One leaf of one region.
 *
 * Subscribed to the region's own patch rather than to the whole store, which is
 * as fine-grained as the delta can be: an untouched region has no patch at all,
 * so its readers re-render only once the user first changes that region.
 */
export function useRegionValue<
  K extends RegionId,
  Key extends keyof LayoutValues[K] & string,
>(regionId: K, key: Key): LayoutValues[K][Key] {
  const { base, stored } = useRegionBase(regionId);
  const override = use(LayoutOverrideContext).values?.[regionId];
  return override?.[key] ?? stored?.[key] ?? base[key];
}

/**
 * Whether a region draws at all, which is the question every mount decision
 * asks. The rail regions are excluded because their `shown` is three-state:
 * `auto` needs the panel's own presence rule to answer (L-47), which
 * `lib/layout/rail-view.ts` resolves.
 */
export function useRegionShown(
  regionId: Exclude<HideableRegionId, RailRegionId>,
): boolean {
  return useRegionValue(regionId, "shown") === "shown";
}

/**
 * What the user chose for how much a reading says, before the placement
 * resolves `auto`. Pass it to `resolveReadingDensity` with the spot the reading
 * is drawn at; no consumer picks a form from this value directly.
 */
export function useRegionDensity(
  regionId: "usageLimits" | "resourceMonitor",
): ReadingDensity {
  return useRegionValue(regionId, "density");
}

/**
 * One arrangement field, subscribed to exactly that field.
 *
 * Subscribing to the entire arrangement would re-render unrelated controls
 * on each dock reorder or divider drag.
 */
export function useArrangementValue<Key extends keyof LayoutArrangement>(
  key: Key,
): LayoutArrangement[Key] {
  const stored = useLayoutStore((state) => state.arrangement[key]);
  const override = use(LayoutOverrideContext).arrangement?.[key];
  return override === undefined ? stored : override;
}

/**
 * Stands down `.md-prose`'s own 72ch block cap (`index.css`) inside a
 * reading-width column, in both modes: the column is the measure the user
 * picked, and a second, fixed one under it made Wide's paragraphs stop at 72ch
 * while the column around them grew. Literal, so Tailwind sees it.
 */
const READING_WIDTH_OWNS_MEASURE_CLASS = "[--md-block-measure:none]";

/** `comfortable`'s fixed column. Literal, so Tailwind sees it ahead of time. */
const COMFORTABLE_READING_WIDTH_CLASS = "max-w-3xl";
/** {@link COMFORTABLE_READING_WIDTH_CLASS}'s width: `max-w-3xl` is 48rem. */
const COMFORTABLE_READING_WIDTH_REM = 48;

/**
 * Keep the wide column's outer edge clear of the viewport at maximum width.
 * Rows already inset text with px-6 or px-4. Counting that padding here
 * would double the margin.
 */
const WIDE_READING_WIDTH_VIEWPORT_GUTTER_PX = 24;

/**
 * `shadcn/no-inline-styles` checks each property of a literal JSX style
 * object. Pass `style={{ maxWidth: readingWidth.maxWidth }}` at the call site.
 */
export interface ReadingWidthStyle {
  /**
   * The static Tailwind classes: the measure hand-off in both modes, plus
   * `comfortable`'s fixed column.
   */
  readonly className: string;
  /** The viewport-clamped `max-width` CSS value for `wide`; `undefined` otherwise. */
  readonly maxWidth: string | undefined;
}

/**
 * The content column the transcript, every lower surface of the composer and
 * an artifact's body share. One answer for all of them, because a chat and
 * the document read beside it must agree on their measure.
 *
 * Apply both fields. Tailwind needs a literal class for `comfortable` at
 * build time. The chosen width in px for `wide` needs an inline maxWidth
 * clamped to the viewport to prevent overflow.
 */
export function useReadingWidthStyle(): ReadingWidthStyle {
  const readingWidth = useArrangementValue("readingWidth");
  const wideReadingWidthPx = useArrangementValue("wideReadingWidthPx");
  return useMemo((): ReadingWidthStyle => {
    if (readingWidth === "comfortable") {
      return {
        className: cn(
          READING_WIDTH_OWNS_MEASURE_CLASS,
          COMFORTABLE_READING_WIDTH_CLASS,
        ),
        maxWidth: undefined,
      };
    }
    return {
      className: READING_WIDTH_OWNS_MEASURE_CLASS,
      maxWidth: `min(${wideReadingWidthPx}px, calc(100vw - ${WIDE_READING_WIDTH_VIEWPORT_GUTTER_PX}px))`,
    };
  }, [readingWidth, wideReadingWidthPx]);
}

/**
 * The widest the {@link useReadingWidthStyle} column's content box gets, in
 * px, for chrome that sits beside the column and must keep clear of it.
 */
export function useReadingWidthMaxPx(): (input: {
  readonly rootFontSize: number;
  readonly windowWidth: number;
}) => number {
  const readingWidth = useArrangementValue("readingWidth");
  const wideReadingWidthPx = useArrangementValue("wideReadingWidthPx");
  return useCallback(
    ({ rootFontSize, windowWidth }) =>
      readingWidth === "comfortable"
        ? COMFORTABLE_READING_WIDTH_REM * rootFontSize
        : Math.min(
            wideReadingWidthPx,
            windowWidth - WIDE_READING_WIDTH_VIEWPORT_GUTTER_PX,
          ),
    [readingWidth, wideReadingWidthPx],
  );
}

/**
 * Share the same placements between strip and header so their calls to
 * `barClusterRegionsAt` agree. Previews with the whole arrangement use
 * `barClusterRegions`.
 */
export function useBarPlacements(): Readonly<
  Record<BarRegionId, BarPlacement>
> {
  const usageHost = useArrangementValue("usageHost");
  const usageSide = useArrangementValue("usageSide");
  const resourceHost = useArrangementValue("resourceHost");
  const resourceSide = useArrangementValue("resourceSide");
  return useMemo(
    () => ({
      usageLimits: { host: usageHost, side: usageSide },
      resourceMonitor: { host: resourceHost, side: resourceSide },
    }),
    [usageHost, usageSide, resourceHost, resourceSide],
  );
}

/**
 * The shell and the task frame's bottom border must agree on strip visibility.
 * `statusBarHostsAnyRegion` checks placement for menus and toggles. Hidden
 * readings keep their placement, so mounting on that alone can leave an
 * empty bordered strip. Require a visible hosted reading unless editing,
 * when the strip must stay available for hidden readings' placeholders.
 *
 * A phone-width viewport, including a narrow desktop window, has one bar.
 * Require `mobileFooter` (off by default) and either a visible reading or
 * an open editor. Ignore desktop hosts for visibility and content so a
 * header placement cannot lose a reading. The footer uses fixed ends and
 * preserves the desktop choices.
 */
export function useStatusBarVisible(): boolean {
  const isMobileViewport = useIsMobileViewport();
  const mobileFooter = useArrangementValue("mobileFooter");
  const usageHost = useArrangementValue("usageHost");
  const resourceHost = useArrangementValue("resourceHost");
  const usageShown = useRegionShown("usageLimits");
  const resourcesShown = useRegionShown("resourceMonitor");
  const editing = useLayoutEditorStore((state) => state.session !== null);
  if (isMobileViewport)
    return mobileFooter && (editing || usageShown || resourcesShown);
  const hostedHere =
    usageHost === "status-bar" || resourceHost === "status-bar";
  if (!hostedHere) return false;
  if (editing) return true;
  return (
    (usageHost === "status-bar" && usageShown) ||
    (resourceHost === "status-bar" && resourcesShown)
  );
}

/**
 * The base, then the stored delta, then the subtree's override - the same order
 * the store itself resolves in, with one more layer on top.
 *
 * Generic over the VALUE BAG rather than the region id, so the base argument
 * infers it and the spread of two `Partial<Values>` onto a `Values` is a
 * `Values` rather than an indexed access TypeScript cannot follow.
 */
function layered<Values extends object>(
  base: Values,
  stored: Partial<Values> | undefined,
  override: Partial<Values> | undefined,
): Values {
  if (stored === undefined && override === undefined) return base;
  return { ...base, ...stored, ...override };
}
