/// <reference types="node" />

import { Linter } from "eslint";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import tseslint from "typescript-eslint";
import { describe, expect, it } from "vitest";

type FlatConfig = Linter.Config;

const repoRoot = path.resolve(process.cwd(), "../..");

const floorModule: unknown = await import(
  pathToFileURL(path.resolve(repoRoot, "eslint/platform-floor-compat.mjs")).href
);

function readPlatformFloorEslint(
  value: unknown,
): (files: string[]) => FlatConfig {
  if (
    typeof value !== "object" ||
    value === null ||
    !("platformFloorEslint" in value) ||
    typeof value.platformFloorEslint !== "function"
  ) {
    throw new Error("Expected a platformFloorEslint export");
  }
  const factory = value.platformFloorEslint;
  return (files) => {
    const config: unknown = Reflect.apply(factory, undefined, [files]);
    if (typeof config !== "object" || config === null) {
      throw new Error("Expected an ESLint flat config object");
    }
    return config;
  };
}

const platformFloorEslint = readPlatformFloorEslint(floorModule);

const OLD_FLOOR = ["safari 15.5"];

/** The platform-floor configuration, with `browsers` overridden when given. */
function configFor(browsers: readonly string[] | undefined): FlatConfig[] {
  const floor = platformFloorEslint(["**/*.{ts,tsx}"]);
  return [
    {
      files: ["**/*.{ts,tsx}"],
      languageOptions: {
        parser: tseslint.parser,
        ecmaVersion: "latest",
        sourceType: "module",
        parserOptions: { ecmaFeatures: { jsx: true } },
      },
    },
    browsers === undefined
      ? floor
      : { ...floor, settings: { ...floor.settings, browsers: [...browsers] } },
  ];
}

function lintText(
  code: string,
  filename: string,
  browsers: readonly string[] | undefined,
): readonly {
  readonly ruleId: string | null;
  readonly line: number;
  readonly message: string;
}[] {
  return new Linter({ configType: "flat" }).verify(code, configFor(browsers), {
    filename,
  });
}

function lintRepoFile(
  repoRelativePath: string,
  browsers: readonly string[] | undefined,
) {
  const code = readFileSync(path.resolve(repoRoot, repoRelativePath), "utf8");
  return lintText(code, path.basename(repoRelativePath), browsers);
}

const LANDING_IMAGE_STORE =
  "clients/gui-app/src/lib/composer/landing-image-store.ts";
const SETTINGS_SAVE_RECONCILE =
  "clients/gui-app/src/providers/settings-save-reconcile.tsx";

describe("the platform-floor lint", () => {
  it("reports Promise.withResolvers at an older floor, where K1 shipped it", () => {
    const reports = lintRepoFile(LANDING_IMAGE_STORE, OLD_FLOOR).filter(
      (report) => report.ruleId === "platform-floor/static-member",
    );

    expect(reports.map((report) => report.line)).toContain(329);
    expect(reports[0]?.message).toContain("Promise.withResolvers");
  });

  it("reports a prototype method its compat snapshot knows, at an older floor", () => {
    const reports = lintRepoFile(SETTINGS_SAVE_RECONCILE, OLD_FLOOR).filter(
      (report) => report.ruleId === "compat/compat",
    );

    expect(reports.map((report) => report.message).join("\n")).toContain(
      "toSorted",
    );
  });

  it.each([LANDING_IMAGE_STORE, SETTINGS_SAVE_RECONCILE])(
    "reports nothing in %s at the floor file's browsers",
    (file) => {
      expect(lintRepoFile(file, undefined)).toEqual([]);
    },
  );

  it("skips a static member of a name the code declares", () => {
    const reports = lintText(
      "export function make(Promise: { withResolvers(): unknown }) { return Promise.withResolvers(); }",
      "shadowed.ts",
      OLD_FLOOR,
    );

    expect(reports).toEqual([]);
    expect(
      lintText("Promise.withResolvers();", "unshadowed.ts", OLD_FLOOR),
    ).toHaveLength(1);
  });

  it.each([
    "clients/shared/host-client/timeout-signal.ts",
    "clients/gui-app/src/lib/keybindings/platform.ts",
    "clients/gui-app/src/lib/soundtrack/mix-capture.ts",
    "clients/gui-app/src/components/settings/move/retrospective-sheet-link-host.ts",
    "clients/gui-app/src/lib/sandbox/bridge-host.ts",
    "protocol/src/host/maintenance/schemas.ts",
  ])("keeps %s clean at the floor", (file) => {
    expect(lintRepoFile(file, undefined)).toEqual([]);
  });
});
