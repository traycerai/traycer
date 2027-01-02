// @vitest-environment node
import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { request, type IncomingMessage } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { JSDOM } from "jsdom";
import {
  build,
  createServer,
  preview,
  type Plugin,
  type ViteDevServer,
} from "vite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { webPdfjsAssetDir } from "../../gui-app/src/components/epic-canvas/pdf-preview/pdf-asset-dir";
import { pdfjsDistRoot, pdfjsVersion } from "../../gui-app/vite/pdfjs-assets";
import { pageHeaders } from "../scripts/page-headers";
import { shippedConfig } from "../scripts/shipped-config";

const webRoot = resolve(import.meta.dirname, "..");
const configFile = resolve(webRoot, "vite.config.ts");
const mainEntry = resolve(webRoot, "src", "main.tsx");

// Keeps the app itself out of the server and the build.
const stubEntry: Plugin = {
  name: "page-headers-test-stub",
  enforce: "pre",
  config(config) {
    if (config.server !== undefined) config.server.warmup = {};
  },
  load(id) {
    return id === mainEntry ? "document.title = 'test';" : null;
  },
};

function directive(policy: string, name: string): string[] {
  const found = policy
    .split(";")
    .map((entry) => entry.trim().split(/\s+/))
    .find(([head]) => head === name);
  return found === undefined ? [] : found.slice(1);
}

function freePort(): Promise<number> {
  return new Promise((done) => {
    const probe = createNetServer();
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(() => {
        if (address !== null && typeof address !== "string") done(address.port);
      });
    });
  });
}

describe("the dev server's page headers", () => {
  let server: ViteDevServer;
  let base: string;

  beforeAll(async () => {
    // Staging needs no dev stack; Vite's own server still sends the dev rules.
    vi.stubEnv("TRAYCER_WEB_ENV", "staging");
    const port = await freePort();
    server = await createServer({
      configFile,
      logLevel: "silent",
      plugins: [stubEntry],
      optimizeDeps: { noDiscovery: true },
      server: { host: "127.0.0.1", port },
    });
    await server.listen();
    base = `http://127.0.0.1:${port}`;
  }, 60_000);

  afterAll(async () => {
    await server.close();
    vi.unstubAllEnvs();
  });

  // The last is served by one of our own plugins, not by Vite.
  it.each([
    "/",
    "/settings/general",
    "/main.tsx",
    `/${webPdfjsAssetDir(pdfjsVersion)}/wasm/${readdirSync(join(pdfjsDistRoot, "wasm")).find((name) => name.endsWith(".wasm"))}`,
  ])("answers %s with the app policy and the microphone line", async (path) => {
    const response = await fetch(`${base}${path}`);

    expect(response.status).toBe(200);
    const policy = response.headers.get("content-security-policy") ?? "";
    expect(directive(policy, "default-src")).toEqual(["'none'"]);
    expect(directive(policy, "frame-ancestors")).toEqual(["'none'"]);
    expect(directive(policy, "script-src")).not.toContain("'unsafe-inline'");
    expect(response.headers.get("permissions-policy")).toBe(
      "microphone=(self)",
    );
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("frames the folder pages' site by the pattern the app itself is given", async () => {
    const baked: unknown = server.config.define?.__TRAYCER_WEB_CONFIG__;
    if (typeof baked !== "string") throw new Error("no baked config");
    const response = await fetch(`${base}/`);

    // The config's own port, wherever this test listens.
    const pattern = "http://*.localhost:5317";
    expect(JSON.parse(baked)).toMatchObject({ artifactPages: pattern });
    expect(
      directive(
        response.headers.get("content-security-policy") ?? "",
        "frame-src",
      ),
    ).toContain(pattern);
  });

  it("answers an artifact's address with the folder pages' files alone", async () => {
    // `fetch` does not let a caller name the host.
    const ask = (path: string): Promise<IncomingMessage> =>
      new Promise((done, fail) => {
        request(
          `${base}${path}`,
          { headers: { host: "artifact-x.localhost:5317" } },
          (response) => {
            response.resume();
            done(response);
          },
        )
          .on("error", fail)
          .end();
      });

    const starter = await ask("/.traycer/v1/starter.html");
    expect(starter.statusCode).toBe(200);
    expect(
      directive(
        starter.headers["content-security-policy"]?.toString() ?? "",
        "frame-ancestors",
      ),
    ).toEqual(["http://localhost:5317"]);
    expect(starter.headers["permissions-policy"]).toBeUndefined();
    expect((await ask("/")).statusCode).toBe(404);
  });

  it("answers the sandbox page with its own lock alone", async () => {
    const response = await fetch(`${base}/sandbox/index.html`);

    expect(response.status).toBe(200);
    expect(response.headers.get("content-security-policy")).toBe(
      "sandbox allow-scripts allow-forms; frame-ancestors 'self'",
    );
    expect(response.headers.get("permissions-policy")).toBeNull();
    expect(response.headers.get("strict-transport-security")).toBeNull();
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  });
});

describe("the folder pages' frame source", () => {
  function frameSources(artifactPages: string | null): string[] {
    const headers = pageHeaders({
      environment: "production",
      origin: "https://app.traycer.ai",
      artifactPages,
      importMap: null,
    });
    return directive(headers.default["Content-Security-Policy"], "frame-src");
  }

  it("frames the sandbox page, and the pattern's site when there is one", () => {
    const sandbox = "https://app.traycer.ai/sandbox/index.html";

    expect(frameSources(null)).toEqual([sandbox]);
    expect(frameSources("https://*.pages.example")).toEqual([
      sandbox,
      "https://*.pages.example",
    ]);
  });

  it("asks for https only on an https origin", () => {
    const hsts = (origin: string) => {
      const headers = pageHeaders({
        environment: "production",
        origin,
        artifactPages: null,
        importMap: null,
      });
      return [
        headers.default,
        ...headers.paths.map((path) => path.headers),
      ].map((set) => set["Strict-Transport-Security"]);
    };

    expect(hsts("https://app.traycer.ai")).toEqual([
      "max-age=31536000",
      "max-age=31536000",
    ]);
    expect(hsts("http://localhost:5317")).toEqual([undefined, undefined]);
  });

  it.each([
    "https:",
    "*",
    "https://*.com",
    "http://*.localhost:4000",
    "https://*.pages.example; script-src *",
  ])("stops a shipped build on %s", (pattern) => {
    expect(() => frameSources(pattern)).toThrow("artifactPages");
  });
});

describe.each([
  ["staging" as const, "https://app.dev.traycer.ai"],
  ["production" as const, "https://app.traycer.ai"],
])("a %s build", (environment, origin) => {
  let outDir: string;

  beforeAll(async () => {
    vi.stubEnv("TRAYCER_WEB_ENV", environment);
    outDir = await mkdtemp(join(tmpdir(), "traycer-web-page-headers-"));
    await build({
      configFile,
      logLevel: "silent",
      plugins: [stubEntry],
      build: { outDir },
    });
  }, 120_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    await rm(outDir, { recursive: true, force: true });
  });

  async function page(path: string): Promise<Document> {
    return new JSDOM(await readFile(join(outDir, path), "utf8")).window
      .document;
  }

  const metaPolicy = 'meta[http-equiv="Content-Security-Policy" i]';

  it("leaves the app page one import map, no other inline script and no policy of its own", async () => {
    const document = await page("index.html");

    expect(document.querySelector(metaPolicy)).toBeNull();
    const [map, ...scripts] = document.scripts;
    // First of all: a browser takes no map once a module has begun to load.
    expect(map.type).toBe("importmap");
    expect(document.querySelector("script, link[rel=modulepreload]")).toBe(map);
    // The map is big, and a browser draws the loading screen while it arrives.
    expect(document.querySelector("#root ~ script")).toBe(map);
    expect(scripts.length).toBeGreaterThan(0);
    for (const script of scripts) {
      expect(script.getAttribute("src")).not.toBeNull();
      expect(script.textContent.trim()).toBe("");
    }
  });

  it("keeps the sandbox page's inline loader and its own policy", async () => {
    const document = await page("sandbox/index.html");

    expect(document.querySelector(metaPolicy)).not.toBeNull();
    expect(
      Array.from(document.scripts).some(
        (script) => script.textContent.trim() !== "",
      ),
    ).toBe(true);
  });

  it("is served by Vite's preview under rules that let its import map in", async () => {
    const server = await preview({
      configFile,
      logLevel: "silent",
      build: { outDir },
      preview: { host: "127.0.0.1", port: await freePort() },
    });
    const response = await fetch(server.resolvedUrls?.local[0] ?? "");
    await server.close();

    const written = JSON.parse(
      await readFile(join(outDir, "page-headers.json"), "utf8"),
    ).default["Content-Security-Policy"];
    expect(
      directive(
        response.headers.get("content-security-policy") ?? "",
        "script-src",
      ),
    ).toEqual(directive(written, "script-src"));
  });

  it("writes the strict rules beside its files", async () => {
    const written: unknown = JSON.parse(
      await readFile(join(outDir, "page-headers.json"), "utf8"),
    );

    // The rules for this origin, with nothing from the dev server's set.
    const { artifactPages } = shippedConfig(environment, {
      sentryDsn: "",
      sentryRelease: "",
      buildCommit: "",
    });
    const importMap = (await page("index.html")).scripts[0].textContent;
    const expected = pageHeaders({
      environment,
      origin,
      artifactPages,
      importMap,
    });
    expect(written).toEqual(expected);
    expect(
      directive(expected.default["Content-Security-Policy"], "script-src"),
    ).toEqual([
      "'self'",
      "'wasm-unsafe-eval'",
      `'sha256-${createHash("sha256").update(importMap).digest("base64")}'`,
    ]);
    expect(
      directive(expected.default["Content-Security-Policy"], "frame-src"),
    ).toEqual([`${origin}/sandbox/index.html`, artifactPages]);
    expect(JSON.stringify(written)).not.toMatch(/nonce|localhost|127\.0\.0\.1/);
  });
});
