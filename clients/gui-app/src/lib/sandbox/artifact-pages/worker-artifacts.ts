import type {
  SandboxArtifactBridge,
  SandboxArtifactCancel,
  SandboxArtifactOriginParts,
  SandboxArtifactReply,
  SandboxArtifactRequest,
} from "@traycer-clients/shared/platform/sandbox-artifacts";
import type { Disposable } from "@traycer-clients/shared/platform/uri-callback";
import {
  artifactPagesSite,
  parseArtifactAddress,
} from "@/lib/sandbox/artifact-serving/artifact-address";
import {
  MAX_OPEN_READS,
  readArtifactPagesMessage,
  type AppReadMessage,
  type PortMessage,
} from "./messages";

/** One of the files `vite/artifact-pages.ts` builds; `v1` as there. */
const STARTER_PATH = "/.traycer/v1/starter.html";
const START_WAIT_MS = 10_000;

/** This browser runs no service worker for the pages site, now or on a retry. */
export class ArtifactPagesUnsupportedError extends Error {
  constructor() {
    super("This browser cannot run the artifact worker");
    this.name = "ArtifactPagesUnsupportedError";
  }
}

/** The hidden page on an artifact's own address, shared by its mounts. */
interface Starter {
  readonly artifactId: string;
  readonly origin: string;
  readonly frame: HTMLIFrameElement;
  readonly onMessage: (event: MessageEvent<unknown>) => void;
  /** Settles with the worker's first start. */
  readonly started: Promise<void>;
}

interface Channel {
  readonly mountId: string;
  readonly port: MessagePort;
  /** The app's request id of each open read, by the id the worker gave it. */
  readonly reads: Map<string, string>;
}

interface Mount {
  readonly starter: Starter;
  readonly markAdopted: () => void;
  /** Whether the worker has ever had a channel for it, so a page may be open. */
  adopted: boolean;
  channel: Channel | null;
}

function subscribe<Handler>(
  handlers: Set<Handler>,
  handler: Handler,
): Disposable {
  handlers.add(handler);
  return {
    dispose: () => {
      handlers.delete(handler);
    },
  };
}

function withinStartWait(pending: Promise<void>): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("The artifact worker did not answer in time")),
      START_WAIT_MS,
    );
    pending.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/**
 * Serves artifacts in a browser tab. A service worker on the pages site turns
 * a page's file requests into reads, and this answers them, over one private
 * channel per mount.
 *
 * A page can take hold of its own artifact's channel, so nothing on a channel
 * is trusted: it reads the one mount it was made for, whatever it says, and
 * only file bytes are ever sent on it.
 */
export class WorkerSandboxArtifacts implements SandboxArtifactBridge {
  readonly policySource: string | null;
  readonly workerServing: NonNullable<SandboxArtifactBridge["workerServing"]>;
  private readonly scheme: string;
  private readonly hostSuffix: string;
  /** By artifact, for the life of this tab: see `artifactOrigin`. */
  private readonly origins = new Map<string, string>();
  private readonly starters = new Map<string, Starter>();
  private readonly mounts = new Map<string, Mount>();
  /** Open reads of every mount, by the app's own request id. */
  private readonly requests = new Map<
    string,
    { readonly channel: Channel; readonly id: string }
  >();
  private readonly requestHandlers = new Set<
    (request: SandboxArtifactRequest) => void
  >();
  private readonly cancelHandlers = new Set<
    (cancel: SandboxArtifactCancel) => void
  >();
  private readonly interruptedHandlers = new Set<
    (event: { readonly mountId: string }) => void
  >();

  constructor() {
    const site = artifactPagesSite();
    if (site === null) throw new Error("This build has no artifact pages site");
    this.scheme = site.scheme;
    this.hostSuffix = site.hostSuffix;
    // The page's own policy admits `https:` alone.
    this.policySource = site.scheme === "http" ? "http:" : null;
    this.workerServing = {
      onInterrupted: (handler) => subscribe(this.interruptedHandlers, handler),
    };
  }

  /**
   * One address per artifact in this tab. Two frames on one address can feed
   * each other false files, so two artifacts, or two tabs, never share one.
   */
  artifactOrigin({
    artifactId,
  }: Pick<SandboxArtifactOriginParts, "artifactId">): string {
    const known = this.origins.get(artifactId);
    if (known !== undefined) return known;
    const random = Array.from(crypto.getRandomValues(new Uint8Array(8)), (n) =>
      n.toString(16).padStart(2, "0"),
    ).join("");
    const origin = `${this.scheme}://artifact-${artifactId}-${random}${this.hostSuffix}`;
    this.origins.set(artifactId, origin);
    return origin;
  }

  async register(mountId: string, artifactId: string): Promise<void> {
    const origin = this.artifactOrigin({ artifactId });
    if (parseArtifactAddress(`${origin}/m/${mountId}`) === null)
      throw new Error("Invalid artifact address");
    const starter =
      this.starters.get(artifactId) ?? this.openStarter(artifactId, origin);
    const adoption = Promise.withResolvers<void>();
    const mount: Mount = {
      starter,
      markAdopted: adoption.resolve,
      adopted: false,
      channel: null,
    };
    this.mounts.set(mountId, mount);
    try {
      await withinStartWait(starter.started);
    } catch (error) {
      // Other mounts may still hold it. The next one opens a new starter.
      this.forgetStarter(starter);
      throw error;
    }
    if (this.mounts.get(mountId) !== mount)
      throw new Error("The artifact mount was closed");
    this.giveChannel(mountId, mount);
    await withinStartWait(adoption.promise);
  }

  unregister(mountId: string): Promise<void> {
    const mount = this.mounts.get(mountId);
    if (mount === undefined) return Promise.resolve();
    this.mounts.delete(mountId);
    this.closeChannel(mount);
    const { starter } = mount;
    const inUse = [...this.mounts.values()].some(
      (other) => other.starter === starter,
    );
    if (!inUse) {
      window.removeEventListener("message", starter.onMessage);
      starter.frame.remove();
      this.forgetStarter(starter);
    }
    return Promise.resolve();
  }

  onRequest(handler: (request: SandboxArtifactRequest) => void): Disposable {
    return subscribe(this.requestHandlers, handler);
  }

  onCancel(handler: (cancel: SandboxArtifactCancel) => void): Disposable {
    return subscribe(this.cancelHandlers, handler);
  }

  respond(reply: SandboxArtifactReply): Promise<void> {
    const { requestId, ...span } = reply;
    const request = this.requests.get(requestId);
    // Cancelled, or its channel is gone.
    if (request === undefined) return Promise.resolve();
    const { channel, id } = request;
    this.requests.delete(requestId);
    channel.reads.delete(id);
    const message: AppReadMessage = { ...span, id };
    // `ArtifactServer` makes a new array for each answer, so its memory can be
    // handed over instead of copied.
    channel.port.postMessage(
      message,
      message.kind === "bytes" && message.bytes.buffer instanceof ArrayBuffer
        ? [message.bytes.buffer]
        : [],
    );
    return Promise.resolve();
  }

  private openStarter(artifactId: string, origin: string): Starter {
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts allow-same-origin");
    // As on the artifact's own frame: the two share a worker only when alike.
    frame.setAttribute("credentialless", "");
    frame.setAttribute("aria-hidden", "true");
    frame.referrerPolicy = "no-referrer";
    frame.tabIndex = -1;
    frame.style.display = "none";
    frame.src = `${origin}${STARTER_PATH}`;
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    let ready = false;
    const onMessage = (event: MessageEvent<unknown>): void => {
      if (event.source !== frame.contentWindow || event.origin !== origin)
        return;
      const message = readArtifactPagesMessage(event.data);
      switch (message?.kind) {
        case "starter-ready":
          if (ready) this.restoreMounts(starter);
          ready = true;
          resolve();
          return;
        case "starter-failed":
          reject(
            message.reason === "unsupported"
              ? new ArtifactPagesUnsupportedError()
              : new Error("The artifact worker did not start"),
          );
          return;
        case "port-adopted": {
          const mount = this.mountOf(starter, message.mountId);
          if (mount === null) return;
          mount.adopted = true;
          mount.markAdopted();
          return;
        }
        case "need-port": {
          const mount = this.mountOf(starter, message.mountId);
          if (mount !== null) this.giveChannel(message.mountId, mount);
        }
      }
    };
    const starter: Starter = {
      artifactId,
      origin,
      frame,
      onMessage,
      started: promise,
    };
    this.starters.set(artifactId, starter);
    window.addEventListener("message", onMessage);
    document.body.append(frame);
    return starter;
  }

  private forgetStarter(starter: Starter): void {
    if (this.starters.get(starter.artifactId) === starter)
      this.starters.delete(starter.artifactId);
  }

  /** A mount, if it is one of this starter's own. */
  private mountOf(starter: Starter, mountId: string): Mount | null {
    const mount = this.mounts.get(mountId);
    return mount?.starter === starter ? mount : null;
  }

  /** The worker was lost and is back, and holds no channel. */
  private restoreMounts(starter: Starter): void {
    for (const [mountId, mount] of this.mounts) {
      if (mount.starter !== starter) continue;
      this.giveChannel(mountId, mount);
      if (!mount.adopted) continue;
      for (const handler of this.interruptedHandlers) handler({ mountId });
    }
  }

  private giveChannel(mountId: string, mount: Mount): void {
    this.closeChannel(mount);
    const { port1, port2 } = new MessageChannel();
    const channel: Channel = { mountId, port: port1, reads: new Map() };
    port1.onmessage = (event: MessageEvent<unknown>) => {
      this.onChannelMessage(channel, event.data);
    };
    mount.channel = channel;
    const message: PortMessage = { kind: "port", mountId };
    mount.starter.frame.contentWindow?.postMessage(
      message,
      mount.starter.origin,
      [port2],
    );
  }

  private closeChannel(mount: Mount): void {
    const { channel } = mount;
    if (channel === null) return;
    mount.channel = null;
    channel.port.onmessage = null;
    channel.port.close();
    for (const id of [...channel.reads.keys()]) this.cancelRead(channel, id);
  }

  private cancelRead(channel: Channel, id: string): void {
    const requestId = channel.reads.get(id);
    if (requestId === undefined) return;
    channel.reads.delete(id);
    this.requests.delete(requestId);
    for (const handler of this.cancelHandlers) handler({ requestId });
  }

  private onChannelMessage(channel: Channel, data: unknown): void {
    const message = readArtifactPagesMessage(data);
    if (message?.kind === "cancel") {
      this.cancelRead(channel, message.id);
      return;
    }
    if (message?.kind !== "read" || channel.reads.has(message.id)) return;
    const { id, path, offset, length } = message;
    const send = (answer: AppReadMessage): void =>
      channel.port.postMessage(answer);
    if (channel.reads.size >= MAX_OPEN_READS) {
      send({ kind: "unavailable", id, status: 503, reason: "Too many reads" });
      return;
    }
    const requestId = crypto.randomUUID();
    channel.reads.set(id, requestId);
    this.requests.set(requestId, { channel, id });
    send({ kind: "ack", id });
    const { mountId } = channel;
    for (const handler of this.requestHandlers)
      handler({ requestId, mountId, path, offset, length });
  }
}
