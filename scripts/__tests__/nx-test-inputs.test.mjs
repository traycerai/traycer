import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";

// These suites read files outside their projects, including shared Vitest helpers.
it.each([
  "traycer-clients-gui-app",
  "@traycer-clients/desktop",
  "@traycer-clients/mobile",
  "@traycer-clients/traycer-cli",
  "@traycer-clients/shared",
  "scripts",
  "@traycer/html-source",
  "@traycer/protocol",
])(
  "runs %s tests without replaying cached results",
  (project) => {
    const config = execFileSync(
      "bun",
      ["x", "nx", "show", "project", project, "--json"],
      {
        cwd: new URL("../../", import.meta.url),
        encoding: "utf8",
        env: { ...process.env, NX_DAEMON: "false", NX_NO_CLOUD: "true" },
      },
    );
    expect(JSON.parse(config).targets.test.cache).toBe(false);
  },
  30_000,
);
