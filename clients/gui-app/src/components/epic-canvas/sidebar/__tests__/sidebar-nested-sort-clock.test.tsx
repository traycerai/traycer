import "../../../../../__tests__/test-browser-apis";
import { describe, expect, it } from "vitest";
import { collectVisibleSidebarTreeIds } from "@/components/epic-canvas/sidebar/epic-sidebar-selection";
import { filterPanelChildIds } from "@/components/epic-canvas/sidebar/epic-sidebar-filter";
import {
  makeNodeComparator,
  SORT_DIRECTION,
  SORT_FIELD,
  sortNodeIdsWithClock,
  type NodeComparator,
  type NodeSortClock,
} from "@/lib/epic-sort";
import { type OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneTask,
  listChatRecords,
  listedChatRecord,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

const CHATS_TREE_FILTER = (type: string | null | undefined): boolean =>
  type === "chat";

/**
 * A NESTED foreign child reorders by a clock exactly as a root does.
 *
 * `sortNodeIdsWithClock` (epic-sort.ts) is applied at EVERY level a tree walk
 * visits, so a foreign child's publication clock has to move it under its
 * parent the same way a foreign root's clock moves it among its siblings.
 * This file pins that at both the pure-selector level
 * (`collectVisibleSidebarTreeIds`) and the panel level
 * (`filterPanelChildIds`, which the panel's flat row list draws its children
 * through), since the two are meant to agree - the flat-list selector and the
 * rendered panel walk the same clock through the same comparator.
 */

const EPIC_ID = "epic-nested-sort-clock";
const SESSION_HOST_ID = "host-a";
const FOREIGN_HOST_ID = "host-b";
const OWNER_USER_ID = "user-a";
const PARENT_ID = "chat-parent";
const OLD_ID = "chat-old";
const NEW_ID = "chat-new";
const OLD_UPDATED_AT = 100;
const NEW_UPDATED_AT = 200;
const OLD_PUBLISHED_AT = 900;

/** A listed chat row, with the host and owner a foreign row needs. */
function chat(args: {
  readonly id: string;
  readonly parentId: string | null;
  readonly hostId: string;
  readonly updatedAt: number;
}) {
  return {
    ...listedChatRecord({
      chatId: args.id,
      title: args.id,
      parentChatId: args.parentId,
      ownerUserId: OWNER_USER_ID,
      originHostId: args.hostId,
      docResident: true,
    }),
    createdAt: 1,
    updatedAt: args.updatedAt,
  };
}

/**
 * One parent, two FOREIGN children (`hostId: host-b`, session host
 * `host-a`): OLD at `updatedAt: 100`, NEW at `updatedAt: 200`, so the
 * projector's own default order under the parent - most-recent first - is
 * NEW, OLD until a clock says OLD was published later.
 */
const CHATS = [
  chat({
    id: PARENT_ID,
    parentId: null,
    hostId: SESSION_HOST_ID,
    updatedAt: 1,
  }),
  chat({
    id: OLD_ID,
    parentId: PARENT_ID,
    hostId: FOREIGN_HOST_ID,
    updatedAt: OLD_UPDATED_AT,
  }),
  chat({
    id: NEW_ID,
    parentId: PARENT_ID,
    hostId: FOREIGN_HOST_ID,
    updatedAt: NEW_UPDATED_AT,
  }),
];

async function createSession(): Promise<OpenEpicStoreHandle> {
  const lanes = createLaneSessionDriver({
    onLanesOpened: null,
    unaries: answeringWorkspaceContext(
      emptyWorkspaceContext({
        epicId: EPIC_ID,
        title: "Nested sort clock",
        permissionRole: "editor",
      }),
    ),
  });
  const handle = openStoreForTest({
    epicId: EPIC_ID,
    // `null`: this test's assertions are about ordering, not about the
    // owner-visibility filter the record slice applies to RECORD rows.
    userId: null,
    factories: lanes.factories,
    // Explicit: this suite never writes.
    writeCommand: null,
  });
  lanes.serve(
    laneTask({ title: "Nested sort clock", permissionRole: "editor" }),
  );
  listChatRecords(handle, CHATS);
  await handle.flush();
  return handle;
}

/** The clock once OLD's owner has published a later head than NEW's own `updatedAt`. */
const OLD_PUBLISHED: NodeSortClock = new Map([[OLD_ID, OLD_PUBLISHED_AT]]);

function walk(
  handle: OpenEpicStoreHandle,
  comparator: NodeComparator | null,
  clock: NodeSortClock | null,
): readonly string[] {
  return collectVisibleSidebarTreeIds({
    rootIds: [PARENT_ID],
    expandedIds: new Set([PARENT_ID]),
    tree: handle.store.getState().tree,
    treeFilter: CHATS_TREE_FILTER,
    visibleIds: null,
    comparator,
    clock,
  });
}

describe("nested sidebar rows reorder by the clock of what their owners published", () => {
  it("collectVisibleSidebarTreeIds moves the child whose clock advanced, in default and explicit-activity modes", async () => {
    const handle = await createSession();
    try {
      // Sanity: the projector's own default order (most-recent first) has
      // NEW before OLD - the claim this whole test is built on.
      expect(handle.store.getState().tree.childrenByParent[PARENT_ID]).toEqual([
        NEW_ID,
        OLD_ID,
      ]);

      const ascending = makeNodeComparator({
        field: SORT_FIELD.Updated,
        direction: SORT_DIRECTION.Asc,
      });
      // No clock entry for either child: the order is the projector's own,
      // and explicit activity-ascending is raw `updatedAt` ascending.
      expect(walk(handle, null, new Map())).toEqual([
        PARENT_ID,
        NEW_ID,
        OLD_ID,
      ]);
      expect(walk(handle, ascending, null)).toEqual([
        PARENT_ID,
        OLD_ID,
        NEW_ID,
      ]);

      // DEFAULT mode, WITH the clock: OLD's publication (900) outranks NEW's
      // raw `updatedAt` (200), so OLD floats above NEW under the parent.
      expect(walk(handle, null, OLD_PUBLISHED)).toEqual([
        PARENT_ID,
        OLD_ID,
        NEW_ID,
      ]);

      // Explicit activity-ascending mode, WITH the clock: OLD's effective
      // stamp (900) now sorts LAST ascending, flipping the order above.
      expect(walk(handle, ascending, OLD_PUBLISHED)).toEqual([
        PARENT_ID,
        NEW_ID,
        OLD_ID,
      ]);
    } finally {
      handle.dispose();
    }
  });

  it("the bulk-selection traversal re-sorts the roots it is handed with the clock, so a foreign root whose clock advanced leads", async () => {
    // The panel's `selectableIds` selector: roots arrive unclocked from
    // `useChatRootIds` and are sorted with the clock before the walk. Here the
    // two siblings stand in for two roots - the traversal visits roots in
    // the order given, so the sort is what decides which comes first.
    const handle = await createSession();
    try {
      const walkRoots = (
        comparator: NodeComparator | null,
        clock: NodeSortClock | null,
      ): readonly string[] => {
        const tree = handle.store.getState().tree;
        return collectVisibleSidebarTreeIds({
          rootIds: sortNodeIdsWithClock(
            [NEW_ID, OLD_ID],
            tree.nodeById,
            comparator,
            clock,
          ),
          expandedIds: new Set<string>(),
          tree,
          treeFilter: CHATS_TREE_FILTER,
          visibleIds: null,
          comparator,
          clock,
        });
      };

      expect(walkRoots(null, OLD_PUBLISHED)).toEqual([OLD_ID, NEW_ID]);
      // CONTROL: the same store with the clock withheld keeps the old order,
      // so the reorder is the clock's doing.
      expect(walkRoots(null, null)).toEqual([NEW_ID, OLD_ID]);
    } finally {
      handle.dispose();
    }
  });

  it("filterPanelChildIds sorts a parent's children by the same clock", async () => {
    const handle = await createSession();
    try {
      const { childrenByParent, nodeById } = handle.store.getState().tree;
      const childIdsOf = (
        comparator: NodeComparator | null,
        withClock: NodeSortClock | null,
      ): readonly string[] =>
        filterPanelChildIds(childrenByParent[PARENT_ID], nodeById, {
          treeFilter: CHATS_TREE_FILTER,
          visibleIds: null,
          comparator,
          clock: withClock,
        });

      // The parent never appears in its own child list, and the two children
      // are exactly OLD and NEW, OLD first now that its clock is the later
      // publication.
      expect(childIdsOf(null, OLD_PUBLISHED)).toEqual([OLD_ID, NEW_ID]);

      const ascending = makeNodeComparator({
        field: SORT_FIELD.Updated,
        direction: SORT_DIRECTION.Asc,
      });
      expect(childIdsOf(ascending, OLD_PUBLISHED)).toEqual([NEW_ID, OLD_ID]);

      // CONTROL: with the clock withheld the child order stays the
      // projector's own default, NEW then OLD.
      expect(childIdsOf(null, null)).toEqual([NEW_ID, OLD_ID]);
    } finally {
      handle.dispose();
    }
  });
});
