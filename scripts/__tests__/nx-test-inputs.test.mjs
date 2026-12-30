import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";

function nx(...args) {
  return execFileSync("bun", ["x", "nx", ...args], {
    cwd: new URL("../../", import.meta.url),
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

// Selection alone cannot prevent a stale hit. Exercise the resolved inputs,
// including files read from outside the project by the tests themselves.
it.each([
  [
    "traycer-clients-gui-app",
    [
      mentions,
      "bun.lock",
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
      ".github/workflows/publish-cli-package-managers.yml",
    ],
  ],
  [
    "@traycer-clients/shared",
    [".github/ISSUE_TEMPLATE/bug_report.yml", "eslint/flat-base.mjs"],
  ],
  [
    "@traycer-clients/traycer-cli",
    [
      "clients/traycer-cli/src/util/__tests__/jsonl-line-framer-vectors.json",
      "scripts/native-packaging/fixtures/versions-example.json",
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
