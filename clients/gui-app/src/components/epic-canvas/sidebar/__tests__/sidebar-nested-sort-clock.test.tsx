import "../../../../../__tests__/test-browser-apis";
import { cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import type { EpicStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-stream-client";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { collectVisibleSidebarTreeIds } from "@/components/epic-canvas/sidebar/epic-sidebar-selection";
import {
  SidebarSortClockContext,
  SidebarSortContext,
  useFilteredPanelChildIds,
} from "@/components/epic-canvas/sidebar/epic-sidebar-filter";
import {
  makeNodeComparator,
  SORT_DIRECTION,
  SORT_FIELD,
  sortNodeIdsWithClock,
  type NodeComparator,
  type NodeSortClock,
} from "@/lib/epic-sort";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import {
  type EpicStreamClientFactory,
  type OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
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
 * (`collectVisibleSidebarTreeIds`) and the hook level
 * (`useFilteredPanelChildIds` + `SidebarSortClockContext`), since the two are
 * meant to agree - the flat-list selector and the rendered panel walk the
 * same clock through the same comparator.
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

function makeMeta(): SnapshotMetaEpic {
  return {
    schemaVersion: "1.0",
    epicLight: {
      id: EPIC_ID,
      title: "Nested sort clock",
      initialUserPrompt: "",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "open",
      createdAt: 0,
      updatedAt: 0,
      createdBy: "user",
      version: "1",
    },
    permissionRole: "editor",
    repos: [],
    workspaces: [],
    repoMapping: [],
    workspaceFolders: [],
    unresolvedRepos: [],
    hostStateVectorBase64: "AA==",
  };
}

/** A doc chat entry, with the `hostId` / `userId` a foreign row needs. */
function chat(args: {
  readonly id: string;
  readonly parentId: string | null;
  readonly hostId: string;
  readonly userId: string | null;
  readonly updatedAt: number;
}): Y.Map<unknown> {
  const entry = new Y.Map<unknown>();
  entry.set("id", args.id);
  entry.set("title", args.id);
  entry.set("parentId", args.parentId);
  entry.set("createdAt", 1);
  entry.set("updatedAt", args.updatedAt);
  entry.set("hostId", args.hostId);
  entry.set("userId", args.userId);
  entry.set("archivedAt", null);
  entry.set("messages", new Y.Array<unknown>());
  return entry;
}

/**
 * One parent, two FOREIGN children (`hostId: host-b`, session host
 * `host-a`): OLD at `updatedAt: 100`, NEW at `updatedAt: 200`, so the
 * projector's own default order under the parent - most-recent first - is
 * NEW, OLD until a clock says OLD was published later.
 */
function seedDoc(doc: Y.Doc): void {
  const chats = new Y.Map<unknown>();
  chats.set(
    PARENT_ID,
    chat({
      id: PARENT_ID,
      parentId: null,
      hostId: SESSION_HOST_ID,
      userId: null,
      updatedAt: 1,
    }),
  );
  chats.set(
    OLD_ID,
    chat({
      id: OLD_ID,
      parentId: PARENT_ID,
      hostId: FOREIGN_HOST_ID,
      userId: OWNER_USER_ID,
      updatedAt: OLD_UPDATED_AT,
    }),
  );
  chats.set(
    NEW_ID,
    chat({
      id: NEW_ID,
      parentId: PARENT_ID,
      hostId: FOREIGN_HOST_ID,
      userId: OWNER_USER_ID,
      updatedAt: NEW_UPDATED_AT,
    }),
  );
  const epic = doc.getMap("epic");
  epic.set("title", "Nested sort clock");
  epic.set("artifacts", new Y.Map<unknown>());
  epic.set("chats", chats);
}

function createSession(): OpenEpicStoreHandle {
  const captured: { value: EpicStreamCallbacks | null } = { value: null };
  const factory: EpicStreamClientFactory = (_epicId, callbacks) => {
    captured.value = callbacks;
    return {
      applyUpdate: () => undefined,
      awareness: () => undefined,
      applyArtifactRoomUpdate: () => undefined,
      artifactRoomAwareness: () => undefined,
      retryMigration: () => undefined,
      close: () => undefined,
    };
  };
  const handle = openStoreForTest({
    epicId: EPIC_ID,
    // `null`: this test's assertions are about ordering, not about the
    // owner-visibility filter the record slice applies to RECORD rows.
    userId: null,
    // The factories go to the COMPOSITION now, not the store - see
    // `chat-records-union.test.ts`'s `newSession`.
    factories: {
      streamClientFactory: factory,
      laneSelection: null,
    },
    // Explicit: this suite never writes.
    writeCommand: null,
  });
  if (captured.value === null) throw new Error("stream factory not invoked");
  const donor = new Y.Doc();
  seedDoc(donor);
  captured.value.onSnapshot(makeMeta(), Y.encodeStateAsUpdate(donor));
  donor.destroy();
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

function Providers(props: {
  readonly handle: OpenEpicStoreHandle;
  readonly comparator: NodeComparator | null;
  readonly clock: NodeSortClock | null;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <EpicSessionContext.Provider value={props.handle}>
      <SidebarSortContext.Provider value={props.comparator}>
        <SidebarSortClockContext.Provider value={props.clock}>
          {props.children}
        </SidebarSortClockContext.Provider>
      </SidebarSortContext.Provider>
    </EpicSessionContext.Provider>
  );
}

afterEach(() => {
  cleanup();
});

describe("nested sidebar rows reorder by the clock of what their owners published", () => {
  it("collectVisibleSidebarTreeIds moves the child whose clock advanced, in default and explicit-activity modes", () => {
    const handle = createSession();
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

  it("the bulk-selection traversal re-sorts the roots it is handed with the clock, so a foreign root whose clock advanced leads", () => {
    // The panel's `selectableIds` selector: roots arrive unclocked from
    // `useChatRootIds` and are sorted with the clock before the walk. Here the
    // two siblings stand in for two roots - the traversal visits roots in
    // the order given, so the sort is what decides which comes first.
    const handle = createSession();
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

  it("useFilteredPanelChildIds sorts by the same clock through SidebarSortClockContext", () => {
    const handle = createSession();
    try {
      const withClock = renderHook(
        () => useFilteredPanelChildIds(PARENT_ID, CHATS_TREE_FILTER),
        {
          wrapper: (props: { readonly children: ReactNode }) => (
            <Providers handle={handle} comparator={null} clock={OLD_PUBLISHED}>
              {props.children}
            </Providers>
          ),
        },
      );
      // The parent never appears in its own child list, and the two children
      // are exactly OLD and NEW, OLD first now that its clock is the later
      // publication.
      expect(withClock.result.current).toEqual([OLD_ID, NEW_ID]);
      expect(withClock.result.current).not.toContain(PARENT_ID);
      expect(withClock.result.current).toHaveLength(2);

      const ascending = makeNodeComparator({
        field: SORT_FIELD.Updated,
        direction: SORT_DIRECTION.Asc,
      });
      const ascendingWithClock = renderHook(
        () => useFilteredPanelChildIds(PARENT_ID, CHATS_TREE_FILTER),
        {
          wrapper: (props: { readonly children: ReactNode }) => (
            <Providers
              handle={handle}
              comparator={ascending}
              clock={OLD_PUBLISHED}
            >
              {props.children}
            </Providers>
          ),
        },
      );
      expect(ascendingWithClock.result.current).toEqual([NEW_ID, OLD_ID]);

      // CONTROL: no `SidebarSortClockContext.Provider` in the tree at all, so
      // the hook reads its default (`null`) clock - the child order stays the
      // projector's own default, NEW then OLD.
      const withoutClockWrapper = (props: {
        readonly children: ReactNode;
      }): ReactNode => (
        <EpicSessionContext.Provider value={handle}>
          {props.children}
        </EpicSessionContext.Provider>
      );
      const withoutClock = renderHook(
        () => useFilteredPanelChildIds(PARENT_ID, CHATS_TREE_FILTER),
        { wrapper: withoutClockWrapper },
      );
      expect(withoutClock.result.current).toEqual([NEW_ID, OLD_ID]);
    } finally {
      handle.dispose();
    }
  });
});
