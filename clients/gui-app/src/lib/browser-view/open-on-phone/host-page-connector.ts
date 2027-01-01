import type {
  HostPageConnectionTarget,
  HostPageConnector,
  HostPageViewHandle,
} from "@traycer-clients/shared/platform/host-page-view";
import {
  LOOPBACK_NOT_ADMITTED_CODE,
  LOOPBACK_TARGET_REFUSED_CODE,
  type LoopbackTunnelOpenForSessionRequest,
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

interface HostPageConnectorDeps {
  /** Opens `loopbackTunnel.openForSession` on the host the page is on. */
  readonly openStream: (
    request: LoopbackTunnelOpenForSessionRequest,
  ) => IStreamSession;
}

/**
 * One opened view's host side: a `loopbackTunnel.openForSession` stream per
 * proxied connection, naming only its port and address.
 *
 * Being connected to the computer as someone allowed to use it is the
 * permission: the host admits each stream on the session it rides, so there
 * is nothing to create first, hold, or release, and a reconnect needs
 * nothing (the next connection rides the new session). A refusal of the
 * session ({@link LOOPBACK_NOT_ADMITTED_CODE}) closes this view, and never a
 * later one. Every other refusal fails that one connection, which the page
 * sees as a network error.
 */
export class HostPageConnection {
  private released = false;
  private refused = false;
  private attempted = 0;
  private targetRefusals = 0;
  private receivedData = false;
  private firstTarget: HostPageConnectionTarget | null = null;
  private readonly activeTunnels = new Set<() => void>();
  private finishDraining: (() => void) | null = null;

  /**
   * Whether the host's verdict (this session may not use the computer) asked
   * for this view to close. It ended the view only if the view then closed
   * as `"host-closed"`; another cause may have won.
   */
  get refusedByHost(): boolean {
    return this.refused;
  }

  // Native can retry a connection. Only unanimous refusals of the opening
  // origin, without even a partial response, identify an unreachable port.
  refusedOpeningPort(url: string): number | null {
    if (
      this.firstTarget === null ||
      this.receivedData ||
      this.targetRefusals !== this.attempted
    )
      return null;
    const page = new URL(url);
    const port = page.port === "" ? 80 : Number(page.port);
    return this.firstTarget.host.toLowerCase() === page.hostname &&
      this.firstTarget.port === port
      ? port
      : null;
  }

  constructor(private readonly deps: HostPageConnectorDeps) {}

  /** A refusal is a rejection, never a throw, as the shell expects. */
  readonly connect: HostPageConnector = (target, handlers, view) =>
    Promise.resolve().then(() => {
      this.attempted += 1;
      this.firstTarget ??= target;
      const address = loopbackAddressOf(target.host);
      if (address === null) {
        throw new Error("Only a loopback address can be reached");
      }
      if (this.released) throw new Error("The page has closed");
      return this.openTunnel({ target, address, handlers, view });
    });

  /**
   * Ends the closed view's host side: its remaining tunnels, the orderly
   * closes still draining, get a deadline and are then reset, so none
   * outlives its view on the session.
   */
  async release(): Promise<void> {
    if (this.released) return;
    this.released = true;
    if (this.activeTunnels.size > 0) await this.drainTunnels();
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

  private openTunnel(request: {
    readonly target: HostPageConnectionTarget;
    readonly address: LoopbackTunnelOpenForSessionRequest["address"];
    readonly handlers: HostTunnelHandlers;
    readonly view: HostPageViewHandle;
  }): HostTunnel {
    const { target, address, handlers, view } = request;
    const stream = this.deps.openStream({ port: target.port, address });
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
        onData: (bytes) => {
          this.receivedData = true;
          handlers.onData(bytes);
        },
        onFinished: () => {
          unregister();
          handlers.onFinished();
        },
        onReset: (reason) => {
          if (
            reason.kind === "fatal" &&
            reason.details.code === LOOPBACK_TARGET_REFUSED_CODE &&
            target.host === this.firstTarget?.host &&
            target.port === this.firstTarget.port
          ) {
            this.targetRefusals += 1;
          }
          unregister();
          this.onReset(reason, view);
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
    view: HostPageViewHandle,
  ): void {
    if (
      reason.kind === "fatal" &&
      reason.details.code === LOOPBACK_NOT_ADMITTED_CODE
    ) {
      this.closeView(view);
    }
  }

  /** A verdict that arrives after the view closed concerns no view. */
  private closeView(view: HostPageViewHandle): void {
    if (this.released) return;
    if (view.close()) this.refused = true;
  }
}
