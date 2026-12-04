import type {
  HostPageConnectionTarget,
  HostPageConnector,
  HostPageViewHandle,
} from "@traycer-clients/shared/platform/host-page-view";
import {
  LOOPBACK_GRANT_GONE_CODE,
  LOOPBACK_NO_EDIT_ACCESS_CODE,
  type LoopbackGrantCreateResponse,
  type LoopbackTunnelOpenRequest,
} from "@traycer/protocol/host/loopback-tunnel";
import type { IStreamSession } from "@traycer/protocol/host-transport/stream-session";
import {
  openHostTunnel,
  type HostTunnel,
  type HostTunnelHandlers,
  type HostTunnelResetReason,
} from "@traycer/protocol/host-transport/remote/tunnel-client";
import { loopbackAddressOf } from "./loopback-page";

const DISMISSED_VIEW_DRAIN_DEADLINE_MS = 10_000;

export interface HostPageConnectorDeps {
  readonly epicId: string;
  /** `loopbackGrant.create` on the host the page is on. */
  readonly createGrant: () => Promise<LoopbackGrantCreateResponse>;
  /** `loopbackGrant.release`; its failure is not the caller's concern. */
  readonly releaseGrant: (grantId: string) => Promise<unknown>;
  /** Opens `loopbackTunnel.open` on the same session the grant was created on. */
  readonly openStream: (request: LoopbackTunnelOpenRequest) => IStreamSession;
}

/**
 * One opened view's host side: its grant, and a tunnel per proxied
 * connection.
 *
 * The grant is created on the first connection, not before the view opens, so
 * a page that is dismissed at once costs one create at most. It lives only as
 * long as the session that created it: a reconnect ends it (the tunnel resets
 * with `link-dropped`) and so does a release or revocation
 * ({@link LOOPBACK_GRANT_GONE_CODE}), and the next connection creates
 * another. A failed edit check ({@link LOOPBACK_NO_EDIT_ACCESS_CODE}), or a
 * create the host forbids, closes this view, and never a later one. Every
 * other refusal fails that one connection, which the page sees as a network
 * error.
 */
export class HostPageConnection {
  private grant: Promise<string> | null = null;
  private released = false;
  private refused = false;
  private readonly activeTunnels = new Set<() => void>();
  private finishDraining: (() => void) | null = null;

  /**
   * Whether the host's verdict (a forbidden grant, edit access gone) asked
   * for this view to close. It ended the view only if the view then closed
   * as `"closed"`; another cause may have won.
   */
  get refusedByHost(): boolean {
    return this.refused;
  }

  constructor(private readonly deps: HostPageConnectorDeps) {}

  readonly connect: HostPageConnector = async (target, handlers, view) => {
    const address = loopbackAddressOf(target.host);
    if (address === null) {
      throw new Error("Only a loopback address can be reached");
    }
    const grant = this.currentGrant(view);
    const grantId = await grant;
    if (this.released) throw new Error("The page has closed");
    return this.openTunnel({
      target,
      address,
      grantId,
      grant,
      handlers,
      view,
    });
  };

  /** Releases the grant after the closed view's remaining tunnels drain. */
  async release(): Promise<void> {
    if (this.released) return;
    this.released = true;
    const grant = this.grant;
    this.grant = null;
    // Releasing the grant closes its streams. Only a closed view puts a
    // deadline on the remaining drains.
    if (this.activeTunnels.size > 0) await this.drainTunnels();
    if (grant === null) return;
    let grantId: string;
    try {
      grantId = await grant;
    } catch {
      return;
    }
    try {
      await this.deps.releaseGrant(grantId);
    } catch {
      // The host drops it with the session anyway.
    }
  }

  private drainTunnels(): Promise<void> {
    return new Promise<void>((resolve) => {
      const deadline = window.setTimeout(() => {
        for (const abort of this.activeTunnels) abort();
      }, DISMISSED_VIEW_DRAIN_DEADLINE_MS);
      this.finishDraining = () => {
        window.clearTimeout(deadline);
        this.finishDraining = null;
        resolve();
      };
    });
  }

  private currentGrant(view: HostPageViewHandle): Promise<string> {
    if (this.released) return Promise.reject(new Error("The page has closed"));
    if (this.grant !== null) return this.grant;
    const grant = this.deps.createGrant().then((response) => {
      if (response.ok) return response.grantId;
      if (response.reason === "forbidden") this.closeView(view);
      throw new Error(`The host issued no grant: ${response.reason}`);
    });
    this.grant = grant;
    // A failed create is not cached: the next connection asks again.
    grant.catch(() => {
      if (this.grant === grant) this.grant = null;
    });
    return grant;
  }

  private openTunnel(request: {
    readonly target: HostPageConnectionTarget;
    readonly address: LoopbackTunnelOpenRequest["address"];
    readonly grantId: string;
    readonly grant: Promise<string>;
    readonly handlers: HostTunnelHandlers;
    readonly view: HostPageViewHandle;
  }): HostTunnel {
    const { target, address, grantId, grant, handlers, view } = request;
    const stream = this.deps.openStream({
      epicId: this.deps.epicId,
      grantId,
      port: target.port,
      address,
    });
    const unregister = (): boolean => {
      const removed = this.activeTunnels.delete(abort);
      if (this.activeTunnels.size === 0) this.finishDraining?.();
      return removed;
    };
    let tunnel: HostTunnel;
    const abort = (): void => {
      if (unregister()) tunnel.reset();
    };
    this.activeTunnels.add(abort);
    try {
      tunnel = openHostTunnel(stream, {
        ...handlers,
        onFinished: () => {
          unregister();
          handlers.onFinished();
        },
        onReset: (reason) => {
          unregister();
          this.onReset(reason, grant, view);
          handlers.onReset(reason);
        },
      });
    } catch (error) {
      unregister();
      throw error;
    }
    return { ...tunnel, reset: abort };
  }

  private onReset(
    reason: HostTunnelResetReason,
    grant: Promise<string>,
    view: HostPageViewHandle,
  ): void {
    const code = reason.kind === "fatal" ? reason.details.code : null;
    const grantEnded =
      reason.kind === "link-dropped" ||
      code === LOOPBACK_GRANT_GONE_CODE ||
      code === LOOPBACK_NO_EDIT_ACCESS_CODE;
    if (grantEnded && this.grant === grant) this.grant = null;
    if (code === LOOPBACK_NO_EDIT_ACCESS_CODE) this.closeView(view);
  }

  /** A verdict that arrives after the view closed concerns no view. */
  private closeView(view: HostPageViewHandle): void {
    if (this.released) return;
    if (view.close()) this.refused = true;
  }
}
