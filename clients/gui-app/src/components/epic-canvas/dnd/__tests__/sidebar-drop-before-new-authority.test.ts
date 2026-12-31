/**
 * A sidebar move dropped on a whole-list task after its records lane has named
 * another authority, and before its status lane has. The task still attests the
 * old authority, so the drop is taken, and its write goes out once status names
 * the new one and its list lands.
 */
import { afterEach, expect, it, vi } from "vitest";
import {
  bindSidebarDrag,
  sidebarDragBinding,
} from "@/components/epic-canvas/dnd/sidebar-index-drag";
import { commitSidebarReparentDrop } from "@/components/epic-canvas/dnd/root-dnd-commits";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import type { EpicWriteCommandIntent } from "@/stores/epics/open-epic/runtime/epic-write-command";
import { absentLaneUnaries } from "@/stores/epics/open-epic/test-support/absent-lane-unaries";
import {
  createLaneSessionDriver,
  laneArtifactRecord,
  laneStateSnapshot,
  laneTask,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

const EPIC_ID = "epic-1";
const TAB_ID = "tab-1";
const MOVE: EpicWriteCommandIntent = {
  kind: "reparent-artifact",
  artifactId: "child",
  parentId: "parent",
};

const ROWS = ["parent", "child"].map((id) =>
  laneArtifactRecord({
    kind: "spec",
    id,
    title: id,
    parentId: null,
    revision: 1,
  }),
);

afterEach(() => {
  __getOpenEpicRegistryForTests().disposeAll();
});

it("takes the drop, and sends it once status names the new authority and its list lands", async () => {
  const sent: EpicWriteCommandIntent[] = [];
  const firstSend = Promise.withResolvers<void>();
  const lanes = createLaneSessionDriver({
    unaries: absentLaneUnaries(),
    onLanesOpened: null,
  });
  const handle = openStoreForTest({
    epicId: EPIC_ID,
    userId: null,
    factories: lanes.factories,
    writeCommand: (_commandId, intent) => {
      sent.push(intent);
      firstSend.resolve();
      return new Promise(() => undefined);
    },
  });
  await handle.flush();
  lanes.serve(laneTask({ authorityEpoch: "epoch-1", artifactRecords: ROWS }));
  await handle.flush();
  __getOpenEpicRegistryForTests().acquireMounted(EPIC_ID, () => handle);
  const controller = getEpicSessionController();
  const readTabSnapshot = controller.readTabSnapshot.bind(controller);
  vi.spyOn(controller, "readTabSnapshot").mockImplementation(
    (epicId, tabId) => ({ ...readTabSnapshot(epicId, tabId), handle }),
  );
  const drag = { epicId: EPIC_ID, viewTabId: TAB_ID, nodeId: "child" };
  bindSidebarDrag(drag);

  lanes.stateCallbacks().onSnapshot(
    laneStateSnapshot({
      authorityEpoch: "epoch-2",
      basis: "authorityEpochChanged",
      position: 0,
      title: "Lane task",
      artifactRecords: ROWS,
      deletedArtifacts: [],
      commentThreads: [],
    }),
  );
  await handle.flush();
  commitSidebarReparentDrop({
    epicId: EPIC_ID,
    sourceNodeId: "child",
    newParentId: "parent",
    panelId: "artifacts",
    viewTabId: TAB_ID,
    binding: sidebarDragBinding(drag),
  });
  await handle.flush();
  expect(
    handle.store.getState().writeCommands.map((command) => command.intent),
  ).toEqual([MOVE]);
  expect(sent).toEqual([]);

  // Status naming the authority reopens the records lane, which is served again.
  const newAuthority = laneTask({
    authorityEpoch: "epoch-2",
    artifactRecords: ROWS,
  });
  lanes.serve(newAuthority);
  await handle.flush();
  lanes.serve(newAuthority);
  await firstSend.promise;
  expect(sent).toEqual([MOVE]);
});
