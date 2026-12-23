import type { ReactNode } from "react";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";

const openedHandles: OpenedStoreForTest[] = [];

/** An html artifact folder; spread it with `layout: "file"` for a loose page. */
export const PAGE_PROJECTION: ArtifactProjection = {
  id: "page-1",
  kind: "html",
  title: "Checkout",
  folderName: "checkout",
  parentId: null,
  artifactRoomId: null,
  createdAt: 1,
  updatedAt: 1,
  status: null,
  createdManually: false,
  layout: "folder",
};

/**
 * Provides a real open-epic store holding `artifacts`, which is what the
 * artifact rows of the chat change surfaces resolve their live title and
 * layout from.
 */
export function withArtifactEpicSession(
  artifacts: ReadonlyArray<ArtifactProjection>,
  children: ReactNode,
): ReactNode {
  const handle = openStoreForTest({
    epicId: "epic-1",
    userId: null,
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  openedHandles.push(handle);
  handle.store.setState({
    artifacts: {
      byId: Object.fromEntries(
        artifacts.map((artifact) => [artifact.id, artifact]),
      ),
      allIds: artifacts.map((artifact) => artifact.id),
    },
  });
  return (
    <TabHostContext.Provider value="host-1">
      <EpicSessionContext.Provider value={handle}>
        {children}
      </EpicSessionContext.Provider>
    </TabHostContext.Provider>
  );
}

export function disposeArtifactEpicSessions(): void {
  __getOpenEpicRegistryForTests().disposeAll();
  for (const handle of openedHandles) handle.dispose();
  openedHandles.length = 0;
}
