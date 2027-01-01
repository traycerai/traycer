import {
  LAYOUT_REGION_LIST,
  regionFacts,
} from "@/components/layout-editor/regions/region-facts";
import type { SurfaceGroupId } from "@/components/layout-editor/regions/region-grammar";
import type { LayoutFormContext } from "@/components/layout-editor/regions/row-availability";
import type { OrderGroupId } from "@/lib/layout/layout-arrangement";
import type { RegionId, ToolbarRegionId } from "@/lib/layout/region-id";

/**
 * Share list instructions and rules across the inspector and Settings
 * so each group can introduce its rows without repeating instructions.
 */

export interface OrderGroupFacts {
  readonly label: string;
  readonly description: string;
  readonly note: string | null;
  /** Whether this group's dividers are items of its own (L-155): the rail. */
  readonly dividers: boolean;
}

export const ORDER_GROUPS: Readonly<Record<OrderGroupId, OrderGroupFacts>> = {
  dock: {
    label: "Above the message box",
    description: "Drag to reorder, here or on the canvas.",
    // The Message queue has a row of its own and no place in this list, so
    // the list says why it cannot be dragged.
    note: "The message queue keeps its own place.",
    dividers: false,
  },
  toolbarLeft: {
    label: "Toolbar left",
    description: "Drag to reorder, here or on the canvas.",
    note: null,
    dividers: false,
  },
  toolbarRight: {
    label: "Toolbar right",
    description: "Drag to reorder, here or on the canvas.",
    // Said by the cluster the rule is about. It used to be drawn by the Model
    // region's own Position row, which meant the Microphone's copy of the same
    // list silently omitted it.
    note: "The model chip stays on the right.",
    dividers: false,
  },
  rail: {
    label: "Panels",
    description:
      "Drag to reorder, here or on the canvas. Drop one icon onto the middle of another to stack them in one panel. Add a divider to space icons apart.",
    note: null,
    dividers: true,
  },
  usageProviders: {
    label: "Profiles",
    description:
      "Drag providers to order. Hidden profiles stay in the popover.",
    note: null,
    dividers: false,
  },
};

/**
 * The order lists a surface draws, in reading order.
 *
 * `usageProviders` is a list of PROVIDERS rather than of regions. It is the
 * Profiles list of the Usage limits section, which draws it itself
 * (`usage-resources-form.tsx`), so the Status bar surface has none of its own.
 */
export const SURFACE_ORDER_GROUPS: Readonly<
  Record<SurfaceGroupId, ReadonlyArray<OrderGroupId>>
> = {
  topBar: [],
  sidebar: ["rail"],
  chat: [],
  agent: [],
  composer: ["dock", "toolbarLeft", "toolbarRight"],
  statusBar: [],
};

/**
 * The label a screen reader hears for one of these lists, and the change
 * list's name for its order. The rail's heading "Panels" leans on the Sidebar
 * area around it, which a row's own context does not carry, so it says it here.
 */
export function orderGroupListLabel(group: OrderGroupId): string {
  return group === "rail" ? "Sidebar panels" : ORDER_GROUPS[group].label;
}

/**
 * Whether a list draws its header. The phone layout's toolbar is not
 * reordered (its members are fixed), so its lists are plain rows there with
 * no "Drag to reorder" line over them.
 */
export function orderGroupHeaded(
  group: OrderGroupId,
  narrow: boolean,
): boolean {
  return !narrow || (group !== "toolbarLeft" && group !== "toolbarRight");
}

/**
 * Phone toolbar order is fixed. The model chip opens the same picker
 * without displaying a label.
 */
const PHONE_TOOLBAR: Readonly<
  Record<"toolbarLeft" | "toolbarRight", ReadonlyArray<ToolbarRegionId>>
> = {
  toolbarLeft: ["attachImage"],
  toolbarRight: ["model", "mic", "call"],
};

/**
 * One toolbar list's rows: what this layout draws, less any region whose
 * shell gate leaves it out of this shell (the microphone where dictation is
 * refused). An empty answer is a list the form does not draw at all.
 */
export function toolbarMembers(
  group: "toolbarLeft" | "toolbarRight",
  narrow: boolean,
  context: LayoutFormContext,
): ReadonlyArray<ToolbarRegionId> {
  const ids = narrow ? PHONE_TOOLBAR[group] : context.arrangement[group];
  return ids.filter((id) => regionFacts(id).shellGate(context.shell));
}

/**
 * The rail list's line on a phone, which has no rail: the list orders the tab
 * switcher's flat chip bar, where stacks and dividers mean nothing.
 */
export const PHONE_RAIL_INSTRUCTION =
  "Drag to reorder. Turn a panel off to move it into More.";

/**
 * How a list is operated AND whatever rule holds for the whole of it, as one
 * line for the header that introduces it.
 *
 * Join the note here so the page and inspector headers agree.
 */
export function orderGroupInstruction(group: OrderGroupId): string {
  const facts = ORDER_GROUPS[group];
  return facts.note === null
    ? facts.description
    : `${facts.description} ${facts.note}`;
}

/**
 * One surface's regions that sit in no order list - the rows a surface card
 * draws directly, above or beside its lists.
 *
 * Derived rather than listed: a region joins a list by declaring a
 * `position-order` row, and a second hand-written list here could only drift
 * from that one.
 */
export function looseSurfaceRegions(
  surface: SurfaceGroupId,
): ReadonlyArray<RegionId> {
  return LAYOUT_REGION_LIST.filter(
    (region) =>
      region.surface === surface &&
      !region.rows.some((row) => row.kind === "position-order"),
  ).map((region) => region.id);
}
