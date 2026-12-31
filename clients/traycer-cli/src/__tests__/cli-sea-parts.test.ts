// @vitest-environment node
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sentryEsbuildPlugin } from "@sentry/esbuild-plugin";
import { afterAll, describe, expect, it } from "vitest";

interface PartsArgs {
  entry: string;
  outDir: string;
  defines: Record<string, string>;
  sourcemap: boolean;
  plugins: ReadonlyArray<object>;
}

const require = createRequire(import.meta.url);
const builder: unknown = require("../../scripts/cli-sea-parts.cjs");

function isBuilder(value: unknown): value is {
  buildSupervisorParts: (args: PartsArgs) => Promise<readonly string[]>;
  MAX_START_BYTES: number;
} {
  return (
    typeof value === "object" &&
    value !== null &&
    "buildSupervisorParts" in value &&
    typeof value.buildSupervisorParts === "function" &&
    "MAX_START_BYTES" in value &&
    typeof value.MAX_START_BYTES === "number"
  );
}

if (!isBuilder(builder)) {
  throw new Error("cli-sea-parts.cjs has an unexpected export shape");
}
const { buildSupervisorParts, MAX_START_BYTES } = builder;

const SRC = join(__dirname, "..");
const tempDir = mkdtempSync(join(tmpdir(), "cli-sea-parts-"));
// Where `build-cli-sea.cjs` writes them: under esbuild's working directory.
const distSea = join(SRC, "..", "dist-sea");
mkdirSync(distSea, { recursive: true });
const releaseDir = mkdtempSync(join(distSea, "parts-test-"));

afterAll(() => {
  rmSync(tempDir, { recursive: true, force: true });
  rmSync(releaseDir, { recursive: true, force: true });
});

function build(name: string, source: string): Promise<readonly string[]> {
  const entry = join(tempDir, `${name}.ts`);
  writeFileSync(entry, source);
  return buildSupervisorParts({
    entry,
    outDir: join(tempDir, name),
    defines: {},
    sourcemap: false,
    plugins: [],
  });
}

describe("the parts of the `host start` supervisor", () => {
  it("fit what the supervisor may load at start, and each can be read back from a crash report", async () => {
    const outDir = join(releaseDir, "supervisor");
    const parts = await buildSupervisorParts({
      entry: join(SRC, "host-start-entry.ts"),
      outDir,
      defines: { "process.env.TRAYCER_CLI_MLDSA_JS_FALLBACK": '"0"' },
      sourcemap: true,
      plugins: [sentryEsbuildPlugin({ telemetry: false, silent: true })],
    });

    expect(parts).toContain("host-start-entry.js");
    expect(readdirSync(outDir).sort()).toEqual(
      parts.flatMap((name) => [name, `${name}.map`]).sort(),
    );
    const texts = parts.map((name) => readFileSync(join(outDir, name), "utf8"));
    expect(texts.filter((text) => !text.startsWith('"use strict";'))).toEqual(
      [],
    );
    const debugIds = texts.map(
      (text) => /sentry-dbid-([0-9a-f-]{36})/.exec(text)?.[1],
    );
    expect(debugIds).not.toContain(undefined);
    expect(new Set(debugIds).size).toBe(parts.length);
    const sources = parts.flatMap((name): readonly string[] => {
      const map: { sources: readonly string[] } = JSON.parse(
        readFileSync(join(outDir, `${name}.map`), "utf8"),
      );
      return map.sources;
    });
    for (const file of ["src/commands/host-start.ts", "src/host/registry.ts"]) {
      expect(sources.some((source) => source.endsWith(file))).toBe(true);
    }
  }, 180_000);

  it("refuses the host contract at start, and names who imports it", async () => {
    const contract = JSON.stringify(
      join(SRC, "../../../protocol/src/host/registry.ts"),
    );

    await expect(build("contract", `import ${contract};`)).rejects.toThrow(
      /host\/registry\.ts at start[^]*contract\.ts/,
    );
    await expect(
      build("late-contract", `void import(${contract});`),
    ).resolves.toContain("late-contract.js");
  }, 180_000);

  it("refuses more text at start than it may keep", async () => {
    await expect(
      build(
        "large",
        `console.log(${JSON.stringify("x".repeat(MAX_START_BYTES))});`,
      ),
    ).rejects.toThrow(/over the \d+ it may keep[^]*large\.ts/);
  });
});
