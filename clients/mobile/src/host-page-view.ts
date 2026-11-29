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
  open(options: {
    readonly url: string;
  }): Promise<{ readonly viewId: string; readonly reason: string }>;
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
  close(): Promise<void>;
  /**
   * A view started, loading `url`; views open in the order `open` was called.
   * `url` differs from the one opened when the platform moved the page's host
   * (iOS opens an IP-literal loopback page at `localhost`).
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
    eventName: "end" | "connectionClosed",
    listener: (event: ConnectionRef) => void,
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
  private closed = false;
  /** Page slices the tunnel refused to take more of; acknowledged on drain. */
  private heldSlices = 0;
  /** Host slices written to the page before the tunnel object arrived. */
  private owedAcks = 0;
  /** Page bytes, and its end, that arrived before the tunnel object did. */
  private readonly early: Array<Uint8Array | "end"> = [];

  constructor(
    private readonly plugin: HostPageViewPluginSlice,
    private readonly ref: ConnectionRef,
  ) {}

  handlers(): HostTunnelHandlers {
    return {
      onOpen: () => {
        void this.plugin.accept(this.ref);
      },
      onData: (bytes) => {
        this.plugin.write({ ...this.ref, data: encodeBase64(bytes) }).then(
          () => this.ackHost(),
          () => this.closedByPage(),
        );
      },
      onEnd: () => {
        void this.plugin.end(this.ref);
      },
      onDrain: () => {
        const slices = this.heldSlices;
        this.heldSlices = 0;
        if (slices > 0) void this.plugin.consumed({ ...this.ref, slices });
      },
      onFinished: () => {},
      onReset: () => {
        // Before or after the open ack: the host dials after acking.
        this.refuse();
      },
    };
  }

  attach(tunnel: HostTunnel): void {
    if (this.closed) {
      tunnel.reset();
      return;
    }
    this.tunnel = tunnel;
    if (this.owedAcks > 0) tunnel.ackConsumed(this.owedAcks);
    this.owedAcks = 0;
    for (const item of this.early.splice(0)) {
      if (item === "end") tunnel.end();
      else this.fromPage(item);
    }
  }

  refuse(): void {
    if (!this.closed) void this.plugin.refuse(this.ref);
  }

  fromPage(bytes: Uint8Array): void {
    const tunnel = this.tunnel;
    if (tunnel === null) {
      this.early.push(bytes);
      return;
    }
    if (tunnel.write(bytes)) {
      void this.plugin.consumed({ ...this.ref, slices: 1 });
    } else {
      this.heldSlices += 1;
    }
  }

  pageEnded(): void {
    if (this.tunnel === null) this.early.push("end");
    else this.tunnel.end();
  }

  /** The page's socket is gone; the tunnel goes with it. */
  closedByPage(): void {
    this.closed = true;
    this.tunnel?.reset();
  }

  private ackHost(): void {
    if (this.tunnel === null) this.owedAcks += 1;
    else this.tunnel.ackConsumed(1);
  }
}

interface ViewEntry {
  readonly url: string;
  readonly connect: HostPageConnector;
  readonly handle: HostPageViewHandle;
  readonly connectionIds: Set<number>;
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
  const connections = new Map<number, ProxiedConnection>();
  /** Opens whose view has not started yet, in call order. */
  const waiting: ViewEntry[] = [];
  const views = new Map<string, OpenedView>();
  /** The view native started last. */
  let latestViewId: string | null = null;
  /** Counts `close` calls, so an `open` still registering listeners can see one. */
  let closes = 0;
  let listening: Promise<unknown> | null = null;

  function listen(): Promise<unknown> {
    listening ??= Promise.all([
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
        const connection = new ProxiedConnection(plugin, ref);
        connections.set(event.connectionId, connection);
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
      plugin.addListener("data", (event) => {
        connections.get(event.connectionId)?.fromPage(decodeBase64(event.data));
      }),
      plugin.addListener("end", (event) => {
        connections.get(event.connectionId)?.pageEnded();
      }),
      plugin.addListener("connectionClosed", (event) => {
        connections.get(event.connectionId)?.closedByPage();
        connections.delete(event.connectionId);
      }),
    ]);
    return listening;
  }

  return {
    support: async () => {
      const { supported, localhostSubdomains } = await plugin.capabilities();
      return supported ? { localhostSubdomains } : null;
    },
    close: () => {
      closes += 1;
      return plugin.close();
    },
    open: async (url: string, connect: HostPageConnector) => {
      const asOf = closes;
      await listen();
      if (closes !== asOf) return "closed";
      const entry: ViewEntry = {
        url,
        connect,
        handle: {
          // Native closes whichever view is current, and any open waiting.
          close: () => {
            // A sign-out since this open began already closed it.
            if (
              closes !== asOf ||
              entry.viewId === null ||
              entry.viewId !== latestViewId ||
              !views.has(entry.viewId) ||
              waiting.length > 0
            ) {
              return false;
            }
            void plugin.close();
            return true;
          },
        },
        connectionIds: new Set(),
        viewId: null,
      };
      waiting.push(entry);
      try {
        const { viewId, reason } = await plugin.open({ url });
        views.delete(viewId);
        return isCloseReason(reason) ? reason : "ended";
      } finally {
        const index = waiting.indexOf(entry);
        if (index >= 0) waiting.splice(index, 1);
        for (const id of entry.connectionIds) {
          connections.get(id)?.closedByPage();
          connections.delete(id);
        }
      }
    },
  };
}
