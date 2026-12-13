import { BrowserSessionsStreamClient } from "@traycer-clients/shared/host-transport/browser-sessions-stream-client";
import { BrowserScreencastStreamClient } from "@traycer-clients/shared/host-transport/browser-screencast-stream-client";
import { encodeBase64 } from "@traycer-clients/shared/cloud-chat/bytes";
import type {
  BrowserSessionInfo,
  BrowserSessionStatus,
} from "@traycer/protocol/host/browser/contracts";
import {
  hasHostStreams,
  read,
  snapshot,
  unsupported,
  type ReadContext,
} from "./read";

export interface BrowserTab {
  hostId: string;
  sessionId: string;
  tabId: string;
  title: string;
  url: string;
  status: BrowserSessionStatus | null;
  isolated: boolean;
  driven: boolean;
}

export async function browsers(ctx: ReadContext): Promise<BrowserTab[]> {
  const { remote, epicId } = ctx;
  const client = remote.streamClient;
  if (!hasHostStreams(client)) throw new Error("Unavailable");
  const catalog = await read(ctx, "browser.catalog.read", { epicId }).catch(
    (error: unknown) => {
      if (unsupported(error)) return null;
      throw error;
    },
  );
  if (catalog?.kind === "inaccessible" || catalog?.kind === "unavailable")
    throw new Error("Unavailable");
  const sessions = await snapshot<BrowserSessionInfo[]>(
    remote.signal,
    (accept, fail) =>
      new BrowserSessionsStreamClient({
        wsStreamClient: client,
        scope: { kind: "epic", epicId },
        callbacks: {
          onConnectionStatus(status) {
            if (status === "closed") fail();
          },
          onServerFrame(frame) {
            if (frame.kind === "snapshot") accept(frame.sessions);
          },
        },
      }),
  );
  const result: BrowserTab[] = [];
  for (const session of sessions) {
    if (
      session.hostId !== remote.hostId ||
      session.scope.kind !== "epic" ||
      session.scope.epicId !== epicId
    )
      continue;
    for (const tab of session.tabs) {
      result.push({
        hostId: session.hostId,
        sessionId: session.sessionId,
        tabId: tab.tabId,
        title: tab.title?.trim() || tab.url || "New tab",
        url: tab.url,
        status: tab.status,
        isolated: session.profile === "isolated",
        driven: tab.drivenBy.length > 0,
      });
    }
  }
  if (catalog?.kind === "available") {
    for (const record of catalog.snapshot.records) {
      if (record.epicId !== epicId || record.hostId === remote.hostId) continue;
      for (const tab of record.tabs)
        result.push({
          hostId: record.hostId,
          sessionId: record.sessionId,
          tabId: tab.tabId,
          title: tab.title?.trim() || tab.url || "New tab",
          url: tab.url,
          status: null,
          isolated: false,
          driven: false,
        });
    }
  }
  return result;
}

export async function browserImage(ctx: ReadContext, tab: BrowserTab) {
  const { remote, epicId } = ctx;
  const client = remote.streamClient;
  if (
    !hasHostStreams(client) ||
    tab.hostId !== remote.hostId ||
    tab.status !== "ready"
  )
    throw new Error("Unavailable");
  const bytes = await snapshot<Uint8Array>(
    remote.signal,
    (accept, fail) =>
      new BrowserScreencastStreamClient({
        wsStreamClient: client,
        scope: { kind: "epic", epicId },
        sessionId: tab.sessionId,
        tabId: tab.tabId,
        maxWidth: 1280,
        maxHeight: 1600,
        quality: 80,
        format: "jpeg",
        role: "viewer",
        handoffToken: null,
        callbacks: {
          onConnectionStatus(status) {
            if (status === "closed") fail();
          },
          onServerFrame(frame, data) {
            if (frame.kind === "frame" && data) accept(data);
            if (frame.kind === "failed" || frame.kind === "complete") fail();
          },
        },
      }),
  );
  return "data:image/jpeg;base64," + encodeBase64(bytes);
}
