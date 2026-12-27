/**
 * Persist path for an artifact sidebar reparent: a live `createOpenEpicStore`
 * (not the routing-test store stub) plus the real session registry, so a drop
 * actually moves the projected `parentId` and queues `reparent-artifact`.
 *
 * The projector suite already covers the store action in isolation
 * (`epic-projector.test.ts` "structural change (parent move) updates
 * childrenByParent buckets"). This file is the commit-level proof that the
 * commit is not a persist no-op.
 *
 * The write-command queue owns the write: the drop enqueues a
 * `reparent-artifact` command and the optimistic overlay moves the PROJECTION
 * immediately. Reload/second-session against a real host is out of scope here.
 *
 * Only `getEpicSessionHandleHostClient` is stubbed — the same request seam
 * the routing suite uses — so peek returns the live handle. The rest of the
 * registry stays real.
 */
import { publishMountedSidebarTask } from "./mount-projected-sidebar-task";
import { sidebarDragBinding } from "@/components/epic-canvas/dnd/sidebar-index-drag";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commitSidebarReparentDrop } from "@/components/epic-canvas/dnd/root-dnd-commits";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneArtifactRecord,
  laneTask,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";

const seam = vi.hoisted(() => ({
  request: vi.fn<(method: string, params: unknown) => Promise<unknown>>(),
  hasClient: true,
}));

vi.mock("@/lib/registries/epic-session-registry", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/lib/registries/epic-session-registry")
    >();
  return {
    ...actual,
    getEpicSessionHandleHostClient: () =>
      seam.hasClient ? { request: seam.request } : null,
  };
});

const PARENT_ID = "artifact-parent";
const CHILD_ID = "artifact-child";

function newSession(): OpenedStoreForTest {
  const driver = createLaneSessionDriver({
    onLanesOpened: null,
    unaries: answeringWorkspaceContext(
      emptyWorkspaceContext({
        epicId: "epic-1",
        title: "Epic test",
        permissionRole: "editor",
      }),
    ),
  });
  const handle = openStoreForTest({
    epicId: "epic-1",
    userId: null,
    factories: driver.factories,
    // Explicit: `null` means this suite never writes, so a write in
    // one that said so fails rather than resolving quietly.
    writeCommand: null,
  });
  driver.serve(
    laneTask({
      title: "Epic test",
      artifactRecords: [
        laneArtifactRecord({
          id: PARENT_ID,
          kind: "spec",
          title: "Parent",
          parentId: null,
          revision: 1,
        }),
        laneArtifactRecord({
          id: CHILD_ID,
          kind: "spec",
          title: "Child",
          parentId: null,
          revision: 1,
        }),
      ],
    }),
  );
  return handle;
}

describe("commitSidebarReparentDrop persists an artifact reparent on a live session", () => {
  afterEach(() => {
    __getOpenEpicRegistryForTests().disposeAll();
  });

  beforeEach(() => {
    seam.request.mockClear();
    seam.request.mockResolvedValue({ updated: true });
    seam.hasClient = true;
  });

  it("moves the projected parent optimistically and leaves the write to the queue", async () => {
    const handle = newSession();
    const parent = PARENT_ID;
    const child = CHILD_ID;
    __getOpenEpicRegistryForTests().acquireMounted("epic-1", () => handle);
    publishMountedSidebarTask("epic-1", "tab-1");

    expect(handle.store.getState().tree.nodeById[child].parentId).toBeNull();

    commitSidebarReparentDrop({
      epicId: "epic-1",
      sourceNodeId: child,
      newParentId: parent,
      panelId: "artifacts",
      viewTabId: "tab-1",
      binding: sidebarDragBinding({
        epicId: "epic-1",
        viewTabId: "tab-1",
        nodeId: child,
      }),
    });

    // The user sees the move immediately - that is the optimistic overlay the
    // queue stamps on enqueue, and it is what makes the drop feel committed
    // before any round trip.
    expect(handle.store.getState().tree.nodeById[child].parentId).toBe(parent);

    // The command is queued, carrying exactly the intent the direct pair used
    // to express.
    const queued = handle.store.getState().writeCommands;
    expect(queued).toHaveLength(1);
    expect(queued[0].intent).toEqual({
      kind: "reparent-artifact",
      artifactId: child,
      parentId: parent,
    });

    // The RPC is the queue's to send on its own schedule, not this commit's.
    expect(seam.request).not.toHaveBeenCalled();

    // And the queued command is the only writer. This suite declares no write
    // transport, so the command is refused when it is sent; the overlay goes
    // with it and the row reads its served parent again. A local write beside
    // the queue would have kept the move, and applied it twice.
    const settled = await handle.store
      .getState()
      .waitForWriteCommand(queued[0].commandId);
    expect(settled.state).toBe("rejected");
    await handle.flush();
    expect(handle.store.getState().tree.nodeById[child].parentId).toBeNull();
  });
});
