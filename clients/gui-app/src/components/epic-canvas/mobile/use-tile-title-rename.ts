import {
  canRenameTerminalTab,
  type TerminalTabControl,
} from "@/components/epic-canvas/canvas/use-terminal-tab-control";
import {
  useRenameCanvasTab,
  useTabRenameEditor,
  type TabRenameEditor,
} from "@/components/epic-canvas/canvas/use-rename-canvas-tab";
import { tileRenameKind } from "@/components/epic-canvas/mobile/use-switcher-rename";
import { useChatWriteRoute } from "@/hooks/epic/use-chat-write-route";
import { useTerminalRenameFor } from "@/hooks/terminal/use-terminal-rename-for-mutation";
import { useEpicNodeHostId, useEpicPermissionRole } from "@/lib/epic-selectors";
import { isEditableRole } from "@/lib/epic-permissions";
import type { HostRpcRegistry } from "@/lib/host";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";

/** Whether the phone may rename a tile from its title, and how. */
export interface TileTitleRename extends Pick<
  TabRenameEditor,
  "editor" | "isBlocked"
> {
  readonly editable: boolean;
  readonly commit: (next: string) => void;
}

/**
 * A tile's rename from its title on the phone: the canvas tab rename for
 * agents and artifacts, the host authority for a raw terminal (nothing while
 * it is still deciding, the legacy `terminal.rename` only off a capable host).
 */
export function useTileTitleRename(args: {
  readonly epicId: string;
  readonly tabId: string;
  readonly tile: EpicCanvasTileRef;
  readonly terminalControl: TerminalTabControl | null;
  readonly terminalHostClient: HostClient<HostRpcRegistry> | null;
}): TileTitleRename {
  const { epicId, tabId, tile, terminalControl, terminalHostClient } = args;
  const canMutate = isEditableRole(useEpicPermissionRole());
  const renameKind = tileRenameKind(tile);
  const { editor, startBlocked, isBlocked, send } = useTabRenameEditor(
    renameKind === "artifact" ? tile.id : null,
  );
  // A chat the host's chat store cannot address must not become EDITABLE:
  // refusing at commit would discard what was typed. A same-id row on another
  // host cannot decide this tile's editability; its owning host validates.
  const projectedHostId = useEpicNodeHostId(tile.id);
  const matchesProjection =
    projectedHostId === null || projectedHostId === tile.hostId;
  const chatWriteRoute = useChatWriteRoute(
    tile.type === "chat" && matchesProjection,
    tile.id,
    "epic.renameChat",
  );
  const terminalRenamable = canRenameTerminalTab(terminalControl);
  const rename = useRenameCanvasTab(epicId, tabId);
  const { mutate: renameLegacyTerminal } =
    useTerminalRenameFor(terminalHostClient);
  const commit = (next: string): void => {
    if (tile.type !== "terminal") {
      rename(tile, next, send(next));
      return;
    }
    if (terminalControl?.mode === "capable") {
      terminalControl.rename(next);
      return;
    }
    if (terminalControl?.mode === "unknown") return;
    renameLegacyTerminal({ sessionId: tile.id, title: next });
  };
  const editable =
    renameKind !== null &&
    canMutate &&
    !startBlocked &&
    chatWriteRoute === "registry-rpc" &&
    terminalRenamable;
  return {
    editable,
    commit,
    editor,
    isBlocked: () => (tile.type === "terminal" && !editable) || isBlocked(),
  };
}
