/**
 * probe/rt-p1 and probe/rt-p2 only (never merged). Layer B of the probes'
 * upstream: `loopbackGrant.create` per task, then one `loopbackTunnel.open`
 * per proxied connection opened with `openHostTunnel`, as the phone's
 * `HostPageConnection` (`gui-app/.../open-on-phone/host-page-connector.ts`)
 * does: the grant is created on the first connection, forgotten when a
 * stream says the grant ended (link dropped, GONE, no edit access) so the
 * next connection creates another, and released on request.
 *
 * Each tunnel is surfaced as a Node `Duplex` so the proxy splices it like a
 * socket. Grant ids and tokens are never logged.
 */
import { Duplex } from "node:stream";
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
  type HostTunnelResetReason,
} from "@traycer/protocol/host-transport/remote/tunnel-client";
import type { ProbeLogEvent, ProbeLoopbackAddress } from "./rt-proxy-core";

export interface TunnelUpstreamDeps {
  readonly createGrant: (epicId: string) => Promise<LoopbackGrantCreateResponse>;
  readonly releaseGrant: (grantId: string) => Promise<unknown>;
  readonly openStream: (request: LoopbackTunnelOpenRequest) => IStreamSession;
  readonly log: (event: ProbeLogEvent) => void;
}

export interface TunnelUpstreamStats {
  readonly grantsCreated: number;
  readonly grantsReleased: number;
  readonly grantCreateMs: readonly number[];
  readonly streamsOpened: number;
  readonly streamsOpen: number;
  readonly resets: Readonly<Record<string, number>>;
}

class ProbeUpstreamError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

function describeReset(reason: HostTunnelResetReason): string {
  if (reason.kind === "fatal") return reason.details.code ?? "fatal";
  if (reason.kind === "violation") return "violation";
  return reason.kind;
}

class TunnelDuplex extends Duplex {
  private pendingWrite: (() => void) | null = null;
  private owedAcks = 0;
  tunnel: HostTunnel | null = null;

  constructor() {
    super({ allowHalfOpen: true });
  }

  override _write(
    chunk: Buffer,
    _encoding: BufferEncoding,
    callback: (error?: Error | null) => void,
  ): void {
    const tunnel = this.tunnel;
    if (tunnel === null) {
      callback(new Error("tunnel not open"));
      return;
    }
    const more = tunnel.write(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
    if (more) callback();
    else this.pendingWrite = () => callback();
  }

  override _final(callback: (error?: Error | null) => void): void {
    this.tunnel?.end();
    callback();
  }

  override _read(): void {
    if (this.owedAcks > 0 && this.tunnel !== null) {
      const owed = this.owedAcks;
      this.owedAcks = 0;
      this.tunnel.ackConsumed(owed);
    }
  }

  override _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
    this.tunnel?.reset();
    callback(error);
  }

  drained(): void {
    const pending = this.pendingWrite;
    this.pendingWrite = null;
    pending?.();
  }

  inbound(bytes: Uint8Array): void {
    if (this.destroyed) return;
    if (this.push(Buffer.from(bytes))) this.tunnel?.ackConsumed(1);
    else this.owedAcks += 1;
  }
}

export class TunnelUpstream {
  private readonly grants = new Map<string, Promise<string>>();
  private grantsCreated = 0;
  private grantsReleased = 0;
  private readonly grantCreateMs: number[] = [];
  private streamsOpened = 0;
  private streamsOpen = 0;
  private readonly resets: Record<string, number> = {};

  /** Row 9: keep a task's grant across a link drop and try it after the resume. */
  keepGrantOnLinkDrop = false;

  constructor(private readonly deps: TunnelUpstreamDeps) {}

  stats(): TunnelUpstreamStats {
    return {
      grantsCreated: this.grantsCreated,
      grantsReleased: this.grantsReleased,
      grantCreateMs: [...this.grantCreateMs],
      streamsOpened: this.streamsOpened,
      streamsOpen: this.streamsOpen,
      resets: { ...this.resets },
    };
  }

  /** P2 carrier rows: create a task's grant now, before any connection needs it. */
  async ensureGrant(epicId: string, taskLabel: string): Promise<void> {
    await this.currentGrant(epicId, taskLabel);
  }

  heldTasks(): readonly string[] {
    return [...this.grants.keys()];
  }

  private currentGrant(epicId: string, taskLabel: string): Promise<string> {
    const existing = this.grants.get(epicId);
    if (existing !== undefined) return existing;
    const started = performance.now();
    const grant = this.deps.createGrant(epicId).then((response) => {
      const ms = Math.round(performance.now() - started);
      this.grantCreateMs.push(ms);
      if (!response.ok) {
        this.deps.log({ ev: "grant-refused", task: taskLabel, reason: response.reason, ms });
        throw new ProbeUpstreamError(`GRANT_${response.reason.toUpperCase()}`);
      }
      this.grantsCreated += 1;
      this.deps.log({ ev: "grant-created", task: taskLabel, ms, n: this.grantsCreated });
      return response.grantId;
    });
    this.grants.set(epicId, grant);
    grant.catch(() => {
      if (this.grants.get(epicId) === grant) this.grants.delete(epicId);
    });
    return grant;
  }

  /** Resolves once the host accepted the stream. */
  async open(request: {
    readonly epicId: string;
    readonly taskLabel: string;
    readonly connId: number;
    readonly port: number;
    readonly address: ProbeLoopbackAddress;
  }): Promise<Duplex> {
    const grant = this.currentGrant(request.epicId, request.taskLabel);
    const grantId = await grant;
    const stream = this.deps.openStream({
      epicId: request.epicId,
      grantId,
      port: request.port,
      address: request.address,
    });
    this.streamsOpened += 1;
    this.streamsOpen += 1;
    const duplex = new TunnelDuplex();
    let counted = true;
    const uncount = (): void => {
      if (!counted) return;
      counted = false;
      this.streamsOpen -= 1;
    };
    duplex.once("close", uncount);
    return await new Promise<Duplex>((resolve, reject) => {
      let opened = false;
      try {
        duplex.tunnel = openHostTunnel(stream, {
          onOpen: () => {
            opened = true;
            resolve(duplex);
          },
          onData: (bytes) => duplex.inbound(bytes),
          onEnd: () => duplex.push(null),
          onDrain: () => duplex.drained(),
          onFinished: () => {
            uncount();
          },
          onReset: (reason) => {
            uncount();
            const code = describeReset(reason);
            this.resets[code] = (this.resets[code] ?? 0) + 1;
            this.deps.log({ ev: "tunnel-reset", conn: request.connId, code, opened });
            const grantEnded =
              (reason.kind === "link-dropped" && !this.keepGrantOnLinkDrop) ||
              code === LOOPBACK_GRANT_GONE_CODE ||
              code === LOOPBACK_NO_EDIT_ACCESS_CODE;
            if (grantEnded && this.grants.get(request.epicId) === grant) {
              this.grants.delete(request.epicId);
              this.deps.log({ ev: "grant-forgotten", task: request.taskLabel, code });
            }
            const error = new ProbeUpstreamError(code);
            if (!opened) reject(error);
            else duplex.destroy(error);
          },
        });
      } catch (error) {
        uncount();
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  /** P2 row 6: a task with no tab left releases its grant. */
  async releaseTask(epicId: string, taskLabel: string): Promise<boolean> {
    const grant = this.grants.get(epicId);
    if (grant === undefined) return false;
    this.grants.delete(epicId);
    let grantId: string;
    try {
      grantId = await grant;
    } catch {
      return false;
    }
    try {
      await this.deps.releaseGrant(grantId);
      this.grantsReleased += 1;
      this.deps.log({ ev: "grant-released", task: taskLabel });
      return true;
    } catch (error) {
      this.deps.log({
        ev: "grant-release-failed",
        task: taskLabel,
        error: error instanceof Error ? error.constructor.name : "unknown",
      });
      return false;
    }
  }
}
