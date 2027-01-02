import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Plugin } from "vite";

export const BUNDLED_BUILD_META_NAME = "traycer-bundled-build";
const BUNDLED_BUILD_PATH = "/__traycer/bundled-build";

export function resolveBundledDevelopment(
  environment: "dev" | "staging" | "production",
  rawMode: string | undefined,
): boolean {
  if (rawMode === undefined || rawMode === "vite") return false;
  if (rawMode !== "bundled") {
    throw new Error(
      `TRAYCER_GUI_MODE must be vite or bundled (got "${rawMode}")`,
    );
  }
  if (environment !== "dev") {
    throw new Error(
      `TRAYCER_GUI_MODE=bundled requires TRAYCER_WEB_ENV=dev (got "${environment}")`,
    );
  }
  return true;
}

function htmlAttribute(tag: string, name: string): string | null {
  const expression = new RegExp(
    `\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`,
    "i",
  );
  const match = expression.exec(tag);
  return match?.[1] ?? match?.[2] ?? null;
}

export function bundledBuildIdFromHtml(html: string): string | null {
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    if (htmlAttribute(tag, "name") !== BUNDLED_BUILD_META_NAME) continue;
    const buildId = htmlAttribute(tag, "content");
    return buildId === null || buildId.length === 0 ? null : buildId;
  }
  return null;
}

export function bundledBuildReloadClient(
  buildId: string,
  buildPath: string,
): string {
  return `
(() => {
  const activeBuild = ${JSON.stringify(buildId)};
  const checkForBuild = async () => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);
    try {
      const response = await fetch(${JSON.stringify(buildPath)}, {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!response.ok) return;
      const nextBuild = await response.text();
      if (nextBuild !== activeBuild) location.reload();
    } catch (error) {
      console.warn("Bundled build check failed; retrying", error);
    } finally {
      clearTimeout(timeout);
    }
  };
  const pollForBuild = async () => {
    await checkForBuild();
    setTimeout(() => void pollForBuild(), 750);
  };
  void pollForBuild();
})();`;
}

/** `indexPath` is the built page whose marker names the current build. */
export function bundledBuildReload(indexPath: string): readonly Plugin[] {
  return [
    {
      name: "traycer-bundled-build-marker",
      apply: "build",
      transformIndexHtml() {
        const buildId = randomUUID();
        return [
          {
            tag: "meta",
            attrs: { name: BUNDLED_BUILD_META_NAME, content: buildId },
            injectTo: "head",
          },
          {
            tag: "script",
            children: bundledBuildReloadClient(buildId, BUNDLED_BUILD_PATH),
            injectTo: "head",
          },
        ];
      },
    },
    {
      name: "traycer-bundled-build-endpoint",
      apply: "serve",
      configurePreviewServer(server) {
        server.middlewares.use(BUNDLED_BUILD_PATH, (_request, response) => {
          try {
            const buildId = bundledBuildIdFromHtml(
              readFileSync(indexPath, "utf8"),
            );
            if (buildId === null) throw new Error("Missing bundled build ID");
            response.statusCode = 200;
            response.setHeader("Cache-Control", "no-store");
            response.setHeader("Content-Type", "text/plain; charset=utf-8");
            response.end(buildId);
          } catch {
            response.statusCode = 503;
            response.end();
          }
        });
      },
    },
  ];
}
