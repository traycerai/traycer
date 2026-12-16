import { expect, it, vi } from "vitest";
import {
  readChatTileSurfaceMounted,
  subscribeChatTileSurface,
} from "../chat-tile-surface-owner";
import { mountLiveSurface, readyHost } from "./mounted-surface-fixtures";

it("notifies when a tile surface mounts and when its last surface releases", () => {
  readyHost("host-a");
  const listener = vi.fn();
  const unsubscribe = subscribeChatTileSurface(listener);
  const surface = mountLiveSurface({
    epicId: "surface-owner-notification-test",
    chatId: "chat",
    hostId: "host-a",
    instanceId: "tile",
    ownerTag: undefined,
    shownOwnerUserId: "owner-a",
    viewerUserId: "viewer-a",
  });

  expect(listener).toHaveBeenCalled();
  expect(readChatTileSurfaceMounted("tile")).toBe(true);

  listener.mockClear();
  surface.unmount();

  expect(listener).toHaveBeenCalled();
  expect(readChatTileSurfaceMounted("tile")).toBe(false);
  unsubscribe();
});
