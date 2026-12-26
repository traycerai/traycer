import { matchQuery, type QueryClient } from "@tanstack/react-query";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { SandboxListResponse } from "@traycer/protocol/host/sandbox-control";
import type { AuthService } from "@/lib/auth/auth-service";
import type { HostDirectoryService } from "@/lib/host/host-directory-service";
import { sandboxQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { tabTiles } from "@/stores/epics/canvas/tile-modal";
import {
  isPublishedChatTileRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";

/** The awake sandboxes that have a chat open in a tab of this app. */
export interface AwakeChatSandboxes {
  readonly read: () => ReadonlySet<string>;
  /** Calls `listener` when a tab, the sandbox list or the host list changes them. */
  readonly subscribe: (listener: () => void) => () => void;
}

export function createAwakeChatSandboxes(input: {
  readonly queryClient: QueryClient;
  readonly auth: AuthService;
  readonly directory: HostDirectoryService;
}): AwakeChatSandboxes {
  const { queryClient, auth, directory } = input;

  // By the sandbox list, and by the host list until that one has been read or
  // while it cannot be.
  const read = (): ReadonlySet<string> => {
    const userId = useAuthStore.getState().contextMetadata?.userId ?? null;
    const list = queryClient.getQueryState<SandboxListResponse | null>(
      sandboxQueryKeys.list(auth, userId),
    );
    const listed = new Map(
      list?.status === "success"
        ? list.data?.sandboxes.map((row) => [row.hostId, row.state])
        : [],
    );
    const awake = new Set<string>();
    for (const hostId of openChatHostIds()) {
      const entry = directory.findById(hostId);
      const hostListState =
        entry !== null && isRemoteHostDirectoryEntry(entry)
          ? entry.sandbox?.state
          : undefined;
      if ((listed.get(hostId) ?? hostListState) === "awake") awake.add(hostId);
    }
    return awake;
  };

  return {
    read,
    subscribe: (listener) => {
      let last = [...read()].sort().join();
      const check = (): void => {
        const next = [...read()].sort().join();
        if (next === last) return;
        last = next;
        listener();
      };
      const stopList = queryClient.getQueryCache().subscribe((event) => {
        if (
          (event.type === "updated" || event.type === "removed") &&
          matchQuery({ queryKey: sandboxQueryKeys.listAll() }, event.query)
        )
          check();
      });
      const hostList = directory.onChange(check);
      const stopCanvas = useEpicCanvasStore.subscribe((state, previous) => {
        if (
          state.canvasByTabId !== previous.canvasByTabId ||
          state.modalCanvasByTabId !== previous.modalCanvasByTabId ||
          state.openTabOrder !== previous.openTabOrder
        )
          check();
      });
      return () => {
        stopList();
        hostList.dispose();
        stopCanvas();
      };
    },
  };
}

function openChatHostIds(): ReadonlySet<string> {
  const state = useEpicCanvasStore.getState();
  const hostIds = new Set<string>();
  // A closed task tab keeps its canvas, to be opened again as it was.
  for (const tabId of state.openTabOrder) {
    for (const tile of tabTiles(state, tabId)) {
      const hostId = chatOwnerHostId(tile);
      if (hostId !== null) hostIds.add(hostId);
    }
  }
  return hostIds;
}

function chatOwnerHostId(tile: EpicCanvasTileRef): string | null {
  if (tile.type === "chat") return tile.hostId;
  return isPublishedChatTileRef(tile) ? tile.ownerHostId : null;
}
