/**
 * The files on the pages site: the separate address a browser tab shows an
 * artifact's own pages from. They are the starter page, its script and the
 * worker (`src/lib/sandbox/artifact-pages/`), and nothing else is ever there:
 * the worker gets an artifact's files from the app.
 *
 * This is the only copy of the files' paths and headers. The dev server below
 * and the deploy of the real site both take them from here.
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import type { Connect, Plugin } from "vite";

// Not `new URL(path, import.meta.url)`: see `sandbox-assets.ts`.
const sourceDir = join(
  dirname(fileURLToPath(import.meta.url)),
  "../src/lib/sandbox/artifact-pages",
);

/**
 * `v1` is the version of the messages (`messages.ts`). A change that an older
 * open app tab would not understand gets a new folder, and the old one stays
 * for as long as an app build that uses it can be open or rolled back to.
 *
 * An artifact path never starts with a dot (`isArtifactPath`), so this folder
 * can hide no file of an artifact.
 */
const BASE_PATH = "/.traycer/v1";

interface ArtifactPageFile {
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

/** The answer for every path that is not one of the files, sent as a 404. */
export const ARTIFACT_PAGE_NOT_FOUND: Omit<ArtifactPageFile, "path"> = {
  headers: {
    "Content-Type": "text/plain; charset=utf-8",
    "Content-Security-Policy": "sandbox; default-src 'none'",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store",
  },
  body: "Not found",
};

async function buildScript(name: string, appOrigin: string): Promise<string> {
  const result = await build({
    entryPoints: [join(sourceDir, name)],
    bundle: true,
    write: false,
    format: "iife",
    target: "es2022",
    define: { __ARTIFACT_PAGES_APP_ORIGIN__: JSON.stringify(appOrigin) },
  });
  return result.outputFiles[0].text;
}

/** `appOrigin` is the one app that may frame these pages and talk to them. */
export async function buildArtifactPages(options: {
  readonly appOrigin: string;
}): Promise<readonly ArtifactPageFile[]> {
  const { appOrigin } = options;
  // It goes into a policy, where a stray `;`, space or path changes the rule.
  if (new URL(appOrigin).origin !== appOrigin) {
    throw new Error(`not an origin: ${appOrigin}`);
  }
  const [starter, worker] = await Promise.all([
    buildScript("starter.ts", appOrigin),
    buildScript("worker.ts", appOrigin),
  ]);
  const headers = (
    contentType: string,
    policy: string,
  ): Readonly<Record<string, string>> => ({
    "Content-Type": contentType,
    "Content-Security-Policy": policy,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-cache",
    // A browser settles this per address at the first page it loads there, so
    // the starter has to ask, or a page's endless loop stops other artifacts'.
    "Origin-Agent-Cluster": "?1",
  });
  const starterPolicy = `default-src 'none'; script-src 'self'; connect-src 'self'; frame-ancestors ${appOrigin}`;
  return [
    {
      path: `${BASE_PATH}/starter.html`,
      headers: headers("text/html; charset=utf-8", starterPolicy),
      body: '<!doctype html><meta charset="utf-8"><title>Starter</title><script src="starter.js"></script>\n',
    },
    {
      path: `${BASE_PATH}/starter.js`,
      headers: headers("text/javascript; charset=utf-8", starterPolicy),
      body: starter,
    },
    {
      path: `${BASE_PATH}/worker.js`,
      headers: {
        ...headers("text/javascript; charset=utf-8", "default-src 'none'"),
        "Service-Worker-Allowed": "/",
      },
      body: worker,
    },
  ];
}

/**
 * Serves the files on every `artifact-<name>.localhost` host of this server,
 * and nothing else there: the app's own files stay out of an artifact's reach.
 * A browser treats those names as secure, so a worker runs on them.
 */
export function artifactPages(options: { readonly appOrigin: string }): Plugin {
  const serve: Connect.NextHandleFunction = (request, response, next) => {
    if (
      !/^artifact-[^:]*\.localhost(?::\d+)?$/i.test(request.headers.host ?? "")
    ) {
      next();
      return;
    }
    const path = (request.url ?? "/").split("?")[0];
    buildArtifactPages(options).then(
      (files) => {
        const file = files.find((candidate) => candidate.path === path);
        response.writeHead(
          file === undefined ? 404 : 200,
          (file ?? ARTIFACT_PAGE_NOT_FOUND).headers,
        );
        response.end((file ?? ARTIFACT_PAGE_NOT_FOUND).body);
      },
      (error: unknown) => next(error),
    );
  };
  return {
    name: "traycer-artifact-pages",
    // Ahead of the other plugins' middlewares, which answer on any host.
    enforce: "pre",
    configureServer(server) {
      server.middlewares.use(serve);
    },
    configurePreviewServer(server) {
      server.middlewares.use(serve);
    },
  };
}
