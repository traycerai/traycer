import type {
  HostTunnel,
  HostTunnelHandlers,
} from "@traycer/protocol/host-transport/remote/tunnel-client";

/**
 * "Open on this phone": a page a host serves on its own loopback, opened in a
 * web view of the phone's own at the page's exact origin. The shell owns the
 * view and the in-app proxy its loopback traffic goes through; the app owns
 * the host side, and hands the shell one tunnel per proxied connection.
 */

/** The loopback authority one proxied connection names, as the page wrote it (`[::1]` keeps its brackets). */
export interface HostPageConnectionTarget {
  readonly host: string;
  readonly port: number;
}

/** The view a connection belongs to. */
export interface HostPageViewHandle {
  /**
   * Asks the device to close this view if it is still the open one, and says
   * whether it asked; once another view replaced it, does nothing. The view's
   * `open` resolves `"host-closed"` only when native confirms this request ended it.
   */
  close(): boolean;
}

/**
 * Opens the host-side tunnel for one proxied connection of `view`. The shell
 * drives `handlers` from the web view's socket and the returned tunnel from
 * the host's frames; a rejection refuses the connection.
 */
export type HostPageConnector = (
  target: HostPageConnectionTarget,
  handlers: HostTunnelHandlers,
  view: HostPageViewHandle,
) => Promise<HostTunnel>;

/**
 * Why a view closed: the person dismissed it, the app went to the background,
 * the app closed it ({@link HostPageViewBridge.close}, or another page
 * replaced it), its first load could not reach the page, the view could not
 * start, or it ended on its own.
 */
export type HostPageCloseReason =
  | "dismissed"
  | "background"
  | "closed"
  | "host-closed"
  | "first-load-failed"
  | "failed"
  | "ended";

/** What this device's view can open. */
export interface HostPageViewSupport {
  /** Whether a page on a `*.localhost` name loads. */
  readonly localhostSubdomains: boolean;
}

export interface HostPageViewBridge {
  /** What this device can open, or `null` when its OS or web view can open none. */
  support(): Promise<HostPageViewSupport | null>;
  /**
   * Shows `url` full-screen. One view at a time: opening another closes the
   * open one first. Resolves when this view and its sockets close. Host
   * tunnels for orderly socket closes may still be draining.
   */
  open(url: string, connect: HostPageConnector): Promise<HostPageCloseReason>;
  /**
   * Closes the open view, if any, and any `open` still starting (sign-out):
   * one that has not reached the device resolves `"closed"` without showing.
   */
  close(): Promise<void>;
}
