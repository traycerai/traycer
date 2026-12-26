/**
 * What `useCommGraphJump` reads outside its task, for the suites that open an
 * agent for real: the host directory, the tile navigation and the build's
 * server pool. A suite mocks `useHostDirectory`, `useEpicTileNavigation` and
 * `readProcessHostRpcTierPlan` with these, importing this module inside each
 * `vi.mock` factory.
 */
import { vi } from "vitest";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { TileOpenIntent } from "@/lib/canvas/tile-open/intent";
import {
  commitWithoutNavigation,
  MANUAL_TILE_OPEN,
  openTileReportingPlacement,
} from "@/lib/canvas/tile-open/open-tile";
import type { NestedFocusProvenance } from "@/lib/epic-nested-focus-navigation";
import {
  useChatTranscriptJumpStore,
  type ChatTranscriptJumpTarget,
} from "@/stores/chats/chat-transcript-jump-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

const listeners = new Set<() => void>();
const entries = new Map<string, HostDirectoryEntry>();

/**
 * A mutable directory with the surface the jump hook reads: `findById` answers
 * from whatever the entry is NOW, and `onChange` tells subscribers it moved.
 */
export const hostDirectory = {
  entries,
  findById: (hostId: string): HostDirectoryEntry | null =>
    entries.get(hostId) ?? null,
  onChange: (listener: () => void) => {
    listeners.add(listener);
    return { dispose: () => listeners.delete(listener) };
  },
  hasConcludedDiscovery: () => true,
  hasFailedDiscovery: () => false,
  emit: () => {
    for (const listener of [...listeners]) listener();
  },
};

// One object for the whole file: the real hook memoizes its functions, so the
// jump callbacks only change identity when the hook's own inputs do. It opens
// on the real canvas.
export const tileNavigation = {
  openTileReportingPlacement: vi.fn(
    (intent: TileOpenIntent, provenance: NestedFocusProvenance) =>
      openTileReportingPlacement(intent, commitWithoutNavigation, {
        ...MANUAL_TILE_OPEN,
        provenance,
      }),
  ),
};

/** What a link sends to a place in a chat: one tab of it, or every tab. */
export const jumpSenders = {
  requestTileJump:
    vi.fn<
      (
        hostId: string,
        chatId: string,
        tileInstanceId: string,
        target: ChatTranscriptJumpTarget,
      ) => void
    >(),
  requestJump:
    vi.fn<
      (hostId: string, chatId: string, target: ChatTranscriptJumpTarget) => void
    >(),
};
useChatTranscriptJumpStore.setState(jumpSenders);

/** Whether the build has Traycer cloud's server pool. */
export const build = { pool: false };

export function localHost(
  transportDialability: HostDirectoryEntry["transportDialability"],
): HostDirectoryEntry {
  return {
    hostId: "host-a",
    label: "host-a",
    kind: "local",
    websocketUrl: "ws://127.0.0.1:1/stream",
    version: "2.0.0",
    transportDialability,
  };
}

/** Lets the connection registry answer from this directory. */
export function followDirectoryInRegistry(): void {
  installHostConnectionRegistrySource({
    directory: {
      findById: hostDirectory.findById,
      onDirectoryChanged: hostDirectory.onChange,
    },
    leases: null,
  });
}

export function resetJumpWorld(): void {
  build.pool = false;
  entries.clear();
  tileNavigation.openTileReportingPlacement.mockReset();
  resetHostConnectionRegistryForTest();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  jumpSenders.requestTileJump.mockReset();
  jumpSenders.requestJump.mockReset();
}
