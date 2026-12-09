import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installAppProtocolHandler } from "../app-protocol";

type AppHandler = (request: { readonly url: string }) => Promise<Response>;

const state = vi.hoisted(() => ({
  handler: null as AppHandler | null,
  fetchedUrls: [] as string[],
}));

vi.mock("electron", () => ({
  protocol: {
    handle: (_scheme: string, handler: AppHandler): void => {
      state.handler = handler;
    },
  },
  net: {
    fetch: (url: string): Promise<Response> => {
      state.fetchedUrls.push(url);
      return Promise.resolve(new Response("from net.fetch"));
    },
  },
}));

vi.mock("../../../config", () => ({ isDevBuild: false }));

vi.mock("../logger", () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

function serve(path: string): Promise<Response> {
  if (state.handler === null) throw new Error("handler not installed");
  return state.handler({ url: `app://renderer${path}` });
}

const resourcesPathDescriptor = Object.getOwnPropertyDescriptor(
  process,
  "resourcesPath",
);
let resourcesDir = "";

beforeEach(async () => {
  resourcesDir = await mkdtemp(join(tmpdir(), "app-protocol-"));
  const root = join(resourcesDir, "renderer");
  await mkdir(join(root, "assets"), { recursive: true });
  await writeFile(join(resourcesDir, "outside.js"), "secret");
  await writeFile(join(root, "index.html"), "<html>shell</html>");
  await writeFile(join(root, "assets", "main.js"), "export const a = 1;");
  await writeFile(join(root, "assets", "chunk.mjs"), "export const b = 2;");
  await writeFile(join(root, "assets", "app.css"), "body{margin:0}");
  await writeFile(join(root, "assets", "logo.png"), Buffer.from([1, 2, 3]));
  Object.defineProperty(process, "resourcesPath", {
    value: resourcesDir,
    configurable: true,
    writable: true,
  });
  state.handler = null;
  state.fetchedUrls = [];
  installAppProtocolHandler();
});

afterEach(async () => {
  if (resourcesPathDescriptor === undefined) {
    Reflect.deleteProperty(process, "resourcesPath");
  } else {
    Object.defineProperty(process, "resourcesPath", resourcesPathDescriptor);
  }
  await rm(resourcesDir, { recursive: true, force: true });
});

describe("app protocol handler", () => {
  it.each([
    [
      "/assets/main.js",
      "text/javascript; charset=utf-8",
      "export const a = 1;",
    ],
    [
      "/assets/chunk.mjs",
      "text/javascript; charset=utf-8",
      "export const b = 2;",
    ],
    ["/assets/app.css", "text/css; charset=utf-8", "body{margin:0}"],
    ["/index.html", "text/html; charset=utf-8", "<html>shell</html>"],
    ["/", "text/html; charset=utf-8", "<html>shell</html>"],
  ])(
    "answers %s from one file read with its content type",
    async (path, contentType, body) => {
      const response = await serve(path);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe(contentType);
      expect(await response.text()).toBe(body);
      expect(state.fetchedUrls).toEqual([]);
    },
  );

  it("sends other files through net.fetch", async () => {
    const response = await serve("/assets/logo.png");
    expect(await response.text()).toBe("from net.fetch");
    expect(state.fetchedUrls).toHaveLength(1);
    expect(state.fetchedUrls[0]).toMatch(/\/renderer\/assets\/logo\.png$/);
  });

  it("never serves a file outside the renderer root", async () => {
    for (const path of [
      "/..%2Foutside.js",
      "/assets/..%2F..%2F..%2Foutside.js",
    ]) {
      const response = await serve(path);
      expect(response.status).toBe(404);
      expect(await response.text()).not.toContain("secret");
    }
    expect(state.fetchedUrls).toEqual([]);
  });

  it("answers a missing script as a 404", async () => {
    const response = await serve("/assets/missing.js");
    expect(response.status).toBe(404);
    expect(state.fetchedUrls).toEqual([]);
  });
});
