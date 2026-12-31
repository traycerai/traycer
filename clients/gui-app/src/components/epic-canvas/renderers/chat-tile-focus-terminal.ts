import { useCallback } from "react";
import { v4 as uuidv4 } from "uuid";
import { DEFAULT_EPIC_NODE_NAMES } from "@/lib/artifacts/node-display";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import type { EpicTerminalRef } from "@/stores/epics/canvas/types";
import { recordSetupTerminal } from "@/stores/worktree/setup-terminals";
import { tileIntent } from "@/lib/canvas/tile-open/intent";

/**
 * Apply overrides on open. Focusing an existing terminal preserves its
 * original ref because the origin belongs to the session.
 */
export interface EpicTerminalRefOverrides {
  readonly name: string;
  readonly origin: EpicTerminalRef["origin"];
  readonly originProviderId: EpicTerminalRef["originProviderId"];
}

// Calling with `null` is a no-op so callers can pass through whatever id
// the latest setup event carried (or didn't, for missing-metadata frames)
// without branching at every call site.
export function useFocusEpicTerminalSession(
  viewTabId: string,
): (
  terminalSessionId: string | null,
  cwd: string,
  overrides: EpicTerminalRefOverrides | null,
) => void {
  const { openTile } = useEpicTileNavigation();
  // Setup-event terminals inherit the bound host of the chat tile
  // that emitted the event - same artifact, same host binding.
  const activeHostId = useTabHostId();
  return useCallback(
    (terminalSessionId, cwd, overrides) => {
      if (terminalSessionId === null) return;
      if (terminalSessionId.length === 0) return;
      if (overrides?.origin === "setup") {
        recordSetupTerminal({
          hostId: activeHostId,
          sessionId: terminalSessionId,
        });
      }
      // Explicit focus must update the route or route sync can restore a stale
      // target and leave the requested tab hidden.
      openTile(
        tileIntent(
          {
            id: terminalSessionId,
            instanceId: uuidv4(),
            type: "terminal",
            name: overrides?.name ?? DEFAULT_EPIC_NODE_NAMES.terminal,
            titleSource: "manual",
            hostId: activeHostId,
            cwd,
            origin: overrides?.origin,
            originProviderId: overrides?.originProviderId,
          },
          { tabId: viewTabId },
          "explicit",
          "direct_ui",
        ),
        "user",
      );
    },
    [activeHostId, openTile, viewTabId],
  );
}
