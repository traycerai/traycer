import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { mergeConfig, type Plugin } from "vite";

import base from "./vitest.config.ts";
import { sandboxAssets } from "./vite/sandbox-assets.ts";

/**
 * The Vite config the browser tests' shared server runs with
 * (`playwright.config.ts`, `webServer`). It is the app's own config - which
 * also compiles Tailwind for the fixture pages, see the note on
 * `tailwindcss()` there - plus what a long-lived test server needs:
 *
 * - `optimizeDeps.entries` names the fixture pages. Vite's dependency scan
 *   skips `__tests__` directories by default, so without it every dependency
 *   was discovered in the middle of a page load, re-optimised, and the page
 *   reloaded under the test. That is why the old CDP drivers carried
 *   reload-tolerant waits and started Vite with `--force` every run.
 * - `server.warmup` transforms the fixtures' module graphs when the server
 *   starts, not on the first test's page load.
 * - `server.watch: null`: nothing edits files during a run, and a watcher
 *   reload in the middle of a test would take the page's injected helpers
 *   with it.
 * - `sandboxAssets()` serves the sandbox loader at `/sandbox/`, as the
 *   mobile app does, so a fixture can run a real sandboxed page or app.
 * - `cacheDir` is per server port, so two servers running at once (two
 *   worktrees, or `BROWSER_TESTS_PORT`) never rewrite one optimised-deps
 *   cache under each other.
 *
 * `build` is the same pages bundled, which CI serves with `vite preview`
 * (`BROWSER_TESTS_BUNDLE` in `playwright.config.ts`). A fixture on the dev
 * server fetches up to 3,500 modules and 150 MB in every test's fresh context;
 * bundled it fetches a few hundred chunks. `NODE_ENV=development` on the build
 * keeps the React and the `import.meta.env` the dev server gives them.
 */
const port = process.env.BROWSER_TESTS_PORT ?? "4178";
const GUI_APP_ROOT = import.meta.dirname;
const FIXTURE_DIR = "src/__tests__/browser";

/**
 * Every module a spec imports at runtime, `import("/src/...")` inside a page.
 * Each stays an entry at its own path, so that import keeps resolving, and
 * shares the page's module instance through the common chunks.
 */
function modulesSpecsImport(): string[] {
  const root = path.join(GUI_APP_ROOT, "browser-tests");
  const specs = readdirSync(root, { recursive: true, encoding: "utf8" }).filter(
    (name) => name.endsWith(".ts"),
  );
  const modules = new Set<string>();
  for (const spec of specs) {
    const source = readFileSync(path.join(root, spec), "utf8");
    for (const match of source.matchAll(/import\(\s*["'`]\/(src\/[^"'`]+)/g)) {
      modules.add(match[1]);
    }
  }
  return [...modules];
}

function fixturePreviewHeaders(): Plugin {
  return {
    name: "traycer:browser-tests-fixture-preview-headers",
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => {
        const pathname = req.url?.split("?")[0];
        // Chrome can retain a 2 MiB temporary file per 304 on repeat visits.
        // Only /assets/ has content hashes. HTML and spec imports keep stable URLs.
        res.setHeader(
          "Cache-Control",
          pathname?.startsWith("/assets/")
            ? "max-age=31536000, immutable"
            : "no-store",
        );
        // Preview would otherwise serve the .ts entries as MPEG transport streams.
        if (pathname?.endsWith(".ts")) {
          res.setHeader("Content-Type", "text/javascript");
        }
        next();
      });
    },
  };
}

/** Exposes keyed reads to the windowed fixture without calling getId. */
function legendListIntegrityProbe(): Plugin {
  return {
    name: "traycer:browser-tests-legend-list-integrity",
    transform(code, id) {
      if (!id.split("?")[0]?.endsWith("/@legendapp/list/react.mjs")) return;
      const scroller =
        "getScrollableNode: () => refScroller.current.getScrollableNode(),";
      if (!code.includes(scroller)) {
        throw new Error("LegendList scroller handle changed");
      }
      return code.replace(
        scroller,
        `getScrollableNode: () => {
        const node = refScroller.current.getScrollableNode();
        window.__registerChatSliceIntegrity?.(node, () => ({
          rows: state.props.data,
          sizes: state.sizesKnown,
          elementByKey: (key) => ctx.viewRefs.get(findContainerId(ctx, key))?.current,
        }));
        return node;
      },`,
      );
    },
  };
}

/**
 * Gates only the issued message request's settle callback. Holding its native
 * write alone leaves both LegendList completion and the app watchdog live.
 */
function chatJumpSettlementProbe(): Plugin {
  const landing = `const cancelLandingLoop = settleChatTimelineNavigation({
        awaitSettle: (onSettle) =>
          awaitChatTimelineScrollPromiseSettle(
            () => pendingScrollPromise,
            (timedOut) => {
              lastSettleTimedOut = timedOut;
              onSettle();`;
  return {
    name: "traycer:browser-tests-chat-jump-settlement",
    enforce: "pre",
    transform(code, id) {
      if (!id.split("?")[0]?.endsWith("/src/components/chat/chat-messages.tsx"))
        return;
      if (!code.includes(landing)) {
        throw new Error("Chat message request settle callback changed");
      }
      return code.replace(
        landing,
        landing.replace(
          "onSettle();",
          `if (!window.__holdChatJumpSettlement?.(scrollNode, requestId, onSettle))
                onSettle();`,
        ),
      );
    },
  };
}

const isStylesheet = (id: string): boolean => /\.css(?:$|\?)/.test(id);

/** Modules that import a stylesheet, directly or through others. */
const styledModules = new Set<string>();

/**
 * Keeps packing from changing a page's styles, or a test could pass only in
 * the bundle. A packed file brings what its modules import, and a stylesheet
 * applies once it loads, so `styledModules` stay out of packed files. Vite links
 * a page's stylesheets in the order of its files: this restores the order of
 * the page's imports.
 */
function pageStyles(): Plugin {
  const filesOf = new Map<string, ReadonlySet<string>>();
  let importsOf: (id: string) => readonly string[] = () => [];
  return {
    name: "traycer:browser-tests-page-styles",
    apply: "build",
    buildEnd() {
      const reached = [...this.getModuleIds()].filter(isStylesheet);
      for (const id of reached)
        for (const importer of this.getModuleInfo(id)?.importers ?? []) {
          if (styledModules.has(importer)) continue;
          styledModules.add(importer);
          reached.push(importer);
        }
    },
    generateBundle(_options, bundle) {
      importsOf = (id) => this.getModuleInfo(id)?.importedIds ?? [];
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== "chunk" || chunk.viteMetadata === undefined)
          continue;
        for (const id of chunk.moduleIds.filter(isStylesheet))
          filesOf.set(id, new Set(chunk.viteMetadata.importedCss));
      }
    },
    transformIndexHtml: {
      order: "post",
      handler(html, { filename }) {
        const seen = new Set<string>();
        const files = new Set<string>();
        const visit = (id: string): void => {
          if (seen.has(id)) return;
          seen.add(id);
          importsOf(id).forEach(visit);
          filesOf.get(id)?.forEach((file) => files.add(file));
        };
        visit(filename);
        const inOrder = [...files];
        const link = /<link rel="stylesheet"[^>]* href="\/([^"]+)"[^>]*>/g;
        const links = [...html.matchAll(link)]
          .map(([tag, file]) => {
            const place = inOrder.indexOf(file);
            if (place === -1)
              throw new Error(`${filename} does not import ${file}`);
            return { tag, place };
          })
          .sort((a, b) => a.place - b.place);
        let next = 0;
        return html.replace(link, (tag) => links[next++]?.tag ?? tag);
      },
    },
  };
}

const specModules = modulesSpecsImport();
const fixturePages = readdirSync(path.join(GUI_APP_ROOT, FIXTURE_DIR))
  .filter((name) => name.endsWith(".html"))
  .map((name) => path.join(FIXTURE_DIR, name));

export default mergeConfig(base, {
  plugins: [
    sandboxAssets(),
    fixturePreviewHeaders(),
    legendListIntegrityProbe(),
    chatJumpSettlementProbe(),
    pageStyles(),
  ],
  cacheDir: `node_modules/.vite/browser-tests-${port}`,
  optimizeDeps: {
    entries: ["src/__tests__/browser/*.html"],
    exclude: ["@legendapp/list/react"],
    include: ["@legendapp/list > use-sync-external-store/shim"],
  },
  server: {
    watch: null,
    warmup: { clientFiles: ["./src/__tests__/browser/*.tsx"] },
  },
  build: {
    // Per server port like `cacheDir`, and ignored with `node_modules`.
    outDir: `node_modules/.vite/browser-tests-${port}-dist`,
    emptyOutDir: true,
    minify: false,
    sourcemap: false,
    reportCompressedSize: false,
    chunkSizeWarningLimit: Number.MAX_SAFE_INTEGER,
    rollupOptions: {
      input: [...fixturePages, ...specModules],
      preserveEntrySignatures: "strict",
      output: {
        // By default every set of pages that shares a module gets a file of its
        // own, and a heavy page then fetches 1,800 of them. Sets join a
        // neighbour's file until it has about 100 KB. A page may then get
        // modules it doesn't use; `strictExecutionOrder` keeps those from
        // running.
        strictExecutionOrder: true,
        codeSplitting: {
          groups: [
            {
              name: (id: string) => (styledModules.has(id) ? null : "shared"),
              test: (id: string) =>
                !isStylesheet(id) && !id.includes("/__tests__/"),
              minShareCount: 2,
              entriesAware: true,
              entriesAwareMergeThreshold: 100_000,
              includeDependenciesRecursively: false,
            },
          ],
        },
        entryFileNames: (chunk: {
          readonly facadeModuleId: string | null;
        }): string => {
          const id = chunk.facadeModuleId;
          if (id === null) return "assets/[name]-[hash].js";
          const relative = path
            .relative(GUI_APP_ROOT, id)
            .split(path.sep)
            .join("/");
          return specModules.includes(relative)
            ? relative
            : "assets/[name]-[hash].js";
        },
      },
    },
  },
});
