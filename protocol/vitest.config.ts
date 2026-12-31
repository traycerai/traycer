import { resolve as resolveTestSetup } from "node:path";
import { configDefaults, defineConfig } from "vitest/config";
import os from "node:os";
import path from "path";
import { vitestRunTemp } from "../scripts/vitest-run-temp";

// Cap of 2, the same cap gui-app's config carries. A fork per core holds the
// whole contract in memory: a multi-file run on a 14-core laptop passed 50 GB
// and took the machine down.
//
// On the 2 vCPU pre-commit runner, `floor(availableParallelism / 2)` is 1, so
// the suite's import ran on one worker. Host shards on that runner pass
// `--maxWorkers=2`. CI uses the cap. Any other machine keeps the half-and-cap
// formula.
const availableParallelism =
  typeof os.availableParallelism === "function"
    ? os.availableParallelism()
    : os.cpus().length;
const CI = process.env.CI;
const IS_CI = CI !== undefined && CI !== "" && CI !== "false" && CI !== "0";
const MAX_TEST_WORKERS = IS_CI
  ? 2
  : Math.min(2, Math.max(1, Math.floor(availableParallelism / 2)));

// These fixtures share the once-per-process data root, mock filesystem or
// platform imports, or need a fresh module graph. Every other
// file shares a worker. Vite concatenates `include` arrays when a project
// extends this file, so the root sets no include and each project lists its own.
const STORE_FUZZ_FILE =
  "**/src/config/__tests__/adversarial-store-fuzz.test.ts";
const FRESH_MODULE_FILES = [
  "**/src/config/__tests__/adversarial-hostile-config.test.ts",
  "**/src/config/__tests__/adversarial-detect-shells.test.ts",
  "**/src/config/__tests__/apply-env-overrides.test.ts",
  // The retry tests must install their rename mock before credentials-fs loads.
  "**/src/config/__tests__/credentials-fs-retry.test.ts",
  "**/src/config/__tests__/credentials-lock.test.ts",
  "**/src/config/__tests__/data-root.test.ts",
  "**/src/config/__tests__/data-root-consumers.test.ts",
  "**/src/config/__tests__/data-root-target-transient.test.ts",
  "**/src/config/__tests__/detect-shells.test.ts",
  "**/src/config/__tests__/host-update-attempt-fs-bounded.test.ts",
  "**/src/config/__tests__/store.test.ts",
  "**/src/config/__tests__/store-windows-rename-retry.test.ts",
  "**/src/config/__tests__/store-concurrent-writes.test.ts",
  "**/src/config/__tests__/store-lock-breakers.test.ts",
  "**/src/config/__tests__/store-lock-deadlines.test.ts",
  "**/src/config/__tests__/store-lock-multiprocess.test.ts",
  "**/src/config/__tests__/store-lock-processes.test.ts",
  "**/src/config/__tests__/store-moved-data-root.test.ts",
  "**/src/crypto/noise/__tests__/noise-hybrid-keygen-failure.test.ts",
  "**/src/framework/__tests__/lazy-schema-force-all.test.ts",
  "**/src/framework/__tests__/lazy-schema-import-builds-nothing.test.ts",
  "**/src/framework/__tests__/registry-import-no-schema-walk.test.ts",
  "**/src/host-transport/__tests__/chunking.test.ts",
  "**/src/host-transport/remote/__tests__/noise-channel-single-leg.test.ts",
];

// In-process lock waits. Child-process files stay on the real clock: a child
// does not see this process's timers, and its waits are the claim.
const LOCK_CLOCK_FILES = new Set([
  "**/src/config/__tests__/store-concurrent-writes.test.ts",
  "**/src/config/__tests__/store-lock-breakers.test.ts",
  "**/src/config/__tests__/store-lock-deadlines.test.ts",
]);

const freshIsolateFiles = FRESH_MODULE_FILES.filter(
  (file) => !LOCK_CLOCK_FILES.has(file),
);
const lockClockFiles = FRESH_MODULE_FILES.filter((file) =>
  LOCK_CLOCK_FILES.has(file),
);
if (freshIsolateFiles.length !== 21 || lockClockFiles.length !== 3) {
  throw new Error(
    `protocol vitest projects expected 21 fresh-isolate files and 3 lock-clock files, got ${freshIsolateFiles.length} and ${lockClockFiles.length}`,
  );
}

const projectExclude = [...configDefaults.exclude];

export default defineConfig({
  root: import.meta.dirname,
  plugins: [vitestRunTemp()],
  resolve: {
    alias: [
      {
        find: /^@traycer\/protocol\/utils\/(.*)$/,
        replacement: path.resolve(__dirname, "./utils/$1"),
      },
      {
        find: /^@traycer\/protocol\/(.*)$/,
        replacement: path.resolve(__dirname, "./src/$1"),
      },
    ],
  },
  test: {
    sequence: { setupFiles: "list" },
    globalSetup: [
      path.resolve(
        __dirname,
        "./src/config/__tests__/credentials-run-root.global-setup.ts",
      ),
    ],
    setupFiles: [
      resolveTestSetup(
        import.meta.dirname,
        "../scripts/test-worker-environment.ts",
      ),
      resolveTestSetup(import.meta.dirname, "../scripts/bind-run-root.ts"),
      resolveTestSetup(
        import.meta.dirname,
        "../scripts/test-poll-lasts-its-test.ts",
      ),
      path.resolve(
        __dirname,
        "./src/config/__tests__/skip-disk-flush.setup.ts",
      ),
    ],
    // Vitest 5 flipped clearMocks to true; keep the v4 behavior (mock call history persists across tests).
    clearMocks: false,
    // Anchored to the package directory so siblings whose names merely
    // CONTAIN "zod" (`zod-to-json-schema`, `@hookform/resolvers/zod`) are
    // not dragged in. Full rationale for the workaround itself lives in
    // `clients/desktop/vitest.shared.ts`.
    server: { deps: { inline: [/[\\/]node_modules[\\/]zod[\\/]/] } },
    globals: false,
    maxWorkers: MAX_TEST_WORKERS,
    // What the host suite gives its tests. The 5 s default failed
    // auto-mode-contracts.test.ts on a loaded 2 vCPU runner on 2 Nov 2026 (the
    // internal merge run's pre-commit check, run 41490217671), over a synchronous
    // walk that takes about a second alone.
    testTimeout: 20_000,
    projects: [
      // Measure the six store sequences once the other projects have finished.
      // Their process and filesystem tests compete for the same runner.
      {
        extends: true,
        test: {
          name: "store-fuzz",
          isolate: true,
          sequence: { setupFiles: "list", groupOrder: 1 },
          include: [STORE_FUZZ_FILE],
          exclude: projectExclude,
        },
      },
      {
        extends: true,
        test: {
          name: "shared",
          isolate: false,
          maxWorkers: MAX_TEST_WORKERS,
          include: ["**/__tests__/**/*.test.ts"],
          exclude: [...projectExclude, ...FRESH_MODULE_FILES, STORE_FUZZ_FILE],
        },
      },
      {
        extends: true,
        test: {
          name: "isolated",
          isolate: true,
          maxWorkers: MAX_TEST_WORKERS,
          include: freshIsolateFiles,
          exclude: projectExclude,
        },
      },
      {
        extends: true,
        test: {
          name: "lock-clock",
          isolate: true,
          maxWorkers: MAX_TEST_WORKERS,
          include: lockClockFiles,
          exclude: projectExclude,
          setupFiles: [
            path.resolve(
              __dirname,
              "./src/config/__tests__/fast-lock-clock.setup.ts",
            ),
          ],
        },
      },
    ],
  },
});
