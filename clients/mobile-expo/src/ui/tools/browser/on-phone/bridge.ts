import { toByteArray } from "react-native-quick-base64";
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
import type { HostPageViewModule } from "./native";

/**
 * Carries each connection of an opened page between the in-app proxy and the
 * tunnel to the page's computer, as `clients/mobile/src/host-page-view.ts`
 * does over Capacitor.
 *
 * Credit goes both ways. A slice from the page is acknowledged to native once
 * the tunnel took it, or when the tunnel drains after refusing more. A slice
 * from the host is acknowledged to the tunnel once native has written it to
 * the page's socket.
 */
class ProxiedConnection {
  private tunnel: HostTunnel | null = null;
  private socketClose: "orderly" | "aborted" | null = null;
  private tunnelSettled = false;
  /** Page slices the tunnel refused to take more of; acknowledged on drain. */
  private heldSlices = 0;
  /** Host slices written to the page before the tunnel object arrived. */
  private owedAcks = 0;
  /** Page bytes, and its end, that arrived before the tunnel object did. */
  private readonly early: (Uint8Array | "end")[] = [];

  constructor(
    private readonly native: HostPageViewModule,
    private readonly id: number,
  ) {}

  handlers(): HostTunnelHandlers {
    return {
      onOpen: () => {
        if (this.socketClose === null) void this.native.accept(this.id);
      },
      onData: (bytes) => {
        if (this.socketClose !== null) return;
        this.native.write(this.id, bytes).then(
          (written) => (written ? this.ackHost() : this.closedByPage(false)),
          () => this.closedByPage(false),
        );
      },
      onEnd: () => {
        if (this.socketClose === null) void this.native.end(this.id);
      },
      onDrain: () => {
        const slices = this.heldSlices;
        this.heldSlices = 0;
        if (slices > 0 && this.socketClose === null)
          void this.native.consumed(this.id, slices);
      },
      onFinished: () => this.settleTunnel(),
      // Before or after the open ack: the host dials after acking.
      onReset: () => this.refuse(),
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

  refuse(): void {
    this.settleTunnel();
    if (this.socketClose === null) void this.native.refuse(this.id);
  }

  fromPage(bytes: Uint8Array): void {
    if (this.tunnelSettled || this.socketClose === "aborted") return;
    if (this.tunnel === null) {
      this.early.push(bytes);
      return;
    }
    const writable = this.tunnel.write(bytes);
    if (this.socketClose !== null) return;
    if (writable) void this.native.consumed(this.id, 1);
    else this.heldSlices += 1;
  }

  pageEnded(): void {
    if (this.tunnelSettled || this.socketClose === "aborted") return;
    if (this.tunnel === null) this.early.push("end");
    else this.tunnel.end();
  }

  /** A socket that finished cleanly can still have bytes queued in the tunnel. */
  closedByPage(orderly: boolean): void {
    if (this.socketClose !== null) return;
    this.socketClose = orderly ? "orderly" : "aborted";
    if (orderly) return;
    this.early.length = 0;
    const { tunnel } = this;
    if (tunnel === null) return;
    this.settleTunnel();
    tunnel.reset();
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

interface View {
  readonly url: string;
  readonly connect: HostPageConnector;
  readonly handle: HostPageViewHandle;
  readonly connectionIds: Set<number>;
  /** Set when native starts this view. */
  id: string | null;
  /** Where the page loads, when native moved its host. */
  alias: { readonly host: string; readonly port: number } | null;
}

const REASONS: ReadonlySet<string> = new Set<HostPageCloseReason>([
  "dismissed",
  "background",
  "closed",
  "failed",
  "ended",
]);

function isCloseReason(reason: string): reason is HostPageCloseReason {
  return REASONS.has(reason);
}

function aliasOf(pageUrl: string, loadedUrl: string): View["alias"] {
  const loaded = new URL(loadedUrl);
  return new URL(pageUrl).hostname === loaded.hostname
    ? null
    : {
        host: loaded.hostname,
        port: loaded.port === "" ? 80 : Number(loaded.port),
      };
}

export function createHostPageViewBridge(
  native: HostPageViewModule,
): HostPageViewBridge {
  const connections = new Map<
    number,
    { readonly view: View; readonly connection: ProxiedConnection }
  >();
  /** Opens whose view has not started yet, in call order. */
  const waiting: View[] = [];
  const views = new Map<string, View>();
  /** The view native started last. */
  let latest: string | null = null;
  let closes = 0;
  let listening = false;

  function closeConnection(id: number, orderly: boolean): void {
    const live = connections.get(id);
    if (live === undefined) return;
    connections.delete(id);
    live.view.connectionIds.delete(id);
    live.connection.closedByPage(orderly);
  }

  function listen(): void {
    if (listening) return;
    listening = true;
    native.addListener("viewOpened", ({ viewId, url }) => {
      latest = viewId;
      const view = waiting.shift();
      if (view === undefined) return;
      view.id = viewId;
      view.alias = aliasOf(view.url, url);
      views.set(viewId, view);
    });
    native.addListener("connection", ({ viewId, connectionId, host, port }) => {
      const view = views.get(viewId);
      if (view === undefined) {
        void native.refuse(connectionId);
        return;
      }
      const moved = view.alias?.host === host && view.alias?.port === port;
      const connection = new ProxiedConnection(native, connectionId);
      connections.set(connectionId, { view, connection });
      view.connectionIds.add(connectionId);
      view
        .connect(
          { host: moved ? new URL(view.url).hostname : host, port },
          connection.handlers(),
          view.handle,
        )
        .then(
          (tunnel) => connection.attach(tunnel),
          () => connection.refuse(),
        );
    });
    native.addListener("data", ({ connectionId, data }) =>
      connections.get(connectionId)?.connection.fromPage(toByteArray(data)),
    );
    native.addListener("end", ({ connectionId }) =>
      connections.get(connectionId)?.connection.pageEnded(),
    );
    native.addListener("connectionClosed", ({ connectionId, orderly }) =>
      closeConnection(connectionId, orderly),
    );
  }

  return {
    // WebKit does not send a `*.localhost` name to the proxy.
    support: () => Promise.resolve({ localhostSubdomains: false }),
    close: () => {
      closes += 1;
      return native.close();
    },
    open: async (url, connect) => {
      const asOf = closes;
      listen();
      const view: View = {
        // As WHATWG spells it, which is how the page was admitted.
        url: new URL(url).href,
        connect,
        handle: {
          // Native closes whichever view is current, and any open waiting.
          close: () => {
            if (
              closes !== asOf ||
              view.id === null ||
              view.id !== latest ||
              !views.has(view.id) ||
              waiting.length > 0
            )
              return false;
            void native.close();
            return true;
          },
        },
        connectionIds: new Set(),
        id: null,
        alias: null,
      };
      waiting.push(view);
      try {
        const reason = await native.open(view.url);
        return isCloseReason(reason) ? reason : "ended";
      } finally {
        if (view.id !== null) views.delete(view.id);
        const index = waiting.indexOf(view);
        if (index >= 0) waiting.splice(index, 1);
        for (const id of view.connectionIds) closeConnection(id, false);
      }
    },
  };
}
