import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { posix } from "node:path";
import { expect, it } from "vitest";

const workspace = new URL("../../", import.meta.url);

function nx(...args) {
  return execFileSync("bun", ["x", "nx", ...args], {
    cwd: workspace,
    encoding: "utf8",
    env: { ...process.env, NX_DAEMON: "false", NX_NO_CLOUD: "true" },
  });
}

const mentions =
  "clients/gui-app/src/lib/composer/mentions/__tests__/mention-names-in-text.cases.json";

// CI runs the GUI shards by Nx project ID, which differs from the npm name.
// A markdown edit still selects the dependent projects under legacy affected,
// even though ^production excludes it from their cache keys.
it.each([mentions, "clients/gui-app/AGENTS.md"])(
  "selects the GUI shards and both clients for %s",
  (file) => {
    const selected = nx(
      "show",
      "projects",
      "--affected",
      "--withTarget=test",
      "--json",
      `--files=${file}`,
    );
    expect(JSON.parse(selected).sort()).toEqual([
      "@traycer-clients/desktop",
      "@traycer-clients/mobile",
      "traycer-clients-gui-app",
    ]);
  },
  30_000,
);

// These consumers use literal relative paths for imports and fixture reads.
// Resolve them from the test itself so a move cannot leave the guard checking
// an old path that still happens to be hashed.
function externalReads(consumer) {
  const source = readFileSync(new URL(consumer, workspace), "utf8");
  const root = consumer.split("/").slice(0, 2).join("/");
  const files = [];
  for (const [, path] of source.matchAll(/["'](\.\.\/[^"'\n]+)["']/g)) {
    const file = posix.join(posix.dirname(consumer), path);
    if (posix.relative(root, file).startsWith("../")) {
      files.push(posix.extname(file) ? file : `${file}.ts`);
    }
  }
  if (!files.length) throw new Error(`No cross-project reads in ${consumer}`);
  return files;
}

// Selection alone cannot prevent a stale hit. Exercise the resolved inputs,
// including files read from outside the project by the tests themselves.
it.each([
  [
    "traycer-clients-gui-app",
    [
      mentions,
      "bun.lock",
      ...externalReads(
        "clients/gui-app/src/components/auth/__tests__/brand-surface.test.ts",
      ),
      ...externalReads(
        "clients/gui-app/src/stores/tabs/__tests__/desktop-tabs-persistence.test.ts",
      ),
      "clients/mobile/platform-floor.json",
      "clients/mobile/vite.config.ts",
      "clients/mobile/capacitor.config.ts",
      "eslint/platform-floor-compat.mjs",
    ],
  ],
  [
    "@traycer-clients/desktop",
    [
      ".github/workflows/test.yml",
      ...externalReads(
        "clients/desktop/src/electron-main/host/__tests__/host-paths.test.ts",
      ),
      ...externalReads(
        "clients/desktop/scripts/__tests__/release-target-stamp.test.ts",
      ),
      ".github/workflows/publish-cli-package-managers.yml",
    ],
  ],
  [
    "@traycer-clients/shared",
    [
      ".github/ISSUE_TEMPLATE/bug_report.yml",
      ".github/ISSUE_TEMPLATE/feature_request.yml",
      ".github/ISSUE_TEMPLATE/general.yml",
      "eslint/flat-base.mjs",
    ],
  ],
  [
    "@traycer-clients/traycer-cli",
    [
      "clients/traycer-cli/src/util/__tests__/jsonl-line-framer-vectors.json",
      "scripts/native-packaging/fixtures/versions-example.json",
      ...externalReads(
        "clients/traycer-cli/src/commands/__tests__/task-create-docs.test.ts",
      ),
      ...externalReads(
        "clients/traycer-cli/src/service/__tests__/label.test.ts",
      ),
    ],
  ],
  ["@traycer-clients/mobile", ["clients/mobile/platform-floor.json"]],
  ["@traycer/html-source", ["packages/html-source/vitest.config.ts"]],
  [
    "@traycer/protocol",
    ["protocol/test-budget-allowlist.json", "clients/mobile/vite.config.ts"],
  ],
  [
    "scripts",
    [
      "tools-mirror.lock.json",
      "tools-mirror.census.json",
      "clients/desktop/src/electron-main/cli/dev-wrapper-paths.json",
    ],
  ],
])(
  "hashes test fixtures and configuration for %s",
  (project, files) => {
    // --check exits nonzero if any file is missing.
    nx(
      "show",
      "target",
      "inputs",
      `${project}:test`,
      "--check",
      "scripts/vitest-run-temp.ts",
      ...files,
    );
  },
  30_000,
);
