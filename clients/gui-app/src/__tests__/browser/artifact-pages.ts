/**
 * Plays the app for the pages site (`browser-tests/artifact-pages.spec.ts`):
 * frames the starter page on an artifact's own address, hands it channels and
 * answers the worker's reads from a few files made up here.
 */
import {
  readArtifactPagesMessage,
  type AppReadMessage,
  type PortMessage,
} from "@/lib/sandbox/artifact-pages/messages";
import { buildArtifactDocument } from "@/lib/sandbox/artifact-serving/artifact-document";

interface AppRead {
  readonly mountId: string;
  readonly kind: "read" | "cancel";
  readonly id: string;
  readonly path: string | null;
  readonly offset: number | null;
}

interface ArtifactApp {
  /** The starter's messages, `kind` or `kind:detail`, oldest first. */
  readonly log: string[];
  readonly reads: AppRead[];
  boot(name: string): void;
  /** A new channel for a mount; settles when the worker has it. */
  give(mountId: string): Promise<void>;
  openPage(mountId: string): Promise<void>;
  /** As the app frames a page with forms: its own document, posting allowed. */
  openForms(mountId: string): Promise<void>;
  /** Refuses every frame but the pages sites, as the website's policy does. */
  onlyFramePages(): void;
  /** Reads at or past `offset` are acked and kept until `release`. */
  hold(offset: number): void;
  release(): void;
  /** Answers this path `unavailable`, with no `ack` before it. */
  refuse(path: string): void;
}

declare global {
  interface Window {
    __artifactApp?: ArtifactApp;
  }
}

const big = Uint8Array.from(
  { length: 3 * 512 * 1024 + 7 },
  (_, i) => (i * 31 + (i >> 8)) & 255,
);
const text = (body: string): Uint8Array => new TextEncoder().encode(body);

function fileAt(
  mountId: string,
  path: string,
): { readonly mediaType: string; readonly body: Uint8Array } | null {
  if (path.endsWith(".bin"))
    return { mediaType: "application/octet-stream", body: big };
  const files: Record<string, readonly [string, string]> = {
    "index.html": [
      "text/html",
      '<!doctype html><link rel="icon" href="data:,"><link rel="stylesheet" href="s.css"><script src="a.js"></script><img src="p.svg"><p>hi</p>',
    ],
    "s.css": ["text/css", "p { color: rgb(1, 2, 3) }"],
    "a.js": ["text/javascript", "window.ran = true"],
    "p.svg": [
      "image/svg+xml",
      '<svg xmlns="http://www.w3.org/2000/svg" width="7" height="7"/>',
    ],
    "who.txt": ["text/plain", mountId],
    "forms.html": ["text/html", formsPage()],
  };
  if (!Object.hasOwn(files, path)) return null;
  const [mediaType, body] = files[path];
  return { mediaType, body: text(body) };
}

/** A page the way the app composes it, with forms that point off the site. */
function formsPage(): string {
  return buildArtifactDocument(
    `<link rel="icon" href="data:,"><p>hi</p>
    <form method="post" action="https://outside.invalid/collect"><button>Send out</button></form>
    <form id="own" action="https://outside.invalid/own"><button>Handled</button></form>
    <form method="dialog"><button>Close</button></form>
    <script>
      document.getElementById("own").addEventListener("submit", (event) => {
        event.target.dataset.seen = String(event.defaultPrevented);
        event.preventDefault();
      });
    </script>`,
    {
      policySource: "http:",
      csp: null,
      theme: {
        appliesToRoot: false,
        colorScheme: "light",
        background: null,
        variables: {},
      },
      nonce: "n",
      shortcuts: [],
    },
  );
}

const log: string[] = [];
const reads: AppRead[] = [];
const ports = new Map<string, MessagePort>();
/** Everyone waiting for a mount's worker to take a channel. */
const adopted = new Map<string, (() => void)[]>();
let held: (() => void)[] = [];
let holdFrom: number | null = null;
let refused: string | null = null;
let origin = "";
let starter: HTMLIFrameElement | null = null;

function give(mountId: string): Promise<void> {
  ports.get(mountId)?.close();
  const channel = new MessageChannel();
  ports.set(mountId, channel.port1);
  const send = (message: AppReadMessage): void =>
    channel.port1.postMessage(message);
  channel.port1.onmessage = (event: MessageEvent<unknown>) => {
    const message = readArtifactPagesMessage(event.data);
    if (message?.kind === "cancel") {
      const { id } = message;
      reads.push({ mountId, kind: "cancel", id, path: null, offset: null });
      return;
    }
    if (message?.kind !== "read") return;
    const { id, path, offset, length } = message;
    reads.push({ mountId, kind: "read", id, path, offset });
    if (path === refused) {
      send({ kind: "unavailable", id, status: 503, reason: "refused" });
      return;
    }
    send({ kind: "ack", id });
    const answer = (): void => {
      const file = fileAt(mountId, path);
      if (file === null) {
        send({ kind: "unavailable", id, status: 404, reason: "missing" });
        return;
      }
      send({
        kind: "bytes",
        id,
        bytes: file.body.slice(offset, offset + length),
        offset,
        totalBytes: file.body.byteLength,
        mediaType: file.mediaType,
        representationId: "a".repeat(64),
      });
    };
    if (holdFrom !== null && offset >= holdFrom) held.push(answer);
    else answer();
  };
  // A channel dropped on the way is replaced by a later `give`, whose
  // adoption settles this one too.
  const settled = new Promise<void>((resolve) =>
    adopted.set(mountId, [...(adopted.get(mountId) ?? []), resolve]),
  );
  const port: PortMessage = { kind: "port", mountId };
  starter?.contentWindow?.postMessage(port, origin, [channel.port2]);
  return settled;
}

window.addEventListener("message", (event: MessageEvent<unknown>) => {
  if (event.source !== starter?.contentWindow || event.origin !== origin)
    return;
  const message = readArtifactPagesMessage(event.data);
  if (message === null) return;
  const again = log.includes("starter-ready");
  if (message.kind === "starter-failed") {
    log.push(`${message.kind}:${message.reason}`);
  } else if (message.kind === "port-adopted") {
    log.push(`${message.kind}:${message.mountId}`);
    for (const resolve of adopted.get(message.mountId) ?? []) resolve();
    adopted.delete(message.mountId);
  } else if (message.kind === "need-port") {
    log.push(`${message.kind}:${message.mountId}`);
    void give(message.mountId);
  } else if (message.kind === "starter-ready") {
    log.push(message.kind);
    if (again) for (const mountId of ports.keys()) void give(mountId);
  }
});

async function frameAt(
  mountId: string,
  page: string,
  permissions: readonly string[],
): Promise<void> {
  await give(mountId);
  const frame = document.createElement("iframe");
  frame.sandbox.add(...permissions);
  frame.name = mountId;
  frame.src = `${origin}/m/${mountId}/${page}`;
  const loaded = new Promise((resolve) => (frame.onload = resolve));
  document.body.append(frame);
  await loaded;
}

window.__artifactApp = {
  log,
  reads,
  boot: (name) => {
    origin = `http://artifact-${name}.localhost:${window.location.port}`;
    starter = document.createElement("iframe");
    starter.sandbox.add("allow-scripts", "allow-same-origin");
    starter.hidden = true;
    starter.src = `${origin}/.traycer/v1/starter.html`;
    document.body.append(starter);
  },
  give,
  openPage: (mountId) =>
    frameAt(mountId, "index.html", ["allow-scripts", "allow-same-origin"]),
  openForms: (mountId) =>
    frameAt(mountId, "forms.html", [
      "allow-scripts",
      "allow-forms",
      "allow-same-origin",
    ]),
  onlyFramePages: () => {
    const meta = document.createElement("meta");
    meta.httpEquiv = "Content-Security-Policy";
    meta.content = `frame-src http://*.localhost:${window.location.port}`;
    document.head.append(meta);
  },
  hold: (offset) => {
    holdFrom = offset;
  },
  release: () => {
    holdFrom = null;
    for (const answer of held) answer();
    held = [];
  },
  refuse: (path) => {
    refused = path;
  },
};
