import type { ReactNode } from "react";
import { EpicLeftPanelHost } from "@/components/epic-canvas/sidebar/epic-sidebar";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { SidebarProvider } from "@/components/ui/sidebar";
import {
  useEpicSnapshotFetchError,
  useEpicSnapshotLoaded,
} from "@/lib/epic-selectors";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";

export const EPIC_ID = "epic-whole-list-hold";
export const TAB_ID = "tab-whole-list-hold";

/** The snapshot scope the app's sidebar column feeds its panels. */
export function Sidebar(): ReactNode {
  const handle = useMaybeOpenEpicHandle();
  const snapshotLoaded = useEpicSnapshotLoaded();
  const snapshotFetchError = useEpicSnapshotFetchError();
  if (handle === null) return null;
  return (
    <EpicViewTabContext.Provider value={TAB_ID}>
      <SnapshotLoadingProvider value={{ snapshotLoaded, snapshotFetchError }}>
        <SidebarProvider>
          <EpicLeftPanelHost epicId={EPIC_ID} tabId={TAB_ID} />
        </SidebarProvider>
      </SnapshotLoadingProvider>
    </EpicViewTabContext.Provider>
  );
}
