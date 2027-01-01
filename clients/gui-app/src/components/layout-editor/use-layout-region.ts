import { use, useCallback, useEffect, useRef, type RefObject } from "react";
import { useEpicViewTabId } from "@/components/epic-canvas/view-tab-context";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import { useRegionValues } from "@/lib/layout-overrides";
import { regionValuesHidden } from "@/lib/layout/layout-values";
import { canvasOrderGroupForRegion } from "@/lib/layout/layout-arrangement";
import type { RegionId } from "@/lib/layout/region-id";
import {
  preferredRegionInstance,
  regionGhostRequested,
  useLayoutEditorStore,
  type LayoutEditorState,
  type RegionInstance,
} from "@/stores/layout/layout-editor-store";

/**
 * Marks a real element as a customizable region (4.1).
 *
 * Register visible panes' nodes by scene and instance. The same node
 * carries the decoration, sets the ring bounds and anchors the chip.
 *
 * Decoration is written straight onto the node rather than returned as props:
 * the element belongs to the app, its props belong to whatever renders it, and
 * a hover must not re-render a chat tile.
 *
 * NAMING the element is a separate lifetime from registering it (L-129). The
 * name - `data-layout-region`, plus the instance it belongs to - is on the
 * element for as long as the element is a region, session or not, because a
 * right-click has to be able to say which region it landed on while the user is
 * only using the app (L-19): the cluster menu resolves the region from the DOM
 * under the pointer, and with the name gated on a session every pixel of every
 * cluster answered "nothing customizable here". Everything the EDITOR needs -
 * the registry entry, the drag group, the decoration - is gated on the session,
 * and on the pane being the one shown.
 *
 * A hidden pane's copy keeps its name (L-109). Every lookup by name starts from
 * the element under the pointer and goes up (`closest`), and a hidden pane is
 * never under the pointer. Outside a session nothing here depends on which pane
 * is shown, so changing panes draws no region again.
 */
export function useLayoutRegion(input: {
  regionId: RegionId;
  instanceId: string | null;
}): {
  readonly ref: (node: HTMLElement | null) => void;
  readonly editing: boolean;
  /**
   * Whether a HIDDEN region should materialise in place right now (L-14).
   *
   * The host renders its real control on this, and the decoration CSS draws it
   * at low opacity so it reads as a preview rather than as a setting that came
   * back on. A region the user has not hidden never sees it.
   */
  readonly ghost: boolean;
} {
  const { regionId, instanceId } = input;
  const viewTabId = useEpicViewTabId();
  const editing = useLayoutEditorStore((state) => state.session !== null);
  // Read only in a session, so that a pane shown or hidden outside one does not
  // draw its regions again.
  const registers = editing && use(PaneVisibilityContext);
  const ghost = useRegionGhost(regionId);
  const nodeRef = useRef<HTMLElement | null>(null);
  const registered = useRef<RegionInstance | null>(null);
  // The node this hook has NAMED, which outlives every session the node is on
  // screen for - so it is tracked apart from the registration and taken off
  // apart from it too.
  const named = useRef<HTMLElement | null>(null);
  // Read by `sync`, which runs on registration rather than on a ghost change,
  // so a region that re-registers while materialised keeps its flag.
  const ghostRef = useRef(ghost);

  const sync = useCallback(() => {
    const previous = registered.current;
    const state = useLayoutEditorStore.getState();
    const node = nodeRef.current;
    const sceneId = viewTabId ?? "shell";
    const key = `${regionId}@${sceneId}:${instanceId ?? "-"}`;
    if (node === null) unnameNode(named);
    else nameNode(named, node, regionId, instanceId);
    // The store is asked as well: it ends a session before this hook is drawn
    // again, and the registration must not outlive it.
    const wanted = state.session !== null && node !== null && registers;
    // Idempotent, because it runs twice on mount by construction: the `ref`
    // callback fires before effects, and the mount effect below has to run it
    // too for the case the ref callback cannot see (a pane becoming visible, a
    // scene id changing). Re-stripping and re-registering an unchanged node
    // was pure churn, and on a scene with thirty regions it was thirty of
    // them.
    if (
      previous !== null &&
      wanted &&
      previous.key === key &&
      previous.node === node
    ) {
      decorate(previous);
      return;
    }
    if (previous !== null) {
      strip(previous.node);
      state.unregisterInstance(previous.key, previous.node);
    }
    registered.current = null;
    if (!wanted) return;
    const instance: RegionInstance = {
      key,
      regionId,
      sceneId,
      instanceId,
      node,
    };
    registered.current = instance;
    // What a canvas drag picks up and reflows against (4.7). Stamped here
    // rather than by hand at each of the thirty call sites: the element that
    // draws a region inherits that region's group by being registered.
    const group = canvasOrderGroupForRegion(regionId);
    if (group !== null) {
      node.setAttribute("data-layout-group", group);
      node.setAttribute("data-layout-draggable", "1");
    }
    state.registerInstance(instance);
    flag(node, "data-ghost", ghostRef.current);
    decorate(instance);
  }, [regionId, instanceId, viewTabId, registers]);

  const ref = useCallback(
    (node: HTMLElement | null) => {
      nodeRef.current = node;
      sync();
    },
    [sync],
  );

  useEffect(() => {
    sync();
    const unsubscribe = useLayoutEditorStore.subscribe((state, previous) => {
      if (state.session !== previous.session) {
        sync();
        return;
      }
      if (
        state.hovered !== previous.hovered ||
        state.pointed !== previous.pointed ||
        state.selected !== previous.selected ||
        state.instances !== previous.instances
      ) {
        const instance = registered.current;
        if (instance !== null) decorate(instance);
      }
    });
    return () => {
      unsubscribe();
      const instance = registered.current;
      if (instance !== null) {
        strip(instance.node);
        useLayoutEditorStore
          .getState()
          .unregisterInstance(instance.key, instance.node);
      }
      registered.current = null;
      unnameNode(named);
    };
    // sync captures registration inputs. Cleanup uses the refs to strip
    // and unname the nodes that actually received those attributes.
  }, [sync]);

  // After the commit that mounted the materialised control, not from the store
  // subscription above: the node the flag belongs on is the one this render
  // just produced. Keyed on the flag itself rather than run on every render,
  // which is what a ~30-region scene pays for a value that changes on a hover.
  useEffect(() => {
    ghostRef.current = ghost;
    const node = registered.current?.node ?? null;
    if (node === null) return;
    flag(node, "data-ghost", ghost);
  }, [ghost]);

  return { ref, editing, ghost };
}

/**
 * Whether a region the user has HIDDEN should appear anyway, right now (L-14).
 *
 * Only for a materialisation that is genuinely passive - a view over data the
 * app already holds. A region whose control fetches, streams or claims a
 * keyboard action stays absent while hidden and appears in the index with its
 * state word instead (4.9): a preview may not start work.
 */
export function useRegionGhost(regionId: RegionId): boolean {
  const hidden = regionValuesHidden(useRegionValues(regionId));
  const requested = useLayoutEditorStore((state) =>
    regionGhostRequested(state, regionId),
  );
  return hidden && requested;
}

/**
 * The live attributes 4.2's CSS keys off.
 *
 * `data-hover` and `data-selected` land on EVERY instance of the region, which
 * is what makes both tiles' copies light up together (L-23). `data-layout-anchor`
 * lands on exactly one node per role, because two elements sharing an
 * `anchor-name` resolve to the last in tree order and would anchor an overlay
 * to a background tile (C-12). The roles are separate names because the chip
 * follows the pointer while the pinned card stays on the open section.
 */
function decorate(instance: RegionInstance): void {
  const state = useLayoutEditorStore.getState();
  const editing = state.session !== null;
  const hovered = editing && decoratedHoverRegion(state) === instance.regionId;
  const selected = editing && state.selected === instance.regionId;
  flag(instance.node, "data-hover", hovered);
  flag(instance.node, "data-selected", selected);
  const roles: string[] = [];
  if (hovered && isAnchorInstance(state, instance)) roles.push("hover");
  if (selected && isAnchorInstance(state, instance)) roles.push("selected");
  if (roles.length === 0) instance.node.removeAttribute("data-layout-anchor");
  else instance.node.setAttribute("data-layout-anchor", roles.join(" "));
}

/**
 * The region the hover decoration is on, which is never the selected one
 * (C-08).
 *
 * Derive hover for both the node attributes and the floating chip.
 * Clearing hover once at selection would let the next pointermove
 * restore both signals over the selection ring.
 */
export function decoratedHoverRegion(
  state: Pick<LayoutEditorState, "hovered" | "selected">,
): RegionId | null {
  return state.hovered === state.selected ? null : state.hovered;
}

function isAnchorInstance(
  state: LayoutEditorState,
  instance: RegionInstance,
): boolean {
  let byRegion = anchorsByState.get(state);
  if (byRegion === undefined) {
    byRegion = new Map();
    anchorsByState.set(state, byRegion);
  }
  let anchor = byRegion.get(instance.regionId);
  if (anchor === undefined) {
    anchor = preferredRegionInstance(state, instance.regionId);
    byRegion.set(instance.regionId, anchor);
  }
  return anchor === instance;
}

/**
 * Each region's anchor, resolved once per store state. One store change runs
 * `decorate` for every instance of a region, and each resolution hit-tests
 * the region's instances, so resolving per instance was N^2 layout reads for
 * the transcript's N timestamps on a single hover (B7).
 */
const anchorsByState = new WeakMap<
  LayoutEditorState,
  Map<RegionId, RegionInstance | null>
>();

function flag(node: HTMLElement, attribute: string, on: boolean): void {
  if (on) node.setAttribute(attribute, "1");
  else node.removeAttribute(attribute);
}

/**
 * Put the region's NAME on `node`, taking it off whichever node wore it
 * before.
 *
 * Keep names separate from {@link strip} so right-click still identifies
 * the node after the session decorations are gone.
 */
function nameNode(
  named: RefObject<HTMLElement | null>,
  node: HTMLElement,
  regionId: RegionId,
  instanceId: string | null,
): void {
  const previous = named.current;
  if (previous !== null && previous !== node) unname(previous);
  named.current = node;
  node.setAttribute("data-layout-region", regionId);
  if (instanceId === null) node.removeAttribute("data-layout-instance");
  else node.setAttribute("data-layout-instance", instanceId);
}

/**
 * Take the name off whichever node is wearing it, which is a fact about THAT
 * node and needs nothing from the render that asks for it.
 */
function unnameNode(named: RefObject<HTMLElement | null>): void {
  const previous = named.current;
  named.current = null;
  if (previous !== null) unname(previous);
}

function unname(node: HTMLElement): void {
  node.removeAttribute("data-layout-region");
  node.removeAttribute("data-layout-instance");
}

/** Leaves the app's own element wearing nothing but its name. */
function strip(node: HTMLElement): void {
  node.removeAttribute("data-layout-anchor");
  node.removeAttribute("data-layout-group");
  node.removeAttribute("data-layout-draggable");
  node.removeAttribute("data-hover");
  node.removeAttribute("data-selected");
  node.removeAttribute("data-ghost");
}
