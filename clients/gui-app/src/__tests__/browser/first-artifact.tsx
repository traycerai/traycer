import { useSyncExternalStore } from "react";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { ArtifactIndexSessionContext } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { ActiveTabBody } from "@/components/epic-canvas/canvas/tab-group-view";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

export function FirstArtifact({
  epicId,
  tabId,
  paneId,
  hostId,
}: {
  epicId: string;
  tabId: string;
  paneId: string;
  hostId: string;
}) {
  const controller = getEpicSessionController();
  const index = useSyncExternalStore(
    (listener) => controller.subscribe(listener),
    () => controller.readArtifactIndexSession(epicId),
  );
  const canvas = useEpicCanvasStore((state) => state.canvasByTabId[tabId]);
  const pane = canvas?.root;
  const tile =
    pane?.kind === "pane" && pane.activeTabId
      ? canvas?.tilesByInstanceId[pane.activeTabId]
      : null;
  if (!index) return <span>Waiting for index</span>;
  if (tile)
    return (
      <ArtifactIndexSessionContext value={index}>
        <ActiveTabBody
          activeTab={tile}
          epicId={epicId}
          groupId={paneId}
          tabId={tabId}
          selected
          globallyActive
        />
      </ArtifactIndexSessionContext>
    );
  return (
    <>
      {(
        [
          ["notes", "spec"],
          ["pages", "html"],
          ["canvas", "canvas"],
        ] as const
      ).map(([id, type]) => (
        <button
          key={id}
          type="button"
          onClick={() =>
            useEpicCanvasStore
              .getState()
              .openTileInPane(
                tabId,
                paneId,
                { id, type, name: id, instanceId: id + "-instance", hostId },
                { mode: "permanent", index: null },
              )
          }
        >
          {id}
        </button>
      ))}
    </>
  );
}
