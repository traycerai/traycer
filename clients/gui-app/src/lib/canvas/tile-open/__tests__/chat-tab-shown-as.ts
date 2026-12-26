import { renderHook } from "@testing-library/react";
import { expect } from "vitest";
import {
  readChatTileSurfaceOwner,
  useChatTileCopySurface,
} from "@/lib/chats/chat-tile-surface-owner";
import {
  chatTabStanding,
  type ChatTabIdentity,
  type ChatTabStanding,
} from "@/lib/chats/known-chat-tile-owner";
import { useAuthStore } from "@/stores/auth/auth-store";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";

/**
 * Mounts what a chat tab shows when it shows `ownerUserId`'s chat, whatever
 * the tab itself names, for a signed-in viewer. The caller unmounts and signs
 * the viewer out.
 */
export function showChatTabAs(
  epicId: string,
  tile: EpicCanvasTileRef,
  ownerUserId: string,
): { readonly unmount: () => void } {
  if (tile.type !== "chat") throw new Error("only a chat tab shows a chat");
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "viewer", userName: "Viewer", email: "viewer@example.com" },
      { userId: "viewer", username: "Viewer" },
      [],
    );
  const ref = makePublishedChatTileRef({
    taskId: epicId,
    chatId: tile.id,
    ownerUserId,
    ownerHostId: tile.hostId,
    name: tile.name,
    hostId: tile.hostId,
  });
  const shown = renderHook(() =>
    useChatTileCopySurface({
      epicId,
      chatId: tile.id,
      hostId: tile.hostId,
      instanceId: tile.instanceId,
      ownerTag: tile.ownerUserId,
      enabled: true,
      hidden: false,
      ref,
    }),
  );
  expect(readChatTileSurfaceOwner(tabIdentity(epicId, tile))).toBe(ownerUserId);
  return shown;
}

/** Fails where the tab is anything but `standing` to `ownerUserId`. */
export function expectChatTabStanding(
  epicId: string,
  tile: EpicCanvasTileRef,
  ownerUserId: string,
  standing: ChatTabStanding,
): void {
  expect(chatTabStanding(tabIdentity(epicId, tile), ownerUserId)).toBe(
    standing,
  );
}

function tabIdentity(epicId: string, tile: EpicCanvasTileRef): ChatTabIdentity {
  if (tile.type !== "chat") throw new Error("only a chat tab has an owner");
  return {
    epicId,
    chatId: tile.id,
    hostId: tile.hostId,
    instanceId: tile.instanceId,
    ownerUserId: tile.ownerUserId,
  };
}
