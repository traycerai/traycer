/**
 * Shared fixtures for the #4406 placement and canvas tests: real canvas store,
 * real expectation module, one task with two tabs and a held entry for B.
 */
import { vi } from "vitest";
import { createDesktopPerWindowProjectionBridge } from "@/lib/windows/per-window-projection-debounce";
import type {
  DesktopPerWindowSnapshot,
  DesktopPerWindowStatePatch,
} from "@/lib/windows/types";
import {
  projectCanvasByTabIdForDesktop,
  projectTabsForDesktop,
} from "@/stores/epics/canvas/canvas-desktop-projection";
import { parseEpicCanvasState } from "@/stores/epics/canvas/migrate-canvas";
import {
  applyEpicCanvasDesktopProjection,
  setEpicCanvasDesktopProjectionBridge,
} from "@/stores/epics/canvas/store";
import {
  installChatOpenExpectation,
  markChatOpenExpectationChecked,
  placeChatOpenTile,
  readChatOpenExpectation,
  type ChatOpenAddress,
} from "@/lib/chats/chat-open-expectations";
import { TILE_NOT_PLACED } from "@/stores/epics/canvas/actions";
import {
  useEpicCanvasStore,
  type EpicCanvasStore,
} from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import {
  makeOpenableNodeRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";

export const ADDRESS: ChatOpenAddress = {
  epicId: "task-1",
  chatId: "chat-1",
  hostId: "host-1",
};
export const EXPECTED = { ownerUserId: "owner-1", publicId: "agt-public-1" };
export const OWNER_A = "owner-a";
export const TAB = "tab-1";
export const OTHER_TAB = "tab-2";
/** B holds the address under the entry; A is tagged with another owner. */
export const B = "inst-held";
export const A = "inst-foreign";

export function chatTileOf(
  instanceId: string,
  owner: string | null,
  chatId: string,
): EpicCanvasTileRef {
  const node = makeOpenableNodeRef({
    id: chatId,
    instanceId,
    type: "chat",
    name: "Fix the build",
    hostId: ADDRESS.hostId,
  });
  return owner === null ? node : { ...node, ownerUserId: owner };
}

export function chatTile(
  instanceId: string,
  owner: string | null,
): EpicCanvasTileRef {
  return chatTileOf(instanceId, owner, ADDRESS.chatId);
}

export function chatInstances(state: EpicCanvasStore): string[] {
  return Object.values(state.canvasByTabId)
    .flatMap((canvas) => Object.values(canvas?.tilesByInstanceId ?? {}))
    .flatMap((tile) => (tile?.type === "chat" ? [tile.instanceId] : []))
    .sort();
}

export function openChatInstances(): string[] {
  return chatInstances(useEpicCanvasStore.getState());
}

/** Files an entry at `address` as an open by reference does; nothing is placed. */
export function fileAt(address: ChatOpenAddress): string {
  const install = installChatOpenExpectation(
    address,
    EXPECTED,
    EXPECTED.publicId,
  );
  if (install.kind !== "filed" && install.kind !== "joined") {
    throw new Error(`the expectation was not filed: ${install.kind}`);
  }
  placeChatOpenTile(install, () => ({ placement: TILE_NOT_PLACED }));
  return install.token;
}

export function tokenAt(address: ChatOpenAddress): string {
  const entry = readChatOpenExpectation(address);
  if (entry === null) throw new Error("no expectation is held");
  return entry.token;
}

/** Files B's entry, pending or checked, and returns its token. */
export function fileB(checked: boolean): string {
  const token = fileAt(ADDRESS);
  if (checked) markChatOpenExpectationChecked(ADDRESS, token);
  return token;
}

export function paneOf(tabId: string, instanceId: string): string {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  const pane =
    canvas === undefined
      ? undefined
      : collectPanes(canvas.root).find((candidate) =>
          candidate.tabInstanceIds.includes(instanceId),
        );
  if (pane === undefined) throw new Error(`no open tile ${instanceId}`);
  return pane.id;
}

/** The whole desktop projection of the store as it stands, as the desktop would echo it. */
export function echoSnapshot(): DesktopPerWindowSnapshot {
  const state = useEpicCanvasStore.getState();
  const epicTabs = projectTabsForDesktop(state);
  const canvasByTabId = projectCanvasByTabIdForDesktop(state);
  if (epicTabs === undefined || canvasByTabId === undefined) {
    throw new Error("expected a whole desktop projection");
  }
  return {
    epicTabs,
    activeTabId: state.activeTabId,
    canvasByTabId,
    landingDrafts: [],
    activeLandingDraftId: null,
  };
}

/**
 * The real debounced desktop bridge over a fake desktop that keeps what it was
 * sent. Applying a patch and acknowledging its durability are separate, as
 * are changing main's snapshot and delivering a snapshot to the renderer.
 */
export function desktopWith(snapshot: DesktopPerWindowSnapshot) {
  let saved = snapshot;
  let holdNext: {
    readonly started: () => void;
    readonly until: Promise<void>;
  } | null = null;
  const update = vi.fn(async (patch: DesktopPerWindowStatePatch) => {
    const hold = holdNext;
    holdNext = null;
    // As the desktop's own record merge does: an explicit null deletes the key.
    const canvasByTabId = { ...saved.canvasByTabId };
    for (const [tabId, canvas] of Object.entries(patch.canvasByTabId ?? {})) {
      if (canvas === null) delete canvasByTabId[tabId];
      else canvasByTabId[tabId] = canvas;
    }
    saved = { ...saved, ...patch, canvasByTabId };
    const { revision } = saved;
    if (hold !== null) {
      hold.started();
      await hold.until;
    }
    return { revision };
  });
  const bridge = createDesktopPerWindowProjectionBridge({ update });
  setEpicCanvasDesktopProjectionBridge(bridge);
  return {
    bridge,
    update,
    holdNextWrite: () => {
      const started = Promise.withResolvers<void>();
      const done = Promise.withResolvers<void>();
      holdNext = { started: () => started.resolve(), until: done.promise };
      return { started: started.promise, release: () => done.resolve() };
    },
    setMainSnapshot: (next: DesktopPerWindowSnapshot) => {
      saved = next;
    },
    deliver: applyEpicCanvasDesktopProjection,
    saved: () => saved,
    savedInstances: (tabId: string) =>
      Object.keys(
        parseEpicCanvasState(saved.canvasByTabId[tabId])?.tilesByInstanceId ??
          {},
      ),
  };
}
