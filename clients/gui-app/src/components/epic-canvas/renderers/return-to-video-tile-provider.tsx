import { useMemo, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { pictureInPictureTakenOver } from "@/lib/picture-in-picture-return";
import {
  navigateToTabIntent,
  resourceEpicTabIntent,
} from "@/lib/tab-navigation";
import { useWindowsBridge } from "@/providers/windows-bridge-context";
import { ReturnToVideoTileContext } from "./return-to-video-tile-context";

const NO_FOCUS = {
  focusedAt: undefined,
  focusArtifactId: undefined,
  focusAgentPublicId: undefined,
  focusThreadId: undefined,
  migrationSource: undefined,
};

/**
 * A video's floating window has a minimise and a Back to tab button, and
 * Electron leaves both doing the same thing: the window closes and the video
 * plays on in its page, wherever that page is now. So whichever was pressed,
 * Traycer's window comes forward on the video's task with this tile selected.
 * Only on the desktop app, which has a window of its own to bring forward.
 */
export function ReturnToVideoTileProvider(props: {
  readonly epicId: string;
  readonly viewTabId: string;
  readonly paneId: string;
  readonly instanceId: string;
  readonly children: ReactNode;
}): ReactNode {
  const { epicId, viewTabId, paneId, instanceId } = props;
  const windows = useWindowsBridge();
  const navigate = useNavigate();
  const returnToTile = useMemo(() => {
    if (windows === null) return null;
    return (): void => {
      if (pictureInPictureTakenOver()) return;
      void windows.requestFocus(windows.windowId);
      // Activating a task tab that is already in front still selects the
      // tile, so one intent serves both.
      navigateToTabIntent(
        navigate,
        resourceEpicTabIntent({
          epicId,
          tabId: viewTabId,
          name: undefined,
          focus: NO_FOCUS,
          preparation: { kind: "activate-tile", paneId, tileTabId: instanceId },
          includeNestedFocus: true,
        }),
        undefined,
      );
    };
  }, [windows, navigate, epicId, viewTabId, paneId, instanceId]);
  return (
    <ReturnToVideoTileContext value={returnToTile}>
      {props.children}
    </ReturnToVideoTileContext>
  );
}
