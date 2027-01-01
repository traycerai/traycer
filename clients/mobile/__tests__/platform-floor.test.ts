// @vitest-environment node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { loadConfigFromFile } from "vite";
import { afterEach, describe, expect, it, vi } from "vitest";

const mobileRoot = resolve(import.meta.dirname, "..");

function readText(relativePath: string): string {
  return readFileSync(resolve(mobileRoot, relativePath), "utf8");
}

const floor: { ios: string; androidWebView: number } = JSON.parse(
  readText("platform-floor.json"),
);

async function loadCapacitorConfig() {
  vi.resetModules();
  return (await import("../capacitor.config")).default;
}

describe("the phone platform floor", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("sets every iOS deployment target to the floor", () => {
    const targets = [
      ...readText("ios/App/App.xcodeproj/project.pbxproj").matchAll(
        /IPHONEOS_DEPLOYMENT_TARGET = ([^;]+);/g,
      ),
    ].map((match) => match[1]);

    expect(targets).toEqual(Array(4).fill(floor.ios));
  });

  it("sets the Swift package platform to the floor's major", () => {
    const major = floor.ios.split(".")[0];

    expect(readText("ios/App/CapApp-SPM/Package.swift")).toContain(
      `platforms: [.iOS(.v${major})]`,
    );
  });

  it("makes Capacitor refuse a WebView below the floor and open a page that exists", async () => {
    vi.stubEnv("TRAYCER_MOBILE_ENV", "production");

    const config = await loadCapacitorConfig();

    expect(config.android?.minWebViewVersion).toBe(floor.androidWebView);
    const errorPath = config.server?.errorPath;
    if (errorPath === undefined) throw new Error("server.errorPath is unset");
    const page = readText(`src/web/public/${errorPath}`);
    expect(page).toContain(`data-minimum-webview="${floor.androidWebView}"`);
  });

  it("builds for the floor's Safari and Chrome with the supplied task link origin", async () => {
    vi.stubEnv("TRAYCER_MOBILE_ENV", "production");
    vi.stubEnv("TRAYCER_MOBILE_WEB_APP_BASE_URL", "https://app.traycer.ai");

    const loaded = await loadConfigFromFile(
      { command: "build", mode: "production" },
      resolve(mobileRoot, "vite.config.ts"),
    );

    expect(loaded?.config.build?.target).toEqual([
      `safari${floor.ios}`,
      `chrome${floor.androidWebView}`,
    ]);
    expect(loaded?.config.define?.__TRAYCER_MOBILE_CONFIG__).toContain(
      '"webAppBaseUrl":"https://app.traycer.ai"',
    );
  });
});
