/**
 * A drag hovering a folder row opens it after a delay. Moving over the same
 * folder keeps that hover running; moving to another one starts it again.
 */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { registerEditableEpicSession } from "@/stores/epics/open-epic/test-support/editable-epic-session-fixture";
import { publishMountedSidebarTask } from "./mount-projected-sidebar-task";
import {
  SIDEBAR_NODE_DND_TYPE,
  type EpicCanvasDragSourceData,
} from "@/components/epic-canvas/dnd/dnd";
import {
  clearSidebarReparentPreview,
  updateSidebarReparentPreview,
  type LastReparentDrop,
  type ReparentRefs,
  type SidebarReparentTarget,
  type SpringLoadEntry,
} from "@/components/epic-canvas/dnd/root-dnd-reparent-preview";
import type { ResolvedEpicCanvasDrop } from "@/components/epic-canvas/dnd/root-dnd-commits";
import { useEpicSidebarExpansionStore } from "@/stores/epics/epic-sidebar-expansion-store";

const EPIC_ID = "epic-spring-load";
const TAB_ID = "tab-spring-load";
const OPENS_AFTER_MS = 450;

const SOURCE: Extract<
  EpicCanvasDragSourceData,
  { readonly kind: typeof SIDEBAR_NODE_DND_TYPE }
> = {
  kind: SIDEBAR_NODE_DND_TYPE,
  epicId: EPIC_ID,
  viewTabId: TAB_ID,
  hostId: "test-host",
  nodeId: "dragged",
  ownerUserId: null,
  chatRow: false,
  rowKind: null,
  title: null,
  mentionOnly: false,
};

function folder(folderKey: string): SidebarReparentTarget {
  return {
    kind: "sidebar-reparent-folder",
    epicId: EPIC_ID,
    viewTabId: TAB_ID,
    folderKey,
    panelId: "artifacts",
  };
}

function refsOf(): ReparentRefs {
  return {
    lastResolved: { current: null as ResolvedEpicCanvasDrop | null },
    lastReparent: { current: null as LastReparentDrop | null },
    springLoad: { current: null as SpringLoadEntry | null },
  };
}

function isOpen(folderKey: string): boolean {
  const scope = `${TAB_ID}::artifacts`;
  const { userExpandedByScope } = useEpicSidebarExpansionStore.getState();
  return (
    Object.hasOwn(userExpandedByScope, scope) &&
    userExpandedByScope[scope].has(folderKey)
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  const session = registerEditableEpicSession({
    epicId: EPIC_ID,
    title: "Spring-loaded folders",
    userId: null,
    hostId: SOURCE.hostId,
    writes: [],
  });
  onTestFinished(() => session.release());
  publishMountedSidebarTask(EPIC_ID, TAB_ID);
  useEpicSidebarExpansionStore.setState({
    userExpandedByScope: {},
    userCollapsedByScope: {},
    collapseResetOccasionByScope: {},
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("hovering a folder row mid-drag", () => {
  it("opens it once the hover has lasted, however often the pointer moves over it", () => {
    const refs = refsOf();
    updateSidebarReparentPreview(SOURCE, folder("artifact-folder:docs"), refs);
    vi.advanceTimersByTime(200);
    updateSidebarReparentPreview(SOURCE, folder("artifact-folder:docs"), refs);
    vi.advanceTimersByTime(200);
    updateSidebarReparentPreview(SOURCE, folder("artifact-folder:docs"), refs);
    expect(isOpen("artifact-folder:docs")).toBe(false);

    vi.advanceTimersByTime(OPENS_AFTER_MS - 400);

    expect(isOpen("artifact-folder:docs")).toBe(true);
  });

  it("starts the hover again for another folder, and not at all once cleared", () => {
    const refs = refsOf();
    updateSidebarReparentPreview(SOURCE, folder("artifact-folder:docs"), refs);
    vi.advanceTimersByTime(300);
    updateSidebarReparentPreview(SOURCE, folder("artifact-folder:other"), refs);
    vi.advanceTimersByTime(300);
    expect(isOpen("artifact-folder:docs")).toBe(false);
    expect(isOpen("artifact-folder:other")).toBe(false);

    vi.advanceTimersByTime(OPENS_AFTER_MS - 300);
    expect(isOpen("artifact-folder:other")).toBe(true);

    updateSidebarReparentPreview(SOURCE, folder("artifact-folder:third"), refs);
    clearSidebarReparentPreview(refs);
    vi.advanceTimersByTime(OPENS_AFTER_MS);
    expect(isOpen("artifact-folder:third")).toBe(false);
  });
});
