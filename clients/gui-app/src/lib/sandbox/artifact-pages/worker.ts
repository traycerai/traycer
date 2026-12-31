// The service worker on an artifact's own address. It answers the page's file
// requests out of reads it asks the app for, over one private channel per
// mount. `vite/artifact-pages.ts` builds this entry alone, into one classic
// script. It keeps nothing: the browser may stop it at any time, and it then
// asks the starter page for its channels again.
//
// Everything on this address belongs to one artifact, so a page that talks to
// this worker directly can only disturb itself.

import {
  artifactErrorResponse,
  artifactSpanResponse,
} from "@traycer-clients/shared/platform/artifact-span-response";
import {
  SANDBOX_CONTENT_SECURITY_POLICY,
  type SandboxArtifactSpan,
} from "@traycer-clients/shared/platform/sandbox-artifacts";
import {
  readArtifactPagesMessage,
  type AppReadMessage,
  type StarterMessage,
  type WorkerReadMessage,
} from "./messages";
import { artifactContentPolicy } from "../mcp-csp";

/** Set by the build, so no message or address can name another app. */
declare const __ARTIFACT_PAGES_APP_ORIGIN__: string;

// The app's type-check has the DOM library, which leaves these out, and the
// service worker library cannot be loaded beside it.
interface WaitingEvent extends Event {
  waitUntil(pending: Promise<unknown>): void;
}
interface PageRequestEvent extends WaitingEvent {
  readonly request: Request;
  respondWith(response: Promise<Response>): void;
}
interface WindowClient {
  readonly url: string;
  postMessage(message: StarterMessage): void;
}
interface ArtifactWorkerScope {
  readonly location: Location;
  readonly clients: {
    claim(): Promise<void>;
    matchAll(options: {
      readonly type: "window";
      readonly includeUncontrolled: boolean;
    }): Promise<readonly WindowClient[]>;
  };
  skipWaiting(): Promise<void>;
  addEventListener(
    type: "install" | "activate",
    listener: (event: WaitingEvent) => void,
  ): void;
  addEventListener(
    type: "fetch",
    listener: (event: PageRequestEvent) => void,
  ): void;
  addEventListener(
    type: "message",
    listener: (event: MessageEvent<unknown>) => void,
  ): void;
}
declare const self: ArtifactWorkerScope;

const PORT_WAIT_MS = 10_000;
const ACK_WAIT_MS = 5_000;
// The app may first need to download a file from another host.
const READ_WAIT_MS = 5 * 60 * 1000;

/** The starter of this worker's own version, beside it. */
const STARTER_PATH = new URL("starter.html", self.location.href).pathname;

interface Channel {
  readonly port: MessagePort;
  /** The reads still open on it, by id; `null` tells one the channel is gone. */
  readonly reads: Map<string, (message: AppReadMessage | null) => void>;
  /** Counts up; an id means nothing outside its own channel. */
  lastReadId: number;
}

interface AwaitedChannel {
  readonly channel: Promise<Channel | null>;
  readonly settle: (channel: Channel | null) => void;
}

const channels = new Map<string, Channel>();
const awaited = new Map<string, AwaitedChannel>();

function unavailable(reason: string): SandboxArtifactSpan {
  return { kind: "unavailable", status: 503, reason };
}

function adoptChannel(mountId: string, port: MessagePort): void {
  const channel: Channel = { port, reads: new Map(), lastReadId: 0 };
  port.onmessage = (event: MessageEvent<unknown>) => {
    const message = readArtifactPagesMessage(event.data);
    if (
      message?.kind === "ack" ||
      message?.kind === "bytes" ||
      message?.kind === "unavailable"
    )
      channel.reads.get(message.id)?.(message);
  };
  const replaced = channels.get(mountId);
  channels.set(mountId, channel);
  if (replaced !== undefined) closeChannel(replaced);
  awaited.get(mountId)?.settle(channel);
}

function closeChannel(channel: Channel): void {
  channel.port.close();
  for (const settle of [...channel.reads.values()]) settle(null);
}

/** Asks for a mount's channel once, however many reads are waiting for it. */
function awaitChannel(mountId: string): Promise<Channel | null> {
  const already = awaited.get(mountId);
  if (already !== undefined) return already.channel;
  const { promise, resolve } = Promise.withResolvers<Channel | null>();
  const settle = (channel: Channel | null): void => {
    clearTimeout(timer);
    awaited.delete(mountId);
    resolve(channel);
  };
  const timer = setTimeout(() => settle(null), PORT_WAIT_MS);
  awaited.set(mountId, { channel: promise, settle });
  void self.clients
    .matchAll({ type: "window", includeUncontrolled: true })
    .then((windows) => {
      for (const client of windows) {
        if (new URL(client.url).pathname === STARTER_PATH)
          client.postMessage({ kind: "need-port", mountId });
      }
    });
  return promise;
}

interface SpanRequest {
  readonly mountId: string;
  readonly path: string;
  readonly offset: number;
  readonly length: number;
  readonly signal: AbortSignal;
}

/** One read on one channel; `null` when that channel turned out to be dead. */
function askApp(
  channel: Channel,
  request: SpanRequest,
): Promise<SandboxArtifactSpan | null> {
  const { mountId, path, offset, length, signal } = request;
  channel.lastReadId += 1;
  const id = String(channel.lastReadId);
  const send = (message: WorkerReadMessage): void =>
    channel.port.postMessage(message);
  return new Promise((resolve) => {
    const finish = (span: SandboxArtifactSpan | null): void => {
      channel.reads.delete(id);
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      resolve(span);
    };
    const cancel = (reason: string): void => {
      send({ kind: "cancel", id });
      finish(unavailable(reason));
    };
    const abort = (): void => cancel("Artifact request cancelled");
    let timer = setTimeout(() => {
      if (channels.get(mountId) === channel) channels.delete(mountId);
      closeChannel(channel);
    }, ACK_WAIT_MS);
    channel.reads.set(id, (message) => {
      if (message?.kind !== "ack") {
        finish(message);
        return;
      }
      clearTimeout(timer);
      timer = setTimeout(
        () => cancel("Artifact request timed out"),
        READ_WAIT_MS,
      );
    });
    signal.addEventListener("abort", abort, { once: true });
    send({ kind: "read", id, path, offset, length });
  });
}

/** Reading a piece twice does no harm, so a dead channel costs one more ask. */
async function requestSpan(
  request: SpanRequest,
  triesLeft: number,
): Promise<SandboxArtifactSpan> {
  const channel =
    channels.get(request.mountId) ?? (await awaitChannel(request.mountId));
  if (request.signal.aborted) return unavailable("Artifact request cancelled");
  const span = channel === null ? null : await askApp(channel, request);
  if (span !== null) return span;
  if (channel === null || triesLeft === 1)
    return unavailable("The app is not answering");
  return requestSpan(request, triesLeft - 1);
}

function responseHeaders(mediaType: string): Headers {
  // The page's own `<meta>` does not reach a worker it starts: a worker follows
  // its script's header, so the page policy goes there too, as a second one.
  // Over `http:` (the dev server) the artifact's own files need that scheme.
  const pagePolicy = artifactContentPolicy(
    self.location.protocol === "http:" ? "http:" : null,
  );
  return new Headers({
    "Content-Type": mediaType,
    "Content-Security-Policy": `${SANDBOX_CONTENT_SECURITY_POLICY}; frame-ancestors ${__ARTIFACT_PAGES_APP_ORIGIN__}, ${pagePolicy}`,
    "X-Content-Type-Options": "nosniff",
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-store",
    "Origin-Agent-Cluster": "?1",
  });
}

/** The mount and tree path a URL path names: `/m/<mount>/<path>`. */
function parseArtifactPath(
  pathname: string,
): { readonly mountId: string; readonly path: string } | null {
  const match = /^\/m\/([a-z0-9]+)(?:\/(.*))?$/.exec(pathname);
  if (match === null) return null;
  const rawPath = typeof match[2] === "string" ? match[2] : "";
  try {
    const path = decodeURIComponent(rawPath);
    return {
      mountId: match[1],
      path: path === "" || path.endsWith("/") ? `${path}index.html` : path,
    };
  } catch {
    return null;
  }
}

async function serve(
  event: PageRequestEvent,
  pathname: string,
): Promise<Response> {
  const address = parseArtifactPath(pathname);
  if (address === null)
    return artifactErrorResponse(404, "Artifact not found", responseHeaders);
  const response = await artifactSpanResponse({
    request: event.request,
    requestSpan: (offset, length, signal) =>
      requestSpan({ ...address, offset, length, signal }, 2),
    headersFor: responseHeaders,
  });
  if (response.body === null) return response;
  // The browser may stop a worker whose answer is still on its way, unless an
  // event holds it open until the last byte has left.
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  event.waitUntil(
    response.body.pipeTo(writable).catch(() => {
      /* The page cancelled, or the stream failed and told the page so. */
    }),
  );
  return new Response(readable, response);
}

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

// Only same-origin clients can message this worker, and every page on this
// origin belongs to the same artifact, even across mounts.
self.addEventListener("message", (event) => {
  const message = readArtifactPagesMessage(event.data);
  if (message?.kind !== "port" || event.ports.length !== 1) return;
  adoptChannel(message.mountId, event.ports[0]);
  const adopted: StarterMessage = {
    kind: "port-adopted",
    mountId: message.mountId,
  };
  event.source?.postMessage(adopted);
});

self.addEventListener("fetch", (event) => {
  const { origin, pathname } = new URL(event.request.url);
  // Another site's file, or one of the pages site's own: the plain network.
  if (origin !== self.location.origin || pathname.startsWith("/.traycer/"))
    return;
  event.respondWith(serve(event, pathname));
});
