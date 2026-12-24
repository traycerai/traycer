/**
 * A second artifact drop while the first one's move is still unanswered is
 * refused before it expands the new parent.
 *
 * A live `createOpenEpicStore` (not the routing suite's store stub) drives the
 * real write-command queue, which is what knows the field is busy.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { commitSidebarReparentDrop } from "@/components/epic-canvas/dnd/root-dnd-commits";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { useEpicSidebarExpansionStore } from "@/stores/epics/epic-sidebar-expansion-store";
import {
  openStoreForTest,
  type OpenStoreForTestOptions,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneArtifactRecord,
  laneTask,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { writeFieldKey } from "@/stores/epics/open-epic/write-field-key";

const SOURCE_ID = "artifact-source";
const FIRST_PARENT_ID = "artifact-first-parent";
const LATER_PARENT_ID = "artifact-later-parent";

function newSession(
  writeCommand: OpenStoreForTestOptions["writeCommand"],
): OpenedStoreForTest {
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
    writeCommand,
  });
  driver.serve(
    laneTask({
      title: "Epic test",
      artifactRecords: [
        laneArtifactRecord({
          id: SOURCE_ID,
          kind: "ticket",
          status: 0,
          title: "Source",
          parentId: null,
          revision: 1,
        }),
        laneArtifactRecord({
          id: FIRST_PARENT_ID,
          kind: "spec",
          title: "First parent",
          parentId: null,
          revision: 1,
        }),
        laneArtifactRecord({
          id: LATER_PARENT_ID,
          kind: "spec",
          title: "Later parent",
          parentId: null,
          revision: 1,
        }),
      ],
    }),
  );
  return handle;
}

describe("commitSidebarReparentDrop while the artifact's reparent is busy", () => {
  afterEach(() => {
    __getOpenEpicRegistryForTests().disposeAll();
  });

  it("refuses a stale artifact drop while its reparent is busy, before expanding the new parent", async () => {
    const handle = newSession(
      () => new Promise<{ readonly hostId: string }>(() => undefined),
    );
    const sourceId = SOURCE_ID;
    const firstParentId = FIRST_PARENT_ID;
    const laterParentId = LATER_PARENT_ID;
    __getOpenEpicRegistryForTests().acquireMounted("epic-1", () => handle);

    const firstSubmission = handle.store.getState().submitWriteCommand({
      kind: "reparent-artifact",
      artifactId: sourceId,
      parentId: firstParentId,
    });
    if (firstSubmission === "busy")
      throw new Error("the first reparent unexpectedly found a busy field");
    const firstCommandId = await firstSubmission;
    expect(firstCommandId).not.toBeNull();
    expect(
      handle.store.getState().occupiedWriteFields[
        writeFieldKey("reparent", sourceId)
      ],
    ).toBe(true);
    expect(handle.store.getState().tree.nodeById[sourceId]?.parentId).toBe(
      firstParentId,
    );

    const expand = vi.spyOn(useEpicSidebarExpansionStore.getState(), "expand");
    expand.mockClear();
    commitSidebarReparentDrop({
      epicId: "epic-1",
      sourceNodeId: sourceId,
      newParentId: laterParentId,
      panelId: "artifacts",
      viewTabId: "tab-1",
      binding: { kind: "projection" },
    });
    await Promise.resolve();

    expect(expand).not.toHaveBeenCalled();
    expect(handle.store.getState().tree.nodeById[sourceId]?.parentId).toBe(
      firstParentId,
    );
    expect(
      handle.store
        .getState()
        .writeCommands.filter(
          (command) =>
            command.intent.kind === "reparent-artifact" &&
            command.intent.artifactId === sourceId,
        ),
    ).toHaveLength(1);
  });
});
