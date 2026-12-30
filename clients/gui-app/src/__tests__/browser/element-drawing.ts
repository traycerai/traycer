import { buildArtifactDocument } from "@/lib/sandbox/artifact-serving/artifact-document";
import { CANVAS_PICTURE, canvasRecord } from "@/lib/sandbox/canvas-bridge";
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
    const frame = document.createElement("iframe");
    frame.title = "drawn";
    frame.sandbox.add("allow-scripts", "allow-forms");
    frame.style.cssText = `display:block;border:0;width:${String(width)}px;height:${String(height)}px`;
    const loaded = new Promise((resolve) => {
      frame.addEventListener("load", resolve, { once: true });
    });
    frame.src = url;
    document.body.append(frame);
    await loaded;
    framed = frame;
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
};

Object.assign(window, { __drawing: fixture });
