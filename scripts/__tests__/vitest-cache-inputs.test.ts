import { execFile } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");
const RUN_TIMEOUT_MS = 30_000;
const run = promisify(execFile);

/**
 * The project does not extend the root, so Vitest's own key misses the root
 * config too.
 */
const CONFIG = `
import { vitestRunTemp } from ${JSON.stringify(path.join(REPO_ROOT, "scripts/vitest-run-temp.ts"))};
import { MARK } from "./mark";

export default {
  test: {
    fsModuleCachePath: "./cache",
    projects: [
      {
        extends: false,
        plugins: [
          vitestRunTemp(),
          {
            name: "marks-box",
            transform: (code, id) =>
              id.endsWith("/box.ts") ? code.replace("MARK", MARK) : null,
          },
        ],
        test: { name: "own", globals: true, include: ["src/*.test.ts"] },
      },
    ],
  },
};
`;
const BOX = `
export { version } from "@scope/dependency";
export class Box { width?: number }
export const mark = "MARK";
`;
const BOX_TEST = `
import { Box, mark, version } from "./box";
it("prints", () => {
  console.log(\`saw:\${"width" in new Box()}/\${mark}/\${version}\`);
});
`;

describe("the module cache key from vitestRunTemp", () => {
  let root: string;

  const write = (file: string, text: string): void => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  };
  const rename = (from: string, to: string): void =>
    renameSync(path.join(root, from), path.join(root, to));
  const declareFields = (useDefineForClassFields: boolean): void =>
    write(
      "tsconfig.json",
      JSON.stringify({ compilerOptions: { useDefineForClassFields } }),
    );
  const mark = (text: string): void =>
    write("mark.ts", `export const MARK = "${text}";`);
  /** As Bun does: each version keeps its directory, and the link moves. */
  const install = (version: string): void => {
    const store = `node_modules/.bun/@scope+dependency@${version}`;
    write(`${store}/package.json`, '{"type":"module","exports":"./index.js"}');
    write(`${store}/index.js`, `export const version = "${version}";`);
    const link = path.join(root, "node_modules/@scope/dependency");
    rmSync(link, { force: true });
    mkdirSync(path.dirname(link), { recursive: true });
    symlinkSync(path.join(root, store), link, "junction");
  };

  /** What the fixture's test saw, and whether `box.ts` came from the cache. */
  const runFixture = async (): Promise<{ saw: string; cached: boolean }> => {
    const { stdout, stderr } = await run(
      process.execPath,
      [path.join(REPO_ROOT, "node_modules/vitest/vitest.mjs"), "run"],
      {
        cwd: root,
        env: { ...process.env, DEBUG: "vitest:cache:fs", NO_COLOR: "1" },
        timeout: RUN_TIMEOUT_MS,
      },
    );
    const output = `${stdout}${stderr}`;
    return {
      saw: /saw:(\S+)/.exec(output)?.[1] ?? output,
      cached: /\[read\] .+\/box\.ts /.test(output),
    };
  };

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "cache-inputs-"));
    write("vitest.config.ts", CONFIG);
    // The run's own lockfile, which Vitest watches. `src` has another one.
    write("bun.lock", "{}");
    write("src/bun.lock", "{}");
    write("src/box.ts", BOX);
    write("src/box.test.ts", BOX_TEST);
    declareFields(true);
    mark("a");
    install("1");
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it(
    "reuses a transform until a settings file, a file of the root config or an installed version changes",
    { timeout: 10 * RUN_TIMEOUT_MS },
    async () => {
      expect(await runFixture()).toEqual({ saw: "true/a/1", cached: false });
      expect(await runFixture()).toEqual({ saw: "true/a/1", cached: true });

      declareFields(false);
      expect(await runFixture()).toEqual({ saw: "false/a/1", cached: false });

      rename("tsconfig.json", "tsconfig.saved.json");
      expect(await runFixture()).toEqual({ saw: "true/a/1", cached: false });
      rename("tsconfig.saved.json", "tsconfig.json");

      mark("b");
      expect(await runFixture()).toEqual({ saw: "false/b/1", cached: false });

      install("2");
      expect(await runFixture()).toEqual({ saw: "false/b/2", cached: false });

      declareFields(true);
      mark("a");
      install("1");
      expect(await runFixture()).toEqual({ saw: "true/a/1", cached: true });

      for (const file of ["package.json", "src/bun.lock"]) {
        write(file, '{"changed":true}');
        expect(await runFixture(), file).toEqual({
          saw: "true/a/1",
          cached: false,
        });
      }

      rename("node_modules/@scope", "node_modules/@other");
      await expect(runFixture()).rejects.toThrow("@scope/dependency");
    },
  );
});
