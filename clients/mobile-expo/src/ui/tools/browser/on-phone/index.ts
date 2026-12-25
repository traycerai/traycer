import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { LOOPBACK_SESSION_TUNNEL_OPEN_METHOD } from "@traycer/protocol/host/tunnel-stream";
import { useCallback, useSyncExternalStore } from "react";
import { HostPageConnection } from "@/lib/browser-view/open-on-phone/host-page-connector";
import { isOpenableLoopbackPage } from "@/lib/browser-view/open-on-phone/loopback-page";
import type { ComputerClient } from "../../../../client";
import type { Remote } from "../../../../live/directory/rpc";
import { openTask } from "../../../../live/directory/task";
import { useReadable } from "../../../../live/directory/use-readable";
import { toast } from "../../../parts";
import { createHostPageViewBridge } from "./bridge";
import { hostPageView } from "./native";

type StreamClient = IHostStreamClient<HostStreamRpcRegistry>;

const bridge =
  hostPageView === null ? null : createHostPageViewBridge(hostPageView);

async function openPage(client: StreamClient, url: string): Promise<void> {
  if (bridge === null) return;
  const connection = new HostPageConnection({
    openStream: (request) =>
      client.subscribe(LOOPBACK_SESSION_TUNNEL_OPEN_METHOD, request),
  });
  try {
    const reason = await bridge.open(url, connection.connect);
    if (
      reason === "failed" ||
      (reason === "closed" && connection.refusedByHost)
    )
      throw new Error("The page could not be opened");
  } catch {
    toast({ tone: "error", message: "Couldn't open the page on this phone." });
  } finally {
    void connection.release();
  }
}

/**
 * Opens a page a computer serves on its own localhost in this phone's web
 * view. Null where it cannot work: before iOS 18, in a task the person may
 * only read, and on a computer without the tunnel.
 */
export function useOpenOnPhone(
  /** The computer in use, which holds the task. */
  computer: ComputerClient,
  taskId: string,
  /** The computer that serves the page. */
  remote: Remote | null,
): ((url: string) => void) | null {
  const { role } = useReadable(openTask(computer, taskId));
  const client = remote?.streamClient ?? null;
  const support = useSyncExternalStore(
    useCallback(
      (listener: () => void) =>
        client?.subscribeMethodSupport(listener) ?? (() => undefined),
      [client],
    ),
    () => client?.getMethodSupport(LOOPBACK_SESSION_TUNNEL_OPEN_METHOD) ?? null,
  );
  if (
    bridge === null ||
    client === null ||
    support !== "supported" ||
    role === null
  )
    return null;
  return (url) => void openPage(client, url);
}

export function opensOnPhone(url: string): boolean {
  return isOpenableLoopbackPage(url, { localhostSubdomains: false });
}
