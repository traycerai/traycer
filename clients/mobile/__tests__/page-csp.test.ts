// @vitest-environment node
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { JSDOM } from "jsdom";
import { build } from "vite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEV_ALLOW_LAN_BACKEND_ENV } from "../../shared/platform/dev-backend-urls";

const mobileRoot = resolve(import.meta.dirname, "..");
const mainEntry = resolve(mobileRoot, "src", "web", "main.tsx");

async function builtPage(
  environment: "staging" | "production",
): Promise<string> {
  vi.stubEnv("TRAYCER_MOBILE_ENV", environment);
  vi.stubEnv("TRAYCER_GUI_MODE", "vite");
  vi.stubEnv(DEV_ALLOW_LAN_BACKEND_ENV, "1");
  vi.stubEnv("TRAYCER_MOBILE_SENTRY_DSN", "");
  vi.stubEnv("TRAYCER_IAP_AUDIENCE", "");
  vi.stubEnv("TRAYCER_IAP_SA_KEY", "");
  vi.stubEnv("SENTRY_ORG", "");
  vi.stubEnv("SENTRY_PROJECT", "");
  vi.stubEnv("SENTRY_AUTH_TOKEN", "");

  const outDir = await mkdtemp(join(tmpdir(), "traycer-mobile-page-csp-"));
  try {
    await build({
      configFile: resolve(mobileRoot, "vite.config.ts"),
      logLevel: "silent",
      plugins: [
        {
          name: "page-csp-test-main-stub",
          enforce: "pre",
          load(id) {
            return id === mainEntry ? "document.title = 'test';" : null;
          },
        },
      ],
      build: { outDir },
    });
    return await readFile(join(outDir, "index.html"), "utf8");
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
}

describe("shipped mobile page CSP", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each(["staging", "production"] as const)(
    "is present in the built %s page before any script and allows no unsafe script source",
    async (environment) => {
      const html = await builtPage(environment);
      const { document, Node } = new JSDOM(html).window;
      const policies = document.head.querySelectorAll<HTMLMetaElement>(
        'meta[http-equiv="Content-Security-Policy" i]',
      );
      expect(policies).toHaveLength(1);
      const policy = policies.item(0);
      const scripts = policy.content
        .split(";")
        .map((directive) => directive.trim().split(/\s+/))
        .filter(([name]) => name.toLowerCase() === "script-src");
      expect(scripts).toEqual([["script-src", "'self'", "'wasm-unsafe-eval'"]]);

      expect(document.scripts.length).toBeGreaterThan(0);
      for (const script of document.scripts) {
        expect(
          policy.compareDocumentPosition(script) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        ).not.toBe(0);
        expect(script.src).not.toBe("");
        expect(script.textContent.trim()).toBe("");
      }
    },
  );
});
