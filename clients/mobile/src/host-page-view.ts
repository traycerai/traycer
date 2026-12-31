/**
 * "Open on this phone": the shell half. The native view and its in-app proxy
 * live in the app projects (`android/.../HostPageViewPlugin.java` and
 * `HostPageActivity.java`, `ios/App/App/HostPageViewPlugin.swift`); this file
 * carries each proxied connection between that proxy and the tunnel the app
 * opens to the host.
 *
 * Credit both ways. A slice from the page is acknowledged to native once the
 * tunnel took it, or when the tunnel drains after refusing more, so the proxy
 * stops reading the page's socket while the host is behind. A slice from the
 * host is acknowledged to the tunnel once native has written it to the page's
 * socket, which is the drain acknowledgement the tunnel's window counts.
 */
import { registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import {
  decodeBase64,
  encodeBase64,
} from "@traycer-clients/shared/cloud-chat/bytes";
import type {
  HostPageCloseReason,
  HostPageConnector,
  HostPageViewBridge,
  HostPageViewHandle,
} from "@traycer-clients/shared/platform/host-page-view";
import type {
  HostTunnel,
  HostTunnelHandlers,
} from "@traycer/protocol/host-transport/remote/tunnel-client";

interface ConnectionRef {
  /** Unique across views for the life of the app. */
  readonly connectionId: number;
}

/** The native plugin's surface. Tests fake this boundary. */
export interface HostPageViewPluginSlice {
  capabilities(): Promise<{
    readonly supported: boolean;
    readonly localhostSubdomains: boolean;
  }>;
  /**
   * Resolves when the view closes. One view at a time: native closes the open
   * view, then starts this one; an open still waiting when another arrives or
   * `close` is called rejects.
   */
  open(options: { readonly url: string }): Promise<{
    readonly viewId: string;
    readonly reason: string;
    /** New shells refine "failed" without changing what an older bundle sees. */
    readonly firstLoadFailed?: boolean;
    /** Older Android can return "closed" even when Back or the watchdog won. */
    readonly closedByRequest?: boolean;
  }>;
  /** The host accepted: answer a CONNECT and start reading the page's socket. */
  accept(options: ConnectionRef): Promise<void>;
  /**
   * The host refused or the tunnel failed: the page's connection closes with
   * no response, which the page sees as a network error, as a refused
   * connection is in any browser.
   */
  refuse(options: ConnectionRef): Promise<void>;
  /** Resolves once the bytes are written to the page's socket. */
  write(options: ConnectionRef & { readonly data: string }): Promise<void>;
  /** The page's side may send `slices` more. */
  consumed(options: ConnectionRef & { readonly slices: number }): Promise<void>;
  /** The host half-closed. */
  end(options: ConnectionRef): Promise<void>;
  close(options: { readonly viewId: string } | undefined): Promise<void>;
  /**
   * A view started, loading `url`; views open in the order `open` was called.
   * `url` differs from the one opened when the platform moved the page's host
   * (iOS opens an IP-literal loopback or unspecified page at `localhost`,
   * Android an unspecified one).
   */
  addListener(
    eventName: "viewOpened",
    listener: (event: {
      readonly viewId: string;
      readonly url: string;
    }) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: "connection",
    listener: (
      event: ConnectionRef & {
        readonly viewId: string;
        readonly host: string;
        readonly port: number;
      },
    ) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: "data",
    listener: (event: ConnectionRef & { readonly data: string }) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: "end",
    listener: (event: ConnectionRef) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: "connectionClosed",
    listener: (event: ConnectionRef & { readonly orderly: boolean }) => void,
  ): Promise<PluginListenerHandle>;
}

export const HostPageView =
  registerPlugin<HostPageViewPluginSlice>("HostPageView");

function isCloseReason(reason: string): reason is HostPageCloseReason {
  return (
    reason === "dismissed" ||
    reason === "background" ||
    reason === "closed" ||
    reason === "failed" ||
    reason === "ended"
  );
}

/** One proxied connection, from the native `connection` event to `connectionClosed`. */
class ProxiedConnection {
  private tunnel: HostTunnel | null = null;
  private socketClose: "orderly" | "aborted" | null = null;
  private tunnelSettled = false;
  /** Page slices the tunnel refused to take more of; acknowledged on drain. */
  private heldSlices = 0;
  /** Host slices written to the page before the tunnel object arrived. */
  private owedAcks = 0;
  /** Page bytes, and its end, that arrived before the tunnel object did. */
  private readonly early: Array<Uint8Array | "end"> = [];

  constructor(
    private readonly plugin: HostPageViewPluginSlice,
    private readonly ref: ConnectionRef,
    private readonly view: ViewEntry,
  ) {}

  handlers(): HostTunnelHandlers {
    return {
      onOpen: () => {
        if (this.socketClose === null) void this.plugin.accept(this.ref);
      },
      onData: (bytes) => {
        if (this.socketClose !== null) return;
        this.plugin.write({ ...this.ref, data: encodeBase64(bytes) }).then(
          () => this.ackHost(),
          () => this.closedByPage(false),
        );
      },
      onEnd: () => {
        if (this.socketClose === null) void this.plugin.end(this.ref);
      },
      onDrain: () => {
        const slices = this.heldSlices;
        this.heldSlices = 0;
        if (slices > 0 && this.socketClose === null) {
          void this.plugin.consumed({ ...this.ref, slices });
        }
      },
      onFinished: () => this.settleTunnel(),
      onReset: () => {
        // Before or after the open ack: the host dials after acking.
        void this.refuse();
      },
    };
  }

  attach(tunnel: HostTunnel): void {
    if (this.tunnelSettled) return;
    if (this.socketClose === "aborted") {
      this.settleTunnel();
      tunnel.reset();
      return;
    }
    this.tunnel = tunnel;
    if (this.owedAcks > 0) tunnel.ackConsumed(this.owedAcks);
    this.owedAcks = 0;
    for (const item of this.early.splice(0)) {
      if (item === "end") this.pageEnded();
      else this.fromPage(item);
    }
  }

  async refuse(): Promise<void> {
    this.settleTunnel();
    // A reset racing the Android broadcast can fail the first navigation.
    // Let a dispatched close end its own sockets. If dispatch failed, the
    // original socket can still be live after another view has opened. Its
    // ID is unique across views, and closedByPage runs on view teardown.
    const close = this.view.hostClose;
    if (close !== null && (await close)) return;
    if (this.socketClose !== null) return;
    try {
      await this.plugin.refuse(this.ref);
    } catch {
      // The tunnel is already gone. There is no other socket operation to
      // fall back to if native is unavailable during teardown.
    }
  }

  fromPage(bytes: Uint8Array): void {
    if (this.tunnelSettled || this.socketClose === "aborted") return;
    const tunnel = this.tunnel;
    if (tunnel === null) {
      this.early.push(bytes);
      return;
    }
    const writable = tunnel.write(bytes);
    if (this.socketClose !== null) return;
    if (writable) void this.plugin.consumed({ ...this.ref, slices: 1 });
    else this.heldSlices += 1;
  }

  pageEnded(): void {
    if (this.tunnelSettled || this.socketClose === "aborted") return;
    if (this.tunnel === null) this.early.push("end");
    else this.tunnel.end();
  }

  /** A socket that finished cleanly can still have tunnel DATA or END queued. */
  closedByPage(orderly: boolean): void {
    if (this.socketClose !== null) return;
    this.socketClose = orderly ? "orderly" : "aborted";
    if (orderly) return;
    this.early.length = 0;
    const tunnel = this.tunnel;
    if (tunnel !== null) {
      this.settleTunnel();
      tunnel.reset();
    }
  }

  private settleTunnel(): void {
    this.tunnelSettled = true;
    this.tunnel = null;
    this.early.length = 0;
  }

  private ackHost(): void {
    if (this.tunnelSettled) return;
    if (this.tunnel === null) this.owedAcks += 1;
    else this.tunnel.ackConsumed(1);
  }
}

interface ViewEntry {
  readonly url: string;
  readonly connect: HostPageConnector;
  readonly handle: HostPageViewHandle;
  readonly connectionIds: Set<number>;
  readonly isCurrent: () => boolean;
  /** null before any request, false after a failed dispatch. */
  hostClose: Promise<boolean> | false | null;
  /** Set when native starts this view. */
  viewId: string | null;
}

/**
 * For a view loaded on another host than the page's: connections to the loaded
 * origin go to the page's own host, and every other connection keeps the host
 * the page's code named (a `localhost:3000` call stays `localhost`).
 */
interface OriginAlias {
  readonly host: string;
  readonly port: number;
  readonly pageHost: string;
}

interface OpenedView {
  readonly entry: ViewEntry;
  readonly alias: OriginAlias | null;
}

interface LiveConnection {
  readonly entry: ViewEntry;
  readonly connection: ProxiedConnection;
}

/**
 * The page as WHATWG spells it, which is how the gate that admitted it read
 * it (`isOpenableLoopbackPage`): `[0:0:0:0:0:0:0:0]` is `[::]` and `0` is
 * `0.0.0.0`, the only spellings native moves to `localhost`. A URL that does
 * not parse goes as it came.
 */
function canonicalPageUrl(url: string): string {
  try {
    return new URL(url).href;
  } catch {
    return url;
  }
}

function originAlias(pageUrl: string, loadedUrl: string): OriginAlias | null {
  const page = new URL(pageUrl);
  const loaded = new URL(loadedUrl);
  if (page.hostname === loaded.hostname) return null;
  return {
    host: loaded.hostname,
    port: loaded.port === "" ? 80 : Number(loaded.port),
    pageHost: page.hostname,
  };
}

export function createHostPageViewBridge(
  plugin: HostPageViewPluginSlice,
): HostPageViewBridge {
  const connections = new Map<number, LiveConnection>();
  /** Opens whose view has not started yet, in call order. */
  const waiting: ViewEntry[] = [];
  const views = new Map<string, OpenedView>();
  /** The view native started last. */
  let latestViewId: string | null = null;
  /** Counts `close` calls, so an `open` still registering listeners can see one. */
  let closes = 0;
  let opens = 0;

  async function requestHostClose(viewId: string): Promise<boolean> {
    try {
      await plugin.close({ viewId });
      return true;
    } catch {
      return false;
    }
  }

  function closeConnection(id: number, orderly: boolean): void {
    const live = connections.get(id);
    if (live === undefined) return;
    const { entry, connection } = live;
    connections.delete(id);
    entry.connectionIds.delete(id);
    connection.closedByPage(orderly);
  }

  // Share each registration separately. When one fails, a later tap can
  // retry it without attaching a second copy of the other listeners.
  const listeners = [
    () =>
      plugin.addListener("viewOpened", (event) => {
        latestViewId = event.viewId;
        const entry = waiting.shift();
        if (entry !== undefined) {
          entry.viewId = event.viewId;
          views.set(event.viewId, {
            entry,
            alias: originAlias(entry.url, event.url),
          });
        }
      }),
    () =>
      plugin.addListener("connection", (event) => {
        const view = views.get(event.viewId);
        const ref = { connectionId: event.connectionId };
        if (view === undefined) {
          void plugin.refuse(ref);
          return;
        }
        const { entry, alias } = view;
        const host =
          alias !== null &&
          event.host === alias.host &&
          event.port === alias.port
            ? alias.pageHost
            : event.host;
        const connection = new ProxiedConnection(plugin, ref, entry);
        connections.set(event.connectionId, { entry, connection });
        entry.connectionIds.add(event.connectionId);
        entry
          .connect(
            { host, port: event.port },
            connection.handlers(),
            entry.handle,
          )
          .then(
            (tunnel) => connection.attach(tunnel),
            () => connection.refuse(),
          );
      }),
    () =>
      plugin.addListener("data", (event) => {
        connections
          .get(event.connectionId)
          ?.connection.fromPage(decodeBase64(event.data));
      }),
    () =>
      plugin.addListener("end", (event) => {
        connections.get(event.connectionId)?.connection.pageEnded();
      }),
    () =>
      plugin.addListener("connectionClosed", (event) => {
        closeConnection(event.connectionId, event.orderly === true);
      }),
  ].map((register) => {
    let pending: Promise<PluginListenerHandle> | null = null;
    return () => {
      pending ??= register().catch((error: unknown) => {
        pending = null;
        throw error;
      });
      return pending;
    };
  });

  return {
    support: async () => {
      const { supported, localhostSubdomains } = await plugin.capabilities();
      return supported ? { localhostSubdomains } : null;
    },
    close: () => {
      closes += 1;
      return plugin.close(undefined);
    },
    open: async (url: string, connect: HostPageConnector) => {
      const asOf = closes;
      const attempt = ++opens;
      const superseded = () => closes !== asOf || opens !== attempt;
      try {
        await Promise.all(listeners.map((listen) => listen()));
      } catch (error) {
        if (superseded()) return "ended";
        throw error;
      }
      if (closes !== asOf) return "closed";
      const pageUrl = canonicalPageUrl(url);
      const entry: ViewEntry = {
        url: pageUrl,
        connect,
        isCurrent: () =>
          !superseded() &&
          entry.viewId !== null &&
          entry.viewId === latestViewId &&
          views.get(entry.viewId)?.entry === entry &&
          waiting.length === 0,
        handle: {
          // Legacy shells also close any open waiting.
          close: () => {
            if (entry.viewId === null || !entry.isCurrent()) return false;
            if (entry.hostClose === null || entry.hostClose === false) {
              entry.hostClose = requestHostClose(entry.viewId);
              // Existing sockets keep waiting on this dispatch. Only a new
              // refusal can request another close after a failed dispatch.
              void entry.hostClose.then((sent) => {
                if (!sent) entry.hostClose = false;
              });
            }
            return true;
          },
        },
        connectionIds: new Set(),
        hostClose: null,
        viewId: null,
      };
      waiting.push(entry);
      try {
        const result = await plugin.open({ url: pageUrl });
        const { reason } = result;
        // Sign-out or a replacement can win while native is closing the view.
        if (reason === "closed" && entry.hostClose !== null) {
          if (
            result.closedByRequest !== true ||
            result.viewId !== entry.viewId
          ) {
            return "ended";
          }
          return (await entry.hostClose) && entry.isCurrent()
            ? "host-closed"
            : "ended";
        }
        if (reason === "failed" && superseded()) return "ended";
        if (
          reason === "failed" &&
          result.firstLoadFailed === true &&
          result.viewId === entry.viewId
        ) {
          return "first-load-failed";
        }
        return isCloseReason(reason) ? reason : "ended";
      } catch (error) {
        if (superseded()) return "ended";
        throw error;
      } finally {
        if (entry.viewId !== null) views.delete(entry.viewId);
        const index = waiting.indexOf(entry);
        if (index >= 0) waiting.splice(index, 1);
        for (const id of entry.connectionIds) closeConnection(id, false);
      }
    },
  };
}
