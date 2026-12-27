import { randomUUID } from "node:crypto";
import { z } from "zod";
import { RunnerHostEvent } from "../../ipc-contracts/ipc-channels";
import type { RunnerIpcBridge } from "../ipc/runner-ipc-bridge";

// All assigned windows share a deadline. A posted message can go unanswered
// when the recipient was already unresponsive before the click.
const WINDOW_REPLY_MS = 5000;

const id = z.string().min(1);
const report = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("open"),
    streamId: id,
    hostId: id,
    userId: id,
  }),
  z.strictObject({ kind: z.literal("close"), streamId: id }),
  z.strictObject({ kind: z.literal("claim"), requestId: id }),
  z.strictObject({
    kind: z.literal("result"),
    requestId: id,
    sent: z.boolean(),
  }),
]);

interface Route {
  readonly windowId: string;
  readonly streamId: string;
  readonly hostId: string;
  readonly userId: string;
}

interface Pending {
  readonly route: Route;
  readonly expiresAt: number;
  claimed: boolean;
  readonly finish: (sent: boolean) => void;
}

/** Only main may assign an erase. A registration lives for one open
 * subscription, even when a reconnect reuses its client or task key. */
export class DirectLoginRemovals {
  private readonly routes = new Map<string, Route>();
  private readonly pending = new Map<string, Pending>();

  constructor(private readonly bridge: RunnerIpcBridge) {
    const prune = () => {
      for (const route of this.routes.values()) {
        if (bridge.windowRegistry.getRecordById(route.windowId) === null)
          this.drop(route);
      }
    };
    bridge.windowRegistry.on("change", prune);
    bridge.disposeFns.push(() => {
      bridge.windowRegistry.off("change", prune);
      this.cancelPending();
      this.routes.clear();
    });
  }

  handle(windowId: string, payload: unknown, userId: string | null): boolean {
    const message = report.parse(payload);
    if (message.kind === "open") {
      // Presence can precede verification and outlive an account change.
      // It never grants permission to send.
      if (this.routes.has(message.streamId)) return false;
      this.routes.set(message.streamId, { ...message, windowId });
      return true;
    }
    if (message.kind === "close") {
      const route = this.routes.get(message.streamId);
      if (route?.windowId === windowId) this.drop(route);
      return true;
    }
    const pending = this.pending.get(message.requestId);
    if (!pending || pending.route.windowId !== windowId) return false;
    if (pending.route.userId !== userId || Date.now() >= pending.expiresAt) {
      pending.finish(false);
      return false;
    }
    if (message.kind === "claim") {
      if (pending.claimed) return false;
      pending.claimed = true;
      return true;
    }
    pending.finish(pending.claimed && message.sent);
    return true;
  }

  private drop(route: Route): void {
    this.routes.delete(route.streamId);
    for (const request of this.pending.values()) {
      if (request.route === route) request.finish(false);
    }
  }

  closeWindow(windowId: string): void {
    for (const route of this.routes.values()) {
      if (route.windowId === windowId) this.drop(route);
    }
  }

  cancelPending(): void {
    for (const request of this.pending.values()) request.finish(false);
  }

  /** Snapshot before the dialog. A lost route cannot hand the action to a new connection. */
  forAccount(userId: string | null): readonly Route[] {
    return [...this.routes.values()].filter((route) => route.userId === userId);
  }

  async send(
    routes: readonly Route[],
    main: ReadonlyMap<string, boolean | null>,
  ): Promise<{ connected: number; sent: number }> {
    const results = new Map(main);
    const assignments = new Map<string, Route>();
    for (const route of routes) {
      if (!results.has(route.hostId)) results.set(route.hostId, null);
      if (results.get(route.hostId) !== null || assignments.has(route.hostId))
        continue;
      if (this.routes.get(route.streamId) === route)
        assignments.set(route.hostId, route);
    }
    if (assignments.size > 0) {
      const expiresAt = Date.now() + WINDOW_REPLY_MS;
      const outstanding = new Set<string>();
      const timer = setTimeout(() => {
        for (const requestId of outstanding)
          this.pending.get(requestId)?.finish(false);
      }, WINDOW_REPLY_MS);
      try {
        await Promise.all(
          [...assignments.values()].map(async (route) => {
            const requestId = randomUUID();
            outstanding.add(requestId);
            results.set(
              route.hostId,
              await this.assign(route, requestId, expiresAt),
            );
          }),
        );
      } finally {
        clearTimeout(timer);
      }
    }
    return {
      connected: results.size,
      sent: [...results.values()].filter(Boolean).length,
    };
  }

  private assign(
    route: Route,
    requestId: string,
    expiresAt: number,
  ): Promise<boolean> {
    const { windowId, streamId } = route;
    const contents =
      this.bridge.windowRegistry.getRecordById(windowId)?.window.webContents;
    return new Promise((resolve) => {
      const lost = () => finish(false);
      const finish = (sent: boolean) => {
        this.pending.delete(requestId);
        contents?.removeListener?.("unresponsive", lost);
        resolve(sent);
      };
      this.pending.set(requestId, { route, expiresAt, claimed: false, finish });
      contents?.on?.("unresponsive", lost);
      if (
        !this.bridge.safeSendToWindow(
          windowId,
          RunnerHostEvent.browserViewDirectRemoval,
          { streamId, requestId, expiresAt },
        )
      )
        finish(false);
    });
  }
}
