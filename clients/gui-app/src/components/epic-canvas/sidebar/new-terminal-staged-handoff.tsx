import { canLaunchOnStagedSandbox } from "@/components/settings/host-scope/host-option-model";
import { readCurrentHosts } from "@/lib/host/read-current-hosts";
import { useCallback } from "react";
import { useStagedSandboxHandoff } from "@/components/composer/use-staged-sandbox-send";
import { notifyStagedTerminalLaunch } from "@/components/epic-canvas/sidebar/new-terminal-staged-launch";
import { mintNewEpicTerminalTile } from "@/components/epic-canvas/sidebar/new-terminal-tile-ref";
import { useFolderlessTerminalTarget } from "@/components/epic-canvas/sidebar/use-folderless-terminal-target";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import {
  useSurfaceHostPin,
  useTabSurfaceKey,
} from "@/hooks/host/use-surface-host-pin";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import {
  readStagedSandbox,
  ownerGoneOnUnmount,
  useStagedSandbox,
} from "@/stores/composer/staged-sandbox-store";
import { usePanelHeaderMenuStore } from "@/stores/epics/panel-header-menu-store";

function noopPrepareHandoff(): void {}

/**
 * Phase 2 of the new-terminal picker's staged sandbox, owned by the epic tab
 * rather than by the picker: the picker may unmount when the pane is
 * backgrounded, and the terminal still opens once the sandbox is ready. It
 * opens in the sandbox's own folderless directory, whatever workspace rows
 * the task binds on other hosts. The launch closes the tab's picker, popover
 * or dialog, as its own Launch does, so a second Launch cannot open another.
 */
export function NewTerminalStagedHandoff(props: {
  readonly epicId: string;
  readonly tabId: string;
}): null {
  const { epicId, tabId } = props;
  const surfaceKey = useTabSurfaceKey("new-terminal", tabId);
  const pin = useSurfaceHostPin(surfaceKey);
  const stage = useStagedSandbox(surfaceKey);
  const target = useFolderlessTerminalTarget(
    epicId,
    stage?.createdHostId ?? null,
  );
  const { openTile } = useEpicTileNavigation();
  const launch = useCallback((): boolean | "not-sent" => {
    if (
      target === null ||
      pin.readResolvedHostId() !== target.hostId ||
      readStagedSandbox(surfaceKey)?.createdHostId !== target.hostId ||
      !canLaunchOnStagedSandbox(readCurrentHosts(), target.hostId)
    )
      return "not-sent";
    openTile(
      tileIntent(
        mintNewEpicTerminalTile({ ...target, epicId }),
        { tabId },
        "explicit",
        "direct_ui",
      ),
      "user",
    );
    usePanelHeaderMenuStore
      .getState()
      .setMenuOpen(tabId, "terminals", "create", false);
    notifyStagedTerminalLaunch(tabId);
    return true;
  }, [epicId, openTile, pin, surfaceKey, tabId, target]);
  useStagedSandboxHandoff({
    surfaceKey,
    resolvedHostId: pin.resolvedHostId,
    canSubmit: target !== null,
    submit: launch,
    prepareHandoff: noopPrepareHandoff,
    ownerId: null,
    watchOwner: ownerGoneOnUnmount,
  });
  return null;
}
