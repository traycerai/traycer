// @vitest-environment node

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createServer } from "vite";
import { describe, expect, it } from "vitest";
import { BRAND_DARK_GROUND_HEX } from "@/components/auth/brand-surface";
import { launchCover } from "../vite/launch-cover";

const MOBILE_ROOT = join(import.meta.dirname, "../../mobile");

const PAGE = `<html>
  <head>
    <title>Traycer</title>
  </head>
  <body>
    <div id="root"></div>
  </body>
</html>`;

describe("the launch cover page markup", () => {
  it("draws the four mark pieces and the word before the app's root", async () => {
    const server = await createServer({
      configFile: false,
      logLevel: "silent",
      optimizeDeps: { noDiscovery: true },
      server: { middlewareMode: true, ws: false, watch: null },
      plugins: [
        launchCover({
          ground: BRAND_DARK_GROUND_HEX,
          ink: "#ffffff",
          script: null,
        }),
      ],
    });
    const page = await server.transformIndexHtml("/", PAGE);
    await server.close();
    const cover = page.slice(page.indexOf("<body>"), page.indexOf('id="root"'));

    expect(cover).toContain('id="launch-cover"');
    expect(cover.match(/class="launch-piece"/g)).toHaveLength(4);
    expect(cover).toContain('class="launch-word"');
  });

  it("shares the phone's ground with the native web view", () => {
    const ground = `"${BRAND_DARK_GROUND_HEX}"`;

    expect(readFileSync(join(MOBILE_ROOT, "vite.config.ts"), "utf8")).toContain(
      `launchCover({ ground: ${ground}`,
    );
    expect(
      readFileSync(join(MOBILE_ROOT, "capacitor.config.ts"), "utf8"),
    ).toContain(`backgroundColor: ${ground}`);
  });
});
