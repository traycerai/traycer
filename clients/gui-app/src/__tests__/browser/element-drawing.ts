import { drawPickedElement } from "@/components/canvas-artifact/canvas-element-drawing";
import { CanvasFrameRegistry } from "@/components/canvas-artifact/canvas-frame-registry";
import { pageView } from "@/components/canvas-artifact/test-support/page-view";
import { bytesToBase64 } from "@/lib/composer/image-base64";
import { buildArtifactDocument } from "@/lib/sandbox/artifact-serving/artifact-document";
import { SandboxBridgeHost } from "@/lib/sandbox/bridge-host";
import {
  CANVAS_PICTURE,
  canvasRecord,
  parseCanvasElement,
} from "@/lib/sandbox/canvas-bridge";
import { artifactContentPolicy } from "@/lib/sandbox/mcp-csp";
import { sandboxTheme } from "@/lib/sandbox/theme-map";
import type { DrawingFixture } from "./element-drawing-fixture";

/**
 * A board's page, served and framed as the app does it, and asked for the
 * picture of one element with the app's own question. The app gives up on an
 * answer after half a second (`bridge-host.ts`, held in Vitest); here nothing
 * does.
 */

const NONCE = "drawing";
const APP_LIMIT_MS = CANVAS_PICTURE.timeoutMs;

let framed: HTMLIFrameElement | null = null;
let asked = 0;
let app: AppEnd | null = null;

/** The app's end of a framed page, and when the page has proven itself to it. */
interface AppEnd {
  readonly bridge: SandboxBridgeHost;
  readonly ready: Promise<void>;
}

window.addEventListener("message", (event: MessageEvent<unknown>) => {
  if (event.source === framed?.contentWindow) app?.bridge.receive(event.data);
});

/** What the app connects to a page it frames, for a comment and a Send. */
function connectApp(frame: HTMLIFrameElement): AppEnd {
  const ready = Promise.withResolvers<void>();
  const bridge = new SandboxBridgeHost({
    document: {
      kind: "served",
      canvas: true,
      nonce: NONCE,
      forwardedShortcuts: [],
      pages: null,
    },
    hostContext: {
      theme: "dark",
      styles: { variables: {} },
      displayMode: "inline",
      availableDisplayModes: ["inline"],
      platform: "desktop",
    },
    hostVersion: "browser-test",
    post: (message) => frame.contentWindow?.postMessage(message, "*"),
    events: {
      onStatus: (status) => {
        if (status === "ready") ready.resolve();
      },
      onSize: () => undefined,
      onOpenLink: () => Promise.resolve(false),
      onShortcut: () => undefined,
      onRequestTeardown: () => undefined,
      onScrollGesture: () => undefined,
      onWheel: () => undefined,
    },
    appRequests: null,
  });
  return { bridge, ready: ready.promise };
}

/** The app's end of the framed page, once it can ask the page. */
async function provenApp(): Promise<SandboxBridgeHost> {
  if (app === null) throw new Error("no page is framed");
  await app.ready;
  return app.bridge;
}

/** Asks the framed page one of the app's questions, and gives its answer. */
function ask(method: string, params: object): Promise<unknown> {
  const page = framed?.contentWindow;
  if (!page) throw new Error("no page is framed");
  asked += 1;
  const id = `question-${String(asked)}`;
  return new Promise((resolve) => {
    const hear = (event: MessageEvent<unknown>): void => {
      const { data } = event;
      if (event.source !== page || !canvasRecord(data) || data.id !== id)
        return;
      window.removeEventListener("message", hear);
      resolve(data.result);
    };
    window.addEventListener("message", hear);
    page.postMessage(
      {
        jsonrpc: "2.0",
        id,
        method,
        params: { ...params, nonce: NONCE },
      },
      "*",
    );
  });
}

const fixture: DrawingFixture = {
  documentOf: (html, kind, limit, { files, scheme }) => {
    // The page reads its limit from the document it is served in.
    Object.assign(CANVAS_PICTURE, {
      timeoutMs: limit === "app" ? APP_LIMIT_MS : 60_000,
    });
    return buildArtifactDocument(html, {
      canvas: true,
      canvasLinks: kind === "page" ? "native" : undefined,
      artifactFiles: files,
      policySource: scheme,
      csp: artifactContentPolicy(scheme),
      theme: sandboxTheme("page", "dark", () => "rgb(40, 40, 40)"),
      nonce: NONCE,
      shortcuts: [],
    });
  },
  show: async (url, { width, height }) => {
    framed?.remove();
    app?.bridge.dispose();
    const frame = document.createElement("iframe");
    frame.title = "drawn";
    frame.sandbox.add("allow-scripts", "allow-forms");
    frame.style.cssText = `display:block;border:0;width:${String(width)}px;height:${String(height)}px`;
    const connected = connectApp(frame);
    const loaded = new Promise<void>((resolve) => {
      frame.addEventListener(
        "load",
        () => {
          connected.bridge.frameLoaded();
          resolve();
        },
        { once: true },
      );
    });
    frame.src = url;
    // Heard from before it loads: a page says that it is there while it does.
    framed = frame;
    app = connected;
    document.body.append(frame);
    await loaded;
  },
  pick: async (point) => {
    const result = await ask("traycer/canvas/hit-test", point);
    if (!canvasRecord(result) || !canvasRecord(result.element))
      throw new Error("nothing is there");
    return result.element;
  },
  draw: async (target, behind) => {
    const result = await ask("traycer/canvas/draw-element", {
      ...target,
      ...behind,
    });
    const picture = canvasRecord(result) ? result.picture : null;
    return typeof picture === "string" ? picture : null;
  },
  commentPlace: async (selector) => {
    const bridge = await provenApp();
    return bridge.elementPlace({ selector });
  },
  send: async (picked) => {
    const bridge = await provenApp();
    const element = parseCanvasElement(picked);
    if (element === null) throw new Error("that is no picked element");
    const boardPath = "boards/drawn.html";
    const registry = new CanvasFrameRegistry();
    registry.update(boardPath, { frame: framed, bridge });
    registry.setView(pageView({}));
    const picture = await drawPickedElement(registry, {
      artifactId: "drawing",
      boardPath,
      page: null,
      servedSha256: "served",
      element,
      textRange: null,
    });
    return picture === null
      ? null
      : `data:image/png;base64,${bytesToBase64(picture)}`;
  },
};

Object.assign(window, { __drawing: fixture });
