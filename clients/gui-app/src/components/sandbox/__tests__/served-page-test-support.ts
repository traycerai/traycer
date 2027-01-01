import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, vi } from "vitest";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import type { SandboxArtifactBridge } from "@traycer-clients/shared/platform/sandbox-artifacts";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type * as ArtifactServing from "@/lib/sandbox/artifact-serving";
import type { ArtifactManifestEntry } from "@/lib/sandbox/artifact-serving/artifact-manifest";
import type { CanvasScroll } from "@/lib/sandbox/canvas-bridge";

const artifactServerCalls: ArtifactServing.ArtifactServerOptions[] = [];
const servers: ArtifactServing.ArtifactServer[] = [];

export function latestServer(): ArtifactServing.ArtifactServer {
  const server = servers.at(-1);
  if (!server) throw new Error("missing mount");
  return server;
}

/**
 * The `vi.mock` factory's body: a thin spy over the real server. The frame
 * mints the nonce the served document is proven by, so reading it back is the
 * only way to play the page.
 */
export function spiedArtifactServing(
  actual: typeof ArtifactServing,
): typeof ArtifactServing {
  class SpyArtifactServer extends actual.ArtifactServer {
    constructor(options: ArtifactServing.ArtifactServerOptions) {
      artifactServerCalls.push(options);
      super(options);
      servers.push(this);
    }
  }
  return { ...actual, ArtifactServer: SpyArtifactServer };
}

export function installServedPageHooks(): void {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    cleanup();
    artifactServerCalls.length = 0;
    servers.length = 0;
    vi.useRealTimers();
  });
}

export function runnerHost(): IRunnerHost {
  const bridge: SandboxArtifactBridge = {
    policySource: "traycer-sandbox:",
    workerServing: null,
    artifactOrigin: ({ artifactId }) =>
      `traycer-sandbox://artifact-${artifactId}`,
    register: () => Promise.resolve(),
    unregister: () => Promise.resolve(),
    onRequest: () => ({ dispose: () => undefined }),
    onCancel: () => ({ dispose: () => undefined }),
    respond: () => Promise.resolve(),
  };
  const host = new MockRunnerHost({
    signInUrl: "https://example.invalid/signin",
    authnBaseUrl: "https://example.invalid",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  const proto = Object.getPrototypeOf(host) as object;
  return Object.assign(Object.create(proto) as IRunnerHost, host, {
    sandboxArtifacts: bridge,
  });
}

export const readSpan = () =>
  Promise.resolve({
    bytes: new Uint8Array(),
    totalBytes: 0,
    mediaType: "text/html",
  });

export async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** Lets the mount register and the effects it starts run, without time. */
export function flush(): Promise<void> {
  return advance(0);
}

export function iframesIn(container: Element): HTMLIFrameElement[] {
  return Array.from(container.querySelectorAll("iframe"));
}

/** The page on screen, which is the titled one. */
export function onScreen(title: string): HTMLIFrameElement {
  const found = screen.getByTitle(title);
  if (!(found instanceof HTMLIFrameElement)) throw new Error("not a frame");
  expect(found.classList.contains("invisible")).toBe(false);
  return found;
}

/** The replacement loading out of sight behind the page on screen. */
export function waitingFrameIn(container: Element): HTMLIFrameElement {
  const found = iframesIn(container).filter(
    (frame) => !frame.hasAttribute("title"),
  );
  expect(found).toHaveLength(1);
  expect(found[0].classList.contains("invisible")).toBe(true);
  expect(found[0].classList.contains("absolute")).toBe(true);
  return found[0];
}

export interface PageRequest {
  readonly id: string;
  readonly method: string;
  readonly params: Record<string, unknown>;
}

function isRequest(message: unknown): message is PageRequest {
  return (
    typeof message === "object" &&
    message !== null &&
    "id" in message &&
    "method" in message
  );
}

export interface ServedPage {
  readonly iframe: HTMLIFrameElement;
  readonly requests: readonly PageRequest[];
  /** A message from this page's window to the app. */
  readonly send: (data: unknown) => void;
  readonly notify: (method: string, params: object) => void;
  readonly load: () => void;
  readonly ready: () => void;
  readonly open: () => void;
  readonly reply: (id: string) => void;
  readonly answer: () => PageRequest[];
  readonly follow: (answered: readonly PageRequest[]) => void;
  readonly crash: () => void;
  /** The mount could not deliver this file to the page. */
  readonly miss: (path: string) => void;
  /** The same, for a file that the saved canvas lists. */
  readonly missListed: (path: string, entry: ArtifactManifestEntry) => void;
  readonly serve: () => Promise<void>;
  /**
   * Where the page says it is scrolled to, the top until set. `null` leaves
   * the question unanswered, as a page that hangs does.
   */
  readonly scrolledTo: (position: CanvasScroll | null) => void;
  /** The document's first paint reached the screen. */
  readonly painted: () => void;
}

/** Plays the newest mount's document in `iframe`. */
export function pageIn(iframe: HTMLIFrameElement): ServedPage {
  return playPage(iframe, artifactServerCalls.at(-1));
}

/** Concurrent boards can complete out of order. */
export function boardPageIn(
  iframe: HTMLIFrameElement,
  path: string,
): ServedPage {
  return playPage(
    iframe,
    artifactServerCalls.findLast(({ manifest }) =>
      Object.hasOwn(manifest.files, path),
    ),
  );
}

function playPage(
  iframe: HTMLIFrameElement,
  mount: ArtifactServing.ArtifactServerOptions | undefined,
): ServedPage {
  const nonce = mount?.document.nonce;
  const frameWindow = iframe.contentWindow;
  if (nonce === undefined || frameWindow === null)
    throw new Error("the served frame never mounted");
  const requests: PageRequest[] = [];
  let answered = 0;
  let url = iframe.src;
  let scrolled: CanvasScroll | null = { x: 0, y: 0, lists: [] };
  vi.spyOn(frameWindow, "postMessage").mockImplementation(
    (message: unknown) => {
      if (!isRequest(message)) return;
      requests.push(message);
      // Asked of the page on screen, which a test has no reason to drive
      // while it serves the replacement.
      if (message.method !== "traycer/canvas/scroll-position") return;
      const position = scrolled;
      if (position === null) return;
      queueMicrotask(() =>
        send({
          jsonrpc: "2.0",
          id: message.id,
          result: { nonce, ...position },
        }),
      );
    },
  );
  const send = (data: unknown): void => {
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", { data, source: frameWindow }),
      );
    });
  };
  const notify = (method: string, params: object): void =>
    send({ jsonrpc: "2.0", method, params: { nonce, ...params } });
  const load = (): void => {
    fireEvent.load(iframe);
  };
  const documentReady = (height: number): void =>
    notify("traycer/notifications/document-ready", { height, url });
  const ready = (): void => documentReady(100);
  const open = (): void => {
    load();
    ready();
  };
  const reply = (id: string): void =>
    send({ jsonrpc: "2.0", id, result: { nonce } });
  /** Answers what is outstanding, and returns it. */
  const answer = (): PageRequest[] => {
    const outstanding = requests.slice(answered);
    answered = requests.length;
    for (const { id } of outstanding) reply(id);
    return outstanding;
  };
  /** Loads the document a query navigation asks for. */
  const follow = (answeredRequests: readonly PageRequest[]): void => {
    for (const { method, params } of answeredRequests) {
      if (method !== "traycer/canvas/navigate") continue;
      const next = new URL(url);
      if (next.search === params.search) continue;
      next.search = String(params.search);
      next.hash = String(params.hash);
      url = next.href;
      open();
    }
  };
  return {
    iframe,
    requests,
    send,
    notify,
    load,
    ready,
    open,
    reply,
    answer,
    follow,
    /** An error before an empty document: the page reads as crashed. */
    crash: (): void => {
      notify("traycer/notifications/early-error", {});
      documentReady(0);
    },
    miss: (path: string): void => {
      act(() => mount?.onFileUnavailable?.(path, null));
    },
    missListed: (path, entry): void => {
      act(() => mount?.onFileUnavailable?.(path, entry));
    },
    scrolledTo: (position): void => {
      scrolled = position;
    },
    painted: (): void => notify("traycer/canvas/painted", {}),
    /** Loads the document and answers until the app asks nothing more. */
    serve: async (): Promise<void> => {
      open();
      await flush();
      while (answered < requests.length) {
        follow(answer());
        await flush();
      }
    },
  };
}
