import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import routeTreeSource from "@/routeTree.gen?raw";

const routePaths = Object.keys(import.meta.glob("../*.tsx"));
const productionPaths = [
  ...Object.keys(import.meta.glob("../../**/*.{ts,tsx}")),
  ...Object.keys(import.meta.glob("../../../../desktop/src/**/*.{ts,tsx}")),
].filter(
  (filePath) =>
    !filePath.includes("/__tests__/") && !/\.test\.(ts|tsx)$/.test(filePath),
);
const testDir = dirname(fileURLToPath(import.meta.url));

function readSource(filePath: string): string {
  return readFileSync(join(testDir, filePath), "utf8");
}

function matchingFiles(pattern: RegExp): readonly string[] {
  return productionPaths.filter((filePath) =>
    pattern.test(readSource(filePath)),
  );
}

describe("epic tab architecture contracts", () => {
  it("observes the accepted requester row before deciding task recency", () => {
    const epicRoute = productionPaths.find((filePath) =>
      filePath.endsWith("epic-tab-route-components.tsx"),
    );
    expect(epicRoute, "epic route component source").toBeDefined();
    if (epicRoute === undefined) {
      throw new Error("missing epic route adapter source");
    }
    const source = readSource(epicRoute);
    expect(source).toContain("useRequesterHostId(session.sessionHostClient)");
    expect(source).toContain("readReadyRecencyHost(session, requesterHostId)");
    expect(source).toContain("revalidateRecencyHost(current, hostId)");
  });

  // Route render adapters must not re-assert layout via
  // synchronizeExternalRef; missing/stale Epic resolution must go through the
  // enveloped activateTabIntent seam (not a raw un-enveloped navigate).
  it("Epic and Draft route adapters do not call synchronizeExternalRef", () => {
    const epicRoute = productionPaths.find((filePath) =>
      filePath.endsWith("epic-tab-route-components.tsx"),
    );
    const draftRoute = productionPaths.find((filePath) =>
      filePath.endsWith("draft-route-components.tsx"),
    );
    expect(epicRoute, "epic route component source").toBeDefined();
    expect(draftRoute, "draft route component source").toBeDefined();
    if (epicRoute === undefined || draftRoute === undefined) {
      throw new Error("missing route adapter sources");
    }
    expect(readSource(epicRoute)).not.toMatch(/\bsynchronizeExternalRef\b/);
    expect(readSource(draftRoute)).not.toMatch(/\bsynchronizeExternalRef\b/);
  });

  it("keeps missing/stale Epic resolution in the permanent controller, not the render adapter", () => {
    const epicRoute = productionPaths.find((filePath) =>
      filePath.endsWith("epic-tab-route-components.tsx"),
    );
    const controller = productionPaths.find((filePath) =>
      filePath.endsWith("lib/tab-navigation.ts"),
    );
    expect(epicRoute, "epic route component source").toBeDefined();
    expect(controller, "navigation controller source").toBeDefined();
    if (epicRoute === undefined || controller === undefined) {
      throw new Error("missing navigation authority sources");
    }
    const source = readSource(epicRoute);
    const adapterStart = source.indexOf("function EpicRouteTabSync");
    const adapterEnd = source.indexOf(
      "export function PhaseToEpicMigrationGate",
    );
    expect(adapterStart).toBeGreaterThanOrEqual(0);
    expect(adapterEnd).toBeGreaterThan(adapterStart);
    const adapter = source.slice(adapterStart, adapterEnd);
    expect(adapter).not.toMatch(
      /\b(?:activateTabIntent|openOrFocusEpicIntent|synchronizeExternalRef|navigate)\b/,
    );

    // Missing/stale routes are instead resolved by the continuously mounted
    // controller, which can correlate any canonical replace it issues.
    const controllerSource = readSource(controller);
    expect(controllerSource).toMatch(/\bresolveExternalEpic\b/);
    expect(controllerSource).toMatch(/\bissueCorrection\b/);
    expect(controllerSource).toMatch(/tabCommandCoordinator\.activateTab\(/);
  });

  // The route adapters are part of the app's own chunk, so a static import of
  // the shell there puts the whole task page into every start.
  it("lets only the lazily loaded task page import its shell statically", () => {
    expect(
      matchingFiles(
        /^import [^;(]*from "(?:@\/components\/epic-canvas|\.{1,2}(?:\/[\w-]+)*)\/epic-shell";/m,
      ),
    ).toEqual(["../../components/epic-canvas/epic-route-session-body.tsx"]);
  });

  it("keeps /epics/$epicId/$tabId as the only concrete epic route", () => {
    const routeFileNames = routePaths;

    expect(
      routeFileNames.some((filePath) => filePath.endsWith("epics.$epicId.tsx")),
    ).toBe(false);
    // The detail route nests under the `/epics` layout; `TopLevelTabHost`
    // mounts the retained surface above this route adapter.
    expect(
      routeFileNames.some((filePath) =>
        filePath.endsWith("epics.$epicId.$tabId.tsx"),
      ),
    ).toBe(true);
    expect(
      routeFileNames.some((filePath) =>
        filePath.endsWith("epics_.$epicId.$tabId.tsx"),
      ),
    ).toBe(false);

    expect(routeTreeSource).toMatch(/['"]\/epics\/\$epicId\/\$tabId['"]/);
    // Old layout-opt-out id is gone now that the detail route is nested.
    expect(routeTreeSource).not.toMatch(/['"]\/epics_\/\$epicId\/\$tabId['"]/);
    expect(routeTreeSource).not.toMatch(/path:\s*['"]\/epics\/\$epicId['"]/);
    expect(routeTreeSource).not.toContain("EpicsEpicIdRoute");
  });

  it("does not reference removed one-tab-per-epic store fields or actions", () => {
    const legacySymbols = [
      "openEpicTabs",
      "canvasByEpicId",
      "moveOpenEpicTab",
      "activateEpicTab",
      "discardEpicTabState",
      "openArtifactInEpic",
      "closeTabInEpic",
      "renameEpicTab",
      "findOpenArtifactInEpic",
      "getCanvasRootForEpic",
      "closeOtherTabsInEpic",
      "setActiveTabInEpic",
      "setActiveGroupInEpic",
      "splitGroupEmptyInEpic",
    ];

    const failures = legacySymbols.flatMap((symbol) =>
      matchingFiles(new RegExp(`\\b${symbol}\\b`)).map(
        (filePath) => `${symbol}: ${filePath}`,
      ),
    );

    expect(failures).toEqual([]);
  });

  it("does not emit epic routes that omit tabId", () => {
    const forbiddenPatterns = [
      /["'`]\/epics\/\$epicId["'`]/,
      /\/epics\/\$\{epicId\}(?!\/)/,
    ];

    const failures = forbiddenPatterns.flatMap((pattern) =>
      matchingFiles(pattern),
    );

    expect(failures).toEqual([]);
  });
});
