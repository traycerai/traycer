import { use, useMemo } from "react";
import { TileMinimapContext } from "@/components/epic-canvas/tile-minimap/tile-minimap-context";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { mintNewEpicTerminalTile } from "@/components/epic-canvas/sidebar/new-terminal-tile-ref";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { useSandboxRow } from "@/hooks/sandboxes/use-sandbox-list-query";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import {
  openChatClone,
  useChatCloneAvailable,
} from "@/lib/chats/chat-clone-registry";
import type { ChatBoxSandbox } from "@/lib/sandboxes/chat-sandbox-state";
import type { SandboxAgentRemedies } from "@/lib/sandboxes/sandbox-agent-refusal";
import { requestSandboxPage } from "@/stores/sandboxes/sandbox-page-request-store";

/**
 * What a chat bound to a sandbox offers beside "Choose a model" when its
 * agent cannot run there, resting or awake: a folderless terminal on that
 * sandbox in this task (opening it wakes a resting one, as any opened tab
 * does), the chat continued on another host (its fork dialog, which carries
 * the draft to the clone), the message withdrawn, and the sandbox's details.
 *
 * The sandbox is the resting one the copy names, or the tab host's own row
 * in the sandbox list while it is awake; a host that is no sandbox has
 * neither, and its gate refuses nothing anyway.
 */
export function useBoundSandboxRemedies(input: {
  readonly epicId: string | null;
  readonly viewTabId: string | null;
  readonly hostId: string;
  readonly restingSandbox: ChatBoxSandbox | null;
  readonly onCancelMessage: () => void;
}): SandboxAgentRemedies {
  const { epicId, viewTabId, hostId, onCancelMessage } = input;
  const instanceId = use(TileMinimapContext);
  const listed = useSandboxRow(
    "hostId",
    input.restingSandbox === null ? hostId : null,
    true,
  );
  const sandbox: SandboxSummary | null =
    input.restingSandbox?.sandbox ?? listed ?? null;
  const cloneAvailable = useChatCloneAvailable(instanceId);
  const { openTile } = useEpicTileNavigation();
  return useMemo((): SandboxAgentRemedies => {
    if (sandbox === null) return { onCancelMessage };
    return {
      onOpenTerminalInstead:
        epicId === null
          ? undefined
          : () => {
              openTile(
                tileIntent(
                  mintNewEpicTerminalTile({
                    hostId: sandbox.hostId,
                    epicId,
                    cwd: "",
                  }),
                  viewTabId === null ? { epicId } : { tabId: viewTabId },
                  "explicit",
                  "direct_ui",
                ),
                "user",
              );
            },
      onChooseAnotherHost:
        instanceId !== null && cloneAvailable
          ? () => {
              openChatClone(instanceId);
            }
          : undefined,
      onCancelMessage,
      onDetails: () => requestSandboxPage(sandbox.id, null),
    };
  }, [
    instanceId,
    cloneAvailable,
    epicId,
    onCancelMessage,
    openTile,
    sandbox,
    viewTabId,
  ]);
}
