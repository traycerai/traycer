import type { ReactNode } from "react";
import { renderHostedChatSurfaceBody } from "@/components/epic-canvas/surface-host/hosted-chat-surface-body";
import { StableTileSurfaceHost } from "@/components/epic-canvas/surface-host/stable-tile-surface-host";

/** The one layer that draws every open chat, and what it draws: one download. */
export function HostedChatSurfaces(): ReactNode {
  return (
    <StableTileSurfaceHost renderRecordBody={renderHostedChatSurfaceBody} />
  );
}
