// @vitest-environment node
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import {
  mkdirSync,
  mkdtempSync,
  chmodSync,
  existsSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

const load = createRequire(import.meta.url);
const root = resolve(__dirname, "../../..");
const { build } = load(join(root, "package.json"));

function sha256(bytes: Buffer) {
  return createHash("sha256").update(bytes).digest();
}

it("starts the packaged main entry once with accepted, stale, absent, rejected, and failed caches", () => {
  const dir = mkdtempSync(join(tmpdir(), "desktop-main-cache-"));
  try {
    const entryDir = join(dir, "entry");
    mkdirSync(entryDir);
    const sourcePath = join(dir, "main.source");
    writeFileSync(
      sourcePath,
      `
        const name = require("node:path").basename(__filename);
        console.log("start", name, module === require.main, this === exports);
        if (process.argv.includes("--throw")) throw new Error("startup failed");
      `,
    );

    const generator = join(dir, "generate.cjs");
    writeFileSync(
      generator,
      `
        const fs = require("node:fs");
        const path = require("node:path");
        const [sourcePath, entryDir] = process.argv.slice(2);
        const source = fs.readFileSync(sourcePath);
        const entry = path.join(entryDir, "index.js");
        // Without a packaging hook the bundle itself is the ordinary entry.
        if (!${JSON.stringify(Boolean(build.afterExtract))}) {
          fs.writeFileSync(entry, source);
          return;
        }
        const { compile, encode } = require(${JSON.stringify(
          join(root, "scripts/prepack/main-code-cache.cjs"),
        )});
        const { stageEntry } = require(${JSON.stringify(
          join(root, build.afterExtract ?? ""),
        )});
        stageEntry(entryDir, source, encode(source, compile(source, entry).cachedData));
      `,
    );

    const observer = join(dir, "observe.cjs");
    writeFileSync(
      observer,
      `
        const vm = require("node:vm");
        const compile = vm.compileFunction;
        vm.compileFunction = function (...args) {
          const fn = compile(...args);
          if (!args[2]?.cachedData) return fn;
          console.log(fn.cachedDataRejected ? "rejected" : "accepted");
          return new Proxy(fn, {
            apply(target, self, params) {
              console.log("called");
              return Reflect.apply(target, self, params);
            },
          });
        };
      `,
    );

    // Cache generation and consumption use the same executable, CLI flags,
    // and isolated environment so CI's runner flags cannot change V8's cache tag.
    const runtimeFlags = ["--require", observer];
    const runtimeEnv = {};
    const generated = spawnSync(
      process.execPath,
      [...runtimeFlags, generator, sourcePath, entryDir],
      { encoding: "utf8", env: runtimeEnv },
    );
    expect(generated.status, generated.stderr).toBe(0);
    const cases: Array<{
      name: string;
      mutate?: (caseDir: string) => void;
      args: string[];
      expected: string[];
      status: number;
    }> = [
      {
        name: "accepted",
        args: [],
        expected: ["accepted", "called", "start index.js true true"],
        status: 0,
      },
      {
        name: "stale source",
        mutate: (caseDir: string) => {
          const source = readFileSync(join(caseDir, "main.source"));
          writeFileSync(
            join(caseDir, "main.source"),
            source.toString().replace("start", "fresh"),
          );
        },
        args: [],
        expected: ["fresh index.js true true"],
        status: 0,
      },
      {
        name: "absent",
        mutate: (caseDir: string) => rmSync(join(caseDir, "main.v8cache")),
        args: [],
        expected: ["start index.js true true"],
        status: 0,
      },
      {
        name: "V8 version rejection",
        mutate: (caseDir: string) => {
          const cachePath = join(caseDir, "main.v8cache");
          const companion = readFileSync(cachePath);
          const payload = companion.subarray(64);
          payload.writeUInt32LE((payload.readUInt32LE(4) ^ 1) >>> 0, 4);
          sha256(payload).copy(companion, 32);
          writeFileSync(cachePath, companion);
        },
        args: [],
        expected: ["rejected", "called", "start index.js true true"],
        status: 0,
      },
      {
        name: "damaged cache",
        mutate: (caseDir: string) => {
          const cachePath = join(caseDir, "main.v8cache");
          const companion = readFileSync(cachePath);
          companion[companion.length - 1] ^= 1;
          writeFileSync(cachePath, companion);
        },
        args: [],
        expected: ["start index.js true true"],
        status: 0,
      },
      {
        name: "failed startup",
        args: ["--throw"],
        expected: ["accepted", "called", "start index.js true true"],
        status: 1,
      },
    ];

    for (const testCase of cases) {
      const caseDir = join(dir, testCase.name.replaceAll(" ", "-"));
      mkdirSync(caseDir);
      for (const name of readdirSync(entryDir)) {
        writeFileSync(join(caseDir, name), readFileSync(join(entryDir, name)));
      }
      testCase.mutate?.(caseDir);

      const run = spawnSync(
        process.execPath,
        [...runtimeFlags, join(caseDir, "index.js"), ...testCase.args],
        { encoding: "utf8", env: runtimeEnv, timeout: 30_000 },
      );
      expect(run.status, testCase.name).toBe(testCase.status);
      expect(run.stdout.trim().split(/\r?\n/), testCase.name).toEqual(
        testCase.expected,
      );
      if (testCase.name === "failed startup") {
        expect(run.stderr, testCase.name).toContain("startup failed");
      } else {
        expect(run.stderr, testCase.name).toBe("");
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("drops an old companion when afterExtract cannot run its target", async () => {
  const dir = mkdtempSync(join(tmpdir(), "desktop-stage-"));
  try {
    const { Arch } = load("electron-builder");
    expect(build.afterExtract).toBe("scripts/prepack/package-main.cjs");
    const { afterExtract } = load(join(root, build.afterExtract));
    const arch = Arch[process.arch];
    const appDir = join(dir, "app");
    const input = join(appDir, "dist", "main");
    const output = join(
      appDir,
      "dist",
      "packaged-main",
      `test-platform-${Arch[arch]}`,
    );
    mkdirSync(input, { recursive: true });
    mkdirSync(output, { recursive: true });
    writeFileSync(join(input, "index.js"), 'console.log("ordinary")');
    writeFileSync(join(output, "main.v8cache"), "stale");

    await afterExtract({
      appOutDir: join(dir, "no-extracted-runtime"),
      electronPlatformName: process.platform,
      arch,
      packager: {
        info: { appDir },
        platform: { buildConfigurationKey: "test-platform" },
      },
    });

    expect(readdirSync(output)).toEqual(["index.js"]);
    expect(readFileSync(join(output, "index.js"))).toEqual(
      readFileSync(join(input, "index.js")),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("skips spawning a foreign-arch Electron binary and stages the ordinary entry", async () => {
  const dir = mkdtempSync(join(tmpdir(), "desktop-cross-arch-"));
  try {
    const { Arch } = load("electron-builder");
    const { afterExtract } = load(join(root, build.afterExtract));
    const foreignArch = process.arch === "arm64" ? Arch.x64 : Arch.arm64;
    const appDir = join(dir, "app");
    const appOutDir = join(dir, "extracted-runtime");
    const input = join(appDir, "dist", "main");
    const output = join(
      appDir,
      "dist",
      "packaged-main",
      `test-platform-${Arch[foreignArch]}`,
    );
    const binaryRel = {
      darwin: "Electron.app/Contents/MacOS/Electron",
      linux: "electron",
      win32: "electron.exe",
    }[process.platform];
    mkdirSync(input, { recursive: true });
    writeFileSync(join(input, "index.js"), 'console.log("ordinary")');
    const sentinel = join(dir, "foreign-electron-invoked");
    if (binaryRel !== undefined) {
      const binaryPath = join(appOutDir, binaryRel);
      mkdirSync(join(binaryPath, ".."), { recursive: true });
      writeFileSync(
        binaryPath,
        `#!/bin/sh\necho invoked > ${JSON.stringify(sentinel)}\nexit 0\n`,
      );
      chmodSync(binaryPath, 0o755);
    }

    await afterExtract({
      appOutDir,
      electronPlatformName: process.platform,
      arch: foreignArch,
      packager: {
        info: { appDir },
        platform: { buildConfigurationKey: "test-platform" },
      },
    });

    expect(existsSync(sentinel)).toBe(false);
    expect(readdirSync(output)).toEqual(["index.js"]);
    expect(readFileSync(join(output, "index.js"))).toEqual(
      readFileSync(join(input, "index.js")),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
