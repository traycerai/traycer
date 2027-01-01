import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  isOpenLandingDraft,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import type { TabRef } from "@/stores/tabs/types";

/**
 * The canonical set of refs a strip layout may reference: every open Epic tab
 * in canvas order, then every open, non-retired landing draft. Closed drafts
 * stay in the store for history but are not strip sources. Retirement can precede another window's
 * storage-event cleanup of its local row.
 *
 * Keep reconciliation and hydration in sync by sharing the source filter.
 */
export function tabSourceRefs(): ReadonlyArray<TabRef> {
  const canvas = useEpicCanvasStore.getState();
  const epics = canvas.openTabOrder.flatMap<TabRef>((id) =>
    canvas.tabsById[id] === undefined ? [] : [{ kind: "epic", id }],
  );
  const drafts = useLandingDraftStore
    .getState()
    .drafts.filter(isOpenLandingDraft)
    .map<TabRef>((draft) => ({ kind: "draft", id: draft.id }));
  return [...epics, ...drafts];
}

/**
 * Whether `kind` is one of the SOURCE-BACKED kinds: a ref the layout may hold
 * only while its source store holds a record. The two system kinds live in the
 * tabs store itself. Every place that walks a
 * layout asking "is this ref still backed" reads this rather than spelling the
 * kinds out, so a new source kind reaches all of them at once.
 */
export function isSourceBackedTabKind(kind: TabRef["kind"]): boolean {
  return kind === "epic" || kind === "draft";
}
